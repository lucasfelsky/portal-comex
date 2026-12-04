// Fonte "ADMB Hub" (contrato ErpSource, molde: erpSourceContract.test.js). Dados SINTETICOS: o cenario do
// `dbcorpSynthetic.js` entregue como linhas do Hub + STATUS da planilha tem de conciliar IGUAL a planilha.
import { describe, expect, it, vi } from 'vitest'
import { normalizeErpItemRows } from '../../src/features/erp/erpItemRow.js'
import { runErpReconciliation } from '../../src/features/erp/reconcileErp.js'
import {
  FUP_HUB_SOURCE_ID,
  createFupHubSource,
  describeFupAbortReason,
  interpretFupRefresh,
} from '../../src/features/erp/fupHubSource.js'
import {
  SCENARIO_TODAY,
  buildScenarioApiRows,
  buildScenarioLooseRows,
  buildScenarioPortalProcesses,
} from '../fixtures/erp/dbcorpSynthetic.js'

const HUB_AS_OF = '2099-01-15 08:57:03'
const PLANILHA_AS_OF = '2099-01-10 09:00:00'
const FINANCIAL_SENTINEL = 'FIN-SENTINEL-FONTE-HUB-3317'

const ORIGIN_KEYS = new Set(['rowNumber', 'rowNumbers', 'source', 'sourceInfo'])

function stripOrigin(value) {
  if (Array.isArray(value)) return value.map(stripOrigin)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !ORIGIN_KEYS.has(key))
        .map(([key, inner]) => [key, stripOrigin(inner)])
    )
  }
  return value
}

// Linhas do Hub = o cenario "tipo API" SEM status (o Hub nao o tem).
function hubScenarioRows() {
  return buildScenarioApiRows().map((row) => {
    const hubRow = { ...row }
    delete hubRow.status
    return hubRow
  })
}

// Planilha = o cenario com STATUS (e o resto), como a planilha do DBCorp.
function planilhaScenarioRows() {
  return buildScenarioLooseRows()
}

function okMeta(overrides = {}) {
  return {
    asOf: HUB_AS_OF,
    lastGoodAsOf: HUB_AS_OF,
    hubStatus: 'ok',
    hubReason: '',
    outcome: 'gravado',
    ...overrides,
  }
}

function makeSource({ meta = okMeta(), hubRows = hubScenarioRows(), planilha, refresh, precedence } = {}) {
  const deps = {
    loadMeta: vi.fn().mockResolvedValue(meta),
    loadHubRows: vi.fn().mockResolvedValue(hubRows),
    loadPlanilha: vi.fn().mockResolvedValue(planilha ?? { rows: planilhaScenarioRows(), asOf: PLANILHA_AS_OF }),
    refresh: refresh ?? vi.fn().mockResolvedValue({ outcome: 'gravado', asOf: HUB_AS_OF, counts: null }),
    ...(precedence ? { precedence } : {}),
  }
  return { source: createFupHubSource(deps), deps }
}

function reconcile(loaded, source) {
  return runErpReconciliation({
    loaded,
    processes: buildScenarioPortalProcesses(),
    today: SCENARIO_TODAY,
    source,
  })
}

describe('contrato ErpSource da fonte ADMB Hub', () => {
  it('declara id, label, inputKind request, load() e refresh()', () => {
    const { source } = makeSource()
    expect(source.id).toBe('dbcorp-hub')
    expect(source.id).toBe(FUP_HUB_SOURCE_ID)
    expect(source.label).toBe('ADMB Hub (DBCorp D-1)')
    expect(source.inputKind).toBe('request')
    expect(typeof source.load).toBe('function')
    expect(typeof source.refresh).toBe('function')
    expect(source.accept).toBeUndefined()
  })

  it('load() devolve { rows, warnings, meta } com a carga como fetchedAt e o nome do "arquivo"', async () => {
    const { source, deps } = makeSource()
    const loaded = await source.load()
    expect(Array.isArray(loaded.rows)).toBe(true)
    expect(Array.isArray(loaded.warnings)).toBe(true)
    expect(loaded.rows).toHaveLength(10)
    expect(loaded.meta).toMatchObject({
      fetchedAt: HUB_AS_OF,
      fileName: 'ADMB Hub - carga 15/01/2099 08:57',
      rowCount: 10,
      hub: { stamp: '15/01/2099 08:57', notices: [] },
    })
    expect(deps.loadMeta).toHaveBeenCalledTimes(1)
    expect(deps.loadHubRows).toHaveBeenCalledTimes(1)
    expect(deps.loadPlanilha).toHaveBeenCalledTimes(1)
  })
})

