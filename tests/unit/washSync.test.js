// Lavagem automática (C5.3): planejamento puro (`planWashSync`, `reconcileWashes`) e os dois executores
// (`runWashSyncAfterProcessSave`, `runWashReconcile`) com os repositórios mockados. Dados 100% sintéticos
// (contêiner ALFU9000001, processos "TESTE FCL 001-26" e "ALFA SEA 901-26").
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockListProcesses = vi.fn()
const mockListWashes = vi.fn()
const mockCreateWashes = vi.fn()
const mockUpdateWash = vi.fn()

vi.mock('../../src/services/processesRepository', () => ({ listProcesses: (...args) => mockListProcesses(...args) }))
vi.mock('../../src/services/controlWashesRepository', () => ({
  listControlWashes: (...args) => mockListWashes(...args),
  createControlWashes: (...args) => mockCreateWashes(...args),
  updateControlWash: (...args) => mockUpdateWash(...args),
}))

import { planWashSync, reconcileWashes, runWashReconcile, runWashSyncAfterProcessSave } from '../../src/features/controle/washSync.js'
import { validateWash, isValidWashId } from '../../src/features/controle/controlWashes.js'

const TODAY = '2026-11-28'
const ACTOR = { name: 'Admin Teste', role: 'admin' }

const container = (id, number, returnedAt = '') => ({ id, number, seal: '', type: '40HC', returnedAt })
const process = (id, name, containers) => ({ id, name, containers })
const P1 = (containers) => process('proc-1', 'TESTE FCL 001-26', containers)

const autoWash = (processId, containerId, overrides = {}) => ({
  id: `${processId}__${containerId}`,
  schemaVersion: 1,
  revision: 1,
  origin: 'auto',
  processId,
  containerId,
  processRef: processId === 'proc-1' ? 'TESTE FCL 001-26' : 'ALFA SEA 901-26',
  unit: 'ALFU9000001',
  status: 'devolucao-pendente',
  returnedAt: '2026-11-20',
  ...overrides,
})

