// Adaptador Firestore (Admin SDK) do store de `runNextShippingSync`. As rules negam escrita a qualquer cliente nas
// colecoes `nextShippingSync`, `nextShippingShipments` e `nextShippingProposals`; so' o Admin SDK, aqui, grava.
// Este store NUNCA escreve em `processes/{id}`: o processo so' muda quando um admin aplica a proposta
// (`nextShippingProposals.js`).

import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import { isNextShippingForwarder } from './nextShippingEligibility.js'

export const NEXT_SHIPPING_COLLECTIONS = Object.freeze({
  sync: 'nextShippingSync',
  shipments: 'nextShippingShipments',
  proposals: 'nextShippingProposals',
  processes: 'processes',
})
export const NEXT_SHIPPING_META_DOC = 'latest'

// Unicos campos de `processes/{id}` que uma proposta aplicada pode gravar.
export const NEXT_SHIPPING_PROCESS_FIELDS = Object.freeze([
  'etd',
  'eta',
  // Preserva o ETA original quando o processo ainda nao tem (o Portal le `etaOriginal ?? eta`).
  'etaOriginal',
  'vesselName',
  'vesselImo',
  'voyage',
  'transshipmentEtd',
])

// Processos que ja' foram recebidos/estao no estoque nao precisam mais de rastreio do embarque.
const DONE_STATUSES = new Set([
  'carga recebida',
  'carga recebida, em conferencia',
  'carga em processo de entrada',
  'carga disponivel em estoque',
  'veiculo no cd para descarga',
])

function normalizeComparable(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
}

// O documento guarda o status do processo em `processStatus` (nao `status`).
export function isTrackable(process) {
  if (!process || process.archived === true) return false
  const processStatus = normalizeComparable(process.processStatus)
  const collectionStatus = normalizeComparable(process.collectionStatus)
  return !DONE_STATUSES.has(processStatus) && !DONE_STATUSES.has(collectionStatus)
}

// Candidato da Next = em andamento E com a Next como agente de carga (os demais agentes nunca sao consultados).
export function isEligible(process) {
  return isTrackable(process) && isNextShippingForwarder(process)
}

export function createNextShippingStore({ db, serverTimestamp = () => FieldValue.serverTimestamp(), now = () => Date.now() } = {}) {
  const firestore = () => db ?? getFirestore()
  const metaRef = () => firestore().collection(NEXT_SHIPPING_COLLECTIONS.sync).doc(NEXT_SHIPPING_META_DOC)
  const proposalRef = (processId) => firestore().collection(NEXT_SHIPPING_COLLECTIONS.proposals).doc(processId)

  return {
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

    // Processos em andamento com os campos que o mapeamento e a notificacao leem. `processId` = so' esse.
    async listCandidates({ processId } = {}) {
      const collection = firestore().collection(NEXT_SHIPPING_COLLECTIONS.processes)
      const toCandidate = (entry) => ({ id: entry.id, ...(entry.data() ?? {}) })
      if (processId) {
        const entry = await collection.doc(processId).get()
        if (!entry.exists) return []
        const candidate = toCandidate(entry)
        return isEligible(candidate) ? [candidate] : []
      }
      const snapshot = await collection
        .select(
          'name',
          'processNumber',
          'category',
          'processStatus',
          'collectionStatus',
          'forwarderName',
          'archived',
          'houseBl',
          'masterBl',
          'hawb',
          'mawb',
          'transshipment',
          ...NEXT_SHIPPING_PROCESS_FIELDS
        )
        .get()
      return snapshot.docs.map(toCandidate).filter(isEligible)
    },

    // Guarda a proposta do processo. Devolve { state, needsNotify }:
    //   'ignorada'  mesma assinatura ja' ignorada (ou ja' aplicada) por um admin: nada muda, nao avisa;
    //   'pendente'  mesma assinatura ja' pendente: nada muda; avisa so' se a notificacao anterior nao chegou a sair;
    //   'nova'      sem proposta ou assinatura diferente: grava pendente e avisa.
    async saveProposal(processId, { signature, patch, changes, shipmentId }) {
      return firestore().runTransaction(async (transaction) => {
        const ref = proposalRef(processId)
        const snapshot = await transaction.get(ref)
        const existing = snapshot.exists ? snapshot.data() : null
        if (existing && existing.signature === signature) {
          // `applied` com a mesma assinatura: a rodada leu o processo antes de o admin aplicar. Nao ressuscita a
          // proposta; se o processo realmente divergir de novo, a rodada seguinte apaga o `applied` ao ver "sem mudanca".
          if (existing.status === 'dismissed' || existing.status === 'applied') {
            return { state: 'ignorada', needsNotify: false }
          }
          if (existing.status === 'pending') {
            return { state: 'pendente', needsNotify: existing.notifiedSignature !== signature }
          }
        }
        transaction.set(ref, {
          status: 'pending',
          signature,
          patch,
          changes,
          shipmentId: Number.isFinite(Number(shipmentId)) ? Number(shipmentId) : null,
          notifiedSignature: null,
          detectedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
        return { state: 'nova', needsNotify: true }
      })
    },

    // So' marca se a proposta ainda e' a mesma (um admin pode ter aplicado/ignorado no meio da rodada).
    async markProposalNotified(processId, signature) {
      await firestore().runTransaction(async (transaction) => {
        const ref = proposalRef(processId)
        const snapshot = await transaction.get(ref)
        if (!snapshot.exists || snapshot.data()?.signature !== signature) return
        transaction.update(ref, { notifiedSignature: signature })
      })
    },

    // Processo igual a Next: nao ha o que propor. Apaga proposta pendente, ignorada ou aplicada antiga.
    async clearProposal(processId) {
      const ref = proposalRef(processId)
      const snapshot = await ref.get()
      if (snapshot.exists) await ref.delete()
    },

    async writeSnapshot(processId, snapshot) {
      await firestore()
        .collection(NEXT_SHIPPING_COLLECTIONS.shipments)
        .doc(processId)
        .set({ ...snapshot, syncedAt: serverTimestamp() })
    },

    async writeMeta({ outcome, trigger, counts, abortCode, markSuccess = false }) {
      await metaRef().set(
        {
          outcome,
          trigger,
          counts,
          abortCode: abortCode ?? null,
          checkedAt: serverTimestamp(),
          ...(markSuccess ? { lastSuccessAt: serverTimestamp() } : {}),
        },
        { merge: true }
      )
    },
  }
}
