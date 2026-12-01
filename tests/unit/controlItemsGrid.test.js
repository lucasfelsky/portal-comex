// Grade de itens do Controle (contratos puros): digitar, manualFields, colar, linhas, validar e montar o patch.
// 100% sintético (repo público): fornecedores ALFA/BETA/TETA, "Item A", "PO-SYN-1", NCM 29161290, "CON CN 901-26".
import { describe, expect, it } from 'vitest'
import { applyItemValues, cellKeys } from '../../src/features/controle/controlEditing.js'
import {
  ITEM_GRID_COLUMNS,
  ITEM_LINK_WARNING,
  addGridItem,
  buildItemsGridPatch,
  commitGridCell,
  compactGridItems,
  createItemsGrid,
  describeItemsPasteReport,
  findGridCell,
  gridCellText,
  isItemsGridDirty,
  itemLinkWarning,
  itemRowLinkWarning,
  pasteItemsGrid,
  removeGridItem,
  setGridCell,
  toggleGridExcluded,
  validateItemsGrid,
} from '../../src/features/controle/controlItemsGrid.js'
import { CONTROL_MAX_ITEMS, createEmptyControl, validateControlDraft } from '../../src/features/controle/controlModel.js'

let counter = 0
const createId = () => `n${(counter += 1)}`

const chegadas = (overrides = {}) => ({
  id: 'c-1',
  order: 0,
  source: 'chegadas',
  processItemId: 'pi-1',
  orderNumber: 'PED-1',
  supplier: 'ALFA',
  po: 'PO-SYN-1',
  sqCode: 'SQ-A',
  description: 'Item A',
  qtyKg: 1000,
  ...overrides,
})

const linkedControl = (items) => ({
  processId: 'proc-syn',
  status: 'andamento',
  kind: 'FCL',
  items,
  draft: { etd: '2026-01-10' },
  operationalCosts: [],
  tariffs: {},
})

const previsionControl = (items) => ({
  processId: null,
  processRef: 'CON CN 901-26',
  status: 'previsao',
  kind: 'CONSOLIDADO',
  items,
})

const dbcorp = (overrides = {}) => ({
  id: 'd-1',
  order: 0,
  source: 'dbcorp',
  orderNumber: 'PED-9',
  supplier: 'BETA',
  po: 'PO-SYN-9',
  description: 'Item D',
  qtyKg: 500,
  ...overrides,
})

const gridOf = (items, control = linkedControl(items)) => createItemsGrid(control)
const manualRows = (count) => Array.from({ length: count }, (_, index) => ({ id: `m-${index}`, order: index, source: 'manual', po: `PO-${index}`, description: `Item ${index}`, qtyKg: 10 }))

describe('colunas', () => {
  it('8 colunas na ordem da tabela, com os limites do modelo', () => {
    expect(ITEM_GRID_COLUMNS.map((column) => column.key)).toEqual(['po', 'sqCode', 'description', 'ncm', 'ipiPct', 'iiPct', 'qtyKg', 'priceUsd'])
    expect(ITEM_GRID_COLUMNS.map((column) => column.name)).toEqual(['PO', 'SQ', 'Descrição', 'NCM', 'IPI', 'II', 'Qtd kg', 'Preço US$'])
    expect(ITEM_GRID_COLUMNS.filter((column) => column.origin).map((column) => column.key)).toEqual(['po', 'sqCode', 'description', 'qtyKg'])
  })

  it('o maxLength de cada coluna de texto é o limite que validateControlDraft aceita (e 1 a mais é recusado)', () => {
    for (const column of ITEM_GRID_COLUMNS.filter((entry) => entry.kind === 'text')) {
      const build = (length) => ({ ...createEmptyControl({ processId: 'proc-syn', processRef: 'CON CN 901-26' }), items: [{ id: 'c-1', order: 0, [column.key]: 'x'.repeat(length) }] })
      expect(validateControlDraft(build(column.maxLength)).valid, column.key).toBe(true)
      expect(validateControlDraft(build(column.maxLength + 1)).valid, column.key).toBe(false)
    }
  })
})

describe('createItemsGrid e gridCellText', () => {
  it('copia os itens em profundidade e guarda os originais', () => {
    const source = linkedControl([chegadas({ priceUsd: 2.5, priceSource: 'fup', manualFields: ['po'] })])
    const grid = createItemsGrid(source)
    expect(grid.items).toEqual(source.items)
    expect(grid.items[0]).not.toBe(source.items[0])
    expect(grid.texts).toEqual({})
    expect(grid.originals['c-1']).toEqual({ po: 'PO-SYN-1', sqCode: 'SQ-A', description: 'Item A', qtyKg: 1000, priceUsd: 2.5, priceSource: 'fup', manualFields: ['po'] })
    grid.items[0].manualFields.push('qtyKg')
    expect(source.items[0].manualFields).toEqual(['po'])
    expect(grid.originals['c-1'].manualFields).toEqual(['po'])
  })

  it('controle sem itens vira grade vazia', () => {
    expect(createItemsGrid(null)).toEqual({ items: [], texts: {}, originals: {} })
  })

  it('mostra texto livre como está e números em pt-BR; o texto digitado vence enquanto existir', () => {
    const grid = gridOf([chegadas({ ncm: '29161290', iiPct: 12, ipiPct: 5, priceUsd: 2.5 })])
    expect(['po', 'sqCode', 'description', 'ncm', 'ipiPct', 'iiPct', 'qtyKg', 'priceUsd'].map((key) => gridCellText(grid, 0, key))).toEqual([
      'PO-SYN-1',
      'SQ-A',
      'Item A',
      '29161290',
      '5,00',
      '12,00',
      '1.000',
      '2,50',
    ])
    expect(gridCellText(setGridCell(grid, 0, 'qtyKg', '1.5'), 0, 'qtyKg')).toBe('1.5')
    expect(gridCellText(grid, 9, 'po')).toBe('')
    expect(gridCellText(grid, 0, 'inexistente')).toBe('')
  })
})