describe('planWashSync - criação', () => {
  it('devolução hoje ou no passado cria a lavação com status inicial "Devolução pendente" e os campos do processo', () => {
    for (const date of [TODAY, '2026-11-20', '2025-01-01']) {
      const { creates, updates } = planWashSync({ after: P1([container('CNT-1', 'ALFU9000001', date)]), existingWashes: [], todayKey: TODAY })
      expect(updates).toEqual([])
      expect(creates).toEqual([
        {
          id: 'proc-1__CNT-1',
          schemaVersion: 1,
          origin: 'auto',
          processId: 'proc-1',
          containerId: 'CNT-1',
          processRef: 'TESTE FCL 001-26',
          unit: 'ALFU9000001',
          status: 'devolucao-pendente',
          returnedAt: date,
        },
      ])
    }
  })

  it('a lavação montada passa em validateWash e o id bate com a origem (o que as rules exigem)', () => {
    const { creates } = planWashSync({ after: P1([container('CNT-1', 'ALFU9000001', '2026-11-20')]), existingWashes: [], todayKey: TODAY })
    const { id, ...data } = creates[0]
    expect(validateWash(data)).toEqual({ valid: true, errors: [] })
    expect(isValidWashId(id, data)).toBe(true)
  })

  it('data FUTURA (devolução prevista) não cria; sem data não cria', () => {
    const after = P1([container('CNT-1', 'ALFU9000001', '2026-11-29'), container('CNT-2', 'ALFU9000002', '')])
    expect(planWashSync({ after, existingWashes: [], todayKey: TODAY })).toEqual({ creates: [], updates: [] })
  })

  it('o dia chega: a mesma data, que era futura ontem, cria hoje', () => {
    const after = P1([container('CNT-1', 'ALFU9000001', '2026-11-29')])
    expect(planWashSync({ after, existingWashes: [], todayKey: '2026-11-28' }).creates).toHaveLength(0)
    expect(planWashSync({ after, existingWashes: [], todayKey: '2026-11-29' }).creates).toHaveLength(1)
  })

  it('cria uma lavação por contêiner devolvido (3 contêineres, 2 devolvidos)', () => {
    const after = P1([container('CNT-1', 'ALFU9000001', '2026-11-20'), container('CNT-2', 'ALFU9000002', '2026-11-21'), container('CNT-3', 'ALFU9000003', '')])
    expect(planWashSync({ after, existingWashes: [], todayKey: TODAY }).creates.map((entry) => entry.id)).toEqual(['proc-1__CNT-1', 'proc-1__CNT-2'])
  })

  it('sem número do contêiner a unidade é o id; nome do processo é cortado em 120 e a unidade em 20', () => {
    const long = process('proc-1', 'N'.repeat(300), [container('CNT-1', '', '2026-11-20'), container('CNT-2', 'U'.repeat(40), '2026-11-20')])
    const { creates } = planWashSync({ after: long, existingWashes: [], todayKey: TODAY })
    expect(creates[0].unit).toBe('CNT-1')
    expect(creates[0].processRef).toHaveLength(120)
    expect(creates[1].unit).toHaveLength(20)
  })

  it('processo sem id, contêiner sem id utilizável e entrada fora do padrão não geram nada nem lançam', () => {
    expect(planWashSync({ after: { name: 'X', containers: [container('CNT-1', 'A', '2026-11-20')] }, existingWashes: [], todayKey: TODAY })).toEqual({ creates: [], updates: [] })
    expect(planWashSync({ after: null, existingWashes: [], todayKey: TODAY })).toEqual({ creates: [], updates: [] })
    expect(planWashSync({ after: P1([container('', '', '2026-11-20'), null]), existingWashes: null, todayKey: TODAY }).creates).toHaveLength(0)
    expect(planWashSync({ after: P1('lixo'), existingWashes: [], todayKey: TODAY })).toEqual({ creates: [], updates: [] })
  })

  it('returnedAt com hora ou lixo: só a data válida vale', () => {
    const { creates } = planWashSync({ after: P1([container('CNT-1', 'A1', '2026-11-20T10:00:00'), container('CNT-2', 'A2', '31/12/2026'), container('CNT-3', 'A3', '2026-02-30')]), existingWashes: [], todayKey: TODAY })
    expect(creates.map((entry) => [entry.id, entry.returnedAt])).toEqual([['proc-1__CNT-1', '2026-11-20']])
  })
})

describe('planWashSync - idempotência e duplicidade', () => {
  it('lavação existente com o mesmo id não é recriada (salvar de novo não duplica)', () => {
    const after = P1([container('CNT-1', 'ALFU9000001', '2026-11-20')])
    expect(planWashSync({ after, existingWashes: [autoWash('proc-1', 'CNT-1')], todayKey: TODAY })).toEqual({ creates: [], updates: [] })
  })

  it('já existe lavação (qualquer origem) com a mesma unidade e a mesma data: não cria outra (planilha importada)', () => {
    const after = P1([container('CNT-1', 'ALFU 900 0001', '2026-11-20')])
    const imported = { id: 'hist-alfu9000001-20261120', origin: 'planilha', unit: 'ALFU9000001', returnedAt: '2026-11-20', status: 'pago', revision: 1 }
    expect(planWashSync({ after, existingWashes: [imported], todayKey: TODAY }).creates).toEqual([])
    // outra data: é outro evento, cria
    expect(planWashSync({ after: P1([container('CNT-1', 'ALFU9000001', '2026-11-21')]), existingWashes: [imported], todayKey: TODAY }).creates).toHaveLength(1)
  })

  it('mesma unidade e mesmo processo com OUTRA data (aba importada com o dia diferente): não duplica; outro processo com a mesma unidade cria', () => {
    const after = P1([container('CNT-1', 'ALFU9000001', '2026-11-20')])
    const importedOtherDate = { id: 'hist-alfu9000001-20261123', origin: 'planilha', unit: 'ALFU9000001', processRef: 'TESTE FCL 001-26', returnedAt: '2026-11-23', status: 'isencao-solicitada', revision: 1 }
    expect(planWashSync({ after, existingWashes: [importedOtherDate], todayKey: TODAY }).creates).toEqual([])
    // sem data na aba também é o mesmo evento
    expect(planWashSync({ after, existingWashes: [{ ...importedOtherDate, returnedAt: '' }], todayKey: TODAY }).creates).toEqual([])
    // o mesmo contêiner voltando em OUTRO processo (anos depois) é outro evento
    const otherProcess = { ...importedOtherDate, processRef: 'CON CN 041-24' }
    expect(planWashSync({ after, existingWashes: [otherProcess], todayKey: TODAY }).creates).toHaveLength(1)
  })

  it('excluir a duplicata automática não a recria: a lavação da planilha (mesma unidade e processo) segura o lugar', () => {
    const processes = [P1([container('CNT-1', 'ALFU9000001', '2026-11-20')])]
    const imported = { id: 'hist-alfu9000001-20261123', origin: 'planilha', unit: 'ALFU9000001', processRef: 'TESTE FCL 001-26', returnedAt: '2026-11-23', revision: 1, status: 'isento' }
    expect(reconcileWashes({ processes, washes: [imported], todayKey: TODAY })).toEqual({ creates: [], updates: [] })
  })

  it('aplicar o plano e planejar de novo não gera operação (idempotente)', () => {
    const after = P1([container('CNT-1', 'ALFU9000001', '2026-11-20')])
    const first = planWashSync({ after, existingWashes: [], todayKey: TODAY })
    const stored = first.creates.map((entry) => ({ ...entry, revision: 1 }))
    expect(planWashSync({ after, existingWashes: stored, todayKey: TODAY })).toEqual({ creates: [], updates: [] })
  })
})

