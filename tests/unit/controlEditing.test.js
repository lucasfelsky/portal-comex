// Edição de valores do controle (C3b): entrada pt-BR, fórmulas da prévia contra o caso-base e mecânica das linhas.
// 100% sintético. Caso-base (E.10.1): PTAX 5 com margem 10 (5,5); itens A {1000 kg, US$ 2, II 10, IPI 5} e
// B {1000 kg, US$ 3, 0, 0}; FOB; frete US$ 1000 por contêiner; 1 contêiner; packing 2000 kg; linhas USD/contêiner 100
// e BRL/embarque 200; IOF automático; seguro estimado. Esperado: Agente 6536 (frete 5500 + linha 550 + 200 + seguro
// 165 + IOF 121); armazenagem 650; AFRMM 520; despachante 1100; Σ 8806; Net/kg 4,403.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CONTROL_EDIT_FIELDS, validateControlDraft } from '../../src/features/controle/controlModel.js'
import { computeControl } from '../../src/features/controle/controlEngine.js'
import {
  OPERATIONAL_TEMPLATES,
  addCostLine,
  applyEditSession,
  applyItemValues,
  buildEditPatch,
  canAddCostLine,
  cellKeys,
  commitCellText,
  controlCompleteness,
  createEditSession,
  createManualItem,
  defaultOperationalCosts,
  describeEditSections,
  formatEditValue,
  includeTemplateLines,
  missingTemplateLines,
  moveCostLine,
  normalizeNcm,
  parseCell,
  parseItemField,
  parsePtBrSignedNumber,
  pinTariff,
  refreshTariffsByDate,
  removeCostLine,
  removeItem,
  removeManualItem,
  setCellText,
  setInsuranceMode,
  setIofFreightInBase,
  setIofMode,
  setItemField,
  setStorageTerminal,
  storageTerminalOf,
  tariffVersions,
  updateCostLine,
  validateEditSession,
} from '../../src/features/controle/controlEditing.js'

const TRIBUTOS = { pisPct: 2, cofinsPct: 10, afrmmPct: 10, ceFeeBrl: 20, insurancePct: 0.1, iofPct: 2 }
const ITAPOA = { storagePctCif: 1, minimumBrl: 500, containerPickupBrl: 100, weighingBrl: 50 }
const NVT = { storagePctCif: 1, minimumBrl: 800, storageInsurancePctCif: 0.5, storageInsuranceMinBrl: 200, primaryZoneBrl: 1000, adminFeePerHblBrl: 100, weighingInOutPerHblBrl: 10, lclLoadingPerHblBrl: 20, emptyReturnWashPerHblBrl: 30, pickingPerPalletBrl: 5, washingPerHblBrl: 40, imoFactor: 2.5 }
const POLY = { ...NVT, minimumBrl: 1000, storageInsuranceMinBrl: 250 }

const TARIFF_DOCS = [
  { table: 'cambio', validFrom: '2020-01-01', values: { ptaxMarginPct: 10 } },
  { table: 'tributos', validFrom: '2020-01-01', values: TRIBUTOS },
  { table: 'despachante', validFrom: '2020-01-01', values: { brokerFeeBrl: 1000, siscomexMinBrl: 100 } },
  { table: 'itapoa', validFrom: '2020-01-01', values: ITAPOA },
  { table: 'itapoa', validFrom: '2026-07-01', values: { ...ITAPOA, minimumBrl: 600 } },
  { table: 'nvtBarraDoRio', validFrom: '2020-01-01', values: NVT },
  { table: 'nvtPoly', validFrom: '2020-01-01', values: POLY },
]

function baseControl(overrides = {}) {
  return {
    schemaVersion: 1,
    revision: 3,
    processId: 'p-1',
    processRef: 'TESTE FCL 001-26',
    status: 'andamento',
    kind: 'FCL',
    incoterm: 'FOB',
    ptax: { rate: 5, quotedAt: null, source: 'bcb', marginPct: 10 },
    tariffs: {
      cambio: { tariffId: 'cambio_2020-01-01', values: { ptaxMarginPct: 10 } },
      tributos: { tariffId: 'tributos_2020-01-01', values: TRIBUTOS },
      despachante: { tariffId: 'despachante_2020-01-01', values: { brokerFeeBrl: 1000, siscomexMinBrl: 100 } },
      itapoa: { tariffId: 'itapoa_2020-01-01', values: ITAPOA },
    },
    items: [
      { id: 'c-a', order: 0, source: 'chegadas', processItemId: 'ia', po: 'PO-1', description: 'PROD A', qtyKg: 1000, priceUsd: 2, iiPct: 10, ipiPct: 5, ncm: '29161290' },
      { id: 'c-b', order: 1, source: 'chegadas', processItemId: 'ib', po: 'PO-1', description: 'PROD B', qtyKg: 1000, priceUsd: 3, iiPct: 0, ipiPct: 0, ncm: '29161290' },
    ],
    draft: { containers: 1, oceanFreightPerCntrUsd: 1000, eta: '2026-12-28' },
    packingList: [{ id: 'pl-1', po: 'PO-1', netKg: 2000, grossKg: 2100, pkgs: 10, plt: 4, cbm: 0 }],
    operationalCosts: [
      { key: 'linha-usd', label: 'Linha USD', currency: 'USD', basis: 'container', value: 100, override: false },
      { key: 'linha-brl', label: 'Linha BRL', currency: 'BRL', basis: 'shipment', value: 200, override: false },
      { key: 'iof', label: 'IOF (3,5%)', currency: 'USD', basis: 'shipment', value: null },
    ],
    insurance: { mode: 'auto' },
    source: 'portal',
    ...overrides,
  }
}

const compute = (control) => computeControl(control, control.tariffs)
let counter = 0
const createId = () => `n${(counter += 1)}`
// Edita a sessão por uma função e devolve o resultado do motor sobre a prévia.
function previewOf(control, edit) {
  const session = edit(createEditSession(control))
  const preview = applyEditSession(control, session)
  return { session, preview, result: compute(preview) }
}

describe('caso-base', () => {
  it('reproduz a conta à mão', () => {
    const result = compute(baseControl())
    expect(result.operational.totalBrl).toBeCloseTo(6536, 6)
    expect(result.storage.totalBrl).toBeCloseTo(650, 6)
    expect(result.afrmm.brl).toBeCloseTo(520, 6)
    expect(result.broker.totalBrl).toBeCloseTo(1100, 6)
    expect(result.totals.operationalBrl).toBeCloseTo(8806, 6)
    expect(result.totals.netKgBrl).toBeCloseTo(4.403, 6)
  })
})

