// Funcoes da leitura da FUP pelo ADMB Hub (S3): agenda `syncFupFromHub` e callable `refreshFupFromHub` (so' admin).
// Sem rede e sem `pg`: o leitor, o store e a rodada sao mockados; o segredo e' um valor fake que nao parece URL.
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

const { createFupHubReaderMock, createFupHubStoreMock, runFupHubSyncMock } = vi.hoisted(() => ({
  createFupHubReaderMock: vi.fn(),
  createFupHubStoreMock: vi.fn(),
  runFupHubSyncMock: vi.fn(),
}))

vi.mock('firebase-admin/app', () => mocks.firebaseApp)
vi.mock('firebase-admin/auth', () => mocks.firebaseAuth)
vi.mock('firebase-admin/firestore', () => mocks.firebaseFirestore())
vi.mock('firebase-functions/v2/firestore', () => mocks.firebaseFirestoreTriggers())
// `onCall` guarda as opcoes (regiao, segredos) para o teste conferir.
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
vi.mock('../../functions/src/erp/fupHubClient.js', () => ({ createFupHubReader: createFupHubReaderMock }))
vi.mock('../../functions/src/erp/fupHubStore.js', () => ({ createFupHubStore: createFupHubStoreMock }))
vi.mock('../../functions/src/erp/fupHubSync.js', () => ({ runFupHubSync: runFupHubSyncMock }))

const { syncFupFromHub, refreshFupFromHub } = await import('../../functions/index.js')

// Valor fake do segredo: nao e' URL, so' precisa ser reconhecivel se vazar para log/retorno/auditoria.
const FAKE_SECRET = 'valor-fake-do-segredo-fup-hub-0451'

const ADMIN_PROFILE = { id: 'admin-1', role: 'admin', status: 'Ativo', email: 'admin1@sqquimica.com', name: 'Admin Um' }
const USER_PROFILE = { id: 'user-1', role: 'user', status: 'Ativo', email: 'user1@sqquimica.com', name: 'Usuario Um' }

const adminAuth = { uid: 'admin-1', token: { role: 'admin', status: 'Ativo', email: 'admin1@sqquimica.com' } }
const userAuth = { uid: 'user-1', token: { role: 'user', status: 'Ativo', email: 'user1@sqquimica.com' } }

const RESULT_OK = { outcome: 'gravado', asOf: '2099-01-15 08:57:03', counts: { read: 3, written: 3, inactivated: 0, discardedInvalid: 0 } }

let auditAdd
const fakeReader = { readSync: vi.fn(), end: vi.fn() }
const fakeStore = { readMeta: vi.fn() }

function setupDb() {
  setupFirestoreChain({
    users: [
      { id: 'admin-1', data: ADMIN_PROFILE },
      { id: 'user-1', data: USER_PROFILE },
    ],
  })
  const usersChain = mockFirestoreApi.collection.getMockImplementation()
  auditAdd = vi.fn().mockResolvedValue({ id: 'audit-1' })
  mockFirestoreApi.collection.mockImplementation((name) => (name === 'audits' ? { add: auditAdd } : usersChain(name)))
}

beforeEach(() => {
  vi.clearAllMocks()
  resetSecrets()
  setSecretValue('FUP_HUB_PG_URL', FAKE_SECRET)
  createFupHubReaderMock.mockReturnValue(fakeReader)
  createFupHubStoreMock.mockReturnValue(fakeStore)
  runFupHubSyncMock.mockResolvedValue(RESULT_OK)
  setupDb()
})

function everythingLogged() {
  return JSON.stringify([mockLogger.info.mock.calls, mockLogger.warn.mock.calls, mockLogger.error.mock.calls])
}

describe('syncFupFromHub - metadados do schedule', () => {
  it('seg-sex 08:20 e 12:20 em America/Sao_Paulo, 1 retry, regiao us-central1', () => {
    expect(syncFupFromHub.__endpoint.scheduleTrigger).toMatchObject({
      schedule: '20 8,12 * * 1-5',
      timeZone: 'America/Sao_Paulo',
      retryConfig: { retryCount: 1 },
    })
    expect(syncFupFromHub.__endpoint.region).toEqual(['us-central1'])
    expect(syncFupFromHub.__endpoint.timeoutSeconds).toBe(120)
    expect(syncFupFromHub.__endpoint.maxInstances).toBe(1)
  })

  it('declara o segredo FUP_HUB_PG_URL so por nome', () => {
    expect(syncFupFromHub.__endpoint.secretEnvironmentVariables).toEqual([
      expect.objectContaining({ key: 'FUP_HUB_PG_URL' }),
    ])
  })

  it('requer a Cloud Scheduler API', () => {
    expect(syncFupFromHub.__requiredAPIs.map((entry) => entry.api)).toContain('cloudscheduler.googleapis.com')
  })
})