describe('planWashSync - lavação automática existente', () => {
  it('mudar a data atualiza SÓ o returnedAt (status, valor, pagamento e observação digitados nunca entram no patch)', () => {
    const existing = autoWash('proc-1', 'CNT-1', { status: 'pago', amountBrl: 1500, paidAt: '2026-11-25', notes: 'Obs', revision: 4 })
    const { creates, updates } = planWashSync({ after: P1([container('CNT-1', 'ALFU9000001', '2026-11-22')]), existingWashes: [existing], todayKey: TODAY })
    expect(creates).toEqual([])
    expect(updates).toEqual([{ id: 'proc-1__CNT-1', revision: 4, patch: { returnedAt: '2026-11-22' } }])
    for (const key of ['status', 'amountBrl', 'paidAt', 'notes']) expect(Object.keys(updates[0].patch)).not.toContain(key)
  })

  it('data apagada marca returnRemoved: true, mantém a data e não apaga; marcar de novo não gera operação', () => {
    const existing = autoWash('proc-1', 'CNT-1', { revision: 2 })
    const after = P1([container('CNT-1', 'ALFU9000001', '')])
    expect(planWashSync({ after, existingWashes: [existing], todayKey: TODAY })).toEqual({ creates: [], updates: [{ id: 'proc-1__CNT-1', revision: 2, patch: { returnRemoved: true } }] })
    expect(planWashSync({ after, existingWashes: [{ ...existing, returnRemoved: true }], todayKey: TODAY })).toEqual({ creates: [], updates: [] })
  })

  it('contêiner removido do processo marca returnRemoved (e só as lavações automáticas desse processo)', () => {
    const mine = autoWash('proc-1', 'CNT-2', { revision: 3 })
    const other = autoWash('proc-9', 'CNT-2', { revision: 1 })
    const manual = { id: 'man-ABCDEFGHIJ0123456789', origin: 'manual', processId: 'proc-1', unit: 'X', revision: 1, status: 'pago' }
    const { updates } = planWashSync({ after: P1([container('CNT-1', 'ALFU9000001', '')]), existingWashes: [mine, other, manual], todayKey: TODAY })
    expect(updates).toEqual([{ id: 'proc-1__CNT-2', revision: 3, patch: { returnRemoved: true } }])
  })

  it('contêiner removido cuja lavação já está marcada não gera operação (marcar é idempotente)', () => {
    const marked = autoWash('proc-1', 'CNT-2', { returnRemoved: true, revision: 3 })
    const after = P1([container('CNT-1', 'ALFU9000001', '')])
    expect(planWashSync({ after, existingWashes: [marked], todayKey: TODAY })).toEqual({ creates: [], updates: [] })
    expect(reconcileWashes({ processes: [after], washes: [marked], todayKey: TODAY })).toEqual({ creates: [], updates: [] })
  })

  it('a data volta: atualiza o returnedAt e tira a marca returnRemoved (null remove a chave)', () => {
    const existing = autoWash('proc-1', 'CNT-1', { returnRemoved: true, returnedAt: '2026-11-20', revision: 5 })
    const { updates } = planWashSync({ after: P1([container('CNT-1', 'ALFU9000001', '2026-11-24')]), existingWashes: [existing], todayKey: TODAY })
    expect(updates).toEqual([{ id: 'proc-1__CNT-1', revision: 5, patch: { returnedAt: '2026-11-24', returnRemoved: null } }])
  })

  it('a mesma data volta sem mudar nada além da marca', () => {
    const existing = autoWash('proc-1', 'CNT-1', { returnRemoved: true, revision: 5 })
    const { updates } = planWashSync({ after: P1([container('CNT-1', 'ALFU9000001', '2026-11-20')]), existingWashes: [existing], todayKey: TODAY })
    expect(updates[0].patch).toEqual({ returnRemoved: null })
  })

  it('nova data FUTURA numa lavação que já existe só acompanha a data (o processo é a fonte)', () => {
    const existing = autoWash('proc-1', 'CNT-1')
    const { creates, updates } = planWashSync({ after: P1([container('CNT-1', 'ALFU9000001', '2026-12-10')]), existingWashes: [existing], todayKey: TODAY })
    expect(creates).toEqual([])
    expect(updates[0].patch).toEqual({ returnedAt: '2026-12-10' })
  })

  it('unidade e nome do processo acompanham o processo', () => {
    const existing = autoWash('proc-1', 'CNT-1', { unit: 'ANTIGA', processRef: 'NOME ANTIGO' })
    const { updates } = planWashSync({ after: P1([container('CNT-1', 'ALFU9000001', '2026-11-20')]), existingWashes: [existing], todayKey: TODAY })
    expect(updates[0].patch).toEqual({ unit: 'ALFU9000001', processRef: 'TESTE FCL 001-26' })
  })

  it('lavação de outra origem com o mesmo id nunca é alterada', () => {
    const existing = { ...autoWash('proc-1', 'CNT-1'), origin: 'manual' }
    expect(planWashSync({ after: P1([container('CNT-1', 'ALFU9000001', '')]), existingWashes: [existing], todayKey: TODAY })).toEqual({ creates: [], updates: [] })
  })
})

