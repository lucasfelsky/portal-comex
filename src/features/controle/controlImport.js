// Prévia e decisões da importação da planilha de controles (C4.2). Módulo PURO: sem React, sem Firestore, sem `xlsx` e sem
// relógio. Embrulha a saída de `parseControlSheet` (inalterado): referência completa, vínculo com Chegadas, tipo
// confirmado pelo processo, casamento dos itens com o processo e com o FUP do DBCorp. Nada é gravado aqui.
//
// Decisões da tela (`decisions`), todas opcionais (sem decisão vale a sugestão):
//   { sheets: { [aba]: { ref: 'celula' | 'po' | 'digitar' | 'ignorar', typed: string, conflict: 'historico' | 'ignorar' } },
//     values: { [`${aba}|${itemId}|${campo}`]: 'fup' } }   // 'planilha' (ausente) é o padrão
import { normalizeComparableText } from '../processes/processStatus'
import { CONTROL_MAX_ITEMS, buildHistoricControlId, validateControlDraft } from './controlModel'
import { parseControlSheet } from './controlSheetParser'
import { compareItemWithFup, matchFupLine } from './fup/fupPrices'
import { processToControl } from './processToControl'

const MAX_REF_LENGTH = 120
const LINKABLE_KINDS = ['FCL', 'LCL', 'AEREO']
const FAMILY = { FCL: 'fcl', CONSOLIDADO: 'fcl', LCL: 'lcl', AEREO: 'lcl' }
const FIELD_LABELS = { priceUsd: 'Preço', ncm: 'NCM', iiPct: 'II', ipiPct: 'IPI' }

export const IMPORT_REF_LABELS = {
  celula: 'Usar o nome da célula',
  po: 'Corrigir pelo PO',
  digitar: 'Digitar a referência…',
  ignorar: 'Ignorar a aba',
}

const norm = (value) => normalizeComparableText(String(value ?? '')).trim()
const text = (value) => String(value ?? '').trim()
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value)

function uniqueProcess(processes, matcher) {
  const found = (Array.isArray(processes) ? processes : []).filter(matcher)
  return found.length === 1 ? found[0] : null
}

// Regras de referência (decisão 8), nesta ordem:
//  (a) Q17 casa com o `name` de um processo -> vincula (sem ajuste);
//  (b) a PO da 1ª linha casa com um processo (só FCL/LCL/Aéreo) -> "Corrigir pelo PO" + vínculo;
//  (c) Q17 igual à PO da 1ª linha -> "Usar o nome da célula" (histórico, sem ajuste);
//  (d) Q17 diferente da PO -> ajuste, sugestão "Corrigir pelo PO";
//  (e) Q17 vazio -> "Corrigir pelo PO"; sem PO o admin digita ou ignora.
// -> { status: 'ok' | 'ajuste', suggested: 'celula' | 'po' | 'digitar', process, options: string[], message }
export function suggestProcessRef({ q17, firstItemPo, kind, processes }) {
  const cell = text(q17)
  const po = text(firstItemPo)
  const byName = cell ? uniqueProcess(processes, (process) => norm(process.name) === norm(cell)) : null
  if (byName) return { status: 'ok', suggested: 'celula', process: byName, options: ['celula', 'ignorar'], message: '' }

  const byPo =
    po && kind !== 'CONSOLIDADO'
      ? uniqueProcess(
          processes,
          (process) => LINKABLE_KINDS.includes(process.category) && (norm(process.name) === norm(po) || norm(process.processNumber) === norm(po))
        )
      : null
  if (byPo) {
    return {
      status: 'ajuste',
      suggested: 'po',
      process: byPo,
      options: ['po', 'ignorar'],
      message: `O nome da célula não casa com Chegadas. O Portal vincula ao processo ${byPo.name} pelo PO da primeira linha.`,
    }
  }

  // Consolidado: a referência é a da célula ("CON CN 901-26", no padrão sintético), nunca a PO de uma das linhas (são várias POs).
  if (cell && kind === 'CONSOLIDADO') return { status: 'ok', suggested: 'celula', process: null, options: ['celula', 'digitar', 'ignorar'], message: '' }
  if (cell && po && norm(cell) === norm(po)) return { status: 'ok', suggested: 'celula', process: null, options: ['celula', 'digitar', 'ignorar'], message: '' }
  if (cell && !po) return { status: 'ok', suggested: 'celula', process: null, options: ['celula', 'digitar', 'ignorar'], message: '' }
  if (cell) {
    return {
      status: 'ajuste',
      suggested: 'po',
      process: null,
      options: ['po', 'celula', 'digitar', 'ignorar'],
      message: `Nome diferente do PO. O Portal propõe ${po} (PO da primeira linha).`,
    }
  }
  if (po) {
    return {
      status: 'ajuste',
      suggested: 'po',
      process: null,
      options: ['po', 'digitar', 'ignorar'],
      message: `Sem nome na aba. O Portal propõe ${po} (PO da primeira linha).`,
    }
  }
  return { status: 'ajuste', suggested: 'digitar', process: null, options: ['digitar', 'ignorar'], message: 'Sem nome na aba e sem PO na primeira linha: digite a referência ou ignore a aba.' }
}

