// Paridade entre o modelo do CLIENTE (src/features/controle/controlWashes.js) e as listas literais de `firestore.rules`
// para a coleção de lavagens (C5.1). Se alguém mudar um lado sem o outro, este teste quebra. Padrão: controlFupRulesParity.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  CONTROL_WASH_FIELDS,
  CONTROL_WASH_HISTORIC_ID_PATTERN,
  CONTROL_WASH_MANUAL_ID_PATTERN,
  CONTROL_WASH_MAX_AMOUNT,
  CONTROL_WASH_MAX_CONTAINER_ID,
  CONTROL_WASH_MAX_ID,
  CONTROL_WASH_MAX_NOTES,
  CONTROL_WASH_MAX_PROCESS_ID,
  CONTROL_WASH_MAX_PROCESS_REF,
  CONTROL_WASH_MAX_UNIT,
  CONTROL_WASH_ORIGINS,
  CONTROL_WASH_REQUIRED_FIELDS,
  CONTROL_WASH_SCHEMA_VERSION,
  CONTROL_WASH_STATUS_KEYS,
  buildAutoWashId,
  buildHistoricWashId,
  isValidWashId,
  mapSheetWashStatus,
  parseWashSheet,
  validateWash,
} from '../../src/features/controle/controlWashes.js'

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

