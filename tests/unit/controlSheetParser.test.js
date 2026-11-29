// Leitor de aba da planilha (C2): 100% sintetico. As abas sao montadas aqui, celula a celula, com nomes ficticios.
import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { computeControl } from '../../src/features/controle/controlEngine.js'
import { validateControlDraft } from '../../src/features/controle/controlModel.js'
import { isControlSheetName, parseControlSheet } from '../../src/features/controle/controlSheetParser.js'

const dateFromSerial = (serial) => XLSX.SSF.parse_date_code(serial)
// Serial do Excel para uma data (1900 date system).
const serial = (year, month, day) => (Date.UTC(year, month - 1, day) - Date.UTC(1899, 11, 30)) / 86400000

// Monta o leitor de celula a partir de um mapa { A1: valor | { v, f } }.
function reader(map) {
  return (address) => {
    const entry = map[address]
    if (entry === undefined) return undefined
    return typeof entry === 'object' && entry !== null && ('v' in entry || 'f' in entry) ? entry : { v: entry }
  }
}

const TARIFF_DOCS = [
  { table: 'cambio', validFrom: '2020-01-01', values: { ptaxMarginPct: 10 } },
  { table: 'tributos', validFrom: '2020-01-01', values: { pisPct: 2, cofinsPct: 10, afrmmPct: 10, ceFeeBrl: 20, insurancePct: 0.02, iofPct: 3.5 } },
  { table: 'itapoa', validFrom: '2020-01-01', values: { storagePctCif: 1, minimumBrl: 500, containerPickupBrl: 100, weighingBrl: 50 } },
  { table: 'itapoaDg', validFrom: '2020-01-01', values: { storagePctCif: 2, minimumBrl: 900, containerPickupBrl: 200, weighingBrl: 80 } },
  { table: 'despachante', validFrom: '2020-01-01', values: { brokerFeeBrl: 1000, siscomexMinBrl: 100 } },
  {
    table: 'nvtBarraDoRio',
    validFrom: '2020-01-01',
    values: {
      storagePctCif: 1, minimumBrl: 800, storageInsurancePctCif: 0.5, storageInsuranceMinBrl: 200, primaryZoneBrl: 1000,
      adminFeePerHblBrl: 100, weighingInOutPerHblBrl: 10, lclLoadingPerHblBrl: 20, emptyReturnWashPerHblBrl: 30,
      pickingPerPalletBrl: 5, washingPerHblBrl: 40, imoFactor: 2.5,
    },
  },
]

