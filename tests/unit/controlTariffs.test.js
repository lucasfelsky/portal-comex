// Modulo puro das tarifas do Controle (C1): esquema das tabelas, vigencia, parse/format pt-BR e margem do PTAX.
// Valores sinteticos (repo publico): nenhum valor comercial real de tarifa.
import { describe, expect, it } from 'vitest'
import {
  CONTROL_TARIFF_TABLES,
  CONTROL_TARIFF_TABLE_IDS,
  buildTariffId,
  describeValidFrom,
  formatPtBr,
  formatTariffField,
  formatTariffSummary,
  getControlTariffFields,
  isValidDateKey,
  parsePtBrNumber,
  pickActiveTariff,
  pickPreviousTariff,
  ptaxWithMargin,
  toDateKey,
  validateTariffValues,
} from '../../src/features/controle/controlTariffs.js'
import { syntheticValues } from './controlTariffsSynthetic.js'

describe('esquema das tabelas', () => {
  it('declara as 7 tabelas, na ordem da tela', () => {
    expect(CONTROL_TARIFF_TABLE_IDS).toEqual([
      'cambio',
      'tributos',
      'itapoa',
      'itapoaDg',
      'nvtBarraDoRio',
      'nvtPoly',
      'despachante',
    ])
  })

  it('cada tabela tem as chaves esperadas (a paridade com as rules fica em controlRulesParity)', () => {
    const keys = (table) => getControlTariffFields(table).map((field) => field.key)
    expect(keys('cambio')).toEqual(['ptaxMarginPct'])
    expect(keys('tributos')).toHaveLength(6)
    expect(keys('itapoa')).toHaveLength(4)
    expect(keys('itapoaDg')).toEqual(keys('itapoa'))
    expect(keys('despachante')).toEqual(['brokerFeeBrl', 'siscomexMinBrl'])
  })

  it('as tabelas NVT mostram os 12 parametros, incluindo o fator IMO', () => {
    for (const table of ['nvtBarraDoRio', 'nvtPoly']) {
      expect(getControlTariffFields(table)).toHaveLength(12)
      expect(getControlTariffFields(table).map((field) => field.key)).toContain('imoFactor')
    }
  })

  it('o modulo nao guarda valores de tarifa (so o esquema)', () => {
    for (const entry of CONTROL_TARIFF_TABLES) {
      for (const field of entry.fields) {
        expect(Object.keys(field).sort()).toEqual(['key', 'label', 'unit'])
      }
    }
  })

  it('usa os rotulos literais do mock-up (versao 6)', () => {
    const labels = (table) => getControlTariffFields(table).map((f) => f.label)
    expect(labels('tributos')).toContain('Seguro internacional, estimativa (% do valor)')
    expect(labels('nvtBarraDoRio')).toEqual(
      expect.arrayContaining([
        'Fator da carga IMO (×)',
        'Devolução e lavagem de vazio (R$)',
        'Picking por pallet (R$)',
        'Seguro de armazenagem, mínimo (R$)',
      ])
    )
    expect(labels('cambio')).toEqual(['Margem sobre o PTAX (%)'])
  })
})

describe('buildTariffId', () => {
  it('une tabela e data de vigencia', () => {
    expect(buildTariffId('itapoa', '2026-03-01')).toBe('itapoa_2026-03-01')
  })
})

describe('datas', () => {
  it('isValidDateKey valida formato e calendario', () => {
    expect(isValidDateKey('2026-07-01')).toBe(true)
    expect(isValidDateKey('2026-02-30')).toBe(false)
    expect(isValidDateKey('2026-7-1')).toBe(false)
    expect(isValidDateKey('')).toBe(false)
    expect(isValidDateKey(null)).toBe(false)
  })

  it('toDateKey monta a chave local sem toISOString (meia-noite local nao vira o dia anterior)', () => {
    expect(toDateKey(new Date(2026, 6, 1, 0, 30))).toBe('2026-07-01')
    expect(toDateKey(new Date(2026, 11, 31, 23, 59))).toBe('2026-12-31')
  })

  it('describeValidFrom: mes no ano corrente, mes e ano em outro ano e data completa fora do dia 1', () => {
    expect(describeValidFrom('2026-07-01', '2026-11-27')).toBe('julho')
    expect(describeValidFrom('2025-07-01', '2026-11-27')).toBe('julho de 2025')
    expect(describeValidFrom('2026-07-15', '2026-11-27')).toBe('15/07/2026')
    expect(describeValidFrom('lixo', '2026-11-27')).toBe('')
  })
})

describe('parsePtBrNumber', () => {
  it.each([
    ['1.234,50', 1234.5],
    ['1234,5', 1234.5],
    ['2,10%', 2.1],
    ['R$ 20,00', 20],
    ['0,125', 0.125],
    ['0.5', 0.5],
    ['1.234', 1234],
    ['2,50', 2.5],
    ['  12,50 ', 12.5],
    [7, 7],
  ])('%s -> %s', (input, expected) => {
    expect(parsePtBrNumber(input)).toBe(expected)
  })

  it.each([[''], ['   '], ['abc'], ['1,2,3'], ['-5'], ['1.2.3'], [null], [undefined], [NaN], [-1]])(
    '%s -> null',
    (input) => {
      expect(parsePtBrNumber(input)).toBeNull()
    }
  )
})

