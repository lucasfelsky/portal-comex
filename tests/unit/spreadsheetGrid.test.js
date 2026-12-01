// Núcleo comum das grades de planilha do Controle: leitura da colagem, pilha do Desfazer e navegação por teclado.
// 100% sintético: células "A1", "PO-SYN-1", números redondos.
import { describe, expect, it } from 'vitest'
import {
  SPREADSHEET_HISTORY_MAX,
  nextCellTarget,
  parseClipboardTable,
  pushSnapshot,
} from '../../src/features/controle/spreadsheetGrid.js'
import * as packingListGrid from '../../src/features/controle/packingListGrid.js'

describe('parseClipboardTable', () => {
  it('separa por tabulação e quebra de linha (\\r\\n e \\r) e descarta linhas e células vazias do fim', () => {
    expect(parseClipboardTable('PO-SYN-1\t10\t12\r\nPO-SYN-2\t20\t22\t\r\n\r\n\r\n')).toEqual([
      ['PO-SYN-1', '10', '12'],
      ['PO-SYN-2', '20', '22'],
    ])
    expect(parseClipboardTable('a\rb')).toEqual([['a'], ['b']])
  })

  it('lê as aspas do Excel: "" escapado e quebra de linha dentro da célula', () => {
    expect(parseClipboardTable('"Item A"\t"10"')).toEqual([['Item A', '10']])
    expect(parseClipboardTable('"diz ""oi"""\t5')).toEqual([['diz "oi"', '5']])
    expect(parseClipboardTable('"linha1\r\nlinha2"\t5\r\nB\t6')).toEqual([
      ['linha1\nlinha2', '5'],
      ['B', '6'],
    ])
  })

  it('texto vazio ou nulo vira matriz vazia e célula vazia do meio é mantida', () => {
    expect(parseClipboardTable('')).toEqual([])
    expect(parseClipboardTable(null)).toEqual([])
    expect(parseClipboardTable(undefined)).toEqual([])
    expect(parseClipboardTable('A\t\tC')).toEqual([['A', '', 'C']])
    expect(parseClipboardTable('\t\t\n\t')).toEqual([])
  })

  it('o packingListGrid reexporta a MESMA função (sem cópia)', () => {
    expect(packingListGrid.parseClipboardTable).toBe(parseClipboardTable)
  })
})

describe('pushSnapshot (Desfazer)', () => {
  it('empilha sem mutar a lista de entrada', () => {
    const history = [{ n: 1 }]
    const next = pushSnapshot(history, { n: 2 })
    expect(next).toEqual([{ n: 1 }, { n: 2 }])
    expect(history).toEqual([{ n: 1 }])
    expect(next).not.toBe(history)
  })

  it('guarda no máximo 20 e descarta o mais antigo', () => {
    expect(SPREADSHEET_HISTORY_MAX).toBe(20)
    let history = []
    for (let index = 0; index < 25; index += 1) history = pushSnapshot(history, { n: index })
    expect(history).toHaveLength(20)
    expect(history[0]).toEqual({ n: 5 })
    expect(history[19]).toEqual({ n: 24 })
  })

  it('aceita outro limite e histórico ausente', () => {
    expect(pushSnapshot([1, 2, 3], 4, 3)).toEqual([2, 3, 4])
    expect(pushSnapshot(undefined, 'a')).toEqual(['a'])
  })

  it('o pushHistory do packing list continua com a mesma assinatura e copia as linhas', () => {
    const lines = [{ id: 'l1', po: 'PO-SYN-1', netKg: 10 }]
    const stacked = packingListGrid.pushHistory([], lines)
    expect(stacked).toEqual([[{ id: 'l1', po: 'PO-SYN-1', netKg: 10 }]])
    expect(stacked[0][0]).not.toBe(lines[0])
    let history = []
    for (let index = 0; index < 25; index += 1) history = packingListGrid.pushHistory(history, [{ ...lines[0], netKg: index }])
    expect(history).toHaveLength(20)
  })
})