describe('paridade controlWashes: cliente x isValidControlWash', () => {
  const body = readFunction('isValidControlWash')

  it('CONTROL_WASH_FIELDS = 1º hasOnly (19 chaves) e CONTROL_WASH_REQUIRED_FIELDS = hasAll (11 chaves)', () => {
    expect(CONTROL_WASH_FIELDS).toHaveLength(19)
    expect(CONTROL_WASH_REQUIRED_FIELDS).toHaveLength(11)
    expect(keysOf(body, 'hasOnly')).toEqual([...CONTROL_WASH_FIELDS].sort())
    expect(keysOf(body, 'hasAll')).toEqual([...CONTROL_WASH_REQUIRED_FIELDS].sort())
    for (const key of CONTROL_WASH_REQUIRED_FIELDS) expect(CONTROL_WASH_FIELDS).toContain(key)
  })

  it('status e origens iguais às listas das rules (mesma ordem)', () => {
    const statusList = body.match(/request\.resource\.data\.status\s+in\s+\[([^\]]*)\]/)
    expect(statusList).not.toBeNull()
    expect(quoted(statusList[1])).toEqual(CONTROL_WASH_STATUS_KEYS)
    expect(CONTROL_WASH_STATUS_KEYS).toHaveLength(8)
    const originList = body.match(/request\.resource\.data\.origin\s+in\s+\[([^\]]*)\]/)
    expect(originList).not.toBeNull()
    expect(quoted(originList[1])).toEqual(CONTROL_WASH_ORIGINS)
  })

  it('schemaVersion e tetos iguais aos das rules (forma < máximo + 1, por causa do teste de paridade do ERP)', () => {
    expect(body).toMatch(new RegExp(`schemaVersion\\s*==\\s*${CONTROL_WASH_SCHEMA_VERSION}\\b`))
    expect(body).toMatch(new RegExp(`washId\\.size\\(\\)\\s*<\\s*${CONTROL_WASH_MAX_ID + 1}\\b`))
    expect(body).toMatch(new RegExp(`processId\\.size\\(\\)\\s*<\\s*${CONTROL_WASH_MAX_PROCESS_ID + 1}\\b`))
    expect(body).toMatch(new RegExp(`containerId\\.size\\(\\)\\s*<\\s*${CONTROL_WASH_MAX_CONTAINER_ID + 1}\\b`))
    expect(body).toMatch(new RegExp(`processRef\\.size\\(\\)\\s*<\\s*${CONTROL_WASH_MAX_PROCESS_REF + 1}\\b`))
    expect(body).toMatch(new RegExp(`unit\\.size\\(\\)\\s*<\\s*${CONTROL_WASH_MAX_UNIT + 1}\\b`))
    expect(body).toMatch(new RegExp(`notes\\.size\\(\\)\\s*<\\s*${CONTROL_WASH_MAX_NOTES + 1}\\b`))
    // valor é decimal: o teto é `<= máximo` (um `< máximo + 1` aceitaria 1000000.01)
    expect(body).toMatch(new RegExp(`amountBrl\\s*<=\\s*${CONTROL_WASH_MAX_AMOUNT}\\b`))
    expect(body).toMatch(/amountBrl\s*>=\s*0\b/)
    expect(body).not.toMatch(/size\(\)\s*<=/)
  })

  it('padrões de id (hist- e man-) iguais aos das rules', () => {
    const patterns = [...body.matchAll(/washId\.matches\('([^']+)'\)/g)].map((match) => match[1])
    expect(patterns).toEqual([CONTROL_WASH_HISTORIC_ID_PATTERN.source, CONTROL_WASH_MANUAL_ID_PATTERN.source])
    expect(body).toMatch(/washId\s*==\s*request\.resource\.data\.processId\s*\+\s*'__'\s*\+\s*request\.resource\.data\.containerId/)
  })

  it('os ids que o cliente monta passam nos padrões das rules (e os tetos de id batem)', () => {
    const [histPattern, manPattern] = [...body.matchAll(/washId\.matches\('([^']+)'\)/g)].map((match) => new RegExp(match[1]))
    expect(histPattern.test(buildHistoricWashId('ALFU9000001', '2026-01-05'))).toBe(true)
    expect(histPattern.test(buildHistoricWashId('Contêiner Ômega 12/B', ''))).toBe(true)
    expect(histPattern.test(buildHistoricWashId('x'.repeat(20), '2026-01-05'))).toBe(true)
    const used = new Set()
    for (let index = 0; index < 120; index += 1) {
      const id = buildHistoricWashId('ALFU9000001', '2026-01-05', used)
      expect(histPattern.test(id), id).toBe(true)
      used.add(id)
    }
    expect(manPattern.test('man-ABCDEFGHIJ0123456789')).toBe(true)
    expect(manPattern.test('man-ABCDEFGHIJ012345678')).toBe(false)
    // processId 128 + "__" + containerId 64 = 194 cabe; um id com mais de 200 é recusado pelo cliente como pelas rules.
    expect(buildAutoWashId('p'.repeat(128), 'c'.repeat(64))).toHaveLength(194)
    expect(buildAutoWashId('p'.repeat(129), 'c')).toBeNull()
    expect(buildAutoWashId('p', 'c'.repeat(65))).toBeNull()
  })

  it('o formato de data das rules aceita tudo o que o cliente aceita (2000-2099) e recusa o resto', () => {
    const datePattern = body.match(/matches\('(\^20\[0-9\]\{2\}[^']+)'\)/)
    expect(datePattern).not.toBeNull()
    const rulesDate = new RegExp(datePattern[1])
    for (const date of ['2026-01-05', '2000-01-01', '2099-12-31', '2024-02-29']) {
      expect(rulesDate.test(date), date).toBe(true)
      expect(validateWash({ ...baseWash(), returnedAt: date }).valid, date).toBe(true)
    }
    for (const date of ['1999-12-31', '2100-01-01', '05/01/2026', '2026-1-5', '2026-02-30']) {
      expect(validateWash({ ...baseWash(), returnedAt: date }).valid, date).toBe(false)
    }
    // As rules também recusam mês 00/13 e dia 00/32 (o calendário exato, como 30/02, fica só no cliente).
    for (const date of ['2026-13-01', '2026-00-10', '2026-01-32', '2026-01-00', '2026-1-05', '1999-12-31', '2100-01-01']) {
      expect(rulesDate.test(date), date).toBe(false)
    }
  })

  it('a autoria e a imutabilidade ficam nas rules (e o cliente não aceita os campos de autoria na tela)', () => {
    expect(body).toMatch(/updatedAt\s*==\s*request\.time/)
    expect(body).toMatch(/createdAt\s*==\s*request\.time/)
    expect(body).toMatch(/origin\s*==\s*resource\.data\.origin/)
    // Campo desconhecido é recusado pelo cliente como pelo hasOnly das rules.
    expect(validateWash({ ...baseWash(), extra: true }).valid).toBe(false)
  })

  it('o documento montado a partir da planilha só usa chaves permitidas pelas rules e valida no modelo', () => {
    const { washes } = parseWashSheet(
      [
        ['DATA DE DEV.', 'UNIDADE', 'PROCESSO', 'VALOR', 'DATA DE PAG.', 'STATUS', 'OBSERVACAO'],
        ['05/01/2026', 'ALFU9000001', 'TESTE FCL 001-26', 1500, '10/02/2026', 'PAGO', 'Obs.'],
      ],
      {}
    )
    expect(washes).toHaveLength(1)
    const { id, ...data } = washes[0]
    for (const key of Object.keys(data)) expect(CONTROL_WASH_FIELDS).toContain(key)
    expect(validateWash(data).valid).toBe(true)
    expect(isValidWashId(id, data)).toBe(true)
    expect(CONTROL_WASH_STATUS_KEYS).toContain(mapSheetWashStatus('TERMO E COMPROVANTE ENVIADOS'))
  })
})

function baseWash() {
  return { schemaVersion: 1, origin: 'manual', processRef: 'TESTE FCL 001-26', unit: 'ALFU9000001', status: 'devolucao-pendente' }
}