// Aba FCL sintetica: 2 itens + 1 sem valor comercial, packing de 2 linhas, 2 contêineres, PTAX 5 (+10% = 5,5).
function fclSheet(overrides = {}) {
  return {
    Y8: { v: 100, f: 'AD30' },
    AD2: 5,
    AC7: { v: 5.5, f: 'AD2*1.1' },
    V8: 1000,
    V9: 400,
    V12: 'FOB',
    R15: 'ITAPOA',
    T15: serial(2026, 1, 1),
    U15: serial(2026, 12, 31),
    V15: serial(2027, 2, 9),
    S16: 2100,
    V16: 40,
    W16: { v: 2, f: 'ROUNDUP(V16/56, 0)' },
    Q17: 'ACME TESTE 001-26',
    // itens
    A2: 1001, B2: serial(2026, 1, 15), C2: 'PO-A', D2: 'SQ-1', E2: 'Item A', F2: '29000000', G2: 0.05, H2: 0.1, I2: 1000, J2: 2, K2: 2000, L2: 2500, M2: 1250, N2: 687.5, O2: 15.653,
    A3: 1002, C3: 'PO-B', D3: 'SQ-2', E3: 'Item B', F3: '39000000', G3: 0.0325, H3: 0, I3: 1000, J3: 3, K3: 3000, L3: 3500, M3: 0, N3: 0, O3: 19.403,
    A4: 1003, C4: 'PO-C', D4: 'SQ-3', E4: 'Amostra', F4: '38000000', G4: 0, H4: 0, I4: 500, K4: '',
    // packing
    Q18: 'PO-A', R18: 1000, S18: 1050, T18: 10, U18: 2, V18: 20,
    Q19: 'PO-B', R19: 1000, S19: 1050, T19: 10, U19: 2, V19: 20,
    // custos
    W4: 0.02, W5: 0.1,
    AA9: 'THC DESTINO (CAPATAZIA)', AB9: { v: 800, f: 'S13' }, AD9: { v: 800, f: 'S13' },
    AA10: 'ISPS (DESTINO)', AB10: 100, AC10: { v: 5.5, f: '$AC$7' }, AD10: { v: 1100, f: 'AB10*$W$16*AC10' },
    AA11: 'LIBERAÇÃO BL (DESTINO)', AB11: 50, AD11: { v: 100, f: 'AB11*$W$16' },
    AA12: 'DESCONSOLIDAÇÃO', AB12: 10, AC12: { v: 5.5, f: '$AC$7' }, AD12: { v: 55, f: 'AB12*AC12' },
    AA13: 'SER E PSI', AB13: 70, AD13: { v: 70, f: 'AB13' },
    AA14: 'TRS', AB14: 3, AD14: { v: 120, f: 'AB14*V16' },
    AA15: 'Logistic Fee', AB15: 7, AD15: 999,
    AA16: 'Desova', AD16: { v: 0, f: 'AB16*$W$16' },
    AA22: 'Seguro Internacional', AB22: 0.0002, AC22: { v: 5.5, f: '$AC$7' }, AD22: { v: 165, f: '(AD4+AD5)*AB22*AC22' },
    AA23: 'IOF (3,5%)', AB23: { v: 7, f: '(AB10+AB11+AB8)*0.035' }, AC23: { v: 5.5, f: '$AC$7' }, AD23: 38.5,
    AA26: 'ARMAZENAGEM (1º Periodo: 5 dias)', AB27: 0.01, AF27: 500, AC28: 100, AC29: 50,
    AC33: 0.1, AD34: 20, AD38: 1000, AD39: 100,
    // esperados
    Y2: 1250, Y3: 687.5, Y4: 600, Y5: 3000, Y6: 520, Y7: 6536, Y8_: 0, Y9: 1100, Y11: 4.4, Y13: 0.88,
    AD4: 25000, AD5: 5000, AD30: 650, AD35: 520, AD40: 1100,
    ...overrides,
  }
}

function parse(map, sheetName = 'TESTE001-26', tariffDocs = TARIFF_DOCS) {
  return parseControlSheet({ sheetName, cell: reader(map), dateFromSerial, tariffDocs })
}

describe('isControlSheetName', () => {
  it('recusa as 4 abas que nao sao controle', () => {
    for (const name of ['Modelo FCL', 'Modelo LCL', 'PRAZOS', 'LAVAÇÃO']) expect(isControlSheetName(name)).toBe(false)
    expect(isControlSheetName('TESTE001-26')).toBe(true)
  })
})

describe('layout e tipo', () => {
  it('Y8 = AD37 -> LCL; senao FCL', () => {
    expect(parse(fclSheet()).layout).toBe('FCL')
    expect(parse(fclSheet({ Y8: { v: 1, f: 'AD37' } })).layout).toBe('LCL')
  })

  it('as 4 regras de tipo', () => {
    const lcl = fclSheet({ Y8: { v: 1, f: 'AD37' } })
    expect(parse(lcl, 'TESTE-AIR01-26').control.kind).toBe('AEREO')
    expect(parse(lcl, 'TESTE-LCL01-26').control.kind).toBe('LCL')
    expect(parse(fclSheet(), 'CN903-26').control.kind).toBe('CONSOLIDADO')
    expect(parse(fclSheet(), 'DG904-26').control.kind).toBe('CONSOLIDADO')
    expect(parse(fclSheet(), 'TESTE001-26').control.kind).toBe('FCL')
    // so CN/DG seguidos de digito: "CNX" nao e consolidado
    expect(parse(fclSheet(), 'CNX-26').control.kind).toBe('FCL')
  })
})

describe('campos basicos e datas', () => {
  const { control, id } = parse(fclSheet())

  it('referencia, historico, origem e id', () => {
    expect(control.processRef).toBe('ACME TESTE 001-26')
    expect(control).toMatchObject({ status: 'historico', processId: null, source: 'planilha', sheetName: 'TESTE001-26', incoterm: 'FOB', pod: 'ITAPOA', schemaVersion: 1 })
    expect(id).toBe('hist-teste001-26')
  })

  it('sem Q17 a referencia cai para o nome da aba', () => {
    const map = fclSheet()
    delete map.Q17
    expect(parse(map).control.processRef).toBe('TESTE001-26')
  })

  it('serial -> AAAA-MM-DD sem deslocar o dia (01/01 e 31/12)', () => {
    expect(control.draft.ddl).toBe('2026-01-01')
    expect(control.draft.etd).toBe('2026-12-31')
    expect(control.draft.eta).toBe('2027-02-09')
    expect(control.items[0].poDate).toBe('2026-01-15')
    expect(control.items[1].poDate).toBeNull()
  })

  it('draft e PTAX', () => {
    expect(control.draft).toMatchObject({ grossWeightKg: 2100, oceanFreightPerCntrUsd: 1000, thcPerCntrBrl: 400, containers: 2, pod: 'ITAPOA' })
    expect(control.ptax).toEqual({ rate: 5, quotedAt: null, source: 'planilha', marginPct: 10 })
  })
})

