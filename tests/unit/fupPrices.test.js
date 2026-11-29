// Preços do FUP por pedido (C4.1): documentos, diff, índice, casamento e preenchimento do vazio. 100% sintético.
import { describe, expect, it } from 'vitest'
import {
  CONTROL_FUP_DOC_FIELDS,
  CONTROL_FUP_ID_PATTERN,
  CONTROL_FUP_MAX_LINES,
  buildFupDocId,
  buildFupIndex,
  buildFupPriceDocs,
  compareItemWithFup,
  diffFupDocs,
  fillEmptyFromFup,
  fupLinesEqual,
  groupFupByPedido,
  matchFupLine,
  summarizeFup,
} from '../../src/features/controle/fup/fupPrices.js'

const IMPORT = { importId: 'ABCDEFGHIJ0123456789', fileName: 'fup-sintetico.xlsx' }

// Linha do FUP já no formato do parse (com pedido).
const line = (overrides = {}) => ({
  pedido: '9001',
  po: 'ALFA SEA 901-26',
  sqCode: 'SQ-0001',
  name: 'RESINA OMEGA',
  itemId: 'I-1',
  poDate: '',
  ncm: '29161290',
  ipiPct: 5,
  iiPct: 10,
  currency: 'USD',
  priceFob: 2.5,
  priceCfr: null,
  ptaxDi: 5.1,
  rowNumber: 2,
  ...overrides,
})

// Item do controle.
const item = (overrides = {}) => ({ id: 'c-1', order: 0, po: 'ALFA SEA 901-26', sqCode: 'SQ-0001', orderNumber: '9001', description: 'RESINA OMEGA', qtyKg: 1000, source: 'chegadas', ...overrides })

describe('documentos por pedido', () => {
  it('id ped-<pedido>: só dígitos, sem zero à esquerda, até 12 dígitos', () => {
    expect(buildFupDocId('9036')).toBe('ped-9036')
    expect(buildFupDocId('009036')).toBe('ped-9036')
    expect(buildFupDocId(9036)).toBe('ped-9036')
    expect(buildFupDocId('')).toBeNull()
    expect(buildFupDocId('abc')).toBeNull()
    expect(buildFupDocId('1234567890123')).toBeNull()
    expect(CONTROL_FUP_ID_PATTERN.test('ped-9036')).toBe(true)
    expect(CONTROL_FUP_ID_PATTERN.test('ped-')).toBe(false)
  })

  it('agrupa por pedido na ordem do arquivo e ignora linha sem pedido', () => {
    const groups = groupFupByPedido([line({ itemId: 'a' }), line({ pedido: '9002', itemId: 'b' }), line({ itemId: 'c' }), { po: 'x' }])
    expect([...groups.keys()]).toEqual(['9001', '9002'])
    expect(groups.get('9001').map((entry) => entry.itemId)).toEqual(['a', 'c'])
  })

  it('monta 1 doc por pedido, ordenado, sem `pedido` dentro das linhas e com as chaves do documento', () => {
    const { docs, skipped } = buildFupPriceDocs([line({ pedido: '9010' }), line({ pedido: '9002' }), line({ pedido: '9002', itemId: 'I-2' })], IMPORT)
    expect(skipped).toEqual([])
    expect(docs.map((doc) => doc.id)).toEqual(['ped-9002', 'ped-9010'])
    expect(docs[0].data).toMatchObject({ schemaVersion: 1, pedido: '9002', importId: IMPORT.importId, fileName: IMPORT.fileName })
    expect(docs[0].data.lines).toHaveLength(2)
    expect(docs[0].data.lines[0]).not.toHaveProperty('pedido')
    expect(Object.keys(docs[0].data).every((key) => CONTROL_FUP_DOC_FIELDS.includes(key))).toBe(true)
    expect(CONTROL_FUP_DOC_FIELDS).toHaveLength(9)
  })

  it('101 linhas num pedido vai para skipped (nunca é cortado); 100 entram', () => {
    const many = (count) => Array.from({ length: count }, (_, position) => line({ itemId: `M-${position}` }))
    expect(CONTROL_FUP_MAX_LINES).toBe(100)
    const over = buildFupPriceDocs(many(101), IMPORT)
    expect(over.docs).toEqual([])
    expect(over.skipped).toEqual([{ pedido: '9001', lines: 101, reason: 'linhas-demais' }])
    expect(buildFupPriceDocs(many(100), IMPORT).docs).toHaveLength(1)
    expect(buildFupPriceDocs([line({ pedido: '1234567890123' })], IMPORT).skipped[0].reason).toBe('pedido-invalido')
  })

  it('o nome do arquivo é cortado em 255 caracteres', () => {
    expect(buildFupPriceDocs([line()], { importId: IMPORT.importId, fileName: 'x'.repeat(300) }).docs[0].data.fileName).toHaveLength(255)
  })

  it('diffFupDocs: novo, igual (ignora rowNumber) e alterado', () => {
    const next = buildFupPriceDocs([line({ pedido: '9001' }), line({ pedido: '9002' }), line({ pedido: '9003' })], IMPORT).docs
    const current = [
      { id: 'ped-9001', lines: next[0].data.lines.map((entry) => ({ ...entry, rowNumber: 99 })) },
      { id: 'ped-9002', lines: next[1].data.lines.map((entry) => ({ ...entry, priceFob: 9.99 })) },
    ]
    const diff = diffFupDocs(current, next)
    expect(diff.unchanged.map((doc) => doc.id)).toEqual(['ped-9001'])
    expect(diff.changed.map((doc) => doc.id)).toEqual(['ped-9002', 'ped-9003'])
    expect(diff.created).toBe(1)
    expect(fupLinesEqual([line()], [line({ rowNumber: 50 })])).toBe(true)
    expect(fupLinesEqual([line()], [line({ ncm: '1' })])).toBe(false)
    expect(diffFupDocs(null, [])).toEqual({ changed: [], unchanged: [], created: 0 })
  })
})

