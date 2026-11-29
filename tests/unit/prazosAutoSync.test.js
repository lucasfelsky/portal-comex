// Registro automático dos prazos (C7), parte com I/O: grava 1 vez e na 2ª rodada 0, conflito de revisão sem lançar, histórico pulado,
// documentos só lidos quando precisa, falha de leitura não derruba o BL e a abertura do controle só busca o processo se há o que fazer.
// Repositórios mockados; dados sintéticos.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockUpdate = vi.fn()
const mockListDocuments = vi.fn()
const mockListProcesses = vi.fn()

vi.mock('../../src/services/controlsRepository', () => ({
  CONTROL_REVISION_CONFLICT_CODE: 'control/revision-conflict',
  updateControlDeadlines: (...args) => mockUpdate(...args),
}))
vi.mock('../../src/services/processDocumentsRepository', () => ({ listProcessDocuments: (...args) => mockListDocuments(...args) }))
vi.mock('../../src/services/processesRepository', () => ({ listProcesses: (...args) => mockListProcesses(...args) }))

import {
  runAutoDeadlinesForControl,
  runAutoDeadlinesOnOpen,
  runAutoDeadlinesReconcile,
} from '../../src/features/controle/prazosAutoSync'
import { makeControl } from './controlSynthetic'

const TODAY = '2026-11-29'
const ACTOR = { uid: 'admin-1', name: 'Admin Teste' }
const at = (year, month, day) => new Date(year, month - 1, day, 12, 0).toISOString()

const processOf = (id, slots) => ({ id, name: `TESTE ${id}`, category: 'FCL', documentIndex: { processSlotKeys: slots } })
const docsOf = () => [
  { id: 'd1', type: 'invoice', slotKey: 'invoice', uploadedAt: at(2026, 11, 10) },
  { id: 'd2', type: 'packingList', slotKey: 'packingList', uploadedAt: at(2026, 11, 12) },
]

let store
function resetStore(list) {
  store = new Map(list.map((control) => [control.id, control]))
  mockUpdate.mockImplementation(async (id, deadlines, { expectedRevision }) => {
    const current = store.get(id)
    store.set(id, { ...current, deadlines, revision: expectedRevision + 1 })
    return { revision: expectedRevision + 1 }
  })
}
const fresh = (id) => structuredClone(store.get(id))

beforeEach(() => {
  mockUpdate.mockReset()
  mockListDocuments.mockReset()
  mockListProcesses.mockReset()
  mockListDocuments.mockImplementation(async () => docsOf())
})

