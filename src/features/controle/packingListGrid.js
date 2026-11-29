// Grade de packing list do Controle (C3): colagem do Excel, totais, Desfazer e conferência com o draft do BL.
// Módulo PURO: sem React, sem Firestore e sem relógio; os ids novos entram por `createId`. Todas as funções
// devolvem listas novas (a entrada nunca é alterada).
import { CONTROL_MAX_PACKING_LIST } from './controlModel'
import { parsePtBrNumber } from './controlTariffs'

// Colunas da grade (rótulos do mock-up v6). `decimals` = casas ao exibir.
export const PACKING_COLUMNS = [
  { key: 'po', name: 'PO', header: 'PO', decimals: null },
  { key: 'netKg', name: 'Peso líquido', header: 'Peso L (kg)', decimals: 0 },
  { key: 'grossKg', name: 'Peso bruto', header: 'Peso B (kg)', decimals: 1 },
  { key: 'pkgs', name: 'PKGS', header: 'PKGS', decimals: 0 },
  { key: 'plt', name: 'PLT', header: 'PLT', decimals: 0 },
  { key: 'cbm', name: 'CBM', header: 'CBM', decimals: 3 },
]

// Conferência com o draft do BL: [chave do total, chave gravada em `draft`, rótulo, casas].
export const DRAFT_CHECK_FIELDS = [
  ['grossKg', 'blGrossKg', 'Peso bruto (kg)', 1],
  ['netKg', 'blNetKg', 'Peso líquido (kg)', 0],
  ['pkgs', 'blPkgs', 'Volumes (PKGS)', 0],
  ['cbm', 'blCbm', 'CBM', 3],
]

export const PACKING_HISTORY_MAX = 20
const MAX_PO_LENGTH = 200

// Texto da área de transferência -> matriz de células. Aceita \r\n e \r, células entre aspas do Excel (com
// "" escapado e quebras de linha dentro), descarta linhas vazias do fim e células vazias no fim de cada linha.
export function parseClipboardTable(text) {
  const source = String(text ?? '').replace(/\r\n?/g, '\n')
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  let cellStart = true

  const endCell = () => {
    row.push(cell)
    cell = ''
    cellStart = true
  }
  const endRow = () => {
    endCell()
    rows.push(row)
    row = []
  }

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          cell += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        cell += char
      }
    } else if (char === '"' && cellStart) {
      quoted = true
      cellStart = false
    } else if (char === '\t') {
      endCell()
    } else if (char === '\n') {
      endRow()
    } else {
      cell += char
      cellStart = false
    }
  }
  if (cell !== '' || row.length > 0) endRow()

  const trimmed = rows.map((cells) => {
    const copy = [...cells]
    while (copy.length > 1 && copy[copy.length - 1].trim() === '') copy.pop()
    return copy
  })
  while (trimmed.length > 0 && trimmed[trimmed.length - 1].every((value) => value.trim() === '')) trimmed.pop()
  return trimmed
}

// Regra do mock-up: a 1ª linha é cabeçalho quando tem mais de 1 célula e nenhuma das células que caem em colunas
// NUMÉRICAS (a partir da coluna de índice 1) é número. Começando em PO, a 1ª célula não conta.
export function isHeaderRow(cells, startColumn) {
  if (!Array.isArray(cells) || cells.length < 2) return false
  return cells.every((cellText, offset) => {
    if (startColumn + offset < 1) return true
    const text = String(cellText ?? '').trim()
    return text === '' || parsePtBrNumber(text) === null
  })
}

export function createEmptyPackingLine(id) {
  return { id, po: '', netKg: null, grossKg: null, pkgs: null, plt: null, cbm: null }
}

// Aplica o texto de UMA célula. Coluna 0 = PO (texto); as demais = número pt-BR ou vazio (inválido -> null).
function applyCell(line, column, text) {
  const key = PACKING_COLUMNS[column].key
  if (key === 'po') return { ...line, po: String(text ?? '').trim().slice(0, MAX_PO_LENGTH) }
  const trimmed = String(text ?? '').trim()
  return { ...line, [key]: trimmed === '' ? null : parsePtBrNumber(trimmed) }
}

export function setPackingCell(lines, row, column, text) {
  if (!lines[row] || !PACKING_COLUMNS[column]) return lines
  const next = [...lines]
  next[row] = applyCell(lines[row], column, text)
  return next
}

