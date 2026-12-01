// Modelo do controle (C1): esquema, ids e validação de cliente. Módulo puro, sem React e sem Firestore.
// Espelhado em `firestore.rules` (isValidControl); a paridade é testada em
// tests/unit/controlRulesParity.test.js. As rules NÃO iteram listas: os elementos 2..N de `items`,
// `packingList` e `operationalCosts` só são validados aqui (limitação conhecida, igual ao S2).
import { processCategoryOptions } from '../processes/processCategories'
import { isValidDateKey } from './controlTariffs'

export const CONTROL_SCHEMA_VERSION = 1

// Mesmos valores de `processCategoryOptions` (decisão 9). `dangerousGoods` é o selo DG, não é tipo.
export const CONTROL_KINDS = [...processCategoryOptions]
// `previsao` = controle Consolidado sem processo (criado dos pedidos do DBCorp), editável e vinculável a um processo CON.
export const CONTROL_STATUSES = ['andamento', 'concluido', 'historico', 'previsao']
export const CONTROL_SOURCES = ['portal', 'planilha']
export const CONTROL_PTAX_SOURCES = ['bcb', 'manual', 'planilha']
// `auto` = "Estimado (0,02%)"; `manual` = "Negociado" (valor digitado, marca ✎).
export const CONTROL_INSURANCE_MODES = ['auto', 'manual']
export const CONTROL_CURRENCIES = ['USD', 'BRL']
// Base de multiplicacao da linha de custo operacional: por contêiner, por embarque ou por CBM.
export const CONTROL_COST_BASES = ['container', 'shipment', 'cbm']
// Origem de cada item: planilha (histórico) ou Chegadas (controle criado a partir do processo).
// `manual` = item digitado no Controle (C3b); o "Atualizar" nunca o remove nem o sobrescreve.
// `dbcorp` = item da Previsão, vindo dos pedidos do DBCorp (PO, pedido, descrição e kg).
export const CONTROL_ITEM_SOURCES = ['planilha', 'chegadas', 'manual', 'dbcorp']
// Origem do PREÇO do item (C4): planilha importada, FUP do DBCorp ou digitado. Opcional, dentro do elemento do item
// (as rules não inspecionam os elementos; validado só aqui).
export const CONTROL_PRICE_SOURCES = ['planilha', 'fup', 'manual']
// Campos de ORIGEM do item (vêm de Chegadas ou do DBCorp) que o admin pode digitar por cima na grade de itens. `manualFields` (opcional,
// só em item `chegadas`/`dbcorp`) lista os que foram digitados à mão, para o "Atualizar" não trocá-los sem o admin marcar. As rules
// não inspecionam os elementos de `items`; a validação é só aqui.
export const CONTROL_ITEM_MANUAL_FIELDS = ['po', 'sqCode', 'description', 'qtyKg']
// Campos do controle que vêm de Chegadas e que o "Atualizar" pode trocar (usados pelo diff e pelo updateControl).
export const CONTROL_SYNC_FIELDS = ['processRef', 'kind', 'dangerousGoods', 'incoterm', 'pod', 'draft', 'items', 'packingList', 'tariffs']

// Chaves que a edição de valores (C3b) grava; o resto do documento nunca sai daqui.
export const CONTROL_EDIT_FIELDS = ['items', 'draft', 'operationalCosts', 'insurance', 'tariffs']

export const CONTROL_MAX_ITEMS = 500
export const CONTROL_MAX_PACKING_LIST = 200
export const CONTROL_MAX_OPERATIONAL_COSTS = 40
export const CONTROL_MAX_TARIFF_TABLES = 10
export const CONTROL_MAX_NOTES = 2000

// As 26 chaves top-level (hasOnly das rules).
export const CONTROL_FIELDS = [
  'schemaVersion',
  'revision',
  'processId',
  'processRef',
  'sheetName',
  'status',
  'kind',
  'dangerousGoods',
  'incoterm',
  'pod',
  'ptax',
  'tariffs',
  'items',
  'draft',
  'packingList',
  'operationalCosts',
  'insurance',
  'deadlines',
  'notes',
  'source',
  'createdAt',
  'createdById',
  'createdByName',
  'updatedAt',
  'updatedById',
  'updatedByName',
]

