// Functions da Next Shipping: agenda `syncNextShipping`, callable `refreshNextShipping` e as decisoes do admin
// (`applyNextShippingProposal` / `dismissNextShippingProposal`).
// Sem rede: cliente, store e rodada sao mockados; os segredos sao valores fake reconheciveis se vazarem.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  getHandler,
  mockFirestoreApi,
  mockLogger,
  mocks,
  resetSecrets,
  setSecretValue,
  setupFirestoreChain,
} from '../setup-triggers.js'

const { applyMock, createClientMock, createStoreMock, dismissMock, runSyncMock } = vi.hoisted(() => ({
  applyMock: vi.fn(),
  createClientMock: vi.fn(),
  createStoreMock: vi.fn(),
  dismissMock: vi.fn(),
  runSyncMock: vi.fn(),
}))

vi.mock('firebase-admin/app', () => mocks.firebaseApp)
vi.mock('firebase-admin/auth', () => mocks.firebaseAuth)
vi.mock('firebase-admin/firestore', () => mocks.firebaseFirestore())
vi.mock('firebase-functions/v2/firestore', () => mocks.firebaseFirestoreTriggers())
vi.mock('firebase-functions/v2/https', () => ({
  onCall: vi.fn((opts, handler) => ({ __opts: opts, __handler: typeof opts === 'function' ? opts : handler })),
  onRequest: vi.fn((opts, handler) => ({ __handler: typeof opts === 'function' ? opts : handler, __opts: opts })),
  HttpsError: class HttpsError extends Error {
    constructor(code, message) {
      super(message)
      this.code = code
    }
  },
}))
vi.mock('firebase-functions/params', () => mocks.firebaseParams())
vi.mock('firebase-functions/logger', () => mocks.firebaseLogger())
vi.mock('nodemailer', () => mocks.nodemailer())
vi.mock('../../functions/src/nextShipping/nextShippingClient.js', () => ({ createNextShippingClient: createClientMock }))
vi.mock('../../functions/src/nextShipping/nextShippingStore.js', () => ({ createNextShippingStore: createStoreMock }))
vi.mock('../../functions/src/nextShipping/nextShippingSync.js', () => ({ runNextShippingSync: runSyncMock }))
vi.mock('../../functions/src/nextShipping/nextShippingProposals.js', () => {
  class ProposalError extends Error {
    constructor(code) {
      super(code)
      this.code = code
    }
  }
  return { ProposalError, createNextShippingProposals: () => ({ applyProposal: applyMock, dismissProposal: dismissMock }) }
})

const { syncNextShipping, refreshNextShipping, applyNextShippingProposal, dismissNextShippingProposal } = await import(
  '../../functions/index.js'
)
const { ProposalError } = await import('../../functions/src/nextShipping/nextShippingProposals.js')

const FAKE_LOGIN = 'login-fake-ns-0451'
const FAKE_TOKEN = 'token-fake-ns-0451'

const ADMIN_PROFILE = { id: 'admin-1', role: 'admin', status: 'Ativo', email: 'admin1@sqquimica.com', name: 'Admin Um' }
const adminAuth = { uid: 'admin-1', token: { role: 'admin', status: 'Ativo', email: 'admin1@sqquimica.com' } }

const COUNTS = { candidates: 3, semChave: 0, naoEncontrado: 0, propostas: 2, semMudanca: 1, falhas: 0, campos: 5 }
const RESULT_OK = { outcome: 'ok', counts: COUNTS, abortCode: null }

let auditAdd
const fakeClient = { getShipmentByHouse: vi.fn() }
const fakeStore = {}

function setupDb() {
  setupFirestoreChain({
    users: [
      { id: 'admin-1', data: ADMIN_PROFILE },
      { id: 'user-1', data: { id: 'user-1', role: 'user', status: 'Ativo', email: 'user1@sqquimica.com' } },
    ],
  })
  const usersChain = mockFirestoreApi.collection.getMockImplementation()
  auditAdd = vi.fn().mockResolvedValue({ id: 'audit-1' })
  mockFirestoreApi.collection.mockImplementation((name) => (name === 'audits' ? { add: auditAdd } : usersChain(name)))
}

