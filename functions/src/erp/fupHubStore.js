// Adaptador Firestore (Admin SDK) do store de `runFupHubSync`. As rules negam escrita a qualquer cliente
// (`allow write: if false`); so' o Admin SDK, aqui, grava essas colecoes.
//
//   erpFupSync/latest   meta (merge) + lease da rodada (`runningUntil`, ms epoch)
//   erpFupItems/{id}    operacional (sobrescreve o doc; `firstSeenAsOf` vem calculado pelo sync)
//   erpFupFinance/{id}  financeiro (sobrescreve o doc)
//
// Escrita incremental: o sync só entrega o que mudou. Cada doc guarda `rowHash` (hash do conteúdo, calculado no sync);
// `readItemStates`/`readFinanceStates` projetam só `active`, `firstSeenAsOf` e `rowHash`. `asOf`/`lastSeenAsOf` do item
// = carimbo da última GRAVAÇÃO do doc (item inalterado não é regravado). `inactivate` limpa o `rowHash` (nos dois
// docs) para que um item que volte com o mesmo conteúdo seja regravado como ativo.
//
// Lotes <= 400 escritas. `serverTimestamp` so' em `checkedAt` (toda rodada) e `syncedAt` (rodada que gravou).
//
// Aviso "Atualizacoes" (fatia 3): `readProcessLinks` LE o vinculo processo <-> itens do DBCorp, gravado pelo cliente
// no "Importar do DBCorp" (colecao `erpProcessHints`, so' leitura aqui: nenhuma escrita nela) e `applyProcessUpdate`
// delega ao gravador generico (`integrations/applyIntegrationChanges.js`), que em modo 'sombra' so' grava o log.

import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import { applyIntegrationChanges } from '../integrations/applyIntegrationChanges.js'

export const FUP_HUB_COLLECTIONS = Object.freeze({
  sync: 'erpFupSync',
  items: 'erpFupItems',
  finance: 'erpFupFinance',
})

export const FUP_HUB_META_DOC = 'latest'
export const FUP_HUB_BATCH_SIZE = 400

// Vinculo processo <-> itens (retrato da ultima importacao manual). SOMENTE LEITURA neste modulo.
const PROCESS_LINKS_COLLECTION = 'erpProcessHints'