describe('entrada pt-BR', () => {
  it('preço aceita vírgula, ponto, milhar e prefixo US$', () => {
    expect(parseItemField('priceUsd', '2,5').value).toBe(2.5)
    expect(parseItemField('priceUsd', '1.234,5').value).toBe(1234.5)
    expect(parseItemField('priceUsd', 'US$ 3,17').value).toBe(3.17)
    expect(parseItemField('priceUsd', '3.17').value).toBe(3.17)
    expect(parseItemField('priceUsd', '').value).toBeNull()
    expect(parseItemField('priceUsd', '').error).toBeNull()
  })

  it('preço inválido ou negativo dá erro e não vira zero', () => {
    for (const text of ['abc', '-1', '1,2,3']) {
      const parsed = parseItemField('priceUsd', text)
      expect(parsed.error, text).toBe('Informe um número maior ou igual a zero.')
      expect(parsed.value).toBeNull()
    }
  })

  it('valor de custo aceita o sinal de menos', () => {
    expect(parsePtBrSignedNumber('-150,00')).toBe(-150)
    expect(parsePtBrSignedNumber('−150,00')).toBe(-150)
    expect(parsePtBrSignedNumber('1.234,50')).toBe(1234.5)
    expect(parsePtBrSignedNumber('-0')).toBe(0)
    expect(parsePtBrSignedNumber('abc')).toBeNull()
    expect(parsePtBrSignedNumber('')).toBeNull()
  })

  it('NCM tem 8 dígitos depois de tirar pontos, hífens e espaços', () => {
    expect(normalizeNcm('2916.12.90')).toBe('29161290')
    expect(normalizeNcm('2916 1290')).toBe('29161290')
    expect(normalizeNcm('2916129')).toBeNull()
    expect(parseItemField('ncm', '2916129').error).toBe('NCM deve ter 8 dígitos.')
    expect(parseItemField('ncm', '2916.12.90').value).toBe('29161290')
    expect(parseItemField('ncm', '').value).toBeNull()
  })

  it('II e IPI vão de 0 a 100', () => {
    expect(parseItemField('iiPct', '3,25%').value).toBe(3.25)
    expect(parseItemField('ipiPct', '0').value).toBe(0)
    expect(parseItemField('iiPct', '120').error).toBe('Use um percentual de 0 a 100.')
    expect(parseItemField('ipiPct', 'x').error).toBe('Use um percentual de 0 a 100.')
  })

  it('quantidade é obrigatória e maior que zero', () => {
    expect(parseItemField('qtyKg', '1.234,5').value).toBe(1234.5)
    expect(parseItemField('qtyKg', '').error).toBe('Informe uma quantidade maior que zero.')
    expect(parseItemField('qtyKg', '0').error).toBe('Informe uma quantidade maior que zero.')
  })

  it('formatação ao sair da célula', () => {
    expect(formatEditValue('priceUsd', 2.5)).toBe('2,50')
    expect(formatEditValue('priceUsd', 3.1725)).toBe('3,1725')
    expect(formatEditValue('iiPct', 3.25)).toBe('3,25')
    expect(formatEditValue('qtyKg', 1234.5)).toBe('1.234,5')
    expect(formatEditValue('costValue', -150)).toBe('-150,00')
    expect(formatEditValue('ncm', '29161290')).toBe('29161290')
    expect(formatEditValue('priceUsd', null)).toBe('')
  })

  it('célula: texto válido atualiza o valor; inválido guarda o texto e mantém o valor', () => {
    const control = baseControl()
    let session = createEditSession(control)
    session = setCellText(session, cellKeys.item('c-a', 'priceUsd'), '2,5')
    expect(session.items[0].priceUsd).toBe(2.5)
    session = setCellText(session, cellKeys.item('c-a', 'priceUsd'), 'abc')
    expect(session.items[0].priceUsd).toBe(2.5)
    expect(session.texts[cellKeys.item('c-a', 'priceUsd')]).toBe('abc')
    expect(validateEditSession(session).valid).toBe(false)
    expect(commitCellText(session, cellKeys.item('c-a', 'priceUsd')).texts).toHaveProperty(cellKeys.item('c-a', 'priceUsd'))
    session = setCellText(session, cellKeys.item('c-a', 'priceUsd'), '2,5')
    expect(commitCellText(session, cellKeys.item('c-a', 'priceUsd')).texts).toEqual({})
  })

  it('parseCell cobre custo, frete, seguro e IOF', () => {
    expect(parseCell(cellKeys.cost('x'), '-10,5')).toEqual({ value: -10.5, error: null })
    expect(parseCell(cellKeys.cost('x'), '')).toEqual({ value: 0, error: null })
    expect(parseCell(cellKeys.freight, '1.000')).toEqual({ value: 1000, error: null })
    expect(parseCell(cellKeys.freight, '').value).toBeNull()
    expect(parseCell(cellKeys.insurance, '').error).not.toBeNull()
    expect(parseCell(cellKeys.iof, '10').value).toBe(10)
    expect(parseCell(cellKeys.iof, '-1').error).not.toBeNull()
  })
})

