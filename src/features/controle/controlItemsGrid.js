// Grade de itens do Controle (aba "Itens e custos" como planilha): contratos PUROS, sem React, sem Firestore e sem
// relógio (os ids novos entram por `createId`). A grade é `{ items, texts, originals }`: `items` = os itens em edição,
// `texts` = o texto digitado ainda pendente por célula (compatível com `applyItemValues`) e `originals` = como cada item
// veio do controle (para a regra de origem do preço e para o `manualFields`). Nenhuma função altera a entrada.
// Reaproveita o parser e o patch de `controlEditing` e a leitura da colagem de `spreadsheetGrid`.
import { CONTROL_ITEM_MANUAL_FIELDS, CONTROL_MAX_ITEMS, isPrevisionControl } from './controlModel'
import {
  buildEditPatch,
  canAddItem,
  cellKeys,
  createManualItem,
  formatEditValue,
  nextPriceSource,
  parseItemField,
  removeItem,
  validateItems,
} from './controlEditing'
import { normalizeComparableText } from '../processes/processStatus'
import { parseClipboardTable } from './spreadsheetGrid'

// Colunas digitáveis, na ordem da tabela. `kind`: 'text' | 'ncm' | 'number'. Os limites de `maxLength` são os de
// `validateItem` (controlModel). `origin` = campo de ORIGEM (Chegadas/DBCorp) que, digitado à mão, vai para `manualFields`.
export const ITEM_GRID_COLUMNS = [
  { key: 'po', name: 'PO', kind: 'text', maxLength: 60, origin: true },
  { key: 'sqCode', name: 'SQ', kind: 'text', maxLength: 60, origin: true },
  { key: 'description', name: 'Descrição', kind: 'text', maxLength: 300, origin: true },
  { key: 'ncm', name: 'NCM', kind: 'ncm', inputMode: 'numeric' },
  { key: 'ipiPct', name: 'IPI', kind: 'number', inputMode: 'decimal' },
  { key: 'iiPct', name: 'II', kind: 'number', inputMode: 'decimal' },
  { key: 'qtyKg', name: 'Qtd kg', kind: 'number', inputMode: 'decimal', origin: true },
  { key: 'priceUsd', name: 'Preço US$', kind: 'number', inputMode: 'decimal' },
]

// Decisão 6 do Lucas: alterar PO/descrição de item do DBCorp na Previsão pode impedir o casamento no vínculo.
export const ITEM_LINK_WARNING = 'Esta alteração pode impedir o casamento deste item quando você vincular ao processo.'
const LINK_SENSITIVE_FIELDS = ['po', 'description']

const COLUMN_BY_KEY = Object.fromEntries(ITEM_GRID_COLUMNS.map((column, index) => [column.key, { ...column, index }]))
const MSG_REQUIRED_DESCRIPTION = 'Informe a descrição do item.'

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function isBlank(value) {
  return value === null || value === undefined || String(value).trim() === ''
}

function isOriginItem(item) {
  return item?.source === 'chegadas' || item?.source === 'dbcorp'
}

function sameFieldValue(columnKey, a, b) {
  if (columnKey === 'qtyKg') return (a ?? null) === (b ?? null)
  return String(a ?? '') === String(b ?? '')
}

// "item:<id>:<campo>" -> { id, field } (o id pode conter ":").
function splitItemCellKey(cellKey) {
  const parts = String(cellKey).split(':')
  if (parts[0] !== 'item' || parts.length < 3) return null
  return { id: parts.slice(1, -1).join(':'), field: parts[parts.length - 1] }
}

// Texto pendente de uma célula da grade -> { error }. Texto livre (PO/SQ/descrição) nunca é inválido.
function parsePendingText(cellKey, text) {
  const cell = splitItemCellKey(cellKey)
  const column = cell ? COLUMN_BY_KEY[cell.field] : null
  if (!column || column.kind === 'text') return { error: null }
  return { error: parseItemField(column.key, text).error }
}

// ---------------------------------------------------------------------------------------------------------------
// Estado

// Cópia profunda dos itens do controle. `originals[id]` guarda PO, SQ, descrição, kg, preço, origem do preço e
// `manualFields` como vieram (o preço sem valor vira `null`, como em `createEditSession`).
export function createItemsGrid(control) {
  const items = clone(control?.items ?? [])
  const originals = {}
  for (const item of items) {
    originals[item.id] = clone({
      po: item.po,
      sqCode: item.sqCode,
      description: item.description,
      qtyKg: item.qtyKg,
      priceUsd: item.priceUsd ?? null,
      priceSource: item.priceSource,
      manualFields: item.manualFields,
    })
  }
  return { items, texts: {}, originals }
}