// As 13 obrigatórias (hasAll das rules).
export const CONTROL_REQUIRED_FIELDS = [
  'schemaVersion',
  'revision',
  'processId',
  'processRef',
  'status',
  'kind',
  'items',
  'source',
  'createdAt',
  'createdById',
  'updatedAt',
  'updatedById',
  'updatedByName',
]

// Campos de autoria e de versão: preenchidos pelo repositório na gravação (serverTimestamp, uid),
// nunca pela tela. `validateControlDraft` não exige nem aceita valor do usuário neles.
export const CONTROL_AUTHORING_FIELDS = [
  'revision',
  'createdAt',
  'createdById',
  'createdByName',
  'updatedAt',
  'updatedById',
  'updatedByName',
]

const HISTORIC_ID_PATTERN = /^hist-[a-z0-9-]{1,120}$/
const PREVISION_ID_PATTERN = /^prev-[a-z0-9-]{1,120}$/
const INCOTERM_PATTERN = /^[A-Z]{3}$/
const DEADLINE_KEYS = ['blApproval', 'invPck', 'insuranceDocs', 'cargoReport']
// Prazos (C5.4b): cada prazo guarda só o que foi REGISTRADO (`doneAt` = data de confirmação, `notApplicable`); ETD, ETA e
// vencimentos vêm sempre do processo (sem sobrescrita). `deadlines.notes` é a observação do processo.
// C7: registro AUTOMÁTICO. `auto` = { event, eventDate } (o evento do Portal que preencheu `doneAt`); `dateFixed` = o admin corrigiu a data de um
// registro automático; `autoDismissed` = o admin desfez o automático (ele não volta sozinho para este documento).
const DEADLINE_ENTRY_KEYS = ['doneAt', 'notApplicable', 'auto', 'dateFixed', 'autoDismissed']
// Cada prazo com evento automático só aceita o SEU evento (o seguro não tem evento: continua manual).
export const DEADLINE_AUTO_EVENT_BY_KEY = { blApproval: 'draftConfirmed', invPck: 'invPckAttached', cargoReport: 'cargoReportSent' }
const DEADLINE_AUTO_KEYS = ['event', 'eventDate']
// Observações do processo (C5.4b): `deadlines.notes`, texto de até 500 caracteres (vai na coluna OBSERVAÇÕES da planilha).
export const DEADLINE_NOTES_MAX = 500
const PTAX_KEYS = ['rate', 'quotedAt', 'source', 'marginPct']

// Valida o mapa `deadlines`: só as 4 chaves de prazo ({ doneAt?, notApplicable? }) e `notes` (texto até 500). Recusa o formato antigo da C5.4
// (data-base gravada, vencimento editado e sua origem; sem sobrescrita agora). As rules só conferem a chave de topo `deadlines`: o conteúdo
// é validado aqui. null/undefined em campo opcional vale como ausente. -> { valid, errors }
export function validateDeadlines(deadlines) {
  const errors = []
  if (deadlines === undefined || deadlines === null) return { valid: true, errors }
  if (!isPlainObject(deadlines)) return { valid: false, errors: ['Prazos inválidos.'] }
  const dateOrEmpty = (value) => value === undefined || value === null || (typeof value === 'string' && isValidDateKey(value))
  const boolOrEmpty = (value) => value === undefined || value === null || typeof value === 'boolean'
  for (const key of Object.keys(deadlines)) {
    const value = deadlines[key]
    if (key === 'notes') {
      if (typeof value !== 'string' || value.length > DEADLINE_NOTES_MAX) errors.push(`Prazos: observação deve ser um texto de até ${DEADLINE_NOTES_MAX} caracteres.`)
      continue
    }
    if (!DEADLINE_KEYS.includes(key)) {
      errors.push(`Prazos: campo desconhecido ${key}.`)
      continue
    }
    if (!isPlainObject(value)) {
      errors.push(`Prazos: ${key} inválido.`)
      continue
    }
    for (const name of Object.keys(value)) {
      if (!DEADLINE_ENTRY_KEYS.includes(name)) errors.push(`Prazos: ${key}: campo desconhecido ${name}.`)
    }
    if (!dateOrEmpty(value.doneAt)) errors.push(`Prazos: ${key}: data de confirmação inválida.`)
    if (!boolOrEmpty(value.notApplicable)) errors.push(`Prazos: ${key}: notApplicable deve ser verdadeiro ou falso.`)
    if (!boolOrEmpty(value.dateFixed)) errors.push(`Prazos: ${key}: dateFixed deve ser verdadeiro ou falso.`)
    if (!boolOrEmpty(value.autoDismissed)) errors.push(`Prazos: ${key}: autoDismissed deve ser verdadeiro ou falso.`)
    if (value.auto !== undefined && value.auto !== null) {
      const auto = value.auto
      if (!isPlainObject(auto)) errors.push(`Prazos: ${key}: registro automático inválido.`)
      else {
        for (const name of Object.keys(auto)) {
          if (!DEADLINE_AUTO_KEYS.includes(name)) errors.push(`Prazos: ${key}: registro automático com campo desconhecido ${name}.`)
        }
        if (auto.event !== DEADLINE_AUTO_EVENT_BY_KEY[key]) errors.push(`Prazos: ${key}: evento automático inválido.`)
        if (!(typeof auto.eventDate === 'string' && isValidDateKey(auto.eventDate))) errors.push(`Prazos: ${key}: data do evento automático inválida.`)
        if (typeof value.doneAt !== 'string') errors.push(`Prazos: ${key}: registro automático exige a data de confirmação.`)
      }
    }
    if (value.dateFixed === true && (value.auto === undefined || value.auto === null)) errors.push(`Prazos: ${key}: data corrigida exige registro automático.`)
  }
  return { valid: errors.length === 0, errors }
}

