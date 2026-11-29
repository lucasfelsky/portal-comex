// Prazos do Controle (C5.4b), módulo puro: data-base sempre do processo (sem sobrescrita) e a ordem das fontes, vencimentos na
// leitura (sem conclusão presumida), registros, aba PRAZOS e mescla (as 4 colunas são datas de confirmação).
// Dados 100% sintéticos (processos "TESTE FCL 001-26" e "ALFA SEA 901-26"; datas inventadas).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  applyAutoDeadline,
  confirmDeadline,
  deadlinesForControl,
  describeDelay,
  describeDue,
  dismissAutoDeadline,
  fixAutoDeadlineDate,
  matchPrazosToControls,
  mergeImportedDeadlines,
  parsePrazosSheet,
  resolveDeadlineBase,
  setDeadlineDone,
  setDeadlineNotApplicable,
  setDeadlineNotes,
} from '../../src/features/controle/controlDeadlines.js'
import { validateDeadlines } from '../../src/features/controle/controlModel.js'

const TODAY = '2026-11-28'
const control = (overrides = {}) => ({
  id: 'proc-1',
  processId: 'proc-1',
  processRef: 'TESTE FCL 001-26',
  status: 'andamento',
  draft: { etd: '2026-12-01', eta: '2027-01-10' },
  ...overrides,
})
const historic = (overrides = {}) => control({ id: 'hist-x', processId: null, status: 'historico', draft: { etd: '2024-03-01', eta: '2024-04-10' }, ...overrides })
const erp = (etd, eta) => ({ transport: { etd, eta } })
const PROCESS_DATES = { etd: '2026-12-02', eta: '2027-01-11' }

describe('resolveDeadlineBase - ordem das fontes (sem sobrescrita, P-C5-15)', () => {
  it('processo de Chegadas vence DBCorp e draft', () => {
    const base = resolveDeadlineBase(control(), { process: { etd: '2026-12-02', eta: '2027-01-11' }, erpShipment: erp('2026-12-03', '2027-01-12') })
    expect(base.etd).toEqual({ date: '2026-12-02', source: 'processo' })
    expect(base.eta).toEqual({ date: '2027-01-11', source: 'processo' })
  })

  it('doc antigo (formato da C5.4) com deadlines.base é tolerado e a sobrescrita é IGNORADA: vale o processo', () => {
    const old = control({ deadlines: { base: { etd: { date: '2026-12-20', source: 'manual' }, eta: { date: '2027-02-01', source: 'planilha' } } } })
    const base = resolveDeadlineBase(old, { process: { etd: '2026-12-02', eta: '2027-01-11' }, erpShipment: erp('2026-12-03', '2027-01-12') })
    expect(base.etd).toEqual({ date: '2026-12-02', source: 'processo' })
    expect(base.eta).toEqual({ date: '2027-01-11', source: 'processo' })
    // lixo no lugar do mapa não lança
    for (const deadlines of [{ base: 'x' }, { base: [] }, { base: null }, 'texto', 7, [], null]) {
      expect(() => resolveDeadlineBase(control({ deadlines }), { process: PROCESS_DATES })).not.toThrow()
    }
  })

  it('DBCorp só como reserva: entra quando o processo não tem a data (campo a campo)', () => {
    const base = resolveDeadlineBase(control(), { process: { etd: '', eta: '2027-01-11' }, erpShipment: erp('2026-12-03', '2027-01-12') })
    expect(base.etd).toEqual({ date: '2026-12-03', source: 'erp' })
    expect(base.eta).toEqual({ date: '2027-01-11', source: 'processo' })
    expect(base.fromProcess.etd).toEqual({ date: '2026-12-03', source: 'erp' })
  })

  it('sem processo nem DBCorp cai no draft do controle (origem "controle")', () => {
    const base = resolveDeadlineBase(control(), { process: { etd: '', eta: null }, erpShipment: erp('', '') })
    expect(base.etd).toEqual({ date: '2026-12-01', source: 'controle' })
    expect(base.eta).toEqual({ date: '2027-01-10', source: 'controle' })
    expect(base.fromProcess).toEqual({ etd: null, eta: null })
    expect(resolveDeadlineBase(control())).toMatchObject({ etd: { source: 'controle' } })
  })

  it('sem nenhuma fonte: { date: null, source: null }', () => {
    const base = resolveDeadlineBase(control({ draft: {} }), {})
    expect(base.etd).toEqual({ date: null, source: null })
    expect(base.eta).toEqual({ date: null, source: null })
  })

  it('histórico: só o draft, mesmo que processo e DBCorp existam', () => {
    const base = resolveDeadlineBase(historic(), { process: { etd: '2026-12-02', eta: '2027-01-11' }, erpShipment: erp('2026-12-03', '2027-01-12') })
    expect(base.etd).toEqual({ date: '2024-03-01', source: 'controle' })
    expect(base.fromProcess).toEqual({ etd: null, eta: null })
  })

  it('datas inválidas ou com hora são tratadas: só AAAA-MM-DD válido vale', () => {
    const base = resolveDeadlineBase(control(), { process: { etd: '2026-12-02T10:00:00', eta: '31/12/2026' }, erpShipment: erp('2026-02-30', '') })
    expect(base.etd).toEqual({ date: '2026-12-02', source: 'processo' })
    expect(base.eta).toEqual({ date: '2027-01-10', source: 'controle' })
  })

  it('o processo muda o ETD depois: a data-base e os vencimentos acompanham sempre', () => {
    expect(resolveDeadlineBase(control(), { process: { etd: '2026-12-02' } }).etd.date).toBe('2026-12-02')
    expect(resolveDeadlineBase(control(), { process: { etd: '2026-12-09' } }).etd.date).toBe('2026-12-09')
  })
})

