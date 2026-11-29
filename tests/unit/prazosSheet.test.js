// Planilha PRAZOS (C5.5), módulo puro: 8 cabeçalhos exatos, serial de data do Excel, linhas por escopo, pendente e "sem registro" em
// BRANCO (nunca data presumida), "não se aplica" = "-", observação na coluna H e nome do arquivo. Dados 100% sintéticos.
import { describe, expect, it } from 'vitest'
import {
  PRAZOS_SHEET_HEADERS,
  buildPrazosSheetRows,
  countConfirmedDates,
  dateKeyToExcelSerial,
  prazosFileName,
} from '../../src/features/controle/prazosSheet'
import { makeControl } from './controlSynthetic'

const TODAY = '2026-11-25'
const ctl = (id, etd, eta, extra = {}) => makeControl(id, { processRef: `TESTE ${id}`, draft: { containers: 1, etd, eta }, ...extra })
const hist = (id, etd, eta, extra = {}) => makeControl(`hist-${id}`, { processId: null, status: 'historico', processRef: `HIST ${id}`, draft: { containers: 1, etd, eta }, ...extra })
const rows = (controls, scope, processesById) => buildPrazosSheetRows(controls, { processesById, todayKey: TODAY, scope })

describe('cabeçalhos', () => {
  it('as 8 colunas da aba PRAZOS, byte a byte (com a quebra de linha)', () => {
    expect(PRAZOS_SHEET_HEADERS).toEqual([
      'PROCESSO',
      'ETD',
      'ETA',
      'Aprov. BL\nAntes do ETD',
      'Aprov. INV e PCK\nAté 1 Sem. após emb.',
      'Docs p/ seguro\nAté 1 Sem. após emb.',
      'Prep. Relat. De Carga\nAté 2 Sem. após emb.',
      'OBSERVAÇÕES',
    ])
    expect(PRAZOS_SHEET_HEADERS).toHaveLength(8)
    for (const index of [3, 4, 5, 6]) expect(PRAZOS_SHEET_HEADERS[index]).toContain('\n')
    expect(PRAZOS_SHEET_HEADERS[3].split('\n')).toEqual(['Aprov. BL', 'Antes do ETD'])
  })
})

describe('dateKeyToExcelSerial', () => {
  it('datas travadas: 1900-03-01 = 61, 2026-01-01 = 46023, 2026-12-31 = 46387', () => {
    expect(dateKeyToExcelSerial('1900-03-01')).toBe(61)
    expect(dateKeyToExcelSerial('2026-01-01')).toBe(46023)
    expect(dateKeyToExcelSerial('2026-12-31')).toBe(46387)
  })

  it('ano bissexto e dias consecutivos', () => {
    expect(dateKeyToExcelSerial('2024-02-29')).toBe(45351)
    expect(dateKeyToExcelSerial('2024-03-01')).toBe(45352)
    expect(dateKeyToExcelSerial('2026-11-25') - dateKeyToExcelSerial('2026-11-24')).toBe(1)
  })

  it('data inválida ou vazia = null', () => {
    for (const bad of ['', null, undefined, '2026-02-30', '25/11/2026', '2026-1-1', 46023]) expect(dateKeyToExcelSerial(bad), String(bad)).toBeNull()
  })
})

describe('prazosFileName', () => {
  it('PRAZOS-AAAA-MM-DD.xlsx', () => {
    expect(prazosFileName('2026-11-25')).toBe('PRAZOS-2026-11-25.xlsx')
  })
})

