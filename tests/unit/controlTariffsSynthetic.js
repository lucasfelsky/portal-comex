// Valores SINTETICOS de tarifa para testes (repo publico: nenhum valor comercial real aqui).
// Nao e um arquivo de teste (nao casa com *.test.*).
import { CONTROL_TARIFF_TABLES, getControlTariffFields } from '../../src/features/controle/controlTariffs.js'

// values sinteticos obvios: percentual 1,5 / R$ 100 + posicao / fator 2.
export function syntheticValues(table) {
  const values = {}
  getControlTariffFields(table).forEach((field, index) => {
    values[field.key] = field.unit === 'pct' ? 1.5 : field.unit === 'factor' ? 2 : 100 + index
  })
  return values
}

// "Versao anterior" sintetica: percentual 0,5 / R$ 10 + posicao / fator 1,5.
export function syntheticPreviousValues(table) {
  const values = {}
  getControlTariffFields(table).forEach((field, index) => {
    values[field.key] = field.unit === 'pct' ? 0.5 : field.unit === 'factor' ? 1.5 : 10 + index
  })
  return values
}

// Lista de entradas no formato do arquivo de importacao: 1 vigencia por tabela e 2 para Itapoa/Itapoa DG.
export function syntheticSeedEntries() {
  const list = []
  for (const { table } of CONTROL_TARIFF_TABLES) {
    if (table === 'itapoa' || table === 'itapoaDg') {
      list.push({ table, validFrom: '2020-01-01', values: syntheticPreviousValues(table), note: '' })
      list.push({ table, validFrom: '2026-07-01', values: syntheticValues(table), note: '' })
    } else {
      list.push({ table, validFrom: '2020-01-01', values: syntheticValues(table), note: '' })
    }
  }
  return list
}
