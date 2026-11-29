// @vitest-environment jsdom
// Repositorio das tarifas do Controle (C1): payload exato, revisao, id, seed e fallback localStorage.
// OBRIGATORIO mockar Firebase e o audit: sem isso um teste que escapasse falaria com o projeto real.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockDoc, mockCollection, mockGetDocs, mockRunTransaction, mockServerTimestamp, mockBatch, mockCreateAuditEvent, mockAuth, state } =
  vi.hoisted(() => ({
    mockDoc: vi.fn((...args) => ({ path: args.slice(1).join('/') })),
    mockCollection: vi.fn((...args) => ({ collectionPath: args.slice(1).join('/') })),
    mockGetDocs: vi.fn(),
    mockRunTransaction: vi.fn(),
    mockServerTimestamp: vi.fn(() => 'SERVER_TIMESTAMP'),
    mockBatch: { set: vi.fn(), commit: vi.fn() },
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
  runTransaction: (...args) => mockRunTransaction(...args),
  serverTimestamp: (...args) => mockServerTimestamp(...args),
  writeBatch: () => mockBatch,
}))

vi.mock('../../src/services/auditRepository', () => ({
  createAuditEvent: (...args) => mockCreateAuditEvent(...args),
}))

import { syntheticPreviousValues, syntheticSeedEntries, syntheticValues } from './controlTariffsSynthetic'
import {
  CONTROL_TARIFF_REVISION_CONFLICT_CODE,
  CONTROL_TARIFF_SEED_NOT_EMPTY_CODE,
  listControlTariffs,
  saveControlTariff,
  seedControlTariffs,
} from '../../src/services/controlTariffsRepository'

const ADMIN = { name: 'Admin Teste', email: 'admin@sqquimica.com', role: 'admin' }

function docSnapshot(id, data) {
  return { id, data: () => data }
}

// Transacao falsa: `existing` = dado atual do doc (undefined = nao existe).
function fakeTransaction(existing) {
  const transaction = {
    get: vi.fn(async () => ({ exists: () => existing !== undefined, data: () => existing })),
    set: vi.fn(),
  }
  mockRunTransaction.mockImplementation(async (_db, callback) => callback(transaction))
  return transaction
}

beforeEach(() => {
  vi.clearAllMocks()
  state.configured = true
  mockAuth.currentUser = { uid: 'uid-1' }
  mockCreateAuditEvent.mockResolvedValue(undefined)
  mockBatch.commit.mockResolvedValue(undefined)
  window.localStorage.clear()
})

describe('listControlTariffs (Firestore)', () => {
  it('le a colecao controlTariffs e ordena por tabela e vigencia (mais nova primeiro)', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        docSnapshot('despachante_2020-01-01', { revision: 1, table: 'despachante', validFrom: '2020-01-01', values: { brokerFeeBrl: 1 } }),
        docSnapshot('itapoa_2020-01-01', { revision: 1, table: 'itapoa', validFrom: '2020-01-01', values: {} }),
        docSnapshot('itapoa_2026-07-01', {
          revision: 3,
          table: 'itapoa',
          validFrom: '2026-07-01',
          values: { minimumBrl: 101 },
          note: 'Nota',
          updatedAt: { toDate: () => new Date(2026, 10, 27) },
          updatedByName: 'Admin',
        }),
      ],
    })

    const tariffs = await listControlTariffs()

    expect(mockCollection).toHaveBeenCalledWith({}, 'controlTariffs')
    expect(tariffs.map((tariff) => tariff.id)).toEqual(['itapoa_2026-07-01', 'itapoa_2020-01-01', 'despachante_2020-01-01'])
    expect(tariffs[0]).toMatchObject({ revision: 3, note: 'Nota', updatedByName: 'Admin' })
    expect(tariffs[0].updatedAt).toBeInstanceOf(Date)
  })

  it('doc com shape inesperado vira campos vazios em vez de quebrar', async () => {
    mockGetDocs.mockResolvedValue({ docs: [docSnapshot('x', { values: 'lixo' })] })
    const [tariff] = await listControlTariffs()
    expect(tariff).toMatchObject({ id: 'x', revision: 0, table: '', validFrom: '', values: {}, note: '' })
  })
})

