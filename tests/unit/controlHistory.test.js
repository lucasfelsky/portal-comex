// Histórico de alterações (C9), módulo puro: diff "antes → depois" já em pt-BR, listas grandes resumidas, sem o controle inteiro nem o
// texto das observações, tipo por seção alterada, validação com os tetos das rules, id determinístico e pureza. 100% sintético.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  HISTORY_FILTERS,
  HISTORY_KINDS,
  HISTORY_KIND_LABELS,
  HISTORY_LIMITS,
  buildHistoryEntry,
  diffControls,
  historyIdFor,
  inferHistoryKind,
  normalizeHistoryEntry,
  sortHistory,
  validateHistoryEntry,
} from '../../src/features/controle/controlHistory.js'
import { makeControl } from './controlSynthetic.js'

const here = dirname(fileURLToPath(import.meta.url))
const ACTOR = { uid: 'uid-admin', name: 'Admin Teste' }
const base = () => makeControl('proc-a', { processRef: 'TESTE FCL 001-26' })
const edit = (control, patch) => ({ ...structuredClone(control), ...patch })

describe('diffControls: valores', () => {
  it('preço de 1 item: 1 linha "US$ 3,05" → "US$ 3,12" e resumo com o item', () => {
    const before = edit(base(), { items: [{ id: 'a', sqCode: 'SQ-A', qtyKg: 1000, priceUsd: 3.05 }] })
    const after = edit(before, { items: [{ id: 'a', sqCode: 'SQ-A', qtyKg: 1000, priceUsd: 3.12 }] })
    const diff = diffControls(before, after)
    expect(diff.changes).toEqual([{ field: 'items.a.priceUsd', label: 'SQ-A · preço', before: 'US$ 3,05', after: 'US$ 3,12' }])
    expect(diff.summary).toBe('Item SQ-A: preço alterado')
    expect(diff.truncated).toBe(false)
  })

  it('PO trocada em item de Chegadas gera a linha "PO"; a marca manualFields não gera linha própria', () => {
    const before = edit(base(), { items: [{ id: 'a', sqCode: 'SQ-A', po: 'PO-SYN-1', qtyKg: 1000, source: 'chegadas', processItemId: 'pi-1' }] })
    const withMark = edit(before, { items: [{ ...before.items[0], po: 'PO-SYN-2', manualFields: ['po'] }] })
    const diff = diffControls(before, withMark)
    expect(diff.changes).toEqual([{ field: 'items.a.po', label: 'SQ-A · PO', before: 'PO-SYN-1', after: 'PO-SYN-2' }])
    // só a marca mudou (mesmo valor): nada a registrar
    const onlyMark = edit(before, { items: [{ ...before.items[0], manualFields: ['po'] }] })
    expect(diffControls(before, onlyMark).changes).toEqual([])
    // trocar pelo valor de Chegadas e tirar a marca: só o valor vira linha
    const reverted = edit(withMark, { items: [{ ...before.items[0] }] })
    expect(diffControls(withMark, reverted).changes).toEqual([{ field: 'items.a.po', label: 'SQ-A · PO', before: 'PO-SYN-2', after: 'PO-SYN-1' }])
    expect(JSON.stringify(diff)).not.toContain('manualFields')
  })

  it('PTAX com 4 casas e resumo "PTAX da previsão atualizada"', () => {
    const before = edit(base(), { ptax: { rate: 5, quotedAt: '2026-11-24', source: 'bcb', marginPct: 10 } })
    const after = edit(before, { ptax: { rate: 5.1234, quotedAt: '2026-11-25', source: 'bcb', marginPct: 10 } })
    const diff = diffControls(before, after)
    expect(diff.changes.map((change) => [change.label, change.before, change.after])).toEqual([
      ['PTAX', '5,0000', '5,1234'],
      ['Cotação do PTAX', '24/11/2026', '25/11/2026'],
    ])
    expect(diff.summary).toBe('PTAX da previsão atualizada')
  })

  it('margem e origem do PTAX', () => {
    const before = edit(base(), { ptax: { rate: 5, source: 'manual', marginPct: 5 } })
    const after = edit(before, { ptax: { rate: 5, source: 'bcb', marginPct: 10 } })
    const labels = diffControls(before, after).changes.map((change) => [change.label, change.before, change.after])
    expect(labels).toContainEqual(['Margem do PTAX', '5%', '10%'])
    expect(labels).toContainEqual(['Origem do PTAX', 'digitado', 'Banco Central'])
  })

  it('dados gerais, custos, seguro e tarifa', () => {
    const before = edit(base(), { incoterm: 'FOB', pod: 'ITAPOA', insurance: { mode: 'auto' } })
    const after = edit(before, {
      incoterm: 'CFR',
      insurance: { mode: 'manual', valueUsd: 80 },
      operationalCosts: [{ key: 'thc', label: 'THC', currency: 'USD', basis: 'container', value: 100 }],
      tariffs: { itapoa: { tariffId: 'itapoa_2026-07-01' } },
    })
    const diff = diffControls(before, after)
    const byLabel = Object.fromEntries(diff.changes.map((change) => [change.label, change]))
    expect(byLabel.Incoterm).toMatchObject({ before: 'FOB', after: 'CFR' })
    expect(byLabel['Valor do seguro']).toMatchObject({ before: '–', after: 'US$ 80,00' })
    expect(byLabel.Seguro).toMatchObject({ before: 'estimado', after: 'digitado' })
    expect(Object.keys(byLabel).some((label) => label.startsWith('Tarifa '))).toBe(true)
    expect(diff.summary).toContain('Custos operacionais: 1 novo')
  })

  it('nada mudou: sem linhas e sem resumo (quem chama usa o resumo de reserva)', () => {
    expect(diffControls(base(), base())).toEqual({ summary: '', changes: [], truncated: false })
    expect(buildHistoryEntry({ controlId: 'proc-a', revision: 4, kind: 'prazos', before: base(), after: base(), actor: ACTOR }).summary).toBe('Prazos gravados sem alteração visível')
  })
})

