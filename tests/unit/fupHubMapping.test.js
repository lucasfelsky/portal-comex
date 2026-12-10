// Leitura da FUP pelo ADMB Hub - S1: mapeamento PURO (`functions/src/erp/fupHubMapping.js`), sem rede e sem Firestore.
import { describe, expect, it } from 'vitest'
import { DBCORP_COLUMNS } from '../../src/features/erp/dbcorpColumns.js'
import {
  FUP_HUB_FINANCE_COLUMNS,
  FUP_HUB_FINGERPRINT_COLUMNS,
  FUP_HUB_OPERATIONAL_COLUMNS,
  FUP_HUB_OPERATIONAL_HUB_COLUMNS,
  FUP_HUB_SYNC_COLUMNS,
  FUP_HUB_VIEWS,
  assertExpectedColumns,
  buildFinanceSelect,
  buildFingerprintSelect,
  buildOperationalSelect,
  buildSyncSelect,
  mapFinanceRow,
  mapFingerprintRow,
  mapOperationalRow,
  mapSyncRow,
  normalizeBrasiliaTimestamp,
} from '../../functions/src/erp/fupHubMapping.js'
import {
  HUB_FINANCE_FIELDS,
  HUB_FINANCIAL_SENTINELS,
  HUB_FINGERPRINT_FIELDS,
  HUB_OPERATIONAL_FIELDS,
  HUB_SYNC_FIELDS,
  HUB_SYNTHETIC_AS_OF,
  makeHubFinanceRaw,
  makeHubFingerprintRaw,
  makeHubOperationalRaw,
  makeHubSyncRaw,
} from '../fixtures/erp/fupHubSynthetic.js'

const canonicalKeys = DBCORP_COLUMNS.filter((column) => column.group === 'canonical').map((column) => column.key)
const financialHeaders = DBCORP_COLUMNS.filter((column) => column.group === 'financial')
const mappedKeys = Object.values(FUP_HUB_OPERATIONAL_COLUMNS).map((column) => column.key)

const FINANCE_ONLY_COLUMNS = FUP_HUB_FINANCE_COLUMNS.filter(
  (name) => !['item_ped_cp_id', 'pedido', 'carga_gateway_fim'].includes(name)
)

describe('FUP Hub - paridade com DBCORP_COLUMNS', () => {
  it('toda chave do mapa e canonica e nenhuma e financeira', () => {
    for (const key of mappedKeys) expect(canonicalKeys).toContain(key)
    const financialKeys = DBCORP_COLUMNS.filter((column) => column.group === 'financial').map((column) => column.key)
    expect(financialKeys.every((key) => key === null)).toBe(true)
    expect(financialHeaders.length).toBeGreaterThan(0)
  })

  it('cobre as 28 canonicas (todas menos status) e nunca produz status', () => {
    expect(canonicalKeys).toHaveLength(29)
    expect(mappedKeys).toHaveLength(28)
    expect(new Set(mappedKeys).size).toBe(28)
    expect(mappedKeys).not.toContain('status')
    expect([...canonicalKeys].filter((key) => key !== 'status').sort()).toEqual([...mappedKeys].sort())
    expect(Object.keys(mapOperationalRow(makeHubOperationalRaw()))).not.toContain('status')
  })

  it('as 3 views sao exatamente as do schema comex', () => {
    expect(FUP_HUB_VIEWS).toEqual({
      operational: 'comex.vw_fup',
      finance: 'comex.vw_fup_financeiro',
      sync: 'comex.vw_fup_sync',
    })
  })

  it('a fixture reproduz 55 + 19 + 11 colunas do Anexo (vw_fup sem payment_term)', () => {
    expect(HUB_OPERATIONAL_FIELDS).toHaveLength(55)
    expect(HUB_OPERATIONAL_FIELDS).not.toContain('payment_term')
    expect(HUB_FINANCE_FIELDS).toHaveLength(19)
    expect(HUB_SYNC_FIELDS).toHaveLength(11)
    expect(FUP_HUB_FINANCE_COLUMNS).toHaveLength(19)
    expect(FUP_HUB_SYNC_COLUMNS).toHaveLength(11)
    for (const name of FUP_HUB_OPERATIONAL_HUB_COLUMNS) expect(HUB_OPERATIONAL_FIELDS).toContain(name)
    for (const name of FUP_HUB_FINANCE_COLUMNS) expect(HUB_FINANCE_FIELDS).toContain(name)
    for (const name of FUP_HUB_SYNC_COLUMNS) expect(HUB_SYNC_FIELDS).toContain(name)
  })
})

