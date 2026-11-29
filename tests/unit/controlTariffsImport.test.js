// Importador de vigencias a partir de arquivo JSON local (C1): validacao de formato e previa.
// Valores sinteticos (repo publico).
import { describe, expect, it } from 'vitest'
import {
  CONTROL_TARIFF_IMPORT_MAX_ENTRIES,
  parseTariffSeedFile,
} from '../../src/features/controle/controlTariffsImport.js'
import { syntheticSeedEntries, syntheticValues } from './controlTariffsSynthetic.js'

const asFile = (entries) => JSON.stringify(entries)

describe('parseTariffSeedFile: arquivo valido', () => {
  it('aceita 9 vigencias e devolve a previa por tabela', () => {
    const result = parseTariffSeedFile(asFile(syntheticSeedEntries()))
    expect(result.valid).toBe(true)
    expect(result.errors).toEqual([])
    expect(result.entries).toHaveLength(9)
    expect(Object.fromEntries(result.summary.map((item) => [item.table, item.count]))).toEqual({
      cambio: 1,
      tributos: 1,
      itapoa: 2,
      itapoaDg: 2,
      nvtBarraDoRio: 1,
      nvtPoly: 1,
      despachante: 1,
    })
    expect(result.summary[0]).toMatchObject({ table: 'cambio', title: 'Câmbio' })
  })

  it('note e opcional e e aparada', () => {
    const entries = syntheticSeedEntries()
    delete entries[0].note
    entries[1].note = '  vigente  '
    const result = parseTariffSeedFile(asFile(entries))
    expect(result.valid).toBe(true)
    expect(result.entries[0].note).toBe('')
    expect(result.entries[1].note).toBe('vigente')
  })
})

describe('parseTariffSeedFile: arquivo invalido (nada e aceito)', () => {
  const invalid = (text) => {
    const result = parseTariffSeedFile(text)
    expect(result.valid).toBe(false)
    expect(result.entries).toEqual([])
    expect(result.errors.length).toBeGreaterThan(0)
    return result
  }

  it('vazio, JSON quebrado, nao-lista e lista vazia', () => {
    expect(invalid('').errors[0]).toMatch(/vazio/)
    expect(invalid('   ').errors[0]).toMatch(/vazio/)
    expect(invalid('{nao e json').errors[0]).toMatch(/JSON válido/)
    expect(invalid('{"table":"cambio"}').errors[0]).toMatch(/lista/)
    expect(invalid('[]').errors[0]).toMatch(/lista/)
  })

  it('chave faltando em values', () => {
    const entries = syntheticSeedEntries()
    const target = entries.find((entry) => entry.table === 'despachante')
    delete target.values.siscomexMinBrl
    const result = invalid(asFile(entries))
    expect(result.errors.join(' ')).toMatch(/falta a chave "siscomexMinBrl"/)
    expect(result.errors.join(' ')).toMatch(/despachante, 2020-01-01/)
  })

  it('chave desconhecida em values e tabela desconhecida', () => {
    const entries = syntheticSeedEntries()
    entries[1].values.sobra = 1
    expect(invalid(asFile(entries)).errors.join(' ')).toMatch(/chave desconhecida "sobra"/)

    const other = syntheticSeedEntries()
    other[0].table = 'xpto'
    expect(invalid(asFile(other)).errors.join(' ')).toMatch(/tabela desconhecida/)
  })

  it('numero invalido: texto, negativo, fora da faixa e nao finito', () => {
    const asText = syntheticSeedEntries()
    asText[1].values.pisPct = '1,5'
    expect(invalid(asFile(asText)).errors.join(' ')).toMatch(/"pisPct" deve ser um número/)

    const negative = syntheticSeedEntries()
    negative[1].values.pisPct = -1
    expect(invalid(asFile(negative)).errors.join(' ')).toMatch(/"pisPct" fora da faixa/)

    const tooBig = syntheticSeedEntries()
    tooBig[0].values.ptaxMarginPct = 150
    expect(invalid(asFile(tooBig)).errors.join(' ')).toMatch(/"ptaxMarginPct" fora da faixa/)

    const nullValue = syntheticSeedEntries()
    nullValue[1].values.cofinsPct = null
    expect(invalid(asFile(nullValue)).errors.join(' ')).toMatch(/"cofinsPct" deve ser um número/)

    // JSON nao tem NaN/Infinity: viram null ao serializar.
    const nan = syntheticSeedEntries()
    nan[1].values.pisPct = Number.NaN
    expect(invalid(asFile(nan)).errors.join(' ')).toMatch(/"pisPct" deve ser um número/)
  })

  it('data invalida: formato, calendario e ausente', () => {
    for (const validFrom of ['01/07/2026', '2026-02-30', '2026-7-1', '', undefined, 20260701]) {
      const entries = syntheticSeedEntries()
      entries[0].validFrom = validFrom
      expect(invalid(asFile(entries)).errors.join(' ')).toMatch(/data de vigência inválida/)
    }
  })

  it('vigencia repetida para a mesma tabela e data', () => {
    const entries = syntheticSeedEntries()
    entries.push({ ...entries[0] })
    expect(invalid(asFile(entries)).errors.join(' ')).toMatch(/repetida/)
  })

  it('faltam tabelas: o arquivo precisa ter ao menos 1 vigencia de cada uma das 7', () => {
    const entries = syntheticSeedEntries().filter((entry) => entry.table !== 'nvtPoly')
    const result = invalid(asFile(entries))
    expect(result.errors).toContain('Faltam vigências da tabela "NVT · Poly (LCL)".')
    expect(result.summary.find((item) => item.table === 'nvtPoly').count).toBe(0)
  })

  it('values que nao e objeto, item que nao e objeto e note invalida', () => {
    const notObject = syntheticSeedEntries()
    notObject[0].values = [1]
    expect(invalid(asFile(notObject)).errors.join(' ')).toMatch(/"values" deve ser um objeto/)

    const badItem = syntheticSeedEntries()
    badItem[0] = 'texto'
    expect(invalid(asFile(badItem)).errors.join(' ')).toMatch(/item inválido/)

    const badNote = syntheticSeedEntries()
    badNote[0].note = 'x'.repeat(201)
    expect(invalid(asFile(badNote)).errors.join(' ')).toMatch(/"note"/)
  })

  it('lista grande demais', () => {
    const many = Array.from({ length: CONTROL_TARIFF_IMPORT_MAX_ENTRIES + 1 }, () => ({
      table: 'cambio',
      validFrom: '2020-01-01',
      values: syntheticValues('cambio'),
    }))
    expect(invalid(asFile(many)).errors[0]).toMatch(/vigências demais/)
  })
})
