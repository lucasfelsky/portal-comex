// Conciliacao ERP (DBCorp) x Portal - F1: exportacao do resultado em .xlsx.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'

vi.mock('xlsx', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, writeFile: vi.fn() }
})

import {
  ERP_DIFF_KIND_LABELS,
  ERP_ONLY_CATEGORY_LABELS,
  buildErpReconciliationFileName,
  buildErpReconciliationSheets,
  exportErpReconciliationToXlsx,
} from '../../src/features/erp/erpReconciliationExport.js'
import { ERP_ONLY_CATEGORIES, runErpReconciliation } from '../../src/features/erp/reconcileErp.js'
import { parseDbcorpRows } from '../../src/features/erp/parseDbcorpRows.js'
import {
  FINANCIAL_SENTINEL_STRINGS,
  SCENARIO_TODAY,
  buildScenarioLooseRows,
  buildScenarioPortalProcesses,
  looseRowsToMatrix,
  makeLooseRow,
  makePortalProcess,
} from '../fixtures/erp/dbcorpSynthetic.js'

function scenarioResult() {
  const parsed = parseDbcorpRows(looseRowsToMatrix(buildScenarioLooseRows()))
  return runErpReconciliation({
    loaded: { rows: parsed.rows, warnings: parsed.warnings, meta: { fileName: 'sintetico.xlsx', rowCount: parsed.rows.length } },
    processes: buildScenarioPortalProcesses(),
    today: SCENARIO_TODAY,
    source: { id: 'dbcorp-xlsx', label: 'Planilha do DBCorp (.xlsx)' },
  })
}

beforeEach(() => {
  vi.mocked(XLSX.writeFile).mockClear()
})

