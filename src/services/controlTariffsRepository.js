import {
  collection,
  doc,
  getDocs,
  runTransaction,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore/lite'
import { auth, firestore, isFirebaseConfigured } from '../lib/firebase'
import {
  CONTROL_TARIFF_SCHEMA_VERSION,
  CONTROL_TARIFF_TABLE_IDS,
  buildTariffId,
  isValidDateKey,
  validateTariffValues,
} from '../features/controle/controlTariffs'
import { createAuditEvent } from './auditRepository'

// Tarifas do Controle por vigência: 1 doc por (tabela × vigência) em `controlTariffs/{table_validFrom}`.
// Só admin lê e grava (rules). `revision` é trava otimista: 1 na criação, +1 a cada update; o cliente
// grava o doc inteiro (sem merge) dentro de `runTransaction` e a rule exige `revision == atual + 1`.
const STORAGE_KEY = 'sq-comex-control-tariffs'
const COLLECTION_ID = 'controlTariffs'
const MAX_ACTOR_NAME = 120
const MAX_NOTE_LENGTH = 200

export const CONTROL_TARIFF_REVISION_CONFLICT_CODE = 'controlTariff/revision-conflict'
export const CONTROL_TARIFF_SEED_NOT_EMPTY_CODE = 'controlTariff/seed-not-empty'
const NOT_AUTHENTICATED_MESSAGE = 'Usuário não autenticado: não foi possível gravar as tarifas.'

function toDateOrNull(value) {
  if (!value) return null
  if (typeof value.toDate === 'function') return value.toDate()
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function normalizeStoredTariff(id, data) {
  return {
    id,
    schemaVersion: Number.isInteger(data?.schemaVersion) ? data.schemaVersion : CONTROL_TARIFF_SCHEMA_VERSION,
    revision: Number.isInteger(data?.revision) ? data.revision : 0,
    table: typeof data?.table === 'string' ? data.table : '',
    validFrom: typeof data?.validFrom === 'string' ? data.validFrom : '',
    values: data?.values && typeof data.values === 'object' ? { ...data.values } : {},
    note: typeof data?.note === 'string' ? data.note : '',
    updatedAt: toDateOrNull(data?.updatedAt),
    updatedById: typeof data?.updatedById === 'string' ? data.updatedById : '',
    updatedByName: typeof data?.updatedByName === 'string' ? data.updatedByName : '',
  }
}

function sortTariffs(tariffs) {
  return [...tariffs].sort((a, b) => {
    const tableOrder = CONTROL_TARIFF_TABLE_IDS.indexOf(a.table) - CONTROL_TARIFF_TABLE_IDS.indexOf(b.table)
    if (tableOrder !== 0) return tableOrder
    return a.validFrom < b.validFrom ? 1 : a.validFrom > b.validFrom ? -1 : 0
  })
}

function readLocalTariffs() {
  const stored = window.localStorage.getItem(STORAGE_KEY)
  if (!stored) return []

  try {
    const parsed = JSON.parse(stored)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function writeLocalTariffs(tariffs) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(tariffs))
}

function resolveActorName(actor) {
  const name = actor?.name ?? actor?.email ?? 'Usuário'
  return String(name).slice(0, MAX_ACTOR_NAME)
}

function revisionConflictError() {
  return Object.assign(new Error('revision-conflict'), { code: CONTROL_TARIFF_REVISION_CONFLICT_CODE })
}

function seedNotEmptyError() {
  return Object.assign(new Error('seed-not-empty'), { code: CONTROL_TARIFF_SEED_NOT_EMPTY_CODE })
}

function invalidInputError(message) {
  return Object.assign(new Error(message), { code: 'controlTariff/invalid-input' })
}

// Payload sem os campos de autoria (esses o repositório preenche em cada gravação).
function buildPayload({ table, validFrom, values, note }, revision) {
  if (!CONTROL_TARIFF_TABLE_IDS.includes(table)) throw invalidInputError('Tabela de tarifas desconhecida.')
  if (!isValidDateKey(validFrom)) throw invalidInputError('Data de vigência inválida.')

  const checked = validateTariffValues(table, values)
  if (!checked.valid) throw invalidInputError('Há valores de tarifa inválidos.')

  const payload = {
    schemaVersion: CONTROL_TARIFF_SCHEMA_VERSION,
    revision,
    table,
    validFrom,
    values: checked.values,
  }
  const trimmedNote = typeof note === 'string' ? note.trim().slice(0, MAX_NOTE_LENGTH) : ''
  if (trimmedNote !== '') payload.note = trimmedNote
  return payload
}

// -> lista de tarifas (todas as vigências), ordenada por tabela e vigência (mais nova primeiro).
export async function listControlTariffs() {
  if (!isFirebaseConfigured || !firestore) {
    return sortTariffs(readLocalTariffs().map((item) => normalizeStoredTariff(item.id, item)))
  }

  const snapshot = await getDocs(collection(firestore, COLLECTION_ID))
  return sortTariffs(snapshot.docs.map((item) => normalizeStoredTariff(item.id, item.data())))
}

async function auditBestEffort(action, target, actor) {
  // Auditoria é melhor-esforço: a tarifa já foi gravada, falha aqui não vira erro na tela.
  try {
    await createAuditEvent({ action, actor: actor?.name ?? actor?.email ?? 'Sistema', target })
  } catch {
    // ignorado de propósito
  }
}

// Cria (`expectedRevision` 0) ou atualiza (`expectedRevision` = revisão lida) uma vigência.
// Revisão defasada lança `{ code: 'controlTariff/revision-conflict' }` sem gravar nada.
// -> { id, revision }
export async function saveControlTariff({ table, validFrom, values, note }, { expectedRevision = 0 } = {}, actor = null) {
  const nextRevision = expectedRevision + 1
  const payload = buildPayload({ table, validFrom, values, note }, nextRevision)
  const id = buildTariffId(table, validFrom)
  const actorName = resolveActorName(actor)

  if (!isFirebaseConfigured || !firestore) {
    const current = readLocalTariffs()
    const existing = current.find((item) => item.id === id)
    const currentRevision = Number.isInteger(existing?.revision) ? existing.revision : 0
    if (currentRevision !== expectedRevision) throw revisionConflictError()

    const stored = {
      ...payload,
      id,
      updatedAt: new Date().toISOString(),
      updatedById: 'local',
      updatedByName: actorName,
    }
    writeLocalTariffs([...current.filter((item) => item.id !== id), stored])
  } else {
    const uid = auth?.currentUser?.uid
    if (!uid) throw new Error(NOT_AUTHENTICATED_MESSAGE)

    const ref = doc(firestore, COLLECTION_ID, id)
    await runTransaction(firestore, async (transaction) => {
      const snapshot = await transaction.get(ref)
      const currentRevision =
        snapshot.exists() && Number.isInteger(snapshot.data().revision) ? snapshot.data().revision : 0
      if (currentRevision !== expectedRevision) throw revisionConflictError()

      // Sem `merge`: o doc inteiro é substituído, como a rule exige.
      transaction.set(ref, { ...payload, updatedAt: serverTimestamp(), updatedById: uid, updatedByName: actorName })
    })
  }

  await auditBestEffort('Tarifa do Controle salva', `${table} · vigência ${validFrom} · revisão ${nextRevision}`, actor)

  return { id, revision: nextRevision }
}

// Cria as vigências iniciais a partir de `entries` (lista já validada por parseTariffSeedFile, lida de um
// arquivo JSON local: os valores comerciais não ficam no repositório). Cada vigência vira o doc
// `table_validFrom` com revision 1. Recusa se a coleção já tiver qualquer vigência. -> { created }
export async function seedControlTariffs(entries, actor = null) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw invalidInputError('Nenhuma vigência para importar.')
  }

  const seenIds = new Set()
  const payloads = entries.map((entry) => {
    const id = buildTariffId(entry?.table, entry?.validFrom)
    if (seenIds.has(id)) throw invalidInputError('Há vigências repetidas para a mesma tabela e data.')
    seenIds.add(id)
    return { id, payload: buildPayload(entry, 1) }
  })
  const actorName = resolveActorName(actor)

  if (!isFirebaseConfigured || !firestore) {
    if (readLocalTariffs().length > 0) throw seedNotEmptyError()

    const now = new Date().toISOString()
    writeLocalTariffs(
      payloads.map(({ id, payload }) => ({ ...payload, id, updatedAt: now, updatedById: 'local', updatedByName: actorName }))
    )
  } else {
    const uid = auth?.currentUser?.uid
    if (!uid) throw new Error(NOT_AUTHENTICATED_MESSAGE)

    const existing = await getDocs(collection(firestore, COLLECTION_ID))
    if (existing.docs.length > 0) throw seedNotEmptyError()

    const batch = writeBatch(firestore)
    for (const { id, payload } of payloads) {
      batch.set(doc(firestore, COLLECTION_ID, id), {
        ...payload,
        updatedAt: serverTimestamp(),
        updatedById: uid,
        updatedByName: actorName,
      })
    }
    await batch.commit()
  }

  await auditBestEffort(
    'Tarifas do Controle criadas',
    `${payloads.length} vigências importadas de arquivo`,
    actor
  )

  return { created: payloads.length }
}
