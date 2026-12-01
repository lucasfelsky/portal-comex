// Pedidos a consolidar (Previsão do Controle). Módulo PURO: sem React, sem Firestore, sem relógio (`todayKey` entra por
// parâmetro) e sem `Date` a partir de texto. Recebe as linhas JÁ normalizadas do DBCorp (`normalizeErpItemRows`) e devolve
// 1 pedido por PO da REF `LCL - FOB SHANGHAI` ainda sem embarque. Do ERP só importa funções puras de agrupamento e de texto
// e só lê campos que o agrupamento já carrega: nenhuma coluna financeira (guarda D-2).
import { cleanCell, digitsOnly, foldText } from '../erp/erpText'
import { groupErpShipments } from '../erp/groupErpShipments'
import { isAwaitingConsolidation } from '../erp/reconcileErp'

const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, SEPT: 9, OCT: 10, NOV: 11, DEC: 12 }
const READINESS_WINDOW_DAYS = 183
const NO_READINESS = Object.freeze({ dateKey: null, label: '–' })
const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

function text(value) {
  return String(value ?? '').trim()
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

function daysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}

function isRealDay(year, month, day) {
  return Number.isInteger(year) && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month)
}

// Número de dias corridos (calendário civil), só aritmética: serve para distâncias entre datas.
function dayNumber(year, month, day) {
  const shiftedYear = month <= 2 ? year - 1 : year
  const era = Math.floor(shiftedYear / 400)
  const yearOfEra = shiftedYear - era * 400
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1
  return era * 146097 + yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear
}

function pad2(value) {
  return String(value).padStart(2, '0')
}

function parseDateKey(dateKey) {
  const match = DATE_KEY_PATTERN.exec(text(dateKey))
  if (!match) return null
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  return isRealDay(year, month, day) ? { year, month, day } : null
}

// Prontidão do DBCorp (texto livre). "DEC 04TH" -> a data do ano mais próximo de `todayKey` (janela de ±6 meses);
// "WITH PO 902-26" -> "junto com a PO 902-26"; o resto (inclusive vazio) -> "–".
// -> { dateKey: 'YYYY-MM-DD' | null, label }
export function parseReadiness(value, todayKey) {
  const folded = foldText(value)
  if (folded === '') return NO_READINESS

  const withPo = /^WITH PO\s+(\S.*)$/.exec(folded)
  if (withPo) return { dateKey: null, label: `junto com a PO ${withPo[1]}` }

  const dated = /^([A-Z]{3,4})\.?\s+(\d{1,2})\s*(?:ST|ND|RD|TH)?$/.exec(folded)
  const today = parseDateKey(todayKey)
  if (!dated || !today || !MONTHS[dated[1]]) return NO_READINESS

  const month = MONTHS[dated[1]]
  const day = Number(dated[2])
  const todayNumber = dayNumber(today.year, today.month, today.day)
  let best = null
  for (const year of [today.year - 1, today.year, today.year + 1]) {
    if (!isRealDay(year, month, day)) continue
    const distance = Math.abs(dayNumber(year, month, day) - todayNumber)
    if (distance <= READINESS_WINDOW_DAYS && (best === null || distance < best.distance)) best = { year, distance }
  }
  if (best === null) return NO_READINESS
  return { dateKey: `${best.year}-${pad2(month)}-${pad2(day)}`, label: `${pad2(day)}/${pad2(month)}` }
}

// Fornecedor pelo prefixo da PO: "ALFA SEA 901-26" -> "ALFA". Sem o marcador, a PO sem o número final.
export function supplierKeyOf(poRef) {
  const folded = foldText(poRef)
  const marked = /^(.*?)\s+(?:SEA|AIR|SAMPLE|COURIER)\b/.exec(folded)
  if (marked) return marked[1].trim()
  return folded.replace(/\s+\d+-\d+(?:\.\d+)?$/, '').trim()
}

export function isSampleOrder(poRef) {
  return /\bSAMPLE\b/.test(foldText(poRef))
}

function roundKg(value) {
  return Math.round(value * 1000) / 1000
}

function finiteKg(value) {
  return Number.isFinite(value) && value > 0 ? value : 0
}

// Soma sem amostra, contagem de pedidos sem amostra e fornecedores distintos (amostra conta como fornecedor).
// -> { orderCount, kg, supplierCount }
export function summarizeSelection(orders) {
  const list = Array.isArray(orders) ? orders : []
  const suppliers = new Set()
  let orderCount = 0
  let kg = 0
  for (const order of list) {
    if (order.supplierKey) suppliers.add(order.supplierKey)
    if (order.isSample) continue
    orderCount += 1
    kg += finiteKg(order.totalKg)
  }
  return { orderCount, kg: roundKg(kg), supplierCount: suppliers.size }
}

export function formatKgBr(value) {
  return Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 1 })
}

