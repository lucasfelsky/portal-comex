// Edição de valores do controle (C3b): módulo PURO, sem React, sem Firestore e sem relógio (`createId` e as datas de
// referência entram por parâmetro). A sessão é uma cópia dos 5 campos de CONTROL_EDIT_FIELDS mais o texto digitado
// em cada célula; a prévia (`applyEditSession`) alimenta o motor sem tocar no controle carregado.
// Importa só o modelo, as tarifas e o motor (`selectControlTariffs`).
import {
  CONTROL_COST_BASES,
  CONTROL_CURRENCIES,
  CONTROL_EDIT_FIELDS,
  CONTROL_MAX_ITEMS,
  CONTROL_MAX_OPERATIONAL_COSTS,
  isPrevisionControl,
} from './controlModel'
import { selectControlTariffs } from './controlEngine'
import { buildTariffId, parsePtBrNumber } from './controlTariffs'

const MAX_LABEL_LENGTH = 80
const MAX_DESCRIPTION_LENGTH = 300
const IOF_KEY = 'iof'
const IOF_LABEL = 'IOF (3,5%)'

// Campos do item que vêm de Chegadas e não se editam no Controle (só no item manual).
const ITEM_LOCKED_FIELDS = ['po', 'sqCode', 'description', 'qtyKg']
const ITEM_FREE_FIELDS = ['priceUsd', 'ncm', 'iiPct', 'ipiPct', 'excludedFromCost']

const MSG_NUMBER = 'Informe um número maior ou igual a zero.'
const MSG_NCM = 'NCM deve ter 8 dígitos.'
const MSG_PERCENT = 'Use um percentual de 0 a 100.'
const MSG_QTY = 'Informe uma quantidade maior que zero.'
const MSG_SIGNED = 'Informe um número (use o sinal de menos para desconto).'

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function deepEqual(a, b) {
  if (a === b) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  return keysA.every((key) => Object.prototype.hasOwnProperty.call(b, key) && deepEqual(a[key], b[key]))
}

// ---------------------------------------------------------------------------------------------------------------
// Entrada pt-BR

// "-150,00" -> -150; "150" -> 150; inválido ou vazio -> null. Aceita o sinal de menos tipográfico (−).
export function parsePtBrSignedNumber(text) {
  if (typeof text === 'number') return Number.isFinite(text) ? text : null
  if (typeof text !== 'string') return null
  const trimmed = text.replace(/US\$/gi, '').trim()
  if (trimmed === '') return null
  const negative = /^[-−]/.test(trimmed)
  const parsed = parsePtBrNumber(negative ? trimmed.slice(1) : trimmed)
  if (parsed === null) return null
  return negative && parsed !== 0 ? -parsed : parsed
}

// "2916.12.90" -> "29161290"; 8 dígitos depois de tirar pontos, hífens e espaços; senão null.
export function normalizeNcm(text) {
  const digits = String(text ?? '').replace(/[.\-\s]/g, '')
  return /^\d{8}$/.test(digits) ? digits : null
}

function parseNonNegative(text) {
  return parsePtBrNumber(String(text ?? '').replace(/US\$/gi, ''))
}

// priceUsd | ncm | iiPct | ipiPct | qtyKg -> { value, error }. Vazio = sem valor (`value: null`), exceto quantidade.
export function parseItemField(field, text) {
  const raw = String(text ?? '').trim()
  if (field === 'ncm') {
    if (raw === '') return { value: null, error: null }
    const ncm = normalizeNcm(raw)
    return ncm === null ? { value: null, error: MSG_NCM } : { value: ncm, error: null }
  }
  if (field === 'qtyKg') {
    const qty = raw === '' ? null : parseNonNegative(raw)
    return qty !== null && qty > 0 ? { value: qty, error: null } : { value: null, error: MSG_QTY }
  }
  if (field === 'iiPct' || field === 'ipiPct') {
    if (raw === '') return { value: null, error: null }
    const pct = parseNonNegative(raw)
    return pct !== null && pct <= 100 ? { value: pct, error: null } : { value: null, error: MSG_PERCENT }
  }
  if (field === 'priceUsd') {
    if (raw === '') return { value: null, error: null }
    const price = parseNonNegative(raw)
    return price === null ? { value: null, error: MSG_NUMBER } : { value: price, error: null }
  }
  return { value: null, error: MSG_NUMBER }
}