describe('setGridCell: item de Chegadas e manualFields', () => {
  it('aceita PO, SQ, descrição e kg de item de Chegadas e marca cada um em manualFields (na ordem do modelo)', () => {
    let grid = gridOf([chegadas()])
    grid = setGridCell(grid, 0, 'qtyKg', '1.500,5')
    grid = setGridCell(grid, 0, 'po', 'PO-SYN-2')
    grid = setGridCell(grid, 0, 'description', 'Item A bis')
    grid = setGridCell(grid, 0, 'sqCode', 'SQ-B')
    expect(grid.items[0]).toMatchObject({ po: 'PO-SYN-2', sqCode: 'SQ-B', description: 'Item A bis', qtyKg: 1500.5 })
    expect(grid.items[0].manualFields).toEqual(['po', 'sqCode', 'description', 'qtyKg'])
  })

  it('voltar ao valor salvo desmarca o campo e a chave sai quando a lista fica vazia (nunca [])', () => {
    let grid = gridOf([chegadas()])
    grid = setGridCell(grid, 0, 'qtyKg', '900')
    expect(grid.items[0].manualFields).toEqual(['qtyKg'])
    grid = setGridCell(grid, 0, 'qtyKg', '1000')
    expect(grid.items[0].qtyKg).toBe(1000)
    expect('manualFields' in grid.items[0]).toBe(false)
  })

  it('campo que já estava marcado no controle salvo continua marcado ao voltar ao valor salvo', () => {
    let grid = gridOf([chegadas({ qtyKg: 900, manualFields: ['qtyKg'] })])
    grid = setGridCell(grid, 0, 'qtyKg', '800')
    grid = setGridCell(grid, 0, 'qtyKg', '900')
    expect(grid.items[0].manualFields).toEqual(['qtyKg'])
  })

  it('preço, NCM, II e IPI não entram em manualFields', () => {
    let grid = gridOf([chegadas()])
    for (const [key, text] of [['priceUsd', '2,5'], ['ncm', '2916.12.90'], ['iiPct', '12'], ['ipiPct', '5']]) grid = setGridCell(grid, 0, key, text)
    expect('manualFields' in grid.items[0]).toBe(false)
  })

  it('preserva id, processItemId, source, orderNumber, supplier e order', () => {
    let grid = gridOf([chegadas()])
    for (const [key, text] of [['po', 'PO-SYN-2'], ['description', 'Outro'], ['qtyKg', '10'], ['priceUsd', '3']]) grid = setGridCell(grid, 0, key, text)
    expect(grid.items[0]).toMatchObject({ id: 'c-1', processItemId: 'pi-1', source: 'chegadas', orderNumber: 'PED-1', supplier: 'ALFA', order: 0 })
  })

  it('item dbcorp também marca manualFields; item manual nunca', () => {
    let grid = gridOf([dbcorp(), { id: 'm-1', order: 1, source: 'manual', po: '', description: 'X', qtyKg: 1 }])
    grid = setGridCell(grid, 0, 'po', 'PO-SYN-10')
    grid = setGridCell(grid, 1, 'po', 'PO-SYN-11')
    expect(grid.items[0].manualFields).toEqual(['po'])
    expect('manualFields' in grid.items[1]).toBe(false)
    expect(grid.items[1].po).toBe('PO-SYN-11')
  })

  it('não altera a grade de entrada', () => {
    const grid = gridOf([chegadas()])
    const snapshot = JSON.stringify(grid)
    setGridCell(grid, 0, 'qtyKg', '5')
    expect(JSON.stringify(grid)).toBe(snapshot)
  })

  it('linha ou coluna inexistente devolve a mesma grade', () => {
    const grid = gridOf([chegadas()])
    expect(setGridCell(grid, 4, 'po', 'x')).toBe(grid)
    expect(setGridCell(grid, 0, 'orderNumber', 'x')).toBe(grid)
  })
})

