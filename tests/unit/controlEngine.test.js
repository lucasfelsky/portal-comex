// Motor do Controle (C2): 100% sintetico (valores obvios; a conta esta feita a mao em cada caso).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  CONTROL_ENGINE_DEFAULT_OPTIONS,
  CONTROL_ENGINE_SHEET_OPTIONS,
  computeControl,
  controlReferenceDate,
  insuranceEstimateBrl,
  iofBaseUsd,
  resolveControlRates,
  resolveStorageTable,
  selectControlTariffs,
} from '../../src/features/controle/controlEngine.js'

// Tarifas sinteticas (NAO sao as reais).
const TARIFFS = {
  cambio: { tariffId: 'cambio_2020-01-01', values: { ptaxMarginPct: 10 } },
  tributos: {
    tariffId: 'tributos_2020-01-01',
    values: { pisPct: 2, cofinsPct: 10, afrmmPct: 10, ceFeeBrl: 20, insurancePct: 0.1, iofPct: 2 },
  },
  itapoa: {
    tariffId: 'itapoa_2020-01-01',
    values: { storagePctCif: 1, minimumBrl: 500, containerPickupBrl: 100, weighingBrl: 50 },
  },
  itapoaDg: {
    tariffId: 'itapoaDg_2020-01-01',
    values: { storagePctCif: 2, minimumBrl: 900, containerPickupBrl: 200, weighingBrl: 80 },
  },
  despachante: { tariffId: 'despachante_2020-01-01', values: { brokerFeeBrl: 1000, siscomexMinBrl: 100 } },
  nvtBarraDoRio: {
    tariffId: 'nvtBarraDoRio_2020-01-01',
    values: {
      storagePctCif: 1,
      minimumBrl: 800,
      storageInsurancePctCif: 0.5,
      storageInsuranceMinBrl: 200,
      primaryZoneBrl: 1000,
      adminFeePerHblBrl: 100,
      weighingInOutPerHblBrl: 10,
      lclLoadingPerHblBrl: 20,
      emptyReturnWashPerHblBrl: 30,
      pickingPerPalletBrl: 5,
      washingPerHblBrl: 40,
      imoFactor: 2.5,
    },
  },
}

// Caso-base FCL FOB: PTAX 5 + margem 10 = 5,5 exato; itens A e B; frete US$ 1000 x 1 conteiner.
function baseControl(overrides = {}) {
  return {
    kind: 'FCL',
    incoterm: 'FOB',
    dangerousGoods: false,
    ptax: { rate: 5, quotedAt: null, source: 'planilha', marginPct: 10 },
    draft: { oceanFreightPerCntrUsd: 1000, containers: 1, etd: '2026-01-10', eta: '2026-02-19' },
    items: [
      { id: 'a', order: 0, qtyKg: 1000, priceUsd: 2, iiPct: 10, ipiPct: 5 },
      { id: 'b', order: 1, qtyKg: 1000, priceUsd: 3, iiPct: 0, ipiPct: 0 },
    ],
    packingList: [{ id: 'p1', netKg: 2000, grossKg: 2100, plt: 4, cbm: 30 }],
    operationalCosts: [
      { key: 'linha-usd', label: 'Linha USD', currency: 'USD', basis: 'container', value: 100 },
      { key: 'linha-brl', label: 'Linha BRL', currency: 'BRL', basis: 'shipment', value: 200 },
      { key: 'iof', label: 'IOF', currency: 'USD', basis: 'shipment', value: null },
    ],
    insurance: { mode: 'auto' },
    ...overrides,
  }
}

const near = (value, expected) => expect(value).toBeCloseTo(expected, 6)

