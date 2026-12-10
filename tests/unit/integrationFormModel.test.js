// Aviso "Atualizações" no formulário (fatia 7a): modelo puro, paridade com o aplicador do servidor, leitura do documento
// para o formulário e garantias estáticas do CSS novo (jsdom não carrega folha de estilo). Só dados sintéticos.
//
// @vitest-environment node

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockDoc, mockGetDoc, state } = vi.hoisted(() => ({
  mockDoc: vi.fn((...args) => ({ kind: 'doc', args })),
  mockGetDoc: vi.fn(),
  state: { configured: true },
}))

vi.mock('../../src/lib/firebase', () => ({
  get isFirebaseConfigured() {
    return state.configured
  },
  firestore: {},
}))

vi.mock('firebase/firestore/lite', () => ({
  collection: vi.fn(),
  doc: (...args) => mockDoc(...args),
  getDoc: (...args) => mockGetDoc(...args),
  getDocs: vi.fn(),
  query: vi.fn(),
  serverTimestamp: () => ({ __serverTimestamp: true }),
  updateDoc: vi.fn(),
  where: vi.fn(),
}))

import { INTEGRATION_FIELDS } from '../../functions/src/integrations/applyIntegrationChanges.js'
import {
  INTEGRATION_FORM_FIELDS,
  INTEGRATION_FORM_PAIRS,
  applyOperationsFor,
  buildIntegrationFormMarks,
  draftValueFor,
  formatStamp,
  pairFieldsOf,
  sameFieldValue,
} from '../../src/features/integrationUpdates/integrationFormModel'
import { loadIntegrationUpdateForForm } from '../../src/services/integrationUpdatesRepository'

const root = process.cwd()
const read = (path) => readFileSync(resolve(root, path), 'utf8').replace(/\r\n/g, '\n')

