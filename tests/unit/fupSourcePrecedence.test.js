// Precedencia planilha x ADMB Hub (D2): `mergeFupRows` puro. Dados SINTETICOS (pedidos 900001+, ids 990001+).
import { describe, expect, it } from 'vitest'
import { DBCORP_COLUMNS } from '../../src/features/erp/dbcorpColumns.js'
import {
  FUP_CANONICAL_KEYS,
  FUP_MANUAL_FIELDS,
  FUP_PRECEDENCE_VALUES,
  FUP_SOURCE_PRECEDENCE,
  formatFupAsOf,
  mergeFupRows,
} from '../../src/features/erp/fupSourcePrecedence.js'

const HUB_AS_OF = '2099-01-15 08:57:03'
const OLDER = '2099-01-10 09:00:00'
const NEWER = '2099-01-20 09:00:00'

function row(overrides = {}) {
  return {
    itemId: '990001',
    pedido: '900001',
    exporter: 'ALFA CHEM',
    commercialName: 'Ácido Cítrico Sintético',
    quantityKg: 1250.5,
    etd: '2099-02-01',
    eta: '2099-03-01',
    blAwb: 'BL990001',
    ...overrides,
  }
}

function merge(options) {
  return mergeFupRows({ hubAsOf: HUB_AS_OF, planilhaAsOf: OLDER, ...options })
}

describe('constantes da precedencia', () => {
  it('politica padrao e valida; so as 3 politicas existem; STATUS e o unico campo manual', () => {
    expect(FUP_PRECEDENCE_VALUES).toEqual(['campo-mais-recente', 'hub', 'planilha'])
    expect(FUP_PRECEDENCE_VALUES).toContain(FUP_SOURCE_PRECEDENCE)
    expect(FUP_SOURCE_PRECEDENCE).toBe('hub')
    expect(FUP_MANUAL_FIELDS).toEqual(['status'])
  })

  it('as chaves canonicas sao as 29 do DBCorp (28 do Hub + status), sem nenhuma financeira', () => {
    expect(FUP_CANONICAL_KEYS).toHaveLength(29)
    expect(FUP_CANONICAL_KEYS).toContain('status')
    expect(FUP_CANONICAL_KEYS).toContain('itemId')
    const nonCanonical = DBCORP_COLUMNS.filter((column) => column.group !== 'canonical').map((column) => column.key)
    expect(nonCanonical.every((key) => key === null)).toBe(true)
  })
})

describe('mergeFupRows - STATUS e sempre da planilha', () => {
  it.each(FUP_PRECEDENCE_VALUES)('politica %s: o STATUS vem da planilha, nunca do Hub', (precedence) => {
    // Mesmo que uma linha do Hub trouxesse `status`, ele e descartado.
    const { rows } = merge({
      precedence,
      hubRows: [row({ status: 'STATUS-DO-HUB' })],
      planilhaRows: [row({ status: 'EM TRANSITO' })],
    })
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('EM TRANSITO')
  })

  it.each(FUP_PRECEDENCE_VALUES)('politica %s: planilha sem STATUS deixa vazio (o do Hub nao entra)', (precedence) => {
    const { rows } = merge({
      precedence,
      hubRows: [row({ status: 'STATUS-DO-HUB' })],
      planilhaRows: [row({ status: '' })],
    })
    expect(rows[0].status).toBe('')
  })

  it('item so no Hub entra com STATUS vazio e aviso status_sem_planilha (com item e pedido)', () => {
    const { rows, warnings, counts } = merge({
      precedence: 'hub',
      hubRows: [row({ status: 'STATUS-DO-HUB' })],
      planilhaRows: [],
    })
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('')
    expect(counts).toMatchObject({ merged: 0, hubOnly: 1, planilhaOnly: 0 })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatchObject({
      code: 'status_sem_planilha',
      ref: { itemId: '990001', pedido: '900001' },
    })
  })
})

describe("mergeFupRows - politica 'hub'", () => {
  it('o Hub vence nos campos operacionais, inclusive quando a planilha e mais nova', () => {
    const { rows } = merge({
      precedence: 'hub',
      planilhaAsOf: NEWER,
      hubRows: [row({ etd: '2099-02-05', blAwb: 'BL-HUB' })],
      planilhaRows: [row({ etd: '2099-02-01', blAwb: 'BL-PLANILHA', status: 'ENTREGUE' })],
    })
    expect(rows[0]).toMatchObject({ etd: '2099-02-05', blAwb: 'BL-HUB', status: 'ENTREGUE' })
  })

  it('campo vazio no Hub continua vazio (nao ressuscita o valor de uma planilha antiga)', () => {
    const { rows } = merge({
      precedence: 'hub',
      hubRows: [row({ blAwb: '' })],
      planilhaRows: [row({ blAwb: 'BL-ANTIGO' })],
    })
    expect(rows[0].blAwb).toBe('')
  })
})

