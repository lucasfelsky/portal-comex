// Leitura da FUP pelo ADMB Hub - S2: leitor Postgres (cliente injetado), orquestracao da rodada e adaptador Firestore.
// Sem rede e sem `pg`: o leitor recebe `connect`/`importPg` falsos; o store e' em memoria ou um `db` falso.
import { readFileSync } from 'node:fs'
import { X509Certificate, createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'

// Passa direto para o modulo real; so' lanca quando um teste liga a chave (guarda do gancho: funcao pura que lanca
// nao pode abortar a rodada do Hub).
const resolveGuard = vi.hoisted(() => ({ throwNext: false }))
vi.mock('../../functions/src/integrations/fupHubProcessValues.js', async (importOriginal) => {
  const original = await importOriginal()
  return {
    ...original,
    resolveFupHubProcessValues: (...args) => {
      if (resolveGuard.throwNext) throw new Error('boom 4321.99')
      return original.resolveFupHubProcessValues(...args)
    },
  }
})
import {
  FUP_HUB_CA_FILE,
  FUP_HUB_DRIVER_CODE,
  FUP_HUB_END_TIMEOUT_MS,
  FUP_HUB_TIMEOUTS,
  buildClientConfig,
  createFupHubReader,
  loadSupabaseCa,
  parseConnectionString,
} from '../../functions/src/erp/fupHubClient.js'
import {
  FUP_HUB_FINGERPRINT_COLUMNS,
  buildFinanceSelect,
  buildFingerprintSelect,
  buildOperationalSelect,
  buildSyncSelect,
  mapFinanceRow,
  mapOperationalRow,
  mapSyncRow,
} from '../../functions/src/erp/fupHubMapping.js'
import {
  FUP_HUB_HOOK_RETRY_MS,
  FUP_HUB_LEASE_MS,
  FUP_HUB_SCHEDULE,
  INTEGRATION_APPLY_MODE,
  INTEGRATION_SOURCE_ID,
  FUP_HUB_WINDOW_END_MINUTES,
  createFupHubRoundCache,
  hashFupDoc,
  integrationAt,
  isWithinFupHubWindow,
  runFupHubSync,
  shouldRunFullRound,
  updateFupHubRoundCache,
} from '../../functions/src/erp/fupHubSync.js'
import { FUP_HUB_BATCH_SIZE, createFupHubStore } from '../../functions/src/erp/fupHubStore.js'
import { FIRST_CONTACT_NOTE, MANUAL_EDIT_NOTE } from '../../functions/src/integrations/applyIntegrationChanges.js'
import {
  HUB_FINANCE_FIELDS,
  HUB_FINGERPRINT_FIELDS,
  HUB_FINANCIAL_SENTINELS,
  HUB_OPERATIONAL_FIELDS,
  HUB_SYNC_FIELDS,
  makeHubFinanceRaw,
  makeHubFingerprintRaw,
  makeHubOperationalRaw,
  makeHubSyncRaw,
} from '../fixtures/erp/fupHubSynthetic.js'

const AS_OF_1 = '2099-01-15 08:57:03'
const AS_OF_2 = '2099-01-16 08:57:03'
// `dados_sincronizados_em` da fixture ('2099-01-15 08:58:30.5') já normalizado: é o carimbo do dado (`dataAsOf`).
const HUB_AT_1 = '2099-01-15 08:58:30'
const HUB_AT_2 = '2099-01-15 09:03:10'
const HUB_AT_3 = '2099-01-15 09:08:11'
const HUB_AT_4 = '2099-01-15 09:13:12'
// Impressão digital qualquer, diferente de todas as calculadas pelo leitor falso.
const OTHER_FINGERPRINT = `op:9:${'2'.repeat(32)}|fin:9:${'3'.repeat(32)}`

// ---------- helpers ----------

// N itens sinteticos: linha crua operacional + financeira com o mesmo id.
function makeHubItems(count) {
  const raws = Array.from({ length: count }, () => makeHubOperationalRaw())
  const finances = raws.map((raw) =>
    makeHubFinanceRaw({ item_ped_cp_id: raw.item_ped_cp_id, pedido: raw.pedido })
  )
  return { raws, finances }
}

// Impressão digital do leitor falso: contagem + md5 do conteúdo (mudou o conteúdo, mudou a impressão), no mesmo
// formato de `mapFingerprintRow`.
function fingerprintOf(raws, finances) {
  const md5 = (rows) => createHash('md5').update(JSON.stringify(rows)).digest('hex')
  return `op:${raws.length}:${md5(raws)}|fin:${finances.length}:${md5(finances)}`
}

// `fingerprint` (opcional) força a impressão digital devolvida ('' = desconhecida).
function makeFakeReader({ raws, finances, sync = {}, fingerprint } = {}) {
  const state = { raws, finances, sync, fingerprint }
  const reader = {
    state,
    readSync: vi.fn(async () => mapSyncRow(makeHubSyncRaw({ dados_carga_gateway_fim: AS_OF_1, ...state.sync }))),
    readFingerprint: vi.fn(async () => state.fingerprint ?? fingerprintOf(state.raws, state.finances)),
    readOperational: vi.fn(async () => state.raws.map(mapOperationalRow)),
    readFinance: vi.fn(async () => state.finances.map(mapFinanceRow)),
    end: vi.fn(async () => undefined),
  }
  return reader
}

function makeMemoryStore() {
  const data = { meta: null, items: new Map(), finance: new Map() }
  const calls = { writeMeta: 0, writeItems: 0, writeFinance: 0, inactivate: 0, acquireLease: 0, releaseLease: 0 }
  // Lease como no adaptador real: `runningUntil` (ms) no meta; `clock.now` controlavel pelo teste.
  const clock = { now: 1000000 }
  return {
    data,
    calls,
    clock,
    acquireLease: vi.fn(async ({ ttlMs }) => {
      calls.acquireLease += 1
      const until = data.meta?.runningUntil
      if (typeof until === 'number' && until > clock.now) return false
      data.meta = { ...(data.meta ?? {}), runningUntil: clock.now + ttlMs }
      return true
    }),
    releaseLease: vi.fn(async () => {
      calls.releaseLease += 1
      data.meta = { ...(data.meta ?? {}), runningUntil: null }
    }),
    readMeta: vi.fn(async () => data.meta),
    readItemStates: vi.fn(async () => {
      const states = new Map()
      for (const [id, doc] of data.items) {
        states.set(id, { active: doc.active === true, firstSeenAsOf: doc.firstSeenAsOf, rowHash: doc.rowHash ?? null })
      }
      return states
    }),
    readFinanceStates: vi.fn(async () => {
      const states = new Map()
      for (const [id, doc] of data.finance) states.set(id, { active: doc.active === true, rowHash: doc.rowHash ?? null })
      return states
    }),
    writeItems: vi.fn(async (entries) => {
      calls.writeItems += 1
      for (const { id, doc } of entries) data.items.set(id, doc)
    }),
    writeFinance: vi.fn(async (entries) => {
      calls.writeFinance += 1
      for (const { id, doc } of entries) data.finance.set(id, doc)
    }),
    inactivate: vi.fn(async (ids, { asOf }) => {
      calls.inactivate += 1
      for (const id of ids) {
        data.items.set(id, { ...data.items.get(id), active: false, missingSinceAsOf: asOf, rowHash: null })
        data.finance.set(id, { ...(data.finance.get(id) ?? {}), active: false, rowHash: null })
      }
    }),
    writeMeta: vi.fn(async (patch, options = {}) => {
      calls.writeMeta += 1
      data.meta = { ...(data.meta ?? {}), ...patch, checkedAt: 'TS', ...(options.synced ? { syncedAt: 'TS' } : {}) }
    }),
  }
}

// Cadeia de conexao 100% falsa, montada em partes: o repositorio nao pode conter URL de banco nem em teste.
function fakeConnectionString(extra = '') {
  const scheme = ['post', 'gres'].join('') + ':' + '//'
  return `${scheme}leitor_teste.abc123:p%40ss%2Fw0rd@db.invalid:6543/postgres${extra}`
}

// ---------- orquestracao ----------

describe('runFupHubSync - rodada ok', () => {
  it('grava as 3 colecoes: operacional, financeiro e meta', async () => {
    const { raws, finances } = makeHubItems(3)
    const reader = makeFakeReader({ raws, finances })
    const store = makeMemoryStore()

    const result = await runFupHubSync({ reader, store, trigger: 'agenda' })

    expect(result.outcome).toBe('gravado')
    expect(result.asOf).toBe(AS_OF_1)
    expect(result.dataAsOf).toBe(HUB_AT_1)
    expect(result.counts).toEqual({
      read: 3,
      written: 3,
      financeWritten: 3,
      reactivated: 0,
      inactivated: 0,
      discardedInvalid: 0,
      processesLinked: 0,
      processesUpdated: 0,
      processesConflicted: 0,
      processErrors: 0,
    })
    expect([...store.data.items.keys()].sort()).toEqual(raws.map((raw) => raw.item_ped_cp_id).sort())
    expect([...store.data.finance.keys()].sort()).toEqual(raws.map((raw) => raw.item_ped_cp_id).sort())
    const [id] = store.data.items.keys()
    expect(store.data.items.get(id)).toMatchObject({
      active: true,
      asOf: HUB_AT_1,
      firstSeenAsOf: HUB_AT_1,
      lastSeenAsOf: HUB_AT_1,
      missingSinceAsOf: null,
    })
    expect(store.data.items.get(id).rowHash).toMatch(/^v1:[0-9a-f]{64}$/)
    expect(store.data.finance.get(id)).toMatchObject({ active: true, asOf: HUB_AT_1, payment_term: '30/60 DDL' })
    expect(store.data.finance.get(id).rowHash).toMatch(/^v1:[0-9a-f]{64}$/)
    expect(store.data.meta.lastGoodFingerprint).toMatch(/^op:3:[0-9a-f]{32}\|fin:3:[0-9a-f]{32}$/)
    expect(store.data.meta).toMatchObject({
      asOf: AS_OF_1,
      lastGoodAsOf: AS_OF_1,
      hubSyncedAt: HUB_AT_1,
      lastGoodHubSyncedAt: HUB_AT_1,
      hubStatus: 'ok',
      activeCount: 3,
      inactivatedCount: 0,
      writtenCount: 3,
      financeWrittenCount: 3,
      reactivatedCount: 0,
      outcome: 'gravado',
      trigger: 'agenda',
      checkedAt: 'TS',
      syncedAt: 'TS',
    })
  })

  it('o financeiro nunca vai para erpFupItems (nem payment_term, nem as colunas financeiras)', async () => {
    const { raws, finances } = makeHubItems(2)
    // Defesa: ate um raw operacional com payment_term/sentinelas nao pode vazar para o doc operacional.
    raws[0].payment_term = HUB_FINANCIAL_SENTINELS.text
    const store = makeMemoryStore()
    await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })

    const serialized = JSON.stringify([...store.data.items.values()])
    for (const name of ['payment_term', 'preco_fob', 'ptax', 'pagto_dias_lista', 'vencimento_soma', 'item_frete']) {
      expect(serialized).not.toContain(`"${name}"`)
    }
    expect(serialized).not.toContain(HUB_FINANCIAL_SENTINELS.text)
    expect(serialized).not.toContain(HUB_FINANCIAL_SENTINELS.numeric)
    expect(JSON.stringify([...store.data.finance.values()])).toContain('"payment_term"')
    for (const doc of store.data.items.values()) expect(doc.row).not.toHaveProperty('status')
  })

  it('id invalido e descartado e contado; os validos seguem', async () => {
    const { raws, finances } = makeHubItems(3)
    raws[1].item_ped_cp_id = '12ab'
    const store = makeMemoryStore()
    const result = await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    expect(result.outcome).toBe('gravado')
    expect(result.counts.discardedInvalid).toBe(1)
    expect(store.data.items.size).toBe(2)
    expect(store.data.meta.discardedInvalid).toBe(1)
  })

  it('fecha a conexao (end) ao final', async () => {
    const { raws, finances } = makeHubItems(1)
    const reader = makeFakeReader({ raws, finances })
    await runFupHubSync({ reader, store: makeMemoryStore() })
    expect(reader.end).toHaveBeenCalledTimes(1)
  })
})

describe('runFupHubSync - rodada do Hub falhou', () => {
  it('ultima_rodada_status != ok mantem os itens, nao le a vw_fup e sinaliza', async () => {
    const { raws, finances } = makeHubItems(3)
    const store = makeMemoryStore()
    await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    const itemsBefore = JSON.stringify([...store.data.items.entries()])

    const failing = makeFakeReader({
      raws: [],
      finances: [],
      sync: { ultima_rodada_status: 'erro', ultima_rodada_motivo: 'queda_20pct', dados_carga_gateway_fim: AS_OF_2 },
    })
    const result = await runFupHubSync({ reader: failing, store, trigger: 'manual' })

    expect(result.outcome).toBe('hub_falhou')
    expect(failing.readOperational).not.toHaveBeenCalled()
    expect(failing.readFinance).not.toHaveBeenCalled()
    expect(JSON.stringify([...store.data.items.entries()])).toBe(itemsBefore)
    expect(store.data.meta).toMatchObject({
      outcome: 'hub_falhou',
      hubStatus: 'erro',
      hubReason: 'queda_20pct',
      lastGoodAsOf: AS_OF_1,
      activeCount: 3,
      trigger: 'manual',
    })
  })
})

describe('runFupHubSync - mesma impressao digital', () => {
  it('impressao igual a ultima gravada pula: nao le vw_fup nem o Firestore e nao grava itens', async () => {
    const { raws, finances } = makeHubItems(2)
    const store = makeMemoryStore()
    await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    const writesBefore = { items: store.calls.writeItems, finance: store.calls.writeFinance }

    const again = makeFakeReader({ raws, finances })
    const result = await runFupHubSync({ reader: again, store })

    expect(result.outcome).toBe('sem_mudanca')
    expect(again.readOperational).not.toHaveBeenCalled()
    expect(again.readFinance).not.toHaveBeenCalled()
    expect(store.readItemStates).toHaveBeenCalledTimes(1)
    expect(store.readFinanceStates).toHaveBeenCalledTimes(1)
    expect(store.calls.writeItems).toBe(writesBefore.items)
    expect(store.calls.writeFinance).toBe(writesBefore.finance)
    expect(store.data.meta.outcome).toBe('sem_mudanca')
    expect(store.data.meta.lastGoodAsOf).toBe(AS_OF_1)
  })

  it('force regrava mesmo com asOf igual', async () => {
    const { raws, finances } = makeHubItems(2)
    const store = makeMemoryStore()
    await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    const again = makeFakeReader({ raws, finances })
    const result = await runFupHubSync({ reader: again, store, force: true })
    expect(result.outcome).toBe('gravado')
    expect(again.readOperational).toHaveBeenCalledTimes(1)
  })
})

describe('runFupHubSync - guardas (abortam sem tocar itens)', () => {
  async function seeded(count = 10) {
    const { raws, finances } = makeHubItems(count)
    const store = makeMemoryStore()
    await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    return { raws, finances, store }
  }

  it('queda de mais de 20% aborta; exatamente 20% passa', async () => {
    const { raws, finances, store } = await seeded(10)
    const itemsBefore = JSON.stringify([...store.data.items.entries()])

    const tooFew = makeFakeReader({ raws: raws.slice(0, 7), finances: finances.slice(0, 7), sync: { dados_carga_gateway_fim: AS_OF_2 } })
    const aborted = await runFupHubSync({ reader: tooFew, store })
    expect(aborted.outcome).toBe('abortado:queda_itens')
    expect(JSON.stringify([...store.data.items.entries()])).toBe(itemsBefore)
    expect(store.data.meta.lastGoodAsOf).toBe(AS_OF_1)
    expect(store.data.meta.activeCount).toBe(10)
    expect(tooFew.end).toHaveBeenCalledTimes(1)

    const limit = makeFakeReader({ raws: raws.slice(0, 8), finances: finances.slice(0, 8), sync: { dados_carga_gateway_fim: AS_OF_2 } })
    const accepted = await runFupHubSync({ reader: limit, store })
    expect(accepted.outcome).toBe('gravado')
    expect(accepted.counts.inactivated).toBe(2)
  })

  it('lista vazia aborta', async () => {
    const { store } = await seeded(3)
    const empty = makeFakeReader({ raws: [], finances: [], sync: { dados_carga_gateway_fim: AS_OF_2 } })
    const result = await runFupHubSync({ reader: empty, store })
    expect(result.outcome).toBe('abortado:lista_vazia')
    expect(store.data.items.size).toBe(3)
    expect([...store.data.items.values()].every((doc) => doc.active)).toBe(true)
  })

  it('item repetido aborta', async () => {
    const { raws, finances, store } = await seeded(3)
    const duplicated = makeFakeReader({
      raws: [...raws, { ...raws[0] }],
      finances,
      sync: { dados_carga_gateway_fim: AS_OF_2 },
    })
    const result = await runFupHubSync({ reader: duplicated, store })
    expect(result.outcome).toBe('abortado:item_repetido')
    expect(store.data.meta.lastGoodAsOf).toBe(AS_OF_1)
  })

  it('financeiro vazio ou repetido aborta', async () => {
    const { raws, finances, store } = await seeded(3)
    const noFinance = makeFakeReader({ raws, finances: [], sync: { dados_carga_gateway_fim: AS_OF_2 } })
    expect((await runFupHubSync({ reader: noFinance, store })).outcome).toBe('abortado:financeiro_vazio')
    const dupFinance = makeFakeReader({ raws, finances: [...finances, { ...finances[0] }], sync: { dados_carga_gateway_fim: AS_OF_2 } })
    expect((await runFupHubSync({ reader: dupFinance, store })).outcome).toBe('abortado:financeiro_repetido')
  })

  it('erro do leitor aborta com codigo curto, sem vazar a mensagem do driver, e fecha a conexao', async () => {
    const { raws, finances, store } = await seeded(3)
    const broken = makeFakeReader({ raws, finances, sync: { dados_carga_gateway_fim: AS_OF_2 }, fingerprint: OTHER_FINGERPRINT })
    const driverError = Object.assign(new Error('connect ECONNREFUSED 10.9.8.7:6543 host-secreto.invalid'), {
      code: 'ECONNREFUSED',
    })
    broken.readOperational.mockRejectedValue(driverError)

    const result = await runFupHubSync({ reader: broken, store })

    expect(result.outcome).toBe('abortado:leitura_falhou')
    expect(JSON.stringify(store.data.meta)).not.toContain('host-secreto')
    expect(JSON.stringify(store.data.meta)).not.toContain('10.9.8.7')
    expect(broken.end).toHaveBeenCalledTimes(1)
    expect(store.data.meta.lastGoodAsOf).toBe(AS_OF_1)
  })

  it('colunas_divergentes do leitor vira outcome abortado:colunas_divergentes', async () => {
    const { raws, finances, store } = await seeded(3)
    const reader = makeFakeReader({ raws, finances, sync: { dados_carga_gateway_fim: AS_OF_2 }, fingerprint: OTHER_FINGERPRINT })
    reader.readOperational.mockRejectedValue(Object.assign(new Error('colunas_divergentes: etd_data'), { code: 'colunas_divergentes' }))
    expect((await runFupHubSync({ reader, store })).outcome).toBe('abortado:colunas_divergentes')
  })

  it('falha ao ler a vw_fup_sync aborta e fecha a conexao', async () => {
    const reader = makeFakeReader({ raws: [], finances: [] })
    reader.readSync.mockRejectedValue(Object.assign(new Error('x'), { code: 'conexao_falhou' }))
    const store = makeMemoryStore()
    const result = await runFupHubSync({ reader, store })
    expect(result.outcome).toBe('abortado:conexao_falhou')
    expect(reader.end).toHaveBeenCalledTimes(1)
  })

  it('erro ao gravar no Firestore propaga, mas ainda fecha a conexao e nao avanca lastGoodAsOf', async () => {
    const { raws, finances } = makeHubItems(2)
    const reader = makeFakeReader({ raws, finances })
    const store = makeMemoryStore()
    store.writeFinance.mockRejectedValue(new Error('firestore indisponivel'))
    await expect(runFupHubSync({ reader, store })).rejects.toThrow('firestore indisponivel')
    expect(reader.end).toHaveBeenCalledTimes(1)
    expect(store.data.meta?.lastGoodAsOf).toBeUndefined()
  })
})

