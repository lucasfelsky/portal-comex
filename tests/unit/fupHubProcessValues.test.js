// Aviso "Atualizacoes": itens do ADMB Hub -> valores por processo (modulo puro). Dados 100% sinteticos
// (ids 990001+, navio "OMEGA STAR"): o repositorio e' publico.
//
// @vitest-environment node

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  buildFupHubProcessValues,
  cleanCell,
  foldText,
  isValidIsoDate,
  normalizeDocNumber,
  parseVessel,
  resolveFupHubProcessValues,
  squashVessel,
} from '../../functions/src/integrations/fupHubProcessValues.js'
import * as erpText from '../../src/features/erp/erpText.js'
import { mapOperationalRow } from '../../functions/src/erp/fupHubMapping.js'
import { makeHubOperationalRaw } from '../fixtures/erp/fupHubSynthetic.js'

const here = dirname(fileURLToPath(import.meta.url))

function item(overrides = {}) {
  return {
    active: true,
    etd: '2099-01-05',
    eta: '2099-02-10',
    vesselRaw: 'OMEGA STAR/V.123',
    diNumber: '',
    diDate: '',
    ...overrides,
  }
}

function build(links, items) {
  return buildFupHubProcessValues({ links: new Map(links), items: new Map(items) })
}

describe('fupHubProcessValues - consolidação por processo', () => {
  it('um item: devolve etd, eta, navio e viagem; sem DI não devolve DUIMP', () => {
    const values = build([['p-1', ['990001']]], [['990001', item()]])
    expect(values.get('p-1')).toEqual({
      etd: '2099-01-05',
      eta: '2099-02-10',
      vesselName: 'OMEGA STAR',
      voyage: 'V.123',
    })
  })

  it('usa as chaves reais do item gravado pelo sync (mapOperationalRow -> erpFupItems)', () => {
    const row = mapOperationalRow(makeHubOperationalRaw({ di_num: '99/123456-0', di_emissao: '2099-01-22' }))
    const values = build([['p-1', [row.itemId]]], [[row.itemId, { ...row, active: true }]])
    expect(values.get('p-1')).toEqual({
      etd: '2098-12-04',
      eta: '2099-01-20',
      vesselName: 'OMEGA STAR',
      voyage: 'V.123',
      duimpNumber: '99/123456-0',
      duimpRegisteredAt: '2099-01-22T00:00',
    })
  })

  it('itens do mesmo processo com o mesmo valor não conflitam (inclui formatos equivalentes de navio e DI)', () => {
    const values = build(
      [['p-1', ['990001', '990002']]],
      [
        ['990001', item({ vesselRaw: 'OMEGA STAR/V.123', diNumber: '99/123456-0', diDate: '2099-01-22' })],
        ['990002', item({ vesselRaw: 'Omega Star (V.123)', diNumber: '99 123456 0', diDate: '2099-01-22' })],
      ]
    )
    expect(values.get('p-1')).toMatchObject({ etd: '2099-01-05', vesselName: 'OMEGA STAR', duimpRegisteredAt: '2099-01-22T00:00' })
    expect(values.get('p-1').duimpNumber).toBe('99 123456 0')
  })

  it('conflito de ETA: omite só o ETA; o resto do processo segue', () => {
    const { values, conflicts } = resolveFupHubProcessValues({
      links: new Map([['p-1', ['990001', '990002']]]),
      items: new Map([
        ['990001', item({ eta: '2099-02-10' })],
        ['990002', item({ eta: '2099-02-12' })],
      ]),
    })
    expect(values.get('p-1')).toEqual({ etd: '2099-01-05', vesselName: 'OMEGA STAR', voyage: 'V.123' })
    expect(conflicts.get('p-1')).toEqual(['eta'])
  })

  it('conflito de navio: omite navio e viagem juntos', () => {
    const { values, conflicts } = resolveFupHubProcessValues({
      links: new Map([['p-1', ['990001', '990002']]]),
      items: new Map([
        ['990001', item({ vesselRaw: 'OMEGA STAR/V.123' })],
        ['990002', item({ vesselRaw: 'ALFA WAVE/V.9' })],
      ]),
    })
    expect(values.get('p-1')).toEqual({ etd: '2099-01-05', eta: '2099-02-10' })
    expect(conflicts.get('p-1')).toEqual(['vessel'])
  })

  it('conflito de número ou de data da DI: omite os dois campos da DUIMP', () => {
    const base = { diNumber: '99/123456-0', diDate: '2099-01-22' }
    const byNumber = resolveFupHubProcessValues({
      links: new Map([['p-1', ['990001', '990002']]]),
      items: new Map([
        ['990001', item(base)],
        ['990002', item({ ...base, diNumber: '99/654321-0' })],
      ]),
    })
    expect(byNumber.values.get('p-1')).not.toHaveProperty('duimpNumber')
    expect(byNumber.values.get('p-1')).not.toHaveProperty('duimpRegisteredAt')
    expect(byNumber.conflicts.get('p-1')).toEqual(['di'])

    const byDate = resolveFupHubProcessValues({
      links: new Map([['p-1', ['990001', '990002']]]),
      items: new Map([
        ['990001', item(base)],
        ['990002', item({ ...base, diDate: '2099-01-23' })],
      ]),
    })
    expect(byDate.values.get('p-1')).not.toHaveProperty('duimpNumber')
    expect(byDate.conflicts.get('p-1')).toEqual(['di'])
  })

  it('DI só com número ou só com data não vira DUIMP', () => {
    const onlyNumber = build([['p-1', ['990001']]], [['990001', item({ diNumber: '99/123456-0' })]])
    const onlyDate = build([['p-1', ['990001']]], [['990001', item({ diDate: '2099-01-22' })]])
    for (const values of [onlyNumber.get('p-1'), onlyDate.get('p-1')]) {
      expect(values).not.toHaveProperty('duimpNumber')
      expect(values).not.toHaveProperty('duimpRegisteredAt')
    }
  })

  it('valor vazio ou data inválida num item não conta como valor nem como conflito', () => {
    const values = build(
      [['p-1', ['990001', '990002']]],
      [
        ['990001', item({ eta: '' })],
        ['990002', item({ eta: '2099-02-31', etd: 'texto', vesselRaw: '' })],
      ]
    )
    expect(values.get('p-1')).toEqual({ etd: '2099-01-05', vesselName: 'OMEGA STAR', voyage: 'V.123' })
  })

  it('item inativo, item ausente e processo sem nenhum valor ficam de fora', () => {
    const values = build(
      [
        ['p-1', ['990001', '990009']],
        ['p-2', ['990002']],
        ['p-3', ['990003']],
        ['p-4', []],
      ],
      [
        ['990001', item({ active: false })],
        ['990002', item({ etd: '', eta: '', vesselRaw: '' })],
        ['990003', item({ eta: '2099-03-01' })],
      ]
    )
    expect([...values.keys()]).toEqual(['p-3'])
  })

  it('é determinístico: a ordem dos itens não muda o resultado', () => {
    const a = item({ vesselRaw: 'OMEGA STAR/V.123' })
    const b = item({ vesselRaw: 'omega star (v.123)' })
    const first = build([['p-1', ['1', '2']]], [['1', a], ['2', b]])
    const second = build([['p-1', ['2', '1']]], [['1', a], ['2', b]])
    expect(first.get('p-1')).toEqual(second.get('p-1'))
  })

  it('entradas inválidas devolvem mapa vazio', () => {
    expect(buildFupHubProcessValues().size).toBe(0)
    expect(buildFupHubProcessValues({ links: {}, items: [] }).size).toBe(0)
  })

  it('não usa toISOString nem importa de src/', () => {
    const text = readFileSync(join(here, '../../functions/src/integrations/fupHubProcessValues.js'), 'utf8')
    expect(text).not.toMatch(/toISOString/)
    expect(text).not.toMatch(/^import\s/m)
  })
})

