// Previsão do Controle (Consolidada sem processo, montada a partir dos pedidos do DBCorp). Módulo PURO: sem React, sem
// Firestore e sem relógio (`todayKey` e `createId` entram por parâmetro). Segue o padrão de `buildControlFromProcess`
// (`processToControl.js`) e NÃO lê preço nenhum: o preço entra depois, pelo "Preencher com o DBCorp" da aba Itens.
import { foldText } from '../erp/erpText'
import { normalizeComparableText } from '../processes/processStatus'
import { CONTROL_MAX_ITEMS, CONTROL_MAX_PACKING_LIST, buildPrevisionControlId } from './controlModel'
import { controlReferenceDate } from './controlEngine'
import { isValidDateKey } from './controlTariffs'
import { refreshExistingTariffs, requiredTariffTables, selectTariffsForKind } from './processToControl'

export const CON_PREFIXES = ['CON CN', 'CON DG', 'CON TW']

const MAX_NAME_LENGTH = 40
const MAX_REF_LENGTH = 120
const MAX_PO_LENGTH = 60
const MAX_POD_LENGTH = 60
const MAX_SUPPLIER_LENGTH = 80
const MAX_DESCRIPTION_LENGTH = 300
const MAX_ORDER_NUMBER_LENGTH = 20
const IOF_LABEL = 'IOF (3,5%)'
const BLOCKING_CODES = ['sem-tarifas', 'itens-demais', 'nome-invalido', 'sem-pedidos']

function text(value) {
  return String(value ?? '').trim()
}

function collapseSpaces(value) {
  return text(value).replace(/\s+/g, ' ')
}

function yearSuffixOf(todayKey) {
  const match = /^(\d{4})-\d{2}-\d{2}$/.exec(text(todayKey))
  return match ? match[1].slice(2) : ''
}

// "CON CN" + 907 + "2026-11-30" -> "CON CN 907-26". Prefixo fora da lista, número fora de 1–999 ou data inválida -> ''.
export function buildConName(prefix, number, todayKey) {
  const digits = String(number ?? '').trim()
  const year = yearSuffixOf(todayKey)
  if (!CON_PREFIXES.includes(prefix) || !/^\d{1,3}$/.test(digits) || Number(digits) < 1 || year === '') return ''
  return `${prefix} ${digits.padStart(3, '0')}-${year}`
}

function nameOf(entry) {
  return [entry?.processRef, entry?.sheetName, entry?.name]
}

// Próximo número livre do prefixo no ano de `todayKey`: maior número já usado em `processRef`/`sheetName` dos controles
// e em `name` dos processos, mais 1, com 3 dígitos ("001" quando não há nenhum). Trava em "999".
export function suggestNextConNumber(prefix, { controls = [], processes = [], todayKey } = {}) {
  const year = yearSuffixOf(todayKey)
  const pattern = new RegExp(`^${foldText(prefix).replace(/[^A-Z0-9 ]/g, '')} (\\d{3})-${year}\\b`)
  let highest = 0
  for (const entry of [...(Array.isArray(controls) ? controls : []), ...(Array.isArray(processes) ? processes : [])]) {
    for (const candidate of nameOf(entry)) {
      const match = year === '' ? null : pattern.exec(foldText(candidate))
      if (match) highest = Math.max(highest, Number(match[1]))
    }
  }
  return String(Math.min(highest + 1, 999)).padStart(3, '0')
}

// Nome já usado por um controle (`processRef`/`sheetName`) ou por um processo de Chegadas (`name`).
// -> { kind: 'controle' | 'processo', id, ref } | null
export function findNameConflict(name, { controls = [], processes = [] } = {}) {
  const wanted = normalizeComparableText(collapseSpaces(name))
  if (wanted === '') return null
  const same = (value) => normalizeComparableText(collapseSpaces(value)) === wanted

  for (const control of Array.isArray(controls) ? controls : []) {
    if ([control?.processRef, control?.sheetName].some(same)) {
      return { kind: 'controle', id: text(control.id ?? control.processId), ref: text(control.processRef) || text(control.sheetName) }
    }
  }
  for (const process of Array.isArray(processes) ? processes : []) {
    if (same(process?.name)) return { kind: 'processo', id: text(process.id), ref: text(process.name) }
  }
  return null
}

// Itens da Previsão a partir dos pedidos escolhidos. Amostra entra como `excludedFromCost` (sem valor comercial).
// `existing` (opcional) = itens que já estão na lista: os `id` deles não se repetem e `order` continua depois do último.
function itemsFromOrders(orders, createId, existing = []) {
  const items = []
  const seen = new Set(existing.map((entry) => entry?.id))
  for (const order of orders) {
    for (const entry of order.items ?? []) {
      const itemId = text(entry.itemId) || createId()
      const id = `d-${itemId}`.slice(0, 128)
      if (seen.has(id)) continue
      seen.add(id)
      const item = {
        id,
        order: existing.length + items.length,
        po: text(order.poRef).slice(0, MAX_PO_LENGTH),
        description: text(entry.commercialName).slice(0, MAX_DESCRIPTION_LENGTH),
        qtyKg: Number.isFinite(entry.quantityKg) && entry.quantityKg >= 0 ? entry.quantityKg : 0,
        source: 'dbcorp',
      }
      if (text(entry.pedido)) item.orderNumber = text(entry.pedido).slice(0, MAX_ORDER_NUMBER_LENGTH)
      if (text(entry.sqCode)) item.sqCode = text(entry.sqCode).slice(0, MAX_PO_LENGTH)
      if (text(order.exporter)) item.supplier = text(order.exporter).slice(0, MAX_SUPPLIER_LENGTH)
      if (order.isSample === true) item.excludedFromCost = true
      items.push(item)
    }
  }
  return items
}

