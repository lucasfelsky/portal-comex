// @vitest-environment jsdom
// Repositório dos preços do FUP por pedido (C4.1). Firestore mockado; dados sintéticos.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockDoc, mockCollection, mockGetDocs, mockGetDoc, mockRunTransaction, mockServerTimestamp, mockCreateAuditEvent, mockAuth, state } =
  vi.hoisted(() => ({
    mockDoc: vi.fn((...args) => ({ path: args.slice(1).join('/') })),
    mockCollection: vi.fn((...args) => ({ collectionPath: args.slice(1).join('/') })),
    mockGetDocs: vi.fn(),
    mockGetDoc: vi.fn(),
    mockRunTransaction: vi.fn(),
    mockServerTimestamp: vi.fn(() => 'SERVER_TIMESTAMP'),
    mockCreateAuditEvent: vi.fn(),
    mockAuth: { currentUser: { uid: 'uid-1' } },
    state: { configured: true },
  }))

vi.mock('../../src/lib/firebase', () => ({
  get isFirebaseConfigured() {
    return state.configured
  },
  get firestore() {
    return state.configured ? {} : null
  },
  auth: mockAuth,
}))

vi.mock('firebase/firestore/lite', () => ({
  collection: (...args) => mockCollection(...args),
  doc: (...args) => mockDoc(...args),
  getDocs: (...args) => mockGetDocs(...args),
  getDoc: (...args) => mockGetDoc(...args),
  runTransaction: (...args) => mockRunTransaction(...args),
  serverTimestamp: (...args) => mockServerTimestamp(...args),
}))

vi.mock('../../src/services/auditRepository', () => ({
  createAuditEvent: (...args) => mockCreateAuditEvent(...args),
}))

import { getControlFupPrices, listControlFupPrices, saveControlFupImport } from '../../src/services/controlFupRepository'
import { CONTROL_FUP_DOC_FIELDS, buildFupPriceDocs } from '../../src/features/controle/fup/fupPrices'

const ADMIN = { name: 'Admin Teste', email: 'admin@sqquimica.com' }

const fupLine = (pedido, overrides = {}) => ({
  pedido: String(pedido),
  po: 'ALFA SEA 901-26',
  sqCode: 'SQ-0001',
  name: 'RESINA OMEGA',
  itemId: `I-${pedido}`,
  poDate: '2026-01-01',
  ncm: '29161290',
  ipiPct: 5,
  iiPct: 10,
  currency: 'USD',
  priceFob: 2.5,
  priceCfr: null,
  ptaxDi: 5.1,
  rowNumber: 2,
  ...overrides,
})

const buildDocs = (pedidos, overrides = {}) => buildFupPriceDocs(pedidos.map((pedido) => fupLine(pedido, overrides)), { importId: 'AAAAAAAAAAAAAAAAAAAA', fileName: 'fup-sintetico.xlsx' }).docs

// Transação falsa sobre um "banco" em memória { 'controlFupPrices/ped-9001': data }.
function fakeFirestore(initial = {}) {
  const store = new Map(Object.entries(initial))
  const sets = []
  mockRunTransaction.mockImplementation(async (_db, callback) => {
    const transaction = {
      get: vi.fn(async (ref) => ({ exists: () => store.has(ref.path), data: () => store.get(ref.path) })),
      set: vi.fn((ref, data) => sets.push({ path: ref.path, data })),
    }
    const out = await callback(transaction)
    for (const entry of sets) store.set(entry.path, entry.data)
    return out
  })
  return { store, sets }
}

beforeEach(() => {
  vi.clearAllMocks()
  state.configured = true
  mockAuth.currentUser = { uid: 'uid-1' }
  mockCreateAuditEvent.mockResolvedValue(undefined)
  window.localStorage.clear()
})

