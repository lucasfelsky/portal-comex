import { collection, doc, getDoc, getDocs, query, runTransaction, serverTimestamp, where } from 'firebase/firestore/lite'
import { auth, firestore, isFirebaseConfigured } from '../lib/firebase'
import {
  CONTROL_EDIT_FIELDS,
  CONTROL_PTAX_SOURCES,
  CONTROL_SYNC_FIELDS,
  buildHistoricControlId,
  buildPrevisionControlId,
  isHistoricControlId,
  isPrevisionControlId,
  validateControlDraft,
  validateDeadlines,
} from '../features/controle/controlModel'
import { describeEditSections } from '../features/controle/controlEditing'
import { buildHistoryEntry, historyIdFor, normalizeHistoryEntry, sortHistory, validateHistoryEntry } from '../features/controle/controlHistory'
import { createAuditEvent } from './auditRepository'
import { getDailyPtaxRates } from './exchangeRatesRepository'

// Controles do Portal: 1 doc por controle em `controls/{controlId}` (só admin; rules da C1). Leitura da coleção
// inteira (≈200 docs com os itens embutidos). Escritas: criar a partir de um processo (C3), atualizar por patch
// (C3: "Atualizar" e packing list) e atualizar o PTAX (C2). Controle histórico é somente leitura. Toda atualização
// grava o doc inteiro com trava de revisão. C9: TODA gravação de controle grava também o registro do histórico
// (`controlHistory/<controlId>__r<revisão>`) na MESMA transação; este é o único arquivo que escreve nas duas coleções.
const STORAGE_KEY = 'sq-comex-controls'
const HISTORY_STORAGE_KEY = 'sq-comex-control-history'
const COLLECTION_ID = 'controls'
const HISTORY_COLLECTION_ID = 'controlHistory'
const MAX_ACTOR_NAME = 120
const NOT_AUTHENTICATED_MESSAGE = 'Usuário não autenticado: não foi possível gravar o controle.'

export const CONTROL_REVISION_CONFLICT_CODE = 'control/revision-conflict'
export const CONTROL_HISTORIC_READONLY_CODE = 'control/historic-readonly'
export const CONTROL_NOT_FOUND_CODE = 'control/not-found'
export const CONTROL_ALREADY_EXISTS_CODE = 'control/already-exists'
export const CONTROL_INVALID_PATCH_CODE = 'control/invalid-patch'
export const CONTROL_INVALID_PROCESS_ID_CODE = 'control/invalid-process-id'

