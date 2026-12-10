#!/usr/bin/env node
// Relatorio de validacao do log em SOMBRA do aviso "Atualizacoes" (ADMB Hub) - SOMENTE LEITURA.
//
// Responde, antes de virar `INTEGRATION_APPLY_MODE` para 'aplicar': o log em sombra esta saudavel? Le
// `integrationUpdates/*`, `erpFupSync/latest`, uma contagem de `erpProcessHints` (agregacao `count()`) e, para o snapshot
// de conflito, `erpProcessHints` (so' `shipment.items`) e `erpFupItems` (so' `row`/`active`); nao grava,
// atualiza nem apaga nada (so' `.get()`; teste `tests/unit/integrationShadowReport.test.js` confere o codigo-fonte).
//
// A analise e' a funcao PURA `analyzeShadowLog({ updates, syncMeta, now, options })` (sem Firestore, sem relogio, sem
// rede): ela devolve contagens, distribuicoes, anomalias e o veredito PRONTO / NAO PRONTO com cada criterio em
// PASS/FAIL e o limiar. `formatReportMarkdown(analysis)` monta o texto.
//
// PRIVACIDADE (repo publico, dado real): o relatorio NUNCA imprime valor de campo (navio, DUIMP, datas do processo,
// ids). So' contagens, histogramas de `deltaDays` e, nas anomalias, o `processId` como hash curto (8 hex de sha256) +
// o nome do campo (vocabulario fixo) + o delta em dias. Texto que vem do documento so' sai se estiver no vocabulario
// conhecido; senao vira "(outro)".
//
// Uso (Admin SDK via ADC: `GOOGLE_APPLICATION_CREDENTIALS` ou `gcloud auth application-default login`):
//   node scripts/integrationShadowReport.mjs
//   node scripts/integrationShadowReport.mjs --days 5 --out C:\relatorios\sombra.md
// Opcoes:
//   --days N                 dias uteis minimos de log (padrao 3)
//   --out ARQUIVO            grava o relatorio tambem em arquivo; RECUSA caminho dentro do repositorio
//   --explained h1,h2        hashes de processo (impressos pelo relatorio) cujas anomalias ja foram investigadas
//   --holidays AAAA-MM-DD,.. feriados (nao contam como dia util)
//   --process-errors N       processErrors somados dos logs de funcao no periodo (o meta so' guarda a ultima rodada)
//   --project ID             projeto Firebase (padrao sq-comex-updates-3d22f)
// Saida: 0 = PRONTO, 1 = NAO PRONTO, 2 = uso invalido, 3 = falha de leitura.

import { hash } from 'node:crypto' // Node >= 20.12 (hash de uma chamada: o script nao usa nenhum .update())
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  INTEGRATION_APPLY_MODES,
  INTEGRATION_FIELDS,
  INTEGRATION_MAX_GROUPS,
  INTEGRATION_MAX_ROWS,
  dayDeltaBetween,
} from '../functions/src/integrations/applyIntegrationChanges.js'
import { isValidIsoDate, resolveFupHubProcessValues } from '../functions/src/integrations/fupHubProcessValues.js'

export const FIREBASE_PROJECT_ID = 'sq-comex-updates-3d22f'
export const UPDATES_COLLECTION = 'integrationUpdates'
export const SYNC_COLLECTION = 'erpFupSync'
export const SYNC_DOC = 'latest'
export const LINKS_COLLECTION = 'erpProcessHints'
export const ITEMS_COLLECTION = 'erpFupItems'

export const DEFAULT_OPTIONS = Object.freeze({
  minBusinessDays: 3,
  oscillationMaxRatio: 0.02,
  implausibleDeltaDays: 60,
  minYear: 2020,
  maxYear: 2030,
  hubStaleMinutes: 30,
  windowStartMinutes: 7 * 60,
  windowEndMinutes: 18 * 60 + 10,
  nearGroupCap: 16,
  holidays: [],
  explained: [],
  processErrorsInPeriod: null,
})

const DATE_FIELDS = new Set(['etd', 'eta', 'duimpRegisteredAt'])
const KNOWN_STATUSES = ['sombra', 'aplicado', 'editado_a_mao']
const KNOWN_FIELDS = new Set(INTEGRATION_FIELDS)
// `at`/`lastAt` gravados: 'YYYY-MM-DD HH:mm:ss' (atual) ou 'YYYY-MM-DD HH:mm' (documentos antigos). O relatorio trabalha em
// resolucao de MINUTO (rodada = minuto; o Hub sincroniza a cada ~5 min): os segundos so' sao validados e descartados.
const AT_PATTERN = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?$/
const HUB_AT_PATTERN = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::\d{2})?/
const SAFE_CODE = /^[a-z][a-z0-9_-]{2,40}$/
const MAX_LISTED = 20

// ---------------------------------------------------------------------------------------------------------------------
// Utilitarios de data em TEXTO (sem toISOString; dia civil por Date.UTC so' para aritmetica e dia da semana).
// ---------------------------------------------------------------------------------------------------------------------

const pad2 = (value) => String(value).padStart(2, '0')

function dayNumber(dateText) {
  return Math.round(Date.UTC(Number(dateText.slice(0, 4)), Number(dateText.slice(5, 7)) - 1, Number(dateText.slice(8, 10))) / 86400000)
}