describe('FUP Hub - nada financeiro no operacional', () => {
  it('as colunas financeiras nunca aparecem no looseRow', () => {
    const raw = makeHubOperationalRaw()
    const loose = mapOperationalRow(raw)
    const serialized = JSON.stringify(loose)
    for (const name of [...FINANCE_ONLY_COLUMNS, 'preco_fob', 'ptax']) {
      expect(Object.keys(loose)).not.toContain(name)
    }
    expect(Object.keys(loose).sort()).toEqual([...mappedKeys].sort())
    expect(serialized).not.toContain(HUB_FINANCIAL_SENTINELS.text)
    expect(serialized).not.toContain(HUB_FINANCIAL_SENTINELS.numeric)
  })

  it('payment_term injetado num raw operacional nao vaza (defesa, a view real nao o tem)', () => {
    const loose = mapOperationalRow(makeHubOperationalRaw({ payment_term: HUB_FINANCIAL_SENTINELS.text }))
    expect(Object.keys(loose)).not.toContain('payment_term')
    expect(Object.keys(loose).sort()).toEqual([...mappedKeys].sort())
    expect(JSON.stringify(loose)).not.toContain(HUB_FINANCIAL_SENTINELS.text)
  })

  it('colunas ped_* e demais nao canonicas ficam de fora', () => {
    const loose = mapOperationalRow(makeHubOperationalRaw())
    expect(Object.keys(loose).some((key) => key.startsWith('ped_'))).toBe(false)
    expect(loose).not.toHaveProperty('exportador_razao')
    expect(loose).not.toHaveProperty('etd_12')
  })

  it('o SELECT operacional nao contem coluna financeira, nem SELECT *, nem SET', () => {
    const sql = buildOperationalSelect()
    for (const name of FINANCE_ONLY_COLUMNS) {
      // `qtd` e `pedido` existem nas duas views e sao operacionais; as demais sao so' financeiras.
      if (['qtd', 'pedido'].includes(name)) continue
      expect(sql).not.toMatch(new RegExp(`\\b${name}\\b`))
    }
    expect(sql).toContain(`FROM ${FUP_HUB_VIEWS.operational}`)
    expect(sql).not.toMatch(/\*/)
    expect(sql).not.toMatch(/\bSET\b/i)
    expect(sql).not.toMatch(/\$\d/)
    for (const name of FUP_HUB_OPERATIONAL_HUB_COLUMNS) expect(sql).toMatch(new RegExp(`\\b${name}\\b`))
  })

  it('datas e ids saem com ::text e a versao texto de etd/eta nao e lida', () => {
    const sql = buildOperationalSelect()
    expect(sql).toContain('etd_data::text AS etd_data')
    expect(sql).toContain('eta_data::text AS eta_data')
    expect(sql).toContain('item_ped_cp_id::text AS item_ped_cp_id')
    expect(sql).toContain('qtd::text AS qtd')
    expect(sql).not.toMatch(/\betd\b/)
    expect(sql).not.toMatch(/\beta\b/)
  })

  it('ORDER BY e qualificado com a view (nao casa com o alias ::text e ordena pelo bigint)', () => {
    expect(buildOperationalSelect()).toMatch(/ ORDER BY comex.vw_fup.item_ped_cp_id$/)
    expect(buildFinanceSelect()).toMatch(/ ORDER BY comex.vw_fup_financeiro.item_ped_cp_id$/)
    expect(buildSyncSelect()).not.toMatch(/ORDER BY/)
  })

  it('SELECT financeiro e de sync sao explicitos e sem SET', () => {
    const finance = buildFinanceSelect()
    const sync = buildSyncSelect()
    for (const name of FUP_HUB_FINANCE_COLUMNS) expect(finance).toMatch(new RegExp(`\\b${name}\\b`))
    for (const name of FUP_HUB_SYNC_COLUMNS) expect(sync).toMatch(new RegExp(`\\b${name}\\b`))
    expect(finance).toContain(`FROM ${FUP_HUB_VIEWS.finance}`)
    expect(sync).toContain(`FROM ${FUP_HUB_VIEWS.sync}`)
    expect(`${finance} ${sync}`).not.toMatch(/\*|\bSET\b/i)
    // timestamptz e' convertido para Brasilia dentro do SELECT (expressao, nao `SET`).
    expect(sync).toContain("(ultima_rodada_em AT TIME ZONE 'America/Sao_Paulo')::text AS ultima_rodada_em")
    expect(sync).toContain('dados_carga_gateway_fim::text AS dados_carga_gateway_fim')
  })
})