describe('runAutoDeadlinesForControl', () => {
  it('grava os prazos com evento (revisão lida, autor) e a 2ª rodada não grava nada', async () => {
    resetStore([makeControl('c1', { draft: { containers: 1, etd: '2026-12-10', eta: '2027-01-20', blConfirmedAt: '2026-11-20' } })])
    const process = processOf('c1', ['invoice', 'packingList'])
    const first = await runAutoDeadlinesForControl(fresh('c1'), { process, actor: ACTOR, todayKey: TODAY })
    expect(first).toEqual({ status: 'updated', changed: ['blApproval', 'invPck'] })
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    const [id, deadlines, options, actor] = mockUpdate.mock.calls[0]
    expect(id).toBe('c1')
    expect(options).toEqual({ expectedRevision: 3, history: { auto: true, event: 'draftConfirmed' } })
    expect(actor).toBe(ACTOR)
    expect(deadlines.blApproval).toEqual({ doneAt: '2026-11-20', auto: { event: 'draftConfirmed', eventDate: '2026-11-20' } })
    expect(deadlines.invPck).toEqual({ doneAt: '2026-11-12', auto: { event: 'invPckAttached', eventDate: '2026-11-12' } })
    const second = await runAutoDeadlinesForControl(fresh('c1'), { process, actor: ACTOR, todayKey: TODAY })
    expect(second).toEqual({ status: 'unchanged', changed: [] })
    expect(mockUpdate).toHaveBeenCalledTimes(1)
  })

  it('conflito de revisão: devolve "conflict" sem lançar e sem sobrescrever', async () => {
    resetStore([makeControl('c1', { draft: { containers: 1, etd: '2026-12-10', blConfirmedAt: '2026-11-20' } })])
    mockUpdate.mockRejectedValueOnce(Object.assign(new Error('revisão'), { code: 'control/revision-conflict' }))
    const outcome = await runAutoDeadlinesForControl(fresh('c1'), { process: null, actor: ACTOR, todayKey: TODAY })
    expect(outcome).toEqual({ status: 'conflict', changed: [] })
    expect(store.get('c1').deadlines).toBeUndefined()
  })

  it('outro erro de gravação: "error", sem lançar', async () => {
    resetStore([makeControl('c1', { draft: { containers: 1, etd: '2026-12-10', blConfirmedAt: '2026-11-20' } })])
    mockUpdate.mockRejectedValueOnce(new Error('rede'))
    expect((await runAutoDeadlinesForControl(fresh('c1'), { process: null, actor: ACTOR, todayKey: TODAY })).status).toBe('error')
  })

  it('controle histórico: pulado, sem leitura nem gravação', async () => {
    const historic = makeControl('hist-teste', { processId: null, status: 'historico', draft: { containers: 1, etd: '2026-11-01', blConfirmedAt: '2026-11-02' } })
    resetStore([historic])
    expect(await runAutoDeadlinesForControl(fresh('hist-teste'), { process: processOf('hist-teste', ['cargoReport']), actor: ACTOR, todayKey: TODAY })).toEqual({ status: 'skipped', changed: [] })
    expect(mockListDocuments).not.toHaveBeenCalled()
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('documentos só são lidos quando o índice mostra que o evento já pode ter acontecido', async () => {
    resetStore([makeControl('c1'), makeControl('c2'), makeControl('c3')])
    await runAutoDeadlinesForControl(fresh('c1'), { process: processOf('c1', []), actor: ACTOR, todayKey: TODAY })
    await runAutoDeadlinesForControl(fresh('c2'), { process: { ...processOf('c2', []), documentIndex: {} }, actor: ACTOR, todayKey: TODAY })
    await runAutoDeadlinesForControl(fresh('c3'), { process: null, actor: ACTOR, todayKey: TODAY })
    expect(mockListDocuments).not.toHaveBeenCalled()
    await runAutoDeadlinesForControl(fresh('c1'), { process: processOf('c1', ['invoice', 'packingList']), actor: ACTOR, todayKey: TODAY })
    expect(mockListDocuments).toHaveBeenCalledTimes(1)
    expect(mockListDocuments).toHaveBeenCalledWith('c1')
  })

  it('prazo já registrado (manual) não lê documentos nem grava', async () => {
    resetStore([makeControl('c1', { deadlines: { invPck: { doneAt: '2026-11-18' }, cargoReport: { notApplicable: true } } })])
    const outcome = await runAutoDeadlinesForControl(fresh('c1'), { process: processOf('c1', ['invoice', 'packingList', 'cargoReport']), actor: ACTOR, todayKey: TODAY })
    expect(outcome.status).toBe('unchanged')
    expect(mockListDocuments).not.toHaveBeenCalled()
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('falha ao ler os documentos não derruba o evento do BL', async () => {
    resetStore([makeControl('c1', { draft: { containers: 1, etd: '2026-12-10', blConfirmedAt: '2026-11-20' } })])
    mockListDocuments.mockRejectedValueOnce(new Error('sem permissão'))
    const outcome = await runAutoDeadlinesForControl(fresh('c1'), { process: processOf('c1', ['invoice', 'packingList']), actor: ACTOR, todayKey: TODAY })
    expect(outcome).toEqual({ status: 'updated', changed: ['blApproval'] })
  })

  it('evento no futuro não grava', async () => {
    resetStore([makeControl('c1', { draft: { containers: 1, etd: '2026-12-10', blConfirmedAt: '2026-12-05' } })])
    expect((await runAutoDeadlinesForControl(fresh('c1'), { process: null, actor: ACTOR, todayKey: TODAY })).status).toBe('unchanged')
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('desfeito não volta mesmo com o evento existindo', async () => {
    resetStore([makeControl('c1', { deadlines: { invPck: { autoDismissed: true } } })])
    const outcome = await runAutoDeadlinesForControl(fresh('c1'), { process: processOf('c1', ['invoice', 'packingList']), actor: ACTOR, todayKey: TODAY })
    expect(outcome.status).toBe('unchanged')
    expect(mockUpdate).not.toHaveBeenCalled()
  })
})

describe('runAutoDeadlinesReconcile', () => {
  it('vários controles: resumo, 1 gravação por controle alterado e 2ª rodada com 0', async () => {
    resetStore([
      makeControl('c1'),
      makeControl('c2'),
      makeControl('c3', { draft: { containers: 1, etd: '2026-12-10', blConfirmedAt: '2026-11-20' } }),
      makeControl('hist-x', { processId: null, status: 'historico' }),
    ])
    const processesById = new Map([
      ['c1', processOf('c1', ['invoice', 'packingList'])],
      ['c2', processOf('c2', [])],
      ['c3', processOf('c3', [])],
    ])
    const list = () => [...store.values()].map((control) => structuredClone(control))
    const first = await runAutoDeadlinesReconcile(list(), { processesById, actor: ACTOR, todayKey: TODAY })
    expect(first.updated.map((entry) => [entry.id, entry.changed]).sort()).toEqual([['c1', ['invPck']], ['c3', ['blApproval']]])
    expect(first).toMatchObject({ skipped: 2, conflicts: 0, errors: 0 })
    expect(mockUpdate).toHaveBeenCalledTimes(2)
    const second = await runAutoDeadlinesReconcile(list(), { processesById, actor: ACTOR, todayKey: TODAY })
    expect(second.updated).toEqual([])
    expect(mockUpdate).toHaveBeenCalledTimes(2) // a 2ª rodada não gravou nada
  })

  it('conflito em um controle não impede os outros e não lança', async () => {
    resetStore([makeControl('c1', { draft: { containers: 1, etd: '2026-12-10', blConfirmedAt: '2026-11-20' } }), makeControl('c2', { draft: { containers: 1, etd: '2026-12-10', blConfirmedAt: '2026-11-21' } })])
    mockUpdate.mockImplementationOnce(async () => {
      throw Object.assign(new Error('revisão'), { code: 'control/revision-conflict' })
    })
    const result = await runAutoDeadlinesReconcile([...store.values()].map((control) => structuredClone(control)), { actor: ACTOR, todayKey: TODAY, concurrency: 1 })
    expect(result.conflicts).toBe(1)
    expect(result.updated).toHaveLength(1)
  })

  it('no máximo `concurrency` controles ao mesmo tempo', async () => {
    const controls = Array.from({ length: 9 }, (_, index) => makeControl(`c${index}`, { draft: { containers: 1, etd: '2026-12-10', blConfirmedAt: '2026-11-20' } }))
    resetStore(controls)
    let running = 0
    let peak = 0
    mockUpdate.mockImplementation(async (id, deadlines, { expectedRevision }) => {
      running += 1
      peak = Math.max(peak, running)
      await new Promise((resolve) => setTimeout(resolve, 5))
      running -= 1
      return { revision: expectedRevision + 1 }
    })
    const result = await runAutoDeadlinesReconcile(controls, { actor: ACTOR, todayKey: TODAY, concurrency: 3 })
    expect(result.updated).toHaveLength(9)
    expect(peak).toBeLessThanOrEqual(3)
    expect(peak).toBeGreaterThan(1)
  })

  it('lista vazia: nada a fazer', async () => {
    expect(await runAutoDeadlinesReconcile([], { actor: ACTOR, todayKey: TODAY })).toEqual({ updated: [], skipped: 0, conflicts: 0, errors: 0 })
  })
})

describe('runAutoDeadlinesOnOpen', () => {
  it('sem prazo aberto com evento: não busca o processo', async () => {
    resetStore([makeControl('c1', { deadlines: { blApproval: { doneAt: '2026-11-01' }, invPck: { notApplicable: true }, cargoReport: { autoDismissed: true } } })])
    expect((await runAutoDeadlinesOnOpen(fresh('c1'), { actor: ACTOR, todayKey: TODAY })).status).toBe('skipped')
    expect(mockListProcesses).not.toHaveBeenCalled()
  })

  it('histórico: não busca nada', async () => {
    const historic = makeControl('hist-x', { processId: null, status: 'historico' })
    resetStore([historic])
    expect((await runAutoDeadlinesOnOpen(fresh('hist-x'), { actor: ACTOR, todayKey: TODAY })).status).toBe('skipped')
    expect(mockListProcesses).not.toHaveBeenCalled()
  })

  it('com prazo aberto: busca o processo do controle, lê os documentos e grava', async () => {
    resetStore([makeControl('c1')])
    mockListProcesses.mockResolvedValue([processOf('outro', []), processOf('c1', ['invoice', 'packingList'])])
    const outcome = await runAutoDeadlinesOnOpen(fresh('c1'), { actor: ACTOR, todayKey: TODAY })
    expect(outcome).toEqual({ status: 'updated', changed: ['invPck'] })
  })

  it('processos indisponíveis: o BL ainda entra', async () => {
    resetStore([makeControl('c1', { draft: { containers: 1, etd: '2026-12-10', blConfirmedAt: '2026-11-20' } })])
    mockListProcesses.mockRejectedValue(new Error('sem rede'))
    expect(await runAutoDeadlinesOnOpen(fresh('c1'), { actor: ACTOR, todayKey: TODAY })).toEqual({ status: 'updated', changed: ['blApproval'] })
  })
})
