// Layout da exportação (C6): nomes de aba, nome do arquivo, layout por tipo, mesclagens e rótulos genéricos. Dados sintéticos.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CONTROL_EXCEL_COST_SLOTS,
  CONTROL_EXCEL_FILLS,
  CONTROL_EXCEL_FORMATS,
  CONTROL_EXCEL_LAYOUTS,
  CONTROL_EXCEL_MAX_ITEMS,
  CONTROL_EXCEL_MAX_PACKING,
  CONTROL_EXCEL_MAX_SHEETS,
  buildExportSheetName,
  exportFileName,
  layoutForControl,
} from '../../src/features/controle/controlExcelLayout'
import { isControlSheetName, parseControlSheet } from '../../src/features/controle/controlSheetParser'

const control = (overrides) => ({ processRef: 'TESTE FCL 001-26', kind: 'FCL', dangerousGoods: false, sheetName: null, ...overrides })

describe('constantes', () => {
  it('13 vagas de custo, 199 itens, 43 linhas de packing e 300 abas (limites do parser e da tela)', () => {
    expect(CONTROL_EXCEL_COST_SLOTS).toBe(13)
    expect(CONTROL_EXCEL_MAX_ITEMS).toBe(199)
    expect(CONTROL_EXCEL_MAX_PACKING).toBe(43)
    expect(CONTROL_EXCEL_MAX_SHEETS).toBe(300)
  })

  it('formatos do modelo e as cores', () => {
    expect(CONTROL_EXCEL_FORMATS.date).toBe('dd/mm/yy;@')
    expect(CONTROL_EXCEL_FORMATS.rs).toContain('[$R$-416]')
    expect(CONTROL_EXCEL_FORMATS.usd).toContain('[$$-409]')
    expect(CONTROL_EXCEL_FORMATS.pct2).toBe('0.00%')
    expect(CONTROL_EXCEL_FILLS).toMatchObject({ input: 'FFFFFF00', orange: 'FFFFC000', red: 'FFFF0000' })
  })
})

describe('layoutForControl', () => {
  it('FCL e Consolidado usam o layout FCL; LCL e Aéreo, o LCL', () => {
    expect(layoutForControl(control({ kind: 'FCL' }))).toBe('FCL')
    expect(layoutForControl(control({ kind: 'CONSOLIDADO' }))).toBe('FCL')
    expect(layoutForControl(control({ kind: 'LCL' }))).toBe('LCL')
    expect(layoutForControl(control({ kind: 'AEREO' }))).toBe('LCL')
    expect(layoutForControl(null)).toBe('FCL')
  })
})