describe('saveControlFupImport (Firestore)', () => {
  it('cria com revision 1, as 9 chaves exatas, serverTimestamp, uid e nome', async () => {
    const { sets } = fakeFirestore()
    const result = await saveControlFupImport(buildDocs([9001, 9002]), { fileName: 'fup-sintetico.xlsx' }, ADMIN)

    expect(result).toMatchObject({ written: 2, created: 2, updated: 0, unchanged: 0, total: 2, failedAt: null, error: null })
    expect(sets.map((entry) => entry.path)).toEqual(['controlFupPrices/ped-9001', 'controlFupPrices/ped-9002'])
    for (const { data } of sets) {
      expect(Object.keys(data).sort()).toEqual([...CONTROL_FUP_DOC_FIELDS].sort())
      expect(data).toMatchObject({
        schemaVersion: 1,
        revision: 1,
        fileName: 'fup-sintetico.xlsx',
        importedAt: 'SERVER_TIMESTAMP',
        importedById: 'uid-1',
        importedByName: 'Admin Teste',
      })
    }
  })

  it('atualiza o pedido que mudou com revision + 1 e não escreve o que não mudou (ignora rowNumber)', async () => {
    const docs = buildDocs([9001, 9002, 9003])
    const { sets } = fakeFirestore({
      'controlFupPrices/ped-9001': { ...docs[0].data, revision: 1, lines: docs[0].data.lines.map((line) => ({ ...line, rowNumber: 77 })) },
      'controlFupPrices/ped-9002': { ...docs[1].data, revision: 4, lines: docs[1].data.lines.map((line) => ({ ...line, priceFob: 9.99 })) },
    })
    const result = await saveControlFupImport(docs, { fileName: 'fup-sintetico.xlsx' }, ADMIN)

    expect(result).toMatchObject({ written: 2, created: 1, updated: 1, unchanged: 1 })
    expect(sets.map((entry) => [entry.path, entry.data.revision])).toEqual([
      ['controlFupPrices/ped-9002', 5],
      ['controlFupPrices/ped-9003', 1],
    ])
  })

  it('reimportar o mesmo arquivo grava 0 e não audita', async () => {
    const docs = buildDocs([9001, 9002])
    const { sets } = fakeFirestore()
    await saveControlFupImport(docs, {}, ADMIN)
    mockCreateAuditEvent.mockClear()
    sets.length = 0
    const again = await saveControlFupImport(docs, {}, ADMIN)
    expect(again).toMatchObject({ written: 0, unchanged: 2 })
    expect(sets).toHaveLength(0)
    expect(mockCreateAuditEvent).not.toHaveBeenCalled()
  })

  it('120 pedidos viram 3 transações (50, 50 e 20) com progresso e o mesmo importId de 20 caracteres', async () => {
    const pedidos = Array.from({ length: 120 }, (_, position) => 9000 + position)
    const { sets } = fakeFirestore()
    const progress = []
    const result = await saveControlFupImport(buildDocs(pedidos), { fileName: 'fup-sintetico.xlsx' }, ADMIN, { onProgress: (value) => progress.push(value) })

    expect(mockRunTransaction).toHaveBeenCalledTimes(3)
    expect(result.written).toBe(120)
    expect(progress).toEqual([
      { done: 50, total: 120 },
      { done: 100, total: 120 },
      { done: 120, total: 120 },
    ])
    expect(result.importId).toMatch(/^[A-Za-z0-9]{20}$/)
    expect(new Set(sets.map((entry) => entry.data.importId))).toEqual(new Set([result.importId]))
  })

  it('aceita importId informado válido e corta fileName em 255 e o nome do usuário em 120', async () => {
    const { sets } = fakeFirestore()
    const result = await saveControlFupImport(buildDocs([9001]), { fileName: 'x'.repeat(300), importId: 'ZZZZZZZZZZ0123456789' }, { name: 'y'.repeat(200) })
    expect(result.importId).toBe('ZZZZZZZZZZ0123456789')
    expect(sets[0].data.fileName).toHaveLength(255)
    expect(sets[0].data.importedByName).toHaveLength(120)
    // importId inválido é trocado por um gerado
    const generated = await saveControlFupImport(buildDocs([9002]), { importId: 'curto' }, ADMIN)
    expect(generated.importId).toMatch(/^[A-Za-z0-9]{20}$/)
  })

  it('doc inválido (101 linhas, id que não bate com o pedido, lista vazia) recusa tudo antes do Firestore', async () => {
    fakeFirestore()
    const valid = buildDocs([9001])
    const tooMany = { id: 'ped-9002', data: { ...valid[0].data, pedido: '9002', lines: Array.from({ length: 101 }, () => valid[0].data.lines[0]) } }
    const wrongId = { id: 'ped-9999', data: { ...valid[0].data, pedido: '9003' } }
    const empty = { id: 'ped-9004', data: { ...valid[0].data, pedido: '9004', lines: [] } }
    for (const bad of [tooMany, wrongId, empty]) {
      await expect(saveControlFupImport([valid[0], bad], {}, ADMIN)).rejects.toMatchObject({ code: 'controlFup/invalid-doc' })
    }
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('falha no 2º lote: devolve failedAt e o erro, e repetir continua dali (o gravado vira "sem mudança")', async () => {
    const pedidos = Array.from({ length: 70 }, (_, position) => 9000 + position)
    const docs = buildDocs(pedidos)
    const { sets } = fakeFirestore()
    const base = mockRunTransaction.getMockImplementation()
    let calls = 0
    mockRunTransaction.mockImplementation(async (...args) => {
      calls += 1
      if (calls === 2) throw Object.assign(new Error('rede caiu'), { code: 'unavailable' })
      return base(...args)
    })
    const first = await saveControlFupImport(docs, {}, ADMIN)
    expect(first).toMatchObject({ written: 50, failedAt: 50 })
    expect(first.error.code).toBe('unavailable')

    mockRunTransaction.mockImplementation(base)
    const second = await saveControlFupImport(docs, {}, ADMIN)
    expect(second).toMatchObject({ written: 20, unchanged: 50, failedAt: null, error: null })
    expect(sets).toHaveLength(70)
  })

  it('auditoria única, só com números (sem pedido, preço, nome de arquivo ou do usuário)', async () => {
    fakeFirestore()
    await saveControlFupImport(buildDocs([9001, 9002]), { fileName: 'fup-secreto.xlsx' }, ADMIN)
    expect(mockCreateAuditEvent).toHaveBeenCalledTimes(1)
    const event = mockCreateAuditEvent.mock.calls[0][0]
    expect(event).toEqual({
      action: 'FUP do DBCorp importado',
      actor: 'Admin Teste',
      target: 'Preços do FUP · 2 pedidos gravados (2 novos, 0 atualizados), 0 sem mudança',
    })
    expect(JSON.stringify(event)).not.toMatch(/9001|9002|2\.5|ped-|secreto|OMEGA/)
  })

  it('falha na auditoria não vira erro; sem usuário autenticado não grava', async () => {
    fakeFirestore()
    mockCreateAuditEvent.mockRejectedValue(new Error('audit down'))
    await expect(saveControlFupImport(buildDocs([9001]), {}, ADMIN)).resolves.toMatchObject({ written: 1 })
    mockAuth.currentUser = null
    await expect(saveControlFupImport(buildDocs([9002]), {}, ADMIN)).rejects.toThrow('Usuário não autenticado')
    expect(mockRunTransaction).toHaveBeenCalledTimes(1)
  })

  it('lista vazia não abre transação', async () => {
    fakeFirestore()
    await expect(saveControlFupImport([], {}, ADMIN)).resolves.toMatchObject({ written: 0, total: 0 })
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })
})

describe('listControlFupPrices e getControlFupPrices (Firestore)', () => {
  const snap = (id, data) => ({ id, data: () => data, exists: () => data !== undefined })

  it('lista normaliza importedAt (Timestamp -> Date), listas e revisão', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        snap('ped-9001', { schemaVersion: 1, revision: 2, pedido: '9001', lines: [fupLine(9001)], importId: 'A', fileName: 'f.xlsx', importedAt: { toDate: () => new Date(2026, 10, 1) }, importedById: 'u', importedByName: 'N' }),
        snap('ped-9002', { pedido: '9002' }),
      ],
    })
    const docs = await listControlFupPrices()
    expect(mockCollection).toHaveBeenCalledWith(expect.anything(), 'controlFupPrices')
    expect(docs[0]).toMatchObject({ id: 'ped-9001', revision: 2, importedAt: new Date(2026, 10, 1), lines: [expect.objectContaining({ priceFob: 2.5 })] })
    expect(docs[1]).toMatchObject({ id: 'ped-9002', revision: 0, lines: [], importedAt: null })
  })

  it('getControlFupPrices lê só os pedidos pedidos (sem repetir, sem inválidos, sem os ausentes)', async () => {
    mockGetDoc.mockImplementation(async (ref) => (ref.path === 'controlFupPrices/ped-9002' ? snap('ped-9002', undefined) : snap(ref.path.split('/')[1], { pedido: ref.path.slice(-4), lines: [fupLine(9001)] })))
    const docs = await getControlFupPrices(['9001', '009001', 'abc', '', '9002', 9003])
    expect(mockGetDoc).toHaveBeenCalledTimes(3)
    expect(mockDoc.mock.calls.map((call) => call[2]).sort()).toEqual(['ped-9001', 'ped-9002', 'ped-9003'])
    expect(docs.map((entry) => entry.id)).toEqual(['ped-9001', 'ped-9003'])
    mockGetDoc.mockClear()
    await expect(getControlFupPrices([])).resolves.toEqual([])
    await expect(getControlFupPrices(null)).resolves.toEqual([])
    expect(mockGetDoc).not.toHaveBeenCalled()
  })
})