describe('deadlinesForControl - vencimentos na leitura', () => {
  const baseOf = (etd, eta = null) => ({ etd: { date: etd, source: 'processo' }, eta: { date: eta, source: eta ? 'processo' : null }, fromProcess: {} })

  it('regra ETD-1, ETD+7, ETD+7 e ETD+14', () => {
    const list = deadlinesForControl(control(), baseOf('2030-03-11'), TODAY)
    expect(list.map((item) => [item.key, item.dueDate])).toEqual([
      ['blApproval', '2030-03-10'],
      ['invPck', '2030-03-18'],
      ['insuranceDocs', '2030-03-18'],
      ['cargoReport', '2030-03-25'],
    ])
    expect(list.every((item) => item.notApplicable === false && item.doneAt === null)).toBe(true)
    expect(Object.keys(list[0]).sort()).toEqual(['auto', 'dateFixed', 'daysLeft', 'doneAt', 'dueDate', 'key', 'label', 'notApplicable', 'short', 'state'])
  })

  it('o processo muda o ETD: TODOS os vencimentos acompanham; dueDate/overridden de doc antigo são ignorados', () => {
    const old = control({ deadlines: { invPck: { dueDate: '2030-04-01', overridden: true, source: 'manual' } } })
    const before = deadlinesForControl(old, baseOf('2030-03-11'), TODAY)
    const after = deadlinesForControl(old, baseOf('2030-03-20'), TODAY)
    expect(before.map((item) => item.dueDate)).toEqual(['2030-03-10', '2030-03-18', '2030-03-18', '2030-03-25'])
    expect(after.map((item) => item.dueDate)).toEqual(['2030-03-19', '2030-03-27', '2030-03-27', '2030-04-03'])
  })

  it('sem ETD em nenhuma fonte: lista vazia (prazos ocultos)', () => {
    expect(deadlinesForControl(control(), { etd: { date: null, source: null } }, TODAY)).toEqual([])
    expect(deadlinesForControl(control(), null, TODAY)).toEqual([])
  })

  it('sem ETA os prazos não mudam', () => {
    const withEta = deadlinesForControl(control(), baseOf('2030-03-11', '2030-05-01'), TODAY)
    const withoutEta = deadlinesForControl(control(), baseOf('2030-03-11'), TODAY)
    expect(withEta.map((item) => item.dueDate)).toEqual(withoutEta.map((item) => item.dueDate))
  })

  it('conclusão, "não se aplica", atraso e "vence logo" ficam no estado certo', () => {
    const c = control({ deadlines: { blApproval: { doneAt: '2026-11-20' }, invPck: { notApplicable: true } } })
    const list = deadlinesForControl(c, baseOf('2026-11-29'), TODAY)
    expect(list[0]).toMatchObject({ state: 'done', doneAt: '2026-11-20' })
    expect(list[1]).toMatchObject({ state: 'na', notApplicable: true })
    expect(list[2].state).toBe('')
    expect(deadlinesForControl(control({ deadlines: {} }), baseOf('2026-11-20'), TODAY)[0].state).toBe('late')
    expect(deadlinesForControl(control({ deadlines: {} }), baseOf('2026-11-30'), TODAY)[0].state).toBe('soon')
  })

  it('sem conclusão presumida: ETD há mais de 21 dias SEM deadlines nunca é "done" (vencido sem registro é "late")', () => {
    const old = baseOf('2026-10-01')
    expect(deadlinesForControl(control(), old, TODAY).some((item) => item.state === 'done')).toBe(false)
    expect(deadlinesForControl(control({ deadlines: {} }), old, TODAY).every((item) => item.state === 'late')).toBe(true)
  })

  it('controle encerrado (ETA < hoje) com prazo sem registro vencido há mais de 30 dias: "norecord"; concluído e NA ficam como são', () => {
    const closed = baseOf('2026-10-01', '2026-11-10')
    const c = control({ deadlines: { cargoReport: { doneAt: '2026-10-20' }, insuranceDocs: { notApplicable: true } } })
    expect(deadlinesForControl(c, closed, TODAY).map((item) => item.state)).toEqual(['norecord', 'norecord', 'na', 'done'])
    // em andamento (ETA no futuro): o mesmo atraso é "late"
    expect(deadlinesForControl(c, baseOf('2026-10-01', '2026-12-10'), TODAY).map((item) => item.state)).toEqual(['late', 'late', 'na', 'done'])
    // encerrado ontem, prazo vencido há 10 dias: ainda "late"
    expect(deadlinesForControl(control({ deadlines: {} }), baseOf('2026-11-18', '2026-11-27'), TODAY)[0].state).toBe('late')
  })

  it('ETA igual a hoje NÃO é encerrado (só ETA anterior a hoje): prazo vencido há mais de 30 dias fica "late", e com ETA ontem vira "norecord"', () => {
    const old = (eta) => deadlinesForControl(control({ deadlines: {} }), baseOf('2026-09-01', eta), TODAY).map((item) => item.state)
    expect(old(TODAY)).toEqual(['late', 'late', 'late', 'late'])
    expect(old('2026-11-24')).toEqual(['norecord', 'norecord', 'norecord', 'norecord'])
  })

  it('describeDue', () => {
    expect(describeDue(0)).toBe('hoje')
    expect(describeDue(1)).toBe('em 1 dia')
    expect(describeDue(5)).toBe('em 5 dias')
    expect(describeDue(-1)).toBe('há 1 dia')
    expect(describeDue(-9)).toBe('há 9 dias')
    expect(describeDue(null)).toBe('')
  })
})

