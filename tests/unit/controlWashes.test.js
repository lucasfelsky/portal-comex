// Modelo puro das lavagens (C5.1): ids, validação, leitura da aba LAVAÇÃO, KPIs e busca. Dados 100% sintéticos
// (contêiner ALFU9000001, processos "TESTE FCL 001-26" e "ALFA SEA 901-26", valores redondos).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CONTROL_WASH_AUTHORING_FIELDS,
  CONTROL_WASH_FIELDS,
  CONTROL_WASH_ORIGINS,
  CONTROL_WASH_REQUIRED_FIELDS,
  CONTROL_WASH_STATUSES,
  CONTROL_WASH_STATUS_KEYS,
  buildAutoWashId,
  buildHistoricWashId,
  displayWashNote,
  filterWashes,
  isValidWashId,
  mapSheetWashStatus,
  matchWashProcess,
  parseWashAmount,
  parseWashSheet,
  validateWash,
  washKpis,
  washStatusLabel,
} from '../../src/features/controle/controlWashes.js'

const base = (overrides = {}) => ({
  schemaVersion: 1,
  origin: 'manual',
  processRef: 'TESTE FCL 001-26',
  unit: 'ALFU9000001',
  status: 'devolucao-pendente',
  ...overrides,
})

// Serial do Excel -> { y, m, d } (mesma conversão do SSF, sem depender da biblioteca): 1900-based, com o bug de 1900.
const dateFromSerial = (serial) => {
  const date = new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000)
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() }
}
const serialOf = (year, month, day) => Math.round((Date.UTC(year, month - 1, day) - Date.UTC(1899, 11, 30)) / 86400000)

describe('constantes', () => {
  it('8 status na ordem do mock-up, com rótulo e tom', () => {
    expect(CONTROL_WASH_STATUS_KEYS).toEqual(['devolucao-pendente', 'isencao-solicitada', 'termo-enviado', 'nf-recebida', 'enviado-pagamento', 'pago', 'isento', 'sem-lavacao'])
    expect(CONTROL_WASH_STATUSES[0]).toEqual({ key: 'devolucao-pendente', label: 'Devolução pendente', tone: 'danger' })
    expect(washStatusLabel('termo-enviado')).toBe('Termo e comprovante enviados')
    expect(washStatusLabel('sem-lavacao')).toBe('Devolvida sem lavação')
    expect(washStatusLabel('desconhecido')).toBe('desconhecido')
    expect(CONTROL_WASH_ORIGINS).toEqual(['auto', 'planilha', 'manual'])
  })

  it('19 campos e 11 obrigatórios; os de autoria ficam por conta do repositório', () => {
    expect(CONTROL_WASH_FIELDS).toHaveLength(19)
    expect(CONTROL_WASH_REQUIRED_FIELDS).toHaveLength(11)
    for (const key of CONTROL_WASH_AUTHORING_FIELDS) expect(CONTROL_WASH_FIELDS).toContain(key)
  })
})

