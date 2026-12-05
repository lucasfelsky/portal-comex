// Agregação das Análises (C8): média PONDERADA pelo peso, ida e volta com o motor de custo (a soma é do motor, nunca recalculada),
// período (ano de hoje dinâmico e limite dos 12 meses), exclusões contadas, mês pelo ETD, ranking com mínimo de 1.000 kg e pureza.
// 100% sintético (caso-base do motor).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  ANALISES_PERIODS,
  ANALISES_RANK_MIN_KG,
  aggregate,
  analisesYear,
  COST_OVER_FOB_MIN_FOB_BRL,
  byKind,
  byMonth,
  byPod,
  chartScale,
  costOverFobView,
  exclusionReason,
  filterAnalisesRows,
  formatCostCompact,
  groupBy,
  ranking,
} from '../../src/features/controle/analisesBoard.js'
import { computeControl } from '../../src/features/controle/controlEngine.js'
import { makeControl } from './controlSynthetic.js'

const TODAY = '2026-11-29'
const here = dirname(fileURLToPath(import.meta.url))

// Linha com resultado do motor já pronto (números escolhidos para a conta ficar óbvia).
function fake(ref, { kg, cost, fob = 0, etd = '2026-03-10', eta = '2026-04-20', kind = 'FCL', pod = 'ITAPOA', warnings = [] }) {
  return {
    control: { id: ref, processRef: ref, kind, pod, draft: { etd, eta } },
    etd,
    result: {
      quantities: { netKg: kg },
      totals: { operationalBrl: cost, netKgBrl: kg > 0 ? cost / kg : null },
      merchandise: { fobBrl: fob },
      warnings,
    },
  }
}

// Linha com o resultado do motor de verdade, sobre o caso-base (packing list muda os kg líquidos).
function engineRow(id, { netKg = 2000, etd = '2026-03-10', ...overrides } = {}) {
  const control = makeControl(id, {
    processRef: `TESTE ${id} 001-26`,
    draft: { oceanFreightPerCntrUsd: 1000, containers: 1, etd, eta: '2026-06-01', pod: 'ITAPOA' },
    packingList: [{ id: 'p1', po: 'PO-A', netKg, grossKg: netKg + 100, plt: 4, cbm: 30 }],
    ...overrides,
  })
  return { control, etd, result: computeControl(control, control.tariffs) }
}

describe('aggregate: média ponderada pelo peso', () => {
  it('1.000 kg a R$ 2 e 3.000 kg a R$ 4 dão 3,5 (e não 3)', () => {
    const rows = [fake('TESTE A 001-26', { kg: 1000, cost: 2000, fob: 10000 }), fake('TESTE B 002-26', { kg: 3000, cost: 12000, fob: 30000 })]
    const agg = aggregate(rows)
    expect(agg.net).toBe(3.5)
    expect(agg.net).not.toBe(3)
    expect(agg).toMatchObject({ n: 2, kg: 4000, cost: 14000, fob: 40000 })
    expect(agg.costOverFob).toBeCloseTo(0.35, 12)
  })

  it('sem controles: net e costOverFob nulos, sem divisão por zero', () => {
    expect(aggregate([])).toEqual({ n: 0, kg: 0, cost: 0, fob: 0, net: null, costOverFob: null })
  })

  it('mercadoria zerada: custo sobre a mercadoria nulo (a tela mostra "–")', () => {
    const agg = aggregate([fake('TESTE A 001-26', { kg: 1000, cost: 2000, fob: 0 })])
    expect(agg.net).toBe(2)
    expect(agg.costOverFob).toBeNull()
  })
})

