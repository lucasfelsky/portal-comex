// Pedidos a consolidar (F2 da Previsão): filtro da regra D-15, amostra, prontidão, pedido em outro controle e ordenação.
// 100% sintético (ver `previsionSynthetic.js`): ALFA/BETA/TETA, PEDIDO 9xxx, PO 9nn-26.
import { describe, expect, it } from 'vitest'
import { normalizeErpItemRows } from '../../src/features/erp/erpItemRow.js'
import { parseDbcorpRows } from '../../src/features/erp/parseDbcorpRows.js'
import {
  formatKgBr,
  isSampleOrder,
  listConsolidationOrders,
  parseReadiness,
  summarizeSelection,
  supplierKeyOf,
} from '../../src/features/controle/consolidationOrders.js'
import { FINANCIAL_SENTINEL_STRINGS, looseRowsToMatrix, makeLooseRow } from '../fixtures/erp/dbcorpSynthetic.js'
import { PREVISION_TODAY, makePrevisionLooseRows, makePrevisionRows } from './previsionSynthetic.js'

const list = (controls = []) => listConsolidationOrders(makePrevisionRows(), { controls, todayKey: PREVISION_TODAY })
const refs = (result) => result.orders.map((order) => order.poRef)

describe('listConsolidationOrders - filtro', () => {
  it('só LCL + FOB + SHANGHAI + estágio 0: fora CIF, NINGBO, FCL e embarcado', () => {
    const { orders, hiddenCount, hiddenExampleRef } = list()
    expect(refs({ orders })).toEqual(['ALFA SEA 901-26', 'BETA SEA 902-26', 'BETA SAMPLE 903-26', 'TETA SEA 908-26'])
    expect(hiddenCount).toBe(0)
    expect(hiddenExampleRef).toBe('')
  })

  it('1 pedido por PO, com itens, kg e destino', () => {
    const alfa = list().orders[0]
    expect(alfa).toMatchObject({
      key: 'ALFA SEA 901-26',
      poRef: 'ALFA SEA 901-26',
      pedidos: ['9101'],
      exporter: 'ALFA CHEM',
      supplierKey: 'ALFA',
      isSample: false,
      destination: 'NAVEGANTES',
      totalKg: 1500.5,
    })
    expect(alfa.items).toEqual([
      { itemId: 'T-101', pedido: '9101', sqCode: 'SQ-0001', commercialName: 'RESINA OMEGA', quantityKg: 1000 },
      { itemId: 'T-102', pedido: '9101', sqCode: '', commercialName: 'SOLVENTE PI', quantityKg: 500.5 },
    ])
  })

  it('entrada vazia ou inválida não quebra', () => {
    expect(listConsolidationOrders([], { todayKey: PREVISION_TODAY })).toEqual({ orders: [], hiddenCount: 0, hiddenExampleRef: '' })
    expect(listConsolidationOrders(undefined)).toEqual({ orders: [], hiddenCount: 0, hiddenExampleRef: '' })
  })

  it('o resultado não carrega nenhuma coluna financeira da planilha (sentinelas)', () => {
    const matrix = looseRowsToMatrix(makePrevisionLooseRows())
    expect(JSON.stringify(matrix)).toContain(FINANCIAL_SENTINEL_STRINGS[0])
    const { rows } = normalizeErpItemRows(parseDbcorpRows(matrix).rows, { source: 'teste' })
    const text = JSON.stringify(listConsolidationOrders(rows, { controls: [], todayKey: PREVISION_TODAY }))
    for (const sentinel of FINANCIAL_SENTINEL_STRINGS) expect(text).not.toContain(sentinel)
    expect(refs(listConsolidationOrders(rows, { todayKey: PREVISION_TODAY }))).toHaveLength(4)
  })
})