describe('edições (só registros: doneAt, não se aplica e observações)', () => {
  it('as funções de sobrescrita não existem mais', async () => {
    const module = await import('../../src/features/controle/controlDeadlines.js')
    expect(Object.keys(module).sort()).toEqual(
      [
        'DEADLINE_KEY_LIST',
        'DEADLINE_NOTES_MAX',
        'applyAutoDeadline',
        'confirmDeadline',
        'deadlinesForControl',
        'describeDelay',
        'describeDue',
        'dismissAutoDeadline',
        'fixAutoDeadlineDate',
        'isHistoricControl',
        'matchPrazosToControls',
        'mergeImportedDeadlines',
        'parsePrazosSheet',
        'resolveDeadlineBase',
        'setDeadlineDone',
        'setDeadlineNotApplicable',
        'setDeadlineNotes',
      ].sort()
    )
  })

  it('setDeadlineDone: concluir, mudar a data de conclusão e desmarcar', () => {
    const done = setDeadlineDone({}, 'cargoReport', '2026-11-28')
    expect(done).toEqual({ cargoReport: { doneAt: '2026-11-28' } })
    expect(setDeadlineDone(done, 'cargoReport', '2026-11-25')).toEqual({ cargoReport: { doneAt: '2026-11-25' } })
    expect(setDeadlineDone(done, 'cargoReport', null)).toEqual({})
    expect(() => setDeadlineDone({}, 'cargoReport', '28/11/2026')).toThrow()
    expect(() => setDeadlineDone({}, 'outro', '2026-11-28')).toThrow()
  })

  it('setDeadlineNotApplicable marca (e remove a conclusão) e desmarca', () => {
    const na = setDeadlineNotApplicable({ insuranceDocs: { doneAt: '2026-11-20' } }, 'insuranceDocs', true)
    expect(na).toEqual({ insuranceDocs: { notApplicable: true } })
    expect(setDeadlineNotApplicable(na, 'insuranceDocs', false)).toEqual({})
  })

  it('qualquer gravação LIMPA o formato antigo (base, dueDate, overridden, source) e mantém doneAt, notApplicable e notes', () => {
    const old = {
      base: { etd: { date: '2026-12-20', source: 'manual' } },
      blApproval: { doneAt: '2026-11-20', dueDate: '2026-12-01', overridden: true, source: 'planilha' },
      invPck: { dueDate: '2026-12-30', overridden: true, source: 'manual' },
      insuranceDocs: { notApplicable: true },
      notes: 'Obs',
    }
    const next = setDeadlineDone(old, 'cargoReport', '2026-11-25')
    expect(next).toEqual({ blApproval: { doneAt: '2026-11-20' }, insuranceDocs: { notApplicable: true }, cargoReport: { doneAt: '2026-11-25' }, notes: 'Obs' })
    expect(validateDeadlines(next)).toEqual({ valid: true, errors: [] })
    expect(validateDeadlines(old).valid).toBe(false)
  })

  it('não altera a entrada e o resultado passa em validateDeadlines', () => {
    const input = { blApproval: { doneAt: '2026-11-20' } }
    const copyOfInput = structuredClone(input)
    let next = setDeadlineDone(input, 'invPck', '2026-11-25')
    next = setDeadlineNotApplicable(next, 'cargoReport', true)
    next = setDeadlineNotes(next, 'Obs')
    expect(input).toEqual(copyOfInput)
    expect(validateDeadlines(next)).toEqual({ valid: true, errors: [] })
  })
})