describe('runFupHubSync - item que some fica inativo (sem apagar)', () => {
  it('inativa, mantem o dado, e reativa quando volta preservando firstSeenAsOf', async () => {
    const { raws, finances } = makeHubItems(5)
    const store = makeMemoryStore()
    await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    const goneId = raws[4].item_ped_cp_id
    const rowBefore = store.data.items.get(goneId).row

    const second = makeFakeReader({
      raws: raws.slice(0, 4),
      finances: finances.slice(0, 4),
      sync: { dados_carga_gateway_fim: AS_OF_2, dados_sincronizados_em: HUB_AT_2 },
    })
    const result = await runFupHubSync({ reader: second, store })

    expect(result.counts.inactivated).toBe(1)
    expect(store.data.items.size).toBe(5)
    expect(store.data.items.get(goneId)).toMatchObject({ active: false, missingSinceAsOf: HUB_AT_2, row: rowBefore })
    expect(store.data.finance.get(goneId).active).toBe(false)
    expect(store.data.finance.get(goneId).payment_term).toBe('30/60 DDL')
    expect(store.data.meta).toMatchObject({ activeCount: 4, inactivatedCount: 1, lastGoodAsOf: AS_OF_2 })

    // Inativo que continua ausente nao e inativado de novo.
    const third = makeFakeReader({
      raws: raws.slice(0, 4),
      finances: finances.slice(0, 4),
      sync: { dados_carga_gateway_fim: '2099-01-17 08:57:03', dados_sincronizados_em: HUB_AT_3 },
      fingerprint: OTHER_FINGERPRINT,
    })
    expect((await runFupHubSync({ reader: third, store })).counts.inactivated).toBe(0)
    expect(store.data.items.get(goneId).missingSinceAsOf).toBe(HUB_AT_2)

    // Reaparece: volta ativo, limpa missingSinceAsOf, mantem a primeira vez que foi visto.
    const back = makeFakeReader({
      raws,
      finances,
      sync: { dados_carga_gateway_fim: '2099-01-18 08:57:03', dados_sincronizados_em: HUB_AT_4 },
    })
    await runFupHubSync({ reader: back, store })
    expect(store.data.items.get(goneId)).toMatchObject({
      active: true,
      missingSinceAsOf: null,
      firstSeenAsOf: HUB_AT_1,
      lastSeenAsOf: HUB_AT_4,
    })
    expect(store.data.finance.get(goneId).active).toBe(true)
  })
})

describe('runFupHubSync - lease (so uma rodada por vez)', () => {
  it('lease vigente devolve em_andamento sem ler, gravar nem tocar no meta', async () => {
    const { raws, finances } = makeHubItems(2)
    const store = makeMemoryStore()
    store.data.meta = { runningUntil: store.clock.now + 60000 }
    const metaBefore = JSON.stringify(store.data.meta)
    const reader = makeFakeReader({ raws, finances })

    const result = await runFupHubSync({ reader, store, trigger: 'manual' })

    expect(result.outcome).toBe('em_andamento')
    expect(reader.readSync).not.toHaveBeenCalled()
    expect(store.calls.writeMeta).toBe(0)
    expect(store.calls.writeItems).toBe(0)
    expect(store.calls.releaseLease).toBe(0)
    expect(reader.end).not.toHaveBeenCalled()
    expect(JSON.stringify(store.data.meta)).toBe(metaBefore)
  })

  it('lease expirado e retomado e a rodada segue normalmente', async () => {
    const { raws, finances } = makeHubItems(2)
    const store = makeMemoryStore()
    store.data.meta = { runningUntil: store.clock.now - 1 }
    const result = await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    expect(result.outcome).toBe('gravado')
  })

  it('o lease dura mais que o timeout das functions (120 s) e e liberado ao final da rodada', async () => {
    expect(FUP_HUB_LEASE_MS).toBe(150000)
    const { raws, finances } = makeHubItems(2)
    const store = makeMemoryStore()
    let leaseDuringRound = null
    const reader = makeFakeReader({ raws, finances })
    reader.readOperational.mockImplementation(async () => {
      leaseDuringRound = store.data.meta.runningUntil
      return raws.map(mapOperationalRow)
    })
    await runFupHubSync({ reader, store })
    expect(leaseDuringRound).toBe(store.clock.now + FUP_HUB_LEASE_MS)
    expect(store.data.meta.runningUntil).toBeNull()
    expect(store.calls.releaseLease).toBe(1)

    // Uma segunda rodada logo depois nao e' bloqueada (lease liberado).
    expect((await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })).outcome).toBe('sem_mudanca')
  })

  it('o lease e liberado tambem em aborto e quando a gravacao falha', async () => {
    const aborted = makeMemoryStore()
    const empty = makeFakeReader({ raws: [], finances: [] })
    expect((await runFupHubSync({ reader: empty, store: aborted })).outcome).toBe('abortado:lista_vazia')
    expect(aborted.data.meta.runningUntil).toBeNull()

    const { raws, finances } = makeHubItems(2)
    const failing = makeMemoryStore()
    failing.writeFinance.mockRejectedValue(new Error('firestore indisponivel'))
    await expect(runFupHubSync({ reader: makeFakeReader({ raws, finances }), store: failing })).rejects.toThrow('firestore indisponivel')
    expect(failing.data.meta.runningUntil).toBeNull()
    expect(failing.calls.releaseLease).toBe(1)
  })

  it('falha ao liberar o lease nao derruba uma rodada concluida', async () => {
    const { raws, finances } = makeHubItems(1)
    const store = makeMemoryStore()
    store.releaseLease.mockRejectedValue(new Error('x'))
    expect((await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })).outcome).toBe('gravado')
  })

  it('falha no end() do leitor nao transforma rodada concluida em falha', async () => {
    const { raws, finances } = makeHubItems(1)
    const reader = makeFakeReader({ raws, finances })
    reader.end.mockRejectedValue(new Error('socket host-secreto.invalid'))
    const store = makeMemoryStore()
    const result = await runFupHubSync({ reader, store })
    expect(result.outcome).toBe('gravado')
    expect(store.calls.releaseLease).toBe(1)
  })
})

describe('runFupHubSync - forceDrop (so a guarda de queda)', () => {
  async function seeded(count = 10) {
    const { raws, finances } = makeHubItems(count)
    const store = makeMemoryStore()
    await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    return { raws, finances, store }
  }

  it('forceDrop grava mesmo com queda de mais de 20% e inativa os que sumiram', async () => {
    const { raws, finances, store } = await seeded(10)
    const dropped = makeFakeReader({ raws: raws.slice(0, 5), finances: finances.slice(0, 5), sync: { dados_carga_gateway_fim: AS_OF_2 } })
    const result = await runFupHubSync({ reader: dropped, store, forceDrop: true })
    expect(result.outcome).toBe('gravado')
    expect(result.counts.inactivated).toBe(5)
    expect(store.data.meta).toMatchObject({ activeCount: 5, lastGoodAsOf: AS_OF_2 })
  })

  it('sem forceDrop a mesma queda continua abortando', async () => {
    const { raws, finances, store } = await seeded(10)
    const dropped = makeFakeReader({ raws: raws.slice(0, 5), finances: finances.slice(0, 5), sync: { dados_carga_gateway_fim: AS_OF_2 } })
    expect((await runFupHubSync({ reader: dropped, store, forceDrop: false })).outcome).toBe('abortado:queda_itens')
  })

  it('forceDrop NAO ignora lista vazia, item repetido nem financeiro vazio/repetido', async () => {
    const { raws, finances, store } = await seeded(5)
    const next = { dados_carga_gateway_fim: AS_OF_2 }
    const cases = [
      ['abortado:lista_vazia', makeFakeReader({ raws: [], finances: [], sync: next })],
      ['abortado:item_repetido', makeFakeReader({ raws: [...raws, { ...raws[0] }], finances, sync: next })],
      ['abortado:financeiro_vazio', makeFakeReader({ raws, finances: [], sync: next })],
      ['abortado:financeiro_repetido', makeFakeReader({ raws, finances: [...finances, { ...finances[0] }], sync: next })],
    ]
    for (const [outcome, reader] of cases) {
      expect((await runFupHubSync({ reader, store, forceDrop: true })).outcome).toBe(outcome)
    }
    expect(store.data.meta.lastGoodAsOf).toBe(AS_OF_1)
  })

  it('forceDrop nao implica force: carga igual continua sem_mudanca', async () => {
    const { raws, finances, store } = await seeded(3)
    const again = makeFakeReader({ raws, finances })
    expect((await runFupHubSync({ reader: again, store, forceDrop: true })).outcome).toBe('sem_mudanca')
  })
})

describe('runFupHubSync - detalhe seguro da falha de leitura (abortDetail)', () => {
  // Leitor REAL com cliente falso: a falha passa por sanitizeError antes de chegar ao sync.
  async function failingRound(driverError, store = makeMemoryStore()) {
    const reader = createFupHubReader({
      connect: async () => {
        throw driverError
      },
    })
    const result = await runFupHubSync({ reader, store })
    return { result, store }
  }

  it.each(['SELF_SIGNED_CERT_IN_CHAIN', '28P01', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'])(
    'falha de conexao com code %s expoe so o codigo e a etapa, no meta e no resultado',
    async (code) => {
      const host = 'host-secreto.invalid'
      const driverError = Object.assign(new Error('connect failed to ' + host + ' as usuario-secreto password=hunter2'), { code })
      const { result, store } = await failingRound(driverError)

      expect(result.outcome).toBe('abortado:conexao_falhou')
      expect(result.abortDetail).toEqual({ driverCode: code, stage: 'connect' })
      expect(store.data.meta.abortDetail).toEqual({ driverCode: code, stage: 'connect' })
      const serialized = JSON.stringify([store.data.meta, result])
      for (const secret of [host, 'usuario-secreto', 'hunter2']) expect(serialized).not.toContain(secret)
    }
  )

  it('falha de consulta expoe driverCode e etapa query', async () => {
    const { raws, finances } = makeHubItems(1)
    const reader = makeFakeReader({ raws, finances })
    reader.readOperational.mockRejectedValue(
      Object.assign(new Error('x'), { code: 'consulta_falhou', driverCode: '57014', stage: 'query' })
    )
    const store = makeMemoryStore()
    const result = await runFupHubSync({ reader, store })
    expect(result.outcome).toBe('abortado:consulta_falhou')
    expect(store.data.meta.abortDetail).toEqual({ driverCode: '57014', stage: 'query' })
  })

  it('driverCode e etapa fora do formato seguro sao descartados (nunca texto livre)', async () => {
    const { raws, finances } = makeHubItems(1)
    const reader = makeFakeReader({ raws, finances })
    reader.readOperational.mockRejectedValue(
      Object.assign(new Error('x'), { code: 'consulta_falhou', driverCode: 'host-secreto.invalid:6543', stage: 'host-secreto' })
    )
    const store = makeMemoryStore()
    const result = await runFupHubSync({ reader, store })
    expect(result.abortDetail).toBeNull()
    expect(store.data.meta.abortDetail).toBeNull()
    expect(JSON.stringify(store.data.meta)).not.toContain('host-secreto')
  })

  it('o detalhe some do meta na proxima rodada boa', async () => {
    const { result, store } = await failingRound(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))
    expect(result.outcome).toBe('abortado:conexao_falhou')
    expect(store.data.meta.abortDetail).not.toBeNull()
    const { raws, finances } = makeHubItems(2)
    await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    expect(store.data.meta.abortDetail).toBeNull()
  })
})

describe('runFupHubSync - meta coerente com o estado do Hub (R7)', () => {
  it('aborto depois de o Hub estar ok limpa o hubStatus erro antigo', async () => {
    const { raws, finances } = makeHubItems(3)
    const store = makeMemoryStore()
    await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    await runFupHubSync({
      reader: makeFakeReader({ raws: [], finances: [], sync: { ultima_rodada_status: 'erro', ultima_rodada_motivo: 'queda_20pct', dados_carga_gateway_fim: AS_OF_2 } }),
      store,
    })
    expect(store.data.meta).toMatchObject({ hubStatus: 'erro', hubReason: 'queda_20pct' })

    const result = await runFupHubSync({
      reader: makeFakeReader({ raws: [], finances: [], sync: { dados_carga_gateway_fim: '2099-01-17 08:57:03' } }),
      store,
    })
    expect(result.outcome).toBe('abortado:lista_vazia')
    expect(store.data.meta).toMatchObject({ hubStatus: 'ok', hubReason: '', outcome: 'abortado:lista_vazia', lastGoodAsOf: AS_OF_1 })
  })

  it('aborto por leitura (sync nao lido) nao inventa estado do Hub', async () => {
    const store = makeMemoryStore()
    store.data.meta = { hubStatus: 'erro', hubReason: 'queda_20pct' }
    const reader = makeFakeReader({ raws: [], finances: [] })
    reader.readSync.mockRejectedValue(Object.assign(new Error('x'), { code: 'conexao_falhou' }))
    await runFupHubSync({ reader, store })
    expect(store.data.meta).toMatchObject({ hubStatus: 'erro', hubReason: 'queda_20pct', outcome: 'abortado:conexao_falhou' })
  })

  it('hub_falhou sem asOf nao apaga o asOf anterior', async () => {
    const { raws, finances } = makeHubItems(2)
    const store = makeMemoryStore()
    await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    expect(store.data.meta.asOf).toBe(AS_OF_1)

    const failing = makeFakeReader({ raws: [], finances: [], sync: { ultima_rodada_status: 'erro', dados_carga_gateway_fim: null } })
    const result = await runFupHubSync({ reader: failing, store })
    expect(result.outcome).toBe('hub_falhou')
    expect(result.asOf).toBe('')
    expect(store.data.meta.asOf).toBe(AS_OF_1)
    expect(store.data.meta.hubStatus).toBe('erro')
  })
})

