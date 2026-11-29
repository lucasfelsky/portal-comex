// Adaptador do FUP do DBCorp para o Controle (C4.1): File/Blob/ArrayBuffer -> linhas de preço (`parseFupRows`).
// É o ÚNICO módulo de `controle/fup` que carrega o `xlsx`, e só por `import('xlsx')` dinâmico (fora do bundle
// inicial). Mesmos limites do leitor do ERP: 10 MB, assinatura zip, tamanho descompactado declarado (60 MB e 20×),
// 64 colunas, `maxRows`, só .xlsx de verdade e sem calendário 1904. A leitura é completa (sem `sheetRows`) para que
// nenhuma linha além da janela seja descartada em silêncio.
import { inspectZipExpansion } from '../../erp/readDbcorpWorkbook.js'
import { parseFupRows } from './parseFupRows.js'

const MAX_BYTES = 10 * 1024 * 1024
const MAX_UNCOMPRESSED_MB = 60
const MAX_EXPANSION_RATIO = 20
const MAX_COLUMNS = 64
// Linhas além de `maxRows`: cabeçalho deslocado (até a linha 5) + folga de 1.
const EXTRA_ROWS = 6
const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04]
const NOT_XLSX_MESSAGE = 'Envie o .xlsx exportado do DBCorp (.xls/CSV/HTML não é aceito)'

function formatLimit(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '.')
}

async function toBytes(file) {
  const tooBig = () => new Error('O arquivo passa de 10 MB.')
  if (file instanceof Uint8Array) {
    if (file.byteLength > MAX_BYTES) throw tooBig()
    return file
  }
  if (file instanceof ArrayBuffer) {
    if (file.byteLength > MAX_BYTES) throw tooBig()
    return new Uint8Array(file)
  }
  if (file && typeof file.arrayBuffer === 'function') {
    if (typeof file.size === 'number' && file.size > MAX_BYTES) throw tooBig()
    const buffer = await file.arrayBuffer()
    if (buffer.byteLength > MAX_BYTES) throw tooBig()
    return new Uint8Array(buffer)
  }
  throw new Error('Arquivo inválido: esperado File, Blob ou ArrayBuffer.')
}

function expansionError(inspection, byteLength) {
  const megabytes = Math.ceil(inspection.uncompressedBytes / (1024 * 1024))
  switch (inspection.reason) {
    case 'acima_do_limite':
      return new Error(`O .xlsx descompactado teria ${megabytes} MB, acima do limite de ${MAX_UNCOMPRESSED_MB} MB; exporte um recorte menor do DBCorp.`)
    case 'taxa_de_expansao':
      return new Error(
        `O .xlsx descompactado teria ${Math.ceil(inspection.uncompressedBytes / byteLength)} vezes o tamanho do arquivo (limite ${MAX_EXPANSION_RATIO}×); o arquivo parece corrompido. Exporte novamente o .xlsx do DBCorp.`
      )
    case 'zip64':
      return new Error('O .xlsx usa o formato ZIP64 (arquivo grande demais para esta tela); exporte um recorte menor do DBCorp.')
    default:
      return new Error('O arquivo não é um .xlsx válido (a estrutura do ZIP está ilegível); exporte novamente do DBCorp.')
  }
}

// Varre as CÉLULAS, não o `!ref` (a dimensão é opcional, pode estar inflada e pode mentir).
function scanSheetCells(sheet, windowRows, utils) {
  let lastRow = -1
  let lastColumn = -1
  for (const address of Object.keys(sheet)) {
    if (address.charCodeAt(0) === 33) continue // '!ref', '!cols', '!merges'...
    const { r, c } = utils.decode_cell(address)
    if (r > lastRow) lastRow = r
    if (c > lastColumn) lastColumn = c
    if (r >= windowRows && String(sheet[address]?.v ?? '').trim() !== '') {
      return { lastRow, lastColumn, hasContentBeyondWindow: true }
    }
  }
  return { lastRow, lastColumn, hasContentBeyondWindow: false }
}

// -> { lines, warnings, stats, meta: { fileName, sheetName, rowCount, readMs } }
export async function readFupWorkbook(file, { maxRows = 5000 } = {}) {
  const startedAt = performance.now()
  const bytes = await toBytes(file)
  if (!ZIP_SIGNATURE.every((byte, position) => bytes[position] === byte)) throw new Error(NOT_XLSX_MESSAGE)

  // Antes do `import('xlsx')`/`read`: o SheetJS descompacta tudo de uma vez.
  const inspection = inspectZipExpansion(bytes)
  if (!inspection.ok) throw expansionError(inspection, bytes.byteLength)

  const windowRows = maxRows + EXTRA_ROWS
  const { read, utils } = await import('xlsx')
  const workbook = read(bytes, { type: 'array', cellDates: false })

  if (workbook.Workbook?.WBProps?.date1904) {
    throw new Error('A planilha usa o calendário 1904 (Excel para Mac); exporte novamente o .xlsx do DBCorp.')
  }

  const sheetName = workbook.SheetNames.includes('Sheet') ? 'Sheet' : workbook.SheetNames[0]
  if (!sheetName) throw new Error('A planilha não possui abas válidas.')
  const sheet = workbook.Sheets[sheetName]
  const limitError = () => new Error(`A planilha passa de ${formatLimit(maxRows)} linhas; exporte um recorte menor.`)

  const scan = sheet ? scanSheetCells(sheet, windowRows, utils) : { lastRow: -1, lastColumn: -1, hasContentBeyondWindow: false }
  if (scan.hasContentBeyondWindow) throw limitError()

  let matrix = []
  if (scan.lastRow >= 0) {
    // A partir de A1: o índice da matriz + 1 é o número da linha na planilha, como o admin vê no Excel.
    const clipped = {
      s: { r: 0, c: 0 },
      e: { r: Math.min(scan.lastRow, windowRows - 1), c: Math.min(scan.lastColumn, MAX_COLUMNS - 1) },
    }
    sheet['!ref'] = utils.encode_range(clipped)
    matrix = utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '', range: clipped })
  }

  const parsed = parseFupRows(matrix)
  if (parsed.stats.rows > maxRows) throw limitError()

  return {
    lines: parsed.lines,
    warnings: parsed.warnings,
    stats: parsed.stats,
    meta: {
      fileName: typeof file?.name === 'string' ? file.name : '',
      sheetName,
      rowCount: parsed.stats.rows,
      readMs: Math.round(performance.now() - startedAt),
    },
  }
}