describe('setGridCell: números, NCM e texto', () => {
  it('"abc" no preço NÃO vira 0: o valor fica, o texto pendente fica e a célula acusa erro', () => {
    let grid = gridOf([chegadas({ priceUsd: 2 })])
    grid = setGridCell(grid, 0, 'priceUsd', 'abc')
    expect(grid.items[0].priceUsd).toBe(2)
    expect(grid.texts[cellKeys.item('c-1', 'priceUsd')]).toBe('abc')
    expect(gridCellText(grid, 0, 'priceUsd')).toBe('abc')
    expect(validateItemsGrid(grid)).toEqual({ valid: false, errors: [{ cellKey: cellKeys.item('c-1', 'priceUsd'), message: 'Informe um número maior ou igual a zero.' }] })
    expect(isItemsGridDirty(linkedControl([chegadas({ priceUsd: 2 })]), grid)).toBe(true)
  })

  it('valores de referência: 1.500 -> 1500, 1.500,5 -> 1500.5, 12% -> 12, 120 inválido, NCM com pontos, NCM curto inválido', () => {
    let grid = gridOf([chegadas()])
    grid = setGridCell(grid, 0, 'qtyKg', '1.500')
    expect(grid.items[0].qtyKg).toBe(1500)
    grid = setGridCell(grid, 0, 'qtyKg', '1.500,5')
    expect(grid.items[0].qtyKg).toBe(1500.5)
    grid = setGridCell(grid, 0, 'iiPct', '12%')
    expect(grid.items[0].iiPct).toBe(12)
    grid = setGridCell(grid, 0, 'iiPct', '120')
    expect(grid.items[0].iiPct).toBe(12)
    expect(validateItemsGrid(grid).errors).toEqual([{ cellKey: cellKeys.item('c-1', 'iiPct'), message: 'Use um percentual de 0 a 100.' }])
    grid = setGridCell(grid, 0, 'ncm', '2916.12.90')
    expect(grid.items[0].ncm).toBe('29161290')
    grid = setGridCell(grid, 0, 'ncm', '2916')
    expect(grid.items[0].ncm).toBe('29161290')
    expect(validateItemsGrid(grid).errors.map((error) => error.message)).toEqual(['NCM deve ter 8 dígitos.', 'Use um percentual de 0 a 100.'])
  })

  it('kg vazio ou zero não é aceito e o kg anterior fica', () => {
    let grid = gridOf([chegadas()])
    grid = setGridCell(grid, 0, 'qtyKg', '')
    expect(grid.items[0].qtyKg).toBe(1000)
    expect(validateItemsGrid(grid).errors).toEqual([{ cellKey: cellKeys.item('c-1', 'qtyKg'), message: 'Informe uma quantidade maior que zero.' }])
    grid = setGridCell(grid, 0, 'qtyKg', '0')
    expect(grid.items[0].qtyKg).toBe(1000)
  })

  it('texto de 70 caracteres na PO é cortado em 60; descrição corta em 300', () => {
    let grid = gridOf([chegadas()])
    grid = setGridCell(grid, 0, 'po', 'P'.repeat(70))
    expect(grid.items[0].po).toBe('P'.repeat(60))
    grid = setGridCell(grid, 0, 'description', 'D'.repeat(310))
    expect(grid.items[0].description).toHaveLength(300)
    expect(validateItemsGrid(grid).valid).toBe(true)
  })

  it('texto livre grava aparado, mas o espaço digitado no fim fica na célula até o commit', () => {
    let grid = gridOf([chegadas()])
    grid = setGridCell(grid, 0, 'description', 'Item A ')
    expect(grid.items[0].description).toBe('Item A')
    expect(gridCellText(grid, 0, 'description')).toBe('Item A ')
    grid = commitGridCell(grid, cellKeys.item('c-1', 'description'))
    expect(gridCellText(grid, 0, 'description')).toBe('Item A')
    expect(validateItemsGrid(grid).valid).toBe(true)
  })

  it('preço digitado vira priceSource "manual"; voltar ao original restaura a origem; apagar remove a origem', () => {
    const control = linkedControl([chegadas({ priceUsd: 2, priceSource: 'fup' })])
    let grid = createItemsGrid(control)
    grid = setGridCell(grid, 0, 'priceUsd', 'US$ 2,50')
    expect(grid.items[0]).toMatchObject({ priceUsd: 2.5, priceSource: 'manual' })
    grid = setGridCell(grid, 0, 'priceUsd', '2')
    expect(grid.items[0]).toMatchObject({ priceUsd: 2, priceSource: 'fup' })
    expect(isItemsGridDirty(control, grid)).toBe(false)
    grid = setGridCell(grid, 0, 'priceUsd', '')
    expect('priceUsd' in grid.items[0]).toBe(false)
    expect('priceSource' in grid.items[0]).toBe(false)
  })

  it('item sem preço: digitar e apagar volta ao estado original, sem origem', () => {
    const control = linkedControl([chegadas()])
    let grid = createItemsGrid(control)
    grid = setGridCell(grid, 0, 'priceUsd', '3')
    expect(grid.items[0].priceSource).toBe('manual')
    grid = setGridCell(grid, 0, 'priceUsd', '')
    expect(isItemsGridDirty(control, grid)).toBe(false)
  })

  it('commitGridCell tira o texto válido, mantém o inválido e ignora célula sem texto', () => {
    let grid = gridOf([chegadas()])
    grid = setGridCell(grid, 0, 'qtyKg', '1.500')
    grid = setGridCell(grid, 0, 'priceUsd', 'abc')
    const quantity = cellKeys.item('c-1', 'qtyKg')
    const price = cellKeys.item('c-1', 'priceUsd')
    const committed = commitGridCell(grid, quantity)
    expect(quantity in committed.texts).toBe(false)
    expect(gridCellText(committed, 0, 'qtyKg')).toBe('1.500')
    expect(commitGridCell(committed, price)).toBe(committed)
    expect(commitGridCell(committed, cellKeys.item('c-1', 'ncm'))).toBe(committed)
  })

  it('o formato de applyItemValues (FUP) funciona na grade e guarda os originais', () => {
    const control = linkedControl([chegadas()])
    const grid = createItemsGrid(control)
    const filled = applyItemValues(grid, [{ itemId: 'c-1', values: { priceUsd: 2.5, priceSource: 'fup', ncm: '29161290' } }])
    expect(filled.items[0]).toMatchObject({ priceUsd: 2.5, priceSource: 'fup', ncm: '29161290' })
    expect(filled.originals).toBe(grid.originals)
    expect(isItemsGridDirty(control, filled)).toBe(true)
  })
})