// Cola um bloco do Excel a partir da célula (row, column): cria as linhas que faltarem (até `maxLines`), ignora
// o cabeçalho e as colunas além de CBM, e conta as células não reconhecidas.
// -> { lines, report: { rows, columns, startColumnName, startRow, headerSkipped, truncatedRows, ignoredColumns, invalidCells } }
export function pastePackingCells(lines, { row, column, text, createId, maxLines = CONTROL_MAX_PACKING_LIST }) {
  const table = parseClipboardTable(text)
  const report = {
    rows: 0,
    columns: 0,
    startColumnName: PACKING_COLUMNS[column]?.name ?? '',
    startRow: row + 1,
    headerSkipped: false,
    truncatedRows: 0,
    ignoredColumns: 0,
    invalidCells: 0,
  }
  if (table.length === 0 || !PACKING_COLUMNS[column]) return { lines, report }

  let data = table
  if (table.length > 1 || table[0].length > 1) {
    if (isHeaderRow(table[0], column)) {
      report.headerSkipped = true
      data = table.slice(1)
    }
  }
  if (data.length === 0) return { lines, report }

  const width = Math.max(...data.map((cells) => cells.length))
  const available = PACKING_COLUMNS.length - column
  const usedWidth = Math.min(width, available)
  report.columns = usedWidth
  report.ignoredColumns = Math.max(0, width - available)

  const next = [...lines]
  for (let offset = 0; offset < data.length; offset += 1) {
    const target = row + offset
    if (target >= maxLines) {
      report.truncatedRows = data.length - offset
      break
    }
    while (next.length <= target) next.push(createEmptyPackingLine(createId()))
    let line = next[target]
    for (let index = 0; index < usedWidth; index += 1) {
      const cellText = data[offset][index] ?? ''
      const targetColumn = column + index
      if (targetColumn >= 1 && cellText.trim() !== '' && parsePtBrNumber(cellText) === null) report.invalidCells += 1
      line = applyCell(line, targetColumn, cellText)
    }
    next[target] = line
    report.rows += 1
  }
  return { lines: next, report }
}

function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`
}

// Mensagem da colagem (literal do mock-up, com as mensagens extras da C3). '' quando nada foi colado.
export function describePasteReport(report) {
  if (!report || report.rows === 0) return ''
  let message = `Colou ${plural(report.rows, 'linha', 'linhas')} × ${plural(report.columns, 'coluna', 'colunas')} a partir de "${report.startColumnName}", linha ${report.startRow}.`
  if (report.headerSkipped) message += ' O cabeçalho do Excel foi ignorado.'
  if (report.invalidCells > 0) {
    message +=
      report.invalidCells === 1
        ? ' 1 célula não reconhecida ficou vazia.'
        : ` ${report.invalidCells} células não reconhecidas ficaram vazias.`
  }
  if (report.truncatedRows > 0) {
    message +=
      report.truncatedRows === 1
        ? ` 1 linha passou do limite de ${CONTROL_MAX_PACKING_LIST} e foi ignorada.`
        : ` ${report.truncatedRows} linhas passaram do limite de ${CONTROL_MAX_PACKING_LIST} e foram ignoradas.`
  }
  if (report.ignoredColumns > 0) message += ' Colunas além de CBM foram ignoradas.'
  return message
}

export function packingTotals(lines) {
  const sum = (key) => lines.reduce((total, line) => total + (typeof line[key] === 'number' ? line[key] : 0), 0)
  return {
    count: lines.length,
    netKg: sum('netKg'),
    grossKg: sum('grossKg'),
    pkgs: sum('pkgs'),
    plt: sum('plt'),
    cbm: sum('cbm'),
  }
}

// Texto da célula na grade: PO como está; números em pt-BR com as casas da coluna (mais, se o valor pedir até 3).
export function formatPackingCell(value, column) {
  const definition = PACKING_COLUMNS[column]
  if (!definition) return ''
  if (definition.key === 'po') return String(value ?? '')
  if (typeof value !== 'number' || !Number.isFinite(value)) return ''
  return value.toLocaleString('pt-BR', {
    minimumFractionDigits: definition.decimals,
    maximumFractionDigits: Math.max(definition.decimals, 3),
  })
}

function isEmptyLine(line) {
  return String(line.po ?? '').trim() === '' && ['netKg', 'grossKg', 'pkgs', 'plt', 'cbm'].every((key) => line[key] == null)
}

// Descarta as linhas 100% vazias (ao salvar).
export function compactPackingLines(lines) {
  return lines.filter((line) => !isEmptyLine(line))
}

// Diferença (draft - controle) e se confere: |dif| < metade da última casa. null quando o draft está vazio.
export function compareDraftField(blValue, controlValue, decimals) {
  if (typeof blValue !== 'number' || !Number.isFinite(blValue)) return null
  const diff = blValue - (typeof controlValue === 'number' ? controlValue : 0)
  const halfUnits = Math.round(Math.abs(diff) * 10 ** decimals * 1e6) / 1e6
  return { diff, ok: halfUnits < 0.5 }
}

// -> { filled, divergent, confirmed } sobre os 4 campos. `confirmed`: os 4 preenchidos e todos OK.
export function summarizeDraftCheck(totals, draft) {
  let filled = 0
  let divergent = 0
  for (const [totalKey, draftKey, , decimals] of DRAFT_CHECK_FIELDS) {
    const result = compareDraftField(draft?.[draftKey], totals[totalKey], decimals)
    if (result === null) continue
    filled += 1
    if (!result.ok) divergent += 1
  }
  return { filled, divergent, confirmed: filled === DRAFT_CHECK_FIELDS.length && divergent === 0 }
}

// Desfazer: empilha uma cópia do estado (até `max`, descartando o mais antigo).
export function pushHistory(history, lines, max = PACKING_HISTORY_MAX) {
  const next = [...history, lines.map((line) => ({ ...line }))]
  return next.length > max ? next.slice(next.length - max) : next
}