// Controle vinculado a Chegadas: 1 processo = 1 controle, então o id do controle é o id do processo.
export function buildControlId(processId) {
  return typeof processId === 'string' && processId.trim() !== '' ? processId.trim() : null
}

// Slug comum aos ids sem processo (`hist-` e `prev-`): sem acento, minúsculo, só [a-z0-9-], até 120.
function slugifyControlName(name) {
  return String(name ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120)
    .replace(/-+$/g, '')
}

// Histórico sem processo: `hist-<slug da aba>` (ex.: "SYN-001-26" -> "hist-syn-001-26"). -> id ou null.
export function buildHistoricControlId(sheetName) {
  const slug = slugifyControlName(sheetName)
  const id = `hist-${slug}`
  return slug !== '' && HISTORIC_ID_PATTERN.test(id) ? id : null
}

export function isHistoricControlId(controlId) {
  return typeof controlId === 'string' && HISTORIC_ID_PATTERN.test(controlId)
}

// Previsão sem processo: `prev-<slug do nome>` (ex.: "CON CN 901-26" -> "prev-con-cn-901-26"). -> id ou null.
export function buildPrevisionControlId(name) {
  const slug = slugifyControlName(name)
  const id = `prev-${slug}`
  return slug !== '' && PREVISION_ID_PATTERN.test(id) ? id : null
}

export function isPrevisionControlId(controlId) {
  return typeof controlId === 'string' && PREVISION_ID_PATTERN.test(controlId)
}