describe('runFupHubSync - intradiario (impressao digital e escrita incremental)', () => {
  async function seeded(count = 3) {
    const { raws, finances } = makeHubItems(count)
    const reader = makeFakeReader({ raws, finances })
    const store = makeMemoryStore()
    await runFupHubSync({ reader, store })
    return { raws, finances, reader, store }
  }

  const syncAt = (stamp, extra = {}) => ({ dados_sincronizados_em: stamp, ...extra })

  it('mudanca so no conteudo (asOf e contagem iguais) grava so o item alterado', async () => {
    const { raws, finances, store } = await seeded(3)
    const changedId = raws[1].item_ped_cp_id
    const changed = raws.map((raw, index) => (index === 1 ? { ...raw, etd_data: '2098-12-05' } : raw))

    const result = await runFupHubSync({
      reader: makeFakeReader({ raws: changed, finances, sync: syncAt(HUB_AT_2) }),
      store,
    })

    expect(result.outcome).toBe('gravado')
    expect(result.counts).toMatchObject({ read: 3, written: 1, financeWritten: 0, reactivated: 0, inactivated: 0 })
    const lastWrite = store.writeItems.mock.calls.at(-1)[0]
    expect(lastWrite.map((entry) => entry.id)).toEqual([changedId])
    expect(store.calls.writeFinance).toBe(1)
    expect(store.data.items.get(changedId)).toMatchObject({ asOf: HUB_AT_2, lastSeenAsOf: HUB_AT_2, firstSeenAsOf: HUB_AT_1 })
    expect(store.data.items.get(changedId).row.etd).toBe('2098-12-05')
    // Os inalterados ficam como estavam (ativos, sem regravar) e o meta avanca.
    expect(store.data.items.get(raws[0].item_ped_cp_id)).toMatchObject({ active: true, lastSeenAsOf: HUB_AT_1 })
    expect(store.data.meta).toMatchObject({ lastGoodHubSyncedAt: HUB_AT_2, writtenCount: 1, financeWrittenCount: 0 })
  })

  it('rodada sem mudanca nao le itens nem o Firestore e so avanca o carimbo do dado', async () => {
    const { raws, finances, store } = await seeded(3)
    const fingerprintBefore = store.data.meta.lastGoodFingerprint
    const again = makeFakeReader({ raws, finances, sync: syncAt(HUB_AT_2) })

    const result = await runFupHubSync({ reader: again, store, trigger: 'agenda' })

    expect(result).toMatchObject({ outcome: 'sem_mudanca', asOf: AS_OF_1, dataAsOf: HUB_AT_2 })
    expect(again.readFingerprint).toHaveBeenCalledTimes(1)
    expect(again.readOperational).not.toHaveBeenCalled()
    expect(again.readFinance).not.toHaveBeenCalled()
    expect(store.readItemStates).toHaveBeenCalledTimes(1)
    expect(store.readFinanceStates).toHaveBeenCalledTimes(1)
    expect(store.calls.writeItems).toBe(1)
    expect(store.calls.writeFinance).toBe(1)
    expect(store.data.meta).toMatchObject({
      outcome: 'sem_mudanca',
      hubSyncedAt: HUB_AT_2,
      lastGoodHubSyncedAt: HUB_AT_2,
      lastGoodFingerprint: fingerprintBefore,
      lastGoodAsOf: AS_OF_1,
    })
    expect(store.data.meta.runningUntil).toBeNull()
  })

  it('mudanca so no financeiro regrava so o financeiro daquele id', async () => {
    const { raws, finances, store } = await seeded(3)
    const changedId = finances[2].item_ped_cp_id
    const changed = finances.map((fin, index) => (index === 2 ? { ...fin, total: '2000.5000' } : fin))

    const result = await runFupHubSync({
      reader: makeFakeReader({ raws, finances: changed, sync: syncAt(HUB_AT_2) }),
      store,
    })

    expect(result.outcome).toBe('gravado')
    expect(result.counts).toMatchObject({ written: 0, financeWritten: 1 })
    expect(store.calls.writeItems).toBe(1)
    expect(store.writeFinance.mock.calls.at(-1)[0].map((entry) => entry.id)).toEqual([changedId])
    expect(store.data.finance.get(changedId)).toMatchObject({ total: 2000.5, asOf: HUB_AT_2, active: true })
    expect(store.data.finance.get(finances[0].item_ped_cp_id).asOf).toBe(HUB_AT_1)
  })

  it('inativacao: item some -> inativo, rowHash limpo nos dois docs, inalterados nao sao regravados', async () => {
    const { raws, finances, store } = await seeded(5)
    const goneId = raws[4].item_ped_cp_id
    expect(store.data.items.get(goneId).rowHash).toMatch(/^v1:/)
    expect(store.data.finance.get(goneId).rowHash).toMatch(/^v1:/)

    const result = await runFupHubSync({
      reader: makeFakeReader({ raws: raws.slice(0, 4), finances: finances.slice(0, 4), sync: syncAt(HUB_AT_2) }),
      store,
    })

    expect(result.counts).toMatchObject({ written: 0, financeWritten: 0, inactivated: 1 })
    expect(store.data.items.get(goneId)).toMatchObject({ active: false, missingSinceAsOf: HUB_AT_2, rowHash: null })
    expect(store.data.finance.get(goneId)).toMatchObject({ active: false, rowHash: null })
    for (const raw of raws.slice(0, 4)) {
      expect(store.data.items.get(raw.item_ped_cp_id)).toMatchObject({ active: true, lastSeenAsOf: HUB_AT_1 })
    }
    expect(store.calls.writeItems).toBe(1)
    expect(store.calls.writeFinance).toBe(1)
  })

  it('reativacao com o MESMO conteudo volta item e financeiro a active:true', async () => {
    const { raws, finances, store } = await seeded(5)
    const goneId = raws[4].item_ped_cp_id
    await runFupHubSync({
      reader: makeFakeReader({ raws: raws.slice(0, 4), finances: finances.slice(0, 4), sync: syncAt(HUB_AT_2) }),
      store,
    })

    const result = await runFupHubSync({ reader: makeFakeReader({ raws, finances, sync: syncAt(HUB_AT_3) }), store })

    expect(result.outcome).toBe('gravado')
    expect(result.counts).toMatchObject({ written: 1, financeWritten: 1, reactivated: 1, inactivated: 0 })
    expect(store.data.items.get(goneId)).toMatchObject({
      active: true,
      missingSinceAsOf: null,
      firstSeenAsOf: HUB_AT_1,
      lastSeenAsOf: HUB_AT_3,
    })
    expect(store.data.items.get(goneId).rowHash).toMatch(/^v1:/)
    expect(store.data.finance.get(goneId)).toMatchObject({ active: true, asOf: HUB_AT_3 })
    expect(store.data.meta).toMatchObject({ reactivatedCount: 1, activeCount: 5 })
  })

  it('force com impressao digital igual le tudo e regrava todos', async () => {
    const { raws, finances, store } = await seeded(3)
    const again = makeFakeReader({ raws, finances, sync: syncAt(HUB_AT_2) })

    const result = await runFupHubSync({ reader: again, store, force: true, trigger: 'manual' })

    expect(result.outcome).toBe('gravado')
    expect(result.counts).toMatchObject({ read: 3, written: 3, financeWritten: 3, reactivated: 0 })
    expect(again.readOperational).toHaveBeenCalledTimes(1)
    expect(store.readItemStates).toHaveBeenCalledTimes(2)
    expect(store.data.items.get(raws[0].item_ped_cp_id)).toMatchObject({ asOf: HUB_AT_2, lastSeenAsOf: HUB_AT_2, firstSeenAsOf: HUB_AT_1 })
  })

  it('hub_falhou grava o hubSyncedAt cru mas nao avanca lastGoodHubSyncedAt nem lastGoodFingerprint', async () => {
    const { raws, finances, store } = await seeded(3)
    const fingerprintBefore = store.data.meta.lastGoodFingerprint
    const failing = makeFakeReader({
      raws,
      finances,
      sync: syncAt(HUB_AT_3, { ultima_rodada_status: 'erro', ultima_rodada_motivo: 'queda_20pct' }),
    })

    const result = await runFupHubSync({ reader: failing, store })

    expect(result).toMatchObject({ outcome: 'hub_falhou', dataAsOf: HUB_AT_3 })
    expect(failing.readFingerprint).not.toHaveBeenCalled()
    expect(store.data.meta).toMatchObject({
      outcome: 'hub_falhou',
      hubSyncedAt: HUB_AT_3,
      lastGoodHubSyncedAt: HUB_AT_1,
      lastGoodFingerprint: fingerprintBefore,
    })
  })

  it('falha do readFingerprint aborta com o codigo do erro, sem tocar itens nem avancar a impressao', async () => {
    const { raws, finances, store } = await seeded(3)
    const itemsBefore = JSON.stringify([...store.data.items.entries()])
    const fingerprintBefore = store.data.meta.lastGoodFingerprint
    const reader = makeFakeReader({ raws, finances, sync: syncAt(HUB_AT_2) })
    reader.readFingerprint.mockRejectedValue(
      Object.assign(new Error('relation host-secreto.invalid'), { code: 'consulta_falhou', driverCode: '57014', stage: 'query' })
    )

    const result = await runFupHubSync({ reader, store })

    expect(result.outcome).toBe('abortado:consulta_falhou')
    expect(result.abortDetail).toEqual({ driverCode: '57014', stage: 'query' })
    expect(reader.readOperational).not.toHaveBeenCalled()
    expect(reader.end).toHaveBeenCalledTimes(1)
    expect(JSON.stringify([...store.data.items.entries()])).toBe(itemsBefore)
    expect(store.data.meta).toMatchObject({ outcome: 'abortado:consulta_falhou', lastGoodFingerprint: fingerprintBefore, lastGoodHubSyncedAt: HUB_AT_1 })
    expect(JSON.stringify(store.data.meta)).not.toContain('host-secreto')
  })

  it('impressao digital desconhecida ("") conta como mudou: le tudo, grava so o que difere e nunca vira sem_mudanca', async () => {
    const { raws, finances, store } = await seeded(3)
    for (const stamp of [HUB_AT_2, HUB_AT_3]) {
      const reader = makeFakeReader({ raws, finances, sync: syncAt(stamp), fingerprint: '' })
      const result = await runFupHubSync({ reader, store })
      expect(result.outcome).toBe('gravado')
      expect(result.counts).toMatchObject({ read: 3, written: 0, financeWritten: 0 })
      expect(reader.readOperational).toHaveBeenCalledTimes(1)
      expect(store.data.meta).toMatchObject({ lastGoodFingerprint: '', lastGoodHubSyncedAt: stamp })
    }
  })

  it('rodada pulada: o Hub passa por B e C sem o Portal ler e o Portal grava o estado de C', async () => {
    const { raws, finances, reader, store } = await seeded(3)
    const fingerprintA = store.data.meta.lastGoodFingerprint

    reader.state.raws = raws.map((raw, index) => (index === 0 ? { ...raw, etd_data: '2098-12-10' } : raw))
    reader.state.raws = reader.state.raws.map((raw, index) => (index === 1 ? { ...raw, eta_data: '2099-02-02' } : raw))
    reader.state.sync = syncAt(HUB_AT_3)

    const result = await runFupHubSync({ reader, store })

    expect(result.outcome).toBe('gravado')
    expect(result.counts).toMatchObject({ written: 2, financeWritten: 0 })
    expect(store.data.items.get(raws[0].item_ped_cp_id).row.etd).toBe('2098-12-10')
    expect(store.data.items.get(raws[1].item_ped_cp_id).row.eta).toBe('2099-02-02')
    expect(store.data.meta.lastGoodFingerprint).not.toBe(fingerprintA)
    expect(store.data.meta.lastGoodHubSyncedAt).toBe(HUB_AT_3)
    expect(finances).toHaveLength(3)
  })

  it('aborto (queda_itens) nao avanca lastGoodFingerprint: a rodada seguinte com a mesma impressao rele', async () => {
    const { raws, finances, store } = await seeded(10)
    const fingerprintBefore = store.data.meta.lastGoodFingerprint
    const reader = makeFakeReader({ raws: raws.slice(0, 7), finances: finances.slice(0, 7), sync: syncAt(HUB_AT_2) })

    expect((await runFupHubSync({ reader, store })).outcome).toBe('abortado:queda_itens')
    expect(store.data.meta.lastGoodFingerprint).toBe(fingerprintBefore)

    const again = makeFakeReader({ raws: raws.slice(0, 7), finances: finances.slice(0, 7), sync: syncAt(HUB_AT_3) })
    expect((await runFupHubSync({ reader: again, store })).outcome).toBe('abortado:queda_itens')
    expect(again.readOperational).toHaveBeenCalledTimes(1)
    expect(store.data.meta.lastGoodHubSyncedAt).toBe(HUB_AT_1)
  })

  it('o Hub muda entre a impressao digital e a leitura completa: a proxima rodada rele (falso-positivo, nunca falso-negativo)', async () => {
    const { raws, finances } = makeHubItems(2)
    const store = makeMemoryStore()
    const reader = makeFakeReader({ raws, finances })
    const fingerprintA = fingerprintOf(raws, finances)
    reader.readFingerprint.mockImplementationOnce(async () => {
      // O Hub muda logo depois de a impressao ser calculada e antes da leitura completa.
      reader.state.raws = raws.map((raw, index) => (index === 0 ? { ...raw, etd_data: '2098-12-24' } : raw))
      return fingerprintA
    })

    expect((await runFupHubSync({ reader, store })).outcome).toBe('gravado')
    expect(store.data.items.get(raws[0].item_ped_cp_id).row.etd).toBe('2098-12-24')
    expect(store.data.meta.lastGoodFingerprint).toBe(fingerprintA)

    const next = await runFupHubSync({ reader, store })
    expect(next.outcome).toBe('gravado')
    expect(next.counts).toMatchObject({ read: 2, written: 0, financeWritten: 0 })
    expect(reader.readOperational).toHaveBeenCalledTimes(2)
    expect(store.data.meta.lastGoodFingerprint).not.toBe(fingerprintA)
  })

  it('docs sem rowHash (gravados antes desta versao) sao regravados uma vez', async () => {
    const { raws, finances } = makeHubItems(2)
    const store = makeMemoryStore()
    for (const raw of raws) {
      store.data.items.set(raw.item_ped_cp_id, { row: {}, active: true, asOf: AS_OF_1, firstSeenAsOf: AS_OF_1, lastSeenAsOf: AS_OF_1 })
    }
    for (const fin of finances) store.data.finance.set(fin.item_ped_cp_id, { active: true, asOf: AS_OF_1 })
    store.data.meta = { lastGoodAsOf: AS_OF_1, activeCount: 2 }

    const result = await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })

    expect(result.counts).toMatchObject({ written: 2, financeWritten: 2, reactivated: 0 })
    expect(store.data.items.get(raws[0].item_ped_cp_id).firstSeenAsOf).toBe(AS_OF_1)
    expect(store.data.items.get(raws[0].item_ped_cp_id).rowHash).toMatch(/^v1:/)
  })

  it('hubSyncedAt vazio: o carimbo do dado cai para o asOf da carga', async () => {
    const { raws, finances } = makeHubItems(2)
    const store = makeMemoryStore()
    const result = await runFupHubSync({
      reader: makeFakeReader({ raws, finances, sync: { dados_sincronizados_em: null } }),
      store,
    })

    expect(result).toMatchObject({ outcome: 'gravado', dataAsOf: AS_OF_1 })
    expect(store.data.items.get(raws[0].item_ped_cp_id)).toMatchObject({ asOf: AS_OF_1, lastSeenAsOf: AS_OF_1 })
    expect(store.data.meta.lastGoodHubSyncedAt).toBe(AS_OF_1)
    expect(store.data.meta).not.toHaveProperty('hubSyncedAt')
  })

  it('log e meta so carregam contagens e carimbos: nenhum valor de item nem hash de item', async () => {
    const { raws, finances } = makeHubItems(2)
    const store = makeMemoryStore()
    const result = await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    const exposed = JSON.stringify([store.data.meta, result])
    expect(exposed).not.toContain(raws[0].nome_comercial)
    expect(exposed).not.toContain(raws[0].item_ped_cp_id)
    expect(exposed).not.toMatch(/v1:[0-9a-f]{64}/)
  })
})

describe('hashFupDoc', () => {
  it('e deterministico, independe da ordem das chaves e tem prefixo de versao', () => {
    const a = hashFupDoc({ b: 1, a: { y: [1, 2], x: 'z' } })
    const b = hashFupDoc({ a: { x: 'z', y: [1, 2] }, b: 1 })
    expect(a).toBe(b)
    expect(a).toMatch(/^v1:[0-9a-f]{64}$/)
    expect(hashFupDoc({ a: 1 })).not.toBe(hashFupDoc({ a: 2 }))
    expect(hashFupDoc({ a: '1' })).not.toBe(hashFupDoc({ a: 1 }))
  })
})

describe('janela da agenda do intradiario', () => {
  // Brasília = UTC-3 (sem horário de verão): offset explícito nas datas.
  const at = (hhmm, seconds = '00') => new Date(`2099-01-15T${hhmm}:${seconds}-03:00`)

  it('07:00 e 18:10 estao dentro; 06:59, 18:11 e 18:15 estao fora', () => {
    expect(isWithinFupHubWindow(at('07:00'))).toBe(true)
    expect(isWithinFupHubWindow(at('12:35'))).toBe(true)
    expect(isWithinFupHubWindow(at('18:10'))).toBe(true)
    expect(isWithinFupHubWindow(at('18:10', '59'))).toBe(true)
    expect(isWithinFupHubWindow(at('06:59', '59'))).toBe(false)
    expect(isWithinFupHubWindow(at('18:11'))).toBe(false)
    expect(isWithinFupHubWindow(at('18:15'))).toBe(false)
    expect(isWithinFupHubWindow(at('23:55'))).toBe(false)
    expect(isWithinFupHubWindow(at('00:00'))).toBe(false)
  })

  it('usa a hora de Brasilia, nao a do servidor (UTC)', () => {
    expect(isWithinFupHubWindow(new Date('2099-01-15T10:00:00Z'))).toBe(true)
    expect(isWithinFupHubWindow(new Date('2099-01-15T21:11:00Z'))).toBe(false)
    expect(isWithinFupHubWindow(new Date('invalido'))).toBe(false)
  })

  it('o cron cobre 07-18h a cada minuto em dias uteis e a janela continua cortando em 18:10', () => {
    expect(FUP_HUB_SCHEDULE).toBe('* 7-18 * * 1-5')
    expect(FUP_HUB_WINDOW_END_MINUTES).toBe(18 * 60 + 10)
    expect(isWithinFupHubWindow(at('18:10', '59'))).toBe(true)
    expect(isWithinFupHubWindow(at('18:11'))).toBe(false)
  })
})

// ---------- cadencia de 1 min: consulta leve antes do lease ----------