// Destino único dos pedidos (comparado sem acento nem caixa); mais de um, ou nenhum -> ''.
function singleDestination(orders) {
  const destinations = new Map()
  for (const order of orders) {
    const value = text(order.destination)
    if (value !== '' && !destinations.has(foldText(value))) destinations.set(foldText(value), value)
  }
  return destinations.size === 1 ? [...destinations.values()][0].slice(0, MAX_POD_LENGTH) : ''
}

// Previsão nova (sem autoria), que passa em validateControlDraft: `processId: null`, status `previsao`, só CONSOLIDADO,
// FOB, origem SHANGHAI (implícita), ETD previsto em `draft.etd` (opcional). Tarifas pela vigência do ETD previsto ou de hoje.
// warnings: 'sem-tarifas', 'itens-demais', 'nome-invalido', 'sem-pedidos' (os quatro bloqueiam), 'sem-tarifa:<t>',
// 'vigencia-anterior', 'sem-ptax'. -> { control, warnings, blocked }
export function buildPrevisionFromOrders({ name, etdKey, orders, tariffDocs = [], ptax = null, todayKey, createId }) {
  const cleanName = collapseSpaces(name)
  const list = Array.isArray(orders) ? orders : []
  const items = itemsFromOrders(list, createId)
  const warnings = []
  const block = (code) => {
    if (!warnings.includes(code)) warnings.push(code)
  }

  if (cleanName === '' || cleanName.length > MAX_NAME_LENGTH || buildPrevisionControlId(cleanName) === null) block('nome-invalido')
  if (list.length === 0 || items.length === 0) block('sem-pedidos')
  if (items.length > CONTROL_MAX_ITEMS) block('itens-demais')
  if (!Array.isArray(tariffDocs) || tariffDocs.length === 0) block('sem-tarifas')

  const pod = singleDestination(list)
  const draft = {}
  if (isValidDateKey(etdKey)) draft.etd = etdKey
  if (pod) draft.pod = pod

  const kind = 'CONSOLIDADO'
  const selection = selectTariffsForKind(tariffDocs, kind, false, controlReferenceDate({ draft }, todayKey))
  for (const warning of selection.warnings) block(warning)
  if (!warnings.includes('sem-tarifas')) {
    for (const table of requiredTariffTables(kind, false)) {
      if (!selection.tariffs[table]) block(`sem-tarifa:${table}`)
    }
  }

  const control = {
    schemaVersion: 1,
    processId: null,
    processRef: cleanName.slice(0, MAX_REF_LENGTH),
    sheetName: cleanName,
    status: 'previsao',
    kind,
    dangerousGoods: false,
    incoterm: 'FOB',
    items,
    draft,
    tariffs: selection.tariffs,
    packingList: list.slice(0, CONTROL_MAX_PACKING_LIST).map((order) => ({
      id: createId(),
      po: text(order.poRef).slice(0, MAX_PO_LENGTH),
      netKg: null,
      grossKg: null,
      pkgs: null,
      plt: null,
      cbm: null,
    })),
    operationalCosts: [{ key: 'iof', label: IOF_LABEL, currency: 'USD', basis: 'shipment', value: null }],
    insurance: { mode: 'auto' },
    source: 'portal',
  }
  if (pod) control.pod = pod

  if (ptax && typeof ptax.rate === 'number' && ptax.rate > 0) {
    control.ptax = {
      rate: ptax.rate,
      quotedAt: ptax.quotedAt ?? null,
      source: ptax.source ?? 'bcb',
      marginPct: selection.tariffs.cambio?.values?.ptaxMarginPct ?? 0,
    }
  } else {
    block('sem-ptax')
  }

  return { control, warnings, blocked: warnings.some((code) => BLOCKING_CODES.includes(code)) }
}

// "Adicionar pedidos" na edição da Previsão (F6): devolve `items` com os itens dos pedidos escolhidos NO FIM, no mesmo
// formato de `buildPrevisionFromOrders` (origem `dbcorp`, amostra `excludedFromCost`, sem preço). `order` segue sequencial
// depois do último item e um item cujo `id` já está na lista não entra de novo. Não muta os argumentos nem corta no limite
// de itens: quem chama confere `CONTROL_MAX_ITEMS`. Os pedidos já usados em outros controles quem esconde é
// `listConsolidationOrders`. Sem pedidos (ou só itens repetidos) devolve a MESMA lista.
export function appendOrdersToItems(items, orders, createId) {
  const current = Array.isArray(items) ? items : []
  const added = itemsFromOrders(Array.isArray(orders) ? orders : [], createId, current)
  return added.length === 0 ? current : [...current, ...added]
}

// ETD previsto editável (P7). `target` = o controle ou a sessão de edição (qualquer objeto com `draft` e `tariffs`);
// devolve uma cópia rasa com `draft.etd` trocado (vazio ou inválido apaga a chave e volta a valer `todayKey`) e as
// tabelas de tarifa NÃO fixadas (`pinned`) escolhidas de novo pela vigência da nova data. PTAX e margem não mudam:
// ficam no controle. Sem `tariffDocs` só a data muda. Não muta o argumento.
export function setPrevisionEtd(target, etdKey, { tariffDocs = null, todayKey } = {}) {
  const draft = { ...(target?.draft ?? {}) }
  if (isValidDateKey(etdKey)) draft.etd = etdKey
  else delete draft.etd

  const next = { ...target, draft }
  if (Array.isArray(tariffDocs) && tariffDocs.length > 0) {
    next.tariffs = refreshExistingTariffs(target?.tariffs, tariffDocs, controlReferenceDate({ draft }, todayKey))
  }
  return next
}
