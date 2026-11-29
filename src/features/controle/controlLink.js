// Vincular um controle HISTÓRICO (`hist-*`, sem processo, somente leitura) a um processo de Chegadas: cria o controle
// editável do processo (id = processId) com os dados da aba, pelo mesmo caminho da importação vinculada
// (`createImportedControls`), então NÃO muda rules. O histórico antigo não pode ser apagado (rules negam delete): a lista
// o esconde quando já existe um controle vinculado com a mesma aba (`sheetName`).

import { buildHistoricControlId, validateControlDraft } from './controlModel'
import { pairSheetItemsWithProcess } from './controlImport'
import { processToControl } from './processToControl'

// FCL e Consolidado usam o modelo de custos FCL; LCL e Aéreo, o LCL (mesma família do importador).
const FAMILY = { FCL: 'fcl', CONSOLIDADO: 'fcl', LCL: 'lcl', AEREO: 'lcl' }
const MAX_REF_LENGTH = 120

// Campos do documento lido do banco que NÃO vão para o controle novo (quem grava gera os seus).
const DROPPED_KEYS = [
  'id', 'revision', 'createdAt', 'createdById', 'createdByName', 'updatedAt', 'updatedById', 'updatedByName',
  'status', 'processId', 'processRef', 'kind', 'source', 'items', 'deadlines',
]

const text = (value) => String(value ?? '').trim()

export function isHistoricControl(control) {
  return control?.status === 'historico' || (control?.processId == null && String(control?.id ?? '').startsWith('hist-'))
}

// Ids `hist-*` que já têm o controle vinculado correspondente (mesma aba): saem da lista.
export function supersededHistoricIds(controls) {
  const ids = new Set()
  for (const control of Array.isArray(controls) ? controls : []) {
    if (typeof control?.processId === 'string' && control.processId !== '' && text(control.sheetName) !== '') {
      ids.add(buildHistoricControlId(control.sheetName))
    }
  }
  return ids
}

export function hideSupersededHistoric(controls) {
  const list = Array.isArray(controls) ? controls : []
  const superseded = supersededHistoricIds(list)
  return list.filter((control) => !(isHistoricControl(control) && superseded.has(control.id)))
}

// O controle vinculado que substituiu este histórico, se existir (para avisar e levar até ele).
export function findLinkedFor(historic, controls) {
  if (!historic?.sheetName) return null
  const id = historic.id
  return (Array.isArray(controls) ? controls : []).find(
    (control) => typeof control?.processId === 'string' && control.processId !== '' && buildHistoricControlId(control.sheetName) === id
  ) ?? null
}

export function sameFamily(historicKind, processCategory) {
  return FAMILY[historicKind] !== undefined && FAMILY[historicKind] === FAMILY[processCategory]
}

function omitEmpty(control) {
  const next = {}
  for (const [key, value] of Object.entries(control)) {
    if (key === 'processId' || (value !== null && value !== undefined && value !== '')) next[key] = value
  }
  return next
}

// -> { ok: true, control, stats: { paired, unpaired, processWithoutPair, total } }
//  | { ok: false, reason: 'nao-historico' | 'tipo-diferente' | 'sem-processo' | 'referencia-longa' | 'invalido', errors }
export function buildLinkedFromHistoric(historic, process) {
  if (!historic || !isHistoricControl(historic)) return { ok: false, reason: 'nao-historico', errors: [] }
  if (!process || typeof process.id !== 'string' || process.id === '') return { ok: false, reason: 'sem-processo', errors: [] }
  if (!sameFamily(historic.kind, process.category)) return { ok: false, reason: 'tipo-diferente', errors: [] }
  const processRef = text(process.name) || text(process.processNumber) || process.id
  if (processRef.length > MAX_REF_LENGTH) return { ok: false, reason: 'referencia-longa', errors: [] }

  const rest = {}
  for (const [key, value] of Object.entries(historic)) {
    if (!DROPPED_KEYS.includes(key)) rest[key] = value
  }
  // Os itens do histórico voltam a ser "da planilha"; o casamento com o processo (PO + descrição, só candidato único)
  // os marca como `chegadas` e guarda o `processItemId`, sem perder nenhum valor da aba.
  const sheetItems = (Array.isArray(historic.items) ? historic.items : []).map((item) => ({ ...item, source: 'planilha' }))
  const pairing = pairSheetItemsWithProcess(sheetItems, processToControl(process), { processName: process.name })
  const control = omitEmpty({
    ...rest,
    processId: process.id,
    processRef,
    status: 'andamento',
    kind: process.category,
    source: 'planilha',
    items: pairing.items.map((item, index) => ({ ...item, order: index })),
  })
  const check = validateControlDraft(control)
  if (!check.valid) return { ok: false, reason: 'invalido', errors: check.errors }
  return {
    ok: true,
    control,
    stats: { paired: pairing.paired, unpaired: pairing.unpaired, processWithoutPair: pairing.processWithoutPair, total: pairing.items.length },
  }
}
