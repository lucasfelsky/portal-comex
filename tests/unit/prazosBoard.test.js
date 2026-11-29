// Quadro Prazos (C5.5), módulo puro: grupo pela data-base resolvida, universo (em andamento + encerrados com prazo sem registro nos
// últimos 30 dias), estados, ordem, KPIs ("não se aplica" fora do total), 6 chips e busca sem acento. Dados 100% sintéticos.
import { describe, expect, it } from 'vitest'
import {
  PRAZOS_CHIPS,
  PRAZOS_CLOSED_WINDOW_DAYS,
  PRAZOS_DOCS,
  buildPrazosBoard,
  countPrazosChips,
  describePrazoDays,
  filterPrazosCards,
  prazosGroupOf,
  prazosKpis,
} from '../../src/features/controle/prazosBoard'
import { makeControl } from './controlSynthetic'

const TODAY = '2026-11-25'
const ctl = (id, etd, eta, extra = {}) => makeControl(id, { processRef: `TESTE ${id}`, draft: { containers: 1, etd, eta }, ...extra })
const board = (controls, processesById) => buildPrazosBoard(controls, { processesById, todayKey: TODAY })
const ids = (cards) => cards.map((card) => card.control.id)
const states = (card) => card.items.map((item) => item.state)

describe('constantes', () => {
  it('4 documentos na ordem da planilha e janela de 30 dias', () => {
    expect(PRAZOS_DOCS.map((doc) => doc.key)).toEqual(['blApproval', 'invPck', 'insuranceDocs', 'cargoReport'])
    expect(PRAZOS_DOCS.map((doc) => doc.title)).toEqual(['BL (draft)', 'Invoice e Packing List', 'Documentos do seguro', 'Relatório de Carga'])
    expect(PRAZOS_DOCS.map((doc) => doc.rule)).toEqual(['antes do ETD', 'até 7 dias após o embarque', 'até 7 dias após o embarque', 'até 14 dias após o embarque'])
    expect(PRAZOS_CLOSED_WINDOW_DAYS).toBe(30)
    expect(PRAZOS_CHIPS.map(([key]) => key)).toEqual(['abertos', 'late', 'soon', 'ok', 'done', 'todos'])
  })
})

describe('prazosGroupOf', () => {
  const base = (etd, eta) => ({ etd: { date: etd }, eta: { date: eta } })
  it('sem ETD = prévia; ETA anterior a hoje = encerrado; ETA = hoje e sem ETA = andamento', () => {
    expect(prazosGroupOf(base(null, '2026-12-01'), TODAY)).toBe('previa')
    expect(prazosGroupOf(base('2026-11-01', '2026-11-24'), TODAY)).toBe('encerrado')
    expect(prazosGroupOf(base('2026-11-01', TODAY), TODAY)).toBe('andamento')
    expect(prazosGroupOf(base('2026-11-01', '2026-11-26'), TODAY)).toBe('andamento')
    expect(prazosGroupOf(base('2026-11-01', null), TODAY)).toBe('andamento')
    expect(prazosGroupOf(undefined, TODAY)).toBe('previa')
  })
})

describe('buildPrazosBoard - data-base e grupo', () => {
  it('a data do processo (Chegadas) vale mais que o draft do controle, e o grupo sai dela', () => {
    const control = ctl('a', '2026-01-01', '2026-01-10') // draft antigo (encerrado, sem prazo na janela)
    expect(board([control])).toEqual([])
    const cards = board([control], new Map([['a', { id: 'a', etd: '2026-12-01', eta: '2027-01-10' }]]))
    expect(ids(cards)).toEqual(['a'])
    expect(cards[0].group).toBe('andamento')
    expect(cards[0].closed).toBe(false)
    expect(cards[0].base.etd).toEqual({ date: '2026-12-01', source: 'processo' })
    // objeto simples também serve de `processesById`
    expect(ids(board([control], { a: { etd: '2026-12-01', eta: '2027-01-10' } }))).toEqual(['a'])
  })

  it('doc antigo com base/dueDate gravados: ignorados, vale o processo e a regra', () => {
    const control = ctl('a', '2026-12-01', '2027-01-10', { deadlines: { base: { etd: { date: '2026-12-20', source: 'manual' } }, invPck: { dueDate: '2026-12-30', overridden: true } } })
    const [card] = board([control])
    expect(card.items.map((item) => item.dueDate)).toEqual(['2026-11-30', '2026-12-08', '2026-12-08', '2026-12-15'])
  })
})