// Texto que a célula mostra: o digitado (enquanto existir) ou o valor formatado (números em pt-BR).
export function gridCellText(grid, row, columnKey) {
  const item = grid.items[row]
  const column = COLUMN_BY_KEY[columnKey]
  if (!item || !column) return ''
  const cellKey = cellKeys.item(item.id, columnKey)
  if (cellKey in grid.texts) return grid.texts[cellKey]
  if (column.kind === 'text') return String(item[columnKey] ?? '')
  return formatEditValue(columnKey, item[columnKey])
}

// Posição (linha e coluna) de uma chave de célula na grade; null se o item não está nela. Serve para focar a 1ª célula
// com erro ao salvar.
export function findGridCell(grid, cellKey) {
  const cell = splitItemCellKey(cellKey)
  const column = cell ? COLUMN_BY_KEY[cell.field] : null
  if (!column) return null
  const row = grid.items.findIndex((item) => item.id === cell.id)
  return row < 0 ? null : { row, column: column.index }
}

// ---------------------------------------------------------------------------------------------------------------
// Digitar

// `manualFields` do item depois de o campo de origem `columnKey` passar a valer `nextValue`: valor diferente do salvo marca o
// campo; voltar ao valor salvo desmarca, exceto se ele já estava marcado no controle salvo. Só item `chegadas`/`dbcorp`.
// A chave sai quando a lista fica vazia (nunca `[]`). A ordem é a de CONTROL_ITEM_MANUAL_FIELDS.
function markManualField(item, original, columnKey, nextValue) {
  if (!isOriginItem(item) || !COLUMN_BY_KEY[columnKey]?.origin) return item
  const typed = !sameFieldValue(columnKey, nextValue, original?.[columnKey])
  const wasSaved = Array.isArray(original?.manualFields) && original.manualFields.includes(columnKey)
  const fields = new Set(Array.isArray(item.manualFields) ? item.manualFields : [])
  if (typed || wasSaved) fields.add(columnKey)
  else fields.delete(columnKey)
  const ordered = CONTROL_ITEM_MANUAL_FIELDS.filter((field) => fields.has(field))
  const next = { ...item }
  if (ordered.length === 0) delete next.manualFields
  else next.manualFields = ordered
  return next
}

// Aplica o texto de UMA célula. `paste`: o texto válido não fica em `texts` (não há foco) e a quantidade vazia é ignorada
// (a quantidade não se limpa). -> { grid, cut, invalid, skipped }
function applyCellText(grid, row, columnKey, text, { paste = false } = {}) {
  const item = grid.items[row]
  const column = COLUMN_BY_KEY[columnKey]
  if (!item || !column) return { grid, cut: false, invalid: false, skipped: true }
  const cellKey = cellKeys.item(item.id, columnKey)
  const original = grid.originals?.[item.id]
  const texts = { ...grid.texts }
  const raw = String(text ?? '')
  let next = { ...item }
  let cut = false
  let invalid = false

  if (column.kind === 'text') {
    const trimmed = raw.trim()
    cut = trimmed.length > column.maxLength
    const value = trimmed.slice(0, column.maxLength)
    next[columnKey] = value
    // Espaço no começo ou no fim enquanto a célula tem foco ("Item " a caminho de "Item A"): o texto cru fica em `texts`
    // até o commit, para o espaço digitado não sumir.
    if (!paste && !cut && raw !== value) texts[cellKey] = raw
    else delete texts[cellKey]
    next = markManualField(next, original, columnKey, value)
  } else {
    if (paste && columnKey === 'qtyKg' && raw.trim() === '') return { grid, cut: false, invalid: false, skipped: true }
    const { value, error } = parseItemField(columnKey, raw)
    if (error) {
      invalid = true
      texts[cellKey] = raw
    } else {
      if (value === null) delete next[columnKey]
      else next[columnKey] = value
      if (paste) delete texts[cellKey]
      else texts[cellKey] = raw
      if (columnKey === 'priceUsd') {
        const priceSource = nextPriceSource(item, original, value)
        if (priceSource === undefined) delete next.priceSource
        else next.priceSource = priceSource
      }
      next = markManualField(next, original, columnKey, value)
    }
  }

  const items = grid.items.map((entry, position) => (position === row ? next : entry))
  return { grid: { ...grid, items, texts }, cut, invalid, skipped: false }
}