const DISPLAY_DIGITS = {
  priceUsd: [2, 4],
  iiPct: [2, 2],
  ipiPct: [2, 2],
  qtyKg: [0, 3],
  costValue: [2, 2],
  freight: [2, 2],
  insurance: [2, 2],
  iof: [2, 2],
}

// Texto pt-BR que a célula mostra ao sair dela (preço de 2 a 4 casas, percentuais com 2, valores com 2).
export function formatEditValue(field, value) {
  if (value === null || value === undefined || value === '') return ''
  if (field === 'ncm') return String(value)
  const digits = DISPLAY_DIGITS[field]
  if (!digits || !isFiniteNumber(value)) return String(value)
  return value.toLocaleString('pt-BR', { minimumFractionDigits: digits[0], maximumFractionDigits: digits[1] })
}

// ---------------------------------------------------------------------------------------------------------------
// Sessão, prévia e patch

// -> { items, draft, operationalCosts, insurance, tariffs, texts: { [cellKey]: string } } (cópia profunda)
export function createEditSession(control) {
  return {
    items: clone(control?.items ?? []),
    draft: clone(control?.draft ?? {}),
    operationalCosts: clone(control?.operationalCosts ?? []),
    insurance: clone(control?.insurance),
    tariffs: clone(control?.tariffs ?? {}),
    texts: {},
    // Preço e origem de CADA item como vieram do controle: a origem ("manual", "fup"...) é decidida contra o ORIGINAL, não
    // contra o que a sessão tinha um instante atrás (C5.0). Chave interna: `buildEditPatch` e `applyEditSession` não a levam.
    originalItems: Object.fromEntries((control?.items ?? []).map((item) => [item.id, { priceUsd: item.priceUsd ?? null, priceSource: item.priceSource }])),
  }
}

// Controle de prévia para o motor e para a tela. Não muta `control` nem `session`.
export function applyEditSession(control, session) {
  const preview = {
    ...control,
    items: session.items,
    draft: session.draft,
    operationalCosts: session.operationalCosts,
    tariffs: session.tariffs,
  }
  if (session.insurance === undefined) delete preview.insurance
  else preview.insurance = session.insurance
  return preview
}

function cleanItem(item, index) {
  const next = {}
  for (const [key, value] of Object.entries(item)) {
    if (value === undefined || value === null || value === '') continue
    if (key === 'excludedFromCost' && value === false) continue
    next[key] = value
  }
  next.order = index
  return next
}

function cleanObject(source) {
  const next = {}
  for (const [key, value] of Object.entries(source ?? {})) {
    if (value !== undefined && value !== null) next[key] = value
  }
  return next
}

function cleanCost(cost) {
  const next = {}
  for (const [key, value] of Object.entries(cost)) {
    if (value !== undefined) next[key] = value
  }
  return next
}

function cleanInsurance(insurance) {
  if (!insurance) return undefined
  return insurance.mode === 'manual' ? { mode: 'manual', valueUsd: insurance.valueUsd } : { mode: insurance.mode }
}

function normalizeField(key, value) {
  if (key === 'items') return (value ?? []).map((item, index) => cleanItem(item, index))
  if (key === 'draft') return cleanObject(value)
  if (key === 'operationalCosts') return (value ?? []).map(cleanCost)
  if (key === 'insurance') return cleanInsurance(value)
  return clone(value ?? {})
}

// Patch só com as chaves de CONTROL_EDIT_FIELDS que mudaram (comparação profunda). `{}` quando nada mudou.
// Itens: `order` = índice e opcionais vazias OMITIDAS. `draft` vai inteiro (o map todo, não só o frete).
export function buildEditPatch(control, session) {
  const patch = {}
  for (const key of CONTROL_EDIT_FIELDS) {
    const before = normalizeField(key, control?.[key])
    const after = normalizeField(key, session?.[key])
    if (!deepEqual(before, after) && after !== undefined) patch[key] = after
  }
  return patch
}

// Datas do `draft`: mudar só elas (o ETD previsto da Previsão) não é mudança de "frete".
const DRAFT_DATE_FIELDS = ['etd', 'eta', 'ddl']

// Rótulo da seção `draft` pelo que mudou em relação ao `before` (o controle antes da edição): só datas -> "datas"; datas e outros
// campos -> "frete e datas"; sem `before` ou sem data alterada -> "frete" (como sempre foi).
function describeDraftSection(draft, before) {
  if (!before || typeof before !== 'object') return 'frete'
  const previous = before.draft && typeof before.draft === 'object' ? before.draft : {}
  const next = draft && typeof draft === 'object' ? draft : {}
  const changed = [...new Set([...Object.keys(previous), ...Object.keys(next)])].filter((field) => !deepEqual(previous[field], next[field]))
  const dates = changed.filter((field) => DRAFT_DATE_FIELDS.includes(field))
  if (dates.length === 0) return 'frete'
  return dates.length === changed.length ? 'datas' : 'frete e datas'
}