describe('shouldRunFullRound - consulta leve antes do lease', () => {
  const syncAt = (stamp, extra = {}) => ({ dados_carga_gateway_fim: AS_OF_1, dados_sincronizados_em: stamp, ...extra })
  const okMeta = (hubSyncedAt, extra = {}) => ({
    hubStatus: 'ok',
    hubSyncedAt,
    outcome: 'gravado',
    lastGoodHubSyncedAt: hubSyncedAt,
    ...extra,
  })
  // Nada de escrita nem de leitura pesada: tudo menos `readSync` (e `readMeta` so' no cold start).
  const expectNoHeavyWork = (reader, store) => {
    expect(store.acquireLease).not.toHaveBeenCalled()
    expect(store.releaseLease).not.toHaveBeenCalled()
    expect(store.writeMeta).not.toHaveBeenCalled()
    expect(store.writeItems).not.toHaveBeenCalled()
    expect(store.writeFinance).not.toHaveBeenCalled()
    expect(store.inactivate).not.toHaveBeenCalled()
    expect(store.readItemStates).not.toHaveBeenCalled()
    expect(store.readFinanceStates).not.toHaveBeenCalled()
    expect(reader.readFingerprint).not.toHaveBeenCalled()
    expect(reader.readOperational).not.toHaveBeenCalled()
    expect(reader.readFinance).not.toHaveBeenCalled()
  }

  it('hubSyncedAt igual ao do cache: sem_novidade, sem lease, sem impressao, sem escrita e sem ler o Firestore', async () => {
    const reader = makeFakeReader({ raws: [], finances: [], sync: syncAt(HUB_AT_1) })
    const store = makeMemoryStore()
    const cache = { hubSyncedAt: HUB_AT_1, metaLoaded: true }

    const decision = await shouldRunFullRound({ reader, store, cache })

    expect(decision).toEqual({ run: false, outcome: 'sem_novidade', hubSyncedAt: HUB_AT_1 })
    expect(reader.readSync).toHaveBeenCalledTimes(1)
    expect(store.readMeta).not.toHaveBeenCalled()
    expectNoHeavyWork(reader, store)
    expect(cache).toEqual({ hubSyncedAt: HUB_AT_1, metaLoaded: true })
    expect(store.data.meta).toBeNull()
  })

  it('cold start: le o meta exatamente 1 vez, preenche o cache e as proximas consultas nao tocam no Firestore', async () => {
    const reader = makeFakeReader({ raws: [], finances: [], sync: syncAt(HUB_AT_1) })
    const store = makeMemoryStore()
    store.data.meta = okMeta(HUB_AT_1)
    const cache = createFupHubRoundCache()

    for (let tick = 0; tick < 3; tick += 1) {
      const decision = await shouldRunFullRound({ reader, store, cache })
      expect(decision).toMatchObject({ run: false, outcome: 'sem_novidade' })
    }

    expect(store.readMeta).toHaveBeenCalledTimes(1)
    expect(reader.readSync).toHaveBeenCalledTimes(3)
    expect(cache.hubSyncedAt).toBe(HUB_AT_1)
    expectNoHeavyWork(reader, store)
  })

  it('cold start com meta diferente (ou ausente): roda a rodada completa e o meta nao e lido de novo na instancia', async () => {
    const reader = makeFakeReader({ raws: [], finances: [], sync: syncAt(HUB_AT_2) })
    const store = makeMemoryStore()
    store.data.meta = okMeta(HUB_AT_1)
    const cache = createFupHubRoundCache()

    expect(await shouldRunFullRound({ reader, store, cache })).toMatchObject({ run: true, hubSyncedAt: HUB_AT_2 })
    expect(await shouldRunFullRound({ reader, store, cache })).toMatchObject({ run: true, hubSyncedAt: HUB_AT_2 })
    expect(store.readMeta).toHaveBeenCalledTimes(1)

    const emptyStore = makeMemoryStore()
    const emptyCache = createFupHubRoundCache()
    expect(await shouldRunFullRound({ reader, store: emptyStore, cache: emptyCache })).toMatchObject({ run: true })
    expect(emptyStore.acquireLease).not.toHaveBeenCalled()
  })

  it('meta com hubStatus diferente de ok: roda completa mesmo com o mesmo hubSyncedAt (precisa regravar o meta)', async () => {
    const reader = makeFakeReader({ raws: [], finances: [], sync: syncAt(HUB_AT_1) })
    const store = makeMemoryStore()
    store.data.meta = okMeta(HUB_AT_1, { hubStatus: 'erro', outcome: 'hub_falhou' })
    const cache = createFupHubRoundCache()

    const decision = await shouldRunFullRound({ reader, store, cache })

    expect(decision).toMatchObject({ run: true, hubSyncedAt: HUB_AT_1 })
    expect(cache.hubSyncedAt).toBe('')
  })

  it('meta de um aborto (hubStatus ok, mas dado nao gravado) nao conta como processado', async () => {
    const reader = makeFakeReader({ raws: [], finances: [], sync: syncAt(HUB_AT_1) })
    const store = makeMemoryStore()
    store.data.meta = okMeta(HUB_AT_1, { outcome: 'abortado:queda_itens' })
    const cache = createFupHubRoundCache()

    expect(await shouldRunFullRound({ reader, store, cache })).toMatchObject({ run: true })
    expect(cache.hubSyncedAt).toBe('')
  })

  it('sem_mudanca no meta (ultima rodada completa terminou bem) vale como processado', async () => {
    const reader = makeFakeReader({ raws: [], finances: [], sync: syncAt(HUB_AT_1) })
    const store = makeMemoryStore()
    store.data.meta = okMeta(HUB_AT_1, { outcome: 'sem_mudanca' })

    expect(await shouldRunFullRound({ reader, store, cache: createFupHubRoundCache() })).toMatchObject({
      run: false,
      outcome: 'sem_novidade',
    })
  })

  it('Hub com rodada ruim agora (ultima_rodada_status != ok): roda completa para gravar o hub_falhou, sem ler o meta', async () => {
    const reader = makeFakeReader({
      raws: [],
      finances: [],
      sync: syncAt(HUB_AT_1, { ultima_rodada_status: 'erro', ultima_rodada_motivo: 'queda_20pct' }),
    })
    const store = makeMemoryStore()
    const cache = { hubSyncedAt: HUB_AT_1, metaLoaded: true }

    const decision = await shouldRunFullRound({ reader, store, cache })

    expect(decision).toEqual({ run: true, reason: 'hub_nao_ok', hubSyncedAt: '' })
    expect(store.readMeta).not.toHaveBeenCalled()
  })

  it('hubSyncedAt diferente: fluxo completo, com resultado identico ao de uma rodada sem consulta leve', async () => {
    const { raws, finances } = makeHubItems(3)
    const sync = syncAt(HUB_AT_2)

    const direct = makeMemoryStore()
    const directResult = await runFupHubSync({ reader: makeFakeReader({ raws, finances, sync }), store: direct })

    const gated = makeMemoryStore()
    const gatedReader = makeFakeReader({ raws, finances, sync })
    const cache = { hubSyncedAt: HUB_AT_1, metaLoaded: true }
    const decision = await shouldRunFullRound({ reader: gatedReader, store: gated, cache })
    expect(decision).toMatchObject({ run: true, reason: 'dado_novo', hubSyncedAt: HUB_AT_2 })
    expectNoHeavyWork(gatedReader, gated)
    const gatedResult = await runFupHubSync({ reader: gatedReader, store: gated })

    expect(gatedResult).toEqual(directResult)
    expect(gatedResult.outcome).toBe('gravado')
    expect(gated.data.meta).toEqual(direct.data.meta)
    expect([...gated.data.items.entries()]).toEqual([...direct.data.items.entries()])
    expect(gated.calls).toEqual(direct.calls)
  })

  it('o cache so avanca depois de gravado/sem_mudanca; aborto, em_andamento e hub_falhou nao avancam', () => {
    const decision = { run: true, reason: 'dado_novo', hubSyncedAt: HUB_AT_2 }
    const make = () => ({ hubSyncedAt: HUB_AT_1, metaLoaded: true })

    for (const outcome of [
      'abortado:queda_itens',
      'abortado:conexao_falhou',
      'abortado:lista_vazia',
      'em_andamento',
      'sem_novidade',
      undefined,
    ]) {
      const cache = make()
      expect(updateFupHubRoundCache(cache, decision, { outcome })).toBe(false)
      expect(cache.hubSyncedAt).toBe(HUB_AT_1)
    }
    for (const outcome of ['gravado', 'sem_mudanca']) {
      const cache = make()
      expect(updateFupHubRoundCache(cache, decision, { outcome })).toBe(true)
      expect(cache.hubSyncedAt).toBe(HUB_AT_2)
    }
    // Sem hubSyncedAt na decisao (consulta leve falhou): nada a avancar, mesmo com sucesso.
    const unchanged = make()
    expect(updateFupHubRoundCache(unchanged, { run: true, hubSyncedAt: '' }, { outcome: 'gravado' })).toBe(false)
    expect(unchanged.hubSyncedAt).toBe(HUB_AT_1)
    // hub_falhou zera: o meta agora diz que o Hub nao esta ok.
    const failed = make()
    updateFupHubRoundCache(failed, decision, { outcome: 'hub_falhou' })
    expect(failed.hubSyncedAt).toBe('')
  })

  it('rodada abortada (queda de itens) nao avanca o cache: a proxima consulta roda de novo', async () => {
    const { raws, finances } = makeHubItems(10)
    const store = makeMemoryStore()
    const cache = createFupHubRoundCache()
    const seedReader = makeFakeReader({ raws, finances, sync: syncAt(HUB_AT_1) })
    const first = await shouldRunFullRound({ reader: seedReader, store, cache })
    updateFupHubRoundCache(cache, first, await runFupHubSync({ reader: seedReader, store }))
    expect(cache.hubSyncedAt).toBe(HUB_AT_1)

    // Hub entrega 7 de 10 itens: queda > 20% -> aborta.
    const dropReader = makeFakeReader({ raws: raws.slice(0, 7), finances: finances.slice(0, 7), sync: syncAt(HUB_AT_2) })
    const second = await shouldRunFullRound({ reader: dropReader, store, cache })
    const aborted = await runFupHubSync({ reader: dropReader, store })
    expect(aborted.outcome).toBe('abortado:queda_itens')
    updateFupHubRoundCache(cache, second, aborted)
    expect(cache.hubSyncedAt).toBe(HUB_AT_1)

    const third = await shouldRunFullRound({ reader: dropReader, store, cache })
    expect(third).toMatchObject({ run: true, hubSyncedAt: HUB_AT_2 })
  })

  it('erro na consulta leve nao e engolido: volta com codigo seguro, nao le o meta e nao toca no cache', async () => {
    const reader = makeFakeReader({ raws: [], finances: [] })
    reader.readSync.mockRejectedValueOnce(
      Object.assign(new Error('falha em host-secreto.invalid password=hunter2'), {
        code: 'conexao_falhou',
        driverCode: 'ECONNREFUSED',
        stage: 'connect',
      })
    )
    const store = makeMemoryStore()
    const cache = { hubSyncedAt: HUB_AT_1, metaLoaded: true }

    const decision = await shouldRunFullRound({ reader, store, cache })

    expect(decision).toEqual({
      run: true,
      reason: 'consulta_leve_falhou',
      hubSyncedAt: '',
      errorCode: 'conexao_falhou',
      abortDetail: { driverCode: 'ECONNREFUSED', stage: 'connect' },
    })
    expect(JSON.stringify(decision)).not.toContain('host-secreto')
    expect(JSON.stringify(decision)).not.toContain('hunter2')
    expect(store.readMeta).not.toHaveBeenCalled()
    expect(cache).toEqual({ hubSyncedAt: HUB_AT_1, metaLoaded: true })
  })

  it('falha de leitura do meta no cold start cai no fluxo completo, com codigo curto', async () => {
    const reader = makeFakeReader({ raws: [], finances: [], sync: syncAt(HUB_AT_1) })
    const store = makeMemoryStore()
    store.readMeta.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'unavailable' }))

    const decision = await shouldRunFullRound({ reader, store, cache: createFupHubRoundCache() })

    expect(decision).toMatchObject({ run: true, reason: 'meta_falhou', errorCode: 'unavailable', hubSyncedAt: HUB_AT_1 })
    expect(store.acquireLease).not.toHaveBeenCalled()
  })

  it('conexao que falha na consulta leve nao e reaberta pela rodada completa (1 conexao por invocacao)', async () => {
    const connect = vi.fn(async () => {
      throw Object.assign(new Error('falha em host-secreto.invalid'), { code: 'ECONNREFUSED' })
    })
    const reader = createFupHubReader({ connect })
    const store = makeMemoryStore()

    const decision = await shouldRunFullRound({ reader, store, cache: createFupHubRoundCache() })
    expect(decision).toMatchObject({ run: true, reason: 'consulta_leve_falhou' })
    const result = await runFupHubSync({ reader, store })

    expect(result.outcome).toBe('abortado:conexao_falhou')
    expect(connect).toHaveBeenCalledTimes(1)
  })

  it('conexao aberta pela consulta leve e a mesma da rodada completa', async () => {
    const client = makeHappyClient()
    const connect = vi.fn(async () => client)
    const reader = createFupHubReader({ connect })
    const store = makeMemoryStore()

    const decision = await shouldRunFullRound({ reader, store, cache: createFupHubRoundCache() })
    expect(decision.run).toBe(true)
    const result = await runFupHubSync({ reader, store })

    expect(result.outcome).toBe('gravado')
    expect(connect).toHaveBeenCalledTimes(1)
    expect(client.end).toHaveBeenCalledTimes(1)
  })

  it('sequencia de minutos: so a rodada do dado novo mexe no Firestore', async () => {
    const { raws, finances } = makeHubItems(3)
    const store = makeMemoryStore()
    const cache = createFupHubRoundCache()
    const outcomes = []
    for (const stamp of [HUB_AT_1, HUB_AT_1, HUB_AT_1, HUB_AT_2, HUB_AT_2]) {
      const reader = makeFakeReader({ raws, finances, sync: syncAt(stamp) })
      const decision = await shouldRunFullRound({ reader, store, cache })
      if (!decision.run) {
        outcomes.push(decision.outcome)
        continue
      }
      const result = await runFupHubSync({ reader, store })
      updateFupHubRoundCache(cache, decision, result)
      outcomes.push(result.outcome)
    }

    // 1o: cold start sem meta -> gravado; 2o/3o: igual -> sem_novidade; 4o: dado novo, impressao igual -> sem_mudanca; 5o: igual.
    expect(outcomes).toEqual(['gravado', 'sem_novidade', 'sem_novidade', 'sem_mudanca', 'sem_novidade'])
    expect(store.calls.acquireLease).toBe(2)
    expect(store.calls.writeMeta).toBe(2)
    expect(store.readMeta).toHaveBeenCalledTimes(1 + 2)
  })
})

// ---------- leitor Postgres ----------

function makeFakeClient({ rowsByText = {}, fieldsByText = {}, queryError, onQuery } = {}) {
  const queries = []
  return {
    queries,
    query: vi.fn(async (arg) => {
      queries.push(arg)
      onQuery?.(arg)
      if (queryError) throw queryError
      const text = arg.text
      return { rows: rowsByText[text] ?? [], fields: (fieldsByText[text] ?? []).map((name) => ({ name })) }
    }),
    end: vi.fn(async () => undefined),
  }
}

function makeHappyClient() {
  const op = makeHubOperationalRaw()
  const fin = makeHubFinanceRaw()
  return makeFakeClient({
    rowsByText: {
      [buildSyncSelect()]: [makeHubSyncRaw()],
      [buildFingerprintSelect()]: [makeHubFingerprintRaw()],
      [buildOperationalSelect()]: [op],
      [buildFinanceSelect()]: [fin],
    },
    fieldsByText: {
      [buildSyncSelect()]: HUB_SYNC_FIELDS,
      [buildFingerprintSelect()]: HUB_FINGERPRINT_FIELDS,
      [buildOperationalSelect()]: HUB_OPERATIONAL_FIELDS,
      [buildFinanceSelect()]: HUB_FINANCE_FIELDS,
    },
  })
}

describe('createFupHubReader', () => {
  it('le as 3 views em serie numa unica conexao, com texto puro (sem nome, sem parametro, sem SET)', async () => {
    const client = makeHappyClient()
    const connect = vi.fn(async () => client)
    const reader = createFupHubReader({ connect })

    const sync = await reader.readSync()
    const operational = await reader.readOperational()
    const finance = await reader.readFinance()
    await reader.end()

    expect(connect).toHaveBeenCalledTimes(1)
    expect(sync.hubStatus).toBe('ok')
    expect(operational).toHaveLength(1)
    expect(operational[0]).not.toHaveProperty('status')
    expect(finance).toHaveLength(1)
    expect(finance[0].payment_term).toBe('30/60 DDL')
    expect(client.queries.map((q) => q.text)).toEqual([buildSyncSelect(), buildOperationalSelect(), buildFinanceSelect()])
    for (const query of client.queries) {
      expect(Object.keys(query)).toEqual(['text'])
      expect(query.text).not.toMatch(/\bSET\b|\*|\$\d/i)
    }
    expect(client.end).toHaveBeenCalledTimes(1)
  })

  it('confere as colunas devolvidas (assertExpectedColumns) nas 3 views', async () => {
    const without = (fields, name) => fields.filter((field) => field !== name)
    const scenarios = [
      ['readSync', buildSyncSelect(), without(HUB_SYNC_FIELDS, 'dados_carga_gateway_fim'), 'dados_carga_gateway_fim'],
      ['readOperational', buildOperationalSelect(), without(HUB_OPERATIONAL_FIELDS, 'etd_data'), 'etd_data'],
      ['readFinance', buildFinanceSelect(), without(HUB_FINANCE_FIELDS, 'preco_fob'), 'preco_fob'],
    ]
    for (const [method, text, fields, missing] of scenarios) {
      const client = makeFakeClient({ rowsByText: { [text]: [{}] }, fieldsByText: { [text]: fields } })
      const reader = createFupHubReader({ connect: async () => client })
      await expect(reader[method]()).rejects.toMatchObject({ code: 'colunas_divergentes', missing: [missing] })
    }
  })

  it('readFingerprint: 1 linha, texto puro, impressao no formato op:|fin:', async () => {
    const text = buildFingerprintSelect()
    const client = makeFakeClient({
      rowsByText: { [text]: [makeHubFingerprintRaw()] },
      fieldsByText: { [text]: HUB_FINGERPRINT_FIELDS },
    })
    const reader = createFupHubReader({ connect: async () => client })

    expect(await reader.readFingerprint()).toBe(`op:12:${'0'.repeat(32)}|fin:12:${'1'.repeat(32)}`)
    expect(client.queries).toEqual([{ text }])
    expect(text).not.toMatch(/\bSET\b|\$\d/i)
  })

  it('readFingerprint: formato invalido vira "" (desconhecida)', async () => {
    const text = buildFingerprintSelect()
    const client = makeFakeClient({
      rowsByText: { [text]: [makeHubFingerprintRaw({ op_hash: 'nao-e-md5' })] },
      fieldsByText: { [text]: HUB_FINGERPRINT_FIELDS },
    })
    expect(await createFupHubReader({ connect: async () => client }).readFingerprint()).toBe('')
  })

  it('readFingerprint com 0 ou 2 linhas e sync_invalido', async () => {
    for (const rows of [[], [makeHubFingerprintRaw(), makeHubFingerprintRaw()]]) {
      const text = buildFingerprintSelect()
      const client = makeFakeClient({ rowsByText: { [text]: rows }, fieldsByText: { [text]: HUB_FINGERPRINT_FIELDS } })
      await expect(createFupHubReader({ connect: async () => client }).readFingerprint()).rejects.toMatchObject({
        code: 'sync_invalido',
      })
    }
  })

  it('readFingerprint com coluna faltando e colunas_divergentes', async () => {
    const text = buildFingerprintSelect()
    const client = makeFakeClient({
      rowsByText: { [text]: [makeHubFingerprintRaw()] },
      fieldsByText: { [text]: HUB_FINGERPRINT_FIELDS.filter((name) => name !== 'fin_hash') },
    })
    await expect(createFupHubReader({ connect: async () => client }).readFingerprint()).rejects.toMatchObject({
      code: 'colunas_divergentes',
      missing: ['fin_hash'],
    })
    expect(FUP_HUB_FINGERPRINT_COLUMNS).toEqual(HUB_FINGERPRINT_FIELDS)
  })

  it('readFingerprint: erro do driver sai sanitizado, sem host nem mensagem', async () => {
    const client = makeFakeClient({
      queryError: Object.assign(new Error('timeout em host-secreto.invalid password=hunter2'), { code: '57014' }),
    })
    const error = await createFupHubReader({ connect: async () => client }).readFingerprint().catch((caught) => caught)
    expect(error.code).toBe('consulta_falhou')
    expect(error.driverCode).toBe('57014')
    expect(error.stage).toBe('query')
    expect(error.message).not.toContain('host-secreto')
    expect(error.message).not.toContain('hunter2')
  })

  it('vw_fup_sync com 0 ou 2 linhas e invalida', async () => {
    for (const rows of [[], [makeHubSyncRaw(), makeHubSyncRaw()]]) {
      const text = buildSyncSelect()
      const client = makeFakeClient({ rowsByText: { [text]: rows }, fieldsByText: { [text]: HUB_SYNC_FIELDS } })
      const reader = createFupHubReader({ connect: async () => client })
      await expect(reader.readSync()).rejects.toMatchObject({ code: 'sync_invalido' })
    }
  })

  it('erro de conexao sai sem host, endereco ou mensagem do driver', async () => {
    const driverError = Object.assign(new Error('getaddrinfo ENOTFOUND host-secreto.invalid 10.9.8.7'), { code: 'ENOTFOUND' })
    const reader = createFupHubReader({ connect: async () => { throw driverError } })
    const error = await reader.readSync().catch((caught) => caught)
    expect(error.code).toBe('conexao_falhou')
    expect(error.driverCode).toBe('ENOTFOUND')
    expect(error.message).toBe('conexao_falhou')
    expect(JSON.stringify(error)).not.toContain('host-secreto')
    expect(error.stack).not.toContain('host-secreto')
    await expect(reader.end()).resolves.toBeUndefined()
  })

  it('erro de consulta sai sem a mensagem do driver', async () => {
    const client = makeFakeClient({ queryError: Object.assign(new Error('relation "x" has password=hunter2'), { code: '42P01' }) })
    const reader = createFupHubReader({ connect: async () => client })
    const error = await reader.readOperational().catch((caught) => caught)
    expect(error.code).toBe('consulta_falhou')
    expect(error.driverCode).toBe('42P01')
    expect(error.message).not.toContain('hunter2')
    await reader.end()
    expect(client.end).toHaveBeenCalledTimes(1)
  })

  it('driverCode aceita os codigos longos de TLS do Node e recusa texto livre', async () => {
    for (const code of ['SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', '28P01', 'ECONNREFUSED']) {
      expect(FUP_HUB_DRIVER_CODE.test(code)).toBe(true)
      const reader = createFupHubReader({ connect: async () => { throw Object.assign(new Error('x'), { code }) } })
      expect((await reader.readSync().catch((caught) => caught)).driverCode).toBe(code)
    }
    for (const code of ['host-secreto.invalid', 'a b', 'x', '', 'A'.repeat(41)]) {
      expect(FUP_HUB_DRIVER_CODE.test(code)).toBe(false)
      const reader = createFupHubReader({ connect: async () => { throw Object.assign(new Error('x'), { code }) } })
      expect((await reader.readSync().catch((caught) => caught)).driverCode).toBeNull()
    }
  })

  it('end() que nao responde e abandonado no teto de tempo, sem erro e sem prender a rodada', async () => {
    expect(FUP_HUB_END_TIMEOUT_MS).toBe(5000)
    const client = makeHappyClient()
    client.end = vi.fn(() => new Promise(() => {}))
    const reader = createFupHubReader({ connect: async () => client, endTimeoutMs: 20 })
    await reader.readSync()
    const started = Date.now()
    await expect(reader.end()).resolves.toBeUndefined()
    expect(Date.now() - started).toBeLessThan(2000)
    expect(client.end).toHaveBeenCalledTimes(1)
  })

  it('end() que rejeita nao propaga o erro', async () => {
    const client = makeHappyClient()
    client.end = vi.fn(async () => {
      throw new Error('socket host-secreto.invalid')
    })
    const reader = createFupHubReader({ connect: async () => client })
    await reader.readSync()
    await expect(reader.end()).resolves.toBeUndefined()
  })

  it('% solto na credencial da conexao padrao vira conexao_invalida, sem ecoar a entrada', async () => {
    const reader = createFupHubReader({ connectionString: fakeConnectionString().replace('p%40ss', 'p%ss'), importPg: async () => ({}) })
    const error = await reader.readSync().catch((caught) => caught)
    expect(error.code).toBe('conexao_invalida')
    expect(error.message).toBe('conexao_invalida')
    expect(error.stage).toBe('connect')
  })

  it('end sem ter conectado e idempotente e nao abre conexao', async () => {
    const connect = vi.fn()
    const reader = createFupHubReader({ connect })
    await reader.end()
    await reader.end()
    expect(connect).not.toHaveBeenCalled()
  })

  it('conexao padrao: importa o pg sob demanda, TLS verificado com a CA do Supabase e campos soltos', async () => {
    const configs = []
    class FakeClient {
      constructor(config) {
        configs.push(config)
        this.handlers = {}
      }
      on(event, handler) {
        this.handlers[event] = handler
      }
      async connect() {}
      async query({ text }) {
        const fieldsByText = {
          [buildSyncSelect()]: HUB_SYNC_FIELDS,
        }
        return { rows: [makeHubSyncRaw()], fields: fieldsByText[text].map((name) => ({ name })) }
      }
      async end() {}
    }
    const importPg = vi.fn(async () => ({ default: { Client: FakeClient } }))
    // `sslmode=require` na URL nao pode rebaixar a verificacao: o pg nunca recebe `connectionString`.
    const reader = createFupHubReader({ connectionString: fakeConnectionString('?sslmode=require'), importPg })

    await reader.readSync()
    await reader.end()

    expect(importPg).toHaveBeenCalledTimes(1)
    expect(configs).toHaveLength(1)
    const [config] = configs
    expect(config.ssl.rejectUnauthorized).toBe(true)
    expect(config.ssl.ca).toContain('-----BEGIN CERTIFICATE-----')
    expect(config).not.toHaveProperty('connectionString')
    expect(config).not.toHaveProperty('sslmode')
    expect(config).toMatchObject({
      host: 'db.invalid',
      port: 6543,
      user: 'leitor_teste.abc123',
      password: 'p@ss/w0rd',
      database: 'postgres',
      connectionTimeoutMillis: 10000,
      query_timeout: 25000,
    })
    expect(config.query_timeout).toBeLessThan(30000)
  })

  it('pg ausente ou sem Client vira driver_indisponivel', async () => {
    const reader = createFupHubReader({ connectionString: fakeConnectionString(), importPg: async () => ({}) })
    await expect(reader.readSync()).rejects.toMatchObject({ code: 'driver_indisponivel' })
  })
})

