// Registro automático dos prazos (C7). Módulo PURO: sem React, sem Firestore e sem relógio (`todayKey` vem de fora). Só LÊ o que o
// Portal já tem (draft do controle, índice de documentos do processo e a lista de documentos) e deriva a data de cada evento.
//
//   blApproval   <- "Draft do BL conferido": `control.draft.blConfirmedAt` (gravado ao salvar o packing list com os 4 valores batendo)
//   invPck       <- "Invoice e Packing List anexados" (P-C7-1): todos os espaços de Invoice e Packing List do processo preenchidos;
//                   a data é a do ÚLTIMO dos primeiros envios exigidos (Invoice com "contém o Packing List" cobre o espaço do PL)
//   cargoReport  <- "Relatório de Carga enviado": data do documento `cargoReport` mais antigo ainda presente
//   insuranceDocs: sem evento, continua manual
//
// Só se preenche prazo SEM registro (sem data, sem "não se aplica" e sem "desfeito"), e só com data de evento <= hoje.
import { getDocumentIndexFromDocuments, normalizeDocumentIndex, buildDocumentSlotKey, getPackingListSlotKeyForInvoice } from '../processes/processDocuments'
import { getProcessPurchaseOrders } from '../processes/purchaseOrders'
import { DEADLINE_AUTO_EVENT_BY_KEY } from './controlModel'
import { applyAutoDeadline } from './controlDeadlines'
import { isValidDateKey, toDateKey } from './controlTariffs'

export const AUTO_DEADLINE_EVENTS = DEADLINE_AUTO_EVENT_BY_KEY
export const AUTO_DEADLINE_KEYS = Object.keys(AUTO_DEADLINE_EVENTS)
export const AUTO_EVENT_LABELS = {
  draftConfirmed: 'Draft do BL conferido',
  invPckAttached: 'Invoice e Packing List anexados',
  cargoReportSent: 'Relatório de Carga enviado',
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

// Data LOCAL ('AAAA-MM-DD') de um instante (ISO, Date ou Timestamp). Nunca UTC: 28/11 às 23:30 em Brasília é 28/11, não 29/11.
function localDay(value) {
  const date = typeof value?.toDate === 'function' ? value.toDate() : new Date(value)
  return Number.isNaN(date.getTime()) ? null : toDateKey(date)
}

// O prazo aceita registro automático? (sem data, sem "não se aplica", sem "desfeito")
function isOpen(control, key) {
  const entry = control?.deadlines?.[key]
  if (!isPlainObject(entry)) return true
  return !entry.doneAt && entry.notApplicable !== true && entry.autoDismissed !== true
}

// Espaços de Invoice e Packing List que o processo exige: FCL/LCL/Aéreo = 1 de cada; CONSOLIDADO = 1 de cada por PO.
// Consolidado sem PO cadastrada -> [] (não dá para dizer que está tudo anexado).
function requiredInvPckSlots(process) {
  if (!process) return []
  if (process.category === 'CONSOLIDADO') {
    return getProcessPurchaseOrders(process).flatMap((order) => {
      const po = String(order?.po ?? '').trim()
      if (!po) return []
      return [buildDocumentSlotKey('invoice', { category: 'CONSOLIDADO', po }), buildDocumentSlotKey('packingList', { category: 'CONSOLIDADO', po })]
    })
  }
  return ['invoice', 'packingList']
}

function invPckAllPresent(process) {
  const slots = requiredInvPckSlots(process)
  const keys = normalizeDocumentIndex(process?.documentIndex).processSlotKeys
  // Índice legado (objeto sem a lista, `null`) = desconhecido: não gera evento.
  if (slots.length === 0 || !Array.isArray(keys)) return false
  const present = new Set(keys)
  return slots.every((slot) => present.has(slot))
}

function cargoReportPresent(process) {
  const keys = normalizeDocumentIndex(process?.documentIndex).processSlotKeys
  return Array.isArray(keys) && keys.includes('cargoReport')
}

// Só vale ler os documentos quando algum evento depende deles E já pode ter acontecido (índice do processo, que não custa leitura):
// evita ler a subcoleção à toa em cada abertura de /prazos.
export function needsDocuments(control, process) {
  if (!process || !control || control.status === 'historico' || !control.processId) return false
  return (isOpen(control, 'invPck') && invPckAllPresent(process)) || (isOpen(control, 'cargoReport') && cargoReportPresent(process))
}

// Data do primeiro envio de cada documento do espaço (`slot`): o mais antigo por `uploadedAt`; null se não há.
function firstUploadDay(documents, matches) {
  let best = null
  for (const document of documents) {
    if (!matches(document)) continue
    const day = localDay(document.uploadedAt)
    if (day !== null && (best === null || day < best)) best = day
  }
  return best
}

function invPckEvent(process, documents) {
  if (!invPckAllPresent(process)) return null
  const index = getDocumentIndexFromDocuments(documents).processSlotKeys
  let latest = null
  for (const slot of requiredInvPckSlots(process)) {
    if (!index.includes(slot)) return null
    const direct = firstUploadDay(documents, (document) => document?.slotKey === slot)
    // Packing List coberto por uma Invoice marcada "contém o Packing List": vale o envio dessa Invoice.
    const covered = firstUploadDay(
      documents,
      (document) => document?.type === 'invoice' && document?.alsoPackingList === true && getPackingListSlotKeyForInvoice(document.slotKey) === slot
    )
    const candidates = [direct, covered].filter((day) => day !== null)
    if (candidates.length === 0) return null
    const day = candidates.reduce((min, value) => (value < min ? value : min))
    if (latest === null || day > latest) latest = day
  }
  return latest
}

function cargoReportEvent(documents) {
  return firstUploadDay(documents, (document) => document?.type === 'cargoReport')
}

// -> { blApproval: 'AAAA-MM-DD' | null, invPck: ..., cargoReport: ... }. `documents` = lista de `listProcessDocuments` ([] se não lida).
export function readAutoEvents({ control, process = null, documents = [] } = {}) {
  const list = Array.isArray(documents) ? documents : []
  const blDay = control?.draft?.blConfirmedAt
  return {
    blApproval: typeof blDay === 'string' && isValidDateKey(blDay) ? blDay : null,
    invPck: process ? invPckEvent(process, list) : null,
    cargoReport: cargoReportEvent(list),
  }
}

// Preenche (doneAt + auto) só os prazos SEM registro cujo evento já aconteceu (data <= hoje). Idempotente.
// -> { deadlines, changed: [chaves] } (`deadlines` é o mesmo objeto quando nada muda)
export function planAutoDeadlines(control, events, todayKey) {
  let deadlines = control?.deadlines ?? {}
  const changed = []
  for (const key of AUTO_DEADLINE_KEYS) {
    const date = events?.[key]
    if (typeof date !== 'string' || !isValidDateKey(date) || !isValidDateKey(todayKey) || date > todayKey) continue
    if (!isOpen(control, key)) continue
    const next = applyAutoDeadline(deadlines, key, date)
    if (next !== deadlines) {
      deadlines = next
      changed.push(key)
    }
  }
  return { deadlines, changed }
}

// Há algum prazo com evento automático ainda aberto? (barato; decide se vale buscar o processo ao abrir o controle)
export function hasOpenAutoDeadline(control) {
  return AUTO_DEADLINE_KEYS.some((key) => isOpen(control, key))
}