// Seções alteradas, em ordem fixa e sem valores (vai para a auditoria). `before` (opcional) = o controle antes da edição, para
// rotular a seção `draft` pelo que mudou. -> string[]
export function describeEditSections(patch, before = null) {
  const keys = patch && typeof patch === 'object' ? Object.keys(patch) : []
  const sections = []
  if (keys.includes('items')) sections.push('itens')
  if (keys.includes('draft')) sections.push(describeDraftSection(patch.draft, before))
  if (keys.includes('operationalCosts')) sections.push('custos operacionais')
  if (keys.includes('insurance')) sections.push('seguro')
  if (keys.includes('tariffs')) sections.push('tarifas')
  return sections
}

// ---------------------------------------------------------------------------------------------------------------
// Itens

// Imutável. Item de Chegadas só aceita preço, NCM, II, IPI e "sem valor comercial": PO, SQ, descrição e quantidade
// vêm do processo (recusa = devolve a MESMA lista). Valor vazio remove a chave opcional.
export function setItemField(items, index, field, value) {
  const item = items[index]
  if (!item) return items
  const isManual = item.source === 'manual'
  const allowed = isManual ? [...ITEM_FREE_FIELDS, ...ITEM_LOCKED_FIELDS] : ITEM_FREE_FIELDS
  if (!allowed.includes(field)) return items
  const next = { ...item }
  if (value === null || value === undefined || value === '' || (field === 'excludedFromCost' && value === false)) delete next[field]
  else next[field] = value
  return items.map((entry, position) => (position === index ? next : entry))
}

export function createManualItem(createId, order) {
  return { id: `m-${createId()}`, order, source: 'manual', po: '', description: '', qtyKg: null }
}

// Recusa (devolve a mesma lista) item que não é manual: o de Chegadas só sai pelo "Atualizar".
export function removeManualItem(items, index) {
  if (items[index]?.source !== 'manual') return items
  return items.filter((_, position) => position !== index).map((item, position) => ({ ...item, order: position }))
}

// Remove QUALQUER item (digitado, de Chegadas, da planilha ou do DBCorp), reordenando. Índice inexistente devolve a mesma
// lista. O item de Chegadas pode voltar no "Atualizar" pelo processo; quem chama pede a confirmação.
export function removeItem(items, index) {
  if (!Array.isArray(items) || index < 0 || index >= items.length) return items
  return items.filter((_, position) => position !== index).map((item, position) => ({ ...item, order: position }))
}

export function canAddItem(items) {
  return items.length < CONTROL_MAX_ITEMS
}

// ---------------------------------------------------------------------------------------------------------------
// Linhas de custo operacional

const FCL_LINES = [
  ['thc-destino-capatazia', 'THC destino (capatazia)', 'BRL', 'container'],
  ['isps-destino', 'ISPS (destino)', 'USD', 'container'],
  ['liberacao-bl-destino', 'Liberação do BL (destino)', 'BRL', 'shipment'],
  ['desconsolidacao', 'Desconsolidação', 'USD', 'container'],
  ['ser-e-psi', 'SER e PSI', 'USD', 'container'],
  ['trs', 'TRS', 'USD', 'container'],
  ['logistic-fee', 'Logistic fee', 'USD', 'container'],
  ['protection-fee', 'Protection fee', 'BRL', 'container'],
  ['bunker', 'Bunker', 'USD', 'container'],
  ['equipment-fee', 'Equipment fee', 'USD', 'container'],
  ['eff', 'EFF', 'USD', 'container'],
  ['drop-off', 'Drop off', 'BRL', 'container'],
  ['equipment-management-fee', 'Equipment management fee', 'BRL', 'container'],
]

