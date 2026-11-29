// Leitor da PLANILHA de controles (.xlsx) para a importação do Controle (C4.2): File/Blob/ArrayBuffer -> um leitor de
// célula por aba de controle (o que `parseControlSheet` espera) + a contagem das abas PRAZOS e LAVAÇÃO (que só são
// CONTADAS; a C5 grava LAVAÇÃO e, sob `{ matrices: true }`, entrega a MATRIZ das duas abas). É o único módulo fora de `controle/fup/` que carrega o `xlsx`, e só por
// `import('xlsx')` dinâmico (fora do bundle inicial). Limites: 10 MB, assinatura zip, 60 MB descompactado e 20×
// (`inspectZipExpansion` do ERP, antes do `read`), no máximo 400 abas, só .xlsx de verdade e sem calendário 1904.
// O `workbook` não é guardado: só os leitores de célula das abas de controle seguem vivos até a prévia ser montada.
import { inspectZipExpansion } from '../erp/readDbcorpWorkbook.js'
import { isControlSheetName } from './controlSheetParser'

const MAX_BYTES = 10 * 1024 * 1024
const MAX_UNCOMPRESSED_MB = 60
const MAX_EXPANSION_RATIO = 20
const MAX_SHEETS = 400
const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04]
const NOT_XLSX_MESSAGE = 'Envie o .xlsx da planilha de controles (.xls/CSV/HTML não é aceito)'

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
      return new Error(`O .xlsx descompactado teria ${megabytes} MB, acima do limite de ${MAX_UNCOMPRESSED_MB} MB.`)
    case 'taxa_de_expansao':
      return new Error(
        `O .xlsx descompactado teria ${Math.ceil(inspection.uncompressedBytes / byteLength)} vezes o tamanho do arquivo (limite ${MAX_EXPANSION_RATIO}×); o arquivo parece corrompido.`
      )
    case 'zip64':
      return new Error('O .xlsx usa o formato ZIP64 (arquivo grande demais para esta tela).')
    default:
      return new Error('O arquivo não é um .xlsx válido (a estrutura do ZIP está ilegível).')
  }
}

const isPrazos = (name) => name.trim().toLowerCase() === 'prazos'
const isLavacao = (name) => ['lavação', 'lavacao'].includes(name.trim().toLowerCase())
const isModel = (name) => ['modelo fcl', 'modelo lcl'].includes(name.trim().toLowerCase())

function filledCell(value) {
  return value !== undefined && value !== null && String(value).trim() !== ''
}

// Linhas de dados (depois do cabeçalho) com a 1ª coluna preenchida; `sinceYear` = menor ano das colunas B e C (data serial).
function countRows(sheet, utils, parseDate) {
  if (!sheet || !sheet['!ref']) return { rows: 0, sinceYear: null }
  const matrix = utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' })
  let rows = 0
  let sinceYear = null
  for (const row of matrix.slice(1)) {
    if (!filledCell(row[0]) && !filledCell(row[2])) continue
    rows += 1
    // Menor ano entre as datas da linha (ETD e ETA, colunas B e C).
    for (const serial of [row[1], row[2]]) {
      if (typeof serial === 'number' && Number.isFinite(serial)) {
        const date = parseDate(serial)
        if (date && Number.isInteger(date.y) && (sinceYear === null || date.y < sinceYear)) sinceYear = date.y
      }
    }
  }
  return { rows, sinceYear }
}

// -> { sheets: [{ sheetName, cell, dateFromSerial }],
//      extras: { prazos: { rows, sinceYear }, lavacao: { rows }, models: n },
//      meta: { fileName, bytes, sheetCount, controlCount, readMs },
//      matrices?: { prazos: any[][] | null, lavacao: any[][] | null, dateFromSerial } }  (só com `{ matrices: true }`:
// `sheet_to_json` com `header: 1`, `raw: true`; `null` quando a aba não existe). Sem a opção o retorno é o de sempre.
export async function readControlWorkbook(file, { matrices = false } = {}) {
  const startedAt = performance.now()
  const bytes = await toBytes(file)
  if (!ZIP_SIGNATURE.every((byte, position) => bytes[position] === byte)) throw new Error(NOT_XLSX_MESSAGE)
  const inspection = inspectZipExpansion(bytes)
  if (!inspection.ok) throw expansionError(inspection, bytes.byteLength)

  const XLSX = await import('xlsx')
  const workbook = XLSX.read(bytes, { type: 'array', cellFormula: true, cellDates: false })
  if (workbook.Workbook?.WBProps?.date1904) {
    throw new Error('A planilha usa o calendário 1904 (Excel para Mac); salve novamente no formato padrão.')
  }
  const names = workbook.SheetNames ?? []
  if (names.length === 0) throw new Error('A planilha não possui abas.')
  if (names.length > MAX_SHEETS) throw new Error(`A planilha tem mais de ${MAX_SHEETS} abas; envie um recorte menor.`)

  const dateFromSerial = (serial) => XLSX.SSF.parse_date_code(serial)
  const sheets = []
  let prazos = { rows: 0, sinceYear: null }
  let lavacao = { rows: 0 }
  let models = 0
  const wanted = { prazos: null, lavacao: null }
  const toMatrix = (sheet) => (sheet && sheet['!ref'] ? XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' }) : [])
  for (const name of names) {
    const sheet = workbook.Sheets[name]
    if (isModel(name)) models += 1
    if (isPrazos(name)) {
      prazos = countRows(sheet, XLSX.utils, dateFromSerial)
      if (matrices) wanted.prazos = toMatrix(sheet)
    } else if (isLavacao(name)) {
      lavacao = { rows: countRows(sheet, XLSX.utils, dateFromSerial).rows }
      if (matrices) wanted.lavacao = toMatrix(sheet)
    } else if (isControlSheetName(name)) {
      sheets.push({
        sheetName: name,
        cell: (address) => (sheet[address] ? { v: sheet[address].v, f: sheet[address].f } : undefined),
        dateFromSerial,
      })
    }
  }

  return {
    sheets,
    extras: { prazos, lavacao, models },
    meta: {
      fileName: typeof file?.name === 'string' ? file.name : '',
      bytes: bytes.byteLength,
      sheetCount: names.length,
      controlCount: sheets.length,
      readMs: Math.round(performance.now() - startedAt),
    },
    ...(matrices ? { matrices: { ...wanted, dateFromSerial } } : {}),
  }
}