describe('listConsolidationOrders - amostra', () => {
  it('a PO SAMPLE é marcada, fica na lista, e fora de pedidos e kg (dentro de fornecedores)', () => {
    const { orders } = list()
    const sample = orders.find((order) => order.poRef === 'BETA SAMPLE 903-26')
    expect(sample).toMatchObject({ isSample: true, supplierKey: 'BETA', totalKg: 5 })
    expect(summarizeSelection(orders)).toEqual({ orderCount: 3, kg: 4300.5, supplierCount: 3 })
    expect(summarizeSelection([sample])).toEqual({ orderCount: 0, kg: 0, supplierCount: 1 })
  })

  it('isSampleOrder e supplierKeyOf', () => {
    expect(isSampleOrder('BETA SAMPLE 903-26')).toBe(true)
    expect(isSampleOrder('ALFA SEA 901-26')).toBe(false)
    expect(isSampleOrder('ALFA SAMPLES 901-26')).toBe(false)
    expect(supplierKeyOf('ALFA SEA 901-26')).toBe('ALFA')
    expect(supplierKeyOf('ALFA CHEM AIR 901-26')).toBe('ALFA CHEM')
    expect(supplierKeyOf('BETA COURIER 903-26')).toBe('BETA')
    expect(supplierKeyOf('GAMA 910-26')).toBe('GAMA')
  })

  it('seleção vazia ou inválida', () => {
    expect(summarizeSelection([])).toEqual({ orderCount: 0, kg: 0, supplierCount: 0 })
    expect(summarizeSelection(undefined)).toEqual({ orderCount: 0, kg: 0, supplierCount: 0 })
  })

  it('formatKgBr usa vírgula e no máximo 1 casa', () => {
    expect(formatKgBr(1500.5)).toBe('1.500,5')
    expect(formatKgBr(4300)).toBe('4.300')
    expect(formatKgBr(1.26)).toBe('1,3')
  })
})

describe('parseReadiness', () => {
  it('"DEC 04TH" vira a data do ano mais próximo, com label dd/mm', () => {
    expect(parseReadiness('DEC 04TH', '2026-11-25')).toEqual({ dateKey: '2026-12-04', label: '04/12' })
    expect(parseReadiness('NOV 02ND', '2026-11-25')).toEqual({ dateKey: '2026-11-02', label: '02/11' })
    expect(parseReadiness('dec 1st', '2026-11-25')).toEqual({ dateKey: '2026-12-01', label: '01/12' })
    expect(parseReadiness('DEC 4', '2026-11-25')).toEqual({ dateKey: '2026-12-04', label: '04/12' })
  })

  it('virada de ano: "JAN 3RD" em novembro é do ano seguinte; "DEC 28TH" em janeiro é do ano anterior', () => {
    expect(parseReadiness('JAN 3RD', '2026-11-25')).toEqual({ dateKey: '2027-01-03', label: '03/01' })
    expect(parseReadiness('DEC 28TH', '2027-01-02')).toEqual({ dateKey: '2026-12-28', label: '28/12' })
  })

  it('janela de ±6 meses: pronto em maio visto de novembro é do ano seguinte', () => {
    expect(parseReadiness('MAY 20TH', '2026-11-25')).toEqual({ dateKey: '2027-05-20', label: '20/05' })
    expect(parseReadiness('MAY 20TH', '2026-06-01')).toEqual({ dateKey: '2026-05-20', label: '20/05' })
  })

  it('dia inexistente, mês desconhecido e 29/02 sem ano bissexto na janela viram "–"', () => {
    expect(parseReadiness('FEB 30TH', '2026-11-25')).toEqual({ dateKey: null, label: '–' })
    expect(parseReadiness('XXX 04TH', '2026-11-25')).toEqual({ dateKey: null, label: '–' })
    expect(parseReadiness('FEB 29TH', '2026-11-25')).toEqual({ dateKey: null, label: '–' })
    expect(parseReadiness('FEB 29TH', '2027-12-20')).toEqual({ dateKey: '2028-02-29', label: '29/02' })
  })

  it('"WITH PO nnn-aa" vira "junto com a PO nnn-aa", sem data', () => {
    expect(parseReadiness('WITH PO 902-26', '2026-11-25')).toEqual({ dateKey: null, label: 'junto com a PO 902-26' })
    expect(parseReadiness('with po 902-26', '2026-11-25')).toEqual({ dateKey: null, label: 'junto com a PO 902-26' })
  })

  it('vazio, texto livre e "todayKey" inválido viram "–"', () => {
    for (const value of ['', '   ', null, undefined, 'A DEFINIR']) {
      expect(parseReadiness(value, '2026-11-25')).toEqual({ dateKey: null, label: '–' })
    }
    expect(parseReadiness('DEC 04TH', '')).toEqual({ dateKey: null, label: '–' })
    expect(parseReadiness('DEC 04TH', '2026-13-45')).toEqual({ dateKey: null, label: '–' })
  })

  it('a prontidão do pedido vem das linhas da mesma PO; com 2 datas vale a mais tardia', () => {
    const open = { status: 'AG. PRONT. DA CARGA', refEmbarque: 'LCL - FOB SHANGHAI' }
    const rows = normalizeErpItemRows(
      [
        makeLooseRow({ ...open, itemId: 'R-1', pedido: 9301, poRef: 'ALFA SEA 931-26', readinessText: 'DEC 04TH' }),
        makeLooseRow({ ...open, itemId: 'R-2', pedido: 9301, poRef: 'ALFA SEA 931-26', readinessText: 'DEC 18TH' }),
        makeLooseRow({ ...open, itemId: 'R-3', pedido: 9302, poRef: 'BETA SEA 932-26', readinessText: 'WITH PO 931-26' }),
      ],
      { source: 'teste' }
    ).rows
    const { orders } = listConsolidationOrders(rows, { todayKey: PREVISION_TODAY })
    expect(orders.map((order) => [order.poRef, order.readiness.dateKey])).toEqual([
      ['ALFA SEA 931-26', '2026-12-18'],
      ['BETA SEA 932-26', null],
    ])
  })
})

