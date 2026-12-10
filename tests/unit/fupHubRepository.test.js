// Servico do cliente da leitura da FUP pelo ADMB Hub (`fupHubRepository`). Firebase e Firestore sao FALSOS:
// nenhuma rede, nenhum projeto real. Dados SINTETICOS (ids 990001+, pedidos 900001+).
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FUP_CANONICAL_KEYS } from '../../src/features/erp/fupSourcePrecedence.js'

const FINANCIAL_SENTINEL = 'FIN-SENTINEL-REPO-HUB-8842'

// Texto UTF-8 lido como latin1 (o mojibake que o `repairTextEncoding` conserta).
const mojibake = (text) => Buffer.from(text, 'utf8').toString('latin1')

const getDocMock = vi.fn()
const getDocsMock = vi.fn()
const getCallableMock = vi.fn()
const callableMock = vi.fn()

// Carrega o modulo de novo com Firebase "configurado" ou nao (`isFirebaseConfigured` e' constante de modulo).
async function loadRepository({ configured = true, callable = callableMock } = {}) {
  vi.resetModules()
  getCallableMock.mockResolvedValue(callable)
  vi.doMock('../../src/lib/firebase', () => ({
    firestore: configured ? { fake: 'firestore' } : null,
    isFirebaseConfigured: configured,
    getCallable: (...args) => getCallableMock(...args),
  }))
  vi.doMock('firebase/firestore/lite', () => ({
    collection: (_db, name) => ({ collectionName: name }),
    doc: (_db, collectionName, id) => ({ path: `${collectionName}/${id}` }),
    where: (field, op, value) => ({ field, op, value }),
    query: (source, ...clauses) => ({ collectionName: source.collectionName, clauses }),
    getDoc: (...args) => getDocMock(...args),
    getDocs: (...args) => getDocsMock(...args),
  }))
  return import('../../src/services/fupHubRepository.js')
}

function snapshotOf(entries) {
  return { docs: entries.map(({ id, data }) => ({ id, data: () => data })) }
}

function metaSnapshot(data) {
  return { exists: () => data !== null, data: () => data }
}

beforeEach(() => {
  getDocMock.mockReset()
  getDocsMock.mockReset()
  getCallableMock.mockReset()
  callableMock.mockReset()
  callableMock.mockResolvedValue({ data: {} })
})