describe('reconcileWashes', () => {
  it('cria a devolução de data futura que virou passado e o que faltou por falha no save', () => {
    const processes = [P1([container('CNT-1', 'ALFU9000001', '2026-11-28'), container('CNT-2', 'ALFU9000002', '2026-12-05')])]
    expect(reconcileWashes({ processes, washes: [], todayKey: '2026-11-28' }).creates.map((entry) => entry.id)).toEqual(['proc-1__CNT-1'])
    expect(reconcileWashes({ processes, washes: [], todayKey: '2026-12-05' }).creates.map((entry) => entry.id)).toEqual(['proc-1__CNT-1', 'proc-1__CNT-2'])
  })

  it('varre vários processos: cria o que falta, atualiza o que mudou e marca o removido', () => {
    const processes = [
      P1([container('CNT-1', 'ALFU9000001', '2026-11-20'), container('CNT-2', 'ALFU9000002', '2026-11-21')]),
      process('proc-2', 'ALFA SEA 901-26', [container('CNT-1', 'ALFU9000010', '2026-11-22'), container('CNT-2', 'ALFU9000011', '')]),
    ]
    const washes = [
      autoWash('proc-1', 'CNT-1'),
      autoWash('proc-2', 'CNT-1', { unit: 'ALFU9000010', returnedAt: '2026-11-01', revision: 3 }),
      autoWash('proc-2', 'CNT-2', { unit: 'ALFU9000011', revision: 2 }),
    ]
    const { creates, updates } = reconcileWashes({ processes, washes, todayKey: TODAY })
    expect(creates.map((entry) => entry.id)).toEqual(['proc-1__CNT-2'])
    expect(updates).toEqual([
      { id: 'proc-2__CNT-1', revision: 3, patch: { returnedAt: '2026-11-22' } },
      { id: 'proc-2__CNT-2', revision: 2, patch: { returnRemoved: true } },
    ])
  })

  it('idempotente: depois de aplicar o plano, a segunda varredura não gera nada', () => {
    const processes = [P1([container('CNT-1', 'ALFU9000001', '2026-11-20'), container('CNT-2', 'ALFU9000002', '')])]
    const stored = [autoWash('proc-1', 'CNT-2', { unit: 'ALFU9000002', returnedAt: '2026-11-10' })]
    const first = reconcileWashes({ processes, washes: stored, todayKey: TODAY })
    expect(first.creates).toHaveLength(1)
    expect(first.updates).toHaveLength(1)
    const applied = [
      ...first.creates.map((entry) => ({ ...entry, revision: 1 })),
      { ...stored[0], returnRemoved: true, revision: 2 },
    ]
    expect(reconcileWashes({ processes, washes: applied, todayKey: TODAY })).toEqual({ creates: [], updates: [] })
  })

  it('dois processos com a mesma unidade e a mesma data no mesmo lote criam uma só lavação', () => {
    const processes = [P1([container('CNT-1', 'ALFU9000001', '2026-11-20')]), process('proc-2', 'ALFA SEA 901-26', [container('CNT-7', 'ALFU9000001', '2026-11-20')])]
    expect(reconcileWashes({ processes, washes: [], todayKey: TODAY }).creates.map((entry) => entry.id)).toEqual(['proc-1__CNT-1'])
  })

  it('devolução já registrada na planilha (outro id, mesma unidade e data) não duplica; lavação de processo que sumiu fica como está', () => {
    const processes = [P1([container('CNT-1', 'ALFU9000001', '2026-11-20')])]
    const washes = [
      { id: 'hist-alfu9000001-20261120', origin: 'planilha', unit: 'ALFU9000001', returnedAt: '2026-11-20', revision: 1, status: 'isento' },
      autoWash('proc-sumiu', 'CNT-9'),
    ]
    expect(reconcileWashes({ processes, washes, todayKey: TODAY })).toEqual({ creates: [], updates: [] })
  })

  it('entradas inválidas viram vazio', () => {
    expect(reconcileWashes({ processes: null, washes: null, todayKey: TODAY })).toEqual({ creates: [], updates: [] })
    expect(reconcileWashes({ processes: [null, {}, { id: 'p' }], washes: [], todayKey: TODAY })).toEqual({ creates: [], updates: [] })
  })
})

