// Previsão do Controle (F2): nome, número sugerido, conflito de nome, montagem a partir dos pedidos e ETD previsto editável.
// 100% sintético (ver `previsionSynthetic.js`): CON CN 901-26, ALFA/BETA/TETA, PEDIDO 9xxx.
import { describe, expect, it } from 'vitest'
import { listConsolidationOrders } from '../../src/features/controle/consolidationOrders.js'
import { isPrevisionControl, validateControlDraft } from '../../src/features/controle/controlModel.js'
import {
  CON_PREFIXES,
  appendOrdersToItems,
  buildConName,
  buildPrevisionFromOrders,
  findNameConflict,
  setPrevisionEtd,
  suggestNextConNumber,
} from '../../src/features/controle/previsionControl.js'
import { PREVISION_TARIFF_DOCS, PREVISION_TODAY, makePrevisionRows } from './previsionSynthetic.js'

let counter = 0
const createId = () => `id-${(counter += 1)}`
const ptax = { rate: 5, quotedAt: '2026-11-24', source: 'bcb' }
const NAME = 'CON CN 901-26'

const allOrders = () => listConsolidationOrders(makePrevisionRows(), { controls: [], todayKey: PREVISION_TODAY }).orders

function build(overrides = {}) {
  return buildPrevisionFromOrders({ name: NAME, orders: allOrders(), tariffDocs: PREVISION_TARIFF_DOCS, ptax, todayKey: PREVISION_TODAY, createId, ...overrides })
}

describe('buildConName', () => {
  it('prefixo + 3 dígitos + ano de todayKey', () => {
    expect(buildConName('CON CN', 907, PREVISION_TODAY)).toBe('CON CN 907-26')
    expect(buildConName('CON DG', '942', '2027-01-02')).toBe('CON DG 942-27')
    expect(buildConName('CON TW', '901', PREVISION_TODAY)).toBe('CON TW 901-26')
  })

  it('entrada inválida devolve vazio', () => {
    expect(CON_PREFIXES).toEqual(['CON CN', 'CON DG', 'CON TW'])
    expect(buildConName('CON XX', 7, PREVISION_TODAY)).toBe('')
    expect(buildConName('CON CN', 0, PREVISION_TODAY)).toBe('')
    expect(buildConName('CON CN', '1234', PREVISION_TODAY)).toBe('')
    expect(buildConName('CON CN', 'ab', PREVISION_TODAY)).toBe('')
    expect(buildConName('CON CN', 7, '')).toBe('')
  })
})

describe('suggestNextConNumber', () => {
  it('sem nada: 001', () => {
    expect(suggestNextConNumber('CON CN', { controls: [], processes: [], todayKey: PREVISION_TODAY })).toBe('001')
    expect(suggestNextConNumber('CON CN', { todayKey: PREVISION_TODAY })).toBe('001')
  })

  it('maior número entre controles (processRef e sheetName) e processos (name), mais 1', () => {
    const controls = [{ processRef: 'CON CN 903-26' }, { processRef: 'x', sheetName: 'CON CN 905-26' }]
    const processes = [{ name: 'CON CN 907-26' }, { name: 'con cn 904-26 extra' }]
    expect(suggestNextConNumber('CON CN', { controls, processes, todayKey: PREVISION_TODAY })).toBe('908')
    expect(suggestNextConNumber('CON CN', { controls, todayKey: PREVISION_TODAY })).toBe('906')
  })

  it('só conta o prefixo e o ano pedidos', () => {
    const controls = [{ processRef: 'CON DG 909-26' }, { processRef: 'CON CN 950-25' }, { processRef: 'CON CN 912-27' }]
    expect(suggestNextConNumber('CON CN', { controls, todayKey: PREVISION_TODAY })).toBe('001')
    expect(suggestNextConNumber('CON DG', { controls, todayKey: PREVISION_TODAY })).toBe('910')
    expect(suggestNextConNumber('CON CN', { controls, todayKey: '2027-01-02' })).toBe('913')
  })

  it('trava em 999', () => {
    expect(suggestNextConNumber('CON CN', { controls: [{ processRef: 'CON CN 999-26' }], todayKey: PREVISION_TODAY })).toBe('999')
  })
})

