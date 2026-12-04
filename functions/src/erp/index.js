// Cloud Functions da leitura da FUP pelo ADMB Hub (Supabase): agenda + botao "Atualizar agora" (admin).
// Le as 3 views `comex.vw_fup*` com o papel somente leitura (segredo `FUP_HUB_PG_URL`, so' no Secret Manager) e
// grava o resultado nas colecoes so'-admin `erpFupSync`, `erpFupItems` e `erpFupFinance` (ver `fupHubSync.js`).
// A conciliacao com os processos continua manual, no modal "Importar do DBCorp" (cliente).

import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { defineSecret } from 'firebase-functions/params'
import { logger } from 'firebase-functions/logger'
import { assertActiveAdmin, getUserDisplayName, recordAuditEvent } from '../core/shared.js'
import { createFupHubReader } from './fupHubClient.js'
import { runFupHubSync } from './fupHubSync.js'
import { createFupHubStore } from './fupHubStore.js'

const FUP_HUB_PG_URL = defineSecret('FUP_HUB_PG_URL')

// Abortos que valem uma nova tentativa (falha de rede/consulta do momento). Os demais abortos sao deterministicos
// (queda de itens, lista vazia, item repetido, financeiro, colunas, conexao_invalida...): repetir nao muda nada,
// o motivo ja' fica no meta (`outcome`/`abortDetail`) e a proxima rodada agendada tenta de novo.
const TRANSIENT_ABORT_CODES = new Set(['conexao_falhou', 'consulta_falhou', 'leitura_falhou'])
const ABORT_PREFIX = 'abortado:'
const SAFE_ERROR_CODE = /^[a-z][a-z0-9_]{2,40}$/

// Uma rodada: leitor novo (1 conexao) + store Admin SDK. Log so' com contagens e codigos.
async function runRound({ trigger, force, forceDrop }) {
  const reader = createFupHubReader({ connectionString: FUP_HUB_PG_URL.value() })
  const result = await runFupHubSync({ reader, store: createFupHubStore(), trigger, force, forceDrop })
  logger.info('FUP do Hub processada.', { trigger, outcome: result.outcome, asOf: result.asOf, counts: result.counts })
  return result
}

// Dados do log de um aborto: outcome, carga e `abortDetail` ({ driverCode, stage } ja' validado) - nunca host,
// usuario, URL ou mensagem do driver.
function abortLogData(trigger, result) {
  return { trigger, outcome: result.outcome, asOf: result.asOf, abortDetail: result.abortDetail ?? null }
}

// Codigo curto de um erro inesperado (para a auditoria): nunca a mensagem.
function safeErrorCode(error) {
  return typeof error?.code === 'string' && SAFE_ERROR_CODE.test(error.code) ? error.code : 'interno'
}

// 08:20 e 12:20 (Brasilia), seg-sex: depois das rodadas do Hub (08:05 e 11:45).
export const syncFupFromHub = onSchedule(
  {
    schedule: '20 8,12 * * 1-5',
    timeZone: 'America/Sao_Paulo',
    region: 'us-central1',
    secrets: [FUP_HUB_PG_URL],
    timeoutSeconds: 120,
    maxInstances: 1,
    retryCount: 1,
  },
  async () => {
    const result = await runRound({ trigger: 'agenda', force: false, forceDrop: false })
    if (!result.outcome.startsWith(ABORT_PREFIX)) return
    const code = result.outcome.slice(ABORT_PREFIX.length)
    if (TRANSIENT_ABORT_CODES.has(code)) {
      // Transitorio: execucao com falha (aparece no monitoramento e ganha 1 nova tentativa).
      logger.warn('FUP do Hub abortada (falha transitoria; nova tentativa).', abortLogData('agenda', result))
      throw new Error(`fup_hub_abortado_${code}`)
    }
    // Deterministico: retry nao ajuda. Fica no log de erro; o motivo esta no meta.
    logger.error('FUP do Hub abortada (sem nova tentativa).', abortLogData('agenda', result))
  }
)

export const refreshFupFromHub = onCall(
  {
    region: 'us-central1',
    secrets: [FUP_HUB_PG_URL],
    timeoutSeconds: 120,
  },
  async (request) => {
    const actorProfile = await assertActiveAdmin(request.auth)

    const force = request.data?.force
    if (force !== undefined && typeof force !== 'boolean') {
      throw new HttpsError('invalid-argument', 'Parâmetro force inválido.')
    }

    // `forceDrop`: ignora SO' a guarda de queda de itens; o uso entra na auditoria.
    const forceDrop = request.data?.forceDrop
    if (forceDrop !== undefined && typeof forceDrop !== 'boolean') {
      throw new HttpsError('invalid-argument', 'Parâmetro forceDrop inválido.')
    }

    const actor = getUserDisplayName(actorProfile, actorProfile.email)
    const audit = (outcome) =>
      recordAuditEvent({
        action: `Atualização da FUP pelo Hub (${outcome})${forceDrop === true ? ' com forceDrop' : ''}`,
        actor,
        target: 'erpFupSync/latest',
      })

    let result
    try {
      result = await runRound({ trigger: 'manual', force: force === true, forceDrop: forceDrop === true })
    } catch (error) {
      // Rodada que lanca tambem e' auditada (so' o codigo, nunca a mensagem). O erro original segue para o cliente.
      const code = safeErrorCode(error)
      logger.error('FUP do Hub falhou na atualização manual.', { trigger: 'manual', code })
      await audit(`erro:${code}`)
      throw error
    }

    if (result.outcome.startsWith(ABORT_PREFIX)) {
      logger.warn('FUP do Hub abortada na atualização manual.', abortLogData('manual', result))
    }
    await audit(result.outcome)

    return { outcome: result.outcome, asOf: result.asOf, counts: result.counts }
  }
)