describe('diffControls: listas grandes', () => {
  const items = (count, price) => Array.from({ length: count }, (_, index) => ({ id: `i${index}`, sqCode: `SQ-${index}`, qtyKg: 100, priceUsd: price }))

  it('15 itens alterados: 10 linhas + "+5 alterações" e truncated', () => {
    const before = edit(base(), { items: items(15, 2) })
    const after = edit(before, { items: items(15, 3) })
    const diff = diffControls(before, after)
    expect(diff.changes).toHaveLength(11)
    expect(diff.changes[10]).toMatchObject({ label: '+5 alterações', before: '', after: '' })
    expect(diff.truncated).toBe(true)
    expect(diff.summary).toBe('Itens: 15 alterados')
  })

  it('itens novos e removidos só entram no resumo', () => {
    const before = edit(base(), { items: items(3, 2) })
    const after = edit(before, { items: [...items(3, 2).slice(1), { id: 'novo', sqCode: 'SQ-N' }, { id: 'novo2' }] })
    const diff = diffControls(before, after)
    expect(diff.changes).toEqual([])
    expect(diff.summary).toBe('Itens: 2 novos, 1 removido')
  })

  it('packing de 0 para 21 linhas: resumo com linhas e kg, sem 21 linhas de detalhe', () => {
    const lines = Array.from({ length: 21 }, (_, index) => ({ id: `p${index}`, po: `PO-${index}`, netKg: 1000, grossKg: 1100 }))
    const before = edit(base(), { packingList: [] })
    const after = edit(before, { packingList: lines })
    const diff = diffControls(before, after)
    expect(diff.changes).toEqual([])
    expect(diff.summary).toBe('Packing list: 21 linhas, 21.000 kg (antes: 0 linhas)')
  })

  it('packing com linhas editadas: detalhe por linha, no máximo 10', () => {
    const make = (kg) => Array.from({ length: 14 }, (_, index) => ({ id: `p${index}`, po: `PO-${index}`, netKg: kg }))
    const diff = diffControls(edit(base(), { packingList: make(1000) }), edit(base(), { packingList: make(1500) }))
    expect(diff.changes).toHaveLength(11)
    expect(diff.changes[0]).toMatchObject({ label: 'PO-0 · peso líquido', before: '1.000 kg', after: '1.500 kg' })
    expect(diff.truncated).toBe(true)
    expect(diff.summary).toContain('14 linhas alteradas')
  })

  it('mais de 30 linhas no total (várias seções): corta em 29 + "+N alterações"', () => {
    const wide = (n) => ({
      items: Array.from({ length: 12 }, (_, index) => ({ id: 'i' + index, sqCode: 'S' + index, priceUsd: n })),
      operationalCosts: Array.from({ length: 12 }, (_, index) => ({ key: 'k' + index, label: 'C' + index, currency: 'USD', value: n })),
      packingList: Array.from({ length: 12 }, (_, index) => ({ id: 'p' + index, po: 'PO-' + index, netKg: n })),
    })
    const diff = diffControls(edit(base(), wide(1)), edit(base(), wide(2)))
    expect(diff.changes).toHaveLength(HISTORY_LIMITS.changes)
    expect(diff.changes[29].label).toMatch(/^\+\d+ alterações$/)
    expect(diff.truncated).toBe(true)
    expect(validateHistoryEntry(buildHistoryEntry({ controlId: 'proc-a', revision: 2, before: edit(base(), wide(1)), after: edit(base(), wide(2)), actor: ACTOR })).valid).toBe(true)
  })
})

