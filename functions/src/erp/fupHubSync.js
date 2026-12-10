// Orquestracao de uma rodada de leitura da FUP no ADMB Hub - PURA: leitor e store entram por injecao.
//
// Colecoes (todas so' admin, escritas so' pelo Admin SDK; ver `fupHubStore.js`):
//   erpFupSync/latest   meta da carga e da rodada;
//   erpFupItems/{id}    operacional (looseRow canonico, sem status, sem financeiro);
//   erpFupFinance/{id}  financeiro (19 colunas de vw_fup_financeiro) - NUNCA no operacional.
//
// Antes da rodada, no caminho da agenda: `shouldRunFullRound` (consulta leve, 1 linha de `vw_fup_sync`) compara o
// `hubSyncedAt` com o último já processado (cache de módulo; no cold start, o meta, lido 1x). Igual -> `sem_novidade`:
// sem lease, sem impressão digital, sem escrita. O botão manual não passa por ela.
//
// Regras da rodada (agenda a cada minuto, seg-sex 07:00-18:10 Brasília; ver `index.js`):
//   0. só uma rodada por vez: lease em `erpFupSync/latest` (`runningUntil`); lease vigente -> `em_andamento`;
//   1. a última rodada do Hub não foi 'ok'  -> grava só o meta (`hub_falhou`), mantém o último dado bom;
//   2. IMPRESSÃO DIGITAL (contagem + md5 das duas views, calculada no Postgres) igual à última gravada e sem
//      `force` -> `sem_mudanca`: não lê a vw_fup nem o Firestore. Impressão desconhecida ('') conta como "mudou".
//      `dados_carga_gateway_fim` (asOf) NÃO serve de critério: só muda de madrugada e esconderia o dia inteiro;
//   3. aborta SEM tocar itens: lista vazia, item repetido, queda > 20% dos itens ativos
//      (`forceDrop`, só admin, ignora SÓ a queda; as outras guardas continuam valendo);
//   4. escrita INCREMENTAL: cada doc guarda `rowHash` e só é regravado se o conteúdo mudou, se não existia, se estava
//      inativo (reativação) ou com `force`. O financeiro também. Item que some fica `active: false`
//      (+ `missingSinceAsOf`, `rowHash: null`), nunca é apagado; reaparecendo, volta ativo;
//   5. o meta é gravado POR ÚLTIMO (`lastGoodAsOf`, `lastGoodHubSyncedAt` e `lastGoodFingerprint` só avançam com
//      tudo gravado).
// Carimbo mostrado ao usuário: `dataAsOf` = `dados_sincronizados_em` do Hub (a hora do dado, em Brasília), com a
// carga (`asOf`) de fallback. Por item, `asOf`/`lastSeenAsOf` = `dataAsOf` da última GRAVAÇÃO do doc; item ativo e
// inalterado não é regravado e continua `active: true` ("visto por último" = `lastGoodHubSyncedAt` do meta).
// 4b. Aviso "Atualizações" (só rodada `gravado` com item gravado; DEPOIS dos itens/financeiro e ANTES do meta): ids
//    alterados -> processos vinculados ao DBCorp (`store.readProcessLinks`) -> valores consolidados com os itens ATUAIS
//    do Hub de cada processo afetado (não só os alterados: conflito entre itens do mesmo processo é avaliado com o
//    conjunto completo) -> `store.applyProcessUpdate` em `INTEGRATION_APPLY_MODE` ('sombra': só o log
//    `integrationUpdates/{processId}`, nunca `processes`; 'aplicar': grava SÓ a whitelist etd/eta/navio/viagem/DUIMP em
//    `processes/{id}` com `updatedById` sentinela `integracao:dbcorp-hub`, mais o log; campo editado à mão depois da
//    última aplicação, e valor já digitado no Portal no primeiro contato, não são sobrescritos). Os dois modos são
//    testados via a opção interna `integrationMode`.
//    Falha aqui NÃO aborta nem muda o `outcome` (o dado do Hub já
//    foi gravado): conta em `counts.processErrors` e fica só o código curto no meta. `sem_mudanca` só chega aqui com o marcador (4c).
// 4c. `hookPending` (meta): o gancho só roda com item gravado, mas a rodada pode morrer entre os itens e o gancho (ou o
//    gancho falhar): a rodada seguinte veria `rowHash` igual / impressão digital igual e pularia o aviso para sempre.
//    Por isso o meta ganha `hookPending: true` (+ `hookPendingDataAsOf`) ANTES de gravar os itens (cobre também a morte
//    no meio dos lotes de itens), e o meta final grava `hookPending: processErrors > 0`. Meta anterior com
//    `hookPending === true` ou `processErrors > 0` -> o gancho REPROCESSA todos os processos vinculados com o conjunto
//    completo de itens atuais, mesmo em `sem_mudanca` (nesse caso os itens vêm de `reader.readOperational()`, sem
//    gravar nada nos itens). Reprocessar é idempotente: o aplicador compara com o estado atual do processo e com
//    `diffSignatures`. Sem o marcador, nada disso roda (a leitura de todos os vínculos custa 1 leitura por hint).
//    `shouldRunFullRound` também enxerga o marcador (ver lá).
// Nada aqui loga ou grava valor de item em mensagem de erro/outcome: só contagens e códigos curtos. Falha de
// leitura grava `abortDetail` = { driverCode, stage } (formato validado), nunca host, usuário, URL ou mensagem.