describe('aviso do vínculo da Previsão (decisão 6)', () => {
  it('PO ou descrição de item dbcorp da Previsão alterada acende o aviso da célula e da linha', () => {
    const control = previsionControl([dbcorp()])
    let grid = createItemsGrid(control)
    expect(itemRowLinkWarning(control, grid, 0)).toBe('')
    grid = setGridCell(grid, 0, 'po', 'PO-SYN-10')
    expect(itemLinkWarning(control, grid, 0, 'po')).toBe(ITEM_LINK_WARNING)
    expect(itemLinkWarning(control, grid, 0, 'description')).toBe('')
    expect(itemRowLinkWarning(control, grid, 0)).toBe(ITEM_LINK_WARNING)
    expect(ITEM_LINK_WARNING).toBe('Esta alteração pode impedir o casamento deste item quando você vincular ao processo.')
    grid = setGridCell(grid, 0, 'po', 'PO-SYN-9')
    expect(itemRowLinkWarning(control, grid, 0)).toBe('')
    grid = setGridCell(grid, 0, 'description', 'Item D bis')
    expect(itemLinkWarning(control, grid, 0, 'description')).toBe(ITEM_LINK_WARNING)
  })

  it('kg, SQ e preço não avisam; controle vinculado e item de Chegadas também não', () => {
    const prevision = previsionControl([dbcorp()])
    let grid = createItemsGrid(prevision)
    grid = setGridCell(grid, 0, 'qtyKg', '400')
    grid = setGridCell(grid, 0, 'sqCode', 'SQ-Z')
    expect(itemRowLinkWarning(prevision, grid, 0)).toBe('')
    const linked = linkedControl([dbcorp()])
    expect(itemRowLinkWarning(linked, setGridCell(createItemsGrid(linked), 0, 'po', 'PO-SYN-10'), 0)).toBe('')
    const arrivals = previsionControl([chegadas()])
    expect(itemRowLinkWarning(arrivals, setGridCell(createItemsGrid(arrivals), 0, 'po', 'PO-SYN-10'), 0)).toBe('')
    expect(itemRowLinkWarning(prevision, grid, 7)).toBe('')
  })
})