// Previsão = controle sem processo em status `previsao` (o par `processId == null` + status vale também nas rules).
export function isPrevisionControl(control) {
  return Boolean(control) && control.status === 'previsao' && control.processId == null
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function isText(value, maxLength) {
  return typeof value === 'string' && value.length <= maxLength
}

function isOptionalText(value, maxLength) {
  return value === undefined || value === null || isText(value, maxLength)
}

// Lista de até 4 campos conhecidos, sem repetição.
function isValidManualFields(value) {
  return (
    Array.isArray(value) &&
    value.length <= CONTROL_ITEM_MANUAL_FIELDS.length &&
    value.every((field) => CONTROL_ITEM_MANUAL_FIELDS.includes(field)) &&
    new Set(value).size === value.length
  )
}

// Item (A:J da aba). K:O são calculados pelo motor e NÃO são gravados.
function validateItem(item, index, errors) {
  const label = `items[${index}]`
  if (!isPlainObject(item)) {
    errors.push(`${label}: item inválido.`)
    return
  }
  if (typeof item.id !== 'string' || item.id === '') errors.push(`${label}: id obrigatório.`)
  if (!Number.isInteger(item.order) || item.order < 0) errors.push(`${label}: ordem inválida.`)
  if (!isOptionalText(item.po, 60)) errors.push(`${label}: PO inválida.`)
  if (!isOptionalText(item.sqCode, 60)) errors.push(`${label}: código SQ inválido.`)
  if (!isOptionalText(item.description, 300)) errors.push(`${label}: descrição inválida.`)
  if (!isOptionalText(item.ncm, 20)) errors.push(`${label}: NCM inválido.`)
  if (!isOptionalText(item.orderNumber, 20)) errors.push(`${label}: número do pedido inválido.`)
  if (!isOptionalText(item.supplier, 80)) errors.push(`${label}: fornecedor inválido.`)
  if (!isOptionalText(item.processItemId, 128)) errors.push(`${label}: processItemId inválido.`)
  if (item.source != null && !CONTROL_ITEM_SOURCES.includes(item.source)) errors.push(`${label}: origem inválida.`)
  if (item.priceSource != null && !CONTROL_PRICE_SOURCES.includes(item.priceSource)) errors.push(`${label}: origem do preço inválida.`)
  if (item.manualFields != null && !isValidManualFields(item.manualFields)) errors.push(`${label}: manualFields inválido.`)
  if (item.excludedFromCost != null && typeof item.excludedFromCost !== 'boolean') {
    errors.push(`${label}: excludedFromCost deve ser booleano.`)
  }
  for (const key of ['ipiPct', 'iiPct']) {
    if (item[key] != null && (!isFiniteNumber(item[key]) || item[key] < 0 || item[key] > 100)) {
      errors.push(`${label}: ${key} fora de 0 a 100.`)
    }
  }
  for (const key of ['qtyKg', 'priceUsd']) {
    if (item[key] != null && (!isFiniteNumber(item[key]) || item[key] < 0)) {
      errors.push(`${label}: ${key} inválido.`)
    }
  }
}

function validatePackingLine(line, index, errors) {
  const label = `packingList[${index}]`
  if (!isPlainObject(line)) {
    errors.push(`${label}: linha inválida.`)
    return
  }
  if (typeof line.id !== 'string' || line.id === '') errors.push(`${label}: id obrigatório.`)
  if (!isOptionalText(line.po, 200)) errors.push(`${label}: PO inválida.`)
  for (const key of ['netKg', 'grossKg', 'pkgs', 'plt', 'cbm']) {
    if (line[key] != null && (!isFiniteNumber(line[key]) || line[key] < 0)) {
      errors.push(`${label}: ${key} inválido.`)
    }
  }
}

function validateOperationalCost(cost, index, errors) {
  const label = `operationalCosts[${index}]`
  if (!isPlainObject(cost)) {
    errors.push(`${label}: custo inválido.`)
    return
  }
  if (typeof cost.key !== 'string' || cost.key === '') errors.push(`${label}: chave obrigatória.`)
  if (!CONTROL_CURRENCIES.includes(cost.currency)) errors.push(`${label}: moeda deve ser USD ou BRL.`)
  // Valor pode ser negativo (desconto da planilha).
  if (cost.value != null && !isFiniteNumber(cost.value)) errors.push(`${label}: valor inválido.`)
  if (cost.override != null && typeof cost.override !== 'boolean') errors.push(`${label}: override deve ser booleano.`)
  if (!isOptionalText(cost.label, 80)) errors.push(`${label}: rótulo com mais de 80 caracteres.`)
  if (cost.basis != null && !CONTROL_COST_BASES.includes(cost.basis)) errors.push(`${label}: base inválida.`)
  if (cost.iofBase != null && typeof cost.iofBase !== 'boolean') errors.push(`${label}: iofBase deve ser booleano.`)
  if (cost.insuranceBaseUsd != null && (!isFiniteNumber(cost.insuranceBaseUsd) || cost.insuranceBaseUsd < 0)) {
    errors.push(`${label}: insuranceBaseUsd inválido.`)
  }
}

// `draft` (dados do BL): chaves permitidas e tipos. As rules não inspecionam o conteúdo do map.
// blGrossKg, blNetKg, blPkgs e blCbm: valores do draft do BL digitados para a conferência (C3).
const DRAFT_NUMBER_KEYS = ['grossWeightKg', 'oceanFreightPerCntrUsd', 'thcPerCntrBrl', 'blGrossKg', 'blNetKg', 'blPkgs', 'blCbm']
// blConfirmedAt (C7): dia em que a conferência do draft do BL passou a bater (gravado ao salvar o packing list).
const DRAFT_DATE_KEYS = ['ddl', 'etd', 'eta', 'blConfirmedAt']
const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export function validateDraft(draft) {
  const errors = []
  if (!isPlainObject(draft)) return { valid: false, errors: ['Draft inválido.'] }
  const allowed = new Set([...DRAFT_NUMBER_KEYS, ...DRAFT_DATE_KEYS, 'containers', 'pod'])
  for (const key of Object.keys(draft)) {
    if (!allowed.has(key)) errors.push(`Draft: campo desconhecido ${key}.`)
  }
  for (const key of DRAFT_NUMBER_KEYS) {
    if (draft[key] != null && (!isFiniteNumber(draft[key]) || draft[key] < 0)) errors.push(`Draft: ${key} inválido.`)
  }
  if (draft.containers != null && (!Number.isInteger(draft.containers) || draft.containers < 0)) {
    errors.push('Draft: containers deve ser inteiro maior ou igual a zero.')
  }
  for (const key of DRAFT_DATE_KEYS) {
    if (draft[key] != null && !(typeof draft[key] === 'string' && DATE_KEY_PATTERN.test(draft[key]))) {
      errors.push(`Draft: ${key} deve ser AAAA-MM-DD.`)
    }
  }
  if (!isOptionalText(draft.pod, 60)) errors.push('Draft: POD com mais de 60 caracteres.')
  return { valid: errors.length === 0, errors }
}

// Valida um controle como a tela o monta (sem os campos de autoria, que o repositório preenche).
// -> { valid, errors: string[] }. Espelha as rules e vai além delas nas listas (elementos 2..N).
export function validateControlDraft(control) {
  const errors = []

  if (!isPlainObject(control)) return { valid: false, errors: ['Controle inválido.'] }

  const allowed = new Set(CONTROL_FIELDS)
  for (const key of Object.keys(control)) {
    if (!allowed.has(key)) errors.push(`Campo desconhecido: ${key}.`)
  }
  for (const key of CONTROL_REQUIRED_FIELDS) {
    if (CONTROL_AUTHORING_FIELDS.includes(key)) continue
    if (!(key in control)) errors.push(`Campo obrigatório ausente: ${key}.`)
  }

  if (control.schemaVersion !== CONTROL_SCHEMA_VERSION) errors.push('schemaVersion deve ser 1.')

  const { processId, status } = control
  if (typeof processId === 'string') {
    if (processId === '') errors.push('processId vazio.')
    if (status !== 'andamento' && status !== 'concluido') {
      errors.push('Controle vinculado a processo deve estar "andamento" ou "concluido".')
    }
  } else if (processId === null) {
    if (status !== 'historico' && status !== 'previsao') errors.push('Controle sem processo deve ser "historico" ou "previsao".')
    if (status === 'previsao' && control.kind !== 'CONSOLIDADO') errors.push('Previsão só existe para o tipo Consolidado.')
  } else {
    errors.push('processId deve ser texto ou null.')
  }
  if (!CONTROL_STATUSES.includes(status)) errors.push('Status inválido.')

  if (typeof control.processRef !== 'string' || control.processRef.length < 1 || control.processRef.length > 120) {
    errors.push('Referência do processo deve ter de 1 a 120 caracteres.')
  }
  if (!isOptionalText(control.sheetName, 40)) errors.push('Nome da aba com mais de 40 caracteres.')
  if (!CONTROL_KINDS.includes(control.kind)) errors.push('Tipo inválido.')
  if (!CONTROL_SOURCES.includes(control.source)) errors.push('Origem inválida.')
  if (control.dangerousGoods != null && typeof control.dangerousGoods !== 'boolean') {
    errors.push('dangerousGoods deve ser booleano.')
  }
  if (control.incoterm != null && !(typeof control.incoterm === 'string' && INCOTERM_PATTERN.test(control.incoterm))) {
    errors.push('Incoterm deve ter 3 letras maiúsculas.')
  }
  if (!isOptionalText(control.pod, 60)) errors.push('POD com mais de 60 caracteres.')
  if (!isOptionalText(control.notes, CONTROL_MAX_NOTES)) errors.push('Observações com mais de 2000 caracteres.')

  if (control.ptax != null) {
    if (!isPlainObject(control.ptax)) {
      errors.push('ptax inválido.')
    } else {
      for (const key of Object.keys(control.ptax)) {
        if (!PTAX_KEYS.includes(key)) errors.push(`ptax: campo desconhecido ${key}.`)
      }
      if (control.ptax.source != null && !CONTROL_PTAX_SOURCES.includes(control.ptax.source)) {
        errors.push('ptax: origem inválida.')
      }
    }
  }

  if (control.insurance != null) {
    if (!isPlainObject(control.insurance)) {
      errors.push('Seguro inválido.')
    } else {
      for (const key of Object.keys(control.insurance)) {
        if (key !== 'mode' && key !== 'valueUsd') errors.push(`Seguro: campo desconhecido ${key}.`)
      }
      if (!CONTROL_INSURANCE_MODES.includes(control.insurance.mode)) errors.push('Seguro: modo inválido.')
      if (control.insurance.mode === 'manual' && !(isFiniteNumber(control.insurance.valueUsd) && control.insurance.valueUsd >= 0)) {
        errors.push('Seguro negociado exige um valor em US$ maior ou igual a zero.')
      }
    }
  }

  if (control.draft != null) errors.push(...validateDraft(control.draft).errors)

  if (control.deadlines != null) errors.push(...validateDeadlines(control.deadlines).errors)

  if (control.tariffs != null) {
    if (!isPlainObject(control.tariffs) || Object.keys(control.tariffs).length > CONTROL_MAX_TARIFF_TABLES) {
      errors.push('Snapshot de tarifas inválido (mapa com até 10 tabelas).')
    }
  }

  if (!Array.isArray(control.items)) {
    errors.push('items deve ser uma lista.')
  } else if (control.items.length > CONTROL_MAX_ITEMS) {
    errors.push(`Máximo de ${CONTROL_MAX_ITEMS} itens por controle.`)
  } else {
    control.items.forEach((item, index) => validateItem(item, index, errors))
  }

  if (control.packingList != null) {
    if (!Array.isArray(control.packingList)) {
      errors.push('packingList deve ser uma lista.')
    } else if (control.packingList.length > CONTROL_MAX_PACKING_LIST) {
      errors.push(`Máximo de ${CONTROL_MAX_PACKING_LIST} linhas no packing list.`)
    } else {
      control.packingList.forEach((line, index) => validatePackingLine(line, index, errors))
    }
  }

  if (control.operationalCosts != null) {
    if (!Array.isArray(control.operationalCosts)) {
      errors.push('operationalCosts deve ser uma lista.')
    } else if (control.operationalCosts.length > CONTROL_MAX_OPERATIONAL_COSTS) {
      errors.push(`Máximo de ${CONTROL_MAX_OPERATIONAL_COSTS} custos operacionais.`)
    } else {
      control.operationalCosts.forEach((cost, index) => validateOperationalCost(cost, index, errors))
    }
  }

  return { valid: errors.length === 0, errors }
}

// Controle novo, sem campos de autoria (o repositório da C2 grava `revision: 1`, `createdAt` etc.).
// Com `processId` vira controle vinculado ("andamento", origem "portal"); sem ele, histórico de planilha.
export function createEmptyControl({ processId = null, processRef, kind = 'FCL', sheetName, source } = {}) {
  const linked = buildControlId(processId) !== null
  const control = {
    schemaVersion: CONTROL_SCHEMA_VERSION,
    processId: linked ? buildControlId(processId) : null,
    processRef: typeof processRef === 'string' ? processRef.trim() : '',
    status: linked ? 'andamento' : 'historico',
    kind,
    items: [],
    source: source ?? (linked ? 'portal' : 'planilha'),
  }
  if (typeof sheetName === 'string' && sheetName.trim() !== '') control.sheetName = sheetName.trim()
  return control
}