beforeEach(() => {
  vi.clearAllMocks()
  resetSecrets()
  setSecretValue('NEXT_SHIPPING_LOGIN', FAKE_LOGIN)
  setSecretValue('NEXT_SHIPPING_TOKEN', FAKE_TOKEN)
  createClientMock.mockReturnValue(fakeClient)
  createStoreMock.mockReturnValue(fakeStore)
  runSyncMock.mockResolvedValue(RESULT_OK)
  setupDb()
})

const everythingLogged = () => JSON.stringify([mockLogger.info.mock.calls, mockLogger.warn.mock.calls, mockLogger.error.mock.calls])

describe('syncNextShipping - schedule', () => {
  it('seg-sex 08:30, 12:30 e 17:30 em America/Sao_Paulo, 1 retry, southamerica-east1, 1 instancia', () => {
    expect(syncNextShipping.__endpoint.scheduleTrigger).toMatchObject({
      schedule: '30 8,12,17 * * 1-5',
      timeZone: 'America/Sao_Paulo',
      retryConfig: { retryCount: 1 },
    })
    expect(syncNextShipping.__endpoint.region).toEqual(['southamerica-east1'])
    expect(syncNextShipping.__endpoint.timeoutSeconds).toBe(300)
    expect(syncNextShipping.__endpoint.maxInstances).toBe(1)
  })

  it('declara os 2 segredos so por nome', () => {
    expect(syncNextShipping.__endpoint.secretEnvironmentVariables.map((entry) => entry.key).sort()).toEqual([
      'NEXT_SHIPPING_LOGIN',
      'NEXT_SHIPPING_TOKEN',
    ])
  })

  it('roda a rodada com trigger agenda lendo os segredos na execucao', async () => {
    await syncNextShipping.run({})
    expect(createClientMock).toHaveBeenCalledWith({ login: FAKE_LOGIN, apiToken: FAKE_TOKEN })
    expect(runSyncMock).toHaveBeenCalledWith({
      client: fakeClient,
      store: fakeStore,
      notifier: expect.any(Object),
      trigger: 'agenda',
      processId: null,
      onFailure: expect.any(Function),
    })
  })

  it('api_indisponivel faz a execucao falhar (retry); os demais abortos so logam erro', async () => {
    runSyncMock.mockResolvedValueOnce({ outcome: 'abortado:api_indisponivel', counts: COUNTS, abortCode: 'api_indisponivel' })
    await expect(syncNextShipping.run({})).rejects.toThrow('next_shipping_abortado_api_indisponivel')

    for (const code of ['auth_falhou', 'limite_excedido', 'excesso_processos']) {
      mockLogger.error.mockClear()
      runSyncMock.mockResolvedValueOnce({ outcome: `abortado:${code}`, counts: COUNTS, abortCode: code })
      await expect(syncNextShipping.run({})).resolves.toBeUndefined()
      expect(mockLogger.error).toHaveBeenCalledTimes(1)
    }
  })

  it('o log tem so outcome e contagens, nunca segredo', async () => {
    await syncNextShipping.run({})
    expect(mockLogger.info).toHaveBeenCalledWith('Next Shipping processada.', { trigger: 'agenda', outcome: 'ok', counts: COUNTS })
    expect(everythingLogged()).not.toContain(FAKE_LOGIN)
    expect(everythingLogged()).not.toContain(FAKE_TOKEN)
  })
})