describe('pasteItemsGrid', () => {
  const row = (...cells) => cells.join('\t')

  it('bloco 3x8 a partir da linha 2 atualiza o item existente e cria itens manuais além do fim', () => {
    const control = linkedControl([chegadas({ id: 'c-1' }), chegadas({ id: 'c-2', order: 1, processItemId: 'pi-2', po: 'PO-SYN-2' })])
    const text = [
      row('PO-SYN-7', 'SQ-7', 'Item G', '2916.12.90', '5', '12', '700', '2,5'),
      row('PO-SYN-8', 'SQ-8', 'Item H', '29161290', '5', '12', '800', '3'),
      row('PO-SYN-9', 'SQ-9', 'Item I', '29161290', '5', '12', '900', '4'),
    ].join('\r\n')
    const { grid, report } = pasteItemsGrid(createItemsGrid(control), { row: 1, column: 0, text, createId })
    expect(grid.items).toHaveLength(4)
    expect(grid.items[1]).toMatchObject({ id: 'c-2', processItemId: 'pi-2', source: 'chegadas', po: 'PO-SYN-7', qtyKg: 700, priceUsd: 2.5, ncm: '29161290' })
    expect(grid.items[1].manualFields).toEqual(['po', 'sqCode', 'description', 'qtyKg'])
    expect(grid.items[2]).toMatchObject({ source: 'manual', po: 'PO-SYN-8', description: 'Item H', qtyKg: 800, priceUsd: 3, order: 2 })
    expect(grid.items[3]).toMatchObject({ source: 'manual', po: 'PO-SYN-9', qtyKg: 900, order: 3 })
    expect(grid.items[2].id).toMatch(/^m-/)
    expect(grid.items[0]).toEqual(control.items[0])
    expect(grid.texts).toEqual({})
    expect(report).toEqual({
      rows: 3,
      columns: 8,
      startColumnName: 'PO',
      startRow: 2,
      headerSkipped: false,
      createdItems: 2,
      truncatedRows: 0,
      ignoredColumns: 0,
      invalidCells: 0,
      cutTexts: 0,
      sourceEdited: 4,
    })
    expect(validateItemsGrid(grid).valid).toBe(true)
  })

  it('cabeçalho do Excel pelo rótulo da coluna de destino é ignorado', () => {
    const control = linkedControl([chegadas()])
    const text = [row('NCM', 'IPI', 'II'), row('2916.12.90', '5', '12')].join('\n')
    const { grid, report } = pasteItemsGrid(createItemsGrid(control), { row: 0, column: 3, text, createId })
    expect(report).toMatchObject({ headerSkipped: true, rows: 1, columns: 3, startColumnName: 'NCM', createdItems: 0 })
    expect(grid.items[0]).toMatchObject({ ncm: '29161290', ipiPct: 5, iiPct: 12 })
  })

  it('o rótulo é comparado sem acento nem caixa ("DESCRIÇÃO")', () => {
    const control = linkedControl([chegadas()])
    const { grid, report } = pasteItemsGrid(createItemsGrid(control), { row: 0, column: 0, text: row('po', 'SQ', 'DESCRIÇÃO') + '\n' + row('PO-SYN-3', 'SQ-3', 'Item C'), createId })
    expect(report.headerSkipped).toBe(true)
    expect(grid.items[0]).toMatchObject({ po: 'PO-SYN-3', sqCode: 'SQ-3', description: 'Item C' })
  })

  it('cabeçalho sem o rótulo certo, mas com tudo inválido nas colunas numéricas, também é ignorado', () => {
    const control = linkedControl([chegadas()])
    const text = [row('Quantidade', 'Preço'), row('1.500', '2,5')].join('\n')
    const { grid, report } = pasteItemsGrid(createItemsGrid(control), { row: 0, column: 6, text, createId })
    expect(report.headerSkipped).toBe(true)
    expect(report.invalidCells).toBe(0)
    expect(grid.items[0]).toMatchObject({ qtyKg: 1500, priceUsd: 2.5 })
  })

  it('duas linhas de texto (PO e SQ) não são tomadas por cabeçalho', () => {
    const control = linkedControl([chegadas(), chegadas({ id: 'c-2', order: 1 })])
    const { grid, report } = pasteItemsGrid(createItemsGrid(control), { row: 0, column: 0, text: row('PO-A', 'SQ-A') + '\n' + row('PO-B', 'SQ-B'), createId })
    expect(report).toMatchObject({ headerSkipped: false, rows: 2, columns: 2 })
    expect(grid.items.map((item) => item.po)).toEqual(['PO-A', 'PO-B'])
  })

  it('uma única célula nunca é cabeçalho', () => {
    const control = linkedControl([chegadas()])
    const { grid, report } = pasteItemsGrid(createItemsGrid(control), { row: 0, column: 0, text: 'PO', createId })
    expect(report.headerSkipped).toBe(false)
    expect(grid.items[0].po).toBe('PO')
  })

  it('o 501º item é ignorado e contado em truncatedRows', () => {
    const control = linkedControl(manualRows(499))
    const text = ['Item X', 'Item Y', 'Item Z'].join('\n')
    const { grid, report } = pasteItemsGrid(createItemsGrid(control), { row: 498, column: 2, text, createId })
    expect(grid.items).toHaveLength(CONTROL_MAX_ITEMS)
    expect(report).toMatchObject({ rows: 2, createdItems: 1, truncatedRows: 1 })
    expect(grid.items[498].description).toBe('Item X')
    expect(grid.items[499].description).toBe('Item Y')
  })

  it('colunas além de Preço são ignoradas', () => {
    const control = linkedControl([chegadas()])
    const { grid, report } = pasteItemsGrid(createItemsGrid(control), { row: 0, column: 6, text: row('10', '2,5', 'sobra'), createId })
    expect(report).toMatchObject({ columns: 2, ignoredColumns: 1, rows: 1 })
    expect(grid.items[0]).toMatchObject({ qtyKg: 10, priceUsd: 2.5 })
  })

  it('célula inválida fica marcada (texto pendente), conta em invalidCells e bloqueia a validação; o valor anterior fica', () => {
    const control = linkedControl([chegadas({ priceUsd: 2 })])
    const { grid, report } = pasteItemsGrid(createItemsGrid(control), { row: 0, column: 5, text: row('120', '1.500', 'abc'), createId })
    expect(report.invalidCells).toBe(2)
    expect(grid.items[0]).toMatchObject({ qtyKg: 1500, priceUsd: 2 })
    expect(grid.texts).toEqual({ [cellKeys.item('c-1', 'iiPct')]: '120', [cellKeys.item('c-1', 'priceUsd')]: 'abc' })
    expect(validateItemsGrid(grid).valid).toBe(false)
  })

  it('célula vazia no meio do bloco limpa o valor (como no Excel)', () => {
    const control = linkedControl([chegadas({ ncm: '29161290', iiPct: 12, ipiPct: 5, priceUsd: 2 })])
    const { grid, report } = pasteItemsGrid(createItemsGrid(control), { row: 0, column: 2, text: row('Item X', '', '7'), createId })
    expect(report).toMatchObject({ rows: 1, columns: 3, invalidCells: 0 })
    expect(grid.items[0]).toMatchObject({ description: 'Item X', ipiPct: 7, iiPct: 12, priceUsd: 2 })
    expect('ncm' in grid.items[0]).toBe(false)
    expect(grid.items[0].manualFields).toEqual(['description'])
  })

  it('quantidade vazia no meio do bloco é ignorada (a quantidade não se limpa) e não vira erro', () => {
    const control = linkedControl([chegadas({ priceUsd: 1 })])
    const { grid, report } = pasteItemsGrid(createItemsGrid(control), { row: 0, column: 5, text: row('12', '', '2'), createId })
    expect(grid.items[0]).toMatchObject({ iiPct: 12, qtyKg: 1000, priceUsd: 2 })
    expect(report.invalidCells).toBe(0)
    expect(grid.texts).toEqual({})
  })

  it('apagar a descrição de item de origem pela colagem fica bloqueado na validação', () => {
    const control = linkedControl([chegadas()])
    const { grid } = pasteItemsGrid(createItemsGrid(control), { row: 0, column: 1, text: row('SQ-B', '', '29161290'), createId })
    expect(grid.items[0]).toMatchObject({ sqCode: 'SQ-B', description: '', ncm: '29161290' })
    expect(validateItemsGrid(grid).errors).toEqual([{ cellKey: cellKeys.item('c-1', 'description'), message: 'Informe a descrição do item.' }])
  })

  it('texto longo é cortado e contado em cutTexts', () => {
    const control = linkedControl([chegadas()])
    const { grid, report } = pasteItemsGrid(createItemsGrid(control), { row: 0, column: 0, text: 'P'.repeat(70), createId })
    expect(grid.items[0].po).toBe('P'.repeat(60))
    expect(report.cutTexts).toBe(1)
  })

  it('bloco vazio, só células vazias, coluna inexistente ou linha negativa devolvem a mesma grade', () => {
    const grid = gridOf([chegadas()])
    expect(pasteItemsGrid(grid, { row: 0, column: 0, text: '', createId })).toMatchObject({ grid, report: { rows: 0 } })
    expect(pasteItemsGrid(grid, { row: 0, column: 0, text: row('', '', ''), createId }).grid).toBe(grid)
    expect(pasteItemsGrid(grid, { row: 0, column: 9, text: 'A', createId }).grid).toBe(grid)
    expect(pasteItemsGrid(grid, { row: -1, column: 0, text: 'A', createId }).grid).toBe(grid)
  })

  it('não altera a grade de entrada', () => {
    const grid = gridOf([chegadas()])
    const snapshot = JSON.stringify(grid)
    pasteItemsGrid(grid, { row: 0, column: 0, text: row('A', 'B', 'C') + '\n' + row('D', 'E', 'F'), createId })
    expect(JSON.stringify(grid)).toBe(snapshot)
  })
})