describe('ids', () => {
  it('automático: processId__containerId; vazio e acima dos tetos viram null', () => {
    expect(buildAutoWashId('proc-1', 'ALFU9000001')).toBe('proc-1__ALFU9000001')
    expect(buildAutoWashId(' proc-1 ', ' ALFU9000001 ')).toBe('proc-1__ALFU9000001')
    expect(buildAutoWashId('', 'ALFU9000001')).toBeNull()
    expect(buildAutoWashId('proc-1', '')).toBeNull()
    expect(buildAutoWashId(null, undefined)).toBeNull()
    expect(buildAutoWashId('p'.repeat(128), 'c'.repeat(64))).toHaveLength(194)
    expect(buildAutoWashId('p'.repeat(129), 'c')).toBeNull()
    expect(buildAutoWashId('p', 'c'.repeat(65))).toBeNull()
  })

  it('histórico: slug da unidade + aaaammdd (ou sd), sem acento, e sufixo -2, -3 em colisão', () => {
    expect(buildHistoricWashId('ALFU9000001', '2026-01-05')).toBe('hist-alfu9000001-20260105')
    expect(buildHistoricWashId('Contêiner Ômega 12/B', '')).toBe('hist-conteiner-omega-12-b-sd')
    expect(buildHistoricWashId('', '2026-01-05')).toBe('hist-sem-unidade-20260105')
    expect(buildHistoricWashId('ALFU9000001', '31/12/2026')).toBe('hist-alfu9000001-sd')
    const used = new Set(['hist-alfu9000001-20260105'])
    expect(buildHistoricWashId('ALFU9000001', '2026-01-05', used)).toBe('hist-alfu9000001-20260105-2')
    used.add('hist-alfu9000001-20260105-2')
    expect(buildHistoricWashId('ALFU9000001', '2026-01-05', used)).toBe('hist-alfu9000001-20260105-3')
  })

  it('histórico: unidade longa respeita o teto de 80 do padrão das rules, mesmo com sufixo', () => {
    const pattern = /^hist-[a-z0-9-]{1,80}$/
    const used = new Set()
    for (let index = 0; index < 12; index += 1) {
      const id = buildHistoricWashId('x'.repeat(200), '2026-01-05', used)
      expect(pattern.test(id), id).toBe(true)
      used.add(id)
    }
    expect(used.size).toBe(12)
  })

  it('isValidWashId: id coerente com a origem', () => {
    expect(isValidWashId('proc-1__ALFU9000001', { origin: 'auto', processId: 'proc-1', containerId: 'ALFU9000001' })).toBe(true)
    expect(isValidWashId('proc-1__OUTRO', { origin: 'auto', processId: 'proc-1', containerId: 'ALFU9000001' })).toBe(false)
    expect(isValidWashId('hist-alfu9000001-sd', { origin: 'planilha' })).toBe(true)
    expect(isValidWashId('hist-ALFU', { origin: 'planilha' })).toBe(false)
    expect(isValidWashId('man-ABCDEFGHIJ0123456789', { origin: 'manual' })).toBe(true)
    expect(isValidWashId('man-ABCDEFGHIJ012345678', { origin: 'manual' })).toBe(false)
    expect(isValidWashId('man-ABCDEFGHIJ0123456789', { origin: 'planilha' })).toBe(false)
    expect(isValidWashId('', { origin: 'manual' })).toBe(false)
    expect(isValidWashId('x', {})).toBe(false)
  })
})