import { createHash } from 'node:crypto'
import { resolveFupHubProcessValues } from '../integrations/fupHubProcessValues.js'

export const FUP_HUB_ID_PATTERN = /^[0-9]{1,12}$/
export const FUP_HUB_MAX_DROP = 0.2
// Acima do timeout das functions (120 s): rodada que morreu sem liberar não trava a próxima por muito tempo.
export const FUP_HUB_LEASE_MS = 150000

// Modo do aplicador do aviso "Atualizações". 'aplicar' = aplica sozinho a whitelist em `processes` (com proteção do primeiro contato
// e respeito à edição à mão) e grava o log; 'sombra' = só grava o log (nunca `processes`). Reverter = 1 linha.
export const INTEGRATION_APPLY_MODE = 'aplicar'
export const INTEGRATION_SOURCE_ID = 'dbcorp-hub'
// Processos gravados em paralelo (uma transação por processo): limita a duração da rodada com o lease aberto.
export const INTEGRATION_CONCURRENCY = 8
// Gancho pendente: intervalo mínimo entre tentativas forçadas pela consulta leve (`shouldRunFullRound`), para que um
// erro persistente não vire 1 rodada completa por minuto. É o ritmo do Hub (5 min): nunca mais caro que antes da fatia 4.
export const FUP_HUB_HOOK_RETRY_MS = 5 * 60 * 1000

// Agenda do intradiário: a cada minuto, 07:00-18:59 pelo cron (seg-sex, Brasília); `isWithinFupHubWindow` corta
// depois das 18:10 (cron não expressa "até 18:10" num único texto). O minuto é só uma consulta leve a `vw_fup_sync`
// (`shouldRunFullRound`): a rodada completa só roda quando o Hub tem dado novo (ele sincroniza a cada 5 min).
export const FUP_HUB_SCHEDULE = '* 7-18 * * 1-5'
export const FUP_HUB_WINDOW_START_MINUTES = 7 * 60
export const FUP_HUB_WINDOW_END_MINUTES = 18 * 60 + 10

const SAFE_CODE = /^[a-z][a-z0-9_]{2,40}$/
const SAFE_DRIVER_CODE = /^[A-Za-z0-9_]{2,40}$/
const SAFE_STAGES = new Set(['connect', 'query'])

const brasiliaClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/Sao_Paulo',
  hourCycle: 'h23',
  hour: '2-digit',
  minute: '2-digit',
})

// Hora de Brasília de `date` dentro da janela 07:00-18:10? Sem `toISOString`, sem fuso do servidor.
export function isWithinFupHubWindow(date = new Date()) {
  if (typeof date?.getTime !== 'function' || Number.isNaN(date.getTime())) return false
  const parts = brasiliaClock.formatToParts(date)
  const hour = Number(parts.find((part) => part.type === 'hour')?.value)
  const minute = Number(parts.find((part) => part.type === 'minute')?.value)
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return false
  const minutes = hour * 60 + minute
  return minutes >= FUP_HUB_WINDOW_START_MINUTES && minutes <= FUP_HUB_WINDOW_END_MINUTES
}

// JSON determinístico (chaves ordenadas em qualquer profundidade).
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const body = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')
    return `{${body}}`
  }
  return JSON.stringify(value) ?? 'null'
}

// Hash do conteúdo de um doc ('v1:' + sha256 hex). O prefixo de versão força a regravação se o mapeamento mudar.
export function hashFupDoc(value) {
  return `v1:${createHash('sha256').update(stableStringify(value)).digest('hex')}`
}

// Código curto e seguro do erro do leitor (nunca a mensagem, que pode ter host/endereço).
function safeCode(error) {
  const code = error?.code
  return typeof code === 'string' && SAFE_CODE.test(code) ? code : 'leitura_falhou'
}

