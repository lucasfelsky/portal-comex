// Rodada de consulta da Next Shipping (Cloud) - PURA: cliente, store e notificador entram por injecao.
//
// A Next NUNCA grava no processo. Quando ela difere do Portal (datas e navio), a rodada guarda uma PROPOSTA e avisa
// o COMEX (admins) por notificacao; o processo so' muda quando um admin aplica (ver `nextShippingProposals.js`).
//
// Colecoes (so' admin le; so' o Admin SDK escreve; ver `nextShippingStore.js`):
//   nextShippingSync/latest              meta da ultima rodada + lease (`runningUntil`);
//   nextShippingShipments/{processId}    foto do embarque (status, ultimo FUP, containers, datas), sem financeiro;
//   nextShippingProposals/{processId}    proposta pendente/ignorada/aplicada (campos, valor atual, valor da Next).
//
// Regras:
//   0. uma rodada por vez (lease); lease vigente -> `em_andamento`, sem tocar em nada;
//   1. candidatos = processos em andamento com chave de busca (house BL / HAWB); sem chave -> `semChave`;
//   2. 1 chamada por processo (`getShipmentByHouse`), ate `NEXT_SHIPPING_CONCURRENCY` ao mesmo tempo;
//   3. falha de autenticacao/limite/API fora do ar ABORTA a rodada (nada mais e' chamado); o que ja' foi gravado fica;
//      falha de UM processo (rede, resposta ruim) so' conta em `falhas`;
//   4. sem diferenca -> a proposta antiga (se houver) e' removida; com diferenca -> `saveProposal`: mesma assinatura
//      ja' ignorada continua ignorada (nao avisa de novo); assinatura nova -> proposta pendente + notificacao;
//   5. a notificacao e' re-tentada na rodada seguinte se falhar (`markProposalNotified` so' depois de enviada);
//   6. `processId` informado = so' esse processo (botao "Atualizar agora" no processo).
// Nada aqui loga valor de embarque: so' contagens e codigos curtos.

import {
  buildProcessPatch,
  buildProposalSignature,
  buildShipmentSnapshot,
  resolveShipmentKey,
} from './nextShippingMapping.js'

export const NEXT_SHIPPING_CONCURRENCY = 4
export const NEXT_SHIPPING_MAX_PROCESSES = 400
// Acima do timeout das functions (300 s): rodada que morreu sem liberar nao trava a proxima por muito tempo.
export const NEXT_SHIPPING_LEASE_MS = 330000

const FATAL_CODES = new Set(['auth_falhou', 'credenciais_ausentes', 'limite_excedido', 'api_indisponivel'])
const SAFE_CODE = /^[a-z][a-z0-9_]{2,40}$/

function safeCode(error) {
  const code = error?.code
  return typeof code === 'string' && SAFE_CODE.test(code) ? code : 'leitura_falhou'
}

function emptyCounts() {
  return {
    candidates: 0,
    semChave: 0,
    naoEncontrado: 0,
    propostas: 0,
    pendentes: 0,
    ignoradas: 0,
    semMudanca: 0,
    notificacoes: 0,
    falhasNotificacao: 0,
    falhas: 0,
    campos: 0,
  }
}

// client:   { getShipmentByHouse }
// store:    { acquireLease, releaseLease, listCandidates, saveProposal, markProposalNotified, clearProposal,
//             writeSnapshot, writeMeta }
// notifier: { notifyProposal({ processId, candidate, changes }) }  (opcional)
export async function runNextShippingSync({ client, store, notifier = null, trigger = 'agenda', processId = null }) {
  const counts = emptyCounts()

  const leased = await store.acquireLease({ ttlMs: NEXT_SHIPPING_LEASE_MS })
  if (!leased) return { outcome: 'em_andamento', counts, abortCode: null }

  try {
    let candidates
    try {
      candidates = await store.listCandidates({ processId })
    } catch (error) {
      const abortCode = safeCode(error)
      await store.writeMeta({ outcome: `abortado:${abortCode}`, trigger, counts, abortCode })
      return { outcome: `abortado:${abortCode}`, counts, abortCode }
    }

    if (candidates.length > NEXT_SHIPPING_MAX_PROCESSES) {
      await store.writeMeta({ outcome: 'abortado:excesso_processos', trigger, counts, abortCode: 'excesso_processos' })
      return { outcome: 'abortado:excesso_processos', counts, abortCode: 'excesso_processos' }
    }
    counts.candidates = candidates.length

    const queue = []
    for (const candidate of candidates) {
      const key = resolveShipmentKey(candidate)
      if (!key) {
        counts.semChave += 1
        continue
      }
      queue.push({ candidate, key })
    }

    let fatal = null
    let cursor = 0

    async function handleDifference(candidate, patch, changes, shipmentId) {
      const signature = buildProposalSignature(patch, changes)
      const saved = await store.saveProposal(candidate.id, { signature, patch, changes, shipmentId })
      if (saved.state === 'ignorada') {
        counts.ignoradas += 1
        return
      }
      if (saved.state === 'nova') counts.propostas += 1
      else counts.pendentes += 1
      counts.campos += changes.length

      if (!saved.needsNotify || !notifier) return
      try {
        await notifier.notifyProposal({ processId: candidate.id, candidate, changes })
        await store.markProposalNotified(candidate.id, signature)
        counts.notificacoes += 1
      } catch {
        // Fica sem `notifiedSignature`: a proxima rodada tenta avisar de novo.
        counts.falhasNotificacao += 1
      }
    }

    async function worker() {
      while (!fatal) {
        const index = cursor
        cursor += 1
        if (index >= queue.length) return
        const { candidate, key } = queue[index]
        try {
          const shipment = await client.getShipmentByHouse(key)
          if (!shipment) {
            counts.naoEncontrado += 1
            continue
          }
          const { patch, changes } = buildProcessPatch(shipment, candidate)
          if (changes.length > 0) {
            await handleDifference(candidate, patch, changes, shipment.id)
          } else {
            await store.clearProposal(candidate.id)
            counts.semMudanca += 1
          }
          await store.writeSnapshot(candidate.id, buildShipmentSnapshot(shipment))
        } catch (error) {
          const code = safeCode(error)
          if (FATAL_CODES.has(code)) {
            fatal = fatal ?? code
            return
          }
          counts.falhas += 1
        }
      }
    }

    const workers = Array.from({ length: Math.min(NEXT_SHIPPING_CONCURRENCY, Math.max(queue.length, 1)) }, worker)
    await Promise.all(workers)

    if (fatal) {
      await store.writeMeta({ outcome: `abortado:${fatal}`, trigger, counts, abortCode: fatal })
      return { outcome: `abortado:${fatal}`, counts, abortCode: fatal }
    }

    // `ok` so' quando nenhum processo falhou; com falhas parciais o dado bom ja' gravado fica e o motivo vai ao meta.
    const outcome = counts.falhas > 0 || counts.falhasNotificacao > 0 ? 'parcial' : 'ok'
    // Rodada de um unico processo (botao) nao conta como "ultima rodada completa bem-sucedida".
    await store.writeMeta({ outcome, trigger, counts, abortCode: null, markSuccess: !processId })
    return { outcome, counts, abortCode: null }
  } finally {
    // Falha ao liberar nao pode esconder o resultado da rodada: o lease expira sozinho (`NEXT_SHIPPING_LEASE_MS`).
    try {
      await store.releaseLease()
    } catch {
      // intencional
    }
  }
}