describe('validateDeadlines (controlModel)', () => {
  it('aceita ausência e o formato novo (doneAt, notApplicable, notes)', () => {
    expect(validateDeadlines(undefined).valid).toBe(true)
    expect(validateDeadlines(null).valid).toBe(true)
    expect(validateDeadlines({}).valid).toBe(true)
    expect(validateDeadlines({ blApproval: { doneAt: '2026-11-20', notApplicable: null }, invPck: { notApplicable: true }, notes: 'Obs' }).valid).toBe(true)
  })

  it('recusa o formato antigo (base, dueDate, overridden, source) e chaves, datas e booleanos fora do padrão', () => {
    const bad = [
      [],
      'x',
      { outro: {} },
      { base: { etd: { date: '2026-12-01', source: 'manual' } } },
      { base: [] },
      { base: {} },
      { base: { doneAt: '2026-11-20' } },
      { blApproval: 'x' },
      { blApproval: { dueDate: '2026-12-01' } },
      { blApproval: { overridden: true } },
      { blApproval: { source: 'manual' } },
      { blApproval: { doneAt: '2026-02-30' } },
      { blApproval: { doneAt: '01/12/2026' } },
      { blApproval: { notApplicable: 1 } },
      { blApproval: { extra: true } },
    ]
    for (const value of bad) expect(validateDeadlines(value).valid, JSON.stringify(value)).toBe(false)
  })
})

describe('parsePrazosSheet', () => {
  const header = ['PROCESSO', 'ETD', 'ETA', 'Aprov. BL\r\nAntes do ETD', 'Aprov. INV e PCK\r\nAté 1 Sem. após emb.', 'Docs p/ seguro\r\nAté 1 Sem. após emb.', 'Prep. Relat. De Carga\r\nAté 2 Sem. após emb.', 'OBSERVAÇÕES']
  const serial = (year, month, day) => Math.round((Date.UTC(year, month - 1, day) - Date.UTC(1899, 11, 30)) / 86400000)
  const dateFromSerial = (value) => {
    const date = new Date(Date.UTC(1899, 11, 30) + Math.round(value) * 86400000)
    return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() }
  }

  it('lê as colunas pelo cabeçalho (quebra de linha e acento), datas serial sem deslocar o dia e "-" como "na"', () => {
    const matrix = [header, ['TESTE FCL 001-26', serial(2026, 1, 1), serial(2026, 12, 31), serial(2025, 12, 31), '-', serial(2026, 1, 8), '', 'obs sintética']]
    const { rows, warnings, stats } = parsePrazosSheet(matrix, { dateFromSerial })
    expect(warnings).toEqual([])
    expect(stats).toEqual({ rows: 1, withoutProcess: 0 })
    expect(rows).toEqual([
      {
        processRef: 'TESTE FCL 001-26',
        etd: '2026-01-01',
        eta: '2026-12-31',
        due: { blApproval: '2025-12-31', invPck: 'na', insuranceDocs: '2026-01-08', cargoReport: '' },
        notes: 'obs sintética',
        rowNumber: 2,
      },
    ])
  })

  it('data ilegível vira vazio com aviso; linha sem processo é descartada e contada; linha vazia ignorada', () => {
    const matrix = [['título'], header, ['A', 'ontem', serial(2026, 1, 1), '', '', '', '', ''], ['', serial(2026, 1, 1)], [], ['B', '05/01/2026', '', '', '', '', '', '']]
    const { rows, warnings, stats } = parsePrazosSheet(matrix, { dateFromSerial })
    expect(rows.map((row) => [row.processRef, row.etd])).toEqual([['A', ''], ['B', '2026-01-05']])
    expect(warnings).toEqual([{ code: 'data_etd_invalida', rowNumber: 3 }])
    expect(stats).toEqual({ rows: 3, withoutProcess: 1 })
  })

  it('sem cabeçalho (PROCESSO e ETD) nas 5 primeiras linhas é erro', () => {
    expect(() => parsePrazosSheet([['A', 'B'], ['1', '2']], {})).toThrow(/cabeçalho/)
    expect(() => parsePrazosSheet(null, {})).toThrow(/cabeçalho/)
  })

  it('serial sem dateFromSerial vira aviso (não inventa data)', () => {
    const { rows, warnings } = parsePrazosSheet([header, ['A', 46000, '', '', '', '', '', '']], {})
    expect(rows[0].etd).toBe('')
    expect(warnings[0].code).toBe('data_etd_invalida')
  })
})

describe('matchPrazosToControls', () => {
  const linked = (id, ref) => control({ id, processId: id, processRef: ref })
  it('casa só com controle vinculado e candidato único, sem acento nem caixa', () => {
    const controls = [linked('p1', 'TESTE FCL 001-26'), linked('p2', 'ALFA SEA 901-26'), historic({ processRef: 'GAMA HIST 003-24' })]
    const rows = [{ processRef: 'teste fcl 001-26' }, { processRef: 'GAMA HIST 003-24' }, { processRef: 'NAO EXISTE 009-26' }, { processRef: 'alfa sea 901-26' }]
    const result = matchPrazosToControls(rows, controls)
    expect(result.matched.map((entry) => entry.control.id)).toEqual(['p1', 'p2'])
    expect(result).toMatchObject({ historic: 1, noControl: 1, ambiguous: 0 })
  })

  it('dois controles com o mesmo nome (ou vinculado + histórico) são ambíguos e não casam', () => {
    const controls = [linked('p1', 'DUPLO 001-26'), linked('p2', 'DUPLO 001-26'), linked('p3', 'MISTO 002-26'), historic({ processRef: 'MISTO 002-26' })]
    const result = matchPrazosToControls([{ processRef: 'DUPLO 001-26' }, { processRef: 'MISTO 002-26' }], controls)
    expect(result.matched).toEqual([])
    expect(result.ambiguous).toBe(2)
  })

  it('entradas inválidas viram vazio', () => {
    expect(matchPrazosToControls(null, null)).toEqual({ matched: [], historic: 0, noControl: 0, ambiguous: 0 })
  })
})

