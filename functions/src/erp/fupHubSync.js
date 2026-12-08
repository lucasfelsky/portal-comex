// Orquestracao de uma rodada de leitura da FUP no ADMB Hub - PURA: leitor e store entram por injecao.
//
// Colecoes (todas so' admin, escritas so' pelo Admin SDK; ver `fupHubStore.js`):
//   erpFupSync/latest   meta da carga e da rodada;
//   erpFupItems/{id}    operacional (looseRow canonico, sem status, sem financeiro);
//   erpFupFinance/{id}  financeiro (19 colunas de vw_fup_financeiro) - NUNCA no operacional.
//
// Regras da rodada (agenda a cada 5 min, seg-sex 07:00-18:10 Brasília; ver `index.js`):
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
// Nada aqui loga ou grava valor de item em mensagem de erro/outcome: só contagens e códigos curtos. Falha de
// leitura grava `abortDetail` = { driverCode, stage } (formato validado), nunca host, usuário, URL ou mensagem.

import { createHash } from 'node:crypto'

export const FUP_HUB_ID_PATTERN = /^[0-9]{1,12}$/
export const FUP_HUB_MAX_DROP = 0.2
// Acima do timeout das functions (120 s): rodada que morreu sem liberar não trava a próxima por muito tempo.
export const FUP_HUB_LEASE_MS = 150000

// Agenda do intradiário: a cada 5 min, 07:00-18:55 pelo cron (seg-sex, Brasília); `isWithinFupHubWindow` corta
// depois das 18:10 (cron não expressa "até 18:10" num único texto).
export const FUP_HUB_SCHEDULE = '*/5 7-18 * * 1-5'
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
function emptyCounts() {
  return { read: 0, written: 0, financeWritten: 0, reactivated: 0, inactivated: 0, discardedInvalid: 0 }
}

// reader: { readSync, readFingerprint, readOperational, readFinance, end? }
// store:  { acquireLease, releaseLease, readMeta, readItemStates, readFinanceStates, writeItems, writeFinance,
//           inactivate, writeMeta }
export async function runFupHubSync({ reader, store, trigger = 'agenda', force = false, forceDrop = false }) {
  const counts = emptyCounts()

  // 0. Lease: outra rodada em andamento (schedule ou botão) -> não toca em nada, nem abre conexão.
  const leased = await store.acquireLease({ ttlMs: FUP_HUB_LEASE_MS })
  if (!leased) return { outcome: 'em_andamento', asOf: '', dataAsOf: '', counts, abortDetail: null }

  try {
    const meta = (await store.readMeta()) ?? {}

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
      await store.writeMeta({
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

    if (itemEntries.length > 0) await store.writeItems(itemEntries)
    if (financeEntries.length > 0) await store.writeFinance(financeEntries)
    if (missing.length > 0) await store.inactivate(missing, { asOf: dataAsOf })

    counts.written = itemEntries.length
    counts.financeWritten = financeEntries.length
    counts.inactivated = missing.length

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