describe('FUP Hub - conversao de tipos e texto', () => {
  it('NF multipla preserva " / "', () => {
    const loose = mapOperationalRow(makeHubOperationalRaw({ nf_num: '700001 / 700002 / 700003' }))
    expect(loose.nfNumbers).toBe('700001 / 700002 / 700003')
  })

  it('acentos preservados (nenhum U+FFFD)', () => {
    const loose = mapOperationalRow(makeHubOperationalRaw())
    expect(loose.commercialName).toBe('Ácido Cítrico Sintético')
    expect(loose.origin).toBe('São Paulo')
    expect(loose.destination).toBe('Itajaí')
    expect(JSON.stringify(loose)).not.toContain('�')
  })

  it('quantityKg vira number (string decimal do driver nao e lida como milhar)', () => {
    const loose = mapOperationalRow(makeHubOperationalRaw({ qtd: '1250.500' }))
    expect(loose.quantityKg).toBe(1250.5)
    expect(typeof loose.quantityKg).toBe('number')
    expect(mapOperationalRow(makeHubOperationalRaw({ qtd: '1.234' })).quantityKg).toBe(1.234)
    expect(mapOperationalRow(makeHubOperationalRaw({ qtd: 25000 })).quantityKg).toBe(25000)
    expect(mapOperationalRow(makeHubOperationalRaw({ qtd: null })).quantityKg).toBe('')
  })

  it('IPI e II chegam em percentual e saem em fracao', () => {
    const loose = mapOperationalRow(makeHubOperationalRaw({ ipi_item: '3.2500', ii: '14.3000' }))
    expect(loose.ipiRate).toBe(0.0325)
    expect(loose.iiRate).toBe(0.143)
    const edges = mapOperationalRow(makeHubOperationalRaw({ ipi_item: '0', ii: '20' }))
    expect(edges.ipiRate).toBe(0)
    expect(edges.iiRate).toBe(0.2)
    expect(mapOperationalRow(makeHubOperationalRaw({ ipi_item: 14.3 })).ipiRate).toBe(0.143)
    expect(mapOperationalRow(makeHubOperationalRaw({ ipi_item: null })).ipiRate).toBe('')
  })

  it('numero invalido aborta com codigo, sem virar NaN', () => {
    expect(() => mapOperationalRow(makeHubOperationalRaw({ qtd: 'abc' }))).toThrow(/numero_invalido/)
    expect(() => mapOperationalRow(makeHubOperationalRaw({ ii: 'x' }))).toThrow(/numero_invalido/)
  })

  it('datas ficam YYYY-MM-DD (etd_data/eta_data), sem passar por Date', () => {
    const loose = mapOperationalRow(makeHubOperationalRaw({ etd_data: '2098-12-04', eta_data: '2099-01-20' }))
    expect(loose.etd).toBe('2098-12-04')
    expect(loose.eta).toBe('2099-01-20')
    expect(loose.poDate).toBe('2098-11-03')
    expect(loose.etaFinal).toBe('2099-01-27')
    expect(loose.diDate).toBe('2099-01-22')
    expect(loose.nfDate).toBe('2099-01-25')
    // O texto cru `etd` (dd/mm/aaaa hh:mm:ss) nunca e usado.
    expect(loose.etd).not.toContain('/')
    expect(mapOperationalRow(makeHubOperationalRaw({ etd_data: null })).etd).toBe('')
  })

  it('um Date do driver e recusado em vez de gerar o dia errado (BRT)', () => {
    const asDate = new Date(Date.UTC(2098, 11, 4, 0, 0, 0))
    expect(() => mapOperationalRow(makeHubOperationalRaw({ etd_data: asDate }))).toThrow(/tipo_inesperado/)
    expect(() => mapOperationalRow(makeHubOperationalRaw({ qtd: asDate }))).toThrow(/tipo_inesperado/)
    expect(() => normalizeBrasiliaTimestamp(asDate)).toThrow(/tipo_inesperado/)
  })

  it('ids e pedido ficam como string de digitos; texto livre de prontidao nao e convertido', () => {
    const loose = mapOperationalRow(makeHubOperationalRaw({ item_ped_cp_id: '990777', pedido: '900777', prontidao: 'JUL 15TH' }))
    expect(loose.itemId).toBe('990777')
    expect(loose.pedido).toBe('900777')
    expect(loose.readinessText).toBe('JUL 15TH')
    expect(mapOperationalRow(makeHubOperationalRaw({ item_ped_cp_id: 990778 })).itemId).toBe('990778')
  })

  it('campos nulos viram texto vazio', () => {
    const loose = mapOperationalRow(makeHubOperationalRaw({ invoice: null, bl: undefined, tracking: '   ' }))
    expect(loose.invoice).toBe('')
    expect(loose.blAwb).toBe('')
    expect(loose.tracking).toBe('')
  })
})

