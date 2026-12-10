// Aviso "Atualizações" no formulário "Editar processo" (fatia 7a): modelo PURO dos marcadores por campo e do banner.
// Sem React, sem Firebase. Entrada: o aviso do processo (`loadIntegrationUpdateForForm`), o rascunho do formulário e o
// estado local das decisões do Admin (`kept`, `applied`; nada disso é gravado no documento). Saída: um marcador por campo
// coberto pela integração e a contagem do banner.
//
// Estados de um campo (a ÚLTIMA linha visível do campo, na ordem do log, decide):
//   'updated'  linha `aplicado` de um grupo ainda não visto (`group.at` > `seenUpTo`, comparação de TEXTO como no detalhe;
//              o carimbo pode ter 'HH:mm' ou 'HH:mm:ss', os dois formatos funcionam);
//   'ask'      linha `editado_a_mao` cujo valor do Hub difere do valor atual do rascunho: "o Hub discorda";
//   'kept'     o Admin escolheu "Manter o meu" (só nesta sessão do formulário);
//   'draft'    o Admin escolheu "Aplicar": o valor do Hub está no RASCUNHO, ainda não salvo;
//   nenhum     em dia.
// Navio+viagem e número+data da DUIMP andam juntos (mesma regra do aplicador do servidor): a decisão é do par.
import { formatDelta, formatIntegrationValue } from './IntegrationUpdatesButton'
import { getIntegrationSource } from './integrationSources'

// Campos que a integração automática cobre (espelho de `INTEGRATION_FIELDS` em
// `functions/src/integrations/applyIntegrationChanges.js`; o deploy empacota só `functions/`, então o front não importa
// de lá). `tests/unit/integrationFormMarks.test.jsx` compara com o arquivo do servidor.
export const INTEGRATION_FORM_FIELDS = Object.freeze([
  'etd',
  'eta',
  'vesselName',
  'voyage',
  'duimpNumber',
  'duimpRegisteredAt',
])

// Espelho de `FIELD_PAIRS` (não exportado) do mesmo arquivo do servidor; a paridade também é testada.
export const INTEGRATION_FORM_PAIRS = Object.freeze([
  Object.freeze(['vesselName', 'voyage']),
  Object.freeze(['duimpNumber', 'duimpRegisteredAt']),
])

const PAIR_TEXT = Object.freeze({
  vesselName: { label: 'navio e viagem', together: 'Navio e viagem andam juntos.' },
  duimpNumber: { label: 'número e data da DUIMP', together: 'Número e data da DUIMP andam juntos.' },
})

const SINGLE_LABEL = Object.freeze({ etd: 'ETD', eta: 'ETA' })

export function isIntegrationFormField(field) {
  return INTEGRATION_FORM_FIELDS.includes(field)
}

// Campos que andam com `field` (inclui ele mesmo, na ordem do par). Campo sem par: só ele.
export function pairFieldsOf(field) {
  return INTEGRATION_FORM_PAIRS.find((pair) => pair.includes(field)) ?? [field]
}

// Chave da decisão: o primeiro campo do par (ou o próprio campo).
export function decisionKeyOf(field) {
  return pairFieldsOf(field)[0]
}