describe('findNameConflict', () => {
  const controls = [{ id: 'prev-con-cn-901-26', processRef: NAME, sheetName: NAME }, { id: 'p-9', processRef: 'OUTRO 1-26' }]
  const processes = [{ id: 'proc-1', name: 'CON DG 902-26' }]

  it('controle com o mesmo nome (sem caixa, acento nem espaço extra)', () => {
    expect(findNameConflict('con  cn 901-26 ', { controls, processes })).toEqual({ kind: 'controle', id: 'prev-con-cn-901-26', ref: NAME })
  })

  it('processo de Chegadas com o mesmo nome', () => {
    expect(findNameConflict('CON DG 902-26', { controls, processes })).toEqual({ kind: 'processo', id: 'proc-1', ref: 'CON DG 902-26' })
  })

  it('nome livre ou vazio não tem conflito', () => {
    expect(findNameConflict('CON CN 903-26', { controls, processes })).toBeNull()
    expect(findNameConflict('', { controls, processes })).toBeNull()
    expect(findNameConflict('CON CN 903-26')).toBeNull()
  })
})

describe('buildPrevisionFromOrders', () => {
  it('monta a Previsão que passa em validateControlDraft', () => {
    const { control, warnings, blocked } = build()
    expect(blocked).toBe(false)
    expect(warnings).toEqual([])
    expect(validateControlDraft(control)).toEqual({ valid: true, errors: [] })
    expect(isPrevisionControl(control)).toBe(true)
    expect(control).toMatchObject({
      schemaVersion: 1,
      processId: null,
      processRef: NAME,
      sheetName: NAME,
      status: 'previsao',
      kind: 'CONSOLIDADO',
      dangerousGoods: false,
      incoterm: 'FOB',
      pod: 'NAVEGANTES',
      source: 'portal',
      insurance: { mode: 'auto' },
    })
    expect(control.draft).toEqual({ pod: 'NAVEGANTES' })
    expect(control.operationalCosts).toEqual([{ key: 'iof', label: 'IOF (3,5%)', currency: 'USD', basis: 'shipment', value: null }])
  })

  it('itens: pedido, PO, SQ, descrição, kg, fornecedor e origem dbcorp; sem nenhum preço', () => {
    const { control } = build()
    expect(control.items).toHaveLength(5)
    expect(control.items[0]).toEqual({
      id: 'd-T-101',
      order: 0,
      po: 'ALFA SEA 901-26',
      orderNumber: '9101',
      sqCode: 'SQ-0001',
      description: 'RESINA OMEGA',
      qtyKg: 1000,
      supplier: 'ALFA CHEM',
      source: 'dbcorp',
    })
    expect(control.items.map((item) => item.order)).toEqual([0, 1, 2, 3, 4])
    expect(control.items[1]).not.toHaveProperty('sqCode')
    for (const item of control.items) {
      expect(item.source).toBe('dbcorp')
      expect(item).not.toHaveProperty('priceUsd')
      expect(item).not.toHaveProperty('ncm')
    }
  })

  it('a amostra entra como item sem valor comercial (excludedFromCost); os demais não', () => {
    const { control } = build()
    const flagged = control.items.filter((item) => item.excludedFromCost === true).map((item) => item.po)
    expect(flagged).toEqual(['BETA SAMPLE 903-26'])
    expect(control.items.filter((item) => 'excludedFromCost' in item)).toHaveLength(1)
  })

  it('packing list com 1 linha por PO e ids novos', () => {
    const { control } = build()
    expect(control.packingList.map((line) => line.po)).toEqual(['ALFA SEA 901-26', 'BETA SEA 902-26', 'BETA SAMPLE 903-26', 'TETA SEA 908-26'])
    expect(new Set(control.packingList.map((line) => line.id)).size).toBe(4)
    expect(control.packingList[0]).toMatchObject({ netKg: null, grossKg: null, pkgs: null, plt: null, cbm: null })
  })

  it('PTAX com a margem do câmbio; sem PTAX avisa e não bloqueia', () => {
    expect(build().control.ptax).toEqual({ rate: 5, quotedAt: '2026-11-24', source: 'bcb', marginPct: 10 })
    const none = build({ ptax: null })
    expect(none.warnings).toEqual(['sem-ptax'])
    expect(none.blocked).toBe(false)
    expect(none.control).not.toHaveProperty('ptax')
    expect(validateControlDraft(none.control).valid).toBe(true)
  })

  it('o ETD previsto vai para draft.etd e define a vigência das tarifas; sem ele vale todayKey', () => {
    const withoutEtd = build()
    expect(withoutEtd.control.draft).not.toHaveProperty('etd')
    expect(withoutEtd.control.tariffs.itapoa.values.minimumBrl).toBe(500)

    const later = build({ etdKey: '2026-12-10' })
    expect(later.control.draft.etd).toBe('2026-12-10')
    expect(later.control.tariffs.itapoa.values.minimumBrl).toBe(600)
    expect(validateControlDraft(later.control).valid).toBe(true)

    const earlier = build({ etdKey: '2026-11-30' })
    expect(earlier.control.tariffs.itapoa.values.minimumBrl).toBe(500)
  })

  it('ETD vazio ou inválido é ignorado', () => {
    for (const etdKey of ['', null, undefined, '2026-02-31', 'abc']) {
      expect(build({ etdKey }).control.draft).not.toHaveProperty('etd')
    }
  })

  it('só as tabelas da Consolidada entram (sem NVT)', () => {
    expect(Object.keys(build().control.tariffs).sort()).toEqual(['cambio', 'despachante', 'itapoa', 'tributos'])
  })

  it('destino: único vira porto; mais de um é omitido', () => {
    const [first, second, ...rest] = allOrders()
    const mixed = [first, { ...second, destination: 'ITAPOA' }, ...rest]
    const result = build({ orders: mixed })
    expect(result.control).not.toHaveProperty('pod')
    expect(result.control.draft).not.toHaveProperty('pod')
    const same = build({ orders: [first, { ...second, destination: 'navegantes' }] })
    expect(same.control.pod).toBe('NAVEGANTES')
  })

  it('bloqueia sem tarifas', () => {
    for (const tariffDocs of [[], null, undefined]) {
      const result = build({ tariffDocs })
      expect(result.blocked).toBe(true)
      expect(result.warnings).toContain('sem-tarifas')
      expect(result.warnings.some((code) => code.startsWith('sem-tarifa:'))).toBe(false)
    }
  })

  it('tabela que falta nas tarifas vira aviso sem-tarifa:<tabela>, sem bloquear (como no processo)', () => {
    const result = build({ tariffDocs: PREVISION_TARIFF_DOCS.filter((doc) => doc.table !== 'despachante') })
    expect(result.warnings).toContain('sem-tarifa:despachante')
    expect(result.blocked).toBe(false)
  })

  it('bloqueia nome inválido', () => {
    for (const name of ['', '   ', '---', 'N'.repeat(41)]) {
      const result = build({ name })
      expect(result.blocked, name).toBe(true)
      expect(result.warnings, name).toContain('nome-invalido')
    }
    expect(build({ name: 'CON  CN   901-26' }).control.processRef).toBe(NAME)
  })

  it('bloqueia sem pedidos', () => {
    for (const orders of [[], null, undefined]) {
      const result = build({ orders })
      expect(result.blocked).toBe(true)
      expect(result.warnings).toContain('sem-pedidos')
    }
    expect(build({ orders: [{ ...allOrders()[0], items: [] }] }).warnings).toContain('sem-pedidos')
  })

  it('bloqueia mais de 500 itens', () => {
    const [first] = allOrders()
    const items = Array.from({ length: 501 }, (_, index) => ({ itemId: `BIG-${index}`, pedido: '9101', sqCode: '', commercialName: 'RESINA OMEGA', quantityKg: 1 }))
    const result = build({ orders: [{ ...first, items }] })
    expect(result.blocked).toBe(true)
    expect(result.warnings).toContain('itens-demais')
    expect(build({ orders: [{ ...first, items: items.slice(0, 500) }] }).blocked).toBe(false)
  })

  it('corta fornecedor (80), PO (60), pedido (20) e descrição (300) e continua válida', () => {
    const [first] = allOrders()
    const long = (size) => 'X'.repeat(size)
    const order = {
      ...first,
      poRef: long(100),
      exporter: long(100),
      items: [{ itemId: 'L-1', pedido: long(40), sqCode: long(100), commercialName: long(500), quantityKg: 10 }],
    }
    const { control, blocked } = build({ orders: [order] })
    expect(blocked).toBe(false)
    const [item] = control.items
    expect(item.supplier).toHaveLength(80)
    expect(item.po).toHaveLength(60)
    expect(item.orderNumber).toHaveLength(20)
    expect(item.description).toHaveLength(300)
    expect(item.sqCode).toHaveLength(60)
    expect(control.packingList[0].po).toHaveLength(60)
    expect(validateControlDraft(control)).toEqual({ valid: true, errors: [] })
  })

  it('não repete itemId e dá id novo ao item sem itemId', () => {
    const [first] = allOrders()
    const dup = { ...first, items: [first.items[0], first.items[0], { ...first.items[1], itemId: '' }, { ...first.items[1], itemId: '' }] }
    const { control } = build({ orders: [dup] })
    expect(control.items).toHaveLength(3)
    expect(new Set(control.items.map((item) => item.id)).size).toBe(3)
  })

  it('não muta os pedidos de entrada', () => {
    const orders = allOrders()
    const snapshot = JSON.stringify(orders)
    build({ orders })
    expect(JSON.stringify(orders)).toBe(snapshot)
  })
})