describe('FUP Hub - timestamps sem fuso (Brasilia)', () => {
  it('normaliza sem Date: tira fracao de segundo e mantem o relogio de Brasilia', () => {
    expect(normalizeBrasiliaTimestamp('2099-01-15 08:57:03')).toBe('2099-01-15 08:57:03')
    expect(normalizeBrasiliaTimestamp('2099-01-15 08:57:03.123456')).toBe('2099-01-15 08:57:03')
    expect(normalizeBrasiliaTimestamp('2099-01-15T00:05:00')).toBe('2099-01-15 00:05:00')
    expect(normalizeBrasiliaTimestamp('2099-01-15 23:59')).toBe('2099-01-15 23:59:00')
    expect(normalizeBrasiliaTimestamp(null)).toBe('')
  })

  it('timestamp com fuso ou lixo e recusado (nao adivinha)', () => {
    expect(() => normalizeBrasiliaTimestamp('2099-01-15 08:57:03+00')).toThrow(/timestamp_invalido/)
    expect(() => normalizeBrasiliaTimestamp('ontem')).toThrow(/timestamp_invalido/)
  })

  it('meia-noite BRT nao volta um dia (sem fuso do processo)', () => {
    // O mapeador nunca consulta o fuso do processo; a data da meia-noite BRT nao pode voltar um dia.
    const raw = makeHubSyncRaw({ dados_carga_gateway_fim: '2099-03-01 00:10:00' })
    expect(mapSyncRow(raw).asOf).toBe('2099-03-01 00:10:00')
    expect(mapOperationalRow(makeHubOperationalRaw({ etd_data: '2099-03-01' })).etd).toBe('2099-03-01')
  })

  it('mapSyncRow expoe asOf, status e contagens', () => {
    const meta = mapSyncRow(makeHubSyncRaw())
    expect(meta).toEqual({
      lastRunAt: '2099-01-15 08:05:12',
      hubStatus: 'ok',
      hubReason: '',
      asOfStart: '2099-01-15 08:40:00',
      asOf: HUB_SYNTHETIC_AS_OF,
      hubSyncedAt: '2099-01-15 08:58:30',
      linesRead: 12,
      newCount: 1,
      changedCount: 2,
      inactivatedCount: 0,
      activeCount: 12,
    })
    const failed = mapSyncRow(makeHubSyncRaw({ ultima_rodada_status: 'erro', ultima_rodada_motivo: 'queda_20pct' }))
    expect(failed.hubStatus).toBe('erro')
    expect(failed.hubReason).toBe('queda_20pct')
  })
})

