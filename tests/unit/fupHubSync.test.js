// Leitura da FUP pelo ADMB Hub - S2: leitor Postgres (cliente injetado), orquestracao da rodada e adaptador Firestore.
// Sem rede e sem `pg`: o leitor recebe `connect`/`importPg` falsos; o store e' em memoria ou um `db` falso.
import { readFileSync } from 'node:fs'
import { X509Certificate } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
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
  buildFinanceSelect,
  buildOperationalSelect,
  buildSyncSelect,
  mapFinanceRow,
  mapOperationalRow,
  mapSyncRow,
} from '../../functions/src/erp/fupHubMapping.js'
import { FUP_HUB_LEASE_MS, runFupHubSync } from '../../functions/src/erp/fupHubSync.js'
import { FUP_HUB_BATCH_SIZE, createFupHubStore } from '../../functions/src/erp/fupHubStore.js'
import {
  HUB_FINANCE_FIELDS,
  HUB_FINANCIAL_SENTINELS,
  HUB_OPERATIONAL_FIELDS,
  HUB_SYNC_FIELDS,
  makeHubFinanceRaw,
  makeHubOperationalRaw,
  makeHubSyncRaw,
} from '../fixtures/erp/fupHubSynthetic.js'

const AS_OF_1 = '2099-01-15 08:57:03'
const AS_OF_2 = '2099-01-16 08:57:03'

// ---------- helpers ----------

// N itens sinteticos: linha crua operacional + financeira com o mesmo id.
function makeHubItems(count) {
  const raws = Array.from({ length: count }, () => makeHubOperationalRaw())
  const finances = raws.map((raw) =>
    makeHubFinanceRaw({ item_ped_cp_id: raw.item_ped_cp_id, pedido: raw.pedido })
  )
  return { raws, finances }
}

function makeFakeReader({ raws, finances, sync = {} } = {}) {
  const state = { raws, finances, sync }
  const reader = {
    state,
    readSync: vi.fn(async () => mapSyncRow(makeHubSyncRaw({ dados_carga_gateway_fim: AS_OF_1, ...state.sync }))),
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
      for (const [id, doc] of data.items) states.set(id, { active: doc.active === true, firstSeenAsOf: doc.firstSeenAsOf })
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
        data.items.set(id, { ...data.items.get(id), active: false, missingSinceAsOf: asOf })
        data.finance.set(id, { ...(data.finance.get(id) ?? {}), active: false })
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
    expect(result.counts).toEqual({ read: 3, written: 3, inactivated: 0, discardedInvalid: 0 })
    expect([...store.data.items.keys()].sort()).toEqual(raws.map((raw) => raw.item_ped_cp_id).sort())
    expect([...store.data.finance.keys()].sort()).toEqual(raws.map((raw) => raw.item_ped_cp_id).sort())
    const [id] = store.data.items.keys()
    expect(store.data.items.get(id)).toMatchObject({
      active: true,
      asOf: AS_OF_1,
      firstSeenAsOf: AS_OF_1,
      lastSeenAsOf: AS_OF_1,
      missingSinceAsOf: null,
    })
    expect(store.data.finance.get(id)).toMatchObject({ active: true, asOf: AS_OF_1, payment_term: '30/60 DDL' })
    expect(store.data.meta).toMatchObject({
      asOf: AS_OF_1,
      lastGoodAsOf: AS_OF_1,
      hubStatus: 'ok',
      activeCount: 3,
      inactivatedCount: 0,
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

describe('runFupHubSync - mesma carga', () => {
  it('asOf igual ao ultimo gravado pula: nao le vw_fup e nao grava itens', async () => {
    const { raws, finances } = makeHubItems(2)
    const store = makeMemoryStore()
    await runFupHubSync({ reader: makeFakeReader({ raws, finances }), store })
    const writesBefore = { items: store.calls.writeItems, finance: store.calls.writeFinance }

    const again = makeFakeReader({ raws, finances })
    const result = await runFupHubSync({ reader: again, store })

    expect(result.outcome).toBe('sem_mudanca')
    expect(again.readOperational).not.toHaveBeenCalled()
    expect(again.readFinance).not.toHaveBeenCalled()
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
    const broken = makeFakeReader({ raws, finances, sync: { dados_carga_gateway_fim: AS_OF_2 } })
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
    const reader = makeFakeReader({ raws, finances, sync: { dados_carga_gateway_fim: AS_OF_2 } })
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
      sync: { dados_carga_gateway_fim: AS_OF_2 },
    })
    const result = await runFupHubSync({ reader: second, store })

    expect(result.counts.inactivated).toBe(1)
    expect(store.data.items.size).toBe(5)
    expect(store.data.items.get(goneId)).toMatchObject({ active: false, missingSinceAsOf: AS_OF_2, row: rowBefore })
    expect(store.data.finance.get(goneId).active).toBe(false)
    expect(store.data.finance.get(goneId).payment_term).toBe('30/60 DDL')
    expect(store.data.meta).toMatchObject({ activeCount: 4, inactivatedCount: 1, lastGoodAsOf: AS_OF_2 })

    // Inativo que continua ausente nao e inativado de novo.
    const third = makeFakeReader({
      raws: raws.slice(0, 4),
      finances: finances.slice(0, 4),
      sync: { dados_carga_gateway_fim: '2099-01-17 08:57:03' },
    })
    expect((await runFupHubSync({ reader: third, store })).counts.inactivated).toBe(0)
    expect(store.data.items.get(goneId).missingSinceAsOf).toBe(AS_OF_2)

    // Reaparece: volta ativo, limpa missingSinceAsOf, mantem a primeira vez que foi visto.
    const back = makeFakeReader({ raws, finances, sync: { dados_carga_gateway_fim: '2099-01-18 08:57:03' } })
    await runFupHubSync({ reader: back, store })
    expect(store.data.items.get(goneId)).toMatchObject({
      active: true,
      missingSinceAsOf: null,
      firstSeenAsOf: AS_OF_1,
      lastSeenAsOf: '2099-01-18 08:57:03',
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
      [buildOperationalSelect()]: [op],
      [buildFinanceSelect()]: [fin],
    },
    fieldsByText: {
      [buildSyncSelect()]: HUB_SYNC_FIELDS,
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
  const db = {
    docs,
    batches,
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

  it('readItemStates devolve active e firstSeenAsOf de ativos e inativos', async () => {
    const db = makeFakeDb({
      'erpFupItems/990001': { active: true, firstSeenAsOf: AS_OF_1 },
      'erpFupItems/990002': { active: false, firstSeenAsOf: AS_OF_1 },
      'erpFupFinance/990001': { active: true },
    })
    const states = await createFupHubStore({ db }).readItemStates()
    expect([...states.entries()]).toEqual([
      ['990001', { active: true, firstSeenAsOf: AS_OF_1 }],
      ['990002', { active: false, firstSeenAsOf: AS_OF_1 }],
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
    expect(db.docs.get('erpFupItems/990001')).toEqual({ row: { itemId: '990001' }, active: false, missingSinceAsOf: AS_OF_2 })
    expect(db.docs.get('erpFupFinance/990001')).toEqual({ total: 10, active: false })
    for (const operation of db.batches.flat()) expect(operation.options).toEqual({ merge: true })
  })
})
