// @vitest-environment jsdom
// Repositório das lavagens de contêiner (C5.1). Firestore mockado; dados sintéticos (contêiner ALFU9000001,
// processo "TESTE FCL 001-26").
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockDoc, mockCollection, mockQuery, mockWhere, mockGetDocs, mockRunTransaction, mockServerTimestamp, mockCreateAuditEvent, mockAuth, state } =
  vi.hoisted(() => ({
    mockDoc: vi.fn((...args) => ({ path: args.slice(1).join('/') })),
    mockCollection: vi.fn((...args) => ({ collectionPath: args.slice(1).join('/') })),
    mockQuery: vi.fn((...args) => ({ query: args })),
    mockWhere: vi.fn((...args) => ({ where: args })),
    mockGetDocs: vi.fn(),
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
  query: (...args) => mockQuery(...args),
  where: (...args) => mockWhere(...args),
  getDocs: (...args) => mockGetDocs(...args),
  runTransaction: (...args) => mockRunTransaction(...args),
  serverTimestamp: (...args) => mockServerTimestamp(...args),
}))

vi.mock('../../src/services/auditRepository', () => ({
  createAuditEvent: (...args) => mockCreateAuditEvent(...args),
}))

import {
  CONTROL_WASH_INVALID_CODE,
  CONTROL_WASH_INVALID_PATCH_CODE,
  CONTROL_WASH_NOT_FOUND_CODE,
  CONTROL_WASH_PATCH_FIELDS,
  CONTROL_WASH_REVISION_CONFLICT_CODE,
  createControlWashes,
  deleteControlWash,
  generateManualWashId,
  listControlWashes,
  listControlWashesByProcess,
  updateControlWash,
} from '../../src/services/controlWashesRepository'
import { CONTROL_WASH_FIELDS, isValidWashId } from '../../src/features/controle/controlWashes'

const ADMIN = { name: 'Admin Teste', email: 'admin@sqquimica.com' }
const MAN_ID = 'man-ABCDEFGHIJ0123456789'
const ID_A = 'proc-1__ALFU9000001'

const autoWash = (container = 'ALFU9000001', overrides = {}) => ({
  id: `proc-1__${container}`,
  schemaVersion: 1,
  origin: 'auto',
  processId: 'proc-1',
  containerId: container,
  processRef: 'TESTE FCL 001-26',
  unit: container,
  returnedAt: '2026-01-05',
  status: 'devolucao-pendente',
  ...overrides,
})
const manualWash = (overrides = {}) => ({ id: MAN_ID, schemaVersion: 1, origin: 'manual', processRef: '', unit: 'ALFU9000001', status: 'devolucao-pendente', ...overrides })

// Transação falsa sobre um "banco" em memória { 'controlWashes/<id>': data }.
function fakeFirestore(initial = {}) {
  const store = new Map(Object.entries(initial))
  const sets = []
  const deletes = []
  mockRunTransaction.mockImplementation(async (_db, callback) => {
    const transaction = {
      get: vi.fn(async (ref) => ({ exists: () => store.has(ref.path), data: () => store.get(ref.path) })),
      set: vi.fn((ref, data) => sets.push({ path: ref.path, data })),
      delete: vi.fn((ref) => deletes.push(ref.path)),
    }
    const out = await callback(transaction)
    for (const entry of sets) store.set(entry.path, entry.data)
    for (const path of deletes) store.delete(path)
    return out
  })
  return { store, sets, deletes }
}

const stored = (overrides = {}) => ({
  schemaVersion: 1,
  revision: 3,
  origin: 'auto',
  processId: 'proc-1',
  containerId: 'ALFU9000001',
  processRef: 'TESTE FCL 001-26',
  unit: 'ALFU9000001',
  returnedAt: '2026-01-05',
  status: 'devolucao-pendente',
  createdAt: 'CREATED',
  createdById: 'uid-criador',
  createdByName: 'Criador',
  updatedAt: 'UPDATED',
  updatedById: 'uid-criador',
  updatedByName: 'Criador',
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  state.configured = true
  mockAuth.currentUser = { uid: 'uid-1' }
  mockCreateAuditEvent.mockResolvedValue(undefined)
  window.localStorage.clear()
})