describe('TLS e configuracao do cliente', () => {
  it('a CA versionada e um certificado publico de CA (sem chave privada)', () => {
    const pem = readFileSync(FUP_HUB_CA_FILE, 'utf8')
    expect(pem).toContain('-----BEGIN CERTIFICATE-----')
    expect(pem).not.toContain('PRIVATE KEY')
    const certificate = new X509Certificate(pem)
    expect(certificate.ca).toBe(true)
    expect(certificate.subject).toContain('Supabase')
    expect(loadSupabaseCa()).toBe(pem)
  })

  it('loadSupabaseCa recusa arquivo que nao e certificado ou tem chave privada', () => {
    expect(() => loadSupabaseCa(() => 'nada')).toThrow(/ca_invalida/)
    expect(() => loadSupabaseCa(() => '-----BEGIN CERTIFICATE-----\n-----BEGIN PRIVATE KEY-----')).toThrow(/ca_invalida/)
  })

  it('buildClientConfig exige verificacao do certificado e nunca a desliga', () => {
    const config = buildClientConfig(fakeConnectionString(), 'PEM-FALSO')
    expect(config.ssl).toEqual({ ca: 'PEM-FALSO', rejectUnauthorized: true })
    expect(FUP_HUB_TIMEOUTS.query_timeout).toBeLessThan(30000)
  })

  it('o codigo do cliente nao contem rejectUnauthorized falso', () => {
    const source = readFileSync(new URL('../../functions/src/erp/fupHubClient.js', import.meta.url), 'utf8')
    expect(source).not.toMatch(/rejectUnauthorized\s*:\s*false/)
    expect(source).toMatch(/rejectUnauthorized:\s*true/)
  })

  it('parseConnectionString decodifica credenciais e rejeita entrada invalida sem ecoa-la', () => {
    expect(parseConnectionString(fakeConnectionString())).toMatchObject({ user: 'leitor_teste.abc123', password: 'p@ss/w0rd', port: 6543 })
    const strayPercent = [fakeConnectionString().replace('p%40ss', 'p%ss'), fakeConnectionString().replace('leitor_teste', 'leit%or')]
    for (const bad of ['', 'nao e url', 'https://db.invalid/postgres', fakeConnectionString().replace('leitor_teste.abc123:', ':'), ...strayPercent]) {
      const error = (() => {
        try {
          parseConnectionString(bad)
          return null
        } catch (caught) {
          return caught
        }
      })()
      expect(error?.code).toBe('conexao_invalida')
      expect(error.message).toBe('conexao_invalida')
    }
  })
})

// ---------- adaptador Firestore (Admin SDK) com db falso ----------

function makeFakeDb(seed = {}) {
  const docs = new Map(Object.entries(seed))
  const batches = []
  const updates = []
  const db = {
    docs,
    batches,
    updates,
    collection(name) {
      return {
        doc: (id) => ({ path: `${name}/${id}`, id }),
        select: () => ({
          get: async () => ({
            docs: [...docs.entries()]
              .filter(([path]) => path.startsWith(`${name}/`))
              .map(([path, data]) => ({ id: path.slice(name.length + 1), data: () => data })),
          }),
        }),
      }
    },
    async runTransaction(work) {
      const writes = []
      const transaction = {
        get: async (ref) => ({ exists: docs.has(ref.path), data: () => docs.get(ref.path) }),
        set: (ref, data, options) => writes.push({ path: ref.path, data, options }),
        // `update` do Admin SDK: mescla no doc existente (o aplicador so' o usa em `processes/{id}`); registrado em `updates`.
        update: (ref, data) => {
          if (!docs.has(ref.path)) throw new Error('doc_inexistente')
          updates.push({ path: ref.path, data })
          writes.push({ path: ref.path, data, options: { merge: true } })
        },
      }
      const result = await work(transaction)
      for (const { path, data, options } of writes) {
        docs.set(path, options?.merge ? { ...(docs.get(path) ?? {}), ...data } : data)
      }
      return result
    },
    batch() {
      const operations = []
      batches.push(operations)
      return {
        // So' `set`: o adaptador nao pode apagar nada (nao existe `delete` neste batch falso).
        set(ref, data, options) {
          operations.push({ path: ref.path, data, options })
        },
        async commit() {
          for (const { path, data, options } of operations) {
            docs.set(path, options?.merge ? { ...(docs.get(path) ?? {}), ...data } : data)
          }
        },
      }
    },
  }
  // `readMeta` usa collection().doc().get(): ref falso com get.
  const originalCollection = db.collection
  db.collection = (name) => {
    const collection = originalCollection(name)
    const originalDoc = collection.doc
    collection.doc = (id) => ({
      ...originalDoc(id),
      get: async () => ({ exists: docs.has(`${name}/${id}`), data: () => docs.get(`${name}/${id}`) }),
      set: async (data, options) => {
        docs.set(`${name}/${id}`, options?.merge ? { ...(docs.get(`${name}/${id}`) ?? {}), ...data } : data)
      },
    })
    return collection
  }
  return db
}

describe('createFupHubStore (Admin SDK, db falso)', () => {
  it('readMeta devolve null sem doc e o doc quando existe', async () => {
    const db = makeFakeDb()
    const store = createFupHubStore({ db, serverTimestamp: () => 'TS' })
    expect(await store.readMeta()).toBeNull()
    await store.writeMeta({ outcome: 'gravado' }, { synced: true })
    expect(await store.readMeta()).toEqual({ outcome: 'gravado', checkedAt: 'TS', syncedAt: 'TS' })
  })

  it('writeMeta so carimba syncedAt na rodada que gravou, e faz merge', async () => {
    const db = makeFakeDb()
    const store = createFupHubStore({ db, serverTimestamp: () => 'TS' })
    await store.writeMeta({ outcome: 'gravado', lastGoodAsOf: AS_OF_1 }, { synced: true })
    await store.writeMeta({ outcome: 'sem_mudanca' })
    expect(db.docs.get('erpFupSync/latest')).toEqual({ outcome: 'sem_mudanca', lastGoodAsOf: AS_OF_1, checkedAt: 'TS', syncedAt: 'TS' })
    const second = makeFakeDb()
    const only = createFupHubStore({ db: second, serverTimestamp: () => 'TS' })
    await only.writeMeta({ outcome: 'abortado:lista_vazia' })
    expect(second.docs.get('erpFupSync/latest')).not.toHaveProperty('syncedAt')
  })

  it('grava em lotes de no maximo 400 escritas, cada colecao no seu caminho', async () => {
    expect(FUP_HUB_BATCH_SIZE).toBe(400)
    const db = makeFakeDb()
    const store = createFupHubStore({ db })
    const entries = Array.from({ length: 850 }, (_, index) => ({ id: String(990000 + index), doc: { active: true } }))
    await store.writeItems(entries)
    expect(db.batches.map((batch) => batch.length)).toEqual([400, 400, 50])
    expect(db.docs.has('erpFupItems/990000')).toBe(true)
    expect(db.docs.size).toBe(850)

    const financeDb = makeFakeDb()
    await createFupHubStore({ db: financeDb }).writeFinance(entries.slice(0, 3))
    expect([...financeDb.docs.keys()]).toEqual(['erpFupFinance/990000', 'erpFupFinance/990001', 'erpFupFinance/990002'])
  })

  it('readItemStates devolve active, firstSeenAsOf e rowHash de ativos e inativos (sem rowHash vira null)', async () => {
    const db = makeFakeDb({
      'erpFupItems/990001': { active: true, firstSeenAsOf: AS_OF_1, rowHash: 'v1:aaa' },
      'erpFupItems/990002': { active: false, firstSeenAsOf: AS_OF_1 },
      'erpFupFinance/990001': { active: true, rowHash: 'v1:bbb' },
    })
    const states = await createFupHubStore({ db }).readItemStates()
    expect([...states.entries()]).toEqual([
      ['990001', { active: true, firstSeenAsOf: AS_OF_1, rowHash: 'v1:aaa' }],
      ['990002', { active: false, firstSeenAsOf: AS_OF_1, rowHash: null }],
    ])
  })

  it('readFinanceStates devolve active e rowHash so do financeiro', async () => {
    const db = makeFakeDb({
      'erpFupItems/990001': { active: true, firstSeenAsOf: AS_OF_1, rowHash: 'v1:aaa' },
      'erpFupFinance/990001': { active: true, rowHash: 'v1:bbb' },
      'erpFupFinance/990002': { active: false },
    })
    const states = await createFupHubStore({ db }).readFinanceStates()
    expect([...states.entries()]).toEqual([
      ['990001', { active: true, rowHash: 'v1:bbb' }],
      ['990002', { active: false, rowHash: null }],
    ])
  })

  it('acquireLease: livre adquire, vigente bloqueia sem alterar, expirado retoma; releaseLease limpa', async () => {
    const db = makeFakeDb()
    const clock = { now: 5000000 }
    const store = createFupHubStore({ db, serverTimestamp: () => 'TS', now: () => clock.now })
    await store.writeMeta({ outcome: 'gravado', lastGoodAsOf: AS_OF_1 }, { synced: true })

    expect(await store.acquireLease({ ttlMs: 150000 })).toBe(true)
    expect(db.docs.get('erpFupSync/latest')).toMatchObject({ runningUntil: 5150000, lastGoodAsOf: AS_OF_1 })

    clock.now += 149999
    expect(await store.acquireLease({ ttlMs: 150000 })).toBe(false)
    expect(db.docs.get('erpFupSync/latest').runningUntil).toBe(5150000)

    clock.now += 1
    expect(await store.acquireLease({ ttlMs: 150000 })).toBe(true)
    expect(db.docs.get('erpFupSync/latest').runningUntil).toBe(5300000)

    await store.releaseLease()
    expect(db.docs.get('erpFupSync/latest')).toMatchObject({ runningUntil: null, lastGoodAsOf: AS_OF_1 })
    expect(await store.acquireLease({ ttlMs: 150000 })).toBe(true)
  })

  it('acquireLease cria o meta quando ainda nao existe e ignora runningUntil invalido', async () => {
    const db = makeFakeDb({ 'erpFupSync/latest': { runningUntil: 'amanha' } })
    const store = createFupHubStore({ db, now: () => 10 })
    expect(await store.acquireLease({ ttlMs: 5 })).toBe(true)
    const empty = makeFakeDb()
    expect(await createFupHubStore({ db: empty, now: () => 10 }).acquireLease({ ttlMs: 5 })).toBe(true)
    expect(empty.docs.get('erpFupSync/latest')).toEqual({ runningUntil: 15 })
  })

  it('inactivate usa merge (preserva o dado) e nunca apaga', async () => {
    const db = makeFakeDb({
      'erpFupItems/990001': { row: { itemId: '990001' }, active: true },
      'erpFupFinance/990001': { total: 10, active: true },
    })
    await createFupHubStore({ db }).inactivate(['990001'], { asOf: AS_OF_2 })
    // `rowHash: null` nos dois docs: item que volta com o mesmo conteudo precisa ser regravado como ativo.
    expect(db.docs.get('erpFupItems/990001')).toEqual({
      row: { itemId: '990001' },
      active: false,
      missingSinceAsOf: AS_OF_2,
      rowHash: null,
    })
    expect(db.docs.get('erpFupFinance/990001')).toEqual({ total: 10, active: false, rowHash: null })
    for (const operation of db.batches.flat()) expect(operation.options).toEqual({ merge: true })
  })
})

// ---------- aviso "Atualizacoes" (fatia 3): gancho pos-gravacao (sombra testada via `integrationMode`; default 'aplicar') ----------

const LINK_DI = { di_num: '99/123456-0', di_emissao: '2099-01-22' }

// Store em memoria + os 2 metodos do gancho (vinculo e aplicador) como mocks.
function makeIntegrationStore(links = new Map()) {
  const store = makeMemoryStore()
  store.links = links
  store.readProcessLinks = vi.fn(async () => store.links)
  store.applyProcessUpdate = vi.fn(async () => ({ outcome: 'sombra', changes: 1, notApplied: 0 }))
  return store
}

// 2 itens com o MESMO embarque (navio, ETD, ETA, DI iguais) e 1 item solto.
function makeLinkedItems() {
  const shared = { ...LINK_DI, etd_data: '2098-12-04', eta_data: '2099-01-20' }
  const raws = [makeHubOperationalRaw(shared), makeHubOperationalRaw(shared), makeHubOperationalRaw()]
  const finances = raws.map((raw) => makeHubFinanceRaw({ item_ped_cp_id: raw.item_ped_cp_id, pedido: raw.pedido }))
  return { raws, finances, ids: raws.map((raw) => raw.item_ped_cp_id) }
}

describe('runFupHubSync - gancho do aviso Atualizacoes (modo aplicar em producao; sombra so por opcao)', () => {
  it('o modo e a fonte do gancho: sombra e dbcorp-hub', () => {
    expect(INTEGRATION_SOURCE_ID).toBe('dbcorp-hub')
  })

  // Virada feita por decisao do Lucas (2026-12-10): este e' o teste que trava o modo. Reverter para sombra = trocar a constante e
  // esta afirmacao.
  it('INTEGRATION_APPLY_MODE e aplicar: reverter para sombra e PR proprio', () => {
    expect(INTEGRATION_APPLY_MODE).toBe('aplicar')
  })

  it('sem a opcao `integrationMode` (agenda e botao manual), o aplicador recebe o modo de producao (a constante)', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0], ids[1]]]]))

    await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })

    expect(store.applyProcessUpdate).toHaveBeenCalledTimes(1)
    expect(store.applyProcessUpdate.mock.calls[0][0].mode).toBe(INTEGRATION_APPLY_MODE)
  })

  it('o reprocesso em sem_mudanca (hookPending) tambem usa o modo: aplicar por default, sombra por opcao', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    const reader = makeFakeReader({ raws, finances })
    await runFupHubSync({ reader, store })

    for (const [options, expected] of [[{}, 'aplicar'], [{ integrationMode: 'sombra' }, 'sombra']]) {
      store.data.meta = { ...store.data.meta, hookPending: true }
      store.applyProcessUpdate.mockClear()
      const result = await runFupHubSync({ reader, store, ...options })
      expect(result.outcome).toBe('sem_mudanca')
      expect(store.applyProcessUpdate).toHaveBeenCalledTimes(1)
      expect(store.applyProcessUpdate.mock.calls[0][0].mode).toBe(expected)
    }
  })

  it('gravado com vinculo: chama o aplicador por processo, em sombra, com `at` em Brasilia com segundos (YYYY-MM-DD HH:mm:ss)', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0], ids[1]]]]))

    const result = await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store, integrationMode: 'sombra' })

    expect(result.outcome).toBe('gravado')
    expect(store.readProcessLinks).toHaveBeenCalledTimes(1)
    expect(store.applyProcessUpdate).toHaveBeenCalledTimes(1)
    expect(store.applyProcessUpdate).toHaveBeenCalledWith({
      sourceId: 'dbcorp-hub',
      processId: 'proc-a',
      values: {
        etd: '2098-12-04',
        eta: '2099-01-20',
        vesselName: 'OMEGA STAR',
        voyage: 'V.123',
        duimpNumber: '99/123456-0',
        duimpRegisteredAt: '2099-01-22T00:00',
      },
      at: '2099-01-15 08:58:30',
      mode: 'sombra',
    })
    expect(result.counts).toMatchObject({ processesLinked: 1, processesUpdated: 1, processesConflicted: 0, processErrors: 0 })
    expect(store.data.meta).toMatchObject({
      outcome: 'gravado',
      processesLinked: 1,
      processesUpdated: 1,
      processesConflicted: 0,
      processErrors: 0,
      processErrorCode: null,
    })
  })

  it('a ordem e: marcador hookPending -> itens gravados -> gancho -> meta final', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    const order = (mock, index = 0) => mock.mock.invocationCallOrder[index]
    const metaCalls = store.writeMeta.mock.calls
    expect(metaCalls).toHaveLength(2)
    expect(metaCalls[0][0]).toEqual({ hookPending: true, hookPendingDataAsOf: HUB_AT_1 })
    expect(order(store.writeMeta, 0)).toBeLessThan(order(store.writeItems))
    expect(order(store.writeItems)).toBeLessThan(order(store.readProcessLinks))
    expect(order(store.applyProcessUpdate)).toBeLessThan(order(store.writeMeta, 1))
    expect(store.data.meta).toMatchObject({ hookPending: false, hookPendingDataAsOf: null, processErrors: 0 })
  })

  it('sem_mudanca NAO chama o aplicador nem le o vinculo', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    const reader = makeFakeReader({ raws, finances })
    await runFupHubSync({ reader, store })
    store.readProcessLinks.mockClear()
    store.applyProcessUpdate.mockClear()

    const result = await runFupHubSync({ reader, store })

    expect(result.outcome).toBe('sem_mudanca')
    expect(store.readProcessLinks).not.toHaveBeenCalled()
    expect(store.applyProcessUpdate).not.toHaveBeenCalled()
  })

  it('hub_falhou e abortos nao leem o vinculo', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    const failing = makeFakeReader({ raws, finances, sync: { ultima_rodada_status: 'erro' } })
    expect((await runFupHubSync({ reader: failing, store })).outcome).toBe('hub_falhou')
    const empty = makeFakeReader({ raws: [], finances: [] })
    expect((await runFupHubSync({ reader: empty, store })).outcome).toBe('abortado:lista_vazia')
    expect(store.readProcessLinks).not.toHaveBeenCalled()
    expect(store.applyProcessUpdate).not.toHaveBeenCalled()
  })

  it('gravado sem nenhum item gravado (so financeiro mudou) nao le o vinculo', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    const reader = makeFakeReader({ raws, finances })
    await runFupHubSync({ reader, store })
    store.readProcessLinks.mockClear()
    store.applyProcessUpdate.mockClear()
    reader.state.finances = finances.map((row) => ({ ...row, preco_fob: '9.9990000000' }))

    const result = await runFupHubSync({ reader, store })

    expect(result.outcome).toBe('gravado')
    expect(result.counts.written).toBe(0)
    expect(result.counts.financeWritten).toBe(3)
    expect(store.readProcessLinks).not.toHaveBeenCalled()
    expect(store.applyProcessUpdate).not.toHaveBeenCalled()
  })

  it('gravado sem processo vinculado aos itens alterados: nao chama o aplicador', async () => {
    const { raws, finances } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', ['990900']]]))
    const result = await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    expect(result.outcome).toBe('gravado')
    expect(store.readProcessLinks).toHaveBeenCalledTimes(1)
    expect(store.applyProcessUpdate).not.toHaveBeenCalled()
    expect(result.counts).toMatchObject({ processesLinked: 0, processesUpdated: 0, processesConflicted: 0, processErrors: 0 })
  })

  it('o item nao alterado do mesmo processo entra no conjunto (conflito de ETA entre itens)', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(
      new Map([
        ['proc-a', [ids[0], ids[1]]],
        ['proc-solto', [ids[2]]],
      ])
    )
    const reader = makeFakeReader({ raws, finances })
    await runFupHubSync({ reader, store })
    store.applyProcessUpdate.mockClear()

    // So' o 1o item muda de ETA: o 2o (inalterado) continua com a ETA antiga -> conflito no processo.
    reader.state.raws = [{ ...raws[0], eta_data: '2099-03-01' }, raws[1], raws[2]]
    const result = await runFupHubSync({ reader, store })

    expect(result.counts).toMatchObject({ written: 1, processesLinked: 1, processesConflicted: 1 })
    expect(store.applyProcessUpdate).toHaveBeenCalledTimes(1)
    const call = store.applyProcessUpdate.mock.calls[0][0]
    expect(call.processId).toBe('proc-a')
    // ETA em conflito NAO e' enviada; o resto do embarque segue.
    expect(call.values).not.toHaveProperty('eta')
    expect(call.values).toMatchObject({ etd: '2098-12-04', vesselName: 'OMEGA STAR' })
  })

  it('um processo vinculado a itens de 2 linhas do Hub: os dois itens mudam e o valor novo e enviado', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0], ids[1]]]]))
    const reader = makeFakeReader({ raws, finances })
    await runFupHubSync({ reader, store })
    store.applyProcessUpdate.mockClear()

    reader.state.raws = [{ ...raws[0], eta_data: '2099-03-01' }, { ...raws[1], eta_data: '2099-03-01' }, raws[2]]
    const result = await runFupHubSync({ reader, store })

    expect(result.counts).toMatchObject({ written: 2, processesLinked: 1, processesUpdated: 1, processesConflicted: 0 })
    expect(store.applyProcessUpdate).toHaveBeenCalledTimes(1)
    expect(store.applyProcessUpdate.mock.calls[0][0].values.eta).toBe('2099-03-01')
  })

  it('item inativo no Hub nao entra no conjunto do processo', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0], ids[1]]]]))
    const reader = makeFakeReader({ raws, finances })
    await runFupHubSync({ reader, store })
    store.applyProcessUpdate.mockClear()

    // O 2o item some da vw_fup (inativo; `forceDrop` ignora a guarda de queda) e o 1o muda a ETA: so' o 1o conta, sem conflito.
    reader.state.raws = [{ ...raws[0], eta_data: '2099-03-01' }, raws[2]]
    reader.state.finances = [finances[0], finances[2]]
    const result = await runFupHubSync({ reader, store, forceDrop: true })

    expect(result.counts).toMatchObject({ inactivated: 1, processesConflicted: 0, processErrors: 0 })
    expect(store.applyProcessUpdate.mock.calls[0][0].values.eta).toBe('2099-03-01')
  })

  it('erro do aplicador NAO muda o outcome, conta em processErrors e nao vaza id nem mensagem', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(
      new Map([
        ['proc-a', [ids[0]]],
        ['proc-b', [ids[2]]],
      ])
    )
    store.applyProcessUpdate.mockImplementation(async ({ processId }) => {
      if (processId === 'proc-a') throw new Error(`falha com item ${ids[0]} e valor 4321.99 de agente real`)
      return { outcome: 'sombra', changes: 1, notApplied: 0 }
    })

    const result = await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })

    expect(result.outcome).toBe('gravado')
    expect(result.abortDetail).toBeNull()
    expect(result.counts).toMatchObject({ processesLinked: 2, processesUpdated: 1, processErrors: 1 })
    expect(store.data.meta).toMatchObject({ outcome: 'gravado', processErrors: 1, processErrorCode: 'processo_falhou' })
    expect(store.data.items.size).toBe(3)
    const serialized = JSON.stringify(store.data.meta)
    expect(serialized).not.toContain(ids[0])
    expect(serialized).not.toContain('4321.99')
  })

  it('funcao pura de consolidacao que lanca NAO aborta a rodada: outcome gravado, processErrors conta, meta gravado', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    const reader = makeFakeReader({ raws, finances })
    resolveGuard.throwNext = true
    try {
      const result = await runFupHubSync({ reader, store })
      expect(result.outcome).toBe('gravado')
      expect(result.abortDetail).toBeNull()
      expect(result.counts).toMatchObject({ processErrors: 1, processesUpdated: 0 })
      expect(store.applyProcessUpdate).not.toHaveBeenCalled()
      expect(store.data.items.size).toBe(3)
      expect(store.data.meta).toMatchObject({ outcome: 'gravado', processErrors: 1 })
      expect(JSON.stringify(store.data.meta)).not.toContain('4321.99')
    } finally {
      resolveGuard.throwNext = false
    }
  })

  it('code do SDK e codigo literal do aplicador passam; mensagem livre nao', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    store.applyProcessUpdate.mockRejectedValue(Object.assign(new Error('x'), { code: 'permission-denied' }))
    const first = await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    expect(first.outcome).toBe('gravado')
    expect(store.data.meta.processErrorCode).toBe('permission-denied')

    const other = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    other.applyProcessUpdate.mockRejectedValue(new Error('data_invalida'))
    await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store: other })
    expect(other.data.meta.processErrorCode).toBe('data_invalida')
  })

  it('falha ao ler o vinculo NAO aborta: itens e meta gravados, processErrors 1', async () => {
    const { raws, finances } = makeLinkedItems()
    const store = makeIntegrationStore()
    store.readProcessLinks.mockRejectedValue(new Error('indisponivel com detalhe sensivel'))

    const result = await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })

    expect(result.outcome).toBe('gravado')
    expect(result.counts).toMatchObject({ written: 3, processesLinked: 0, processErrors: 1 })
    expect(store.data.items.size).toBe(3)
    expect(store.data.meta).toMatchObject({ outcome: 'gravado', processErrors: 1, processErrorCode: 'processo_falhou' })
    expect(store.applyProcessUpdate).not.toHaveBeenCalled()
  })

  it('store sem os metodos do gancho (store minimo) segue como antes', async () => {
    const { raws, finances } = makeLinkedItems()
    const store = makeMemoryStore()
    const result = await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    expect(result.outcome).toBe('gravado')
    expect(result.counts).toMatchObject({ processesLinked: 0, processesUpdated: 0, processesConflicted: 0, processErrors: 0 })
  })
})

