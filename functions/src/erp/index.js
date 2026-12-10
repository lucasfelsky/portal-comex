// Cloud Functions da leitura da FUP pelo ADMB Hub (Supabase): agenda + botao "Atualizar agora" (admin).
// Le as 3 views `comex.vw_fup*` com o papel somente leitura (segredo `FUP_HUB_PG_URL`, so' no Secret Manager) e
// grava o resultado nas colecoes so'-admin `erpFupSync`, `erpFupItems` e `erpFupFinance` (ver `fupHubSync.js`).
// A conciliacao com os processos continua manual, no modal "Importar do DBCorp" (cliente).
// `storeFupPlanilhaRows` guarda a ultima planilha por item (`erpFupPlanilha`): traz o STATUS manual, que o Hub nao tem.

import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { defineSecret } from 'firebase-functions/params'
import { logger } from 'firebase-functions/logger'
import { getFirestore } from 'firebase-admin/firestore'
import { assertActiveAdmin, getUserDisplayName, recordAuditEvent } from '../core/shared.js'
import { createFupHubReader } from './fupHubClient.js'
import {
  runFupHubSync,
  isWithinFupHubWindow,
  shouldRunFullRound,
  createFupHubRoundCache,
  updateFupHubRoundCache,
  FUP_HUB_ID_PATTERN,
  FUP_HUB_SCHEDULE,
} from './fupHubSync.js'
import { createFupHubStore, FUP_HUB_BATCH_SIZE } from './fupHubStore.js'
import { FUP_HUB_OPERATIONAL_COLUMNS } from './fupHubMapping.js'

const FUP_HUB_PG_URL = defineSecret('FUP_HUB_PG_URL')

// Abortos que valem uma nova tentativa (falha de rede/consulta do momento). Os demais abortos sao deterministicos
// (queda de itens, lista vazia, item repetido, financeiro, colunas, conexao_invalida...): repetir nao muda nada,
// o motivo ja' fica no meta (`outcome`/`abortDetail`) e a proxima rodada agendada tenta de novo.
const TRANSIENT_ABORT_CODES = new Set(['conexao_falhou', 'consulta_falhou', 'leitura_falhou'])
const ABORT_PREFIX = 'abortado:'
const SAFE_ERROR_CODE = /^[a-z][a-z0-9_]{2,40}$/

// Ultimo `hubSyncedAt` processado com sucesso (instancia quente; `maxInstances: 1`). Declarado fora do handler: sobrevive
// entre execucoes da mesma instancia. No cold start ele vem do meta (1 leitura; ver `shouldRunFullRound`).
const fupHubRoundCache = createFupHubRoundCache()

// So' para teste: zera o cache de modulo (simula cold start).
export function resetFupHubRoundCacheForTest() {
  fupHubRoundCache.hubSyncedAt = ''
  fupHubRoundCache.metaLoaded = false
  fupHubRoundCache.hookPending = false
  fupHubRoundCache.hookRetryAt = 0
}

// Uma rodada: leitor novo (1 conexao) + store Admin SDK. Log so' com contagens e codigos.
// `lightCheck` (so' a agenda): antes da rodada completa, 1 consulta leve no MESMO leitor; sem dado novo retorna
// `sem_novidade` sem lease, sem escrita e SEM log (sao ate' 60 execucoes por hora). O botao manual nunca passa por aqui.
async function runRound({ trigger, force, forceDrop, lightCheck = false }) {
  const reader = createFupHubReader({ connectionString: FUP_HUB_PG_URL.value() })
  const store = createFupHubStore()
  try {
    let decision = null
    if (lightCheck) {
      decision = await shouldRunFullRound({ reader, store, cache: fupHubRoundCache })
      if (!decision.run) {
        return { outcome: decision.outcome, asOf: '', dataAsOf: decision.hubSyncedAt, counts: null, abortDetail: null }
      }
      if (decision.errorCode) {
        // Nao engole: so' o codigo curto (e o detalhe ja' validado do driver), nunca host/URL/mensagem.
        logger.warn('FUP do Hub: consulta leve falhou; seguindo para a rodada completa.', {
          trigger,
          reason: decision.reason,
          code: decision.errorCode,
          abortDetail: decision.abortDetail ?? null,
        })
      }
    }
    const result = await runFupHubSync({ reader, store, trigger, force, forceDrop })
    if (lightCheck) updateFupHubRoundCache(fupHubRoundCache, decision, result)
    if (result.outcome === 'sem_mudanca') {
      // Intradiário: a maioria das rodadas completas e' sem mudança. Uma linha curta, só com o carimbo do dado.
      // `processErrors` só aparece quando o gancho foi reprocessado e falhou (contagem; nunca valor de item).
      const processErrors = Number(result.counts?.processErrors) || 0
      logger.info('FUP do Hub sem mudança.', {
        trigger,
        dataAsOf: result.dataAsOf,
        ...(processErrors > 0 ? { processErrors } : {}),
      })
    } else {
      logger.info('FUP do Hub processada.', {
        trigger,
        outcome: result.outcome,
        asOf: result.asOf,
        dataAsOf: result.dataAsOf,
        counts: result.counts,
      })
    }
    return result
  } finally {
    // A consulta leve abre a conexao ANTES do lease: se a rodada completa nao rodar (sem_novidade, em_andamento) ela
    // precisa fechar aqui. `end()` e' idempotente (a rodada completa ja' fecha a sua).
    if (lightCheck) {
      try {
        await reader.end?.()
      } catch {
        // fechar nunca derruba a execucao
      }
    }
  }
}

