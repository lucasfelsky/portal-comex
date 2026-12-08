// Leitura da FUP pelo ADMB Hub - servico do cliente (SO' admin: as 4 colecoes `erpFup*` sao legiveis so' por
// admin e ninguem grava pelo cliente; quem grava sao as Cloud Functions).
//
// - `loadFupHubMeta`      meta da ultima carga (`erpFupSync/latest`); leitura TOLERANTE: antes da 1a rodada o doc
//                         pode ter so' o campo da trava, e qualquer campo pode faltar. `lastGoodHubSyncedAt` e' o
//                         carimbo do dado do DBCorp (intradiario); `lastGoodAsOf` e' a carga da madrugada (legado);
// - `loadFupHubRows`      linhas operacionais ATIVAS do Hub (`erpFupItems`, `where active == true`: campo unico,
//                         indice automatico, sem indice composto);
// - `loadFupPlanilhaRows` linhas ATIVAS da ultima planilha (`erpFupPlanilha`) + a data dessa planilha;
// - `refreshFupHubNow`    callable `refreshFupFromHub` ("Atualizar agora"); `forceDrop` so' vai ao servidor quando
//                         for exatamente `true` (o modal so' o pede depois da confirmacao do admin);
// - `storeFupPlanilhaRows` manda as linhas LIDAS da planilha do DBCorp para a callable que guarda a ultima planilha
//                         por item (traz o STATUS manual, que o Hub nao tem). So' as chaves canonicas saem daqui;
//                         qualquer coluna financeira ou desconhecida nem chega ao servidor.
// Sem Firebase configurado nada e' lido nem enviado (sem seed local: o dado so' existe no servidor).
// Nada financeiro passa por aqui: nenhuma colecao financeira e' lida pelo cliente.

import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore/lite'
import { firestore, getCallable, isFirebaseConfigured } from '../lib/firebase'
import { FUP_CANONICAL_KEYS } from '../features/erp/fupSourcePrecedence'
import { repairTextEncoding } from '../utils/textEncoding'

export const FUP_PLANILHA_CALLABLE_TIMEOUT_MS = 130000
export const FUP_HUB_REFRESH_CALLABLE_TIMEOUT_MS = 130000

const SYNC_COLLECTION = 'erpFupSync'
const SYNC_DOC_ID = 'latest'
const ITEMS_COLLECTION = 'erpFupItems'
const PLANILHA_COLLECTION = 'erpFupPlanilha'

const NOT_CONFIGURED_MESSAGE = 'Firebase não configurado: o ADMB Hub só é lido no servidor.'

const pad2 = (value) => String(value).padStart(2, '0')

// Hora LOCAL (Brasilia para o COMEX) como texto 'YYYY-MM-DD HH:mm:ss': getters locais, nunca toISOString().
export function formatLocalAsOf(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
}