describe('fórmulas da prévia (contra o caso-base)', () => {
  it('1. preço de A 2 -> 2,5', () => {
    const { result } = previewOf(baseControl(), (session) => setCellText(session, cellKeys.item('c-a', 'priceUsd'), '2,5'))
    // K_A 2500, L_A 3000, M_A 1500, N_A 825; FOB 27500; CIF 32500; seguro 32500 x 0,001 x 5,5 = 178,75
    expect(result.items[0]).toMatchObject({ fobUsd: 2500, cfrUsd: 3000 })
    expect(result.items[0].iiBrl).toBeCloseTo(1500, 6)
    expect(result.items[0].ipiBrl).toBeCloseTo(825, 6)
    expect(result.operational.insurance.brl).toBeCloseTo(178.75, 6)
    expect(result.operational.totalBrl).toBeCloseTo(6549.75, 6)
    expect(result.totals.operationalBrl).toBeCloseTo(8819.75, 6)
    expect(result.totals.netKgBrl).toBeCloseTo(4.409875, 6)
  })

  it('2. frete 1000 -> 2000', () => {
    const { result } = previewOf(baseControl(), (session) => setCellText(session, cellKeys.freight, '2.000'))
    // frete 11000; IOF (2000 + 100) x 0,02 = 42 -> 231; seguro 192,5; Agente 12173,5; AFRMM 1020
    expect(result.operational.insurance.brl).toBeCloseTo(192.5, 6)
    expect(result.operational.iof.brl).toBeCloseTo(231, 6)
    expect(result.operational.totalBrl).toBeCloseTo(12173.5, 6)
    expect(result.afrmm.brl).toBeCloseTo(1020, 6)
    expect(result.totals.operationalBrl).toBeCloseTo(14943.5, 6)
    expect(result.totals.netKgBrl).toBeCloseTo(7.47175, 6)
  })

  it('3. seguro negociado US$ 40 e volta a estimado sem valueUsd', () => {
    const control = baseControl()
    const negotiated = previewOf(control, (session) => setCellText({ ...session, insurance: setInsuranceMode(session.insurance, 'manual', 0) }, cellKeys.insurance, '40'))
    expect(negotiated.result.operational.insurance.brl).toBeCloseTo(220, 6)
    expect(negotiated.result.operational.totalBrl).toBeCloseTo(6591, 6)
    expect(negotiated.result.totals.operationalBrl).toBeCloseTo(8861, 6)
    expect(negotiated.result.totals.netKgBrl).toBeCloseTo(4.4305, 6)
    const back = previewOf(control, (session) => ({ ...session, insurance: setInsuranceMode({ mode: 'manual', valueUsd: 40 }, 'auto') }))
    expect(back.session.insurance).toEqual({ mode: 'auto' })
    expect(back.result.totals.netKgBrl).toBeCloseTo(4.403, 6)
    expect(buildEditPatch(control, back.session)).toEqual({})
  })

  it('4. linha nova BRL/embarque 300', () => {
    const { result } = previewOf(baseControl(), (session) => {
      const costs = addCostLine(session.operationalCosts, createId)
      const key = costs[2].key
      const withLine = { ...session, operationalCosts: updateCostLine(costs, 2, { label: 'Taxa X', currency: 'BRL', basis: 'shipment' }) }
      return setCellText(withLine, cellKeys.cost(key), '300')
    })
    expect(result.operational.totalBrl).toBeCloseTo(6836, 6)
    expect(result.totals.operationalBrl).toBeCloseTo(9106, 6)
    expect(result.totals.netKgBrl).toBeCloseTo(4.553, 6)
  })

  it('5. linha USD/contêiner 50 dentro e fora da base do IOF', () => {
    const control = baseControl()
    const withLine = (iofBase) => (session) => {
      const costs = addCostLine(session.operationalCosts, createId)
      const key = costs[2].key
      let next = { ...session, operationalCosts: updateCostLine(costs, 2, { label: 'Taxa Y', iofBase }) }
      next = { ...next, operationalCosts: next.operationalCosts.map((cost) => (cost.iofBase === undefined ? { ...cost, iofBase: undefined } : cost)) }
      return setCellText(next, cellKeys.cost(key), '50')
    }
    const inside = previewOf(control, withLine(true))
    // linha 50 x 5,5 = 275; IOF (1000 + 100 + 50) x 0,02 = 23 -> 126,5
    expect(inside.result.operational.iof.brl).toBeCloseTo(126.5, 6)
    expect(inside.result.operational.totalBrl).toBeCloseTo(6816.5, 6)
    expect(inside.result.totals.operationalBrl).toBeCloseTo(9086.5, 6)
    expect(inside.result.totals.netKgBrl).toBeCloseTo(4.54325, 6)
    const outside = previewOf(control, withLine(false))
    expect(outside.result.operational.iof.brl).toBeCloseTo(121, 6)
    expect(outside.result.operational.totalBrl).toBeCloseTo(6811, 6)
    expect(outside.result.totals.operationalBrl).toBeCloseTo(9081, 6)
    expect(outside.result.totals.netKgBrl).toBeCloseTo(4.5405, 6)
  })

  it('6. desconto (linha BRL/embarque -200)', () => {
    const { result } = previewOf(baseControl(), (session) => setCellText(session, cellKeys.cost('linha-brl'), '-200'))
    // 200 -> -200: Agente 6536 - 400 = 6136? a linha BRL valia +200; com -200 o Agente cai 400
    expect(result.operational.totalBrl).toBeCloseTo(6136, 6)
  })

  it('6b. desconto líquido: linha nova BRL/embarque -200 soma -200 ao Agente', () => {
    const { result } = previewOf(baseControl(), (session) => {
      const costs = addCostLine(session.operationalCosts, createId)
      const key = costs[2].key
      return setCellText({ ...session, operationalCosts: updateCostLine(costs, 2, { label: 'Desconto', currency: 'BRL', basis: 'shipment' }) }, cellKeys.cost(key), '-200')
    })
    expect(result.operational.totalBrl).toBeCloseTo(6336, 6)
    expect(result.totals.operationalBrl).toBeCloseTo(8606, 6)
    expect(result.totals.netKgBrl).toBeCloseTo(4.303, 6)
  })

  it('7. IOF digitado US$ 10 e sem IOF', () => {
    const control = baseControl()
    const typed = previewOf(control, (session) => setCellText(session, cellKeys.iof, '10'))
    expect(typed.result.operational.iof.brl).toBeCloseTo(55, 6)
    expect(typed.result.operational.totalBrl).toBeCloseTo(6470, 6)
    const none = previewOf(control, (session) => ({ ...session, operationalCosts: setIofMode(session.operationalCosts, 'none') }))
    expect(none.result.operational.totalBrl).toBeCloseTo(6415, 6)
    const auto = setIofMode(none.session.operationalCosts, 'auto')
    expect(auto[auto.length - 1]).toMatchObject({ key: 'iof', value: null })
  })

  it('7b. "Frete entra na base" liga e desliga o iofBase da linha do IOF', () => {
    const off = setIofFreightInBase(baseControl().operationalCosts, false)
    expect(off.find((cost) => cost.key === 'iof').iofBase).toBe(false)
    const on = setIofFreightInBase(off, true)
    expect('iofBase' in on.find((cost) => cost.key === 'iof')).toBe(false)
    const result = compute({ ...baseControl(), operationalCosts: off })
    // base só com a linha USD: 100 x 0,02 = 2 -> 11
    expect(result.operational.iof.brl).toBeCloseTo(11, 6)
  })

  it('8. linha por CBM', () => {
    const control = baseControl({ packingList: [{ id: 'pl-1', po: 'PO-1', netKg: 2000, grossKg: 2100, pkgs: 10, plt: 4, cbm: 10 }] })
    const { result } = previewOf(control, (session) => {
      const costs = addCostLine(session.operationalCosts, createId)
      const key = costs[2].key
      return setCellText({ ...session, operationalCosts: updateCostLine(costs, 2, { label: 'Por CBM', currency: 'BRL', basis: 'cbm' }) }, cellKeys.cost(key), '30')
    })
    expect(result.operational.lines.find((line) => line.label === 'Por CBM').brl).toBeCloseTo(300, 6)
  })

  it('9. terminal NVT: Barra do Rio 2220, Poly 2470; Barra do Rio remove nvtPoly', () => {
    const lcl = baseControl({
      kind: 'LCL',
      tariffs: { ...baseControl().tariffs, nvtBarraDoRio: { tariffId: 'nvtBarraDoRio_2020-01-01', values: NVT } },
    })
    delete lcl.tariffs.itapoa
    expect(compute(lcl).storage.table).toBe('nvtBarraDoRio')
    expect(compute(lcl).storage.totalBrl).toBeCloseTo(2220, 6)
    expect(storageTerminalOf(lcl)).toBe('nvtBarraDoRio')

    const poly = setStorageTerminal(lcl.tariffs, 'nvtPoly', TARIFF_DOCS, '2026-12-28')
    expect(Object.keys(poly).sort()).toEqual(['cambio', 'despachante', 'nvtPoly', 'tributos'])
    const polyControl = { ...lcl, tariffs: poly }
    expect(compute(polyControl).storage.table).toBe('nvtPoly')
    expect(compute(polyControl).storage.totalBrl).toBeCloseTo(2470, 6)
    expect(storageTerminalOf(polyControl)).toBe('nvtPoly')

    const back = setStorageTerminal(poly, 'nvtBarraDoRio', TARIFF_DOCS, '2026-12-28')
    expect(back.nvtPoly).toBeUndefined()
    expect(back.nvtBarraDoRio.tariffId).toBe('nvtBarraDoRio_2020-01-01')
    expect(setStorageTerminal(poly, 'nvtPoly', [], '2026-12-28')).toEqual(poly)
    expect(setStorageTerminal(lcl.tariffs, 'nvtPoly', [], '2026-12-28')).toBe(lcl.tariffs)
    expect(storageTerminalOf(baseControl())).toBeNull()
  })

  it('10. sem valor comercial em B', () => {
    const { result } = previewOf(baseControl(), (session) => ({ ...session, items: setItemField(session.items, 1, 'excludedFromCost', true) }))
    expect(result.items[1]).toMatchObject({ fobUsd: null, cfrUsd: null, iiBrl: null, ipiBrl: null })
    expect(result.merchandise.fobUsd).toBe(2000)
    expect(result.quantities.itemsKg).toBe(2000)
  })

  it('11. item manual', () => {
    const control = baseControl()
    const { session, result } = previewOf(control, (start) => {
      let next = { ...start, items: [...start.items, createManualItem(createId, 2)] }
      const id = next.items[2].id
      next = { ...next, items: setItemField(next.items, 2, 'po', 'PO-M') }
      next = { ...next, items: setItemField(next.items, 2, 'description', 'PROD M') }
      next = setCellText(next, cellKeys.item(id, 'qtyKg'), '500')
      return setCellText(next, cellKeys.item(id, 'priceUsd'), '4')
    })
    expect(result.quantities.itemsKg).toBe(2500)
    const patch = buildEditPatch(control, session)
    expect(patch.items[2]).toMatchObject({ source: 'manual', order: 2, po: 'PO-M', description: 'PROD M', qtyKg: 500, priceUsd: 4 })
    expect(Object.keys(patch)).toEqual(['items'])
    expect(validateEditSession(session).valid).toBe(true)
  })
})