describe('loadFupHubMeta', () => {
  it('sem Firebase configurado devolve null e nao le nada', async () => {
    const { loadFupHubMeta } = await loadRepository({ configured: false })
    await expect(loadFupHubMeta()).resolves.toBeNull()
    expect(getDocMock).not.toHaveBeenCalled()
  })

  it('le erpFupSync/latest; documento inexistente -> null', async () => {
    const { loadFupHubMeta } = await loadRepository()
    getDocMock.mockResolvedValue(metaSnapshot(null))
    await expect(loadFupHubMeta()).resolves.toBeNull()
    expect(getDocMock).toHaveBeenCalledWith({ path: 'erpFupSync/latest' })
  })

  it('antes da 1a rodada o documento pode ter so o campo da trava: todos os campos vem preenchidos sem undefined', async () => {
    const { loadFupHubMeta } = await loadRepository()
    getDocMock.mockResolvedValue(metaSnapshot({ runningUntil: 1700000000000 }))
    const meta = await loadFupHubMeta()
    expect(meta).toEqual({
      asOf: '',
      lastGoodAsOf: '',
      hubSyncedAt: '',
      lastGoodHubSyncedAt: '',
      hubStatus: '',
      hubReason: '',
      hubItemCount: null,
      activeCount: null,
      inactivatedCount: null,
      outcome: '',
      trigger: '',
      checkedAtMs: null,
      syncedAtMs: null,
    })
    expect(JSON.stringify(meta)).not.toContain('undefined')
  })

  it('documento completo: textos aparados, numeros e timestamps do Firestore convertidos', async () => {
    const { loadFupHubMeta } = await loadRepository()
    getDocMock.mockResolvedValue(
      metaSnapshot({
        asOf: '2099-01-15 08:57:03',
        lastGoodAsOf: ' 2099-01-14 12:30:00 ',
        hubSyncedAt: '2099-01-15 09:03:10',
        lastGoodHubSyncedAt: ' 2099-01-15 09:03:10 ',
        hubStatus: 'ok',
        hubReason: '',
        hubItemCount: 12,
        activeCount: 11,
        inactivatedCount: 1,
        outcome: 'gravado',
        trigger: 'agenda',
        checkedAt: { toMillis: () => 1700000000123 },
        syncedAt: { toMillis: () => 1700000000456 },
        runningUntil: null,
      })
    )
    expect(await loadFupHubMeta()).toEqual({
      asOf: '2099-01-15 08:57:03',
      lastGoodAsOf: '2099-01-14 12:30:00',
      hubSyncedAt: '2099-01-15 09:03:10',
      lastGoodHubSyncedAt: '2099-01-15 09:03:10',
      hubStatus: 'ok',
      hubReason: '',
      hubItemCount: 12,
      activeCount: 11,
      inactivatedCount: 1,
      outcome: 'gravado',
      trigger: 'agenda',
      checkedAtMs: 1700000000123,
      syncedAtMs: 1700000000456,
    })
  })

  it('tipos errados viram vazio/null e o motivo tem o encoding reparado', async () => {
    const { loadFupHubMeta } = await loadRepository()
    getDocMock.mockResolvedValue(
      metaSnapshot({
        asOf: 20990115,
        lastGoodAsOf: { x: 1 },
        hubSyncedAt: 20990115,
        lastGoodHubSyncedAt: { x: 1 },
        hubStatus: 'erro',
        hubReason: mojibake('falha na conexão com o servidor'),
        hubItemCount: '12',
        activeCount: Number.NaN,
        checkedAt: 'ontem',
        syncedAt: { toMillis: () => 'x' },
      })
    )
    const meta = await loadFupHubMeta()
    expect(meta.asOf).toBe('')
    expect(meta.lastGoodAsOf).toBe('')
    expect(meta.hubSyncedAt).toBe('')
    expect(meta.lastGoodHubSyncedAt).toBe('')
    expect(meta.hubReason).toBe('falha na conexão com o servidor')
    expect(meta.hubItemCount).toBeNull()
    expect(meta.activeCount).toBeNull()
    expect(meta.checkedAtMs).toBeNull()
    expect(meta.syncedAtMs).toBeNull()
  })
})

describe('loadFupHubRows', () => {
  const hubItem = (id, row = {}, extra = {}) => ({
    id,
    data: {
      active: true,
      asOf: '2099-01-15 08:57:03',
      row: { itemId: id, pedido: String(Number(id) - 90000), exporter: 'ALFA CHEM', quantityKg: 1250.5, ...row },
      ...extra,
    },
  })

  it('sem Firebase devolve lista vazia', async () => {
    const { loadFupHubRows } = await loadRepository({ configured: false })
    await expect(loadFupHubRows()).resolves.toEqual([])
    expect(getDocsMock).not.toHaveBeenCalled()
  })

  it('consulta erpFupItems com where active == true (campo unico) e devolve so as linhas', async () => {
    const { loadFupHubRows } = await loadRepository()
    getDocsMock.mockResolvedValue(snapshotOf([hubItem('990001'), hubItem('990002')]))
    const rows = await loadFupHubRows()

    expect(getDocsMock).toHaveBeenCalledTimes(1)
    expect(getDocsMock.mock.calls[0][0]).toEqual({
      collectionName: 'erpFupItems',
      clauses: [{ field: 'active', op: '==', value: true }],
    })
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ itemId: '990001', pedido: '900001', exporter: 'ALFA CHEM', quantityKg: 1250.5 })
  })

  it('documento inativo nunca entra, mesmo que a consulta o devolva; documento sem row e ignorado', async () => {
    const { loadFupHubRows } = await loadRepository()
    getDocsMock.mockResolvedValue(
      snapshotOf([
        hubItem('990001'),
        hubItem('990002', {}, { active: false }),
        hubItem('990003', {}, { active: 'true' }),
        { id: '990004', data: { active: true } },
        { id: '990005', data: { active: true, row: 'texto' } },
      ])
    )
    const rows = await loadFupHubRows()
    expect(rows.map((row) => row.itemId)).toEqual(['990001'])
  })

  it('so chaves canonicas: financeiro e chaves estranhas guardadas no documento nao passam', async () => {
    const { loadFupHubRows } = await loadRepository()
    getDocsMock.mockResolvedValue(
      snapshotOf([hubItem('990001', { preco_fob: FINANCIAL_SENTINEL, payment_term: FINANCIAL_SENTINEL, outra: 'x' })])
    )
    const [row] = await loadFupHubRows()
    expect(Object.keys(row).every((key) => FUP_CANONICAL_KEYS.includes(key))).toBe(true)
    expect(JSON.stringify(row)).not.toContain(FINANCIAL_SENTINEL)
  })

  it('texto com encoding reparado, acentos preservados, numeros finitos mantidos e o resto descartado', async () => {
    const { loadFupHubRows } = await loadRepository()
    getDocsMock.mockResolvedValue(
      snapshotOf([
        hubItem('990001', {
          commercialName: mojibake('Ácido Cítrico'),
          origin: 'São Paulo',
          nfNumbers: '700001 / 700002',
          quantityKg: Number.POSITIVE_INFINITY,
          tracking: { nested: true },
        }),
      ])
    )
    const [row] = await loadFupHubRows()
    expect(row.commercialName).toBe('Ácido Cítrico')
    expect(row.origin).toBe('São Paulo')
    expect(row.nfNumbers).toBe('700001 / 700002')
    expect(row).not.toHaveProperty('quantityKg')
    expect(row).not.toHaveProperty('tracking')
  })
})

