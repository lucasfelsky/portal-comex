// Prévia e decisões da importação da planilha (C4.2). 100% sintético (abas montadas em memória).
import { describe, expect, it } from 'vitest'
import { validateControlDraft } from '../../src/features/controle/controlModel.js'
import {
  applyImportDecisions,
  buildImportPreview,
  describeImportButton,
  describeImportResult,
  describePending,
  pairSheetItemsWithProcess,
  suggestProcessRef,
} from '../../src/features/controle/controlImport.js'
import { buildFupIndex } from '../../src/features/controle/fup/fupPrices.js'
import { diffControlWithProcess, processToControl } from '../../src/features/controle/processToControl.js'
import { TARIFF_DOCS, fupLine, makeProcess, makeSheet } from './controlImportSynthetic.js'

const preview = (sheets, options = {}) => buildImportPreview({ sheets, processes: [], existingIds: new Set(), fupIndex: null, tariffDocs: TARIFF_DOCS, extras: {}, ...options })
const decide = (value, decisions) => applyImportDecisions(value, decisions)
const one = (sheet, options, decisions) => decide(preview([sheet], options), decisions).rows[0]

describe('suggestProcessRef (as 5 regras de referência)', () => {
  const processes = [makeProcess(), makeProcess({ id: 'proc-2', name: 'BETA SEA 902-26', processNumber: 'BETA SEA 902-26', category: 'LCL' })]

  it('(a) Q17 casa com o nome de um processo: vincula, sem ajuste (sem acento nem caixa)', () => {
    const suggestion = suggestProcessRef({ q17: 'alfa sea 901-26', firstItemPo: 'OUTRA PO', kind: 'FCL', processes })
    expect(suggestion).toMatchObject({ status: 'ok', suggested: 'celula', process: { id: 'proc-1' } })
  })

  it('(b) a PO da 1ª linha casa com um processo FCL/LCL/Aéreo: "Corrigir pelo PO" + vínculo', () => {
    const suggestion = suggestProcessRef({ q17: 'BETASEA 902', firstItemPo: 'BETA SEA 902-26', kind: 'LCL', processes })
    expect(suggestion).toMatchObject({ status: 'ajuste', suggested: 'po', process: { id: 'proc-2' }, options: ['po', 'ignorar'] })
    expect(suggestion.message).toContain('BETA SEA 902-26')
  })

  it('(b) consolidado nunca vincula pela PO', () => {
    const suggestion = suggestProcessRef({ q17: '', firstItemPo: 'ALFA SEA 901-26', kind: 'CONSOLIDADO', processes })
    expect(suggestion.process).toBeNull()
    expect(suggestion).toMatchObject({ status: 'ajuste', suggested: 'po' })
  })

  it('consolidado com nome na célula: vale a célula (não a PO de uma das linhas), sem ajuste', () => {
    const suggestion = suggestProcessRef({ q17: 'CON CN 901-26', firstItemPo: 'GAMA SEA 903-26', kind: 'CONSOLIDADO', processes })
    expect(suggestion).toMatchObject({ status: 'ok', suggested: 'celula', process: null, options: ['celula', 'digitar', 'ignorar'] })
    const row = one(makeSheet({ sheetName: 'CN902-26', q17: 'CON CN 901-26', items: [{ po: 'GAMA SEA 903-26', desc: 'A', qty: 1, price: 1 }, { po: 'BETA SEA 904-26', desc: 'B', qty: 1, price: 1 }] }))
    expect(row).toMatchObject({ mode: 'historico', processRef: 'CON CN 901-26', kind: 'CONSOLIDADO' })
  })

  it('(c) Q17 igual à PO da 1ª linha: usa o nome da célula (histórico), sem ajuste', () => {
    expect(suggestProcessRef({ q17: 'GAMA SEA 903-26', firstItemPo: 'gama sea 903-26', kind: 'FCL', processes })).toMatchObject({ status: 'ok', suggested: 'celula', process: null })
  })

  it('(d) Q17 diferente da PO: ajuste com sugestão "Corrigir pelo PO" e as alternativas', () => {
    const suggestion = suggestProcessRef({ q17: 'GAMASEA 903', firstItemPo: 'GAMA SEA 903-26', kind: 'FCL', processes })
    expect(suggestion).toMatchObject({ status: 'ajuste', suggested: 'po', process: null, options: ['po', 'celula', 'digitar', 'ignorar'] })
    expect(suggestion.message).toContain('GAMA SEA 903-26')
  })

  it('(e) Q17 vazio: propõe a PO; sem PO, o admin digita ou ignora', () => {
    expect(suggestProcessRef({ q17: '', firstItemPo: 'GAMA SEA 903-26', kind: 'FCL', processes })).toMatchObject({ status: 'ajuste', suggested: 'po' })
    expect(suggestProcessRef({ q17: '', firstItemPo: '', kind: 'FCL', processes })).toMatchObject({ status: 'ajuste', suggested: 'digitar', options: ['digitar', 'ignorar'] })
  })

  it('nome de processo repetido em Chegadas não vincula (só candidato único)', () => {
    const duplicated = [makeProcess(), makeProcess({ id: 'proc-9' })]
    expect(suggestProcessRef({ q17: 'ALFA SEA 901-26', firstItemPo: 'ALFA SEA 901-26', kind: 'FCL', processes: duplicated }).process).toBeNull()
  })
})