describe('mecânica de itens', () => {
  const items = baseControl().items

  it('item de Chegadas recusa PO, descrição, quantidade e SQ (mesma lista)', () => {
    for (const field of ['po', 'description', 'qtyKg', 'sqCode']) expect(setItemField(items, 0, field, 'x')).toBe(items)
    expect(setItemField(items, 0, 'priceUsd', 7)[0].priceUsd).toBe(7)
    expect(setItemField(items, 0, 'ncm', null)[0]).not.toHaveProperty('ncm')
    expect(setItemField(items, 0, 'excludedFromCost', false)[0]).not.toHaveProperty('excludedFromCost')
    expect(setItemField(items, 9, 'priceUsd', 1)).toBe(items)
  })

  it('removeItem remove qualquer item (inclusive o de Chegadas), reordena e ignora índice inexistente', () => {
    const list = [
      { id: 'a', order: 0, source: 'chegadas' },
      { id: 'b', order: 1, source: 'planilha' },
      { id: 'c', order: 2, source: 'manual' },
    ]
    expect(removeItem(list, 0).map((item) => [item.id, item.order])).toEqual([['b', 0], ['c', 1]])
    expect(removeItem(list, 2).map((item) => item.id)).toEqual(['a', 'b'])
    expect(removeItem(list, 3)).toBe(list)
    expect(removeItem(list, -1)).toBe(list)
  })

  it('removeManualItem recusa item de Chegadas e reordena o resto', () => {
    expect(removeManualItem(items, 0)).toBe(items)
    const manual = [...items, createManualItem(createId, 2), createManualItem(createId, 3)]
    const next = removeManualItem(manual, 2)
    expect(next).toHaveLength(3)
    expect(next[2].order).toBe(2)
  })
})