function dateFromDayNumber(days) {
  const date = new Date(days * 86400000)
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`
}

// 0 = domingo ... 6 = sabado.
function weekdayOf(dateText) {
  return new Date(dayNumber(dateText) * 86400000).getUTCDay()
}

function parseAt(text, pattern = AT_PATTERN) {
  const match = pattern.exec(typeof text === 'string' ? text : '')
  if (!match || !isValidIsoDate(match[1])) return null
  const hour = Number(match[2])
  const minute = Number(match[3])
  if (hour > 23 || minute > 59 || (match[4] !== undefined && Number(match[4]) > 59)) return null
  return { date: match[1], hour, minute, minutes: hour * 60 + minute }
}

const instantOf = (date, minutes) => dayNumber(date) * 1440 + minutes

const brasiliaClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Sao_Paulo',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})

// Relogio de parede de Brasilia de um instante (Date | ms).
function brasiliaParts(value) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return null
  const parts = Object.fromEntries(brasiliaClock.formatToParts(date).map((part) => [part.type, part.value]))
  const text = `${parts.year}-${parts.month}-${parts.day}`
  const hour = Number(parts.hour)
  const minute = Number(parts.minute)
  return { date: text, hour, minute, minutes: hour * 60 + minute }
}

function toMillis(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime()
  if (typeof value.toMillis === 'function') return value.toMillis()
  const seconds = value.seconds ?? value._seconds
  return typeof seconds === 'number' ? seconds * 1000 : null
}

function formatBrasilia(ms) {
  const parts = ms === null ? null : brasiliaParts(ms)
  return parts ? `${parts.date} ${pad2(parts.hour)}:${pad2(parts.minute)}` : null
}

export function shortHash(value) {
  return hash('sha256', String(value), 'hex').slice(0, 8)
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function inc(counter, key, amount = 1) {
  counter[key] = (counter[key] ?? 0) + amount
}

function median(values) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

// ---------------------------------------------------------------------------------------------------------------------
// Validacao do documento (espelha o que o front rejeita + o schema que so' o servidor escreve).
// ---------------------------------------------------------------------------------------------------------------------

// Espelha `normalizeIntegrationUpdate` (src/services/integrationUpdatesRepository.js): so' rejeita id vazio ou doc que
// nao e' objeto. Paridade conferida em `tests/unit/integrationShadowReport.test.js`. (Nao importa de `src/`: o modulo
// do front depende do SDK do cliente e de `import.meta.env`.)
export function isRejectedByFrontNormalizer(processId, data) {
  const id = typeof processId === 'string' ? processId.trim() : ''
  return id === '' || !isRecord(data)
}

// -> { frontRejected: boolean, reasons: string[] } (codigos fixos, nunca valor do documento).
export function validateUpdateDoc(processId, data) {
  const reasons = []
  const frontRejected = isRejectedByFrontNormalizer(processId, data)
  if (typeof processId !== 'string' || processId.trim() === '') reasons.push('id_vazio')
  if (!isRecord(data)) {
    reasons.push('doc_nao_objeto')
    return { frontRejected, reasons }
  }
  if (typeof data.pending !== 'boolean') reasons.push('pending_invalido')
  if (parseAt(data.lastAt) === null) reasons.push('last_at_invalido')
  if (data.processId !== processId) reasons.push('process_id_diferente')
  if (!Array.isArray(data.sources)) reasons.push('sources_invalido')
  if (!isRecord(data.lastApplied)) reasons.push('last_applied_invalido')
  if (!isRecord(data.diffSignatures)) reasons.push('diff_signatures_invalido')
  if (!Array.isArray(data.groups)) {
    reasons.push('groups_nao_lista')
    return { frontRejected, reasons: [...new Set(reasons)] }
  }
  if (data.groups.length > INTEGRATION_MAX_GROUPS) reasons.push('groups_acima_do_teto')
  for (const group of data.groups) {
    if (!isRecord(group)) {
      reasons.push('grupo_invalido')
      continue
    }
    if (typeof group.source !== 'string' || group.source.trim() === '') reasons.push('grupo_sem_fonte')
    if (parseAt(group.at) === null) reasons.push('grupo_at_invalido')
    if (!INTEGRATION_APPLY_MODES.includes(group.mode)) reasons.push('grupo_modo_invalido')
    if (!Array.isArray(group.rows)) {
      reasons.push('grupo_sem_linhas')
      continue
    }
    if (group.rows.length > INTEGRATION_MAX_ROWS) reasons.push('grupo_acima_do_teto')
    for (const row of group.rows) {
      if (!isRecord(row)) {
        reasons.push('linha_invalida')
        continue
      }
      if (!KNOWN_FIELDS.has(row.field)) reasons.push('linha_campo_desconhecido')
      if (typeof row.before !== 'string' || typeof row.after !== 'string') reasons.push('linha_valor_invalido')
      if (!(row.deltaDays === null || Number.isInteger(row.deltaDays))) reasons.push('linha_delta_invalido')
      if (!KNOWN_STATUSES.includes(row.status)) reasons.push('linha_status_invalido')
    }
  }
  return { frontRejected, reasons: [...new Set(reasons)] }
}

// ---------------------------------------------------------------------------------------------------------------------
// Dias uteis
// ---------------------------------------------------------------------------------------------------------------------

function makeCalendar(holidays) {
  const holidaySet = new Set((Array.isArray(holidays) ? holidays : []).filter((day) => isValidIsoDate(day)))
  const isBusinessDay = (date) => {
    const weekday = weekdayOf(date)
    return weekday >= 1 && weekday <= 5 && !holidaySet.has(date)
  }
  const previousBusinessDay = (date) => {
    let days = dayNumber(date) - 1
    while (!isBusinessDay(dateFromDayNumber(days))) days -= 1
    return dateFromDayNumber(days)
  }
  return { isBusinessDay, previousBusinessDay }
}

// ---------------------------------------------------------------------------------------------------------------------
// Analise (PURA)
// ---------------------------------------------------------------------------------------------------------------------

// Chave de comparacao de valor para detectar oscilacao: datas pelo dia; o resto sem caixa/pontuacao.
function comparableValue(field, value) {
  const text = String(value ?? '').trim()
  if (DATE_FIELDS.has(field)) return text.slice(0, 10)
  return text.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

function yearOf(dateText) {
  return Number(dateText.slice(0, 4))
}

function deltaBucket(delta) {
  if (delta === null) return 'sem_delta'
  if (delta < -60) return '< -60'
  if (delta < -30) return '-60..-31'
  if (delta < -7) return '-30..-8'
  if (delta < 0) return '-7..-1'
  if (delta === 0) return '0'
  if (delta <= 7) return '1..7'
  if (delta <= 30) return '8..30'
  if (delta <= 60) return '31..60'
  return '> 60'
}

export const DELTA_BUCKETS = Object.freeze(['< -60', '-60..-31', '-30..-8', '-7..-1', '0', '1..7', '8..30', '31..60', '> 60', 'sem_delta'])

// `indeterminate`: nao da' para afirmar PASS (dado ausente); conta como FAIL e o relatorio diz o motivo.
function criterion(id, label, threshold, value, pass, detail = '', indeterminate = false) {
  return { id, label, threshold, value, status: pass ? 'PASS' : 'FAIL', indeterminate: !pass && indeterminate, detail }
}

// Primeiro dia da janela de `days` dias uteis terminando em `referenceDay` (inclusive).
function windowStartDay(referenceDay, days, calendar) {
  if (!referenceDay) return null
  let day = referenceDay
  let counted = calendar.isBusinessDay(day) ? 1 : 0
  while (counted < days) {
    day = calendar.previousBusinessDay(day)
    counted += 1
  }
  return day
}

// Criterio "0 processErrors no periodo": usa o historico do meta (`processErrorsTotal`, `lastProcessErrorAt`,
// `processErrorsSince`, gravados pelo servidor desde a 3b). Meta sem esses campos (deploy antigo) ou com o contador
// iniciado depois do comeco da janela = INDETERMINADO = nao pronto. `--process-errors` so' complementa.
// -> { pass, indeterminate, value, detail }
function evaluateProcessErrors({ meta, referenceDay, calendar, minBusinessDays, errorsInPeriod }) {
  const complement = errorsInPeriod === null ? '' : ` (soma informada dos logs de função: ${errorsInPeriod})`
  if (!meta.present) return { pass: false, indeterminate: true, value: 'meta ausente', detail: 'sem erpFupSync/latest' }
  const current = `processErrors=${meta.processErrors}${meta.hookPending === true ? ', hookPending' : ''}`
  if (meta.processErrors > 0 || meta.hookPending === true) {
    return { pass: false, indeterminate: false, value: current, detail: 'o gancho da última rodada falhou ou segue pendente' }
  }
  if (errorsInPeriod !== null && errorsInPeriod > 0) {
    return { pass: false, indeterminate: false, value: current, detail: `soma informada dos logs de função: ${errorsInPeriod}` }
  }
  if (meta.processErrorsTotal === null) {
    return {
      pass: false,
      indeterminate: true,
      value: 'indeterminado',
      detail: `meta sem processErrorsTotal (função anterior à 3b ainda no ar): sem histórico de erros${complement}`,
    }
  }
  const start = windowStartDay(referenceDay, minBusinessDays, calendar)
  if (start === null) return { pass: false, indeterminate: true, value: 'indeterminado', detail: 'sem data de referência' }
  if (meta.processErrorsSince === null || meta.processErrorsSince.slice(0, 10) > start) {
    return {
      pass: false,
      indeterminate: true,
      value: 'indeterminado',
      detail: `o contador existe desde ${meta.processErrorsSince ?? '(sem data)'}, depois do início da janela (${start})${complement}`,
    }
  }
  if (meta.processErrorsTotal > 0) {
    if (meta.lastProcessErrorAt === null) {
      return { pass: false, indeterminate: true, value: `total=${meta.processErrorsTotal}`, detail: 'contador > 0 sem lastProcessErrorAt' }
    }
    if (meta.lastProcessErrorAt.slice(0, 10) >= start) {
      return {
        pass: false,
        indeterminate: false,
        value: `total=${meta.processErrorsTotal}; último erro ${meta.lastProcessErrorAt}`,
        detail: `erro dentro da janela (desde ${start})`,
      }
    }
    return {
      pass: true,
      indeterminate: false,
      value: `total=${meta.processErrorsTotal}; último erro ${meta.lastProcessErrorAt} (fora da janela)`,
      detail: `janela desde ${start}${complement}`,
    }
  }
  return { pass: true, indeterminate: false, value: 'total=0', detail: `contador desde ${meta.processErrorsSince}; janela desde ${start}${complement}` }
}

// ---- Conflito entre itens (SNAPSHOT de agora; o log nao registra conflito: o campo em conflito e' omitido).
// hints: [{ id, data }] de `erpProcessHints` (so' `shipment.items`); items: [{ id, data }] de `erpFupItems` ({ row, active }).
// Roda o MESMO consolidador do servidor. Nunca devolve valor nem id: so' contagens por grupo (etd, eta, vessel, di).
export function analyzeConflictSnapshot({ hints = [], items = [] } = {}) {
  // Mapas montados por construcao (`new Map(pares)`): o script inteiro fica sem nenhum `.set(`/`.add(`.
  const idsOf = (entry) => {
    const list = Array.isArray(entry?.data?.shipment?.items) ? entry.data.shipment.items : []
    const ids = list.map((item) =>
      typeof item?.itemId === 'number' ? String(item.itemId) : typeof item?.itemId === 'string' ? item.itemId.trim() : ''
    )
    return [...new Set(ids.filter((id) => /^[0-9]{1,12}$/.test(id)))]
  }
  const links = new Map(
    (Array.isArray(hints) ? hints : []).map((entry) => [String(entry?.id), idsOf(entry)]).filter(([, ids]) => ids.length > 0)
  )
  const itemMap = new Map(
    (Array.isArray(items) ? items : [])
      .filter((entry) => isRecord(entry?.data?.row))
      .map((entry) => [String(entry.id), { ...entry.data.row, active: entry.data.active === true }])
  )
  const { conflicts } = resolveFupHubProcessValues({ links, items: itemMap })
  const byGroup = { etd: 0, eta: 0, vessel: 0, di: 0 }
  let twoOrMore = 0
  for (const list of conflicts.values()) {
    if (list.length >= 2) twoOrMore += 1
    for (const group of list) if (group in byGroup) byGroup[group] += 1
  }
  return { linkedProcesses: links.size, processesWithConflict: conflicts.size, processesWithTwoOrMoreConflicts: twoOrMore, byGroup }
}

// updates: [{ id, data }] (documentos de `integrationUpdates`); syncMeta: `erpFupSync/latest` (Timestamps aceitos como
// Date | ms | { toMillis() } | { seconds }) ou null; now: Date | ms.
export function analyzeShadowLog({ updates = [], syncMeta = null, now = Date.now(), linkedProcesses = null, conflicts = null, options = {} } = {}) {
  const opts = { ...DEFAULT_OPTIONS, ...options }
  const calendar = makeCalendar(opts.holidays)
  const explained = new Set((Array.isArray(opts.explained) ? opts.explained : []).map((hash) => String(hash).trim().toLowerCase()))
  const nowParts = brasiliaParts(now)

  const malformed = []
  const anomalies = []
  const byDay = {}
  const byHour = {}
  const byField = {}
  const byStatus = {}
  const byMode = {}
  const deltaHistogram = Object.fromEntries(DELTA_BUCKETS.map((bucket) => [bucket, 0]))
  const rowsPerGroupHistogram = {}
  const roundHours = {}
  const allRounds = {}
  let groupsTotal = 0
  let rowsTotal = 0
  let docsRejectedByFront = 0
  let docsAtGroupCap = 0
  let docsNearGroupCap = 0
  let groupsAtRowCap = 0
  let maxRowsInGroup = 0
  let maxGroupsInDoc = 0
  let groupsOutsideWindow = 0
  let docsPending = 0
  let docsWithManualEdits = 0
  let docsWithTwoManualFields = 0
  let fieldPairs = 0
  let oscillatingPairs = 0
  let oscillationExamples = 0
  let firstAt = null
  let lastAtSeen = null
  const oscillating = []

  const flag = (kind, processHash, extra = {}) => anomalies.push({ kind, processHash, explained: explained.has(processHash), ...extra })

  for (const entry of Array.isArray(updates) ? updates : []) {
    const id = entry?.id
    const data = entry?.data
    const processHash = shortHash(id ?? '')
    const validation = validateUpdateDoc(id, data)
    if (validation.frontRejected) docsRejectedByFront += 1
    if (validation.reasons.length > 0) malformed.push({ processHash, frontRejected: validation.frontRejected, reasons: validation.reasons })
    if (!isRecord(data) || !Array.isArray(data.groups)) continue

    if (data.pending === true) docsPending += 1
    const groups = data.groups.filter((group) => isRecord(group) && Array.isArray(group.rows))
    maxGroupsInDoc = Math.max(maxGroupsInDoc, data.groups.length)
    if (data.groups.length >= INTEGRATION_MAX_GROUPS) docsAtGroupCap += 1
    if (data.groups.length >= opts.nearGroupCap) docsNearGroupCap += 1

    // Estado por campo ao longo dos grupos (ordem cronologica = ordem do array, o servidor so' anexa).
    const lastValue = {}
    const rowsOfField = {}
    const signatureGroups = {}
    const manualFields = {}
    let flaggedPair = ''

    groups.forEach((group, groupIndex) => {
      const at = parseAt(group.at)
      groupsTotal += 1
      inc(byMode, INTEGRATION_APPLY_MODES.includes(group.mode) ? group.mode : '(outro)')
      const rowCount = group.rows.length
      maxRowsInGroup = Math.max(maxRowsInGroup, rowCount)
      if (rowCount >= INTEGRATION_MAX_ROWS) groupsAtRowCap += 1
      inc(rowsPerGroupHistogram, String(Math.min(rowCount, INTEGRATION_MAX_ROWS)))
      if (at) {
        const stamp = `${at.date} ${pad2(at.hour)}:${pad2(at.minute)}`
        firstAt = firstAt === null || stamp < firstAt ? stamp : firstAt
        lastAtSeen = lastAtSeen === null || stamp > lastAtSeen ? stamp : lastAtSeen
        // Contagem de distintos por objeto-conjunto (`obj[chave] = true`): sem Set/Map mutavel no script.
        const day = (byDay[at.date] ??= { weekday: weekdayOf(at.date), groups: 0, rows: 0, processes: {}, rounds: {} })
        day.groups += 1
        day.processes[processHash] = true
        day.rounds[at.minutes] = true
        allRounds[stamp] = true
        inc(byHour, pad2(at.hour), 1)
        ;(roundHours[pad2(at.hour)] ??= {})[stamp] = true
        const inWindow =
          calendar.isBusinessDay(at.date) && at.minutes >= opts.windowStartMinutes && at.minutes <= opts.windowEndMinutes
        if (!inWindow) groupsOutsideWindow += 1
      }

      for (const row of group.rows) {
        if (!isRecord(row)) continue
        rowsTotal += 1
        const field = KNOWN_FIELDS.has(row.field) ? row.field : '(outro)'
        const status = KNOWN_STATUSES.includes(row.status) ? row.status : '(outro)'
        const fieldStats = (byField[field] ??= { total: 0, sombra: 0, aplicado: 0, editado_a_mao: 0, '(outro)': 0 })
        fieldStats.total += 1
        fieldStats[status] += 1
        inc(byStatus, status)
        if (at) byDay[at.date].rows += 1
        if (status === 'editado_a_mao') manualFields[field] = true

        const before = typeof row.before === 'string' ? row.before : ''
        const after = typeof row.after === 'string' ? row.after : ''
        const isDate = DATE_FIELDS.has(field)
        let delta = Number.isInteger(row.deltaDays) ? row.deltaDays : null
        if (delta === null && isDate) delta = dayDeltaBetween(before, after)
        inc(deltaHistogram, deltaBucket(isDate ? delta : null))

        if (isDate) {
          if (delta !== null && Math.abs(delta) > opts.implausibleDeltaDays) {
            flag('delta_implausivel', processHash, { field, deltaDays: delta, at: at ? group.at : '' })
          }
          for (const value of [before, after]) {
            if (value === '') continue
            const day = value.slice(0, 10)
            if (!isValidIsoDate(day)) flag('data_invalida', processHash, { field, at: at ? group.at : '' })
            else if (yearOf(day) < opts.minYear || yearOf(day) > opts.maxYear) {
              flag('data_fora_do_intervalo', processHash, { field, at: at ? group.at : '' })
            }
          }
        }

        // Oscilacao: (a) volta ao valor anterior (aplicar: B->P depois de P->B); (b) o mesmo diff reaparece em outro
        // grupo (sombra: o processo nao muda, entao B -> (P) -> B repete a linha P->B).
        const rowsOf = (rowsOfField[field] ??= [])
        const previous = rowsOf[rowsOf.length - 1]
        const afterKey = comparableValue(field, after)
        const beforeKey = comparableValue(field, before)
        let reversed = false
        if (previous && afterKey !== '' && afterKey === previous.beforeKey && afterKey !== beforeKey) reversed = true
        const signature = `${field}\u0001${beforeKey}\u0001${afterKey}`
        const seenIn = signatureGroups[signature]
        if (seenIn !== undefined && seenIn !== groupIndex) reversed = true
        signatureGroups[signature] ??= groupIndex
        rowsOf.push({ beforeKey, afterKey, reversed })

        if (field === 'etd' || field === 'eta') lastValue[field] = after
      }

      // ETA anterior ao ETD (ultimos valores do Hub conhecidos neste documento).
      const etd = typeof lastValue.etd === 'string' ? lastValue.etd.slice(0, 10) : ''
      const eta = typeof lastValue.eta === 'string' ? lastValue.eta.slice(0, 10) : ''
      if (isValidIsoDate(etd) && isValidIsoDate(eta) && eta < etd && flaggedPair !== `${etd}|${eta}`) {
        flaggedPair = `${etd}|${eta}`
        flag('eta_antes_do_etd', processHash, { at: at ? group.at : '' })
      }
    })

    const manualCount = Object.keys(manualFields).length
    if (manualCount > 0) docsWithManualEdits += 1
    if (manualCount >= 2) docsWithTwoManualFields += 1
    for (const [field, list] of Object.entries(rowsOfField)) {
      fieldPairs += 1
      if (list.some((item) => item.reversed)) {
        oscillatingPairs += 1
        if (oscillationExamples < MAX_LISTED) {
          oscillationExamples += 1
          oscillating.push({ processHash, field })
        }
      }
    }
  }

  // ---- dias e horas
  const days = Object.keys(byDay).sort()
  const businessDaysWithLog = days.filter((day) => calendar.isBusinessDay(day))
  const perDay = days.map((day) => {
    const info = byDay[day]
    const minutes = Object.keys(info.rounds).map(Number).sort((a, b) => a - b)
    const gaps = []
    for (let index = 1; index < minutes.length; index += 1) gaps.push(minutes[index] - minutes[index - 1])
    return {
      day,
      businessDay: calendar.isBusinessDay(day),
      groups: info.groups,
      rows: info.rows,
      processes: Object.keys(info.processes).length,
      rounds: minutes.length,
      medianGapMin: median(gaps),
      maxGapMin: gaps.length > 0 ? Math.max(...gaps) : null,
    }
  })
  const perHour = Object.keys(byHour)
    .sort()
    .map((hour) => ({ hour, groups: byHour[hour], rounds: Object.keys(roundHours[hour]).length }))

  // ---- janela de dias uteis exigida: do 1o dia util com log ate o ultimo dia util FECHADO.
  let referenceDay = null
  if (nowParts) {
    const closedToday = calendar.isBusinessDay(nowParts.date) && nowParts.minutes >= opts.windowEndMinutes
    referenceDay = closedToday ? nowParts.date : calendar.previousBusinessDay(nowParts.date)
  }
  const missingBusinessDays = []
  if (referenceDay && businessDaysWithLog.length > 0) {
    for (let number = dayNumber(businessDaysWithLog[0]); number <= dayNumber(referenceDay); number += 1) {
      const day = dateFromDayNumber(number)
      if (calendar.isBusinessDay(day) && !byDay[day]) missingBusinessDays.push(day)
    }
  }

  // ---- meta
  const meta = summarizeMeta(syncMeta, nowParts, opts, calendar)

  // ---- criterios
  const unexplained = anomalies.filter((item) => !item.explained)
  const oscillationRatio = fieldPairs === 0 ? 0 : oscillatingPairs / fieldPairs
  const errorsInPeriod = Number.isFinite(opts.processErrorsInPeriod) ? Number(opts.processErrorsInPeriod) : null
  const processErrorsResult = evaluateProcessErrors({
    meta,
    referenceDay,
    calendar,
    minBusinessDays: opts.minBusinessDays,
    errorsInPeriod,
  })

  const criteria = [
    criterion(
      'dias_uteis_com_log',
      'Dias úteis com log',
      `>= ${opts.minBusinessDays}`,
      businessDaysWithLog.length,
      businessDaysWithLog.length >= opts.minBusinessDays
    ),
    criterion(
      'grupo_por_dia_util',
      '>= 1 grupo por dia útil (do 1º dia com log ao último dia útil fechado)',
      '0 dias úteis sem grupo',
      missingBusinessDays.length,
      businessDaysWithLog.length > 0 && missingBusinessDays.length === 0,
      missingBusinessDays.length > 0 ? `faltam: ${missingBusinessDays.join(', ')}` : ''
    ),
    criterion('docs_malformados', 'Documentos malformados', '0', malformed.length, malformed.length === 0),
    criterion(
      'process_errors',
      `processErrors no período (últimos ${opts.minBusinessDays} dias úteis) e hookPending`,
      'sem erro na janela, hookPending != true e histórico do contador cobrindo a janela',
      processErrorsResult.value,
      processErrorsResult.pass,
      processErrorsResult.detail,
      processErrorsResult.indeterminate
    ),
    criterion(
      'deltas_implausiveis',
      `Anomalias de data/delta sem explicação (|delta| > ${opts.implausibleDeltaDays} dias, ETA antes do ETD, data fora de ${opts.minYear}-${opts.maxYear})`,
      '0',
      unexplained.length,
      unexplained.length === 0,
      anomalies.length > unexplained.length ? `${anomalies.length - unexplained.length} explicada(s) via --explained` : ''
    ),
    criterion(
      'oscilacao',
      'Campos com oscilação (A→B→A) / campos com mudança',
      `< ${(opts.oscillationMaxRatio * 100).toFixed(0)}%`,
      `${(oscillationRatio * 100).toFixed(2)}% (${oscillatingPairs}/${fieldPairs})`,
      oscillationRatio < opts.oscillationMaxRatio
    ),
    criterion(
      'hub_nao_parado',
      'Hub não parado em horário comercial (idade do último dataAsOf)',
      `<= ${opts.hubStaleMinutes} min`,
      meta.hubAgeMinutes === null ? 'desconhecida' : `${meta.hubAgeMinutes} min`,
      meta.present && meta.hubAgeMinutes !== null && meta.hubAgeMinutes <= opts.hubStaleMinutes,
      meta.present ? '' : 'meta ausente'
    ),
  ]
  const ready = criteria.every((item) => item.status === 'PASS')
  const verdictReasons = criteria
    .filter((item) => item.status === 'FAIL')
    .map((item) => `${item.label}${item.indeterminate ? ' (INDETERMINADO)' : ''}${item.detail ? `: ${item.detail}` : ''}`)

  return {
    verdict: ready ? 'PRONTO' : 'NAO_PRONTO',
    verdictText: ready ? "PRONTO PARA 'aplicar'" : "NÃO PRONTO PARA 'aplicar'",
    verdictReasons,
    criteria,
    conflicts,
    options: {
      minBusinessDays: opts.minBusinessDays,
      implausibleDeltaDays: opts.implausibleDeltaDays,
      oscillationMaxRatio: opts.oscillationMaxRatio,
      hubStaleMinutes: opts.hubStaleMinutes,
    },
    generatedAt: nowParts ? `${nowParts.date} ${pad2(nowParts.hour)}:${pad2(nowParts.minute)}` : '',
    referenceDay,
    totals: {
      processesWithLog: (Array.isArray(updates) ? updates : []).length,
      linkedProcesses: Number.isInteger(linkedProcesses) ? linkedProcesses : null,
      pendingDocs: docsPending,
      groups: groupsTotal,
      rows: rowsTotal,
      distinctRounds: Object.keys(allRounds).length,
      firstAt,
      lastAt: lastAtSeen,
    },
    businessDaysWithLog: businessDaysWithLog.length,
    missingBusinessDays,
    perDay,
    perHour,
    groupsOutsideWindow,
    rows: { byField, byStatus, byMode },
    deltaHistogram,
    groupSize: {
      maxRowsInGroup,
      rowCap: INTEGRATION_MAX_ROWS,
      groupsAtRowCap,
      rowsPerGroupHistogram,
      maxGroupsInDoc,
      groupCap: INTEGRATION_MAX_GROUPS,
      docsAtGroupCap,
      docsNearGroupCap,
      nearGroupCap: opts.nearGroupCap,
    },
    manualEdits: {
      rows: byStatus.editado_a_mao ?? 0,
      rowShare: rowsTotal === 0 ? 0 : (byStatus.editado_a_mao ?? 0) / rowsTotal,
      docs: docsWithManualEdits,
      docsWithTwoOrMoreFields: docsWithTwoManualFields,
    },
    oscillation: { fieldPairs, oscillatingPairs, ratio: oscillationRatio, examples: oscillating },
    anomalies,
    malformed,
    docsRejectedByFront,
    meta,
  }
}

function summarizeMeta(syncMeta, nowParts, opts, calendar) {
  if (!isRecord(syncMeta)) return { present: false, processErrors: null, hookPending: null, hubAgeMinutes: null }
  const dataAsOf = parseAt(
    typeof syncMeta.lastGoodHubSyncedAt === 'string' && syncMeta.lastGoodHubSyncedAt !== ''
      ? syncMeta.lastGoodHubSyncedAt
      : syncMeta.hubSyncedAt,
    HUB_AT_PATTERN
  )

  // Instante de referencia: agora, se a janela comercial ja' esta aberta ha' pelo menos `hubStaleMinutes` (o Hub
  // sincroniza a cada ~5 min; antes disso e' natural o dado ser do dia util anterior); depois do fim da janela, o
  // fim da janela de hoje; antes disso ou fora de dia util, o fim da janela do ultimo dia util.
  let referenceInstant = null
  let inBusinessHours = false
  if (nowParts) {
    const open = opts.windowStartMinutes + opts.hubStaleMinutes
    const isBusiness = calendar.isBusinessDay(nowParts.date)
    if (isBusiness && nowParts.minutes >= open && nowParts.minutes <= opts.windowEndMinutes) {
      referenceInstant = instantOf(nowParts.date, nowParts.minutes)
      inBusinessHours = true
    } else if (isBusiness && nowParts.minutes > opts.windowEndMinutes) {
      referenceInstant = instantOf(nowParts.date, opts.windowEndMinutes)
    } else {
      referenceInstant = instantOf(calendar.previousBusinessDay(nowParts.date), opts.windowEndMinutes)
    }
  }
  const hubAgeMinutes =
    dataAsOf && referenceInstant !== null ? Math.max(0, referenceInstant - instantOf(dataAsOf.date, dataAsOf.minutes)) : null

  const stampOf = (value) => {
    const parsed = parseAt(value, HUB_AT_PATTERN)
    return parsed ? `${parsed.date} ${pad2(parsed.hour)}:${pad2(parsed.minute)}` : null
  }
  const total = syncMeta.processErrorsTotal
  const processErrors = Number.isFinite(Number(syncMeta.processErrors)) ? Number(syncMeta.processErrors) : 0
  const code = typeof syncMeta.processErrorCode === 'string' && SAFE_CODE.test(syncMeta.processErrorCode) ? syncMeta.processErrorCode : null
  const outcome = typeof syncMeta.outcome === 'string' && /^[a-z_:]{2,60}$/.test(syncMeta.outcome) ? syncMeta.outcome : '(outro)'
  return {
    present: true,
    outcome,
    hubStatus: syncMeta.hubStatus === 'ok' ? 'ok' : syncMeta.hubStatus ? '(não ok)' : '',
    processErrors,
    processErrorCode: code,
    processErrorsTotal: typeof total === 'number' && Number.isInteger(total) && total >= 0 ? total : null,
    lastProcessErrorAt: stampOf(syncMeta.lastProcessErrorAt),
    processErrorsSince: stampOf(syncMeta.processErrorsSince),
    hookPending: typeof syncMeta.hookPending === 'boolean' ? syncMeta.hookPending : null,
    // Nunca texto cru do meta: reconstruido das partes da data ou 'inválido' (se o campo tem algo fora do formato).
    hookPendingDataAsOf:
      syncMeta.hookPendingDataAsOf === undefined || syncMeta.hookPendingDataAsOf === null || syncMeta.hookPendingDataAsOf === ''
        ? null
        : (stampOf(syncMeta.hookPendingDataAsOf) ?? 'inválido'),
    processesLinked: Number.isFinite(Number(syncMeta.processesLinked)) ? Number(syncMeta.processesLinked) : null,
    processesUpdated: Number.isFinite(Number(syncMeta.processesUpdated)) ? Number(syncMeta.processesUpdated) : null,
    processesConflicted: Number.isFinite(Number(syncMeta.processesConflicted)) ? Number(syncMeta.processesConflicted) : null,
    lastGoodHubSyncedAt: dataAsOf ? `${dataAsOf.date} ${pad2(dataAsOf.hour)}:${pad2(dataAsOf.minute)}` : null,
    checkedAt: formatBrasilia(toMillis(syncMeta.checkedAt)),
    syncedAt: formatBrasilia(toMillis(syncMeta.syncedAt)),
    inBusinessHours,
    hubAgeMinutes,
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Texto (markdown). Nunca imprime valor de campo nem id de processo (so' hash curto).
// ---------------------------------------------------------------------------------------------------------------------

const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb']
const fmt = (value) => (value === null || value === undefined ? '-' : String(value))
const pct = (value) => `${(value * 100).toFixed(1)}%`

function table(headers, rows) {
  if (rows.length === 0) return ['_(sem dados)_']
  return [`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`, ...rows.map((row) => `| ${row.join(' | ')} |`)]
}

export function formatReportMarkdown(analysis) {
  const lines = []
  const { totals, meta } = analysis
  lines.push('# Relatório do log em sombra - aviso "Atualizações" (ADMB Hub)')
  lines.push('')
  lines.push(`Gerado em ${analysis.generatedAt} (Brasília). Somente leitura; nenhum valor de campo é impresso.`)
  lines.push('')
  lines.push(`## Veredito: ${analysis.verdictText}`)
  lines.push('')
  lines.push(...table(['Critério', 'Limiar', 'Valor', 'Resultado'], analysis.criteria.map((item) => [
    item.label,
    item.threshold,
    fmt(item.value),
    item.indeterminate ? 'FAIL (indeterminado)' : item.status,
  ])))
  for (const item of analysis.criteria) if (item.detail) lines.push('', `- ${item.label}: ${item.detail}`)
  if (analysis.verdictReasons.length > 0) {
    lines.push('', '**Motivos do NÃO PRONTO:**')
    for (const reason of analysis.verdictReasons) lines.push(`- ${reason}`)
  }
  lines.push('')

  lines.push('## Volume')
  lines.push('')
  lines.push(`- Processos com log: ${totals.processesWithLog}${totals.linkedProcesses === null ? '' : ` (de ${totals.linkedProcesses} vinculados ao DBCorp)`}`)
  lines.push(`- Documentos pendentes (sem "visto"): ${totals.pendingDocs}`)
  lines.push(`- Grupos: ${totals.groups}; linhas: ${totals.rows}; rodadas distintas (carimbos \`at\`): ${totals.distinctRounds}`)
  lines.push(`- Período coberto pelo log: ${fmt(totals.firstAt)} a ${fmt(totals.lastAt)}; dias úteis com log: ${analysis.businessDaysWithLog}`)
  lines.push(`- Grupos fora da janela comercial (07:00-18:10, dia útil): ${analysis.groupsOutsideWindow}`)
  lines.push('')

  lines.push('## Rodadas e grupos por dia (cadência esperada: ~5 min com dado novo)')
  lines.push('')
  lines.push(
    ...table(
      ['Dia', 'Sem.', 'Útil', 'Rodadas', 'Grupos', 'Processos', 'Linhas', 'Intervalo mediano (min)', 'Maior intervalo (min)'],
      analysis.perDay.map((day) => [
        day.day,
        WEEKDAYS[new Date(Date.UTC(Number(day.day.slice(0, 4)), Number(day.day.slice(5, 7)) - 1, Number(day.day.slice(8, 10)))).getUTCDay()],
        day.businessDay ? 'sim' : 'não',
        day.rounds,
        day.groups,
        day.processes,
        day.rows,
        fmt(day.medianGapMin),
        fmt(day.maxGapMin),
      ])
    )
  )
  lines.push('')
  lines.push('### Por hora do dia (todos os dias)')
  lines.push('')
  lines.push(...table(['Hora', 'Rodadas', 'Grupos'], analysis.perHour.map((hour) => [`${hour.hour}h`, hour.rounds, hour.groups])))
  lines.push('')

  lines.push('## Linhas por campo e por status')
  lines.push('')
  lines.push(
    ...table(
      ['Campo', 'Total', 'sombra', 'aplicado', 'editado_a_mao', '(outro)'],
      Object.entries(analysis.rows.byField).map(([field, stats]) => [field, stats.total, stats.sombra, stats.aplicado, stats.editado_a_mao, stats['(outro)']])
    )
  )
  lines.push('')
  lines.push(`- Grupos por modo: ${JSON.stringify(analysis.rows.byMode)}`)
  lines.push(
    `- Editado à mão: ${analysis.manualEdits.rows} linha(s) (${pct(analysis.manualEdits.rowShare)}); ${analysis.manualEdits.docs} processo(s); ${analysis.manualEdits.docsWithTwoOrMoreFields} com 2+ campos editados à mão.`
  )
  lines.push(
    '- Conflito entre itens do mesmo processo: o campo em conflito é omitido, então o log NÃO o registra; veja o snapshot de conflitos abaixo e o contador `processesConflicted` da última rodada.'
  )
  lines.push('')

  lines.push('## Conflito entre itens do mesmo processo (snapshot de agora, não histórico)')
  lines.push('')
  if (!analysis.conflicts) {
    lines.push('- Indisponível: vínculos/itens não lidos (limitação do relatório; o log não registra conflito).')
  } else {
    const conflicts = analysis.conflicts
    lines.push(`- Processos vinculados: ${conflicts.linkedProcesses}; com algum campo em conflito: ${conflicts.processesWithConflict}; com 2+ campos em conflito: ${conflicts.processesWithTwoOrMoreConflicts}.`)
    lines.push(`- Por campo: ETD ${conflicts.byGroup.etd}; ETA ${conflicts.byGroup.eta}; navio/viagem ${conflicts.byGroup.vessel}; DUIMP ${conflicts.byGroup.di}.`)
  }
  lines.push('')

  lines.push('## Histograma de deltaDays (ETD, ETA, registro da DUIMP)')
  lines.push('')
  lines.push(...table(['Faixa (dias)', 'Linhas'], Object.entries(analysis.deltaHistogram).map(([bucket, count]) => [bucket, count])))
  lines.push('')

  const size = analysis.groupSize
  lines.push('## Tamanho dos grupos e teto 20 x 20')
  lines.push('')
  lines.push(`- Maior grupo: ${size.maxRowsInGroup} linha(s) (teto ${size.rowCap}); grupos no teto de linhas: ${size.groupsAtRowCap}.`)
  lines.push(`- Maior histórico de um processo: ${size.maxGroupsInDoc} grupo(s) (teto ${size.groupCap}); no teto: ${size.docsAtGroupCap}; com >= ${size.nearGroupCap}: ${size.docsNearGroupCap}.`)
  if (size.docsAtGroupCap > 0) lines.push('- Processos no teto perderam os grupos mais antigos: a cobertura de dias deles é parcial.')
  lines.push(`- Linhas por grupo: ${JSON.stringify(size.rowsPerGroupHistogram)}`)
  lines.push('')

  lines.push('## Oscilação (A→B→A)')
  lines.push('')
  lines.push(`- ${analysis.oscillation.oscillatingPairs} de ${analysis.oscillation.fieldPairs} campos (${pct(analysis.oscillation.ratio)}).`)
  for (const example of analysis.oscillation.examples) lines.push(`  - processo ${example.processHash}, campo ${example.field}`)
  lines.push('')

  lines.push('## Anomalias (processo por hash curto)')
  lines.push('')
  const listed = analysis.anomalies.slice(0, MAX_LISTED)
  lines.push(
    ...table(
      ['Tipo', 'Processo (hash)', 'Campo', 'Delta (dias)', 'Rodada', 'Explicada'],
      listed.map((item) => [item.kind, item.processHash, fmt(item.field), fmt(item.deltaDays), fmt(item.at || null), item.explained ? 'sim' : 'não'])
    )
  )
  if (analysis.anomalies.length > listed.length) lines.push('', `... mais ${analysis.anomalies.length - listed.length} anomalia(s).`)
  lines.push('')

  lines.push('## Documentos malformados')
  lines.push('')
  lines.push(`- Total: ${analysis.malformed.length}; que o normalizador do front rejeitaria: ${analysis.docsRejectedByFront}.`)
  for (const item of analysis.malformed.slice(0, MAX_LISTED)) {
    lines.push(`  - processo ${item.processHash}${item.frontRejected ? ' (rejeitado pelo front)' : ''}: ${item.reasons.join(', ')}`)
  }
  if (analysis.malformed.length > MAX_LISTED) lines.push(`  - ... mais ${analysis.malformed.length - MAX_LISTED}.`)
  lines.push('')

  lines.push('## Meta da última rodada (erpFupSync/latest)')
  lines.push('')
  if (!meta.present) {
    lines.push('- Meta ausente.')
  } else {
    lines.push(`- outcome: ${fmt(meta.outcome)}; hubStatus: ${fmt(meta.hubStatus)}`)
    lines.push(`- processErrors: ${fmt(meta.processErrors)} (código: ${fmt(meta.processErrorCode)}); hookPending: ${fmt(meta.hookPending)}${meta.hookPendingDataAsOf ? ` desde ${meta.hookPendingDataAsOf}` : ''}`)
    lines.push(`- histórico: processErrorsTotal ${fmt(meta.processErrorsTotal)}; último erro ${fmt(meta.lastProcessErrorAt)}; contador desde ${fmt(meta.processErrorsSince)}`)
    lines.push(`- processesLinked: ${fmt(meta.processesLinked)}; processesUpdated: ${fmt(meta.processesUpdated)}; processesConflicted: ${fmt(meta.processesConflicted)}`)
    lines.push(`- último dataAsOf do Hub: ${fmt(meta.lastGoodHubSyncedAt)}; idade na referência: ${fmt(meta.hubAgeMinutes)} min${meta.inBusinessHours ? ' (horário comercial)' : ' (fora do horário comercial: referência = fim da última janela)'}`)
    lines.push(`- checkedAt: ${fmt(meta.checkedAt)}; syncedAt: ${fmt(meta.syncedAt)}`)
  }
  lines.push('')
  return lines.join('\n')
}

// ---------------------------------------------------------------------------------------------------------------------
// CLI (so' roda quando o arquivo e' o ponto de entrada; importar o modulo nao toca em nada).
// ---------------------------------------------------------------------------------------------------------------------

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function insideDirectory(target, directory) {
  const fold = process.platform === 'win32' ? (value) => value.toLowerCase() : (value) => value
  const relative = path.relative(fold(directory), fold(target))
  // Fora do diretorio = o 1o componente do relativo e' exatamente `..` (ou outro disco: caminho absoluto). Uma pasta
  // chamada `..foo` DENTRO do repositorio tambem comeca com `..` no texto, mas e' dentro.
  return relative === '' || (relative.split(/[\\/]/)[0] !== '..' && !path.isAbsolute(relative))
}

// Resolve `--out` e RECUSA (lanca) caminho dentro do repositorio (relatorio nunca vai para o repo publico). Considera
// o caminho real da pasta de destino (symlink/junction) alem do caminho textual.
export function resolveOutputPath(out, repoRoot = REPO_ROOT) {
  const target = path.resolve(String(out ?? ''))
  if (String(out ?? '').trim() === '') throw new Error('--out sem caminho')
  const candidates = [target]
  let probe = path.dirname(target)
  while (!fs.existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe)
  if (fs.existsSync(probe)) candidates.push(path.join(fs.realpathSync(probe), path.relative(probe, target)))
  const roots = [path.resolve(repoRoot)]
  if (fs.existsSync(repoRoot)) roots.push(fs.realpathSync(repoRoot))
  for (const candidate of candidates) {
    for (const root of roots) {
      if (insideDirectory(candidate, root)) throw new Error('--out dentro do repositório é recusado; use uma pasta fora dele')
    }
  }
  return target
}

export function parseArgs(argv) {
  const parsed = { options: {}, out: null, project: FIREBASE_PROJECT_ID }
  const list = (value) => String(value ?? '').split(',').map((item) => item.trim()).filter(Boolean)
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    const value = argv[index + 1]
    const need = () => {
      if (value === undefined || value.startsWith('--')) throw new Error(`${flag} exige um valor`)
      index += 1
      return value
    }
    switch (flag) {
      case '--days': {
        const days = Number(need())
        if (!Number.isInteger(days) || days < 1 || days > 60) throw new Error('--days deve ser um inteiro entre 1 e 60')
        parsed.options.minBusinessDays = days
        break
      }
      case '--out':
        parsed.out = need()
        break
      case '--explained':
        parsed.options.explained = list(need())
        break
      case '--holidays': {
        const holidays = list(need())
        if (holidays.some((day) => !isValidIsoDate(day))) throw new Error('--holidays: use datas AAAA-MM-DD válidas')
        parsed.options.holidays = holidays
        break
      }
      case '--process-errors': {
        const count = Number(need())
        if (!Number.isInteger(count) || count < 0) throw new Error('--process-errors deve ser um inteiro >= 0')
        parsed.options.processErrorsInPeriod = count
        break
      }
      case '--project':
        parsed.project = need()
        break
      default:
        throw new Error(`opção desconhecida: ${flag}`)
    }
  }
  return parsed
}

// Leitura (Admin SDK via ADC). So' `.get()` / `.count().get()`: nenhuma escrita.
async function readFirestore(project) {
  const { applicationDefault, getApps, initializeApp } = await import('firebase-admin/app')
  const { getFirestore } = await import('firebase-admin/firestore')
  if (getApps().length === 0) initializeApp({ credential: applicationDefault(), projectId: project })
  const db = getFirestore()

  const snapshot = await db.collection(UPDATES_COLLECTION).get()
  const updates = snapshot.docs.map((item) => ({ id: item.id, data: item.data() }))
  const metaSnapshot = await db.collection(SYNC_COLLECTION).doc(SYNC_DOC).get()
  const syncMeta = metaSnapshot.exists ? metaSnapshot.data() : null
  let linkedProcesses = null
  try {
    linkedProcesses = (await db.collection(LINKS_COLLECTION).count().get()).data().count
  } catch {
    linkedProcesses = null
  }
  // Snapshot de conflito (informativo): vinculos e itens ATUAIS, so' leitura. Falhou -> o relatorio diz "indisponivel".
  let conflicts = null
  try {
    const hints = (await db.collection(LINKS_COLLECTION).select('shipment.items').get()).docs.map((item) => ({ id: item.id, data: item.data() }))
    const items = (await db.collection(ITEMS_COLLECTION).select('row', 'active').get()).docs.map((item) => ({ id: item.id, data: item.data() }))
    conflicts = analyzeConflictSnapshot({ hints, items })
  } catch {
    conflicts = null
  }
  return { updates, syncMeta, linkedProcesses, conflicts }
}

// Nunca deixa excecao escapar com stack/dados: so' o codigo curto e o nome do erro. `deps` so' para teste.
export async function main(argv = process.argv.slice(2), { read = readFirestore, now = () => new Date() } = {}) {
  try {
    let parsed
    let outPath = null
    try {
      parsed = parseArgs(argv)
      if (parsed.out !== null) outPath = resolveOutputPath(parsed.out)
    } catch (error) {
      console.error(`Uso inválido: ${error.message}`)
      return 2
    }

    let data
    try {
      data = await read(parsed.project)
    } catch (error) {
      // Nunca o objeto inteiro (pode trazer caminho de credencial): so' codigo e mensagem curta.
      console.error(`Falha ao ler o Firestore (${String(error?.code ?? 'erro')}): ${String(error?.message ?? '').slice(0, 200)}`)
      return 3
    }

    const analysis = analyzeShadowLog({ ...data, now: now(), options: parsed.options })
    const report = formatReportMarkdown(analysis)
    console.log(report)
    if (outPath !== null) {
      fs.mkdirSync(path.dirname(outPath), { recursive: true })
      fs.writeFileSync(outPath, report, 'utf8')
      console.error(`Relatório gravado em ${outPath}`)
    }
    return analysis.verdict === 'PRONTO' ? 0 : 1
  } catch (error) {
    // Falha inesperada (analise, texto, gravacao do arquivo): sem stack, sem mensagem (pode carregar dado).
    console.error(`Falha inesperada (${String(error?.code ?? error?.name ?? 'erro').slice(0, 40)}).`)
    return 3
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main()
    .then((code) => {
      process.exitCode = code
    })
    .catch(() => {
      console.error('Falha inesperada.')
      process.exitCode = 3
    })
}