// Detalhe seguro da falha para o meta e o log: SÓ `driverCode` (ex.: SELF_SIGNED_CERT_IN_CHAIN, 28P01) e etapa
// (connect/query), ambos validados por formato. Sem nada útil -> null.
function safeDetail(error) {
  const driverCode =
    typeof error?.driverCode === 'string' && SAFE_DRIVER_CODE.test(error.driverCode) ? error.driverCode : null
  const stage = SAFE_STAGES.has(error?.stage) ? error.stage : null
  return driverCode || stage ? { driverCode, stage } : null
}

function indexById(rows, idOf) {
  const byId = new Map()
  let duplicated = false
  for (const row of rows) {
    const id = idOf(row)
    if (byId.has(id)) duplicated = true
    byId.set(id, row)
  }
  return { byId, duplicated }
}

// `written` = itens operacionais realmente gravados; `financeWritten` = docs financeiros realmente gravados;
// `reactivated` = itens inativos que voltaram a ser ativos.
// `processesLinked` = processos vinculados a algum item gravado na rodada; `processesUpdated` = processos em que o
// aplicador registrou mudança (em 'sombra': mudança prevista, nada gravado no processo); `processesConflicted` =
// processos com campo em conflito entre itens (campo não enviado ao aplicador); `processErrors` = falhas do gancho.
function emptyCounts() {
  return {
    read: 0,
    written: 0,
    financeWritten: 0,
    reactivated: 0,
    inactivated: 0,
    discardedInvalid: 0,
    processesLinked: 0,
    processesUpdated: 0,
    processesConflicted: 0,
    processErrors: 0,
  }
}

const SAFE_PROCESS_ERROR = /^[a-z][a-z0-9_-]{2,40}$/

// Código curto do erro do gancho (o `code` do Admin SDK ou o código literal do aplicador). Nunca a mensagem livre.
function processErrorCode(error) {
  for (const candidate of [error?.code, error?.message]) {
    if (typeof candidate === 'string' && SAFE_PROCESS_ERROR.test(candidate)) return candidate
  }
  return 'processo_falhou'
}

// O store tem os 2 métodos do gancho? (store mínimo de teste não tem: o gancho e o marcador `hookPending` não rodam.)
function hasProcessHook(store) {
  return typeof store.readProcessLinks === 'function' && typeof store.applyProcessUpdate === 'function'
}

// Meta anterior pede reprocesso: marcador gravado antes do gancho, ou falha registrada pela rodada anterior (também
// cobre o meta gravado antes de existir o marcador).
export function isHookPending(meta) {
  return meta?.hookPending === true || Number(meta?.processErrors) > 0
}

// Carimbo `at` dos grupos do aviso (e `lastAt` do documento): `YYYY-MM-DD HH:mm:ss` em Brasilia, a partir do dado do Hub, que ja vem
// com segundos. Com segundos, a trava do "visto" (rules: `seenUpTo == lastAt`) distingue gravacoes do mesmo minuto; limite
// residual: duas no MESMO segundo ainda colidem. Sem segundos na origem (so' HH:mm), mantem HH:mm (o aplicador aceita os dois).
// Fora do formato, devolve o corte antigo (o aplicador rejeita com data_invalida, como antes). Sem `Date`, sem fuso.
export function integrationAt(dataAsOf) {
  const text = typeof dataAsOf === 'string' ? dataAsOf : ''
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(?::(\d{2}))?/.exec(text)
  if (!match) return text.slice(0, 16)
  return match[3] === undefined ? `${match[1]} ${match[2]}` : `${match[1]} ${match[2]}:${match[3]}`
}