describe('loadFupPlanilhaRows', () => {
  const sheetItem = (id, asOf, extra = {}) => ({
    id,
    data: { active: true, asOf, row: { itemId: id, status: 'EMBARCADO', ...extra.row }, ...extra.doc },
  })

  it('sem Firebase: sem linhas e sem data', async () => {
    const { loadFupPlanilhaRows } = await loadRepository({ configured: false })
    await expect(loadFupPlanilhaRows()).resolves.toEqual({ rows: [], asOf: '' })
  })

  it('consulta erpFupPlanilha ativa e devolve as linhas (com status) e a data mais recente', async () => {
    const { loadFupPlanilhaRows } = await loadRepository()
    getDocsMock.mockResolvedValue(
      snapshotOf([
        sheetItem('990001', '2099-01-10 09:00:00'),
        sheetItem('990002', '2099-01-12 10:00:00'),
        sheetItem('990003', '2099-01-11 10:00:00', { doc: { active: false } }),
      ])
    )
    const planilha = await loadFupPlanilhaRows()

    expect(getDocsMock.mock.calls[0][0]).toEqual({
      collectionName: 'erpFupPlanilha',
      clauses: [{ field: 'active', op: '==', value: true }],
    })
    expect(planilha.asOf).toBe('2099-01-12 10:00:00')
    expect(planilha.rows.map((row) => [row.itemId, row.status])).toEqual([
      ['990001', 'EMBARCADO'],
      ['990002', 'EMBARCADO'],
    ])
  })

  it('nenhuma planilha guardada: lista vazia e data vazia (sem undefined)', async () => {
    const { loadFupPlanilhaRows } = await loadRepository()
    getDocsMock.mockResolvedValue(snapshotOf([]))
    expect(await loadFupPlanilhaRows()).toEqual({ rows: [], asOf: '' })
  })

  it('documento sem asOf nao quebra a data mais recente', async () => {
    const { loadFupPlanilhaRows } = await loadRepository()
    getDocsMock.mockResolvedValue(
      snapshotOf([sheetItem('990001', undefined), sheetItem('990002', '2099-01-12 10:00:00'), sheetItem('990003', 7)])
    )
    expect((await loadFupPlanilhaRows()).asOf).toBe('2099-01-12 10:00:00')
  })
})