// Digitou na célula (row, columnKey). Texto livre = `trim` + corte no limite; número e NCM = `parseItemField` (inválido NÃO
// altera o valor: o texto fica em `texts` e a célula fica marcada). Campo de origem (PO, SQ, descrição e kg) de item de
// Chegadas/DBCorp atualiza `manualFields`; o preço usa `nextPriceSource`.
export function setGridCell(grid, row, columnKey, text) {
  return applyCellText(grid, row, columnKey, text).grid
}

// Saiu da célula: com texto válido, o texto digitado some (a célula volta ao valor formatado); inválido continua.
export function commitGridCell(grid, cellKey) {
  if (!(cellKey in grid.texts)) return grid
  if (parsePendingText(cellKey, grid.texts[cellKey]).error) return grid
  const texts = { ...grid.texts }
  delete texts[cellKey]
  return { ...grid, texts }
}

// ---------------------------------------------------------------------------------------------------------------
// Colar

// A 1ª linha é cabeçalho quando alguma célula bate com o rótulo da coluna de destino ou quando todas as células não vazias que
// caem em NCM..Preço são inválidas para a coluna (e há pelo menos uma).
function isGridHeaderRow(cells, startColumn) {
  const matchesLabel = cells.some((cell, offset) => {
    const column = ITEM_GRID_COLUMNS[startColumn + offset]
    const label = normalizeComparableText(cell).trim()
    return Boolean(column) && label !== '' && label === normalizeComparableText(column.name).trim()
  })
  if (matchesLabel) return true
  const numeric = cells
    .map((cell, offset) => ({ cell, column: ITEM_GRID_COLUMNS[startColumn + offset] }))
    .filter(({ cell, column }) => column && column.kind !== 'text' && String(cell).trim() !== '')
  return numeric.length > 0 && numeric.every(({ cell, column }) => parseItemField(column.key, cell).error !== null)
}

// Cola um bloco do Excel a partir da célula (row, column): ignora o cabeçalho e as colunas além de Preço, cria itens manuais
// para as linhas que passam do fim (até `maxItems`), limpa a célula quando o texto vem vazio (como no Excel; a quantidade
// vazia é ignorada), marca as células inválidas e conta o que aconteceu.
// -> { grid, report: { rows, columns, startColumnName, startRow, headerSkipped, createdItems, truncatedRows, ignoredColumns,
// invalidCells, cutTexts, sourceEdited } }
export function pasteItemsGrid(grid, { row, column, text, createId, maxItems = CONTROL_MAX_ITEMS }) {
  const table = parseClipboardTable(text)
  const report = {
    rows: 0,
    columns: 0,
    startColumnName: ITEM_GRID_COLUMNS[column]?.name ?? '',
    startRow: Number.isInteger(row) ? row + 1 : 0,
    headerSkipped: false,
    createdItems: 0,
    truncatedRows: 0,
    ignoredColumns: 0,
    invalidCells: 0,
    cutTexts: 0,
    sourceEdited: 0,
  }
  if (table.length === 0 || !ITEM_GRID_COLUMNS[column] || !Number.isInteger(row) || row < 0) return { grid, report }

  let data = table
  if (table.length > 1 && isGridHeaderRow(table[0], column)) {
    report.headerSkipped = true
    data = table.slice(1)
  }
  if (data.length === 0) return { grid, report }

  const width = Math.max(...data.map((cells) => cells.length))
  const available = ITEM_GRID_COLUMNS.length - column
  const usedWidth = Math.min(width, available)
  report.columns = usedWidth
  report.ignoredColumns = Math.max(0, width - available)

  let next = grid
  for (let offset = 0; offset < data.length; offset += 1) {
    const target = row + offset
    if (target >= maxItems) {
      report.truncatedRows = data.length - offset
      break
    }
    while (next.items.length <= target) {
      next = { ...next, items: [...next.items, createManualItem(createId, next.items.length)] }
      report.createdItems += 1
    }
    for (let index = 0; index < usedWidth; index += 1) {
      const columnKey = ITEM_GRID_COLUMNS[column + index].key
      const before = next.items[target].manualFields ?? []
      const result = applyCellText(next, target, columnKey, data[offset][index] ?? '', { paste: true })
      next = result.grid
      if (result.invalid) report.invalidCells += 1
      if (result.cut) report.cutTexts += 1
      const after = next.items[target].manualFields ?? []
      if (after.some((field) => !before.includes(field))) report.sourceEdited += 1
    }
    report.rows += 1
  }
  return { grid: next, report }
}

