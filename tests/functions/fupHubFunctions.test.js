// Funcoes da leitura da FUP pelo ADMB Hub (S3): agenda `syncFupFromHub` e callable `refreshFupFromHub` (so' admin).
// Sem rede e sem `pg`: o leitor, o store e a rodada sao mockados; o segredo e' um valor fake que nao parece URL.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
// Mocks parciais: so' a execucao (leitor, store, rodada) e' trocada; as constantes (ids, lotes) sao as reais.
vi.mock('../../functions/src/erp/fupHubStore.js', async (importOriginal) => ({
  ...(await importOriginal()),
  createFupHubStore: createFupHubStoreMock,
}))
vi.mock('../../functions/src/erp/fupHubSync.js', async (importOriginal) => ({
  ...(await importOriginal()),
  runFupHubSync: runFupHubSyncMock,
}))

const { syncFupFromHub, refreshFupFromHub, storeFupPlanilhaRows } = await import('../../functions/index.js')
const { FUP_CANONICAL_KEYS } = await import('../../src/features/erp/fupSourcePrecedence.js')

// Valor fake do segredo: nao e' URL, so' precisa ser reconhecivel se vazar para log/retorno/auditoria.
const FAKE_SECRET = 'valor-fake-do-segredo-fup-hub-0451'

const ADMIN_PROFILE = { id: 'admin-1', role: 'admin', status: 'Ativo', email: 'admin1@sqquimica.com', name: 'Admin Um' }
const USER_PROFILE = { id: 'user-1', role: 'user', status: 'Ativo', email: 'user1@sqquimica.com', name: 'Usuario Um' }

const adminAuth = { uid: 'admin-1', token: { role: 'admin', status: 'Ativo', email: 'admin1@sqquimica.com' } }
const userAuth = { uid: 'user-1', token: { role: 'user', status: 'Ativo', email: 'user1@sqquimica.com' } }

const RESULT_OK = {
  outcome: 'gravado',
  asOf: '2099-01-15 08:57:03',
  dataAsOf: '2099-01-15 08:58:30',
  counts: { read: 3, written: 3, financeWritten: 3, reactivated: 0, inactivated: 0, discardedInvalid: 0 },
}