describe('refreshNextShipping - callable so admin', () => {
  it('southamerica-east1, 300 s e os 2 segredos', () => {
    expect(refreshNextShipping.__opts).toMatchObject({ region: 'southamerica-east1', timeoutSeconds: 300 })
    expect(refreshNextShipping.__opts.secrets.map((secret) => secret.name).sort()).toEqual(['NEXT_SHIPPING_LOGIN', 'NEXT_SHIPPING_TOKEN'])
  })

  it('nao autenticado e perfis sem admin sao negados sem tocar na Next', async () => {
    const handler = getHandler(refreshNextShipping)
    await expect(handler({ auth: undefined, data: {} })).rejects.toMatchObject({ code: 'unauthenticated' })
    for (const role of ['user', 'logistica', 'compras', 'viewer']) {
      setupFirestoreChain({ users: [{ id: 'user-1', data: { id: 'user-1', role, status: 'Ativo', email: 'user1@sqquimica.com' } }] })
      const auth = { uid: 'user-1', token: { role, status: 'Ativo', email: 'user1@sqquimica.com' } }
      await expect(handler({ auth, data: {} })).rejects.toMatchObject({ code: 'permission-denied' })
    }
    expect(createClientMock).not.toHaveBeenCalled()
    expect(runSyncMock).not.toHaveBeenCalled()
  })

  it('admin roda todos (sem processId) e recebe outcome e contagens', async () => {
    const response = await getHandler(refreshNextShipping)({ auth: adminAuth, data: {} })
    expect(runSyncMock).toHaveBeenCalledWith({
      client: fakeClient,
      store: fakeStore,
      notifier: expect.any(Object),
      trigger: 'manual',
      processId: null,
      onFailure: expect.any(Function),
    })
    expect(response).toEqual({ outcome: 'ok', counts: COUNTS })
    expect(JSON.stringify(response)).not.toContain(FAKE_TOKEN)
  })

  it('processId valido vai so para esse processo; invalido e recusado', async () => {
    const handler = getHandler(refreshNextShipping)
    await handler({ auth: adminAuth, data: { processId: 'proc_ABC-123' } })
    expect(runSyncMock).toHaveBeenLastCalledWith(expect.objectContaining({ trigger: 'manual', processId: 'proc_ABC-123' }))

    runSyncMock.mockClear()
    for (const processId of ['a/b', '', 123, 'x'.repeat(200)]) {
      await expect(handler({ auth: adminAuth, data: { processId } })).rejects.toMatchObject({ code: 'invalid-argument' })
    }
    expect(runSyncMock).not.toHaveBeenCalled()
  })

  it('audita ator e resultado, sem segredo', async () => {
    await getHandler(refreshNextShipping)({ auth: adminAuth, data: { processId: 'p1' } })
    expect(auditAdd).toHaveBeenCalledTimes(1)
    const entry = JSON.stringify(auditAdd.mock.calls[0][0])
    expect(entry).toContain('Next Shipping')
    expect(entry).toContain('processes/p1')
    expect(entry).not.toContain(FAKE_TOKEN)
    expect(entry).not.toContain(FAKE_LOGIN)
  })

  it('erro da rodada vira internal generico, e a mensagem original nao vaza', async () => {
    runSyncMock.mockRejectedValueOnce(Object.assign(new Error(`falha com ${FAKE_TOKEN}`), { code: 'rede_falhou' }))
    const error = await getHandler(refreshNextShipping)({ auth: adminAuth, data: {} }).catch((caught) => caught)
    expect(error.code).toBe('internal')
    expect(error.message).not.toContain(FAKE_TOKEN)
    expect(everythingLogged()).not.toContain(FAKE_TOKEN)
    expect(JSON.stringify(auditAdd.mock.calls)).toContain('erro:rede_falhou')
  })
})

