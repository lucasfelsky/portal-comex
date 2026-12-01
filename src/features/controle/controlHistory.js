// Histórico de alterações do Controle (C9). Módulo PURO: sem React, sem Firestore e sem relógio. Transforma "controle antes" e
// "controle depois" num REGISTRO pequeno (quem, tipo, resumo e até 30 linhas "antes → depois", já em texto pt-BR): nunca guarda o
// controle inteiro, nem o texto das observações, e as listas grandes (itens, packing list, custos) viram resumo + até 10 linhas.
// O registro vai para `controlHistory/<controlId>__r<revisão>` na MESMA transação da gravação do controle (controlsRepository.js).
import { getControlTariffTable } from './controlTariffs'
import { formatDate, kindLabel } from './controlView'
import { packingTotals } from './packingListGrid'

export const HISTORY_SCHEMA_VERSION = 1
export const HISTORY_KINDS = ['criacao', 'importacao', 'valores', 'cambio', 'packing', 'draft', 'prazos', 'vinculo']
export const HISTORY_KIND_LABELS = {
  criacao: 'Criação',
  importacao: 'Importação',
  valores: 'Valores',
  cambio: 'Câmbio',
  packing: 'Packing',
  draft: 'Draft',
  prazos: 'Prazos',
  vinculo: 'Vínculo',
}
// Chips da aba (criação e importação aparecem só em "Tudo").
export const HISTORY_FILTERS = [
  ['todos', 'Tudo'],
  ['valores', 'Valores'],
  ['cambio', 'Câmbio'],
  ['packing', 'Packing'],
  ['draft', 'Draft'],
  ['prazos', 'Prazos'],
  ['vinculo', 'Vínculo'],
]
// Mesmos tetos das rules (summary, changes, event, actorName, controlId) e do formato de cada linha.
export const HISTORY_LIMITS = { summary: 300, changes: 30, text: 120, label: 80, field: 60, event: 40, actorName: 120, controlId: 128, listDetail: 10 }
// Chaves do documento (espelham o `hasOnly`/`hasAll` das rules; `at` é o carimbo do servidor, posto pelo repositório).
export const HISTORY_ENTRY_KEYS = ['schemaVersion', 'controlId', 'revision', 'kind', 'auto', 'event', 'summary', 'changes', 'truncated', 'actorId', 'actorName', 'at']
export const HISTORY_REQUIRED_KEYS = ['schemaVersion', 'controlId', 'revision', 'kind', 'auto', 'summary', 'changes', 'truncated', 'actorId', 'at']
const CHANGE_KEYS = ['field', 'label', 'before', 'after']

const EVENT_LABELS = {
  draftConfirmed: 'Draft do BL conferido',
  invPckAttached: 'Invoice e Packing List anexados',
  cargoReportSent: 'Relatório de Carga enviado',
}
const DEADLINE_TITLES = { blApproval: 'BL (draft)', invPck: 'Invoice e Packing List', insuranceDocs: 'Documentos do seguro', cargoReport: 'Relatório de Carga' }
const DEADLINE_KEYS = Object.keys(DEADLINE_TITLES)
const FALLBACK_SUMMARY = {
  valores: 'Valores do controle gravados sem alteração visível',
  cambio: 'PTAX atualizado (mesma cotação)',
  packing: 'Packing list gravado sem alteração visível',
  draft: 'Draft gravado sem alteração visível',
  prazos: 'Prazos gravados sem alteração visível',
  vinculo: 'Controle atualizado a partir do processo em Chegadas',
}
const CREATION_SUMMARY = {
  criacao: 'Controle criado a partir do processo em Chegadas',
  importacao: 'Criado pela importação da planilha',
}
// Resumo por evento (campo `event` do registro): a Previsão não nasce de um processo e o vínculo regrava a Previsão sem alteração visível.
const EVENT_SUMMARY = {
  previsao: 'Previsão criada a partir dos pedidos do DBCorp',
  vinculoPrevisao: 'Controle criado a partir da previsão (pedidos do DBCorp)',
  previsaoVinculada: 'Previsão vinculada ao processo de Chegadas',
}