// O Modelo LCL soma o THC (em R$) na base do IOF como se fosse US$ (P-C3b-8): reproduzido com `iofBase: true`.
const LCL_LINES = [
  ['thc-destino-capatazia', 'THC destino (capatazia)', 'BRL', 'cbm', { iofBase: true }],
  ['liberacao-bl-destino', 'Liberação do BL (destino)', 'BRL', 'shipment'],
  ['desconsolidacao', 'Desconsolidação', 'BRL', 'shipment'],
  ['desova', 'Desova', 'BRL', 'cbm'],
  ['trs', 'TRS', 'USD', 'container'],
  ['handling', 'Handling', 'USD', 'container'],
  ['protection-fee', 'Protection fee', 'BRL', 'container'],
  ['telex-release', 'Telex release', 'USD', 'container'],
]

function templateLine([key, label, currency, basis, extra = {}]) {
  return { key, label, currency, basis, value: 0, override: false, ...extra }
}

function iofLine() {
  return { key: IOF_KEY, label: IOF_LABEL, currency: 'USD', basis: 'shipment', value: null }
}

// Modelos da planilha (conferidos em AA8:AD23 das abas "Modelo FCL" e "Modelo LCL"), todos com valor 0, mais o IOF.
export const OPERATIONAL_TEMPLATES = {
  FCL: [...FCL_LINES.map((line) => templateLine(line)), iofLine()],
  LCL: [...LCL_LINES.map((line) => templateLine(line)), iofLine()],
}

function templateFor(kind) {
  return kind === 'LCL' || kind === 'AEREO' ? 'LCL' : 'FCL'
}

// FCL e Consolidado -> Modelo FCL; LCL e Aéreo -> Modelo LCL. Cópia nova a cada chamada.
export function defaultOperationalCosts(kind) {
  return clone(OPERATIONAL_TEMPLATES[templateFor(kind)])
}

// Linhas do modelo cujas chaves faltam, na ordem do modelo (o IOF por último).
export function missingTemplateLines(kind, costs) {
  const present = new Set((costs ?? []).map((cost) => cost.key))
  return defaultOperationalCosts(kind).filter((line) => !present.has(line.key))
}

// Acrescenta as linhas do modelo que faltam, antes da linha do IOF (que, se faltar, entra por último).
export function includeTemplateLines(kind, costs) {
  const missing = missingTemplateLines(kind, costs)
  if (missing.length === 0) return costs
  const room = CONTROL_MAX_OPERATIONAL_COSTS - costs.length
  const incoming = missing.slice(0, Math.max(0, room))
  const withoutIofIncoming = incoming.filter((line) => line.key !== IOF_KEY)
  const iofIncoming = incoming.filter((line) => line.key === IOF_KEY)
  const iofIndex = costs.findIndex((cost) => cost.key === IOF_KEY)
  if (iofIndex < 0) return [...costs, ...withoutIofIncoming, ...iofIncoming]
  return [...costs.slice(0, iofIndex), ...withoutIofIncoming, ...costs.slice(iofIndex)]
}

export function canAddCostLine(costs) {
  return costs.length < CONTROL_MAX_OPERATIONAL_COSTS
}

// Linha nova antes do IOF. No teto (40 linhas contando o IOF) devolve a mesma lista.
export function addCostLine(costs, createId) {
  if (!canAddCostLine(costs)) return costs
  const line = { key: `m-${createId()}`, label: '', currency: 'USD', basis: 'container', value: 0, override: false }
  const iofIndex = costs.findIndex((cost) => cost.key === IOF_KEY)
  if (iofIndex < 0) return [...costs, line]
  return [...costs.slice(0, iofIndex), line, ...costs.slice(iofIndex)]
}

// Mudar moeda ou base zera `override` (valor fixo em R$ importado da planilha só existe em histórico).
export function updateCostLine(costs, index, changes) {
  const current = costs[index]
  if (!current) return costs
  const next = { ...current, ...changes, key: current.key }
  const unitChanged =
    (changes.currency !== undefined && changes.currency !== current.currency) || (changes.basis !== undefined && changes.basis !== current.basis)
  if (unitChanged && current.override === true) next.override = false
  return costs.map((cost, position) => (position === index ? next : cost))
}

// Sobe (-1) ou desce (+1). O IOF não se move e nada passa dele; fora dos limites devolve a mesma lista.
export function moveCostLine(costs, index, delta) {
  const line = costs[index]
  if (!line || line.key === IOF_KEY) return costs
  const target = index + delta
  const iofIndex = costs.findIndex((cost) => cost.key === IOF_KEY)
  const limit = iofIndex < 0 ? costs.length : iofIndex
  if (target < 0 || target >= limit) return costs
  const next = [...costs]
  next[index] = costs[target]
  next[target] = line
  return next
}