describe('buildErpReconciliationSheets', () => {
  it('monta as 5 abas, na ordem, com colunas fixas', () => {
    const sheets = buildErpReconciliationSheets(scenarioResult())
    expect(sheets.map((sheet) => sheet.name)).toEqual(['Resumo', 'Divergências', 'Só no ERP', 'Só no Portal', 'Avisos'])
    for (const sheet of sheets) {
      expect(sheet.columns.length).toBeGreaterThan(0)
      for (const row of sheet.rows) {
        expect(Object.keys(row)).toEqual(sheet.columns)
      }
    }
    const byName = Object.fromEntries(sheets.map((sheet) => [sheet.name, sheet]))
    expect(byName.Resumo.columns).toEqual(['Indicador', 'Valor'])
    expect(byName['Divergências'].columns).toEqual([
      'Processo', 'Categoria', 'Arquivado', 'Embarque (REF)', 'Regra de casamento', 'Campo', 'Comparação',
      'Tipo', 'Conta como divergência', 'Candidato à F2', 'Portal', 'ERP', 'Nota',
    ])
  })

  it('o Resumo inclui a fonte (sourceInfo) e as contagens', () => {
    const sheet = buildErpReconciliationSheets(scenarioResult())[0]
    const value = (label) => sheet.rows.find((row) => row.Indicador === label)?.Valor
    expect(value('Fonte')).toBe('Planilha do DBCorp (.xlsx)')
    expect(value('Arquivo')).toBe('sintetico.xlsx')
    expect(value('Gerado em')).toBe(SCENARIO_TODAY)
    expect(value('Linhas do ERP')).toBe(10)
    expect(value('Processos casados')).toBe(3)
    expect(value('Casados com divergências')).toBe(1)
    expect(value('Só no ERP')).toBe(5)
    expect(value('  Aguardando consolidação (provável)')).toBe(1)
    expect(value('Só no Portal (não encontrados nesta planilha)')).toBe(2)
    expect(value('  dos quais arquivados')).toBe(1)
  })

  it('caso-real: CR-31 o Resumo traz "dos quais arquivados (casados)" logo apos os casados, distinto do dos arquivados so no Portal', () => {
    const archived = runErpReconciliation({
      loaded: {
        rows: [{ ...makeLooseRow({ itemId: 'A-1', pedido: 9036, poRef: 'BETA SEA 904-26' }), rowNumber: 2 }],
        warnings: [],
        meta: {},
      },
      processes: [
        makePortalProcess({ id: 'p-arch', name: 'VELHO', processNumber: '9036', category: 'FCL', archived: true }),
        makePortalProcess({ id: 'p-solto', name: 'SEM ERP', processNumber: '9999', category: 'FCL', archived: true }),
      ],
      today: SCENARIO_TODAY,
      source: { id: 'teste', label: 'Teste' },
    })
    expect(archived.summary).toMatchObject({ matched: 1, matchedArchived: 1, portalOnly: 1, portalOnlyArchived: 1 })
    const sheet = buildErpReconciliationSheets(archived)[0]
    const labels = sheet.rows.map((row) => row.Indicador)
    expect(labels.indexOf('  dos quais arquivados (casados)')).toBe(labels.indexOf('Processos casados') + 1)
    expect(sheet.rows.find((row) => row.Indicador === '  dos quais arquivados (casados)').Valor).toBe(1)
    expect(sheet.rows.find((row) => row.Indicador === '  dos quais arquivados').Valor).toBe(1)
    // Sem resumo (entrada vazia): 0.
    expect(buildErpReconciliationSheets(null)[0].rows.find((row) => row.Indicador === '  dos quais arquivados (casados)').Valor).toBe(0)
  })

  it('caso-real: CR-41 a aba Avisos tem a coluna final "Embarque concluido" e exporta TODOS os avisos', () => {
    const rows = [
      { ...makeLooseRow({ itemId: 'E-1', pedido: 9801, poRef: 'ALFA SEA 981-26', status: 'CONCLUÍDO' }), rowNumber: 2 },
      { ...makeLooseRow({ itemId: 'E-2', pedido: 9801, poRef: 'ALFA SEA 981-26', status: 'CONCLUÍDO', etd: 46301 }), rowNumber: 3 },
      { ...makeLooseRow({ itemId: 'E-3', pedido: 9801, poRef: 'ALFA SEA 981-26', status: 'CONCLUÍDO', etd: 46281 }), rowNumber: 4 },
      { ...makeLooseRow({ itemId: 'E-4', pedido: 9803, poRef: 'GAMA SEA 983-26', status: 'EMBARCOU', refEmbarque: 'DAP - ITAJAI' }), rowNumber: 5 },
    ]
    const result = runErpReconciliation({
      loaded: { rows, warnings: [], meta: {} },
      processes: [makePortalProcess({ id: 'p-x', name: 'SEM ERP', processNumber: '9999' })],
      today: SCENARIO_TODAY,
      source: { id: 'teste', label: 'Teste' },
    })
    const sheet = buildErpReconciliationSheets(result).find((item) => item.name === 'Avisos')
    expect(sheet.columns).toEqual([
      'Código', 'Mensagem', 'Linha', 'ItemPedCpId', 'Pedido', 'Embarque', 'Processo', 'Embarque concluído',
    ])
    expect(sheet.rows).toHaveLength(result.warnings.length)
    for (const row of sheet.rows) expect(Object.keys(row)).toEqual(sheet.columns)
    const flagOf = (code) => sheet.rows.filter((row) => row.Código === code).map((row) => row['Embarque concluído'])
    expect(flagOf('conflito_no_grupo')).toEqual(['Sim'])
    expect(flagOf('aereo_inferido')).toEqual(['Não'])
    // Aviso sem a marca (resultado antigo): "Nao".
    const legacy = buildErpReconciliationSheets({
      warnings: [{ code: 'x', message: 'm', ref: { rowNumber: 1, itemId: '', pedido: '', shipmentKey: '', processId: '' } }],
    }).find((item) => item.name === 'Avisos')
    expect(legacy.rows[0]['Embarque concluído']).toBe('Não')
  })

  it('cada diff, embarque so no ERP, processo so no Portal e aviso vira uma linha', () => {
    const result = scenarioResult()
    const sheets = Object.fromEntries(buildErpReconciliationSheets(result).map((sheet) => [sheet.name, sheet]))
    expect(sheets['Divergências'].rows).toHaveLength(result.matched.reduce((total, entry) => total + entry.diffs.length, 0))
    expect(sheets['Só no ERP'].rows).toHaveLength(result.erpOnly.length)
    expect(sheets['Só no Portal'].rows).toHaveLength(result.portalOnly.length)
    expect(sheets.Avisos.rows).toHaveLength(result.warnings.length)
    const etd = sheets['Divergências'].rows.find((row) => row.Campo === 'ETD')
    expect(etd).toMatchObject({
      Processo: 'BETA SEA 904-26', Tipo: ERP_DIFF_KIND_LABELS.divergente, 'Conta como divergência': 'Sim',
      'Candidato à F2': 'Sim', Portal: '2026-09-30', ERP: '2026-10-06',
    })
    expect(sheets['Só no ERP'].rows.map((row) => row.Categoria)).toContain('Aguardando consolidação (provável)')
    expect(sheets['Só no Portal'].rows.every((row) => row.Observação === 'Não encontrado nesta planilha')).toBe(true)
  })

  it('avisos exportam codigo, mensagem e referencias', () => {
    const rows = [makeLooseRow({ itemId: 'X-1', refEmbarque: 'DAP - ITAJAI' })].map((row) => ({ ...row, rowNumber: 7 }))
    const result = runErpReconciliation({
      loaded: { rows, warnings: [], meta: {} },
      processes: buildScenarioPortalProcesses(),
      today: SCENARIO_TODAY,
      source: { id: 'teste', label: 'Teste' },
    })
    const warnings = buildErpReconciliationSheets(result).find((sheet) => sheet.name === 'Avisos')
    expect(warnings.rows[0]).toMatchObject({ Código: 'aereo_inferido', Linha: 7, ItemPedCpId: 'X-1' })
  })

  it('resultado bloqueado: o Resumo informa o motivo e as demais abas ficam vazias', () => {
    const result = runErpReconciliation({
      loaded: { rows: [{ ...makeLooseRow({ itemId: 'X-1' }), rowNumber: 2 }], warnings: [], meta: {} },
      processes: [],
      today: SCENARIO_TODAY,
      source: { id: 'teste', label: 'Teste' },
    })
    const sheets = Object.fromEntries(buildErpReconciliationSheets(result).map((sheet) => [sheet.name, sheet]))
    expect(sheets.Resumo.rows.find((row) => row.Indicador === 'Conciliação bloqueada').Valor).toContain('não foram carregados')
    expect(sheets['Só no ERP'].rows).toEqual([])
    expect(sheets['Divergências'].rows).toEqual([])
  })

  it('aceita entrada vazia sem lancar', () => {
    const sheets = buildErpReconciliationSheets(null)
    expect(sheets).toHaveLength(5)
  })

  it('nenhuma coluna financeira nem sentinela financeira nas abas', () => {
    const sheets = buildErpReconciliationSheets(scenarioResult())
    const text = JSON.stringify(sheets)
    for (const sentinel of FINANCIAL_SENTINEL_STRINGS) expect(text).not.toContain(sentinel)
    const columns = sheets.flatMap((sheet) => sheet.columns).join(' | ')
    expect(columns).not.toMatch(/moeda|pre[cç]o|frete|payment|vencimento|ptax|valor total|\bfob\b|\bcfr\b/i)
  })

  it('os rotulos de categoria tem paridade com ERP_ONLY_CATEGORIES', () => {
    expect(Object.keys(ERP_ONLY_CATEGORY_LABELS)).toEqual(ERP_ONLY_CATEGORIES.map((category) => category.key))
    for (const category of ERP_ONLY_CATEGORIES) {
      expect(ERP_ONLY_CATEGORY_LABELS[category.key]).toBe(category.label)
    }
  })
})

