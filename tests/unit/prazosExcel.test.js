// Arquivo .xlsx da planilha PRAZOS (C5.5): OOXML montado à mão com fflate. Ida e volta: linhas sintéticas -> buildPrazosWorkbook ->
// leitura com `xlsx` (só no teste) -> parsePrazosSheet -> as mesmas linhas; o arquivo exportado importado de novo não altera nada.
// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import { strFromU8, unzipSync } from 'fflate'
import { mergeImportedDeadlines, parsePrazosSheet, resolveDeadlineBase } from '../../src/features/controle/controlDeadlines'
import { buildPrazosSheetXml, buildPrazosWorkbook, downloadPrazosWorkbook, escapeXml } from '../../src/features/controle/prazosExcel'
import { PRAZOS_SHEET_HEADERS, buildPrazosSheetRows } from '../../src/features/controle/prazosSheet'
import { makeControl } from './controlSynthetic'

const TODAY = '2026-11-25'
const KEYS = ['blApproval', 'invPck', 'insuranceDocs', 'cargoReport']

const row = (processRef, etd, eta, cells, notes = '') => ({ controlId: processRef, processRef, etd, eta, cells, notes })

async function readBack(rows) {
  const bytes = await buildPrazosWorkbook(rows)
  const workbook = XLSX.read(bytes, { type: 'array', cellDates: false, cellNF: true })
  const sheet = workbook.Sheets[workbook.SheetNames[0]]
  const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true })
  return { bytes, workbook, sheet, matrix, parsed: parsePrazosSheet(matrix, { dateFromSerial: (serial) => XLSX.SSF.parse_date_code(serial) }) }
}

const expectedRows = (rows) =>
  rows.map((item) => ({
    processRef: item.processRef,
    etd: item.etd,
    eta: item.eta,
    due: Object.fromEntries(KEYS.map((key, index) => [key, item.cells[index] === '-' ? 'na' : item.cells[index]])),
    notes: item.notes,
  }))
const plain = (parsed) => parsed.rows.map(({ processRef, etd, eta, due, notes }) => ({ processRef, etd, eta, due, notes: notes ?? '' }))

const sample = () => [
  row('TESTE FCL 001-26', '2026-01-01', '2026-12-31', ['2026-01-01', '2026-12-31', '-', ''], 'Obs com & < > " \' á ç ã é'),
  row('ALFA SEA 901-26', '2026-12-31', '', ['', '', '', ''], ''),
  row('GAMA 903-26', '2026-02-28', '2026-03-31', ['-', '-', '-', '-'], 'Duas\nlinhas'),
]

describe('ida e volta (gerar -> xlsx -> parsePrazosSheet)', () => {
  it('0 linhas: só o cabeçalho', async () => {
    const { parsed, matrix } = await readBack([])
    expect(parsed.rows).toEqual([])
    expect(matrix).toHaveLength(1)
  })

  it('1 linha: processo, ETD, ETA, os 4 valores (data, "-" ou vazio) e a observação voltam iguais', async () => {
    const input = [sample()[0]]
    const { parsed } = await readBack(input)
    expect(plain(parsed)).toEqual(expectedRows(input))
    expect(parsed.warnings).toEqual([])
  })

  it('3 linhas com 01/01, 31/12, "-", vazio, quebra de linha e & < > " \' á ç', async () => {
    const input = sample()
    const { parsed } = await readBack(input)
    expect(plain(parsed)).toEqual(expectedRows(input))
    expect(parsed.rows[2].due).toEqual({ blApproval: 'na', invPck: 'na', insuranceDocs: 'na', cargoReport: 'na' })
    expect(parsed.rows[1].due).toEqual({ blApproval: '', invPck: '', insuranceDocs: '', cargoReport: '' })
  })

  it('30 linhas, uma data diferente em cada célula (erro de 1 dia no serial reprovaria)', async () => {
    const dayOf = (index, shift) => {
      const date = new Date(Date.UTC(2026, 0, 1 + index * 7 + shift))
      return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
    }
    const input = Array.from({ length: 30 }, (_, index) =>
      row(`TESTE ${String(index).padStart(3, '0')}-26`, dayOf(index, 0), dayOf(index, 40), [dayOf(index, -1), dayOf(index, 7), index % 3 === 0 ? '-' : '', dayOf(index, 14)], index % 4 === 0 ? `Obs ${index}` : '')
    )
    const { parsed } = await readBack(input)
    expect(plain(parsed)).toEqual(expectedRows(input))
  })

  it('o arquivo exportado importado de novo não altera nada (mesmas datas de confirmação nos dois sentidos)', async () => {
    const deadlines = { blApproval: { doneAt: '2026-11-20' }, invPck: { notApplicable: true }, notes: 'Aguardando o original' }
    const control = makeControl('a', { processRef: 'TESTE a', deadlines, draft: { containers: 1, etd: '2026-12-01', eta: '2027-01-10' } })
    const exported = buildPrazosSheetRows([control], { todayKey: TODAY, scope: 'andamento' })
    expect(exported).toHaveLength(1)
    const { parsed } = await readBack(exported)
    const base = resolveDeadlineBase(control, { process: { etd: '2026-12-01', eta: '2027-01-10' } })
    const merged = mergeImportedDeadlines(control.deadlines, parsed.rows[0], base, { todayKey: TODAY })
    expect(merged).toMatchObject({ changed: false, doneChanged: 0, naChanged: 0, notesChanged: 0, datesDiffer: false })
  })
})