function toDateOrNull(value) {
  if (!value) return null
  if (typeof value.toDate === 'function') return value.toDate()
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function codedError(code, message) {
  return Object.assign(new Error(message), { code })
}

// Normaliza o doc lido: datas de autoria viram Date, listas ausentes viram [] e a revisão vira inteiro.
function normalizeControl(id, data) {
  return {
    ...data,
    id,
    revision: Number.isInteger(data?.revision) ? data.revision : 0,
    items: Array.isArray(data?.items) ? data.items : [],
    packingList: Array.isArray(data?.packingList) ? data.packingList : [],
    operationalCosts: Array.isArray(data?.operationalCosts) ? data.operationalCosts : [],
    createdAt: toDateOrNull(data?.createdAt),
    updatedAt: toDateOrNull(data?.updatedAt),
  }
}

function readLocalControls() {
  const stored = window.localStorage.getItem(STORAGE_KEY)
  if (!stored) return []
  try {
    const parsed = JSON.parse(stored)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function writeLocalControls(controls) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(controls))
}

function readLocalHistory() {
  const stored = window.localStorage.getItem(HISTORY_STORAGE_KEY)
  if (!stored) return []
  try {
    const parsed = JSON.parse(stored)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

// Fallback sem Firebase: acrescenta registros (mesmo id determinístico; nunca duplica).
function appendLocalHistory(entries, now) {
  const current = readLocalHistory()
  const known = new Set(current.map((item) => item.id))
  const added = entries.filter((entry) => !known.has(entry.id)).map((entry) => ({ ...entry, at: now }))
  window.localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify([...current, ...added]))
}

// Monta e VALIDA o registro (mesmos tetos das rules) ANTES de qualquer escrita: registro inválido = a gravação nem começa.
function buildHistoryOrThrow({ controlId, revision, history = {}, before, after, uid, actorName }) {
  const entry = buildHistoryEntry({
    controlId,
    revision,
    kind: history.kind,
    auto: history.auto === true,
    event: history.event,
    before,
    after,
    actor: { uid, name: actorName },
  })
  const check = validateHistoryEntry(entry)
  if (!check.valid) throw codedError(CONTROL_INVALID_PATCH_CODE, `Histórico inválido: ${check.errors[0]}`)
  return entry
}

function resolveActorName(actor) {
  return String(actor?.name ?? actor?.email ?? 'Usuário').slice(0, MAX_ACTOR_NAME)
}

async function auditBestEffort(action, controlId, revision, actor, detail = '') {
  // Auditoria é melhor-esforço: a escrita já foi feita, falha aqui não vira erro na tela. Sem nome de processo,
  // preço ou kg no texto.
  try {
    await createAuditEvent({
      action,
      actor: actor?.name ?? actor?.email ?? 'Sistema',
      target: `Controle ${controlId} · revisão ${revision}${detail ? ` · ${detail}` : ''}`,
    })
  } catch {
    // ignorado de propósito
  }
}

// -> lista de controles (todos). Sem ordenação: quem chama ordena.
export async function listControls() {
  if (!isFirebaseConfigured || !firestore) {
    return readLocalControls().map((item) => normalizeControl(item.id, item))
  }
  const snapshot = await getDocs(collection(firestore, COLLECTION_ID))
  return snapshot.docs.map((item) => normalizeControl(item.id, item.data()))
}

// -> controle ou null (inexistente).
export async function getControl(controlId) {
  if (typeof controlId !== 'string' || controlId === '') return null
  if (!isFirebaseConfigured || !firestore) {
    const found = readLocalControls().find((item) => item.id === controlId)
    return found ? normalizeControl(found.id, found) : null
  }
  const snapshot = await getDoc(doc(firestore, COLLECTION_ID, controlId))
  return snapshot.exists() ? normalizeControl(snapshot.id, snapshot.data()) : null
}

// Escrita com trava de revisão, comum às atualizações: lê o doc, recusa inexistente/histórico/revisão defasada,
// monta o doc novo com `buildNext(dadosAtuais)` e grava o doc INTEIRO (sem merge) com `revision + 1` e a autoria
// de atualização. `createdAt`, `createdById`, `processId` e `source` seguem no doc porque `buildNext` parte dele.
async function writeControlUpdate(controlId, buildNext, expectedRevision, actor, history = {}) {
  const actorName = resolveActorName(actor)

  if (!isFirebaseConfigured || !firestore) {
    const current = readLocalControls()
    const existing = current.find((item) => item.id === controlId)
    if (!existing) throw codedError(CONTROL_NOT_FOUND_CODE, 'Controle não encontrado.')
    if (existing.processId === null && existing.status !== 'previsao') throw codedError(CONTROL_HISTORIC_READONLY_CODE, 'Controle histórico é somente leitura.')
    if ((existing.revision ?? 0) !== expectedRevision) throw codedError(CONTROL_REVISION_CONFLICT_CODE, 'revision-conflict')
    const updated = {
      ...buildNext(existing),
      revision: expectedRevision + 1,
      updatedAt: new Date().toISOString(),
      updatedById: 'local',
      updatedByName: actorName,
    }
    const entry = buildHistoryOrThrow({ controlId, revision: expectedRevision + 1, history, before: existing, after: updated, uid: 'local', actorName })
    writeLocalControls(current.map((item) => (item.id === controlId ? updated : item)))
    appendLocalHistory([{ id: historyIdFor(controlId, expectedRevision + 1), ...entry }], updated.updatedAt)
    return
  }

  const uid = auth?.currentUser?.uid
  if (!uid) throw new Error(NOT_AUTHENTICATED_MESSAGE)

  const ref = doc(firestore, COLLECTION_ID, controlId)
  await runTransaction(firestore, async (transaction) => {
    const snapshot = await transaction.get(ref)
    if (!snapshot.exists()) throw codedError(CONTROL_NOT_FOUND_CODE, 'Controle não encontrado.')
    const data = snapshot.data()
    if (data.processId === null && data.status !== 'previsao') throw codedError(CONTROL_HISTORIC_READONLY_CODE, 'Controle histórico é somente leitura.')
    const currentRevision = Number.isInteger(data.revision) ? data.revision : 0
    if (currentRevision !== expectedRevision) throw codedError(CONTROL_REVISION_CONFLICT_CODE, 'revision-conflict')

    // Sem `merge`: o doc inteiro é substituído, como a rule exige (autorias de criação preservadas).
    const next = {
      ...buildNext(data),
      revision: expectedRevision + 1,
      updatedAt: serverTimestamp(),
      updatedById: uid,
      updatedByName: actorName,
    }
    // C9: o registro entra na MESMA transação (as rules conferem, por getAfter, que o controle gravado junto ficou nesta revisão).
    const entry = buildHistoryOrThrow({ controlId, revision: expectedRevision + 1, history, before: data, after: next, uid, actorName })
    transaction.set(ref, next)
    transaction.set(doc(firestore, HISTORY_COLLECTION_ID, historyIdFor(controlId, expectedRevision + 1)), { ...entry, at: serverTimestamp() })
  })
}

function validatePtax(ptax) {
  const valid =
    ptax &&
    typeof ptax.rate === 'number' &&
    Number.isFinite(ptax.rate) &&
    ptax.rate > 0 &&
    CONTROL_PTAX_SOURCES.includes(ptax.source) &&
    typeof ptax.marginPct === 'number' &&
    Number.isFinite(ptax.marginPct)
  if (!valid) throw codedError('control/invalid-ptax', 'PTAX inválido.')
  return { rate: ptax.rate, quotedAt: ptax.quotedAt ?? null, source: ptax.source, marginPct: ptax.marginPct }
}

// Atualiza o PTAX de um controle NÃO histórico (doc inteiro, `revision + 1`, `createdAt` preservado).
// Histórico (id `hist-...` ou `processId` nulo) é recusado ANTES de qualquer chamada ao Firestore.
// Revisão defasada lança `{ code: 'control/revision-conflict' }`. -> { revision }
export async function updateControlPtax(controlId, ptax, { expectedRevision } = {}, actor = null) {
  if (isHistoricControlId(controlId)) {
    throw codedError(CONTROL_HISTORIC_READONLY_CODE, 'Controle histórico é somente leitura.')
  }
  const nextPtax = validatePtax(ptax)

  // Câmbio; "Automático" quando a cotação veio do Banco Central.
  await writeControlUpdate(controlId, (data) => ({ ...data, ptax: nextPtax }), expectedRevision, actor, { kind: 'cambio', auto: nextPtax.source === 'bcb' })
  await auditBestEffort('PTAX do controle atualizado', controlId, expectedRevision + 1, actor)

  return { revision: expectedRevision + 1 }
}

// Chaves opcionais NÃO podem ir como `null` ou '' (as rules aceitam ausência, não null): viram ausência.
function isEmptyOptional(value) {
  return value === undefined || value === null || value === ''
}

// Atualiza um controle NÃO histórico por patch. Só aceita chaves de CONTROL_SYNC_FIELDS (processRef, kind,
// dangerousGoods, incoterm, pod, draft, items, packingList, tariffs); valor null/''/undefined REMOVE a chave
// opcional. O documento final é validado com validateControlDraft. Doc inteiro, `revision + 1`, histórico
// recusado antes do Firestore, conflito -> 'control/revision-conflict'. -> { revision }
export async function updateControl(controlId, patch, { expectedRevision, history } = {}, actor = null) {
  if (isHistoricControlId(controlId)) {
    throw codedError(CONTROL_HISTORIC_READONLY_CODE, 'Controle histórico é somente leitura.')
  }
  const keys = patch && typeof patch === 'object' ? Object.keys(patch) : []
  if (keys.length === 0 || keys.some((key) => !CONTROL_SYNC_FIELDS.includes(key))) {
    throw codedError(CONTROL_INVALID_PATCH_CODE, 'Alteração não permitida no controle.')
  }

  const buildNext = (data) => {
    const next = { ...data }
    for (const key of keys) {
      if (isEmptyOptional(patch[key])) delete next[key]
      else next[key] = patch[key]
    }
    const probe = { ...next }
    delete probe.id // só existe no fallback local
    const check = validateControlDraft(probe)
    if (!check.valid) throw codedError(CONTROL_INVALID_PATCH_CODE, `Controle inválido: ${check.errors[0]}`)
    return next
  }

  await writeControlUpdate(controlId, buildNext, expectedRevision, actor, history)
  await auditBestEffort('Controle atualizado', controlId, expectedRevision + 1, actor)

  return { revision: expectedRevision + 1 }
}

// Grava a edição de valores (C3b) de um controle NÃO histórico. Só aceita chaves de CONTROL_EDIT_FIELDS (items, draft,
// operationalCosts, insurance, tariffs); null/''/undefined nessas chaves é recusado (nenhuma é removível por aqui).
// `draft` vai inteiro. Doc inteiro, `revision + 1`, histórico recusado antes do Firestore, conflito ->
// 'control/revision-conflict', documento final validado. Auditoria: 'Controle editado' com as seções, sem valores.
export async function updateControlEdits(controlId, patch, { expectedRevision, history } = {}, actor = null) {
  if (isHistoricControlId(controlId)) {
    throw codedError(CONTROL_HISTORIC_READONLY_CODE, 'Controle histórico é somente leitura.')
  }
  const keys = patch && typeof patch === 'object' ? Object.keys(patch) : []
  if (keys.length === 0 || keys.some((key) => !CONTROL_EDIT_FIELDS.includes(key) || isEmptyOptional(patch[key]))) {
    throw codedError(CONTROL_INVALID_PATCH_CODE, 'Alteração não permitida no controle.')
  }

  let before = null // o controle lido pela escrita (rotula a seção `draft` da auditoria: "datas" quando só o ETD mudou)
  const buildNext = (data) => {
    before = data
    const next = { ...data }
    for (const key of keys) next[key] = patch[key]
    const probe = { ...next }
    delete probe.id // só existe no fallback local
    const check = validateControlDraft(probe)
    if (!check.valid) throw codedError(CONTROL_INVALID_PATCH_CODE, `Controle inválido: ${check.errors[0]}`)
    return next
  }

  await writeControlUpdate(controlId, buildNext, expectedRevision, actor, { kind: 'valores', ...history })
  await auditBestEffort('Controle editado', controlId, expectedRevision + 1, actor, describeEditSections(patch, before).join(', '))

  return { revision: expectedRevision + 1 }
}

// Grava os prazos (C5.4) de um controle NÃO histórico: `deadlines` inteiro (o mapa que a tela montou com
// `controlDeadlines.js`); vazio ({} ou null) REMOVE a chave. Validado com `validateDeadlines` e com o controle final. Doc inteiro,
// `revision + 1`, histórico recusado antes do Firestore, conflito -> 'control/revision-conflict'. As rules só conferem a chave de
// topo `deadlines` (o conteúdo é validado aqui). Auditoria: só "Prazos do controle atualizados" com a revisão. -> { revision }
export async function updateControlDeadlines(controlId, deadlines, { expectedRevision, history } = {}, actor = null) {
  if (isHistoricControlId(controlId)) {
    throw codedError(CONTROL_HISTORIC_READONLY_CODE, 'Controle histórico é somente leitura.')
  }
  const check = validateDeadlines(deadlines)
  if (!check.valid || !Number.isInteger(expectedRevision)) {
    throw codedError(CONTROL_INVALID_PATCH_CODE, `Prazos inválidos: ${check.errors[0] ?? 'revisão ausente.'}`)
  }
  const empty = deadlines === null || deadlines === undefined || Object.keys(deadlines).length === 0

  const buildNext = (data) => {
    const next = { ...data }
    if (empty) delete next.deadlines
    else next.deadlines = deadlines
    const probe = { ...next }
    delete probe.id // só existe no fallback local
    const result = validateControlDraft(probe)
    if (!result.valid) throw codedError(CONTROL_INVALID_PATCH_CODE, `Controle inválido: ${result.errors[0]}`)
    return next
  }

  await writeControlUpdate(controlId, buildNext, expectedRevision, actor, { kind: 'prazos', ...history })
  await auditBestEffort('Prazos do controle atualizados', controlId, expectedRevision + 1, actor)
  return { revision: expectedRevision + 1 }
}

// Cria `controls/{control.processId}` a partir de um controle montado por buildControlFromProcess. Recusa id `hist-*`
// (control/invalid-process-id), controle inválido (control/invalid-patch) e doc existente (transação:
// control/already-exists). Grava revision 1, createdAt/updatedAt = serverTimestamp(), uid e nome (≤120). Chaves
// opcionais null/''/undefined são OMITIDAS. -> { id, revision: 1 }
export async function createControlFromProcess(control, actor = null) {
  const id = control?.processId
  if (typeof id !== 'string' || id === '' || isHistoricControlId(id) || id.startsWith('hist-') || isPrevisionControlId(id) || id.startsWith('prev-')) {
    throw codedError(CONTROL_INVALID_PROCESS_ID_CODE, 'Este processo não pode ter controle vinculado.')
  }
  const base = {}
  for (const [key, value] of Object.entries(control)) {
    if (!isEmptyOptional(value)) base[key] = value
  }
  const check = validateControlDraft(base)
  if (!check.valid) throw codedError(CONTROL_INVALID_PATCH_CODE, `Controle inválido: ${check.errors[0]}`)
  const actorName = resolveActorName(actor)

  if (!isFirebaseConfigured || !firestore) {
    const current = readLocalControls()
    if (current.some((item) => item.id === id)) throw codedError(CONTROL_ALREADY_EXISTS_CODE, 'Este processo já tem controle.')
    const now = new Date().toISOString()
    const entry = buildHistoryOrThrow({ controlId: id, revision: 1, history: { kind: 'criacao' }, before: null, after: base, uid: 'local', actorName })
    writeLocalControls([
      ...current,
      { ...base, id, revision: 1, createdAt: now, createdById: 'local', createdByName: actorName, updatedAt: now, updatedById: 'local', updatedByName: actorName },
    ])
    appendLocalHistory([{ id: historyIdFor(id, 1), ...entry }], now)
  } else {
    const uid = auth?.currentUser?.uid
    if (!uid) throw new Error(NOT_AUTHENTICATED_MESSAGE)

    const ref = doc(firestore, COLLECTION_ID, id)
    const entry = buildHistoryOrThrow({ controlId: id, revision: 1, history: { kind: 'criacao' }, before: null, after: base, uid, actorName })
    await runTransaction(firestore, async (transaction) => {
      const snapshot = await transaction.get(ref)
      if (snapshot.exists()) throw codedError(CONTROL_ALREADY_EXISTS_CODE, 'Este processo já tem controle.')
      transaction.set(ref, {
        ...base,
        revision: 1,
        createdAt: serverTimestamp(),
        createdById: uid,
        createdByName: actorName,
        updatedAt: serverTimestamp(),
        updatedById: uid,
        updatedByName: actorName,
      })
      transaction.set(doc(firestore, HISTORY_COLLECTION_ID, historyIdFor(id, 1)), { ...entry, at: serverTimestamp() })
    })
  }

  await auditBestEffort('Controle criado a partir do processo', id, 1, actor)
  return { id, revision: 1 }
}

// Cria a PREVISÃO (controle Consolidado sem processo) em `controls/prev-<slug do nome>`, a partir de um controle montado
// por buildPrevisionFromOrders. Recusa controle que não é previsão ou sem nome utilizável (control/invalid-patch), id inválido
// e doc existente (transação: control/already-exists). Grava revision 1 + `controlHistory/<id>__r1` (kind `criacao`, event
// `previsao`) na MESMA transação. Chaves opcionais null/''/undefined são OMITIDAS. Auditoria sem nome, kg nem preço. -> { id, revision: 1 }
export async function createPrevisionControl(control, actor = null) {
  const base = {}
  for (const [key, value] of Object.entries(control ?? {})) {
    if (!isEmptyOptional(value)) base[key] = value
  }
  if (base.processId !== undefined && base.processId !== null) {
    throw codedError(CONTROL_INVALID_PATCH_CODE, 'Previsão não tem processo.')
  }
  base.processId = null
  const id = buildPrevisionControlId(base.sheetName ?? base.processRef)
  if (!id) throw codedError(CONTROL_INVALID_PROCESS_ID_CODE, 'Nome inválido para a previsão.')
  const check = validateControlDraft(base)
  if (!check.valid) throw codedError(CONTROL_INVALID_PATCH_CODE, `Controle inválido: ${check.errors[0]}`)
  if (base.status !== 'previsao') throw codedError(CONTROL_INVALID_PATCH_CODE, 'Controle inválido: só a previsão pode ser criada sem processo.')
  const actorName = resolveActorName(actor)
  const history = { kind: 'criacao', event: 'previsao' }

  if (!isFirebaseConfigured || !firestore) {
    const current = readLocalControls()
    if (current.some((item) => item.id === id)) throw codedError(CONTROL_ALREADY_EXISTS_CODE, 'Já existe um controle com este nome.')
    const now = new Date().toISOString()
    const entry = buildHistoryOrThrow({ controlId: id, revision: 1, history, before: null, after: base, uid: 'local', actorName })
    writeLocalControls([
      ...current,
      { ...base, id, revision: 1, createdAt: now, createdById: 'local', createdByName: actorName, updatedAt: now, updatedById: 'local', updatedByName: actorName },
    ])
    appendLocalHistory([{ id: historyIdFor(id, 1), ...entry }], now)
  } else {
    const uid = auth?.currentUser?.uid
    if (!uid) throw new Error(NOT_AUTHENTICATED_MESSAGE)

    const ref = doc(firestore, COLLECTION_ID, id)
    const entry = buildHistoryOrThrow({ controlId: id, revision: 1, history, before: null, after: base, uid, actorName })
    await runTransaction(firestore, async (transaction) => {
      const snapshot = await transaction.get(ref)
      if (snapshot.exists()) throw codedError(CONTROL_ALREADY_EXISTS_CODE, 'Já existe um controle com este nome.')
      transaction.set(ref, {
        ...base,
        revision: 1,
        createdAt: serverTimestamp(),
        createdById: uid,
        createdByName: actorName,
        updatedAt: serverTimestamp(),
        updatedById: uid,
        updatedByName: actorName,
      })
      transaction.set(doc(firestore, HISTORY_COLLECTION_ID, historyIdFor(id, 1)), { ...entry, at: serverTimestamp() })
    })
  }

  await auditBestEffort('Previsão de controle criada', id, 1, actor)
  return { id, revision: 1 }
}

// Vincula a PREVISÃO ao processo CON de Chegadas, numa TRANSAÇÃO só (4 escritas): cria `controls/<process.id>` (revisão 1, kind
// `criacao`, event `vinculoPrevisao`) e regrava a Previsão INALTERADA com `revision + 1` (kind `vinculo`, event `previsaoVinculada`),
// cada uma com o seu registro em `controlHistory` (as rules conferem por getAfter que o controle gravado junto está na mesma
// revisão). Lê antes de escrever: a Previsão tem de existir, ser previsão e estar em `expectedRevision` (senão
// control/revision-conflict: quem a editava em outra aba toma conflito) e `controls/<process.id>` não pode existir
// (control/already-exists). `buildLinked(dadosLidosDaPrevisão)` devolve `{ ok, control }` (ver buildLinkedFromPrevision); ok=false ou
// controle inválido -> control/invalid-patch, sem gravar nada. Auditoria só com o id do processo. -> { id: processId, revision: 1 }
// LIMITAÇÃO CONHECIDA: o repositório não impede re-vincular uma Previsão JÁ vinculada (ela segue `previsao`, só com a revisão
// maior); quem barra é a UI (aviso + vínculo desligado via `findLinkedFor`) e a trava de revisão / já-existe do processo.
export async function linkPrevisionToProcess({ previsionId, expectedRevision, process, buildLinked } = {}, actor = null) {
  const processId = process?.id
  if (
    typeof processId !== 'string' ||
    processId === '' ||
    isHistoricControlId(processId) ||
    processId.startsWith('hist-') ||
    isPrevisionControlId(processId) ||
    processId.startsWith('prev-')
  ) {
    throw codedError(CONTROL_INVALID_PROCESS_ID_CODE, 'Este processo não pode ter controle vinculado.')
  }
  if (!isPrevisionControlId(previsionId) || !Number.isInteger(expectedRevision) || typeof buildLinked !== 'function') {
    throw codedError(CONTROL_INVALID_PATCH_CODE, 'Vínculo inválido: previsão ou revisão ausente.')
  }
  const actorName = resolveActorName(actor)

  // Monta o controle do processo a partir da Previsão lida e valida (mesmas regras de createControlFromProcess).
  function buildLinkedBase(previsionData) {
    if (previsionData.processId !== null && previsionData.processId !== undefined) {
      throw codedError(CONTROL_INVALID_PATCH_CODE, 'Controle inválido: só a previsão pode ser vinculada a um processo.')
    }
    if (previsionData.status !== 'previsao') {
      throw codedError(CONTROL_INVALID_PATCH_CODE, 'Controle inválido: só a previsão pode ser vinculada a um processo.')
    }
    const built = buildLinked({ ...previsionData, id: previsionId })
    if (!built?.ok || !built.control) {
      throw codedError(CONTROL_INVALID_PATCH_CODE, `Vínculo inválido: ${built?.reason ?? built?.errors?.[0] ?? 'não foi possível montar o controle'}.`)
    }
    const base = {}
    for (const [key, value] of Object.entries(built.control)) {
      if (!isEmptyOptional(value)) base[key] = value
    }
    if (base.processId !== processId || base.status !== 'andamento') {
      throw codedError(CONTROL_INVALID_PATCH_CODE, 'Vínculo inválido: o controle montado não é o do processo.')
    }
    const check = validateControlDraft(base)
    if (!check.valid) throw codedError(CONTROL_INVALID_PATCH_CODE, `Controle inválido: ${check.errors[0]}`)
    return base
  }
  const createdHistory = { kind: 'criacao', event: 'vinculoPrevisao' }
  const linkedHistory = { kind: 'vinculo', event: 'previsaoVinculada' }

  if (!isFirebaseConfigured || !firestore) {
    const current = readLocalControls()
    const previsao = current.find((item) => item.id === previsionId)
    if (!previsao) throw codedError(CONTROL_NOT_FOUND_CODE, 'Previsão não encontrada.')
    if ((previsao.revision ?? 0) !== expectedRevision) throw codedError(CONTROL_REVISION_CONFLICT_CODE, 'revision-conflict')
    if (current.some((item) => item.id === processId)) throw codedError(CONTROL_ALREADY_EXISTS_CODE, 'Este processo já tem controle.')
    const base = buildLinkedBase(previsao)
    const now = new Date().toISOString()
    const created = { ...base, id: processId, revision: 1, createdAt: now, createdById: 'local', createdByName: actorName, updatedAt: now, updatedById: 'local', updatedByName: actorName }
    const regrown = { ...previsao, revision: expectedRevision + 1, updatedAt: now, updatedById: 'local', updatedByName: actorName }
    const createdEntry = buildHistoryOrThrow({ controlId: processId, revision: 1, history: createdHistory, before: null, after: base, uid: 'local', actorName })
    const linkedEntry = buildHistoryOrThrow({ controlId: previsionId, revision: expectedRevision + 1, history: linkedHistory, before: previsao, after: regrown, uid: 'local', actorName })
    writeLocalControls([...current.map((item) => (item.id === previsionId ? regrown : item)), created])
    appendLocalHistory(
      [
        { id: historyIdFor(processId, 1), ...createdEntry },
        { id: historyIdFor(previsionId, expectedRevision + 1), ...linkedEntry },
      ],
      now
    )
  } else {
    const uid = auth?.currentUser?.uid
    if (!uid) throw new Error(NOT_AUTHENTICATED_MESSAGE)

    const processRef = doc(firestore, COLLECTION_ID, processId)
    const previsionRef = doc(firestore, COLLECTION_ID, previsionId)
    await runTransaction(firestore, async (transaction) => {
      // Todas as leituras antes de qualquer escrita (regra das transações do Firestore).
      const [previsionSnapshot, processSnapshot] = await Promise.all([transaction.get(previsionRef), transaction.get(processRef)])
      if (!previsionSnapshot.exists()) throw codedError(CONTROL_NOT_FOUND_CODE, 'Previsão não encontrada.')
      const data = previsionSnapshot.data()
      const currentRevision = Number.isInteger(data.revision) ? data.revision : 0
      if (currentRevision !== expectedRevision) throw codedError(CONTROL_REVISION_CONFLICT_CODE, 'revision-conflict')
      if (processSnapshot.exists()) throw codedError(CONTROL_ALREADY_EXISTS_CODE, 'Este processo já tem controle.')

      const base = buildLinkedBase(data)
      // Sem `merge`: a Previsão é regravada INTEIRA (autorias de criação preservadas) só com a revisão e a autoria de atualização novas.
      const next = { ...data, revision: expectedRevision + 1, updatedAt: serverTimestamp(), updatedById: uid, updatedByName: actorName }
      const createdEntry = buildHistoryOrThrow({ controlId: processId, revision: 1, history: createdHistory, before: null, after: base, uid, actorName })
      const linkedEntry = buildHistoryOrThrow({ controlId: previsionId, revision: expectedRevision + 1, history: linkedHistory, before: data, after: next, uid, actorName })
      transaction.set(processRef, {
        ...base,
        revision: 1,
        createdAt: serverTimestamp(),
        createdById: uid,
        createdByName: actorName,
        updatedAt: serverTimestamp(),
        updatedById: uid,
        updatedByName: actorName,
      })
      transaction.set(doc(firestore, HISTORY_COLLECTION_ID, historyIdFor(processId, 1)), { ...createdEntry, at: serverTimestamp() })
      transaction.set(previsionRef, next)
      transaction.set(doc(firestore, HISTORY_COLLECTION_ID, historyIdFor(previsionId, expectedRevision + 1)), { ...linkedEntry, at: serverTimestamp() })
    })
  }

  await auditBestEffort('Previsão vinculada ao processo', processId, 1, actor)
  return { id: processId, revision: 1 }
}

// Cria os controles da IMPORTAÇÃO da planilha (C4.2), idempotente: transação por lote de 10 que LÊ antes, PULA o que
// já existe (nunca `set` em controle existente: o histórico não aceita update e a importação nunca sobrescreve edição) e
// grava revision 1. Id = processId (vinculado) ou `hist-<slug da aba>` (histórico). Cada controle é validado com
// validateControlDraft e chave opcional nula/vazia é OMITIDA (as rules aceitam ausência, não null). Lote que falha
// devolve `failedAt` + `error` e repetir continua dali (o criado vira "já existe"). Uma auditoria, só com números.
// -> { created, skipped, total, failedAt: number | null, error: Error | null }
export async function createImportedControls(controls, actor = null, { onProgress, batchSize = 10 } = {}) {
  const prepared = (Array.isArray(controls) ? controls : []).map((control) => {
    const base = {}
    for (const [key, value] of Object.entries(control ?? {})) {
      if (!isEmptyOptional(value)) base[key] = value
    }
    const linked = typeof base.processId === 'string' && base.processId !== ''
    const id = linked ? base.processId : buildHistoricControlId(base.sheetName)
    if (!id || (linked && (isHistoricControlId(id) || id.startsWith('hist-') || isPrevisionControlId(id) || id.startsWith('prev-'))) || (!linked && base.status === 'previsao')) {
      throw codedError(CONTROL_INVALID_PROCESS_ID_CODE, 'Há controles com id inválido: nenhum foi gravado.')
    }
    if (!linked) base.processId = null
    const check = validateControlDraft(base)
    if (!check.valid) throw codedError(CONTROL_INVALID_PATCH_CODE, `Controle inválido: ${check.errors[0]}`)
    return { id, data: base, linked }
  })
  if (new Set(prepared.map((entry) => entry.id)).size !== prepared.length) {
    throw codedError(CONTROL_INVALID_PATCH_CODE, 'Há controles com o mesmo id: nenhum foi gravado.')
  }

  const actorName = resolveActorName(actor)
  const size = Math.max(1, Math.floor(batchSize))

  const result = { created: 0, skipped: 0, total: prepared.length, failedAt: null, error: null }
  const local = !isFirebaseConfigured || !firestore
  let uid = ''
  if (!local) {
    uid = auth?.currentUser?.uid ?? ''
    if (!uid) throw new Error(NOT_AUTHENTICATED_MESSAGE)
  }
  // C9: registro de histórico (importação, "Automático") só dos controles vinculados; o da planilha (hist-*) não tem. Montado e
  // validado ANTES de qualquer escrita: registro inválido = nada é gravado.
  const histories = new Map()
  for (const entry of prepared) {
    if (!entry.linked) continue
    histories.set(entry.id, buildHistoryOrThrow({ controlId: entry.id, revision: 1, history: { kind: 'importacao', auto: true }, before: null, after: entry.data, uid: local ? 'local' : uid, actorName }))
  }

  for (let start = 0; start < prepared.length; start += size) {
    const batch = prepared.slice(start, start + size)
    try {
      if (local) {
        const current = readLocalControls()
        const byId = new Set(current.map((item) => item.id))
        const now = new Date().toISOString()
        const added = []
        for (const entry of batch) {
          if (byId.has(entry.id)) {
            result.skipped += 1
            continue
          }
          added.push({ ...entry.data, id: entry.id, revision: 1, createdAt: now, createdById: 'local', createdByName: actorName, updatedAt: now, updatedById: 'local', updatedByName: actorName })
          result.created += 1
        }
        writeLocalControls([...current, ...added])
        appendLocalHistory(added.filter((item) => histories.has(item.id)).map((item) => ({ id: historyIdFor(item.id, 1), ...histories.get(item.id) })), now)
      } else {
        const counters = await runTransaction(firestore, async (transaction) => {
          const refs = batch.map((entry) => doc(firestore, COLLECTION_ID, entry.id))
          // Todas as leituras antes de qualquer escrita (regra das transações do Firestore).
          const snapshots = await Promise.all(refs.map((ref) => transaction.get(ref)))
          const out = { created: 0, skipped: 0 }
          batch.forEach((entry, position) => {
            if (snapshots[position].exists()) {
              out.skipped += 1
              return
            }
            transaction.set(refs[position], {
              ...entry.data,
              revision: 1,
              createdAt: serverTimestamp(),
              createdById: uid,
              createdByName: actorName,
              updatedAt: serverTimestamp(),
              updatedById: uid,
              updatedByName: actorName,
            })
            // C9: só o controle vinculado tem histórico (o da planilha, `hist-*`, é somente leitura e não tem registro).
            if (histories.has(entry.id)) {
              transaction.set(doc(firestore, HISTORY_COLLECTION_ID, historyIdFor(entry.id, 1)), { ...histories.get(entry.id), at: serverTimestamp() })
            }
            out.created += 1
          })
          return out
        })
        result.created += counters.created
        result.skipped += counters.skipped
      }
    } catch (error) {
      result.failedAt = start
      result.error = error
      break
    }
    onProgress?.({ done: Math.min(start + size, prepared.length), total: prepared.length })
  }

  if (result.created > 0) {
    try {
      await createAuditEvent({
        action: 'Controles importados da planilha',
        actor: actor?.name ?? actor?.email ?? 'Sistema',
        target: `Importação da planilha · ${result.created} controles criados, ${result.skipped} já existiam`,
      })
    } catch {
      // Auditoria é melhor-esforço: a escrita já foi feita.
    }
  }
  return result
}

// Histórico de UM controle (C9): mais novo primeiro (ordenação no cliente: consulta por `controlId`, sem índice composto).
// Controle histórico (`hist-*`, somente leitura) não tem registros. -> [{ id, revision, kind, auto, summary, changes, ... }]
export async function listControlHistory(controlId) {
  if (typeof controlId !== 'string' || controlId === '' || isHistoricControlId(controlId)) return []
  if (!isFirebaseConfigured || !firestore) {
    return sortHistory(readLocalHistory().filter((item) => item.controlId === controlId).map((item) => normalizeHistoryEntry(item.id, item)))
  }
  const snapshot = await getDocs(query(collection(firestore, HISTORY_COLLECTION_ID), where('controlId', '==', controlId)))
  return sortHistory(snapshot.docs.map((item) => normalizeHistoryEntry(item.id, item.data())))
}

// PTAX de COMPRA do Banco Central (decisão do Lucas): `usd.buy` da callable `getDailyPtaxRates`.
// -> { rate, quotedAt, source: 'bcb' }. A margem dos Parâmetros é somada por quem chama (`marginPct`).
export async function resolvePtax() {
  const rates = await getDailyPtaxRates()
  const buy = Number(rates?.usd?.buy)
  if (!Number.isFinite(buy) || buy <= 0) {
    throw codedError('control/ptax-unavailable', 'A cotação de compra do PTAX não está disponível agora.')
  }
  return { rate: buy, quotedAt: rates?.usd?.quotedAt ?? null, source: 'bcb' }
}