describe('mesmo dataset: Hub + STATUS da planilha concilia igual a planilha', () => {
  it('deepEqual (sem campos de origem) com o cenario lido como planilha; o resumo nao e trivial', async () => {
    const { source } = makeSource()
    const fromHub = reconcile(await source.load(), source)
    const fromPlanilha = reconcile(
      { rows: planilhaScenarioRows(), warnings: [], meta: { fileName: 'planilha.xlsx', rowCount: 10 } },
      { id: 'dbcorp-xlsx', label: 'Planilha' }
    )

    expect(fromHub.blocked).toBeNull()
    expect(fromHub.summary).toMatchObject({ erpRows: 10, shipments: 8, matched: 3, matchedWithDiffs: 1, erpOnly: 5, portalOnly: 2 })
    expect(stripOrigin(fromHub)).toEqual(stripOrigin(fromPlanilha))
  })

  it('sourceInfo identifica o Hub (id, label, nome da carga, fetchedAt)', async () => {
    const { source } = makeSource()
    const result = reconcile(await source.load(), source)
    expect(result.sourceInfo).toMatchObject({
      source: 'dbcorp-hub',
      label: 'ADMB Hub (DBCorp D-1)',
      fileName: 'ADMB Hub - carga 15/01/2099 08:57',
      fetchedAt: HUB_AS_OF,
      rowCount: 10,
    })
  })

  it('o STATUS vem da planilha: sem planilha, as linhas do Hub ficam sem STATUS e a guarda bloqueia (nunca inventa estagio)', async () => {
    const { source } = makeSource({ planilha: { rows: [], asOf: '' } })
    const loaded = await source.load()
    expect(loaded.rows.every((row) => row.status === '')).toBe(true)
    expect(loaded.warnings.filter((warning) => warning.code === 'status_sem_planilha')).toHaveLength(10)
    expect(reconcile(loaded, source).blocked).toBe('coluna_status_irreconhecivel')
  })
})

describe('item inativo no Hub', () => {
  it('nao entra e o processo correspondente cai em "so no Portal" (mesmo com a planilha antiga ainda trazendo o item)', async () => {
    const baseline = makeSource()
    const withItem = reconcile(await baseline.source.load(), baseline.source)
    expect(withItem.matched.map((entry) => entry.processId)).toContain('p-fcl')
    expect(withItem.portalOnly.map((entry) => entry.processId)).not.toContain('p-fcl')

    // I-001 e I-002 (embarque BETA SEA 904-26) saem do Hub (`active: false` no servidor); a planilha, mais antiga, ainda os tem.
    const hubRows = hubScenarioRows().filter((row) => !['I-001', 'I-002'].includes(row.itemId))
    const { source } = makeSource({ hubRows })
    const loaded = await source.load()

    expect(loaded.rows.map((row) => row.itemId)).not.toContain('I-001')
    expect(loaded.rows).toHaveLength(8)
    expect(loaded.warnings.map((warning) => warning.code)).toContain('itens_planilha_defasados')

    const without = reconcile(loaded, source)
    expect(without.matched.map((entry) => entry.processId)).not.toContain('p-fcl')
    expect(without.portalOnly.map((entry) => entry.processId)).toContain('p-fcl')
    expect(without.summary.matched).toBe(withItem.summary.matched - 1)
    expect(without.summary.portalOnly).toBe(withItem.summary.portalOnly + 1)
  })
})

