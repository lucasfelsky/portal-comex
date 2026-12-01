// Células da aba exportada (C6.1), módulo puro: marcadoras do parser, cache = motor, linhas de custo por base, "Outros custos", avisos e pureza.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { computeControl } from '../../src/features/controle/controlEngine'
import { buildControlSheetCells, describeExportWarnings } from '../../src/features/controle/controlExcelSheet'
import { SYNTHETIC_TARIFFS, makeControl } from './controlSynthetic'

const base = (overrides = {}) => makeControl('c', { draft: { ...makeControl('c').draft, containers: 2 }, ...overrides })
const build = (control) => buildControlSheetCells(control, computeControl(control, control.tariffs), { exportedAtKey: '2026-11-28' })
const cell = (sheet, addr) => sheet.cells.get(addr)

describe('marcadoras que o parser C2 exige', () => {
  it('seguro automático = (AD4+AD5)*AB22*AC22; negociado = só valor; sem seguro = linha vazia', () => {
    expect(cell(build(base()), 'AD22').f).toBe('(AD4+AD5)*AB22*AC22')
    const manual = build(base({ insurance: { mode: 'manual', valueUsd: 40 } }))
    expect(cell(manual, 'AD22').f).toBeUndefined()
    expect(cell(manual, 'AD22').v).toBeCloseTo(220, 9)
    expect(cell(build(base({ insurance: undefined })), 'AD22')).toBeUndefined()
  })

  it('IOF automático lista só as ABs da base (frete + linhas em US$); linha com iofBase false fica de fora; digitado = valor', () => {
    const control = base()
    control.operationalCosts[0] = { ...control.operationalCosts[0], iofBase: false }
    expect(cell(build(control), 'AB23').f).toBe('(AB8+AB11)*0.02')
    expect(cell(build(base()), 'AB23').f).toBe('(AB8+AB9+AB11)*0.02')
    const manual = base()
    manual.operationalCosts = manual.operationalCosts.map((cost) => (cost.key === 'iof' ? { ...cost, value: 7 } : cost))
    expect(cell(build(manual), 'AB23')).toMatchObject({ v: 7 })
    expect(cell(build(manual), 'AB23').f).toBeUndefined()
    const semFrete = base()
    semFrete.operationalCosts = semFrete.operationalCosts.map((cost) => (cost.key === 'iof' ? { ...cost, iofBase: false } : cost))
    expect(cell(build(semFrete), 'AB23').f).toBe('(AB9+AB11)*0.02')
  })

  it('IOF sem nenhuma ABs na base vira "(0)*taxa" (fórmula válida que o parser lê)', () => {
    const c = base({ incoterm: 'CFR' })
    c.operationalCosts = [{ key: 'iof', label: 'IOF', currency: 'USD', basis: 'shipment', value: null }]
    expect(cell(build(c), 'AB23').f).toBe('(0)*0.02')
  })

  it('Y8 = AD37 só no layout LCL; AA26 com "DG" só na carga perigosa do FCL', () => {
    const fcl = build(base())
    expect(cell(fcl, 'Y8').f).toBe('AD30')
    expect(cell(fcl, 'AA26').v).not.toMatch(/DG/i)
    const dg = build(base({ kind: 'CONSOLIDADO', dangerousGoods: true }))
    expect(cell(dg, 'AA26').v).toMatch(/DG/)
    const lcl = build(base({ kind: 'LCL' }))
    expect(cell(lcl, 'Y8').f).toBe('AD37')
    expect(lcl.layoutKey).toBe('LCL')
  })
})

