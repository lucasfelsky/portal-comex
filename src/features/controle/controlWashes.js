// Modelo das lavagens de contêiner do Controle (C5.1): status, ids, validação do cliente, leitura da aba LAVAÇÃO da
// planilha, KPIs e busca. Módulo PURO (sem React, sem Firestore, sem `xlsx` e sem relógio). Espelhado em
// `firestore.rules` (isValidControlWash); a paridade é testada em tests/unit/controlWashesRulesParity.test.js. As rules
// só validam o shape do doc, os tetos, a autoria e a trava de `revision`.
import { normalizeComparableText } from '../processes/processStatus'
import { isValidDateKey } from './controlTariffs'

export const CONTROL_WASH_SCHEMA_VERSION = 1

// Ordem e tons do mock-up v6 (`LSTAT`). `key` é o que vai para o documento.
export const CONTROL_WASH_STATUSES = [
  { key: 'devolucao-pendente', label: 'Devolução pendente', tone: 'danger' },
  { key: 'isencao-solicitada', label: 'Isenção solicitada', tone: 'info' },
  { key: 'termo-enviado', label: 'Termo e comprovante enviados', tone: 'info' },
  { key: 'nf-recebida', label: 'NF recebida', tone: 'warn' },
  { key: 'enviado-pagamento', label: 'Enviado para pagamento', tone: 'warn' },
  { key: 'pago', label: 'Pago', tone: 'ok' },
  { key: 'isento', label: 'Isento', tone: 'ok' },
  { key: 'sem-lavacao', label: 'Devolvida sem lavação', tone: '' },
]
export const CONTROL_WASH_STATUS_KEYS = CONTROL_WASH_STATUSES.map((status) => status.key)

// `auto` = criada pela devolução do vazio no processo; `planilha` = linha da aba LAVAÇÃO; `manual` = "Nova lavação".
export const CONTROL_WASH_ORIGINS = ['auto', 'planilha', 'manual']

// As 19 chaves do documento (hasOnly das rules) e as 11 obrigatórias (hasAll das rules).
export const CONTROL_WASH_FIELDS = [
  'schemaVersion',
  'revision',
  'origin',
  'processId',
  'containerId',
  'processRef',
  'unit',
  'returnedAt',
  'amountBrl',
  'paidAt',
  'status',
  'notes',
  'returnRemoved',
  'createdAt',
  'createdById',
  'createdByName',
  'updatedAt',
  'updatedById',
  'updatedByName',
]
export const CONTROL_WASH_REQUIRED_FIELDS = [
  'schemaVersion',
  'revision',
  'origin',
  'processRef',
  'unit',
  'status',
  'createdAt',
  'createdById',
  'updatedAt',
  'updatedById',
  'updatedByName',
]
// Preenchidos pelo repositório na gravação (serverTimestamp, uid): `validateWash` não os exige nem os aceita da tela.
export const CONTROL_WASH_AUTHORING_FIELDS = ['revision', 'createdAt', 'createdById', 'createdByName', 'updatedAt', 'updatedById', 'updatedByName']

export const CONTROL_WASH_MAX_ID = 200
export const CONTROL_WASH_MAX_PROCESS_ID = 128
export const CONTROL_WASH_MAX_CONTAINER_ID = 64
export const CONTROL_WASH_MAX_PROCESS_REF = 120
export const CONTROL_WASH_MAX_UNIT = 20
export const CONTROL_WASH_MAX_NOTES = 500
export const CONTROL_WASH_MAX_AMOUNT = 1000000
export const CONTROL_WASH_HISTORIC_ID_PATTERN = /^hist-[a-z0-9-]{1,80}$/
export const CONTROL_WASH_MANUAL_ID_PATTERN = /^man-[A-Za-z0-9]{20}$/

const HISTORIC_BODY_MAX = 80
const text = (value) => String(value ?? '').trim()
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value)
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

export function washStatusLabel(key) {
  return CONTROL_WASH_STATUSES.find((status) => status.key === key)?.label ?? String(key ?? '')
}