// Dados do log de um aborto: outcome, carga e `abortDetail` ({ driverCode, stage } ja' validado) - nunca host,
// usuario, URL ou mensagem do driver.
function abortLogData(trigger, result) {
  return {
    trigger,
    outcome: result.outcome,
    asOf: result.asOf,
    dataAsOf: result.dataAsOf,
    abortDetail: result.abortDetail ?? null,
  }
}

// Codigo curto de um erro inesperado (para a auditoria): nunca a mensagem.
function safeErrorCode(error) {
  return typeof error?.code === 'string' && SAFE_ERROR_CODE.test(error.code) ? error.code : 'interno'
}

// A cada minuto (Brasília), seg-sex, das 07:00 às 18:10: acompanha o ritmo do Hub (ele sincroniza com o Gateway a cada 5 min, de 07:03, 07:08... até 18:08, seg-sex; cada rodada termina ~30 s depois do horário).
// O cron cobre 07:00-18:59; `isWithinFupHubWindow` corta depois das 18:10 sem lease, conexão nem log.
// Cada minuto e' uma consulta leve (1 linha de `vw_fup_sync`); a rodada completa so' roda quando o `hubSyncedAt` mudou
// (ver `shouldRunFullRound`). Ela so' lê os itens quando a impressão digital das views muda (ver `fupHubSync.js`).
export const syncFupFromHub = onSchedule(
  {
    schedule: FUP_HUB_SCHEDULE,
    timeZone: 'America/Sao_Paulo',
    region: 'us-central1',
    secrets: [FUP_HUB_PG_URL],
    timeoutSeconds: 120,
    maxInstances: 1,
    retryCount: 1,
  },
  async () => {
    if (!isWithinFupHubWindow(new Date())) return
    const result = await runRound({ trigger: 'agenda', force: false, forceDrop: false, lightCheck: true })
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

    return { outcome: result.outcome, asOf: result.asOf, dataAsOf: result.dataAsOf, counts: result.counts }
  }
)

// ---------------------------------------------------------------------------
// S5: ultima planilha por item (`erpFupPlanilha`) - so' para trazer o STATUS manual e servir de 2a fonte.
// O cliente envia as linhas LIDAS da planilha do DBCorp; aqui so' passam as chaves canonicas (as 28 do Hub +
// `status`). Qualquer outra chave - em especial as colunas financeiras - e' descartada. Nada disto e' legivel por
// nao-admin (rules: read isAdmin(), write false) e nada vai para `processes/{id}`.
// ---------------------------------------------------------------------------

const PLANILHA_COLLECTION = 'erpFupPlanilha'
const PLANILHA_MAX_ROWS = 5000
const PLANILHA_MAX_TEXT = 500
const PLANILHA_IMPORT_ID = /^[A-Za-z0-9_-]{8,64}$/
const PLANILHA_AS_OF = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/

// Chaves canonicas que a planilha pode guardar: as do mapa do Hub (inclui `itemId`) + `status`.
const PLANILHA_ALLOWED_KEYS = Object.freeze([
  ...new Set([...Object.values(FUP_HUB_OPERATIONAL_COLUMNS).map(({ key }) => key), 'status']),
])

// 'YYYY-MM-DD HH:mm:ss' (horario de Brasilia, sem fuso) com mes/dia/hora/minuto/segundo plausiveis.
function isValidPlanilhaAsOf(value) {
  const match = typeof value === 'string' ? PLANILHA_AS_OF.exec(value) : null
  if (!match) return false
  const [, , month, day, hour, minute, second] = match.map(Number)
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 && hour <= 23 && minute <= 59 && second <= 59
}