describe('cache = campo do motor', () => {
  it('cada célula calculada leva o número do motor (sem arredondar)', () => {
    const control = base()
    const r = computeControl(control, control.tariffs)
    const sheet = build(control)
    const expected = {
      Y2: r.taxes.ii, Y3: r.taxes.ipi, Y4: r.taxes.pis, Y5: r.taxes.cofins, Y6: r.afrmm.brl, Y7: r.operational.totalBrl, Y8: r.storage.totalBrl,
      Y9: r.broker.totalBrl, Y11: r.totals.netKgBrl, Y13: r.totals.netKgUsd, AD4: r.merchandise.fobBrl, AD5: r.merchandise.freightBrl,
      AD22: r.operational.insurance.brl, AD23: r.operational.iof.brl, AD24: r.operational.totalBrl, AC7: r.rates.ptaxWithMargin, AF2: r.rates.ptax,
    }
    for (const [addr, value] of Object.entries(expected)) expect(cell(sheet, addr).v, addr).toBe(value)
  })

  it('AC7 = AD2*(1+margem) com a margem do controle; o rótulo diz a margem', () => {
    const sheet = build(base({ ptax: { rate: 5, quotedAt: null, source: 'planilha', marginPct: 5.5 } }))
    expect(cell(sheet, 'AC7').f).toBe('AD2*1.055')
    expect(cell(sheet, 'AA7').v).toBe('PTAX + 5,5%')
    expect(cell(sheet, 'AD2').f).toBeUndefined()
  })

  it('sem packing list: Y11 em erro (#DIV/0!) como a fórmula faria', () => {
    const sheet = build(base({ packingList: [] }))
    expect(cell(sheet, 'Y11')).toMatchObject({ t: 'e', v: '#DIV/0!' })
  })
})

describe('linhas de custo por base e moeda', () => {
  const lineOf = (cost, extra = {}) => {
    const c = base(extra)
    c.operationalCosts = [cost, ...c.operationalCosts.filter((item) => item.key === 'iof')]
    return build(c)
  }

  it('USD por contêiner, USD por embarque, BRL por contêiner, BRL por embarque e BRL por CBM: fórmula do modelo', () => {
    expect(cell(lineOf({ key: 'a', label: 'A', currency: 'USD', basis: 'container', value: 3 }), 'AD9').f).toBe('AB9*$W$16*AC9')
    expect(cell(lineOf({ key: 'a', label: 'A', currency: 'USD', basis: 'shipment', value: 3 }), 'AD9').f).toBe('AB9*AC9')
    expect(cell(lineOf({ key: 'a', label: 'A', currency: 'BRL', basis: 'container', value: 3 }), 'AD9').f).toBe('AB9*$W$16')
    expect(cell(lineOf({ key: 'a', label: 'A', currency: 'BRL', basis: 'shipment', value: 3 }), 'AD9').f).toBe('AB9')
    expect(cell(lineOf({ key: 'a', label: 'A', currency: 'BRL', basis: 'cbm', value: 3 }), 'AD9').f).toBe('AB9*$V$16')
  })

  it('USD só tem AC (PTAX + margem); BRL não', () => {
    expect(cell(lineOf({ key: 'a', label: 'A', currency: 'USD', basis: 'container', value: 3 }), 'AC9').f).toBe('$AC$7')
    expect(cell(lineOf({ key: 'a', label: 'A', currency: 'BRL', basis: 'container', value: 3 }), 'AC9')).toBeUndefined()
  })

  it('override e US$ por CBM: só valor em AD, sem AB (aviso usd-por-cbm); override que fica na base do IOF leva a AB', () => {
    const ov = lineOf({ key: 'a', label: 'A', currency: 'BRL', basis: 'shipment', value: 321, override: true })
    expect(cell(ov, 'AB9')).toBeUndefined()
    expect(cell(ov, 'AD9')).toMatchObject({ v: 321 })
    expect(cell(ov, 'AD9').f).toBeUndefined()
    const cbm = lineOf({ key: 'a', label: 'A', currency: 'USD', basis: 'cbm', value: 3 })
    expect(cbm.warnings).toContain('usd-por-cbm')
    expect(cell(cbm, 'AD9').f).toBeUndefined()
    const inBase = lineOf({ key: 'a', label: 'A', currency: 'BRL', basis: 'shipment', value: 335, override: true, iofBase: true })
    expect(cell(inBase, 'AB9').v).toBe(335)
    expect(cell(inBase, 'AB23').f).toBe('(AB8+AB9)*0.02')
  })

  it('14 linhas de custo -> 12 + "Outros custos (2 linhas)" com o mesmo total; aviso outros-custos', () => {
    const c = base()
    c.operationalCosts = [
      ...Array.from({ length: 14 }, (_, i) => ({ key: `l${i}`, label: `LINHA ${i + 1}`, currency: 'BRL', basis: 'shipment', value: 10 * (i + 1) })),
      { key: 'iof', label: 'IOF', currency: 'USD', basis: 'shipment', value: null },
    ]
    const sheet = build(c)
    const r = computeControl(c, c.tariffs)
    expect(cell(sheet, 'AA20').v).toBe('LINHA 12')
    expect(cell(sheet, 'AA21').v).toBe('Outros custos (2 linhas)')
    expect(cell(sheet, 'AD21').v).toBe(130 + 140)
    expect(cell(sheet, 'AA22').v).toBe('Seguro Internacional')
    expect(cell(sheet, 'AD24').v).toBeCloseTo(r.operational.totalBrl, 9)
    expect(sheet.warnings).toContain('outros-custos')
  })

  it('exatamente 13 linhas não colapsa; 12 linhas deixam a vaga 21 vazia', () => {
    const c13 = base()
    c13.operationalCosts = [...Array.from({ length: 13 }, (_, i) => ({ key: `l${i}`, label: `L${i}`, currency: 'BRL', basis: 'shipment', value: 1 })), { key: 'iof', label: 'IOF', currency: 'USD', basis: 'shipment', value: null }]
    const sheet = build(c13)
    expect(cell(sheet, 'AA21').v).toBe('L12')
    expect(sheet.warnings).not.toContain('outros-custos')
    const c12 = base()
    c12.operationalCosts = c13.operationalCosts.slice(1)
    expect(cell(build(c12), 'AA21')).toBeUndefined()
  })

  it('colapso que tira linha da base do IOF: o IOF vira valor (o total não muda)', () => {
    const c = base()
    c.operationalCosts = [
      ...Array.from({ length: 14 }, (_, i) => ({ key: `u${i}`, label: `U${i}`, currency: 'USD', basis: 'shipment', value: 1 })),
      { key: 'iof', label: 'IOF', currency: 'USD', basis: 'shipment', value: null },
    ]
    const sheet = build(c)
    expect(cell(sheet, 'AB23').f).toBeUndefined()
    expect(cell(sheet, 'AB23').v).toBeCloseTo(computeControl(c, c.tariffs).operational.iof.usd, 9)
  })
})