// Gancho do aviso "Atualizações". Nunca lança: devolve o código do primeiro erro (ou null) e mexe só em `counts`.
// `currentRows` = Map<itemId, row canônico> com TODOS os itens ativos da rodada (o conjunto atual do Hub).
// `reprocessAll` (meta anterior com gancho pendente): todos os processos vinculados entram, não só os dos `changedIds`.
async function applyProcessUpdates({ store, changedIds, currentRows, at, counts, reprocessAll = false, mode }) {
  if (!hasProcessHook(store)) return null
  let firstError = null
  const fail = (error) => {
    counts.processErrors += 1
    firstError ??= processErrorCode(error)
  }

  let affected
  try {
    const links = await store.readProcessLinks()
    const changed = new Set(changedIds)
    affected = new Map()
    for (const [processId, itemIds] of links instanceof Map ? links : new Map()) {
      const ids = (Array.isArray(itemIds) ? itemIds : []).map(String).filter((id) => FUP_HUB_ID_PATTERN.test(id))
      if (reprocessAll ? ids.length > 0 : ids.some((id) => changed.has(id))) affected.set(processId, ids)
    }
  } catch (error) {
    fail(error)
    return firstError
  }
  counts.processesLinked = affected.size
  if (affected.size === 0) return null

  let queue
  try {
    const items = new Map([...currentRows].map(([id, row]) => [id, { ...row, active: true }]))
    const { values, conflicts } = resolveFupHubProcessValues({ links: affected, items })
    counts.processesConflicted = conflicts.size
    queue = [...values]
  } catch (error) {
    fail(error)
    return firstError
  }
  const worker = async () => {
    while (queue.length > 0) {
      const [processId, processValues] = queue.shift()
      try {
        const result = await store.applyProcessUpdate({
          sourceId: INTEGRATION_SOURCE_ID,
          processId,
          values: processValues,
          at,
          mode,
        })
        if (result?.outcome === 'aplicado' || result?.outcome === 'sombra') counts.processesUpdated += 1
      } catch (error) {
        fail(error)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(INTEGRATION_CONCURRENCY, queue.length) }, worker))
  return firstError
}

// Reprocesso em `sem_mudanca` (nenhum item foi lido nesta rodada): o conjunto atual do Hub vem de `readOperational`
// (mesma fonte e mesmas guardas de id/repetição da rodada completa; nada é gravado nos itens). Nunca lança.
async function reprocessFromReader({ reader, store, at, counts, mode }) {
  if (!hasProcessHook(store)) return null
  let currentRows
  try {
    const operational = await reader.readOperational()
    const valid = operational.filter((row) => FUP_HUB_ID_PATTERN.test(String(row?.itemId ?? '')))
    const index = indexById(valid, (row) => row.itemId)
    if (valid.length === 0 || index.duplicated) {
      counts.processErrors += 1
      return 'itens_invalidos'
    }
    currentRows = index.byId
  } catch (error) {
    counts.processErrors += 1
    return processErrorCode(error)
  }
  return applyProcessUpdates({ store, changedIds: [], currentRows, at, counts, reprocessAll: true, mode })
}

// Carimbo de texto livre do Firestore/Hub só entra no meta se tiver o formato de data (como `abortDetail`): nunca texto livre.
const STAMP_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/
function safeStamp(value) {
  return typeof value === 'string' && STAMP_PATTERN.test(value) ? value : ''
}

// Trecho do meta que fecha (ou mantém) o marcador. Gancho sem erro -> `hookPending: false`. Com erro, o marcador
// continua e guarda o `dataAsOf` da PRIMEIRA rodada que ficou pendente (desde quando o processo está sem o aviso).
// Histórico de falhas (o meta só guarda a última rodada): `processErrorsTotal` cumulativo (soma por rodada; só há um
// escritor por vez, o lease), `lastProcessErrorAt` (carimbo do dado do Hub da última rodada com erro, 'YYYY-MM-DD HH:mm',
// Brasília) e `processErrorsSince` (quando o contador passou a existir; gravado uma vez). Só contagens, códigos e carimbos.
function hookMetaPatch({ counts, processErrorCodeValue, previousMeta, dataAsOf }) {
  const pending = counts.processErrors > 0
  const stamp = safeStamp(dataAsOf)
  const since = isHookPending(previousMeta) ? safeStamp(previousMeta?.hookPendingDataAsOf) || stamp : stamp
  const previousTotal = Number(previousMeta?.processErrorsTotal)
  const code =
    typeof processErrorCodeValue === 'string' && SAFE_PROCESS_ERROR.test(processErrorCodeValue)
      ? processErrorCodeValue
      : pending
        ? 'processo_falhou'
        : null
  return {
    processesLinked: counts.processesLinked,
    processesUpdated: counts.processesUpdated,
    processesConflicted: counts.processesConflicted,
    processErrors: counts.processErrors,
    processErrorCode: code,
    processErrorsTotal: (Number.isFinite(previousTotal) && previousTotal > 0 ? previousTotal : 0) + counts.processErrors,
    ...(safeStamp(previousMeta?.processErrorsSince) || !stamp ? {} : { processErrorsSince: stamp.slice(0, 16) }),
    ...(pending && stamp ? { lastProcessErrorAt: stamp.slice(0, 16) } : {}),
    hookPending: pending,
    hookPendingDataAsOf: pending && since ? since : null,
  }
}