describe('buildPrazosSheetRows', () => {
  it('uma linha por processo, ETD/ETA da data-base resolvida, na ordem do ETD e depois da referência', () => {
    const controls = [
      ctl('z', '2026-12-05', '2027-01-10'),
      ctl('b', '2026-12-01', '2027-01-10'),
      ctl('a', '2026-12-01', '2027-01-12'),
      ctl('p', '2026-01-01', '2027-02-01'), // ETD do draft; Chegadas diz 20/12
    ]
    const result = rows(controls, 'andamento', new Map([['p', { id: 'p', etd: '2026-12-20', eta: '2027-02-01' }]]))
    expect(result.map((row) => row.processRef)).toEqual(['TESTE a', 'TESTE b', 'TESTE z', 'TESTE p'])
    expect(result.map((row) => [row.etd, row.eta])).toEqual([
      ['2026-12-01', '2027-01-12'],
      ['2026-12-01', '2027-01-10'],
      ['2026-12-05', '2027-01-10'],
      ['2026-12-20', '2027-02-01'],
    ])
  })

  it('D:G = data confirmada; "-" = não se aplica; pendente em BRANCO (nunca a data do prazo); observação na coluna H', () => {
    const deadlines = { blApproval: { doneAt: '2026-11-20' }, insuranceDocs: { notApplicable: true }, notes: 'Aguardando o original' }
    const [row] = rows([ctl('a', '2026-12-01', '2027-01-10', { deadlines })], 'andamento')
    expect(row.cells).toEqual(['2026-11-20', '', '-', ''])
    expect(row.notes).toBe('Aguardando o original')
    expect(row.controlId).toBe('a')
    expect(countConfirmedDates([row])).toBe(1)
  })

  it('sem nenhum registro: as 4 células em branco, mesmo com ETD antigo (sem data presumida)', () => {
    const [row] = rows([ctl('a', '2026-09-01', '2027-01-10')], 'andamento')
    expect(row.cells).toEqual(['', '', '', ''])
    expect(row.notes).toBe('')
  })

  it('encerrado com "sem registro" sai em branco no escopo "todos"', () => {
    const encerrado = ctl('enc', '2026-09-01', '2026-10-05', { deadlines: { cargoReport: { doneAt: '2026-09-20' } } })
    const [row] = rows([encerrado], 'todos')
    expect(row.cells).toEqual(['', '', '', '2026-09-20'])
  })

  it('escopo "andamento": só vinculados em andamento (sem encerrado, histórico nem prévia)', () => {
    const controls = [
      ctl('and', '2026-12-01', '2027-01-10'),
      ctl('enc', '2026-09-01', '2026-10-05'),
      ctl('previa', undefined, undefined),
      hist('h', '2026-03-01', '2026-04-10'),
    ]
    expect(rows(controls, 'andamento').map((row) => row.controlId)).toEqual(['and'])
    // histórico com ETD/ETA no futuro (parece em andamento pelas datas) também fica de fora do "andamento"
    expect(rows([...controls, hist('futuro', '2026-12-10', '2027-01-20')], 'andamento').map((row) => row.controlId)).toEqual(['and'])
  })

  it('escopo "todos": vinculados e históricos com ETD no ano de hoje; sem ETD e de outro ano ficam fora', () => {
    const controls = [
      ctl('and', '2026-12-01', '2027-01-10'),
      ctl('enc', '2026-09-01', '2026-10-05'),
      ctl('previa', undefined, undefined),
      ctl('ano-passado', '2025-12-01', '2026-01-10'),
      ctl('ano-que-vem', '2027-01-05', '2027-02-10'),
      hist('h', '2026-03-01', '2026-04-10'),
      hist('antigo', '2024-03-01', '2024-04-10'),
    ]
    expect(rows(controls, 'todos').map((row) => row.controlId)).toEqual(['hist-h', 'enc', 'and'])
  })

  it('histórico sem registro sai em branco; com doneAt, a data', () => {
    const controls = [hist('a', '2026-03-01', '2026-04-10'), hist('b', '2026-03-02', '2026-04-10', { deadlines: { blApproval: { doneAt: '2026-02-20' } } })]
    const result = rows(controls, 'todos')
    expect(result.map((row) => row.cells)).toEqual([
      ['', '', '', ''],
      ['2026-02-20', '', '', ''],
    ])
    expect(result[0].etd).toBe('2026-03-01')
  })

  it('doc antigo com dueDate/overridden/base não vaza para a planilha', () => {
    const deadlines = { base: { etd: { date: '2026-12-20', source: 'manual' } }, invPck: { dueDate: '2026-12-30', overridden: true, source: 'manual' } }
    const [row] = rows([ctl('a', '2026-12-01', '2027-01-10', { deadlines })], 'andamento')
    expect(row.etd).toBe('2026-12-01')
    expect(row.cells).toEqual(['', '', '', ''])
  })

  it('sem ETA: coluna ETA vazia; lista vazia e entradas inválidas não quebram', () => {
    expect(rows([ctl('a', '2026-12-01', undefined)], 'andamento')[0].eta).toBe('')
    expect(rows([], 'todos')).toEqual([])
    expect(rows(null, 'todos')).toEqual([])
  })
})