describe('generateManualWashId', () => {
  it('gera man- + 20 alfanuméricos (o padrão das rules), válido para o modelo e diferente a cada chamada', () => {
    const ids = Array.from({ length: 50 }, () => generateManualWashId())
    for (const id of ids) {
      expect(id).toMatch(/^man-[A-Za-z0-9]{20}$/)
      expect(isValidWashId(id, { origin: 'manual' })).toBe(true)
    }
    expect(new Set(ids).size).toBe(50)
  })
})

describe('createControlWashes (Firestore)', () => {
  it('cria em transação com revision 1, serverTimestamp, uid e nome; só chaves permitidas pelas rules', async () => {
    const { sets } = fakeFirestore()
    const result = await createControlWashes([autoWash('ALFU9000001'), manualWash()], ADMIN)

    expect(result).toEqual({ created: 2, skipped: 0, total: 2, failedAt: null, error: null })
    expect(sets.map((entry) => entry.path)).toEqual(['controlWashes/proc-1__ALFU9000001', `controlWashes/${MAN_ID}`])
    for (const { data } of sets) {
      for (const key of Object.keys(data)) expect(CONTROL_WASH_FIELDS).toContain(key)
      expect(data).toMatchObject({
        schemaVersion: 1,
        revision: 1,
        createdAt: 'SERVER_TIMESTAMP',
        createdById: 'uid-1',
        createdByName: 'Admin Teste',
        updatedAt: 'SERVER_TIMESTAMP',
        updatedById: 'uid-1',
        updatedByName: 'Admin Teste',
      })
      expect('id' in data).toBe(false)
    }
  })

  it('pula a lavação que já existe (nunca sobrescreve) e cria só a que falta', async () => {
    const { sets, store } = fakeFirestore({ 'controlWashes/proc-1__ALFU9000001': stored({ status: 'pago', amountBrl: 1500 }) })
    const result = await createControlWashes([autoWash('ALFU9000001'), autoWash('ALFU9000002')], ADMIN)

    expect(result).toMatchObject({ created: 1, skipped: 1, total: 2 })
    expect(sets.map((entry) => entry.path)).toEqual(['controlWashes/proc-1__ALFU9000002'])
    expect(store.get('controlWashes/proc-1__ALFU9000001')).toMatchObject({ status: 'pago', amountBrl: 1500, revision: 3 })
  })

  it('reexecutar com a mesma entrada cria 0 (idempotente)', async () => {
    fakeFirestore()
    const entries = [autoWash('ALFU9000001'), autoWash('ALFU9000002')]
    expect((await createControlWashes(entries, ADMIN)).created).toBe(2)
    const second = await createControlWashes(entries, ADMIN)
    expect(second).toMatchObject({ created: 0, skipped: 2 })
    expect(mockCreateAuditEvent).toHaveBeenCalledTimes(1)
  })

  it('grava em lotes de 20 (uma transação por lote) e informa o progresso', async () => {
    const { sets } = fakeFirestore()
    const entries = Array.from({ length: 45 }, (_, position) => autoWash(`ALFU9${String(position).padStart(6, '0')}`))
    const onProgress = vi.fn()
    const result = await createControlWashes(entries, ADMIN, { onProgress })

    expect(result.created).toBe(45)
    expect(mockRunTransaction).toHaveBeenCalledTimes(3)
    expect(sets).toHaveLength(45)
    expect(onProgress.mock.calls.map(([progress]) => progress.done)).toEqual([20, 40, 45])
  })

  it('respeita batchSize informado', async () => {
    fakeFirestore()
    await createControlWashes([autoWash('ALFU9000001'), autoWash('ALFU9000002'), autoWash('ALFU9000003')], ADMIN, { batchSize: 2 })
    expect(mockRunTransaction).toHaveBeenCalledTimes(2)
  })

  it('lê antes de escrever (todas as leituras do lote antes do primeiro set)', async () => {
    const order = []
    mockRunTransaction.mockImplementation(async (_db, callback) => {
      const transaction = {
        get: vi.fn(async () => {
          order.push('get')
          return { exists: () => false, data: () => ({}) }
        }),
        set: vi.fn(() => order.push('set')),
      }
      return callback(transaction)
    })
    await createControlWashes([autoWash('ALFU9000001'), autoWash('ALFU9000002')], ADMIN)
    expect(order).toEqual(['get', 'get', 'set', 'set'])
  })

  it('omite chave opcional vazia (null, "" e undefined não vão ao Firestore)', async () => {
    const { sets } = fakeFirestore()
    await createControlWashes([manualWash({ returnedAt: null, paidAt: '', amountBrl: undefined, notes: '', returnRemoved: null })], ADMIN)
    const keys = Object.keys(sets[0].data)
    for (const key of ['returnedAt', 'paidAt', 'amountBrl', 'notes', 'returnRemoved', 'processId', 'containerId']) expect(keys).not.toContain(key)
    expect(sets[0].data.processRef).toBe('')
    expect(Object.values(sets[0].data)).not.toContain(null)
  })

  it('ignora os campos de autoria que vierem da tela (revision, createdById...)', async () => {
    const { sets } = fakeFirestore()
    await createControlWashes([manualWash({ revision: 99, createdById: 'intruso', updatedById: 'intruso', createdAt: 'x' })], ADMIN)
    expect(sets[0].data).toMatchObject({ revision: 1, createdById: 'uid-1', updatedById: 'uid-1', createdAt: 'SERVER_TIMESTAMP' })
  })

  it('lote inválido não grava nada: status fora da lista, id incoerente, id repetido e entrada que não é objeto', async () => {
    fakeFirestore()
    for (const bad of [
      [autoWash('ALFU9000001'), manualWash({ status: 'pendente' })],
      [autoWash('ALFU9000001', { id: 'proc-1__OUTRO' })],
      [manualWash({ id: 'man-curto' })],
      [autoWash('ALFU9000001'), autoWash('ALFU9000001')],
      [manualWash({ amountBrl: -5 })],
      [null],
    ]) {
      await expect(createControlWashes(bad, ADMIN)).rejects.toMatchObject({ code: CONTROL_WASH_INVALID_CODE })
    }
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('falha num lote devolve failedAt e o erro; o lote anterior fica gravado e repetir continua dali', async () => {
    const { store } = fakeFirestore()
    const entries = Array.from({ length: 25 }, (_, position) => autoWash(`ALFU9${String(position).padStart(6, '0')}`))
    const real = mockRunTransaction.getMockImplementation()
    let calls = 0
    mockRunTransaction.mockImplementation(async (...args) => {
      calls += 1
      if (calls === 2) throw new Error('quota')
      return real(...args)
    })
    const first = await createControlWashes(entries, ADMIN)
    expect(first).toMatchObject({ created: 20, failedAt: 20 })
    expect(first.error.message).toBe('quota')
    expect(store.size).toBe(20)

    const second = await createControlWashes(entries, ADMIN)
    expect(second).toMatchObject({ created: 5, skipped: 20, failedAt: null, error: null })
    expect(store.size).toBe(25)
  })

  it('sem usuário autenticado não grava', async () => {
    fakeFirestore()
    mockAuth.currentUser = null
    await expect(createControlWashes([manualWash()], ADMIN)).rejects.toThrow(/não autenticado/)
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('auditoria só com números: sem unidade, processo, valor ou nome do ator', async () => {
    fakeFirestore()
    await createControlWashes([autoWash('ALFU9000001', { amountBrl: 1500, notes: 'Obs' })], ADMIN)
    expect(mockCreateAuditEvent).toHaveBeenCalledTimes(1)
    const event = mockCreateAuditEvent.mock.calls[0][0]
    expect(event.target).toBe('Lavações · 1 criadas, 0 já existentes')
    const text = JSON.stringify(event.target)
    for (const secret of ['ALFU9000001', 'TESTE FCL', 'proc-1', '1500', 'Obs']) expect(text).not.toContain(secret)
  })

  it('falha na auditoria não vira erro (a escrita já foi feita)', async () => {
    fakeFirestore()
    mockCreateAuditEvent.mockRejectedValue(new Error('audit'))
    await expect(createControlWashes([manualWash()], ADMIN)).resolves.toMatchObject({ created: 1 })
  })

  it('nome do ator com mais de 120 caracteres é cortado (cabe nas rules)', async () => {
    const { sets } = fakeFirestore()
    await createControlWashes([manualWash()], { name: 'N'.repeat(300) })
    expect(sets[0].data.updatedByName).toHaveLength(120)
    expect(sets[0].data.createdByName).toHaveLength(120)
  })

  it('lista vazia não abre transação nem audita', async () => {
    fakeFirestore()
    expect(await createControlWashes([], ADMIN)).toMatchObject({ created: 0, total: 0 })
    expect(mockRunTransaction).not.toHaveBeenCalled()
    expect(mockCreateAuditEvent).not.toHaveBeenCalled()
  })
})

describe('updateControlWash (Firestore)', () => {
  const PATH = 'controlWashes/proc-1__ALFU9000001'
  const ID = 'proc-1__ALFU9000001'

  it('grava o doc inteiro com revision + 1, preservando origem, processo, contêiner e autoria de criação', async () => {
    const { sets } = fakeFirestore({ [PATH]: stored() })
    const result = await updateControlWash(ID, { status: 'pago', amountBrl: 1500, paidAt: '2026-02-10' }, { expectedRevision: 3 }, ADMIN)

    expect(result).toEqual({ revision: 4 })
    expect(sets).toHaveLength(1)
    expect(sets[0].data).toMatchObject({
      revision: 4,
      origin: 'auto',
      processId: 'proc-1',
      containerId: 'ALFU9000001',
      createdAt: 'CREATED',
      createdById: 'uid-criador',
      createdByName: 'Criador',
      status: 'pago',
      amountBrl: 1500,
      paidAt: '2026-02-10',
      updatedAt: 'SERVER_TIMESTAMP',
      updatedById: 'uid-1',
      updatedByName: 'Admin Teste',
    })
    for (const key of Object.keys(sets[0].data)) expect(CONTROL_WASH_FIELDS).toContain(key)
  })

  it('revisão defasada lança controlWash/revision-conflict e não grava', async () => {
    const { sets } = fakeFirestore({ [PATH]: stored({ revision: 5 }) })
    await expect(updateControlWash(ID, { status: 'pago' }, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_WASH_REVISION_CONFLICT_CODE })
    expect(sets).toHaveLength(0)
    expect(mockCreateAuditEvent).not.toHaveBeenCalled()
  })

  it('lavação inexistente lança controlWash/not-found', async () => {
    fakeFirestore()
    await expect(updateControlWash(ID, { status: 'pago' }, { expectedRevision: 1 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_WASH_NOT_FOUND_CODE })
  })

  it('null, "" e undefined REMOVEM a chave opcional (nunca vão como null)', async () => {
    const { sets } = fakeFirestore({ [PATH]: stored({ amountBrl: 1500, paidAt: '2026-02-10', notes: 'x', returnRemoved: true }) })
    await updateControlWash(ID, { amountBrl: null, paidAt: '', notes: undefined, returnRemoved: null, returnedAt: null }, { expectedRevision: 3 }, ADMIN)
    const keys = Object.keys(sets[0].data)
    for (const key of ['amountBrl', 'paidAt', 'notes', 'returnRemoved', 'returnedAt']) expect(keys).not.toContain(key)
    expect(Object.values(sets[0].data)).not.toContain(null)
  })

  it('marca returnRemoved e altera processRef (aceita vazio) e unidade', async () => {
    const { sets } = fakeFirestore({ [PATH]: stored() })
    await updateControlWash(ID, { returnRemoved: true, processRef: '', unit: 'ALFU9000009' }, { expectedRevision: 3 }, ADMIN)
    expect(sets[0].data).toMatchObject({ returnRemoved: true, processRef: '', unit: 'ALFU9000009' })
  })

  it('recusa campo fora da lista (origin, processId, containerId, revision, createdById), patch vazio e revisão ausente', async () => {
    fakeFirestore({ [PATH]: stored() })
    for (const patch of [{ origin: 'manual' }, { processId: 'proc-9' }, { containerId: 'X' }, { revision: 9 }, { createdById: 'x' }, {}, null, { status: '' }, { unit: null }]) {
      await expect(updateControlWash(ID, patch, { expectedRevision: 3 }, ADMIN), JSON.stringify(patch)).rejects.toMatchObject({ code: CONTROL_WASH_INVALID_PATCH_CODE })
    }
    await expect(updateControlWash(ID, { status: 'pago' }, {}, ADMIN)).rejects.toMatchObject({ code: CONTROL_WASH_INVALID_PATCH_CODE })
    await expect(updateControlWash('', { status: 'pago' }, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_WASH_INVALID_PATCH_CODE })
    expect(mockRunTransaction).not.toHaveBeenCalled()
    expect(CONTROL_WASH_PATCH_FIELDS).toEqual(['status', 'amountBrl', 'paidAt', 'returnedAt', 'notes', 'returnRemoved', 'processRef', 'unit'])
  })

  it('valida o documento final: status inválido, valor negativo, data inválida e observação longa viram invalid-patch', async () => {
    const { sets } = fakeFirestore({ [PATH]: stored() })
    for (const patch of [{ status: 'pendente' }, { amountBrl: -1 }, { amountBrl: 1000001 }, { paidAt: '10/02/2026' }, { notes: 'x'.repeat(501) }, { unit: 'x'.repeat(21) }]) {
      await expect(updateControlWash(ID, patch, { expectedRevision: 3 }, ADMIN), JSON.stringify(patch)).rejects.toMatchObject({ code: CONTROL_WASH_INVALID_PATCH_CODE })
    }
    expect(sets).toHaveLength(0)
  })

  it('auditoria só com a revisão e os nomes dos campos (sem valor, unidade ou nome)', async () => {
    fakeFirestore({ [PATH]: stored() })
    await updateControlWash(ID, { status: 'pago', amountBrl: 1500 }, { expectedRevision: 3 }, ADMIN)
    const event = mockCreateAuditEvent.mock.calls[0][0]
    expect(event.target).toBe('Lavação · revisão 4 · status, amountBrl')
    for (const secret of ['ALFU9000001', 'TESTE FCL', 'proc-1', '1500']) expect(event.target).not.toContain(secret)
  })

  it('sem usuário autenticado não grava', async () => {
    fakeFirestore({ [PATH]: stored() })
    mockAuth.currentUser = null
    await expect(updateControlWash(ID, { status: 'pago' }, { expectedRevision: 3 }, ADMIN)).rejects.toThrow(/não autenticado/)
  })
})

describe('deleteControlWash (Firestore)', () => {
  const PATH = 'controlWashes/proc-1__ALFU9000001'
  const ID = 'proc-1__ALFU9000001'

  it('apaga o documento na transação, com a revisão conferida, e devolve { deleted: true }', async () => {
    const { store, deletes, sets } = fakeFirestore({ [PATH]: stored() })
    await expect(deleteControlWash(ID, { expectedRevision: 3 }, ADMIN)).resolves.toEqual({ deleted: true })
    expect(deletes).toEqual([PATH])
    expect(sets).toHaveLength(0)
    expect(store.has(PATH)).toBe(false)
  })

  it('revisão defasada lança revision-conflict e não apaga', async () => {
    const { store, deletes } = fakeFirestore({ [PATH]: stored({ revision: 5 }) })
    await expect(deleteControlWash(ID, { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_WASH_REVISION_CONFLICT_CODE })
    expect(deletes).toHaveLength(0)
    expect(store.has(PATH)).toBe(true)
    expect(mockCreateAuditEvent).not.toHaveBeenCalled()
  })

  it('lavação inexistente lança not-found', async () => {
    fakeFirestore()
    await expect(deleteControlWash(ID, { expectedRevision: 1 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_WASH_NOT_FOUND_CODE })
  })

  it('exige id e revisão inteira (nada de apagar sem a revisão)', async () => {
    fakeFirestore({ [PATH]: stored() })
    await expect(deleteControlWash('', { expectedRevision: 3 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_WASH_INVALID_PATCH_CODE })
    await expect(deleteControlWash(ID, {}, ADMIN)).rejects.toMatchObject({ code: CONTROL_WASH_INVALID_PATCH_CODE })
    await expect(deleteControlWash(ID, { expectedRevision: '3' }, ADMIN)).rejects.toMatchObject({ code: CONTROL_WASH_INVALID_PATCH_CODE })
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('auditoria só com a origem (sem unidade, processo, valor ou nome do ator)', async () => {
    fakeFirestore({ [PATH]: stored() })
    await deleteControlWash(ID, { expectedRevision: 3 }, ADMIN)
    expect(mockCreateAuditEvent).toHaveBeenCalledTimes(1)
    const [event] = mockCreateAuditEvent.mock.calls[0]
    expect(event.action).toBe('Lavação de contêiner excluída')
    expect(event.target).toBe('Lavação · origem auto')
    expect(JSON.stringify(event)).not.toMatch(/ALFU|TESTE FCL/)
  })

  it('sem usuário autenticado não apaga', async () => {
    mockAuth.currentUser = null
    fakeFirestore({ [PATH]: stored() })
    await expect(deleteControlWash(ID, { expectedRevision: 3 }, ADMIN)).rejects.toThrow()
    expect(mockRunTransaction).not.toHaveBeenCalled()
  })

  it('falha na auditoria não vira erro (o documento já foi apagado)', async () => {
    mockCreateAuditEvent.mockRejectedValue(new Error('x'))
    fakeFirestore({ [PATH]: stored() })
    await expect(deleteControlWash(ID, { expectedRevision: 3 }, ADMIN)).resolves.toEqual({ deleted: true })
  })
})

describe('listControlWashes e listControlWashesByProcess', () => {
  it('lista tudo e normaliza datas e revisão', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        { id: ID_A, data: () => stored({ createdAt: { toDate: () => new Date(2026, 0, 1) }, revision: undefined }) },
        { id: 'hist-x', data: () => ({ origin: 'planilha' }) },
      ],
    })
    const list = await listControlWashes()
    expect(mockCollection).toHaveBeenCalledWith({}, 'controlWashes')
    expect(list).toHaveLength(2)
    expect(list[0]).toMatchObject({ id: ID_A, revision: 0 })
    expect(list[0].createdAt).toBeInstanceOf(Date)
    expect(list[1]).toMatchObject({ id: 'hist-x', revision: 0, createdAt: null, updatedAt: null })
  })

  it('por processo: where processId == id; id vazio não consulta', async () => {
    mockGetDocs.mockResolvedValue({ docs: [{ id: ID_A, data: () => stored() }] })
    const list = await listControlWashesByProcess(' proc-1 ')
    expect(mockWhere).toHaveBeenCalledWith('processId', '==', 'proc-1')
    expect(list.map((wash) => wash.id)).toEqual([ID_A])
    mockGetDocs.mockClear()
    expect(await listControlWashesByProcess('')).toEqual([])
    expect(await listControlWashesByProcess(null)).toEqual([])
    expect(mockGetDocs).not.toHaveBeenCalled()
  })
})

describe('fallback local (sem Firebase configurado)', () => {
  beforeEach(() => {
    state.configured = false
  })

  it('cria, lista, filtra por processo e pula o existente', async () => {
    const result = await createControlWashes([autoWash('ALFU9000001'), manualWash()], ADMIN)
    expect(result).toMatchObject({ created: 2, skipped: 0 })
    expect(mockRunTransaction).not.toHaveBeenCalled()

    const again = await createControlWashes([autoWash('ALFU9000001')], ADMIN)
    expect(again).toMatchObject({ created: 0, skipped: 1 })

    const all = await listControlWashes()
    expect(all.map((wash) => wash.id)).toEqual([ID_A, MAN_ID])
    expect(all[0]).toMatchObject({ revision: 1, createdById: 'local', createdByName: 'Admin Teste' })
    expect((await listControlWashesByProcess('proc-1')).map((wash) => wash.id)).toEqual([ID_A])
    expect(await listControlWashesByProcess('proc-9')).toEqual([])
    expect(JSON.parse(window.localStorage.getItem('sq-comex-control-washes'))).toHaveLength(2)
  })

  it('atualiza com revision + 1; conflito e inexistente lançam os códigos', async () => {
    await createControlWashes([autoWash('ALFU9000001')], ADMIN)
    expect(await updateControlWash(ID_A, { status: 'pago', amountBrl: 800 }, { expectedRevision: 1 }, ADMIN)).toEqual({ revision: 2 })
    const [wash] = await listControlWashes()
    expect(wash).toMatchObject({ status: 'pago', amountBrl: 800, revision: 2, origin: 'auto', processId: 'proc-1', updatedByName: 'Admin Teste' })
    await expect(updateControlWash(ID_A, { status: 'isento' }, { expectedRevision: 1 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_WASH_REVISION_CONFLICT_CODE })
    await expect(updateControlWash('proc-9__X', { status: 'pago' }, { expectedRevision: 1 }, ADMIN)).rejects.toMatchObject({ code: CONTROL_WASH_NOT_FOUND_CODE })
  })

  it('storage corrompido vira lista vazia', async () => {
    window.localStorage.setItem('sq-comex-control-washes', '{nao e json')
    expect(await listControlWashes()).toEqual([])
    window.localStorage.setItem('sq-comex-control-washes', '{"a":1}')
    expect(await listControlWashes()).toEqual([])
  })
})