export function decisionLabelOf(field) {
  const key = decisionKeyOf(field)
  return PAIR_TEXT[key]?.label ?? SINGLE_LABEL[key] ?? key
}

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function squash(value) {
  return text(value)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

// "Mesmo valor" para decidir se o Hub discorda do rascunho. Segue a lógica do aplicador: datas por texto (o registro da
// DUIMP só pelo dia, o Hub só sabe o dia), navio/viagem/DUIMP sem caixa, acento nem pontuação.
export function sameFieldValue(field, a, b) {
  if (field === 'etd' || field === 'eta') return text(a) === text(b)
  if (field === 'duimpRegisteredAt') return text(a).slice(0, 10) === text(b).slice(0, 10)
  return squash(a) === squash(b)
}

// Valor que o "Aplicar" grava no rascunho. O registro da DUIMP é `datetime-local`: o Hub só informa o dia, então um dia
// sem hora vira 'T00:00' (mesmo critério do chip ERP, `buildErpFormHints`).
export function draftValueFor(field, after) {
  const value = text(after)
  if (field === 'duimpRegisteredAt' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value}T00:00`
  return value
}

// 'YYYY-MM-DD HH:mm' | 'YYYY-MM-DD HH:mm:ss' (também com 'T') -> 'dd/mm HH:mm' (sem segundos). Outro texto passa como está.
export function formatStamp(at) {
  const value = text(at)
  const match = /^\d{4}-(\d{2})-(\d{2})[T ](\d{2}:\d{2})/.exec(value)
  return match ? `${match[2]}/${match[1]} ${match[3]}` : value
}

// Última linha visível de cada campo coberto, com o grupo dela (a ordem do log é a ordem cronológica).
function latestRows(entry) {
  const latest = {}
  for (const group of entry?.groups ?? []) {
    for (const row of group.rows) {
      if (isIntegrationFormField(row.field)) latest[row.field] = { row, group }
    }
  }
  return latest
}

function sourceOf(group) {
  const source = getIntegrationSource(group.source)
  return { id: group.source, short: source?.short ?? 'Integração', color: source?.color ?? '' }
}

function joinList(items) {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`
}

function capitalize(value) {
  return value === '' ? '' : value.charAt(0).toUpperCase() + value.slice(1)
}

// -> { fields: { [campo]: marcador }, banner: { updated, decisions, sourceNames, decisionLabels, hasEntry } }
//   marcador: { kind, field, key, label, ...dados do estado }.
// `kept`: { [chaveDaDecisão]: true }; `applied`: { [chaveDaDecisão]: { [campo]: valorAnteriorDoRascunho } }.
export function buildIntegrationFormMarks({ entry, draft, kept = {}, applied = {} } = {}) {
  const fields = {}
  const unseenSources = []
  const askKeys = []
  let updated = 0
  const seenUpTo = text(entry?.seenUpTo)
  const latest = latestRows(entry)
  const askNoteShown = new Set()

  for (const field of INTEGRATION_FORM_FIELDS) {
    const found = latest[field]
    if (!found) continue
    const { row, group } = found
    const key = decisionKeyOf(field)
    const base = { field, key, label: decisionLabelOf(field), pair: pairFieldsOf(field).length > 1 }
    const source = sourceOf(group)

    if (row.status === 'editado_a_mao') {
      const same = sameFieldValue(field, draft?.[field], row.after)
      if (same) {
        if (applied[key] && Object.prototype.hasOwnProperty.call(applied[key], field)) {
          fields[field] = { ...base, kind: 'draft' }
        }
        continue
      }
      if (kept[key]) {
        fields[field] = { ...base, kind: 'kept' }
        continue
      }
      const firstOfDecision = !askNoteShown.has(key)
      askNoteShown.add(key)
      if (!askKeys.includes(key)) askKeys.push(key)
      fields[field] = {
        ...base,
        kind: 'ask',
        source,
        hub: formatIntegrationValue(row.after),
        // Texto de apoio só na primeira linha da decisão (nota da linha + "andam juntos" do par).
        support: firstOfDecision
          ? [row.note ? `${capitalize(row.note)}.` : '', PAIR_TEXT[key]?.together ?? ''].filter(Boolean).join(' ')
          : '',
      }
      continue
    }

    if (row.status === 'aplicado' && text(group.at) > seenUpTo) {
      updated += 1
      if (!unseenSources.includes(source.short)) unseenSources.push(source.short)
      fields[field] = {
        ...base,
        kind: 'updated',
        source,
        stamp: formatStamp(group.at),
        filled: text(row.before) === '',
        before: formatIntegrationValue(row.before),
        after: formatIntegrationValue(row.after),
        delta: formatDelta(row.deltaDays),
      }
    }
  }

  return {
    fields,
    banner: {
      hasEntry: Boolean(entry),
      updated,
      decisions: askKeys.length,
      sourceNames: joinList(unseenSources),
      decisionLabels: joinList(askKeys.map((key) => PAIR_TEXT[key]?.label ?? SINGLE_LABEL[key] ?? key)),
    },
  }
}

// Operações do "Aplicar" de uma decisão: só os campos do par que têm linha `editado_a_mao` e que ainda diferem do rascunho.
// -> [{ field, value, previous }]
export function applyOperationsFor({ entry, draft, field }) {
  const latest = latestRows(entry)
  const operations = []
  for (const member of pairFieldsOf(field)) {
    const found = latest[member]
    if (!found || found.row.status !== 'editado_a_mao') continue
    if (sameFieldValue(member, draft?.[member], found.row.after)) continue
    operations.push({ field: member, value: draftValueFor(member, found.row.after), previous: draft?.[member] ?? '' })
  }
  return operations
}

// Classe extra do <input> do campo aplicado no rascunho (destaque do mock, `.ef-in.draft`). '' nos demais estados.
export function integrationInputClass(marks, field) {
  return marks?.fields?.[field]?.kind === 'draft' ? ' upd-in-draft' : ''
}