describe('itens e packing list', () => {
  const { control } = parse(fclSheet())

  it('itens com percentuais em pontos percentuais e item sem valor comercial', () => {
    expect(control.items).toHaveLength(3)
    expect(control.items[0]).toMatchObject({ id: 'r2', orderNumber: '1001', po: 'PO-A', sqCode: 'SQ-1', qtyKg: 1000, priceUsd: 2, ipiPct: 5, iiPct: 10, source: 'planilha' })
    expect(control.items[0].excludedFromCost).toBeUndefined()
    expect(control.items[1].ipiPct).toBe(3.25)
    expect(control.items[2]).toMatchObject({ excludedFromCost: true, qtyKg: 500, priceUsd: 0 })
  })

  it('packing list das linhas com numero', () => {
    expect(control.packingList).toEqual([
      { id: 'p18', po: 'PO-A', netKg: 1000, grossKg: 1050, pkgs: 10, plt: 2, cbm: 20 },
      { id: 'p19', po: 'PO-B', netKg: 1000, grossKg: 1050, pkgs: 10, plt: 2, cbm: 20 },
    ])
  })
})

describe('linhas de custo: as 5 bases + override', () => {
  const { control } = parse(fclSheet())
  const byLabel = (label) => control.operationalCosts.find((cost) => cost.label === label)

  it('THC do FCL (AD = S13) -> BRL por conteiner com o valor V9', () => {
    expect(byLabel('THC DESTINO (CAPATAZIA)')).toMatchObject({ currency: 'BRL', basis: 'container', value: 400, override: false })
  })

  it('USD x conteiner, BRL x conteiner, USD x embarque, BRL x embarque e BRL x CBM', () => {
    expect(byLabel('ISPS (DESTINO)')).toMatchObject({ currency: 'USD', basis: 'container', value: 100 })
    expect(byLabel('LIBERAÇÃO BL (DESTINO)')).toMatchObject({ currency: 'BRL', basis: 'container', value: 50 })
    expect(byLabel('DESCONSOLIDAÇÃO')).toMatchObject({ currency: 'USD', basis: 'shipment', value: 10 })
    expect(byLabel('SER E PSI')).toMatchObject({ currency: 'BRL', basis: 'shipment', value: 70 })
    expect(byLabel('TRS')).toMatchObject({ currency: 'BRL', basis: 'cbm', value: 3 })
  })

  it('nada casa -> BRL por embarque com o valor de AD e override', () => {
    expect(byLabel('Logistic Fee')).toMatchObject({ currency: 'BRL', basis: 'shipment', value: 999, override: true })
  })

  it('AB com valor e AD vazia: a linha entra no custo normalmente (US$ por contêiner), dentro da base do IOF', () => {
    // A planilha não soma a linha no custo (AD vazia), mas a fórmula do IOF (AB23) a inclui. O Portal soma nos dois.
    const sheet = fclSheet({
      AA17: 'TERMINAL SECURITY CHARGE', AB17: 40,
      AB23: { v: 47, f: '(AB10+AB11+AB8+AB17)*0.035' },
    })
    const { control: withLine } = parse(sheet)
    const line = withLine.operationalCosts.find((cost) => cost.label === 'TERMINAL SECURITY CHARGE')
    expect(line).toMatchObject({ currency: 'USD', basis: 'container', value: 40, override: false, iofBase: true })
    const result = computeControl(withLine, withLine.tariffs)
    const costLine = result.operational.lines.find((item) => item.label === 'TERMINAL SECURITY CHARGE')
    // 40 US$ x 2 contêineres x PTAX com margem (5,5)
    expect(costLine.brl).toBeCloseTo(40 * 2 * 5.5, 6)
  })

  it('AB com valor e AD com número (mesmo 0) continua pela regra antiga: só AD vazia muda', () => {
    const sheet = fclSheet({ AA17: 'TAXA QUALQUER', AB17: 40, AD17: 0 })
    const { control } = parse(sheet)
    expect(control.operationalCosts.find((cost) => cost.label === 'TAXA QUALQUER')).toMatchObject({ currency: 'BRL', basis: 'shipment', value: 0, override: true })
  })

  it('linha zerada entra com valor 0 (alimenta "N linhas sem valor")', () => {
    expect(byLabel('Desova')).toMatchObject({ value: 0, currency: 'USD', basis: 'container' })
  })

  it('seguro e IOF nao viram linhas comuns; chaves unicas', () => {
    expect(control.operationalCosts.some((cost) => /^seguro/i.test(cost.label))).toBe(false)
    const keys = control.operationalCosts.map((cost) => cost.key)
    expect(new Set(keys).size).toBe(keys.length)
  })
})