describe('formatPtBr / formatTariffField / formatTariffSummary', () => {
  it('formata no padrao pt-BR com 2 a 4 casas', () => {
    expect(formatPtBr(1234)).toBe('1.234,00')
    expect(formatPtBr(12.5)).toBe('12,50')
    expect(formatPtBr(1.234)).toBe('1,234')
    expect(formatPtBr(0.5)).toBe('0,50')
    expect(formatPtBr('x')).toBe('')
    // Campo sem valor: texto vazio, nunca zero.
    expect(formatPtBr(undefined)).toBe('')
    expect(formatTariffField('pct', undefined)).toBe('')
  })

  it('percentual leva "%" e R$ e fator nao (como o mock-up)', () => {
    expect(formatTariffField('pct', 1.5)).toBe('1,50%')
    expect(formatTariffField('pct', 1.234)).toBe('1,234%')
    expect(formatTariffField('brl', 1234)).toBe('1.234,00')
    expect(formatTariffField('factor', 2)).toBe('2,00')
  })

  it('resumo da versao anterior: sem zeros desnecessarios, centavos com 2 casas', () => {
    expect(formatTariffSummary('pct', 0.5)).toBe('0,5%')
    expect(formatTariffSummary('pct', 1.234)).toBe('1,234%')
    expect(formatTariffSummary('brl', 1234)).toBe('R$ 1.234')
    expect(formatTariffSummary('brl', 1234.4)).toBe('R$ 1.234,40')
    expect(formatTariffSummary('brl', 12.5)).toBe('R$ 12,50')
  })
})

describe('validateTariffValues', () => {
  it('aceita valores sinteticos de todas as tabelas', () => {
    for (const table of CONTROL_TARIFF_TABLE_IDS) {
      const result = validateTariffValues(table, syntheticValues(table))
      expect(result.valid, table).toBe(true)
      expect(result.values).toEqual(syntheticValues(table))
    }
  })

  it('converte o texto digitado em numero', () => {
    const result = validateTariffValues('itapoa', {
      storagePctCif: '1,50%',
      minimumBrl: '1.001,50',
      containerPickupBrl: '102,00',
      weighingBrl: '103,00',
    })
    expect(result.valid).toBe(true)
    expect(result.values).toEqual({ storagePctCif: 1.5, minimumBrl: 1001.5, containerPickupBrl: 102, weighingBrl: 103 })
  })

  it('rejeita campo ausente, invalido, fora de faixa e desconhecido', () => {
    const missing = validateTariffValues('despachante', { brokerFeeBrl: 10 })
    expect(missing.valid).toBe(false)
    expect(missing.errors.siscomexMinBrl).toBeTruthy()

    expect(validateTariffValues('cambio', { ptaxMarginPct: 'abc' }).valid).toBe(false)
    expect(validateTariffValues('cambio', { ptaxMarginPct: '150' }).valid).toBe(false)
    expect(validateTariffValues('nvtPoly', { ...syntheticValues('nvtPoly'), imoFactor: 0.5 }).valid).toBe(false)

    const extra = validateTariffValues('cambio', { ptaxMarginPct: 5, sobra: 1 })
    expect(extra.valid).toBe(false)
    expect(extra.errors.sobra).toBeTruthy()

    expect(validateTariffValues('inexistente', {}).valid).toBe(false)
  })
})

describe('pickActiveTariff / pickPreviousTariff', () => {
  const tariffs = [
    { table: 'itapoa', validFrom: '2020-01-01', values: { a: 1 } },
    { table: 'itapoa', validFrom: '2026-07-01', values: { a: 2 } },
    { table: 'itapoa', validFrom: '2027-01-01', values: { a: 3 } },
    { table: 'tributos', validFrom: '2020-01-01', values: { b: 1 } },
  ]

  it('escolhe o maior validFrom <= data de referencia, da mesma tabela', () => {
    expect(pickActiveTariff(tariffs, 'itapoa', '2026-06-30').values.a).toBe(1)
    expect(pickActiveTariff(tariffs, 'itapoa', '2026-07-01').values.a).toBe(2)
    expect(pickActiveTariff(tariffs, 'itapoa', '2026-11-27').values.a).toBe(2)
    expect(pickActiveTariff(tariffs, 'itapoa', '2027-01-01').values.a).toBe(3)
    expect(pickActiveTariff(tariffs, 'tributos', '2026-11-27').values.b).toBe(1)
  })

  it('devolve null sem vigencia anterior a data, tabela desconhecida ou data invalida', () => {
    expect(pickActiveTariff(tariffs, 'itapoa', '2019-12-31')).toBeNull()
    expect(pickActiveTariff(tariffs, 'nvtPoly', '2026-11-27')).toBeNull()
    expect(pickActiveTariff(tariffs, 'itapoa', 'hoje')).toBeNull()
    expect(pickActiveTariff(null, 'itapoa', '2026-11-27')).toBeNull()
  })

  it('pickPreviousTariff devolve a vigencia imediatamente anterior a ativa', () => {
    expect(pickPreviousTariff(tariffs, 'itapoa', '2026-11-27').values.a).toBe(1)
    expect(pickPreviousTariff(tariffs, 'itapoa', '2027-02-01').values.a).toBe(2)
    expect(pickPreviousTariff(tariffs, 'itapoa', '2026-06-30')).toBeNull()
    expect(pickPreviousTariff(tariffs, 'tributos', '2026-11-27')).toBeNull()
  })
})

describe('ptaxWithMargin', () => {
  it('aplica a margem e arredonda em 4 casas (5,1234 com 10% = 5,6357)', () => {
    expect(ptaxWithMargin(5.1234, 10)).toBe(5.6357)
    expect(ptaxWithMargin(5, 0)).toBe(5)
    expect(ptaxWithMargin(5, 20)).toBe(6)
  })

  it('devolve null com PTAX ou margem invalidos', () => {
    expect(ptaxWithMargin(null, 10)).toBeNull()
    expect(ptaxWithMargin(0, 10)).toBeNull()
    expect(ptaxWithMargin(5.8, null)).toBeNull()
    expect(ptaxWithMargin(5.8, 'x')).toBeNull()
  })
})