describe('pairSheetItemsWithProcess', () => {
  const snapshot = processToControl(makeProcess({ items: [{ id: 'pi-1', commercialName: 'RESINA OMEGA', quantity: 1000 }, { id: 'pi-2', commercialName: 'RESINA ZETA', quantity: 500 }] }))
  const sheetItem = (overrides) => ({ id: 'r2', order: 0, po: 'ALFA SEA 901-26', description: 'resina omega', qtyKg: 900, priceUsd: 2, source: 'planilha', ...overrides })

  it('casa por (PO, descrição) normalizados; o item vira de Chegadas e mantém os valores da aba', () => {
    const { items, paired, unpaired, processWithoutPair } = pairSheetItemsWithProcess([sheetItem()], snapshot, { processName: 'ALFA SEA 901-26' })
    expect(items[0]).toMatchObject({ source: 'chegadas', processItemId: 'pi-1', qtyKg: 900, priceUsd: 2, description: 'resina omega' })
    expect({ paired, unpaired, processWithoutPair }).toEqual({ paired: 1, unpaired: 0, processWithoutPair: 1 })
  })

  it('2 itens do processo com a mesma (PO, descrição): sem candidato único, sem par (nunca escolhe o 1º)', () => {
    const twins = processToControl(makeProcess({ items: [{ id: 'pi-1', commercialName: 'RESINA OMEGA', quantity: 600 }, { id: 'pi-2', commercialName: 'resina omega', quantity: 400 }] }))
    const result = pairSheetItemsWithProcess([sheetItem()], twins, { processName: 'ALFA SEA 901-26' })
    expect(result.items[0]).toMatchObject({ source: 'planilha' })
    expect(result.items[0]).not.toHaveProperty('processItemId')
    expect(result).toMatchObject({ paired: 0, unpaired: 1, processWithoutPair: 2 })
  })

  it('sem candidato único fica "planilha": descrição diferente, PO diferente e linha repetida na aba', () => {
    const result = pairSheetItemsWithProcess(
      [sheetItem({ id: 'a', description: 'OUTRO' }), sheetItem({ id: 'b', po: 'OUTRA PO' }), sheetItem({ id: 'c' }), sheetItem({ id: 'd' })],
      snapshot,
      { processName: 'ALFA SEA 901-26' }
    )
    expect(result.items.map((item) => item.source)).toEqual(['planilha', 'planilha', 'chegadas', 'planilha'])
    expect(result.paired).toBe(1)
  })

  it('keepUnpairedSource: o item sem par mantém a origem que tinha (a Previsão deixa "DBCorp"); o casado vira de Chegadas; o padrão segue "planilha"', () => {
    const items = [sheetItem({ id: 'a', source: 'dbcorp' }), sheetItem({ id: 'b', description: 'OUTRO', source: 'dbcorp' }), sheetItem({ id: 'c', description: 'MAIS UM', source: 'manual' })]
    const kept = pairSheetItemsWithProcess(items, snapshot, { processName: 'ALFA SEA 901-26', keepUnpairedSource: true })
    expect(kept.items.map((item) => item.source)).toEqual(['chegadas', 'dbcorp', 'manual'])
    expect(kept.items[0]).toMatchObject({ processItemId: 'pi-1', qtyKg: 900, priceUsd: 2 })
    expect(kept.items[1]).not.toHaveProperty('processItemId')
    expect({ paired: kept.paired, unpaired: kept.unpaired, processWithoutPair: kept.processWithoutPair }).toEqual({ paired: 1, unpaired: 2, processWithoutPair: 1 })
    // sem a opção o comportamento atual continua intacto
    const legacy = pairSheetItemsWithProcess(items, snapshot, { processName: 'ALFA SEA 901-26' })
    expect(legacy.items.map((item) => item.source)).toEqual(['chegadas', 'planilha', 'planilha'])
    expect(pairSheetItemsWithProcess(items, snapshot, { processName: 'ALFA SEA 901-26', keepUnpairedSource: false }).items.map((item) => item.source)).toEqual(['chegadas', 'planilha', 'planilha'])
  })
})

