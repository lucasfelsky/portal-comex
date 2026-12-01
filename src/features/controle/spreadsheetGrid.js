// Núcleo comum das grades de planilha do Controle (packing list do Draft e itens e custos): leitura da colagem do
// Excel, pilha do Desfazer e navegação por teclado. Módulo PURO: sem React, sem Firestore e sem relógio; nenhuma
// função altera a entrada. O que é específico de cada grade (colunas, regras de cabeçalho, validação) fica no módulo
// da própria grade.

export const SPREADSHEET_HISTORY_MAX = 20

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

// Desfazer: empilha `snapshot` (quem chama entrega uma cópia que não será mutada depois) e descarta o mais antigo
// quando passa de `max`. Devolve uma lista nova.
export function pushSnapshot(history, snapshot, max = SPREADSHEET_HISTORY_MAX) {
  const next = [...(Array.isArray(history) ? history : []), snapshot]
  return next.length > max ? next.slice(next.length - max) : next
}

function inRange(value, count) {
  return Number.isInteger(value) && Number.isInteger(count) && value >= 0 && value < count
}

// Para onde o foco vai quando uma tecla é apertada na célula (row, column) de uma grade rowCount x columnCount.
// `caret` diz onde está o cursor dentro do texto: 'all' (texto todo selecionado), 'start', 'end' ou 'middle'.
// -> { row, column } (mover o foco) | { append: true } (Enter na última linha: o chamador cria uma linha) | null
// (não é com a grade: o navegador faz o normal, o cursor anda no texto ou o foco sai da grade com Tab).
export function nextCellTarget({ key, row, column, rowCount, columnCount, caret = 'all' } = {}) {
  if (!inRange(row, rowCount) || !inRange(column, columnCount)) return null

  if (key === 'Enter') {
    return row + 1 < rowCount ? { row: row + 1, column } : { append: true }
  }
  if (key === 'ArrowDown') return row + 1 < rowCount ? { row: row + 1, column } : null
  if (key === 'ArrowUp') return row > 0 ? { row: row - 1, column } : null

  // Tab NUNCA é da grade: a ordem natural do DOM leva o foco por todas as células e também pelos botões da linha (s/v e ×).

  if (key === 'ArrowLeft') {
    if (column > 0 && (caret === 'all' || caret === 'start')) return { row, column: column - 1 }
    return null
  }
  if (key === 'ArrowRight') {
    if (column + 1 < columnCount && (caret === 'all' || caret === 'end')) return { row, column: column + 1 }
    return null
  }
  return null
}
