// Leitor do FUP do DBCorp para o Controle (C4.1): colunas, parse das linhas e leitura do .xlsx. 100% sintético.
import { describe, expect, it } from 'vitest'
import {
  FUP_COLUMNS,
  FUP_IGNORED_FINANCIAL_HEADERS,
  findFupHeaderRow,
  resolveFupColumns,
} from '../../src/features/controle/fup/fupColumns.js'
import { normalizeFupCurrency, parseFupRows } from '../../src/features/controle/fup/parseFupRows.js'
import { readFupWorkbook } from '../../src/features/controle/fup/readFupWorkbook.js'
import { DBCORP_HEADERS, FINANCIAL_SENTINELS, isoToExcelSerial } from '../fixtures/erp/dbcorpSynthetic.js'
import { buildStoredZip, fupMatrix, fupRow, makeFupXlsx } from './fupSynthetic.js'

const parse = (rows, options) => parseFupRows(fupMatrix(rows, options))

describe('colunas do FUP', () => {
  it('lê 13 colunas (4 financeiras) e lista as 4 financeiras que ficam de fora', () => {
    expect(FUP_COLUMNS).toHaveLength(13)
    expect(FUP_COLUMNS.filter((column) => column.kind === 'financial').map((column) => column.header)).toEqual([
      'MOEDA',
      'PREÇO FOB',
      'PREÇO CFR',
      'PTAX (DI)',
    ])
    expect(FUP_IGNORED_FINANCIAL_HEADERS).toEqual(['ADI. FRETE', 'TOTAL', 'PAYMENT TERM', 'VENCIMENTO'])
    expect(FUP_COLUMNS.map((column) => column.header)).not.toEqual(expect.arrayContaining(FUP_IGNORED_FINANCIAL_HEADERS))
  })

  it('só PEDIDO e PO são obrigatórias', () => {
    expect(FUP_COLUMNS.filter((column) => column.required).map((column) => column.key)).toEqual(['pedido', 'po'])
  })

  it('resolve os cabeçalhos com a normalização do ERP (acento, caixa e espaços)', () => {
    const resolved = resolveFupColumns(['  pedido ', 'PO', 'cod. sq', 'Preco FOB', 'moeda', 'ptax (di)', 'ADI. FRETE', 'preço cfr'])
    expect(resolved.missingRequired).toEqual([])
    expect(resolved.index).toMatchObject({ pedido: 0, po: 1, sqCode: 2, priceFob: 3, currency: 4, ptaxDi: 5, priceCfr: 7 })
    expect(Object.keys(resolved.index)).not.toContain('adi')
  })

  it('coluna obrigatória ausente e cabeçalho repetido', () => {
    expect(resolveFupColumns(['PEDIDO', 'NCM']).missingRequired).toEqual(['PO'])
    const repeated = resolveFupColumns(['PEDIDO', 'PO', 'PEDIDO'])
    expect(repeated.duplicated).toEqual(['PEDIDO'])
    expect(repeated.index.pedido).toBe(0)
    expect(resolveFupColumns(null).missingRequired).toEqual(['PEDIDO', 'PO'])
  })

  it('acha o cabeçalho na linha 1 e na linha 3', () => {
    expect(findFupHeaderRow(fupMatrix([fupRow()]))).toEqual({ rowIndex: 0, rowNumber: 1 })
    expect(findFupHeaderRow(fupMatrix([fupRow()], { leadingRows: [[], ['Relatório']] }))).toEqual({ rowIndex: 2, rowNumber: 3 })
    expect(findFupHeaderRow([['x'], ['y']])).toBeNull()
  })
})