describe('ida e volta com o motor', () => {
  const rows = [
    engineRow('r1', { netKg: 2000 }),
    engineRow('r2', { netKg: 5000, etd: '2026-04-15' }),
    engineRow('r3', { netKg: 1500, etd: '2026-04-20' }),
    engineRow('r4', { netKg: 800, etd: '2026-07-01' }),
  ]

  it('o motor calcula custo para as 4 linhas (a fixture não cai em exclusão)', () => {
    for (const row of rows) expect(exclusionReason(row)).toBeNull()
  })

  it('cada linha: custo = operationalBrl do motor e Net/kg de 1 controle = netKgBrl do motor (1e-9)', () => {
    for (const row of rows) {
      const engine = computeControl(row.control, row.control.tariffs)
      const agg = aggregate([row])
      expect(agg.cost).toBe(engine.totals.operationalBrl)
      expect(Math.abs(agg.net - engine.totals.netKgBrl)).toBeLessThan(1e-9)
      expect(agg.kg).toBe(engine.quantities.netKg)
      expect(agg.fob).toBe(engine.merchandise.fobBrl)
    }
  })

  it('o conjunto soma o que o motor devolveu: Σ custo ÷ Σ kg', () => {
    const engines = rows.map((row) => computeControl(row.control, row.control.tariffs))
    const cost = engines.reduce((sum, item) => sum + item.totals.operationalBrl, 0)
    const kg = engines.reduce((sum, item) => sum + item.quantities.netKg, 0)
    const agg = aggregate(rows)
    expect(agg.cost).toBeCloseTo(cost, 9)
    expect(agg.net).toBeCloseTo(cost / kg, 12)
    // E não é a média simples dos Net/kg.
    const simple = engines.reduce((sum, item) => sum + item.totals.netKgBrl, 0) / engines.length
    expect(Math.abs(agg.net - simple)).toBeGreaterThan(1e-6)
  })
})

describe('período, tipo e porto', () => {
  const base = (etd) => fake(`TESTE ${etd} 001-26`, { kg: 1000, cost: 2000, etd })

  it('"ano" = ETD no ano de hoje; ano seguinte e anterior ficam fora', () => {
    const rows = [base('2025-12-31'), base('2026-01-01'), base('2026-12-31'), base('2027-01-01')]
    const { rows: kept } = filterAnalisesRows(rows, { period: 'ano', todayKey: TODAY })
    expect(kept.map((row) => row.etd)).toEqual(['2026-01-01', '2026-12-31'])
  })

  it('o ano acompanha o dia de hoje (nada fixo em 2026)', () => {
    const rows = [base('2026-05-05'), base('2031-01-05')]
    const { rows: kept } = filterAnalisesRows(rows, { period: 'ano', todayKey: '2031-02-10' })
    expect(kept.map((row) => row.etd)).toEqual(['2031-01-05'])
    expect(analisesYear('2031-02-10')).toBe('2031')
    expect(analisesYear('')).toBe('')
  })

  it('12 meses: o limite exato (hoje − 365) entra e hoje − 366 sai', () => {
    // 2026-11-29 − 365 dias = 2025-11-29
    const rows = [base('2025-11-28'), base('2025-11-29'), base('2026-11-29'), base('2027-02-01')]
    const { rows: kept } = filterAnalisesRows(rows, { period: '12m', todayKey: TODAY })
    expect(kept.map((row) => row.etd)).toEqual(['2025-11-29', '2026-11-29', '2027-02-01'])
  })

  it('"tudo" mantém qualquer ETD', () => {
    const rows = [base('2019-01-01'), base('2026-06-06'), base('2031-01-05')]
    expect(filterAnalisesRows(rows, { period: 'tudo', todayKey: TODAY }).rows).toHaveLength(3)
  })

  it('os 3 períodos publicados', () => {
    expect(ANALISES_PERIODS).toEqual(['ano', '12m', 'tudo'])
  })

  it('tipo e porto (o porto pelo rótulo: ITAPOA e Itapoá são o mesmo)', () => {
    const rows = [
      fake('TESTE A 001-26', { kg: 1000, cost: 1000, kind: 'FCL', pod: 'ITAPOA' }),
      fake('TESTE B 002-26', { kg: 1000, cost: 1000, kind: 'LCL', pod: 'Itapoá' }),
      fake('TESTE C 003-26', { kg: 1000, cost: 1000, kind: 'AEREO', pod: 'NVT' }),
    ]
    const refs = (filters) => filterAnalisesRows(rows, { period: 'tudo', todayKey: TODAY, ...filters }).rows.map((row) => row.control.processRef)
    expect(refs({ kind: 'LCL' })).toEqual(['TESTE B 002-26'])
    expect(refs({ pod: 'Itapoá' })).toEqual(['TESTE A 001-26', 'TESTE B 002-26'])
    expect(refs({ pod: 'Navegantes (NVT)', kind: 'AEREO' })).toEqual(['TESTE C 003-26'])
    expect(refs({ kind: 'all', pod: 'all' })).toHaveLength(3)
  })
})