describe('saveControlTariff (Firestore)', () => {
  const input = {
    table: 'itapoa',
    validFrom: '2026-07-01',
    values: { storagePctCif: '1,50%', minimumBrl: '101,00', containerPickupBrl: 102, weighingBrl: 103 },
    note: '  vigente  ',
  }

  it('cria com revision 1, id table_validFrom, doc inteiro e autoria do servidor', async () => {
    const transaction = fakeTransaction(undefined)

    const result = await saveControlTariff(input, { expectedRevision: 0 }, ADMIN)

    expect(result).toEqual({ id: 'itapoa_2026-07-01', revision: 1 })
    expect(mockDoc).toHaveBeenCalledWith({}, 'controlTariffs', 'itapoa_2026-07-01')
    expect(transaction.set).toHaveBeenCalledTimes(1)
    expect(transaction.set.mock.calls[0][0]).toEqual({ path: 'controlTariffs/itapoa_2026-07-01' })
    // Sem merge (3o argumento ausente) e payload exato: 9 chaves permitidas pelas rules.
    expect(transaction.set.mock.calls[0]).toHaveLength(2)
    expect(transaction.set.mock.calls[0][1]).toEqual({
      schemaVersion: 1,
      revision: 1,
      table: 'itapoa',
      validFrom: '2026-07-01',
      values: { storagePctCif: 1.5, minimumBrl: 101, containerPickupBrl: 102, weighingBrl: 103 },
      note: 'vigente',
      updatedAt: 'SERVER_TIMESTAMP',
      updatedById: 'uid-1',
      updatedByName: 'Admin Teste',
    })
    expect(mockCreateAuditEvent).toHaveBeenCalledTimes(1)
  })

  it('atualiza com expectedRevision + 1 e omite note quando vazia', async () => {
    const transaction = fakeTransaction({ revision: 2 })

    const result = await saveControlTariff({ ...input, note: '' }, { expectedRevision: 2 }, ADMIN)

    expect(result.revision).toBe(3)
    const payload = transaction.set.mock.calls[0][1]
    expect(payload.revision).toBe(3)
    expect('note' in payload).toBe(false)
  })

  it('revisao defasada lanca revision-conflict e nao grava nem audita', async () => {
    const transaction = fakeTransaction({ revision: 5 })

    await expect(saveControlTariff(input, { expectedRevision: 2 }, ADMIN)).rejects.toMatchObject({
      code: CONTROL_TARIFF_REVISION_CONFLICT_CODE,
    })
    expect(transaction.set).not.toHaveBeenCalled()
    expect(mockCreateAuditEvent).not.toHaveBeenCalled()
  })

  it('criar sobre vigencia que ja existe (expectedRevision 0, doc com revision) tambem e conflito', async () => {
    fakeTransaction({ revision: 1 })
    await expect(saveControlTariff(input, { expectedRevision: 0 }, ADMIN)).rejects.toMatchObject({
      code: CONTROL_TARIFF_REVISION_CONFLICT_CODE,
    })
  })

  it('recusa entrada invalida antes de tocar o Firestore', async () => {
    await expect(saveControlTariff({ ...input, table: 'x' }, { expectedRevision: 0 }, ADMIN)).rejects.toThrow()
    await expect(saveControlTariff({ ...input, validFrom: '2026-02-30' }, { expectedRevision: 0 }, ADMIN)).rejects.toThrow()
    await expect(
      saveControlTariff({ ...input, values: { storagePctCif: 'abc' } }, { expectedRevision: 0 }, ADMIN)
    ).rejects.toThrow()
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('sem usuario autenticado nao grava', async () => {
    mockAuth.currentUser = null
    await expect(saveControlTariff(input, { expectedRevision: 0 }, ADMIN)).rejects.toThrow(/autenticado/)
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('falha na auditoria nao vira erro (melhor-esforco)', async () => {
    fakeTransaction(undefined)
    mockCreateAuditEvent.mockRejectedValue(new Error('audit down'))
    await expect(saveControlTariff(input, { expectedRevision: 0 }, ADMIN)).resolves.toMatchObject({ revision: 1 })
  })

  it('propaga o erro do Firestore (permission-denied) sem engolir', async () => {
    const denied = Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' })
    mockRunTransaction.mockRejectedValue(denied)
    await expect(saveControlTariff(input, { expectedRevision: 0 }, ADMIN)).rejects.toBe(denied)
  })
})

describe('seedControlTariffs (Firestore)', () => {
  it('cria as 9 vigencias do arquivo com ids deterministicos table_validFrom', async () => {
    mockGetDocs.mockResolvedValue({ docs: [] })

    const result = await seedControlTariffs(syntheticSeedEntries(), ADMIN)

    expect(result).toEqual({ created: 9 })
    expect(mockBatch.set).toHaveBeenCalledTimes(9)
    expect(mockBatch.commit).toHaveBeenCalledTimes(1)

    const written = Object.fromEntries(mockBatch.set.mock.calls.map(([ref, data]) => [ref.path, data]))
    expect(Object.keys(written).sort()).toEqual([
      'controlTariffs/cambio_2020-01-01',
      'controlTariffs/despachante_2020-01-01',
      'controlTariffs/itapoaDg_2020-01-01',
      'controlTariffs/itapoaDg_2026-07-01',
      'controlTariffs/itapoa_2020-01-01',
      'controlTariffs/itapoa_2026-07-01',
      'controlTariffs/nvtBarraDoRio_2020-01-01',
      'controlTariffs/nvtPoly_2020-01-01',
      'controlTariffs/tributos_2020-01-01',
    ])
    expect(written['controlTariffs/itapoa_2026-07-01'].values).toEqual(syntheticValues('itapoa'))
    expect(written['controlTariffs/itapoa_2020-01-01'].values).toEqual(syntheticPreviousValues('itapoa'))
    expect(written['controlTariffs/nvtPoly_2020-01-01'].values).toEqual(syntheticValues('nvtPoly'))
    for (const data of Object.values(written)) {
      expect(data).toMatchObject({ schemaVersion: 1, revision: 1, updatedAt: 'SERVER_TIMESTAMP', updatedById: 'uid-1' })
      expect(Object.keys(data).sort()).toEqual(
        ['revision', 'schemaVersion', 'table', 'updatedAt', 'updatedById', 'updatedByName', 'validFrom', 'values'].sort()
      )
    }
  })

  it('recusa com a colecao nao vazia e nao grava', async () => {
    mockGetDocs.mockResolvedValue({ docs: [docSnapshot('itapoa_2026-07-01', {})] })

    await expect(
      seedControlTariffs(syntheticSeedEntries(), ADMIN)
    ).rejects.toMatchObject({ code: CONTROL_TARIFF_SEED_NOT_EMPTY_CODE })
    expect(mockBatch.set).not.toHaveBeenCalled()
    expect(mockBatch.commit).not.toHaveBeenCalled()
  })

  it('exige lista nao vazia, sem repeticao e com entradas validas (nao toca o Firestore)', async () => {
    await expect(seedControlTariffs([], ADMIN)).rejects.toThrow(/Nenhuma vigência/)
    await expect(seedControlTariffs(null, ADMIN)).rejects.toThrow()
    const entries = syntheticSeedEntries()
    await expect(seedControlTariffs([entries[0], entries[0]], ADMIN)).rejects.toThrow(/repetidas/)
    await expect(seedControlTariffs([{ ...entries[0], validFrom: 'x' }], ADMIN)).rejects.toThrow()
    await expect(seedControlTariffs([{ ...entries[0], values: {} }], ADMIN)).rejects.toThrow()
    expect(mockGetDocs).not.toHaveBeenCalled()
    expect(mockBatch.commit).not.toHaveBeenCalled()
  })
})

describe('fallback localStorage (Firebase nao configurado)', () => {
  beforeEach(() => {
    state.configured = false
  })

  it('seed grava no localStorage, list le ordenado e o seed e recusado na segunda vez', async () => {
    const result = await seedControlTariffs(syntheticSeedEntries(), ADMIN)
    expect(result.created).toBe(9)
    expect(JSON.parse(window.localStorage.getItem('sq-comex-control-tariffs'))).toHaveLength(9)

    const tariffs = await listControlTariffs()
    expect(tariffs).toHaveLength(9)
    expect(tariffs[0]).toMatchObject({ table: 'cambio' })
    expect(tariffs.filter((tariff) => tariff.table === 'itapoa').map((tariff) => tariff.validFrom)).toEqual([
      '2026-07-01',
      '2020-01-01',
    ])

    await expect(
      seedControlTariffs(syntheticSeedEntries(), ADMIN)
    ).rejects.toMatchObject({ code: CONTROL_TARIFF_SEED_NOT_EMPTY_CODE })
    expect(mockGetDocs).not.toHaveBeenCalled()
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('save respeita a trava de revisao e incrementa', async () => {
    const entry = { table: 'despachante', validFrom: '2026-07-01', values: { brokerFeeBrl: 100, siscomexMinBrl: 50 } }

    await expect(saveControlTariff(entry, { expectedRevision: 0 }, ADMIN)).resolves.toEqual({
      id: 'despachante_2026-07-01',
      revision: 1,
    })
    await expect(saveControlTariff(entry, { expectedRevision: 0 }, ADMIN)).rejects.toMatchObject({
      code: CONTROL_TARIFF_REVISION_CONFLICT_CODE,
    })
    await expect(
      saveControlTariff({ ...entry, values: { brokerFeeBrl: 120, siscomexMinBrl: 50 } }, { expectedRevision: 1 }, ADMIN)
    ).resolves.toMatchObject({ revision: 2 })

    const [stored] = await listControlTariffs()
    expect(stored).toMatchObject({ revision: 2, values: { brokerFeeBrl: 120, siscomexMinBrl: 50 }, updatedById: 'local' })
  })

  it('lista vazia e JSON corrompido nao quebram', async () => {
    expect(await listControlTariffs()).toEqual([])
    window.localStorage.setItem('sq-comex-control-tariffs', '{nao e json')
    expect(await listControlTariffs()).toEqual([])
  })
})