describe('pureza do planejamento', () => {
  it('não altera as entradas e o resultado não compartilha referência com elas', () => {
    const processes = [P1([container('CNT-1', 'ALFU9000001', '2026-11-20')])]
    const washes = [autoWash('proc-1', 'CNT-2', { revision: 2 })]
    const copyProcesses = structuredClone(processes)
    const copyWashes = structuredClone(washes)
    const result = reconcileWashes({ processes, washes, todayKey: TODAY })
    planWashSync({ after: processes[0], existingWashes: washes, todayKey: TODAY })
    expect(processes).toEqual(copyProcesses)
    expect(washes).toEqual(copyWashes)
    expect(result.creates[0]).not.toBe(processes[0])
  })

  it('o módulo não importa Firebase nem React e não lê o relógio no planejamento (Date.now)', () => {
    const source = readFileSync(resolve(process_cwd(), 'src/features/controle/washSync.js'), 'utf8').replace(/\/\/[^\n]*/g, '')
    expect(source).not.toMatch(/from 'firebase|from 'react|Date\.now|toISOString/)
    expect([...source.matchAll(/from '([^']+)'/g)].map((match) => match[1]).sort()).toEqual([
      '../../services/controlWashesRepository',
      '../../services/processesRepository',
      './controlTariffs',
      './controlWashes',
    ])
  })
})

function process_cwd() {
  return globalThis.process.cwd()
}