describe('caso 1: FCL FOB (caso-base inteiro)', () => {
  const result = computeControl(baseControl(), TARIFFS)

  it('taxas de cambio sem arredondar', () => {
    near(result.rates.ptax, 5)
    near(result.rates.ptaxWithMargin, 5.5)
  })

  it('S12 = 1000 / 2000 = 0,5 e itens K..N', () => {
    near(result.freight.cfrAddPerKgUsd, 0.5)
    const [a, b] = result.items
    near(a.fobUsd, 2000) // 2 x 1000
    near(a.cfrUsd, 2500) // (2 + 0,5) x 1000
    near(a.iiBrl, 1250) // 2500 x 10% x 5
    near(a.ipiBrl, 687.5) // (2500 x 5 + 1250) x 5%
    near(b.fobUsd, 3000)
    near(b.cfrUsd, 3500)
    near(b.iiBrl, 0)
    near(b.ipiBrl, 0)
  })

  it('mercadoria e tributos', () => {
    near(result.merchandise.fobBrl, 25000) // 5000 x 5
    near(result.merchandise.freightBrl, 5000) // 1000 x 5
    near(result.merchandise.cifBrl, 30000)
    near(result.taxes.pis, 600) // 6000 x 5 x 2%
    near(result.taxes.cofins, 3000) // 6000 x 5 x 10%
    near(result.taxes.total, 5537.5) // 1250 + 687,5 + 600 + 3000
  })

  it('custos operacionais: frete, linhas, seguro e IOF', () => {
    near(result.operational.freight.brl, 5500) // 1000 x 5,5
    near(result.operational.lines[0].brl, 550) // 100 x 1 x 5,5
    near(result.operational.lines[1].brl, 200)
    near(result.operational.insurance.brl, 165) // 30000 x 0,001 x 5,5
    near(result.operational.iof.usd, 22) // (1000 + 100) x 2%
    near(result.operational.iof.brl, 121)
    near(result.operational.totalBrl, 6536) // 5500 + 550 + 200 + 165 + 121
  })

  it('armazenagem, AFRMM, despachante e Net/kg', () => {
    near(result.storage.totalBrl, 650) // max(300, 500) + 100 + 50
    expect(result.storage.minimumApplied).toBe(true)
    near(result.afrmm.brl, 520) // 10% x 5000 + 20
    near(result.broker.totalBrl, 1100)
    near(result.totals.operationalBrl, 8806) // 6536 + 650 + 520 + 1100
    near(result.totals.netKgBrl, 4.403) // 8806 / 2000
    near(result.totals.netKgUsd, 0.8806)
    near(result.items[0].netKgBrl, 15.653) // 2 x 5 + 4,403 + 1250 / 1000
    near(result.items[1].netKgBrl, 19.403) // 3 x 5 + 4,403 + 0
    expect(result.warnings).toEqual([])
  })
})

describe('caso 2: FCL CFR com os mesmos itens', () => {
  const result = computeControl(baseControl({ incoterm: 'CFR' }), TARIFFS)

  it('K e L ao contrario do FOB', () => {
    near(result.items[0].fobUsd, 1500) // (2 - 0,5) x 1000
    near(result.items[0].cfrUsd, 2000)
    near(result.items[1].fobUsd, 2500)
    near(result.items[1].cfrUsd, 3000)
    near(result.merchandise.fobBrl, 20000)
    near(result.merchandise.cifBrl, 25000)
  })

  it('frete fora do Agente, IOF e seguro menores', () => {
    near(result.operational.freight.brl, 0)
    near(result.operational.iof.usd, 2) // 100 x 2%
    near(result.operational.iof.brl, 11)
    near(result.operational.insurance.brl, 137.5) // 25000 x 0,001 x 5,5
    near(result.operational.totalBrl, 898.5) // 550 + 200 + 137,5 + 11
    near(result.merchandise.freightBrl, 5000)
    near(result.afrmm.brl, 520)
  })
})