// `${processId}__${containerId}` (id determinístico: 1 lavação por contêiner do processo) ou null (vazio, ou acima dos
// tetos de processId (128), containerId (64) e do id (200)).
export function buildAutoWashId(processId, containerId) {
  const process = text(processId)
  const container = text(containerId)
  if (process === '' || container === '') return null
  if (process.length > CONTROL_WASH_MAX_PROCESS_ID || container.length > CONTROL_WASH_MAX_CONTAINER_ID) return null
  const id = `${process}__${container}`
  return id.length <= CONTROL_WASH_MAX_ID ? id : null
}

// Id das linhas da aba LAVAÇÃO: `hist-<slug da unidade>-<aaaammdd|sd>`; em colisão com `used` (Set de ids) ganha -2, -3...
export function buildHistoricWashId(unit, returnedAt, used = new Set()) {
  const slug =
    text(unit)
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'sem-unidade'
  const day = isValidDateKey(returnedAt) ? returnedAt.replace(/-/g, '') : 'sd'
  const suffixRoom = 4 // "-99" e folga
  const body = `${slug.slice(0, HISTORIC_BODY_MAX - day.length - 1 - suffixRoom).replace(/-+$/g, '')}-${day}`
  let id = `hist-${body}`
  for (let attempt = 2; used.has(id); attempt += 1) id = `hist-${body}-${attempt}`
  return id
}

// Valida uma lavação como a tela a monta (sem os campos de autoria, que o repositório preenche).
// -> { valid, errors: string[] }. Espelha as rules.
export function validateWash(wash) {
  const errors = []
  if (!isPlainObject(wash)) return { valid: false, errors: ['Lavação inválida.'] }

  const allowed = new Set(CONTROL_WASH_FIELDS)
  for (const key of Object.keys(wash)) {
    if (!allowed.has(key)) errors.push(`Campo desconhecido: ${key}.`)
  }
  for (const key of CONTROL_WASH_REQUIRED_FIELDS) {
    if (CONTROL_WASH_AUTHORING_FIELDS.includes(key)) continue
    if (!(key in wash)) errors.push(`Campo obrigatório ausente: ${key}.`)
  }
  if (wash.schemaVersion !== CONTROL_WASH_SCHEMA_VERSION) errors.push('schemaVersion deve ser 1.')
  if (!CONTROL_WASH_ORIGINS.includes(wash.origin)) errors.push('Origem inválida.')
  if (!CONTROL_WASH_STATUS_KEYS.includes(wash.status)) errors.push('Status inválido.')

  const optionalText = (key, max, label) => {
    if (wash[key] != null && !(typeof wash[key] === 'string' && wash[key].length <= max)) errors.push(`${label} inválido (até ${max} caracteres).`)
  }
  if (typeof wash.processRef !== 'string' || wash.processRef.length > CONTROL_WASH_MAX_PROCESS_REF) {
    errors.push(`Referência do processo deve ter até ${CONTROL_WASH_MAX_PROCESS_REF} caracteres.`)
  }
  if (typeof wash.unit !== 'string' || wash.unit.trim() === '' || wash.unit.length > CONTROL_WASH_MAX_UNIT) {
    errors.push(`Unidade deve ter de 1 a ${CONTROL_WASH_MAX_UNIT} caracteres.`)
  }
  optionalText('processId', CONTROL_WASH_MAX_PROCESS_ID, 'Processo')
  optionalText('containerId', CONTROL_WASH_MAX_CONTAINER_ID, 'Contêiner')
  optionalText('notes', CONTROL_WASH_MAX_NOTES, 'Observação')

  if (wash.origin === 'auto') {
    if (typeof wash.processId !== 'string' || typeof wash.containerId !== 'string' || buildAutoWashId(wash.processId, wash.containerId) === null) {
      errors.push('Lavação automática precisa de processId e containerId válidos.')
    }
  }
  for (const key of ['returnedAt', 'paidAt']) {
    if (wash[key] != null && !(typeof wash[key] === 'string' && isValidDateKey(wash[key]))) errors.push(`${key === 'returnedAt' ? 'Data de devolução' : 'Data de pagamento'} deve ser AAAA-MM-DD.`)
  }
  if (wash.amountBrl != null && !(isNumber(wash.amountBrl) && wash.amountBrl >= 0 && wash.amountBrl <= CONTROL_WASH_MAX_AMOUNT)) {
    errors.push(`Valor deve ficar entre 0 e ${CONTROL_WASH_MAX_AMOUNT}.`)
  }
  if (wash.returnRemoved != null && typeof wash.returnRemoved !== 'boolean') errors.push('returnRemoved deve ser booleano.')
  return { valid: errors.length === 0, errors }
}