describe('buildErpReconciliationFileName', () => {
  it('usa a data LOCAL: conciliacao-erp-YYYY-MM-DD.xlsx', () => {
    expect(buildErpReconciliationFileName(new Date(2026, 9, 6, 0, 30))).toBe('conciliacao-erp-2026-10-06.xlsx')
    // fim do dia local nunca vira o dia seguinte (UTC) nem o anterior
    expect(buildErpReconciliationFileName(new Date(2026, 0, 1, 23, 59))).toBe('conciliacao-erp-2026-01-01.xlsx')
    expect(buildErpReconciliationFileName(new Date(2026, 11, 31, 0, 1))).toBe('conciliacao-erp-2026-12-31.xlsx')
  })
})

describe('exportErpReconciliationToXlsx', () => {
  it('monta o workbook com as 5 abas e baixa com o nome do dia', async () => {
    const result = scenarioResult()
    const fileName = await exportErpReconciliationToXlsx(result, new Date(2026, 9, 6, 12, 0))
    expect(fileName).toBe('conciliacao-erp-2026-10-06.xlsx')
    expect(XLSX.writeFile).toHaveBeenCalledTimes(1)
    const [workbook, writtenName] = vi.mocked(XLSX.writeFile).mock.calls[0]
    expect(writtenName).toBe('conciliacao-erp-2026-10-06.xlsx')
    expect(workbook.SheetNames).toEqual(['Resumo', 'Divergências', 'Só no ERP', 'Só no Portal', 'Avisos'])
    const diffRows = XLSX.utils.sheet_to_json(workbook.Sheets['Divergências'])
    expect(diffRows.length).toBeGreaterThan(0)
    expect(diffRows[0]).toHaveProperty('Campo')
    const text = JSON.stringify(workbook.Sheets)
    for (const sentinel of FINANCIAL_SENTINEL_STRINGS) expect(text).not.toContain(sentinel)
  })

  it('abas vazias mantem o cabecalho', async () => {
    await exportErpReconciliationToXlsx(null, new Date(2026, 9, 6))
    const [workbook] = vi.mocked(XLSX.writeFile).mock.calls[0]
    const header = XLSX.utils.sheet_to_json(workbook.Sheets['Só no Portal'], { header: 1 })[0]
    expect(header).toEqual(['Processo', 'Categoria', 'Arquivado', 'Observação'])
  })
})