describe('NF multipla e texto livre', () => {
  it('nfNumbers "700001 / 700002" chega intacto, nao lanca e nao quebra a conciliacao', async () => {
    const hubRows = hubScenarioRows().map((row, index) => (index === 0 ? { ...row, nfNumbers: '700001 / 700002' } : row))
    const { source } = makeSource({ hubRows })
    const loaded = await source.load()

    expect(loaded.rows[0].nfNumbers).toBe('700001 / 700002')
    expect(normalizeErpItemRows(loaded.rows).rows[0].nfNumbers).toBe('700001 / 700002')
    expect(() => reconcile(loaded, source)).not.toThrow()
  })

  it('acentos preservados nas linhas entregues', async () => {
    const hubRows = hubScenarioRows().map((row, index) =>
      index === 0 ? { ...row, commercialName: 'Ácido Cítrico Sintético', readinessText: 'Pronto em Itajaí' } : row
    )
    const { source } = makeSource({ hubRows })
    const loaded = await source.load()
    expect(loaded.rows[0].commercialName).toBe('Ácido Cítrico Sintético')
    expect(loaded.rows[0].readinessText).toBe('Pronto em Itajaí')
    expect(JSON.stringify(loaded)).not.toContain('�')
  })
})

describe('rodada do Hub com falha', () => {
  it('gera o aviso hub_rodada_falhou com a carga mantida e mantem as linhas', async () => {
    const { source } = makeSource({ meta: okMeta({ hubStatus: 'erro', hubReason: 'tempo esgotado na DBCorp' }) })
    const loaded = await source.load()

    expect(loaded.rows).toHaveLength(10)
    const warning = loaded.warnings.find((item) => item.code === 'hub_rodada_falhou')
    expect(warning.message).toBe('Última rodada do Hub falhou (tempo esgotado na DBCorp): mantendo a carga de 15/01/2099 08:57.')
    expect(loaded.meta.hub.notices).toEqual([warning.message])
    // O aviso entra no resultado da conciliacao (aba Avisos), que continua valida.
    const result = reconcile(loaded, source)
    expect(result.blocked).toBeNull()
    expect(result.warnings.map((item) => item.code)).toContain('hub_rodada_falhou')
  })

  it('sem motivo: o aviso nao traz parenteses vazios', async () => {
    const { source } = makeSource({ meta: okMeta({ hubStatus: 'erro', hubReason: '' }) })
    const { warnings } = await source.load()
    expect(warnings.find((item) => item.code === 'hub_rodada_falhou').message).toBe(
      'Última rodada do Hub falhou: mantendo a carga de 15/01/2099 08:57.'
    )
  })

  it('status ok ou ausente nao gera aviso', async () => {
    for (const hubStatus of ['ok', '', undefined]) {
      const { source } = makeSource({ meta: okMeta({ hubStatus }) })
      const { warnings, meta } = await source.load()
      expect(warnings.map((item) => item.code)).not.toContain('hub_rodada_falhou')
      expect(meta.hub.notices).toEqual([])
    }
  })

  it('atualizacao abortada na ultima rodada (ex.: queda de itens) vira aviso com o motivo', async () => {
    const { source } = makeSource({ meta: okMeta({ outcome: 'abortado:queda_itens' }) })
    const { warnings } = await source.load()
    expect(warnings.find((item) => item.code === 'hub_atualizacao_abortada').message).toBe(
      'Última atualização do Hub não foi gravada (queda de mais de 20% nos itens ativos em relação à última carga gravada): mantendo a carga de 15/01/2099 08:57.'
    )
  })
})