describe('exclusões contadas', () => {
  it('sem-tarifa e sem-ptax saem e são contados; sem peso e prévia contam à parte', () => {
    const rows = [
      fake('TESTE OK 001-26', { kg: 1000, cost: 2000 }),
      fake('TESTE TAR 002-26', { kg: 1000, cost: 2000, warnings: ['sem-tarifa:itapoa'] }),
      fake('TESTE PTX 003-26', { kg: 1000, cost: 2000, warnings: ['sem-ptax'] }),
      fake('TESTE PES 004-26', { kg: 0, cost: 2000, warnings: ['sem-packing-list'] }),
      { ...fake('TESTE PRE 005-26', { kg: 1000, cost: 2000 }), etd: null },
    ]
    const { rows: kept, excluded } = filterAnalisesRows(rows, { period: 'tudo', todayKey: TODAY })
    expect(kept.map((row) => row.control.processRef)).toEqual(['TESTE OK 001-26'])
    expect(excluded).toEqual({ semEtd: 1, semPeso: 1, semCusto: 2 })
  })

  it('custo nulo no motor também é "sem custo calculável"', () => {
    const row = fake('TESTE A 001-26', { kg: 1000, cost: 2000 })
    row.result.totals.operationalBrl = null
    row.result.totals.netKgBrl = null
    expect(exclusionReason(row)).toBe('sem-custo')
  })

  it('o contador respeita os filtros (o que está fora do tipo/período não conta)', () => {
    const rows = [
      fake('TESTE A 001-26', { kg: 1000, cost: 2000, kind: 'FCL', warnings: ['sem-tarifa:itapoa'] }),
      fake('TESTE B 002-26', { kg: 1000, cost: 2000, kind: 'LCL', warnings: ['sem-tarifa:itapoa'] }),
      fake('TESTE C 003-26', { kg: 1000, cost: 2000, kind: 'LCL', etd: '2024-01-01', warnings: ['sem-tarifa:itapoa'] }),
    ]
    const { excluded } = filterAnalisesRows(rows, { period: 'ano', kind: 'LCL', todayKey: TODAY })
    expect(excluded.semCusto).toBe(1)
  })

  it('linha do motor sem tarifa carregada cai em "sem custo"', () => {
    const control = makeControl('x1', { tariffs: {}, draft: { containers: 1, etd: '2026-03-10', eta: '2026-04-20' } })
    const row = { control, etd: '2026-03-10', result: computeControl(control, control.tariffs) }
    expect(row.result.warnings.some((code) => code.startsWith('sem-tarifa:'))).toBe(true)
    expect(exclusionReason(row)).toBe('sem-custo')
  })
})