describe('casamento', () => {
  const index = buildFupIndex([
    line({ pedido: '9001', sqCode: 'SQ-0001', po: 'ALFA SEA 901-26', priceFob: 2.5 }),
    line({ pedido: '9002', sqCode: 'SQ-0002', po: 'BETA SEA 902-26', priceFob: 3 }),
    line({ pedido: '9003', sqCode: '', po: 'GAMA SEA 903-26', name: 'Resina Épsilon', priceFob: 4 }),
  ])

  it('1º nível: PEDIDO + CÓD. SQ + PO, sem acento nem caixa', () => {
    const match = matchFupLine(item({ po: 'alfa sea 901-26', sqCode: 'sq-0001' }), index)
    expect(match).toMatchObject({ status: 'match', candidates: 1 })
    expect(match.line.priceFob).toBe(2.5)
    expect(matchFupLine(item({ orderNumber: '009001' }), index).status).toBe('match')
  })

  it('item com pedido que não casa NÃO cai no 2º nível', () => {
    expect(matchFupLine(item({ orderNumber: '9999' }), index)).toEqual({ status: 'sem-par', line: null, candidates: 0 })
  })

  it('2º nível: CÓD. SQ + PO quando o item não tem pedido', () => {
    expect(matchFupLine(item({ orderNumber: '', po: 'BETA SEA 902-26', sqCode: 'SQ-0002' }), index)).toMatchObject({ status: 'match-sem-pedido' })
  })

  it('3º nível (PO + nome) só com allowNameMatch e item sem SQ', () => {
    const byName = item({ sqCode: '', orderNumber: '', po: 'GAMA SEA 903-26', description: 'RESINA EPSILON' })
    expect(matchFupLine(byName, index).status).toBe('sem-par')
    expect(matchFupLine(byName, index, { allowNameMatch: true })).toMatchObject({ status: 'match-nome' })
    expect(matchFupLine({ ...byName, sqCode: 'SQ-9' }, index, { allowNameMatch: true }).status).toBe('sem-par')
  })

  it('mesmo preço repetido casa; preços diferentes são ambíguos (não preenche)', () => {
    const same = buildFupIndex([line({ itemId: 'a' }), line({ itemId: 'b', rowNumber: 3 })])
    expect(matchFupLine(item(), same)).toMatchObject({ status: 'match', candidates: 2 })
    const different = buildFupIndex([line({ itemId: 'a', priceFob: 2.5 }), line({ itemId: 'b', priceFob: 2.6 })])
    expect(matchFupLine(item(), different)).toEqual({ status: 'ambiguo', line: null, candidates: 2 })
    const otherCurrency = buildFupIndex([line({ priceFob: 2.5 }), line({ currency: 'BRL', priceFob: 2.5 })])
    expect(matchFupLine(item(), otherCurrency).status).toBe('ambiguo')
  })

  it('índice aceita documentos gravados e resume pedidos, linhas e a data do FUP', () => {
    const docs = [
      { pedido: '9001', importedAt: new Date(2026, 10, 3, 10, 0), lines: [line(), line({ itemId: 'x' })] },
      { pedido: '9002', importedAt: new Date(2026, 10, 27, 23, 59), lines: [line({ pedido: undefined, sqCode: 'SQ-2' })] },
    ]
    const fromDocs = buildFupIndex(docs)
    expect(summarizeFup(fromDocs)).toEqual({ pedidos: 2, lines: 3, latestImportedAtKey: '2026-11-27' })
    expect(summarizeFup(buildFupIndex([]))).toEqual({ pedidos: 0, lines: 0, latestImportedAtKey: '' })
    expect(summarizeFup(buildFupIndex(null))).toEqual({ pedidos: 0, lines: 0, latestImportedAtKey: '' })
  })
})

