import { computeControl } from './controlEngine'
import { CONTROL_EXCEL_FILLS, CONTROL_EXCEL_FORMATS, CONTROL_EXCEL_MAX_SHEETS, buildExportSheetName } from './controlExcelLayout'
import { buildControlSheetCells } from './controlExcelSheet'
import { escapeXml } from './prazosExcel'

// Arquivo .xlsx do Controle (C6): OOXML montado à mão e zipado com `fflate` (import dinâmico, como prazosExcel.js). Uma aba por
// controle, no layout do Modelo FCL ou LCL, com a fórmula do modelo + o valor do motor em cada célula calculada. O workbook não tem
// `calcChain` e liga `fullCalcOnLoad`: o Excel recalcula ao abrir (as fórmulas reproduzem o motor, inclusive as correções do Portal).
// `xlsx` (SheetJS) só entra nos testes, para ler o arquivo de volta.

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const BATCH = 20

// ---------- estilos (tabela única por arquivo) ----------

function createStyleRegistry() {
  const numFmts = new Map() // código -> id
  const fills = [] // ARGB únicos (além dos 2 obrigatórios)
  const xfs = [] // XML de cada <xf>
  const index = new Map()
  const norm = (spec = {}) => ({ fmt: spec.fmt ?? 'general', b: spec.b === true, fill: spec.fill ?? null, h: spec.h ?? null, v: spec.v ?? null, wrap: spec.wrap === true })

  function register(spec) {
    const n = norm(spec)
    const key = JSON.stringify(n)
    if (index.has(key)) return index.get(key)
    const code = CONTROL_EXCEL_FORMATS[n.fmt] ?? null
    let numFmtId = 0
    if (code !== null) {
      if (!numFmts.has(code)) numFmts.set(code, 164 + numFmts.size)
      numFmtId = numFmts.get(code)
    }
    let fillId = 0
    if (n.fill) {
      const argb = CONTROL_EXCEL_FILLS[n.fill]
      let at = fills.indexOf(argb)
      if (at < 0) at = fills.push(argb) - 1
      fillId = at + 2
    }
    const alignment =
      n.h || n.v || n.wrap
        ? `<alignment${n.h ? ` horizontal="${n.h}"` : ''}${n.v ? ` vertical="${n.v}"` : ''}${n.wrap ? ' wrapText="1"' : ''}/>`
        : ''
    const attrs = `numFmtId="${numFmtId}" fontId="${n.b ? 1 : 0}" fillId="${fillId}" borderId="0" xfId="0"${numFmtId ? ' applyNumberFormat="1"' : ''}${n.b ? ' applyFont="1"' : ''}${fillId ? ' applyFill="1"' : ''}${alignment ? ' applyAlignment="1"' : ''}`
    xfs.push(alignment ? `<xf ${attrs}>${alignment}</xf>` : `<xf ${attrs}/>`)
    index.set(key, xfs.length - 1)
    return xfs.length - 1
  }
  register({}) // índice 0 = padrão

  function stylesXml() {
    const fmtXml = [...numFmts].map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${escapeXml(code)}"/>`).join('')
    const fillXml = fills.map((argb) => `<fill><patternFill patternType="solid"><fgColor rgb="${argb}"/><bgColor indexed="64"/></patternFill></fill>`).join('')
    return `${XML_HEADER}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${
      numFmts.size ? `<numFmts count="${numFmts.size}">${fmtXml}</numFmts>` : ''
    }<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="${fills.length + 2}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fillXml}</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`
  }

  return { register, stylesXml }
}

// ---------- aba ----------

function colIndex(letters) {
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n
}

function splitRef(ref) {
  const match = /^([A-Z]+)(\d+)$/.exec(ref)
  return { col: colIndex(match[1]), row: Number(match[2]) }
}

function cellXml(ref, cell, styles) {
  const style = styles.register(cell.style)
  const attrs = `r="${ref}"${style ? ` s="${style}"` : ''}`
  const f = cell.f ? `<f>${escapeXml(cell.f)}</f>` : ''
  if (cell.t === 'n') return `<c ${attrs}>${f}<v>${cell.v}</v></c>`
  if (cell.t === 'e') return `<c ${attrs} t="e">${f}<v>${escapeXml(cell.v)}</v></c>`
  if (f) return `<c ${attrs} t="str">${f}<v>${escapeXml(cell.v)}</v></c>`
  if (cell.v === '' || cell.v === null) return `<c ${attrs}/>`
  return `<c ${attrs} t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell.v)}</t></is></c>`
}