export function createFupHubStore({ db, serverTimestamp = () => FieldValue.serverTimestamp(), now = () => Date.now() } = {}) {
  const firestore = () => db ?? getFirestore()

  async function commitInBatches(operations) {
    for (let start = 0; start < operations.length; start += FUP_HUB_BATCH_SIZE) {
      const batch = firestore().batch()
      for (const apply of operations.slice(start, start + FUP_HUB_BATCH_SIZE)) apply(batch)
      await batch.commit()
    }
  }

  const metaRef = () => firestore().collection(FUP_HUB_COLLECTIONS.sync).doc(FUP_HUB_META_DOC)

  return {
    // Lease simples numa transacao: se `runningUntil` ainda esta no futuro, outra rodada esta em curso -> false.
    // Lease expirado (rodada que morreu sem liberar) e' retomado. Devolve true quando adquiriu.
    async acquireLease({ ttlMs }) {
      return firestore().runTransaction(async (transaction) => {
        const ref = metaRef()
        const snapshot = await transaction.get(ref)
        const runningUntil = snapshot.exists ? snapshot.data()?.runningUntil : null
        const current = now()
        if (typeof runningUntil === 'number' && Number.isFinite(runningUntil) && runningUntil > current) return false
        transaction.set(ref, { runningUntil: current + ttlMs }, { merge: true })
        return true
      })
    },

    async releaseLease() {
      await metaRef().set({ runningUntil: null }, { merge: true })
    },

    async readMeta() {
      const snapshot = await firestore().collection(FUP_HUB_COLLECTIONS.sync).doc(FUP_HUB_META_DOC).get()
      return snapshot.exists ? snapshot.data() ?? {} : null
    },

    // id -> { active, firstSeenAsOf, rowHash } de todos os itens já vistos (ativos e inativos).
    async readItemStates() {
      const snapshot = await firestore()
        .collection(FUP_HUB_COLLECTIONS.items)
        .select('active', 'firstSeenAsOf', 'rowHash')
        .get()
      const states = new Map()
      for (const entry of snapshot.docs ?? []) {
        const data = entry.data() ?? {}
        states.set(entry.id, {
          active: data.active === true,
          firstSeenAsOf: data.firstSeenAsOf ?? '',
          rowHash: typeof data.rowHash === 'string' ? data.rowHash : null,
        })
      }
      return states
    },

    // id -> { active, rowHash } de todos os docs financeiros já vistos.
    async readFinanceStates() {
      const snapshot = await firestore()
        .collection(FUP_HUB_COLLECTIONS.finance)
        .select('active', 'rowHash')
        .get()
      const states = new Map()
      for (const entry of snapshot.docs ?? []) {
        const data = entry.data() ?? {}
        states.set(entry.id, {
          active: data.active === true,
          rowHash: typeof data.rowHash === 'string' ? data.rowHash : null,
        })
      }
      return states
    },

    async writeItems(entries) {
      const collection = firestore().collection(FUP_HUB_COLLECTIONS.items)
      await commitInBatches(entries.map(({ id, doc }) => (batch) => batch.set(collection.doc(id), doc)))
    },

    async writeFinance(entries) {
      const collection = firestore().collection(FUP_HUB_COLLECTIONS.finance)
      await commitInBatches(entries.map(({ id, doc }) => (batch) => batch.set(collection.doc(id), doc)))
    },

    // Item que sumiu da vw_fup: `active: false`, NUNCA apaga. `merge` preserva o ultimo dado conhecido.
    // No financeiro, o merge cria um doc so' com `active: false` se o item nunca teve linha financeira.
    async inactivate(ids, { asOf }) {
      const items = firestore().collection(FUP_HUB_COLLECTIONS.items)
      const finance = firestore().collection(FUP_HUB_COLLECTIONS.finance)
      const patch = { active: false, missingSinceAsOf: asOf, rowHash: null }
      const operations = []
      for (const id of ids) {
        operations.push((batch) => batch.set(items.doc(id), patch, { merge: true }))
        operations.push((batch) => batch.set(finance.doc(id), { active: false, rowHash: null }, { merge: true }))
      }
      await commitInBatches(operations)
    },

    // Vinculo processo -> ids dos itens do DBCorp. Le so' `shipment.items` de cada hint (id do doc = id do processo).
    // Hint sem item util nao entra no mapa; ids repetidos no mesmo hint sao descartados.
    async readProcessLinks() {
      const snapshot = await firestore().collection(PROCESS_LINKS_COLLECTION).select('shipment.items').get()
      const links = new Map()
      for (const entry of snapshot.docs ?? []) {
        const items = entry.data()?.shipment?.items
        if (!Array.isArray(items)) continue
        const ids = new Set()
        for (const item of items) {
          const id = typeof item?.itemId === 'number' ? String(item.itemId) : typeof item?.itemId === 'string' ? item.itemId.trim() : ''
          if (id !== '') ids.add(id)
        }
        if (ids.size > 0) links.set(entry.id, [...ids])
      }
      return links
    },

    // Aplica (ou, em 'sombra', so' registra) os valores do Hub de UM processo. -> { outcome, changes, notApplied }.
    async applyProcessUpdate({ sourceId, processId, values, at, mode }) {
      return applyIntegrationChanges({ db: firestore(), sourceId, processId, values, at, mode, serverTimestamp })
    },

    async writeMeta(patch, { synced = false } = {}) {
      const doc = { ...patch, checkedAt: serverTimestamp() }
      if (synced) doc.syncedAt = serverTimestamp()
      await firestore().collection(FUP_HUB_COLLECTIONS.sync).doc(FUP_HUB_META_DOC).set(doc, { merge: true })
    },
  }
}
