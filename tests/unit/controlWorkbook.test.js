// Leitor da planilha de controles (C4.2): abas de controle, extras PRAZOS/LAVAÇÃO e limites. 100% sintético.
import * as XLSX from 'xlsx'
import { describe, expect, it } from 'vitest'
import { readControlWorkbook } from '../../src/features/controle/controlWorkbook.js'
import { parseControlSheet } from '../../src/features/controle/controlSheetParser.js'
import { buildStoredZip } from './fupSynthetic.js'
import { serialOf } from './controlImportSynthetic.js'
import { parseWashSheet } from '../../src/features/controle/controlWashes.js'

// Aba de controle mínima: Q17, um item (linha 2) e a fórmula de Y8 (layout).
function controlSheet({ q17 = 'ALFA SEA 901-26', layout = 'FCL', extra = {} } = {}) {
  const sheet = XLSX.utils.aoa_to_sheet([['PEDIDO']])
  const set = (address, cell) => {
    sheet[address] = cell
  }
  set('Q17', { t: 's', v: q17 })
  set('Y8', { t: 'n', v: 0, f: layout === 'LCL' ? 'AD37' : 'AD30' })
  set('C2', { t: 's', v: 'ALFA SEA 901-26' })
  set('E2', { t: 's', v: 'RESINA OMEGA' })
  set('I2', { t: 'n', v: 1000 })
  set('J2', { t: 'n', v: 2.5 })
  set('U15', { t: 'n', v: serialOf('2030-03-11') })
  set('AD2', { t: 'n', v: 5 })
  set('AC7', { t: 'n', v: 5.5 })
  for (const [address, cell] of Object.entries(extra)) set(address, cell)
  sheet['!ref'] = 'A1:AF60'
  return sheet
}

function makeWorkbook({ sheets, mutate } = {}) {
  const workbook = XLSX.utils.book_new()
  const list = sheets ?? [
    ['TS001-26', controlSheet()],
    ['TS002-26', controlSheet({ q17: 'BETA SEA 902-26', layout: 'LCL' })],
    ['TS003-26', controlSheet({ q17: '' })],
    ['Modelo FCL', controlSheet()],
    ['Modelo LCL', controlSheet()],
    [
      'PRAZOS',
      XLSX.utils.aoa_to_sheet([
        ['PROCESSO', 'ETD'],
        ['ALFA SEA 901-26', serialOf('2023-05-10')],
        ['BETA SEA 902-26', serialOf('2025-01-01')],
        ['', ''],
        ['GAMA SEA 903-26', serialOf('2024-02-02')],
      ]),
    ],
    ['LAVAÇÃO', XLSX.utils.aoa_to_sheet([['DATA DE DEV.', 'UNIDADE', 'PROCESSO'], ['x', 'u1', 'ALFA SEA 901-26'], ['y', 'u2', 'BETA SEA 902-26']])],
  ]
  for (const [name, sheet] of list) XLSX.utils.book_append_sheet(workbook, sheet, name)
  if (mutate) mutate(workbook)
  return XLSX.write(workbook, { type: 'array', bookType: 'xlsx' })
}

describe('readControlWorkbook', () => {
  it('3 abas de controle + Modelo FCL/LCL + PRAZOS (3) + LAVAÇÃO (2): 3 abas de controle e extras 3/2', async () => {
    const result = await readControlWorkbook(makeWorkbook())
    expect(result.sheets.map((sheet) => sheet.sheetName)).toEqual(['TS001-26', 'TS002-26', 'TS003-26'])
    expect(result.extras).toEqual({ prazos: { rows: 3, sinceYear: 2023 }, lavacao: { rows: 2 }, models: 2 })
    expect(result.meta).toMatchObject({ fileName: '', sheetCount: 7, controlCount: 3 })
    expect(result.meta.bytes).toBeGreaterThan(1000)
    expect(Number.isInteger(result.meta.readMs)).toBe(true)
  })

  it('o adaptador de célula devolve { v, f } e undefined onde não há célula', async () => {
    const { sheets } = await readControlWorkbook(makeWorkbook())
    const [first, second] = sheets
    expect(first.cell('Q17')).toEqual({ v: 'ALFA SEA 901-26', f: undefined })
    expect(second.cell('Y8')).toEqual({ v: 0, f: 'AD37' })
    expect(first.cell('ZZ999')).toBeUndefined()
  })

  it('as datas saem do serial sem deslocar o dia (parseControlSheet lê U15 -> ETD)', async () => {
    const { sheets } = await readControlWorkbook(makeWorkbook())
    const parsed = parseControlSheet({ sheetName: sheets[0].sheetName, cell: sheets[0].cell, dateFromSerial: sheets[0].dateFromSerial, tariffDocs: [] })
    expect(parsed.control.draft.etd).toBe('2030-03-11')
    expect(parsed.control.items[0]).toMatchObject({ po: 'ALFA SEA 901-26', qtyKg: 1000, priceUsd: 2.5 })
    expect(sheets[0].dateFromSerial(serialOf('2026-12-31'))).toMatchObject({ y: 2026, m: 12, d: 31 })
    expect(sheets[0].dateFromSerial(serialOf('2026-01-01'))).toMatchObject({ y: 2026, m: 1, d: 1 })
  })

  it('aceita File e Uint8Array e guarda o nome; entrada inválida lança', async () => {
    const buffer = makeWorkbook()
    expect((await readControlWorkbook(new File([buffer], 'controles-sinteticos.xlsx'))).meta.fileName).toBe('controles-sinteticos.xlsx')
    expect((await readControlWorkbook(new Uint8Array(buffer))).sheets).toHaveLength(3)
    await expect(readControlWorkbook({ nome: 'x' })).rejects.toThrow('Arquivo inválido')
  })

  it('sem PRAZOS e sem LAVAÇÃO: extras zerados', async () => {
    const result = await readControlWorkbook(makeWorkbook({ sheets: [['TS001-26', controlSheet()]] }))
    expect(result.extras).toEqual({ prazos: { rows: 0, sinceYear: null }, lavacao: { rows: 0 }, models: 0 })
  })

  it('mais de 10 MB e não-zip', async () => {
    await expect(readControlWorkbook(new Uint8Array(10 * 1024 * 1024 + 1))).rejects.toThrow('O arquivo passa de 10 MB.')
    await expect(readControlWorkbook({ size: 11 * 1024 * 1024, arrayBuffer: async () => new ArrayBuffer(1) })).rejects.toThrow('O arquivo passa de 10 MB.')
    await expect(readControlWorkbook(new TextEncoder().encode('PEDIDO;PO'))).rejects.toThrow('Envie o .xlsx da planilha de controles')
  })

  it('zip bomb declarada: acima de 60 MB, taxa de expansão e estrutura ilegível', async () => {
    await expect(readControlWorkbook(buildStoredZip([{ name: 'a.xml', declaredSize: 61 * 1024 * 1024 }]))).rejects.toThrow(/acima do limite de 60 MB/)
    await expect(readControlWorkbook(buildStoredZip([{ name: 'a.xml', declaredSize: 5 * 1024 * 1024 }]))).rejects.toThrow(/vezes o tamanho do arquivo/)
    const broken = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22])
    await expect(readControlWorkbook(broken)).rejects.toThrow(/estrutura do ZIP está ilegível/)
  })

  it('mais de 400 abas e calendário 1904', async () => {
    const many = Array.from({ length: 401 }, (_, position) => [`A${position}`, XLSX.utils.aoa_to_sheet([['x']])])
    await expect(readControlWorkbook(makeWorkbook({ sheets: many }))).rejects.toThrow('mais de 400 abas')
    const buffer = makeWorkbook({
      mutate: (workbook) => {
        workbook.Workbook = { WBProps: { date1904: true } }
      },
    })
    await expect(readControlWorkbook(buffer)).rejects.toThrow('calendário 1904')
  })
})

