// Cloud Functions da integracao com a Next Shipping (Cloud): agenda + botao "Atualizar agora" (admin) + decisao do admin.
// Login e tokenAPI ficam so' no Secret Manager (`NEXT_SHIPPING_LOGIN`, `NEXT_SHIPPING_TOKEN`); nada vai ao cliente,
// ao log ou a auditoria.
//
// A Next NUNCA altera `processes/{id}` sozinha: a rodada compara com o processo, grava uma PROPOSTA em
// `nextShippingProposals/{processId}`, avisa os admins por notificacao e guarda a foto do embarque em
// `nextShippingShipments/{processId}` (ver `nextShippingSync.js`). O processo so' muda quando um admin chama
// `applyNextShippingProposal` (ver `nextShippingProposals.js`); `dismissNextShippingProposal` descarta a sugestao.

import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { defineSecret } from 'firebase-functions/params'
import { logger } from 'firebase-functions/logger'
import { assertActiveAdmin, getUserDisplayName, recordAuditEvent } from '../core/shared.js'
import { createNextShippingClient } from './nextShippingClient.js'
import { createNextShippingNotifier } from './nextShippingNotifier.js'
import { runNextShippingSync } from './nextShippingSync.js'
import { createNextShippingStore } from './nextShippingStore.js'
import { createNextShippingProposals, ProposalError } from './nextShippingProposals.js'

const NEXT_SHIPPING_LOGIN = defineSecret('NEXT_SHIPPING_LOGIN')
const NEXT_SHIPPING_TOKEN = defineSecret('NEXT_SHIPPING_TOKEN')

const ABORT_PREFIX = 'abortado:'
// So' queda da API vale uma nova tentativa; autenticacao, limite e excesso de processos repetem o mesmo resultado.
const TRANSIENT_ABORT_CODES = new Set(['api_indisponivel'])
// So' o que fala com a API da Next roda em Sao Paulo: de us-central1 a conexao com api.nextshipping.com.br dava
// UND_ERR_CONNECT_TIMEOUT (2026-12-10). Aplicar/ignorar so' mexem no Firestore e ficam em us-central1.
export const NEXT_SHIPPING_NETWORK_REGION = 'southamerica-east1'
const PROCESS_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
const SIGNATURE_MAX_LENGTH = 2000

async function runRound({ trigger, processId = null }) {
  const client = createNextShippingClient({ login: NEXT_SHIPPING_LOGIN.value(), apiToken: NEXT_SHIPPING_TOKEN.value() })
  const result = await runNextShippingSync({
    client,
    store: createNextShippingStore(),
    notifier: createNextShippingNotifier(),
    trigger,
    processId,
    onFailure: (failure) => logger.warn('Next Shipping: falha em um processo.', { trigger, ...failure }),
  })
  logger.info('Next Shipping processada.', { trigger, outcome: result.outcome, counts: result.counts })
  return result
}

// 08:30, 12:30 e 17:30 (Brasilia), seg-sex.
export const syncNextShipping = onSchedule(
  {
    schedule: '30 8,12,17 * * 1-5',
    timeZone: 'America/Sao_Paulo',
    region: NEXT_SHIPPING_NETWORK_REGION,
    secrets: [NEXT_SHIPPING_LOGIN, NEXT_SHIPPING_TOKEN],
    timeoutSeconds: 300,
    maxInstances: 1,
    retryCount: 1,
  },
  async () => {
    const result = await runRound({ trigger: 'agenda' })
    if (!result.outcome.startsWith(ABORT_PREFIX)) return
    const code = result.outcome.slice(ABORT_PREFIX.length)
    if (TRANSIENT_ABORT_CODES.has(code)) {
      logger.warn('Next Shipping abortada (falha transitoria; nova tentativa).', { trigger: 'agenda', outcome: result.outcome })
      throw new Error(`next_shipping_abortado_${code}`)
    }
    logger.error('Next Shipping abortada (sem nova tentativa).', { trigger: 'agenda', outcome: result.outcome })
  }
)

function readProcessId(data) {
  const processId = data?.processId
  if (typeof processId !== 'string' || !PROCESS_ID_PATTERN.test(processId)) {
    throw new HttpsError('invalid-argument', 'Processo inválido.')
  }
  return processId
}