describe('FUP Hub - linha financeira', () => {
  it('mapeia as 19 colunas com numeric como number e datas como texto', () => {
    const finance = mapFinanceRow(makeHubFinanceRaw())
    expect(Object.keys(finance)).toEqual([...FUP_HUB_FINANCE_COLUMNS])
    expect(finance.item_ped_cp_id).toBe('990001')
    expect(finance.preco_fob).toBe(1.2345)
    expect(finance.adi_frete).toBe(0.98)
    expect(finance.total).toBe(1543.7452)
    expect(finance.ptax).toBe(5.1234)
    expect(finance.pagto_parcelas).toBe(2)
    expect(finance.vencimento_soma).toBe('2099-03-05')
    expect(finance.carga_gateway_fim).toBe(HUB_SYNTHETIC_AS_OF)
    expect(finance.payment_term).toBe('30/60 DDL')
  })

  it('payment_term vem so da view financeira (nulo vira vazio, sem segundo argumento)', () => {
    expect(mapFinanceRow(makeHubFinanceRaw({ payment_term: '30 DDL' })).payment_term).toBe('30 DDL')
    expect(mapFinanceRow(makeHubFinanceRaw({ payment_term: null })).payment_term).toBe('')
    expect(mapFinanceRow.length).toBe(1)
  })

  it('valores nulos viram vazio e coluna extra nao entra', () => {
    const finance = mapFinanceRow(makeHubFinanceRaw({ preco_cfr: null, adi_frete: null, extra_coluna: 'x' }))
    expect(finance.preco_cfr).toBe('')
    expect(finance.adi_frete).toBe('')
    expect(finance).not.toHaveProperty('extra_coluna')
  })
})