describe('fallback localStorage (Firebase não configurado)', () => {
  beforeEach(() => {
    state.configured = false
  })

  it('cria, atualiza com revision + 1, pula o igual, lista e lê só os pedidos pedidos', async () => {
    const created = await saveControlFupImport(buildDocs([9001, 9002]), { fileName: 'fup-sintetico.xlsx' }, ADMIN)
    expect(created).toMatchObject({ written: 2, created: 2 })
    expect((await listControlFupPrices()).map((entry) => [entry.id, entry.revision, entry.importedById])).toEqual([
      ['ped-9001', 1, 'local'],
      ['ped-9002', 1, 'local'],
    ])

    const again = await saveControlFupImport(buildDocs([9001, 9002]), {}, ADMIN)
    expect(again).toMatchObject({ written: 0, unchanged: 2 })

    const changed = await saveControlFupImport(buildDocs([9001], { priceFob: 7 }), {}, ADMIN)
    expect(changed).toMatchObject({ written: 1, updated: 1 })
    const only = await getControlFupPrices(['9001'])
    expect(only).toHaveLength(1)
    expect(only[0]).toMatchObject({ revision: 2, importedAt: expect.any(Date) })
    expect(only[0].lines[0].priceFob).toBe(7)
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('lista vazia e JSON corrompido não quebram', async () => {
    await expect(listControlFupPrices()).resolves.toEqual([])
    window.localStorage.setItem('sq-comex-control-fup', '{nao e json')
    await expect(listControlFupPrices()).resolves.toEqual([])
    window.localStorage.setItem('sq-comex-control-fup', '{"a":1}')
    await expect(getControlFupPrices(['9001'])).resolves.toEqual([])
  })
})