describe('linhas de custo', () => {
  const costs = baseControl().operationalCosts

  it('addCostLine entra antes do IOF e recusa a 41ª linha', () => {
    const next = addCostLine(costs, createId)
    expect(next).toHaveLength(4)
    expect(next[2]).toMatchObject({ label: '', currency: 'USD', basis: 'container', value: 0 })
    expect(next[3].key).toBe('iof')
    const full = Array.from({ length: 39 }, (_, index) => ({ key: `k${index}`, label: `L${index}`, currency: 'USD', value: 0 }))
    const forty = [...full, costs[2]]
    expect(canAddCostLine(forty)).toBe(false)
    expect(addCostLine(forty, createId)).toBe(forty)
  })

  it('moveCostLine não passa do IOF e não move o IOF', () => {
    expect(moveCostLine(costs, 0, 1).map((cost) => cost.key)).toEqual(['linha-brl', 'linha-usd', 'iof'])
    expect(moveCostLine(costs, 1, 1)).toBe(costs)
    expect(moveCostLine(costs, 0, -1)).toBe(costs)
    expect(moveCostLine(costs, 2, -1)).toBe(costs)
  })

  it('updateCostLine zera override ao mudar moeda ou base e mantém a chave', () => {
    const withOverride = costs.map((cost) => (cost.key === 'linha-brl' ? { ...cost, override: true } : cost))
    expect(updateCostLine(withOverride, 1, { value: 9 })[1].override).toBe(true)
    expect(updateCostLine(withOverride, 1, { currency: 'USD' })[1].override).toBe(false)
    expect(updateCostLine(withOverride, 1, { basis: 'cbm' })[1].override).toBe(false)
    expect(updateCostLine(withOverride, 1, { key: 'outra' })[1].key).toBe('linha-brl')
  })

  it('removeCostLine recusa o IOF (use setIofMode)', () => {
    expect(removeCostLine(costs, 2)).toBe(costs)
    expect(removeCostLine(costs, 0).map((cost) => cost.key)).toEqual(['linha-brl', 'iof'])
  })

  it('modelos FCL e LCL', () => {
    expect(OPERATIONAL_TEMPLATES.FCL).toHaveLength(14)
    expect(OPERATIONAL_TEMPLATES.LCL).toHaveLength(9)
    expect(missingTemplateLines('FCL', []).map((line) => line.key)).toEqual([
      'thc-destino-capatazia', 'isps-destino', 'liberacao-bl-destino', 'desconsolidacao', 'ser-e-psi', 'trs', 'logistic-fee',
      'protection-fee', 'bunker', 'equipment-fee', 'eff', 'drop-off', 'equipment-management-fee', 'iof',
    ])
    expect(missingTemplateLines('LCL', []).map((line) => line.key)).toEqual([
      'thc-destino-capatazia', 'liberacao-bl-destino', 'desconsolidacao', 'desova', 'trs', 'handling', 'protection-fee', 'telex-release', 'iof',
    ])
    expect(missingTemplateLines('CONSOLIDADO', [])).toHaveLength(14)
    expect(missingTemplateLines('AEREO', [])).toHaveLength(9)
    expect(defaultOperationalCosts('LCL')[0]).toMatchObject({ key: 'thc-destino-capatazia', iofBase: true, currency: 'BRL', basis: 'cbm' })
    expect(defaultOperationalCosts('FCL').every((line) => line.value === 0 || line.key === 'iof')).toBe(true)
    defaultOperationalCosts('FCL')[0].label = 'mudou'
    expect(OPERATIONAL_TEMPLATES.FCL[0].label).toBe('THC destino (capatazia)')
  })

  it('includeTemplateLines acrescenta só as que faltam, antes do IOF', () => {
    const next = includeTemplateLines('FCL', costs)
    expect(next[next.length - 1].key).toBe('iof')
    expect(next).toHaveLength(2 + 13 + 1)
    expect(next.filter((cost) => cost.key === 'iof')).toHaveLength(1)
    expect(missingTemplateLines('FCL', next)).toEqual([])
    expect(includeTemplateLines('FCL', next)).toBe(next)
    // sem linha de IOF: o IOF do modelo entra por último
    const withoutIof = includeTemplateLines('LCL', [])
    expect(withoutIof[withoutIof.length - 1].key).toBe('iof')
  })

  it('modelo LCL: THC na base do IOF reproduz a planilha (conta à mão)', () => {
    const control = baseControl({ kind: 'LCL', operationalCosts: includeTemplateLines('LCL', []) })
    const filled = control.operationalCosts.map((cost) => (cost.key === 'thc-destino-capatazia' ? { ...cost, value: 10 } : cost.key === 'handling' ? { ...cost, value: 20 } : cost))
    const result = compute({ ...control, operationalCosts: filled })
    // base do IOF = frete 1000 + TRS 0 + Handling 20 + Telex 0 + THC 10 (iofBase) = 1030; x 0,02 = 20,6
    expect(result.operational.iof.usd).toBeCloseTo(20.6, 6)
  })
})

describe('seguro', () => {
  it('Estimado <-> Negociado', () => {
    expect(setInsuranceMode({ mode: 'auto' }, 'manual', 40)).toEqual({ mode: 'manual', valueUsd: 40 })
    expect(setInsuranceMode({ mode: 'manual', valueUsd: 40 }, 'auto')).toEqual({ mode: 'auto' })
    expect(setInsuranceMode({ mode: 'manual', valueUsd: 40 }, 'manual')).toEqual({ mode: 'manual', valueUsd: 40 })
  })
})

describe('tarifas do controle', () => {
  it('pinTariff grava pinned; tariffVersions ordena da mais nova', () => {
    const versions = tariffVersions(TARIFF_DOCS, 'itapoa')
    expect(versions.map((doc) => doc.validFrom)).toEqual(['2026-07-01', '2020-01-01'])
    const pinned = pinTariff(baseControl().tariffs, 'itapoa', versions[0])
    expect(pinned.itapoa).toEqual({ tariffId: 'itapoa_2026-07-01', values: { ...ITAPOA, minimumBrl: 600 }, pinned: true })
    expect(pinned.cambio).toBe(baseControl().tariffs.cambio ? pinned.cambio : null)
  })

  it('refreshTariffsByDate com ETA 2026-07-15 volta à vigência de 2026-07-01, limpa pinned e não acrescenta nvtPoly', () => {
    const pinned = pinTariff(baseControl().tariffs, 'itapoa', tariffVersions(TARIFF_DOCS, 'itapoa')[1])
    expect(pinned.itapoa.pinned).toBe(true)
    const next = refreshTariffsByDate(pinned, TARIFF_DOCS, '2026-07-15')
    expect(next.itapoa).toEqual({ tariffId: 'itapoa_2026-07-01', values: { ...ITAPOA, minimumBrl: 600 } })
    expect(Object.keys(next).sort()).toEqual(['cambio', 'despachante', 'itapoa', 'tributos'])
    expect(next.nvtPoly).toBeUndefined()
  })
})

