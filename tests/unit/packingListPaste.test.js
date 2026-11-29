// Grade de packing list (C3): colagem do Excel, numeros pt-BR, totais, Desfazer e conferencia com o draft do BL.
// 100% sintetico: POs "PO-1", kg e CBM redondos.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CONTROL_MAX_PACKING_LIST } from '../../src/features/controle/controlModel.js'
import {
  DRAFT_CHECK_FIELDS,
  PACKING_COLUMNS,
  compactPackingLines,
  compareDraftField,
  createEmptyPackingLine,
  describePasteReport,
  formatPackingCell,
  isHeaderRow,
  packingTotals,
  parseClipboardTable,
  pastePackingCells,
  pushHistory,
  setPackingCell,
  summarizeDraftCheck,
} from '../../src/features/controle/packingListGrid.js'

let counter = 0
const createId = () => `n${(counter += 1)}`
const blank = (count) => Array.from({ length: count }, (_, index) => createEmptyPackingLine(`b${index}`))

describe('colunas e campos do draft', () => {
  it('6 colunas na ordem do mock-up, com as casas', () => {
    expect(PACKING_COLUMNS.map((column) => column.key)).toEqual(['po', 'netKg', 'grossKg', 'pkgs', 'plt', 'cbm'])
    expect(PACKING_COLUMNS.map((column) => column.decimals)).toEqual([null, 0, 1, 0, 0, 3])
    expect(PACKING_COLUMNS.map((column) => column.header)).toEqual(['PO', 'Peso L (kg)', 'Peso B (kg)', 'PKGS', 'PLT', 'CBM'])
    expect(DRAFT_CHECK_FIELDS.map((field) => field[1])).toEqual(['blGrossKg', 'blNetKg', 'blPkgs', 'blCbm'])
  })
})

describe('numeros pt-BR na colagem (via setPackingCell)', () => {
  const read = (text) => setPackingCell(blank(1), 0, 1, text)[0].netKg

  it.each([
    ['1.234,5', 1234.5],
    ['1234,5', 1234.5],
    ['1.234', 1234],
    ['12.345', 12345],
    ['12.5', 12.5],
    ['0,250', 0.25],
    [' 1 200 ', 1200],
    ['R$ 10', 10],
  ])('%s -> %s', (text, expected) => {
    expect(read(text)).toBe(expected)
  })

  it.each([['-5'], ['abc'], ['10 kg'], ['']])('%j -> vazio', (text) => {
    expect(read(text)).toBeNull()
  })
})

describe('parseClipboardTable', () => {
  it('\\r\\n, linhas vazias no fim e tabulacao final', () => {
    expect(parseClipboardTable('PO-1\t10\t12\r\nPO-2\t20\t22\t\r\n\r\n\r\n')).toEqual([
      ['PO-1', '10', '12'],
      ['PO-2', '20', '22'],
    ])
    expect(parseClipboardTable('a\rb')).toEqual([['a'], ['b']])
  })

  it('celula entre aspas do Excel, com aspas escapadas e quebra de linha dentro', () => {
    expect(parseClipboardTable('"PO 1"\t"10"')).toEqual([['PO 1', '10']])
    expect(parseClipboardTable('"diz ""oi"""\t5')).toEqual([['diz "oi"', '5']])
    expect(parseClipboardTable('"linha1\nlinha2"\t5\nPO-2\t6')).toEqual([
      ['linha1\nlinha2', '5'],
      ['PO-2', '6'],
    ])
  })

  it('texto vazio -> matriz vazia; celulas vazias no meio ficam', () => {
    expect(parseClipboardTable('')).toEqual([])
    expect(parseClipboardTable(null)).toEqual([])
    expect(parseClipboardTable('PO-1\t\t30')).toEqual([['PO-1', '', '30']])
  })
})