describe('buildExportSheetName', () => {
  it('Consolidado: "CON CN 91-26" -> "CN91-26"; com carga perigosa "DG91-26"; sem número cai na referência', () => {
    expect(buildExportSheetName(control({ kind: 'CONSOLIDADO', processRef: 'CON CN 91-26' }))).toBe('CN91-26')
    expect(buildExportSheetName(control({ kind: 'CONSOLIDADO', processRef: 'CON DG 91-26', dangerousGoods: true }))).toBe('DG91-26')
    expect(buildExportSheetName(control({ kind: 'CONSOLIDADO', processRef: 'CON CN 901-26' }))).toBe('CN901-26')
    expect(buildExportSheetName(control({ kind: 'CONSOLIDADO', processRef: 'SEM NUMERO' }))).toBe('SEM NUMERO')
  })

  it('sequencial de 1 dígito: "CON CN 7-27" -> "CN07-27" (volta como CONSOLIDADO)', () => {
    expect(buildExportSheetName(control({ kind: 'CONSOLIDADO', processRef: 'CON CN 7-27' }))).toBe('CN07-27')
    expect(buildExportSheetName(control({ kind: 'CONSOLIDADO', processRef: 'CON DG 7-27', dangerousGoods: true }))).toBe('DG07-27')
  })

  it('nome reservado do Excel "History" (em qualquer caixa) ganha prefixo', () => {
    expect(buildExportSheetName(control({ processRef: 'History' }))).toBe('Controle History')
    expect(buildExportSheetName(control({ sheetName: 'HISTORY' }))).toBe('Controle HISTORY')
    expect(buildExportSheetName(control({ processRef: 'History 2' }))).toBe('History 2')
  })

  it('o nome do consolidado faz o parser reconhecer CONSOLIDADO (CN/DG + dígito) e o do FCL não', () => {
    const cell = () => undefined
    const kindOf = (name) => parseControlSheet({ sheetName: name, cell, dateFromSerial: () => null }).control.kind
    expect(kindOf(buildExportSheetName(control({ kind: 'CONSOLIDADO', processRef: 'CON CN 91-26' })))).toBe('CONSOLIDADO')
    expect(kindOf(buildExportSheetName(control({ kind: 'FCL', processRef: 'CN 902-26' })))).toBe('FCL')
  })

  it('Aéreo garante AIR no nome; FCL e LCL usam a referência', () => {
    expect(buildExportSheetName(control({ kind: 'AEREO', processRef: 'TESTE 005-26' }))).toBe('AIR TESTE 005-26')
    expect(buildExportSheetName(control({ kind: 'AEREO', processRef: 'AIR 005-26' }))).toBe('AIR 005-26')
    expect(buildExportSheetName(control({ kind: 'LCL', processRef: 'TESTE LCL 003-26' }))).toBe('TESTE LCL 003-26')
  })

  it('controle importado da planilha mantém o nome original (sheetName)', () => {
    expect(buildExportSheetName(control({ sheetName: 'CN902-26', processRef: 'REF LONGA QUALQUER' }))).toBe('CN902-26')
  })

  it('até 31 caracteres e sem []:*?/\\', () => {
    const name = buildExportSheetName(control({ processRef: 'REFERENCIA MUITO LONGA PARA UMA ABA DO EXCEL 001-26' }))
    expect(name).toHaveLength(31)
    expect(buildExportSheetName(control({ processRef: 'A[B]C:D*E?F/G\\H' }))).toBe('A-B-C-D-E-F-G-H')
    expect(buildExportSheetName(control({ processRef: "'ASPAS'" }))).toBe('ASPAS')
  })

  it('nunca nome de modelo, PRAZOS ou LAVAÇÃO (o parser os trataria como não-controle)', () => {
    for (const bad of ['Modelo FCL', 'MODELO LCL', 'PRAZOS', 'LAVAÇÃO', 'lavacao']) {
      const name = buildExportSheetName(control({ processRef: bad }))
      expect(isControlSheetName(name), bad).toBe(true)
      expect(name.toLowerCase()).not.toBe(bad.toLowerCase())
    }
    expect(isControlSheetName(buildExportSheetName(control({ sheetName: 'Modelo FCL' })))).toBe(true)
  })

  it('nomes repetidos ganham " (2)", " (3)" (sem diferenciar caixa) e respeitam os 31 caracteres', () => {
    const used = new Set()
    const names = []
    for (let i = 0; i < 3; i += 1) {
      const name = buildExportSheetName(control({ processRef: i === 1 ? 'teste fcl 001-26' : 'TESTE FCL 001-26' }), used)
      used.add(name)
      names.push(name)
    }
    expect(names).toEqual(['TESTE FCL 001-26', 'teste fcl 001-26 (2)', 'TESTE FCL 001-26 (3)'])
    const long = 'REFERENCIA MUITO LONGA PARA UMA ABA DO EXCEL'
    const a = buildExportSheetName(control({ processRef: long }), new Set())
    const b = buildExportSheetName(control({ processRef: long }), new Set([a]))
    expect(b).toHaveLength(31)
    expect(b.endsWith(' (2)')).toBe(true)
    expect(b).not.toBe(a)
  })

  it('sem referência nem nome: "Controle"', () => {
    expect(buildExportSheetName({})).toBe('Controle')
  })
})

