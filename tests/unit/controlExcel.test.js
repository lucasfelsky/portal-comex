// @vitest-environment jsdom
// Exportação do controle para .xlsx (C6.1): ida e volta sintética. controle -> buildControlsWorkbook -> leitura com `xlsx` (só no teste) ->
// parseControlSheet -> motor igual (R$ 0,01) e entradas iguais (menos as exceções documentadas). Dados 100% sintéticos.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { strFromU8, unzipSync } from 'fflate'
import { computeControl } from '../../src/features/controle/controlEngine'
import { buildControlsWorkbook, buildWorksheetXml, downloadControlsWorkbook } from '../../src/features/controle/controlExcel'
import { applyImportDecisions, buildImportPreview } from '../../src/features/controle/controlImport'
import { buildHistoricControlId } from '../../src/features/controle/controlModel'
import { parseControlSheet } from '../../src/features/controle/controlSheetParser'
import { readControlWorkbook } from '../../src/features/controle/controlWorkbook'
import { recalcMismatches } from './controlFormulaEval'
import { SYNTHETIC_TARIFFS, makeControl } from './controlSynthetic'

const TARIFF_DOCS = Object.entries(SYNTHETIC_TARIFFS).map(([table, entry]) => ({ table, id: entry.tariffId, validFrom: '2020-01-01', values: entry.values }))
const OPTIONS = { exportedAtKey: '2026-11-28', exportedAtTime: '10:30' }

// 2 contêineres: evita a ambiguidade "por contêiner" x "por embarque" do parser com 1 contêiner (exceção documentada).
const base = (id, overrides = {}) => makeControl(id, { draft: { ...makeControl(id).draft, containers: 2 }, ...overrides })

const lclDraft = { oceanFreightPerCntrUsd: 1000, containers: 2, ddl: '2030-03-04', etd: '2030-03-11', eta: '2030-04-20', pod: 'NVT', grossWeightKg: 2100 }
const CASES = {
  'FCL FOB': () => base('fcl-fob', { processRef: 'TESTE FCL 001-26' }),
  'FCL CFR': () => base('fcl-cfr', { processRef: 'TESTE FCL 002-26', incoterm: 'CFR' }),
  LCL: () => base('lcl', { processRef: 'TESTE LCL 003-26', kind: 'LCL', pod: 'NVT', draft: lclDraft }),
  'Consolidado DG': () => base('con-dg', { processRef: 'CON CN 901-26', kind: 'CONSOLIDADO', dangerousGoods: true }),
  'Itapoá no mínimo': () => base('minimo', { processRef: 'TESTE FCL 004-26', tariffs: { ...SYNTHETIC_TARIFFS, itapoa: { tariffId: 'itapoa_2020-01-01', values: { ...SYNTHETIC_TARIFFS.itapoa.values, storagePctCif: 0.01 } } } }),
  Aéreo: () => base('air', { processRef: 'AIR 005-26', kind: 'AEREO', pod: 'NVT', draft: lclDraft }),
  Histórico: () => base('hist-x', { processRef: 'TESTE HIST 006-26', sheetName: 'TESTE6-26', processId: null, status: 'historico', source: 'planilha' }),
  'Seguro negociado': () => base('seg', { processRef: 'TESTE FCL 007-26', insurance: { mode: 'manual', valueUsd: 40 } }),
  'IOF digitado': () => {
    const c = base('iof', { processRef: 'TESTE FCL 008-26' })
    c.operationalCosts = c.operationalCosts.map((cost) => (cost.key === 'iof' ? { ...cost, value: 210 } : cost))
    return c
  },
  'Linha override': () => {
    const c = base('ov', { processRef: 'TESTE FCL 009-26' })
    c.operationalCosts.splice(2, 0, { key: 'ajuste', label: 'AJUSTE', currency: 'BRL', basis: 'shipment', value: 321, override: true })
    return c
  },
  'Item sem valor comercial': () => {
    const c = base('semvalor', { processRef: 'TESTE FCL 010-26' })
    c.items[1] = { ...c.items[1], excludedFromCost: true }
    return c
  },
  'Linha com valor negativo': () => {
    const c = base('neg', { processRef: 'TESTE FCL 011-26' })
    c.operationalCosts.splice(1, 0, { key: 'desconto', label: 'DESCONTO', currency: 'BRL', basis: 'shipment', value: -150 })
    return c
  },
  'Linha por CBM e por contêiner em R$': () => {
    const c = base('cbm', { processRef: 'TESTE FCL 012-26' })
    c.operationalCosts.splice(1, 0, { key: 'por-cbm', label: 'POR CBM', currency: 'BRL', basis: 'cbm', value: 7 }, { key: 'brl-cntr', label: 'BRL POR CNTR', currency: 'BRL', basis: 'container', value: 11 }, { key: 'usd-emb', label: 'USD POR EMBARQUE', currency: 'USD', basis: 'shipment', value: 13 })
    return c
  },
}

