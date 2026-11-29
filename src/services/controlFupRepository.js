import { collection, doc, getDoc, getDocs, runTransaction, serverTimestamp } from 'firebase/firestore/lite'
import { auth, firestore, isFirebaseConfigured } from '../lib/firebase'
import {
  CONTROL_FUP_IMPORT_ID_PATTERN,
  CONTROL_FUP_MAX_ACTOR_NAME,
  CONTROL_FUP_MAX_FILE_NAME,
  CONTROL_FUP_MAX_LINES,
  CONTROL_FUP_SCHEMA_VERSION,
  buildFupDocId,
  fupLinesEqual,
} from '../features/controle/fup/fupPrices'
import { createAuditEvent } from './auditRepository'

// Preços do FUP do DBCorp por PEDIDO (C4.1): 1 doc por pedido em `controlFupPrices/ped-<pedido>`. EXCEÇÃO D-2: as
// colunas financeiras (MOEDA, PREÇO FOB, PREÇO CFR, PTAX (DI)) só existem aqui, só admin (rules). O nome da coleção
// só aparece neste arquivo (a guarda controlFupGuard.test.js confere). `revision` é trava otimista: 1 na criação e
// +1 a cada update; o cliente grava o doc inteiro dentro de `runTransaction` (lê antes, só grava o que mudou).
const STORAGE_KEY = 'sq-comex-control-fup'
const COLLECTION_ID = 'controlFupPrices'
const DEFAULT_BATCH_SIZE = 50
const IMPORT_ID_LENGTH = 20
const IMPORT_ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const NOT_AUTHENTICATED_MESSAGE = 'Usuário não autenticado: não foi possível gravar o FUP.'