// Valor de celula -> texto/numero/booleano simples. Objeto, lista, funcao e numero nao finito viram ''.
function cleanPlanilhaValue(value) {
  if (typeof value === 'string') return value.replace(/\s+/g, ' ').trim().slice(0, PLANILHA_MAX_TEXT)
  if (typeof value === 'number') return Number.isFinite(value) ? value : ''
  if (typeof value === 'boolean') return value
  return ''
}

// Linha da planilha -> { id, row } so' com chaves canonicas, ou null (sem ItemPedCpId valido).
function sanitizePlanilhaRow(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rawId = raw.itemId
  const id = typeof rawId === 'number' && Number.isFinite(rawId) ? String(rawId) : typeof rawId === 'string' ? rawId.trim() : ''
  if (!FUP_HUB_ID_PATTERN.test(id)) return null
  const row = {}
  for (const key of PLANILHA_ALLOWED_KEYS) row[key] = key === 'itemId' ? id : cleanPlanilhaValue(raw[key])
  return { id, row }
}

export const storeFupPlanilhaRows = onCall(
  {
    region: 'us-central1',
    timeoutSeconds: 120,
  },
  async (request) => {
    const actorProfile = await assertActiveAdmin(request.auth)

    const { importId, asOf, rows } = request.data ?? {}
    if (typeof importId !== 'string' || !PLANILHA_IMPORT_ID.test(importId)) {
      throw new HttpsError('invalid-argument', 'Identificador da importação inválido.')
    }
    if (!isValidPlanilhaAsOf(asOf)) {
      throw new HttpsError('invalid-argument', 'Data da importação inválida.')
    }
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new HttpsError('invalid-argument', 'Nenhuma linha da planilha foi enviada.')
    }
    if (rows.length > PLANILHA_MAX_ROWS) {
      throw new HttpsError('invalid-argument', `A planilha passa de ${PLANILHA_MAX_ROWS} linhas.`)
    }

    // Repetido: vale a 1a linha (mesma regra da normalizacao do Portal). Sem ItemPedCpId valido: descartada.
    const byId = new Map()
    let discardedInvalid = 0
    let duplicates = 0
    for (const raw of rows) {
      const sanitized = sanitizePlanilhaRow(raw)
      if (!sanitized) {
        discardedInvalid += 1
        continue
      }
      if (byId.has(sanitized.id)) {
        duplicates += 1
        continue
      }
      byId.set(sanitized.id, sanitized.row)
    }
    // Nada valido: nao toca em nada (senao todos os itens ativos seriam inativados por uma planilha vazia).
    if (byId.size === 0) {
      throw new HttpsError('invalid-argument', 'Nenhuma linha da planilha tem ItemPedCpId válido.')
    }

    const firestore = getFirestore()
    const collection = firestore.collection(PLANILHA_COLLECTION)
    const savedById = request.auth.uid

    // Ativos de antes que nao vieram nesta planilha ficam `active: false` (nunca apaga).
    const previouslyActive = await collection.where('active', '==', true).select('active').get()
    const missing = (previouslyActive.docs ?? []).map((entry) => entry.id).filter((id) => !byId.has(id))

    const operations = [
      ...[...byId.entries()].map(
        ([id, row]) =>
          (batch) =>
            batch.set(collection.doc(id), { row, active: true, importId, asOf, savedById, missingSinceAsOf: null })
      ),
      ...missing.map(
        (id) => (batch) => batch.set(collection.doc(id), { active: false, missingSinceAsOf: asOf }, { merge: true })
      ),
    ]
    for (let start = 0; start < operations.length; start += FUP_HUB_BATCH_SIZE) {
      const batch = firestore.batch()
      for (const apply of operations.slice(start, start + FUP_HUB_BATCH_SIZE)) apply(batch)
      await batch.commit()
    }

    const actor = getUserDisplayName(actorProfile, actorProfile.email)
    await recordAuditEvent({
      action: `Planilha da FUP guardada para o Hub (${byId.size} itens)`,
      actor,
      target: PLANILHA_COLLECTION,
    })
    logger.info('Planilha da FUP guardada.', {
      stored: byId.size,
      inactivated: missing.length,
      discardedInvalid,
      duplicates,
    })

    return { stored: byId.size, inactivated: missing.length, discardedInvalid, duplicates }
  }
)