function newImportId() {
  const uuid = globalThis.crypto?.randomUUID?.()
  if (typeof uuid === 'string' && uuid !== '') return uuid
  return `imp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

const textOf = (value) => (typeof value === 'string' ? repairTextEncoding(value).trim() : '')
const numberOf = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const millisOf = (value) => (typeof value?.toMillis === 'function' ? numberOf(value.toMillis()) : null)

// `erpFupSync/latest` -> meta com TODOS os campos (texto '' / numero null quando faltam) | null sem o documento.
export async function loadFupHubMeta() {
  if (!isFirebaseConfigured || !firestore) return null
  const snapshot = await getDoc(doc(firestore, SYNC_COLLECTION, SYNC_DOC_ID))
  if (!snapshot.exists()) return null
  const data = snapshot.data() ?? {}
  return {
    asOf: textOf(data.asOf),
    lastGoodAsOf: textOf(data.lastGoodAsOf),
    hubSyncedAt: textOf(data.hubSyncedAt),
    lastGoodHubSyncedAt: textOf(data.lastGoodHubSyncedAt),
    hubStatus: textOf(data.hubStatus),
    hubReason: textOf(data.hubReason),
    hubItemCount: numberOf(data.hubItemCount),
    activeCount: numberOf(data.activeCount),
    inactivatedCount: numberOf(data.inactivatedCount),
    outcome: textOf(data.outcome),
    trigger: textOf(data.trigger),
    checkedAtMs: millisOf(data.checkedAt),
    syncedAtMs: millisOf(data.syncedAt),
  }
}

// Linha guardada (`row`) -> looseRow so' com chaves canonicas e valores simples; texto com o encoding reparado.
function readStoredRow(row) {
  if (!row || typeof row !== 'object') return null
  const loose = {}
  for (const key of FUP_CANONICAL_KEYS) {
    const value = row[key]
    if (typeof value === 'string') loose[key] = repairTextEncoding(value)
    else if (typeof value === 'number' && Number.isFinite(value)) loose[key] = value
    else if (typeof value === 'boolean') loose[key] = value
  }
  return loose
}

// Documentos ATIVOS de uma colecao -> [{ row, asOf }]. O filtro vai na consulta e e' conferido de novo aqui
// (documento inativo nunca entra, mesmo que a consulta devolva um).
async function readActiveDocs(collectionName) {
  const snapshot = await getDocs(query(collection(firestore, collectionName), where('active', '==', true)))
  const entries = []
  for (const item of snapshot.docs ?? []) {
    const data = item.data() ?? {}
    if (data.active !== true) continue
    const row = readStoredRow(data.row)
    if (row) entries.push({ row, asOf: textOf(data.asOf) })
  }
  return entries
}

// -> looseRows ativas do Hub ([] sem Firebase).
export async function loadFupHubRows() {
  if (!isFirebaseConfigured || !firestore) return []
  return (await readActiveDocs(ITEMS_COLLECTION)).map((entry) => entry.row)
}

// -> { rows, asOf } da ultima planilha: linhas ativas e a data mais recente entre elas ('' se nao ha nenhuma).
export async function loadFupPlanilhaRows() {
  if (!isFirebaseConfigured || !firestore) return { rows: [], asOf: '' }
  const entries = await readActiveDocs(PLANILHA_COLLECTION)
  const asOf = entries.reduce((latest, entry) => (entry.asOf > latest ? entry.asOf : latest), '')
  return { rows: entries.map((entry) => entry.row), asOf }
}

// -> { outcome, asOf, dataAsOf, counts } da callable. `forceDrop` NUNCA vai se nao for exatamente `true`.
export async function refreshFupHubNow({ force = false, forceDrop = false } = {}) {
  if (!isFirebaseConfigured) throw new Error(NOT_CONFIGURED_MESSAGE)
  const callable = await getCallable('refreshFupFromHub', { timeout: FUP_HUB_REFRESH_CALLABLE_TIMEOUT_MS })
  if (!callable) throw new Error(NOT_CONFIGURED_MESSAGE)
  const payload = {}
  if (force === true) payload.force = true
  if (forceDrop === true) payload.forceDrop = true
  const response = await callable(payload)
  const data = response?.data ?? {}
  return {
    outcome: typeof data.outcome === 'string' ? data.outcome : '',
    asOf: typeof data.asOf === 'string' ? data.asOf : '',
    dataAsOf: typeof data.dataAsOf === 'string' ? data.dataAsOf : '',
    counts: data.counts && typeof data.counts === 'object' ? data.counts : null,
  }
}

// Linhas da planilha -> so' as chaves canonicas (sem `rowNumber`, sem financeiro) e so' valores simples.
export function pickFupPlanilhaRows(rows) {
  const picked = []
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue
    const next = {}
    for (const key of FUP_CANONICAL_KEYS) {
      const value = row[key]
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') next[key] = value
    }
    picked.push(next)
  }
  return picked
}

// -> { stored, inactivated, discardedInvalid, duplicates } | null (sem Firebase ou sem linhas).
// Lanca o erro da callable; quem chama decide (a gravacao da referencia nao depende disto).
export async function storeFupPlanilhaRows(rows, { now = new Date() } = {}) {
  if (!isFirebaseConfigured) return null
  const picked = pickFupPlanilhaRows(rows)
  if (picked.length === 0) return null
  const callable = await getCallable('storeFupPlanilhaRows', { timeout: FUP_PLANILHA_CALLABLE_TIMEOUT_MS })
  if (!callable) return null
  const response = await callable({ importId: newImportId(), asOf: formatLocalAsOf(now), rows: picked })
  return response?.data ?? null
}