// Casa os itens da aba com os do processo por (PO, descrição) normalizados, só com candidato único. A PO da aba pode ser
// a do item do processo ou o próprio nome do processo (FCL/LCL/Aéreo). Item casado vira `source: 'chegadas'` +
// `processItemId`, mantendo TODOS os valores da aba; sem par fica `source: 'planilha'` (ou, com `keepUnpairedSource`, a `source`
// que o item já tinha: o vínculo da Previsão deixa o item sem par como "DBCorp").
// -> { items, paired, unpaired, processWithoutPair }
export function pairSheetItemsWithProcess(items, processSnapshot, { processName = '', keepUnpairedSource = false } = {}) {
  const candidates = Array.isArray(processSnapshot?.items) ? processSnapshot.items : []
  const used = new Set()
  let paired = 0
  const next = (Array.isArray(items) ? items : []).map((item) => {
    const itemPo = norm(item.po)
    const itemDescription = norm(item.description)
    const found = candidates
      .map((candidate, position) => ({ candidate, position }))
      .filter(
        ({ candidate, position }) =>
          !used.has(position) &&
          norm(candidate.description) === itemDescription &&
          (norm(candidate.po) === itemPo || (processName !== '' && norm(processName) === itemPo))
      )
    if (found.length !== 1) return keepUnpairedSource ? { ...item } : { ...item, source: 'planilha' }
    used.add(found[0].position)
    paired += 1
    return { ...item, source: 'chegadas', processItemId: found[0].candidate.processItemId }
  })
  return { items: next, paired, unpaired: next.length - paired, processWithoutPair: Math.max(0, candidates.length - paired) }
}

// Preço do FUP só onde a planilha não tem preço (J vazio = 0 no parser) e o item não é "sem valor comercial";
// as divergências (preço, NCM, II, IPI) ficam para decisão item a item (padrão: valor da planilha).
// -> { items, stats: { matched, filled, ambiguous, withoutMatch }, divergences, warnings }
function evaluateFup(sheetName, items, fupIndex) {
  const result = { items, stats: { matched: 0, filled: 0, ambiguous: 0, withoutMatch: 0 }, divergences: [], warnings: [] }
  const hasFup = Boolean(fupIndex) && fupIndex.pedidos.size > 0
  result.items = items.map((item) => {
    const priceEmpty = item.excludedFromCost !== true && (!isNumber(item.priceUsd) || item.priceUsd === 0)
    let updated = { ...item }
    if (hasFup) {
      const match = matchFupLine(item, fupIndex)
      const label = [item.description || 'item sem nome', item.po].filter(Boolean).join(' · ')
      if (match.status === 'sem-par') {
        result.stats.withoutMatch += 1
      } else if (match.status === 'ambiguo') {
        result.stats.ambiguous += 1
        result.divergences.push({ key: `${sheetName}|${item.id}|ambiguo`, sheetName, itemId: item.id, field: 'ambiguo', label, sheet: null, fup: null })
      } else {
        result.stats.matched += 1
        const { line } = match
        if (priceEmpty) {
          if (line.currency === 'USD' && isNumber(line.priceFob) && line.priceFob > 0) {
            updated = { ...updated, priceUsd: line.priceFob, priceSource: 'fup' }
            result.stats.filled += 1
          } else if (line.currency === 'BRL') {
            result.warnings.push({ sheetName, itemId: item.id, code: 'preco-em-reais' })
          }
        }
        for (const difference of compareItemWithFup(item.excludedFromCost === true || priceEmpty ? { ...item, priceUsd: undefined } : item, line)) {
          result.divergences.push({ key: `${sheetName}|${item.id}|${difference.field}`, sheetName, itemId: item.id, field: difference.field, label, sheet: difference.sheet, fup: difference.fup })
        }
      }
    }
    if (updated.priceSource === undefined && updated.excludedFromCost !== true && isNumber(updated.priceUsd) && updated.priceUsd > 0) {
      updated.priceSource = 'planilha'
    }
    return updated
  })
  return result
}