async function exportOne(control, options = OPTIONS) {
  const report = []
  const bytes = await buildControlsWorkbook([control], { ...options, report })
  const workbook = XLSX.read(bytes, { type: 'array', cellFormula: true, cellDates: false, cellNF: true })
  const name = workbook.SheetNames[0]
  const sheet = workbook.Sheets[name]
  const cell = (addr) => (sheet[addr] ? { v: sheet[addr].v, f: sheet[addr].f } : undefined)
  const parsed = parseControlSheet({ sheetName: name, cell, dateFromSerial: (serial) => XLSX.SSF.parse_date_code(serial), tariffDocs: TARIFF_DOCS })
  return { bytes, workbook, name, sheet, cell, parsed, report: report[0] }
}

const close = (a, b, label) => {
  if (a === null || b === null) return expect(a, label).toBe(b)
  expect(Math.abs(a - b), `${label}: ${a} x ${b}`).toBeLessThanOrEqual(0.01)
}

function expectSameEngine(original, parsedControl) {
  const a = computeControl(original, original.tariffs)
  const b = computeControl(parsedControl, parsedControl.tariffs)
  for (const path of [
    ['totals', 'operationalBrl'], ['totals', 'netKgBrl'], ['totals', 'netKgUsd'], ['taxes', 'ii'], ['taxes', 'ipi'], ['taxes', 'pis'], ['taxes', 'cofins'],
    ['afrmm', 'brl'], ['operational', 'totalBrl'], ['operational', 'insurance', 'brl'], ['storage', 'totalBrl'], ['broker', 'totalBrl'],
    ['merchandise', 'fobBrl'], ['merchandise', 'freightBrl'], ['quantities', 'containers'], ['rates', 'ptaxWithMargin'],
  ]) {
    const get = (r) => path.reduce((o, k) => o?.[k], r)
    close(get(a), get(b), path.join('.'))
  }
  close(a.operational.iof?.brl ?? 0, b.operational.iof?.brl ?? 0, 'iof.brl')
  a.items.forEach((item, i) => {
    for (const key of ['fobUsd', 'cfrUsd', 'iiBrl', 'ipiBrl', 'netKgBrl']) close(item[key], b.items[i][key], `item ${i} ${key}`)
  })
}

const pickItem = (item) => ({ orderNumber: item.orderNumber, poDate: item.poDate ?? null, po: item.po, sqCode: item.sqCode, description: item.description, ncm: item.ncm, ipiPct: item.ipiPct, iiPct: item.iiPct, qtyKg: item.qtyKg, priceUsd: item.priceUsd, excluded: item.excludedFromCost === true })