// O IOF não se remove por aqui (use `setIofMode(costs, 'none')`).
export function removeCostLine(costs, index) {
  if (!costs[index] || costs[index].key === IOF_KEY) return costs
  return costs.filter((_, position) => position !== index)
}

// 'auto' = 3,5% da base; 'manual' = US$ digitado; 'none' = sem linha de IOF. Preserva `iofBase` e `insuranceBaseUsd`.
export function setIofMode(costs, mode, valueUsd) {
  const index = costs.findIndex((cost) => cost.key === IOF_KEY)
  if (mode === 'none') return index < 0 ? costs : costs.filter((cost) => cost.key !== IOF_KEY)
  const value = mode === 'manual' ? (isFiniteNumber(valueUsd) ? valueUsd : 0) : null
  if (index < 0) return [...costs, { ...iofLine(), value }]
  return costs.map((cost, position) => (position === index ? { ...cost, value } : cost))
}

// Marca/desmarca "Frete entra na base" da linha do IOF (`iofBase: false` tira o frete da base).
export function setIofFreightInBase(costs, included) {
  return costs.map((cost) => {
    if (cost.key !== IOF_KEY) return cost
    const next = { ...cost }
    if (included) delete next.iofBase
    else next.iofBase = false
    return next
  })
}

// Estimado = { mode: 'auto' } (sem valueUsd); Negociado = { mode: 'manual', valueUsd } (o valor anterior é reaproveitado).
export function setInsuranceMode(insurance, mode, valueUsd) {
  if (mode !== 'manual') return { mode: 'auto' }
  const value = isFiniteNumber(valueUsd) ? valueUsd : isFiniteNumber(insurance?.valueUsd) ? insurance.valueUsd : 0
  return { mode: 'manual', valueUsd: value }
}

// ---------------------------------------------------------------------------------------------------------------
// Tarifas do controle

// Vigências de uma tabela, da mais nova para a mais antiga (para o select).
export function tariffVersions(tariffDocs, table) {
  return (Array.isArray(tariffDocs) ? tariffDocs : [])
    .filter((doc) => doc?.table === table && typeof doc.validFrom === 'string')
    .sort((a, b) => (a.validFrom < b.validFrom ? 1 : a.validFrom > b.validFrom ? -1 : 0))
}

// Fixa a vigência escolhida à mão: `pinned: true` impede o "Atualizar" e o "Recalcular" de trocá-la sem aviso.
export function pinTariff(tariffs, table, tariffDoc) {
  return {
    ...tariffs,
    [table]: { tariffId: tariffDoc.id ?? buildTariffId(tariffDoc.table, tariffDoc.validFrom), values: { ...tariffDoc.values }, pinned: true },
  }
}

// Vigências pela data de referência, só nas tabelas que o controle já tem (não acrescenta nenhuma) e sem `pinned`.
export function refreshTariffsByDate(tariffs, tariffDocs, referenceDateKey) {
  const selection = selectControlTariffs(tariffDocs, referenceDateKey)
  const next = {}
  for (const [table, entry] of Object.entries(tariffs ?? {})) {
    const picked = selection.tariffs[table]
    if (picked) next[table] = picked
    else {
      const { pinned: _pinned, ...rest } = entry
      next[table] = rest
    }
  }
  return next
}

// Terminal NVT (só LCL/Aéreo): um por controle. 'nvtPoly' = com `tariffs.nvtPoly` (sem o Barra do Rio);
// 'nvtBarraDoRio' = sem `nvtPoly`. Sem vigência cadastrada para a tabela, devolve `tariffs` como está.
export function setStorageTerminal(tariffs, terminal, tariffDocs, referenceDateKey) {
  if (terminal !== 'nvtPoly' && terminal !== 'nvtBarraDoRio') return tariffs
  const other = terminal === 'nvtPoly' ? 'nvtBarraDoRio' : 'nvtPoly'
  const next = { ...tariffs }
  delete next[other]
  if (!next[terminal]) {
    const picked = selectControlTariffs(Array.isArray(tariffDocs) ? tariffDocs.filter((doc) => doc?.table === terminal) : [], referenceDateKey).tariffs[terminal]
    if (!picked) return tariffs
    next[terminal] = picked
  }
  return next
}

// Terminal em uso no controle LCL/Aéreo (o motor escolhe pela presença de `nvtPoly`); outros tipos -> null.
export function storageTerminalOf(control) {
  if (control?.kind !== 'LCL' && control?.kind !== 'AEREO') return null
  return control?.tariffs?.nvtPoly ? 'nvtPoly' : 'nvtBarraDoRio'
}