describe('observações, confirmação e atraso (C5.4b)', () => {
  it('setDeadlineNotes: grava com trim, vazio remove a chave, 501 caracteres lança, e as demais chaves ficam', () => {
    const base = { blApproval: { doneAt: '2026-11-20' } }
    const withNote = setDeadlineNotes(base, '  Aguardando o fornecedor  ')
    expect(withNote).toEqual({ blApproval: { doneAt: '2026-11-20' }, notes: 'Aguardando o fornecedor' })
    expect(setDeadlineNotes(withNote, '   ')).toEqual(base)
    expect(setDeadlineNotes({}, 'x'.repeat(500)).notes).toHaveLength(500)
    expect(() => setDeadlineNotes({}, 'x'.repeat(501))).toThrow('500')
    expect(validateDeadlines(withNote)).toEqual({ valid: true, errors: [] })
  })

  it('as outras edições preservam `notes` (o texto não é tratado como entrada de prazo)', () => {
    const base = { notes: 'Obs' }
    expect(setDeadlineDone(base, 'blApproval', '2026-11-20')).toEqual({ notes: 'Obs', blApproval: { doneAt: '2026-11-20' } })
    expect(setDeadlineNotApplicable(base, 'cargoReport', true).notes).toBe('Obs')
  })

  it('validateDeadlines: notes com 500 caracteres passa; 501, número, lista e null são recusados', () => {
    expect(validateDeadlines({ notes: 'x'.repeat(500) }).valid).toBe(true)
    for (const bad of ['x'.repeat(501), 5, ['a'], { a: 1 }, null]) expect(validateDeadlines({ notes: bad }).valid, JSON.stringify(bad)).toBe(false)
  })

  it('confirmDeadline grava a data; data futura é recusada ("A data não pode ser futura."); hoje vale', () => {
    expect(confirmDeadline({}, 'blApproval', '2026-11-28', TODAY)).toEqual({ blApproval: { doneAt: '2026-11-28' } })
    expect(confirmDeadline({}, 'blApproval', '2026-11-20', TODAY)).toEqual({ blApproval: { doneAt: '2026-11-20' } })
    expect(() => confirmDeadline({}, 'blApproval', '2026-11-29', TODAY)).toThrow('A data não pode ser futura.')
    expect(() => confirmDeadline({}, 'blApproval', '28/11/2026', TODAY)).toThrow('Data inválida.')
    expect(confirmDeadline({ blApproval: { doneAt: '2026-11-20' } }, 'blApproval', null, TODAY)).toEqual({})
  })

  it('describeDelay: dentro do prazo (antes e no dia), 1 dia e N dias após o prazo, vazio sem data', () => {
    expect(describeDelay('2026-11-25', '2026-11-30')).toBe('dentro do prazo')
    expect(describeDelay('2026-11-30', '2026-11-30')).toBe('dentro do prazo')
    expect(describeDelay('2026-12-01', '2026-11-30')).toBe('1 dia após o prazo')
    expect(describeDelay('2026-12-05', '2026-11-30')).toBe('5 dias após o prazo')
    expect(describeDelay('', '2026-11-30')).toBe('')
    expect(describeDelay('2026-12-05', null)).toBe('')
  })
})