describe('IOF e seguro', () => {
  it('IOF automatico: valor nulo, base marcada por linha e frete', () => {
    const { control } = parse(fclSheet())
    const iof = control.operationalCosts.find((cost) => cost.key === 'iof')
    expect(iof).toMatchObject({ currency: 'USD', basis: 'shipment', value: null, iofBase: true, insuranceBaseUsd: 0 })
    const flags = Object.fromEntries(control.operationalCosts.filter((cost) => cost.key !== 'iof').map((cost) => [cost.label, cost.iofBase]))
    expect(flags['ISPS (DESTINO)']).toBe(true)
    expect(flags['LIBERAÇÃO BL (DESTINO)']).toBe(true)
    expect(flags.TRS).toBe(false)
    expect(control.tariffs.tributos.values.iofPct).toBe(3.5)
  })

  it('IOF com seguro na base guarda o valor unitario do seguro', () => {
    const { control } = parse(fclSheet({ AB23: { v: 7, f: '(AB10+AB22)*0.035' } }))
    expect(control.operationalCosts.find((cost) => cost.key === 'iof').insuranceBaseUsd).toBe(0.0002)
  })

  it('IOF digitado -> manual; vazio -> manual zero; sem linha -> sem IOF', () => {
    const typed = parse(fclSheet({ AB23: 210 })).control
    expect(typed.operationalCosts.find((cost) => cost.key === 'iof')).toMatchObject({ value: 210 })
    const blank = fclSheet()
    delete blank.AB23
    expect(parse(blank).control.operationalCosts.find((cost) => cost.key === 'iof').value).toBe(0)
    const none = fclSheet()
    delete none.AA23
    delete none.AB23
    expect(parse(none).control.operationalCosts.some((cost) => cost.key === 'iof')).toBe(false)
  })

  it('seguro automatico, manual e ausente; as linhas podem estar em outra posicao', () => {
    expect(parse(fclSheet()).control.insurance).toEqual({ mode: 'auto' })
    expect(parse(fclSheet()).control.tariffs.tributos.values.insurancePct).toBe(0.02)

    const manual = parse(fclSheet({ AD22: { v: 220, f: 'AB22*W16*AC22' } })).control
    expect(manual.insurance).toEqual({ mode: 'manual', valueUsd: 40 })

    const blank = fclSheet({ AD22: { v: 0, f: 'AB22' } })
    expect(parse(blank).control.insurance).toBeUndefined()

    // seguro e IOF movidos 7 linhas acima (como em abas reais): ainda sao achados pelo rotulo
    const moved = fclSheet()
    moved.AA15 = 'Seguro Internacional'
    moved.AB15 = 0.0002
    moved.AD15 = { v: 165, f: '(AD4+AD5)*AB15*AC15' }
    delete moved.AA22
    delete moved.AD22
    expect(parse(moved).control.insurance).toEqual({ mode: 'auto' })
  })
})

