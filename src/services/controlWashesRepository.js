import { collection, doc, getDocs, query, runTransaction, serverTimestamp, where } from 'firebase/firestore/lite'
import { auth, firestore, isFirebaseConfigured } from '../lib/firebase'
import {
  CONTROL_WASH_AUTHORING_FIELDS,
  CONTROL_WASH_SCHEMA_VERSION,
  isValidWashId,
  validateWash,
} from '../features/controle/controlWashes'
import { createAuditEvent } from './auditRepository'

// Lavagens de contêiner do Controle (C5.1): 1 doc por contêiner em `controlWashes/{washId}` (só admin; rules da C5).
// Ids: `<processId>__<containerId>` (automática), `hist-<slug>` (aba LAVAÇÃO) ou `man-<20>` (manual). Nunca apaga
// (`delete: if false`): a devolução removida no processo marca `returnRemoved`. `revision` é trava otimista: 1 na criação
// e +1 a cada update; o cliente grava o doc inteiro. O nome da coleção só aparece neste arquivo.
const STORAGE_KEY = 'sq-comex-control-washes'
const COLLECTION_ID = 'controlWashes'
const DEFAULT_BATCH_SIZE = 20
const MAX_ACTOR_NAME = 120
const NOT_AUTHENTICATED_MESSAGE = 'Usuário não autenticado: não foi possível gravar a lavação.'
const MANUAL_ID_LENGTH = 20
const MANUAL_ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

export const CONTROL_WASH_REVISION_CONFLICT_CODE = 'controlWash/revision-conflict'
export const CONTROL_WASH_NOT_FOUND_CODE = 'controlWash/not-found'
export const CONTROL_WASH_INVALID_CODE = 'controlWash/invalid'
export const CONTROL_WASH_INVALID_PATCH_CODE = 'controlWash/invalid-patch'

// O que `updateControlWash` aceita mudar. `origin`, `processId` e `containerId` são imutáveis nas rules; `createdAt`,
// `createdById` e a autoria de atualização vêm do repositório.
export const CONTROL_WASH_PATCH_FIELDS = ['status', 'amountBrl', 'paidAt', 'returnedAt', 'notes', 'returnRemoved', 'processRef', 'unit']
// Obrigatórias nas rules: não podem ficar vazias. `processRef` é obrigatório mas pode ser ''.
const NON_EMPTY_PATCH_FIELDS = ['status', 'unit']

function codedError(code, message) {
  return Object.assign(new Error(message), { code })
}