describe('refreshFupHubNow', () => {
  it('chama a callable refreshFupFromHub com timeout longo e SEM forceDrop por padrao', async () => {
    callableMock.mockResolvedValue({
      data: { outcome: 'gravado', asOf: '2099-01-15 08:57:03', dataAsOf: '2099-01-15 08:58:30', counts: { read: 3 } },
    })
    const { refreshFupHubNow, FUP_HUB_REFRESH_CALLABLE_TIMEOUT_MS } = await loadRepository()
    const result = await refreshFupHubNow()

    expect(getCallableMock).toHaveBeenCalledWith('refreshFupFromHub', { timeout: FUP_HUB_REFRESH_CALLABLE_TIMEOUT_MS })
    expect(FUP_HUB_REFRESH_CALLABLE_TIMEOUT_MS).toBeGreaterThan(120000)
    expect(callableMock).toHaveBeenCalledTimes(1)
    expect(callableMock).toHaveBeenCalledWith({})
    expect(result).toEqual({
      outcome: 'gravado',
      asOf: '2099-01-15 08:57:03',
      dataAsOf: '2099-01-15 08:58:30',
      counts: { read: 3 },
    })
  })

  it('forceDrop so e enviado quando for exatamente true; force idem', async () => {
    const { refreshFupHubNow } = await loadRepository()
    await refreshFupHubNow({ forceDrop: true })
    expect(callableMock).toHaveBeenLastCalledWith({ forceDrop: true })
    await refreshFupHubNow({ force: true, forceDrop: true })
    expect(callableMock).toHaveBeenLastCalledWith({ force: true, forceDrop: true })
    for (const value of ['true', 1, {}, [], null, undefined, false]) {
      callableMock.mockClear()
      await refreshFupHubNow({ forceDrop: value, force: value })
      expect(callableMock).toHaveBeenLastCalledWith({})
    }
  })

  it('resposta vazia ou malformada vira { outcome: "", asOf: "", dataAsOf: "", counts: null }', async () => {
    const { refreshFupHubNow } = await loadRepository()
    for (const response of [undefined, null, {}, { data: null }, { data: { outcome: 7, asOf: 8, dataAsOf: 9, counts: 'x' } }]) {
      callableMock.mockResolvedValueOnce(response)
      expect(await refreshFupHubNow()).toEqual({ outcome: '', asOf: '', dataAsOf: '', counts: null })
    }
  })

  it('sem Firebase ou sem callable: erro claro e nenhuma chamada', async () => {
    const off = await loadRepository({ configured: false })
    await expect(off.refreshFupHubNow()).rejects.toThrow('Firebase não configurado')
    const noCallable = await loadRepository({ callable: null })
    await expect(noCallable.refreshFupHubNow()).rejects.toThrow('Firebase não configurado')
    expect(callableMock).not.toHaveBeenCalled()
  })

  it('erro da callable propaga (o modal mostra a mensagem amigavel)', async () => {
    const { refreshFupHubNow } = await loadRepository()
    callableMock.mockRejectedValue(Object.assign(new Error('x'), { code: 'functions/permission-denied' }))
    await expect(refreshFupHubNow()).rejects.toMatchObject({ code: 'functions/permission-denied' })
  })
})