describe('isHeaderRow', () => {
  it('cabecalho comecando em PO e em Peso L', () => {
    expect(isHeaderRow(['PO', 'Peso L', 'Peso B', 'PKGS'], 0)).toBe(true)
    expect(isHeaderRow(['Peso L', 'Peso B'], 1)).toBe(true)
  })

  it('1a linha numerica NAO e cabecalho; 1 celula tambem nao', () => {
    expect(isHeaderRow(['PO-1', '10', '12'], 0)).toBe(false)
    expect(isHeaderRow(['10', '12'], 1)).toBe(false)
    expect(isHeaderRow(['PO'], 0)).toBe(false)
  })
})

describe('pastePackingCells', () => {
  it('1 celula grava so a celula focada', () => {
    const lines = blank(3)
    const { lines: next, report } = pastePackingCells(lines, { row: 1, column: 2, text: '1.234,5', createId })
    expect(next[1].grossKg).toBe(1234.5)
    expect(next[0]).toEqual(lines[0])
    expect(next[2]).toEqual(lines[2])
    expect(report).toMatchObject({ rows: 1, columns: 1, startColumnName: 'Peso bruto', startRow: 2, headerSkipped: false })
  })

  it('bloco 3x6 cria as linhas que faltam, a partir da celula focada', () => {
    const text = 'PO-1\t100\t110\t5\t1\t0,5\nPO-2\t200\t210\t6\t2\t1,5\nPO-3\t300\t310\t7\t3\t2,5'
    const { lines, report } = pastePackingCells(blank(1), { row: 0, column: 0, text, createId })
    expect(lines).toHaveLength(3)
    expect(lines[2]).toMatchObject({ po: 'PO-3', netKg: 300, grossKg: 310, pkgs: 7, plt: 3, cbm: 2.5 })
    expect(report).toMatchObject({ rows: 3, columns: 6, startRow: 1, truncatedRows: 0, ignoredColumns: 0, invalidCells: 0 })
    expect(lines.map((line) => line.id)).toEqual(['b0', expect.stringMatching(/^n/), expect.stringMatching(/^n/)])
  })

  it('ignora o cabecalho do Excel (comecando em PO e em Peso L)', () => {
    const fromPo = pastePackingCells(blank(1), { row: 0, column: 0, text: 'PO\tPeso L\tPeso B\nPO-1\t10\t12', createId })
    expect(fromPo.report.headerSkipped).toBe(true)
    expect(fromPo.lines).toHaveLength(1)
    expect(fromPo.lines[0]).toMatchObject({ po: 'PO-1', netKg: 10, grossKg: 12 })

    const fromNet = pastePackingCells(blank(1), { row: 0, column: 1, text: 'Peso L\tPeso B\n10\t12', createId })
    expect(fromNet.report.headerSkipped).toBe(true)
    expect(fromNet.lines[0]).toMatchObject({ netKg: 10, grossKg: 12 })
  })

  it('1a linha numerica entra como dado', () => {
    const { lines, report } = pastePackingCells(blank(1), { row: 0, column: 1, text: '10\t12\n20\t22', createId })
    expect(report.headerSkipped).toBe(false)
    expect(lines).toHaveLength(2)
    expect(lines[0].netKg).toBe(10)
  })

  it('limite de 200 linhas: colar na linha 199 com 5 linhas -> 200 + truncatedRows 4', () => {
    const lines = blank(199)
    const text = ['1', '2', '3', '4', '5'].map((value) => `PO-${value}\t${value}`).join('\n')
    const { lines: next, report } = pastePackingCells(lines, { row: 198, column: 0, text, createId })
    expect(next).toHaveLength(CONTROL_MAX_PACKING_LIST)
    expect(report).toMatchObject({ rows: 2, truncatedRows: 3 })
    // linha 199 (indice 198) e a 200 (indice 199): 2 gravadas, 3 descartadas
  })

  it('colar na linha 199 (indice 199) com 5 linhas -> 1 gravada e 4 descartadas', () => {
    const { lines, report } = pastePackingCells(blank(200), { row: 199, column: 0, text: 'A\nB\nC\nD\nE', createId })
    expect(lines).toHaveLength(200)
    expect(report).toMatchObject({ rows: 1, truncatedRows: 4 })
    expect(lines[199].po).toBe('A')
  })

  it('8 colunas a partir de PO: colunas alem de CBM sao ignoradas', () => {
    const { lines, report } = pastePackingCells(blank(1), { row: 0, column: 0, text: 'P\t1\t2\t3\t4\t5\t6\t7', createId })
    expect(report).toMatchObject({ columns: 6, ignoredColumns: 2 })
    expect(lines[0].cbm).toBe(5)
  })

  it('celulas nao reconhecidas ficam vazias e sao contadas', () => {
    const { lines, report } = pastePackingCells(blank(1), { row: 0, column: 0, text: 'P\tabc\t-5\t3', createId })
    expect(report.invalidCells).toBe(2)
    expect(lines[0]).toMatchObject({ po: 'P', netKg: null, grossKg: null, pkgs: 3 })
  })

  it('texto vazio nao muda nada', () => {
    const lines = blank(2)
    const result = pastePackingCells(lines, { row: 0, column: 0, text: '\n\n', createId })
    expect(result.lines).toBe(lines)
    expect(result.report.rows).toBe(0)
  })

  it('nao muta a entrada', () => {
    const lines = blank(2)
    const before = structuredClone(lines)
    pastePackingCells(lines, { row: 0, column: 0, text: 'A\t1\nB\t2\nC\t3', createId })
    setPackingCell(lines, 0, 1, '5')
    expect(lines).toEqual(before)
  })
})