describe('limites do parser e avisos', () => {
  it('200 itens -> itens-demais; 44 linhas de packing -> packing-demais; DG no LCL -> dg-lcl; sem avisos no caso normal', () => {
    expect(build(base()).warnings).toEqual([])
    const mk = (n) => base({ items: Array.from({ length: n }, (_, i) => ({ id: `i${i}`, orderNumber: String(i), po: 'P', sqCode: 'S', description: 'D', ncm: '1', qtyKg: 1, priceUsd: 1, iiPct: 0, ipiPct: 0 })) })
    expect(build(mk(199)).warnings).not.toContain('itens-demais') // o limite do parser é 199
    expect(build(mk(200)).warnings).toContain('itens-demais')
    const mp = (n) => base({ packingList: Array.from({ length: n }, (_, i) => ({ id: `p${i}`, po: 'P', netKg: 1, grossKg: 1, plt: 1, cbm: 1 })) })
    expect(build(mp(43)).warnings).not.toContain('packing-demais')
    expect(build(mp(44)).warnings).toContain('packing-demais')
    const items = base({ items: Array.from({ length: 200 }, (_, i) => ({ id: `i${i}`, orderNumber: String(i), po: 'P', sqCode: 'S', description: 'D', ncm: '1', qtyKg: 1, priceUsd: 1, iiPct: 0, ipiPct: 0 })) })
    expect(build(items).warnings).toContain('itens-demais')
    const pack = base({ packingList: Array.from({ length: 44 }, (_, i) => ({ id: `p${i}`, po: 'P', netKg: 1, grossKg: 1, plt: 1, cbm: 1 })) })
    expect(build(pack).warnings).toContain('packing-demais')
    expect(build(pack).cells.get('R16').f).toBe('SUM(R18:R61)')
    expect(build(base({ kind: 'LCL', dangerousGoods: true })).warnings).toContain('dg-lcl')
    expect(build(base({ kind: 'FCL', dangerousGoods: true })).warnings).not.toContain('dg-lcl')
  })

  it('avisos do motor entram na lista (custo incompleto) e na nota Q2', () => {
    const sheet = build(base({ packingList: [], tariffs: { ...SYNTHETIC_TARIFFS, despachante: undefined } }))
    expect(sheet.warnings).toEqual(expect.arrayContaining(['sem-packing-list', 'sem-tarifa:despachante']))
    expect(cell(sheet, 'Q2').v).toContain('Custo incompleto: o controle não tem packing list.')
  })

  it('describeExportWarnings: textos em pt-BR, tipo reimport x incomplete, código desconhecido tolerado', () => {
    expect(describeExportWarnings(['dg-lcl', 'sem-ptax', 'sem-tarifa:itapoa', 'x-novo'])).toEqual([
      { code: 'dg-lcl', kind: 'reimport', text: 'Carga perigosa no LCL: a planilha não guarda esse dado, e a armazenagem voltaria sem o fator IMO.' },
      { code: 'sem-ptax', kind: 'incomplete', text: 'Custo incompleto: o controle não tem PTAX.' },
      { code: 'sem-tarifa:itapoa', kind: 'incomplete', text: 'Custo incompleto: falta a tarifa itapoa.' },
      { code: 'x-novo', kind: 'incomplete', text: 'Aviso: x-novo.' },
    ])
    expect(describeExportWarnings(undefined)).toEqual([])
  })
})