describe('ida e volta sintética: arquivo exportado -> parseControlSheet -> motor igual', () => {
  for (const [label, make] of Object.entries(CASES)) {
    it(label, async () => {
      const control = make()
      const { parsed, name, cell, report } = await exportOne(control)
      const parsedControl = parsed.control

      // (d) tipo igual (o nome da aba carrega CN/DG/AIR) e layout certo
      expect(parsedControl.kind).toBe(control.kind)
      expect(parsed.layout).toBe(control.kind === 'LCL' || control.kind === 'AEREO' ? 'LCL' : 'FCL')
      // (e) processRef = Q17; histórico mantém o nome da aba
      expect(parsedControl.processRef).toBe(control.processRef)
      if (control.sheetName) expect(name).toBe(control.sheetName)
      expect(report.warnings).toEqual([])

      // (a) motor igual (R$ 0,01)
      expectSameEngine(control, parsedControl)

      // (b) entradas iguais
      expect(parsedControl.items.map(pickItem)).toEqual(control.items.map(pickItem))
      expect(parsedControl.packingList.map(({ po, netKg, grossKg, pkgs, plt, cbm }) => ({ po, netKg, grossKg, pkgs: pkgs ?? 0, plt, cbm }))).toEqual(
        control.packingList.map(({ po, netKg, grossKg, pkgs, plt, cbm }) => ({ po, netKg, grossKg, pkgs: pkgs ?? 0, plt, cbm }))
      )
      expect(parsedControl.incoterm).toBe(control.incoterm)
      expect(parsedControl.pod).toBe(control.pod)
      expect(parsedControl.ptax.rate).toBe(control.ptax.rate)
      expect(parsedControl.ptax.marginPct).toBe(control.ptax.marginPct)
      expect(parsedControl.draft).toMatchObject({ etd: control.draft.etd, eta: control.draft.eta, ddl: control.draft.ddl, containers: control.draft.containers, oceanFreightPerCntrUsd: control.draft.oceanFreightPerCntrUsd })
      expect(parsedControl.dangerousGoods).toBe(control.kind === 'LCL' || control.kind === 'AEREO' ? false : control.dangerousGoods === true)
      expect(parsedControl.insurance?.mode).toBe(control.insurance?.mode)
      if (control.insurance?.mode === 'manual') expect(parsedControl.insurance.valueUsd).toBeCloseTo(control.insurance.valueUsd, 6)
      const costs = (c) => c.operationalCosts.filter((cost) => cost.key !== 'iof').map(({ label: l, currency, basis, value, override }) => ({ l, currency, basis, value: override ? undefined : value, override: override === true }))
      const own = costs(control)
      const back = costs(parsedControl).map((cost) => (cost.override ? { ...cost, value: undefined } : cost))
      expect(back.map((cost) => cost.l)).toEqual(own.map((cost) => cost.l))
      expect(back.map(({ currency, basis, override }) => ({ currency, basis, override }))).toEqual(own.map(({ currency, basis, override }) => ({ currency, basis, override })))
      expect(back.map((cost) => cost.value)).toEqual(own.map((cost) => cost.value))
      const iofOf = (c) => c.operationalCosts.find((cost) => cost.key === 'iof')
      expect(iofOf(parsedControl)?.value ?? null).toBe(iofOf(control)?.value ?? null)

      // (c) o `expected` do parser (as células lidas) = o resultado do motor: o arquivo seria EXATA na paridade
      const result = computeControl(control, control.tariffs)
      const e = parsed.expected
      close(e.ii, result.taxes.ii, 'Y2')
      close(e.ipi, result.taxes.ipi, 'Y3')
      close(e.pis, result.taxes.pis, 'Y4')
      close(e.cofins, result.taxes.cofins, 'Y5')
      close(e.afrmmBrl, result.afrmm.brl, 'Y6')
      close(e.operationalBrl, result.operational.totalBrl, 'Y7')
      close(e.storageBrl, result.storage.totalBrl, 'Y8')
      close(e.brokerBrl, result.broker.totalBrl, 'Y9')
      close(e.netKgBrl, result.totals.netKgBrl, 'Y11')
      close(e.netKgUsd, result.totals.netKgUsd, 'Y13')
      close(e.fobBrl, result.merchandise.fobBrl, 'AD4')
      close(e.freightBrl, result.merchandise.freightBrl, 'AD5')
      close(e.insuranceBrl, result.operational.insurance.brl, 'seguro')
      close(e.iofBrl, result.operational.iof?.brl ?? 0, 'IOF')
      close(e.storageTotalBrl, result.storage.totalBrl, 'armazenagem')
      close(e.afrmmTotalBrl, result.afrmm.brl, 'AFRMM')
      close(e.brokerTotalBrl, result.broker.totalBrl, 'despachante')
      e.items.forEach((item, i) => {
        for (const key of ['fobUsd', 'cfrUsd', 'iiBrl', 'ipiBrl', 'netKgBrl']) close(item[key], result.items[i][key], `expected item ${i} ${key}`)
      })
      expect(cell('Q17').v).toBe(control.processRef)
    })
  }
})