describe('exportFileName', () => {
  it('um controle: "Controle <referência> AAAA-MM-DD.xlsx", com caracteres proibidos trocados; a lista: CONTROLES-AAAA-MM-DD.xlsx', () => {
    expect(exportFileName(control({ processRef: 'TESTE FCL 001-26' }), '2026-11-28')).toBe('Controle TESTE FCL 001-26 2026-11-28.xlsx')
    expect(exportFileName(control({ processRef: 'A/B:C*D?"E"<F>|G\\H' }), '2026-11-28')).toBe('Controle A-B-C-D--E--F--G-H 2026-11-28.xlsx')
    expect(exportFileName(null, '2026-11-28')).toBe('CONTROLES-2026-11-28.xlsx')
  })
})

describe('layouts', () => {
  it('as mesclagens do Modelo FCL e do LCL (sem as tabelas alternativas AG:AL)', () => {
    const common = ['AA1:AC1', 'AA24:AC24', 'Q1:V1', 'Q10:R10', 'Q11:R11', 'Q12:R12', 'Q13:R13', 'Q2:V6', 'Q8:R8', 'Q9:R9', 'T12:U12', 'T7:V7', 'T8:U8', 'T9:U9', 'X1:Y1']
    expect([...CONTROL_EXCEL_LAYOUTS.FCL.merges].sort()).toEqual([...common, 'AA30:AC30', 'AA35:AC35', 'AA40:AC40'].sort())
    expect([...CONTROL_EXCEL_LAYOUTS.LCL.merges].sort()).toEqual([...common, 'AA37:AC37', 'AA42:AC42', 'AA47:AC47'].sort())
  })

  it('os 8 blocos de endereços do FCL e do LCL (AFRMM, CE, despachante, armazenagem)', () => {
    expect(CONTROL_EXCEL_LAYOUTS.FCL.cells).toMatchObject({ afrmmPct: 'AC33', ceFee: 'AD34', afrmmTotal: 'AD35', brokerFee: 'AD38', brokerSiscomex: 'AD39', brokerTotal: 'AD40', storageTotal: 'AD30' })
    expect(CONTROL_EXCEL_LAYOUTS.LCL.cells).toMatchObject({ afrmmPct: 'AC40', ceFee: 'AD41', afrmmTotal: 'AD42', brokerFee: 'AD45', brokerSiscomex: 'AD46', brokerTotal: 'AD47', storageTotal: 'AD37' })
  })

  it('rótulos genéricos: nenhum nome próprio, razão social, CNPJ nem #VALUE!', () => {
    for (const layout of Object.values(CONTROL_EXCEL_LAYOUTS)) {
      const text = layout.labels.map(([, label]) => label ?? '').join('\n')
      expect(text).not.toMatch(/KRUEGER|IMPORTADORA|CNPJ|LTDA|#VALUE!/i)
      expect(text).toContain('Dados para conferência do DRAFT')
    }
  })

  it('FCL tem ARMAZENAGEM (Itapoá) e o LCL ARMAZ. NVT; o rótulo do FCL sem carga perigosa não contém "DG"', () => {
    const label = (key, addr) => CONTROL_EXCEL_LAYOUTS[key].labels.find(([a]) => a === addr)[1]
    expect(label('FCL', 'AA26')).not.toMatch(/DG/i)
    expect(label('LCL', 'AA26')).toMatch(/NVT/)
  })

  it('o módulo é puro: sem React, Firestore, xlsx, fflate, relógio nem toISOString', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/features/controle/controlExcelLayout.js'), 'utf8').replace(/\/\/[^\n]*/g, '')
    expect(source).not.toMatch(/from 'react'|firebase|from 'xlsx'|fflate|Date\.now|new Date|toISOString/)
  })
})