describe('buildImportPreview + applyImportDecisions', () => {
  it('vinculado: processId do processo, referência completa, tipo do processo e itens casados como de Chegadas', () => {
    const process = makeProcess()
    const sheet = makeSheet({ sheetName: 'TS001-26', q17: 'ALFA SEA 901-26' })
    const row = one(sheet, { processes: [process] })
    expect(row).toMatchObject({ mode: 'vincular', id: 'proc-1', processId: 'proc-1', processRef: 'ALFA SEA 901-26', kind: 'FCL' })
    expect(row.control).toMatchObject({ processId: 'proc-1', status: 'andamento', source: 'planilha', kind: 'FCL', sheetName: 'TS001-26', incoterm: 'FOB' })
    expect(row.control.items[0]).toMatchObject({ source: 'chegadas', processItemId: 'pi-1', qtyKg: 1000, priceUsd: 2, ncm: '29161290' })
    expect(validateControlDraft(row.control).errors).toEqual([])
    // o "Atualizar" da C3 não acusa item novo para os itens casados
    const diff = diffControlWithProcess(row.control, processToControl(process), { tariffDocs: TARIFF_DOCS, todayKey: '2026-11-27' })
    expect(diff.changes.map((change) => change.type)).not.toContain('item-added')
    expect(diff.changes.map((change) => change.type)).not.toContain('item-removed')
  })

  it('histórico: id hist-<slug>, tipo do parser e processId nulo; aba sem processo', () => {
    const row = one(makeSheet({ sheetName: 'CN902-26', q17: 'GAMA SEA 903-26', items: [{ pedido: 9003, po: 'GAMA SEA 903-26', sq: 'SQ-3', desc: 'RESINA ZETA', qty: 500, price: 3 }] }))
    expect(row).toMatchObject({ mode: 'historico', id: 'hist-cn902-26', processId: null, processRef: 'GAMA SEA 903-26', kind: 'CONSOLIDADO' })
    expect(row.control).toMatchObject({ processId: null, status: 'historico', source: 'planilha' })
    expect(row.control.items[0].source).toBe('planilha')
    expect(validateControlDraft(row.control).errors).toEqual([])
  })

  it('aplicar as decisões omite chave opcional nula e todo controle passa na validação', () => {
    const value = preview([makeSheet({ sheetName: 'TS001-26', q17: 'GAMA SEA 903-26', incoterm: '' }), makeSheet({ sheetName: 'TS002-26', q17: 'ZETA SEA 904-26' })])
    const { controls } = decide(value)
    expect(controls).toHaveLength(2)
    for (const control of controls) {
      expect(validateControlDraft(control).errors).toEqual([])
      for (const [key, value2] of Object.entries(control)) if (key !== 'processId') expect(value2, key).not.toBeNull()
    }
    expect('incoterm' in controls[0]).toBe(false)
  })

  it('FCL ↔ Consolidado vale o do processo, sem conflito', () => {
    const process = makeProcess({ category: 'CONSOLIDADO', name: 'ALFA SEA 901-26' })
    const row = one(makeSheet({ sheetName: 'CN902-26', q17: 'ALFA SEA 901-26' }), { processes: [process] })
    expect(row).toMatchObject({ mode: 'vincular', kind: 'CONSOLIDADO' })
    expect(row.control.kind).toBe('CONSOLIDADO')
  })

  it('conflito de tipo (layout LCL × processo FCL): pendente; histórico ou ignorar resolvem', () => {
    const process = makeProcess()
    const sheet = makeSheet({ sheetName: 'TS001-26', q17: 'ALFA SEA 901-26', layout: 'LCL' })
    const value = preview([sheet], { processes: [process] })
    const base = decide(value)
    expect(base.pending).toEqual([{ sheetName: 'TS001-26', reason: 'conflito-de-tipo' }])
    expect(base.controls).toHaveLength(0)

    const asHistoric = decide(value, { sheets: { 'TS001-26': { conflict: 'historico' } } })
    expect(asHistoric.pending).toEqual([])
    expect(asHistoric.rows[0]).toMatchObject({ mode: 'historico', id: 'hist-ts001-26', processRef: 'ALFA SEA 901-26', kind: 'LCL' })
    expect(asHistoric.rows[0].control.processId).toBeNull()

    const ignored = decide(value, { sheets: { 'TS001-26': { conflict: 'ignorar' } } })
    expect(ignored.pending).toEqual([])
    expect(ignored.rows[0].mode).toBe('ignorada')
    expect(ignored.counts.ignored).toBe(1)
  })

  it('conflito de tipo já resolvido numa importação anterior: reimportar dá "Já importado", sem pendência', () => {
    const process = makeProcess()
    const sheet = makeSheet({ sheetName: 'TS001-26', q17: 'ALFA SEA 901-26', layout: 'LCL' })
    for (const existing of ['hist-ts001-26', 'proc-1']) {
      const result = decide(preview([sheet], { processes: [process], existingIds: new Set([existing]) }))
      expect(result.rows[0]).toMatchObject({ mode: 'ja-importado', id: existing })
      expect(result.pending).toEqual([])
      expect(result.controls).toHaveLength(0)
    }
  })

  it('"Já importado" (id existente) e id duplicado (a 2ª aba fica de fora)', () => {
    const process = makeProcess()
    const sheet = makeSheet({ sheetName: 'TS001-26', q17: 'ALFA SEA 901-26' })
    const already = decide(preview([sheet], { processes: [process], existingIds: new Set(['proc-1']) }))
    expect(already.rows[0].mode).toBe('ja-importado')
    expect(already.controls).toHaveLength(0)
    expect(already.counts.alreadyImported).toBe(1)

    const twice = decide(preview([sheet, makeSheet({ sheetName: 'TS009-26', q17: 'ALFA SEA 901-26' })], { processes: [process] }))
    expect(twice.rows.map((row) => row.mode)).toEqual(['vincular', 'duplicada'])
    expect(twice.controls).toHaveLength(1)
    expect(twice.pending).toEqual([])

    const historicTwice = decide(preview([makeSheet({ sheetName: 'AB-1', q17: 'X SEA 1' }), makeSheet({ sheetName: 'ab 1', q17: 'X SEA 1' })]))
    expect(historicTwice.rows.map((row) => row.mode)).toEqual(['historico', 'duplicada'])
  })

  it('referência: sem PO e sem nome fica pendente; digitar, "celula", "po" e ignorar resolvem; > 120 caracteres bloqueia', () => {
    const empty = makeSheet({ sheetName: 'TS003-26', q17: '', items: [{ po: '', desc: 'ITEM SEM PO', qty: 10, price: 1 }] })
    const value = preview([empty])
    expect(decide(value).pending).toEqual([{ sheetName: 'TS003-26', reason: 'referencia-vazia' }])
    expect(decide(value, { sheets: { 'TS003-26': { ref: 'digitar', typed: '  ZETA SEA 910-26 ' } } }).rows[0]).toMatchObject({ mode: 'historico', processRef: 'ZETA SEA 910-26' })
    expect(decide(value, { sheets: { 'TS003-26': { ref: 'digitar', typed: '' } } }).pending).toHaveLength(1)
    expect(decide(value, { sheets: { 'TS003-26': { ref: 'digitar', typed: 'x'.repeat(121) } } }).pending).toEqual([{ sheetName: 'TS003-26', reason: 'referencia-longa' }])
    expect(decide(value, { sheets: { 'TS003-26': { ref: 'ignorar' } } }).pending).toEqual([])

    const differing = preview([makeSheet({ sheetName: 'TS004-26', q17: 'ABREV 4', items: [{ po: 'GAMA SEA 904-26', desc: 'X', qty: 1, price: 1 }] })])
    expect(decide(differing).rows[0].processRef).toBe('GAMA SEA 904-26')
    expect(decide(differing, { sheets: { 'TS004-26': { ref: 'celula' } } }).rows[0].processRef).toBe('ABREV 4')
  })

  it('aba com erro de validação: pendente até ser ignorada; o motivo continua visível', () => {
    const invalid = makeSheet({ sheetName: 'X'.repeat(41), q17: 'GAMA SEA 903-26' })
    const value = preview([invalid])
    const base = decide(value)
    expect(base.rows[0].mode).toBe('erro')
    expect(base.rows[0].errors[0]).toMatch(/Nome da aba/)
    expect(base.pending).toEqual([{ sheetName: 'X'.repeat(41), reason: 'aba-com-erro' }])
    const ignored = decide(value, { sheets: { ['X'.repeat(41)]: { ref: 'ignorar' } } })
    expect(ignored.pending).toEqual([])
    expect(ignored.rows[0].mode).toBe('ignorada')
    expect(ignored.rows[0].errors.length).toBeGreaterThan(0)
  })

  it('sem tarifas cadastradas bloqueia tudo', () => {
    const value = preview([makeSheet({ q17: 'GAMA SEA 903-26' })], { tariffDocs: [] })
    expect(value.blocked).toBe('sem-tarifas')
    expect(decide(value).pending).toContainEqual({ sheetName: '', reason: 'sem-tarifas' })
  })

  it('KPIs: controles por tipo, itens, casamento com o FUP, prazos e lavagens', () => {
    const sheets = [
      makeSheet({ sheetName: 'TS001-26', q17: 'ALFA SEA 901-26' }),
      makeSheet({ sheetName: 'CN902-26', q17: 'GAMA SEA 903-26', items: [{ pedido: 9003, po: 'GAMA SEA 903-26', sq: 'SQ-3', desc: 'A', qty: 1, price: 1 }, { pedido: 9003, po: 'GAMA SEA 903-26', sq: 'SQ-4', desc: 'B', qty: 1, price: 1 }] }),
      makeSheet({ sheetName: 'TS-AIR01-26', q17: 'BETA AIR 905-26', layout: 'LCL', items: [{ pedido: 9005, po: 'BETA AIR 905-26', sq: 'SQ-5', desc: 'RESINA ZETA', qty: 50, price: 9 }] }),
    ]
    const fupIndex = buildFupIndex([fupLine()])
    const { kpis, hasFup } = preview(sheets, { fupIndex, extras: { prazos: { rows: 568, sinceYear: 2023 }, lavacao: { rows: 115 }, models: 2 } })
    expect(hasFup).toBe(true)
    expect(kpis).toMatchObject({ controls: 3, byKind: { FCL: 1, CONSOLIDADO: 1, LCL: 0, AEREO: 1 }, items: 4, matchedFup: 1, prazos: 568, prazosSinceYear: 2023, lavagens: 115, models: 2 })
  })
})

