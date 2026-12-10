// Testes do trigger recordProcessMilestoneEvents (F17.1b).
// Cobre:
//   - admin marca berthed -> grava berthed + statusChanged, batch.commit 1x
//   - logistica leva a Carga recebida -> received + statusChanged
//   - sem updatedById (migracao) -> nenhum set/commit
//   - before/after ausente -> nada
//   - mudanca cosmetica -> nenhum commit
//   - mesmo event processado 2x -> mesmos ids (idempotencia)
//   - updatedByName com mojibake -> actorName reparado

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  mockBatch,
  mockFirestoreApi,
  mocks,
  setupFirestoreChain,
  getHandler,
} from '../setup-triggers.js'

vi.mock('firebase-admin/app', () => mocks.firebaseApp)
vi.mock('firebase-admin/auth', () => mocks.firebaseAuth)
vi.mock('firebase-admin/firestore', () => mocks.firebaseFirestore())
vi.mock('firebase-functions/v2/firestore', () => mocks.firebaseFirestoreTriggers())
vi.mock('firebase-functions/v2/https', () => mocks.firebaseHttps())
vi.mock('firebase-functions/params', () => mocks.firebaseParams())
vi.mock('firebase-functions/logger', () => mocks.firebaseLogger())
vi.mock('nodemailer', () => mocks.nodemailer())

const { recordProcessMilestoneEvents } = await import('../../functions/index.js')
const { applyIntegrationChanges } = await import('../../functions/src/integrations/applyIntegrationChanges.js')

const PROCESS_ID = 'proc-1'

let handler

beforeEach(() => {
  vi.clearAllMocks()
  setupFirestoreChain({ processes: [{ id: PROCESS_ID, data: {} }] })
  handler = getHandler(recordProcessMilestoneEvents)
  mockFirestoreApi.batch.mockReturnValue(mockBatch)
  mockBatch.commit.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.clearAllMocks()
})

function makeEvent(before, after, { processId = PROCESS_ID, id = 'evt-1', time } = {}) {
  return {
    id,
    time,
    params: { processId },
    data: { before: { data: () => before }, after: { data: () => after } },
  }
}

const PROCESS_BASE = {
  category: 'FCL',
  processStatus: 'Aguardando atracação',
  berthed: false,
}