// Id coerente com a origem (o que as rules exigem do id do documento). -> boolean
export function isValidWashId(washId, wash) {
  if (typeof washId !== 'string' || washId === '') return false
  if (wash?.origin === 'auto') return washId === buildAutoWashId(wash.processId, wash.containerId)
  if (wash?.origin === 'planilha') return CONTROL_WASH_HISTORIC_ID_PATTERN.test(washId)
  if (wash?.origin === 'manual') return CONTROL_WASH_MANUAL_ID_PATTERN.test(washId)
  return false
}

// Texto da coluna STATUS da planilha -> chave (regra `lavKey` do mock-up). -> { key, known }
function statusFromText(value) {
  const upper = normalizeComparableText(text(value)).toUpperCase()
  if (upper.startsWith('TERMO')) return { key: 'termo-enviado', known: true }
  if (upper === 'ISENTO') return { key: 'isento', known: true }
  if (upper.startsWith('ISEN')) return { key: 'isencao-solicitada', known: true }
  if (upper.startsWith('NF')) return { key: 'nf-recebida', known: true }
  if (upper.startsWith('ENVIADO')) return { key: 'enviado-pagamento', known: true }
  if (upper.startsWith('PAGO')) return { key: 'pago', known: true }
  if (upper.startsWith('DEVOLU')) return { key: 'devolucao-pendente', known: true }
  if (upper.startsWith('UNIDADE')) return { key: 'sem-lavacao', known: true }
  return { key: 'termo-enviado', known: false }
}

// Texto desconhecido cai em "Termo e comprovante enviados", como no mock-up.
export function mapSheetWashStatus(value) {
  return statusFromText(value).key
}

const WASH_SHEET_COLUMNS = {
  returnedAt: 'DATA DE DEV.',
  unit: 'UNIDADE',
  processRef: 'PROCESSO',
  amountBrl: 'VALOR',
  paidAt: 'DATA DE PAG.',
  status: 'STATUS',
  notes: 'OBSERVACAO',
}
const headerKey = (value) => normalizeComparableText(text(value)).toUpperCase().replace(/\s+/g, ' ')
const pad = (number) => String(number).padStart(2, '0')

// Serial do Excel, "dd/mm/aaaa" ou "aaaa-mm-dd" -> 'YYYY-MM-DD' | '' (vazio) | null (inválida).
function readDate(value, dateFromSerial) {
  if (value === undefined || value === null || text(value) === '') return ''
  if (typeof value === 'number') {
    const parts = typeof dateFromSerial === 'function' ? dateFromSerial(value) : null
    if (!parts || !Number.isInteger(parts.y)) return null
    const key = `${parts.y}-${pad(parts.m)}-${pad(parts.d)}`
    return isValidDateKey(key) ? key : null
  }
  const raw = text(value)
  let match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw)
  if (match) {
    const key = `${match[3]}-${match[2]}-${match[1]}`
    return isValidDateKey(key) ? key : null
  }
  match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  return match && isValidDateKey(raw) ? raw : null
}