describe('validateWash', () => {
  it('lavagem mínima e completa passam', () => {
    expect(validateWash(base())).toEqual({ valid: true, errors: [] })
    expect(
      validateWash(
        base({ origin: 'auto', processId: 'proc-1', containerId: 'ALFU9000001', returnedAt: '2026-01-05', paidAt: '2026-02-10', amountBrl: 1500, status: 'pago', notes: 'Pago.', returnRemoved: false })
      ).valid
    ).toBe(true)
  })

  it('status fora da lista, origem desconhecida e schemaVersion errada', () => {
    expect(validateWash(base({ status: 'pendente' })).errors).toContain('Status inválido.')
    expect(validateWash(base({ origin: 'importada' })).errors).toContain('Origem inválida.')
    expect(validateWash(base({ schemaVersion: 2 })).errors).toContain('schemaVersion deve ser 1.')
  })

  it('valor negativo, acima de 1.000.000 e fora de número', () => {
    for (const amountBrl of [-1, 1000000.01, '1500', Number.NaN, Infinity]) expect(validateWash(base({ amountBrl })).valid, String(amountBrl)).toBe(false)
    for (const amountBrl of [0, 1500.5, 1000000]) expect(validateWash(base({ amountBrl })).valid, String(amountBrl)).toBe(true)
  })

  it('datas inválidas (formato, dia inexistente, fora de 2000-2099)', () => {
    for (const returnedAt of ['05/01/2026', '2026-02-30', '1999-12-31', '2100-01-01', 20260105, '']) {
      expect(validateWash(base({ returnedAt })).valid, String(returnedAt)).toBe(false)
    }
    expect(validateWash(base({ paidAt: '2026-13-01' })).errors).toContain('Data de pagamento deve ser AAAA-MM-DD.')
    expect(validateWash(base({ returnedAt: '2026-13-01' })).errors).toContain('Data de devolução deve ser AAAA-MM-DD.')
    expect(validateWash(base({ returnedAt: '2024-02-29' })).valid).toBe(true)
  })

  it('observação com 501 caracteres é recusada e com 500 passa', () => {
    expect(validateWash(base({ notes: 'x'.repeat(501) })).valid).toBe(false)
    expect(validateWash(base({ notes: 'x'.repeat(500) })).valid).toBe(true)
  })

  it('unidade vazia ou com 21, referência com 121, processId com 129 e containerId com 65 são recusados', () => {
    expect(validateWash(base({ unit: '' })).valid).toBe(false)
    expect(validateWash(base({ unit: '   ' })).valid).toBe(false)
    expect(validateWash(base({ unit: 'x'.repeat(21) })).valid).toBe(false)
    expect(validateWash(base({ unit: 'x'.repeat(20) })).valid).toBe(true)
    expect(validateWash(base({ processRef: 'x'.repeat(121) })).valid).toBe(false)
    expect(validateWash(base({ processRef: 'x'.repeat(120) })).valid).toBe(true)
    expect(validateWash(base({ processRef: '' })).valid).toBe(true)
    expect(validateWash(base({ processId: 'x'.repeat(129) })).valid).toBe(false)
    expect(validateWash(base({ containerId: 'x'.repeat(65) })).valid).toBe(false)
  })

  it('origem automática exige processId e containerId que formem um id válido', () => {
    expect(validateWash(base({ origin: 'auto' })).valid).toBe(false)
    expect(validateWash(base({ origin: 'auto', processId: 'proc-1' })).valid).toBe(false)
    expect(validateWash(base({ origin: 'auto', processId: 'p'.repeat(128), containerId: 'c'.repeat(64) })).valid).toBe(true)
  })

  it('campo desconhecido, campo obrigatório ausente, returnRemoved não booleano e entrada que não é objeto', () => {
    expect(validateWash(base({ extra: 1 })).errors).toContain('Campo desconhecido: extra.')
    const missing = base()
    delete missing.status
    expect(validateWash(missing).errors).toContain('Campo obrigatório ausente: status.')
    expect(validateWash(base({ returnRemoved: 'sim' })).valid).toBe(false)
    expect(validateWash(null).valid).toBe(false)
    expect(validateWash([]).valid).toBe(false)
  })

  it('os campos de autoria não são exigidos da tela (o repositório os preenche)', () => {
    expect(validateWash(base()).valid).toBe(true)
  })
})

describe('mapSheetWashStatus', () => {
  it('os textos da planilha viram a chave do mock-up', () => {
    const cases = [
      ['TERMO E COMPROVANTE ENVIADOS', 'termo-enviado'],
      ['TERMO ENVIADO', 'termo-enviado'],
      ['ISENTO', 'isento'],
      ['ISENÇÃO SOLICITADA', 'isencao-solicitada'],
      ['ISENCAO SOLICITADA', 'isencao-solicitada'],
      ['NF RECEBIDA', 'nf-recebida'],
      ['ENVIADO PARA PAGAMENTO', 'enviado-pagamento'],
      ['PAGO', 'pago'],
      ['DEVOLUÇÃO PENDENTE', 'devolucao-pendente'],
      ['UNIDADE DEVOLVIDA SEM LAVAÇÃO', 'sem-lavacao'],
    ]
    for (const [text, key] of cases) expect(mapSheetWashStatus(text), text).toBe(key)
    for (const key of cases.map((entry) => entry[1])) expect(CONTROL_WASH_STATUS_KEYS).toContain(key)
  })

  it('ignora caixa, acento e espaços; texto desconhecido ou vazio cai em "termo-enviado"', () => {
    expect(mapSheetWashStatus('  pago  ')).toBe('pago')
    expect(mapSheetWashStatus('Isento')).toBe('isento')
    expect(mapSheetWashStatus('devolucao pendente')).toBe('devolucao-pendente')
    expect(mapSheetWashStatus('algo novo')).toBe('termo-enviado')
    expect(mapSheetWashStatus('')).toBe('termo-enviado')
    expect(mapSheetWashStatus(null)).toBe('termo-enviado')
  })
})