describe('applyNextShippingProposal / dismissNextShippingProposal - decisao so do admin', () => {
  const callables = [
    ['aplicar', applyNextShippingProposal, applyMock],
    ['ignorar', dismissNextShippingProposal, dismissMock],
  ]

  it('sem segredos da Next (so Firestore) e em us-central1', () => {
    for (const [, callable] of callables) {
      expect(callable.__opts).toMatchObject({ region: 'us-central1' })
      expect(callable.__opts.secrets).toBeUndefined()
    }
  })

  it.each(callables)('%s: nao autenticado e perfis sem admin sao negados sem decidir nada', async (_name, callable, mock) => {
    const handler = getHandler(callable)
    await expect(handler({ auth: undefined, data: { processId: 'p1', signature: 's' } })).rejects.toMatchObject({
      code: 'unauthenticated',
    })
    for (const role of ['user', 'logistica', 'compras', 'viewer']) {
      setupFirestoreChain({ users: [{ id: 'user-1', data: { id: 'user-1', role, status: 'Ativo', email: 'user1@sqquimica.com' } }] })
      const auth = { uid: 'user-1', token: { role, status: 'Ativo', email: 'user1@sqquimica.com' } }
      await expect(handler({ auth, data: { processId: 'p1', signature: 's' } })).rejects.toMatchObject({ code: 'permission-denied' })
    }
    expect(mock).not.toHaveBeenCalled()
  })

  it.each(callables)('%s: processId e assinatura invalidos sao recusados', async (_name, callable, mock) => {
    const handler = getHandler(callable)
    for (const data of [
      {},
      { processId: 'a/b', signature: 's' },
      { processId: 'p1' },
      { processId: 'p1', signature: '' },
      { processId: 'p1', signature: 123 },
      { processId: 'p1', signature: 'x'.repeat(2001) },
    ]) {
      await expect(handler({ auth: adminAuth, data })).rejects.toMatchObject({ code: 'invalid-argument' })
    }
    expect(mock).not.toHaveBeenCalled()
  })

  it('aplicar: usa o admin autenticado como ator e audita (sem valores do embarque)', async () => {
    applyMock.mockResolvedValue({ fields: ['eta', 'vesselName'] })
    const response = await getHandler(applyNextShippingProposal)({ auth: adminAuth, data: { processId: 'p1', signature: 'sig-1' } })
    expect(response).toEqual({ ok: true })
    expect(applyMock).toHaveBeenCalledWith({ processId: 'p1', signature: 'sig-1', actor: { uid: 'admin-1', name: 'Admin Um' } })
    const entry = JSON.stringify(auditAdd.mock.calls[0][0])
    expect(entry).toContain('processes/p1')
    expect(entry).toContain('eta, vesselName')
  })

  it('ignorar: usa o admin autenticado como ator e audita', async () => {
    dismissMock.mockResolvedValue(undefined)
    const response = await getHandler(dismissNextShippingProposal)({ auth: adminAuth, data: { processId: 'p1', signature: 'sig-1' } })
    expect(response).toEqual({ ok: true })
    expect(dismissMock).toHaveBeenCalledWith({ processId: 'p1', signature: 'sig-1', actor: { uid: 'admin-1', name: 'Admin Um' } })
    expect(auditAdd).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['proposta_inexistente', 'failed-precondition'],
    ['proposta_mudou', 'failed-precondition'],
    ['processo_mudou', 'failed-precondition'],
    ['processo_inexistente', 'not-found'],
  ])('erro de dominio %s vira %s com mensagem em portugues, sem auditar sucesso', async (code, httpsCode) => {
    applyMock.mockRejectedValue(new ProposalError(code))
    const error = await getHandler(applyNextShippingProposal)({
      auth: adminAuth,
      data: { processId: 'p1', signature: 'sig-1' },
    }).catch((caught) => caught)
    expect(error.code).toBe(httpsCode)
    expect(error.message).not.toContain(code)
    expect(auditAdd).not.toHaveBeenCalled()
  })

  it('erro inesperado vira internal generico, sem vazar a mensagem', async () => {
    dismissMock.mockRejectedValue(new Error('firestore com detalhe interno'))
    const error = await getHandler(dismissNextShippingProposal)({
      auth: adminAuth,
      data: { processId: 'p1', signature: 'sig-1' },
    }).catch((caught) => caught)
    expect(error.code).toBe('internal')
    expect(error.message).not.toContain('detalhe interno')
    expect(everythingLogged()).not.toContain('detalhe interno')
  })
})