describe('setPrevisionEtd (ETD previsto editável)', () => {
  const base = () => build({ etdKey: '2026-12-10' }).control

  it('troca draft.etd e re-seleciona a vigência das tarifas não fixadas pela nova data', () => {
    const control = base()
    expect(control.tariffs.itapoa.values.minimumBrl).toBe(600)
    const next = setPrevisionEtd(control, '2026-11-30', { tariffDocs: PREVISION_TARIFF_DOCS, todayKey: PREVISION_TODAY })
    expect(next.draft.etd).toBe('2026-11-30')
    expect(next.draft.pod).toBe('NAVEGANTES')
    expect(next.tariffs.itapoa.values.minimumBrl).toBe(500)
    expect(next.tariffs.itapoa.tariffId).not.toBe(control.tariffs.itapoa.tariffId)
    expect(validateControlDraft(next).valid).toBe(true)
  })

  it('mantém a tabela fixada (pinned) e troca só as demais', () => {
    const control = base()
    const pinned = { ...control, tariffs: { ...control.tariffs, itapoa: { ...control.tariffs.itapoa, pinned: true } } }
    const next = setPrevisionEtd(pinned, '2026-11-30', { tariffDocs: PREVISION_TARIFF_DOCS, todayKey: PREVISION_TODAY })
    expect(next.tariffs.itapoa).toEqual(pinned.tariffs.itapoa)
    expect(next.tariffs.cambio).toEqual(pinned.tariffs.cambio)
  })

  it('vazio é permitido: apaga o ETD e volta a valer todayKey', () => {
    const control = base()
    for (const empty of ['', null, undefined]) {
      const next = setPrevisionEtd(control, empty, { tariffDocs: PREVISION_TARIFF_DOCS, todayKey: PREVISION_TODAY })
      expect(next.draft).not.toHaveProperty('etd')
      expect(next.draft.pod).toBe('NAVEGANTES')
      expect(next.tariffs.itapoa.values.minimumBrl).toBe(500)
    }
  })

  it('data inválida também apaga o ETD', () => {
    expect(setPrevisionEtd(base(), '2026-02-31', { todayKey: PREVISION_TODAY }).draft).not.toHaveProperty('etd')
  })

  it('não acrescenta tabela que o controle não tinha nem mexe em PTAX e margem', () => {
    const control = base()
    const trimmed = { ...control, tariffs: { itapoa: control.tariffs.itapoa } }
    const next = setPrevisionEtd(trimmed, '2026-11-30', { tariffDocs: PREVISION_TARIFF_DOCS, todayKey: PREVISION_TODAY })
    expect(Object.keys(next.tariffs)).toEqual(['itapoa'])
    expect(setPrevisionEtd(control, '2026-11-30', { tariffDocs: PREVISION_TARIFF_DOCS, todayKey: PREVISION_TODAY }).ptax).toEqual(control.ptax)
  })

  it('sem vigências só a data muda; funciona sobre a sessão de edição e não muta a entrada', () => {
    const control = base()
    const session = { items: control.items, draft: control.draft, tariffs: control.tariffs, texts: {} }
    const before = JSON.stringify(session)
    const next = setPrevisionEtd(session, '2026-11-30', { todayKey: PREVISION_TODAY })
    expect(JSON.stringify(session)).toBe(before)
    expect(next.draft.etd).toBe('2026-11-30')
    expect(next.tariffs).toBe(session.tariffs)
    expect(next.items).toBe(session.items)
    expect(next.texts).toBe(session.texts)
  })
})