describe('parseWashSheet', () => {
  const header = ['DATA DE DEV.', 'UNIDADE', 'PROCESSO', 'VALOR', 'DATA DE PAG.', 'STATUS', 'OBSERVAÇÃO']
  const sheet = (...rows) => [['LAVAÇÃO DE CONTÊINERES'], header, ...rows]

  it('lê as colunas pelo cabeçalho (nas 5 primeiras linhas), em qualquer ordem', () => {
    const matrix = [['título'], [], ['STATUS', 'UNIDADE', 'VALOR'], ['PAGO', 'ALFU9000001', 1500]]
    const { washes, stats } = parseWashSheet(matrix, { dateFromSerial })
    expect(stats.rows).toBe(1)
    expect(washes[0]).toMatchObject({ unit: 'ALFU9000001', status: 'pago', amountBrl: 1500, origin: 'planilha', processRef: '' })
  })

  it('sem cabeçalho (UNIDADE e STATUS) nas 5 primeiras linhas é erro', () => {
    expect(() => parseWashSheet([['A', 'B'], ['1', '2']], {})).toThrow(/cabeçalho/)
    expect(() => parseWashSheet([[], [], [], [], [], header], {})).toThrow(/cabeçalho/)
    expect(() => parseWashSheet(null, {})).toThrow(/cabeçalho/)
  })

  it('linha completa vira lavagem `planilha` com data ISO, valor, pagamento, status e observação', () => {
    const { washes, warnings, stats } = parseWashSheet(
      sheet(['05/01/2026', 'ALFU9000001', 'TESTE FCL 001-26', 1500, '10/02/2026', 'PAGO', 'Obs sintética']),
      { dateFromSerial }
    )
    expect(warnings).toEqual([])
    expect(washes).toEqual([
      {
        id: 'hist-alfu9000001-20260105',
        schemaVersion: 1,
        origin: 'planilha',
        processRef: 'TESTE FCL 001-26',
        unit: 'ALFU9000001',
        status: 'pago',
        returnedAt: '2026-01-05',
        paidAt: '2026-02-10',
        amountBrl: 1500,
        notes: 'Obs sintética',
      },
    ])
    expect(stats).toEqual({ rows: 1, parsed: 1, withoutUnit: 0, withoutReturnDate: 0, withPayment: 1, byStatus: { pago: 1 } })
  })

  it('sem data de devolução: id com "sd", sem returnedAt, e entra na contagem', () => {
    const { washes, stats } = parseWashSheet(sheet(['', 'ALFU9000001', 'TESTE FCL 001-26', '', '', 'DEVOLUÇÃO PENDENTE', '']), { dateFromSerial })
    expect(washes[0].id).toBe('hist-alfu9000001-sd')
    expect('returnedAt' in washes[0]).toBe(false)
    expect('amountBrl' in washes[0]).toBe(false)
    expect('notes' in washes[0]).toBe(false)
    expect(stats.withoutReturnDate).toBe(1)
  })

  it('valor em texto vira aviso e fica vazio; negativo e acima do teto também', () => {
    const { washes, warnings } = parseWashSheet(
      sheet(
        ['05/01/2026', 'ALFU9000001', '', 'a combinar', '', 'PAGO', ''],
        ['06/01/2026', 'ALFU9000002', '', -10, '', 'PAGO', ''],
        ['07/01/2026', 'ALFU9000003', '', 2000000, '', 'PAGO', '']
      ),
      { dateFromSerial }
    )
    expect(warnings).toEqual([
      { code: 'valor_em_texto', rowNumber: 3 },
      { code: 'valor_fora_do_limite', rowNumber: 4 },
      { code: 'valor_fora_do_limite', rowNumber: 5 },
    ])
    for (const wash of washes) expect('amountBrl' in wash).toBe(false)
  })

  it('data serial converte sem deslocar o dia (01/01 e 31/12) e a data inválida vira aviso', () => {
    const { washes, warnings } = parseWashSheet(
      sheet(
        [serialOf(2026, 1, 1), 'ALFU9000001', '', '', serialOf(2026, 12, 31), 'PAGO', ''],
        ['31/02/2026', 'ALFU9000002', '', '', 'amanhã', 'PAGO', '']
      ),
      { dateFromSerial }
    )
    expect(washes[0]).toMatchObject({ returnedAt: '2026-01-01', paidAt: '2026-12-31' })
    expect('returnedAt' in washes[1]).toBe(false)
    expect('paidAt' in washes[1]).toBe(false)
    expect(warnings).toEqual([
      { code: 'data_devolucao_invalida', rowNumber: 4 },
      { code: 'data_pagamento_invalida', rowNumber: 4 },
    ])
  })

  it('aceita data ISO; serial sem dateFromSerial é aviso (não inventa data)', () => {
    const iso = parseWashSheet(sheet(['2026-03-04', 'ALFU9000001', '', '', '', 'PAGO', '']), { dateFromSerial })
    expect(iso.washes[0].returnedAt).toBe('2026-03-04')
    const noFn = parseWashSheet(sheet([46000, 'ALFU9000001', '', '', '', 'PAGO', '']), {})
    expect('returnedAt' in noFn.washes[0]).toBe(false)
    expect(noFn.warnings).toEqual([{ code: 'data_devolucao_invalida', rowNumber: 3 }])
  })

  it('linha sem unidade é descartada e contada; linha vazia é ignorada', () => {
    const { washes, stats } = parseWashSheet(
      sheet(['05/01/2026', '', 'TESTE FCL 001-26', 1500, '', 'PAGO', ''], [], ['', '', '', '', '', '', ''], ['06/01/2026', 'ALFU9000002', '', '', '', 'ISENTO', '']),
      { dateFromSerial }
    )
    expect(washes.map((wash) => wash.unit)).toEqual(['ALFU9000002'])
    expect(stats).toMatchObject({ rows: 2, parsed: 1, withoutUnit: 1 })
  })

  it('status desconhecido vira "termo-enviado" com aviso; contagem por status', () => {
    const { washes, warnings, stats } = parseWashSheet(
      sheet(['05/01/2026', 'ALFU9000001', '', '', '', 'ALGO NOVO', ''], ['06/01/2026', 'ALFU9000002', '', '', '', 'ISENTO', ''], ['07/01/2026', 'ALFU9000003', '', '', '', 'ISENTO', '']),
      { dateFromSerial }
    )
    expect(washes[0].status).toBe('termo-enviado')
    expect(warnings).toEqual([{ code: 'status_desconhecido', rowNumber: 3 }])
    expect(stats.byStatus).toEqual({ 'termo-enviado': 1, isento: 2 })
  })

  it('mesma unidade e mesma data na planilha: ids distintos (-2) e todos válidos', () => {
    const { washes } = parseWashSheet(
      sheet(['05/01/2026', 'ALFU9000001', '', '', '', 'PAGO', ''], ['05/01/2026', 'ALFU9000001', '', '', '', 'PAGO', '']),
      { dateFromSerial }
    )
    expect(washes.map((wash) => wash.id)).toEqual(['hist-alfu9000001-20260105', 'hist-alfu9000001-20260105-2'])
    for (const { id, ...data } of washes) {
      expect(validateWash(data).valid).toBe(true)
      expect(isValidWashId(id, data)).toBe(true)
    }
  })

  it('unidade e observação acima dos tetos são cortadas para caber nas rules', () => {
    const { washes } = parseWashSheet(sheet(['', 'U'.repeat(30), 'R'.repeat(200), '', '', 'PAGO', 'N'.repeat(900)]), { dateFromSerial })
    expect(washes[0].unit).toHaveLength(20)
    expect(washes[0].processRef).toHaveLength(120)
    expect(washes[0].notes).toHaveLength(500)
  })

  it('não altera a matriz recebida', () => {
    const matrix = sheet(['05/01/2026', 'ALFU9000001', 'TESTE FCL 001-26', 1500, '', 'PAGO', ''])
    const copy = structuredClone(matrix)
    parseWashSheet(matrix, { dateFromSerial })
    expect(matrix).toEqual(copy)
  })
})