// ---------------------------------------------------------------------------------------------------------------
// Células: texto digitado -> valor

// Chaves de célula: `item:<id>:<campo>`, `cost:<key>:value`, `freight`, `insurance`, `iof`.
export const cellKeys = {
  item: (id, field) => `item:${id}:${field}`,
  cost: (key) => `cost:${key}:value`,
  freight: 'freight',
  insurance: 'insurance',
  iof: 'iof',
}

function splitCellKey(cellKey) {
  const parts = String(cellKey).split(':')
  if (parts[0] === 'item' && parts.length >= 3) return { kind: 'item', id: parts.slice(1, -1).join(':'), field: parts[parts.length - 1] }
  if (parts[0] === 'cost' && parts.length >= 3) return { kind: 'cost', key: parts.slice(1, -1).join(':') }
  return { kind: parts[0] }
}

// -> { value, error } do texto digitado naquela célula.
export function parseCell(cellKey, text) {
  const cell = splitCellKey(cellKey)
  const raw = String(text ?? '').trim()
  if (cell.kind === 'item') return parseItemField(cell.field, text)
  if (cell.kind === 'cost') {
    if (raw === '') return { value: 0, error: null }
    const value = parsePtBrSignedNumber(raw)
    return value === null ? { value: null, error: MSG_SIGNED } : { value, error: null }
  }
  if (cell.kind === 'freight') {
    if (raw === '') return { value: null, error: null }
    const value = parseNonNegative(raw)
    return value === null ? { value: null, error: MSG_NUMBER } : { value, error: null }
  }
  // seguro negociado e IOF digitado: obrigatórios quando o modo está ligado
  const value = raw === '' ? null : parseNonNegative(raw)
  return value === null ? { value: null, error: MSG_NUMBER } : { value, error: null }
}

// Origem do preço depois de o admin digitar `value` no preço de `previousItem` (`undefined` = sem origem). Preço digitado à mão
// que muda o valor vira origem "manual" (o selo "DBCorp" não fica num preço que o admin trocou). Voltar ao preço ORIGINAL do
// controle (`original` = { priceUsd, priceSource }) restaura a origem de antes (ou nenhuma, se não havia). Valor igual ao que já
// está no item não mexe na origem.
export function nextPriceSource(previousItem, original, value) {
  if (previousItem.priceUsd === value) return previousItem.priceSource
  if (original && original.priceUsd === value) return original.priceSource
  if (value === null) return undefined
  return 'manual'
}

// Digitou na célula: guarda o texto e, se ele é válido, atualiza o valor da sessão. Texto inválido fica só no
// `texts` (o valor anterior continua) e NÃO vira 0.
export function setCellText(session, cellKey, text) {
  const { value, error } = parseCell(cellKey, text)
  const next = { ...session, texts: { ...session.texts, [cellKey]: text } }
  if (error) return next
  const cell = splitCellKey(cellKey)
  if (cell.kind === 'item') {
    const index = session.items.findIndex((item) => item.id === cell.id)
    if (index < 0) return next
    let items = setItemField(session.items, index, cell.field, value)
    // Preço digitado à mão que muda o valor vira origem "manual" (regra em `nextPriceSource`).
    if (cell.field === 'priceUsd' && items[index] !== session.items[index]) {
      const updated = { ...items[index] }
      const priceSource = nextPriceSource(session.items[index], session.originalItems?.[cell.id], value)
      if (priceSource === undefined) delete updated.priceSource
      else updated.priceSource = priceSource
      items = items.map((entry, position) => (position === index ? updated : entry))
    }
    return { ...next, items }
  }
  if (cell.kind === 'cost') {
    const index = session.operationalCosts.findIndex((cost) => cost.key === cell.key)
    return index < 0 ? next : { ...next, operationalCosts: updateCostLine(session.operationalCosts, index, { value }) }
  }
  if (cell.kind === 'freight') {
    const draft = { ...session.draft }
    if (value === null) delete draft.oceanFreightPerCntrUsd
    else draft.oceanFreightPerCntrUsd = value
    return { ...next, draft }
  }
  if (cell.kind === 'insurance') return { ...next, insurance: { mode: 'manual', valueUsd: value } }
  if (cell.kind === 'iof') return { ...next, operationalCosts: setIofMode(session.operationalCosts, 'manual', value) }
  return next
}

const FILL_FIELDS = ['priceUsd', 'priceSource', 'ncm', 'iiPct', 'ipiPct']

