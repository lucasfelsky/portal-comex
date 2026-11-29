// Paridade entre o modelo do CLIENTE (src/features/controle/fup) e as listas literais de `firestore.rules` para a
// coleção de preços do FUP (C4.1). Se alguém mudar um lado sem o outro, este teste quebra. Padrão: controlRulesParity.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  CONTROL_FUP_DOC_FIELDS,
  CONTROL_FUP_ID_PATTERN,
  CONTROL_FUP_IMPORT_ID_PATTERN,
  CONTROL_FUP_MAX_ACTOR_NAME,
  CONTROL_FUP_MAX_FILE_NAME,
  CONTROL_FUP_MAX_LINES,
  CONTROL_FUP_SCHEMA_VERSION,
  buildFupDocId,
  buildFupPriceDocs,
} from '../../src/features/controle/fup/fupPrices.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const rules = readFileSync(join(HERE, '..', '..', 'firestore.rules'), 'utf-8').replace(/\r\n/g, '\n')

function readFunction(name) {
  const match = rules.match(new RegExp(`function\\s+${name}\\s*\\([^)]*\\)\\s*\\{([\\s\\S]*?)\\n\\s{4}\\}`))
  expect(match, `function ${name} nao encontrada em firestore.rules`).not.toBeNull()
  // Sem comentários de linha (os da função citam nomes de campos).
  return match[1].replace(/\/\/[^\n]*/g, '')
}

const quoted = (text) => [...text.matchAll(/'([^']+)'/g)].map((match) => match[1])
const keysOf = (body, method) => {
  const match = body.match(new RegExp(`keys\\(\\)\\.${method}\\(\\[([^\\]]*)\\]\\)`))
  expect(match, `${method} nao encontrado`).not.toBeNull()
  return quoted(match[1]).sort()
}

describe('paridade controlFupPrices: cliente x isValidControlFupPrice', () => {
  const body = readFunction('isValidControlFupPrice')

  it('CONTROL_FUP_DOC_FIELDS = hasOnly = hasAll (9 chaves)', () => {
    expect(CONTROL_FUP_DOC_FIELDS).toHaveLength(9)
    expect(keysOf(body, 'hasOnly')).toEqual([...CONTROL_FUP_DOC_FIELDS].sort())
    expect(keysOf(body, 'hasAll')).toEqual([...CONTROL_FUP_DOC_FIELDS].sort())
  })

  it('schemaVersion e tetos iguais aos das rules', () => {
    expect(body).toMatch(new RegExp(`schemaVersion\\s*==\\s*${CONTROL_FUP_SCHEMA_VERSION}\\b`))
    expect(body).toMatch(new RegExp(`lines\\.size\\(\\)\\s*<=\\s*${CONTROL_FUP_MAX_LINES}\\b`))
    expect(body).toMatch(/lines\.size\(\)\s*>=\s*1\b/)
    // `< máximo + 1` (e não `<= máximo`): o teste de paridade do ERP conta as ocorrências de `fileName.size() <= 255`.
    expect(body).toMatch(new RegExp(`fileName\\.size\\(\\)\\s*<\\s*${CONTROL_FUP_MAX_FILE_NAME + 1}\\b`))
    expect(body).toMatch(new RegExp(`importedByName\\.size\\(\\)\\s*<\\s*${CONTROL_FUP_MAX_ACTOR_NAME + 1}\\b`))
  })

  it('padrão de id e de importId iguais aos das rules', () => {
    const idPattern = body.match(/docId\.matches\('([^']+)'\)/)
    expect(idPattern).not.toBeNull()
    expect(idPattern[1]).toBe(CONTROL_FUP_ID_PATTERN.source)
    expect(body).toMatch(/docId\s*==\s*'ped-'\s*\+\s*request\.resource\.data\.pedido/)

    const importPattern = body.match(/importId\.matches\('([^']+)'\)/)
    expect(importPattern).not.toBeNull()
    expect(importPattern[1]).toBe(CONTROL_FUP_IMPORT_ID_PATTERN.source)
  })

  it('os ids que o cliente monta passam no padrão das rules e o limite de 12 dígitos bate', () => {
    const rulesPattern = new RegExp(body.match(/docId\.matches\('([^']+)'\)/)[1])
    for (const pedido of ['1', '9036', '123456789012']) expect(rulesPattern.test(buildFupDocId(pedido))).toBe(true)
    expect(buildFupDocId('1234567890123')).toBeNull()
    const { docs } = buildFupPriceDocs([{ pedido: '9036', po: 'ALFA SEA 901-26' }], { importId: 'ABCDEFGHIJ0123456789', fileName: 'f.xlsx' })
    expect(rulesPattern.test(docs[0].id)).toBe(true)
  })

  it('o documento montado pelo cliente só usa chaves permitidas pelas rules', () => {
    const { docs } = buildFupPriceDocs([{ pedido: '9036', po: 'ALFA SEA 901-26' }], { importId: 'ABCDEFGHIJ0123456789', fileName: 'f.xlsx' })
    for (const key of Object.keys(docs[0].data)) expect(CONTROL_FUP_DOC_FIELDS).toContain(key)
  })
})