describe('prazos e observações', () => {
  const withDeadlines = (deadlines) => edit(base(), { deadlines })

  it('prazo automático: resumo com o evento e linha com data', () => {
    const diff = diffControls(
      withDeadlines({}),
      withDeadlines({ blApproval: { doneAt: '2026-11-24', auto: { event: 'draftConfirmed', eventDate: '2026-11-24' } } })
    )
    expect(diff.summary).toBe('BL (draft) registrado em 24/11 (Draft do BL conferido)')
    expect(diff.changes).toEqual([{ field: 'deadlines.blApproval', label: 'BL (draft)', before: '–', after: '24/11/2026 · Draft do BL conferido' }])
  })

  it('desfeito, data corrigida, "não se aplica" e registro manual', () => {
    const auto = { doneAt: '2026-11-12', auto: { event: 'invPckAttached', eventDate: '2026-11-12' } }
    expect(diffControls(withDeadlines({ invPck: auto }), withDeadlines({ invPck: { autoDismissed: true } })).summary).toBe('Invoice e Packing List: registro automático desfeito')
    expect(diffControls(withDeadlines({ invPck: auto }), withDeadlines({ invPck: { ...auto, doneAt: '2026-11-15', dateFixed: true } })).summary).toBe('Invoice e Packing List: data corrigida')
    expect(diffControls(withDeadlines({}), withDeadlines({ insuranceDocs: { notApplicable: true } })).summary).toBe('Documentos do seguro: marcado como "não se aplica"')
    expect(diffControls(withDeadlines({}), withDeadlines({ cargoReport: { doneAt: '2026-11-20' } })).summary).toBe('Relatório de Carga registrado em 20/11')
    expect(diffControls(withDeadlines({ cargoReport: { doneAt: '2026-11-20' } }), withDeadlines({})).summary).toBe('Relatório de Carga: registro desfeito')
  })

  it('observação: "alterada", sem o texto', () => {
    const secret = 'TEXTO-SECRETO-DA-OBSERVACAO'
    const entry = buildHistoryEntry({ controlId: 'proc-a', revision: 5, kind: 'prazos', before: withDeadlines({ notes: 'antigo reservado' }), after: withDeadlines({ notes: secret }), actor: ACTOR })
    expect(entry.summary).toBe('Observação do processo alterada')
    expect(entry.changes).toEqual([{ field: 'deadlines.notes', label: 'Observação do processo', before: 'com texto', after: 'alterada' }])
    expect(JSON.stringify(entry)).not.toContain(secret)
    expect(JSON.stringify(entry)).not.toContain('antigo reservado')
    const control = buildHistoryEntry({ controlId: 'proc-a', revision: 6, kind: 'valores', before: edit(base(), { notes: 'a' }), after: edit(base(), { notes: secret }), actor: ACTOR })
    expect(control.summary).toBe('Observações do controle alteradas')
    expect(JSON.stringify(control)).not.toContain(secret)
  })
})