describe('buildPrazosBoard - universo', () => {
  it('em andamento entra; prévia (sem ETD) e histórico ficam fora', () => {
    const controls = [
      ctl('and', '2026-12-01', '2027-01-10'),
      ctl('previa', undefined, undefined),
      makeControl('hist-x', { processId: null, status: 'historico', processRef: 'TESTE HIST', draft: { containers: 1, etd: '2026-12-01', eta: '2027-01-10' } }),
    ]
    expect(ids(board(controls))).toEqual(['and'])
  })

  it('encerrado com prazo sem registro vencendo em hoje − 30 ENTRA (e o cartão mostra "Encerrado" na origem: closed)', () => {
    // ETD 12/10: BL 11/10, INV/SEG 19/10, REL 26/10 (= hoje − 30). Só o relatório está dentro da janela.
    const cards = board([ctl('enc', '2026-10-12', '2026-10-30')])
    expect(ids(cards)).toEqual(['enc'])
    expect(cards[0].closed).toBe(true)
    expect(cards[0].group).toBe('encerrado')
    expect(cards[0].items.map((item) => item.daysLeft)).toEqual([-45, -37, -37, -30])
    expect(states(cards[0])).toEqual(['norecord', 'norecord', 'norecord', 'late'])
  })

  it('encerrado com o último vencimento em hoje − 31 FICA FORA', () => {
    expect(board([ctl('enc', '2026-10-11', '2026-10-30')])).toEqual([])
  })

  it('encerrado com tudo concluído ou "não se aplica" FICA FORA; com 1 pendente na janela entra', () => {
    const all = { blApproval: { doneAt: '2026-10-20' }, invPck: { doneAt: '2026-10-20' }, insuranceDocs: { notApplicable: true }, cargoReport: { doneAt: '2026-11-01' } }
    expect(board([ctl('enc', '2026-11-10', '2026-11-20', { deadlines: all })])).toEqual([])
    const open = { ...all, cargoReport: undefined }
    delete open.cargoReport
    expect(ids(board([ctl('enc', '2026-11-10', '2026-11-20', { deadlines: open })]))).toEqual(['enc'])
  })

  it('encerrado com prazo ainda por vencer entra (vencido ou a vencer)', () => {
    // ETA 24/11 (encerrado), ETD 20/11: vencimentos 19/11 (-6), 27/11 (+2), 27/11, 04/12
    const [card] = board([ctl('enc', '2026-11-20', '2026-11-24')])
    expect(card.closed).toBe(true)
    expect(states(card)).toEqual(['late', 'soon', 'soon', 'ok'])
  })

  it('o prazo sem registro antigo NUNCA conta como concluído (nem na contagem, nem no estado do cartão)', () => {
    const [card] = board([ctl('enc', '2026-10-12', '2026-10-30')])
    expect(card.nDone).toBe(0)
    expect(card.nResolved).toBe(0)
    expect(card.items.every((item) => item.doneAt === null)).toBe(true)
    // e sem deadlines nenhum em andamento vencido: vermelho, não concluído
    const [late] = board([ctl('and', '2026-10-01', '2027-01-10')])
    expect(states(late)).toEqual(['late', 'late', 'late', 'late'])
    expect(late.state).toBe('late')
    expect(late.nDone).toBe(0)
  })

  it('ETA = hoje continua em andamento (não é encerrado): prazo antigo sem registro fica "late", não "sem registro"', () => {
    const [card] = board([ctl('hoje', '2026-09-01', TODAY)])
    expect(card.closed).toBe(false)
    expect(states(card)).toEqual(['late', 'late', 'late', 'late'])
  })
})