describe('fupHubProcessValues - paridade das funções de texto com src/features/erp/erpText.js', () => {
  const texts = [
    '',
    '  ',
    null,
    undefined,
    'OMEGA STAR/V.123',
    'Omega Star (V123)',
    'OMEGA STAR V123',
    'OMEGA STAR / V.123',
    'AMOSTRA',
    'courier',
    'Navio Sem Viagem',
    'ÁGUA  Ñandú X',
    '99/123456-0',
    'MV Sigma 12 (VOY. 45)',
  ]

  it('cleanCell, foldText e normalizeDocNumber', () => {
    for (const text of texts) {
      expect(cleanCell(text)).toBe(erpText.cleanCell(text))
      expect(foldText(text)).toBe(erpText.foldText(text))
      expect(normalizeDocNumber(text)).toBe(erpText.normalizeDocNumber(text))
    }
  })

  it('parseVessel e squashVessel', () => {
    for (const text of texts) {
      expect(parseVessel(text)).toEqual(erpText.parseVessel(text))
      expect(squashVessel(text, 'V.7')).toBe(erpText.squashVessel(text, 'V.7'))
      expect(squashVessel(text)).toBe(erpText.squashVessel(text))
    }
  })

  it('isValidIsoDate aceita só dia que existe no calendário', () => {
    expect(isValidIsoDate('2096-02-29')).toBe(true)
    expect(isValidIsoDate('2099-02-29')).toBe(false)
    expect(isValidIsoDate('2099-04-31')).toBe(false)
    expect(isValidIsoDate('2099-13-01')).toBe(false)
    expect(isValidIsoDate('2099-1-01')).toBe(false)
    expect(isValidIsoDate(null)).toBe(false)
    for (const date of ['2099-01-05', '2099-02-31', 'x', '2099-12-31']) {
      expect(isValidIsoDate(date)).toBe(erpText.parseErpDate(date).date === date)
    }
  })
})