export function historyIdFor(controlId, revision) {
  return `${controlId}__r${revision}`
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isEmpty = (value) => value === undefined || value === null || value === ''
const cut = (value, max) => {
  const text = String(value ?? '')
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

// ---------- formatos (texto pt-BR já pronto; vazio = "–") ----------
const num = (value, min = 0, max = 4) =>
  typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('pt-BR', { minimumFractionDigits: min, maximumFractionDigits: max }) : '–'
const FORMAT = {
  text: (value) => (isEmpty(value) ? '–' : String(value)),
  kg: (value) => (typeof value === 'number' ? `${num(value, 0, 3)} kg` : '–'),
  int: (value) => (typeof value === 'number' ? num(value, 0, 0) : '–'),
  dec3: (value) => num(value, 0, 3),
  rate: (value) => (typeof value === 'number' ? num(value, 4, 4) : '–'),
  usd: (value) => (typeof value === 'number' ? `US$ ${num(value, 2, 4)}` : '–'),
  brl: (value) => (typeof value === 'number' ? `R$ ${num(value, 2, 4)}` : '–'),
  pct: (value) => (typeof value === 'number' ? `${num(value, 0, 4)}%` : '–'),
  date: (value) => (typeof value === 'string' && value !== '' ? formatDate(value.slice(0, 10)) : '–'),
  bool: (value) => (value === true ? 'Sim' : value === false ? 'Não' : '–'),
  kind: (value) => (isEmpty(value) ? '–' : kindLabel(value)),
}
const PTAX_SOURCES = { bcb: 'Banco Central', manual: 'digitado', planilha: 'planilha' }
const INSURANCE_MODES = { auto: 'estimado', manual: 'digitado' }

const line = (field, label, before, after) => ({ field: cut(field, HISTORY_LIMITS.field), label: cut(label, HISTORY_LIMITS.label), before: cut(before, HISTORY_LIMITS.text), after: cut(after, HISTORY_LIMITS.text) })

// Compara os campos `defs` ([chave, rótulo, formato]) de dois objetos -> linhas.
function fieldLines(prefix, before, after, defs, labelPrefix = '') {
  const lines = []
  for (const [key, label, format] of defs) {
    const left = before?.[key]
    const right = after?.[key]
    if (JSON.stringify(left ?? null) === JSON.stringify(right ?? null)) continue
    const fmt = FORMAT[format] ?? FORMAT.text
    lines.push(line(`${prefix}.${key}`, `${labelPrefix}${label}`, fmt(left), fmt(right)))
  }
  return lines
}

const withMore = (lines, limit) => {
  if (lines.length <= limit) return { lines, truncated: false }
  return { lines: [...lines.slice(0, limit), line('+mais', `+${lines.length - limit} ${lines.length - limit === 1 ? 'alteração' : 'alterações'}`, '', '')], truncated: true }
}
const countText = (count, one, many) => `${count} ${count === 1 ? one : many}`

// ---------- seções ----------
const HEADER_DEFS = [
  ['processRef', 'Processo', 'text'],
  ['kind', 'Tipo', 'kind'],
  ['incoterm', 'Incoterm', 'text'],
  ['pod', 'Porto', 'text'],
  ['dangerousGoods', 'Carga perigosa', 'bool'],
]
const PTAX_DEFS = [
  ['rate', 'PTAX', 'rate'],
  ['marginPct', 'Margem do PTAX', 'pct'],
  ['quotedAt', 'Cotação do PTAX', 'date'],
]
const DRAFT_DEFS = [
  ['grossWeightKg', 'Peso bruto do draft', 'kg'],
  ['oceanFreightPerCntrUsd', 'Frete por contêiner', 'usd'],
  ['thcPerCntrBrl', 'THC por contêiner', 'brl'],
  ['blGrossKg', 'Draft do BL: peso bruto', 'kg'],
  ['blNetKg', 'Draft do BL: peso líquido', 'kg'],
  ['blPkgs', 'Draft do BL: volumes', 'int'],
  ['blCbm', 'Draft do BL: CBM', 'dec3'],
  ['containers', 'Contêineres', 'int'],
  ['ddl', 'DDL', 'date'],
  ['etd', 'ETD', 'date'],
  ['eta', 'ETA', 'date'],
  ['pod', 'Porto do draft', 'text'],
  ['blConfirmedAt', 'Draft do BL conferido em', 'date'],
]
const ITEM_DEFS = [
  ['description', 'descrição', 'text'],
  ['po', 'PO', 'text'],
  ['sqCode', 'código', 'text'],
  ['ncm', 'NCM', 'text'],
  ['qtyKg', 'quantidade', 'kg'],
  ['priceUsd', 'preço', 'usd'],
  ['iiPct', 'II', 'pct'],
  ['ipiPct', 'IPI', 'pct'],
  ['excludedFromCost', 'fora do custo', 'bool'],
]
const PACKING_DEFS = [
  ['po', 'PO', 'text'],
  ['netKg', 'peso líquido', 'kg'],
  ['grossKg', 'peso bruto', 'kg'],
  ['pkgs', 'volumes', 'int'],
  ['plt', 'pallets', 'int'],
  ['cbm', 'CBM', 'dec3'],
]
const COST_DEFS = [
  ['value', 'valor', 'dec3'],
  ['currency', 'moeda', 'text'],
  ['basis', 'base', 'text'],
]

function byKey(list, keyOf) {
  const map = new Map()
  ;(Array.isArray(list) ? list : []).forEach((entry, index) => {
    if (isObject(entry)) map.set(String(keyOf(entry) ?? `#${index}`), entry)
  })
  return map
}

// Itens e custos: por `id`/`key`. -> { lines, text, count } (resumo + detalhe dos alterados).
function listSection({ title, singular, before, after, keyOf, nameOf, defs, field }) {
  const left = byKey(before, keyOf)
  const right = byKey(after, keyOf)
  let added = 0
  let removed = 0
  let changedItems = 0
  const lines = []
  for (const [key, entry] of right) {
    const old = left.get(key)
    if (!old) {
      added += 1
      continue
    }
    const detail = fieldLines(`${field}.${key}`, old, entry, defs, `${nameOf(entry)} · `)
    if (detail.length > 0) {
      changedItems += 1
      lines.push(...detail)
    }
  }
  for (const key of left.keys()) if (!right.has(key)) removed += 1
  if (changedItems + added + removed === 0) return null
  const parts = []
  if (changedItems > 0) parts.push(countText(changedItems, 'alterado', 'alterados'))
  if (added > 0) parts.push(countText(added, 'novo', 'novos'))
  if (removed > 0) parts.push(countText(removed, 'removido', 'removidos'))
  const only = changedItems === 1 && added === 0 && removed === 0 && lines.length === 1 ? lines[0] : null
  const text = only ? `${singular} ${only.label.replace(' · ', ': ')} alterado` : `${title}: ${parts.join(', ')}`
  const capped = withMore(lines, HISTORY_LIMITS.listDetail)
  return { lines: capped.lines, text, truncated: capped.truncated }
}

function packingSection(before, after) {
  const left = Array.isArray(before) ? before.filter(isObject) : []
  const right = Array.isArray(after) ? after.filter(isObject) : []
  const a = packingTotals(left)
  const b = packingTotals(right)
  const leftById = byKey(left, (entry) => entry.id)
  const lines = []
  let edited = 0
  for (const entry of right) {
    const old = leftById.get(String(entry.id))
    if (!old) continue
    const detail = fieldLines(`packingList.${entry.id}`, old, entry, PACKING_DEFS, `${isEmpty(entry.po) ? 'Linha' : entry.po} · `)
    if (detail.length > 0) edited += 1
    lines.push(...detail)
  }
  const sameShape = a.count === b.count && a.netKg === b.netKg && a.grossKg === b.grossKg && a.pkgs === b.pkgs && a.plt === b.plt && a.cbm === b.cbm
  const linesChanged = JSON.stringify(left.map((entry) => entry.po ?? null)) !== JSON.stringify(right.map((entry) => entry.po ?? null))
  if (sameShape && lines.length === 0 && !linesChanged) return null
  const summary = `Packing list: ${countText(b.count, 'linha', 'linhas')}, ${num(b.netKg, 0, 3)} kg`
  const text = a.count !== b.count ? `${summary} (antes: ${countText(a.count, 'linha', 'linhas')})` : edited > 0 ? `${summary} (${countText(edited, 'linha alterada', 'linhas alteradas')})` : summary
  const capped = withMore(lines, HISTORY_LIMITS.listDetail)
  return { lines: capped.lines, text, truncated: capped.truncated }
}

function deadlinesSection(before, after) {
  const left = isObject(before) ? before : {}
  const right = isObject(after) ? after : {}
  const lines = []
  const texts = []
  for (const key of DEADLINE_KEYS) {
    const old = isObject(left[key]) ? left[key] : {}
    const entry = isObject(right[key]) ? right[key] : {}
    if (JSON.stringify(old) === JSON.stringify(entry)) continue
    const title = DEADLINE_TITLES[key]
    const eventLabel = entry.auto?.event ? EVENT_LABELS[entry.auto.event] : ''
    const field = `deadlines.${key}`
    if (entry.doneAt && !old.doneAt) {
      texts.push(`${title} registrado em ${formatDate(entry.doneAt).slice(0, 5)}${eventLabel ? ` (${eventLabel})` : ''}`)
      lines.push(line(field, title, '–', `${formatDate(entry.doneAt)}${eventLabel ? ` · ${eventLabel}` : ''}`))
    } else if (old.doneAt && entry.doneAt && old.doneAt !== entry.doneAt) {
      texts.push(`${title}: ${entry.dateFixed ? 'data corrigida' : 'data alterada'}`)
      lines.push(line(field, title, formatDate(old.doneAt), formatDate(entry.doneAt)))
    } else if (old.doneAt && !entry.doneAt) {
      texts.push(`${title}: ${old.auto && entry.autoDismissed ? 'registro automático desfeito' : 'registro desfeito'}`)
      lines.push(line(field, title, formatDate(old.doneAt), '–'))
    } else if (entry.notApplicable && !old.notApplicable) {
      texts.push(`${title}: marcado como "não se aplica"`)
      lines.push(line(field, title, '–', 'não se aplica'))
    } else if (!entry.notApplicable && old.notApplicable) {
      texts.push(`${title}: "não se aplica" desfeito`)
      lines.push(line(field, title, 'não se aplica', '–'))
    }
  }
  if ((left.notes ?? '') !== (right.notes ?? '')) {
    texts.push('Observação do processo alterada') // sem o texto da observação
    lines.push(line('deadlines.notes', 'Observação do processo', isEmpty(left.notes) ? '–' : 'com texto', isEmpty(right.notes) ? 'removida' : 'alterada'))
  }
  if (lines.length === 0) return null
  const text = texts.length === 1 ? texts[0] : `Prazos: ${countText(texts.length, 'alteração', 'alterações')}`
  return { lines, text, truncated: false }
}

function tariffsSection(before, after) {
  const left = isObject(before) ? before : {}
  const right = isObject(after) ? after : {}
  const lines = []
  for (const table of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const a = left[table]?.tariffId ?? null
    const b = right[table]?.tariffId ?? null
    if (a === b) continue
    const vigencia = (id) => (typeof id === 'string' && id.includes('_') ? `vigência ${formatDate(id.slice(id.indexOf('_') + 1))}` : '–')
    lines.push(line(`tariffs.${table}`, `Tarifa ${getControlTariffTable(table)?.title ?? table}`, vigencia(a), vigencia(b)))
  }
  if (lines.length === 0) return null
  return { lines, text: lines.length === 1 ? `${lines[0].label} alterada` : `Tarifas: ${countText(lines.length, 'alterada', 'alteradas')}`, truncated: false }
}

const scalarSection = (lines, text) => (lines.length === 0 ? null : { lines, text: lines.length === 1 ? `${lines[0].label} alterado` : text(lines), truncated: false })

// Seções alteradas entre dois controles. -> [{ id, lines, text, truncated }] (só as que mudaram)
function sectionsOf(before, after) {
  const b = before ?? {}
  const a = after ?? {}
  const out = []
  const add = (id, section) => {
    if (section) out.push({ id, ...section })
  }
  add('header', scalarSection(fieldLines('header', b, a, HEADER_DEFS), (lines) => `Dados gerais: ${lines.map((item) => item.label).join(', ')}`))
  const ptaxLines = fieldLines('ptax', b.ptax, a.ptax, PTAX_DEFS)
  if ((b.ptax?.source ?? null) !== (a.ptax?.source ?? null)) {
    ptaxLines.push(line('ptax.source', 'Origem do PTAX', PTAX_SOURCES[b.ptax?.source] ?? '–', PTAX_SOURCES[a.ptax?.source] ?? '–'))
  }
  const rateChanged = (b.ptax?.rate ?? null) !== (a.ptax?.rate ?? null)
  add('ptax', scalarSection(ptaxLines, (lines) => (rateChanged ? 'PTAX da previsão atualizada' : `Câmbio: ${lines.map((item) => item.label).join(', ')}`)))
  add('draft', scalarSection(fieldLines('draft', b.draft, a.draft, DRAFT_DEFS), (lines) => `Draft alterado: ${countText(lines.length, 'campo', 'campos')}`))
  add('items', listSection({ title: 'Itens', singular: 'Item', before: b.items, after: a.items, keyOf: (item) => item.id, nameOf: (item) => cut(item.sqCode || item.description || item.po || item.id, 30), defs: ITEM_DEFS, field: 'items' }))
  add('packing', packingSection(b.packingList, a.packingList))
  add(
    'costs',
    listSection({
      title: 'Custos operacionais',
      singular: 'Custo',
      before: b.operationalCosts,
      after: a.operationalCosts,
      keyOf: (cost) => cost.key,
      nameOf: (cost) => cut(cost.label || cost.key, 30),
      defs: COST_DEFS,
      field: 'operationalCosts',
    })
  )
  add('insurance', scalarSection([...fieldLines('insurance', b.insurance, a.insurance, [['valueUsd', 'Valor do seguro', 'usd']]), ...((b.insurance?.mode ?? null) !== (a.insurance?.mode ?? null) ? [line('insurance.mode', 'Seguro', INSURANCE_MODES[b.insurance?.mode] ?? '–', INSURANCE_MODES[a.insurance?.mode] ?? '–')] : [])], () => 'Seguro alterado'))
  add('tariffs', tariffsSection(b.tariffs, a.tariffs))
  add('deadlines', deadlinesSection(b.deadlines, a.deadlines))
  if ((b.notes ?? '') !== (a.notes ?? '')) {
    add('notes', { lines: [line('notes', 'Observações do controle', isEmpty(b.notes) ? '–' : 'com texto', isEmpty(a.notes) ? 'removidas' : 'alteradas')], text: 'Observações do controle alteradas', truncated: false })
  }
  return out
}

const SECTION_KIND = { ptax: 'cambio', deadlines: 'prazos', packing: 'packing', draft: 'draft' }

// Tipo pelo que mudou: só packing/draft, só câmbio ou só prazos têm tipo próprio; o resto é "valores".
export function inferHistoryKind(before, after) {
  const kinds = new Set(sectionsOf(before, after).map((section) => SECTION_KIND[section.id] ?? 'valores'))
  if (kinds.size === 1) return [...kinds][0]
  if (kinds.size === 2 && kinds.has('packing') && kinds.has('draft')) return 'packing'
  return 'valores'
}

// -> { summary, changes, truncated }: sem o controle inteiro, no máximo 30 linhas, listas grandes resumidas.
export function diffControls(before, after) {
  const sections = sectionsOf(before, after)
  const all = sections.flatMap((section) => section.lines)
  let truncated = sections.some((section) => section.truncated)
  let changes = all
  if (all.length > HISTORY_LIMITS.changes) {
    const extra = all.length - (HISTORY_LIMITS.changes - 1)
    changes = [...all.slice(0, HISTORY_LIMITS.changes - 1), line('+mais', `+${extra} ${extra === 1 ? 'alteração' : 'alterações'}`, '', '')]
    truncated = true
  }
  const summary = cut(sections.map((section) => section.text).join('; '), HISTORY_LIMITS.summary)
  return { summary, changes, truncated }
}

// Registro (sem `at`: o repositório põe o carimbo do servidor). `before` nulo = criação/importação (só o resumo, sem linhas).
export function buildHistoryEntry({ controlId, revision, kind, auto = false, event, before = null, after = null, actor = {} } = {}) {
  const creation = kind === 'criacao' || kind === 'importacao'
  const diff = creation ? { summary: EVENT_SUMMARY[event] ?? CREATION_SUMMARY[kind], changes: [], truncated: false } : diffControls(before, after)
  const finalKind = kind ?? inferHistoryKind(before, after)
  const entry = {
    schemaVersion: HISTORY_SCHEMA_VERSION,
    controlId,
    revision,
    kind: finalKind,
    auto: auto === true,
    summary: diff.summary || EVENT_SUMMARY[event] || FALLBACK_SUMMARY[finalKind] || 'Controle gravado',
    changes: diff.changes,
    truncated: diff.truncated,
    actorId: actor?.uid,
  }
  if (!isEmpty(event)) entry.event = cut(event, HISTORY_LIMITS.event)
  const name = String(actor?.name ?? '').trim()
  if (name !== '') entry.actorName = cut(name, HISTORY_LIMITS.actorName)
  return entry
}

// Mesmos tetos das rules + o formato de cada linha (que as rules não conferem). -> { valid, errors }
export function validateHistoryEntry(entry) {
  const errors = []
  if (!isObject(entry)) return { valid: false, errors: ['Registro de histórico inválido.'] }
  for (const key of Object.keys(entry)) if (!HISTORY_ENTRY_KEYS.includes(key)) errors.push(`Histórico: campo desconhecido ${key}.`)
  if (entry.schemaVersion !== HISTORY_SCHEMA_VERSION) errors.push('Histórico: schemaVersion inválido.')
  if (typeof entry.controlId !== 'string' || entry.controlId.length < 1 || entry.controlId.length > HISTORY_LIMITS.controlId) errors.push('Histórico: controlId inválido.')
  if (!Number.isInteger(entry.revision) || entry.revision < 1) errors.push('Histórico: revisão inválida.')
  if (!HISTORY_KINDS.includes(entry.kind)) errors.push('Histórico: tipo desconhecido.')
  if (typeof entry.auto !== 'boolean') errors.push('Histórico: auto deve ser verdadeiro ou falso.')
  if (entry.event !== undefined && !(typeof entry.event === 'string' && entry.event.length <= HISTORY_LIMITS.event)) errors.push('Histórico: evento inválido.')
  if (typeof entry.summary !== 'string' || entry.summary.length < 1 || entry.summary.length > HISTORY_LIMITS.summary) errors.push('Histórico: resumo inválido.')
  if (!Array.isArray(entry.changes) || entry.changes.length > HISTORY_LIMITS.changes) errors.push('Histórico: lista de alterações inválida.')
  else {
    entry.changes.forEach((change, index) => {
      const ok =
        isObject(change) &&
        Object.keys(change).every((key) => CHANGE_KEYS.includes(key)) &&
        CHANGE_KEYS.every((key) => typeof change[key] === 'string') &&
        change.field.length <= HISTORY_LIMITS.field &&
        change.label.length <= HISTORY_LIMITS.label &&
        change.before.length <= HISTORY_LIMITS.text &&
        change.after.length <= HISTORY_LIMITS.text
      if (!ok) errors.push(`Histórico: alteração ${index + 1} inválida.`)
    })
  }
  if (typeof entry.truncated !== 'boolean') errors.push('Histórico: truncated deve ser verdadeiro ou falso.')
  if (typeof entry.actorId !== 'string' || entry.actorId === '') errors.push('Histórico: autor ausente.')
  if (entry.actorName !== undefined && !(typeof entry.actorName === 'string' && entry.actorName.length <= HISTORY_LIMITS.actorName)) errors.push('Histórico: nome do autor inválido.')
  return { valid: errors.length === 0, errors }
}

const toDate = (value) => {
  if (!value) return null
  if (typeof value.toDate === 'function') return value.toDate()
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

// Documento lido -> registro da tela (data vira Date, listas ausentes viram []). Mais novo primeiro: `sortHistory`.
export function normalizeHistoryEntry(id, data) {
  return {
    ...data,
    id,
    revision: Number.isInteger(data?.revision) ? data.revision : 0,
    kind: HISTORY_KINDS.includes(data?.kind) ? data.kind : 'valores',
    auto: data?.auto === true,
    summary: String(data?.summary ?? ''),
    changes: Array.isArray(data?.changes) ? data.changes.filter(isObject) : [],
    truncated: data?.truncated === true,
    at: toDate(data?.at),
  }
}

export function sortHistory(entries) {
  return [...entries].sort((a, b) => b.revision - a.revision || (b.at?.getTime?.() ?? 0) - (a.at?.getTime?.() ?? 0))
}
