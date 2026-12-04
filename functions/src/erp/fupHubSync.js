// Orquestracao de uma rodada de leitura da FUP no ADMB Hub - PURA: leitor e store entram por injecao.
//
// Colecoes (todas so' admin, escritas so' pelo Admin SDK; ver `fupHubStore.js`):
//   erpFupSync/latest   meta da carga e da rodada;
//   erpFupItems/{id}    operacional (looseRow canonico, sem status, sem financeiro);
//   erpFupFinance/{id}  financeiro (19 colunas de vw_fup_financeiro) - NUNCA no operacional.
//
// Regras da rodada:
//   0. so' uma rodada por vez: lease em `erpFupSync/latest` (`runningUntil`); lease vigente -> `em_andamento`;
//   1. a ultima rodada do Hub nao foi 'ok'  -> grava so' o meta (`hub_falhou`), mantem o ultimo dado bom;
//   2. `dados_carga_gateway_fim` igual ao ultimo gravado (e sem `force`) -> `sem_mudanca`, nem le a vw_fup;
//   3. aborta SEM tocar itens: lista vazia, item repetido, queda > 20% dos itens ativos
//      (`forceDrop`, so' admin, ignora SO' a queda; as outras guardas continuam valendo);
//   4. item que some fica `active: false` (+ `missingSinceAsOf`), nunca e apagado; reaparecendo, volta ativo;
//   5. o meta e' gravado POR ULTIMO (`lastGoodAsOf` so' avanca com tudo gravado).
// Nada aqui loga ou grava valor de item em mensagem de erro/outcome: so' contagens e codigos curtos. Falha de
// leitura grava `abortDetail` = { driverCode, stage } (formato validado), nunca host, usuario, URL ou mensagem.

export const FUP_HUB_ID_PATTERN = /^[0-9]{1,12}$/
export const FUP_HUB_MAX_DROP = 0.2
// Acima do timeout das functions (120 s): rodada que morreu sem liberar nao trava a proxima por muito tempo.
export const FUP_HUB_LEASE_MS = 150000

const SAFE_CODE = /^[a-z][a-z0-9_]{2,40}$/
const SAFE_DRIVER_CODE = /^[A-Za-z0-9_]{2,40}$/
const SAFE_STAGES = new Set(['connect', 'query'])

// Codigo curto e seguro do erro do leitor (nunca a mensagem, que pode ter host/endereco).
function safeCode(error) {
  const code = error?.code
  return typeof code === 'string' && SAFE_CODE.test(code) ? code : 'leitura_falhou'
}

// Detalhe seguro da falha para o meta e o log: SO' `driverCode` (ex.: SELF_SIGNED_CERT_IN_CHAIN, 28P01) e etapa
// (connect/query), ambos validados por formato. Sem nada util -> null.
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

function emptyCounts() {
  return { read: 0, written: 0, inactivated: 0, discardedInvalid: 0 }
}

