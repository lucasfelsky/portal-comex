import { normalizeComparableText } from '../processes/processStatus'
import { deadlinesForControl, describeDelay, isHistoricControl, resolveDeadlineBase } from './controlDeadlines'
import { isValidDateKey } from './controlTariffs'
import { diffDays } from './controlView'

// Quadro "Prazos" (C5.5, mock-up v9: pzRows/pzGroups): módulo PURO que monta os cartões da sub-aba /prazos a partir dos controles.
// A data-base e os vencimentos vêm sempre do processo (`resolveDeadlineBase` + `deadlinesForControl`, sem sobrescrita); só
// `doneAt`, "não se aplica" e a observação são registros. Nada é presumido concluído: prazo sem registro nunca vira data.

export const PRAZOS_DOCS = [
  { key: 'blApproval', title: 'BL (draft)', rule: 'antes do ETD' },
  { key: 'invPck', title: 'Invoice e Packing List', rule: 'até 7 dias após o embarque' },
  { key: 'insuranceDocs', title: 'Documentos do seguro', rule: 'até 7 dias após o embarque' },
  { key: 'cargoReport', title: 'Relatório de Carga', rule: 'até 14 dias após o embarque' },
]

// Controle encerrado continua na sub-aba enquanto tiver prazo sem registro com vencimento nos últimos 30 dias (P-C5-17).
export const PRAZOS_CLOSED_WINDOW_DAYS = 30

export const PRAZOS_CHIPS = [
  ['abertos', 'Com pendências'],
  ['late', 'Com vencidos'],
  ['soon', 'Vence logo'],
  ['ok', 'Em dia'],
  ['done', 'Concluídos'],
  ['todos', 'Todos'],
]

const DOC_BY_KEY = Object.fromEntries(PRAZOS_DOCS.map((doc) => [doc.key, doc]))
const OPEN_STATES = ['late', 'soon', 'ok']

// Grupo pela data-base resolvida: sem ETD = 'previa'; ETA anterior a hoje (estritamente) = 'encerrado'; senão 'andamento'.
export function prazosGroupOf(base, todayKey) {
  if (!isValidDateKey(base?.etd?.date)) return 'previa'
  const eta = base?.eta?.date
  if (isValidDateKey(eta) && isValidDateKey(todayKey) && eta < todayKey) return 'encerrado'
  return 'andamento'
}

// Texto do prazo pendente: "Sem registro" | "há N dias" | "vence hoje" | "em N dias".
export function describePrazoDays(item) {
  if (item.state === 'norecord') return 'Sem registro'
  if (item.daysLeft === null || item.daysLeft === undefined) return ''
  if (item.daysLeft < 0) return `há ${-item.daysLeft} ${item.daysLeft === -1 ? 'dia' : 'dias'}`
  if (item.daysLeft === 0) return 'vence hoje'
  return `em ${item.daysLeft} ${item.daysLeft === 1 ? 'dia' : 'dias'}`
}

function buildItem(entry, doc) {
  const done = Boolean(entry.doneAt) && !entry.notApplicable
  const state = entry.state === '' ? 'ok' : entry.state
  return {
    key: doc.key,
    title: doc.title,
    rule: doc.rule,
    dueDate: entry.dueDate,
    daysLeft: entry.daysLeft,
    state,
    doneAt: done ? entry.doneAt : null,
    notApplicable: entry.notApplicable === true,
    // C7: registro automático ({ event, eventDate } | null) e "data corrigida"; só valem para o que está concluído.
    auto: done ? entry.auto ?? null : null,
    dateFixed: done && entry.auto != null && entry.dateFixed === true,
    // "dentro do prazo" / "N dias após o prazo" só para o que foi confirmado; `doneLate` colore o texto.
    delay: done ? describeDelay(entry.doneAt, entry.dueDate) : '',
    doneLate: done && diffDays(entry.dueDate, entry.doneAt) > 0,
  }
}

