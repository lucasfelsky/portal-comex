import { PRAZOS_SHEET_HEADERS, dateKeyToExcelSerial, prazosFileName } from './prazosSheet'

// Arquivo .xlsx da planilha PRAZOS (C5.5). OOXML mínimo montado à mão e zipado com `fflate`, carregado sob demanda
// (`import('fflate')`, nada de import estático: o pacote só entra no bundle da exportação). O SheetJS CE não grava negrito nem
// quebra de linha, e os cabeçalhos D1:G1 da planilha real têm "\n" com quebra, negrito e linha 1 com altura 28,8.
//
// Estilos (cellXfs): 0 = padrão | 1 = cabeçalho (negrito, quebra de linha, centro) | 2 = data `dd/mm/yy;@` | 3 = "-" centralizado.
// Células vazias são omitidas. Texto em `inlineStr` com `xml:space="preserve"` (mantém o "\n" dos cabeçalhos).

const SHEET_NAME = 'PRAZOS'
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const COLUMN_WIDTHS = [26.9, 11.4, 11.4, 17.1, 22.7, 22.7, 22.7, 66]
const HEADER_ROW_HEIGHT = 28.8
const LETTERS = 'ABCDEFGH'
const STYLE = { default: 0, header: 1, date: 2, dash: 3 }

// Escapa os 5 caracteres do XML e remove caracteres de controle proibidos (mantém tab, LF e CR).
export function escapeXml(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'

const CONTENT_TYPES = `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`

const ROOT_RELS = `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`

const WORKBOOK = `${XML_HEADER}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${SHEET_NAME}" sheetId="1" r:id="rId1"/></sheets></workbook>`

const WORKBOOK_RELS = `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`

const STYLES = `${XML_HEADER}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yy;@"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="center"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`

const textCell = (ref, value, style = STYLE.default) =>
  `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`
const dateCell = (ref, serial) => `<c r="${ref}" s="${STYLE.date}"><v>${serial}</v></c>`

function dateOrEmpty(ref, dateKey) {
  const serial = dateKeyToExcelSerial(dateKey)
  return serial === null ? '' : dateCell(ref, serial)
}

// Linhas -> XML da planilha. `rows`: saída de buildPrazosSheetRows ({ processRef, etd, eta, cells[4], notes }).
export function buildPrazosSheetXml(rows) {
  const headerCells = PRAZOS_SHEET_HEADERS.map((header, index) => textCell(`${LETTERS[index]}1`, header, STYLE.header)).join('')
  const body = rows
    .map((row, index) => {
      const n = index + 2
      const cells = [
        row.processRef ? textCell(`A${n}`, row.processRef) : '',
        dateOrEmpty(`B${n}`, row.etd),
        dateOrEmpty(`C${n}`, row.eta),
        ...row.cells.map((cell, position) => {
          const ref = `${LETTERS[3 + position]}${n}`
          if (cell === '-') return textCell(ref, '-', STYLE.dash)
          return dateOrEmpty(ref, cell)
        }),
        row.notes ? textCell(`H${n}`, row.notes) : '',
      ]
      return `<row r="${n}">${cells.join('')}</row>`
    })
    .join('')
  const cols = COLUMN_WIDTHS.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('')
  const last = rows.length + 1
  return `${XML_HEADER}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:H${last}"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${cols}</cols><sheetData><row r="1" ht="${HEADER_ROW_HEIGHT}" customHeight="1">${headerCells}</row>${body}</sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`
}

// -> Uint8Array com o .xlsx (aba PRAZOS).
export async function buildPrazosWorkbook(rows) {
  const { strToU8, zipSync } = await import('fflate')
  return zipSync({
    '[Content_Types].xml': strToU8(CONTENT_TYPES),
    '_rels/.rels': strToU8(ROOT_RELS),
    'xl/workbook.xml': strToU8(WORKBOOK),
    'xl/_rels/workbook.xml.rels': strToU8(WORKBOOK_RELS),
    'xl/styles.xml': strToU8(STYLES),
    'xl/worksheets/sheet1.xml': strToU8(buildPrazosSheetXml(rows)),
  })
}

// Gera o arquivo e dispara o download (âncora temporária, como o resto do app). -> nome do arquivo.
export async function downloadPrazosWorkbook(rows, todayKey) {
  const bytes = await buildPrazosWorkbook(rows)
  const fileName = prazosFileName(todayKey)
  const url = URL.createObjectURL(new Blob([bytes], { type: XLSX_MIME }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return fileName
}