// reader: { readSync, readOperational, readFinance, end? }
// store:  { acquireLease, releaseLease, readMeta, readItemStates, writeItems, writeFinance, inactivate, writeMeta }
export async function runFupHubSync({ reader, store, trigger = 'agenda', force = false, forceDrop = false }) {
  const counts = emptyCounts()

  // 0. Lease: outra rodada em andamento (schedule ou botao) -> nao toca em nada, nem abre conexao.
  const leased = await store.acquireLease({ ttlMs: FUP_HUB_LEASE_MS })
  if (!leased) return { outcome: 'em_andamento', asOf: '', counts, abortDetail: null }

  try {
    const meta = (await store.readMeta()) ?? {}

    // `hub`: o sync ja' lido quando a rodada do Hub estava ok - o meta passa a refletir isso (sem `hubStatus`
    // velho). Sem `hub` (nao deu para ler o sync) o estado do Hub nao e' tocado.
    const abort = async (reason, { asOf = '', hub = null, error = null } = {}) => {
      const outcome = `abortado:${reason}`
      const abortDetail = safeDetail(error)
      await store.writeMeta({
        outcome,
        trigger,
        abortDetail,
        ...(hub ? { hubStatus: 'ok', hubReason: '', hubItemCount: Number(hub.activeCount) || 0 } : {}),
      })
      return { outcome, asOf, counts, abortDetail }
    }

    let sync
    try {
      sync = await reader.readSync()
    } catch (error) {
      return abort(safeCode(error), { error })
    }
    const asOf = String(sync.asOf ?? '')

    // 1. Rodada do Hub falhou: o dado bom que ja' temos continua valendo (e o asOf anterior tambem: sem asOf vazio).
    if (sync.hubStatus !== 'ok') {
      await store.writeMeta({
        ...(asOf ? { asOf } : {}),
        hubStatus: String(sync.hubStatus ?? ''),
        hubReason: String(sync.hubReason ?? ''),
        hubItemCount: Number(sync.activeCount) || 0,
        outcome: 'hub_falhou',
        trigger,
        abortDetail: null,
      })
      return { outcome: 'hub_falhou', asOf, counts, abortDetail: null }
    }
    if (!asOf) return abort('asof_ausente', { hub: sync })

    // 2. Mesma carga: nada a gravar.
    if (!force && meta.lastGoodAsOf === asOf) {
      await store.writeMeta({
        asOf,
        hubStatus: 'ok',
        hubReason: '',
        hubItemCount: Number(sync.activeCount) || 0,
        outcome: 'sem_mudanca',
        trigger,
        abortDetail: null,
      })
      return { outcome: 'sem_mudanca', asOf, counts, abortDetail: null }
    }

    // 3. Leitura completa antes de gravar qualquer coisa.
    let operational
    let finance
    try {
      operational = await reader.readOperational()
      finance = await reader.readFinance()
    } catch (error) {
      return abort(safeCode(error), { asOf, hub: sync, error })
    }
    counts.read = operational.length

    const validOperational = operational.filter((row) => FUP_HUB_ID_PATTERN.test(String(row?.itemId ?? '')))
    counts.discardedInvalid = operational.length - validOperational.length
    const validFinance = finance.filter((row) => FUP_HUB_ID_PATTERN.test(String(row?.item_ped_cp_id ?? '')))

    if (validOperational.length === 0) return abort('lista_vazia', { asOf, hub: sync })
    const operationalIndex = indexById(validOperational, (row) => row.itemId)
    if (operationalIndex.duplicated) return abort('item_repetido', { asOf, hub: sync })
    if (validFinance.length === 0) return abort('financeiro_vazio', { asOf, hub: sync })
    const financeIndex = indexById(validFinance, (row) => row.item_ped_cp_id)
    if (financeIndex.duplicated) return abort('financeiro_repetido', { asOf, hub: sync })

    // `forceDrop` ignora SO' esta guarda.
    const previousActive = Number(meta.activeCount) || 0
    if (!forceDrop && previousActive > 0 && operationalIndex.byId.size < previousActive * (1 - FUP_HUB_MAX_DROP)) {
      return abort('queda_itens', { asOf, hub: sync })
    }

    // 4. Grava: operacional, financeiro, inativacao dos que sumiram. Meta por ultimo.
    const states = await store.readItemStates()
    const ids = [...operationalIndex.byId.keys()]

    await store.writeItems(
      ids.map((id) => ({
        id,
        doc: {
          row: operationalIndex.byId.get(id),
          active: true,
          asOf,
          firstSeenAsOf: states.get(id)?.firstSeenAsOf || asOf,
          lastSeenAsOf: asOf,
          missingSinceAsOf: null,
        },
      }))
    )

    await store.writeFinance(
      [...financeIndex.byId.entries()].map(([id, row]) => ({
        id,
        doc: { ...row, asOf, active: operationalIndex.byId.has(id) },
      }))
    )

    const missing = [...states.entries()]
      .filter(([id, state]) => state?.active === true && !operationalIndex.byId.has(id))
      .map(([id]) => id)
    if (missing.length > 0) await store.inactivate(missing, { asOf })

    counts.written = ids.length
    counts.inactivated = missing.length

    await store.writeMeta(
      {
        asOf,
        lastGoodAsOf: asOf,
        hubStatus: 'ok',
        hubReason: '',
        hubItemCount: Number(sync.activeCount) || 0,
        activeCount: ids.length,
        inactivatedCount: missing.length,
        discardedInvalid: counts.discardedInvalid,
        outcome: 'gravado',
        trigger,
        abortDetail: null,
      },
      { synced: true }
    )
    return { outcome: 'gravado', asOf, counts, abortDetail: null }
  } finally {
    // Sempre fecha a conexao com o Hub e libera o lease, inclusive em erro. Nenhum dos dois derruba a rodada
    // (lease nao liberado expira sozinho em `FUP_HUB_LEASE_MS`).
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