// Aplica valores vindos de fora (hoje: "Preencher com o DBCorp", C4.3) nos itens da sessão. `changes` =
// [{ itemId, values: { priceUsd?, priceSource?, ncm?, iiPct?, ipiPct? } }]. Valor nulo/vazio remove a chave. Limpa o texto
// digitado das células alteradas (a célula volta a mostrar o valor formatado). Item desconhecido e campo fora da lista são
// ignorados. Não muta a sessão.
export function applyItemValues(session, changes) {
  const byId = new Map()
  for (const change of Array.isArray(changes) ? changes : []) {
    if (change && typeof change.itemId === 'string') byId.set(change.itemId, { ...(byId.get(change.itemId) ?? {}), ...(change.values ?? {}) })
  }
  const texts = { ...session.texts }
  const items = session.items.map((item) => {
    const values = byId.get(item.id)
    if (!values) return item
    const next = { ...item }
    for (const field of FILL_FIELDS) {
      if (!(field in values)) continue
      const value = values[field]
      if (value === null || value === undefined || value === '') delete next[field]
      else next[field] = value
      delete texts[cellKeys.item(item.id, field)]
    }
    return next
  })
  return { ...session, items, texts }
}

// Saiu da célula: com texto válido, o texto digitado some (a célula volta ao valor formatado); inválido continua.
export function commitCellText(session, cellKey) {
  if (!(cellKey in session.texts)) return session
  if (parseCell(cellKey, session.texts[cellKey]).error) return session
  const texts = { ...session.texts }
  delete texts[cellKey]
  return { ...session, texts }
}

// Texto que a célula mostra: o digitado (enquanto existir) ou o valor formatado.
export function cellDisplay(session, cellKey, field, value) {
  return cellKey in session.texts ? session.texts[cellKey] : formatEditValue(field, value)
}

// ---------------------------------------------------------------------------------------------------------------
// Validação e avisos

// Validação dos itens (a parte de `validateEditSession` que olha `items`; a grade de itens usa a mesma). `texts` = texto pendente
// por célula (uma quantidade com texto pendente não gera o erro de "obrigatória": o erro é o do próprio texto).
// -> [{ path, cellKey?, message }] na ordem dos itens; `path` usa o índice atual ('items.3.ncm').
export function validateItems(items, texts = {}) {
  const errors = []
  const push = (path, message, cellKey) => errors.push(cellKey ? { path, cellKey, message } : { path, message })

  items.forEach((item, index) => {
    if (item.source === 'manual') {
      if (String(item.description ?? '').trim() === '') push(`items.${index}.description`, 'Informe a descrição do item.', cellKeys.item(item.id, 'description'))
      else if (String(item.description).length > MAX_DESCRIPTION_LENGTH) push(`items.${index}.description`, `Use até ${MAX_DESCRIPTION_LENGTH} caracteres.`, cellKeys.item(item.id, 'description'))
      if (!(isFiniteNumber(item.qtyKg) && item.qtyKg > 0) && !(cellKeys.item(item.id, 'qtyKg') in texts)) {
        push(`items.${index}.qtyKg`, MSG_QTY, cellKeys.item(item.id, 'qtyKg'))
      }
    }
    if (item.ncm != null && item.ncm !== '' && normalizeNcm(item.ncm) === null) push(`items.${index}.ncm`, MSG_NCM, cellKeys.item(item.id, 'ncm'))
    for (const field of ['iiPct', 'ipiPct']) {
      if (item[field] != null && !(isFiniteNumber(item[field]) && item[field] >= 0 && item[field] <= 100)) {
        push(`items.${index}.${field}`, MSG_PERCENT, cellKeys.item(item.id, field))
      }
    }
    if (item.priceUsd != null && !(isFiniteNumber(item.priceUsd) && item.priceUsd >= 0)) push(`items.${index}.priceUsd`, MSG_NUMBER, cellKeys.item(item.id, 'priceUsd'))
  })
  if (items.length > CONTROL_MAX_ITEMS) push('items', `Máximo de ${CONTROL_MAX_ITEMS} itens por controle.`)
  return errors
}