describe('meta incompleta (antes da 1a rodada ou campos ausentes)', () => {
  it.each([
    ['documento inexistente', null],
    ['so o campo da trava', { runningUntil: 1700000000000 }],
    ['sem lastGoodAsOf (so asOf)', { asOf: HUB_AS_OF, hubStatus: 'ok' }],
    ['lastGoodAsOf vazio', { lastGoodAsOf: '   ' }],
  ])('%s: load() falha com mensagem clara e sem ler as linhas', async (_label, meta) => {
    const { source, deps } = makeSource({ meta })
    const failure = await source.load().catch((error) => error)
    expect(failure).toBeInstanceOf(Error)
    expect(failure.message).toContain('ainda não gravou nenhuma carga')
    expect(failure.message).not.toMatch(/undefined|null|Invalid Date/)
    expect(deps.loadHubRows).not.toHaveBeenCalled()
  })

  it('loadMeta devolvendo undefined (leitura sem retorno) tambem falha com a mensagem clara', async () => {
    const { source, deps } = makeSource()
    deps.loadMeta.mockResolvedValue(undefined)
    await expect(source.load()).rejects.toThrow('ainda não gravou nenhuma carga')
    expect(deps.loadHubRows).not.toHaveBeenCalled()
  })

  it('so com lastGoodAsOf: carrega, sem aviso e sem "undefined"/"Invalid Date" em lugar nenhum', async () => {
    const { source } = makeSource({ meta: { lastGoodAsOf: HUB_AS_OF } })
    const loaded = await source.load()
    expect(loaded.rows).toHaveLength(10)
    expect(loaded.meta.hub.notices).toEqual([])
    expect(JSON.stringify({ meta: loaded.meta, warnings: loaded.warnings })).not.toMatch(/undefined|null|Invalid Date/)
  })

  it('data da carga ilegivel: nao formata nada, usa "carga anterior" e nunca "Invalid Date"', async () => {
    const { source } = makeSource({ meta: { lastGoodAsOf: 'xyz', hubStatus: 'erro', hubReason: 'x' } })
    const loaded = await source.load()
    expect(loaded.meta.fileName).toBe('ADMB Hub')
    expect(loaded.meta.hub.stamp).toBe('')
    expect(loaded.meta.hub.notices[0]).toBe('Última rodada do Hub falhou (x): mantendo a carga anterior.')
    expect(JSON.stringify(loaded.meta)).not.toMatch(/undefined|Invalid Date/)
  })

  it('campos de tipo errado na meta sao ignorados (nada de [object Object])', async () => {
    const { source } = makeSource({ meta: { lastGoodAsOf: HUB_AS_OF, hubStatus: 7, hubReason: { x: 1 }, outcome: ['x'] } })
    const loaded = await source.load()
    expect(loaded.meta.hub.notices).toEqual([])
    expect(JSON.stringify(loaded)).not.toContain('[object Object]')
  })
})

describe('financeiro e precedencia', () => {
  it('nada financeiro ou fora do canonico chega as linhas entregues', async () => {
    const hubRows = hubScenarioRows().map((row) => ({ ...row, preco_fob: FINANCIAL_SENTINEL, payment_term: FINANCIAL_SENTINEL }))
    const planilha = {
      rows: planilhaScenarioRows().map((row) => ({ ...row, paymentTerm: FINANCIAL_SENTINEL, 'PREÇO FOB': FINANCIAL_SENTINEL })),
      asOf: PLANILHA_AS_OF,
    }
    const { source } = makeSource({ hubRows, planilha })
    const loaded = await source.load()
    expect(JSON.stringify(loaded)).not.toContain(FINANCIAL_SENTINEL)
    expect(JSON.stringify(reconcile(loaded, source))).not.toContain(FINANCIAL_SENTINEL)
  })

  it('a politica injetada chega ao merge (planilha vence quando pedido)', async () => {
    const hubRows = hubScenarioRows().map((row, index) => (index === 0 ? { ...row, blAwb: 'BL-DO-HUB' } : row))
    const planilha = {
      rows: planilhaScenarioRows().map((row, index) => (index === 0 ? { ...row, blAwb: 'BL-DA-PLANILHA' } : row)),
      asOf: PLANILHA_AS_OF,
    }
    expect((await makeSource({ hubRows, planilha }).source.load()).rows[0].blAwb).toBe('BL-DO-HUB')
    expect((await makeSource({ hubRows, planilha, precedence: 'planilha' }).source.load()).rows[0].blAwb).toBe('BL-DA-PLANILHA')
  })

  it('erro de leitura propaga (o modal mostra a mensagem)', async () => {
    const { source, deps } = makeSource()
    deps.loadHubRows.mockRejectedValue(Object.assign(new Error('falhou'), { code: 'unavailable' }))
    await expect(source.load()).rejects.toMatchObject({ code: 'unavailable' })
  })
})