describe('describePasteReport', () => {
  const base = { rows: 3, columns: 6, startColumnName: 'PO', startRow: 1, headerSkipped: false, truncatedRows: 0, ignoredColumns: 0, invalidCells: 0 }

  it('texto literal do mock-up, singular e plural', () => {
    expect(describePasteReport(base)).toBe('Colou 3 linhas × 6 colunas a partir de "PO", linha 1.')
    expect(describePasteReport({ ...base, rows: 1, columns: 1, startColumnName: 'Peso bruto', startRow: 4 })).toBe(
      'Colou 1 linha × 1 coluna a partir de "Peso bruto", linha 4.'
    )
  })

  it('cabecalho ignorado e mensagens extras', () => {
    expect(describePasteReport({ ...base, headerSkipped: true })).toBe(
      'Colou 3 linhas × 6 colunas a partir de "PO", linha 1. O cabeçalho do Excel foi ignorado.'
    )
    const text = describePasteReport({ ...base, invalidCells: 2, truncatedRows: 4, ignoredColumns: 1 })
    expect(text).toContain('2 células não reconhecidas ficaram vazias.')
    expect(text).toContain('4 linhas passaram do limite de 200 e foram ignoradas.')
    expect(text).toContain('Colunas além de CBM foram ignoradas.')
    expect(describePasteReport({ ...base, invalidCells: 1, truncatedRows: 1 })).toContain('1 célula não reconhecida ficou vazia. 1 linha passou do limite de 200 e foi ignorada.')
  })

  it('nada colado -> texto vazio', () => {
    expect(describePasteReport({ ...base, rows: 0 })).toBe('')
    expect(describePasteReport(null)).toBe('')
  })
})