describe('FUP Hub - colunas divergentes', () => {
  it('passa quando todas as colunas esperadas estao presentes (strings ou campos do pg)', () => {
    expect(assertExpectedColumns(HUB_OPERATIONAL_FIELDS, FUP_HUB_OPERATIONAL_HUB_COLUMNS)).toBe(true)
    const pgFields = HUB_FINANCE_FIELDS.map((name) => ({ name, dataTypeID: 25 }))
    expect(assertExpectedColumns(pgFields, FUP_HUB_FINANCE_COLUMNS)).toBe(true)
  })

  it('coluna faltando lanca colunas_divergentes com os nomes faltantes', () => {
    const fields = HUB_OPERATIONAL_FIELDS.filter((name) => !['etd_data', 'qtd'].includes(name))
    let caught
    try {
      assertExpectedColumns(fields, FUP_HUB_OPERATIONAL_HUB_COLUMNS)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(Error)
    expect(caught.code).toBe('colunas_divergentes')
    expect(caught.missing.sort()).toEqual(['etd_data', 'qtd'])
    expect(caught.message).toContain('colunas_divergentes')
    expect(caught.message).toContain('etd_data')
  })

  it('lista de campos ausente ou vazia tambem diverge', () => {
    expect(() => assertExpectedColumns(undefined, FUP_HUB_SYNC_COLUMNS)).toThrow(/colunas_divergentes/)
    expect(() => assertExpectedColumns([], FUP_HUB_SYNC_COLUMNS)).toThrow(/colunas_divergentes/)
  })
})

describe('FUP Hub - impressao digital', () => {
  const sql = buildFingerprintSelect()

  it('o SELECT e de 1 linha, sem SET, sem parametro, sem SELECT * e sem ORDER BY solto', () => {
    expect(sql).not.toMatch(/\bSET\b/i)
    expect(sql).not.toMatch(/\$\d/)
    expect(sql).not.toMatch(/SELECT\s+\*/i)
    expect(sql).toContain(`FROM ${FUP_HUB_VIEWS.operational}`)
    expect(sql).toContain(`FROM ${FUP_HUB_VIEWS.finance}`)
    expect(sql).not.toContain(FUP_HUB_VIEWS.sync)
    expect(sql).toContain("string_agg(t::text, '|' ORDER BY t.item_ped_cp_id)")
    expect(sql).not.toMatch(/::text AS (?!op_count|fin_count)/)
    for (const name of FUP_HUB_FINGERPRINT_COLUMNS) expect(sql).toContain(` AS ${name}`)
  })

  it('contem as 28 colunas operacionais e as 19 financeiras, cruas, na ordem das listas', () => {
    const inner = [...sql.matchAll(/SELECT ([a-z0-9_, ]+) FROM (comex\.[a-z_]+)\)/g)]
    expect(inner).toHaveLength(4)
    const operational = FUP_HUB_OPERATIONAL_HUB_COLUMNS.join(', ')
    const finance = FUP_HUB_FINANCE_COLUMNS.join(', ')
    expect(inner.map((match) => [match[1], match[2]])).toEqual([
      [operational, FUP_HUB_VIEWS.operational],
      [operational, FUP_HUB_VIEWS.operational],
      [finance, FUP_HUB_VIEWS.finance],
      [finance, FUP_HUB_VIEWS.finance],
    ])
  })

  it('nao le nenhuma coluna fora das listas (colunas extras da view, ped_*, etd/eta textuais)', () => {
    const allowed = new Set([...FUP_HUB_OPERATIONAL_HUB_COLUMNS, ...FUP_HUB_FINANCE_COLUMNS])
    const inner = [...sql.matchAll(/SELECT ([a-z0-9_, ]+) FROM comex\.[a-z_]+\)/g)].map((match) => match[1])
    expect(inner).toHaveLength(4)
    for (const list of inner) {
      for (const name of list.split(', ')) expect(allowed.has(name)).toBe(true)
    }
    expect(sql).not.toMatch(/\bped_/)
    expect(sql).not.toMatch(/\betd\b/)
    expect(sql).not.toMatch(/\beta\b/)
    expect(sql).not.toMatch(/alterado_em|atualizado_em/)
  })

  it('a fixture tem exatamente as 4 colunas da impressao digital', () => {
    expect(HUB_FINGERPRINT_FIELDS).toEqual([...FUP_HUB_FINGERPRINT_COLUMNS])
    expect(assertExpectedColumns(HUB_FINGERPRINT_FIELDS, FUP_HUB_FINGERPRINT_COLUMNS)).toBe(true)
  })

  it('mapeia uma linha valida para op:<n>:<md5>|fin:<n>:<md5>', () => {
    expect(mapFingerprintRow(makeHubFingerprintRaw())).toBe(`op:12:${'0'.repeat(32)}|fin:12:${'1'.repeat(32)}`)
  })

  it('tabela vazia (md5 vazio) e contagem numerica sao aceitas', () => {
    expect(mapFingerprintRow(makeHubFingerprintRaw({ op_count: 0, op_hash: '' }))).toBe(`op:0:|fin:12:${'1'.repeat(32)}`)
  })

  it('contagem nao numerica, md5 invalido ou campo ausente viram vazio (desconhecida)', () => {
    expect(mapFingerprintRow(makeHubFingerprintRaw({ op_count: 'doze' }))).toBe('')
    expect(mapFingerprintRow(makeHubFingerprintRaw({ fin_count: '-1' }))).toBe('')
    expect(mapFingerprintRow(makeHubFingerprintRaw({ op_hash: 'xyz' }))).toBe('')
    expect(mapFingerprintRow(makeHubFingerprintRaw({ fin_hash: 'A'.repeat(32) }))).toBe('')
    expect(mapFingerprintRow(makeHubFingerprintRaw({ fin_hash: '1'.repeat(31) }))).toBe('')
    expect(mapFingerprintRow(makeHubFingerprintRaw({ op_hash: null }))).toBe('')
    expect(mapFingerprintRow({ op_count: '1' })).toBe('')
    expect(mapFingerprintRow(null)).toBe('')
  })
})