describe('washKpis e filterWashes', () => {
  const washes = [
    { unit: 'ALFU9000001', processRef: 'TESTE FCL 001-26', status: 'pago', amountBrl: 1500, paidAt: '2026-02-10', returnedAt: '2026-01-05' },
    { unit: 'ALFU9000002', processRef: 'ALFA SEA 901-26', status: 'isento', returnedAt: '2025-12-20', notes: 'Isenção concedida' },
    { unit: 'ALFU9000003', processRef: '', status: 'devolucao-pendente', amountBrl: 500 },
  ]

  it('contêineres, valor total, isentos, pagamento registrado e sem data de devolução', () => {
    expect(washKpis(washes)).toEqual({ containers: 3, sinceYear: 2025, currentYear: null, inCurrentYear: 0, totalBrl: 2000, exempt: 1, withPayment: 1, withoutReturnDate: 1 })
    expect(washKpis([])).toEqual({ containers: 0, sinceYear: null, currentYear: null, inCurrentYear: 0, totalBrl: 0, exempt: 0, withPayment: 0, withoutReturnDate: 0 })
    expect(washKpis(undefined).containers).toBe(0)
  })

  it('"desde AAAA, N em AAAA atual" usa o ano do todayKey recebido (sem ler o relógio)', () => {
    expect(washKpis(washes, '2026-11-28')).toMatchObject({ sinceYear: 2025, currentYear: 2026, inCurrentYear: 1 })
    expect(washKpis(washes, '2025-01-01')).toMatchObject({ currentYear: 2025, inCurrentYear: 1 })
    expect(washKpis(washes, '2030-01-01')).toMatchObject({ currentYear: 2030, inCurrentYear: 0 })
    expect(washKpis(washes, 'ontem')).toMatchObject({ currentYear: null, inCurrentYear: 0 })
  })

  it('busca sem acento e sem caixa em unidade, processo e observação; "all" não filtra o status', () => {
    expect(filterWashes(washes, { query: 'alfu9000002' }).map((wash) => wash.unit)).toEqual(['ALFU9000002'])
    expect(filterWashes(washes, { query: 'alfa sea' }).map((wash) => wash.unit)).toEqual(['ALFU9000002'])
    expect(filterWashes(washes, { query: 'ISENCAO' }).map((wash) => wash.unit)).toEqual(['ALFU9000002'])
    expect(filterWashes(washes, { query: 'isenção' })).toHaveLength(1)
    expect(filterWashes(washes, { query: '', status: 'all' })).toHaveLength(3)
    expect(filterWashes(washes)).toHaveLength(3)
    expect(filterWashes(washes, { status: 'pago' }).map((wash) => wash.unit)).toEqual(['ALFU9000001'])
    expect(filterWashes(washes, { query: 'alfu', status: 'isento' })).toHaveLength(1)
    expect(filterWashes(washes, { query: 'nada disso' })).toEqual([])
    expect(filterWashes(undefined, {})).toEqual([])
  })
})