describe('buildErpReconciliationSheets - texto conforme a origem', () => {
  const sheetsOf = (result) => Object.fromEntries(buildErpReconciliationSheets(result).map((sheet) => [sheet.name, sheet]))
  const resumoValue = (sheets, label) => sheets.Resumo.rows.find((row) => row.Indicador === label)?.Valor

  it('resultado do Hub: Resumo e aba "Só no Portal" falam em "carga do Hub"', () => {
    const hub = { ...scenarioResult(), sourceInfo: { ...scenarioResult().sourceInfo, source: 'dbcorp-hub' } }
    const sheets = sheetsOf(hub)
    expect(resumoValue(sheets, 'Só no Portal (não encontrados nesta carga do Hub)')).toBe(hub.summary.portalOnly)
    expect(resumoValue(sheets, 'Só no Portal (não encontrados nesta planilha)')).toBeUndefined()
    expect(sheets['Só no Portal'].rows.length).toBeGreaterThan(0)
    expect(sheets['Só no Portal'].rows.every((row) => row.Observação === 'Não encontrado nesta carga do Hub')).toBe(true)
  })

  it('resultado da planilha e sem sourceInfo mantem o texto de sempre', () => {
    const sheets = sheetsOf(scenarioResult())
    expect(resumoValue(sheets, 'Só no Portal (não encontrados nesta planilha)')).toBeGreaterThan(0)
    const bare = sheetsOf({ summary: { portalOnly: 1 }, portalOnly: [{ processName: 'X', category: 'FCL', archived: false }] })
    expect(resumoValue(bare, 'Só no Portal (não encontrados nesta planilha)')).toBe(1)
    expect(bare['Só no Portal'].rows[0].Observação).toBe('Não encontrado nesta planilha')
  })
})