// 2099-01-15 11:00 UTC = 08:00 em Brasília (dentro da janela 07:00-18:10); 21:15 UTC = 18:15 (fora).
const INSIDE_WINDOW = new Date('2099-01-15T11:00:00Z')
const AFTER_WINDOW = new Date('2099-01-15T21:15:00Z')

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
  it('a cada 5 min, 07-18h, seg-sex em America/Sao_Paulo, 1 retry, regiao us-central1', () => {
    expect(syncFupFromHub.__endpoint.scheduleTrigger).toMatchObject({
      schedule: '*/5 7-18 * * 1-5',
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
  // A agenda só roda dentro da janela (hora de Brasília): fixa o relógio (só `Date`) às 08:00.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(INSIDE_WINDOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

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

  it('rodada com falha do gancho de processos continua processada: o log leva so os contadores', async () => {
    const counts = {
      ...RESULT_OK.counts,
      processesLinked: 2,
      processesUpdated: 1,
      processesConflicted: 0,
      processErrors: 1,
    }
    runFupHubSyncMock.mockResolvedValueOnce({ ...RESULT_OK, counts })

    await expect(syncFupFromHub.run({})).resolves.toBeUndefined()

    expect(mockLogger.info).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ outcome: 'gravado', counts }))
    expect(mockLogger.error).not.toHaveBeenCalled()
    expect(mockLogger.warn).not.toHaveBeenCalled()
    expect(everythingLogged()).not.toContain('990001')
  })

  it('a agenda e o botao manual nao injetam aplicador nem modo: o gancho vive no store (sombra por constante)', async () => {
    await syncFupFromHub.run({})
    expect(Object.keys(runFupHubSyncMock.mock.calls[0][0]).sort()).toEqual(['force', 'forceDrop', 'reader', 'store', 'trigger'])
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
        dataAsOf: RESULT_OK.dataAsOf,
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

  it('o log tem so outcome, datas da carga e do dado e contagens (sem segredo)', async () => {
    await syncFupFromHub.run({})
    expect(mockLogger.info).toHaveBeenCalledWith('FUP do Hub processada.', {
      trigger: 'agenda',
      outcome: 'gravado',
      asOf: RESULT_OK.asOf,
      dataAsOf: RESULT_OK.dataAsOf,
      counts: RESULT_OK.counts,
    })
    expect(everythingLogged()).not.toContain(FAKE_SECRET)
  })

  it('sem_mudanca gera uma unica linha curta de log, sem contagens', async () => {
    runFupHubSyncMock.mockResolvedValueOnce({ ...RESULT_OK, outcome: 'sem_mudanca' })
    await syncFupFromHub.run({})
    expect(mockLogger.info).toHaveBeenCalledTimes(1)
    expect(mockLogger.info).toHaveBeenCalledWith('FUP do Hub sem mudança.', {
      trigger: 'agenda',
      dataAsOf: RESULT_OK.dataAsOf,
    })
    expect(mockLogger.warn).not.toHaveBeenCalled()
    expect(mockLogger.error).not.toHaveBeenCalled()
  })

  it('fora da janela (depois das 18:10 em Brasilia) retorna sem rodada, sem leitor, sem lease e sem log', async () => {
    vi.setSystemTime(AFTER_WINDOW)
    await expect(syncFupFromHub.run({})).resolves.toBeUndefined()
    expect(runFupHubSyncMock).not.toHaveBeenCalled()
    expect(createFupHubReaderMock).not.toHaveBeenCalled()
    expect(createFupHubStoreMock).not.toHaveBeenCalled()
    expect(mockLogger.info).not.toHaveBeenCalled()
    expect(mockLogger.warn).not.toHaveBeenCalled()
    expect(mockLogger.error).not.toHaveBeenCalled()
  })

  it('18:10 ainda roda e 18:11 ja nao roda', async () => {
    vi.setSystemTime(new Date('2099-01-15T21:10:30Z'))
    await syncFupFromHub.run({})
    expect(runFupHubSyncMock).toHaveBeenCalledTimes(1)
    vi.setSystemTime(new Date('2099-01-15T21:11:00Z'))
    await syncFupFromHub.run({})
    expect(runFupHubSyncMock).toHaveBeenCalledTimes(1)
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

  it('admin ativo roda a rodada com trigger manual e recebe outcome, asOf, dataAsOf e contagens', async () => {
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
    expect(response).toEqual({
      outcome: 'abortado:conexao_falhou',
      asOf: '',
      dataAsOf: RESULT_OK.dataAsOf,
      counts: RESULT_OK.counts,
    })
    expect(mockLogger.warn).toHaveBeenCalledWith(expect.any(String), {
      trigger: 'manual',
      outcome: 'abortado:conexao_falhou',
      asOf: '',
      dataAsOf: RESULT_OK.dataAsOf,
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

// S5: storeFupPlanilhaRows - ultima planilha por item (STATUS manual). Firestore falso: colecao `erpFupPlanilha`
// com consulta de ativos e batch que registra cada escrita.
describe('storeFupPlanilhaRows - callable so admin', () => {
  const AS_OF = '2099-01-16 10:30:00'
  const IMPORT_ID = 'imp-sintetico-0001'
  const FINANCIAL_SENTINEL = 'FIN-SENTINEL-PLANILHA-7731'

  let batches
  let planilhaCollection

  function setupPlanilhaDb({ active = [] } = {}) {
    batches = []
    planilhaCollection = {
      doc: vi.fn((id) => ({ id })),
      where: vi.fn(() => planilhaCollection),
      select: vi.fn(() => planilhaCollection),
      get: vi.fn().mockResolvedValue({ docs: active.map((id) => ({ id })) }),
    }
    const previous = mockFirestoreApi.collection.getMockImplementation()
    mockFirestoreApi.collection.mockImplementation((name) =>
      name === 'erpFupPlanilha' ? planilhaCollection : previous(name)
    )
    mockFirestoreApi.batch.mockImplementation(() => {
      const operations = []
      batches.push(operations)
      return {
        set: (ref, data, options) => {
          operations.push({ id: ref.id, data, options })
        },
        commit: vi.fn().mockResolvedValue(undefined),
      }
    })
  }

  const written = () => batches.flat()

  function sheetRow(index, overrides = {}) {
    return {
      itemId: String(990000 + index),
      pedido: String(900000 + index),
      status: 'EMBARCADO',
      exporter: 'ALFA CHEM',
      commercialName: 'Ácido Cítrico Sintético',
      quantityKg: 1250.5,
      etd: '2099-02-01',
      rowNumber: index + 1,
      ...overrides,
    }
  }

  function payload(rows, overrides = {}) {
    return { importId: IMPORT_ID, asOf: AS_OF, rows, ...overrides }
  }

  const call = (data, auth = adminAuth) => getHandler(storeFupPlanilhaRows)({ auth, data })

  beforeEach(() => {
    setupPlanilhaDb()
  })

  it('usa a regiao us-central1, sem segredo (nao fala com o Hub)', () => {
    expect(storeFupPlanilhaRows.__opts).toMatchObject({ region: 'us-central1' })
    expect(storeFupPlanilhaRows.__opts.secrets).toBeUndefined()
  })

  it('as chaves permitidas sao exatamente as 29 canonicas do DBCorp (28 do Hub + status)', async () => {
    await call(payload([sheetRow(1, { ...Object.fromEntries(FUP_CANONICAL_KEYS.map((key) => [key, 'x'])), itemId: '990001' })]))
    const [entry] = written()
    expect(Object.keys(entry.data.row).sort()).toEqual([...FUP_CANONICAL_KEYS].sort())
  })

  it('nao autenticado e perfis nao-admin recebem erro e nada e lido nem gravado', async () => {
    await expect(
      getHandler(storeFupPlanilhaRows)({ auth: undefined, data: payload([sheetRow(1)]) })
    ).rejects.toMatchObject({ code: 'unauthenticated' })
    for (const role of ['user', 'logistica', 'compras', 'viewer']) {
      setupFirestoreChain({ users: [{ id: 'user-1', data: { ...USER_PROFILE, role } }] })
      setupPlanilhaDb()
      const auth = { uid: 'user-1', token: { role, status: 'Ativo', email: 'user1@sqquimica.com' } }
      await expect(call(payload([sheetRow(1)]), auth)).rejects.toMatchObject({ code: 'permission-denied' })
    }
    expect(planilhaCollection.get).not.toHaveBeenCalled()
    expect(batches).toHaveLength(0)
  })

  it('admin grava 1 doc por item: row canonica (com status), active, importId, asOf e savedById', async () => {
    const response = await call(payload([sheetRow(1), sheetRow(2, { status: 'ENTREGUE' })]))

    expect(response).toEqual({ stored: 2, inactivated: 0, discardedInvalid: 0, duplicates: 0 })
    const docs = written()
    expect(docs.map((entry) => entry.id)).toEqual(['990001', '990002'])
    expect(docs[0].data).toMatchObject({
      active: true,
      importId: IMPORT_ID,
      asOf: AS_OF,
      savedById: 'admin-1',
      missingSinceAsOf: null,
    })
    expect(docs[0].data.row).toMatchObject({
      itemId: '990001',
      pedido: '900001',
      status: 'EMBARCADO',
      commercialName: 'Ácido Cítrico Sintético',
      quantityKg: 1250.5,
      etd: '2099-02-01',
    })
    expect(docs[1].data.row.status).toBe('ENTREGUE')
    expect(docs[0].options).toBeUndefined()
  })

  it('descarta chaves nao canonicas e QUALQUER financeira: o sentinela nunca chega ao Firestore', async () => {
    const financial = {
      preco_fob: FINANCIAL_SENTINEL,
      moeda: FINANCIAL_SENTINEL,
      payment_term: FINANCIAL_SENTINEL,
      paymentTerm: FINANCIAL_SENTINEL,
      'PREÇO FOB': FINANCIAL_SENTINEL,
      'PAYMENT TERM': FINANCIAL_SENTINEL,
      ptax: FINANCIAL_SENTINEL,
      vencimento_soma: FINANCIAL_SENTINEL,
      pagto_dias_lista: FINANCIAL_SENTINEL,
      total: FINANCIAL_SENTINEL,
      rowNumber: 5,
      qualquerCoisa: 'x',
    }
    await call(payload([sheetRow(1, financial)]))

    const serialized = JSON.stringify(written())
    expect(serialized).not.toContain(FINANCIAL_SENTINEL)
    for (const key of Object.keys(financial)) expect(Object.keys(written()[0].data.row)).not.toContain(key)
    expect(everythingLogged()).not.toContain(FINANCIAL_SENTINEL)
  })

  it('valores: objeto/lista/funcao viram vazio, texto longo e cortado em 500, acentos e numero preservados', async () => {
    const long = 'Á'.repeat(700)
    await call(
      payload([
        sheetRow(1, {
          exporter: { nested: FINANCIAL_SENTINEL },
          tracking: [FINANCIAL_SENTINEL],
          vesselRaw: long,
          origin: '  São   Paulo ',
          quantityKg: Number.NaN,
          ipiRate: 0.0325,
          nfNumbers: '700001 / 700002',
        }),
      ])
    )
    const { row } = written()[0].data
    expect(row.exporter).toBe('')
    expect(row.tracking).toBe('')
    expect(row.vesselRaw).toHaveLength(500)
    expect(row.origin).toBe('São Paulo')
    expect(row.quantityKg).toBe('')
    expect(row.ipiRate).toBe(0.0325)
    expect(row.nfNumbers).toBe('700001 / 700002')
    expect(JSON.stringify(written())).not.toContain(FINANCIAL_SENTINEL)
  })

  it('ItemPedCpId invalido e descartado e contado; numerico da celula e aceito; repetido vale o primeiro', async () => {
    const response = await call(
      payload([
        sheetRow(1),
        sheetRow(2, { itemId: 990002 }),
        sheetRow(3, { itemId: '' }),
        sheetRow(4, { itemId: 'ABC' }),
        sheetRow(5, { itemId: '1234567890123' }),
        sheetRow(6, { itemId: { id: 990006 } }),
        'texto solto',
        null,
        sheetRow(1, { exporter: 'REPETIDO' }),
      ])
    )
    expect(response).toEqual({ stored: 2, inactivated: 0, discardedInvalid: 6, duplicates: 1 })
    const docs = written()
    expect(docs.map((entry) => entry.id)).toEqual(['990001', '990002'])
    expect(docs[0].data.row.exporter).toBe('ALFA CHEM')
    expect(docs[1].data.row.itemId).toBe('990002')
  })

  it('marca ausentes como active:false com missingSinceAsOf (merge, nunca apaga)', async () => {
    setupPlanilhaDb({ active: ['990001', '990009', '990010'] })
    const response = await call(payload([sheetRow(1), sheetRow(2)]))

    expect(response).toMatchObject({ stored: 2, inactivated: 2 })
    expect(planilhaCollection.where).toHaveBeenCalledWith('active', '==', true)
    const inactive = written().filter((entry) => entry.data.active === false)
    expect(inactive.map((entry) => entry.id).sort()).toEqual(['990009', '990010'])
    for (const entry of inactive) {
      expect(entry.data).toEqual({ active: false, missingSinceAsOf: AS_OF })
      expect(entry.options).toEqual({ merge: true })
    }
    expect(written().some((entry) => entry.data.delete !== undefined)).toBe(false)
  })

  it('planilha sem nenhuma linha valida e recusada SEM inativar nada', async () => {
    setupPlanilhaDb({ active: ['990001', '990002'] })
    await expect(call(payload([sheetRow(1, { itemId: 'x' }), 'lixo']))).rejects.toMatchObject({
      code: 'invalid-argument',
    })
    expect(planilhaCollection.get).not.toHaveBeenCalled()
    expect(batches).toHaveLength(0)
  })

  it.each([
    ['importId ausente', { importId: undefined }],
    ['importId curto', { importId: 'abc' }],
    ['importId com caractere invalido', { importId: 'imp sintetico/0001' }],
    ['asOf ausente', { asOf: undefined }],
    ['asOf em ISO com T e Z', { asOf: '2099-01-16T10:30:00Z' }],
    ['asOf so com a data', { asOf: '2099-01-16' }],
    ['asOf com mes 13', { asOf: '2099-13-16 10:30:00' }],
    ['asOf com hora 25', { asOf: '2099-01-16 25:30:00' }],
    ['rows ausente', { rows: undefined }],
    ['rows nao e lista', { rows: { 0: sheetRow(1) } }],
    ['rows vazia', { rows: [] }],
  ])('%s: invalid-argument, sem consulta nem escrita', async (_label, overrides) => {
    await expect(call({ ...payload([sheetRow(1)]), ...overrides })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(planilhaCollection.get).not.toHaveBeenCalled()
    expect(batches).toHaveLength(0)
  })

  it('sem data (corpo vazio) tambem e invalid-argument', async () => {
    await expect(call(undefined)).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(null)).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('mais de 5000 linhas e recusado inteiro (nao corta em silencio)', async () => {
    const rows = Array.from({ length: 5001 }, (_, index) => sheetRow(index + 1))
    await expect(call(payload(rows))).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(planilhaCollection.get).not.toHaveBeenCalled()
    expect(batches).toHaveLength(0)
  })

  it('5000 linhas passam e saem em lotes de no maximo 400 escritas (mais as inativacoes)', async () => {
    setupPlanilhaDb({ active: ['980001', '980002', '980003'] })
    const rows = Array.from({ length: 5000 }, (_, index) => sheetRow(index + 1))
    const response = await call(payload(rows))

    expect(response).toMatchObject({ stored: 5000, inactivated: 3 })
    expect(written()).toHaveLength(5003)
    expect(batches.length).toBeGreaterThan(1)
    expect(Math.max(...batches.map((operations) => operations.length))).toBeLessThanOrEqual(400)
    expect(batches).toHaveLength(Math.ceil(5003 / 400))
  })

  it('audita ator e quantidade, sem dado de item, e o log tem so contagens', async () => {
    await call(payload([sheetRow(1, { exporter: 'FORNECEDOR-SENTINELA-0099' }), sheetRow(2)]))

    expect(auditAdd).toHaveBeenCalledTimes(1)
    const event = auditAdd.mock.calls[0][0]
    expect(event).toMatchObject({
      action: 'Planilha da FUP guardada para o Hub (2 itens)',
      actor: 'Admin Um',
      target: 'erpFupPlanilha',
    })
    expect(JSON.stringify(event)).not.toContain('FORNECEDOR-SENTINELA-0099')
    expect(mockLogger.info).toHaveBeenCalledWith('Planilha da FUP guardada.', {
      stored: 2,
      inactivated: 0,
      discardedInvalid: 0,
      duplicates: 0,
    })
    expect(everythingLogged()).not.toContain('FORNECEDOR-SENTINELA-0099')
  })

  it('falha do Firestore na gravacao propaga (o cliente avisa) e nao audita como sucesso', async () => {
    mockFirestoreApi.batch.mockImplementation(() => ({
      set: vi.fn(),
      commit: vi.fn().mockRejectedValue(Object.assign(new Error('indisponivel'), { code: 'unavailable' })),
    }))
    await expect(call(payload([sheetRow(1)]))).rejects.toMatchObject({ code: 'unavailable' })
    expect(auditAdd).not.toHaveBeenCalled()
  })
})