describe('describeItemsPasteReport', () => {
  const base = { rows: 2, columns: 3, startColumnName: 'Preço US$', startRow: 3, headerSkipped: false, createdItems: 0, truncatedRows: 0, ignoredColumns: 0, invalidCells: 0, cutTexts: 0, sourceEdited: 0 }

  it('vazio quando nada colou', () => {
    expect(describeItemsPasteReport({ ...base, rows: 0 })).toBe('')
    expect(describeItemsPasteReport(null)).toBe('')
  })

  it('mensagem base com plural e singular', () => {
    expect(describeItemsPasteReport(base)).toBe('Colou 2 linhas × 3 colunas a partir de "Preço US$", linha 3.')
    expect(describeItemsPasteReport({ ...base, rows: 1, columns: 1 })).toBe('Colou 1 linha × 1 coluna a partir de "Preço US$", linha 3.')
  })

  it('avisos no singular, na ordem do checklist', () => {
    expect(
      describeItemsPasteReport({ ...base, headerSkipped: true, createdItems: 1, invalidCells: 1, cutTexts: 1, truncatedRows: 1, ignoredColumns: 1, sourceEdited: 1 })
    ).toBe(
      'Colou 2 linhas × 3 colunas a partir de "Preço US$", linha 3. O cabeçalho do Excel foi ignorado. 1 item novo foi criado. 1 célula não reconhecida ficou marcada em vermelho. 1 texto passou do limite e foi cortado. 1 linha passou do limite de 500 itens e foi ignorada. Colunas além de Preço US$ foram ignoradas. 1 valor de Chegadas ou do DBCorp ficou como digitado.'
    )
  })

  it('avisos no plural', () => {
    expect(describeItemsPasteReport({ ...base, createdItems: 2, invalidCells: 3, cutTexts: 4, truncatedRows: 5, sourceEdited: 6 })).toBe(
      'Colou 2 linhas × 3 colunas a partir de "Preço US$", linha 3. 2 itens novos foram criados. 3 células não reconhecidas ficaram marcadas em vermelho. 4 textos passaram do limite e foram cortados. 5 linhas passaram do limite de 500 itens e foram ignoradas. 6 valores de Chegadas ou do DBCorp ficaram como digitados.'
    )
  })
})