describe('appendOrdersToItems ("Adicionar pedidos" na edição da Previsão)', () => {
  const [alfa, beta, sample, teta] = allOrders()
  const base = () => build({ orders: [alfa] }).control
  const manual = { id: 'm-1', order: 2, source: 'manual', po: '', description: 'DIGITADO', qtyKg: 10 }

  it('acrescenta os itens dos pedidos no FIM, com origem dbcorp, fornecedor e sem preço', () => {
    const items = base().items
    const next = appendOrdersToItems(items, [beta], createId)
    expect(next).toHaveLength(items.length + 1)
    expect(next.slice(0, items.length)).toEqual(items)
    expect(next[items.length]).toEqual({
      id: 'd-T-201',
      order: items.length,
      po: 'BETA SEA 902-26',
      orderNumber: '9102',
      sqCode: 'SQ-0002',
      description: 'ACIDO PSI',
      qtyKg: 2000,
      supplier: 'BETA TRADING',
      source: 'dbcorp',
    })
    expect(next[items.length]).not.toHaveProperty('priceUsd')
  })

  it('`order` segue sequencial depois do último item, inclusive com item digitado no meio', () => {
    const items = [...base().items, manual]
    const next = appendOrdersToItems(items, [beta, teta], createId)
    expect(next.map((item) => item.order)).toEqual([0, 1, 2, 3, 4])
    expect(next.slice(-2).map((item) => item.po)).toEqual(['BETA SEA 902-26', 'TETA SEA 908-26'])
  })

  it('a amostra entra como item sem valor comercial (fora do custo); os demais não', () => {
    const next = appendOrdersToItems([], [beta, sample], createId)
    expect(next.map((item) => item.excludedFromCost === true)).toEqual([false, true])
    expect(next.every((item) => item.source === 'dbcorp')).toBe(true)
  })

  it('não repete o itemId: pedido já presente devolve a MESMA lista; parcial só traz o que falta', () => {
    const items = base().items
    expect(appendOrdersToItems(items, [alfa], createId)).toBe(items)
    const partial = appendOrdersToItems(items.slice(0, 1), [alfa], createId)
    expect(partial.map((item) => item.id)).toEqual(['d-T-101', 'd-T-102'])
    expect(partial.map((item) => item.order)).toEqual([0, 1])
    const twice = appendOrdersToItems(appendOrdersToItems(items, [beta], createId), [beta, teta], createId)
    expect(new Set(twice.map((item) => item.id)).size).toBe(twice.length)
    expect(twice.map((item) => item.po)).toEqual(['ALFA SEA 901-26', 'ALFA SEA 901-26', 'BETA SEA 902-26', 'TETA SEA 908-26'])
  })

  it('sem pedidos (ou entrada inválida) devolve a mesma lista; sem lista parte do zero', () => {
    const items = base().items
    for (const orders of [[], null, undefined]) expect(appendOrdersToItems(items, orders, createId)).toBe(items)
    expect(appendOrdersToItems(undefined, [beta], createId)).toHaveLength(1)
  })

  it('não muta a lista nem os pedidos de entrada', () => {
    const items = base().items
    const orders = [beta, teta]
    const snapshot = JSON.stringify({ items, orders })
    appendOrdersToItems(items, orders, createId)
    expect(JSON.stringify({ items, orders })).toBe(snapshot)
  })

  it('acrescentar todos a uma lista vazia dá os mesmos itens de buildPrevisionFromOrders', () => {
    expect(appendOrdersToItems([], allOrders(), createId)).toEqual(build().control.items)
  })

  it('a Previsão com os itens acrescentados segue válida', () => {
    const control = base()
    const next = { ...control, items: appendOrdersToItems(control.items, [beta, sample, teta], createId) }
    expect(next.items).toHaveLength(5)
    expect(validateControlDraft(next)).toEqual({ valid: true, errors: [] })
  })
})