describe('syncFupFromHub - execucao', () => {
  it('roda a rodada com trigger agenda, sem force, lendo o segredo na execucao', async () => {
    await syncFupFromHub.run({})

    expect(createFupHubReaderMock).toHaveBeenCalledTimes(1)
    expect(createFupHubReaderMock).toHaveBeenCalledWith({ connectionString: FAKE_SECRET })
    expect(runFupHubSyncMock).toHaveBeenCalledWith({
      reader: fakeReader,
      store: fakeStore,
      trigger: 'agenda',
      force: false,
      forceDrop: false,
    })
  })

  it('sem_mudanca, hub_falhou e em_andamento nao quebram a execucao', async () => {
    for (const outcome of ['sem_mudanca', 'hub_falhou', 'em_andamento']) {
      runFupHubSyncMock.mockResolvedValueOnce({ ...RESULT_OK, outcome })
      await expect(syncFupFromHub.run({})).resolves.toBeUndefined()
    }
  })

  it.each(['conexao_falhou', 'consulta_falhou', 'leitura_falhou'])(
    'aborto transitorio (%s) faz a execucao falhar (monitoramento + retry) e loga o detalhe seguro',
    async (code) => {
      const abortDetail = { driverCode: 'SELF_SIGNED_CERT_IN_CHAIN', stage: 'connect' }
      runFupHubSyncMock.mockResolvedValueOnce({ ...RESULT_OK, asOf: '', outcome: `abortado:${code}`, abortDetail })
      await expect(syncFupFromHub.run({})).rejects.toThrow(`fup_hub_abortado_${code}`)
      expect(mockLogger.warn).toHaveBeenCalledWith(expect.any(String), {
        trigger: 'agenda',
        outcome: `abortado:${code}`,
        asOf: '',
        abortDetail,
      })
      expect(mockLogger.error).not.toHaveBeenCalled()
    }
  )

  it.each([
    'queda_itens',
    'lista_vazia',
    'item_repetido',
    'financeiro_vazio',
    'financeiro_repetido',
    'colunas_divergentes',
    'conexao_invalida',
    'asof_ausente',
  ])('aborto deterministico (%s) so loga erro, sem lancar (retry nao ajudaria)', async (code) => {
    runFupHubSyncMock.mockResolvedValueOnce({ ...RESULT_OK, outcome: `abortado:${code}`, abortDetail: null })
    await expect(syncFupFromHub.run({})).resolves.toBeUndefined()
    expect(mockLogger.error).toHaveBeenCalledTimes(1)
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ trigger: 'agenda', outcome: `abortado:${code}`, abortDetail: null })
    )
    expect(mockLogger.warn).not.toHaveBeenCalled()
  })

  it('erro inesperado da rodada (ex.: Firestore) propaga para o retry', async () => {
    runFupHubSyncMock.mockRejectedValueOnce(new Error('firestore indisponivel'))
    await expect(syncFupFromHub.run({})).rejects.toThrow('firestore indisponivel')
  })

  it('o log de aborto carrega o codigo do driver e nunca segredo, host ou mensagem', async () => {
    // O sync so entrega { driverCode, stage }; o log repassa so isso.
    runFupHubSyncMock.mockResolvedValueOnce({
      ...RESULT_OK,
      outcome: 'abortado:conexao_falhou',
      abortDetail: { driverCode: '28P01', stage: 'connect' },
    })
    await expect(syncFupFromHub.run({})).rejects.toBeTruthy()
    const logged = everythingLogged()
    expect(logged).toContain('28P01')
    expect(logged).not.toContain(FAKE_SECRET)
    expect(logged).not.toContain('host-secreto')
  })

  it('o log tem so outcome, data da carga e contagens (sem segredo)', async () => {
    await syncFupFromHub.run({})
    expect(mockLogger.info).toHaveBeenCalledWith('FUP do Hub processada.', {
      trigger: 'agenda',
      outcome: 'gravado',
      asOf: RESULT_OK.asOf,
      counts: RESULT_OK.counts,
    })
    expect(everythingLogged()).not.toContain(FAKE_SECRET)
  })
})