// Aba LAVAÇÃO (matriz com cabeçalho nas 5 primeiras linhas) -> lavações `origin: 'planilha'` (rascunhos, sem autoria).
// Linha sem unidade é descartada e contada. Valor em texto, negativo ou acima do teto vira aviso e fica vazio; data
// inválida vira aviso e fica vazia. `dateFromSerial(n)` -> { y, m, d } (XLSX.SSF.parse_date_code, vem do chamador).
// -> { washes: [{ id, ...campos }], warnings: [{ code, rowNumber }], stats: { rows, parsed, withoutUnit, withoutReturnDate, withPayment, byStatus } }
export function parseWashSheet(matrix, { dateFromSerial } = {}) {
  const rows = Array.isArray(matrix) ? matrix : []
  let headerIndex = -1
  let columns = {}
  for (let index = 0; index < Math.min(5, rows.length); index += 1) {
    const found = {}
    ;(Array.isArray(rows[index]) ? rows[index] : []).forEach((cell, position) => {
      const key = headerKey(cell)
      for (const [field, header] of Object.entries(WASH_SHEET_COLUMNS)) {
        if (key === header && !(field in found)) found[field] = position
      }
    })
    if ('unit' in found && 'status' in found) {
      headerIndex = index
      columns = found
      break
    }
  }
  if (headerIndex < 0) throw new Error('Não achei o cabeçalho da aba LAVAÇÃO (UNIDADE e STATUS) nas 5 primeiras linhas.')

  const washes = []
  const warnings = []
  const used = new Set()
  const stats = { rows: 0, parsed: 0, withoutUnit: 0, withoutReturnDate: 0, withPayment: 0, byStatus: {} }
  const cell = (row, field) => (field in columns ? row[columns[field]] : undefined)

  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const row = rows[index]
    if (!Array.isArray(row) || row.every((value) => text(value) === '')) continue
    stats.rows += 1
    const rowNumber = index + 1
    const warn = (code) => warnings.push({ code, rowNumber })

    const unit = text(cell(row, 'unit')).slice(0, CONTROL_WASH_MAX_UNIT)
    if (unit === '') {
      stats.withoutUnit += 1
      continue
    }
    const returnedAt = readDate(cell(row, 'returnedAt'), dateFromSerial)
    if (returnedAt === null) warn('data_devolucao_invalida')
    const paidAt = readDate(cell(row, 'paidAt'), dateFromSerial)
    if (paidAt === null) warn('data_pagamento_invalida')
    const status = statusFromText(cell(row, 'status'))
    if (!status.known && text(cell(row, 'status')) !== '') warn('status_desconhecido')

    const wash = {
      id: buildHistoricWashId(unit, returnedAt || '', used),
      schemaVersion: CONTROL_WASH_SCHEMA_VERSION,
      origin: 'planilha',
      processRef: text(cell(row, 'processRef')).slice(0, CONTROL_WASH_MAX_PROCESS_REF),
      unit,
      status: status.key,
    }
    used.add(wash.id)
    if (returnedAt) wash.returnedAt = returnedAt
    else stats.withoutReturnDate += 1
    if (paidAt) {
      wash.paidAt = paidAt
      stats.withPayment += 1
    }
    const amount = cell(row, 'amountBrl')
    if (isNumber(amount)) {
      if (amount >= 0 && amount <= CONTROL_WASH_MAX_AMOUNT) wash.amountBrl = amount
      else warn('valor_fora_do_limite')
    } else if (text(amount) !== '') {
      warn('valor_em_texto')
    }
    const notes = text(cell(row, 'notes')).slice(0, CONTROL_WASH_MAX_NOTES)
    if (notes !== '') wash.notes = notes

    stats.byStatus[wash.status] = (stats.byStatus[wash.status] ?? 0) + 1
    stats.parsed += 1
    washes.push(wash)
  }
  return { washes, warnings, stats }
}