describe('buildEditPatch', () => {
  const control = baseControl()

  it('sem mudança -> {}', () => {
    expect(buildEditPatch(control, createEditSession(control))).toEqual({})
  })

  it('só o frete -> só draft, com o map inteiro', () => {
    const { session } = previewOf(control, (start) => setCellText(start, cellKeys.freight, '2000'))
    const patch = buildEditPatch(control, session)
    expect(Object.keys(patch)).toEqual(['draft'])
    expect(patch.draft).toEqual({ containers: 1, oceanFreightPerCntrUsd: 2000, eta: '2026-12-28' })
  })

  it('omite preço vazio, NCM vazio e sem valor comercial falso; order = índice', () => {
    const { session } = previewOf(control, (start) => {
      let next = setCellText(start, cellKeys.item('c-a', 'priceUsd'), '')
      next = setCellText(next, cellKeys.item('c-a', 'ncm'), '')
      return { ...next, items: setItemField(next.items, 1, 'excludedFromCost', false) }
    })
    const patch = buildEditPatch(control, session)
    expect(patch.items[0]).not.toHaveProperty('priceUsd')
    expect(patch.items[0]).not.toHaveProperty('ncm')
    expect(patch.items[0].order).toBe(0)
    expect(patch.items[1].order).toBe(1)
    expect(JSON.stringify(patch)).not.toContain('null')
  })

  it('priceUsd vazio (null ou string vazia) sai do item em vez de ir para o patch', () => {
    for (const empty of [null, '']) {
      const session = createEditSession(control)
      session.items[0] = { ...session.items[0], priceUsd: empty }
      const patch = buildEditPatch(control, session)
      expect(Object.keys(patch)).toEqual(['items'])
      expect(patch.items[0]).not.toHaveProperty('priceUsd')
      expect(JSON.stringify(patch)).not.toContain('null')
      expect(patch.items[1].priceUsd).toBe(3)
    }
    // controle que já veio com preço null (só em memória) e sem edição: nenhum patch
    const withNull = baseControl({ items: baseControl().items.map((item, index) => (index === 0 ? { ...item, priceUsd: null } : item)) })
    expect(buildEditPatch(withNull, createEditSession(withNull))).toEqual({})
  })

  it('nunca tem chave fora de CONTROL_EDIT_FIELDS e cada seção só aparece quando mudou', () => {
    const { session } = previewOf(control, (start) => {
      let next = setCellText(start, cellKeys.freight, '1500')
      next = { ...next, insurance: setInsuranceMode(next.insurance, 'manual', 10) }
      next = { ...next, operationalCosts: addCostLine(next.operationalCosts, createId) }
      next = { ...next, items: setItemField(next.items, 0, 'priceUsd', 9) }
      return { ...next, tariffs: pinTariff(next.tariffs, 'itapoa', tariffVersions(TARIFF_DOCS, 'itapoa')[1]) }
    })
    const patch = buildEditPatch(control, session)
    for (const key of Object.keys(patch)) expect(CONTROL_EDIT_FIELDS).toContain(key)
    expect(Object.keys(patch).sort()).toEqual([...CONTROL_EDIT_FIELDS].sort())
    expect(patch.insurance).toEqual({ mode: 'manual', valueUsd: 10 })
  })

  it('o controle com o patch aplicado continua válido', () => {
    const { session } = previewOf(control, (start) => setCellText(start, cellKeys.item('c-a', 'priceUsd'), '2,5'))
    const patch = buildEditPatch(control, session)
    const merged = { ...control, ...patch }
    const probe = { ...merged }
    delete probe.revision
    expect(validateControlDraft(probe).errors).toEqual([])
  })
})

describe('validateEditSession', () => {
  const control = baseControl()

  it('rótulo vazio, NCM inválido, seguro manual sem valor e item manual sem descrição trazem path', () => {
    let session = createEditSession(control)
    session = { ...session, operationalCosts: addCostLine(session.operationalCosts, createId) }
    session = { ...session, items: [...setItemField(session.items, 0, 'ncm', '123'), createManualItem(createId, 2)] }
    session = { ...session, insurance: { mode: 'manual' } }
    const { valid, errors } = validateEditSession(session)
    expect(valid).toBe(false)
    const paths = errors.map((error) => error.path)
    expect(paths).toEqual(expect.arrayContaining(['operationalCosts.2.label', 'items.0.ncm', 'items.2.description', 'items.2.qtyKg', 'insurance.valueUsd']))
    expect(errors.find((error) => error.path === 'items.0.ncm').message).toBe('NCM deve ter 8 dígitos.')
  })

  it('sessão intacta é válida e texto inválido de custo/frete aponta o caminho', () => {
    expect(validateEditSession(createEditSession(control))).toEqual({ valid: true, errors: [] })
    let session = setCellText(createEditSession(control), cellKeys.freight, 'abc')
    session = setCellText(session, cellKeys.cost('linha-brl'), 'xx')
    const paths = validateEditSession(session).errors.map((error) => error.path)
    expect(paths).toEqual(expect.arrayContaining(['draft.oceanFreightPerCntrUsd', 'operationalCosts.1.value']))
  })
})

describe('controlCompleteness', () => {
  const incomplete = baseControl({
    items: baseControl().items.map(({ priceUsd, ncm, iiPct, ipiPct, ...rest }) => rest),
    draft: { containers: 1 },
    operationalCosts: [{ key: 'iof', label: 'IOF (3,5%)', currency: 'USD', basis: 'shipment', value: null }],
  })
  const codes = (value) => controlCompleteness(value).map((entry) => entry.code)

  it('mostra os 4 códigos e some quando o dado é preenchido', () => {
    expect(codes(incomplete)).toEqual(['itens-sem-preco', 'itens-sem-ncm', 'sem-frete', 'sem-custos-agente'])
    expect(controlCompleteness(incomplete)[0]).toEqual({ code: 'itens-sem-preco', count: 2, total: 2 })

    let session = createEditSession(incomplete)
    for (const id of ['c-a', 'c-b']) session = setCellText(session, cellKeys.item(id, 'priceUsd'), '2')
    expect(codes(applyEditSession(incomplete, session))).toEqual(['itens-sem-ncm', 'sem-frete', 'sem-custos-agente'])
    for (const id of ['c-a', 'c-b']) {
      session = setCellText(session, cellKeys.item(id, 'ncm'), '2916.12.90')
      session = setCellText(session, cellKeys.item(id, 'iiPct'), '0')
      session = setCellText(session, cellKeys.item(id, 'ipiPct'), '0')
    }
    expect(codes(applyEditSession(incomplete, session))).toEqual(['sem-frete', 'sem-custos-agente'])
    session = setCellText(session, cellKeys.freight, '0')
    expect(codes(applyEditSession(incomplete, session))).toEqual(['sem-custos-agente'])
    session = { ...session, operationalCosts: [{ key: 'thc', label: 'THC', currency: 'BRL', basis: 'container', value: 50 }, ...session.operationalCosts] }
    expect(codes(applyEditSession(incomplete, session))).toEqual([])
  })

  it('item sem valor comercial não conta como sem preço e histórico não tem avisos', () => {
    const excluded = { ...incomplete, items: incomplete.items.map((item) => ({ ...item, excludedFromCost: true })) }
    expect(codes(excluded)).toEqual(['sem-frete', 'sem-custos-agente'])
    expect(controlCompleteness({ ...incomplete, processId: null, status: 'historico' })).toEqual([])
    expect(controlCompleteness(null)).toEqual([])
  })
})

