// Paridade entre o modelo do CLIENTE (src/features/controle) e as listas literais de `firestore.rules`.
// Se alguem mudar um lado sem o outro, este teste quebra. Padrao: cargoReportRecipientsParity.test.js.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  CONTROL_FIELDS,
  CONTROL_INSURANCE_MODES,
  CONTROL_KINDS,
  CONTROL_REQUIRED_FIELDS,
  CONTROL_SOURCES,
  CONTROL_STATUSES,
} from '../../src/features/controle/controlModel.js'
import {
  CONTROL_TARIFF_SCHEMA_VERSION,
  CONTROL_TARIFF_TABLES,
  CONTROL_TARIFF_TABLE_IDS,
} from '../../src/features/controle/controlTariffs.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const rules = readFileSync(join(HERE, '..', '..', 'firestore.rules'), 'utf-8')

function readFunction(name) {
  const match = rules.match(new RegExp(`function\\s+${name}\\s*\\([^)]*\\)\\s*\\{([\\s\\S]*?)\\n\\s{4}\\}`))
  expect(match, `function ${name} nao encontrada em firestore.rules`).not.toBeNull()
  return match[1]
}

// Texto sem comentarios de linha (alguns comentarios das rules citam nomes de campos).
const code = (body) => body.replace(/\/\/[^\n]*/g, '')
const quoted = (text) => [...text.matchAll(/'([^']+)'/g)].map((m) => m[1])
const keysOf = (body, method) => {
  const match = code(body).match(new RegExp(`keys\\(\\)\\.${method}\\(\\[([^\\]]*)\\]\\)`))
  expect(match, `${method} nao encontrado`).not.toBeNull()
  return quoted(match[1]).sort()
}

describe('paridade controls: modelo do cliente x isValidControl', () => {
  const body = readFunction('isValidControl')

  it('CONTROL_FIELDS = hasOnly das rules; CONTROL_REQUIRED_FIELDS = hasAll', () => {
    expect(keysOf(body, 'hasOnly')).toEqual([...CONTROL_FIELDS].sort())
    expect(keysOf(body, 'hasAll')).toEqual([...CONTROL_REQUIRED_FIELDS].sort())
  })

  it('CONTROL_KINDS, status ativos, origem e modos de seguro iguais aos das rules', () => {
    const kinds = code(body).match(/kind\s+in\s+\[([^\]]*)\]/)
    expect(quoted(kinds[1]).sort()).toEqual([...CONTROL_KINDS].sort())

    const source = code(body).match(/request\.resource\.data\.source\s+in\s+\[([^\]]*)\]/)
    expect(quoted(source[1]).sort()).toEqual([...CONTROL_SOURCES].sort())

    const active = code(body).match(/status\s+in\s+\[([^\]]*)\]/)
    expect(quoted(active[1]).sort()).toEqual(CONTROL_STATUSES.filter((status) => status !== 'historico' && status !== 'previsao').sort())
    expect(code(body)).toMatch(/status\s*==\s*'historico'/)
    // Previsão (sem processo): status próprio, só CONSOLIDADO, id `prev-<slug>`.
    expect(code(body)).toMatch(/status\s*==\s*'previsao'/)
    expect(code(body)).toMatch(/kind\s*==\s*'CONSOLIDADO'/)
    expect(code(body)).toMatch(/\^prev-\[a-z0-9-\]\{1,120\}\$/)

    const mode = code(body).match(/insurance\.mode\s+in\s+\[([^\]]*)\]/)
    expect(quoted(mode[1]).sort()).toEqual([...CONTROL_INSURANCE_MODES].sort())
  })
})

describe('paridade controlTariffs: tabelas do cliente x isValidControlTariff(Values)', () => {
  const tariffBody = readFunction('isValidControlTariff')
  const valuesBody = code(readFunction('isValidControlTariffValues'))

  it('schemaVersion e os 7 ids de tabela iguais', () => {
    expect(code(tariffBody)).toMatch(new RegExp(`schemaVersion\\s*==\\s*${CONTROL_TARIFF_SCHEMA_VERSION}\\b`))
    const tables = code(tariffBody).match(/data\.table\s+in\s+\[([^\]]*)\]/)
    expect(quoted(tables[1]).sort()).toEqual([...CONTROL_TARIFF_TABLE_IDS].sort())
  })

  it('as chaves de values de cada tabela sao exatamente as das rules (hasOnly e hasAll)', () => {
    // Cada ramo do `||` comeca em "(request.resource.data.table ..." e vai ate o proximo.
    const branches = valuesBody.split(/\|\|\s*\(/).map((part, index) => (index === 0 ? part.replace(/^\s*return\s*\(/, '') : part))
    expect(branches).toHaveLength(5)

    const rulesByTable = new Map()
    for (const branch of branches) {
      const tablesInBranch = quoted(branch.match(/data\.table\s*(?:==|in)\s*(\[[^\]]*\]|'[^']+')/)[1])
      const only = quoted(branch.match(/hasOnly\(\[([^\]]*)\]\)/)[1]).sort()
      const all = quoted(branch.match(/hasAll\(\[([^\]]*)\]\)/)[1]).sort()
      expect(only, tablesInBranch.join(',')).toEqual(all)
      for (const table of tablesInBranch) rulesByTable.set(table, only)
    }

    expect([...rulesByTable.keys()].sort()).toEqual([...CONTROL_TARIFF_TABLE_IDS].sort())
    for (const { table, fields } of CONTROL_TARIFF_TABLES) {
      expect(rulesByTable.get(table), table).toEqual(fields.map((field) => field.key).sort())
    }
  })
})