// KPIs da tela (mock-up): contêineres (desde o 1º ano com devolução e os do ano de `todayKey`), valor total, isentos,
// pagamento registrado e linhas sem data de devolução. `todayKey` ('YYYY-MM-DD') vem do chamador (o módulo não lê o relógio).
export function washKpis(washes, todayKey = '') {
  const list = Array.isArray(washes) ? washes : []
  const years = list.map((wash) => (isValidDateKey(wash.returnedAt) ? Number(wash.returnedAt.slice(0, 4)) : null)).filter((year) => year !== null)
  const currentYear = isValidDateKey(todayKey) ? Number(todayKey.slice(0, 4)) : null
  return {
    containers: list.length,
    sinceYear: years.length > 0 ? Math.min(...years) : null,
    currentYear,
    inCurrentYear: currentYear === null ? 0 : years.filter((year) => year === currentYear).length,
    totalBrl: list.reduce((sum, wash) => sum + (isNumber(wash.amountBrl) ? wash.amountBrl : 0), 0),
    exempt: list.filter((wash) => wash.status === 'isento').length,
    withPayment: list.filter((wash) => Boolean(wash.paidAt)).length,
    withoutReturnDate: list.filter((wash) => !wash.returnedAt).length,
  }
}

// Busca sem acento e sem caixa em unidade, processo e observação; `status` 'all' (ou vazio) não filtra.
export function filterWashes(washes, { query = '', status = 'all' } = {}) {
  const term = normalizeComparableText(String(query ?? '')).trim()
  return (Array.isArray(washes) ? washes : []).filter((wash) => {
    if (status && status !== 'all' && wash.status !== status) return false
    if (term === '') return true
    return normalizeComparableText([wash.unit, wash.processRef, wash.notes].filter(Boolean).join(' ')).includes(term)
  })
}

// Valor digitado na tela ("1.500,50", "1500.5", "R$ 1.500", "1.234"): vazio vale "sem valor". Ponto isolado entre
// grupos de 3 dígitos é milhar ("1.234" = 1234); vírgula é decimal. -> { valid, value: number | null }
export function parseWashAmount(input) {
  const raw = String(input ?? '')
    .replace(/R\$/gi, '')
    .replace(/\s+/g, '')
  if (raw === '') return { valid: true, value: null }
  if (!/^\d[\d.,]*$/.test(raw)) return { valid: false, value: null }
  let normalized
  if (raw.includes(',')) {
    const [whole, decimals, ...rest] = raw.split(',')
    if (rest.length > 0 || !/^(\d+|\d{1,3}(\.\d{3})+)$/.test(whole) || !/^\d+$/.test(decimals)) return { valid: false, value: null }
    normalized = `${whole.replace(/\./g, '')}.${decimals}`
  } else if (/^\d{1,3}(\.\d{3})+$/.test(raw)) {
    normalized = raw.replace(/\./g, '')
  } else if (/^\d+(\.\d+)?$/.test(raw)) {
    normalized = raw
  } else {
    return { valid: false, value: null }
  }
  const value = Math.round(Number(normalized) * 100) / 100
  if (!Number.isFinite(value) || value < 0 || value > CONTROL_WASH_MAX_AMOUNT) return { valid: false, value: null }
  return { valid: true, value }
}

// Processo de Chegadas cujo `name` é igual (sem acento e sem caixa) à referência da linha; só vale se for ÚNICO.
export function matchWashProcess(processRef, processes) {
  const wanted = normalizeComparableText(text(processRef)).trim()
  if (wanted === '') return null
  const found = (Array.isArray(processes) ? processes : []).filter(
    (process) => process && typeof process.id === 'string' && process.id !== '' && normalizeComparableText(text(process.name)).trim() === wanted
  )
  return found.length === 1 && found[0].id.length <= CONTROL_WASH_MAX_PROCESS_ID ? found[0] : null
}

// A planilha guarda a observação em MAIÚSCULAS; na tela vira "Primeira maiúscula" (como o mock-up). Texto que já tem
// minúscula (digitado no Portal) aparece como foi escrito.
export function displayWashNote(note) {
  const value = text(note)
  if (value === '' || value !== value.toUpperCase()) return value
  const lower = value.toLowerCase()
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}