// Rodadas que deixam o dado do Hub todo processado (itens gravados ou já iguais): só elas avançam o cache.
const CACHE_ADVANCE_OUTCOMES = new Set(['gravado', 'sem_mudanca'])

// Cache do último `hubSyncedAt` processado COM SUCESSO. Vive no módulo da função (instância quente, `maxInstances: 1`);
// `metaLoaded` garante que o meta é lido no máximo 1x por instância (cold start).
// `hookPending`/`hookRetryAt`: gancho do aviso pendente (ver 4c) e o instante (ms) a partir do qual a consulta leve pode
// forçar a rodada completa para reprocessá-lo.
export function createFupHubRoundCache() {
  return { hubSyncedAt: '', metaLoaded: false, hookPending: false, hookRetryAt: 0 }
}

// Consulta leve antes do lease (caminho da agenda): 1 linha de `vw_fup_sync` no mesmo `reader` da rodada completa
// (a conexão é aberta 1x por invocação e reaproveitada). Devolve:
//   { run: false, outcome: 'sem_novidade', hubSyncedAt }        -> nada a fazer: o chamador NÃO loga nem grava;
//   { run: true, reason, hubSyncedAt, errorCode?, abortDetail? } -> segue o fluxo completo (`runFupHubSync`).
// `hubSyncedAt` só vem preenchido quando o Hub estava 'ok' na consulta (é o valor que o cache assume se a rodada
// completa terminar bem; ver `advanceFupHubRoundCache`). Erro na consulta leve NÃO é engolido: volta como
// `reason: 'consulta_leve_falhou'` + código curto seguro, e a rodada completa (que reaproveita a mesma conexão ou o
// mesmo erro de conexão) trata o `hub_falhou`/aborto como sempre.
//
// Gancho pendente (`hookPending` no meta ou `processErrors > 0`): o carimbo igual NÃO basta. Senão a atualização do Hub
// que ficou sem o aviso esperaria o próximo dado novo do Hub (de madrugada ou da segunda-feira, fora da janela). Com o
// marcador (visto no cold start ou deixado por uma rodada desta instância) a consulta leve devolve
// `{ run: true, reason: 'gancho_pendente' }`, no máximo 1x a cada `FUP_HUB_HOOK_RETRY_MS` (erro persistente não vira
// 1 rodada completa por minuto). Sem marcador nada muda: nenhuma leitura extra, cache e custo como antes.
export async function shouldRunFullRound({ reader, store, cache, now = Date.now }) {
  let sync
  try {
    sync = await reader.readSync()
  } catch (error) {
    return {
      run: true,
      reason: 'consulta_leve_falhou',
      hubSyncedAt: '',
      errorCode: safeCode(error),
      abortDetail: safeDetail(error),
    }
  }

  const hubSyncedAt = String(sync?.hubSyncedAt ?? '')
  // Hub com rodada ruim (ou sem carimbo): a rodada completa grava o meta (`hub_falhou`/aborto) como sempre.
  if (sync?.hubStatus !== 'ok') return { run: true, reason: 'hub_nao_ok', hubSyncedAt: '' }
  if (!hubSyncedAt) return { run: true, reason: 'sem_carimbo', hubSyncedAt: '' }

  // Cold start: cache vazio e meta ainda não lido nesta instância -> 1 leitura do meta. Só vale como "já processado"
  // se a última rodada gravada terminou bem (gravado/sem_mudanca) com o Hub 'ok'; aborto e `hub_falhou` não valem
  // (o meta de um aborto guarda o `hubSyncedAt` do dado que NÃO foi gravado).
  if (!cache.hubSyncedAt && !cache.metaLoaded) {
    let meta
    try {
      meta = await store.readMeta()
    } catch (error) {
      return { run: true, reason: 'meta_falhou', hubSyncedAt, errorCode: safeCode(error), abortDetail: null }
    }
    cache.metaLoaded = true
    if (
      meta?.hubStatus === 'ok' &&
      CACHE_ADVANCE_OUTCOMES.has(meta.outcome) &&
      typeof meta.hubSyncedAt === 'string' &&
      meta.hubSyncedAt
    ) {
      cache.hubSyncedAt = meta.hubSyncedAt
    }
    // O marcador vale mesmo com o Hub não 'ok' no meta (o gancho continua devendo): 1a tentativa imediata.
    if (isHookPending(meta)) {
      cache.hookPending = true
      cache.hookRetryAt = 0
    }
  }

  if (cache.hookPending === true && now() >= (Number(cache.hookRetryAt) || 0)) {
    return { run: true, reason: 'gancho_pendente', hubSyncedAt }
  }

  if (cache.hubSyncedAt && cache.hubSyncedAt === hubSyncedAt) {
    return { run: false, outcome: 'sem_novidade', hubSyncedAt }
  }
  return { run: true, reason: cache.hubSyncedAt ? 'dado_novo' : 'sem_cache', hubSyncedAt }
}