// -> { valid, errors: [{ path, cellKey?, message }] }. `path` usa o índice atual ('items.3.ncm').
export function validateEditSession(session) {
  const errors = []
  const push = (path, message, cellKey) => errors.push(cellKey ? { path, cellKey, message } : { path, message })

  for (const [cellKey, text] of Object.entries(session.texts ?? {})) {
    const { error } = parseCell(cellKey, text)
    if (!error) continue
    const cell = splitCellKey(cellKey)
    let path = cellKey
    if (cell.kind === 'item') path = `items.${session.items.findIndex((item) => item.id === cell.id)}.${cell.field}`
    else if (cell.kind === 'cost') path = `operationalCosts.${session.operationalCosts.findIndex((cost) => cost.key === cell.key)}.value`
    else if (cell.kind === 'freight') path = 'draft.oceanFreightPerCntrUsd'
    else if (cell.kind === 'insurance') path = 'insurance.valueUsd'
    else if (cell.kind === 'iof') path = 'operationalCosts.iof.value'
    push(path, error, cellKey)
  }

  errors.push(...validateItems(session.items, session.texts))

  session.operationalCosts.forEach((cost, index) => {
    if (cost.key !== IOF_KEY) {
      const label = String(cost.label ?? '').trim()
      if (label === '') push(`operationalCosts.${index}.label`, 'Informe o rótulo da linha.', `label:${cost.key}`)
      else if (label.length > MAX_LABEL_LENGTH) push(`operationalCosts.${index}.label`, `Use até ${MAX_LABEL_LENGTH} caracteres.`, `label:${cost.key}`)
    }
    if (!CONTROL_CURRENCIES.includes(cost.currency)) push(`operationalCosts.${index}.currency`, 'Escolha a moeda.')
    if (cost.basis != null && !CONTROL_COST_BASES.includes(cost.basis)) push(`operationalCosts.${index}.basis`, 'Escolha a base.')
    if (cost.value != null && !isFiniteNumber(cost.value)) push(`operationalCosts.${index}.value`, MSG_SIGNED, cellKeys.cost(cost.key))
    if (cost.key === IOF_KEY && cost.value != null && !(isFiniteNumber(cost.value) && cost.value >= 0)) push(`operationalCosts.${index}.value`, MSG_NUMBER, cellKeys.iof)
  })
  if (session.operationalCosts.length > CONTROL_MAX_OPERATIONAL_COSTS) push('operationalCosts', `Máximo de ${CONTROL_MAX_OPERATIONAL_COSTS} linhas de custo.`)

  if (session.insurance?.mode === 'manual' && !(isFiniteNumber(session.insurance.valueUsd) && session.insurance.valueUsd >= 0)) {
    if (!(cellKeys.insurance in session.texts)) push('insurance.valueUsd', 'Informe o valor do seguro negociado em US$.', cellKeys.insurance)
  }
  const freight = session.draft?.oceanFreightPerCntrUsd
  if (freight != null && !(isFiniteNumber(freight) && freight >= 0)) push('draft.oceanFreightPerCntrUsd', MSG_NUMBER, cellKeys.freight)

  return { valid: errors.length === 0, errors }
}

// Avisos de custo incompleto (o Net/kg ainda não é o final). Histórico não tem. Some quando o dado é preenchido.
// -> [{ code, count?, total? }] com code: 'itens-sem-preco' | 'itens-sem-ncm' | 'sem-frete' | 'sem-custos-agente'.
export function controlCompleteness(control) {
  // A Previsão (sem processo, editável) também tem os avisos: é onde o admin preenche preço, NCM, frete e custos.
  if (!control || control.status === 'historico' || (control.processId == null && !isPrevisionControl(control))) return []
  const codes = []
  const items = (Array.isArray(control.items) ? control.items : []).filter((item) => item.excludedFromCost !== true)
  const missingPrice = items.filter((item) => !isFiniteNumber(item.priceUsd)).length
  if (missingPrice > 0) codes.push({ code: 'itens-sem-preco', count: missingPrice, total: items.length })
  const missingTax = items.filter((item) => !normalizeNcm(item.ncm) || !isFiniteNumber(item.iiPct) || !isFiniteNumber(item.ipiPct)).length
  if (missingTax > 0) codes.push({ code: 'itens-sem-ncm', count: missingTax, total: items.length })
  if (!isFiniteNumber(control.draft?.oceanFreightPerCntrUsd)) codes.push({ code: 'sem-frete' })
  const hasAgentCost = (Array.isArray(control.operationalCosts) ? control.operationalCosts : []).some(
    (cost) => cost.key !== IOF_KEY && isFiniteNumber(cost.value) && cost.value !== 0
  )
  if (!hasAgentCost) codes.push({ code: 'sem-custos-agente' })
  return codes
}