describe('runWashSyncAfterProcessSave', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockListWashes.mockResolvedValue([])
    mockCreateWashes.mockImplementation(async (entries) => ({ created: entries.length, skipped: 0, total: entries.length, failedAt: null, error: null }))
    mockUpdateWash.mockResolvedValue({ revision: 2 })
  })

  it('sem devolução no antes nem no depois não lê nem grava nada', async () => {
    const result = await runWashSyncAfterProcessSave({ before: P1([container('CNT-1', 'A1', '')]), after: P1([container('CNT-1', 'A1', '')]), actor: ACTOR, todayKey: TODAY })
    expect(result).toEqual({ created: 0, updated: 0 })
    expect(mockListWashes).not.toHaveBeenCalled()
    expect(mockCreateWashes).not.toHaveBeenCalled()
  })

  it('registrar a devolução cria a lavação com o ator e devolve as contagens', async () => {
    const result = await runWashSyncAfterProcessSave({ before: P1([container('CNT-1', 'ALFU9000001', '')]), after: P1([container('CNT-1', 'ALFU9000001', '2026-11-28')]), actor: ACTOR, todayKey: TODAY })
    expect(result).toEqual({ created: 1, updated: 0 })
    expect(mockCreateWashes).toHaveBeenCalledTimes(1)
    expect(mockCreateWashes.mock.calls[0][0]).toMatchObject([{ id: 'proc-1__CNT-1', origin: 'auto', status: 'devolucao-pendente', returnedAt: '2026-11-28' }])
    expect(mockCreateWashes.mock.calls[0][1]).toBe(ACTOR)
  })

  it('data futura: lê as lavações (houve data), mas não cria', async () => {
    const result = await runWashSyncAfterProcessSave({ before: P1([container('CNT-1', 'A1', '')]), after: P1([container('CNT-1', 'A1', '2026-12-30')]), actor: ACTOR, todayKey: TODAY })
    expect(result).toEqual({ created: 0, updated: 0 })
    expect(mockCreateWashes).not.toHaveBeenCalled()
  })

  it('salvar de novo com a lavação já existente não grava nada', async () => {
    mockListWashes.mockResolvedValue([autoWash('proc-1', 'CNT-1')])
    const process1 = P1([container('CNT-1', 'ALFU9000001', '2026-11-20')])
    await runWashSyncAfterProcessSave({ before: process1, after: process1, actor: ACTOR, todayKey: TODAY })
    expect(mockCreateWashes).not.toHaveBeenCalled()
    expect(mockUpdateWash).not.toHaveBeenCalled()
  })

  it('apagar a data marca returnRemoved pelo updateControlWash com a revisão lida (nunca apaga)', async () => {
    mockListWashes.mockResolvedValue([autoWash('proc-1', 'CNT-1', { revision: 6 })])
    const result = await runWashSyncAfterProcessSave({
      before: P1([container('CNT-1', 'ALFU9000001', '2026-11-20')]),
      after: P1([container('CNT-1', 'ALFU9000001', '')]),
      actor: ACTOR,
      todayKey: TODAY,
    })
    expect(result).toEqual({ created: 0, updated: 1 })
    expect(mockUpdateWash).toHaveBeenCalledWith('proc-1__CNT-1', { returnRemoved: true }, { expectedRevision: 6 }, ACTOR)
  })

  it('falha total na criação LANÇA o erro (a tela avisa; a reconciliação refaz)', async () => {
    mockCreateWashes.mockResolvedValue({ created: 0, skipped: 0, total: 1, failedAt: 0, error: Object.assign(new Error('quota'), { code: 'resource-exhausted' }) })
    await expect(
      runWashSyncAfterProcessSave({ before: P1([]), after: P1([container('CNT-1', 'ALFU9000001', '2026-11-20')]), actor: ACTOR, todayKey: TODAY })
    ).rejects.toThrow('quota')
  })

  it('falha parcial (1 de 2 contêineres) também lança, mesmo com o outro criado', async () => {
    mockCreateWashes.mockResolvedValue({ created: 1, skipped: 0, total: 2, failedAt: 1, error: new Error('parcial') })
    await expect(
      runWashSyncAfterProcessSave({ before: P1([]), after: P1([container('CNT-1', 'A1', '2026-11-20'), container('CNT-2', 'A2', '2026-11-20')]), actor: ACTOR, todayKey: TODAY })
    ).rejects.toThrow('parcial')
  })

  it('falha ao ler as lavações lança', async () => {
    mockListWashes.mockRejectedValue(new Error('sem permissão'))
    await expect(
      runWashSyncAfterProcessSave({ before: P1([]), after: P1([container('CNT-1', 'A1', '2026-11-20')]), actor: ACTOR, todayKey: TODAY })
    ).rejects.toThrow('sem permissão')
  })

  it('conflito de revisão numa atualização lança depois de tentar as demais', async () => {
    mockListWashes.mockResolvedValue([autoWash('proc-1', 'CNT-1', { revision: 1 }), autoWash('proc-1', 'CNT-2', { revision: 1, unit: 'ALFU9000002' })])
    mockUpdateWash.mockRejectedValueOnce(Object.assign(new Error('revision-conflict'), { code: 'controlWash/revision-conflict' })).mockResolvedValueOnce({ revision: 2 })
    await expect(
      runWashSyncAfterProcessSave({
        before: P1([container('CNT-1', 'ALFU9000001', '2026-11-20'), container('CNT-2', 'ALFU9000002', '2026-11-20')]),
        after: P1([container('CNT-1', 'ALFU9000001', ''), container('CNT-2', 'ALFU9000002', '')]),
        actor: ACTOR,
        todayKey: TODAY,
      })
    ).rejects.toThrow('revision-conflict')
    expect(mockUpdateWash).toHaveBeenCalledTimes(2)
  })
})