describe('FUP na importação', () => {
  const sheetWith = (item) => makeSheet({ sheetName: 'TS001-26', q17: 'GAMA SEA 903-26', items: [{ pedido: 9001, po: 'ALFA SEA 901-26', sq: 'SQ-0001', desc: 'RESINA OMEGA', qty: 1000, ncm: '29161290', ipi: 0.05, ii: 0.1, ...item }] })
  const withFup = (lines) => ({ fupIndex: buildFupIndex(lines) })

  it('preenche o preço só onde J está vazio, com priceSource "fup"; preço da planilha vira "planilha"', () => {
    const filled = one(sheetWith({ price: undefined }), withFup([fupLine()]))
    expect(filled.control.items[0]).toMatchObject({ priceUsd: 2.5, priceSource: 'fup' })
    const typed = one(sheetWith({ price: 2.5 }), withFup([fupLine()]))
    expect(typed.control.items[0]).toMatchObject({ priceUsd: 2.5, priceSource: 'planilha' })
    const without = one(sheetWith({ price: 3 }))
    expect(without.control.items[0]).toMatchObject({ priceUsd: 3, priceSource: 'planilha' })
  })

  it('preço diferente vira divergência: padrão "planilha"; a decisão "fup" troca o valor e a origem', () => {
    const value = preview([sheetWith({ price: 2 })], withFup([fupLine({ priceFob: 2.5 })]))
    const [divergence] = value.rows[0].divergences
    expect(divergence).toMatchObject({ field: 'priceUsd', sheet: 2, fup: 2.5, sheetName: 'TS001-26' })
    expect(decide(value).rows[0].control.items[0]).toMatchObject({ priceUsd: 2, priceSource: 'planilha' })
    const swapped = decide(value, { values: { [divergence.key]: 'fup' } })
    expect(swapped.rows[0].control.items[0]).toMatchObject({ priceUsd: 2.5, priceSource: 'fup' })
  })

  it('NCM, II e IPI diferentes também são divergência (padrão: planilha)', () => {
    const value = preview([sheetWith({ price: 2.5, ncm: '39011000', ii: 0.2, ipi: 0.1 })], withFup([fupLine()]))
    expect(value.rows[0].divergences.map((entry) => entry.field)).toEqual(['ncm', 'iiPct', 'ipiPct'])
    const item = decide(value).rows[0].control.items[0]
    expect(item).toMatchObject({ ncm: '39011000', iiPct: 20, ipiPct: 10 })
    const swapped = decide(value, { values: { [value.rows[0].divergences[1].key]: 'fup' } }).rows[0].control.items[0]
    expect(swapped).toMatchObject({ ncm: '39011000', iiPct: 10 })
  })

  it('preço em R$ não preenche e gera aviso; ambíguo não preenche e vira divergência; "sem valor comercial" não é tocado', () => {
    const brl = preview([sheetWith({ price: undefined })], withFup([fupLine({ currency: 'BRL' })]))
    expect(brl.rows[0].warnings).toEqual([{ sheetName: 'TS001-26', itemId: 'r2', code: 'preco-em-reais' }])
    expect(decide(brl).rows[0].control.items[0].priceUsd).toBe(0)

    const ambiguous = preview([sheetWith({ price: undefined })], withFup([fupLine({ priceFob: 1 }), fupLine({ priceFob: 2, itemId: 'I-2' })]))
    expect(ambiguous.rows[0].divergences).toEqual([expect.objectContaining({ field: 'ambiguo' })])
    expect(decide(ambiguous).rows[0].control.items[0].priceUsd).toBe(0)

    const excluded = preview([sheetWith({ price: undefined, excluded: true })], withFup([fupLine()]))
    expect(decide(excluded).rows[0].control.items[0].priceUsd).toBe(0)
    expect(decide(excluded).rows[0].control.items[0].excludedFromCost).toBe(true)
  })

  it('sem FUP nenhuma divergência; item sem par no FUP segue com o preço da planilha', () => {
    expect(preview([sheetWith({ price: 2 })]).rows[0].divergences).toEqual([])
    const lonely = preview([sheetWith({ price: 2, po: 'OMEGA SEA 999-26' })], withFup([fupLine()]))
    expect(lonely.rows[0].itemStats).toMatchObject({ matchedFup: 0 })
    expect(decide(lonely).rows[0].control.items[0].priceUsd).toBe(2)
  })

  it('item de aba sem pedido casa só por CÓD. SQ + PO', () => {
    const value = preview([sheetWith({ pedido: undefined, price: undefined })], withFup([fupLine()]))
    expect(decide(value).rows[0].control.items[0]).toMatchObject({ priceUsd: 2.5, priceSource: 'fup' })
  })
})