describe("mergeFupRows - politica 'planilha'", () => {
  it('a planilha vence nos campos operacionais, inclusive quando o Hub e mais novo', () => {
    const { rows } = merge({
      precedence: 'planilha',
      hubRows: [row({ etd: '2099-02-05', blAwb: 'BL-HUB' })],
      planilhaRows: [row({ etd: '2099-02-01', blAwb: 'BL-PLANILHA', status: 'ENTREGUE' })],
    })
    expect(rows[0]).toMatchObject({ etd: '2099-02-01', blAwb: 'BL-PLANILHA', status: 'ENTREGUE' })
  })
})

describe("mergeFupRows - politica 'campo-mais-recente'", () => {
  const precedence = 'campo-mais-recente'

  it('Hub mais novo: o valor do Hub vence', () => {
    const { rows } = merge({
      precedence,
      hubAsOf: NEWER,
      planilhaAsOf: OLDER,
      hubRows: [row({ etd: '2099-02-05' })],
      planilhaRows: [row({ etd: '2099-02-01' })],
    })
    expect(rows[0].etd).toBe('2099-02-05')
  })

  it('planilha mais nova: o valor da planilha vence', () => {
    const { rows } = merge({
      precedence,
      hubAsOf: OLDER,
      planilhaAsOf: NEWER,
      hubRows: [row({ etd: '2099-02-05' })],
      planilhaRows: [row({ etd: '2099-02-01' })],
    })
    expect(rows[0].etd).toBe('2099-02-01')
  })

  it('vazio nao sobrescreve: o campo vazio da fonte mais nova cai para a outra, nos dois sentidos', () => {
    const planilhaNewer = merge({
      precedence,
      hubAsOf: OLDER,
      planilhaAsOf: NEWER,
      hubRows: [row({ blAwb: 'BL-HUB', eta: '2099-03-09' })],
      planilhaRows: [row({ blAwb: '', eta: '2099-03-01' })],
    })
    expect(planilhaNewer.rows[0]).toMatchObject({ blAwb: 'BL-HUB', eta: '2099-03-01' })

    const hubNewer = merge({
      precedence,
      hubAsOf: NEWER,
      planilhaAsOf: OLDER,
      hubRows: [row({ blAwb: '   ', eta: '2099-03-09' })],
      planilhaRows: [row({ blAwb: 'BL-PLANILHA', eta: '2099-03-01' })],
    })
    expect(hubNewer.rows[0]).toMatchObject({ blAwb: 'BL-PLANILHA', eta: '2099-03-09' })
  })

  it('zero e valor (nao e vazio): quantidade 0 da fonte mais nova vence', () => {
    const { rows } = merge({
      precedence,
      hubAsOf: NEWER,
      planilhaAsOf: OLDER,
      hubRows: [row({ quantityKg: 0 })],
      planilhaRows: [row({ quantityKg: 800 })],
    })
    expect(rows[0].quantityKg).toBe(0)
  })

  it('empate de asOf: o Hub vence', () => {
    const { rows } = merge({
      precedence,
      hubAsOf: HUB_AS_OF,
      planilhaAsOf: HUB_AS_OF,
      hubRows: [row({ etd: '2099-02-05' })],
      planilhaRows: [row({ etd: '2099-02-01' })],
    })
    expect(rows[0].etd).toBe('2099-02-05')
  })

  it('asOf ausente ou invalido conta como o mais antigo (o Hub com data vence a planilha sem data)', () => {
    const { rows } = merge({
      precedence,
      hubAsOf: OLDER,
      planilhaAsOf: 'ontem',
      hubRows: [row({ etd: '2099-02-05' })],
      planilhaRows: [row({ etd: '2099-02-01' })],
    })
    expect(rows[0].etd).toBe('2099-02-05')
  })
})