// Linha da prévia de UMA aba. `parsed` = saída de `parseControlSheet`; `q17` = célula Q17 crua.
export function buildImportRow({ parsed, sheetName, q17 = '', processes = [], existingIds = new Set(), fupIndex = null }) {
  const control = parsed.control
  const firstItemPo = text(control.items.find((item) => text(item.po))?.po)
  const ref = suggestProcessRef({ q17, firstItemPo, kind: control.kind, processes })
  const process = ref.process
  const fup = evaluateFup(sheetName, control.items, fupIndex)
  const rest = { ...control }
  delete rest.items
  const row = {
    sheetName,
    historicId: buildHistoricControlId(sheetName),
    layout: parsed.layout,
    parsedKind: control.kind,
    q17: text(q17),
    firstItemPo,
    ref,
    process: process ? { id: process.id, name: process.name, category: process.category } : null,
    kindConflict: false,
    base: rest,
    items: fup.items,
    linkedItems: null,
    itemStats: { total: control.items.length, matchedFup: fup.stats.matched, filled: fup.stats.filled, ambiguous: fup.stats.ambiguous, paired: 0, unpaired: 0, processWithoutPair: 0 },
    divergences: fup.divergences,
    warnings: fup.warnings,
    notes: parsed.notes ?? [],
    processAlreadyHasControl: false,
  }
  if (process) {
    row.kindConflict = FAMILY[process.category] !== undefined && FAMILY[process.category] !== (parsed.layout === 'LCL' ? 'lcl' : 'fcl')
    row.processAlreadyHasControl = existingIds.has(process.id)
    const pairing = pairSheetItemsWithProcess(fup.items, processToControl(process), { processName: process.name })
    row.linkedItems = pairing.items
    Object.assign(row.itemStats, { paired: pairing.paired, unpaired: pairing.unpaired, processWithoutPair: pairing.processWithoutPair })
  }
  return row
}

// `processId` é obrigatória e vale null no histórico: é a única chave que não sai quando vazia.
function omitEmpty(control) {
  const next = {}
  for (const [key, value] of Object.entries(control)) {
    if (key === 'processId' || (value !== null && value !== undefined && value !== '')) next[key] = value
  }
  return next
}

function applyValueDecisions(row, items, values) {
  return items.map((item) => {
    let updated = item
    for (const divergence of row.divergences) {
      if (divergence.itemId !== item.id || divergence.field === 'ambiguo') continue
      if (values?.[divergence.key] !== 'fup') continue
      updated = { ...updated, [divergence.field]: divergence.fup }
      if (divergence.field === 'priceUsd') updated.priceSource = 'fup'
    }
    return updated
  })
}