describe('compareItemWithFup', () => {
  it('divergências nos 4 campos, só onde os dois lados têm valor, com limite de 0,00005', () => {
    const target = line({ priceFob: 2.5, ncm: '29161290', iiPct: 10, ipiPct: 5 })
    expect(compareItemWithFup({ priceUsd: 2.5, ncm: '2916.12.90', iiPct: 10, ipiPct: 5 }, target)).toEqual([])
    expect(compareItemWithFup({ priceUsd: 2.5000499, iiPct: 10.00004 }, target)).toEqual([])
    expect(compareItemWithFup({ priceUsd: 3, ncm: '39011000', iiPct: 12, ipiPct: 6 }, target)).toEqual([
      { field: 'priceUsd', sheet: 3, fup: 2.5 },
      { field: 'ncm', sheet: '39011000', fup: '29161290' },
      { field: 'iiPct', sheet: 12, fup: 10 },
      { field: 'ipiPct', sheet: 6, fup: 5 },
    ])
    expect(compareItemWithFup({}, target)).toEqual([])
    expect(compareItemWithFup({ priceUsd: 9 }, line({ currency: 'BRL' }))).toEqual([])
  })
})

describe('fillEmptyFromFup', () => {
  const index = buildFupIndex([
    line({ pedido: '9001', sqCode: 'SQ-0001', priceFob: 2.5, ncm: '29161290', iiPct: 10, ipiPct: 5 }),
    line({ pedido: '9002', sqCode: 'SQ-0002', po: 'BETA SEA 902-26', priceFob: 7, currency: 'BRL' }),
    line({ pedido: '9003', sqCode: 'SQ-0003', po: 'GAMA SEA 903-26', priceFob: 8, currency: 'OUTRA' }),
    line({ pedido: '9004', sqCode: 'SQ-0004', po: 'DELTA SEA 904-26', priceFob: null }),
  ])
  const run = (items, options) => fillEmptyFromFup(items, index, options)

  it('preenche preço, NCM, II e IPI vazios, com priceSource "fup"', () => {
    const { items, filled, divergences, stats } = run([item()])
    expect(items[0]).toMatchObject({ priceUsd: 2.5, priceSource: 'fup', ncm: '29161290', iiPct: 10, ipiPct: 5 })
    expect(filled).toEqual({ priceUsd: 1, ncm: 1, iiPct: 1, ipiPct: 1 })
    expect(divergences).toEqual([])
    expect(stats).toMatchObject({ matched: 1, withoutMatch: 0 })
  })

  it('nunca troca o que foi digitado; a diferença vira divergência nos 4 campos', () => {
    const typed = item({ priceUsd: 3, ncm: '39011000', iiPct: 12, ipiPct: 6, priceSource: 'manual' })
    const { items, filled, divergences } = run([typed])
    expect(items[0]).toBe(typed)
    expect(filled).toEqual({ priceUsd: 0, ncm: 0, iiPct: 0, ipiPct: 0 })
    expect(divergences.map((entry) => entry.field)).toEqual(['priceUsd', 'ncm', 'iiPct', 'ipiPct'])
    expect(divergences[0]).toEqual({ itemId: 'c-1', field: 'priceUsd', sheet: 3, fup: 2.5 })
  })

  it('preço 0 digitado conta como digitado (não é vazio)', () => {
    expect(run([item({ priceUsd: 0 })]).items[0].priceUsd).toBe(0)
  })

  it('preço em R$ e moeda desconhecida geram aviso e não preenchem o preço', () => {
    const brl = run([item({ orderNumber: '9002', po: 'BETA SEA 902-26', sqCode: 'SQ-0002', id: 'b' })])
    expect(brl.items[0].priceUsd).toBeUndefined()
    expect(brl.warnings).toEqual([{ itemId: 'b', code: 'preco-em-reais' }])
    const other = run([item({ orderNumber: '9003', po: 'GAMA SEA 903-26', sqCode: 'SQ-0003', id: 'c' })])
    expect(other.warnings).toEqual([{ itemId: 'c', code: 'moeda-nao-suportada' }])
    const noPrice = run([item({ orderNumber: '9004', po: 'DELTA SEA 904-26', sqCode: 'SQ-0004', id: 'd' })])
    expect(noPrice.warnings).toEqual([{ itemId: 'd', code: 'sem-preco-no-fup' }])
  })

  it('"sem valor comercial" não é tocado', () => {
    const excluded = item({ excludedFromCost: true })
    const result = run([excluded])
    expect(result.items[0]).toBe(excluded)
    expect(result.stats.skippedExcluded).toBe(1)
  })

  it('sem par e ambíguo: não muda o item; o ambíguo aparece como divergência', () => {
    const ambiguousIndex = buildFupIndex([line({ priceFob: 1 }), line({ priceFob: 2 })])
    const lonely = item({ po: 'OMEGA SEA 999-26', id: 'x' })
    const result = fillEmptyFromFup([lonely, item({ id: 'y' })], ambiguousIndex)
    expect(result.items[0]).toBe(lonely)
    expect(result.items[1].priceUsd).toBeUndefined()
    expect(result.divergences).toEqual([{ itemId: 'y', field: 'ambiguo', sheet: null, fup: null }])
    expect(result.stats).toMatchObject({ withoutMatch: 1, ambiguous: 1 })
  })

  it('o 3º nível só liga com allowNameMatch', () => {
    const nameIndex = buildFupIndex([line({ sqCode: '', name: 'RESINA OMEGA', po: 'ALFA SEA 901-26' })])
    const noSq = item({ sqCode: '', orderNumber: '' })
    expect(fillEmptyFromFup([noSq], nameIndex).items[0].priceUsd).toBeUndefined()
    expect(fillEmptyFromFup([noSq], nameIndex, { allowNameMatch: true }).items[0].priceUsd).toBe(2.5)
  })

  it('pureza: não muta a entrada nem o índice', () => {
    const items = [item(), item({ id: 'c-2', orderNumber: '9002', po: 'BETA SEA 902-26', sqCode: 'SQ-0002' })]
    const before = structuredClone(items)
    const entries = structuredClone([...index.byPedidoSqPo.entries()])
    run(items)
    expect(items).toEqual(before)
    expect([...index.byPedidoSqPo.entries()]).toEqual(entries)
    expect(run([])).toMatchObject({ items: [], filled: { priceUsd: 0 } })
    expect(fillEmptyFromFup(null, index).items).toEqual([])
  })
})