describe('nota Q2, entradas e pureza', () => {
  it('nota: data, hora, revisão e vínculo; histórico (processId nulo) diz "somente leitura"', () => {
    const linked = build(base())
    expect(cell(linked, 'Q2').v).toBe('Exportado do Portal COMEX em 28/11/2026 · revisão 3 · Vinculado ao processo')
    const hist = build(base({ processId: null, status: 'historico' }))
    expect(cell(hist, 'Q2').v).toBe('Exportado do Portal COMEX em 28/11/2026 · revisão 3 · Histórico (somente leitura) · PTAX da planilha')
  })

  it('nota da Previsão (sem processo, status previsao): "Previsão (sem processo) · datas previstas"; não vira "Histórico"', () => {
    const prevision = build(base({ processId: null, status: 'previsao', kind: 'CONSOLIDADO' }))
    expect(cell(prevision, 'Q2').v).toBe('Exportado do Portal COMEX em 28/11/2026 · revisão 3 · Previsão (sem processo) · datas previstas')
    expect(cell(prevision, 'Q2').v).not.toMatch(/Histórico|somente leitura/)
  })

  it('Q17 leva a referência completa; entradas A:J e packing nas linhas certas; ID de pedido numérico vira número', () => {
    const sheet = build(base({ processRef: 'CON CN 37-26 (REF COMPLETA)' }))
    expect(cell(sheet, 'Q17').v).toBe('CON CN 37-26 (REF COMPLETA)')
    expect(cell(sheet, 'A2')).toMatchObject({ t: 'n', v: 1001 })
    expect(cell(sheet, 'C3').v).toBe('PO-B')
    expect(cell(sheet, 'R18')).toMatchObject({ v: 2000 })
    expect(cell(sheet, 'Q18').v).toBe('PO-A')
    expect(cell(sheet, 'R16').f).toBe('SUM(R18:R40)')
  })

  it('não muta a entrada', () => {
    const control = base()
    const before = JSON.stringify(control)
    build(control)
    expect(JSON.stringify(control)).toBe(before)
  })

  it('o módulo é puro: sem React, Firestore, xlsx, fflate, relógio nem toISOString; sem nomes próprios', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/features/controle/controlExcelSheet.js'), 'utf8').replace(/\/\/[^\n]*/g, '')
    expect(source).not.toMatch(/from 'react'|firebase|from 'xlsx'|fflate|Date\.now|new Date|toISOString|KRUEGER|IMPORTADORA/)
  })
})