// Resolve UMA linha com as decisões. -> { sheetName, mode, id, processId, processRef, kind, control, reason, errors, ... }
// mode: 'vincular' | 'historico' | 'ja-importado' | 'duplicada' | 'ignorada' | 'erro' | 'pendente'
function resolveRow(row, decision, takenIds, existingIds) {
  // "Ignorar a aba" vale por cima de tudo, mas o motivo (erro, conflito, referência) continua na linha para a tela.
  const ignored = decision?.ref === 'ignorar' || decision?.conflict === 'ignorar'
  const core = resolveCore(row, ignored ? { values: decision?.values } : decision, takenIds, existingIds)
  return ignored ? { ...core, mode: 'ignorada', control: null } : core
}

function resolveCore(row, decision, takenIds, existingIds) {
  const base = { sheetName: row.sheetName, mode: 'pendente', id: null, processId: null, processRef: '', kind: row.parsedKind, control: null, reason: null, errors: [] }

  let linked = Boolean(row.process)
  if (linked && row.kindConflict) {
    if (decision?.conflict === 'historico') linked = false
    else {
      // Reimportar: se o controle desta aba já existe (como vinculado ou como histórico), não há o que decidir.
      const existingId = [row.process.id, row.historicId].find((candidate) => candidate && existingIds.has(candidate))
      if (existingId) return { ...base, mode: 'ja-importado', id: existingId, processRef: row.process.name }
      return { ...base, reason: 'conflito-de-tipo' }
    }
  }

  let id
  let processRef
  let items
  let kind = row.parsedKind
  if (linked) {
    id = row.process.id
    processRef = row.process.name
    kind = row.process.category
    items = row.linkedItems
  } else {
    id = row.historicId
    const action = decision?.ref ?? row.ref.suggested
    processRef = action === 'digitar' ? text(decision?.typed) : action === 'po' ? row.firstItemPo : action === 'celula' ? row.q17 : ''
    if (processRef === '') return { ...base, reason: 'referencia-vazia' }
    if (processRef.length > MAX_REF_LENGTH) return { ...base, reason: 'referencia-longa' }
    items = row.items
  }
  if (!id) return { ...base, mode: 'erro', errors: ['Não foi possível montar o id do controle.'] }
  const common = { ...base, id, processId: linked ? id : null, processRef, kind }

  if (existingIds.has(id)) return { ...common, mode: 'ja-importado' }
  if (takenIds.has(id)) return { ...common, mode: 'duplicada' }

  const finalItems = applyValueDecisions(row, items, decision?.values)
  if (finalItems.length > CONTROL_MAX_ITEMS) return { ...common, mode: 'erro', errors: [`Máximo de ${CONTROL_MAX_ITEMS} itens por controle.`] }
  const control = omitEmpty({
    ...row.base,
    processId: linked ? id : null,
    processRef,
    status: linked ? 'andamento' : 'historico',
    kind,
    source: 'planilha',
    items: finalItems.map((item, index) => ({ ...item, order: index })),
  })
  const check = validateControlDraft(control)
  if (!check.valid) return { ...common, mode: 'erro', errors: check.errors }
  return { ...common, mode: linked ? 'vincular' : 'historico', control }
}

// Prévia: uma linha por aba de controle + KPIs. `blocked: 'sem-tarifas'` quando `controlTariffs` está vazia (sem
// vigências a planilha não casa o `tariffId`): bloqueia tudo.
export function buildImportPreview({ sheets, processes = [], existingIds = new Set(), fupIndex = null, tariffDocs = [], extras = {} }) {
  const rows = []
  const failures = []
  for (const sheet of sheets ?? []) {
    try {
      const parsed = parseControlSheet({ sheetName: sheet.sheetName, cell: sheet.cell, dateFromSerial: sheet.dateFromSerial, tariffDocs })
      const q17 = sheet.cell('Q17')?.v
      rows.push(buildImportRow({ parsed, sheetName: sheet.sheetName, q17: q17 === undefined || q17 === null ? '' : String(q17), processes, existingIds, fupIndex }))
    } catch (error) {
      failures.push({ sheetName: sheet.sheetName, message: error?.message ?? 'Aba ilegível.' })
    }
  }
  const byKind = { FCL: 0, CONSOLIDADO: 0, LCL: 0, AEREO: 0 }
  let items = 0
  let matched = 0
  for (const row of rows) {
    if (row.parsedKind in byKind) byKind[row.parsedKind] += 1
    items += row.itemStats.total
    matched += row.itemStats.matchedFup
  }
  return {
    rows,
    failures,
    blocked: Array.isArray(tariffDocs) && tariffDocs.length > 0 ? null : 'sem-tarifas',
    hasFup: Boolean(fupIndex) && fupIndex.pedidos.size > 0,
    kpis: {
      controls: rows.length + failures.length,
      byKind,
      items,
      matchedFup: matched,
      prazos: extras.prazos?.rows ?? 0,
      prazosSinceYear: extras.prazos?.sinceYear ?? null,
      lavagens: extras.lavacao?.rows ?? 0,
      models: extras.models ?? 0,
    },
    existingIds: [...existingIds],
  }
}