describe('parseWashAmount (valor digitado)', () => {
  it('vazio vale "sem valor"', () => {
    expect(parseWashAmount('')).toEqual({ valid: true, value: null })
    expect(parseWashAmount('   ')).toEqual({ valid: true, value: null })
    expect(parseWashAmount(null)).toEqual({ valid: true, value: null })
  })

  it('vírgula decimal, milhar com ponto e prefixo R$', () => {
    expect(parseWashAmount('1.500,50')).toEqual({ valid: true, value: 1500.5 })
    expect(parseWashAmount('R$ 1.500,5')).toEqual({ valid: true, value: 1500.5 })
    expect(parseWashAmount('1500,5')).toEqual({ valid: true, value: 1500.5 })
    expect(parseWashAmount('0,01')).toEqual({ valid: true, value: 0.01 })
    expect(parseWashAmount('1.234.567')).toEqual({ valid: false, value: null })
    expect(parseWashAmount('999.999')).toEqual({ valid: true, value: 999999 })
  })

  it('ponto isolado: milhar quando são 3 dígitos ("1.234" = 1234), decimal nos demais', () => {
    expect(parseWashAmount('1.234')).toEqual({ valid: true, value: 1234 })
    expect(parseWashAmount('1500.5')).toEqual({ valid: true, value: 1500.5 })
    expect(parseWashAmount('1500')).toEqual({ valid: true, value: 1500 })
    expect(parseWashAmount('12.5')).toEqual({ valid: true, value: 12.5 })
  })

  it('texto, negativo, duas vírgulas, milhar torto e acima do teto são inválidos', () => {
    for (const bad of ['abc', '-5', '1,2,3', '1.2.3', '1,5.0', '1.5,0', '12a', '1.000.000,01', '2000000', ',5', '5,']) {
      expect(parseWashAmount(bad), bad).toEqual({ valid: false, value: null })
    }
    expect(parseWashAmount('1.000.000')).toEqual({ valid: true, value: 1000000 })
    expect(parseWashAmount('1000000,00')).toEqual({ valid: true, value: 1000000 })
  })
})

