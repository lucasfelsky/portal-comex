// Integracao Next Shipping (Cloud) no cliente (so' admin). A Next nao altera o processo sozinha: ela gera uma
// PROPOSTA (`nextShippingProposals/{processId}`, so' leitura aqui) que o admin aplica ou ignora por callable.
// Login e token da Next ficam no servidor (Secret Manager); nada disso passa por aqui. Sem Firebase configurado nada e'
// enviado. Textos e formatacao ficam em `features/processes/nextShippingMessages.js` (puro).

import { doc, getDoc } from 'firebase/firestore/lite'
import { firestore, getCallable, isFirebaseConfigured } from '../lib/firebase'
import { normalizeNextShippingProposal } from '../features/processes/nextShippingMessages'

export const NEXT_SHIPPING_REFRESH_TIMEOUT_MS = 130000
// Mesma regiao de `NEXT_SHIPPING_NETWORK_REGION` em functions/src/nextShipping/index.js.
export const NEXT_SHIPPING_REFRESH_REGION = 'southamerica-east1'

const COLLECTION_ID = 'nextShippingProposals'
const NOT_CONFIGURED_MESSAGE = 'Firebase não configurado: a Next Shipping só é consultada no servidor.'

async function requireCallable(name, options, region) {
  if (!isFirebaseConfigured) throw new Error(NOT_CONFIGURED_MESSAGE)
  const callable = await getCallable(name, options, region)
  if (!callable) throw new Error(NOT_CONFIGURED_MESSAGE)
  return callable
}

// `processId` = so' esse processo. -> { outcome, counts } da callable.
export async function refreshNextShippingNow({ processId } = {}) {
  const callable = await requireCallable('refreshNextShipping', { timeout: NEXT_SHIPPING_REFRESH_TIMEOUT_MS }, NEXT_SHIPPING_REFRESH_REGION)
  const payload = typeof processId === 'string' && processId ? { processId } : {}
  const response = await callable(payload)
  const data = response?.data ?? {}
  return {
    outcome: typeof data.outcome === 'string' ? data.outcome : '',
    counts: data.counts && typeof data.counts === 'object' ? data.counts : null,
  }
}

// Proposta PENDENTE do processo ({ signature, changes }) ou null (sem proposta, ja' aplicada ou ignorada).
export async function loadNextShippingProposal(processId) {
  if (!isFirebaseConfigured || typeof processId !== 'string' || !processId) return null
  const snapshot = await getDoc(doc(firestore, COLLECTION_ID, processId))
  if (!snapshot.exists()) return null
  return normalizeNextShippingProposal(snapshot.data())
}

export async function applyNextShippingProposal({ processId, signature }) {
  const callable = await requireCallable('applyNextShippingProposal')
  await callable({ processId, signature })
}

export async function dismissNextShippingProposal({ processId, signature }) {
  const callable = await requireCallable('dismissNextShippingProposal')
  await callable({ processId, signature })
}