describe('runFupHubSync + createFupHubStore - modo sombra com db falso', () => {
  const PROCESS = {
    name: 'Processo sintético',
    forwarderName: 'agente-exemplo',
    etd: '2098-12-01',
    eta: '2099-02-10',
    vesselName: 'OMEGA STAR',
    voyage: 'V.123',
    updatedById: 'uid-humano',
  }

  // Registra as colecoes tocadas (leitura ou escrita) para provar o que NAO foi lido.
  function trackCollections(db) {
    const touched = new Set()
    const original = db.collection
    db.collection = (name) => {
      touched.add(name)
      return original(name)
    }
    return touched
  }

  it('sombra grava so o log em integrationUpdates; o processo fica igual', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const hint = { shipment: { items: [{ itemId: ids[0] }, { itemId: Number(ids[1]) }, { itemId: '' }] } }
    const db = makeFakeDb({ 'erpProcessHints/proc-a': hint, 'processes/proc-a': { ...PROCESS } })
    const store = createFupHubStore({ db, serverTimestamp: () => 'TS' })

    const result = await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store, integrationMode: 'sombra' })

    expect(result.outcome).toBe('gravado')
    expect(result.counts).toMatchObject({ processesLinked: 1, processesUpdated: 1, processErrors: 0 })
    expect(db.updates).toEqual([])
    expect(db.docs.get('processes/proc-a')).toEqual(PROCESS)
    const log = db.docs.get('integrationUpdates/proc-a')
    expect(log).toMatchObject({ processId: 'proc-a', pending: true, lastAt: '2099-01-15 08:58:30', sources: ['dbcorp-hub'] })
    expect(typeof log.lastAt).toBe('string')
    expect(log.groups[0]).toMatchObject({ source: 'dbcorp-hub', mode: 'sombra' })
    expect(log.groups[0].rows.map((row) => row.field)).toEqual(['etd', 'eta', 'duimpNumber', 'duimpRegisteredAt'])
    expect(log.groups[0].rows.every((row) => row.status === 'sombra')).toBe(true)
    expect(db.docs.get('erpProcessHints/proc-a')).toEqual(hint)
    expect(db.docs.get('erpFupSync/latest')).toMatchObject({ processesLinked: 1, processesUpdated: 1, outcome: 'gravado' })
  })

  it('gravado sem processo vinculado nao le nem escreve em processes', async () => {
    const { raws, finances } = makeLinkedItems()
    const db = makeFakeDb({ 'erpProcessHints/proc-a': { shipment: { items: [{ itemId: '990900' }] } } })
    const touched = trackCollections(db)
    const store = createFupHubStore({ db, serverTimestamp: () => 'TS' })

    const result = await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })

    expect(result.outcome).toBe('gravado')
    expect(touched.has('erpProcessHints')).toBe(true)
    expect(touched.has('processes')).toBe(false)
    expect(touched.has('integrationUpdates')).toBe(false)
  })

  it('sem_mudanca nao toca o vinculo nem processes', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const db = makeFakeDb({
      'erpProcessHints/proc-a': { shipment: { items: [{ itemId: ids[0] }] } },
      'processes/proc-a': { ...PROCESS },
    })
    const store = createFupHubStore({ db, serverTimestamp: () => 'TS' })
    const reader = makeFakeReader({ raws, finances })
    await runFupHubSync({ reader, store, integrationMode: 'sombra' })
    const touched = trackCollections(db)

    const result = await runFupHubSync({ reader, store, integrationMode: 'sombra' })

    expect(result.outcome).toBe('sem_mudanca')
    expect(touched.has('erpProcessHints')).toBe(false)
    expect(touched.has('processes')).toBe(false)
  })

  it('readProcessLinks: so le, ignora hint sem itens e devolve ids em texto sem repetir', async () => {
    const db = makeFakeDb({
      'erpProcessHints/proc-a': { shipment: { items: [{ itemId: '990001' }, { itemId: 990002 }, { itemId: '990001' }, {}] } },
      'erpProcessHints/proc-b': { shipment: { items: [] } },
      'erpProcessHints/proc-c': { shipment: {} },
      'erpProcessHints/proc-d': {},
      'processes/proc-x': { name: 'nao e hint' },
    })
    const before = new Map(db.docs)
    const links = await createFupHubStore({ db }).readProcessLinks()
    expect([...links.entries()]).toEqual([['proc-a', ['990001', '990002']]])
    expect(db.docs).toEqual(before)
    expect(db.batches).toEqual([])
  })
})

// ---------- aviso "Atualizacoes" (fatia 3b): hookPending - o gancho nao se perde ----------

describe('runFupHubSync - hookPending (gancho pendente nao se perde)', () => {
  const dies = () => Object.assign(new Error('instancia morreu'), { code: 'morreu_no_meio' })

  it('a funcao morre entre os itens e o gancho: o marcador ficou no meta e a rodada seguinte reprocessa e limpa', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0], ids[1]]], ['proc-solto', [ids[2]]]]))
    const reader = makeFakeReader({ raws, finances })
    store.writeFinance.mockRejectedValueOnce(dies())

    await expect(runFupHubSync({ reader, store })).rejects.toThrow('instancia morreu')

    // Itens gravados, gancho nunca rodou, meta final nunca gravado - mas o marcador esta la.
    expect(store.data.items.size).toBe(3)
    expect(store.readProcessLinks).not.toHaveBeenCalled()
    expect(store.data.meta).toMatchObject({ hookPending: true, hookPendingDataAsOf: HUB_AT_1 })
    expect(store.data.meta.lastGoodFingerprint).toBeUndefined()

    // Rodada seguinte: rowHash igual -> nenhum item "alterado", e MESMO ASSIM reprocessa todos os vinculos.
    const result = await runFupHubSync({ reader, store })

    expect(result.outcome).toBe('gravado')
    expect(result.counts).toMatchObject({ written: 0, processesLinked: 2, processesUpdated: 2, processErrors: 0 })
    expect(store.applyProcessUpdate.mock.calls.map(([call]) => call.processId).sort()).toEqual(['proc-a', 'proc-solto'])
    expect(store.data.meta).toMatchObject({ hookPending: false, hookPendingDataAsOf: null, processErrors: 0, outcome: 'gravado' })

    // E a seguinte e' normal: sem marcador nao le o vinculo.
    store.readProcessLinks.mockClear()
    const third = await runFupHubSync({ reader, store })
    expect(third.outcome).toBe('sem_mudanca')
    expect(store.readProcessLinks).not.toHaveBeenCalled()
  })

  it('a funcao morre no meio dos lotes de itens: os itens do 1o lote nao voltam como alterados, mas o marcador cobre', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0], ids[1]]]]))
    const reader = makeFakeReader({ raws, finances })
    store.writeItems.mockImplementationOnce(async (entries) => {
      store.data.items.set(entries[0].id, entries[0].doc) // so' o 1o item entrou antes de morrer
      throw dies()
    })
    await expect(runFupHubSync({ reader, store })).rejects.toThrow('instancia morreu')
    expect(store.data.meta.hookPending).toBe(true)

    const result = await runFupHubSync({ reader, store })

    // O item ja gravado nao conta como alterado (rowHash igual), mas proc-a e' reprocessado por inteiro.
    expect(result.counts.written).toBe(2)
    expect(store.applyProcessUpdate.mock.calls.map(([call]) => call.processId)).toEqual(['proc-a'])
    expect(store.applyProcessUpdate.mock.calls[0][0].values).toMatchObject({ etd: '2098-12-04', eta: '2099-01-20' })
  })

  it('gancho com erro: meta fica hookPending true (com o dataAsOf da rodada) e a rodada seguinte sem mudanca reprocessa todos os vinculos', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0], ids[1]]], ['proc-solto', [ids[2]]]]))
    const reader = makeFakeReader({ raws, finances })
    store.applyProcessUpdate.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'unavailable' }))

    const first = await runFupHubSync({ reader, store })

    expect(first.outcome).toBe('gravado')
    expect(first.counts.processErrors).toBe(1)
    expect(store.data.meta).toMatchObject({ hookPending: true, hookPendingDataAsOf: HUB_AT_1, processErrors: 1, processErrorCode: 'unavailable' })
    store.applyProcessUpdate.mockClear()
    store.readProcessLinks.mockClear()
    store.writeItems.mockClear()
    reader.readOperational.mockClear()

    // Mesmo conteudo e mesma impressao digital: antes desta fatia o gancho era pulado aqui para sempre.
    const second = await runFupHubSync({ reader, store })

    expect(second.outcome).toBe('sem_mudanca')
    expect(second.counts).toMatchObject({ processesLinked: 2, processesUpdated: 2, processErrors: 0, written: 0 })
    expect(reader.readOperational).toHaveBeenCalledTimes(1) // conjunto atual do Hub, sem gravar itens
    expect(store.writeItems).not.toHaveBeenCalled()
    expect(store.applyProcessUpdate.mock.calls.map(([call]) => call.processId).sort()).toEqual(['proc-a', 'proc-solto'])
    expect(store.data.meta).toMatchObject({
      outcome: 'sem_mudanca',
      hookPending: false,
      hookPendingDataAsOf: null,
      processErrors: 0,
      processErrorCode: null,
      processesLinked: 2,
    })

    // Limpou: a proxima rodada sem mudanca NAO reprocessa e NAO escreve nada de gancho no meta.
    store.applyProcessUpdate.mockClear()
    store.readProcessLinks.mockClear()
    reader.readOperational.mockClear()
    const third = await runFupHubSync({ reader, store })
    expect(third.outcome).toBe('sem_mudanca')
    expect(store.readProcessLinks).not.toHaveBeenCalled()
    expect(store.applyProcessUpdate).not.toHaveBeenCalled()
    expect(reader.readOperational).not.toHaveBeenCalled()
  })

  it('erro que persiste: o marcador continua e guarda o dataAsOf da PRIMEIRA rodada pendente', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    const reader = makeFakeReader({ raws, finances })
    store.applyProcessUpdate.mockRejectedValue(new Error('data_invalida'))
    await runFupHubSync({ reader, store })
    expect(store.data.meta).toMatchObject({ hookPending: true, hookPendingDataAsOf: HUB_AT_1 })

    // Hub com carimbo novo e conteudo igual (impressao igual): reprocessa, falha de novo, marcador segue.
    reader.state.sync = { dados_sincronizados_em: '2099-01-15 09:03:10.0' }
    const again = await runFupHubSync({ reader, store })

    expect(again.outcome).toBe('sem_mudanca')
    expect(again.counts.processErrors).toBe(1)
    expect(store.data.meta).toMatchObject({ hookPending: true, hookPendingDataAsOf: HUB_AT_1, processErrors: 1, processErrorCode: 'data_invalida' })
    expect(store.data.meta.lastGoodHubSyncedAt).toBe(HUB_AT_2)
  })

  it('meta antigo so com processErrors > 0 (sem o marcador) tambem reprocessa', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    const reader = makeFakeReader({ raws, finances })
    await runFupHubSync({ reader, store })
    store.data.meta = { ...store.data.meta, processErrors: 3, hookPending: undefined }
    store.applyProcessUpdate.mockClear()

    const result = await runFupHubSync({ reader, store })

    expect(result.outcome).toBe('sem_mudanca')
    expect(store.applyProcessUpdate).toHaveBeenCalledTimes(1)
    expect(store.data.meta).toMatchObject({ hookPending: false, processErrors: 0 })
  })

  it('leitura do Hub falha durante o reprocesso em sem_mudanca: nao lanca, outcome igual, marcador continua', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    const reader = makeFakeReader({ raws, finances })
    await runFupHubSync({ reader, store })
    store.data.meta = { ...store.data.meta, hookPending: true, hookPendingDataAsOf: HUB_AT_1 }
    reader.readOperational.mockRejectedValueOnce(new Error('falha com 4321.99'))
    store.applyProcessUpdate.mockClear()

    const result = await runFupHubSync({ reader, store })

    expect(result.outcome).toBe('sem_mudanca')
    expect(result.counts.processErrors).toBe(1)
    expect(store.applyProcessUpdate).not.toHaveBeenCalled()
    expect(store.data.meta).toMatchObject({ hookPending: true, hookPendingDataAsOf: HUB_AT_1, processErrorCode: 'processo_falhou' })
    expect(JSON.stringify(store.data.meta)).not.toContain('4321.99')
  })

  it('rodada normal (meta limpo): so os processos dos itens alterados; sem marcador nao reprocessa os demais', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0], ids[1]]], ['proc-solto', [ids[2]]]]))
    const reader = makeFakeReader({ raws, finances })
    await runFupHubSync({ reader, store })
    expect(store.data.meta.hookPending).toBe(false)
    store.applyProcessUpdate.mockClear()

    reader.state.raws = [raws[0], raws[1], { ...raws[2], eta_data: '2099-05-05' }]
    const result = await runFupHubSync({ reader, store })

    expect(result.counts).toMatchObject({ written: 1, processesLinked: 1 })
    expect(store.applyProcessUpdate.mock.calls.map(([call]) => call.processId)).toEqual(['proc-solto'])
  })

  it('sem_mudanca com marcador mas store sem os metodos do gancho: segue como antes, sem ler o Hub de novo', async () => {
    const { raws, finances } = makeLinkedItems()
    const store = makeMemoryStore()
    const reader = makeFakeReader({ raws, finances })
    await runFupHubSync({ reader, store })
    store.data.meta = { ...store.data.meta, hookPending: true }
    reader.readOperational.mockClear()

    const result = await runFupHubSync({ reader, store })

    expect(result.outcome).toBe('sem_mudanca')
    expect(reader.readOperational).not.toHaveBeenCalled()
  })

  it('o lease continua valendo: rodada em andamento nao reprocessa nada', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    store.data.meta = { hookPending: true, runningUntil: store.clock.now + 60000 }

    const result = await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })

    expect(result.outcome).toBe('em_andamento')
    expect(store.readProcessLinks).not.toHaveBeenCalled()
    expect(store.applyProcessUpdate).not.toHaveBeenCalled()
  })

  it('abortos e hub_falhou nao tocam o marcador (a pendencia espera o proximo desfecho bom)', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    store.data.meta = { hookPending: true, hookPendingDataAsOf: HUB_AT_1, processErrors: 1 }

    await runFupHubSync({ reader: makeFakeReader({ raws: [], finances: [] }), store })
    await runFupHubSync({ reader: makeFakeReader({ raws, finances, sync: { ultima_rodada_status: 'erro' } }), store })

    expect(store.data.meta).toMatchObject({ hookPending: true, hookPendingDataAsOf: HUB_AT_1, processErrors: 1 })
    expect(store.applyProcessUpdate).not.toHaveBeenCalled()
  })
})