describe('buildHistoryEntry', () => {
  it('criação e importação: só o resumo, sem linhas', () => {
    const created = buildHistoryEntry({ controlId: 'proc-a', revision: 1, kind: 'criacao', after: base(), actor: ACTOR })
    expect(created).toEqual({
      schemaVersion: 1,
      controlId: 'proc-a',
      revision: 1,
      kind: 'criacao',
      auto: false,
      summary: 'Controle criado a partir do processo em Chegadas',
      changes: [],
      truncated: false,
      actorId: 'uid-admin',
      actorName: 'Admin Teste',
    })
    const imported = buildHistoryEntry({ controlId: 'proc-b', revision: 1, kind: 'importacao', auto: true, after: base(), actor: ACTOR })
    expect(imported).toMatchObject({ kind: 'importacao', auto: true, summary: 'Criado pela importação da planilha', changes: [] })
  })

  it('resumo por evento: previsão criada, controle criado a partir da previsão e previsão vinculada', () => {
    const previsao = edit(base(), { processId: null, status: 'previsao', kind: 'CONSOLIDADO' })
    const created = buildHistoryEntry({ controlId: 'prev-a', revision: 1, kind: 'criacao', event: 'previsao', after: previsao, actor: ACTOR })
    expect(created).toMatchObject({ kind: 'criacao', event: 'previsao', summary: 'Previsão criada a partir dos pedidos do DBCorp', changes: [] })
    expect(validateHistoryEntry(created).valid).toBe(true)

    const linked = buildHistoryEntry({ controlId: 'proc-a', revision: 1, kind: 'criacao', event: 'vinculoPrevisao', after: base(), actor: ACTOR })
    expect(linked).toMatchObject({ kind: 'criacao', event: 'vinculoPrevisao', summary: 'Controle criado a partir da previsão (pedidos do DBCorp)' })

    // A previsão é regravada sem alteração: sem diff, entra o resumo do evento em vez do texto genérico do tipo.
    const superseded = buildHistoryEntry({ controlId: 'prev-a', revision: 2, kind: 'vinculo', event: 'previsaoVinculada', before: previsao, after: previsao, actor: ACTOR })
    expect(superseded).toMatchObject({ kind: 'vinculo', event: 'previsaoVinculada', summary: 'Previsão vinculada ao processo de Chegadas' })
    expect(validateHistoryEntry(superseded).valid).toBe(true)
  })

  it('sem evento (ou evento desconhecido) mantém os textos de sempre', () => {
    expect(buildHistoryEntry({ controlId: 'proc-a', revision: 1, kind: 'criacao', event: 'outro', after: base(), actor: ACTOR }).summary).toBe('Controle criado a partir do processo em Chegadas')
    expect(buildHistoryEntry({ controlId: 'proc-a', revision: 2, kind: 'vinculo', before: base(), after: base(), actor: ACTOR }).summary).toBe('Controle atualizado a partir do processo em Chegadas')
  })

  it('não guarda o controle inteiro: só as chaves do registro e um tamanho pequeno', () => {
    const big = edit(base(), { items: Array.from({ length: 40 }, (_, index) => ({ id: `i${index}`, sqCode: `S${index}`, description: 'D'.repeat(200), priceUsd: 1 })) })
    const after = edit(big, { items: big.items.map((item) => ({ ...item, priceUsd: 2 })), notes: 'N'.repeat(500) })
    const entry = buildHistoryEntry({ controlId: 'proc-a', revision: 9, before: big, after, actor: ACTOR })
    expect(Object.keys(entry).sort()).toEqual(['actorId', 'actorName', 'auto', 'changes', 'controlId', 'kind', 'revision', 'schemaVersion', 'summary', 'truncated'])
    expect(JSON.stringify(entry).length).toBeLessThan(4000)
    expect(JSON.stringify(entry)).not.toContain('D'.repeat(50))
    expect(JSON.stringify(entry)).not.toContain('operationalCosts')
    expect(validateHistoryEntry(entry).valid).toBe(true)
  })

  it('evento e nome do autor opcionais; nome vazio sai do registro', () => {
    const withEvent = buildHistoryEntry({ controlId: 'proc-a', revision: 3, kind: 'prazos', auto: true, event: 'cargoReportSent', before: base(), after: edit(base(), { deadlines: { cargoReport: { doneAt: '2026-11-20' } } }), actor: { uid: 'u' } })
    expect(withEvent.event).toBe('cargoReportSent')
    expect('actorName' in withEvent).toBe(false)
    expect(withEvent.auto).toBe(true)
  })

  it('o tipo vem do que mudou quando não é informado', () => {
    const control = base()
    expect(inferHistoryKind(control, edit(control, { ptax: { rate: 5, source: 'bcb', marginPct: 10 } }))).toBe('cambio')
    expect(inferHistoryKind(control, edit(control, { deadlines: { cargoReport: { doneAt: '2026-11-20' } } }))).toBe('prazos')
    expect(inferHistoryKind(control, edit(control, { packingList: [{ id: 'x', po: 'P', netKg: 1 }] }))).toBe('packing')
    expect(inferHistoryKind(control, edit(control, { draft: { ...control.draft, blNetKg: 5 } }))).toBe('draft')
    expect(inferHistoryKind(control, edit(control, { packingList: [{ id: 'x', po: 'P', netKg: 1 }], draft: { ...control.draft, blNetKg: 5 } }))).toBe('packing')
    expect(inferHistoryKind(control, edit(control, { items: [{ id: 'z', sqCode: 'Z' }] }))).toBe('valores')
    expect(inferHistoryKind(control, edit(control, { incoterm: 'CFR', ptax: { rate: 5, source: 'bcb', marginPct: 1 } }))).toBe('valores')
  })
})