describe('mês, porto e tipo', () => {
  it('o mês vem do ETD (não da ETA) e sai em ordem crescente', () => {
    const rows = [
      fake('TESTE A 001-26', { kg: 1000, cost: 4000, etd: '2026-05-02', eta: '2026-01-15' }),
      fake('TESTE B 002-26', { kg: 1000, cost: 2000, etd: '2026-01-28', eta: '2026-09-30' }),
      fake('TESTE C 003-26', { kg: 3000, cost: 6000, etd: '2026-05-20', eta: '2026-11-10' }),
    ]
    const months = byMonth(rows)
    expect(months.map((month) => month.key)).toEqual(['2026-01', '2026-05'])
    expect(months[1]).toMatchObject({ n: 2, kg: 4000, cost: 10000, net: 2.5 })
    expect(months[0].net).toBe(2)
  })

  it('o mês atravessa anos em ordem', () => {
    const rows = [fake('TESTE A 001-26', { kg: 1, cost: 1, etd: '2027-01-05' }), fake('TESTE B 002-26', { kg: 1, cost: 1, etd: '2026-12-05' })]
    expect(byMonth(rows).map((month) => month.key)).toEqual(['2026-12', '2027-01'])
  })

  it('porto e tipo: mais controles primeiro, empate pelo nome', () => {
    const rows = [
      fake('TESTE A 001-26', { kg: 1000, cost: 1000, kind: 'LCL', pod: 'NVT' }),
      fake('TESTE B 002-26', { kg: 1000, cost: 1000, kind: 'FCL', pod: 'ITAPOA' }),
      fake('TESTE C 003-26', { kg: 1000, cost: 1000, kind: 'FCL', pod: 'ITAPOA' }),
      fake('TESTE D 004-26', { kg: 1000, cost: 1000, kind: 'AEREO', pod: 'NVT' }),
    ]
    expect(byPod(rows).map((item) => [item.key, item.n])).toEqual([
      ['Itapoá', 2],
      ['Navegantes (NVT)', 2],
    ])
    expect(byKind(rows).map((item) => [item.key, item.n])).toEqual([
      ['FCL', 2],
      ['AEREO', 1],
      ['LCL', 1],
    ])
  })

  it('NVT e Navegantes caem no mesmo porto', () => {
    const rows = [
      fake('TESTE A 001-26', { kg: 1000, cost: 1000, kind: 'LCL', pod: 'NVT' }),
      fake('TESTE B 002-26', { kg: 1000, cost: 1000, kind: 'LCL', pod: 'NAVEGANTES' }),
    ]
    expect(byPod(rows).map((item) => [item.key, item.n])).toEqual([['Navegantes (NVT)', 2]])
  })

  it('groupBy mantém a ordem de aparição e agrega cada grupo', () => {
    const rows = [fake('TESTE A 001-26', { kg: 1000, cost: 2000 }), fake('TESTE B 002-26', { kg: 1000, cost: 4000 })]
    const groups = groupBy(rows, () => 'tudo')
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ key: 'tudo', n: 2, net: 3 })
  })
})

describe('ranking', () => {
  it('999 kg fica fora e 1.000 kg entra', () => {
    const rows = [
      fake('TESTE LEVE 001-26', { kg: ANALISES_RANK_MIN_KG - 1, cost: 999000 }), // Net/kg 1000, mas só 999 kg
      fake('TESTE EXATO 002-26', { kg: ANALISES_RANK_MIN_KG, cost: 5000 }),
    ]
    const { top, bottom } = ranking(rows)
    expect(top.map((row) => row.control.processRef)).toEqual(['TESTE EXATO 002-26'])
    expect(bottom.map((row) => row.control.processRef)).toEqual(['TESTE EXATO 002-26'])
  })

  it('5 mais caros (maior primeiro) e 5 mais baratos (menor primeiro); empate pelo processo', () => {
    const rows = [1, 2, 3, 4, 5, 6, 7].map((n) => fake(`TESTE R${n} 00${n}-26`, { kg: 2000, cost: 2000 * n }))
    rows.push(fake('TESTE EMPATE-A 008-26', { kg: 2000, cost: 2000 * 7 }))
    const { top, bottom } = ranking(rows)
    expect(top.map((row) => row.control.processRef)).toEqual(['TESTE EMPATE-A 008-26', 'TESTE R7 007-26', 'TESTE R6 006-26', 'TESTE R5 005-26', 'TESTE R4 004-26'])
    expect(bottom.map((row) => row.net)).toEqual([1, 2, 3, 4, 5])
    expect(top[0]).toMatchObject({ kg: 2000, net: 7 })
  })

  it('poucos controles: devolve só os que existem; vazio não quebra', () => {
    expect(ranking([]).top).toEqual([])
    expect(ranking([fake('TESTE A 001-26', { kg: 5000, cost: 5000 })]).bottom).toHaveLength(1)
  })
})