describe('caso 3 e 4: LCL NVT e carga IMO', () => {
  const lcl = baseControl({ kind: 'LCL' })

  it('soma dos 9 servicos com os 2 minimos', () => {
    const result = computeControl(lcl, TARIFFS)
    expect(result.storage.table).toBe('nvtBarraDoRio')
    // 800 + 200 + 1000 + 100 + 10 + 20 + 30 + (5 x 4 pallets = 20) + 40
    near(result.storage.totalBrl, 2220)
  })

  it('sem os minimos (modo planilha): 300 + 150 + 1220', () => {
    const result = computeControl(lcl, TARIFFS, { ...CONTROL_ENGINE_DEFAULT_OPTIONS, nvtMinimum: false })
    near(result.storage.totalBrl, 1670)
  })

  it('carga IMO: 2220 x 2,5 = 5550; com applyImo false volta a 2220', () => {
    const dg = baseControl({ kind: 'LCL', dangerousGoods: true })
    const result = computeControl(dg, TARIFFS)
    near(result.storage.totalBrl, 5550)
    expect(result.storage.imoApplied).toBe(true)
    near(computeControl(dg, TARIFFS, { ...CONTROL_ENGINE_DEFAULT_OPTIONS, applyImo: false }).storage.totalBrl, 2220)
  })

  it('NVT Poly e escolhido quando o snapshot o tem', () => {
    const poly = { ...TARIFFS, nvtPoly: { tariffId: 'nvtPoly_x', values: { ...TARIFFS.nvtBarraDoRio.values, minimumBrl: 1150 } } }
    const result = computeControl(baseControl({ kind: 'AEREO', tariffs: poly }), poly)
    expect(result.storage.table).toBe('nvtPoly')
    // storage max(300, 1150) = 1150 em vez de 800: 2220 + 350
    near(result.storage.totalBrl, 2570)
  })
})

describe('caso 5: Consolidado usa o modelo do FCL', () => {
  it('sem DG usa itapoa e com DG usa itapoaDg', () => {
    const plain = computeControl(baseControl({ kind: 'CONSOLIDADO' }), TARIFFS)
    expect(plain.storage.table).toBe('itapoa')
    const dg = computeControl(baseControl({ kind: 'CONSOLIDADO', dangerousGoods: true }), TARIFFS)
    expect(dg.storage.table).toBe('itapoaDg')
    near(dg.storage.totalBrl, 1180) // max(2% x 30000 = 600, 900) + 200 + 80
  })
})

describe('caso 6: minimo Itapoa', () => {
  it('itapoaMinimum false -> 450; padrao -> 650', () => {
    near(computeControl(baseControl(), TARIFFS, CONTROL_ENGINE_SHEET_OPTIONS).storage.totalBrl, 450) // 300 + 100 + 50
    near(computeControl(baseControl(), TARIFFS).storage.totalBrl, 650)
  })
})

describe('caso 7: seguro', () => {
  it('manual 40 -> 220; auto -> 165; ausente -> 0', () => {
    near(computeControl(baseControl({ insurance: { mode: 'manual', valueUsd: 40 } }), TARIFFS).operational.insurance.brl, 220)
    near(computeControl(baseControl(), TARIFFS).operational.insurance.brl, 165)
    const none = baseControl()
    delete none.insurance
    near(computeControl(none, TARIFFS).operational.insurance.brl, 0)
  })

  it('funcoes isoladas da planilha (para a correcao futura ser de 1 linha)', () => {
    near(insuranceEstimateBrl({ cifBrl: 30000, insurancePct: 0.1, ptaxWithMargin: 5.5 }), 165)
    near(iofBaseUsd({ freightUsd: 1000, lines: [{ value: 100 }, { value: 50 }] }), 1150)
  })
})

describe('caso 8: PTAX+margem sem arredondar', () => {
  it('5,1234 com 5% = 5,37957; frete de US$ 1000 = R$ 5379,57 (arredondado daria 5379,60)', () => {
    const control = baseControl({ ptax: { rate: 5.1234, marginPct: 5 } })
    const rates = resolveControlRates(control, TARIFFS)
    expect(rates.ptaxWithMargin).toBeCloseTo(5.37957, 10)
    const result = computeControl(control, TARIFFS)
    expect(result.operational.freight.brl).toBeCloseTo(5379.57, 6)
    expect(Math.abs(result.operational.freight.brl - 5379.6)).toBeGreaterThan(0.02)
  })

  it('margem ausente no controle vem da tarifa cambio', () => {
    const control = baseControl({ ptax: { rate: 5 } })
    near(resolveControlRates(control, TARIFFS).ptaxWithMargin, 5.5)
  })
})