describe('refresh ("Atualizar agora")', () => {
  it('chama o servidor SEM forceDrop por padrao', async () => {
    const { source, deps } = makeSource()
    await source.refresh()
    await source.refresh({})
    expect(deps.refresh).toHaveBeenCalledTimes(2)
    for (const [options] of deps.refresh.mock.calls) expect(options).toEqual({ forceDrop: false })
  })

  it('forceDrop so vai como true quando for exatamente true', async () => {
    const { source, deps } = makeSource()
    await source.refresh({ forceDrop: true })
    expect(deps.refresh).toHaveBeenLastCalledWith({ forceDrop: true })
    for (const value of ['true', 1, {}, [], null, undefined]) {
      deps.refresh.mockClear()
      await source.refresh({ forceDrop: value })
      expect(deps.refresh).toHaveBeenLastCalledWith({ forceDrop: false })
    }
  })

  it('devolve o resultado interpretado e propaga erro do servidor', async () => {
    const { source, deps } = makeSource()
    expect(await source.refresh()).toMatchObject({ status: 'updated', asOf: HUB_AS_OF })
    deps.refresh.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'functions/permission-denied' }))
    await expect(source.refresh()).rejects.toMatchObject({ code: 'functions/permission-denied' })
  })
})

describe('interpretFupRefresh', () => {
  const asOf = HUB_AS_OF

  it.each([
    ['gravado', 'updated', 'ADMB Hub atualizado: carga de 15/01/2099 08:57.'],
    ['sem_mudanca', 'unchanged', 'O Hub não tem carga nova (última: 15/01/2099 08:57).'],
    ['hub_falhou', 'hub_failed', 'A última rodada do Hub falhou: mantendo a última carga gravada no Portal.'],
    ['em_andamento', 'busy', 'Outra atualização do Hub está em andamento. Aguarde alguns segundos e tente de novo.'],
  ])('%s -> %s', (outcome, status, message) => {
    expect(interpretFupRefresh({ outcome, asOf, counts: { read: 3 } })).toEqual({
      status,
      message,
      asOf,
      counts: { read: 3 },
    })
  })

  it('queda de itens pede confirmacao e explica o motivo', () => {
    const result = interpretFupRefresh({ outcome: 'abortado:queda_itens', asOf, counts: null })
    expect(result.status).toBe('needs_confirmation')
    expect(result.message).toBe(
      'A atualização foi interrompida: queda de mais de 20% nos itens ativos em relação à última carga gravada.'
    )
  })

  it.each(['lista_vazia', 'item_repetido', 'financeiro_vazio', 'financeiro_repetido', 'colunas_divergentes', 'conexao_falhou', 'consulta_falhou', 'leitura_falhou', 'conexao_invalida', 'asof_ausente'])(
    'abortado:%s e aborto sem confirmacao (so a queda de itens pode ser ignorada)',
    (code) => {
      const result = interpretFupRefresh({ outcome: `abortado:${code}`, asOf: '', counts: null })
      expect(result.status).toBe('aborted')
      expect(result.message).toBe(`A atualização do Hub foi interrompida: ${describeFupAbortReason(code)}.`)
      expect(result.message).not.toContain('motivo não identificado')
    }
  )

  it('resultado desconhecido, vazio ou malformado vira aborto generico, sem "undefined"', () => {
    for (const value of [undefined, null, {}, { outcome: 'qualquer' }, { outcome: 'abortado:inventado' }, { outcome: 7 }]) {
      const result = interpretFupRefresh(value)
      expect(result.status).toBe('aborted')
      expect(result.message).not.toMatch(/undefined|null|Invalid Date/)
      expect(result.counts).toBeNull()
    }
    expect(describeFupAbortReason('inventado')).toBe('motivo não identificado')
    expect(describeFupAbortReason(undefined)).toBe('motivo não identificado')
  })

  it('carga sem data legivel nao mostra data nem "Invalid Date"', () => {
    expect(interpretFupRefresh({ outcome: 'gravado', asOf: 'xyz' }).message).toBe('ADMB Hub atualizado.')
    expect(interpretFupRefresh({ outcome: 'sem_mudanca', asOf: '' }).message).toBe('O Hub não tem carga nova.')
  })
})