// -> XML da planilha. `sheet`: saída de buildControlSheetCells; `styles`: registro de estilos do arquivo.
export function buildWorksheetXml(sheet, styles) {
  const rows = new Map()
  let maxCol = 1
  let maxRow = 1
  for (const [ref, cell] of sheet.cells) {
    const { col, row } = splitRef(ref)
    if (!rows.has(row)) rows.set(row, [])
    rows.get(row).push([col, ref, cell])
    maxCol = Math.max(maxCol, col)
    maxRow = Math.max(maxRow, row)
  }
  const rowXml = [...rows.keys()]
    .sort((a, b) => a - b)
    .map((row) => {
      const height = sheet.rowHeights?.[row]
      const body = rows
        .get(row)
        .sort((a, b) => a[0] - b[0])
        .map(([, ref, cell]) => cellXml(ref, cell, styles))
        .join('')
      return `<row r="${row}"${height ? ` ht="${height}" customHeight="1"` : ''}>${body}</row>`
    })
    .join('')
  const cols = Object.entries(sheet.cols ?? {})
    .sort((a, b) => colIndex(a[0]) - colIndex(b[0]))
    .map(([letters, width]) => `<col min="${colIndex(letters)}" max="${colIndex(letters)}" width="${width}" customWidth="1"/>`)
    .join('')
  const merges = sheet.merges?.length ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((range) => `<mergeCell ref="${range}"/>`).join('')}</mergeCells>` : ''
  const lastLetters = (() => {
    let n = maxCol
    let out = ''
    while (n > 0) {
      out = String.fromCharCode(65 + ((n - 1) % 26)) + out
      n = Math.floor((n - 1) / 26)
    }
    return out
  })()
  return `${XML_HEADER}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${lastLetters}${maxRow}"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/>${
    cols ? `<cols>${cols}</cols>` : ''
  }<sheetData>${rowXml}</sheetData>${merges}<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`
}

// ---------- arquivo ----------

const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

function workbookParts(names) {
  const sheetsXml = names.map((name, i) => `<sheet name="${escapeXml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')
  const relXml =
    names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${NS_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
    `<Relationship Id="rId${names.length + 1}" Type="${NS_REL}/styles" Target="styles.xml"/>`
  const overrides = names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
  return {
    contentTypes: `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${overrides}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    rootRels: `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    workbook: `${XML_HEADER}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${NS_REL}"><sheets>${sheetsXml}</sheets><calcPr calcId="0" fullCalcOnLoad="1"/></workbook>`,
    workbookRels: `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relXml}</Relationships>`,
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

// Gera o .xlsx com UMA aba por controle (a ordem da lista). Cada aba usa computeControl(control, control.tariffs).
// options: { exportedAtKey, exportedAtTime, onProgress(done, total), report: [] (recebe { controlId, name, layout, warnings }) }.
// -> Uint8Array. Mais de 300 controles lança erro (limite do Excel para o uso prático e da tela).
export async function buildControlsWorkbook(controls, options = {}) {
  const list = Array.isArray(controls) ? controls : []
  if (list.length === 0) throw new Error('Nenhum controle para exportar.')
  if (list.length > CONTROL_EXCEL_MAX_SHEETS) throw new Error(`O arquivo aceita até ${CONTROL_EXCEL_MAX_SHEETS} abas; o filtro tem ${list.length}.`)
  const { strToU8, zipSync } = await import('fflate')
  const styles = createStyleRegistry()
  const used = new Set()
  const names = []
  const sheetXmls = []
  for (let i = 0; i < list.length; i += 1) {
    const control = list[i]
    const result = computeControl(control, control.tariffs)
    const sheet = buildControlSheetCells(control, result, { exportedAtKey: options.exportedAtKey, exportedAtTime: options.exportedAtTime })
    const name = buildExportSheetName(control, used)
    used.add(name)
    names.push(name)
    sheetXmls.push(buildWorksheetXml(sheet, styles))
    options.report?.push({ controlId: control.id, name, layout: sheet.layoutKey, warnings: sheet.warnings })
    if ((i + 1) % BATCH === 0 && i + 1 < list.length) {
      options.onProgress?.(i + 1, list.length)
      await tick()
    }
  }
  options.onProgress?.(list.length, list.length)
  const parts = workbookParts(names)
  const files = {
    '[Content_Types].xml': strToU8(parts.contentTypes),
    '_rels/.rels': strToU8(parts.rootRels),
    'xl/workbook.xml': strToU8(parts.workbook),
    'xl/_rels/workbook.xml.rels': strToU8(parts.workbookRels),
    'xl/styles.xml': strToU8(styles.stylesXml()),
  }
  sheetXmls.forEach((xml, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(xml)
  })
  return zipSync(files)
}

// Gera e dispara o download (âncora temporária, como downloadPrazosWorkbook). -> nome do arquivo.
export async function downloadControlsWorkbook(controls, fileName, options = {}) {
  const bytes = await buildControlsWorkbook(controls, options)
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

// Avisos de exportação de cada controle (antes de baixar): limites do parser e custo incompleto. -> [{ controlId, processRef, warnings }]
// (só os controles com algum aviso). Usa o mesmo motor e o mesmo montador de células do arquivo.
export function collectExportWarnings(controls) {
  const out = []
  for (const control of Array.isArray(controls) ? controls : []) {
    const result = computeControl(control, control.tariffs)
    const { warnings } = buildControlSheetCells(control, result, {})
    if (warnings.length > 0) out.push({ controlId: control.id, processRef: control.processRef ?? control.id, warnings })
  }
  return out
}