describe('caso 9: IOF', () => {
  it('automatico com 2 conteineres usa o valor UNITARIO das linhas (achado 2)', () => {
    const control = baseControl({ draft: { oceanFreightPerCntrUsd: 1000, containers: 2 } })
    const result = computeControl(control, TARIFFS)
    // frete total 2000 + linha unitaria 100 (e nao 200) = 2100 x 2% = 42
    near(result.operational.iof.usd, 42)
  })

  it('linha USD com iofBase false fica fora da base', () => {
    const control = baseControl()
    control.operationalCosts[0].iofBase = false
    near(computeControl(control, TARIFFS).operational.iof.usd, 20) // 1000 x 2%
  })

  it('manual 210 -> 210 x 5,5; sem linha -> sem IOF', () => {
    const manual = baseControl()
    manual.operationalCosts[2].value = 210
    const result = computeControl(manual, TARIFFS)
    near(result.operational.iof.usd, 210)
    near(result.operational.iof.brl, 1155)
    expect(result.operational.iof.mode).toBe('manual')

    const none = baseControl()
    none.operationalCosts = none.operationalCosts.filter((cost) => cost.key !== 'iof')
    expect(computeControl(none, TARIFFS).operational.iof).toBeNull()
  })
})

describe('caso 10: II, IPI, PIS e COFINS por item', () => {
  it('percentuais diferentes e sem frete', () => {
    const control = baseControl({
      draft: { oceanFreightPerCntrUsd: 0, containers: 1 },
      items: [{ id: 'c', order: 0, qtyKg: 100, priceUsd: 10, iiPct: 20, ipiPct: 10 }],
    })
    const result = computeControl(control, TARIFFS)
    near(result.items[0].cfrUsd, 1000)
    near(result.items[0].iiBrl, 1000) // 1000 x 20% x 5
    near(result.items[0].ipiBrl, 600) // (1000 x 5 + 1000) x 10%
    near(result.taxes.pis, 100) // 5000 x 2%
    near(result.taxes.cofins, 500) // 5000 x 10%
  })
})

describe('caso 11: Net/kg e itens', () => {
  it('sem packing list: Net/kg nulo e aviso', () => {
    const result = computeControl(baseControl({ packingList: [] }), TARIFFS)
    expect(result.totals.netKgBrl).toBeNull()
    expect(result.items[0].netKgBrl).toBeNull()
    expect(result.warnings).toContain('sem-packing-list')
  })

  it('excludedFromCost entra em S11 mas fica fora de K..N e de M', () => {
    const control = baseControl()
    control.items.push({ id: 'x', order: 2, qtyKg: 1000, priceUsd: 7, iiPct: 5, ipiPct: 5, excludedFromCost: true })
    const result = computeControl(control, TARIFFS)
    near(result.quantities.itemsKg, 3000)
    near(result.freight.cfrAddPerKgUsd, 1000 / 3000)
    expect(result.items[2]).toMatchObject({ fobUsd: null, cfrUsd: null, iiBrl: null, ipiBrl: null })
    near(result.items[2].netKgBrl, 7 * 5 + result.totals.netKgBrl) // M conta 0 em O
    near(result.items[0].netKgBrl, 10 + result.totals.netKgBrl + result.items[0].iiBrl / 1000)
  })

  it('quantidade zero -> Net/kg do item nulo', () => {
    const control = baseControl()
    control.items[1].qtyKg = 0
    expect(computeControl(control, TARIFFS).items[1].netKgBrl).toBeNull()
  })
})

describe('caso 12: conteineres', () => {
  it('sem draft.containers, CBM 70 -> 2; draft manda quando existe', () => {
    const control = baseControl({ draft: { oceanFreightPerCntrUsd: 1000 }, packingList: [{ netKg: 2000, cbm: 70 }] })
    expect(computeControl(control, TARIFFS).quantities.containers).toBe(2)
    expect(computeControl({ ...control, draft: { ...control.draft, containers: 3 } }, TARIFFS).quantities.containers).toBe(3)
    expect(computeControl(control, TARIFFS, { containerCbm: 60 }).quantities.containers).toBe(2)
  })
})