describe('buildPrazosBoard - estados do cartão e dos prazos', () => {
  it('limite do "vence logo": 3 dias é soon, 4 dias é ok, 0 é soon (vence hoje), -1 é late', () => {
    // BL vence em ETD-1: ETD 30/11 => BL em 4 dias (ok), ETD 29/11 => 3 (soon), ETD 26/11 => hoje(0), ETD 25/11 => ontem
    const bl = (etd) => board([ctl('x', etd, '2027-01-10')])[0].items[0]
    expect(bl('2026-11-30')).toMatchObject({ daysLeft: 4, state: 'ok' })
    expect(bl('2026-11-29')).toMatchObject({ daysLeft: 3, state: 'soon' })
    expect(bl('2026-11-26')).toMatchObject({ daysLeft: 0, state: 'soon' })
    expect(bl('2026-11-25')).toMatchObject({ daysLeft: -1, state: 'late' })
  })

  it('estado do cartão: late > soon > ok; sem pendentes = done', () => {
    const late = board([ctl('l', '2026-11-20', '2027-01-10')])[0]
    expect(late.state).toBe('late')
    expect(late.nLate).toBe(1)
    const soon = board([ctl('s', '2026-11-28', '2027-01-10')])[0]
    expect(soon.state).toBe('soon')
    const ok = board([ctl('o', '2026-12-10', '2027-01-10')])[0]
    expect(ok.state).toBe('ok')
    const all = { blApproval: { doneAt: '2026-11-20' }, invPck: { doneAt: '2026-11-21' }, insuranceDocs: { notApplicable: true }, cargoReport: { doneAt: '2026-11-22' } }
    const done = board([ctl('d', '2026-12-10', '2027-01-10', { deadlines: all })])[0]
    expect(done.state).toBe('done')
    expect(done.next).toBeNull()
    expect(done.nDone).toBe(3)
    expect(done.nResolved).toBe(4)
  })

  it('itens: concluído traz doneAt + "dentro do prazo"/"N dias após o prazo"; NA fica fora de doneAt', () => {
    const deadlines = { blApproval: { doneAt: '2026-11-29' }, invPck: { doneAt: '2026-12-10' }, insuranceDocs: { notApplicable: true } }
    const [card] = board([ctl('c', '2026-12-01', '2027-01-10', { deadlines })])
    const [bl, inv, seg, rel] = card.items
    expect(bl).toMatchObject({ state: 'done', doneAt: '2026-11-29', delay: 'dentro do prazo', doneLate: false, dueDate: '2026-11-30' })
    expect(inv).toMatchObject({ state: 'done', doneAt: '2026-12-10', delay: '2 dias após o prazo', doneLate: true })
    expect(seg).toMatchObject({ state: 'na', notApplicable: true, doneAt: null, delay: '' })
    expect(rel).toMatchObject({ state: 'ok', doneAt: null, delay: '' })
  })

  it('confirmado NO DIA do prazo é "dentro do prazo" (doneLate falso); um dia depois é atraso', () => {
    const onTime = board([ctl('c', '2026-12-01', '2027-01-10', { deadlines: { blApproval: { doneAt: '2026-11-30' } } })])[0].items[0]
    expect(onTime).toMatchObject({ dueDate: '2026-11-30', delay: 'dentro do prazo', doneLate: false })
    const late = board([ctl('c', '2026-12-01', '2027-01-10', { deadlines: { blApproval: { doneAt: '2026-12-01' } } })])[0].items[0]
    expect(late).toMatchObject({ delay: '1 dia após o prazo', doneLate: true })
  })

  it('describePrazoDays', () => {
    expect(describePrazoDays({ state: 'late', daysLeft: -1 })).toBe('há 1 dia')
    expect(describePrazoDays({ state: 'late', daysLeft: -9 })).toBe('há 9 dias')
    expect(describePrazoDays({ state: 'soon', daysLeft: 0 })).toBe('vence hoje')
    expect(describePrazoDays({ state: 'ok', daysLeft: 1 })).toBe('em 1 dia')
    expect(describePrazoDays({ state: 'ok', daysLeft: 8 })).toBe('em 8 dias')
    expect(describePrazoDays({ state: 'norecord', daysLeft: -40 })).toBe('Sem registro')
  })
})

describe('buildPrazosBoard - ordem', () => {
  it('pelo próximo prazo pendente e depois pela referência; cartão sem pendente vai ao fim', () => {
    const done = { blApproval: { doneAt: '2026-11-20' }, invPck: { doneAt: '2026-11-20' }, insuranceDocs: { doneAt: '2026-11-20' }, cargoReport: { doneAt: '2026-11-20' } }
    const controls = [
      makeControl('z', { processRef: 'ZETA 001-26', draft: { containers: 1, etd: '2026-12-05', eta: '2027-01-10' } }),
      makeControl('a', { processRef: 'ALFA 001-26', draft: { containers: 1, etd: '2026-12-05', eta: '2027-01-10' } }),
      makeControl('d', { processRef: 'AAA CONCLUIDO', deadlines: done, draft: { containers: 1, etd: '2026-11-01', eta: '2027-01-10' } }),
      makeControl('u', { processRef: 'URGENTE 001-26', draft: { containers: 1, etd: '2026-11-27', eta: '2027-01-10' } }),
    ]
    expect(ids(board(controls))).toEqual(['u', 'a', 'z', 'd'])
  })
})