describe('mergeFupRows - item so na planilha', () => {
  const planilhaOnly = row({ itemId: '990002', pedido: '900002', status: 'EMBARCADO' })

  it('planilha mais nova que a carga do Hub: o item entra com aviso item_so_na_planilha', () => {
    const { rows, warnings, counts } = merge({
      precedence: 'hub',
      hubAsOf: OLDER,
      planilhaAsOf: NEWER,
      hubRows: [row()],
      planilhaRows: [planilhaOnly],
    })
    expect(rows.map((item) => item.itemId)).toEqual(['990001', '990002'])
    expect(rows[1].status).toBe('EMBARCADO')
    expect(counts).toMatchObject({ hubOnly: 1, planilhaOnly: 1, planilhaIgnored: 0 })
    const warning = warnings.find((item) => item.code === 'item_so_na_planilha')
    expect(warning).toMatchObject({ ref: { itemId: '990002', pedido: '900002' } })
    expect(warning.message).toContain('20/01/2099 09:00')
  })

  it('Hub mais novo e o item sumiu dele (saiu do ERP): fica de fora, com 1 aviso agregado', () => {
    const { rows, warnings, counts } = merge({
      precedence: 'hub',
      hubAsOf: NEWER,
      planilhaAsOf: OLDER,
      hubRows: [row()],
      planilhaRows: [planilhaOnly, row({ itemId: '990003' })],
    })
    expect(rows.map((item) => item.itemId)).toEqual(['990001'])
    expect(counts).toMatchObject({ planilhaOnly: 0, planilhaIgnored: 2 })
    const aggregated = warnings.filter((item) => item.code === 'itens_planilha_defasados')
    expect(aggregated).toHaveLength(1)
    expect(aggregated[0].message).toContain('2 itens da planilha não estão mais no ADMB Hub')
    expect(warnings.some((item) => item.code === 'item_so_na_planilha')).toBe(false)
  })

  it("politica 'planilha': o item so da planilha entra mesmo com o Hub mais novo", () => {
    const { rows } = merge({
      precedence: 'planilha',
      hubAsOf: NEWER,
      planilhaAsOf: OLDER,
      hubRows: [row()],
      planilhaRows: [planilhaOnly],
    })
    expect(rows.map((item) => item.itemId)).toEqual(['990001', '990002'])
  })

  it('sem nenhuma linha do Hub: a planilha inteira entra (nao ha carga mais nova que ela)', () => {
    const { rows, counts } = mergeFupRows({
      hubRows: [],
      hubAsOf: '',
      planilhaRows: [planilhaOnly],
      planilhaAsOf: OLDER,
      precedence: 'hub',
    })
    expect(rows).toHaveLength(1)
    expect(counts.planilhaOnly).toBe(1)
  })
})

describe('mergeFupRows - forma da saida', () => {
  it('so chaves canonicas (sem rowNumber nem campo financeiro), todas presentes, sem alterar a entrada', () => {
    const hubInput = [row({ preco_fob: '987654.3210', moeda: 'U$', rowNumber: 7 })]
    const planilhaInput = [row({ paymentTerm: '30 DDL', 'PREÇO FOB': 12, rowNumber: 9, status: 'EMBARCADO' })]
    const snapshot = JSON.stringify([hubInput, planilhaInput])

    const { rows } = merge({ precedence: 'campo-mais-recente', hubRows: hubInput, planilhaRows: planilhaInput })

    expect(Object.keys(rows[0]).sort()).toEqual([...FUP_CANONICAL_KEYS].sort())
    expect(JSON.stringify(rows)).not.toMatch(/987654|30 DDL|U\$/)
    expect(JSON.stringify([hubInput, planilhaInput])).toBe(snapshot)
  })

  it('casa por itemId mesmo quando um lado traz numero e o outro texto', () => {
    const { rows, counts } = merge({
      precedence: 'hub',
      hubRows: [row({ itemId: 990001 })],
      planilhaRows: [row({ itemId: '990001', status: 'EMBARCADO' })],
    })
    expect(counts.merged).toBe(1)
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('EMBARCADO')
  })

  it('linha sem itemId fica de fora e id repetido vale o primeiro', () => {
    const { rows } = merge({
      precedence: 'hub',
      hubRows: [row({ itemId: '' }), row({ etd: '2099-02-05' }), row({ etd: '2099-12-31' })],
      planilhaRows: [],
    })
    expect(rows).toHaveLength(1)
    expect(rows[0].etd).toBe('2099-02-05')
  })

  it('listas ausentes ou invalidas nao quebram', () => {
    expect(mergeFupRows({}).rows).toEqual([])
    expect(mergeFupRows({ hubRows: null, planilhaRows: 'x' }).rows).toEqual([])
    expect(mergeFupRows().warnings).toEqual([])
  })

  it('politica desconhecida e erro explicito (nunca cai em silencio na padrao)', () => {
    expect(() => merge({ precedence: 'qualquer', hubRows: [], planilhaRows: [] })).toThrow(/Precedência da FUP inválida/)
  })

  it('acentos e texto livre passam sem alteracao', () => {
    const { rows } = merge({
      precedence: 'hub',
      hubRows: [row({ commercialName: 'Ácido Cítrico Sintético', readinessText: 'Pronto em Itajaí' })],
      planilhaRows: [row({ status: 'EMBARCADO' })],
    })
    expect(rows[0].commercialName).toBe('Ácido Cítrico Sintético')
    expect(rows[0].readinessText).toBe('Pronto em Itajaí')
    expect(JSON.stringify(rows)).not.toContain('�')
  })
})

describe('formatFupAsOf', () => {
  it('formata o texto, sem Date', () => {
    expect(formatFupAsOf('2099-01-15 08:57:03')).toBe('15/01/2099 08:57')
    expect(formatFupAsOf('2099-01-15T08:57')).toBe('15/01/2099 08:57')
  })

  it('texto invalido, vazio ou ausente vira vazio (nunca "Invalid Date" nem "undefined")', () => {
    for (const value of [undefined, null, '', '   ', 'abc', '2099-01-15', 12345, {}]) {
      const formatted = formatFupAsOf(value)
      expect(formatted).toBe('')
    }
  })
})