describe('mergeImportedDeadlines (as 4 colunas são datas de CONFIRMAÇÃO; ETD/ETA nunca são gravados)', () => {
  const baseFromProcess = { etd: { date: '2026-12-01', source: 'processo' }, eta: { date: '2027-01-10', source: 'processo' }, fromProcess: { etd: { date: '2026-12-01', source: 'processo' }, eta: { date: '2027-01-10', source: 'processo' } } }
  const row = (overrides = {}) => ({ processRef: 'X', etd: '2026-12-01', eta: '2027-01-10', due: { blApproval: '2026-11-20', invPck: '2026-11-21', insuranceDocs: '2026-11-22', cargoReport: '2026-11-23' }, notes: '', ...overrides })
  const opts = { todayKey: TODAY }

  it('grava as 4 colunas como doneAt (confirmação) e NUNCA vencimento, data-base ou origem', () => {
    const result = mergeImportedDeadlines({}, row(), baseFromProcess, opts)
    expect(result.deadlines).toEqual({
      blApproval: { doneAt: '2026-11-20' },
      invPck: { doneAt: '2026-11-21' },
      insuranceDocs: { doneAt: '2026-11-22' },
      cargoReport: { doneAt: '2026-11-23' },
    })
    expect(JSON.stringify(result.deadlines)).not.toMatch(/dueDate|overridden|source|base/)
    expect(result).toMatchObject({ changed: true, doneChanged: 4, naChanged: 0, notesChanged: 0, datesDiffer: false, warnings: [] })
  })

  it('ETD/ETA da planilha diferentes do processo NÃO são gravados: só viram datesDiffer', () => {
    const result = mergeImportedDeadlines({}, row({ etd: '2026-12-10', eta: '2027-02-01', due: {} }), baseFromProcess, opts)
    expect(result.deadlines).toEqual({})
    expect(result).toMatchObject({ changed: false, datesDiffer: true })
    expect(mergeImportedDeadlines({}, row({ etd: '2026-12-10', due: { blApproval: '2026-11-20' } }), baseFromProcess, opts).deadlines).toEqual({ blApproval: { doneAt: '2026-11-20' } })
    // ETD igual e ETA ausente na planilha: não difere
    expect(mergeImportedDeadlines({}, row({ eta: '', due: {} }), baseFromProcess, opts).datesDiffer).toBe(false)
    // processo sem a data: a data da planilha difere (e continua sem ser gravada)
    const none = { etd: { date: null, source: null }, eta: { date: null, source: null }, fromProcess: { etd: null, eta: null } }
    const noDate = mergeImportedDeadlines({}, row(), none, opts)
    expect(noDate.datesDiffer).toBe(true)
    expect(noDate.deadlines.base).toBeUndefined()
    expect(noDate.deadlines.blApproval).toEqual({ doneAt: '2026-11-20' })
  })

  it('"-" vira "não se aplica"; vazio não grava', () => {
    const result = mergeImportedDeadlines({}, row({ due: { blApproval: 'na', invPck: '', insuranceDocs: '2026-11-22', cargoReport: '' } }), baseFromProcess, opts)
    expect(result.deadlines).toEqual({ blApproval: { notApplicable: true }, insuranceDocs: { doneAt: '2026-11-22' } })
    expect(result).toMatchObject({ doneChanged: 1, naChanged: 1 })
  })

  it('data FUTURA fica de fora, com o aviso data-futura; as demais entram', () => {
    const result = mergeImportedDeadlines({}, row({ due: { blApproval: '2026-11-29', invPck: '2026-11-28', insuranceDocs: '2027-01-01', cargoReport: '' } }), baseFromProcess, opts)
    expect(result.deadlines).toEqual({ invPck: { doneAt: '2026-11-28' } })
    expect(result.warnings).toEqual([{ code: 'data-futura', key: 'blApproval' }, { code: 'data-futura', key: 'insuranceDocs' }])
  })

  it('OBSERVAÇÕES entra em deadlines.notes só se estiver vazio (e com no máximo 500 caracteres)', () => {
    const empty = mergeImportedDeadlines({}, row({ due: {}, notes: '  Obs da planilha ' }), baseFromProcess, opts)
    expect(empty.deadlines).toEqual({ notes: 'Obs da planilha' })
    expect(empty.notesChanged).toBe(1)
    const kept = mergeImportedDeadlines({ notes: 'Registrada no Portal' }, row({ due: {}, notes: 'Da planilha' }), baseFromProcess, opts)
    expect(kept.deadlines).toEqual({ notes: 'Registrada no Portal' })
    expect(kept.changed).toBe(false)
    expect(mergeImportedDeadlines({}, row({ due: {}, notes: 'x'.repeat(900) }), baseFromProcess, opts).deadlines.notes).toHaveLength(500)
  })

  it('só preenche vazio: nunca troca confirmação já registrada, "não se aplica" nem observação', () => {
    const existing = { blApproval: { doneAt: '2026-11-10' }, invPck: { notApplicable: true }, notes: 'Registrada no Portal' }
    const result = mergeImportedDeadlines(existing, row({ due: { blApproval: '2026-11-01', invPck: '2026-11-02', insuranceDocs: '2026-11-03', cargoReport: '2026-11-04' }, notes: 'Da planilha' }), baseFromProcess, opts)
    expect(result.deadlines).toEqual({ ...existing, insuranceDocs: { doneAt: '2026-11-03' }, cargoReport: { doneAt: '2026-11-04' } })
  })

  it('doc antigo (formato da C5.4): a mescla que grava limpa base/dueDate/overridden; sem mudança devolve o doc como está', () => {
    const old = { base: { etd: { date: '2026-12-20', source: 'manual' } }, invPck: { dueDate: '2026-12-30', overridden: true, source: 'manual' } }
    const written = mergeImportedDeadlines(old, row({ due: { blApproval: '2026-11-20' } }), baseFromProcess, opts)
    expect(written.deadlines).toEqual({ blApproval: { doneAt: '2026-11-20' } })
    expect(validateDeadlines(written.deadlines).valid).toBe(true)
    const untouched = mergeImportedDeadlines(old, row({ due: {} }), baseFromProcess, opts)
    expect(untouched).toMatchObject({ changed: false, deadlines: old })
  })

  it('idempotente: reaplicar sobre o resultado altera 0 (inclusive com as observações)', () => {
    const input = row({ etd: '2026-12-10', due: { blApproval: '2026-11-01', invPck: 'na', insuranceDocs: '', cargoReport: '2026-11-25' }, notes: 'Obs' })
    const first = mergeImportedDeadlines({}, input, baseFromProcess, opts)
    expect(first.changed).toBe(true)
    const second = mergeImportedDeadlines(first.deadlines, input, baseFromProcess, opts)
    expect(second).toMatchObject({ changed: false, doneChanged: 0, naChanged: 0, notesChanged: 0 })
    expect(second.deadlines).toEqual(first.deadlines)
  })

  it('sem todayKey a checagem de data futura não roda (o chamador sempre passa)', () => {
    const result = mergeImportedDeadlines({}, row({ due: { blApproval: '2099-01-01', invPck: '', insuranceDocs: '', cargoReport: '' } }), baseFromProcess)
    expect(result.deadlines.blApproval).toEqual({ doneAt: '2099-01-01' })
  })

  it('não altera a entrada e o resultado passa em validateDeadlines', () => {
    const input = { blApproval: { doneAt: '2026-11-20' } }
    const copyOfInput = structuredClone(input)
    const result = mergeImportedDeadlines(input, row({ due: { blApproval: '2026-11-01', invPck: 'na', insuranceDocs: '2026-11-05', cargoReport: '' }, notes: 'Obs' }), baseFromProcess, opts)
    expect(input).toEqual(copyOfInput)
    expect(validateDeadlines(result.deadlines).valid).toBe(true)
  })
})