// Avança o cache SÓ depois de a rodada completa terminar com sucesso. Aborto, `em_andamento` ou erro (o chamador nem
// chega aqui) deixam o cache como está: a próxima tentativa roda de novo. `hub_falhou` ZERA o cache: o meta passou a
// dizer que o Hub não está ok, então mesmo que ele volte com o mesmo `hubSyncedAt` a rodada completa precisa regravar
// o meta. Devolve true se avançou.
// `gravado`/`sem_mudanca` também refletem o gancho: com `counts.processErrors > 0` o meta ficou com `hookPending: true`
// (próxima tentativa só depois de `FUP_HUB_HOOK_RETRY_MS`); sem erro o marcador cai. Os demais desfechos não mexem nele
// (o meta também não foi tocado).
export function updateFupHubRoundCache(cache, decision, result, now = Date.now) {
  if (result?.outcome === 'hub_falhou') {
    cache.hubSyncedAt = ''
    cache.metaLoaded = true
    return false
  }
  if (CACHE_ADVANCE_OUTCOMES.has(result?.outcome)) {
    const pending = Number(result?.counts?.processErrors) > 0
    cache.hookPending = pending
    cache.hookRetryAt = pending ? now() + FUP_HUB_HOOK_RETRY_MS : 0
  }
  // Aborto (Hub/consulta fora do ar) também adia a próxima retentativa do gancho: sem isso, o marcador pendente
  // puxaria uma rodada completa por minuto enquanto o Hub não volta.
  if (cache.hookPending === true && String(result?.outcome ?? '').startsWith('abortado:')) {
    cache.hookRetryAt = now() + FUP_HUB_HOOK_RETRY_MS
  }
  if (!decision?.hubSyncedAt || !CACHE_ADVANCE_OUTCOMES.has(result?.outcome)) return false
  cache.hubSyncedAt = decision.hubSyncedAt
  cache.metaLoaded = true
  return true
}