describe('validateHistoryEntry (tetos das rules)', () => {
  const entry = () => buildHistoryEntry({ controlId: 'proc-a', revision: 2, kind: 'valores', before: base(), after: edit(base(), { incoterm: 'CFR' }), actor: ACTOR })

  it('registro normal vale', () => {
    expect(validateHistoryEntry(entry())).toEqual({ valid: true, errors: [] })
  })

  it('recusa o que as rules recusam', () => {
    const bad = (patch) => validateHistoryEntry({ ...entry(), ...patch }).valid
    expect(bad({ summary: '' })).toBe(false)
    expect(bad({ summary: 'x'.repeat(301) })).toBe(false)
    expect(bad({ summary: 'x'.repeat(300) })).toBe(true)
    expect(bad({ kind: 'outro' })).toBe(false)
    expect(bad({ revision: 0 })).toBe(false)
    expect(bad({ revision: 1.5 })).toBe(false)
    expect(bad({ controlId: '' })).toBe(false)
    expect(bad({ controlId: 'c'.repeat(129) })).toBe(false)
    expect(bad({ auto: 'sim' })).toBe(false)
    expect(bad({ truncated: 1 })).toBe(false)
    expect(bad({ event: 'e'.repeat(41) })).toBe(false)
    expect(bad({ actorName: 'n'.repeat(121) })).toBe(false)
    expect(bad({ actorId: '' })).toBe(false)
    expect(bad({ extra: 1 })).toBe(false)
    expect(bad({ schemaVersion: 2 })).toBe(false)
    expect(validateHistoryEntry(null).valid).toBe(false)
  })

  it('31 linhas e linha malformada ou grande demais', () => {
    const row = { field: 'f', label: 'l', before: 'a', after: 'b' }
    expect(validateHistoryEntry({ ...entry(), changes: Array.from({ length: 30 }, () => row) }).valid).toBe(true)
    expect(validateHistoryEntry({ ...entry(), changes: Array.from({ length: 31 }, () => row) }).valid).toBe(false)
    expect(validateHistoryEntry({ ...entry(), changes: [{ ...row, before: 'x'.repeat(121) }] }).valid).toBe(false)
    expect(validateHistoryEntry({ ...entry(), changes: [{ ...row, extra: 'x' }] }).valid).toBe(false)
    expect(validateHistoryEntry({ ...entry(), changes: [{ field: 'f', label: 'l', before: 1, after: 'b' }] }).valid).toBe(false)
  })

  it('textos longos são cortados ao montar (nunca derrubam a gravação)', () => {
    const long = 'D'.repeat(400)
    const before = edit(base(), { items: [{ id: 'a', sqCode: 'SQ-A', description: 'x' }] })
    const after = edit(before, { items: [{ id: 'a', sqCode: 'SQ-A', description: long }] })
    const built = buildHistoryEntry({ controlId: 'proc-a', revision: 2, kind: 'valores', before, after, actor: { ...ACTOR, name: 'N'.repeat(300) } })
    expect(built.changes[0].after.length).toBe(HISTORY_LIMITS.text)
    expect(built.actorName.length).toBe(HISTORY_LIMITS.actorName)
    expect(validateHistoryEntry(built).valid).toBe(true)
  })
})

