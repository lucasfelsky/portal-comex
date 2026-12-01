// @vitest-environment jsdom
// Repositorio dos controles (C2): leitura, PTAX de compra e atualizacao do PTAX. Firestore mockado; dados sinteticos.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockDoc, mockCollection, mockQuery, mockWhere, mockGetDocs, mockGetDoc, mockRunTransaction, mockServerTimestamp, mockCreateAuditEvent, mockPtaxRates, mockAuth, state } =
  vi.hoisted(() => ({
    mockQuery: vi.fn((...args) => ({ queryOf: args })),
    mockWhere: vi.fn((...args) => ({ whereOf: args })),
    mockDoc: vi.fn((...args) => ({ path: args.slice(1).join('/') })),
    mockCollection: vi.fn((...args) => ({ collectionPath: args.slice(1).join('/') })),
    mockGetDocs: vi.fn(),
    mockGetDoc: vi.fn(),
    mockRunTransaction: vi.fn(),
    mockServerTimestamp: vi.fn(() => 'SERVER_TIMESTAMP'),
    mockCreateAuditEvent: vi.fn(),
    mockPtaxRates: vi.fn(),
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
  query: (...args) => mockQuery(...args),
  where: (...args) => mockWhere(...args),
  doc: (...args) => mockDoc(...args),
  getDocs: (...args) => mockGetDocs(...args),
  getDoc: (...args) => mockGetDoc(...args),
  runTransaction: (...args) => mockRunTransaction(...args),
  serverTimestamp: (...args) => mockServerTimestamp(...args),
}))

vi.mock('../../src/services/auditRepository', () => ({
  createAuditEvent: (...args) => mockCreateAuditEvent(...args),
}))

vi.mock('../../src/services/exchangeRatesRepository', () => ({
  getDailyPtaxRates: (...args) => mockPtaxRates(...args),
}))

import {
  CONTROL_HISTORIC_READONLY_CODE,
  CONTROL_NOT_FOUND_CODE,
  CONTROL_REVISION_CONFLICT_CODE,
  getControl,
  listControls,
  resolvePtax,
  updateControlPtax,
} from '../../src/services/controlsRepository'

const ADMIN = { name: 'Admin Teste', email: 'admin@sqquimica.com' }
const CREATED = { seconds: 100, nanoseconds: 0, toDate: () => new Date(2026, 0, 1) }

const controlData = (overrides = {}) => ({
  schemaVersion: 1,
  revision: 3,
  processId: 'proc-1',
  processRef: 'ACME TESTE 001-26',
  status: 'andamento',
  kind: 'FCL',
  items: [],
  source: 'portal',
  ptax: { rate: 5, quotedAt: null, source: 'bcb', marginPct: 10 },
  createdAt: CREATED,
  createdById: 'uid-0',
  updatedAt: { toDate: () => new Date(2026, 5, 1) },
  updatedById: 'uid-0',
  updatedByName: 'Fulano',
  ...overrides,
})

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
  window.localStorage.clear()
})

describe('listControls / getControl (Firestore)', () => {
  it('le a colecao controls e normaliza datas, listas e revisao', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        { id: 'proc-1', data: () => controlData() },
        { id: 'hist-x', data: () => ({ processId: null, revision: 'x', items: 'lixo' }) },
      ],
    })

    const controls = await listControls()

    expect(mockCollection).toHaveBeenCalledWith({}, 'controls')
    expect(controls).toHaveLength(2)
    expect(controls[0]).toMatchObject({ id: 'proc-1', revision: 3 })
    expect(controls[0].createdAt).toBeInstanceOf(Date)
    expect(controls[0].updatedAt).toBeInstanceOf(Date)
    expect(controls[1]).toMatchObject({ id: 'hist-x', revision: 0, items: [], packingList: [], operationalCosts: [], createdAt: null })
  })

  it('getControl: existente, inexistente e id invalido', async () => {
    mockGetDoc.mockResolvedValueOnce({ exists: () => true, id: 'proc-1', data: () => controlData() })
    expect(await getControl('proc-1')).toMatchObject({ id: 'proc-1', processRef: 'ACME TESTE 001-26' })
    expect(mockDoc).toHaveBeenCalledWith({}, 'controls', 'proc-1')

    mockGetDoc.mockResolvedValueOnce({ exists: () => false })
    expect(await getControl('nao-existe')).toBeNull()
    expect(await getControl('')).toBeNull()
    expect(await getControl(undefined)).toBeNull()
  })
})