describe('matchWashProcess', () => {
  const processes = [
    { id: 'p-1', name: 'TESTE FCL 001-26' },
    { id: 'p-2', name: 'Alfa Sea 901-26' },
    { id: 'p-3', name: 'ALFA SEA 901-26' },
    { id: 'p-4', name: 'Ômega 5' },
  ]

  it('casa pelo nome sem acento e sem caixa quando o candidato é único', () => {
    expect(matchWashProcess('teste fcl 001-26', processes)?.id).toBe('p-1')
    expect(matchWashProcess('  OMEGA 5 ', processes)?.id).toBe('p-4')
  })

  it('dois candidatos, nenhum, vazio e entrada que não é lista dão null', () => {
    expect(matchWashProcess('ALFA SEA 901-26', processes)).toBeNull()
    expect(matchWashProcess('NAO EXISTE', processes)).toBeNull()
    expect(matchWashProcess('', processes)).toBeNull()
    expect(matchWashProcess('x', null)).toBeNull()
  })

  it('processo com id acima do teto de 128 não é vinculado', () => {
    expect(matchWashProcess('GRANDE', [{ id: 'p'.repeat(129), name: 'GRANDE' }])).toBeNull()
    expect(matchWashProcess('GRANDE', [{ id: 'p'.repeat(128), name: 'GRANDE' }])?.id).toHaveLength(128)
  })
})

describe('displayWashNote', () => {
  it('texto todo em maiúsculas (planilha) vira "Primeira maiúscula"; o resto fica como foi digitado', () => {
    expect(displayWashNote('ISENTO PELO TERMINAL')).toBe('Isento pelo terminal')
    expect(displayWashNote('Pago em dia')).toBe('Pago em dia')
    expect(displayWashNote('NF 123 ok')).toBe('NF 123 ok')
    expect(displayWashNote('')).toBe('')
    expect(displayWashNote(null)).toBe('')
    expect(displayWashNote('123')).toBe('123')
  })
})

describe('pureza do módulo', () => {
  const source = readFileSync(resolve(process.cwd(), 'src/features/controle/controlWashes.js'), 'utf8')
  const code = source.replace(/\/\/[^\n]*/g, '')

  it('sem React, Firebase, xlsx, repositório nem relógio', () => {
    expect(code).not.toMatch(/from 'react|from 'firebase|from 'xlsx|services\/|Date\.now|new Date\(\)|toISOString/)
  })

  it('só importa módulos puros do Controle e de processos', () => {
    const imports = [...code.matchAll(/from '([^']+)'/g)].map((match) => match[1])
    expect(imports).toEqual(['../processes/processStatus', './controlTariffs'])
  })
})