export const refreshNextShipping = onCall(
  {
    region: NEXT_SHIPPING_NETWORK_REGION,
    secrets: [NEXT_SHIPPING_LOGIN, NEXT_SHIPPING_TOKEN],
    timeoutSeconds: 300,
  },
  async (request) => {
    const actorProfile = await assertActiveAdmin(request.auth)

    // `processId` opcional: so' esse processo ("Atualizar agora" na tela do processo). Ausente = todos.
    const processId = request.data?.processId
    if (processId !== undefined && (typeof processId !== 'string' || !PROCESS_ID_PATTERN.test(processId))) {
      throw new HttpsError('invalid-argument', 'Processo inválido.')
    }

    const actor = getUserDisplayName(actorProfile, actorProfile.email)
    const target = processId ? `processes/${processId}` : 'nextShippingSync/latest'
    const audit = (outcome, counts) =>
      recordAuditEvent({
        action: `Consulta à Next Shipping (${outcome}${counts ? `, ${counts.propostas} proposta(s) nova(s)` : ''})`,
        actor,
        target,
      })

    let result
    try {
      result = await runRound({ trigger: 'manual', processId: processId ?? null })
    } catch (error) {
      const code = typeof error?.code === 'string' && /^[a-z][a-z0-9_]{2,40}$/.test(error.code) ? error.code : 'interno'
      logger.error('Next Shipping falhou na atualização manual.', { trigger: 'manual', code })
      await audit(`erro:${code}`)
      throw new HttpsError('internal', 'Não foi possível atualizar pela Next Shipping.')
    }

    if (result.outcome.startsWith(ABORT_PREFIX)) {
      logger.warn('Next Shipping abortada na atualização manual.', { trigger: 'manual', outcome: result.outcome })
    }
    await audit(result.outcome, result.counts)
    return { outcome: result.outcome, counts: result.counts }
  }
)

// Traduz o erro de dominio em HttpsError sem expor detalhe interno.
function toHttpsError(error) {
  if (error instanceof ProposalError) {
    if (error.code === 'proposta_inexistente') {
      return new HttpsError('failed-precondition', 'Não há mais uma atualização pendente para este processo.')
    }
    if (error.code === 'proposta_mudou') {
      return new HttpsError('failed-precondition', 'A atualização mudou desde que você a abriu. Recarregue e confira de novo.')
    }
    if (error.code === 'processo_mudou') {
      return new HttpsError(
        'failed-precondition',
        'O processo foi alterado depois da sugestão da Next Shipping. Consulte a Next de novo antes de aplicar.'
      )
    }
    if (error.code === 'processo_inexistente') return new HttpsError('not-found', 'Processo não encontrado.')
  }
  logger.error('Next Shipping: falha ao decidir sobre a atualização.', { code: error?.code ?? 'interno' })
  return new HttpsError('internal', 'Não foi possível concluir a ação.')
}

function buildDecisionHandler({ run, describe }) {
  return async (request) => {
    const actorProfile = await assertActiveAdmin(request.auth)
    const processId = readProcessId(request.data)
    const signature = request.data?.signature
    if (typeof signature !== 'string' || signature.length === 0 || signature.length > SIGNATURE_MAX_LENGTH) {
      throw new HttpsError('invalid-argument', 'Atualização inválida.')
    }

    const actor = { uid: request.auth.uid, name: getUserDisplayName(actorProfile, actorProfile.email) }
    let outcome
    try {
      outcome = await run({ processId, signature, actor })
    } catch (error) {
      throw toHttpsError(error)
    }
    await recordAuditEvent({ action: describe(outcome), actor: actor.name, target: `processes/${processId}` })
    return { ok: true }
  }
}

export const applyNextShippingProposal = onCall(
  { region: 'us-central1' },
  buildDecisionHandler({
    run: (args) => createNextShippingProposals().applyProposal(args),
    describe: (outcome) => `Atualização da Next Shipping aplicada (${outcome.fields.join(', ')})`,
  })
)

export const dismissNextShippingProposal = onCall(
  { region: 'us-central1' },
  buildDecisionHandler({
    run: (args) => createNextShippingProposals().dismissProposal(args),
    describe: () => 'Atualização da Next Shipping ignorada',
  })
)