describe('parseFupRows', () => {
  it('cabeçalho na linha 1 e na linha 3, com a numeração de linha do Excel', () => {
    const one = parse([fupRow({ itemId: 'A-1' })])
    expect(one.lines[0].rowNumber).toBe(2)
    expect(one.stats.headerRow).toBe(1)
    const three = parse([fupRow({ itemId: 'A-1' })], { leadingRows: [[], ['Relatório sintético']] })
    expect(three.lines[0].rowNumber).toBe(4)
    expect(three.stats.headerRow).toBe(3)
  })

  it('sem cabeçalho ou sem PEDIDO/PO lança erro claro', () => {
    expect(() => parseFupRows([['nada'], ['aqui']])).toThrow('Não achei o cabeçalho do FUP')
    const withoutPo = DBCORP_HEADERS.filter((header) => header !== 'PO')
    expect(() => parseFupRows([withoutPo, withoutPo.map(() => '1')])).toThrow('Faltam colunas obrigatórias no FUP: PO.')
  })

  it('MOEDA: U$, US$, USD, R$, BRL, vazio e outra', () => {
    expect(['U$', 'US$', 'usd', 'R$', 'BRL', '', 'EUR'].map(normalizeFupCurrency)).toEqual(['USD', 'USD', 'USD', 'BRL', 'BRL', '', 'OUTRA'])
    const result = parse([fupRow({ moeda: 'U$' }), fupRow({ moeda: 'R$' }), fupRow({ moeda: 'EUR' }), fupRow({ moeda: '' })])
    expect(result.lines.map((line) => line.currency)).toEqual(['USD', 'BRL', 'OUTRA', ''])
    expect(result.stats.currencies).toEqual({ USD: 1, BRL: 1, OUTRA: 1, '': 1 })
    expect(result.warnings.filter((warning) => warning.code === 'moeda_nao_suportada')).toHaveLength(1)
  })

  it('IPI e II em fração viram percentual: 0,143 -> 14,3 e 0,2 -> 20; 14,3 já em percentual vira aviso e campo vazio', () => {
    const [line] = parse([fupRow({ ipi: 0.143, ii: 0.2 })]).lines
    expect(line.ipiPct).toBe(14.3)
    expect(line.iiPct).toBe(20)
    const warned = parse([fupRow({ ipi: 14.3, ii: 0 })])
    expect(warned.lines[0].ipiPct).toBeNull()
    expect(warned.lines[0].iiPct).toBe(0)
    expect(warned.warnings).toEqual([{ code: 'percentual_acima_de_1', rowNumber: 2 }])
    expect(parse([fupRow({ ipi: '0,05', ii: '' })]).lines[0]).toMatchObject({ ipiPct: 5, iiPct: null })
  })

  it('PREÇO CFR vazio vira null; PTAX (DI) "-" vira null; texto com vírgula é lido; negativo vira aviso', () => {
    const [line] = parse([fupRow({ cfr: '', ptax: '-', fob: '1.234,5' })]).lines
    expect(line.priceCfr).toBeNull()
    expect(line.ptaxDi).toBeNull()
    expect(line.priceFob).toBe(1234.5)
    const negative = parse([fupRow({ fob: -3 })])
    expect(negative.lines[0].priceFob).toBeNull()
    expect(negative.warnings).toEqual([{ code: 'valor_negativo', rowNumber: 2 }])
    expect(parse([fupRow({ fob: 'abc' })]).lines[0].priceFob).toBeNull()
  })

  it('texto "1.234" sem vírgula é milhar pt-BR (1234); "1.234,5", "0.143", "2.5" e "1.2345" seguem como estavam', () => {
    const price = (fob) => parse([fupRow({ fob })]).lines[0].priceFob
    expect(price('1.234')).toBe(1234)
    expect(price('12.345')).toBe(12345)
    expect(price('1.234.567')).toBe(1234567)
    expect(price('1.234,5')).toBe(1234.5)
    expect(price('0.143')).toBe(0.143)
    expect(price('2.5')).toBe(2.5)
    expect(price('1.2345')).toBe(1.2345)
    expect(price(1.234)).toBe(1.234)
    expect(price('-1.234')).toBeNull()
  })

  it('lê os 4 campos financeiros do Controle', () => {
    const [line] = parse([fupRow({ moeda: 'U$', fob: 2.5, cfr: 2.9, ptax: 5.2 })]).lines
    expect(line).toMatchObject({ currency: 'USD', priceFob: 2.5, priceCfr: 2.9, ptaxDi: 5.2 })
  })

  it('DATA PO serial sem deslocar o dia: 01/01 e 31/12', () => {
    const result = parse([fupRow({ poDate: isoToExcelSerial('2026-01-01') }), fupRow({ poDate: isoToExcelSerial('2026-12-31') }), fupRow({ poDate: '' })])
    expect(result.lines.map((line) => line.poDate)).toEqual(['2026-01-01', '2026-12-31', ''])
  })

  it('linha sem PEDIDO é descartada e contada; "009036" vira "9036"; sem PO também é descartada', () => {
    const result = parse([fupRow({ pedido: '' }), fupRow({ pedido: 'sem número' }), fupRow({ pedido: '009036' }), fupRow({ po: '' })])
    expect(result.lines.map((line) => line.pedido)).toEqual(['9036'])
    expect(result.stats).toMatchObject({ rows: 4, withoutPedido: 2, withoutPo: 1 })
  })

  it('linhas totalmente vazias são puladas; NCM só dígitos; campos longos são cortados', () => {
    const matrix = fupMatrix([fupRow({ ncm: '2916.12.90', po: 'P'.repeat(300), name: 'N'.repeat(300) })])
    matrix.push([], ['', ' '])
    const result = parseFupRows(matrix)
    expect(result.stats.rows).toBe(1)
    expect(result.lines[0].ncm).toBe('29161290')
    expect(result.lines[0].po).toHaveLength(200)
    expect(result.lines[0].name).toHaveLength(200)
  })

  it('ADI. FRETE, TOTAL, PAYMENT TERM e VENCIMENTO nunca aparecem na saída (sentinelas)', () => {
    const result = parse([fupRow(), fupRow({ moeda: 'R$' })])
    const text = JSON.stringify(result)
    expect(text).not.toContain(FINANCIAL_SENTINELS.text)
    expect(text).not.toContain(FINANCIAL_SENTINELS.date)
    expect(text).not.toContain(String(FINANCIAL_SENTINELS.number))
  })

  it('não muta a matriz de entrada', () => {
    const matrix = fupMatrix([fupRow(), fupRow({ pedido: '' })])
    const before = structuredClone(matrix)
    parseFupRows(matrix)
    expect(matrix).toEqual(before)
  })
})