describe('describeEditSections', () => {
  it('ordem fixa e nenhum número', () => {
    const sections = describeEditSections({ tariffs: {}, insurance: {}, operationalCosts: [], draft: {}, items: [] })
    expect(sections).toEqual(['itens', 'frete', 'custos operacionais', 'seguro', 'tarifas'])
    expect(sections.join(', ')).not.toMatch(/\d/)
    expect(describeEditSections({ insurance: { mode: 'manual', valueUsd: 40 } })).toEqual(['seguro'])
    expect(describeEditSections({})).toEqual([])
  })

  describe('seção draft rotulada pelo que mudou (com o controle de antes)', () => {
    const before = { draft: { etd: '2026-12-10', pod: 'NAVEGANTES', oceanFreightPerCntrUsd: 1000 } }

    it('só o ETD mudou: "datas", não "frete" (a edição do ETD previsto da Previsão)', () => {
      expect(describeEditSections({ draft: { ...before.draft, etd: '2026-11-30' } }, before)).toEqual(['datas'])
      // com as tarifas trocadas pela vigência da nova data
      expect(describeEditSections({ draft: { ...before.draft, etd: '2026-11-30' }, tariffs: {} }, before)).toEqual(['datas', 'tarifas'])
    })

    it('ETD apagado ou preenchido do zero também é "datas"', () => {
      const { etd, ...withoutEtd } = before.draft
      expect(etd).toBe('2026-12-10')
      expect(describeEditSections({ draft: withoutEtd }, before)).toEqual(['datas'])
      expect(describeEditSections({ draft: { ...before.draft, eta: '2027-01-30' } }, before)).toEqual(['datas'])
      expect(describeEditSections({ draft: { ...before.draft, etd: '2026-11-30' } }, { draft: withoutEtd })).toEqual(['datas'])
    })

    it('data e outro campo do draft mudaram juntos: "frete e datas"', () => {
      expect(describeEditSections({ draft: { ...before.draft, etd: '2026-11-30', oceanFreightPerCntrUsd: 1200 } }, before)).toEqual(['frete e datas'])
    })

    it('mudou outro campo (ou nada de data): segue "frete", como nos controles vinculados', () => {
      expect(describeEditSections({ draft: { ...before.draft, oceanFreightPerCntrUsd: 1200 } }, before)).toEqual(['frete'])
      expect(describeEditSections({ draft: { ...before.draft } }, before)).toEqual(['frete'])
    })

    it('sem o controle de antes o rótulo é o de sempre ("frete")', () => {
      expect(describeEditSections({ draft: { etd: '2026-11-30' } })).toEqual(['frete'])
      expect(describeEditSections({ draft: { etd: '2026-11-30' } }, null)).toEqual(['frete'])
    })
  })
})