describe('paridade com o aplicador do servidor (functions/src/integrations/applyIntegrationChanges.js)', () => {
  it('os campos cobertos são os mesmos, na mesma ordem', () => {
    expect([...INTEGRATION_FORM_FIELDS]).toEqual([...INTEGRATION_FIELDS])
  })

  it('os pares do formulário são os FIELD_PAIRS do servidor', () => {
    const source = read('functions/src/integrations/applyIntegrationChanges.js')
    const literal = /const FIELD_PAIRS = Object\.freeze\((\[[\s\S]*?\])\)/.exec(source)
    expect(literal).not.toBeNull()
    const serverPairs = JSON.parse(literal[1].replace(/'/g, '"').replace(/,\s*\]/g, ']'))
    expect(INTEGRATION_FORM_PAIRS.map((pair) => [...pair])).toEqual(serverPairs)
  })

  it('pairFieldsOf: par para navio/viagem e DUIMP; campo sozinho para ETD/ETA', () => {
    expect(pairFieldsOf('voyage')).toEqual(['vesselName', 'voyage'])
    expect(pairFieldsOf('duimpRegisteredAt')).toEqual(['duimpNumber', 'duimpRegisteredAt'])
    expect(pairFieldsOf('etd')).toEqual(['etd'])
  })
})

describe('formatStamp (carimbo do log, com ou sem segundos)', () => {
  it('HH:mm e HH:mm:ss viram dd/mm HH:mm; texto fora do padrão passa como está; vazio vira vazio', () => {
    expect(formatStamp('2026-12-10 11:49')).toBe('10/12 11:49')
    expect(formatStamp('2026-12-10 11:49:59')).toBe('10/12 11:49')
    expect(formatStamp('2026-12-10T08:05:00')).toBe('10/12 08:05')
    expect(formatStamp('ontem')).toBe('ontem')
    expect(formatStamp(undefined)).toBe('')
  })
})

describe('sameFieldValue / draftValueFor', () => {
  it('datas por texto; registro da DUIMP só pelo dia; navio, viagem e DUIMP sem caixa, acento nem pontuação', () => {
    expect(sameFieldValue('eta', '2026-12-18', '2026-12-18')).toBe(true)
    expect(sameFieldValue('eta', '2026-12-18', '2026-12-19')).toBe(false)
    expect(sameFieldValue('duimpRegisteredAt', '2026-12-09T10:00', '2026-12-09')).toBe(true)
    expect(sameFieldValue('duimpRegisteredAt', '2026-12-09T10:00', '2026-12-10')).toBe(false)
    expect(sameFieldValue('vesselName', 'Navio Teste B', 'NAVIO  TESTE-B')).toBe(true)
    expect(sameFieldValue('vesselName', 'NAVIO TESTE A', 'NAVIO TESTE B')).toBe(false)
    expect(sameFieldValue('duimpNumber', '26BR0000123456-7', '26br00001234567')).toBe(true)
  })

  it('só o registro da DUIMP sem hora ganha T00:00', () => {
    expect(draftValueFor('duimpRegisteredAt', '2026-12-11')).toBe('2026-12-11T00:00')
    expect(draftValueFor('duimpRegisteredAt', '2026-12-11T09:30')).toBe('2026-12-11T09:30')
    expect(draftValueFor('eta', '2026-12-11')).toBe('2026-12-11')
  })
})

function entryOf(rows, overrides = {}) {
  return {
    processId: 'p-1',
    lastAt: '2026-12-10 11:49:30',
    seenUpTo: '',
    groups: [{ source: 'dbcorp-hub', at: '2026-12-10 11:49:30', mode: 'aplicar', rows }],
    ...overrides,
  }
}

const rowOf = (field, status, before, after, extra = {}) => ({
  field,
  label: field,
  before,
  after,
  deltaDays: null,
  cardKey: field,
  status,
  note: '',
  ...extra,
})

describe('buildIntegrationFormMarks (estados por campo)', () => {
  it('a última linha do campo decide: aplicado depois de editado à mão vira verde; editado à mão depois de aplicado vira âmbar', () => {
    const entry = {
      ...entryOf([]),
      groups: [
        { source: 'dbcorp-hub', at: '2026-12-09 10:00:00', mode: 'aplicar', rows: [rowOf('etd', 'editado_a_mao', '2026-12-01', '2026-12-02')] },
        { source: 'dbcorp-hub', at: '2026-12-10 11:49:30', mode: 'aplicar', rows: [rowOf('etd', 'aplicado', '2026-12-01', '2026-12-04'), rowOf('eta', 'aplicado', '2026-12-10', '2026-12-12')] },
      ],
    }
    const marks = buildIntegrationFormMarks({ entry, draft: { etd: '2026-12-04', eta: '2026-12-12' } })
    expect(marks.fields.etd.kind).toBe('updated')
    expect(marks.fields.eta.kind).toBe('updated')

    const reversed = {
      ...entryOf([]),
      groups: [entry.groups[1], { ...entry.groups[0], at: '2026-12-11 08:00:00' }],
    }
    const marks2 = buildIntegrationFormMarks({ entry: reversed, draft: { etd: '2026-12-04', eta: '2026-12-12' } })
    expect(marks2.fields.etd.kind).toBe('ask')
    expect(marks2.fields.eta.kind).toBe('updated')
  })

  it('"visto" por texto: carimbo igual ao seenUpTo já está visto; mais novo (inclusive com segundos) não', () => {
    const rows = [rowOf('eta', 'aplicado', '2026-12-10', '2026-12-12')]
    expect(buildIntegrationFormMarks({ entry: entryOf(rows, { seenUpTo: '2026-12-10 11:49:30' }), draft: {} }).fields.eta).toBeUndefined()
    expect(buildIntegrationFormMarks({ entry: entryOf(rows, { seenUpTo: '2026-12-10 11:49' }), draft: {} }).fields.eta.kind).toBe('updated')
    expect(buildIntegrationFormMarks({ entry: entryOf(rows, { seenUpTo: '' }), draft: {} }).fields.eta.kind).toBe('updated')
  })

  it('campos fora da whitelist são ignorados', () => {
    const entry = entryOf([rowOf('forwarderName', 'aplicado', 'A', 'B')])
    const marks = buildIntegrationFormMarks({ entry, draft: {} })
    expect(marks.fields).toEqual({})
    expect(marks.banner.updated).toBe(0)
  })

  it('sem aviso: banner sem entrada', () => {
    expect(buildIntegrationFormMarks({ entry: null, draft: {} }).banner.hasEntry).toBe(false)
  })

  it('par com uma metade só âmbar (documentos antigos): só essa metade mostra o pedido, e Aplicar grava só essa metade', () => {
    const entry = entryOf([rowOf('voyage', 'editado_a_mao', '112W', '114E')])
    const draft = { vesselName: 'NAVIO TESTE A', voyage: '112W' }
    const marks = buildIntegrationFormMarks({ entry, draft })
    expect(marks.fields.voyage.kind).toBe('ask')
    expect(marks.fields.vesselName).toBeUndefined()
    expect(marks.banner.decisions).toBe(1)
    expect(applyOperationsFor({ entry, draft, field: 'vesselName' })).toEqual([
      { field: 'voyage', value: '114E', previous: '112W' },
    ])
  })

  it('o texto de apoio vem só na primeira linha da decisão e usa a nota da linha', () => {
    const note = 'primeiro contato: valor do Portal mantido'
    const entry = entryOf([
      rowOf('vesselName', 'editado_a_mao', 'A', 'B', { note }),
      rowOf('voyage', 'editado_a_mao', '1', '2', { note }),
    ])
    const marks = buildIntegrationFormMarks({ entry, draft: { vesselName: 'A', voyage: '1' } })
    expect(marks.fields.vesselName.support).toBe('Primeiro contato: valor do Portal mantido. Navio e viagem andam juntos.')
    expect(marks.fields.voyage.support).toBe('')
  })
})

describe('loadIntegrationUpdateForForm (leitura do formulário)', () => {
  beforeEach(() => {
    state.configured = true
    mockGetDoc.mockReset()
    mockDoc.mockClear()
  })

  const snapshot = (data) => ({ id: 'p-1', exists: () => data !== undefined, data: () => data })
  const group = {
    source: 'dbcorp-hub',
    at: '2026-12-10 11:49:30',
    mode: 'aplicar',
    rows: [rowOf('vesselName', 'editado_a_mao', 'A', 'B')],
  }

  it('NÃO some quando o documento já foi visto (pending false) e devolve o seenUpTo do documento', async () => {
    mockGetDoc.mockResolvedValue(snapshot({ pending: false, lastAt: group.at, seenUpTo: group.at, groups: [group] }))
    const entry = await loadIntegrationUpdateForForm(' p-1 ')
    expect(mockDoc).toHaveBeenCalledWith({}, 'integrationUpdates', 'p-1')
    expect(entry).toMatchObject({ processId: 'p-1', lastAt: group.at, seenUpTo: group.at, rowCount: 1 })
  })

  it('doc inexistente, sem linha visível (só sombra), id vazio ou Firebase não configurado: null', async () => {
    mockGetDoc.mockResolvedValue(snapshot(undefined))
    expect(await loadIntegrationUpdateForForm('p-1')).toBeNull()
    mockGetDoc.mockResolvedValue(
      snapshot({ pending: true, lastAt: group.at, groups: [{ ...group, mode: 'sombra', rows: [rowOf('eta', 'sombra', 'A', 'B')] }] })
    )
    expect(await loadIntegrationUpdateForForm('p-1')).toBeNull()
    expect(await loadIntegrationUpdateForForm('')).toBeNull()
    state.configured = false
    mockGetDoc.mockClear()
    expect(await loadIntegrationUpdateForForm('p-1')).toBeNull()
    expect(mockGetDoc).not.toHaveBeenCalled()
  })

  it('erro de leitura propaga (permission-denied inclusive)', async () => {
    mockGetDoc.mockRejectedValue(Object.assign(new Error('negado'), { code: 'permission-denied' }))
    await expect(loadIntegrationUpdateForForm('p-1')).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

// Garantias estáticas do bloco novo no fim do styles.css: sem media query, hex nem rgba (guardas do arquivo), só tokens,
// escopo nas classes novas e sem animação.
describe('CSS da fatia 7a (bloco no fim do styles.css)', () => {
  const css = read('src/styles.css')
  const start = css.indexOf('Aviso "Atualizações" no formulário de edição (fatia 7a')
  const block = css.slice(start)

  const declarations = (selector) => {
    const found = []
    const pattern = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`, 'g')
    let match = pattern.exec(block)
    while (match) {
      found.push(match[1].replace(/\s+/g, ' ').trim())
      match = pattern.exec(block)
    }
    return found.join(' ')
  }

  it('o bloco existe, é o último do arquivo e não tem media query, hex, rgba nem animação', () => {
    expect(start).toBeGreaterThan(0)
    expect(css.indexOf('Aviso "Atualizações" no formulário de edição (fatia 7a', start + 1)).toBe(-1)
    expect(block).not.toMatch(/@media|@supports/)
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(block).not.toMatch(/rgba?\(/)
    expect(block).not.toMatch(/@keyframes|animation|transition/)
    expect(css.lastIndexOf('@media')).toBeLessThan(start)
  })

  it('só seletores das classes novas (upd-field, upd-mark, upd-banner, upd-legend, upd-in-draft) e uma regra do modal', () => {
    const selectors = [...block.matchAll(/(?:^|\n)([^\n{}/][^\n{}]*) \{/g)].map((match) => match[1].trim())
    expect(selectors.length).toBeGreaterThan(10)
    for (const selector of selectors) {
      expect(selector).toMatch(/\.upd-(field|mark|banner|legend|in-draft)|\.text-input\.upd-in-draft|\.process-form--dialog \.pfd-panel > \.upd-banner/)
    }
  })

  it('cores só por token (var) ou color-mix de tokens', () => {
    const colorLines = block.split('\n').filter((line) => /^\s*(color|background|border(-color)?|text-decoration-color|box-shadow|outline):/.test(line))
    expect(colorLines.length).toBeGreaterThan(15)
    for (const line of colorLines) {
      const value = line.slice(line.indexOf(':') + 1)
      const stripped = value.replace(/color-mix\(in srgb, var\(--[a-z0-9-]+\) \d+%, (?:transparent|var\(--[a-z0-9-]+\))\)/g, 'M').replace(/var\(--[a-z0-9-]+\)/g, 'V')
      expect(stripped, line).not.toMatch(/[a-z]{3,}-?[a-z]*\(|#/)
    }
  })

  it('pares de cor do marcador usam os tokens de contraste do app (verde, âmbar e cinza)', () => {
    expect(declarations('.upd-field .upd-mark .upd-mark__pill')).toMatch(/background: var\(--primary-50\)/)
    expect(declarations('.upd-field .upd-mark .upd-mark__pill')).toMatch(/color: var\(--primary-700\)/)
    expect(declarations('.upd-field .upd-mark--ask .upd-mark__pill')).toMatch(/background: var\(--warning-50\)/)
    expect(declarations('.upd-field .upd-mark--ask .upd-mark__pill')).toMatch(/color: var\(--warning-700\)/)
    expect(declarations('.upd-field .upd-mark--done .upd-mark__pill')).toMatch(/background: var\(--neutral-50\)/)
    expect(declarations('.upd-field .upd-mark--done .upd-mark__pill')).toMatch(/color: var\(--neutral-700\)/)
  })

  it('foco visível nos botões do marcador e do banner; alvo de 44 px só com a classe de toque', () => {
    expect(declarations('.upd-field .upd-mark .upd-mark__btn:focus-visible')).toMatch(/outline: 2px solid var\(--focus-ring\)/)
    expect(declarations('.upd-banner__link:focus-visible')).toMatch(/outline: 2px solid var\(--focus-ring\)/)
    expect(declarations('.upd-field--touch .upd-mark .upd-mark__btn')).toMatch(/min-height: 44px/)
    expect(declarations('.upd-banner--touch .upd-banner__link')).toMatch(/min-height: 44px/)
    expect(declarations('.upd-field .upd-mark .upd-mark__btn')).not.toMatch(/min-height/)
  })

  it('a tipografia do marcador vence o `.field span` global (caixa alta/peso 700) com 3 classes de especificidade', () => {
    expect(block).toMatch(/\.upd-field \.upd-mark span,\n\.upd-field \.upd-mark b,\n\.upd-field \.upd-mark s \{[^}]*text-transform: none/)
    expect(declarations('.upd-field .upd-mark .upd-mark__pill')).toMatch(/font-weight: 700/)
  })

  it('o destaque do campo aplicado no rascunho preserva o anel de foco', () => {
    expect(declarations('.text-input.upd-in-draft')).toMatch(/border-color: var\(--primary-700\)/)
    expect(declarations('.text-input.upd-in-draft')).toMatch(/background: var\(--primary-50\)/)
    expect(declarations('.text-input.upd-in-draft:focus')).toMatch(/border-color: var\(--focus-ring\)/)
  })

  it('o wrapper do marcador reaproveita .erp-form-field (a grade do modal já o trata como célula) e o banner não tira o filete do 1º grupo', () => {
    const source = read('src/features/integrationUpdates/IntegrationFormMarks.jsx')
    expect(source).toMatch(/className=\{`erp-form-field upd-field/)
    expect(declarations('.process-form--dialog .pfd-panel > .upd-banner + .form-group')).toMatch(/border-top: 0/)
  })
})

describe('guardas de código da fatia 7a', () => {
  const files = [
    'src/features/integrationUpdates/integrationFormModel.js',
    'src/features/integrationUpdates/useIntegrationFormMarks.js',
    'src/features/integrationUpdates/IntegrationFormMarks.jsx',
  ]

  it('sem toISOString (data local) e sem import direto de firebase nos arquivos novos do front', () => {
    for (const file of files) {
      const source = read(file)
      expect(source, file).not.toMatch(/toISOString/)
      expect(source, file).not.toMatch(/from 'firebase\//)
    }
  })

  it('o formulário só grava em integrationUpdates pelo "visto" (markIntegrationUpdatesSeen)', () => {
    const hook = read('src/features/integrationUpdates/useIntegrationFormMarks.js')
    expect(hook).toMatch(/markIntegrationUpdatesSeen\(processId, entry\.lastAt/)
    expect(hook).not.toMatch(/updateDoc|setDoc|addDoc/)
  })
})