describe('marcadoras e fórmulas do modelo', () => {
  it('Y8 = AD37 só no LCL/Aéreo; AA26 com "DG" só na carga perigosa FCL/Consolidado', async () => {
    const fcl = await exportOne(CASES['FCL FOB']())
    const lcl = await exportOne(CASES.LCL())
    expect(fcl.sheet.Y8.f).toBe('AD30')
    expect(lcl.sheet.Y8.f).toBe('AD37')
    expect(fcl.sheet.AA26.v).not.toMatch(/DG/i)
    const dg = await exportOne(CASES['Consolidado DG']())
    expect(dg.sheet.AA26.v).toMatch(/DG/)
    expect(dg.name).toBe('DG901-26')
  })

  it('seguro automático = (AD4+AD5)*AB22*AC22 e negociado só valor; IOF automático lista as ABs da base', async () => {
    const auto = await exportOne(CASES['FCL FOB']())
    expect(auto.sheet.AD22.f).toBe('(AD4+AD5)*AB22*AC22')
    expect(auto.sheet.AB23.f).toBe('(AB8+AB9+AB11)*0.02')
    expect(auto.sheet.AB23.f).toMatch(/^\(AB8\+AB\d+\+AB\d+\)\*0\.02$/)
    const manual = await exportOne(CASES['Seguro negociado']())
    expect(manual.sheet.AD22.f).toBeUndefined()
    expect(manual.sheet.AD22.v).toBeCloseTo(40 * 5.5, 6)
    const iof = await exportOne(CASES['IOF digitado']())
    expect(iof.sheet.AB23.f).toBeUndefined()
    expect(iof.sheet.AB23.v).toBe(210)
  })

  it('correções do Portal viram fórmula: MAX no Itapoá e IMO no NVT', async () => {
    const minimo = await exportOne(CASES['Itapoá no mínimo']())
    expect(minimo.sheet.AD27.f).toBe('MAX(AB27*(AD5+AD4),AF27)')
    expect(minimo.sheet.AD27.v).toBe(500) // o mínimo vale mais que 0,01% do CIF
    const lcl = await exportOne(CASES.LCL())
    expect(lcl.sheet.AD27.f).toBe('MAX(($AD$4+$AD$5)*$AB$27,$AF$27)')
    expect(lcl.sheet.AD28.f).toBe('MAX(($AD$5+$AD$4)*$AB$28,$AF$28)')
    expect(lcl.sheet.AD37.f).toBe('SUM(AD27:AD35)')
    const imo = CASES.LCL()
    imo.dangerousGoods = true
    const dg = await exportOne(imo)
    expect(dg.sheet.AD37.f).toBe('SUM(AD27:AD35)*2.5')
    expect(dg.sheet.AD37.v).toBeCloseTo(computeControl(imo, imo.tariffs).storage.totalBrl, 6)
    expect(dg.report.warnings).toContain('dg-lcl')
  })

  it('K/L sem IFS de matriz nem _xlfn; AD2 é número (sem #VALUE!); AF2 = AD2; AC7 = AD2*(1+margem)', async () => {
    const { sheet, bytes } = await exportOne(CASES['FCL FOB']())
    expect(sheet.K2.f).toBe('IFERROR(IF($V$12="FOB",J2*I2,IF($V$12="CFR",(J2-$S$12)*I2,"")),"")')
    expect(sheet.L2.f).toBe('IFERROR(IF($V$12="FOB",(J2+$S$12)*I2,IF($V$12="CFR",J2*I2,"")),"")')
    expect(sheet.AD2).toMatchObject({ t: 'n', v: 5 })
    expect(sheet.AD2.f).toBeUndefined()
    expect(sheet.AF2.f).toBe('AD2')
    expect(sheet.AC7.f).toBe('AD2*1.1')
    const xml = Object.values(unzipSync(bytes)).map((file) => strFromU8(file)).join('\n')
    expect(xml).not.toMatch(/_xlfn|#VALUE!|t="array"/)
  })

  it('item sem valor comercial: K..N vazios e O = IFERROR((J*AF2)+Y11,"")', async () => {
    const { sheet } = await exportOne(CASES['Item sem valor comercial']())
    expect(sheet.K3).toBeUndefined()
    expect(sheet.N3).toBeUndefined()
    expect(sheet.O3.f).toBe('IFERROR((J3*$AF$2)+$Y$11,"")')
    expect(sheet.K2.f).toBeDefined()
  })

  it('o cache de cada célula calculada é o campo do motor, sem arredondar', async () => {
    const control = CASES['FCL FOB']()
    const { sheet } = await exportOne(control)
    const r = computeControl(control, control.tariffs)
    expect(sheet.Y11.v).toBe(r.totals.netKgBrl)
    expect(sheet.Y7.v).toBe(r.operational.totalBrl)
    expect(sheet.AC7.v).toBe(r.rates.ptaxWithMargin)
    expect(sheet.AD22.v).toBe(r.operational.insurance.brl)
    expect(sheet.O2.v).toBe(r.items[0].netKgBrl)
    expect(sheet.AD30.v).toBe(r.storage.totalBrl)
  })

  it('S12 e W16: draft.containers manda; sem ele, ROUNDUP(V16/56,0)', async () => {
    const a = await exportOne(CASES['FCL FOB']())
    expect(a.sheet.W16.f).toBeUndefined()
    expect(a.sheet.W16.v).toBe(2)
    const c = CASES['FCL FOB']()
    c.draft = { ...c.draft, containers: null }
    const b = await exportOne(c)
    expect(b.sheet.W16.f).toBe('ROUNDUP(V16/56,0)')
    expect(b.sheet.W16.v).toBe(1)
    expect(b.sheet.R16.f).toBe('SUM(R18:R40)')
  })

  it('datas como serial com o formato dd/mm/yy;@; ETD 11/03/2030 = 47553', async () => {
    const { sheet } = await exportOne(CASES['FCL FOB']())
    expect(sheet.V15).toMatchObject({ t: 'n', v: 47593, z: 'dd/mm/yy;@' })
    expect(sheet.U15.v).toBe(47553)
    expect(sheet.W15.f).toBe('V15-U15')
    expect(sheet.W15.v).toBe(40)
  })

  it('K..O pré-preenchidos até a linha 40 (como o modelo), com o cache da própria fórmula; a 41 fica vazia', async () => {
    const { sheet } = await exportOne(CASES['FCL FOB']())
    expect(sheet.K40.f).toBe('IFERROR(IF($V$12="FOB",J40*I40,IF($V$12="CFR",(J40-$S$12)*I40,"")),"")')
    expect(sheet.K40.v).toBe(0)
    expect(sheet.O40.v).toBe('')
    expect(sheet.K41).toBeUndefined()
    expect(sheet.K3.f).toContain('J3*I3')
    expect(sheet.K4.v).toBe(0) // linha vazia logo depois dos 2 itens
  })

  it('Q2 leva a nota do Portal (revisão, vínculo, data); histórico diz "Histórico (somente leitura)"', async () => {
    const vinculado = await exportOne(CASES['FCL FOB']())
    expect(vinculado.sheet.Q2.v).toBe('Exportado do Portal COMEX em 28/11/2026 às 10:30 · revisão 3 · Vinculado ao processo')
    const historico = await exportOne(CASES.Histórico())
    expect(historico.sheet.Q2.v).toContain('Histórico (somente leitura) · PTAX da planilha')
  })
})

describe('limites do parser e avisos', () => {
  it('mais de 13 linhas de custo: 12 normais + "Outros custos (N linhas)" com o mesmo total do Agente', async () => {
    const c = CASES['FCL FOB']()
    const extra = Array.from({ length: 12 }, (_, i) => ({ key: `extra-${i}`, label: `EXTRA ${i + 1}`, currency: 'BRL', basis: 'shipment', value: 10 + i }))
    c.operationalCosts.splice(1, 0, ...extra) // 3 originais + 12 = 15 linhas (fora o IOF)
    const { sheet, report } = await exportOne(c)
    expect(report.warnings).toContain('outros-custos')
    expect(sheet.AA21.v).toBe('Outros custos (3 linhas)')
    expect(sheet.AD21.f).toBeUndefined()
    const r = computeControl(c, c.tariffs)
    const rest = r.operational.lines.slice(12).reduce((sum, line) => sum + line.brl, 0)
    expect(sheet.AD21.v).toBeCloseTo(rest, 6)
    expect(sheet.AD24.v).toBeCloseTo(r.operational.totalBrl, 6)
    expect(sheet.Y7.v).toBeCloseTo(r.operational.totalBrl, 6)
    expect(sheet.Q2.v).toContain('Há mais de 13 linhas de custo')
  })

  it('200 itens -> aviso itens-demais; 44 linhas de packing -> packing-demais; US$ por CBM -> usd-por-cbm', async () => {
    const many = CASES['FCL FOB']()
    many.items = Array.from({ length: 200 }, (_, i) => ({ id: `i${i}`, order: i, orderNumber: String(1000 + i), po: 'PO', sqCode: 'SQ', description: `Item ${i}`, ncm: '29000000', qtyKg: 10, priceUsd: 1, iiPct: 0, ipiPct: 0 }))
    expect((await exportOne(many)).report.warnings).toContain('itens-demais')
    const pack = CASES['FCL FOB']()
    pack.packingList = Array.from({ length: 44 }, (_, i) => ({ id: `p${i}`, po: 'PO-A', netKg: 10, grossKg: 11, plt: 1, cbm: 1 }))
    const packed = await exportOne(pack)
    expect(packed.report.warnings).toContain('packing-demais')
    expect(packed.sheet.R16.f).toBe('SUM(R18:R61)')
    const cbm = CASES['FCL FOB']()
    cbm.operationalCosts.splice(1, 0, { key: 'usd-cbm', label: 'US$ POR CBM', currency: 'USD', basis: 'cbm', value: 3 })
    const exported = await exportOne(cbm)
    expect(exported.report.warnings).toContain('usd-por-cbm')
    expect(exported.sheet.AD10.f).toBeUndefined() // só valor
  })

  it('custo incompleto (sem packing, sem PTAX, sem tarifa) entra no relatório e na nota Q2, sem lançar', async () => {
    const c = CASES['FCL FOB']()
    c.packingList = []
    c.ptax = { rate: 0, quotedAt: null, source: 'planilha', marginPct: 0 }
    c.tariffs = {}
    const { report, sheet } = await exportOne(c)
    expect(report.warnings).toEqual(expect.arrayContaining(['sem-packing-list', 'sem-ptax', 'sem-tarifa:tributos', 'sem-tarifa:despachante']))
    expect(sheet.Q2.v).toContain('Custo incompleto: o controle não tem packing list.')
  })
})

describe('estrutura do arquivo', () => {
  it('partes do OOXML, aba com o nome esperado, mesclagens do modelo e calcPr com recálculo ao abrir', async () => {
    const { bytes, workbook } = await exportOne(CASES['Consolidado DG']())
    const files = unzipSync(bytes)
    expect(Object.keys(files)[0]).toBe('[Content_Types].xml')
    expect(Object.keys(files).sort()).toEqual(['[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml'])
    expect(workbook.SheetNames).toEqual(['DG901-26'])
    expect(strFromU8(files['xl/workbook.xml'])).toContain('<calcPr calcId="0" fullCalcOnLoad="1"/>')
    expect(Object.keys(files).some((name) => name.includes('calcChain'))).toBe(false)
    const merges = workbook.Sheets['DG901-26']['!merges'].map((range) => XLSX.utils.encode_range(range)).sort()
    expect(merges).toEqual(['AA1:AC1', 'AA24:AC24', 'AA30:AC30', 'AA35:AC35', 'AA40:AC40', 'Q1:V1', 'Q10:R10', 'Q11:R11', 'Q12:R12', 'Q13:R13', 'Q2:V6', 'Q8:R8', 'Q9:R9', 'T12:U12', 'T7:V7', 'T8:U8', 'T9:U9', 'X1:Y1'].sort())
  })

  it('styles.xml: contábil R$/US$, 0.00%, dd/mm/yy;@, negrito e as cores do modelo', async () => {
    const { bytes } = await exportOne(CASES['FCL FOB']())
    const styles = strFromU8(unzipSync(bytes)['xl/styles.xml'])
    expect(styles).toContain('formatCode="_-[$R$-416]\\ * #,##0.00_-;')
    expect(styles).toContain('[$$-409]*')
    expect(styles).toContain('formatCode="0.00%"')
    expect(styles).toContain('formatCode="dd/mm/yy;@"')
    expect(styles).toContain('<b/>')
    for (const color of ['FFFFFF00', 'FFFFC000', 'FFFF0000', 'FFC5E0B3']) expect(styles).toContain(`rgb="${color}"`)
    expect(styles).toContain('wrapText="1"')
    expect(styles).toContain('fontId="1"') // células em negrito usam a fonte 1
    expect(styles).toMatch(/fillId="[2-9]"/) // e as de cor, os preenchimentos
  })

  it('nenhum nome próprio, razão social, CNPJ nem #VALUE! no arquivo', async () => {
    const { bytes } = await exportOne(CASES['FCL FOB']())
    const xml = Object.values(unzipSync(bytes)).map((file) => strFromU8(file)).join('\n')
    expect(xml).not.toMatch(/KRUEGER|IMPORTADORA|CNPJ|LTDA|#VALUE!/i)
  })

  it('texto com & < > " \' e acentos passa pelo leitor (escape XML)', async () => {
    const c = CASES['FCL FOB']()
    c.items[0] = { ...c.items[0], description: 'Resina A&B <teste> "x" \'y\' ação' }
    c.processRef = 'TESTE & CIA <1>'
    const { sheet, bytes } = await exportOne(c)
    const xml = strFromU8(unzipSync(bytes)['xl/worksheets/sheet1.xml'])
    expect(xml).toContain('Resina A&amp;B &lt;teste&gt; &quot;x&quot; &apos;y&apos; ação') // o XML em si está escapado (o leitor é tolerante)
    expect(xml).not.toMatch(/A&B|<teste>/)
    expect(sheet.E2.v).toBe('Resina A&B <teste> "x" \'y\' ação')
    expect(sheet.Q17.v).toBe('TESTE & CIA <1>')
  })

  it('nome da aba com & < > " \' passa pelo escape do workbook.xml (arquivo bem formado, leitor devolve o nome)', async () => {
    const c = CASES['FCL FOB']()
    c.processRef = 'P&G <x> "a" b\'c'
    const { bytes, name, workbook } = await exportOne(c)
    expect(name).toBe('P&G <x> "a" b\'c')
    expect(workbook.SheetNames).toEqual(['P&G <x> "a" b\'c'])
    const xml = strFromU8(unzipSync(bytes)['xl/workbook.xml'])
    expect(xml).toContain('name="P&amp;G &lt;x&gt; &quot;a&quot; b&apos;c"')
    expect(xml).not.toContain('name="P&G')
  })

  it('texto com espaço no início/fim leva xml:space="preserve" no XML escrito', async () => {
    const c = CASES['FCL FOB']()
    c.items[0] = { ...c.items[0], description: '  com espaços  ' }
    const { bytes } = await exportOne(c)
    const xml = strFromU8(unzipSync(bytes)['xl/worksheets/sheet1.xml'])
    expect(xml).toContain('<t xml:space="preserve">  com espaços  </t>')
  })

  it('serial de data: 01/01 e 31/12 batem com o Excel', async () => {
    const c = CASES['FCL FOB']()
    c.draft = { ...c.draft, etd: '2026-01-01', eta: '2026-12-31', ddl: '2026-12-30' }
    c.items[0] = { ...c.items[0], poDate: '2026-02-28' }
    const { sheet, parsed } = await exportOne(c)
    expect(sheet.U15.v).toBe(46023)
    expect(sheet.V15.v).toBe(46387)
    expect(sheet.B2.v).toBe(46081)
    expect(parsed.control.draft).toMatchObject({ etd: '2026-01-01', eta: '2026-12-31', ddl: '2026-12-30' })
    expect(parsed.control.items[0].poDate).toBe('2026-02-28')
  })

  it('várias abas: nomes únicos e o relatório; sem controle lança; mais de 300 abas lança', async () => {
    const a = CASES['FCL FOB']()
    const b = CASES['FCL FOB']()
    b.id = 'outro'
    const report = []
    const bytes = await buildControlsWorkbook([a, b], { ...OPTIONS, report })
    const workbook = XLSX.read(bytes, { type: 'array' })
    expect(workbook.SheetNames).toEqual(['TESTE FCL 001-26', 'TESTE FCL 001-26 (2)'])
    expect(report.map((item) => item.name)).toEqual(workbook.SheetNames)
    await expect(buildControlsWorkbook([], OPTIONS)).rejects.toThrow('Nenhum controle')
    await expect(buildControlsWorkbook(Array.from({ length: 301 }, () => a), OPTIONS)).rejects.toThrow('300 abas')
    const at300 = await buildControlsWorkbook(Array.from({ length: 300 }, () => a), OPTIONS)
    expect(XLSX.read(at300, { type: 'array' }).SheetNames).toHaveLength(300)
  })

  it('progresso em lotes de 20 e a ordem das abas segue a lista', async () => {
    const list = Array.from({ length: 45 }, (_, i) => ({ ...CASES['FCL FOB'](), id: `c${i}`, processRef: `TESTE LOTE ${String(i).padStart(2, '0')}-26` }))
    const steps = []
    const bytes = await buildControlsWorkbook(list, { ...OPTIONS, onProgress: (done, total) => steps.push([done, total]) })
    expect(steps).toEqual([[20, 45], [40, 45], [45, 45]])
    expect(XLSX.read(bytes, { type: 'array' }).SheetNames.slice(0, 3)).toEqual(['TESTE LOTE 00-26', 'TESTE LOTE 01-26', 'TESTE LOTE 02-26'])
  })

  it('buildWorksheetXml: célula vazia estilizada sai sem valor e linha 1 não tem altura customizada fora do modelo', () => {
    const styles = { register: () => 0 }
    const xml = buildWorksheetXml({ cells: new Map([['A1', { t: 's', v: '' }], ['B1', { t: 'n', v: 1 }]]), merges: [], cols: {}, rowHeights: {} }, styles)
    expect(xml).toContain('<c r="A1"/>')
    expect(xml).toContain('<c r="B1"><v>1</v></c>')
    expect(xml).toContain('<dimension ref="A1:B1"/>')
  })

  it('download: Blob .xlsx, âncora com o nome e o nome devolvido', async () => {
    const original = { create: URL.createObjectURL, revoke: URL.revokeObjectURL }
    const created = []
    URL.createObjectURL = (blob) => {
      created.push(blob)
      return 'blob:teste'
    }
    URL.revokeObjectURL = () => {}
    const clicks = []
    const proto = HTMLAnchorElement.prototype
    const originalClick = proto.click
    proto.click = function click() {
      clicks.push({ download: this.download, href: this.href })
    }
    try {
      const name = await downloadControlsWorkbook([CASES['FCL FOB']()], 'Controle TESTE 2026-11-28.xlsx', OPTIONS)
      expect(name).toBe('Controle TESTE 2026-11-28.xlsx')
      expect(clicks).toEqual([{ download: 'Controle TESTE 2026-11-28.xlsx', href: 'blob:teste' }])
      expect(created[0].type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      expect(document.querySelector('a[download]')).toBeNull()
    } finally {
      proto.click = originalClick
      URL.createObjectURL = original.create
      URL.revokeObjectURL = original.revoke ?? (() => {}) // o setTimeout de 1 s do download ainda dispara depois do teste
    }
  })

  it('o módulo não importa fflate de forma estática nem usa toISOString; nenhum texto de pessoa/empresa', () => {
    for (const file of ['controlExcel.js', 'controlExcelSheet.js', 'controlExcelLayout.js']) {
      const source = readFileSync(resolve(process.cwd(), 'src/features/controle', file), 'utf8').replace(/\/\/[^\n]*/g, '')
      expect(source, file).not.toMatch(/^\s*import[^\n]*from\s+['"]fflate['"]/m)
      expect(source, file).not.toMatch(/toISOString/)
      expect(source, file).not.toMatch(/KRUEGER|IMPORTADORA/i)
    }
    expect(readFileSync(resolve(process.cwd(), 'src/features/controle/controlExcel.js'), 'utf8')).toMatch(/await import\('fflate'\)/)
  })
})

describe('recálculo: o Excel abrindo o arquivo mostra os números do Portal (avaliador mínimo de fórmulas)', () => {
  for (const [label, make] of Object.entries(CASES)) {
    it(label, async () => {
      const { sheet } = await exportOne(make())
      expect(recalcMismatches(sheet)).toEqual([])
    })
  }

  it('com avisos (custo incompleto, 15 linhas de custo, US$ por CBM) o recálculo também não muda nada que o arquivo afirma', async () => {
    const c = CASES['FCL FOB']()
    c.operationalCosts.splice(1, 0, ...Array.from({ length: 12 }, (_, i) => ({ key: `extra-${i}`, label: `EXTRA ${i}`, currency: 'BRL', basis: 'shipment', value: 10 + i })))
    expect(recalcMismatches((await exportOne(c)).sheet)).toEqual([])
    const incompleto = CASES['FCL FOB']()
    incompleto.packingList = []
    expect(recalcMismatches((await exportOne(incompleto)).sheet)).toEqual([])
    const cfr = CASES['FCL CFR']()
    cfr.items = []
    expect(recalcMismatches((await exportOne(cfr)).sheet)).toEqual([])
  })
})

describe('planilha da lista (C6.2): reimportar pela tela da C4 é idempotente', () => {
  const historic = (id, ref, sheetName, overrides = {}) => base(id, { processRef: ref, sheetName, processId: null, status: 'historico', source: 'planilha', ...overrides })

  async function reimport(controls, { processes = [], existingIds }) {
    const bytes = await buildControlsWorkbook(controls, OPTIONS)
    const read = await readControlWorkbook(bytes)
    const preview = buildImportPreview({ sheets: read.sheets, processes, existingIds, tariffDocs: TARIFF_DOCS })
    return { read, preview, applied: applyImportDecisions(preview, {}) }
  }

  it('só históricos: o leitor da C4 vê uma aba por controle e nada novo é criado ("N já existiam")', async () => {
    const controls = [historic('h1', 'TESTE HIST 901-26', 'TESTE901-26'), historic('h2', 'TESTE HIST 902-26', 'CN902-26', { kind: 'CONSOLIDADO' }), historic('h3', 'TESTE HIST 903-26', 'TESTE903-26', { kind: 'LCL', pod: 'NVT', draft: lclDraft })]
    const existingIds = new Set(controls.map((c) => buildHistoricControlId(c.sheetName)))
    const { read, preview, applied } = await reimport(controls, { existingIds })
    expect(read.meta.controlCount).toBe(3)
    expect(preview.rows.map((row) => row.sheetName)).toEqual(['TESTE901-26', 'CN902-26', 'TESTE903-26'])
    expect(preview.rows.map((row) => row.parsedKind)).toEqual(['FCL', 'CONSOLIDADO', 'LCL'])
    expect(applied.counts).toMatchObject({ create: 0, alreadyImported: 3, errors: 0 })
    expect(applied.pending).toEqual([])
  })

  it('vinculado: a referência em Q17 casa com o processo e o controle já existe', async () => {
    const linked = base('proc-x', { processRef: 'TESTE FCL 910-26' })
    const processes = [{ id: 'proc-x', name: 'TESTE FCL 910-26', category: 'FCL', items: [] }]
    const { applied } = await reimport([linked], { processes, existingIds: new Set(['proc-x']) })
    expect(applied.counts).toMatchObject({ create: 0, alreadyImported: 1 })
  })

  it('arquivo exportado de um controle sem existente SERIA criado (a C4 só cria): provando que o teste enxerga a diferença', async () => {
    const { applied } = await reimport([historic('h9', 'TESTE HIST 909-26', 'TESTE909-26')], { existingIds: new Set() })
    expect(applied.counts.create).toBe(1)
  })

  it('o leitor da C4 aceita o arquivo de 300 abas (limites de tamanho, expansão e abas)', async () => {
    const one = historic('h', 'TESTE HIST 900-26', 'TESTE900-26')
    const list = Array.from({ length: 300 }, (_, i) => ({ ...one, id: `h${i}`, sheetName: `TESTE${String(i).padStart(3, '0')}-26`, processRef: `TESTE HIST ${i}-26` }))
    const bytes = await buildControlsWorkbook(list, OPTIONS)
    expect(bytes.length).toBeLessThan(10 * 1024 * 1024)
    const read = await readControlWorkbook(bytes)
    expect(read.meta.controlCount).toBe(300)
  })
})