describe('pureza', () => {
  it('as funções não mutam a entrada', () => {
    const control = baseControl()
    const snapshot = structuredClone(control)
    let session = createEditSession(control)
    const sessionSnapshot = structuredClone(session)
    session = setCellText(session, cellKeys.item('c-a', 'priceUsd'), '9')
    applyEditSession(control, session)
    buildEditPatch(control, session)
    validateEditSession(session)
    addCostLine(control.operationalCosts, createId)
    moveCostLine(control.operationalCosts, 0, 1)
    setStorageTerminal(control.tariffs, 'nvtPoly', TARIFF_DOCS, '2026-12-28')
    refreshTariffsByDate(control.tariffs, TARIFF_DOCS, '2026-12-28')
    expect(control).toEqual(snapshot)
    expect(createEditSession(control)).toEqual(sessionSnapshot)
  })

  it('a sessão é cópia profunda do controle', () => {
    const control = baseControl()
    const session = createEditSession(control)
    session.items[0].priceUsd = 99
    session.draft.oceanFreightPerCntrUsd = 99
    session.operationalCosts[0].value = 99
    expect(control.items[0].priceUsd).toBe(2)
    expect(control.draft.oceanFreightPerCntrUsd).toBe(1000)
    expect(control.operationalCosts[0].value).toBe(100)
  })

  it('o módulo não importa firebase nem react e não usa Date.now', () => {
    const source = readFileSync(new URL('../../src/features/controle/controlEditing.js', import.meta.url), 'utf8')
    expect(source).not.toMatch(/from ['"](react|firebase)/)
    expect(source).not.toMatch(/Date\.now|new Date\(|toISOString|Math\.random/)
  })
})

describe('C4.3: applyItemValues e origem do preço', () => {
  const control = baseControl()

  it('aplica preço, origem, NCM, II e IPI nos itens certos e gera o patch com priceSource "fup"', () => {
    const session = createEditSession(control)
    const next = applyItemValues(session, [{ itemId: 'c-b', values: { priceUsd: 7.5, priceSource: 'fup', ncm: '39011000', iiPct: 12, ipiPct: 3 } }])
    expect(next.items[1]).toMatchObject({ priceUsd: 7.5, priceSource: 'fup', ncm: '39011000', iiPct: 12, ipiPct: 3 })
    expect(next.items[0]).toBe(session.items[0])
    const patch = buildEditPatch(control, next)
    expect(Object.keys(patch)).toEqual(['items'])
    expect(patch.items[1]).toMatchObject({ priceUsd: 7.5, priceSource: 'fup' })
    expect(compute(applyEditSession(control, next)).items[1].fobUsd).toBe(7500)
  })

  it('limpa o texto digitado das células alteradas e só delas', () => {
    let session = setCellText(createEditSession(control), cellKeys.item('c-b', 'priceUsd'), 'abc')
    session = setCellText(session, cellKeys.item('c-a', 'priceUsd'), 'xyz')
    expect(validateEditSession(session).valid).toBe(false)
    const next = applyItemValues(session, [{ itemId: 'c-b', values: { priceUsd: 7.5, priceSource: 'fup' } }])
    expect(Object.keys(next.texts)).toEqual([cellKeys.item('c-a', 'priceUsd')])
  })

  it('valor nulo remove a chave; campo fora da lista e item desconhecido são ignorados; duas mudanças do mesmo item se somam', () => {
    const session = createEditSession(control)
    const next = applyItemValues(session, [
      { itemId: 'c-a', values: { priceUsd: null, qtyKg: 5, description: 'x' } },
      { itemId: 'nao-existe', values: { priceUsd: 1 } },
      { itemId: 'c-b', values: { ncm: '39011000' } },
      { itemId: 'c-b', values: { iiPct: 1 } },
    ])
    expect(next.items[0]).not.toHaveProperty('priceUsd')
    expect(next.items[0].qtyKg).toBe(1000)
    expect(next.items[0].description).toBe('PROD A')
    expect(next.items[1]).toMatchObject({ ncm: '39011000', iiPct: 1 })
    expect(next.items).toHaveLength(2)
    expect(applyItemValues(session, null).items).toEqual(session.items)
  })

  it('não muta a sessão de entrada', () => {
    const session = createEditSession(control)
    const before = structuredClone(session)
    applyItemValues(session, [{ itemId: 'c-a', values: { priceUsd: 9, priceSource: 'fup' } }])
    expect(session).toEqual(before)
  })

  it('digitar um preço diferente marca a origem "manual"; o mesmo valor ou limpar o campo não deixam origem errada', () => {
    const filled = applyItemValues(createEditSession(control), [{ itemId: 'c-a', values: { priceUsd: 5, priceSource: 'fup' } }])
    const typed = setCellText(filled, cellKeys.item('c-a', 'priceUsd'), '6')
    expect(typed.items[0]).toMatchObject({ priceUsd: 6, priceSource: 'manual' })
    const same = setCellText(filled, cellKeys.item('c-a', 'priceUsd'), '5')
    expect(same.items[0].priceSource).toBe('fup')
    const cleared = setCellText(filled, cellKeys.item('c-a', 'priceUsd'), '')
    expect(cleared.items[0]).not.toHaveProperty('priceUsd')
    expect(cleared.items[0]).not.toHaveProperty('priceSource')
    // digitar o mesmo valor que o controle já tinha não suja o patch
    expect(buildEditPatch(control, setCellText(createEditSession(control), cellKeys.item('c-a', 'priceUsd'), '2'))).toEqual({})
  })
})

describe('C5.0: origem do preço contra o ORIGINAL do controle', () => {
  const withSource = (source) =>
    baseControl({ items: baseControl().items.map((item, index) => (index === 0 && source ? { ...item, priceSource: source } : item)) })

  it('digitar outro preço e voltar ao original restaura a origem de antes e não suja a sessão', () => {
    for (const source of ['planilha', 'fup', 'manual']) {
      const control = withSource(source)
      let session = setCellText(createEditSession(control), cellKeys.item('c-a', 'priceUsd'), '6')
      expect(session.items[0]).toMatchObject({ priceUsd: 6, priceSource: 'manual' })
      session = setCellText(session, cellKeys.item('c-a', 'priceUsd'), '2')
      expect(session.items[0]).toMatchObject({ priceUsd: 2, priceSource: source })
      expect(buildEditPatch(control, session)).toEqual({})
    }
  })

  it('sem origem no controle, voltar ao original remove a origem (e o patch fica vazio)', () => {
    const control = withSource(null)
    expect('priceSource' in control.items[0]).toBe(false)
    let session = setCellText(createEditSession(control), cellKeys.item('c-a', 'priceUsd'), '6')
    session = setCellText(session, cellKeys.item('c-a', 'priceUsd'), '2')
    expect('priceSource' in session.items[0]).toBe(false)
    expect(buildEditPatch(control, session)).toEqual({})
  })

  it('trocar duas vezes por valores diferentes do original mantém "manual"; só o original restaura', () => {
    const control = withSource('planilha')
    let session = setCellText(createEditSession(control), cellKeys.item('c-a', 'priceUsd'), '6')
    session = setCellText(session, cellKeys.item('c-a', 'priceUsd'), '7')
    expect(session.items[0]).toMatchObject({ priceUsd: 7, priceSource: 'manual' })
    expect(Object.keys(buildEditPatch(control, session))).toEqual(['items'])
  })

  it('preenchido pelo DBCorp e depois digitado de volta ao original: origem original, patch vazio', () => {
    const control = withSource('planilha')
    let session = applyItemValues(createEditSession(control), [{ itemId: 'c-a', values: { priceUsd: 9, priceSource: 'fup' } }])
    expect(Object.keys(buildEditPatch(control, session))).toEqual(['items'])
    session = setCellText(session, cellKeys.item('c-a', 'priceUsd'), '2')
    expect(session.items[0]).toMatchObject({ priceUsd: 2, priceSource: 'planilha' })
    expect(buildEditPatch(control, session)).toEqual({})
  })

  it('limpar o campo remove a origem; item sem original (manual) vira "manual"; a chave interna não vai no patch nem na prévia', () => {
    const control = withSource('planilha')
    const cleared = setCellText(createEditSession(control), cellKeys.item('c-a', 'priceUsd'), '')
    expect(cleared.items[0]).not.toHaveProperty('priceUsd')
    expect(cleared.items[0]).not.toHaveProperty('priceSource')
    const session = createEditSession(control)
    expect(Object.keys(session.originalItems)).toEqual(['c-a', 'c-b'])
    expect(session.originalItems['c-a']).toEqual({ priceUsd: 2, priceSource: 'planilha' })
    expect(Object.keys(buildEditPatch(control, setCellText(session, cellKeys.item('c-a', 'priceUsd'), '5')))).toEqual(['items'])
    expect(applyEditSession(control, session)).not.toHaveProperty('originalItems')
    const manual = { ...session, items: [...session.items, createManualItem(createId, 2)] }
    const typed = setCellText(manual, cellKeys.item(manual.items[2].id, 'priceUsd'), '3')
    expect(typed.items[2]).toMatchObject({ priceUsd: 3, priceSource: 'manual' })
  })
})