describe('prazosKpis', () => {
  const controls = () => [
    ctl('l1', '2026-11-20', '2027-01-10', { deadlines: { blApproval: { doneAt: '2026-11-18' } } }), // BL feito; INV 11/27... ETD 11/20: INV/SEG 27/11 (soon), REL 04/12
    ctl('l2', '2026-11-10', '2027-01-10'), // tudo vencido: BL 09/11, INV/SEG 17/11, REL 24/11 (-1)
    ctl('ok', '2026-12-20', '2027-02-10', { deadlines: { insuranceDocs: { notApplicable: true } } }),
  ]
  it('vencidos, vencem em até 3 dias, próximos 7 dias, concluídos e total (NA fora do total)', () => {
    const kpis = prazosKpis(board(controls()))
    expect(kpis).toEqual({
      late: 4, // l2: 4 vencidos
      lateProcesses: 1,
      oldestLate: '2026-11-09',
      soon: 2, // l1: INV e SEG em 2 dias
      week: 2, // l1: INV e SEG (REL 04/12 = 9 dias)
      done: 1,
      total: 11, // 12 prazos - 1 "não se aplica"
      processes: 3,
    })
  })

  it('"próximos 7 dias": BL em 7 dias entra, BL em 8 dias não (só 0 a 7)', () => {
    // BL vence em ETD-1: ETD 03/12 => 7 dias (entra); ETD 04/12 => 8 dias (fora). Os demais prazos ficam além de 7 dias.
    expect(prazosKpis(board([ctl('w7', '2026-12-03', '2027-01-10')])).week).toBe(1)
    expect(prazosKpis(board([ctl('w8', '2026-12-04', '2027-01-10')])).week).toBe(0)
    expect(prazosKpis(board([ctl('w0', '2026-11-26', '2027-01-10')])).week).toBe(1) // BL vence hoje
  })

  it('sem vencidos: oldestLate null', () => {
    expect(prazosKpis(board([ctl('ok', '2026-12-20', '2027-02-10')]))).toMatchObject({ late: 0, lateProcesses: 0, oldestLate: null })
  })

  it('"sem registro" de encerrado não é vencido nem pendente da semana; entra no total', () => {
    const kpis = prazosKpis(board([ctl('enc', '2026-10-12', '2026-10-30')]))
    expect(kpis).toMatchObject({ late: 1, total: 4, done: 0, week: 0, soon: 0 })
  })
})

describe('chips e busca', () => {
  const cards = () =>
    board([
      makeControl('l', { processRef: 'AÇÃO LATE 001-26', sheetName: 'Aba Específica', draft: { containers: 1, etd: '2026-11-20', eta: '2027-01-10' } }),
      makeControl('s', { processRef: 'SOON 002-26', draft: { containers: 1, etd: '2026-11-28', eta: '2027-01-10' } }),
      makeControl('o', { processRef: 'EM DIA 003-26', draft: { containers: 1, etd: '2026-12-20', eta: '2027-01-10' } }),
      makeControl('d', {
        processRef: 'CONCLUIDO 004-26',
        deadlines: { blApproval: { doneAt: '2026-11-20' }, invPck: { doneAt: '2026-11-20' }, insuranceDocs: { doneAt: '2026-11-20' }, cargoReport: { doneAt: '2026-11-20' } },
        draft: { containers: 1, etd: '2026-12-02', eta: '2027-01-10' },
      }),
    ])

  it('cada chip filtra pelo estado do cartão; "Com pendências" = tudo menos concluídos; "Todos" = todos', () => {
    const all = cards()
    const pick = (chip) => filterPrazosCards(all, { chip }).map((card) => card.control.id).sort()
    expect(pick('abertos')).toEqual(['l', 'o', 's'])
    expect(pick('late')).toEqual(['l'])
    expect(pick('soon')).toEqual(['s'])
    expect(pick('ok')).toEqual(['o'])
    expect(pick('done')).toEqual(['d'])
    expect(pick('todos')).toEqual(['d', 'l', 'o', 's'])
    expect(filterPrazosCards(all).map((card) => card.control.id).sort()).toEqual(['l', 'o', 's']) // padrão "abertos"
  })

  it('contagem dos chips acompanha a busca', () => {
    expect(countPrazosChips(cards())).toEqual({ abertos: 3, late: 1, soon: 1, ok: 1, done: 1, todos: 4 })
    expect(countPrazosChips(cards(), 'soon')).toEqual({ abertos: 1, late: 0, soon: 1, ok: 0, done: 0, todos: 1 })
  })

  it('busca sem acento e sem diferença de caixa, na referência e no nome da aba', () => {
    const all = cards()
    expect(filterPrazosCards(all, { query: 'acao', chip: 'todos' }).map((card) => card.control.id)).toEqual(['l'])
    expect(filterPrazosCards(all, { query: 'ESPECIFICA', chip: 'todos' }).map((card) => card.control.id)).toEqual(['l'])
    expect(filterPrazosCards(all, { query: '  ', chip: 'todos' })).toHaveLength(4)
    expect(filterPrazosCards(all, { query: 'nada', chip: 'todos' })).toEqual([])
  })
})