describe('chartScale', () => {
  it('topo no teto par e 3 marcas', () => {
    expect(chartScale(4.403)).toEqual({ top: 6, ticks: [0, 3, 6] })
    expect(chartScale(6)).toEqual({ top: 6, ticks: [0, 3, 6] })
    expect(chartScale(6.01)).toEqual({ top: 8, ticks: [0, 4, 8] })
  })

  it('valor pequeno, zero ou inválido: mínimo 2', () => {
    expect(chartScale(0.3)).toEqual({ top: 2, ticks: [0, 1, 2] })
    expect(chartScale(0).top).toBe(2)
    expect(chartScale(NaN).top).toBe(2)
    expect(chartScale(null).top).toBe(2)
  })
})

describe('formatCostCompact (nits da C8)', () => {
  it('milhão, mil e abaixo de mil', () => {
    expect(formatCostCompact(8470121)).toBe('R$ 8,47 mi')
    expect(formatCostCompact(1e6)).toBe('R$ 1,00 mi')
    expect(formatCostCompact(9280.18)).toBe('R$ 9,3 mil')
    expect(formatCostCompact(1000)).toBe('R$ 1,0 mil')
    expect(formatCostCompact(812.345)).toBe('R$ 812,35')
    expect(formatCostCompact(0)).toBe('R$ 0,00')
  })

  it('arredondar para "1.000,0 mil" passa para "mi" (nunca sai "R$ 1.000,0 mil")', () => {
    expect(formatCostCompact(999949)).toBe('R$ 999,9 mil')
    expect(formatCostCompact(999950)).toBe('R$ 1,00 mi')
    expect(formatCostCompact(999999)).toBe('R$ 1,00 mi')
  })

  it('valor inválido: "–"', () => {
    expect(formatCostCompact(null)).toBe('–')
    expect(formatCostCompact(NaN)).toBe('–')
  })
})

describe('costOverFobView: piso de mercadoria (nits da C8)', () => {
  const agg = (fob, cost = 9280) => aggregate([fake('TESTE A 001-26', { kg: 25, cost, fob })])

  it('piso documentado de R$ 10.000', () => {
    expect(COST_OVER_FOB_MIN_FOB_BRL).toBe(10000)
  })

  it('mercadoria de R$ 811: "–" com o motivo (e a conta do módulo segue existindo)', () => {
    const view = costOverFobView(agg(811))
    expect(view.text).toBe('–')
    expect(view.title).toBe('Mercadoria somada de R$ 811, abaixo de R$ 10.000: o percentual não é significativo.')
    expect(agg(811).costOverFob).toBeCloseTo(11.44, 2)
  })

  it('no piso (R$ 10.000) o percentual aparece; um centavo abaixo, não', () => {
    expect(costOverFobView(agg(10000, 2500))).toEqual({ text: '25,0%', title: '' })
    expect(costOverFobView(agg(9999.99, 2500)).text).toBe('–')
  })

  it('sem mercadoria: "–" com o motivo; sem controles: "–" sem title', () => {
    expect(costOverFobView(agg(0))).toEqual({ text: '–', title: 'Sem valor de mercadoria nos controles deste filtro.' })
    expect(costOverFobView(aggregate([]))).toEqual({ text: '–', title: '' })
  })
})

describe('pureza do módulo', () => {
  const source = readFileSync(join(here, '../../src/features/controle/analisesBoard.js'), 'utf8')

  it('não calcula custo: o motor roda na página', () => {
    expect(source.match(/computeControl|insuranceEstimateBrl|iofBaseUsd|\* *ptax/g)).toBeNull()
  })

  it('sem React, Firestore, relógio nem sorteio', () => {
    expect(source).not.toMatch(/from 'react|firebase|services\//)
    expect(source).not.toMatch(/new Date|Date\.now|Math\.random|toISOString/)
  })

  it('não muta a entrada', () => {
    const rows = [fake('TESTE B 002-26', { kg: 1000, cost: 2000 }), fake('TESTE A 001-26', { kg: 1000, cost: 1000 })]
    const copy = structuredClone(rows)
    filterAnalisesRows(rows, { period: 'tudo', todayKey: TODAY })
    ranking(rows)
    byMonth(rows)
    expect(rows).toEqual(copy)
  })
})