describe('updateControlPtax (Firestore)', () => {
  const ptax = { rate: 5.5, quotedAt: '2026-11-26', source: 'bcb', marginPct: 10 }

  it('grava o doc inteiro com revision + 1, serverTimestamp e createdAt preservado', async () => {
    const existing = controlData()
    const transaction = fakeTransaction(existing)

    const result = await updateControlPtax('proc-1', ptax, { expectedRevision: 3 }, ADMIN)

    expect(result).toEqual({ revision: 4 })
    expect(transaction.set).toHaveBeenCalledTimes(2) // controle + registro do histórico (C9)
    expect(transaction.set.mock.calls[0]).toHaveLength(2) // sem merge
    expect(transaction.set.mock.calls[0][0]).toEqual({ path: 'controls/proc-1' })
    expect(transaction.set.mock.calls[0][1]).toEqual({
      ...existing,
      ptax,
      revision: 4,
      updatedAt: 'SERVER_TIMESTAMP',
      updatedById: 'uid-1',
      updatedByName: 'Admin Teste',
    })
    expect(transaction.set.mock.calls[0][1].createdAt).toBe(CREATED)
    expect(mockCreateAuditEvent).toHaveBeenCalledTimes(1)
  })

  it('recusa historico (id hist-) ANTES de chamar o Firestore', async () => {
    await expect(updateControlPtax('hist-aba-1', ptax, { expectedRevision: 1 }, ADMIN)).rejects.toMatchObject({
      code: CONTROL_HISTORIC_READONLY_CODE,
    })
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('recusa doc com processId nulo (historico fora do padrao de id)', async () => {
    fakeTransaction(controlData({ processId: null }))
    await expect(updateControlPtax('outro-id', ptax, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({
      code: CONTROL_HISTORIC_READONLY_CODE,
    })
  })

  it('revisao defasada -> control/revision-conflict, sem gravar', async () => {
    const transaction = fakeTransaction(controlData({ revision: 5 }))
    await expect(updateControlPtax('proc-1', ptax, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({
      code: CONTROL_REVISION_CONFLICT_CODE,
    })
    expect(transaction.set).not.toHaveBeenCalled()
    expect(mockCreateAuditEvent).not.toHaveBeenCalled()
  })

  it('controle inexistente, PTAX invalido e usuario nao autenticado', async () => {
    fakeTransaction(undefined)
    await expect(updateControlPtax('proc-1', ptax, { expectedRevision: 0 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_NOT_FOUND_CODE })
    await expect(updateControlPtax('proc-1', { ...ptax, rate: 0 }, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({
      code: 'control/invalid-ptax',
    })
    await expect(updateControlPtax('proc-1', { ...ptax, source: 'x' }, { expectedRevision: 3 }, ADMIN)).rejects.toThrow()
    mockAuth.currentUser = null
    await expect(updateControlPtax('proc-1', ptax, { expectedRevision: 3 }, ADMIN)).rejects.toThrow(/autenticado/)
  })

  it('falha na auditoria nao vira erro', async () => {
    fakeTransaction(controlData())
    mockCreateAuditEvent.mockRejectedValue(new Error('audit down'))
    await expect(updateControlPtax('proc-1', ptax, { expectedRevision: 3 }, ADMIN)).resolves.toEqual({ revision: 4 })
  })
})

describe('resolvePtax (PTAX de compra do Banco Central)', () => {
  it('usa usd.buy (nao o sell)', async () => {
    mockPtaxRates.mockResolvedValue({ usd: { buy: 5, sell: 9, quotedAt: '2026-11-26 13:00' } })
    expect(await resolvePtax()).toEqual({ rate: 5, quotedAt: '2026-11-26 13:00', source: 'bcb' })
  })

  it('sem usd.buy valido -> erro claro', async () => {
    for (const rates of [{ usd: { sell: 9 } }, { usd: { buy: 0 } }, { eur: { buy: 5 } }, null]) {
      mockPtaxRates.mockResolvedValue(rates)
      await expect(resolvePtax()).rejects.toMatchObject({ code: 'control/ptax-unavailable' })
    }
  })
})

describe('fallback localStorage (Firebase nao configurado)', () => {
  beforeEach(() => {
    state.configured = false
  })

  it('lista, le e atualiza o PTAX respeitando historico e revisao', async () => {
    window.localStorage.setItem(
      'sq-comex-controls',
      JSON.stringify([
        { id: 'proc-1', ...controlData({ createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' }) },
        { id: 'hist-a', processId: null, revision: 1 },
      ])
    )
    expect(await listControls()).toHaveLength(2)
    expect(await getControl('hist-a')).toMatchObject({ id: 'hist-a' })
    expect(await getControl('zzz')).toBeNull()

    const ptax = { rate: 6, quotedAt: null, source: 'manual', marginPct: 5 }
    await expect(updateControlPtax('proc-1', ptax, { expectedRevision: 1 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_REVISION_CONFLICT_CODE })
    await expect(updateControlPtax('proc-2', ptax, { expectedRevision: 1 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_NOT_FOUND_CODE })
    await expect(updateControlPtax('proc-1', ptax, { expectedRevision: 3 }, ADMIN)).resolves.toEqual({ revision: 4 })
    expect((await getControl('proc-1')).ptax).toEqual(ptax)
  })

  it('lista vazia e JSON corrompido nao quebram', async () => {
    expect(await listControls()).toEqual([])
    window.localStorage.setItem('sq-comex-controls', '{nao e json')
    expect(await listControls()).toEqual([])
  })
})

// ---- C3: createControlFromProcess e updateControl ----
import {
  CONTROL_ALREADY_EXISTS_CODE,
  CONTROL_INVALID_PATCH_CODE,
  CONTROL_INVALID_PROCESS_ID_CODE,
  createControlFromProcess,
  updateControl,
  createImportedControls,
  updateControlEdits,
  updateControlDeadlines,
} from '../../src/services/controlsRepository'

const newControl = (overrides = {}) => ({
  schemaVersion: 1,
  processId: 'proc-9',
  processRef: 'TESTE FCL 001-26',
  status: 'andamento',
  kind: 'FCL',
  dangerousGoods: false,
  incoterm: 'FOB',
  pod: 'ITAPOA',
  items: [{ id: 'c-i1', order: 0, processItemId: 'i1', po: '1001', description: 'PROD A', qtyKg: 1000, source: 'chegadas' }],
  draft: { etd: '2030-03-11', eta: '2030-04-20', pod: 'ITAPOA', containers: 1 },
  packingList: [{ id: 'p1', po: '1001', netKg: null, grossKg: null, pkgs: null, plt: null, cbm: null }],
  operationalCosts: [{ key: 'iof', label: 'IOF (3,5%)', currency: 'USD', basis: 'shipment', value: null }],
  insurance: { mode: 'auto' },
  tariffs: {},
  source: 'portal',
  ...overrides,
})

describe('createControlFromProcess (Firestore)', () => {
  it('grava as chaves exatas com revision 1, serverTimestamp e uid, e omite opcionais vazios', async () => {
    const transaction = fakeTransaction(undefined)
    const input = newControl({ incoterm: '', pod: null, notes: undefined })

    const result = await createControlFromProcess(input, ADMIN)

    expect(result).toEqual({ id: 'proc-9', revision: 1 })
    expect(mockDoc).toHaveBeenCalledWith({}, 'controls', 'proc-9')
    const written = transaction.set.mock.calls[0][1]
    expect(transaction.set.mock.calls[0]).toHaveLength(2)
    expect(written).toMatchObject({
      schemaVersion: 1,
      processId: 'proc-9',
      status: 'andamento',
      source: 'portal',
      revision: 1,
      createdAt: 'SERVER_TIMESTAMP',
      updatedAt: 'SERVER_TIMESTAMP',
      createdById: 'uid-1',
      updatedById: 'uid-1',
      createdByName: 'Admin Teste',
      updatedByName: 'Admin Teste',
    })
    // as rules aceitam ausencia, nao null: nenhuma chave opcional vazia pode ser gravada
    expect('incoterm' in written).toBe(false)
    expect('pod' in written).toBe(false)
    expect('notes' in written).toBe(false)
    expect(Object.values(written).includes(null)).toBe(false)
    expect(Object.keys(written).sort()).toEqual(
      [
        'schemaVersion', 'processId', 'processRef', 'status', 'kind', 'dangerousGoods', 'items', 'draft', 'packingList',
        'operationalCosts', 'insurance', 'tariffs', 'source', 'revision', 'createdAt', 'createdById', 'createdByName',
        'updatedAt', 'updatedById', 'updatedByName',
      ].sort()
    )
    expect(mockCreateAuditEvent).toHaveBeenCalledTimes(1)
  })

  it('doc existente -> control/already-exists, sem gravar', async () => {
    const transaction = fakeTransaction(controlData())
    await expect(createControlFromProcess(newControl(), ADMIN)).rejects.toMatchObject({ code: CONTROL_ALREADY_EXISTS_CODE })
    expect(transaction.set).not.toHaveBeenCalled()
  })

  it('id hist-* recusado ANTES do Firestore; controle invalido tambem', async () => {
    await expect(createControlFromProcess(newControl({ processId: 'hist-x' }), ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PROCESS_ID_CODE })
    await expect(createControlFromProcess(newControl({ processId: '' }), ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PROCESS_ID_CODE })
    await expect(createControlFromProcess(newControl({ kind: 'RODOVIARIO' }), ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('sem usuario autenticado nao grava', async () => {
    mockAuth.currentUser = null
    await expect(createControlFromProcess(newControl(), ADMIN)).rejects.toThrow(/autenticado/)
  })
})

describe('updateControl (Firestore)', () => {
  const existing = () => controlData({ items: [], draft: { etd: '2030-03-11' }, kind: 'FCL' })

  it('doc inteiro com revision + 1, createdAt/createdById/processId/source preservados', async () => {
    const data = existing()
    const transaction = fakeTransaction(data)
    const draft = { etd: '2030-03-12', containers: 2 }

    const result = await updateControl('proc-1', { draft }, { expectedRevision: 3 }, ADMIN)

    expect(result).toEqual({ revision: 4 })
    const written = transaction.set.mock.calls[0][1]
    expect(transaction.set.mock.calls[0]).toHaveLength(2)
    expect(written).toEqual({ ...data, draft, revision: 4, updatedAt: 'SERVER_TIMESTAMP', updatedById: 'uid-1', updatedByName: 'Admin Teste' })
    for (const key of ['createdAt', 'createdById', 'processId', 'source']) expect(written[key]).toBe(data[key])
  })

  it('valor vazio REMOVE a chave opcional (incoterm), sem gravar null', async () => {
    const transaction = fakeTransaction(controlData({ incoterm: 'FOB' }))
    await updateControl('proc-1', { incoterm: '', pod: null }, { expectedRevision: 3 }, ADMIN)
    const written = transaction.set.mock.calls[0][1]
    expect('incoterm' in written).toBe(false)
    expect('pod' in written).toBe(false)
  })

  it('patch fora da lista, vazio ou nao-objeto -> control/invalid-patch, sem Firestore', async () => {
    for (const patch of [{ notes: 'x' }, { ptax: {} }, { status: 'concluido' }, {}, null, { draft: {}, createdById: 'outro' }]) {
      await expect(updateControl('proc-1', patch, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    }
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('historico recusado antes do Firestore; doc com processId nulo tambem', async () => {
    await expect(updateControl('hist-a', { draft: {} }, { expectedRevision: 1 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_HISTORIC_READONLY_CODE })
    expect(mockRunTransaction).not.toHaveBeenCalled()
    fakeTransaction(controlData({ processId: null }))
    await expect(updateControl('outro', { draft: {} }, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_HISTORIC_READONLY_CODE })
  })

  it('conflito de revisao e controle inexistente', async () => {
    const transaction = fakeTransaction(controlData({ revision: 5 }))
    await expect(updateControl('proc-1', { draft: {} }, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_REVISION_CONFLICT_CODE })
    expect(transaction.set).not.toHaveBeenCalled()
    fakeTransaction(undefined)
    await expect(updateControl('proc-1', { draft: {} }, { expectedRevision: 0 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_NOT_FOUND_CODE })
  })

  it('documento final invalido e recusado (201 linhas de packing)', async () => {
    const transaction = fakeTransaction(existing())
    const packingList = Array.from({ length: 201 }, (_, index) => ({ id: `p${index}`, po: 'PO' }))
    await expect(updateControl('proc-1', { packingList }, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    expect(transaction.set).not.toHaveBeenCalled()
  })

  it('draft com chaves bl* e valido; negativa e recusada', async () => {
    fakeTransaction(existing())
    await expect(updateControl('proc-1', { draft: { blGrossKg: 100, blNetKg: 90, blPkgs: 5, blCbm: 1.5 } }, { expectedRevision: 3 }, ADMIN)).resolves.toEqual({ revision: 4 })
    fakeTransaction(existing())
    await expect(updateControl('proc-1', { draft: { blGrossKg: -1 } }, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
  })

  it('falha na auditoria nao vira erro', async () => {
    fakeTransaction(existing())
    mockCreateAuditEvent.mockRejectedValue(new Error('audit down'))
    await expect(updateControl('proc-1', { draft: {} }, { expectedRevision: 3 }, ADMIN)).resolves.toEqual({ revision: 4 })
  })
})

describe('C3: fallback localStorage', () => {
  beforeEach(() => {
    state.configured = false
  })

  it('cria, recusa duplicado e atualiza por patch respeitando a revisao', async () => {
    await expect(createControlFromProcess(newControl(), ADMIN)).resolves.toEqual({ id: 'proc-9', revision: 1 })
    await expect(createControlFromProcess(newControl(), ADMIN)).rejects.toMatchObject({ code: CONTROL_ALREADY_EXISTS_CODE })
    const created = await getControl('proc-9')
    expect(created).toMatchObject({ id: 'proc-9', revision: 1, createdById: 'local' })

    await expect(updateControl('proc-9', { draft: { etd: '2030-03-12' } }, { expectedRevision: 5 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_REVISION_CONFLICT_CODE })
    await expect(updateControl('proc-9', { draft: { etd: '2030-03-12' } }, { expectedRevision: 1 }, ADMIN)).resolves.toEqual({ revision: 2 })
    expect((await getControl('proc-9')).draft.etd).toBe('2030-03-12')
    await expect(updateControl('proc-9', { notes: 'x' }, { expectedRevision: 2 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
  })
})

// ---- C5.4: updateControlDeadlines ----
describe('updateControlDeadlines (Firestore)', () => {
  const existing = () => controlData({ items: [{ id: 'c-i1', order: 0, source: 'chegadas', description: 'PROD A', qtyKg: 1000 }], draft: { etd: '2030-03-11' }, insurance: { mode: 'auto' } })
  const deadlines = { blApproval: { doneAt: '2030-03-01' }, invPck: { notApplicable: true }, cargoReport: { doneAt: '2030-03-25' }, notes: 'Obs sintética' }

  it('grava o doc inteiro com revision + 1, deadlines no lugar, autoria e createdAt/createdById/processId/source preservados', async () => {
    const data = existing()
    const transaction = fakeTransaction(data)
    const result = await updateControlDeadlines('proc-1', deadlines, { expectedRevision: 3 }, ADMIN)
    expect(result).toEqual({ revision: 4 })
    const written = transaction.set.mock.calls[0][1]
    expect(transaction.set.mock.calls[0]).toHaveLength(2)
    expect(written).toEqual({ ...data, deadlines, revision: 4, updatedAt: 'SERVER_TIMESTAMP', updatedById: 'uid-1', updatedByName: 'Admin Teste' })
    for (const key of ['createdAt', 'createdById', 'processId', 'source']) expect(written[key]).toBe(data[key])
  })

  it('mapa vazio ou null REMOVE a chave deadlines (nunca vai como null/{})', async () => {
    for (const value of [{}, null, undefined]) {
      const transaction = fakeTransaction({ ...existing(), deadlines })
      await updateControlDeadlines('proc-1', value, { expectedRevision: 3 }, ADMIN)
      expect('deadlines' in transaction.set.mock.calls[0][1]).toBe(false)
    }
  })

  it('histórico recusado antes do Firestore (id e processId nulo)', async () => {
    await expect(updateControlDeadlines('hist-a', deadlines, { expectedRevision: 1 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_HISTORIC_READONLY_CODE })
    expect(mockRunTransaction).not.toHaveBeenCalled()
    const transaction = fakeTransaction(controlData({ processId: null }))
    await expect(updateControlDeadlines('outro', deadlines, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_HISTORIC_READONLY_CODE })
    expect(transaction.set).not.toHaveBeenCalled()
  })

  it('prazos inválidos e revisão ausente -> control/invalid-patch, sem Firestore', async () => {
    const bad = [{ outro: {} }, { base: { etd: { date: '2030-03-20', source: 'manual' } } }, { blApproval: { doneAt: 'ontem' } }, { invPck: { dueDate: '2030-04-01', overridden: true } }, { invPck: { source: 'manual' } }, [], 'x']
    for (const value of bad) {
      await expect(updateControlDeadlines('proc-1', value, { expectedRevision: 3 }, ADMIN), JSON.stringify(value)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    }
    await expect(updateControlDeadlines('proc-1', deadlines, {}, ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('conflito de revisão e controle inexistente', async () => {
    const transaction = fakeTransaction(controlData({ revision: 5 }))
    await expect(updateControlDeadlines('proc-1', deadlines, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_REVISION_CONFLICT_CODE })
    expect(transaction.set).not.toHaveBeenCalled()
    fakeTransaction(undefined)
    await expect(updateControlDeadlines('proc-1', deadlines, { expectedRevision: 0 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_NOT_FOUND_CODE })
  })

  it('audita sem nenhuma data nem valor', async () => {
    fakeTransaction(existing())
    await updateControlDeadlines('proc-x', deadlines, { expectedRevision: 3 }, ADMIN)
    const event = mockCreateAuditEvent.mock.calls[0][0]
    expect(event).toMatchObject({ action: 'Prazos do controle atualizados', actor: 'Admin Teste', target: 'Controle proc-x · revisão 4' })
    expect(JSON.stringify(event)).not.toMatch(/2030/)
  })
})

// ---- C3b: updateControlEdits (edição de valores) ----
describe('updateControlEdits (Firestore)', () => {
  const existing = () => controlData({ items: [{ id: 'c-i1', order: 0, source: 'chegadas', description: 'PROD A', qtyKg: 1000 }], draft: { etd: '2030-03-11' }, insurance: { mode: 'auto' } })
  const itemsPatch = [{ id: 'c-i1', order: 0, source: 'chegadas', description: 'PROD A', qtyKg: 1000, priceUsd: 2.5 }]

  it('grava o doc inteiro com revision + 1 e autoria; preserva createdAt, createdById, processId e source', async () => {
    const data = existing()
    const transaction = fakeTransaction(data)
    const insurance = { mode: 'manual', valueUsd: 40 }
    const result = await updateControlEdits('proc-1', { items: itemsPatch, insurance }, { expectedRevision: 3 }, ADMIN)
    expect(result).toEqual({ revision: 4 })
    const written = transaction.set.mock.calls[0][1]
    expect(transaction.set.mock.calls[0]).toHaveLength(2)
    expect(written).toEqual({ ...data, items: itemsPatch, insurance, revision: 4, updatedAt: 'SERVER_TIMESTAMP', updatedById: 'uid-1', updatedByName: 'Admin Teste' })
    for (const key of ['createdAt', 'createdById', 'processId', 'source']) expect(written[key]).toBe(data[key])
  })

  it('chave fora de CONTROL_EDIT_FIELDS, patch vazio e null/vazio nas 5 chaves -> control/invalid-patch, sem Firestore', async () => {
    const patches = [{ packingList: [] }, { ptax: {} }, { status: 'concluido' }, {}, null, { items: itemsPatch, incoterm: 'CFR' }, { insurance: null }, { draft: '' }, { tariffs: undefined }]
    for (const patch of patches) {
      await expect(updateControlEdits('proc-1', patch, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    }
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('histórico recusado antes do Firestore (id e processId nulo)', async () => {
    await expect(updateControlEdits('hist-a', { items: [] }, { expectedRevision: 1 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_HISTORIC_READONLY_CODE })
    expect(mockRunTransaction).not.toHaveBeenCalled()
    const transaction = fakeTransaction(controlData({ processId: null }))
    await expect(updateControlEdits('outro', { items: [] }, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_HISTORIC_READONLY_CODE })
    expect(transaction.set).not.toHaveBeenCalled()
  })

  it('conflito de revisão e controle inexistente', async () => {
    const transaction = fakeTransaction(controlData({ revision: 5 }))
    await expect(updateControlEdits('proc-1', { items: itemsPatch }, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_REVISION_CONFLICT_CODE })
    expect(transaction.set).not.toHaveBeenCalled()
    fakeTransaction(undefined)
    await expect(updateControlEdits('proc-1', { items: itemsPatch }, { expectedRevision: 0 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_NOT_FOUND_CODE })
  })

  it('documento final inválido é recusado (seguro negociado sem valor e item com origem desconhecida)', async () => {
    const transaction = fakeTransaction(existing())
    await expect(updateControlEdits('proc-1', { insurance: { mode: 'manual' } }, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    await expect(updateControlEdits('proc-1', { items: [{ id: 'x', order: 0, source: 'fup' }] }, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    expect(transaction.set).not.toHaveBeenCalled()
  })

  it('audita "Controle editado" com as seções e sem nenhum valor', async () => {
    fakeTransaction(existing())
    await updateControlEdits('proc-x', { items: itemsPatch, insurance: { mode: 'manual', valueUsd: 4321 } }, { expectedRevision: 3 }, ADMIN)
    expect(mockCreateAuditEvent).toHaveBeenCalledTimes(1)
    const event = mockCreateAuditEvent.mock.calls[0][0]
    expect(event).toMatchObject({ action: 'Controle editado', actor: 'Admin Teste', target: 'Controle proc-x · revisão 4 · itens, seguro' })
    expect(JSON.stringify(event)).not.toMatch(/2,5|2\.5|4321|PROD/)
    // dígitos só no id e na revisão
    expect(event.target.replace('proc-x', '').replace('revisão 4', '')).not.toMatch(/\d/)
  })

  it('falha na auditoria não vira erro e a gravação sem usuário não acontece', async () => {
    fakeTransaction(existing())
    mockCreateAuditEvent.mockRejectedValue(new Error('audit down'))
    await expect(updateControlEdits('proc-1', { items: itemsPatch }, { expectedRevision: 3 }, ADMIN)).resolves.toEqual({ revision: 4 })
    mockAuth.currentUser = null
    await expect(updateControlEdits('proc-1', { items: itemsPatch }, { expectedRevision: 3 }, ADMIN)).rejects.toThrow('Usuário não autenticado')
  })
})

describe('C3b: updateControlEdits no fallback localStorage', () => {
  beforeEach(() => {
    state.configured = false
  })

  it('grava com revision + 1, respeita conflito e histórico', async () => {
    await createControlFromProcess(newControl(), ADMIN)
    const edits = { items: [{ id: 'c-i1', order: 0, processItemId: 'i1', po: '1001', description: 'PROD A', qtyKg: 1000, source: 'chegadas', priceUsd: 3 }], insurance: { mode: 'manual', valueUsd: 12 } }
    await expect(updateControlEdits('proc-9', edits, { expectedRevision: 1 }, ADMIN)).resolves.toEqual({ revision: 2 })
    const stored = await getControl('proc-9')
    expect(stored).toMatchObject({ revision: 2, items: [{ priceUsd: 3 }], insurance: { mode: 'manual', valueUsd: 12 }, updatedByName: 'Admin Teste' })
    await expect(updateControlEdits('proc-9', edits, { expectedRevision: 1 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_REVISION_CONFLICT_CODE })
    await expect(updateControlEdits('hist-a', edits, { expectedRevision: 1 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_HISTORIC_READONLY_CODE })
    await expect(updateControlEdits('nao-existe', edits, { expectedRevision: 1 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_NOT_FOUND_CODE })
  })
})

// ---- C4.2: createImportedControls (importação da planilha) ----
describe('createImportedControls', () => {
  // Controle de planilha SINTÉTICO. Histórico (processId null) ou vinculado (processId = id).
  const historic = (slug, overrides = {}) => ({
    schemaVersion: 1,
    processId: null,
    processRef: `TESTE SEA ${slug}-26`,
    sheetName: `TS${slug}-26`,
    status: 'historico',
    kind: 'FCL',
    incoterm: null,
    pod: null,
    items: [{ id: 'r2', order: 0, po: 'TESTE SEA 001-26', qtyKg: 100, priceUsd: 2, source: 'planilha', orderNumber: null }],
    draft: { eta: '2026-01-10', containers: 1, pod: null },
    source: 'planilha',
    ...overrides,
  })
  const linkedControl = (id) => historic('001', { processId: id, status: 'andamento', sheetName: 'TS001-26' })

  function fakeStore(initial = {}) {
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

  it('cria histórico e vinculado com revision 1, autoria e id certo; chave opcional nula é omitida', async () => {
    const { sets } = fakeStore()
    const result = await createImportedControls([historic('001'), linkedControl('proc-7')], ADMIN)

    expect(result).toMatchObject({ created: 2, skipped: 0, total: 2, failedAt: null, error: null })
    expect(sets.map((entry) => entry.path)).toEqual(['controls/hist-ts001-26', 'controls/proc-7', 'controlHistory/proc-7__r1'])
    for (const { data } of sets.filter((entry) => entry.path.startsWith('controls/'))) {
      expect(data).toMatchObject({ revision: 1, createdAt: 'SERVER_TIMESTAMP', createdById: 'uid-1', createdByName: 'Admin Teste', updatedAt: 'SERVER_TIMESTAMP', updatedById: 'uid-1', updatedByName: 'Admin Teste' })
      expect('incoterm' in data).toBe(false)
      expect('pod' in data).toBe(false)
    }
    expect(sets[0].data.processId).toBeNull()
    expect(sets[0].data.status).toBe('historico')
    expect(sets[1].data.processId).toBe('proc-7')
  })

  it('pula o que já existe e NUNCA faz set em controle existente', async () => {
    const { sets } = fakeStore({ 'controls/hist-ts001-26': { revision: 3 } })
    const result = await createImportedControls([historic('001'), historic('002')], ADMIN)
    expect(result).toMatchObject({ created: 1, skipped: 1 })
    expect(sets.map((entry) => entry.path)).toEqual(['controls/hist-ts002-26'])
  })

  it('25 controles viram 3 transações (10, 10 e 5) com progresso', async () => {
    fakeStore()
    const progress = []
    const controls = Array.from({ length: 25 }, (_, position) => historic(String(100 + position)))
    const result = await createImportedControls(controls, ADMIN, { onProgress: (value) => progress.push(value) })
    expect(mockRunTransaction).toHaveBeenCalledTimes(3)
    expect(result.created).toBe(25)
    expect(progress).toEqual([
      { done: 10, total: 25 },
      { done: 20, total: 25 },
      { done: 25, total: 25 },
    ])
  })

  it('controle inválido, id repetido e id hist-* em vinculado recusam tudo antes do Firestore', async () => {
    fakeStore()
    await expect(createImportedControls([historic('001'), historic('002', { kind: 'XPTO' })], ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    await expect(createImportedControls([historic('001'), historic('001')], ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    await expect(createImportedControls([linkedControl('hist-abc')], ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PROCESS_ID_CODE })
    await expect(createImportedControls([historic('001', { sheetName: undefined })], ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PROCESS_ID_CODE })
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('falha no 2º lote: devolve failedAt e o erro; repetir continua dali', async () => {
    const { sets } = fakeStore()
    const base = mockRunTransaction.getMockImplementation()
    let calls = 0
    mockRunTransaction.mockImplementation(async (...args) => {
      calls += 1
      if (calls === 2) throw Object.assign(new Error('rede caiu'), { code: 'unavailable' })
      return base(...args)
    })
    const controls = Array.from({ length: 15 }, (_, position) => historic(String(100 + position)))
    const first = await createImportedControls(controls, ADMIN)
    expect(first).toMatchObject({ created: 10, failedAt: 10 })
    expect(first.error.code).toBe('unavailable')
    mockRunTransaction.mockImplementation(base)
    const second = await createImportedControls(controls, ADMIN)
    expect(second).toMatchObject({ created: 5, skipped: 10, failedAt: null })
    expect(sets).toHaveLength(15)
  })

  it('uma auditoria só, com números; falha de auditoria e falta de usuário', async () => {
    fakeStore()
    await createImportedControls([historic('001'), historic('002')], ADMIN)
    expect(mockCreateAuditEvent).toHaveBeenCalledTimes(1)
    expect(mockCreateAuditEvent.mock.calls[0][0]).toEqual({
      action: 'Controles importados da planilha',
      actor: 'Admin Teste',
      target: 'Importação da planilha · 2 controles criados, 0 já existiam',
    })
    mockCreateAuditEvent.mockRejectedValue(new Error('audit down'))
    await expect(createImportedControls([historic('003')], ADMIN)).resolves.toMatchObject({ created: 1 })
    mockAuth.currentUser = null
    await expect(createImportedControls([historic('004')], ADMIN)).rejects.toThrow('Usuário não autenticado')
  })

  it('fallback localStorage: cria, não duplica e preserva o que já estava lá', async () => {
    state.configured = false
    await createImportedControls([historic('001'), linkedControl('proc-7')], ADMIN)
    const again = await createImportedControls([historic('001'), historic('002')], ADMIN)
    expect(again).toMatchObject({ created: 1, skipped: 1 })
    const ids = (await listControls()).map((item) => item.id).sort()
    expect(ids).toEqual(['hist-ts001-26', 'hist-ts002-26', 'proc-7'])
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })
})

// ---- C9: histórico de alterações gravado na MESMA transação do controle ----
import { listControlHistory } from '../../src/services/controlsRepository'

describe('C9: toda gravação de controle grava o registro do histórico na mesma transação', () => {
  const existing = () => controlData({ items: [], draft: { etd: '2030-03-11' }, kind: 'FCL' })
  const historyOf = (transaction) => {
    const [ref, data] = transaction.set.mock.calls[1]
    return { ref, data }
  }

  it('PTAX: 2 sets (controle e controlHistory/<id>__r<rev+1>), tipo "cambio", automático quando vem do Banco Central', async () => {
    const transaction = fakeTransaction(existing())
    await updateControlPtax('proc-1', { rate: 5.5, quotedAt: '2026-11-26', source: 'bcb', marginPct: 10 }, { expectedRevision: 3 }, ADMIN)
    expect(transaction.set).toHaveBeenCalledTimes(2)
    expect(transaction.set.mock.calls[0][0]).toEqual({ path: 'controls/proc-1' })
    const { ref, data } = historyOf(transaction)
    expect(ref).toEqual({ path: 'controlHistory/proc-1__r4' })
    expect(data).toMatchObject({
      schemaVersion: 1,
      controlId: 'proc-1',
      revision: 4,
      kind: 'cambio',
      auto: true,
      summary: 'PTAX da previsão atualizada',
      truncated: false,
      actorId: 'uid-1',
      actorName: 'Admin Teste',
      at: 'SERVER_TIMESTAMP',
    })
    expect(data.changes.length).toBeGreaterThan(0)
  })

  it('PTAX digitado: "cambio" sem selo automático', async () => {
    const transaction = fakeTransaction(existing())
    await updateControlPtax('proc-1', { rate: 5.5, source: 'manual', marginPct: 10 }, { expectedRevision: 3 }, ADMIN)
    expect(historyOf(transaction).data).toMatchObject({ kind: 'cambio', auto: false })
  })

  it('updateControl: packing quando muda o packing list, draft quando só o draft, e o tipo informado vence ("vinculo" automático)', async () => {
    let transaction = fakeTransaction(existing())
    await updateControl('proc-1', { packingList: [{ id: 'p1', po: 'PO-A', netKg: 1000 }], draft: { etd: '2030-03-11', blNetKg: 1000 } }, { expectedRevision: 3 }, ADMIN)
    expect(historyOf(transaction).data).toMatchObject({ kind: 'packing', auto: false, revision: 4 })
    transaction = fakeTransaction(existing())
    await updateControl('proc-1', { draft: { etd: '2030-03-12' } }, { expectedRevision: 3 }, ADMIN)
    expect(historyOf(transaction).data).toMatchObject({ kind: 'draft' })
    transaction = fakeTransaction(existing())
    await updateControl('proc-1', { incoterm: 'CFR' }, { expectedRevision: 3, history: { kind: 'vinculo', auto: true } }, ADMIN)
    expect(historyOf(transaction).data).toMatchObject({ kind: 'vinculo', auto: true })
  })

  it('updateControlEdits grava "valores"', async () => {
    const transaction = fakeTransaction(existing())
    await updateControlEdits('proc-1', { insurance: { mode: 'manual', valueUsd: 50 } }, { expectedRevision: 3 }, ADMIN)
    expect(historyOf(transaction).data).toMatchObject({ kind: 'valores', auto: false })
    expect(historyOf(transaction).data.changes.map((change) => change.label)).toContain('Valor do seguro')
  })

  it('updateControlDeadlines grava "prazos"; o registro automático (C7) vem com auto e o evento', async () => {
    let transaction = fakeTransaction(existing())
    await updateControlDeadlines('proc-1', { blApproval: { doneAt: '2026-11-20' } }, { expectedRevision: 3 }, ADMIN)
    expect(historyOf(transaction).data).toMatchObject({ kind: 'prazos', auto: false })
    expect('event' in historyOf(transaction).data).toBe(false)
    transaction = fakeTransaction(existing())
    await updateControlDeadlines('proc-1', { cargoReport: { doneAt: '2026-11-20', auto: { event: 'cargoReportSent', eventDate: '2026-11-20' } } }, { expectedRevision: 3, history: { auto: true, event: 'cargoReportSent' } }, ADMIN)
    expect(historyOf(transaction).data).toMatchObject({ kind: 'prazos', auto: true, event: 'cargoReportSent', summary: 'Relatório de Carga registrado em 20/11 (Relatório de Carga enviado)' })
  })

  it('criação grava r1 "criacao" sem linhas de detalhe, na mesma transação', async () => {
    const transaction = fakeTransaction(undefined)
    await createControlFromProcess(newControl(), ADMIN)
    expect(transaction.set).toHaveBeenCalledTimes(2)
    expect(transaction.set.mock.calls[0][0]).toEqual({ path: 'controls/proc-9' })
    expect(historyOf(transaction).ref).toEqual({ path: 'controlHistory/proc-9__r1' })
    expect(historyOf(transaction).data).toMatchObject({ kind: 'criacao', auto: false, revision: 1, changes: [], summary: 'Controle criado a partir do processo em Chegadas' })
  })

  it('importação: 1 registro "Automático" por controle vinculado; o da planilha (hist-*) não tem registro', async () => {
    const sets = []
    mockRunTransaction.mockImplementation(async (_db, callback) =>
      callback({ get: vi.fn(async () => ({ exists: () => false, data: () => undefined })), set: vi.fn((ref, data) => sets.push({ path: ref.path, data })) })
    )
    const row = (overrides) => ({ schemaVersion: 1, processId: null, processRef: 'TESTE SEA 001-26', sheetName: 'TS001-26', status: 'historico', kind: 'FCL', items: [], source: 'planilha', ...overrides })
    await createImportedControls([row({}), row({ processId: 'proc-7', status: 'andamento' }), row({ processId: 'proc-8', status: 'andamento', sheetName: 'TS002-26' })], ADMIN)
    const histories = sets.filter((entry) => entry.path.startsWith('controlHistory/'))
    expect(histories.map((entry) => entry.path)).toEqual(['controlHistory/proc-7__r1', 'controlHistory/proc-8__r1'])
    for (const { data } of histories) expect(data).toMatchObject({ kind: 'importacao', auto: true, revision: 1, summary: 'Criado pela importação da planilha', changes: [], at: 'SERVER_TIMESTAMP' })
    expect(sets.filter((entry) => entry.path.startsWith('controls/'))).toHaveLength(3)
  })

  it('importação em lotes de 10: no máximo 10 registros (10 getAfter nas rules) por transação, abaixo do teto de 20 acessos', async () => {
    const perTransaction = []
    mockRunTransaction.mockImplementation(async (_db, callback) => {
      const sets = []
      const out = await callback({ get: vi.fn(async () => ({ exists: () => false, data: () => undefined })), set: vi.fn((ref) => sets.push(ref.path)) })
      perTransaction.push(sets.filter((path) => path.startsWith('controlHistory/')).length)
      return out
    })
    const rows = Array.from({ length: 25 }, (_, index) => ({ schemaVersion: 1, processId: `proc-${index}`, processRef: 'TESTE SEA 001-26', sheetName: `TS${index}-26`, status: 'andamento', kind: 'FCL', items: [], source: 'planilha' }))
    await createImportedControls(rows, ADMIN)
    expect(perTransaction).toEqual([10, 10, 5])
  })

  it('importação: controle que já existe é pulado e não ganha registro', async () => {
    const sets = []
    mockRunTransaction.mockImplementation(async (_db, callback) =>
      callback({ get: vi.fn(async () => ({ exists: () => true, data: () => ({}) })), set: vi.fn((ref, data) => sets.push({ path: ref.path, data })) })
    )
    await createImportedControls([{ schemaVersion: 1, processId: 'proc-7', processRef: 'TESTE SEA 001-26', sheetName: 'TS001-26', status: 'andamento', kind: 'FCL', items: [], source: 'planilha' }], ADMIN)
    expect(sets).toEqual([])
  })

  it('conflito de revisão: nenhum registro é gravado', async () => {
    const transaction = fakeTransaction(controlData({ revision: 9 }))
    await expect(updateControlPtax('proc-1', { rate: 5.5, source: 'bcb', marginPct: 10 }, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_REVISION_CONFLICT_CODE })
    expect(transaction.set).not.toHaveBeenCalled()
  })

  it('registro inválido: a gravação nem começa (nem o controle é gravado)', async () => {
    const transaction = fakeTransaction(existing())
    await expect(updateControl('proc-1', { incoterm: 'CFR' }, { expectedRevision: 3, history: { kind: 'invalido' } }, ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    expect(transaction.set).not.toHaveBeenCalled()
  })

  it('o id é determinístico: a mesma revisão gera o mesmo id (nunca 2 registros)', async () => {
    const first = fakeTransaction(existing())
    await updateControl('proc-1', { incoterm: 'CFR' }, { expectedRevision: 3 }, ADMIN)
    const second = fakeTransaction(existing())
    await updateControl('proc-1', { incoterm: 'CFR' }, { expectedRevision: 3 }, ADMIN)
    expect(historyOf(first).ref).toEqual(historyOf(second).ref)
  })

  it('controle histórico (hist-*) é recusado antes do Firestore: sem registro', async () => {
    await expect(updateControl('hist-x', { incoterm: 'CFR' }, { expectedRevision: 1 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_HISTORIC_READONLY_CODE })
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('o registro não guarda o controle inteiro nem o texto das observações', async () => {
    const transaction = fakeTransaction(existing())
    await updateControlDeadlines('proc-1', { notes: 'TEXTO-SECRETO-DA-OBSERVACAO' }, { expectedRevision: 3 }, ADMIN)
    const { data } = historyOf(transaction)
    expect(JSON.stringify(data)).not.toContain('TEXTO-SECRETO-DA-OBSERVACAO')
    expect(Object.keys(data).sort()).toEqual(['actorId', 'actorName', 'at', 'auto', 'changes', 'controlId', 'kind', 'revision', 'schemaVersion', 'summary', 'truncated'])
  })
})

describe('C9: listControlHistory', () => {
  it('Firestore: consulta por controlId (sem orderBy, sem índice composto) e devolve a revisão mais nova primeiro', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        { id: 'proc-1__r2', data: () => ({ controlId: 'proc-1', revision: 2, kind: 'valores', summary: 'a', at: { toDate: () => new Date(2026, 10, 20) } }) },
        { id: 'proc-1__r4', data: () => ({ controlId: 'proc-1', revision: 4, kind: 'cambio', auto: true, summary: 'c', changes: [{ field: 'f', label: 'l', before: 'a', after: 'b' }] }) },
        { id: 'proc-1__r3', data: () => ({ controlId: 'proc-1', revision: 3, kind: 'prazos', summary: 'b' }) },
      ],
    })
    const list = await listControlHistory('proc-1')
    expect(list.map((entry) => entry.revision)).toEqual([4, 3, 2])
    expect(list[0]).toMatchObject({ id: 'proc-1__r4', auto: true })
    expect(mockCollection).toHaveBeenCalledWith({}, 'controlHistory')
    expect(mockWhere).toHaveBeenCalledWith('controlId', '==', 'proc-1')
    expect(JSON.stringify(mockQuery.mock.calls[0])).not.toMatch(/orderBy/)
  })

  it('controle histórico (hist-*), id vazio ou inválido: lista vazia sem ler o Firestore', async () => {
    expect(await listControlHistory('hist-x')).toEqual([])
    expect(await listControlHistory('')).toEqual([])
    expect(await listControlHistory(null)).toEqual([])
    expect(mockGetDocs).not.toHaveBeenCalled()
  })

  it('fallback localStorage: criação (r1) e edição (r2) viram registros, mais novo primeiro; importação só dos vinculados', async () => {
    state.configured = false
    await createControlFromProcess(newControl({ processId: 'proc-9' }), ADMIN)
    await updateControl('proc-9', { incoterm: 'CFR' }, { expectedRevision: 1 }, ADMIN)
    const list = await listControlHistory('proc-9')
    expect(list.map((entry) => [entry.revision, entry.kind])).toEqual([[2, 'valores'], [1, 'criacao']])
    await createImportedControls([{ schemaVersion: 1, processId: 'proc-7', processRef: 'TESTE SEA 001-26', sheetName: 'TS001-26', status: 'andamento', kind: 'FCL', items: [], source: 'planilha' }, { schemaVersion: 1, processId: null, processRef: 'TESTE SEA 002-26', sheetName: 'TS002-26', status: 'historico', kind: 'FCL', items: [], source: 'planilha' }], ADMIN)
    expect((await listControlHistory('proc-7')).map((entry) => entry.kind)).toEqual(['importacao'])
    expect(await listControlHistory('hist-ts002-26')).toEqual([])
    expect(JSON.parse(window.localStorage.getItem('sq-comex-control-history'))).toHaveLength(3)
  })
})

// ---- Previsão (controle Consolidado sem processo): criar, editar e recusar nos caminhos de processo ----
import { createPrevisionControl } from '../../src/services/controlsRepository'

const newPrevision = (overrides = {}) => ({
  schemaVersion: 1,
  processId: null,
  processRef: 'CON CN 901-26',
  sheetName: 'CON CN 901-26',
  status: 'previsao',
  kind: 'CONSOLIDADO',
  incoterm: 'FOB',
  pod: '',
  items: [{ id: 'd-1', order: 0, po: 'ALFA SEA 901-26', orderNumber: '9001', description: 'RESINA OMEGA', qtyKg: 1000, supplier: 'ALFA', source: 'dbcorp' }],
  draft: { etd: '2030-03-11' },
  packingList: [{ id: 'p1', po: 'ALFA SEA 901-26', netKg: null }],
  operationalCosts: [],
  insurance: { mode: 'auto' },
  tariffs: {},
  source: 'portal',
  ...overrides,
})

describe('createPrevisionControl (Firestore)', () => {
  it('grava controls/prev-<slug> rev 1 + controlHistory r1 (criacao, event previsao) na mesma transacao, sem chaves vazias', async () => {
    const transaction = fakeTransaction(undefined)

    const result = await createPrevisionControl(newPrevision(), ADMIN)

    expect(result).toEqual({ id: 'prev-con-cn-901-26', revision: 1 })
    expect(mockDoc).toHaveBeenCalledWith({}, 'controls', 'prev-con-cn-901-26')
    expect(transaction.set).toHaveBeenCalledTimes(2)
    const [controlCall, historyCall] = transaction.set.mock.calls
    expect(controlCall[0]).toEqual({ path: 'controls/prev-con-cn-901-26' })
    expect(controlCall[1]).toMatchObject({
      processId: null,
      status: 'previsao',
      kind: 'CONSOLIDADO',
      revision: 1,
      createdAt: 'SERVER_TIMESTAMP',
      updatedAt: 'SERVER_TIMESTAMP',
      createdById: 'uid-1',
      updatedById: 'uid-1',
      createdByName: 'Admin Teste',
    })
    // `processId` vai como null (as rules exigem a chave), mas as demais opcionais vazias saem.
    expect('pod' in controlCall[1]).toBe(false)
    expect(Object.entries(controlCall[1]).filter(([, value]) => value === null).map(([key]) => key)).toEqual(['processId'])
    expect(historyCall[0]).toEqual({ path: 'controlHistory/prev-con-cn-901-26__r1' })
    expect(historyCall[1]).toMatchObject({ controlId: 'prev-con-cn-901-26', revision: 1, kind: 'criacao', event: 'previsao', summary: 'Previsão criada a partir dos pedidos do DBCorp', at: 'SERVER_TIMESTAMP' })
  })

  it('auditoria "Previsão de controle criada" sem nome, kg nem preço no texto', async () => {
    fakeTransaction(undefined)
    await createPrevisionControl(newPrevision(), ADMIN)
    expect(mockCreateAuditEvent).toHaveBeenCalledTimes(1)
    const event = mockCreateAuditEvent.mock.calls[0][0]
    expect(event.action).toBe('Previsão de controle criada')
    expect(event.target).not.toMatch(/1000|RESINA|ALFA/)
  })

  it('doc existente -> control/already-exists, sem gravar', async () => {
    const transaction = fakeTransaction(controlData({ processId: null, status: 'previsao', kind: 'CONSOLIDADO' }))
    await expect(createPrevisionControl(newPrevision(), ADMIN)).rejects.toMatchObject({ code: CONTROL_ALREADY_EXISTS_CODE })
    expect(transaction.set).not.toHaveBeenCalled()
    expect(mockCreateAuditEvent).not.toHaveBeenCalled()
  })

  it('recusa, antes do Firestore, o que não é previsão válida', async () => {
    await expect(createPrevisionControl(newPrevision({ processId: 'proc-9' }), ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    await expect(createPrevisionControl(newPrevision({ kind: 'FCL' }), ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    await expect(createPrevisionControl(newPrevision({ status: 'historico' }), ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    await expect(createPrevisionControl(newPrevision({ status: 'andamento' }), ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    await expect(createPrevisionControl(newPrevision({ sheetName: '###', processRef: '###' }), ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PROCESS_ID_CODE })
    await expect(createPrevisionControl(newPrevision({ items: 'lixo' }), ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('sem usuário autenticado não grava', async () => {
    mockAuth.currentUser = null
    await expect(createPrevisionControl(newPrevision(), ADMIN)).rejects.toThrow(/autenticado/)
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })
})

describe('Previsão: edição (Firestore)', () => {
  const previsionData = (overrides = {}) =>
    controlData({ processId: null, processRef: 'CON CN 901-26', sheetName: 'CON CN 901-26', status: 'previsao', kind: 'CONSOLIDADO', ...overrides })

  it('updateControlEdits grava a previsão com revision + 1 e registro r4 (o doc segue sem processo)', async () => {
    const transaction = fakeTransaction(previsionData())
    const items = [{ id: 'd-1', order: 0, po: 'ALFA SEA 901-26', qtyKg: 900, source: 'dbcorp' }]

    await expect(updateControlEdits('prev-con-cn-901-26', { items }, { expectedRevision: 3 }, ADMIN)).resolves.toEqual({ revision: 4 })

    const [controlCall, historyCall] = transaction.set.mock.calls
    expect(controlCall[1]).toMatchObject({ processId: null, status: 'previsao', revision: 4, items })
    expect(historyCall[0]).toEqual({ path: 'controlHistory/prev-con-cn-901-26__r4' })
  })

  it('updateControl (draft.etd) funciona e revisão defasada vira conflito', async () => {
    fakeTransaction(previsionData())
    await expect(updateControl('prev-con-cn-901-26', { draft: { etd: '2030-04-01' } }, { expectedRevision: 3 }, ADMIN)).resolves.toEqual({ revision: 4 })
    const transaction = fakeTransaction(previsionData({ revision: 5 }))
    await expect(updateControl('prev-con-cn-901-26', { draft: { etd: '2030-04-01' } }, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_REVISION_CONFLICT_CODE })
    expect(transaction.set).not.toHaveBeenCalled()
  })

  it('updateControlPtax também aceita a previsão', async () => {
    fakeTransaction(previsionData())
    await expect(updateControlPtax('prev-con-cn-901-26', { rate: 6, quotedAt: null, source: 'manual', marginPct: 5 }, { expectedRevision: 3 }, ADMIN)).resolves.toEqual({ revision: 4 })
  })

  it('histórico (processId nulo e status historico) continua recusado', async () => {
    fakeTransaction(controlData({ processId: null, status: 'historico' }))
    await expect(updateControl('outro', { draft: {} }, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_HISTORIC_READONLY_CODE })
  })

  it('o histórico da previsão é lido (prev- não é filtrado como hist-)', async () => {
    mockGetDocs.mockResolvedValue({ docs: [] })
    await listControlHistory('prev-con-cn-901-26')
    expect(mockGetDocs).toHaveBeenCalledTimes(1)
  })
})

describe('Previsão: id prev- recusado nos caminhos de processo', () => {
  it('createControlFromProcess recusa processId prev-* antes do Firestore', async () => {
    await expect(createControlFromProcess(newControl({ processId: 'prev-con-cn-901-26' }), ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PROCESS_ID_CODE })
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('createImportedControls recusa vinculado prev-* e previsão sem processo', async () => {
    const row = (overrides) => ({ schemaVersion: 1, processId: null, processRef: 'TESTE SEA 001-26', sheetName: 'TS001-26', status: 'historico', kind: 'FCL', items: [], source: 'planilha', ...overrides })
    await expect(createImportedControls([row({ processId: 'prev-abc', status: 'andamento' })], ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PROCESS_ID_CODE })
    await expect(createImportedControls([row({ status: 'previsao', kind: 'CONSOLIDADO' })], ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PROCESS_ID_CODE })
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })
})

describe('Previsão: fallback localStorage', () => {
  beforeEach(() => {
    state.configured = false
  })

  it('cria, recusa duplicado, atualiza com a trava de revisão e registra os eventos', async () => {
    await expect(createPrevisionControl(newPrevision(), ADMIN)).resolves.toEqual({ id: 'prev-con-cn-901-26', revision: 1 })
    await expect(createPrevisionControl(newPrevision(), ADMIN)).rejects.toMatchObject({ code: CONTROL_ALREADY_EXISTS_CODE })
    expect(await getControl('prev-con-cn-901-26')).toMatchObject({ id: 'prev-con-cn-901-26', processId: null, status: 'previsao', revision: 1, createdById: 'local' })

    await expect(updateControl('prev-con-cn-901-26', { draft: { etd: '2030-04-01' } }, { expectedRevision: 5 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_REVISION_CONFLICT_CODE })
    await expect(updateControl('prev-con-cn-901-26', { draft: { etd: '2030-04-01' } }, { expectedRevision: 1 }, ADMIN)).resolves.toEqual({ revision: 2 })
    expect((await getControl('prev-con-cn-901-26')).draft.etd).toBe('2030-04-01')

    const list = await listControlHistory('prev-con-cn-901-26')
    expect(list.map((entry) => [entry.revision, entry.kind])).toEqual([[2, 'draft'], [1, 'criacao']])
    expect(list[1].summary).toBe('Previsão criada a partir dos pedidos do DBCorp')
  })

  it('doc sem processo e status historico no fallback continua somente leitura', async () => {
    window.localStorage.setItem('sq-comex-controls', JSON.stringify([{ id: 'x', processId: null, status: 'historico', revision: 1 }]))
    await expect(updateControl('x', { draft: {} }, { expectedRevision: 1 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_HISTORIC_READONLY_CODE })
  })
})

describe('Previsão: auditoria da edição do ETD previsto', () => {
  const previsionData = (overrides = {}) =>
    controlData({ processId: null, processRef: 'CON CN 901-26', sheetName: 'CON CN 901-26', status: 'previsao', kind: 'CONSOLIDADO', draft: { etd: '2030-03-11', pod: 'NAVEGANTES' }, ...overrides })

  it('mudou só o ETD: "Controle editado · datas" (não "frete"); o registro do histórico segue o do draft', async () => {
    const transaction = fakeTransaction(previsionData())
    await updateControlEdits('prev-con-cn-901-26', { draft: { etd: '2030-04-01', pod: 'NAVEGANTES' } }, { expectedRevision: 3 }, ADMIN)
    expect(mockCreateAuditEvent.mock.calls[0][0]).toMatchObject({ action: 'Controle editado', target: 'Controle prev-con-cn-901-26 · revisão 4 · datas' })
    expect(transaction.set.mock.calls[1][1].changes.some((change) => change.label === 'ETD')).toBe(true)
  })

  it('ETD com as tarifas trocadas: "datas, tarifas"; frete mudado junto: "frete e datas"', async () => {
    fakeTransaction(previsionData())
    await updateControlEdits('prev-con-cn-901-26', { draft: { etd: '2030-04-01', pod: 'NAVEGANTES' }, tariffs: {} }, { expectedRevision: 3 }, ADMIN)
    expect(mockCreateAuditEvent.mock.calls[0][0].target).toMatch(/revisão 4 · datas, tarifas$/)
    fakeTransaction(previsionData())
    await updateControlEdits('prev-con-cn-901-26', { draft: { etd: '2030-04-01', pod: 'NAVEGANTES', oceanFreightPerCntrUsd: 900 } }, { expectedRevision: 3 }, ADMIN)
    expect(mockCreateAuditEvent.mock.calls[1][0].target).toMatch(/revisão 4 · frete e datas$/)
  })

  it('controle vinculado: mudar o frete segue "frete"', async () => {
    fakeTransaction(controlData({ draft: { etd: '2030-03-11', oceanFreightPerCntrUsd: 1000 } }))
    await updateControlEdits('proc-1', { draft: { etd: '2030-03-11', oceanFreightPerCntrUsd: 1200 } }, { expectedRevision: 3 }, ADMIN)
    expect(mockCreateAuditEvent.mock.calls[0][0].target).toBe('Controle proc-1 · revisão 4 · frete')
  })
})

// ---- Vínculo Previsão → processo CON: UMA transação (cria o controle do processo + regrava a Previsão, 2 registros do histórico) ----
import { linkPrevisionToProcess } from '../../src/services/controlsRepository'
import { buildLinkedFromPrevision } from '../../src/features/controle/controlLink'

describe('linkPrevisionToProcess', () => {
  const PREVISION_ID = 'prev-con-cn-901-26'
  const process = () => ({
    id: 'proc-con',
    name: 'CON CN 901-26',
    processNumber: 'CON CN 901-26',
    category: 'CONSOLIDADO',
    etd: '2030-04-01',
    eta: '2030-05-10',
    items: [{ id: 'pi-1', commercialName: 'RESINA OMEGA', quantity: 1000, poNumber: 'ALFA SEA 901-26' }],
  })
  const previsionData = (overrides = {}) =>
    controlData({
      processId: null,
      processRef: 'CON CN 901-26',
      sheetName: 'CON CN 901-26',
      status: 'previsao',
      kind: 'CONSOLIDADO',
      incoterm: 'FOB',
      items: [{ id: 'd-1', order: 0, po: 'ALFA SEA 901-26', orderNumber: '9001', description: 'RESINA OMEGA', qtyKg: 1000, priceUsd: 2.5, supplier: 'ALFA', source: 'dbcorp' }],
      draft: { etd: '2030-03-11', ddl: '2030-03-01', pod: 'NAVEGANTES', oceanFreightPerCntrUsd: 900 },
      packingList: [{ id: 'p1', po: 'ALFA SEA 901-26', netKg: 900 }],
      operationalCosts: [{ key: 'iof', label: 'IOF (3,5%)', currency: 'USD', basis: 'shipment', value: 12 }],
      insurance: { mode: 'auto' },
      tariffs: {},
      ...overrides,
    })
  const args = (overrides = {}) => ({
    previsionId: PREVISION_ID,
    expectedRevision: 3,
    process: process(),
    buildLinked: (data) => buildLinkedFromPrevision(data, process(), { tariffDocs: [], todayKey: '2030-03-01' }),
    ...overrides,
  })

  // Transação que serve cada doc pelo caminho (a `fakeTransaction` acima devolve o mesmo doc para qualquer referência).
  function linkTransaction(docs) {
    const transaction = {
      get: vi.fn(async (ref) => ({ exists: () => docs[ref.path] !== undefined, data: () => docs[ref.path] })),
      set: vi.fn(),
    }
    mockRunTransaction.mockImplementation(async (_db, callback) => callback(transaction))
    return transaction
  }

  it('Firestore: lê os 2 docs, depois grava 4 vezes na mesma transação (controle do processo r1, registro r1, Previsão r+1, registro r+1)', async () => {
    const transaction = linkTransaction({ [`controls/${PREVISION_ID}`]: previsionData() })

    await expect(linkPrevisionToProcess(args(), ADMIN)).resolves.toEqual({ id: 'proc-con', revision: 1 })

    expect(mockRunTransaction).toHaveBeenCalledTimes(1)
    expect(transaction.get.mock.calls.map(([ref]) => ref.path).sort()).toEqual([`controls/${PREVISION_ID}`, 'controls/proc-con'])
    // nenhuma escrita antes das 2 leituras
    expect(Math.max(...transaction.get.mock.invocationCallOrder)).toBeLessThan(Math.min(...transaction.set.mock.invocationCallOrder))
    expect(transaction.set.mock.calls.map(([ref]) => ref.path)).toEqual(['controls/proc-con', 'controlHistory/proc-con__r1', `controls/${PREVISION_ID}`, `controlHistory/${PREVISION_ID}__r4`])

    const [created, createdHistory, regrown, regrownHistory] = transaction.set.mock.calls.map(([, data]) => data)
    expect(created).toMatchObject({
      processId: 'proc-con',
      processRef: 'CON CN 901-26',
      sheetName: 'CON CN 901-26',
      status: 'andamento',
      kind: 'CONSOLIDADO',
      source: 'portal',
      revision: 1,
      createdAt: 'SERVER_TIMESTAMP',
      createdById: 'uid-1',
      createdByName: 'Admin Teste',
      updatedAt: 'SERVER_TIMESTAMP',
    })
    expect(created.draft).toEqual({ etd: '2030-04-01', eta: '2030-05-10', pod: 'NAVEGANTES', oceanFreightPerCntrUsd: 900 })
    expect(created.items[0]).toMatchObject({ source: 'chegadas', processItemId: 'pi-1', priceUsd: 2.5, qtyKg: 1000 })
    expect(created.operationalCosts[0].value).toBe(12)
    expect(created).not.toHaveProperty('id')
    expect(createdHistory).toMatchObject({ controlId: 'proc-con', revision: 1, kind: 'criacao', event: 'vinculoPrevisao', summary: 'Controle criado a partir da previsão (pedidos do DBCorp)', at: 'SERVER_TIMESTAMP' })

    // a Previsão é regravada INTEIRA e inalterada: só a revisão e a autoria de atualização mudam
    const before = previsionData()
    expect(regrown).toEqual({ ...before, revision: 4, updatedAt: 'SERVER_TIMESTAMP', updatedById: 'uid-1', updatedByName: 'Admin Teste' })
    expect(regrown.processId).toBeNull()
    expect(regrown.status).toBe('previsao')
    expect(regrownHistory).toMatchObject({ controlId: PREVISION_ID, revision: 4, kind: 'vinculo', event: 'previsaoVinculada', summary: 'Previsão vinculada ao processo de Chegadas', changes: [], at: 'SERVER_TIMESTAMP' })
  })

  it('o buildLinked recebe a Previsão LIDA na transação (com id), não a da tela', async () => {
    linkTransaction({ [`controls/${PREVISION_ID}`]: previsionData({ notes: 'lido do banco' }) })
    const buildLinked = vi.fn((data) => buildLinkedFromPrevision(data, process(), { tariffDocs: [], todayKey: '2030-03-01' }))
    await linkPrevisionToProcess(args({ buildLinked }), ADMIN)
    expect(buildLinked).toHaveBeenCalledTimes(1)
    expect(buildLinked.mock.calls[0][0]).toMatchObject({ id: PREVISION_ID, notes: 'lido do banco', status: 'previsao' })
  })

  it('revisão defasada -> control/revision-conflict, sem gravar nada', async () => {
    const transaction = linkTransaction({ [`controls/${PREVISION_ID}`]: previsionData({ revision: 5 }) })
    await expect(linkPrevisionToProcess(args(), ADMIN)).rejects.toMatchObject({ code: CONTROL_REVISION_CONFLICT_CODE })
    expect(transaction.set).not.toHaveBeenCalled()
    expect(mockCreateAuditEvent).not.toHaveBeenCalled()
  })

  it('processo que já tem controle -> control/already-exists, sem gravar nada', async () => {
    const transaction = linkTransaction({ [`controls/${PREVISION_ID}`]: previsionData(), 'controls/proc-con': controlData() })
    await expect(linkPrevisionToProcess(args(), ADMIN)).rejects.toMatchObject({ code: CONTROL_ALREADY_EXISTS_CODE })
    expect(transaction.set).not.toHaveBeenCalled()
  })

  it('Previsão inexistente -> control/not-found; documento que não é previsão -> control/invalid-patch', async () => {
    let transaction = linkTransaction({})
    await expect(linkPrevisionToProcess(args(), ADMIN)).rejects.toMatchObject({ code: CONTROL_NOT_FOUND_CODE })
    expect(transaction.set).not.toHaveBeenCalled()
    for (const wrong of [{ status: 'historico' }, { status: 'andamento' }, { processId: 'proc-x', status: 'andamento' }]) {
      transaction = linkTransaction({ [`controls/${PREVISION_ID}`]: previsionData(wrong) })
      await expect(linkPrevisionToProcess(args(), ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
      expect(transaction.set).not.toHaveBeenCalled()
    }
  })

  it('buildLinked que recusa (ou devolve controle de outro processo) -> control/invalid-patch, sem gravar', async () => {
    const transaction = linkTransaction({ [`controls/${PREVISION_ID}`]: previsionData() })
    await expect(linkPrevisionToProcess(args({ buildLinked: () => ({ ok: false, reason: 'tipo-diferente', errors: [] }) }), ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    await expect(linkPrevisionToProcess(args({ buildLinked: (data) => buildLinkedFromPrevision(data, { ...process(), id: 'outro' }, {}) }), ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    await expect(linkPrevisionToProcess(args({ buildLinked: (data) => ({ ok: true, control: { ...buildLinkedFromPrevision(data, process(), {}).control, kind: 'XXX' } }) }), ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    expect(transaction.set).not.toHaveBeenCalled()
  })

  it('entradas inválidas são recusadas antes do Firestore (ids hist-/prev- no processo, id que não é prev-, revisão ou construtor ausente)', async () => {
    for (const bad of [{ id: 'hist-x' }, { id: 'prev-abc' }, { id: '' }, { id: undefined }]) {
      await expect(linkPrevisionToProcess(args({ process: { ...process(), ...bad } }), ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PROCESS_ID_CODE })
    }
    await expect(linkPrevisionToProcess(args({ previsionId: 'hist-x' }), ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    await expect(linkPrevisionToProcess(args({ previsionId: 'proc-1' }), ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    await expect(linkPrevisionToProcess(args({ expectedRevision: undefined }), ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    await expect(linkPrevisionToProcess(args({ buildLinked: null }), ADMIN)).rejects.toMatchObject({ code: CONTROL_INVALID_PATCH_CODE })
    await expect(linkPrevisionToProcess(undefined, ADMIN)).rejects.toBeTruthy()
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('sem usuário autenticado não grava', async () => {
    mockAuth.currentUser = null
    await expect(linkPrevisionToProcess(args(), ADMIN)).rejects.toThrow(/autenticado/)
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('auditoria só com o id do processo e a revisão (sem nome da previsão, kg nem preço); falha na auditoria não vira erro', async () => {
    linkTransaction({ [`controls/${PREVISION_ID}`]: previsionData() })
    mockCreateAuditEvent.mockRejectedValueOnce(new Error('audit down'))
    await expect(linkPrevisionToProcess(args(), ADMIN)).resolves.toEqual({ id: 'proc-con', revision: 1 })
    linkTransaction({ [`controls/${PREVISION_ID}`]: previsionData() })
    const second = { ...process(), id: 'proc-con-2' }
    await linkPrevisionToProcess(args({ process: second, buildLinked: (data) => buildLinkedFromPrevision(data, second, { tariffDocs: [], todayKey: '2030-03-01' }) }), ADMIN)
    const event = mockCreateAuditEvent.mock.calls[1][0]
    expect(event).toMatchObject({ action: 'Previsão vinculada ao processo', actor: 'Admin Teste', target: 'Controle proc-con-2 · revisão 1' })
    expect(JSON.stringify(event)).not.toMatch(/prev-|CON CN|1000|2,5|RESINA|ALFA/)
  })

  describe('fallback localStorage', () => {
    beforeEach(() => {
      state.configured = false
    })

    async function seed() {
      await createPrevisionControl(newPrevision({ draft: { etd: '2030-03-11', ddl: '2030-03-01', pod: 'NAVEGANTES' } }), ADMIN)
    }

    it('cria o controle do processo, regrava a Previsão com revisão +1 e grava os 2 registros do histórico', async () => {
      await seed()
      await expect(linkPrevisionToProcess(args({ expectedRevision: 1 }), ADMIN)).resolves.toEqual({ id: 'proc-con', revision: 1 })

      const linked = await getControl('proc-con')
      expect(linked).toMatchObject({ processId: 'proc-con', status: 'andamento', kind: 'CONSOLIDADO', revision: 1, createdById: 'local', sheetName: 'CON CN 901-26' })
      expect(linked.draft).toEqual({ etd: '2030-04-01', eta: '2030-05-10', pod: 'NAVEGANTES' })
      expect(linked.items[0]).toMatchObject({ source: 'chegadas', processItemId: 'pi-1' })

      const prevision = await getControl(PREVISION_ID)
      expect(prevision).toMatchObject({ processId: null, status: 'previsao', revision: 2, items: newPrevision().items })

      expect((await listControlHistory('proc-con')).map((entry) => [entry.revision, entry.kind, entry.event])).toEqual([[1, 'criacao', 'vinculoPrevisao']])
      expect((await listControlHistory(PREVISION_ID)).map((entry) => [entry.revision, entry.kind, entry.event])).toEqual([[2, 'vinculo', 'previsaoVinculada'], [1, 'criacao', 'previsao']])
    })

    it('revisão defasada, processo já existente e Previsão inexistente recusam sem gravar nada', async () => {
      await seed()
      await expect(linkPrevisionToProcess(args({ expectedRevision: 9 }), ADMIN)).rejects.toMatchObject({ code: CONTROL_REVISION_CONFLICT_CODE })
      await expect(linkPrevisionToProcess(args({ previsionId: 'prev-outro', expectedRevision: 1 }), ADMIN)).rejects.toMatchObject({ code: CONTROL_NOT_FOUND_CODE })
      await expect(linkPrevisionToProcess(args({ expectedRevision: 1 }), ADMIN)).resolves.toBeTruthy()
      // 2ª vez: a Previsão já está na revisão 2; mesmo com a revisão certa o processo já tem controle
      await expect(linkPrevisionToProcess(args({ expectedRevision: 2 }), ADMIN)).rejects.toMatchObject({ code: CONTROL_ALREADY_EXISTS_CODE })
      expect((await getControl(PREVISION_ID)).revision).toBe(2)
      expect(JSON.parse(window.localStorage.getItem('sq-comex-controls'))).toHaveLength(2)
    })

    it('depois do vínculo, quem editava a Previsão na revisão antiga toma conflito; os dois docs seguem na coleção', async () => {
      await seed()
      await linkPrevisionToProcess(args({ expectedRevision: 1 }), ADMIN)
      await expect(updateControl(PREVISION_ID, { draft: { etd: '2030-06-01' } }, { expectedRevision: 1 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_REVISION_CONFLICT_CODE })
      expect((await listControls()).map((item) => item.id).sort()).toEqual([PREVISION_ID, 'proc-con'])
    })
  })
})