describe('tarifas efetivas (snapshot) e tariffId', () => {
  it('FCL: tributos, itapoa e despachante casados com as vigencias', () => {
    const { control, notes } = parse(fclSheet())
    expect(control.tariffs.itapoa).toEqual({ tariffId: 'itapoa_2020-01-01', values: { storagePctCif: 1, minimumBrl: 500, containerPickupBrl: 100, weighingBrl: 50 } })
    expect(control.tariffs.tributos.tariffId).toBe('tributos_2020-01-01')
    expect(control.tariffs.despachante.tariffId).toBe('despachante_2020-01-01')
    expect(control.tariffs.cambio).toEqual({ tariffId: 'cambio_2020-01-01', values: { ptaxMarginPct: 10 } })
    expect(notes).toEqual([])
  })

  it('AA26 com "DG" -> carga perigosa e tabela itapoaDg', () => {
    const { control } = parse(fclSheet({ AA26: 'ARMAZENAGEM DG (1º Periodo: 5 dias)' }))
    expect(control.dangerousGoods).toBe(true)
    expect(control.tariffs.itapoaDg).toBeDefined()
    expect(control.tariffs.itapoa).toBeUndefined()
  })

  it('valores fora de qualquer vigencia -> tariffId nulo e nota', () => {
    const { control, notes } = parse(fclSheet({ AC28: 777 }))
    expect(control.tariffs.itapoa.tariffId).toBeNull()
    expect(notes).toContain('tarifa-fora-das-vigencias:itapoa')
  })

  it('o minimo digitado e o % do seguro nao impedem o casamento', () => {
    const { control } = parse(fclSheet({ AF27: 0, AB22: 0.00025 }))
    expect(control.tariffs.itapoa.tariffId).toBe('itapoa_2020-01-01')
    expect(control.tariffs.tributos.tariffId).toBe('tributos_2020-01-01')
  })

  it('LCL: tabela NVT com os 12 parametros; Poly quando as taxas casam com a vigencia Poly', () => {
    const lcl = fclSheet({
      Y8: { v: 1, f: 'AD37' },
      AB27: 0.01, AF27: 800, AB28: 0.005, AF28: 200, AD29: 1000, AD30: 100, AD31: 10, AD32: 20, AD33: 30, AC34: 5, AD35: 40,
      AC40: 0.1, AD41: 20, AD45: 1000, AD46: 100,
    })
    const { control, layout } = parse(lcl, 'TESTE-LCL01-26')
    expect(layout).toBe('LCL')
    expect(Object.keys(control.tariffs.nvtBarraDoRio.values)).toHaveLength(12)
    expect(control.tariffs.nvtBarraDoRio.values.imoFactor).toBe(2.5)
    expect(control.tariffs.nvtBarraDoRio.tariffId).toBe('nvtBarraDoRio_2020-01-01')
    expect(control.dangerousGoods).toBe(false)

    const docsWithPoly = [...TARIFF_DOCS, { table: 'nvtPoly', validFrom: '2020-01-01', values: { ...TARIFF_DOCS[5].values, minimumBrl: 1150 } }]
    const poly = parse(lcl, 'TESTE-LCL01-26', docsWithPoly).control
    expect(poly.tariffs.nvtPoly.tariffId).toBe('nvtPoly_2020-01-01')
    expect(poly.tariffs.nvtBarraDoRio).toBeUndefined()
  })

  it('celula vazia de AFRMM/CE usa a vigencia mais recente', () => {
    const map = fclSheet()
    delete map.AC33
    delete map.AD34
    const values = parse(map).control.tariffs.tributos.values
    expect(values.afrmmPct).toBe(10)
    expect(values.ceFeeBrl).toBe(20)
  })
})

describe('valores esperados e validacao', () => {
  it('expected traz K..O por item e os totais da aba', () => {
    const { expected } = parse(fclSheet())
    expect(expected.items[0]).toEqual({ id: 'r2', fobUsd: 2000, cfrUsd: 2500, iiBrl: 1250, ipiBrl: 687.5, netKgBrl: 15.653 })
    expect(expected.items[2].fobUsd).toBeNull()
    expect(expected).toMatchObject({ ii: 1250, ipi: 687.5, pis: 600, cofins: 3000, fobBrl: 25000, freightBrl: 5000, storageTotalBrl: 650, afrmmTotalBrl: 520, brokerTotalBrl: 1100 })
  })

  it('o controle gerado passa em validateControlDraft', () => {
    expect(validateControlDraft(parse(fclSheet()).control)).toEqual({ valid: true, errors: [] })
    const lcl = parse(fclSheet({ Y8: { v: 1, f: 'AD37' } }), 'TESTE-AIR01-26').control
    expect(validateControlDraft(lcl).valid).toBe(true)
  })

  it('o modulo nao importa xlsx nem usa toISOString', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync(new URL('../../src/features/controle/controlSheetParser.js', import.meta.url), 'utf8')
    expect(source).not.toMatch(/from\s+['"]xlsx/)
    expect(source).not.toMatch(/\.toISOString\(/)
  })
})