describe('runFupHubSync + createFupHubStore - reprocesso e idempotente (db falso, modo sombra)', () => {
  const PROCESS = { name: 'Processo sintético', etd: '2098-12-01', eta: '2099-02-10', vesselName: 'OMEGA STAR', voyage: 'V.123', updatedById: 'uid-humano' }

  it('reprocessar com o marcador nao duplica grupo no log nem altera o processo', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const db = makeFakeDb({
      'erpProcessHints/proc-a': { shipment: { items: [{ itemId: ids[0] }, { itemId: ids[1] }] } },
      'processes/proc-a': { ...PROCESS },
    })
    const store = createFupHubStore({ db, serverTimestamp: () => 'TS' })
    const reader = makeFakeReader({ raws, finances })
    await runFupHubSync({ reader, store, integrationMode: 'sombra' })
    const logBefore = JSON.parse(JSON.stringify(db.docs.get('integrationUpdates/proc-a')))
    expect(logBefore.groups).toHaveLength(1)
    expect(db.docs.get('erpFupSync/latest')).toMatchObject({ hookPending: false, processErrors: 0 })

    // Marca pendente "na mao" (como se o gancho tivesse falhado depois de gravar o log) e roda de novo.
    db.docs.set('erpFupSync/latest', { ...db.docs.get('erpFupSync/latest'), hookPending: true })
    const result = await runFupHubSync({ reader, store, integrationMode: 'sombra' })

    expect(result.outcome).toBe('sem_mudanca')
    expect(result.counts).toMatchObject({ processesLinked: 1, processErrors: 0 })
    expect(db.docs.get('integrationUpdates/proc-a')).toEqual(logBefore)
    expect(db.docs.get('processes/proc-a')).toEqual(PROCESS)
    expect(db.docs.get('erpFupSync/latest')).toMatchObject({ hookPending: false, hookPendingDataAsOf: null })
  })

  it('reprocessar depois de a funcao morrer entre itens e gancho grava o log uma unica vez', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const db = makeFakeDb({
      'erpProcessHints/proc-a': { shipment: { items: [{ itemId: ids[0] }, { itemId: ids[1] }] } },
      'processes/proc-a': { ...PROCESS },
    })
    const store = createFupHubStore({ db, serverTimestamp: () => 'TS' })
    const reader = makeFakeReader({ raws, finances })
    const realWriteFinance = store.writeFinance
    store.writeFinance = async () => {
      throw new Error('instancia morreu')
    }
    await expect(runFupHubSync({ reader, store, integrationMode: 'sombra' })).rejects.toThrow('instancia morreu')
    store.writeFinance = realWriteFinance
    expect(db.docs.has('integrationUpdates/proc-a')).toBe(false)
    expect(db.docs.get('erpFupSync/latest')).toMatchObject({ hookPending: true })

    await runFupHubSync({ reader, store, integrationMode: 'sombra' })
    await runFupHubSync({ reader, store, integrationMode: 'sombra' })

    expect(db.docs.get('integrationUpdates/proc-a').groups).toHaveLength(1)
    expect(db.docs.get('erpFupSync/latest')).toMatchObject({ hookPending: false, processErrors: 0 })
  })
})

// ---------- aviso "Atualizacoes" (3b, virada): modo APLICAR com db falso e o aplicador real ----------

describe('runFupHubSync + createFupHubStore - modo aplicar com db falso (opcao integrationMode)', () => {
  // O default de producao ainda e' sombra (virada = PR proprio): aqui o modo e' sempre explicito.
  const runAplicar = ({ integrationMode = 'aplicar', ...rest }) => runFupHubSync({ ...rest, integrationMode })
  const HUB_ACTOR = 'integracao:dbcorp-hub'
  // Navio/viagem diferentes dos do Hub para que as 6 linhas da whitelist apareçam; campos fora dela tem valor proprio.
  const PROCESS = {
    name: 'Processo sintético',
    forwarderName: 'agente-exemplo',
    category: 'FCL',
    processStatus: 'Em andamento',
    destination: 'SANTOS',
    etd: '2098-12-01',
    eta: '2099-02-10',
    etaOriginal: '2099-02-01',
    vesselName: 'ALFA STAR',
    voyage: 'V.999',
    duimpNumber: '',
    duimpRegisteredAt: '',
    collectionScheduledAt: '2099-03-01T09:00',
    collectionWindows: [{ scheduledAt: '2099-03-01T09:00' }],
    updatedById: 'uid-humano',
    updatedByName: 'Pessoa Exemplo',
  }
  const WHITELIST = ['etd', 'eta', 'vesselName', 'voyage', 'duimpNumber', 'duimpRegisteredAt']
  const ALLOWED_WRITE_KEYS = new Set([...WHITELIST, 'updatedById', 'updatedByName', 'updatedAt'])
  const NEVER_WRITTEN = ['etaOriginal', 'collectionScheduledAt', 'collectionWindows', 'processStatus', 'destination', 'category', 'name']

  // `baseline: true` (default) = o processo ja teve contato antes: `lastApplied` traz os valores atuais do Portal, entao
  // "processo === lastApplied" e a regra normal aplica. `baseline: false` = PRIMEIRO CONTATO (sem `lastApplied`).
  function setup({ process = PROCESS, itemCount = 2, extraDocs = {}, baseline = true } = {}) {
    const { raws, finances, ids } = makeLinkedItems()
    const hint = { shipment: { items: ids.slice(0, itemCount).map((itemId) => ({ itemId })) } }
    const seeded = {
      processId: 'proc-a',
      pending: false,
      lastAt: '',
      seenUpTo: '',
      seenAt: null,
      seenById: '',
      seenByName: '',
      sources: [],
      groups: [],
      lastApplied: Object.fromEntries(WHITELIST.map((field) => [field, process?.[field] ?? ''])),
      diffSignatures: {},
    }
    const db = makeFakeDb({
      'erpProcessHints/proc-a': hint,
      ...(process ? { 'processes/proc-a': structuredClone(process) } : {}),
      ...(baseline && process ? { 'integrationUpdates/proc-a': seeded } : {}),
      ...extraDocs,
    })
    const store = createFupHubStore({ db, serverTimestamp: () => 'TS' })
    const reader = makeFakeReader({ raws, finances })
    return { db, store, reader, raws, finances, ids }
  }

  // Todo patch gravado em `processes` so' tem chaves da whitelist + ator/carimbo, e nunca o uid de um humano.
  function expectOnlyWhitelistWrites(db) {
    for (const update of db.updates) {
      expect(update.path).toBe('processes/proc-a')
      for (const key of Object.keys(update.data)) expect(ALLOWED_WRITE_KEYS.has(key)).toBe(true)
      for (const key of NEVER_WRITTEN) expect(update.data).not.toHaveProperty(key)
      expect(update.data.updatedById).toBe(HUB_ACTOR)
      expect(update.data.updatedById).not.toBe(PROCESS.updatedById)
    }
  }

  const changeHub = (reader, raws, patch) => {
    reader.state.raws = [{ ...raws[0], ...patch }, { ...raws[1], ...patch }, raws[2]]
    reader.state.sync = { dados_sincronizados_em: '2099-01-15 09:03:10.0' }
  }

  it('processo vinculado e item mudado: grava SO a whitelist, com o ator sentinela; o log fica em modo aplicar (linhas aplicado)', async () => {
    const { db, store, reader } = setup()

    const result = await runAplicar({ reader, store })

    expect(result.outcome).toBe('gravado')
    expect(result.counts).toMatchObject({ processesLinked: 1, processesUpdated: 1, processesConflicted: 0, processErrors: 0 })
    expect(db.updates).toHaveLength(1)
    expectOnlyWhitelistWrites(db)
    // (c) o resto do documento fica igual: etaOriginal, collectionScheduledAt e collectionWindows[] (dual schema) incluidos.
    expect(db.docs.get('processes/proc-a')).toEqual({
      ...PROCESS,
      etd: '2098-12-04',
      eta: '2099-01-20',
      vesselName: 'OMEGA STAR',
      voyage: 'V.123',
      duimpNumber: '99/123456-0',
      duimpRegisteredAt: '2099-01-22T00:00',
      updatedById: HUB_ACTOR,
      updatedByName: 'ADMB Hub',
      updatedAt: 'TS',
    })
    const after = db.docs.get('processes/proc-a')
    expect(after.etaOriginal).toBe('2099-02-01')
    expect(after.collectionScheduledAt).toBe('2099-03-01T09:00')
    expect(after.collectionWindows).toEqual([{ scheduledAt: '2099-03-01T09:00' }])

    const log = db.docs.get('integrationUpdates/proc-a')
    expect(log).toMatchObject({ processId: 'proc-a', pending: true, lastAt: '2099-01-15 08:58:30', sources: ['dbcorp-hub'] })
    expect(log.groups).toHaveLength(1)
    expect(log.groups[0]).toMatchObject({ source: 'dbcorp-hub', mode: 'aplicar' })
    expect(log.groups[0].rows.map((row) => [row.field, row.status])).toEqual(WHITELIST.map((field) => [field, 'aplicado']))
    expect(log.lastApplied).toEqual({
      etd: '2098-12-04',
      eta: '2099-01-20',
      vesselName: 'OMEGA STAR',
      voyage: 'V.123',
      duimpNumber: '99/123456-0',
      duimpRegisteredAt: '2099-01-22T00:00',
    })
    expect(db.docs.get('erpProcessHints/proc-a')).toEqual({ shipment: { items: [{ itemId: expect.any(String) }, { itemId: expect.any(String) }] } })
    expect(db.docs.get('erpFupSync/latest')).toMatchObject({ outcome: 'gravado', processesUpdated: 1, hookPending: false, processErrors: 0 })
  })

  it('campo editado a mao depois da ultima aplicacao NAO e sobrescrito: linha editado_a_mao com nota; o resto segue', async () => {
    const { db, store, reader, raws } = setup()
    await runAplicar({ reader, store })
    // O COMEX corrige a ETA a mao (valor diferente do ultimo aplicado).
    db.docs.set('processes/proc-a', { ...db.docs.get('processes/proc-a'), eta: '2099-02-02', updatedById: 'uid-humano', updatedByName: 'Pessoa Exemplo' })

    changeHub(reader, raws, { eta_data: '2099-03-01', etd_data: '2098-12-10' })
    const result = await runAplicar({ reader, store })

    expect(result.counts).toMatchObject({ processesUpdated: 1, processErrors: 0 })
    const after = db.docs.get('processes/proc-a')
    expect(after.eta).toBe('2099-02-02') // a edicao manual vence
    expect(after.etd).toBe('2098-12-10') // campo nao editado a mao segue o Hub
    expect(db.updates).toHaveLength(2)
    expect(db.updates[1].data).not.toHaveProperty('eta')
    expectOnlyWhitelistWrites(db)
    const log = db.docs.get('integrationUpdates/proc-a')
    expect(log.groups).toHaveLength(2)
    expect(log.groups[1].rows).toEqual([
      expect.objectContaining({ field: 'etd', before: '2098-12-04', after: '2098-12-10', status: 'aplicado' }),
      expect.objectContaining({ field: 'eta', before: '2099-02-02', after: '2099-03-01', status: 'editado_a_mao', note: MANUAL_EDIT_NOTE }),
    ])
    expect(log.lastApplied).toMatchObject({ etd: '2098-12-10', eta: '2099-01-20' }) // a base de comparacao da ETA nao avanca
  })

  it('so o campo editado a mao diverge: processes nem e escrito (autor humano preservado) e o log registra a linha', async () => {
    const { db, store, reader, raws } = setup()
    await runAplicar({ reader, store })
    db.docs.set('processes/proc-a', { ...db.docs.get('processes/proc-a'), eta: '2099-02-02', updatedById: 'uid-humano', updatedByName: 'Pessoa Exemplo' })

    changeHub(reader, raws, { eta_data: '2099-03-01' })
    await runAplicar({ reader, store })

    expect(db.updates).toHaveLength(1) // so' a 1a rodada
    const after = db.docs.get('processes/proc-a')
    expect(after).toMatchObject({ eta: '2099-02-02', updatedById: 'uid-humano', updatedByName: 'Pessoa Exemplo' })
    const log = db.docs.get('integrationUpdates/proc-a')
    expect(log.groups).toHaveLength(2)
    expect(log.groups[1].rows).toEqual([expect.objectContaining({ field: 'eta', status: 'editado_a_mao', note: MANUAL_EDIT_NOTE })])
  })

  it('etaOriginal, collectionScheduledAt e collectionWindows[] nunca entram no patch, mesmo com a ETA do Hub diferente da original', async () => {
    const { db, store, reader, raws } = setup()
    await runAplicar({ reader, store })
    changeHub(reader, raws, { eta_data: '2099-06-30' })
    await runAplicar({ reader, store })

    expect(db.updates).toHaveLength(2)
    expect(db.docs.get('processes/proc-a').eta).toBe('2099-06-30')
    for (const update of db.updates) {
      expect(update.data).not.toHaveProperty('etaOriginal')
      expect(update.data).not.toHaveProperty('collectionScheduledAt')
      expect(update.data).not.toHaveProperty('collectionWindows')
    }
    expect(db.docs.get('processes/proc-a').etaOriginal).toBe(PROCESS.etaOriginal)
    expectOnlyWhitelistWrites(db)
  })

  it('processo SEM etaOriginal: a ETA aplicada guarda o ETA anterior em etaOriginal (so na 1a mudanca) e o log nao registra o campo', async () => {
    const { etaOriginal: _omitted, ...withoutOriginal } = PROCESS
    const { db, store, reader, raws } = setup({ process: withoutOriginal })
    await runAplicar({ reader, store })

    expect(db.updates).toHaveLength(1)
    expect(db.updates[0].data).toMatchObject({ eta: '2099-01-20', etaOriginal: '2099-02-10', updatedById: HUB_ACTOR })
    expect(db.docs.get('processes/proc-a')).toMatchObject({ eta: '2099-01-20', etaOriginal: '2099-02-10' })
    const log = db.docs.get('integrationUpdates/proc-a')
    expect(log.lastApplied).not.toHaveProperty('etaOriginal')
    expect(JSON.stringify(log.groups)).not.toContain('etaOriginal')

    // 2a mudanca de ETA: o original ja existe e nao e tocado.
    changeHub(reader, raws, { eta_data: '2099-06-30' })
    await runAplicar({ reader, store })
    expect(db.updates).toHaveLength(2)
    expect(db.updates[1].data).not.toHaveProperty('etaOriginal')
    expect(db.docs.get('processes/proc-a')).toMatchObject({ eta: '2099-06-30', etaOriginal: '2099-02-10' })
  })

  it('reprocesso com hookPending e idempotente em aplicar: nao reaplica nem duplica grupo no log', async () => {
    const { db, store, reader } = setup()
    await runAplicar({ reader, store })
    const processBefore = structuredClone(db.docs.get('processes/proc-a'))
    const logBefore = structuredClone(db.docs.get('integrationUpdates/proc-a'))

    db.docs.set('erpFupSync/latest', { ...db.docs.get('erpFupSync/latest'), hookPending: true })
    const result = await runAplicar({ reader, store })

    expect(result.outcome).toBe('sem_mudanca')
    expect(result.counts).toMatchObject({ processesLinked: 1, processesUpdated: 0, processErrors: 0 })
    expect(db.updates).toHaveLength(1)
    expect(db.docs.get('processes/proc-a')).toEqual(processBefore)
    expect(db.docs.get('integrationUpdates/proc-a')).toEqual(logBefore)
    expect(db.docs.get('erpFupSync/latest')).toMatchObject({ hookPending: false, hookPendingDataAsOf: null })
  })

  it('a funcao morre entre os itens e o gancho: nada tocou o processo; o reprocesso aplica UMA vez e a rodada seguinte nao reaplica', async () => {
    const { db, store, reader } = setup()
    const realWriteFinance = store.writeFinance
    store.writeFinance = async () => {
      throw new Error('instancia morreu')
    }
    await expect(runAplicar({ reader, store })).rejects.toThrow('instancia morreu')
    store.writeFinance = realWriteFinance
    expect(db.updates).toEqual([])
    expect(db.docs.get('processes/proc-a')).toEqual(PROCESS)
    expect(db.docs.get('erpFupSync/latest')).toMatchObject({ hookPending: true })

    await runAplicar({ reader, store })
    await runAplicar({ reader, store })

    expect(db.updates).toHaveLength(1)
    expectOnlyWhitelistWrites(db)
    expect(db.docs.get('integrationUpdates/proc-a').groups).toHaveLength(1)
    expect(db.docs.get('erpFupSync/latest')).toMatchObject({ hookPending: false, processErrors: 0 })
  })

  it('sem_mudanca sem marcador nao toca o vinculo nem processes; processo ja igual ao Hub nao e escrito', async () => {
    const { db, store, reader } = setup()
    await runAplicar({ reader, store })
    const touched = new Set()
    const original = db.collection
    db.collection = (name) => {
      touched.add(name)
      return original(name)
    }

    const result = await runAplicar({ reader, store })

    expect(result.outcome).toBe('sem_mudanca')
    expect(touched.has('erpProcessHints')).toBe(false)
    expect(touched.has('processes')).toBe(false)
    expect(touched.has('integrationUpdates')).toBe(false)
    expect(db.updates).toHaveLength(1)
  })

  it('gravado com o processo ja igual ao Hub: sem diff, sem escrita em processes e sem doc de log', async () => {
    const equal = {
      ...PROCESS,
      etd: '2098-12-04',
      eta: '2099-01-20',
      vesselName: 'OMEGA STAR',
      voyage: 'V.123',
      duimpNumber: '99/123456-0',
      duimpRegisteredAt: '2099-01-22T00:00',
    }
    const { db, store, reader } = setup({ process: equal, baseline: false })

    const result = await runAplicar({ reader, store })

    expect(result.outcome).toBe('gravado')
    expect(result.counts).toMatchObject({ processesLinked: 1, processesUpdated: 0, processErrors: 0 })
    expect(db.updates).toEqual([])
    expect(db.docs.get('processes/proc-a')).toEqual(equal)
    // Primeiro contato com tudo igual: so' a base, sem aviso (pending false, sem grupo).
    expect(db.docs.get('integrationUpdates/proc-a')).toMatchObject({
      pending: false,
      groups: [],
      lastApplied: { etd: '2098-12-04', eta: '2099-01-20', vesselName: 'OMEGA STAR', voyage: 'V.123', duimpNumber: '99/123456-0', duimpRegisteredAt: '2099-01-22T00:00' },
    })
  })

  it('conflito entre itens do processo: o campo nao e enviado ao aplicador (nem gravado, nem logado); o resto segue', async () => {
    const { db, store, reader, raws, finances } = setup()
    reader.state.raws = [raws[0], { ...raws[1], eta_data: '2099-03-01' }, raws[2]]
    reader.state.finances = finances

    const result = await runAplicar({ reader, store })

    expect(result.counts).toMatchObject({ processesLinked: 1, processesUpdated: 1, processesConflicted: 1, processErrors: 0 })
    const after = db.docs.get('processes/proc-a')
    expect(after.eta).toBe(PROCESS.eta)
    expect(after.etd).toBe('2098-12-04')
    expect(db.updates[0].data).not.toHaveProperty('eta')
    expectOnlyWhitelistWrites(db)
    const rows = db.docs.get('integrationUpdates/proc-a').groups[0].rows
    expect(rows.map((row) => row.field)).not.toContain('eta')
    expect(db.docs.get('integrationUpdates/proc-a').lastApplied.eta).toBe(PROCESS.eta) // base da ETA nao avanca
    expect(db.docs.get('erpFupSync/latest')).toMatchObject({ processesConflicted: 1 })
  })

  it('hint apontando para processo que nao existe mais: nao cria nada em processes nem no log e nao conta erro', async () => {
    const { db, store, reader } = setup({ process: null, baseline: false })

    const result = await runAplicar({ reader, store })

    expect(result.outcome).toBe('gravado')
    expect(result.counts).toMatchObject({ processesLinked: 1, processesUpdated: 0, processErrors: 0 })
    expect(db.docs.has('processes/proc-a')).toBe(false)
    expect(db.docs.has('integrationUpdates/proc-a')).toBe(false)
    expect(db.updates).toEqual([])
  })

  describe('primeiro contato (processo sem lastApplied): respeita o valor do Portal e so avisa', () => {
    it('grava so o que o Portal tinha vazio (DUIMP); etd/eta/navio/viagem divergentes ficam, com linha editado_a_mao e a base = valor do Hub', async () => {
      const { db, store, reader } = setup({ baseline: false })

      const result = await runAplicar({ reader, store })

      expect(result.outcome).toBe('gravado')
      expect(result.counts).toMatchObject({ processesLinked: 1, processesUpdated: 1, processErrors: 0 })
      expect(db.updates).toHaveLength(1)
      expect(Object.keys(db.updates[0].data).sort()).toEqual(['duimpNumber', 'duimpRegisteredAt', 'updatedAt', 'updatedById', 'updatedByName'])
      expectOnlyWhitelistWrites(db)
      expect(db.docs.get('processes/proc-a')).toEqual({
        ...PROCESS,
        duimpNumber: '99/123456-0',
        duimpRegisteredAt: '2099-01-22T00:00',
        updatedById: HUB_ACTOR,
        updatedByName: 'ADMB Hub',
        updatedAt: 'TS',
      })
      const log = db.docs.get('integrationUpdates/proc-a')
      expect(log.groups).toHaveLength(1)
      expect(log.groups[0].mode).toBe('aplicar')
      expect(log.groups[0].rows.map((row) => [row.field, row.status, row.note])).toEqual([
        ['etd', 'editado_a_mao', FIRST_CONTACT_NOTE],
        ['eta', 'editado_a_mao', FIRST_CONTACT_NOTE],
        ['vesselName', 'editado_a_mao', FIRST_CONTACT_NOTE],
        ['voyage', 'editado_a_mao', FIRST_CONTACT_NOTE],
        ['duimpNumber', 'aplicado', ''],
        ['duimpRegisteredAt', 'aplicado', ''],
      ])
      expect(log.groups[0].rows[1]).toMatchObject({ before: '2099-02-10', after: '2099-01-20' })
      expect(log.lastApplied).toEqual({
        etd: '2098-12-04',
        eta: '2099-01-20',
        vesselName: 'OMEGA STAR',
        voyage: 'V.123',
        duimpNumber: '99/123456-0',
        duimpRegisteredAt: '2099-01-22T00:00',
      })
    })

    it('so valores digitados a mao (nada vazio no Portal): processes nem e escrito e updatedBy* continuam humanos', async () => {
      const typed = { ...PROCESS, duimpNumber: '99/000001-0', duimpRegisteredAt: '2099-01-10T09:30' }
      const { db, store, reader } = setup({ process: typed, baseline: false })

      const result = await runAplicar({ reader, store })

      expect(result.counts).toMatchObject({ processesLinked: 1, processErrors: 0 })
      expect(db.updates).toEqual([])
      expect(db.docs.get('processes/proc-a')).toEqual(typed)
      expect(db.docs.get('integrationUpdates/proc-a')).toMatchObject({ pending: true })
    })

    it('2a rodada: Hub muda de novo e o Portal ainda difere da base => so avisa (editado a mao); nenhuma escrita nova em processes', async () => {
      const { db, store, reader, raws } = setup({ baseline: false })
      await runAplicar({ reader, store })
      expect(db.updates).toHaveLength(1)

      changeHub(reader, raws, { eta_data: '2099-03-01' })
      await runAplicar({ reader, store })

      expect(db.updates).toHaveLength(1)
      expect(db.docs.get('processes/proc-a').eta).toBe(PROCESS.eta)
      const log = db.docs.get('integrationUpdates/proc-a')
      expect(log.groups).toHaveLength(2)
      expect(log.groups[1].rows).toEqual([
        expect.objectContaining({ field: 'eta', before: '2099-02-10', after: '2099-03-01', status: 'editado_a_mao', note: MANUAL_EDIT_NOTE }),
      ])
    })

    it('2a rodada: Portal ja vinha igual ao Hub (base = valor do Portal) => o Hub mudando de novo APLICA, com o ator sentinela', async () => {
      const { db, store, reader, raws } = setup({ process: { ...PROCESS, eta: '2099-01-20' }, baseline: false })
      await runAplicar({ reader, store })
      expect(db.docs.get('processes/proc-a').eta).toBe('2099-01-20')
      expect(db.docs.get('integrationUpdates/proc-a').lastApplied.eta).toBe('2099-01-20')

      changeHub(reader, raws, { eta_data: '2099-03-01' })
      await runAplicar({ reader, store })

      expect(db.docs.get('processes/proc-a')).toMatchObject({ eta: '2099-03-01', updatedById: HUB_ACTOR })
      expect(db.updates.at(-1).data).toMatchObject({ eta: '2099-03-01', updatedById: HUB_ACTOR })
      expectOnlyWhitelistWrites(db)
    })

    it('reprocesso com hookPending depois do primeiro contato nao duplica linha, nao regrava a base e nao reaplica', async () => {
      const { db, store, reader } = setup({ baseline: false })
      await runAplicar({ reader, store })
      const processBefore = structuredClone(db.docs.get('processes/proc-a'))
      const logBefore = structuredClone(db.docs.get('integrationUpdates/proc-a'))

      for (let index = 0; index < 3; index += 1) {
        db.docs.set('erpFupSync/latest', { ...db.docs.get('erpFupSync/latest'), hookPending: true })
        const result = await runAplicar({ reader, store })
        expect(result.outcome).toBe('sem_mudanca')
        expect(result.counts).toMatchObject({ processesLinked: 1, processErrors: 0 })
      }

      expect(db.updates).toHaveLength(1)
      expect(db.docs.get('processes/proc-a')).toEqual(processBefore)
      expect(db.docs.get('integrationUpdates/proc-a')).toEqual(logBefore)
    })

    it('sombra ignora a protecao: o log em sombra e o de sempre (sem base, sem nota de primeiro contato)', async () => {
      const { db, store, reader } = setup({ baseline: false })

      await runAplicar({ reader, store, integrationMode: 'sombra' })

      expect(db.updates).toEqual([])
      const log = db.docs.get('integrationUpdates/proc-a')
      expect(log.lastApplied).toEqual({})
      expect(log.groups[0].rows.every((row) => row.status === 'sombra' && row.note === '')).toBe(true)
    })
  })

  it('modo invalido na opcao interna falha fechado por processo (modo_invalido) e nao grava no processo', async () => {
    const { db, store, reader } = setup()

    const result = await runAplicar({ reader, store, integrationMode: 'qualquer' })

    expect(result.outcome).toBe('gravado')
    expect(result.counts).toMatchObject({ processErrors: 1, processesUpdated: 0 })
    expect(db.docs.get('erpFupSync/latest')).toMatchObject({ processErrorCode: 'modo_invalido', hookPending: true })
    expect(db.updates).toEqual([])
    expect(db.docs.get('processes/proc-a')).toEqual(PROCESS)
  })
})