describe('recordProcessMilestoneEvents', () => {
  it('admin marca berthed -> grava berthed + statusChanged, ids deterministicos, commit 1x', async () => {
    const before = { ...PROCESS_BASE }
    const after = {
      ...PROCESS_BASE,
      berthed: true,
      processStatus: 'Atracação Confirmada',
      updatedById: 'admin-1',
      updatedByName: 'Admin Um',
    }
    await handler(makeEvent(before, after, { id: 'evt-1' }))

    expect(mockBatch.set).toHaveBeenCalledTimes(2)
    const calls = mockBatch.set.mock.calls
    const ids = calls.map(([ref]) => ref.id)
    expect(ids).toContain('evt-1_berthed')
    expect(ids).toContain('evt-1_statusChanged')

    for (const [, data] of calls) {
      expect(data.recordedAt).toBe('SERVER_TIMESTAMP')
      expect(data.actorId).toBe('admin-1')
      expect(data.actorName).toBe('Admin Um')
      expect(data.processId).toBe(PROCESS_ID)
    }
    expect(mockBatch.commit).toHaveBeenCalledTimes(1)
  })

  it('logistica leva a Veículo no CD para descarga + Carga recebida -> received + statusChanged', async () => {
    const before = { ...PROCESS_BASE, processStatus: 'Coleta Agendada', collectionStatus: 'Coleta Agendada' }
    const after = {
      ...PROCESS_BASE,
      processStatus: 'Carga recebida',
      collectionStatus: 'Veículo no CD para descarga',
      cargoReceivedAt: '2026-09-21T09:00:00.000Z',
      updatedById: 'logi-1',
      updatedByName: 'Logi da Silva',
    }
    await handler(makeEvent(before, after))

    const types = mockBatch.set.mock.calls.map(([, data]) => data.type)
    expect(types).toContain('received')
    expect(types).toContain('statusChanged')
    expect(mockBatch.set.mock.calls.every(([, data]) => data.actorName === 'Logi da Silva')).toBe(true)
  })

  it('sem updatedById (caso migracao) -> nenhum set/commit', async () => {
    const before = { ...PROCESS_BASE }
    const after = { ...PROCESS_BASE, berthed: true, updatedById: '' }
    await handler(makeEvent(before, after))
    expect(mockBatch.set).not.toHaveBeenCalled()
    expect(mockBatch.commit).not.toHaveBeenCalled()
  })

  it('before ausente -> nada', async () => {
    await handler(
      makeEvent(undefined, { ...PROCESS_BASE, updatedById: 'admin-1', updatedByName: 'Admin' })
    )
    expect(mockBatch.set).not.toHaveBeenCalled()
  })

  it('after ausente -> nada', async () => {
    await handler(makeEvent({ ...PROCESS_BASE }, undefined))
    expect(mockBatch.set).not.toHaveBeenCalled()
  })

  it('mudanca cosmetica -> nenhum commit', async () => {
    const before = { ...PROCESS_BASE, processNotes: 'a' }
    const after = { ...PROCESS_BASE, processNotes: 'b', updatedById: 'admin-1', updatedByName: 'Admin' }
    await handler(makeEvent(before, after))
    expect(mockBatch.set).not.toHaveBeenCalled()
    expect(mockBatch.commit).not.toHaveBeenCalled()
  })

  it('mesmo event processado 2x -> mesmos ids nas duas chamadas (idempotencia)', async () => {
    const before = { ...PROCESS_BASE }
    const after = {
      ...PROCESS_BASE,
      berthed: true,
      updatedById: 'admin-1',
      updatedByName: 'Admin',
    }
    const event = makeEvent(before, after, { id: 'evt-retry' })
    await handler(event)
    const firstIds = mockBatch.set.mock.calls.map(([ref]) => ref.id)
    vi.clearAllMocks()
    mockFirestoreApi.batch.mockReturnValue(mockBatch)
    mockBatch.commit.mockResolvedValue(undefined)
    await handler(event)
    const secondIds = mockBatch.set.mock.calls.map(([ref]) => ref.id)
    expect(secondIds).toEqual(firstIds)
  })

  // F18b-1 (B1): o write do `documentIndex` (feito SO' por
  // `syncProcessDocumentIndex`) dispara este trigger tambem (ambos reagem a
  // `onDocumentUpdated('processes/{processId}')`), mas `documentIndex` sozinho
  // nunca deveria gerar marco - garantido por `MILESTONE_RULES` nao conhecer
  // o campo.
  it('before/after diferem SO em documentIndex -> 0 eventos (index-only nao gera marco)', async () => {
    const before = { ...PROCESS_BASE, updatedById: 'admin-1', updatedByName: 'Admin' }
    const after = {
      ...before,
      documentIndex: { fispqItemIds: ['ITEM-1'], containerWashIds: [] },
    }
    await handler(makeEvent(before, after))
    expect(mockBatch.set).not.toHaveBeenCalled()
    expect(mockBatch.commit).not.toHaveBeenCalled()
  })

  it('updatedByName com mojibake -> actorName reparado', async () => {
    const before = { ...PROCESS_BASE }
    const after = {
      ...PROCESS_BASE,
      berthed: true,
      updatedById: 'admin-1',
      updatedByName: 'JoÃ£o',
    }
    await handler(makeEvent(before, after))
    const [, data] = mockBatch.set.mock.calls[0]
    expect(data.actorName).toBe('João')
  })
})