describe('caso 13: vigencia pela data de referencia', () => {
  const docs = [
    { id: 'itapoa_2020-01-01', table: 'itapoa', validFrom: '2020-01-01', values: { storagePctCif: 1 } },
    { id: 'itapoa_2026-07-01', table: 'itapoa', validFrom: '2026-07-01', values: { storagePctCif: 2 } },
  ]

  it('ETA -> ETD -> data de criacao', () => {
    expect(controlReferenceDate({ draft: { eta: '2026-07-15', etd: '2026-06-01' } }, '2026-01-01')).toBe('2026-07-15')
    expect(controlReferenceDate({ draft: { etd: '2026-06-30' } }, '2026-01-01')).toBe('2026-06-30')
    expect(controlReferenceDate({ draft: {} }, '2026-01-01')).toBe('2026-01-01')
    expect(controlReferenceDate({}, null)).toBeNull()
  })

  it('escolhe a vigencia e o tariffId', () => {
    expect(selectControlTariffs(docs, '2026-07-15').tariffs.itapoa).toEqual({
      tariffId: 'itapoa_2026-07-01',
      values: { storagePctCif: 2 },
    })
    expect(selectControlTariffs(docs, '2026-06-30').tariffs.itapoa.tariffId).toBe('itapoa_2020-01-01')
  })

  it('data de 2019 -> a mais antiga + aviso vigencia-anterior', () => {
    const selected = selectControlTariffs(docs, '2019-05-01')
    expect(selected.tariffs.itapoa.tariffId).toBe('itapoa_2020-01-01')
    expect(selected.warnings).toEqual(['vigencia-anterior'])
  })
})

describe('caso 14: tabela ausente', () => {
  it('a parte vira null com aviso sem-tarifa e sem excecao', () => {
    const partial = { ...TARIFFS }
    delete partial.itapoa
    const result = computeControl(baseControl(), partial)
    expect(result.storage.totalBrl).toBeNull()
    expect(result.totals.operationalBrl).toBeNull()
    expect(result.warnings).toContain('sem-tarifa:itapoa')
    near(result.operational.totalBrl, 6536)
  })

  it('snapshot vazio nao lanca', () => {
    expect(() => computeControl(baseControl(), {})).not.toThrow()
    expect(() => computeControl({}, undefined)).not.toThrow()
  })

  it('incoterm fora de FOB/CFR avisa', () => {
    const result = computeControl(baseControl({ incoterm: 'EXW' }), TARIFFS)
    expect(result.warnings).toContain('incoterm-nao-suportado')
    expect(result.items[0].fobUsd).toBeNull()
  })
})

describe('caso 15: pureza', () => {
  it('nao muta a entrada', () => {
    const control = baseControl()
    const tariffs = structuredClone(TARIFFS)
    const before = structuredClone({ control, tariffs })
    computeControl(control, tariffs)
    computeControl(control, tariffs, CONTROL_ENGINE_SHEET_OPTIONS)
    expect({ control, tariffs }).toEqual(before)
  })

  it('o modulo nao importa firebase/react nem usa relogio', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const source = readFileSync(join(here, '..', '..', 'src', 'features', 'controle', 'controlEngine.js'), 'utf8')
    expect(source).not.toMatch(/from\s+['"](firebase|react)/)
    expect(source).not.toMatch(/Date\.now|new Date\(/)
    expect(source).not.toMatch(/toISOString/)
  })

  it('resolveStorageTable segue o tipo, nao o porto', () => {
    expect(resolveStorageTable({ kind: 'FCL' })).toBe('itapoa')
    expect(resolveStorageTable({ kind: 'FCL', dangerousGoods: true })).toBe('itapoaDg')
    expect(resolveStorageTable({ kind: 'LCL' })).toBe('nvtBarraDoRio')
    expect(resolveStorageTable({ kind: 'AEREO', tariffs: { nvtPoly: {} } })).toBe('nvtPoly')
  })
})