// Cartões da sub-aba. Universo: controles vinculados (histórico fica de fora) com ETD resolvido que estejam em andamento, OU
// encerrados com pelo menos 1 prazo sem registro (nem concluído, nem "não se aplica") com vencimento em hoje − 30 ou depois.
// -> [{ control, base, group, closed, items: [{ key, title, rule, dueDate, daysLeft, state: 'late'|'soon'|'ok'|'done'|'na'|'norecord',
//      doneAt, notApplicable, auto, dateFixed, delay, doneLate }], state: 'late'|'soon'|'ok'|'done', nDone, nResolved, nLate, next }]
// Ordem: próximo prazo pendente, depois processRef. `processesById`: Map ou objeto id -> processo de Chegadas (opcional).
export function buildPrazosBoard(controls, { processesById, todayKey } = {}) {
  const lookup = (collection, id) => (collection instanceof Map ? collection.get(id) : collection?.[id]) ?? null
  const cards = []
  for (const control of Array.isArray(controls) ? controls : []) {
    if (isHistoricControl(control)) continue
    const base = resolveDeadlineBase(control, { process: lookup(processesById, control.processId) })
    const group = prazosGroupOf(base, todayKey)
    if (group === 'previa') continue
    const entries = deadlinesForControl(control, base, todayKey)
    const items = entries.map((entry) => buildItem(entry, DOC_BY_KEY[entry.key]))
    const closed = group === 'encerrado'
    if (closed && !items.some((item) => OPEN_STATES.includes(item.state) && item.daysLeft >= -PRAZOS_CLOSED_WINDOW_DAYS)) continue

    const pending = items.filter((item) => OPEN_STATES.includes(item.state))
    const nLate = pending.filter((item) => item.state === 'late').length
    const state = pending.length === 0 ? 'done' : nLate > 0 ? 'late' : pending.some((item) => item.state === 'soon') ? 'soon' : 'ok'
    const next = pending.length ? pending.reduce((a, b) => (a.dueDate <= b.dueDate ? a : b)) : null
    cards.push({
      control,
      base,
      group,
      closed,
      items,
      state,
      nDone: items.filter((item) => item.doneAt).length,
      nResolved: items.filter((item) => item.doneAt || item.notApplicable).length,
      nLate,
      next,
    })
  }
  return cards.sort(
    (a, b) =>
      (a.next ? a.next.dueDate : '9999').localeCompare(b.next ? b.next.dueDate : '9999') ||
      String(a.control.processRef ?? '').localeCompare(String(b.control.processRef ?? ''))
  )
}

// KPIs sobre TODOS os prazos dos cartões (sem busca nem chip). "Não se aplica" fica fora do total.
// -> { late, lateProcesses, oldestLate, soon, week, done, total, processes }
export function prazosKpis(cards) {
  const items = cards.flatMap((card) => card.items.map((item) => ({ item, ref: card.control.id })))
  const late = items.filter(({ item }) => item.state === 'late')
  return {
    late: late.length,
    lateProcesses: new Set(late.map(({ ref }) => ref)).size,
    oldestLate: late.length ? late.reduce((min, { item }) => (item.dueDate < min ? item.dueDate : min), late[0].item.dueDate) : null,
    soon: items.filter(({ item }) => item.state === 'soon').length,
    week: items.filter(({ item }) => OPEN_STATES.includes(item.state) && item.daysLeft >= 0 && item.daysLeft <= 7).length,
    done: items.filter(({ item }) => item.doneAt).length,
    total: items.filter(({ item }) => !item.notApplicable).length,
    processes: cards.length,
  }
}

const matchesChip = (card, chip) => chip === 'todos' || (chip === 'abertos' ? card.state !== 'done' : card.state === chip)

function matchesQuery(card, query) {
  const wanted = normalizeComparableText(String(query ?? '').trim())
  if (wanted === '') return true
  return normalizeComparableText(`${card.control.processRef ?? ''} ${card.control.sheetName ?? ''}`).includes(wanted)
}

// Busca (sem acento) + chip. Mantém a ordem dos cartões.
export function filterPrazosCards(cards, { query = '', chip = 'abertos' } = {}) {
  return cards.filter((card) => matchesQuery(card, query) && matchesChip(card, chip))
}

// Contagem de cada chip sobre a busca (sem o chip), como no mock-up. -> { abertos, late, soon, ok, done, todos }
export function countPrazosChips(cards, query = '') {
  const searched = cards.filter((card) => matchesQuery(card, query))
  return Object.fromEntries(PRAZOS_CHIPS.map(([key]) => [key, searched.filter((card) => matchesChip(card, key)).length]))
}