function toDateOrNull(value) {
  if (!value) return null
  if (typeof value.toDate === 'function') return value.toDate()
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function normalizeStored(id, data) {
  return {
    ...data,
    id,
    revision: Number.isInteger(data?.revision) ? data.revision : 0,
    createdAt: toDateOrNull(data?.createdAt),
    updatedAt: toDateOrNull(data?.updatedAt),
  }
}

function readLocal() {
  const stored = window.localStorage.getItem(STORAGE_KEY)
  if (!stored) return []
  try {
    const parsed = JSON.parse(stored)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function writeLocal(docs) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(docs))
}

function resolveActorName(actor) {
  return String(actor?.name ?? actor?.email ?? 'Usuário').slice(0, MAX_ACTOR_NAME)
}

// `man-` + 20 caracteres [A-Za-z0-9] (id das lavações lançadas à mão; o padrão que as rules exigem).
export function generateManualWashId() {
  const bytes = new Uint8Array(MANUAL_ID_LENGTH)
  globalThis.crypto.getRandomValues(bytes)
  return `man-${Array.from(bytes, (byte) => MANUAL_ID_ALPHABET[byte % MANUAL_ID_ALPHABET.length]).join('')}`
}

// Chaves opcionais NÃO podem ir como `null` ou '' (as rules aceitam ausência, não null): viram ausência.
function isEmptyOptional(value) {
  return value === undefined || value === null || value === ''
}

// Retira `id` e os campos de autoria que vieram da tela (o repositório os preenche) e omite chave opcional vazia.
function cleanWashData(entry) {
  const data = {}
  for (const [key, value] of Object.entries(entry)) {
    if (key === 'id' || CONTROL_WASH_AUTHORING_FIELDS.includes(key)) continue
    if (isEmptyOptional(value)) continue
    data[key] = value
  }
  if (!('processRef' in data)) data.processRef = ''
  return data
}

// Auditoria é melhor-esforço e só com números e nomes de campo: nada de unidade, processo, valor ou nome.
async function auditBestEffort(action, target, actor) {
  try {
    await createAuditEvent({ action, actor: actor?.name ?? actor?.email ?? 'Sistema', target })
  } catch {
    // ignorado de propósito
  }
}

// -> lista de lavações (todas). Sem ordenação: quem chama ordena. Só admin lê (rules).
export async function listControlWashes() {
  if (!isFirebaseConfigured || !firestore) {
    return readLocal().map((item) => normalizeStored(item.id, item))
  }
  const snapshot = await getDocs(collection(firestore, COLLECTION_ID))
  return snapshot.docs.map((item) => normalizeStored(item.id, item.data()))
}

// -> lavações de um processo (`where processId ==`, índice de campo único automático). processId vazio -> [].
export async function listControlWashesByProcess(processId) {
  const id = typeof processId === 'string' ? processId.trim() : ''
  if (id === '') return []
  if (!isFirebaseConfigured || !firestore) {
    return readLocal()
      .filter((item) => item.processId === id)
      .map((item) => normalizeStored(item.id, item))
  }
  const snapshot = await getDocs(query(collection(firestore, COLLECTION_ID), where('processId', '==', id)))
  return snapshot.docs.map((item) => normalizeStored(item.id, item.data()))
}

// Cria lavações (cada item: { id, ...campos }, a saída de `parseWashSheet`, do "Nova lavação" ou da sincronização),
// idempotente: lotes de 20 numa transação que LÊ antes e só cria o que NÃO existe (nunca sobrescreve). Valida o lote
// inteiro antes de gravar (id coerente com a origem, `validateWash`); id repetido na entrada também é recusado.
// Falha num lote devolve `failedAt` (índice do 1º item do lote) e `error`; repetir a chamada continua dali.
// -> { created, skipped, total, failedAt: number | null, error: Error | null }
export async function createControlWashes(washes, actor = null, { batchSize = DEFAULT_BATCH_SIZE, onProgress } = {}) {
  const entries = Array.isArray(washes) ? washes : []
  const seen = new Set()
  for (const entry of entries) {
    const data = entry && typeof entry === 'object' ? cleanWashData(entry) : null
    const valid = data && validateWash(data).valid && isValidWashId(entry.id, data) && !seen.has(entry.id)
    if (!valid) throw codedError(CONTROL_WASH_INVALID_CODE, 'Há lavações inválidas: nenhuma foi gravada.')
    seen.add(entry.id)
  }

  const actorName = resolveActorName(actor)
  const size = Math.max(1, Math.floor(batchSize))
  const result = { created: 0, skipped: 0, total: entries.length, failedAt: null, error: null }

  let uid = ''
  if (isFirebaseConfigured && firestore) {
    uid = auth?.currentUser?.uid ?? ''
    if (!uid) throw new Error(NOT_AUTHENTICATED_MESSAGE)
  }

  const build = (entry, extra) => ({
    ...cleanWashData(entry),
    schemaVersion: CONTROL_WASH_SCHEMA_VERSION,
    revision: 1,
    createdByName: actorName,
    updatedByName: actorName,
    ...extra,
  })

  for (let start = 0; start < entries.length; start += size) {
    const batch = entries.slice(start, start + size)
    try {
      if (!isFirebaseConfigured || !firestore) {
        const current = readLocal()
        const ids = new Set(current.map((item) => item.id))
        const now = new Date().toISOString()
        for (const entry of batch) {
          if (ids.has(entry.id)) {
            result.skipped += 1
            continue
          }
          current.push({ id: entry.id, ...build(entry, { createdAt: now, createdById: 'local', updatedAt: now, updatedById: 'local' }) })
          ids.add(entry.id)
          result.created += 1
        }
        writeLocal(current)
      } else {
        const counters = await runTransaction(firestore, async (transaction) => {
          const refs = batch.map((entry) => doc(firestore, COLLECTION_ID, entry.id))
          // Todas as leituras antes de qualquer escrita (regra das transações do Firestore).
          const snapshots = await Promise.all(refs.map((ref) => transaction.get(ref)))
          const outcome = { created: 0, skipped: 0 }
          batch.forEach((entry, position) => {
            if (snapshots[position].exists()) {
              outcome.skipped += 1
              return
            }
            transaction.set(refs[position], build(entry, { createdAt: serverTimestamp(), createdById: uid, updatedAt: serverTimestamp(), updatedById: uid }))
            outcome.created += 1
          })
          return outcome
        })
        result.created += counters.created
        result.skipped += counters.skipped
      }
    } catch (error) {
      result.failedAt = start
      result.error = error
      break
    }
    onProgress?.({ done: Math.min(start + size, entries.length), total: entries.length })
  }

  if (result.created > 0) {
    await auditBestEffort('Lavações de contêiner registradas', `Lavações · ${result.created} criadas, ${result.skipped} já existentes`, actor)
  }
  return result
}

// Exclui UMA lavação (só admin, pelas rules). `expectedRevision` evita apagar o que mudou em outra sessão (conflito ->
// 'controlWash/revision-conflict'); inexistente -> 'controlWash/not-found'. Auditoria só com a origem (sem unidade nem valor).
// -> { deleted: true }
export async function deleteControlWash(washId, { expectedRevision } = {}, actor = null) {
  if (typeof washId !== 'string' || washId === '' || !Number.isInteger(expectedRevision)) {
    throw codedError(CONTROL_WASH_INVALID_PATCH_CODE, 'Exclusão não permitida na lavação.')
  }
  let origin = ''
  if (!isFirebaseConfigured || !firestore) {
    const current = readLocal()
    const existing = current.find((item) => item.id === washId)
    if (!existing) throw codedError(CONTROL_WASH_NOT_FOUND_CODE, 'Lavação não encontrada.')
    if ((existing.revision ?? 0) !== expectedRevision) throw codedError(CONTROL_WASH_REVISION_CONFLICT_CODE, 'revision-conflict')
    origin = String(existing.origin ?? '')
    writeLocal(current.filter((item) => item.id !== washId))
  } else {
    const uid = auth?.currentUser?.uid
    if (!uid) throw new Error(NOT_AUTHENTICATED_MESSAGE)
    const ref = doc(firestore, COLLECTION_ID, washId)
    await runTransaction(firestore, async (transaction) => {
      const snapshot = await transaction.get(ref)
      if (!snapshot.exists()) throw codedError(CONTROL_WASH_NOT_FOUND_CODE, 'Lavação não encontrada.')
      const data = snapshot.data()
      const currentRevision = Number.isInteger(data.revision) ? data.revision : 0
      if (currentRevision !== expectedRevision) throw codedError(CONTROL_WASH_REVISION_CONFLICT_CODE, 'revision-conflict')
      origin = String(data.origin ?? '')
      transaction.delete(ref)
    })
  }
  await auditBestEffort('Lavação de contêiner excluída', `Lavação · origem ${origin || 'desconhecida'}`, actor)
  return { deleted: true }
}

// Atualiza uma lavação por patch. Só aceita CONTROL_WASH_PATCH_FIELDS; null/''/undefined REMOVE a chave opcional
// (amountBrl, paidAt, returnedAt, notes, returnRemoved) e é recusado em status/processRef/unit. O documento final é
// validado com `validateWash`. Doc inteiro, `revision + 1` (conflito -> 'controlWash/revision-conflict'), `origin`,
// `processId`, `containerId` e a autoria de criação preservados. Auditoria só com a revisão e os nomes dos campos.
// -> { revision }
export async function updateControlWash(washId, patch, { expectedRevision } = {}, actor = null) {
  const keys = patch && typeof patch === 'object' ? Object.keys(patch) : []
  if (
    typeof washId !== 'string' ||
    washId === '' ||
    !Number.isInteger(expectedRevision) ||
    keys.length === 0 ||
    keys.some((key) => !CONTROL_WASH_PATCH_FIELDS.includes(key) || (NON_EMPTY_PATCH_FIELDS.includes(key) && isEmptyOptional(patch[key])))
  ) {
    throw codedError(CONTROL_WASH_INVALID_PATCH_CODE, 'Alteração não permitida na lavação.')
  }

  const buildNext = (data) => {
    const next = { ...data }
    for (const key of keys) {
      if (key === 'processRef') next[key] = patch[key] ?? ''
      else if (isEmptyOptional(patch[key])) delete next[key]
      else next[key] = patch[key]
    }
    const probe = { ...next }
    delete probe.id // só existe no fallback local
    const check = validateWash(probe)
    if (!check.valid) throw codedError(CONTROL_WASH_INVALID_PATCH_CODE, `Lavação inválida: ${check.errors[0]}`)
    return next
  }
  const actorName = resolveActorName(actor)

  if (!isFirebaseConfigured || !firestore) {
    const current = readLocal()
    const existing = current.find((item) => item.id === washId)
    if (!existing) throw codedError(CONTROL_WASH_NOT_FOUND_CODE, 'Lavação não encontrada.')
    if ((existing.revision ?? 0) !== expectedRevision) throw codedError(CONTROL_WASH_REVISION_CONFLICT_CODE, 'revision-conflict')
    const updated = {
      ...buildNext(existing),
      revision: expectedRevision + 1,
      updatedAt: new Date().toISOString(),
      updatedById: 'local',
      updatedByName: actorName,
    }
    writeLocal(current.map((item) => (item.id === washId ? updated : item)))
  } else {
    const uid = auth?.currentUser?.uid
    if (!uid) throw new Error(NOT_AUTHENTICATED_MESSAGE)
    const ref = doc(firestore, COLLECTION_ID, washId)
    await runTransaction(firestore, async (transaction) => {
      const snapshot = await transaction.get(ref)
      if (!snapshot.exists()) throw codedError(CONTROL_WASH_NOT_FOUND_CODE, 'Lavação não encontrada.')
      const data = snapshot.data()
      const currentRevision = Number.isInteger(data.revision) ? data.revision : 0
      if (currentRevision !== expectedRevision) throw codedError(CONTROL_WASH_REVISION_CONFLICT_CODE, 'revision-conflict')
      // Sem `merge`: o doc inteiro é substituído, como a rule exige (autoria de criação preservada).
      transaction.set(ref, {
        ...buildNext(data),
        revision: expectedRevision + 1,
        updatedAt: serverTimestamp(),
        updatedById: uid,
        updatedByName: actorName,
      })
    })
  }

  await auditBestEffort('Lavação de contêiner atualizada', `Lavação · revisão ${expectedRevision + 1} · ${keys.join(', ')}`, actor)
  return { revision: expectedRevision + 1 }
}
