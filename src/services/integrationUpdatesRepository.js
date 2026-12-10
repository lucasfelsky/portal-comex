// Aviso "Atualizações" das integrações (fatia 5): leitura dos avisos pendentes para a Fila de chegadas.
// Lê `integrationUpdates/{processId}` (coleção só-admin, escrita só pelo servidor; schema no cabeçalho de
// `functions/src/integrations/applyIntegrationChanges.js`). Server-only: sem seed local — Firebase não
// configurado devolve lista vazia. `firebase/firestore/lite` (sem tempo real).
//
// MODO SOMBRA: enquanto o servidor roda em 'sombra', os grupos vêm com `mode: 'sombra'` e as linhas com
// `status: 'sombra'` — nada foi gravado no processo. O front NÃO pode anunciar "aplicadas" para isso; por
// padrão só são VISÍVEIS os grupos `mode === 'aplicar'` com linhas `status` 'aplicado' ou 'editado_a_mao'.
// Um processo só tem aviso se restar pelo menos 1 linha visível.
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from 'firebase/firestore/lite'
import { firestore, isFirebaseConfigured } from '../lib/firebase'
import { repairTextEncoding } from '../utils/textEncoding'

export const INTEGRATION_UPDATES_COLLECTION = 'integrationUpdates'

// Interruptor da conferência: `true` mostra também os grupos/linhas de sombra (para o Lucas ver, antes de o
// servidor virar 'aplicar', o que o Hub teria mudado). Em produção fica `false`: o aviso só existe para o
// que de fato foi aplicado (ou respeitou uma edição manual).
export const SHOW_SHADOW_GROUPS = false

