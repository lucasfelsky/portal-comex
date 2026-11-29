// Importação das vigências iniciais de tarifas a partir de um arquivo JSON LOCAL (C1). Módulo puro.
// Os valores comerciais das tarifas não ficam no repositório (público): o admin escolhe o arquivo na tela
// Parâmetros do Controle. Formato: lista de `{ table, validFrom: 'YYYY-MM-DD', values: {...}, note?: '' }`,
// com as chaves exatas de `values` de cada tabela (ver CONTROL_TARIFF_TABLES) e números em pontos
// percentuais (percentuais) ou reais (R$).
import {
  CONTROL_TARIFF_TABLES,
  buildTariffId,
  getControlTariffTable,
  isValidDateKey,
  validateTariffValues,
} from './controlTariffs'

export const CONTROL_TARIFF_IMPORT_MAX_BYTES = 200 * 1024
export const CONTROL_TARIFF_IMPORT_MAX_ENTRIES = 50
const MAX_NOTE_LENGTH = 200

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function label(entry, index) {
  const table = typeof entry?.table === 'string' ? entry.table : '?'
  const validFrom = typeof entry?.validFrom === 'string' ? entry.validFrom : '?'
  return `Item ${index + 1} (${table}, ${validFrom})`
}

// -> { valid, errors: string[], entries: [{ table, validFrom, values, note }], summary: [{ table, title, count }] }
// `entries` só vem preenchido quando `valid` é true.
export function parseTariffSeedFile(text) {
  const errors = []
  const summary = CONTROL_TARIFF_TABLES.map((entry) => ({ table: entry.table, title: entry.title, count: 0 }))
  const fail = (message) => ({ valid: false, errors: [message, ...errors], entries: [], summary })

  if (typeof text !== 'string' || text.trim() === '') return fail('O arquivo está vazio.')

  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return fail('O arquivo não é um JSON válido.')
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    return fail('O arquivo deve conter uma lista de vigências, com pelo menos uma.')
  }
  if (parsed.length > CONTROL_TARIFF_IMPORT_MAX_ENTRIES) {
    return fail(`O arquivo tem vigências demais (máximo de ${CONTROL_TARIFF_IMPORT_MAX_ENTRIES}).`)
  }

  const entries = []
  const seen = new Set()

  parsed.forEach((raw, index) => {
    const name = label(raw, index)

    if (!isPlainObject(raw)) {
      errors.push(`${name}: item inválido.`)
      return
    }
    if (!getControlTariffTable(raw.table)) {
      errors.push(`${name}: tabela desconhecida.`)
      return
    }
    if (!isValidDateKey(raw.validFrom)) {
      errors.push(`${name}: data de vigência inválida (use AAAA-MM-DD).`)
      return
    }

    const id = buildTariffId(raw.table, raw.validFrom)
    if (seen.has(id)) {
      errors.push(`${name}: vigência repetida para esta tabela e data.`)
      return
    }
    seen.add(id)

    if (!isPlainObject(raw.values)) {
      errors.push(`${name}: "values" deve ser um objeto.`)
      return
    }

    const fields = getControlTariffTable(raw.table).fields
    let itemOk = true
    for (const field of fields) {
      if (!(field.key in raw.values)) {
        errors.push(`${name}: falta a chave "${field.key}".`)
        itemOk = false
      } else if (typeof raw.values[field.key] !== 'number') {
        errors.push(`${name}: "${field.key}" deve ser um número.`)
        itemOk = false
      }
    }
    const known = new Set(fields.map((field) => field.key))
    for (const key of Object.keys(raw.values)) {
      if (!known.has(key)) {
        errors.push(`${name}: chave desconhecida "${key}".`)
        itemOk = false
      }
    }
    if (!itemOk) return

    const checked = validateTariffValues(raw.table, raw.values)
    if (!checked.valid) {
      for (const key of Object.keys(checked.errors)) errors.push(`${name}: "${key}" fora da faixa permitida.`)
      return
    }

    if (raw.note != null && (typeof raw.note !== 'string' || raw.note.length > MAX_NOTE_LENGTH)) {
      errors.push(`${name}: "note" deve ser texto de até ${MAX_NOTE_LENGTH} caracteres.`)
      return
    }

    entries.push({
      table: raw.table,
      validFrom: raw.validFrom,
      values: checked.values,
      note: typeof raw.note === 'string' ? raw.note.trim() : '',
    })
    summary.find((item) => item.table === raw.table).count += 1
  })

  if (errors.length === 0) {
    for (const item of summary) {
      if (item.count === 0) errors.push(`Faltam vigências da tabela "${item.title}".`)
    }
  }

  if (errors.length > 0) return { valid: false, errors, entries: [], summary }
  return { valid: true, errors: [], entries, summary }
}