describe('formato do arquivo', () => {
  it('aba PRAZOS e A1:H1 exatos, com a quebra de linha', async () => {
    const { workbook, sheet } = await readBack(sample())
    expect(workbook.SheetNames).toEqual(['PRAZOS'])
    PRAZOS_SHEET_HEADERS.forEach((header, index) => expect(sheet[`${'ABCDEFGH'[index]}1`].v).toBe(header))
    expect(sheet['D1'].v).toBe('Aprov. BL\nAntes do ETD')
    expect(sheet['!ref']).toBe('A1:H4')
  })

  it('datas são NÚMEROS (serial) com o formato dd/mm/yy;@; "-" e observação são texto', async () => {
    const { sheet } = await readBack(sample())
    expect(sheet['B2']).toMatchObject({ t: 'n', v: 46023, z: 'dd/mm/yy;@' }) // 2026-01-01
    expect(sheet['C2']).toMatchObject({ t: 'n', v: 46387, z: 'dd/mm/yy;@' }) // 2026-12-31
    expect(sheet['D2']).toMatchObject({ t: 'n', v: 46023, z: 'dd/mm/yy;@' })
    expect(sheet['F2']).toMatchObject({ t: 's', v: '-' })
    expect(sheet['E3']).toBeUndefined() // pendente: célula omitida (em branco)
    expect(sheet['H2'].v).toBe('Obs com & < > " \' á ç ã é')
    expect(sheet['A2'].t).toBe('s')
  })

  it('styles.xml: numFmt dd/mm/yy;@, negrito e wrapText; sheet1.xml: linha 1 com altura 28,8 e larguras', async () => {
    const bytes = await buildPrazosWorkbook(sample())
    const files = unzipSync(bytes)
    expect(Object.keys(files)[0]).toBe('[Content_Types].xml') // convenção OPC: [Content_Types].xml primeiro no zip
    expect(Object.keys(files).sort()).toEqual(['[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml'])
    const styles = strFromU8(files['xl/styles.xml'])
    expect(styles).toContain('numFmtId="164" formatCode="dd/mm/yy;@"')
    expect(styles).toContain('<b/>')
    expect(styles).toContain('wrapText="1"')
    const sheet = strFromU8(files['xl/worksheets/sheet1.xml'])
    expect(sheet).toContain('<row r="1" ht="28.8" customHeight="1">')
    for (const width of ['26.9', '11.4', '17.1', '22.7', '66']) expect(sheet).toContain(`width="${width}"`)
    expect(sheet.match(/xml:space="preserve"/g).length).toBeGreaterThan(8)
    expect(strFromU8(files['xl/workbook.xml'])).toContain('name="PRAZOS"')
    expect(sheet).not.toContain('<c r="E3"')
  })

  it('o cabeçalho usa o estilo de negrito (s="1") e as datas o estilo de data (s="2")', async () => {
    const sheet = buildPrazosSheetXml(sample())
    expect(sheet).toMatch(/<c r="A1" t="inlineStr" s="1">/)
    expect(sheet).toMatch(/<c r="H1" t="inlineStr" s="1">/)
    expect(sheet).toMatch(/<c r="B2" s="2"><v>46023<\/v><\/c>/)
  })
})

describe('escape XML', () => {
  it('escapa & < > " \' e remove caracteres de controle', () => {
    expect(escapeXml(`a&b<c>d"e'f`)).toBe('a&amp;b&lt;c&gt;d&quot;e&apos;f')
    expect(escapeXml('a\u0000b\u0008c\u000Bd\u001Fe￾f')).toBe('abcdef')
    expect(escapeXml('tab\there\nlinha\r')).toBe('tab\there\nlinha\r')
    expect(escapeXml(null)).toBe('')
  })

  it('um processo com & < " no nome e controle na observação gera XML que o leitor aceita', async () => {
    const input = [row('A&B <TESTE> "1"', '2026-12-01', '2027-01-10', ['', '', '', ''], 'x\u0001y')]
    const { sheet } = await readBack(input)
    expect(sheet['A2'].v).toBe('A&B <TESTE> "1"')
    expect(sheet['H2'].v).toBe('xy')
  })
})

describe('download e pureza do módulo', () => {
  it('downloadPrazosWorkbook cria um Blob .xlsx, clica numa âncora com o nome PRAZOS-AAAA-MM-DD.xlsx e devolve o nome', async () => {
    const created = []
    const originalCreate = URL.createObjectURL
    const originalRevoke = URL.revokeObjectURL
    URL.createObjectURL = vi.fn((blob) => {
      created.push(blob)
      return 'blob:teste'
    })
    URL.revokeObjectURL = vi.fn()
    const clicks = []
    const spy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click() {
      clicks.push({ download: this.download, href: this.href })
    })
    try {
      const name = await downloadPrazosWorkbook(sample(), TODAY)
      expect(name).toBe('PRAZOS-2026-11-25.xlsx')
      expect(clicks).toEqual([{ download: 'PRAZOS-2026-11-25.xlsx', href: 'blob:teste' }])
      expect(created[0].type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      expect(created[0].size).toBeGreaterThan(500)
      expect(document.querySelector('a[download]')).toBeNull() // âncora removida
    } finally {
      spy.mockRestore()
      URL.createObjectURL = originalCreate
      URL.revokeObjectURL = originalRevoke
    }
  })

  it('o módulo não importa fflate de forma estática nem usa toISOString (datas montadas à mão)', () => {
    for (const file of ['prazosExcel.js', 'prazosSheet.js']) {
      const source = readFileSync(resolve(process.cwd(), 'src/features/controle', file), 'utf8').replace(/\/\/[^\n]*/g, '')
      expect(source, file).not.toMatch(/^\s*import[^\n]*from\s+['"]fflate['"]/m)
      expect(source, file).not.toMatch(/toISOString/)
    }
    expect(readFileSync(resolve(process.cwd(), 'src/features/controle/prazosExcel.js'), 'utf8')).toMatch(/await import\('fflate'\)/)
  })
})