export const APPLIED_ROW_STATUSES = Object.freeze(['aplicado', 'editado_a_mao'])
export const SHADOW_MODE = 'sombra'
export const SHADOW_ROW_STATUS = 'sombra'
export const APPLY_MODE = 'aplicar'

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function cleanText(value) {
  if (typeof value === 'string') return repairTextEncoding(value).trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function normalizeRow(raw) {
  if (!isRecord(raw)) return null
  return {
    field: cleanText(raw.field),
    label: cleanText(raw.label) || cleanText(raw.field),
    before: cleanText(raw.before),
    after: cleanText(raw.after),
    deltaDays: Number.isInteger(raw.deltaDays) ? raw.deltaDays : null,
    cardKey: cleanText(raw.cardKey),
    status: cleanText(raw.status),
    note: cleanText(raw.note),
  }
}

function normalizeGroup(raw) {
  if (!isRecord(raw)) return null
  const rows = Array.isArray(raw.rows) ? raw.rows.map(normalizeRow).filter(Boolean) : []
  return {
    source: cleanText(raw.source),
    at: cleanText(raw.at),
    mode: cleanText(raw.mode),
    rows,
  }
}

// Normaliza o documento sem decidir visibilidade. Defensivo: campo ausente ou de tipo errado vira o vazio do
// tipo, nunca lança. -> { processId, lastAt, pending, groups } | null (id vazio ou doc que não é um objeto).
export function normalizeIntegrationUpdate(processId, data) {
  const id = typeof processId === 'string' ? processId.trim() : ''
  if (id === '' || !isRecord(data)) return null
  return {
    processId: id,
    lastAt: cleanText(data.lastAt),
    pending: data.pending !== false,
    groups: Array.isArray(data.groups) ? data.groups.map(normalizeGroup).filter(Boolean) : [],
  }
}

function isGroupVisible(group, includeShadow) {
  if (group.mode === APPLY_MODE) return true
  return includeShadow && group.mode === SHADOW_MODE
}

function isRowVisible(row, includeShadow) {
  if (APPLIED_ROW_STATUSES.includes(row.status)) return true
  return includeShadow && row.status === SHADOW_ROW_STATUS
}

// Filtra o documento normalizado ao que o front pode mostrar. Devolve o aviso pronto para a lista ou `null`
// (sem linha visível = sem aviso). `includeShadow` vem de `SHOW_SHADOW_GROUPS` (o parâmetro existe para teste).
// -> { processId, lastAt, groups, rowCount, sourceIds, allApplied } | null
//   rowCount: linhas visíveis; sourceIds: fontes dos grupos visíveis (ordem de aparição, sem repetir);
//   allApplied: toda linha visível é 'aplicado' (só então o texto pode dizer "aplicadas").
export function getVisibleIntegrationUpdate(normalized, { includeShadow = SHOW_SHADOW_GROUPS } = {}) {
  if (!normalized || normalized.pending === false) return null
  const groups = []
  for (const group of normalized.groups) {
    if (!isGroupVisible(group, includeShadow)) continue
    const rows = group.rows.filter((row) => isRowVisible(row, includeShadow))
    if (rows.length > 0) groups.push({ ...group, rows })
  }
  if (groups.length === 0) return null
  const sourceIds = []
  let rowCount = 0
  let allApplied = true
  for (const group of groups) {
    if (group.source !== '' && !sourceIds.includes(group.source)) sourceIds.push(group.source)
    rowCount += group.rows.length
    if (group.rows.some((row) => row.status !== 'aplicado')) allApplied = false
  }
  return { processId: normalized.processId, lastAt: normalized.lastAt, groups, rowCount, sourceIds, allApplied }
}

// Avisos pendentes (`pending == true`: campo único, índice automático, sem índice composto) de uma vez.
// -> Map<processId, aviso> só com processos que têm pelo menos 1 linha visível. Sem Firebase: Map vazio.
export async function loadPendingIntegrationUpdates() {
  const result = new Map()
  if (!isFirebaseConfigured || !firestore) return result

  const snapshot = await getDocs(
    query(collection(firestore, INTEGRATION_UPDATES_COLLECTION), where('pending', '==', true))
  )
  for (const item of snapshot.docs) {
    const entry = getVisibleIntegrationUpdate(normalizeIntegrationUpdate(item.id, item.data()))
    if (entry) result.set(entry.processId, entry)
  }
  return result
}

// Aviso de UM processo (detalhe F4c): 1 leitura do documento, sem listener. -> aviso visível
// ({ processId, lastAt, groups, rowCount, sourceIds, allApplied }) ou `null` quando não há o que mostrar:
// Firebase não configurado, documento inexistente, já visto (`pending === false`) ou sem linha visível
// (grupos de sombra NUNCA aparecem enquanto `SHOW_SHADOW_GROUPS` for `false`). Erro de leitura propaga.
export async function loadIntegrationUpdate(processId) {
  const id = typeof processId === 'string' ? processId.trim() : ''
  if (id === '' || !isFirebaseConfigured || !firestore) return null

  const snapshot = await getDoc(doc(firestore, INTEGRATION_UPDATES_COLLECTION, id))
  if (!snapshot.exists()) return null
  return getVisibleIntegrationUpdate(normalizeIntegrationUpdate(snapshot.id ?? id, snapshot.data()))
}

// Aviso de UM processo para o formulário de edição (fatia 7a): igual a `loadIntegrationUpdate`, mas NÃO some quando
// o documento já foi visto (`pending === false`): os marcadores âmbar ("o Hub discorda") continuam valendo enquanto o
// Hub discordar do Portal, e os verdes dependem de `seenUpTo`. -> aviso visível + `seenUpTo` (texto do documento, ''
// se nunca visto) ou `null` (sem Firebase, sem documento ou sem linha visível). Erro de leitura propaga.
export async function loadIntegrationUpdateForForm(processId) {
  const id = typeof processId === 'string' ? processId.trim() : ''
  if (id === '' || !isFirebaseConfigured || !firestore) return null

  const snapshot = await getDoc(doc(firestore, INTEGRATION_UPDATES_COLLECTION, id))
  if (!snapshot.exists()) return null
  const data = snapshot.data()
  const normalized = normalizeIntegrationUpdate(snapshot.id ?? id, data)
  const visible = getVisibleIntegrationUpdate(normalized ? { ...normalized, pending: true } : null)
  if (!visible) return null
  return { ...visible, seenUpTo: cleanText(data?.seenUpTo) }
}

// "Marcar como visto": o ÚNICO update que as rules (`integrationUpdates`, fatia 2) deixam o cliente fazer.
// O conjunto de chaves é exatamente { pending, seenUpTo, seenAt, seenById, seenByName } com `pending: false`,
// `seenUpTo` igual ao `lastAt` do documento (trava otimista: aviso novo no meio invalida o "visto"),
// `seenAt` = hora do servidor, `seenById` = uid e `seenByName` = nome do ator (mesma convenção de
// `saveProcess`: `actor.name`, senão e-mail). `lastAt` é o que o front CARREGOU; se o servidor já gravou outro,
// o Firestore responde `permission-denied`: o erro sai com `code === 'permission-denied'` para o componente
// recarregar o documento e mostrar o aviso novo.
export async function markIntegrationUpdatesSeen(processId, lastAt, { actor = null } = {}) {
  const id = typeof processId === 'string' ? processId.trim() : ''
  const seenUpTo = typeof lastAt === 'string' ? lastAt.trim() : ''
  if (id === '' || seenUpTo === '') {
    throw Object.assign(new Error('Aviso sem identificação para marcar como visto.'), { code: 'invalid-argument' })
  }
  if (!isFirebaseConfigured || !firestore) {
    throw Object.assign(new Error('Firebase não configurado.'), { code: 'unavailable' })
  }

  await updateDoc(doc(firestore, INTEGRATION_UPDATES_COLLECTION, id), {
    pending: false,
    seenUpTo,
    seenAt: serverTimestamp(),
    seenById: String(actor?.uid ?? actor?.id ?? '').trim(),
    seenByName: String(actor?.name ?? actor?.email ?? '').trim(),
  })
}

export function isPermissionDeniedError(error) {
  return error?.code === 'permission-denied'
}