describe('registro automático (C7): auto, dateFixed e autoDismissed', () => {
  const AUTO = { event: 'invPckAttached', eventDate: '2026-11-12' }
  const autoDone = () => ({ invPck: { doneAt: '2026-11-12', auto: AUTO } })

  it('applyAutoDeadline preenche doneAt + auto só no prazo SEM registro', () => {
    expect(applyAutoDeadline({}, 'invPck', '2026-11-12')).toEqual(autoDone())
    expect(applyAutoDeadline({ notes: 'obs' }, 'blApproval', '2026-11-20')).toEqual({
      notes: 'obs',
      blApproval: { doneAt: '2026-11-20', auto: { event: 'draftConfirmed', eventDate: '2026-11-20' } },
    })
  })

  it('applyAutoDeadline não toca em prazo já registrado, "não se aplica" ou desfeito (devolve o mesmo objeto)', () => {
    for (const entry of [{ doneAt: '2026-11-18' }, { notApplicable: true }, { autoDismissed: true }]) {
      const deadlines = { invPck: entry }
      expect(applyAutoDeadline(deadlines, 'invPck', '2026-11-12')).toBe(deadlines)
    }
  })

  it('applyAutoDeadline: o seguro não tem evento; data inválida não grava', () => {
    const empty = {}
    expect(applyAutoDeadline(empty, 'insuranceDocs', '2026-11-12')).toBe(empty)
    expect(applyAutoDeadline(empty, 'invPck', '12/11/2026')).toBe(empty)
  })

  it('desmarcar um automático grava autoDismissed (some doneAt e auto) e o plano seguinte NÃO preenche de novo', async () => {
    const undone = setDeadlineDone(autoDone(), 'invPck', null)
    expect(undone).toEqual({ invPck: { autoDismissed: true } })
    const { planAutoDeadlines } = await import('../../src/features/controle/prazosAutoEvents.js')
    const plan = planAutoDeadlines(control({ deadlines: undone }), { invPck: '2026-11-12' }, TODAY)
    expect(plan.changed).toEqual([])
    expect(plan.deadlines).toBe(undone)
  })

  it('dismissAutoDeadline equivale a desmarcar; num registro manual não faz nada', () => {
    expect(dismissAutoDeadline(autoDone(), 'invPck')).toEqual({ invPck: { autoDismissed: true } })
    expect(dismissAutoDeadline({ invPck: { doneAt: '2026-11-18' } }, 'invPck')).toEqual({ invPck: { doneAt: '2026-11-18' } })
  })

  it('corrigir a data mantém auto e liga dateFixed; voltar à data do evento desliga', () => {
    const fixed = setDeadlineDone(autoDone(), 'invPck', '2026-11-15')
    expect(fixed).toEqual({ invPck: { doneAt: '2026-11-15', auto: AUTO, dateFixed: true } })
    expect(setDeadlineDone(fixed, 'invPck', '2026-11-12')).toEqual(autoDone())
    expect(fixAutoDeadlineDate(autoDone(), 'invPck', '2026-11-15')).toEqual(fixed)
    expect(confirmDeadline(autoDone(), 'invPck', '2026-11-15', TODAY)).toEqual(fixed)
  })

  it('corrigir a data de um registro manual não cria auto nem dateFixed', () => {
    expect(fixAutoDeadlineDate({ invPck: { doneAt: '2026-11-18' } }, 'invPck', '2026-11-19')).toEqual({ invPck: { doneAt: '2026-11-19' } })
    expect(() => fixAutoDeadlineDate({}, 'invPck', 'lixo')).toThrow('Data inválida.')
  })

  it('"não se aplica" num automático remove doneAt e auto, grava autoDismissed e mantém notApplicable', () => {
    const na = setDeadlineNotApplicable(autoDone(), 'invPck', true)
    expect(na).toEqual({ invPck: { notApplicable: true, autoDismissed: true } })
    // Desfazer o "não se aplica" não traz o automático de volta.
    expect(setDeadlineNotApplicable(na, 'invPck', false)).toEqual({ invPck: { autoDismissed: true } })
  })

  it('marcar à mão depois de desfeito é registro manual (sem auto) e o marcador continua', () => {
    const manual = setDeadlineDone({ invPck: { autoDismissed: true } }, 'invPck', '2026-11-18')
    expect(manual).toEqual({ invPck: { doneAt: '2026-11-18', autoDismissed: true } })
    expect(setDeadlineDone(manual, 'invPck', null)).toEqual({ invPck: { autoDismissed: true } })
  })

  it('entrada só com autoDismissed não some do mapa; auto de outro prazo ou sem data é descartado', () => {
    expect(setDeadlineNotes({ cargoReport: { autoDismissed: true } }, 'obs')).toEqual({ cargoReport: { autoDismissed: true }, notes: 'obs' })
    expect(setDeadlineNotes({ invPck: { doneAt: '2026-11-12', auto: { event: 'cargoReportSent', eventDate: '2026-11-12' } } }, 'x').invPck).toEqual({ doneAt: '2026-11-12' })
    expect(setDeadlineNotes({ invPck: { auto: AUTO, dateFixed: true } }, 'x')).toEqual({ notes: 'x' })
    expect(setDeadlineNotes({ insuranceDocs: { doneAt: '2026-11-12', auto: AUTO } }, 'x').insuranceDocs).toEqual({ doneAt: '2026-11-12' })
  })

  it('o formato novo passa em validateDeadlines; o formato inválido não', () => {
    expect(validateDeadlines({ invPck: { doneAt: '2026-11-15', auto: AUTO, dateFixed: true }, cargoReport: { autoDismissed: true } }).valid).toBe(true)
    const bad = (deadlines) => validateDeadlines(deadlines).valid
    expect(bad({ insuranceDocs: { doneAt: '2026-11-12', auto: AUTO } })).toBe(false) // seguro não tem evento
    expect(bad({ invPck: { doneAt: '2026-11-12', auto: { event: 'cargoReportSent', eventDate: '2026-11-12' } } })).toBe(false) // evento de outro prazo
    expect(bad({ invPck: { auto: AUTO } })).toBe(false) // auto sem doneAt
    expect(bad({ invPck: { doneAt: '2026-11-12', dateFixed: true } })).toBe(false) // dateFixed sem auto
    expect(bad({ invPck: { doneAt: '2026-11-12', auto: { ...AUTO, eventDate: '12/11/2026' } } })).toBe(false)
    expect(bad({ invPck: { doneAt: '2026-11-12', auto: { ...AUTO, extra: 1 } } })).toBe(false)
    expect(bad({ invPck: { autoDismissed: 'sim' } })).toBe(false)
  })

  it('deadlinesForControl expõe auto e dateFixed só para o que está concluído', () => {
    const base = resolveDeadlineBase(control(), { process: PROCESS_DATES })
    const items = deadlinesForControl(control({ deadlines: { invPck: { doneAt: '2026-11-15', auto: AUTO, dateFixed: true }, blApproval: { autoDismissed: true } } }), base, TODAY)
    const byKey = Object.fromEntries(items.map((item) => [item.key, item]))
    expect(byKey.invPck).toMatchObject({ doneAt: '2026-11-15', auto: AUTO, dateFixed: true })
    expect(byKey.blApproval).toMatchObject({ doneAt: null, auto: null, dateFixed: false })
    expect(byKey.cargoReport).toMatchObject({ auto: null, dateFixed: false })
  })

  it('a mescla da planilha preenche um prazo desfeito (só autoDismissed) sem apagar o marcador', () => {
    const base = resolveDeadlineBase(control(), { process: PROCESS_DATES })
    const merged = mergeImportedDeadlines({ invPck: { autoDismissed: true } }, { due: { invPck: '2026-11-10' } }, base, { todayKey: TODAY })
    expect(merged.deadlines).toEqual({ invPck: { doneAt: '2026-11-10', autoDismissed: true } })
  })
})

describe('pureza do módulo', () => {
  const source = readFileSync(resolve(process.cwd(), 'src/features/controle/controlDeadlines.js'), 'utf8').replace(/\/\/[^\n]*/g, '')
  it('sem React, Firebase, xlsx, repositórios nem relógio', () => {
    expect(source).not.toMatch(/from 'react|from 'firebase|from 'xlsx|services\/|Date\.now|new Date\(\)|toISOString/)
  })
  it('só importa módulos puros do Controle e de processos', () => {
    expect([...source.matchAll(/from '([^']+)'/g)].map((match) => match[1]).sort()).toEqual(['../processes/processStatus', './controlModel', './controlTariffs', './controlView'])
  })
})