// Aviso "Atualizacoes" (protecao da virada 3b): `events` e' legivel pela logistica, mas a atualizacao automatica do Hub e'
// so' Admin/COMEX (decisao 2 do plano; a trilha so'-Admin vem na fatia 7b). Dos 6 campos da whitelist so'
// `duimpRegisteredAt` seria marco (`duimpRegistered`). Por isso escrita com ator sentinela `integracao:*` NAO gera evento;
// a mesma mudanca feita por um humano continua gerando.
describe('recordProcessMilestoneEvents - ator sentinela do Hub (aplicador da fatia 3b)', () => {
  const HUB_PROCESS = {
    ...PROCESS_BASE,
    forwarderName: 'agente-exemplo',
    etd: '2099-01-05',
    eta: '2099-02-10',
    vesselName: 'ALFA STAR',
    voyage: 'V.999',
    duimpNumber: '',
    duimpRegisteredAt: '',
    updatedById: 'uid-humano',
    updatedByName: 'Pessoa Exemplo',
  }

  // Roda o aplicador REAL (db falso em memoria) e devolve { before, after } como o Firestore entregaria ao trigger.
  async function applyHubValues(process, values) {
    const path = `processes/${PROCESS_ID}`
    const store = new Map([[path, structuredClone(process)]])
    const db = {
      collection: (name) => ({ doc: (id) => ({ path: `${name}/${id}` }) }),
      async runTransaction(callback) {
        const staged = []
        const transaction = {
          get: async (ref) => ({ exists: store.has(ref.path), data: () => structuredClone(store.get(ref.path)) }),
          update: (ref, patch) => staged.push({ path: ref.path, data: { ...store.get(ref.path), ...patch } }),
          set: (ref, data) => staged.push({ path: ref.path, data }),
        }
        const result = await callback(transaction)
        for (const entry of staged) store.set(entry.path, entry.data)
        return result
      },
    }
    await applyIntegrationChanges({
      db,
      sourceId: 'dbcorp-hub',
      processId: PROCESS_ID,
      values,
      at: '2099-01-15 08:58',
      mode: 'aplicar',
      protectFirstContact: false, // aqui interessa a reacao do trigger a uma escrita da sentinela, nao a protecao
      serverTimestamp: () => 'SERVER_TS',
    })
    return { before: process, after: store.get(path) }
  }

  it('ETA, ETD, navio, viagem e numero da DUIMP nao sao marcos: nenhum evento e gravado', async () => {
    const { before, after } = await applyHubValues(HUB_PROCESS, {
      etd: '2099-01-02',
      eta: '2099-02-17',
      vesselName: 'OMEGA STAR',
      voyage: 'V.123',
      duimpNumber: '99/123456-0',
    })
    expect(after.updatedById).toBe('integracao:dbcorp-hub')

    await handler(makeEvent(before, after))

    expect(mockBatch.set).not.toHaveBeenCalled()
    expect(mockBatch.commit).not.toHaveBeenCalled()
  })

  it('aplicar duimpRegisteredAt com o ator sentinela NAO grava o marco duimpRegistered (nem em events nem commit)', async () => {
    const { before, after } = await applyHubValues(HUB_PROCESS, {
      duimpNumber: '99/123456-0',
      duimpRegisteredAt: '2099-01-22T00:00',
    })
    expect(after.updatedById).toBe('integracao:dbcorp-hub')
    expect(after.duimpRegisteredAt).toBe('2099-01-22T00:00')

    await handler(makeEvent(before, after))

    expect(mockBatch.set).not.toHaveBeenCalled()
    expect(mockBatch.commit).not.toHaveBeenCalled()
  })

  it('controle: a MESMA mudanca feita por um humano grava o marco duimpRegistered com o ator humano', async () => {
    const { before, after } = await applyHubValues(HUB_PROCESS, {
      duimpNumber: '99/123456-0',
      duimpRegisteredAt: '2099-01-22T00:00',
    })

    await handler(makeEvent(before, { ...after, updatedById: 'admin-1', updatedByName: 'Admin Um' }))

    expect(mockBatch.set).toHaveBeenCalledTimes(1)
    const [ref, data] = mockBatch.set.mock.calls[0]
    expect(ref.id).toBe('evt-1_duimpRegistered')
    expect(data).toMatchObject({ type: 'duimpRegistered', actorId: 'admin-1', actorName: 'Admin Um', value: '99/123456-0' })
    expect(data.occurredAt).toBe('2099-01-22T03:00:00.000Z')
  })

  it('qualquer prefixo integracao:* e ignorado (fontes futuras de agente de carga)', async () => {
    const before = { ...PROCESS_BASE }
    const after = { ...PROCESS_BASE, processStatus: 'Carga recebida', updatedById: 'integracao:agente-exemplo', updatedByName: 'Agente Exemplo' }
    await handler(makeEvent(before, after))
    expect(mockBatch.set).not.toHaveBeenCalled()
  })
})
