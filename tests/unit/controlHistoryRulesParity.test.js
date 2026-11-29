// Paridade entre o cliente (controlHistory.js) e o bloco isValidControlHistory das firestore.rules: chaves, tipos (kind), tetos e o
// formato do id. Se um lado mudar sozinho, este teste acusa (o registro nunca pode ser recusado pelas rules por formato).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  HISTORY_ENTRY_KEYS,
  HISTORY_KINDS,
  HISTORY_LIMITS,
  HISTORY_REQUIRED_KEYS,
  buildHistoryEntry,
  historyIdFor,
  validateHistoryEntry,
} from '../../src/features/controle/controlHistory.js'
import { makeControl } from './controlSynthetic.js'

const here = dirname(fileURLToPath(import.meta.url))
const rules = readFileSync(join(here, '../../firestore.rules'), 'utf8').replace(/\r\n/g, '\n')
const body = (() => {
  const match = rules.match(/function\s+isValidControlHistory\s*\([^)]*\)\s*\{([\s\S]*?)\n\s{4}\}/)
  expect(match, 'isValidControlHistory nao encontrada').not.toBeNull()
  return match[1].replace(/\/\/[^\n]*/g, '')
})()
const list = (method) => [...body.match(new RegExp(`keys\\(\\)\\.${method}\\(\\[([^\\]]*)\\]\\)`))[1].matchAll(/'([^']+)'/g)].map((m) => m[1])
const limit = (field, operator = '<=') => Number(body.match(new RegExp(`${field}\\.size\\(\\)\\s*${operator}\\s*(\\d+)`))?.[1])

describe('controlHistory.js x firestore.rules', () => {
  it('as chaves permitidas e as obrigatórias são as mesmas', () => {
    expect([...list('hasOnly')].sort()).toEqual([...HISTORY_ENTRY_KEYS].sort())
    expect([...list('hasAll')].sort()).toEqual([...HISTORY_REQUIRED_KEYS].sort())
  })

  it('os tipos (kind) são os mesmos', () => {
    const kinds = [...body.match(/kind\s+in\s+\[([^\]]*)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1])
    expect(kinds).toEqual(HISTORY_KINDS)
  })

  it('os tetos são os mesmos (summary, changes, event, actorName, controlId)', () => {
    expect(limit('summary')).toBe(HISTORY_LIMITS.summary)
    expect(limit('summary', '>=')).toBe(1)
    expect(limit('changes')).toBe(HISTORY_LIMITS.changes)
    expect(limit('event')).toBe(HISTORY_LIMITS.event)
    expect(limit('actorName')).toBe(HISTORY_LIMITS.actorName)
    expect(limit('controlId')).toBe(HISTORY_LIMITS.controlId)
    expect(limit('controlId', '>=')).toBe(1)
  })

  it('o id é controlId + "__r" + revisão, como historyIdFor', () => {
    expect(body).toMatch(/historyId\s*==\s*request\.resource\.data\.controlId\s*\+\s*'__r'\s*\+\s*string\(request\.resource\.data\.revision\)/)
    expect(historyIdFor('proc-a', 12)).toBe('proc-a__r12')
  })

  it('um registro montado pelo cliente tem exatamente as chaves obrigatórias (menos o carimbo `at`) e passa na validação', () => {
    const entry = buildHistoryEntry({ controlId: 'proc-a', revision: 2, kind: 'valores', before: makeControl('proc-a'), after: { ...makeControl('proc-a'), incoterm: 'CFR' }, actor: { uid: 'u', name: 'Admin' } })
    const keys = Object.keys(entry)
    for (const key of HISTORY_REQUIRED_KEYS.filter((item) => item !== 'at')) expect(keys).toContain(key)
    for (const key of keys) expect(HISTORY_ENTRY_KEYS).toContain(key)
    expect(validateHistoryEntry(entry).valid).toBe(true)
  })

  it('schemaVersion 1, revision int >= 1, auto/truncated booleanos e at = request.time nas duas pontas', () => {
    expect(body).toMatch(/schemaVersion\s*==\s*1/)
    expect(body).toMatch(/revision\s+is\s+int/)
    expect(body).toMatch(/revision\s*>=\s*1/)
    expect(body).toMatch(/auto\s+is\s+bool/)
    expect(body).toMatch(/truncated\s+is\s+bool/)
    expect(body).toMatch(/at\s*==\s*request\.time/)
    expect(validateHistoryEntry({ ...buildHistoryEntry({ controlId: 'c', revision: 1, kind: 'criacao', actor: { uid: 'u' } }), revision: 0 }).valid).toBe(false)
  })
})