// Prontidão do pedido a partir das linhas da mesma PO: com datas, vale a MAIS TARDIA (o pedido só está pronto quando
// o último item estiver); sem data, o 1º texto "junto com a PO"; senão "–".
function readinessOfRows(rows, todayKey) {
  const parsed = [...new Set(rows.map((row) => cleanCell(row.readinessText)).filter(Boolean))].map((value) => parseReadiness(value, todayKey))
  const dated = parsed.filter((entry) => entry.dateKey !== null).sort((a, b) => (a.dateKey < b.dateKey ? 1 : a.dateKey > b.dateKey ? -1 : 0))
  if (dated.length > 0) return dated[0]
  return parsed.find((entry) => entry.label !== NO_READINESS.label) ?? NO_READINESS
}

// Pedidos já ocupados por itens de QUALQUER controle: PO completa normalizada (foldText) ou PEDIDO (dígitos, não vazio). NUNCA só os dígitos da PO: fornecedores diferentes repetem o número no mesmo ano. -> { byPo, byPedido }
function indexOccupied(controls) {
  const byPo = new Map()
  const byPedido = new Map()
  for (const control of Array.isArray(controls) ? controls : []) {
    const ref = text(control?.processRef) || text(control?.sheetName) || text(control?.id)
    for (const item of Array.isArray(control?.items) ? control.items : []) {
      const poKey = foldText(item?.po)
      if (poKey !== '' && !byPo.has(poKey)) byPo.set(poKey, ref)
      const pedidoKey = digitsOnly(item?.orderNumber)
      if (pedidoKey !== '' && !byPedido.has(pedidoKey)) byPedido.set(pedidoKey, ref)
    }
  }
  return { byPo, byPedido }
}

function compareText(a, b) {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

function compareOrders(a, b) {
  const aDate = a.readiness.dateKey
  const bDate = b.readiness.dateKey
  if (aDate !== bDate) {
    if (aDate === null) return 1
    if (bDate === null) return -1
    return compareText(aDate, bDate)
  }
  return compareText(foldText(a.poRef), foldText(b.poRef)) || compareText(a.key, b.key)
}

// Pedidos a consolidar do DBCorp: só `LCL - FOB SHANGHAI` com estágio 0 (a regra `a_consolidar` da conciliação).
// `erpRows` = linhas de `normalizeErpItemRows`. Some o pedido cuja PO completa normalizada ou cujo PEDIDO (dígitos) já está em item de QUALQUER controle
// (volta sozinho quando o item sai do controle).
// order = { key, poRef, pedidos, exporter, supplierKey, isSample, readiness: { dateKey, label }, destination,
//           items: [{ itemId, pedido, sqCode, commercialName, quantityKg }], totalKg }
// -> { orders, hiddenCount, hiddenExampleRef }; o exemplo é o controle do 1º pedido escondido na ordem das chaves de embarque do
// `groupErpShipments` (kind|chave), não na ordem da lista exibida.
export function listConsolidationOrders(erpRows, { controls = [], todayKey } = {}) {
  const rows = Array.isArray(erpRows) ? erpRows : []
  const rowsByPo = new Map()
  for (const row of rows) {
    const key = foldText(row?.poRef)
    if (key === '') continue
    if (!rowsByPo.has(key)) rowsByPo.set(key, [])
    rowsByPo.get(key).push(row)
  }

  const occupied = indexOccupied(controls)
  const orders = []
  let hiddenCount = 0
  let hiddenExampleRef = ''

  for (const shipment of groupErpShipments(rows).shipments.filter(isAwaitingConsolidation)) {
    const poRef = cleanCell(shipment.orders[0]?.poRef) || shipment.key
    const pedidos = [...new Set(shipment.orders.map((order) => order.pedido).filter(Boolean))]

    const holder = occupied.byPo.get(foldText(poRef)) ?? pedidos.map((pedido) => occupied.byPedido.get(digitsOnly(pedido))).find((ref) => ref !== undefined)
    if (holder !== undefined) {
      hiddenCount += 1
      if (hiddenExampleRef === '') hiddenExampleRef = holder
      continue
    }

    const items = shipment.items.map((item) => ({
      itemId: item.itemId,
      pedido: item.pedido,
      sqCode: item.sqCode,
      commercialName: item.commercialName,
      quantityKg: finiteKg(item.quantityKg),
    }))
    const exporter = shipment.orders.map((order) => order.exporter).find(Boolean) ?? ''
    orders.push({
      key: shipment.key,
      poRef,
      pedidos,
      exporter,
      supplierKey: supplierKeyOf(poRef) || foldText(exporter),
      isSample: isSampleOrder(poRef),
      readiness: readinessOfRows(rowsByPo.get(shipment.key) ?? [], todayKey),
      destination: shipment.transport.destination,
      items,
      totalKg: roundKg(items.reduce((sum, item) => sum + item.quantityKg, 0)),
    })
  }

  orders.sort(compareOrders)
  return { orders, hiddenCount, hiddenExampleRef }
}