describe('runWashReconcile', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockCreateWashes.mockImplementation(async (entries) => ({ created: entries.length, skipped: 0, total: entries.length, failedAt: null, error: null }))
    mockUpdateWash.mockResolvedValue({ revision: 2 })
  })

  it('lê processos e lavações, cria o que falta e atualiza o que mudou', async () => {
    mockListProcesses.mockResolvedValue([
      P1([container('CNT-1', 'ALFU9000001', '2026-11-20'), container('CNT-2', 'ALFU9000002', '2026-11-21')]),
    ])
    mockListWashes.mockResolvedValue([autoWash('proc-1', 'CNT-1', { returnedAt: '2026-11-01', revision: 2 })])
    const result = await runWashReconcile(ACTOR, { todayKey: TODAY })
    expect(result).toEqual({ created: 1, updated: 1 })
    expect(mockCreateWashes.mock.calls[0][0].map((entry) => entry.id)).toEqual(['proc-1__CNT-2'])
    expect(mockUpdateWash).toHaveBeenCalledWith('proc-1__CNT-1', { returnedAt: '2026-11-20' }, { expectedRevision: 2 }, ACTOR)
  })

  it('tudo em dia: nada é gravado (rodar de novo é inofensivo)', async () => {
    mockListProcesses.mockResolvedValue([P1([container('CNT-1', 'ALFU9000001', '2026-11-20')])])
    mockListWashes.mockResolvedValue([autoWash('proc-1', 'CNT-1')])
    expect(await runWashReconcile(ACTOR, { todayKey: TODAY })).toEqual({ created: 0, updated: 0 })
    expect(mockCreateWashes).not.toHaveBeenCalled()
    expect(mockUpdateWash).not.toHaveBeenCalled()
  })

  it('devolução de data futura que chegou hoje é criada pela reconciliação', async () => {
    mockListProcesses.mockResolvedValue([P1([container('CNT-1', 'ALFU9000001', '2026-11-29')])])
    mockListWashes.mockResolvedValue([])
    expect(await runWashReconcile(ACTOR, { todayKey: '2026-11-28' })).toEqual({ created: 0, updated: 0 })
    expect(await runWashReconcile(ACTOR, { todayKey: '2026-11-29' })).toEqual({ created: 1, updated: 0 })
  })

  it('falha ao ler ou ao gravar lança', async () => {
    mockListProcesses.mockRejectedValue(new Error('offline'))
    mockListWashes.mockResolvedValue([])
    await expect(runWashReconcile(ACTOR, { todayKey: TODAY })).rejects.toThrow('offline')
    mockListProcesses.mockResolvedValue([P1([container('CNT-1', 'A1', '2026-11-20')])])
    mockCreateWashes.mockResolvedValue({ created: 0, skipped: 0, total: 1, failedAt: 0, error: new Error('negado') })
    await expect(runWashReconcile(ACTOR, { todayKey: TODAY })).rejects.toThrow('negado')
  })
})