describe('storeFupPlanilhaRows e utilitarios', () => {
  const sheetRow = (index, extra = {}) => ({
    itemId: String(990000 + index),
    pedido: 900000 + index,
    status: 'EMBARCADO',
    exporter: 'ALFA CHEM',
    quantityKg: 1250.5,
    rowNumber: index + 1,
    ...extra,
  })

  it('formatLocalAsOf: hora local por getters, com zeros a esquerda, sem fuso nem ISO', async () => {
    const { formatLocalAsOf } = await loadRepository()
    expect(formatLocalAsOf(new Date(2099, 0, 5, 8, 7, 9))).toBe('2099-01-05 08:07:09')
    expect(formatLocalAsOf(new Date(2099, 11, 31, 23, 59, 59))).toBe('2099-12-31 23:59:59')
  })

  it('pickFupPlanilhaRows: so chaves canonicas e valores simples (sem rowNumber nem financeiro)', async () => {
    const { pickFupPlanilhaRows } = await loadRepository()
    const picked = pickFupPlanilhaRows([
      sheetRow(1, {
        preco_fob: FINANCIAL_SENTINEL,
        'PREÇO FOB': FINANCIAL_SENTINEL,
        paymentTerm: FINANCIAL_SENTINEL,
        tracking: { nested: FINANCIAL_SENTINEL },
        origin: undefined,
      }),
      null,
      'texto',
    ])
    expect(picked).toHaveLength(1)
    expect(Object.keys(picked[0]).every((key) => FUP_CANONICAL_KEYS.includes(key))).toBe(true)
    expect(picked[0]).toMatchObject({ itemId: '990001', pedido: 900001, status: 'EMBARCADO', quantityKg: 1250.5 })
    expect(JSON.stringify(picked)).not.toContain(FINANCIAL_SENTINEL)
    expect(picked[0]).not.toHaveProperty('rowNumber')
    expect(picked[0]).not.toHaveProperty('tracking')
    expect(picked[0]).not.toHaveProperty('origin')
  })

  it('envia importId, asOf local e so as linhas canonicas para a callable storeFupPlanilhaRows', async () => {
    callableMock.mockResolvedValue({ data: { stored: 2, inactivated: 0, discardedInvalid: 0, duplicates: 0 } })
    const { storeFupPlanilhaRows, FUP_PLANILHA_CALLABLE_TIMEOUT_MS } = await loadRepository()
    const result = await storeFupPlanilhaRows(
      [sheetRow(1, { preco_fob: FINANCIAL_SENTINEL }), sheetRow(2)],
      { now: new Date(2099, 0, 16, 10, 30, 0) }
    )

    expect(getCallableMock).toHaveBeenCalledWith('storeFupPlanilhaRows', { timeout: FUP_PLANILHA_CALLABLE_TIMEOUT_MS })
    expect(callableMock).toHaveBeenCalledTimes(1)
    const [payload] = callableMock.mock.calls[0]
    expect(Object.keys(payload).sort()).toEqual(['asOf', 'importId', 'rows'])
    expect(payload.asOf).toBe('2099-01-16 10:30:00')
    expect(payload.importId).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
    expect(payload.rows).toHaveLength(2)
    expect(JSON.stringify(payload)).not.toContain(FINANCIAL_SENTINEL)
    expect(result).toEqual({ stored: 2, inactivated: 0, discardedInvalid: 0, duplicates: 0 })
  })

  it('cada importacao tem um importId novo', async () => {
    const { storeFupPlanilhaRows } = await loadRepository()
    await storeFupPlanilhaRows([sheetRow(1)])
    await storeFupPlanilhaRows([sheetRow(1)])
    expect(callableMock.mock.calls[0][0].importId).not.toBe(callableMock.mock.calls[1][0].importId)
  })

  it('sem Firebase, sem linhas ou sem callable: devolve null e nao envia nada', async () => {
    const off = await loadRepository({ configured: false })
    await expect(off.storeFupPlanilhaRows([sheetRow(1)])).resolves.toBeNull()
    const empty = await loadRepository()
    await expect(empty.storeFupPlanilhaRows([])).resolves.toBeNull()
    await expect(empty.storeFupPlanilhaRows(undefined)).resolves.toBeNull()
    await expect(empty.storeFupPlanilhaRows([null, 'x'])).resolves.toBeNull()
    const noCallable = await loadRepository({ callable: null })
    await expect(noCallable.storeFupPlanilhaRows([sheetRow(1)])).resolves.toBeNull()
    expect(callableMock).not.toHaveBeenCalled()
  })

  it('erro da callable propaga (a pagina so avisa: nao derruba o save da referencia)', async () => {
    const { storeFupPlanilhaRows } = await loadRepository()
    callableMock.mockRejectedValue(Object.assign(new Error('x'), { code: 'functions/unavailable' }))
    await expect(storeFupPlanilhaRows([sheetRow(1)])).rejects.toMatchObject({ code: 'functions/unavailable' })
  })
})

describe('arquivo do servico', () => {
  // Sem os comentarios (o codigo nao tem literal com '//'): so o que executa conta.
  const source = fs
    .readFileSync(path.resolve(process.cwd(), 'src/services/fupHubRepository.js'), 'utf8')
    .replace(/(^|\s)\/\/[^\n]*/g, '$1')

  it('nunca le o financeiro, nao usa toISOString nem escreve no Firestore', () => {
    expect(source).not.toMatch(/erpFupFinance/)
    expect(source).not.toMatch(/\btoISOString\b|\btoJSON\b/)
    expect(source).not.toMatch(/\b(setDoc|updateDoc|addDoc|deleteDoc|writeBatch|runTransaction)\b/)
    expect(source).not.toMatch(/['"`]processes['"`/]/)
  })
})