describe('readControlWorkbook com { matrices: true } (C5.2)', () => {
  const washSheet = () =>
    XLSX.utils.aoa_to_sheet([
      ['DATA DE DEV.', 'UNIDADE', 'PROCESSO', 'VALOR', 'DATA DE PAG.', 'STATUS', 'OBSERVAÇÃO'],
      [serialOf('2026-01-01'), 'ALFU9000001', 'TESTE FCL 001-26', 1500, serialOf('2026-12-31'), 'PAGO', 'Obs sintética'],
      ['', 'ALFU9000002', 'ALFA SEA 901-26', 'a combinar', '', 'DEVOLUÇÃO PENDENTE', ''],
    ])

  it('sem a opção o retorno não muda (nenhuma chave matrices)', async () => {
    const result = await readControlWorkbook(makeWorkbook())
    expect('matrices' in result).toBe(false)
    expect(result.extras).toEqual({ prazos: { rows: 3, sinceYear: 2023 }, lavacao: { rows: 2 }, models: 2 })
  })

  it('com a opção devolve a matriz das duas abas e as contagens continuam as mesmas', async () => {
    const plain = await readControlWorkbook(makeWorkbook())
    const result = await readControlWorkbook(makeWorkbook(), { matrices: true })
    expect(result.extras).toEqual(plain.extras)
    expect(result.matrices.lavacao).toEqual([
      ['DATA DE DEV.', 'UNIDADE', 'PROCESSO'],
      ['x', 'u1', 'ALFA SEA 901-26'],
      ['y', 'u2', 'BETA SEA 902-26'],
    ])
    expect(result.matrices.prazos).toHaveLength(5)
    expect(result.matrices.prazos[1]).toEqual(['ALFA SEA 901-26', serialOf('2023-05-10')])
    expect(typeof result.matrices.dateFromSerial).toBe('function')
  })

  it('aba ausente vira null', async () => {
    const result = await readControlWorkbook(makeWorkbook({ sheets: [['TS001-26', controlSheet()]] }), { matrices: true })
    expect(result.matrices.lavacao).toBeNull()
    expect(result.matrices.prazos).toBeNull()
  })

  it('a matriz da LAVAÇÃO alimenta parseWashSheet: serial sem deslocar 01/01 e 31/12, valor em texto vira aviso', async () => {
    const { matrices } = await readControlWorkbook(
      makeWorkbook({ sheets: [['TS001-26', controlSheet()], ['LAVAÇÃO', washSheet()]] }),
      { matrices: true }
    )
    const { washes, warnings, stats } = parseWashSheet(matrices.lavacao, { dateFromSerial: matrices.dateFromSerial })
    expect(washes).toHaveLength(2)
    expect(washes[0]).toMatchObject({ unit: 'ALFU9000001', returnedAt: '2026-01-01', paidAt: '2026-12-31', amountBrl: 1500, status: 'pago', notes: 'Obs sintética', origin: 'planilha' })
    expect(washes[1]).toMatchObject({ unit: 'ALFU9000002', status: 'devolucao-pendente' })
    expect('amountBrl' in washes[1]).toBe(false)
    expect(warnings).toEqual([{ code: 'valor_em_texto', rowNumber: 3 }])
    expect(stats).toMatchObject({ rows: 2, parsed: 2, withoutReturnDate: 1, withPayment: 1 })
  })
})