describe('listConsolidationOrders - ordenação', () => {
  it('por prontidão (sem data por último) e depois por PO', () => {
    const { orders } = list()
    expect(orders.map((order) => order.readiness.dateKey)).toEqual(['2026-12-04', '2027-01-03', null, null])
    expect(orders.map((order) => order.readiness.label)).toEqual(['04/12', '03/01', 'junto com a PO 902-26', '–'])
  })
})

describe('listConsolidationOrders - pedido em outro controle', () => {
  const control = (items, extra = {}) => ({ id: 'ctl-1', processRef: 'CON CN 901-26', items, ...extra })

  it('some o pedido cuja PO COMPLETA (sem caixa, acento nem espaço extra) está em item de qualquer controle', () => {
    for (const po of ['ALFA SEA 901-26', 'alfa sea 901-26', '  Alfa   Sea 901-26 ']) {
      const result = list([control([{ id: 'i1', po }])])
      expect(refs(result), po).toEqual(['BETA SEA 902-26', 'BETA SAMPLE 903-26', 'TETA SEA 908-26'])
      expect(result.hiddenCount, po).toBe(1)
      expect(result.hiddenExampleRef, po).toBe('CON CN 901-26')
    }
  })

  it('só os dígitos da PO não bastam: "901-26" ou outro fornecedor com o mesmo número não escondem o pedido', () => {
    for (const po of ['901-26', 'BETA SEA 901-26', 'ALFA SEA 901-27']) {
      const result = list([control([{ id: 'i1', po }])])
      expect(refs(result), po).toContain('ALFA SEA 901-26')
      expect(result.hiddenCount, po).toBe(0)
    }
  })

  describe('dois fornecedores com o mesmo número e ano de PO', () => {
    const open = { status: 'AG. PRONT. DA CARGA', refEmbarque: 'LCL - FOB SHANGHAI' }
    const twins = () =>
      normalizeErpItemRows(
        [
          makeLooseRow({ ...open, itemId: 'W-1', exporter: 'ALFA CHEM', pedido: 9311, poRef: 'ALFA SEA 931-26', readinessText: 'DEC 04TH' }),
          makeLooseRow({ ...open, itemId: 'W-2', exporter: 'BETA TRADING', pedido: 9312, poRef: 'BETA SEA 931-26', readinessText: 'DEC 05TH' }),
        ],
        { source: 'teste' }
      ).rows
    const listTwins = (controls) => listConsolidationOrders(twins(), { controls, todayKey: PREVISION_TODAY })

    it('o que está em controle some e o outro continua na lista', () => {
      expect(refs(listTwins([]))).toEqual(['ALFA SEA 931-26', 'BETA SEA 931-26'])
      const alfaIn = listTwins([control([{ id: 'i1', po: 'ALFA SEA 931-26' }])])
      expect(refs(alfaIn)).toEqual(['BETA SEA 931-26'])
      expect(alfaIn.hiddenCount).toBe(1)
      const betaIn = listTwins([control([{ id: 'i1', po: 'BETA SEA 931-26' }])])
      expect(refs(betaIn)).toEqual(['ALFA SEA 931-26'])
      expect(betaIn.hiddenCount).toBe(1)
    })

    it('volta a aparecer quando o item sai do controle', () => {
      expect(refs(listTwins([control([{ id: 'i1', po: 'ALFA SEA 931-26' }])]))).toEqual(['BETA SEA 931-26'])
      const back = listTwins([control([])])
      expect(refs(back)).toEqual(['ALFA SEA 931-26', 'BETA SEA 931-26'])
      expect(back.hiddenCount).toBe(0)
    })

    it('o PEDIDO do item continua escondendo, mesmo com a PO escrita de outro jeito', () => {
      const result = listTwins([control([{ id: 'i1', po: 'outra escrita', orderNumber: '9312' }])])
      expect(refs(result)).toEqual(['ALFA SEA 931-26'])
      expect(result.hiddenCount).toBe(1)
    })
  })

  it('some também pelo PEDIDO (orderNumber do item) e conta cada pedido escondido uma vez', () => {
    const result = list([control([{ id: 'i1', orderNumber: '9102' }, { id: 'i2', orderNumber: '9102' }, { id: 'i3', po: 'TETA SEA 908-26' }])])
    expect(refs(result)).toEqual(['ALFA SEA 901-26', 'BETA SAMPLE 903-26'])
    expect(result.hiddenCount).toBe(2)
  })

  it('o exemplo é o controle do primeiro pedido escondido, na ordem das chaves de embarque do groupErpShipments (não na da lista)', () => {
    const result = list([
      control([{ id: 'i1', po: 'TETA SEA 908-26' }], { id: 'ctl-2', processRef: '', sheetName: 'CON CN 905-26' }),
      control([{ id: 'i2', po: 'BETA SEA 902-26' }], { id: 'ctl-3', processRef: 'CON CN 902-26' }),
    ])
    expect(result.hiddenCount).toBe(2)
    expect(result.hiddenExampleRef).toBe('CON CN 902-26')
  })

  it('volta sozinho quando o item sai do controle', () => {
    const withItem = list([control([{ id: 'i1', po: 'ALFA SEA 901-26' }])])
    expect(refs(withItem)).not.toContain('ALFA SEA 901-26')
    const withoutItem = list([control([])])
    expect(refs(withoutItem)).toContain('ALFA SEA 901-26')
    expect(withoutItem.hiddenCount).toBe(0)
  })

  it('item sem PO nem pedido não esconde nada; controles inválidos são ignorados', () => {
    const result = list([control([{ id: 'i1', po: '', orderNumber: '' }, { id: 'i2' }]), null, undefined, { id: 'x' }])
    expect(result.orders).toHaveLength(4)
    expect(result.hiddenCount).toBe(0)
  })
})