describe('readFupWorkbook (xlsx real)', () => {
  const baseMatrix = () => fupMatrix([fupRow({ itemId: 'W-1', fob: 2.5 }), fupRow({ itemId: 'W-2', pedido: 9002, fob: 3 })])

  it('lê o arquivo, devolve as linhas e o meta com o tempo de leitura', async () => {
    const result = await readFupWorkbook(makeFupXlsx(baseMatrix()))
    expect(result.lines.map((line) => [line.pedido, line.priceFob])).toEqual([
      ['9001', 2.5],
      ['9002', 3],
    ])
    expect(result.meta).toMatchObject({ fileName: '', sheetName: 'Sheet', rowCount: 2 })
    expect(Number.isInteger(result.meta.readMs)).toBe(true)
    expect(JSON.stringify(result)).not.toContain(FINANCIAL_SENTINELS.text)
  })

  it('aceita File e Uint8Array e guarda o nome; entrada inválida lança', async () => {
    const buffer = makeFupXlsx(baseMatrix())
    expect((await readFupWorkbook(new File([buffer], 'fup-sintetico.xlsx'))).meta.fileName).toBe('fup-sintetico.xlsx')
    expect((await readFupWorkbook(new Uint8Array(buffer))).lines).toHaveLength(2)
    await expect(readFupWorkbook({ nome: 'x' })).rejects.toThrow('Arquivo inválido')
  })

  it('aba Sheet ausente: usa a 1ª; com Sheet presente, ela vence', async () => {
    expect((await readFupWorkbook(makeFupXlsx(baseMatrix(), { sheetName: 'Dados' }))).meta.sheetName).toBe('Dados')
  })

  it('cabeçalho na linha 3 e !ref inflado', async () => {
    const shifted = fupMatrix([fupRow({ itemId: 'S-1' })], { leadingRows: [[], []] })
    const result = await readFupWorkbook(makeFupXlsx(shifted, { mutate: (sheet) => (sheet['!ref'] = 'A1:AM20000') }))
    expect(result.lines).toHaveLength(1)
    expect(result.lines[0].rowNumber).toBe(4)
  })

  it('mais de 10 MB: erro antes de ler', async () => {
    const big = new Uint8Array(10 * 1024 * 1024 + 1)
    await expect(readFupWorkbook(big)).rejects.toThrow('O arquivo passa de 10 MB.')
    await expect(readFupWorkbook({ size: 11 * 1024 * 1024, arrayBuffer: async () => new ArrayBuffer(1) })).rejects.toThrow('O arquivo passa de 10 MB.')
  })

  it('não é zip (.xls, CSV, HTML): mensagem de .xlsx', async () => {
    await expect(readFupWorkbook(new TextEncoder().encode('PEDIDO;PO\n9001;ALFA'))).rejects.toThrow('Envie o .xlsx exportado do DBCorp')
  })

  it('zip bomb declarada: acima de 60 MB e taxa de expansão', async () => {
    const huge = buildStoredZip([{ name: 'a.xml', declaredSize: 61 * 1024 * 1024 }])
    await expect(readFupWorkbook(huge)).rejects.toThrow(/acima do limite de 60 MB/)
    const ratio = buildStoredZip([{ name: 'a.xml', declaredSize: 5 * 1024 * 1024 }])
    await expect(readFupWorkbook(ratio)).rejects.toThrow(/vezes o tamanho do arquivo/)
    const broken = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22])
    await expect(readFupWorkbook(broken)).rejects.toThrow(/estrutura do ZIP está ilegível/)
  })

  it('mais de maxRows linhas: erro de limite (5.000 por padrão, com separador de milhar)', async () => {
    const rows = Array.from({ length: 12 }, (_, index) => fupRow({ itemId: `L-${index}` }))
    const buffer = makeFupXlsx(fupMatrix(rows))
    await expect(readFupWorkbook(buffer, { maxRows: 10 })).rejects.toThrow('A planilha passa de 10 linhas; exporte um recorte menor.')
    expect((await readFupWorkbook(buffer, { maxRows: 12 })).lines).toHaveLength(12)
    const many = Array.from({ length: 5001 }, (_, index) => fupRow({ itemId: `M-${index}` }))
    await expect(readFupWorkbook(makeFupXlsx(fupMatrix(many)))).rejects.toThrow('A planilha passa de 5.000 linhas; exporte um recorte menor.')
  }, 60000)

  it('conteúdo depois da janela lida vira erro, não truncamento silencioso', async () => {
    const body = (itemId) => fupMatrix([fupRow({ itemId })])[1]
    const head = fupMatrix([fupRow({ itemId: 'T-1' })])
    const blanks = Array.from({ length: 14 }, () => [])
    await expect(readFupWorkbook(makeFupXlsx([...head, ...blanks, body('T-2'), body('T-3')]), { maxRows: 10 })).rejects.toThrow('passa de 10 linhas')
  })

  it('calendário 1904 é recusado', async () => {
    const buffer = makeFupXlsx(baseMatrix(), {
      mutate: (_sheet, workbook) => {
        workbook.Workbook = { WBProps: { date1904: true } }
      },
    })
    await expect(readFupWorkbook(buffer)).rejects.toThrow('calendário 1904')
  })

  it('arquivo sem cabeçalho do DBCorp lança o erro do parse', async () => {
    await expect(readFupWorkbook(makeFupXlsx([['a', 'b'], [1, 2]]))).rejects.toThrow('Não achei o cabeçalho do FUP')
  })
})
