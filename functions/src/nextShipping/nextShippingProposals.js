// Aplicar / ignorar a proposta da Next Shipping - decisao de um ADMIN (o servidor so' executa).
//
// `applyProposal`: confere que a proposta ainda e' a que o admin viu (`signature`), que o processo nao foi editado
// desde a sugestao (valor atual == `from` de cada campo) e grava SO' os campos permitidos, com o admin como ator
// (`updatedById/Name/updatedAt`) - assim o fluxo normal de notificacao dos favoritos funciona como numa edicao
// manual. Tudo numa transacao; a proposta vira `applied`.
// `dismissProposal`: a proposta vira `dismissed`; a mesma assinatura nao volta a ser notificada.
//
// Erros sao `ProposalError` com codigo curto (`proposta_inexistente`, `proposta_mudou`, `processo_mudou`,
// `processo_inexistente`); o chamador traduz para HttpsError.

import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import { INTEGRATION_UPDATES_COLLECTION, stageLastAppliedRebaseline } from '../integrations/rebaselineLastApplied.js'
import { NEXT_SHIPPING_COLLECTIONS, NEXT_SHIPPING_PROCESS_FIELDS } from './nextShippingStore.js'

export class ProposalError extends Error {
  constructor(code) {
    super(code)
    this.name = 'ProposalError'
    this.code = code
  }
}

const text = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()

export function createNextShippingProposals({ db, serverTimestamp = () => FieldValue.serverTimestamp() } = {}) {
  const firestore = () => db ?? getFirestore()

  async function load(transaction, processId, signature) {
    const proposalRef = firestore().collection(NEXT_SHIPPING_COLLECTIONS.proposals).doc(processId)
    const snapshot = await transaction.get(proposalRef)
    const proposal = snapshot.exists ? snapshot.data() : null
    if (!proposal || proposal.status !== 'pending') throw new ProposalError('proposta_inexistente')
    if (proposal.signature !== signature) throw new ProposalError('proposta_mudou')
    return { proposalRef, proposal }
  }

  return {
    // actor: { uid, name }. -> { fields: [campos gravados] }
    async applyProposal({ processId, signature, actor }) {
      return firestore().runTransaction(async (transaction) => {
        const { proposalRef, proposal } = await load(transaction, processId, signature)

        const processRef = firestore().collection(NEXT_SHIPPING_COLLECTIONS.processes).doc(processId)
        const processSnapshot = await transaction.get(processRef)
        if (!processSnapshot.exists) throw new ProposalError('processo_inexistente')
        const current = processSnapshot.data() ?? {}
        // Todas as leituras antes de qualquer escrita: o log do Hub e' lido aqui para rebaselinear `lastApplied`.
        const updateRef = firestore().collection(INTEGRATION_UPDATES_COLLECTION).doc(processId)
        const updateSnapshot = await transaction.get(updateRef)

        const changes = Array.isArray(proposal.changes) ? proposal.changes : []
        // Alguem editou o processo depois da sugestao: nao sobrescreve (a proxima consulta gera proposta nova).
        if (changes.some(({ field, from }) => text(current[field]) !== text(from))) {
          throw new ProposalError('processo_mudou')
        }

        const update = {}
        for (const field of NEXT_SHIPPING_PROCESS_FIELDS) {
          if (typeof proposal.patch?.[field] !== 'string') continue
          // `etaOriginal` nao entra em `changes` (nao e' conferido acima): so' preenche se ainda estiver vazio.
          if (field === 'etaOriginal' && text(current.etaOriginal) !== '') continue
          update[field] = proposal.patch[field]
        }
        if (Object.keys(update).length === 0) throw new ProposalError('proposta_inexistente')

        transaction.update(processRef, {
          ...update,
          updatedById: actor.uid,
          updatedByName: actor.name,
          updatedAt: serverTimestamp(),
        })
        // Aplicado por um admin: o Hub volta a poder atualizar estes campos, tomando o valor gravado como referencia.
        stageLastAppliedRebaseline({ transaction, updateRef, snapshot: updateSnapshot, processId, update, processData: current })
        transaction.update(proposalRef, {
          status: 'applied',
          appliedById: actor.uid,
          appliedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
        return { fields: Object.keys(update) }
      })
    },

    async dismissProposal({ processId, signature, actor }) {
      await firestore().runTransaction(async (transaction) => {
        const { proposalRef } = await load(transaction, processId, signature)
        transaction.update(proposalRef, {
          status: 'dismissed',
          dismissedById: actor.uid,
          dismissedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      })
    },
  }
}