describe('linhas', () => {
  it('addGridItem cria item manual no fim e respeita o teto de 500', () => {
    const grid = addGridItem(gridOf([chegadas()]), createId)
    expect(grid.items).toHaveLength(2)
    expect(grid.items[1]).toMatchObject({ source: 'manual', order: 1, po: '', description: '', qtyKg: null })
    expect(grid.items[1].id).toMatch(/^m-/)
    const full = gridOf(manualRows(CONTROL_MAX_ITEMS))
    expect(addGridItem(full, createId)).toBe(full)
  })

  it('removeGridItem remove item de qualquer origem, reordena e limpa o texto pendente do id', () => {
    let grid = gridOf([chegadas(), chegadas({ id: 'c-2', order: 1 })])
    grid = setGridCell(grid, 0, 'priceUsd', 'abc')
    grid = setGridCell(grid, 1, 'priceUsd', 'xyz')
    const next = removeGridItem(grid, 0)
    expect(next.items.map((item) => [item.id, item.order])).toEqual([['c-2', 0]])
    expect(Object.keys(next.texts)).toEqual([cellKeys.item('c-2', 'priceUsd')])
    expect(removeGridItem(grid, 5)).toBe(grid)
  })

  it('toggleGridExcluded liga e desliga o "sem valor comercial"', () => {
    const grid = gridOf([chegadas()])
    const on = toggleGridExcluded(grid, 0)
    expect(on.items[0].excludedFromCost).toBe(true)
    expect('excludedFromCost' in toggleGridExcluded(on, 0).items[0]).toBe(false)
    expect(toggleGridExcluded(grid, 3)).toBe(grid)
  })

  it('findGridCell acha linha e coluna pela chave', () => {
    const grid = gridOf([chegadas(), chegadas({ id: 'c-2', order: 1 })])
    expect(findGridCell(grid, cellKeys.item('c-2', 'qtyKg'))).toEqual({ row: 1, column: 6 })
    expect(findGridCell(grid, cellKeys.item('zz', 'qtyKg'))).toBeNull()
    expect(findGridCell(grid, 'freight')).toBeNull()
  })
})

describe('compactGridItems', () => {
  it('descarta item manual 100% vazio e reordena; mantém o que tem algum campo ou "s/v"', () => {
    const items = [
      chegadas(),
      { id: 'm-1', order: 1, source: 'manual', po: '', description: '', qtyKg: null },
      { id: 'm-2', order: 2, source: 'manual', po: ' ', description: '', qtyKg: null, excludedFromCost: true },
      { id: 'm-3', order: 3, source: 'manual', po: '', description: 'Item M', qtyKg: null },
    ]
    expect(compactGridItems(items).map((item) => [item.id, item.order])).toEqual([['c-1', 0], ['m-2', 1], ['m-3', 2]])
  })

  it('item vazio de origem nunca é descartado; com texto inválido pendente o manual vazio fica', () => {
    const empty = { id: 'm-1', order: 0, source: 'manual', po: '', description: '', qtyKg: null }
    expect(compactGridItems([{ ...chegadas(), po: '', sqCode: '', description: '', qtyKg: null }])).toHaveLength(1)
    expect(compactGridItems([empty], { [cellKeys.item('m-1', 'qtyKg')]: 'abc' })).toHaveLength(1)
    expect(compactGridItems([empty], { [cellKeys.item('m-1', 'qtyKg')]: '10' })).toHaveLength(0)
  })
})

describe('validateItemsGrid', () => {
  it('grade sem alteração é válida', () => {
    expect(validateItemsGrid(gridOf([chegadas({ ncm: '29161290', iiPct: 12, ipiPct: 5, priceUsd: 2 })]))).toEqual({ valid: true, errors: [] })
  })

  it('linha manual nova e vazia não bloqueia; linha manual incompleta bloqueia descrição e kg', () => {
    let grid = addGridItem(gridOf([chegadas()]), createId)
    expect(validateItemsGrid(grid).valid).toBe(true)
    grid = setGridCell(grid, 1, 'po', 'PO-SYN-5')
    const id = grid.items[1].id
    expect(validateItemsGrid(grid).errors).toEqual([
      { cellKey: cellKeys.item(id, 'description'), message: 'Informe a descrição do item.' },
      { cellKey: cellKeys.item(id, 'qtyKg'), message: 'Informe uma quantidade maior que zero.' },
    ])
  })

  it('apagar a descrição de item de origem bloqueia; item de origem que já vinha sem descrição não', () => {
    const grid = setGridCell(gridOf([chegadas()]), 0, 'description', '')
    expect(validateItemsGrid(grid).errors).toEqual([{ cellKey: cellKeys.item('c-1', 'description'), message: 'Informe a descrição do item.' }])
    expect(validateItemsGrid(gridOf([chegadas({ description: '' })])).valid).toBe(true)
  })

  it('PO, SQ e descrição acima do limite (dado de fora da grade) são acusados', () => {
    const grid = gridOf([chegadas({ po: 'P'.repeat(61), sqCode: 'S'.repeat(61), description: 'D'.repeat(301) })])
    expect(validateItemsGrid(grid).errors).toEqual([
      { cellKey: cellKeys.item('c-1', 'po'), message: 'Use até 60 caracteres.' },
      { cellKey: cellKeys.item('c-1', 'sqCode'), message: 'Use até 60 caracteres.' },
      { cellKey: cellKeys.item('c-1', 'description'), message: 'Use até 300 caracteres.' },
    ])
  })

  it('erros saem na ordem da tabela (linha e coluna), sem repetir a mesma célula', () => {
    let grid = gridOf([chegadas(), chegadas({ id: 'c-2', order: 1 })])
    grid = setGridCell(grid, 1, 'qtyKg', 'abc')
    grid = setGridCell(grid, 1, 'ncm', '12')
    grid = setGridCell(grid, 0, 'priceUsd', 'abc')
    grid = setGridCell(grid, 0, 'iiPct', '200')
    expect(validateItemsGrid(grid).errors.map((error) => error.cellKey)).toEqual([
      cellKeys.item('c-1', 'iiPct'),
      cellKeys.item('c-1', 'priceUsd'),
      cellKeys.item('c-2', 'ncm'),
      cellKeys.item('c-2', 'qtyKg'),
    ])
  })
})