describe('textos e pureza', () => {
  it('botão, pendências e resumo (plural certo)', () => {
    expect(describeImportButton({ controls: 193, fupPedidos: 0 })).toBe('Confirmar importação de 193 controles')
    expect(describeImportButton({ controls: 1, fupPedidos: 0 })).toBe('Confirmar importação de 1 controle')
    expect(describeImportButton({ controls: 2, fupPedidos: 592 })).toBe('Confirmar importação de 2 controles e do FUP (592 pedidos)')
    expect(describeImportButton({ controls: 0, fupPedidos: 1 })).toBe('Confirmar importação do FUP (1 pedido)')
    expect(describePending([{}])).toBe('Resolva 1 pendência antes de confirmar.')
    expect(describePending([{}, {}])).toBe('Resolva 2 pendências antes de confirmar.')
    expect(describeImportResult({ controls: { created: 8, skipped: 1 }, ignored: 2, fup: { written: 5, unchanged: 3 } })).toBe(
      '8 controles criados, 1 já existia, 2 abas ignoradas. FUP: 5 pedidos gravados, 3 sem mudança.'
    )
    expect(describeImportResult({ controls: null, ignored: 0, fup: { written: 1, unchanged: 0 } })).toBe('FUP: 1 pedido gravado, 0 sem mudança.')
    expect(describeImportResult({ controls: { created: 0, skipped: 193 }, ignored: 0, fup: null })).toBe('0 controles criados, 193 já existiam, 0 abas ignoradas.')
  })

  it('não muta a prévia nem as decisões', () => {
    const value = preview([makeSheet({ q17: 'GAMA SEA 903-26' })], { fupIndex: buildFupIndex([fupLine()]) })
    const decisions = { sheets: { 'TS001-26': { ref: 'celula' } }, values: {} }
    const before = structuredClone({ value, decisions })
    decide(value, decisions)
    expect(structuredClone({ value, decisions })).toEqual(before)
  })
})