describe('refreshFupFromHub - callable so admin', () => {
  it('usa a regiao us-central1 e declara o segredo', () => {
    expect(refreshFupFromHub.__opts).toMatchObject({ region: 'us-central1', timeoutSeconds: 120 })
    expect(refreshFupFromHub.__opts.secrets.map((secret) => secret.name)).toEqual(['FUP_HUB_PG_URL'])
  })

  it('nao autenticado e negado e nao toca no Hub', async () => {
    const handler = getHandler(refreshFupFromHub)
    await expect(handler({ auth: undefined, data: {} })).rejects.toMatchObject({ code: 'unauthenticated' })
    expect(createFupHubReaderMock).not.toHaveBeenCalled()
    expect(runFupHubSyncMock).not.toHaveBeenCalled()
  })

  it.each(['user', 'logistica', 'compras', 'viewer'])('perfil %s recebe permission-denied', async (role) => {
    const handler = getHandler(refreshFupFromHub)
    setupFirestoreChain({ users: [{ id: 'user-1', data: { ...USER_PROFILE, role } }] })
    const auth = { uid: 'user-1', token: { role, status: 'Ativo', email: 'user1@sqquimica.com' } }
    await expect(handler({ auth, data: {} })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(runFupHubSyncMock).not.toHaveBeenCalled()
    expect(createFupHubReaderMock).not.toHaveBeenCalled()
  })

  it('usuario comum com claims de user e negado', async () => {
    const handler = getHandler(refreshFupFromHub)
    await expect(handler({ auth: userAuth, data: {} })).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('admin ativo roda a rodada com trigger manual e recebe outcome, asOf e contagens', async () => {
    const handler = getHandler(refreshFupFromHub)
    const response = await handler({ auth: adminAuth, data: {} })

    expect(runFupHubSyncMock).toHaveBeenCalledWith({
      reader: fakeReader,
      store: fakeStore,
      trigger: 'manual',
      force: false,
      forceDrop: false,
    })
    expect(createFupHubReaderMock).toHaveBeenCalledWith({ connectionString: FAKE_SECRET })
    expect(response).toEqual(RESULT_OK)
    expect(JSON.stringify(response)).not.toContain(FAKE_SECRET)
  })

  it('force=true e repassado; force invalido e recusado', async () => {
    const handler = getHandler(refreshFupFromHub)
    await handler({ auth: adminAuth, data: { force: true } })
    expect(runFupHubSyncMock).toHaveBeenLastCalledWith(expect.objectContaining({ trigger: 'manual', force: true }))

    runFupHubSyncMock.mockClear()
    await expect(handler({ auth: adminAuth, data: { force: 'sim' } })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(runFupHubSyncMock).not.toHaveBeenCalled()
  })

  it('audita ator e outcome, sem dados de item nem segredo', async () => {
    const handler = getHandler(refreshFupFromHub)
    await handler({ auth: adminAuth, data: {} })

    expect(auditAdd).toHaveBeenCalledTimes(1)
    const event = auditAdd.mock.calls[0][0]
    expect(event).toMatchObject({
      action: 'Atualização da FUP pelo Hub (gravado)',
      actor: 'Admin Um',
      target: 'erpFupSync/latest',
    })
    expect(JSON.stringify(event)).not.toContain(FAKE_SECRET)
  })

  it('forceDrop=true e repassado e o uso e auditado; forceDrop invalido e recusado', async () => {
    const handler = getHandler(refreshFupFromHub)
    await handler({ auth: adminAuth, data: { forceDrop: true } })
    expect(runFupHubSyncMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ trigger: 'manual', force: false, forceDrop: true })
    )
    expect(auditAdd.mock.calls[0][0].action).toBe('Atualização da FUP pelo Hub (gravado) com forceDrop')

    runFupHubSyncMock.mockClear()
    auditAdd.mockClear()
    for (const bad of ['true', 1, null, {}]) {
      await expect(handler({ auth: adminAuth, data: { forceDrop: bad } })).rejects.toMatchObject({ code: 'invalid-argument' })
    }
    expect(runFupHubSyncMock).not.toHaveBeenCalled()
    expect(auditAdd).not.toHaveBeenCalled()
  })

  it('forceDrop de nao admin e negado antes de qualquer rodada', async () => {
    const handler = getHandler(refreshFupFromHub)
    await expect(handler({ auth: userAuth, data: { forceDrop: true } })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(runFupHubSyncMock).not.toHaveBeenCalled()
  })

  it('sem forceDrop a auditoria nao menciona forceDrop; forceDrop=false equivale a ausente', async () => {
    const handler = getHandler(refreshFupFromHub)
    await handler({ auth: adminAuth, data: { forceDrop: false } })
    expect(runFupHubSyncMock).toHaveBeenLastCalledWith(expect.objectContaining({ forceDrop: false }))
    expect(auditAdd.mock.calls[0][0].action).not.toContain('forceDrop')
  })

  it('forceDrop e force sao independentes', async () => {
    const handler = getHandler(refreshFupFromHub)
    await handler({ auth: adminAuth, data: { force: true, forceDrop: true } })
    expect(runFupHubSyncMock).toHaveBeenLastCalledWith(expect.objectContaining({ force: true, forceDrop: true }))
  })

  it('rodada em andamento volta como outcome em_andamento e e auditada', async () => {
    const handler = getHandler(refreshFupFromHub)
    runFupHubSyncMock.mockResolvedValueOnce({ ...RESULT_OK, asOf: '', outcome: 'em_andamento' })
    const response = await handler({ auth: adminAuth, data: {} })
    expect(response.outcome).toBe('em_andamento')
    expect(auditAdd.mock.calls[0][0].action).toBe('Atualização da FUP pelo Hub (em_andamento)')
  })

  it('quando a rodada lanca, audita erro:<codigo> sem a mensagem e propaga o erro original', async () => {
    const handler = getHandler(refreshFupFromHub)
    const failure = Object.assign(new Error('falha em host-secreto.invalid password=hunter2'), { code: 'unavailable' })
    runFupHubSyncMock.mockRejectedValueOnce(failure)

    await expect(handler({ auth: adminAuth, data: {} })).rejects.toBe(failure)

    expect(auditAdd).toHaveBeenCalledTimes(1)
    const event = auditAdd.mock.calls[0][0]
    expect(event).toMatchObject({
      action: 'Atualização da FUP pelo Hub (erro:unavailable)',
      actor: 'Admin Um',
      target: 'erpFupSync/latest',
    })
    for (const secret of ['host-secreto', 'hunter2', FAKE_SECRET]) {
      expect(JSON.stringify(event)).not.toContain(secret)
      expect(everythingLogged()).not.toContain(secret)
    }
  })

  it('erro sem codigo seguro (numerico, com hifen ou texto) audita erro:interno; com forceDrop registra o uso', async () => {
    const handler = getHandler(refreshFupFromHub)
    for (const code of [14, 'permission-denied', 'host-secreto.invalid', undefined]) {
      auditAdd.mockClear()
      runFupHubSyncMock.mockRejectedValueOnce(Object.assign(new Error('x'), { code }))
      await expect(handler({ auth: adminAuth, data: { forceDrop: true } })).rejects.toBeTruthy()
      expect(auditAdd.mock.calls[0][0].action).toBe('Atualização da FUP pelo Hub (erro:interno) com forceDrop')
    }
  })

  it('aborto na chamada manual loga o detalhe seguro e devolve so outcome, asOf e contagens', async () => {
    const handler = getHandler(refreshFupFromHub)
    const abortDetail = { driverCode: 'SELF_SIGNED_CERT_IN_CHAIN', stage: 'connect' }
    runFupHubSyncMock.mockResolvedValueOnce({ ...RESULT_OK, asOf: '', outcome: 'abortado:conexao_falhou', abortDetail })
    const response = await handler({ auth: adminAuth, data: {} })
    expect(response).toEqual({ outcome: 'abortado:conexao_falhou', asOf: '', counts: RESULT_OK.counts })
    expect(mockLogger.warn).toHaveBeenCalledWith(expect.any(String), {
      trigger: 'manual',
      outcome: 'abortado:conexao_falhou',
      asOf: '',
      abortDetail,
    })
  })

  it('rodada abortada volta como outcome (nao como erro) e e auditada', async () => {
    const handler = getHandler(refreshFupFromHub)
    runFupHubSyncMock.mockResolvedValueOnce({ ...RESULT_OK, outcome: 'abortado:lista_vazia' })
    const response = await handler({ auth: adminAuth, data: {} })
    expect(response.outcome).toBe('abortado:lista_vazia')
    expect(auditAdd.mock.calls[0][0].action).toContain('abortado:lista_vazia')
  })

  it('nenhuma string de conexao chega ao logger', async () => {
    const handler = getHandler(refreshFupFromHub)
    await handler({ auth: adminAuth, data: {} })
    await expect(handler({ auth: userAuth, data: {} })).rejects.toBeTruthy()
    expect(everythingLogged()).not.toContain(FAKE_SECRET)
  })
})