// reader: { readSync, readFingerprint, readOperational, readFinance, end? }
// store:  { acquireLease, releaseLease, readMeta, readItemStates, readFinanceStates, writeItems, writeFinance,
//           inactivate, writeMeta }
// `integrationMode`: opção INTERNA (testes) do modo do aplicador do aviso; o default de produção é `INTEGRATION_APPLY_MODE`
// (a agenda e o botão manual nunca passam esta opção). Modo fora de 'sombra'|'aplicar' falha por processo (`modo_invalido`).
export async function runFupHubSync({
  reader,
  store,
  trigger = 'agenda',
  force = false,
  forceDrop = false,
  integrationMode = INTEGRATION_APPLY_MODE,
}) {
  const counts = emptyCounts()

  // 0. Lease: outra rodada em andamento (schedule ou botão) -> não toca em nada, nem abre conexão.
  const leased = await store.acquireLease({ ttlMs: FUP_HUB_LEASE_MS })
  if (!leased) return { outcome: 'em_andamento', asOf: '', dataAsOf: '', counts, abortDetail: null }

  try {
    const meta = (await store.readMeta()) ?? {}
    const hookWasPending = isHookPending(meta)

    // `hub`: o sync já lido quando a rodada do Hub estava ok - o meta passa a refletir isso (sem `hubStatus`
    // velho). Sem `hub` (não deu para ler o sync) o estado do Hub não é tocado.
    const abort = async (reason, { asOf = '', dataAsOf = '', hub = null, error = null } = {}) => {
      const outcome = `abortado:${reason}`
      const abortDetail = safeDetail(error)
      const hubSyncedAt = hub ? String(hub.hubSyncedAt ?? '') : ''
      await store.writeMeta({
        outcome,
        trigger,
        abortDetail,
        ...(hub ? { hubStatus: 'ok', hubReason: '', hubItemCount: Number(hub.activeCount) || 0 } : {}),
        ...(hubSyncedAt ? { hubSyncedAt } : {}),
      })
      return { outcome, asOf, dataAsOf, counts, abortDetail }
    }

    let sync
    try {
      sync = await reader.readSync()
    } catch (error) {
      return abort(safeCode(error), { error })
    }
    const asOf = String(sync.asOf ?? '')
    const hubSyncedAt = String(sync.hubSyncedAt ?? '')
    // Carimbo do dado: a hora em que o Hub sincronizou (intradiário); sem ela, a carga da DBCorp.
    const dataAsOf = hubSyncedAt || asOf

    // 1. Rodada do Hub falhou: o dado bom que já temos continua valendo (e o carimbo anterior também).
    if (sync.hubStatus !== 'ok') {
      await store.writeMeta({
        ...(asOf ? { asOf } : {}),
        ...(hubSyncedAt ? { hubSyncedAt } : {}),
        hubStatus: String(sync.hubStatus ?? ''),
        hubReason: String(sync.hubReason ?? ''),
        hubItemCount: Number(sync.activeCount) || 0,
        outcome: 'hub_falhou',
        trigger,
        abortDetail: null,
      })
      return { outcome: 'hub_falhou', asOf, dataAsOf, counts, abortDetail: null }
    }
    if (!asOf) return abort('asof_ausente', { hub: sync })

    // 2. Impressão digital igual à última gravada: nada a ler nem a gravar. `''` (desconhecida) = mudou.
    let fingerprint
    try {
      fingerprint = String((await reader.readFingerprint()) ?? '')
    } catch (error) {
      return abort(safeCode(error), { asOf, dataAsOf, hub: sync, error })
    }
    if (!force && fingerprint !== '' && fingerprint === meta.lastGoodFingerprint) {
      // Gancho pendente da rodada anterior: reprocessa os vínculos mesmo sem mudança nos itens (ver 4c). Sem marcador,
      // `hookPatch` fica vazio e o meta é o de sempre.
      let hookPatch = {}
      if (hookWasPending && hasProcessHook(store)) {
        const codeValue = await reprocessFromReader({
          reader,
          store,
          at: integrationAt(dataAsOf),
          counts,
          mode: integrationMode,
        })
        hookPatch = hookMetaPatch({ counts, processErrorCodeValue: codeValue, previousMeta: meta, dataAsOf })
      } else if (meta.processErrorsTotal === undefined && hasProcessHook(store)) {
        // Primeira rodada depois do deploy do contador: cria `processErrorsTotal`/`processErrorsSince` já aqui (o relatório
        // trata meta sem esses campos como indeterminado).
        const { processErrorsTotal, processErrorsSince } = hookMetaPatch({ counts, processErrorCodeValue: null, previousMeta: meta, dataAsOf })
        hookPatch = { processErrorsTotal, ...(processErrorsSince ? { processErrorsSince } : {}) }
      }
      await store.writeMeta({
        ...hookPatch,
        asOf,
        ...(hubSyncedAt ? { hubSyncedAt } : {}),
        lastGoodHubSyncedAt: dataAsOf,
        hubStatus: 'ok',
        hubReason: '',
        hubItemCount: Number(sync.activeCount) || 0,
        outcome: 'sem_mudanca',
        trigger,
        abortDetail: null,
      })
      return { outcome: 'sem_mudanca', asOf, dataAsOf, counts, abortDetail: null }
    }

    // 3. Leitura completa antes de gravar qualquer coisa. Ordem: impressão digital -> itens -> financeiro. Se o Hub
    //    mudar no meio, gravamos dado MAIS NOVO que a impressão guardada: a próxima rodada vê diferença e relê.
    let operational
    let finance
    try {
      operational = await reader.readOperational()
      finance = await reader.readFinance()
    } catch (error) {
      return abort(safeCode(error), { asOf, dataAsOf, hub: sync, error })
    }
    counts.read = operational.length

    const validOperational = operational.filter((row) => FUP_HUB_ID_PATTERN.test(String(row?.itemId ?? '')))
    counts.discardedInvalid = operational.length - validOperational.length
    const validFinance = finance.filter((row) => FUP_HUB_ID_PATTERN.test(String(row?.item_ped_cp_id ?? '')))

    const context = { asOf, dataAsOf, hub: sync }
    if (validOperational.length === 0) return abort('lista_vazia', context)
    const operationalIndex = indexById(validOperational, (row) => row.itemId)
    if (operationalIndex.duplicated) return abort('item_repetido', context)
    if (validFinance.length === 0) return abort('financeiro_vazio', context)
    const financeIndex = indexById(validFinance, (row) => row.item_ped_cp_id)
    if (financeIndex.duplicated) return abort('financeiro_repetido', context)

    // `forceDrop` ignora SÓ esta guarda.
    const previousActive = Number(meta.activeCount) || 0
    if (!forceDrop && previousActive > 0 && operationalIndex.byId.size < previousActive * (1 - FUP_HUB_MAX_DROP)) {
      return abort('queda_itens', context)
    }

    // 4. Grava SÓ o que mudou: operacional, financeiro, inativação dos que sumiram. Meta por último.
    const itemStates = await store.readItemStates()
    const financeStates = await store.readFinanceStates()
    const ids = [...operationalIndex.byId.keys()]

    const itemEntries = []
    for (const id of ids) {
      const row = operationalIndex.byId.get(id)
      const rowHash = hashFupDoc(row)
      const state = itemStates.get(id)
      const reactivated = Boolean(state) && state.active !== true
      if (!force && state && state.active === true && state.rowHash === rowHash) continue
      if (reactivated) counts.reactivated += 1
      itemEntries.push({
        id,
        doc: {
          row,
          active: true,
          asOf: dataAsOf,
          firstSeenAsOf: state?.firstSeenAsOf || dataAsOf,
          lastSeenAsOf: dataAsOf,
          missingSinceAsOf: null,
          rowHash,
        },
      })
    }

    const financeEntries = []
    for (const [id, row] of financeIndex.byId.entries()) {
      // `active` entra no hash: mudança de presença no operacional regrava o financeiro.
      const active = operationalIndex.byId.has(id)
      const rowHash = hashFupDoc({ ...row, active })
      const state = financeStates.get(id)
      if (!force && state && state.rowHash === rowHash) continue
      financeEntries.push({ id, doc: { ...row, asOf: dataAsOf, active, rowHash } })
    }

    const missing = [...itemStates.entries()]
      .filter(([id, state]) => state?.active === true && !operationalIndex.byId.has(id))
      .map(([id]) => id)

    // Marcador do gancho ANTES de gravar os itens: se a função morrer entre os lotes de itens, entre os itens e o gancho
    // ou durante o gancho, a rodada seguinte vê `hookPending` e reprocessa (ver 4c). Um erro aqui lança antes de
    // qualquer item gravado: a próxima rodada simplesmente repete tudo.
    const hookCanRun = hasProcessHook(store)
    if (hookCanRun && itemEntries.length > 0) {
      await store.writeMeta({
        hookPending: true,
        hookPendingDataAsOf:
          (hookWasPending ? safeStamp(meta.hookPendingDataAsOf) : '') || safeStamp(dataAsOf) || null,
      })
    }

    if (itemEntries.length > 0) await store.writeItems(itemEntries)
    if (financeEntries.length > 0) await store.writeFinance(financeEntries)
    if (missing.length > 0) await store.inactivate(missing, { asOf: dataAsOf })

    counts.written = itemEntries.length
    counts.financeWritten = financeEntries.length
    counts.inactivated = missing.length

    // 4b. Aviso "Atualizações": só com item gravado; o dado do Hub já está salvo, então nada aqui muda o outcome.
    let processErrorCodeValue = null
    // Também roda (reprocessando todos os vínculos) se o meta anterior deixou o gancho pendente.
    if (itemEntries.length > 0 || hookWasPending) {
      processErrorCodeValue = await applyProcessUpdates({
        store,
        changedIds: itemEntries.map((entry) => entry.id),
        currentRows: operationalIndex.byId,
        at: integrationAt(dataAsOf),
        counts,
        reprocessAll: hookWasPending,
        mode: integrationMode,
      })
    }

    await store.writeMeta(
      {
        asOf,
        lastGoodAsOf: asOf,
        ...(hubSyncedAt ? { hubSyncedAt } : {}),
        lastGoodHubSyncedAt: dataAsOf,
        lastGoodFingerprint: fingerprint,
        hubStatus: 'ok',
        hubReason: '',
        hubItemCount: Number(sync.activeCount) || 0,
        activeCount: ids.length,
        inactivatedCount: missing.length,
        writtenCount: counts.written,
        financeWrittenCount: counts.financeWritten,
        reactivatedCount: counts.reactivated,
        discardedInvalid: counts.discardedInvalid,
        ...hookMetaPatch({ counts, processErrorCodeValue, previousMeta: meta, dataAsOf }),
        outcome: 'gravado',
        trigger,
        abortDetail: null,
      },
      { synced: true }
    )
    return { outcome: 'gravado', asOf, dataAsOf, counts, abortDetail: null }
  } finally {
    // Sempre fecha a conexão com o Hub e libera o lease, inclusive em erro. Nenhum dos dois derruba a rodada
    // (lease não liberado expira sozinho em `FUP_HUB_LEASE_MS`).
    try {
      await reader.end?.()
    } catch {
      // ignorado
    }
    try {
      await store.releaseLease()
    } catch {
      // ignorado
    }
  }
}