describe('buildItemsGridPatch e isItemsGridDirty', () => {
  it('sem mudança: patch {} e grade limpa', () => {
    const control = linkedControl([chegadas({ ncm: '29161290', priceUsd: 2, priceSource: 'fup' })])
    const grid = createItemsGrid(control)
    expect(buildItemsGridPatch(control, grid)).toEqual({})
    expect(isItemsGridDirty(control, grid)).toBe(false)
  })

  it('com mudança: só { items }, com processItemId e source preservados e manualFields só quando há', () => {
    const control = linkedControl([chegadas({ priceUsd: 2 }), chegadas({ id: 'c-2', order: 1, processItemId: 'pi-2', po: 'PO-SYN-2' })])
    let grid = createItemsGrid(control)
    grid = setGridCell(grid, 0, 'qtyKg', '900')
    const patch = buildItemsGridPatch(control, grid)
    expect(Object.keys(patch)).toEqual(['items'])
    expect(patch.items).toHaveLength(2)
    expect(patch.items[0]).toMatchObject({ id: 'c-1', processItemId: 'pi-1', source: 'chegadas', qtyKg: 900, manualFields: ['qtyKg'], order: 0 })
    expect('manualFields' in patch.items[1]).toBe(false)
    expect(isItemsGridDirty(control, grid)).toBe(true)
  })

  it('nunca grava manualFields vazio nem chave sem valor', () => {
    const control = linkedControl([chegadas()])
    const grid = createItemsGrid(control)
    grid.items[0] = { ...grid.items[0], manualFields: [], qtyKg: 1100, ncm: null, sqCode: '' }
    const patch = buildItemsGridPatch(control, grid)
    expect('manualFields' in patch.items[0]).toBe(false)
    expect('ncm' in patch.items[0]).toBe(false)
    expect('sqCode' in patch.items[0]).toBe(false)
  })

  it('o item manual vazio é descartado e a grade continua limpa; com texto inválido pendente fica suja', () => {
    const control = linkedControl([chegadas()])
    let grid = addGridItem(createItemsGrid(control), createId)
    expect(buildItemsGridPatch(control, grid)).toEqual({})
    expect(isItemsGridDirty(control, grid)).toBe(false)
    grid = setGridCell(grid, 1, 'priceUsd', 'abc')
    expect(isItemsGridDirty(control, grid)).toBe(true)
    expect(Object.keys(buildItemsGridPatch(control, grid))).toEqual(['items'])
  })

  it('item novo com dados entra no patch com source manual e a numeração do fim', () => {
    const control = linkedControl([chegadas()])
    let grid = addGridItem(createItemsGrid(control), createId)
    grid = setGridCell(grid, 1, 'description', 'Item N')
    grid = setGridCell(grid, 1, 'qtyKg', '20')
    const { items } = buildItemsGridPatch(control, grid)
    expect(items[1]).toMatchObject({ source: 'manual', description: 'Item N', qtyKg: 20, order: 1 })
  })

  it('remover item de origem entra no patch', () => {
    const control = linkedControl([chegadas(), chegadas({ id: 'c-2', order: 1 })])
    const grid = removeGridItem(createItemsGrid(control), 0)
    expect(buildItemsGridPatch(control, grid).items.map((item) => item.id)).toEqual(['c-2'])
  })

  it('o patch passa em validateControlDraft como parte do controle (manualFields válido)', () => {
    const control = { ...createEmptyControl({ processId: 'proc-syn', processRef: 'CON CN 901-26' }), items: [chegadas()] }
    const grid = setGridCell(createItemsGrid(control), 0, 'qtyKg', '900')
    expect(validateControlDraft({ ...control, ...buildItemsGridPatch(control, grid) })).toEqual({ valid: true, errors: [] })
  })
})