// Aplica as decisões. -> { rows, controls, pending: [{ sheetName, reason }], counts }
// `controls` só tem o que será CRIADO (vinculados e históricos válidos, sem chave opcional nula).
// Bloqueiam o "Confirmar": referência vazia, conflito de tipo, aba com erro não ignorada e tarifas vazias.
export function applyImportDecisions(preview, decisions = {}) {
  const existing = new Set(preview.existingIds ?? [])
  const taken = new Set()
  const rows = []
  const pending = []
  for (const row of preview.rows) {
    const resolved = resolveRow(row, { ...(decisions.sheets?.[row.sheetName] ?? {}), values: decisions.values }, taken, existing)
    if (resolved.mode === 'vincular' || resolved.mode === 'historico') taken.add(resolved.id)
    if (resolved.mode === 'pendente') pending.push({ sheetName: row.sheetName, reason: resolved.reason })
    if (resolved.mode === 'erro') pending.push({ sheetName: row.sheetName, reason: 'aba-com-erro' })
    rows.push(resolved)
  }
  for (const failure of preview.failures ?? []) pending.push({ sheetName: failure.sheetName, reason: 'aba-com-erro' })
  if (preview.blocked) pending.push({ sheetName: '', reason: preview.blocked })
  const count = (mode) => rows.filter((row) => row.mode === mode).length
  return {
    rows,
    controls: rows.filter((row) => row.control).map((row) => row.control),
    pending,
    counts: {
      create: rows.filter((row) => row.control).length,
      linked: count('vincular'),
      historic: count('historico'),
      alreadyImported: count('ja-importado'),
      duplicated: count('duplicada'),
      ignored: count('ignorada'),
      errors: count('erro'),
    },
  }
}

export function describePending(pending) {
  return pending.length === 1 ? 'Resolva 1 pendência antes de confirmar.' : `Resolva ${pending.length} pendências antes de confirmar.`
}

export function describeImportButton({ controls, fupPedidos }) {
  if (controls > 0 && fupPedidos > 0) return `Confirmar importação de ${controls} ${controls === 1 ? 'controle' : 'controles'} e do FUP (${fupPedidos} ${fupPedidos === 1 ? 'pedido' : 'pedidos'})`
  if (controls > 0) return `Confirmar importação de ${controls} ${controls === 1 ? 'controle' : 'controles'}`
  return `Confirmar importação do FUP (${fupPedidos} ${fupPedidos === 1 ? 'pedido' : 'pedidos'})`
}

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`

// Resumo final. result = { controls: { created, skipped } | null, ignored, fup: { written, unchanged } | null }
export function describeImportResult(result) {
  const parts = []
  if (result.controls) {
    parts.push(
      `${plural(result.controls.created, 'controle criado', 'controles criados')}, ${plural(result.controls.skipped, 'já existia', 'já existiam')}, ${plural(result.ignored ?? 0, 'aba ignorada', 'abas ignoradas')}.`
    )
  }
  if (result.fup) parts.push(`FUP: ${plural(result.fup.written, 'pedido gravado', 'pedidos gravados')}, ${result.fup.unchanged} sem mudança.`)
  return parts.join(' ')
}

export const IMPORT_FIELD_LABELS = FIELD_LABELS