function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`
}

// Mensagem da colagem (checklist de textos). '' quando nada foi colado.
export function describeItemsPasteReport(report) {
  if (!report || report.rows === 0) return ''
  const last = ITEM_GRID_COLUMNS[ITEM_GRID_COLUMNS.length - 1].name
  let message = `Colou ${plural(report.rows, 'linha', 'linhas')} × ${plural(report.columns, 'coluna', 'colunas')} a partir de "${report.startColumnName}", linha ${report.startRow}.`
  if (report.headerSkipped) message += ' O cabeçalho do Excel foi ignorado.'
  if (report.createdItems > 0) message += report.createdItems === 1 ? ' 1 item novo foi criado.' : ` ${report.createdItems} itens novos foram criados.`
  if (report.invalidCells > 0) {
    message +=
      report.invalidCells === 1
        ? ' 1 célula não reconhecida ficou marcada em vermelho.'
        : ` ${report.invalidCells} células não reconhecidas ficaram marcadas em vermelho.`
  }
  if (report.cutTexts > 0) message += report.cutTexts === 1 ? ' 1 texto passou do limite e foi cortado.' : ` ${report.cutTexts} textos passaram do limite e foram cortados.`
  if (report.truncatedRows > 0) {
    message +=
      report.truncatedRows === 1
        ? ` 1 linha passou do limite de ${CONTROL_MAX_ITEMS} itens e foi ignorada.`
        : ` ${report.truncatedRows} linhas passaram do limite de ${CONTROL_MAX_ITEMS} itens e foram ignoradas.`
  }
  if (report.ignoredColumns > 0) message += ` Colunas além de ${last} foram ignoradas.`
  if (report.sourceEdited > 0) {
    message +=
      report.sourceEdited === 1
        ? ' 1 valor de Chegadas ou do DBCorp ficou como digitado.'
        : ` ${report.sourceEdited} valores de Chegadas ou do DBCorp ficaram como digitados.`
  }
  return message
}

// ---------------------------------------------------------------------------------------------------------------
// Linhas

// Item manual novo no fim (devolve a mesma grade no teto de CONTROL_MAX_ITEMS).
export function addGridItem(grid, createId) {
  if (!canAddItem(grid.items)) return grid
  return { ...grid, items: [...grid.items, createManualItem(createId, grid.items.length)] }
}

// Remove QUALQUER item (reordena e limpa o texto pendente das células dele). Índice inexistente devolve a mesma grade.
export function removeGridItem(grid, index) {
  const removed = grid.items[index]
  const items = removeItem(grid.items, index)
  if (!removed || items === grid.items) return grid
  const prefix = `item:${removed.id}:`
  const texts = Object.fromEntries(Object.entries(grid.texts).filter(([cellKey]) => !cellKey.startsWith(prefix)))
  return { ...grid, items, texts }
}

// "Sem valor comercial" (s/v): liga e desliga `excludedFromCost`.
export function toggleGridExcluded(grid, index) {
  const item = grid.items[index]
  if (!item) return grid
  const next = { ...item }
  if (item.excludedFromCost === true) delete next.excludedFromCost
  else next.excludedFromCost = true
  return { ...grid, items: grid.items.map((entry, position) => (position === index ? next : entry)) }
}

function isEmptyManualItem(item) {
  return (
    item.source === 'manual' &&
    item.excludedFromCost !== true &&
    ITEM_GRID_COLUMNS.every((column) => isBlank(item[column.key]))
  )
}

// Descarta o item `manual` 100% vazio (os 8 campos vazios e sem `excludedFromCost`) e reordena. Com `texts`, o item que
// ainda tem texto INVÁLIDO pendente fica (o erro precisa de uma célula para aparecer).
export function compactGridItems(items, texts = {}) {
  const pendingInvalid = new Set()
  for (const [cellKey, text] of Object.entries(texts ?? {})) {
    if (parsePendingText(cellKey, text).error) pendingInvalid.add(splitItemCellKey(cellKey)?.id)
  }
  return items.filter((item) => !isEmptyManualItem(item) || pendingInvalid.has(item.id)).map((item, order) => ({ ...item, order }))
}

// ---------------------------------------------------------------------------------------------------------------
// Validar e gravar

function hasPendingInvalidText(grid) {
  return Object.entries(grid.texts ?? {}).some(([cellKey, text]) => parsePendingText(cellKey, text).error)
}

// -> { valid, errors: [{ cellKey, message }] }, na ordem da tabela (linha e coluna). `validateItems` + texto pendente inválido +
// descrição apagada de item de origem + limites de texto. O item manual vazio não conta (some ao salvar).
export function validateItemsGrid(grid) {
  const items = compactGridItems(grid.items, grid.texts)
  const ids = new Set(items.map((item) => item.id))
  const found = []

  for (const [cellKey, text] of Object.entries(grid.texts ?? {})) {
    const cell = splitItemCellKey(cellKey)
    if (!cell || !ids.has(cell.id)) continue
    const { error } = parsePendingText(cellKey, text)
    if (error) found.push({ cellKey, message: error })
  }
  for (const error of validateItems(items, grid.texts ?? {})) found.push({ cellKey: error.cellKey ?? null, message: error.message })
  for (const item of items) {
    for (const column of ITEM_GRID_COLUMNS) {
      if (column.kind !== 'text') continue
      const value = String(item[column.key] ?? '')
      const cellKey = cellKeys.item(item.id, column.key)
      if (value.length > column.maxLength && !(column.key === 'description' && item.source === 'manual')) {
        found.push({ cellKey, message: `Use até ${column.maxLength} caracteres.` })
      }
    }
    if (item.source !== 'manual' && isBlank(item.description) && !isBlank(grid.originals?.[item.id]?.description)) {
      found.push({ cellKey: cellKeys.item(item.id, 'description'), message: MSG_REQUIRED_DESCRIPTION })
    }
  }

  const rank = (cellKey) => {
    const cell = cellKey ? splitItemCellKey(cellKey) : null
    const row = cell ? items.findIndex((item) => item.id === cell.id) : -1
    return row < 0 ? Number.MAX_SAFE_INTEGER : row * 100 + (COLUMN_BY_KEY[cell.field]?.index ?? 99)
  }
  const seen = new Set()
  const errors = found
    .map((error, order) => ({ error, order }))
    .sort((a, b) => rank(a.error.cellKey) - rank(b.error.cellKey) || a.order - b.order)
    .map(({ error }) => error)
    .filter((error) => {
      const id = `${error.cellKey}|${error.message}`
      if (seen.has(id)) return false
      seen.add(id)
      return true
    })
  return { valid: errors.length === 0, errors }
}

// Patch para gravar: `{ items }` quando algo mudou, `{}` quando não. Descarta o item manual vazio, numera `order` e omite
// `manualFields` vazio (as demais chaves de CONTROL_EDIT_FIELDS ficam como estão no controle).
export function buildItemsGridPatch(control, grid) {
  const items = compactGridItems(grid.items, grid.texts).map((item) => {
    if (!Array.isArray(item.manualFields) || item.manualFields.length > 0) return item
    const rest = { ...item }
    delete rest.manualFields
    return rest
  })
  const patch = buildEditPatch(control, {
    items,
    draft: control?.draft,
    operationalCosts: control?.operationalCosts,
    insurance: control?.insurance,
    tariffs: control?.tariffs,
  })
  return patch.items ? { items: patch.items } : {}
}

// Sujo = o patch não é vazio OU há texto inválido pendente.
export function isItemsGridDirty(control, grid) {
  return Object.keys(buildItemsGridPatch(control, grid)).length > 0 || hasPendingInvalidText(grid)
}

// ---------------------------------------------------------------------------------------------------------------
// Aviso do vínculo (decisão 6)

// Aviso da célula (row, columnKey): PO ou descrição de item `dbcorp` de uma Previsão marcada como digitada pode impedir o casamento
// do item quando a Previsão for vinculada a um processo. '' quando não há o que avisar.
export function itemLinkWarning(control, grid, row, columnKey) {
  const item = grid.items[row]
  if (!item || !isPrevisionControl(control) || item.source !== 'dbcorp') return ''
  if (!LINK_SENSITIVE_FIELDS.includes(columnKey)) return ''
  return Array.isArray(item.manualFields) && item.manualFields.includes(columnKey) ? ITEM_LINK_WARNING : ''
}

// Aviso da LINHA: o da PO ou o da descrição (o mesmo texto), '' se nenhum vale.
export function itemRowLinkWarning(control, grid, row) {
  return LINK_SENSITIVE_FIELDS.map((columnKey) => itemLinkWarning(control, grid, row, columnKey)).find(Boolean) ?? ''
}