describe('shouldRunFullRound / updateFupHubRoundCache - hookPending', () => {
  const syncAt = (stamp) => ({ dados_carga_gateway_fim: AS_OF_1, dados_sincronizados_em: stamp })
  const okMeta = (extra = {}) => ({ hubStatus: 'ok', hubSyncedAt: HUB_AT_1, outcome: 'gravado', ...extra })

  it('cold start com hookPending true e carimbo igual: roda (gancho_pendente) em vez de sem_novidade', async () => {
    const reader = makeFakeReader({ raws: [], finances: [], sync: syncAt(HUB_AT_1) })
    const store = makeMemoryStore()
    store.data.meta = okMeta({ hookPending: true })
    const cache = createFupHubRoundCache()

    const decision = await shouldRunFullRound({ reader, store, cache, now: () => 5000 })

    expect(decision).toEqual({ run: true, reason: 'gancho_pendente', hubSyncedAt: HUB_AT_1 })
    expect(store.acquireLease).not.toHaveBeenCalled()
    expect(store.readMeta).toHaveBeenCalledTimes(1)
  })

  it('cold start com processErrors > 0 (meta sem o marcador) tambem roda', async () => {
    const reader = makeFakeReader({ raws: [], finances: [], sync: syncAt(HUB_AT_1) })
    const store = makeMemoryStore()
    store.data.meta = okMeta({ processErrors: 1 })
    expect(await shouldRunFullRound({ reader, store, cache: createFupHubRoundCache() })).toMatchObject({
      run: true,
      reason: 'gancho_pendente',
    })
  })

  it('sem marcador: sem_novidade como antes, 1 leitura de meta e cache sem estado de gancho', async () => {
    const reader = makeFakeReader({ raws: [], finances: [], sync: syncAt(HUB_AT_1) })
    const store = makeMemoryStore()
    store.data.meta = okMeta({ hookPending: false, processErrors: 0 })
    const cache = createFupHubRoundCache()

    const decision = await shouldRunFullRound({ reader, store, cache })

    expect(decision).toEqual({ run: false, outcome: 'sem_novidade', hubSyncedAt: HUB_AT_1 })
    expect(cache).toMatchObject({ hookPending: false, hookRetryAt: 0 })
    expect(store.readMeta).toHaveBeenCalledTimes(1)
  })

  it('cache com gancho pendente e retentativa no futuro: sem_novidade; chegando a hora: roda; hub_nao_ok segue precedendo', async () => {
    const reader = makeFakeReader({ raws: [], finances: [], sync: syncAt(HUB_AT_1) })
    const store = makeMemoryStore()
    const cache = { hubSyncedAt: HUB_AT_1, metaLoaded: true, hookPending: true, hookRetryAt: 10000 }

    expect(await shouldRunFullRound({ reader, store, cache, now: () => 9999 })).toMatchObject({ run: false, outcome: 'sem_novidade' })
    expect(await shouldRunFullRound({ reader, store, cache, now: () => 10000 })).toEqual({
      run: true,
      reason: 'gancho_pendente',
      hubSyncedAt: HUB_AT_1,
    })
    expect(store.readMeta).not.toHaveBeenCalled()

    const notOk = makeFakeReader({ raws: [], finances: [], sync: { ...syncAt(HUB_AT_1), ultima_rodada_status: 'erro' } })
    expect(await shouldRunFullRound({ reader: notOk, store, cache, now: () => 1 })).toMatchObject({ run: true, reason: 'hub_nao_ok' })
  })

  it('updateFupHubRoundCache: rodada com processErrors agenda a retentativa; rodada limpa derruba o marcador', () => {
    const cache = createFupHubRoundCache()
    const decision = { run: true, hubSyncedAt: HUB_AT_1 }

    expect(updateFupHubRoundCache(cache, decision, { outcome: 'gravado', counts: { processErrors: 2 } }, () => 1000)).toBe(true)
    expect(cache).toMatchObject({ hubSyncedAt: HUB_AT_1, hookPending: true, hookRetryAt: 1000 + FUP_HUB_HOOK_RETRY_MS })

    updateFupHubRoundCache(cache, decision, { outcome: 'sem_mudanca', counts: { processErrors: 0 } }, () => 2000)
    expect(cache).toMatchObject({ hookPending: false, hookRetryAt: 0 })
  })

  it('updateFupHubRoundCache: em_andamento e hub_falhou nao mexem no estado do gancho', () => {
    const cache = { hubSyncedAt: HUB_AT_1, metaLoaded: true, hookPending: true, hookRetryAt: 7 }
    for (const outcome of ['em_andamento', 'hub_falhou']) {
      updateFupHubRoundCache(cache, { hubSyncedAt: HUB_AT_2 }, { outcome, counts: { processErrors: 0 } }, () => 99)
      expect(cache).toMatchObject({ hookPending: true, hookRetryAt: 7 })
    }
  })

  it('updateFupHubRoundCache: aborto (Hub fora do ar) adia a retentativa do gancho em 5 min, sem avancar o carimbo nem limpar o marcador', () => {
    const cache = { hubSyncedAt: HUB_AT_1, metaLoaded: true, hookPending: true, hookRetryAt: 7 }
    for (const outcome of ['abortado:consulta_falhou', 'abortado:queda_itens']) {
      cache.hookRetryAt = 7
      expect(updateFupHubRoundCache(cache, { hubSyncedAt: HUB_AT_2 }, { outcome, counts: { processErrors: 0 } }, () => 1000)).toBe(false)
      expect(cache).toMatchObject({ hubSyncedAt: HUB_AT_1, hookPending: true, hookRetryAt: 1000 + FUP_HUB_HOOK_RETRY_MS })
    }
    // Sem gancho pendente o aborto nao cria estado de gancho.
    const clean = { hubSyncedAt: HUB_AT_1, metaLoaded: true, hookPending: false, hookRetryAt: 0 }
    updateFupHubRoundCache(clean, { hubSyncedAt: HUB_AT_2 }, { outcome: 'abortado:consulta_falhou' }, () => 1000)
    expect(clean).toMatchObject({ hookPending: false, hookRetryAt: 0 })
  })

  it('rodada sem result.counts (ex.: resultado simplificado) nao quebra e limpa o marcador', () => {
    const cache = { hubSyncedAt: '', metaLoaded: false, hookPending: true, hookRetryAt: 5 }
    updateFupHubRoundCache(cache, { hubSyncedAt: HUB_AT_1 }, { outcome: 'gravado' })
    expect(cache).toMatchObject({ hubSyncedAt: HUB_AT_1, hookPending: false, hookRetryAt: 0 })
  })
})

// ---------- aviso "Atualizacoes" (3b, rodada 2): historico de processErrors no meta e carimbos validados ----------

describe('runFupHubSync - processErrorsTotal / lastProcessErrorAt / processErrorsSince', () => {
  const failing = (store) => store.applyProcessUpdate.mockRejectedValue(Object.assign(new Error('x'), { code: 'unavailable' }))

  it('rodada limpa cria o contador em 0 e o inicio dele, sem lastProcessErrorAt', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    expect(store.data.meta).toMatchObject({ processErrorsTotal: 0, processErrorsSince: '2099-01-15 08:58', hookPending: false })
    expect(store.data.meta).not.toHaveProperty('lastProcessErrorAt')
  })

  it('soma por rodada (gravado e sem_mudanca reprocessado), guarda o ultimo carimbo com erro e o inicio uma vez so', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    const reader = makeFakeReader({ raws, finances })
    failing(store)

    await runFupHubSync({ reader, store })
    expect(store.data.meta).toMatchObject({ processErrorsTotal: 1, lastProcessErrorAt: '2099-01-15 08:58', processErrorsSince: '2099-01-15 08:58' })

    reader.state.sync = { dados_sincronizados_em: '2099-01-15 09:03:10.0' }
    const again = await runFupHubSync({ reader, store })
    expect(again.outcome).toBe('sem_mudanca')
    expect(store.data.meta).toMatchObject({ processErrorsTotal: 2, lastProcessErrorAt: '2099-01-15 09:03', processErrorsSince: '2099-01-15 08:58', hookPending: true })

    // Gancho volta a funcionar: o total e o ultimo carimbo ficam (historico), o marcador cai.
    store.applyProcessUpdate.mockResolvedValue({ outcome: 'sombra', changes: 1, notApplied: 0 })
    reader.state.sync = { dados_sincronizados_em: '2099-01-15 09:08:11.0' }
    await runFupHubSync({ reader, store })
    expect(store.data.meta).toMatchObject({ processErrorsTotal: 2, lastProcessErrorAt: '2099-01-15 09:03', hookPending: false, processErrors: 0 })
  })

  it('acumula a partir do total ja gravado', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    store.data.meta = { processErrorsTotal: 5, processErrorsSince: '2099-01-10 08:00' }
    failing(store)
    await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    expect(store.data.meta).toMatchObject({ processErrorsTotal: 6, processErrorsSince: '2099-01-10 08:00' })
  })

  it('1a rodada apos o deploy sendo sem_mudanca: o meta antigo ganha o contador (e nao e reescrito depois)', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    const reader = makeFakeReader({ raws, finances })
    await runFupHubSync({ reader, store })
    delete store.data.meta.processErrorsTotal
    delete store.data.meta.processErrorsSince

    const result = await runFupHubSync({ reader, store })

    expect(result.outcome).toBe('sem_mudanca')
    expect(store.data.meta).toMatchObject({ processErrorsTotal: 0, processErrorsSince: '2099-01-15 08:58' })
    expect(store.readProcessLinks).toHaveBeenCalledTimes(1) // so' o da 1a rodada: nada reprocessado
  })

  it('so contagens, codigos e carimbos: nenhum valor de item no meta', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    store.applyProcessUpdate.mockRejectedValue(new Error(`falha com item ${ids[0]} valor 4321.99`))
    await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    const text = JSON.stringify(store.data.meta)
    expect(text).not.toContain('4321.99')
    expect(text).not.toContain(ids[0])
    expect(store.data.meta.processErrorCode).toBe('processo_falhou')
  })

  it('carimbo e codigo do meta anterior em texto livre nunca sao copiados', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    store.data.meta = {
      hookPending: true,
      hookPendingDataAsOf: 'NAVIO REAL 4321',
      processErrorsSince: 'valor livre',
      processErrorsTotal: 1,
      processErrorCode: 'Texto Livre Com Espaco',
    }
    store.applyProcessUpdate.mockRejectedValue(new Error('data_invalida'))

    await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })

    // O marcador pre-escrito (1a escrita) e o meta final so' carregam carimbos no formato de data.
    expect(store.writeMeta.mock.calls[0][0]).toEqual({ hookPending: true, hookPendingDataAsOf: HUB_AT_1 })
    expect(store.data.meta).toMatchObject({ hookPendingDataAsOf: HUB_AT_1, processErrorsSince: '2099-01-15 08:58', processErrorCode: 'data_invalida' })
    const text = JSON.stringify(store.data.meta)
    expect(text).not.toContain('NAVIO REAL')
    expect(text).not.toContain('valor livre')
    expect(text).not.toContain('Texto Livre')
  })

  it('dataAsOf fora do formato de data nao vira carimbo do meta', async () => {
    const { raws, finances, ids } = makeLinkedItems()
    const store = makeIntegrationStore(new Map([['proc-a', [ids[0]]]]))
    store.applyProcessUpdate.mockRejectedValue(new Error('x'))
    const reader = makeFakeReader({ raws, finances })
    reader.readSync.mockResolvedValue({ ...(await reader.readSync()), hubSyncedAt: 'texto livre do hub', asOf: 'tambem livre' })

    await runFupHubSync({ reader, store })

    expect(store.data.meta.hookPendingDataAsOf).toBeNull()
    expect(store.data.meta).not.toHaveProperty('lastProcessErrorAt')
    expect(store.data.meta).not.toHaveProperty('processErrorsSince')
    expect(store.data.meta.hookPending).toBe(true)
  })
})

describe('integrationAt - carimbo `at` do aviso com segundos', () => {
  it.each([
    ['2099-01-15 08:58:30', '2099-01-15 08:58:30'],
    ['2099-01-15 08:58:30.123', '2099-01-15 08:58:30'],
    ['2099-01-15 08:58', '2099-01-15 08:58'],
  ])('%s -> %s (Brasilia, sem Date nem fuso)', (input, expected) => {
    expect(integrationAt(input)).toBe(expected)
  })

  it('fora do formato devolve o corte antigo (o aplicador rejeita com data_invalida) e nunca lanca', () => {
    expect(integrationAt('2099-01-15T08:58:30')).toBe('2099-01-15T08:58')
    expect(integrationAt('')).toBe('')
    expect(integrationAt(undefined)).toBe('')
  })
})