describe('nextCellTarget', () => {
  // grade 3 linhas x 4 colunas
  const grid = { rowCount: 3, columnCount: 4 }
  const at = (row, column, extra = {}) => ({ ...grid, row, column, ...extra })

  it('Enter e seta para baixo descem; Enter na última linha pede uma linha nova; seta para baixo na última fica', () => {
    expect(nextCellTarget({ key: 'Enter', ...at(0, 2) })).toEqual({ row: 1, column: 2 })
    expect(nextCellTarget({ key: 'ArrowDown', ...at(1, 3, { caret: 'middle' }) })).toEqual({ row: 2, column: 3 })
    expect(nextCellTarget({ key: 'Enter', ...at(2, 1) })).toEqual({ append: true })
    expect(nextCellTarget({ key: 'ArrowDown', ...at(2, 1) })).toBeNull()
  })

  it('seta para cima sobe e na primeira linha não faz nada', () => {
    expect(nextCellTarget({ key: 'ArrowUp', ...at(2, 0) })).toEqual({ row: 1, column: 0 })
    expect(nextCellTarget({ key: 'ArrowUp', ...at(0, 0) })).toBeNull()
  })

  it('Tab e Shift+Tab nunca são da grade (null): a ordem natural do DOM leva o foco, inclusive aos botões da linha', () => {
    expect(nextCellTarget({ key: 'Tab', ...at(0, 0) })).toBeNull()
    expect(nextCellTarget({ key: 'Tab', ...at(0, 3) })).toBeNull()
    expect(nextCellTarget({ key: 'Tab', shiftKey: true, ...at(1, 0) })).toBeNull()
  })

  it('setas laterais só trocam de célula com o texto todo selecionado ou na borda do texto', () => {
    expect(nextCellTarget({ key: 'ArrowLeft', ...at(1, 2, { caret: 'all' }) })).toEqual({ row: 1, column: 1 })
    expect(nextCellTarget({ key: 'ArrowLeft', ...at(1, 2, { caret: 'start' }) })).toEqual({ row: 1, column: 1 })
    expect(nextCellTarget({ key: 'ArrowLeft', ...at(1, 2, { caret: 'end' }) })).toBeNull()
    expect(nextCellTarget({ key: 'ArrowLeft', ...at(1, 2, { caret: 'middle' }) })).toBeNull()
    expect(nextCellTarget({ key: 'ArrowRight', ...at(1, 1, { caret: 'all' }) })).toEqual({ row: 1, column: 2 })
    expect(nextCellTarget({ key: 'ArrowRight', ...at(1, 1, { caret: 'end' }) })).toEqual({ row: 1, column: 2 })
    expect(nextCellTarget({ key: 'ArrowRight', ...at(1, 1, { caret: 'start' }) })).toBeNull()
    expect(nextCellTarget({ key: 'ArrowRight', ...at(1, 1, { caret: 'middle' }) })).toBeNull()
  })

  it('nas bordas laterais da grade as setas não saltam de linha', () => {
    expect(nextCellTarget({ key: 'ArrowLeft', ...at(1, 0, { caret: 'all' }) })).toBeNull()
    expect(nextCellTarget({ key: 'ArrowRight', ...at(1, 3, { caret: 'all' }) })).toBeNull()
  })

  it('tecla desconhecida e posição fora da grade não movem nada', () => {
    expect(nextCellTarget({ key: 'a', ...at(0, 0) })).toBeNull()
    expect(nextCellTarget({ key: 'Enter', ...at(3, 0) })).toBeNull()
    expect(nextCellTarget({ key: 'Enter', ...at(0, 4) })).toBeNull()
    expect(nextCellTarget({ key: 'Enter', row: 0, column: 0, rowCount: 0, columnCount: 4 })).toBeNull()
    expect(nextCellTarget()).toBeNull()
  })

  it('grade de uma célula: Enter pede linha nova e Tab não é da grade', () => {
    const single = { rowCount: 1, columnCount: 1, row: 0, column: 0 }
    expect(nextCellTarget({ key: 'Enter', ...single })).toEqual({ append: true })
    expect(nextCellTarget({ key: 'Tab', ...single })).toBeNull()
    expect(nextCellTarget({ key: 'Tab', shiftKey: true, ...single })).toBeNull()
  })
})
