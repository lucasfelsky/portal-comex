// Vincular um controle HISTÓRICO (`hist-*`, sem processo, somente leitura) a um processo de Chegadas: cria o controle
// editável do processo (id = processId) com os dados da aba, pelo mesmo caminho da importação vinculada
// (`createImportedControls`), então NÃO muda rules. O histórico antigo não pode ser apagado (rules negam delete): a lista
// o esconde quando já existe um controle vinculado com a mesma aba (`sheetName`).
// A PREVISÃO (`prev-*`, Consolidada sem processo, editável) também vira o controle do processo CON de Chegadas, mas pela transação
// `linkPrevisionToProcess` do repositório (cria o controle do processo e regrava a Previsão com a revisão +1); aqui só se monta
// o controle novo (`buildLinkedFromPrevision`, puro).

import { normalizeComparableText } from '../processes/processStatus'
import { buildHistoricControlId, buildPrevisionControlId, isPrevisionControl, validateControlDraft } from './controlModel'
import { controlReferenceDate } from './controlEngine'
import { pairSheetItemsWithProcess } from './controlImport'
import { isValidDateKey } from './controlTariffs'
import { processToControl, refreshExistingTariffs } from './processToControl'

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

// Ids `prev-*` (Previsão sem processo) que já têm o controle vinculado correspondente (mesmo nome): saem da lista.
export function supersededPrevisionIds(controls) {
  const ids = new Set()
  for (const control of Array.isArray(controls) ? controls : []) {
    if (typeof control?.processId === 'string' && control.processId !== '' && text(control.sheetName) !== '') {
      ids.add(buildPrevisionControlId(control.sheetName))
    }
  }
  return ids
}

export function hideSupersededHistoric(controls) {
  const list = Array.isArray(controls) ? controls : []
  const historic = supersededHistoricIds(list)
  const prevision = supersededPrevisionIds(list)
  return list.filter(
    (control) => !(isHistoricControl(control) && historic.has(control.id)) && !(isPrevisionControl(control) && prevision.has(control.id))
  )
}

// O controle vinculado que substituiu este histórico ou esta Previsão, se existir (para avisar e levar até ele).
export function findLinkedFor(source, controls) {
  if (!source?.sheetName) return null
  const id = source.id
  const idOf = isPrevisionControl(source) ? buildPrevisionControlId : buildHistoricControlId
  return (Array.isArray(controls) ? controls : []).find(
    (control) => typeof control?.processId === 'string' && control.processId !== '' && idOf(control.sheetName) === id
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

const norm = (value) => normalizeComparableText(String(value ?? '')).trim()
// As datas da Previsão são previstas: o vínculo apaga todas e deixa valer as do processo.
const PREVISION_DATE_KEYS = ['etd', 'eta', 'ddl']

// 2ª passada do casamento: item `dbcorp` ainda sem par casa com o item do processo ainda sem par quando a PO tem EXATAMENTE
// 1 de cada lado (a descrição pode diferir). Vira `chegadas` + `processItemId`, mantendo os valores; nunca acrescenta item.
function pairRemainingByPo(items, snapshotItems) {
  const takenIds = new Set(items.filter((item) => item.processItemId).map((item) => item.processItemId))
  const freeProcess = snapshotItems.filter((candidate) => !takenIds.has(candidate.processItemId))
  const isOpen = (item) => item.source === 'dbcorp' && !item.processItemId
  let extra = 0
  const next = items.map((item) => {
    const po = norm(item.po)
    if (!isOpen(item) || po === '') return item
    const sameSide = items.filter((other) => isOpen(other) && norm(other.po) === po)
    const sameProcess = freeProcess.filter((candidate) => norm(candidate.po) === po)
    if (sameSide.length !== 1 || sameProcess.length !== 1) return item
    extra += 1
    return { ...item, source: 'chegadas', processItemId: sameProcess[0].processItemId }
  })
  return { items: next, extra }
}

// Controle do processo a partir da PREVISÃO. Mantém o que foi digitado (PTAX, custos, seguro, packing, frete/THC/BL do `draft`,
// notas, nome da aba); o ETD/ETA do processo SUBSTITUEM os previstos (e o DDL previsto sai); as tarifas NÃO fixadas (`pinned`)
// trocam pela vigência da data nova; os itens `dbcorp` casam com os do processo por (PO, descrição) e, sobrando 1 de cada lado
// na mesma PO, por PO. Item sem par continua `dbcorp` (o kg não dobra: nenhum item do processo é acrescentado).
// -> { ok: true, control, stats: { paired, unpaired, processWithoutPair, total } }
//  | { ok: false, reason: 'nao-previsao' | 'sem-processo' | 'tipo-diferente' | 'referencia-longa' | 'invalido', errors }
export function buildLinkedFromPrevision(previsao, process, { tariffDocs = [], todayKey = '' } = {}) {
  if (!previsao || !isPrevisionControl(previsao)) return { ok: false, reason: 'nao-previsao', errors: [] }
  if (!process || typeof process.id !== 'string' || process.id === '') return { ok: false, reason: 'sem-processo', errors: [] }
  if (process.category !== 'CONSOLIDADO') return { ok: false, reason: 'tipo-diferente', errors: [] }
  const processRef = text(process.name) || text(process.processNumber) || process.id
  if (processRef.length > MAX_REF_LENGTH) return { ok: false, reason: 'referencia-longa', errors: [] }

  const rest = {}
  for (const [key, value] of Object.entries(previsao)) {
    if (!DROPPED_KEYS.includes(key)) rest[key] = value
  }
  const snapshot = processToControl(process)

  const draft = { ...(previsao.draft ?? {}) }
  for (const key of PREVISION_DATE_KEYS) delete draft[key]
  if (isValidDateKey(snapshot.etd)) draft.etd = snapshot.etd
  if (isValidDateKey(snapshot.eta)) draft.eta = snapshot.eta

  const first = pairSheetItemsWithProcess(Array.isArray(previsao.items) ? previsao.items : [], snapshot, { processName: process.name, keepUnpairedSource: true })
  const second = pairRemainingByPo(first.items, snapshot.items)
  const paired = first.paired + second.extra

  const control = omitEmpty({
    ...rest,
    processId: process.id,
    processRef,
    status: 'andamento',
    kind: 'CONSOLIDADO',
    source: 'portal',
    draft,
    // Só troca a vigência com as tarifas carregadas; sem elas ficam as da Previsão (as `pinned` ficam sempre).
    tariffs:
      Array.isArray(tariffDocs) && tariffDocs.length > 0 && previsao.tariffs
        ? refreshExistingTariffs(previsao.tariffs, tariffDocs, controlReferenceDate({ draft }, todayKey))
        : previsao.tariffs,
    items: second.items.map((item, index) => ({ ...item, order: index })),
  })
  const check = validateControlDraft(control)
  if (!check.valid) return { ok: false, reason: 'invalido', errors: check.errors }
  return {
    ok: true,
    control,
    stats: {
      paired,
      unpaired: second.items.length - paired,
      processWithoutPair: Math.max(0, snapshot.items.length - paired),
      total: second.items.length,
    },
  }
}