describe('id, tipos, leitura e pureza', () => {
  it('id determinístico controlId__r<revisão>', () => {
    expect(historyIdFor('proc-a', 7)).toBe('proc-a__r7')
    expect(historyIdFor('proc-a', 7)).toBe(historyIdFor('proc-a', 7))
  })

  it('8 tipos, rótulos e os 7 chips (criação e importação só em "Tudo")', () => {
    expect(HISTORY_KINDS).toEqual(['criacao', 'importacao', 'valores', 'cambio', 'packing', 'draft', 'prazos', 'vinculo'])
    expect(Object.keys(HISTORY_KIND_LABELS)).toEqual(HISTORY_KINDS)
    expect(HISTORY_FILTERS.map(([key]) => key)).toEqual(['todos', 'valores', 'cambio', 'packing', 'draft', 'prazos', 'vinculo'])
  })

  it('normalizeHistoryEntry e sortHistory (revisão desc)', () => {
    const at = new Date(2026, 10, 25, 10, 0)
    const a = normalizeHistoryEntry('c__r2', { revision: 2, kind: 'valores', summary: 's', changes: 'lixo', at: { toDate: () => at } })
    expect(a).toMatchObject({ id: 'c__r2', revision: 2, auto: false, changes: [], truncated: false })
    expect(a.at).toBe(at)
    expect(normalizeHistoryEntry('x', { kind: 'desconhecido', revision: 'x' })).toMatchObject({ kind: 'valores', revision: 0, at: null })
    const sorted = sortHistory([{ revision: 1 }, { revision: 3 }, { revision: 2 }])
    expect(sorted.map((entry) => entry.revision)).toEqual([3, 2, 1])
  })

  const source = readFileSync(join(here, '../../src/features/controle/controlHistory.js'), 'utf8')

  it('módulo puro: sem React, Firestore, serviços, relógio nem sorteio', () => {
    expect(source).not.toMatch(/from 'react|firebase|\/services\//)
    expect(source).not.toMatch(/new Date\(\)|Date\.now|toISOString|Math\.random/)
  })

  it('não muta as entradas', () => {
    const before = edit(base(), { items: [{ id: 'a', sqCode: 'SQ-A', priceUsd: 1 }] })
    const after = edit(before, { items: [{ id: 'a', sqCode: 'SQ-A', priceUsd: 2 }] })
    const copies = [structuredClone(before), structuredClone(after)]
    buildHistoryEntry({ controlId: 'proc-a', revision: 3, before, after, actor: ACTOR })
    expect([before, after]).toEqual(copies)
  })
})