function toDateOrNull(value) {
  if (!value) return null
  if (typeof value.toDate === 'function') return value.toDate()
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function normalizeStored(id, data) {
  return {
    id,
    schemaVersion: Number.isInteger(data?.schemaVersion) ? data.schemaVersion : CONTROL_FUP_SCHEMA_VERSION,
    revision: Number.isInteger(data?.revision) ? data.revision : 0,
    pedido: typeof data?.pedido === 'string' ? data.pedido : '',
    lines: Array.isArray(data?.lines) ? data.lines : [],
    importId: typeof data?.importId === 'string' ? data.importId : '',
    fileName: typeof data?.fileName === 'string' ? data.fileName : '',
    importedAt: toDateOrNull(data?.importedAt),
    importedById: typeof data?.importedById === 'string' ? data.importedById : '',
    importedByName: typeof data?.importedByName === 'string' ? data.importedByName : '',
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
  return String(actor?.name ?? actor?.email ?? 'Usuário').slice(0, CONTROL_FUP_MAX_ACTOR_NAME)
}

// 20 caracteres [A-Za-z0-9] (um por importação, o mesmo em todos os lotes).
function generateImportId() {
  const bytes = new Uint8Array(IMPORT_ID_LENGTH)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => IMPORT_ID_ALPHABET[byte % IMPORT_ID_ALPHABET.length]).join('')
}

// -> lista de documentos (1 por pedido), com `importedAt` já como Date. Só admin lê (rules).
export async function listControlFupPrices() {
  if (!isFirebaseConfigured || !firestore) {
    return readLocal().map((item) => normalizeStored(item.id, item))
  }
  const snapshot = await getDocs(collection(firestore, COLLECTION_ID))
  return snapshot.docs.map((item) => normalizeStored(item.id, item.data()))
}

// -> documentos só dos pedidos pedidos (1 `getDoc` por pedido; pedido sem doc fica de fora). Pedido inválido é ignorado.
export async function getControlFupPrices(pedidos) {
  const ids = [...new Set((Array.isArray(pedidos) ? pedidos : []).map((pedido) => buildFupDocId(pedido)).filter(Boolean))]
  if (ids.length === 0) return []
  if (!isFirebaseConfigured || !firestore) {
    const wanted = new Set(ids)
    return readLocal()
      .filter((item) => wanted.has(item.id))
      .map((item) => normalizeStored(item.id, item))
  }
  const snapshots = await Promise.all(ids.map((id) => getDoc(doc(firestore, COLLECTION_ID, id))))
  return snapshots.filter((snapshot) => snapshot.exists()).map((snapshot) => normalizeStored(snapshot.id, snapshot.data()))
}

function isStorable(entry) {
  return (
    typeof entry?.id === 'string' &&
    buildFupDocId(entry.data?.pedido) === entry.id &&
    Array.isArray(entry.data?.lines) &&
    entry.data.lines.length >= 1 &&
    entry.data.lines.length <= CONTROL_FUP_MAX_LINES
  )
}

// Grava os preços do FUP (saída de `buildFupPriceDocs`), idempotente: id determinístico por pedido, lotes de 50 numa
// transação que LÊ antes, pula o que não mudou (ignora `rowNumber`) e grava o doc inteiro com revision 1 / +1.
// Reimportar o mesmo arquivo grava 0. Falha num lote devolve `failedAt` (índice do 1º doc do lote) e `error`; chamar de
// novo com os mesmos docs continua dali (o que já foi gravado vira "sem mudança"). `importId`: 1 por importação.
// -> { written, created, updated, unchanged, total, importId, failedAt: number | null, error: Error | null }
export async function saveControlFupImport(docs, { fileName = '', importId } = {}, actor = null, { onProgress, batchSize = DEFAULT_BATCH_SIZE } = {}) {
  const entries = Array.isArray(docs) ? docs : []
  if (!entries.every(isStorable)) {
    throw Object.assign(new Error('Há pedidos do FUP inválidos: nenhum foi gravado.'), { code: 'controlFup/invalid-doc' })
  }
  const nextImportId = typeof importId === 'string' && CONTROL_FUP_IMPORT_ID_PATTERN.test(importId) ? importId : generateImportId()
  const safeFileName = String(fileName ?? '').slice(0, CONTROL_FUP_MAX_FILE_NAME)
  const actorName = resolveActorName(actor)
  const size = Math.max(1, Math.floor(batchSize))
  const result = { written: 0, created: 0, updated: 0, unchanged: 0, total: entries.length, importId: nextImportId, failedAt: null, error: null }

  const build = (entry, revision, extra) => ({
    ...entry.data,
    schemaVersion: CONTROL_FUP_SCHEMA_VERSION,
    revision,
    importId: nextImportId,
    fileName: safeFileName,
    importedByName: actorName,
    ...extra,
  })

  let uid = ''
  if (isFirebaseConfigured && firestore) {
    uid = auth?.currentUser?.uid ?? ''
    if (!uid) throw new Error(NOT_AUTHENTICATED_MESSAGE)
  }

  for (let start = 0; start < entries.length; start += size) {
    const batch = entries.slice(start, start + size)
    try {
      if (!isFirebaseConfigured || !firestore) {
        const current = readLocal()
        const byId = new Map(current.map((item) => [item.id, item]))
        for (const entry of batch) {
          const existing = byId.get(entry.id)
          if (existing && fupLinesEqual(existing.lines, entry.data.lines)) {
            result.unchanged += 1
            continue
          }
          byId.set(entry.id, { id: entry.id, ...build(entry, existing ? (existing.revision ?? 0) + 1 : 1, { importedAt: new Date().toISOString(), importedById: 'local' }) })
          result.written += 1
          if (existing) result.updated += 1
          else result.created += 1
        }
        writeLocal([...byId.values()])
      } else {
        await runTransaction(firestore, async (transaction) => {
          const refs = batch.map((entry) => doc(firestore, COLLECTION_ID, entry.id))
          // Todas as leituras antes de qualquer escrita (regra das transações do Firestore).
          const snapshots = await Promise.all(refs.map((ref) => transaction.get(ref)))
          const counters = { created: 0, updated: 0, unchanged: 0 }
          batch.forEach((entry, position) => {
            const snapshot = snapshots[position]
            if (snapshot.exists()) {
              const data = snapshot.data()
              if (fupLinesEqual(data.lines, entry.data.lines)) {
                counters.unchanged += 1
                return
              }
              const revision = (Number.isInteger(data.revision) ? data.revision : 0) + 1
              transaction.set(refs[position], build(entry, revision, { importedAt: serverTimestamp(), importedById: uid }))
              counters.updated += 1
            } else {
              transaction.set(refs[position], build(entry, 1, { importedAt: serverTimestamp(), importedById: uid }))
              counters.created += 1
            }
          })
          return counters
        }).then((counters) => {
          result.created += counters.created
          result.updated += counters.updated
          result.unchanged += counters.unchanged
          result.written += counters.created + counters.updated
        })
      }
    } catch (error) {
      result.failedAt = start
      result.error = error
      break
    }
    onProgress?.({ done: Math.min(start + size, entries.length), total: entries.length })
  }

  if (result.written > 0) {
    try {
      // Auditoria é melhor-esforço e só com números (nada de pedido, preço ou nome de arquivo).
      await createAuditEvent({
        action: 'FUP do DBCorp importado',
        actor: actor?.name ?? actor?.email ?? 'Sistema',
        target: `Preços do FUP · ${result.written} pedidos gravados (${result.created} novos, ${result.updated} atualizados), ${result.unchanged} sem mudança`,
      })
    } catch {
      // ignorado de propósito
    }
  }
  return result
}