describe('totais, formatacao e linhas vazias', () => {
  it('packingTotals soma as colunas numericas e ignora vazios', () => {
    const lines = [
      { id: 'a', po: 'PO-1', netKg: 100, grossKg: 110.5, pkgs: 5, plt: 1, cbm: 0.5 },
      { id: 'b', po: 'PO-2', netKg: 200, grossKg: null, pkgs: 6, plt: null, cbm: 1.25 },
    ]
    expect(packingTotals(lines)).toEqual({ count: 2, netKg: 300, grossKg: 110.5, pkgs: 11, plt: 1, cbm: 1.75 })
    expect(packingTotals([])).toEqual({ count: 0, netKg: 0, grossKg: 0, pkgs: 0, plt: 0, cbm: 0 })
  })

  it('formatPackingCell usa as casas [-, 0, 1, 0, 0, 3]', () => {
    expect(formatPackingCell('PO-1', 0)).toBe('PO-1')
    expect(formatPackingCell(12345, 1)).toBe('12.345')
    expect(formatPackingCell(1234.5, 2)).toBe('1.234,5')
    expect(formatPackingCell(20, 3)).toBe('20')
    expect(formatPackingCell(0.4, 5)).toBe('0,400')
    expect(formatPackingCell(null, 1)).toBe('')
    expect(formatPackingCell(5, 9)).toBe('')
  })

  it('compactPackingLines descarta as 100% vazias', () => {
    const lines = [createEmptyPackingLine('a'), { ...createEmptyPackingLine('b'), po: 'PO-1' }, { ...createEmptyPackingLine('c'), cbm: 0 }, { ...createEmptyPackingLine('d'), po: '   ' }]
    expect(compactPackingLines(lines).map((line) => line.id)).toEqual(['b', 'c'])
  })
})

describe('pushHistory (Desfazer)', () => {
  it('empilha copias e limita a 20', () => {
    const lines = [{ id: 'a', po: 'PO-1', netKg: 1 }]
    let history = []
    for (let index = 0; index < 25; index += 1) history = pushHistory(history, [{ ...lines[0], netKg: index }])
    expect(history).toHaveLength(20)
    expect(history[0][0].netKg).toBe(5)
    expect(history[19][0].netKg).toBe(24)
    const stacked = pushHistory([], lines)
    lines[0].netKg = 999
    expect(stacked[0][0].netKg).toBe(1)
  })
})

describe('conferencia com o draft do BL', () => {
  it('peso bruto com 1 casa: dif 0,04 = OK; 0,05 = Divergente', () => {
    expect(compareDraftField(100.04, 100, 1)).toMatchObject({ ok: true })
    expect(compareDraftField(100.05, 100, 1)).toMatchObject({ ok: false })
    expect(compareDraftField(99.95, 100, 1)).toMatchObject({ ok: false })
    expect(compareDraftField(100.04, 100, 1).diff).toBeCloseTo(0.04, 10)
  })

  it('CBM com 3 casas; sem valor -> null', () => {
    expect(compareDraftField(1.2344, 1.234, 3)).toMatchObject({ ok: true })
    expect(compareDraftField(1.2346, 1.234, 3)).toMatchObject({ ok: false })
    expect(compareDraftField(undefined, 5, 0)).toBeNull()
    expect(compareDraftField(null, 5, 0)).toBeNull()
  })

  it('summarizeDraftCheck: confirmed so com os 4 preenchidos e OK', () => {
    const totals = { netKg: 300, grossKg: 330.5, pkgs: 11, cbm: 1.75 }
    const all = { blGrossKg: 330.5, blNetKg: 300, blPkgs: 11, blCbm: 1.75 }
    expect(summarizeDraftCheck(totals, all)).toEqual({ filled: 4, divergent: 0, confirmed: true })
    expect(summarizeDraftCheck(totals, { ...all, blNetKg: 305 })).toEqual({ filled: 4, divergent: 1, confirmed: false })
    expect(summarizeDraftCheck(totals, { blNetKg: 300 })).toEqual({ filled: 1, divergent: 0, confirmed: false })
    expect(summarizeDraftCheck(totals, undefined)).toEqual({ filled: 0, divergent: 0, confirmed: false })
  })
})

describe('pureza', () => {
  it('o modulo nao importa firebase/react nem usa relogio', () => {
    const source = readFileSync(new URL('../../src/features/controle/packingListGrid.js', import.meta.url), 'utf8')
    expect(source).not.toMatch(/from\s+['"](firebase|react)/)
    expect(source).not.toMatch(/Date\.now|new Date\(/)
  })
})
