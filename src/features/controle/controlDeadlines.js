// Prazos do Controle (C5.4b): data-base (ETD/ETA) SEMPRE do processo, vencimentos calculados NA LEITURA, registros (`doneAt` =
// data de confirmação, "não se aplica", observações) e a leitura/mescla da aba PRAZOS da planilha. As 4 colunas da PRAZOS são
// DATAS EM QUE CADA DOCUMENTO FOI CONFIRMADO (P-C5-13). Não há sobrescrita de data (P-C5-15) nem conclusão presumida (P-C5-14).
// Módulo PURO: sem React, sem Firestore, sem `xlsx` e sem relógio (`todayKey` vem de fora).
//
// Ordem da data-base, campo a campo (ETD e ETA):
//  1. `process.<campo>` de Chegadas (data AAAA-MM-DD);
//  2. DBCorp (`shipment.transport.<campo>` do hint), SÓ quando o processo não tem a data (P-C5-11);
//  3. `control.draft.<campo>` (controle histórico, ou vinculado quando nada acima existe).
// Controle histórico (sem processo) nunca olha processo nem DBCorp. Docs antigos (formato da C5.4, com `deadlines.base`,
// `dueDate` etc.) continuam legíveis: esses campos são ignorados.
import { normalizeComparableText } from '../processes/processStatus'
import { DEADLINE_AUTO_EVENT_BY_KEY, DEADLINE_NOTES_MAX } from './controlModel'
import { isValidDateKey } from './controlTariffs'
import { CONTROL_DEADLINES, deadlineDots, diffDays } from './controlView'

export { DEADLINE_NOTES_MAX }
export const DEADLINE_KEY_LIST = CONTROL_DEADLINES.map((deadline) => deadline.key)
const DATE_FIELDS = ['etd', 'eta']

const text = (value) => String(value ?? '').trim()
const dayOf = (value) => {
  const key = typeof value === 'string' ? value.slice(0, 10) : ''
  return isValidDateKey(key) ? key : ''
}
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

export function isHistoricControl(control) {
  return control?.status === 'historico' || !control?.processId
}

// Data-base do controle. `process` = processo de Chegadas (ou null); `erpShipment` = `hint.shipment` do DBCorp (ou null).
// -> { etd, eta, fromProcess } com etd/eta = { date: 'AAAA-MM-DD' | null, source: 'processo' | 'erp' | 'controle' | null };
//    fromProcess = { etd, eta } só com a data que vem de Chegadas/DBCorp ({ date, source } | null): serve para contar as diferenças
//    da planilha na importação.
export function resolveDeadlineBase(control, { process = null, erpShipment = null } = {}) {
  const historic = isHistoricControl(control)
  const result = { fromProcess: {} }
  for (const field of DATE_FIELDS) {
    let fromProcess = null
    if (!historic) {
      const processDate = dayOf(process?.[field])
      const erpDate = dayOf(erpShipment?.transport?.[field])
      if (processDate) fromProcess = { date: processDate, source: 'processo' }
      else if (erpDate) fromProcess = { date: erpDate, source: 'erp' }
    }
    if (fromProcess) result[field] = fromProcess
    else if (dayOf(control?.draft?.[field])) result[field] = { date: dayOf(control.draft[field]), source: 'controle' }
    else result[field] = { date: null, source: null }
    result.fromProcess[field] = fromProcess
  }
  return result
}

// Os 4 prazos sobre a data-base: `deadlineDots` (vencimento = regra sobre o ETD) + o que foi registrado. Sem ETD -> []. Controle
// encerrado (ETA anterior a hoje) com prazo sem registro vencido há mais de 30 dias fica 'norecord' ("sem registro").
// -> [{ key, short, label, dueDate, daysLeft, state, doneAt, notApplicable }]
export function deadlinesForControl(control, base, todayKey) {
  const etd = base?.etd?.date
  if (!isValidDateKey(etd)) return []
  const saved = isPlainObject(control?.deadlines) ? control.deadlines : null
  const eta = base?.eta?.date
  const closed = isValidDateKey(eta) && isValidDateKey(todayKey) && eta < todayKey
  return deadlineDots(etd, todayKey, saved, { closed }).map((dot) => {
    const entry = saved?.[dot.key]
    const doneAt = dayOf(entry?.doneAt) || null
    // C7: `auto` ({ event, eventDate }) e `dateFixed` só valem junto com a data de confirmação.
    const auto = doneAt ? readAuto(dot.key, entry?.auto) : null
    return { ...dot, doneAt, notApplicable: entry?.notApplicable === true, auto, dateFixed: auto !== null && entry?.dateFixed === true }
  })
}

// ---------- edições (devolvem um `deadlines` NOVO; entrada intocada; entradas vazias saem do mapa) ----------

// `auto` ({ event, eventDate }) só existe no prazo que tem evento automático e com o evento certo; senão é descartado.
function readAuto(key, auto) {
  if (!isPlainObject(auto)) return null
  const eventDate = dayOf(auto.eventDate)
  if (auto.event !== DEADLINE_AUTO_EVENT_BY_KEY[key] || eventDate === '') return null
  return { event: auto.event, eventDate }
}

// Só `notes` e as 4 chaves de prazo ({ doneAt, notApplicable, auto, dateFixed, autoDismissed }) sobrevivem; tudo do formato antigo
// (data-base gravada, vencimento editado e sua origem) e as entradas vazias saem. Entrada só com `autoDismissed` NÃO some: é o marcador
// de "desfeito" (o automático não volta).
function cleanDeadlines(deadlines) {
  const next = {}
  for (const [key, value] of Object.entries(deadlines)) {
    if (key === 'notes') {
      if (typeof value === 'string' && value.trim() !== '') next.notes = value
    } else if (DEADLINE_KEY_LIST.includes(key)) {
      const entry = {}
      if (dayOf(value?.doneAt)) entry.doneAt = value.doneAt
      if (value?.notApplicable === true) entry.notApplicable = true
      const auto = entry.doneAt ? readAuto(key, value?.auto) : null
      if (auto) {
        entry.auto = auto
        if (value?.dateFixed === true) entry.dateFixed = true
      }
      if (value?.autoDismissed === true) entry.autoDismissed = true
      if (Object.keys(entry).length > 0) next[key] = entry
    }
  }
  return next
}

const copy = (deadlines) => structuredClone(isPlainObject(deadlines) ? deadlines : {})

function editEntry(deadlines, key, mutate) {
  if (!DEADLINE_KEY_LIST.includes(key)) throw new Error('Prazo desconhecido.')
  const next = copy(deadlines)
  next[key] = isPlainObject(next[key]) ? next[key] : {}
  mutate(next[key])
  return cleanDeadlines(next)
}

// Tira do registro automático o que ele tem (doneAt, auto, dateFixed) e grava o marcador "desfeito". Sem `auto` não faz nada.
function dismissEntry(entry) {
  if (!entry.auto) return
  delete entry.doneAt
  delete entry.auto
  delete entry.dateFixed
  entry.autoDismissed = true
}

// Confirmação: `dateKey` marca/muda a data (`doneAt`); null desmarca. Num registro AUTOMÁTICO, mudar a data mantém `auto` e liga
// `dateFixed` (voltar à data do evento desliga), e desmarcar DESFAZ o automático (`autoDismissed`: ele não volta sozinho).
export function setDeadlineDone(deadlines, key, dateKey) {
  if (dateKey !== null && dateKey !== undefined && dateKey !== '' && !isValidDateKey(dateKey)) throw new Error('Data inválida.')
  return editEntry(deadlines, key, (entry) => {
    if (dateKey === null || dateKey === undefined || dateKey === '') {
      if (entry.auto) dismissEntry(entry)
      else delete entry.doneAt
    } else {
      entry.doneAt = dateKey
      if (entry.auto) entry.dateFixed = dateKey !== entry.auto.eventDate
    }
  })
}

// Desfazer o registro automático (o admin desmarcou): remove doneAt e auto e grava `autoDismissed`.
export function dismissAutoDeadline(deadlines, key) {
  return editEntry(deadlines, key, dismissEntry)
}

// Corrigir a data de um registro automático: mantém `auto`, liga `dateFixed` (ou desliga ao voltar à data do evento).
// Sem registro automático, é só a confirmação manual da data.
export function fixAutoDeadlineDate(deadlines, key, dateKey) {
  if (!isValidDateKey(dateKey)) throw new Error('Data inválida.')
  return setDeadlineDone(deadlines, key, dateKey)
}

// Registro automático (C7): preenche `doneAt` + `auto` do prazo, SÓ se ele estiver sem registro (sem data, sem "não se aplica" e sem
// "desfeito"). `eventDate` já vem validada e não futura de quem chama. -> deadlines novo (ou o mesmo objeto se nada muda).
export function applyAutoDeadline(deadlines, key, eventDate) {
  const event = DEADLINE_AUTO_EVENT_BY_KEY[key]
  const entry = isPlainObject(deadlines?.[key]) ? deadlines[key] : {}
  if (!event || !isValidDateKey(eventDate) || entry.doneAt || entry.notApplicable || entry.autoDismissed) return deadlines ?? {}
  return editEntry(deadlines, key, (target) => {
    target.doneAt = eventDate
    target.auto = { event, eventDate }
  })
}

// Confirmação feita pelo admin ("Aconteceu em"): recusa data futura (a regra não sabe a data de hoje; vale só no cliente).
export function confirmDeadline(deadlines, key, dateKey, todayKey) {
  if (isValidDateKey(dateKey) && isValidDateKey(todayKey) && dateKey > todayKey) throw new Error('A data não pode ser futura.')
  return setDeadlineDone(deadlines, key, dateKey)
}

// Observações do processo (`deadlines.notes`, até 500 caracteres, com trim); vazio remove a chave.
export function setDeadlineNotes(deadlines, noteText) {
  const value = text(noteText)
  if (value.length > DEADLINE_NOTES_MAX) throw new Error(`A observação passa de ${DEADLINE_NOTES_MAX} caracteres.`)
  const next = copy(deadlines)
  if (value === '') delete next.notes
  else next.notes = value
  return cleanDeadlines(next)
}

// "dentro do prazo" / "1 dia após o prazo" / "N dias após o prazo" (confirmação em relação ao vencimento). '' se faltar data.
export function describeDelay(doneAt, dueDate) {
  if (!isValidDateKey(doneAt) || !isValidDateKey(dueDate)) return ''
  const late = diffDays(dueDate, doneAt)
  if (late <= 0) return 'dentro do prazo'
  return `${late} ${late === 1 ? 'dia' : 'dias'} após o prazo`
}

// "Não se aplica" (ex.: "-" na planilha). Marcar remove a conclusão; desmarcar volta ao normal.
// Num registro automático, "não se aplica" também o desfaz (`autoDismissed`).
export function setDeadlineNotApplicable(deadlines, key, value) {
  return editEntry(deadlines, key, (entry) => {
    if (value) {
      dismissEntry(entry)
      entry.notApplicable = true
      delete entry.doneAt
    } else delete entry.notApplicable
  })
}

// ---------- aba PRAZOS da planilha ----------

const pad = (number) => String(number).padStart(2, '0')

function readDate(value, dateFromSerial) {
  if (value === undefined || value === null || text(value) === '') return ''
  if (typeof value === 'number') {
    const parts = typeof dateFromSerial === 'function' ? dateFromSerial(value) : null
    if (!parts || !Number.isInteger(parts.y)) return null
    const key = `${parts.y}-${pad(parts.m)}-${pad(parts.d)}`
    return isValidDateKey(key) ? key : null
  }
  const raw = text(value)
  let match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw)
  if (match) {
    const key = `${match[3]}-${match[2]}-${match[1]}`
    return isValidDateKey(key) ? key : null
  }
  match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  return match && isValidDateKey(raw) ? raw : null
}

const headerKey = (value) =>
  normalizeComparableText(text(value))
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()

// Colunas pelo cabeçalho (nas 5 primeiras linhas), tolerando quebra de linha e acento.
function findPrazosColumns(rows) {
  for (let index = 0; index < Math.min(5, rows.length); index += 1) {
    const cells = Array.isArray(rows[index]) ? rows[index].map(headerKey) : []
    const found = {}
    cells.forEach((cell, position) => {
      if (cell === 'PROCESSO' && !('processRef' in found)) found.processRef = position
      else if (cell === 'ETD' && !('etd' in found)) found.etd = position
      else if (cell === 'ETA' && !('eta' in found)) found.eta = position
      else if (cell.startsWith('APROV BL') && !('blApproval' in found)) found.blApproval = position
      else if (cell.startsWith('APROV INV') && !('invPck' in found)) found.invPck = position
      else if (cell.startsWith('DOCS') && !('insuranceDocs' in found)) found.insuranceDocs = position
      else if (cell.startsWith('PREP') && !('cargoReport' in found)) found.cargoReport = position
      else if (cell.startsWith('OBSERVA') && !('notes' in found)) found.notes = position
    })
    if ('processRef' in found && 'etd' in found) return { headerIndex: index, columns: found }
  }
  return null
}

// Matriz da aba PRAZOS -> linhas { processRef, etd, eta, due: { <prazo>: 'AAAA-MM-DD' | 'na' | '' }, rowNumber }. Data ilegível
// vira '' (e conta em `warnings`); "-" vira 'na'. Linha sem processo é descartada (contada).
// -> { rows, warnings: [{ code, rowNumber }], stats: { rows, withoutProcess } }
export function parsePrazosSheet(matrix, { dateFromSerial } = {}) {
  const lines = Array.isArray(matrix) ? matrix : []
  const header = findPrazosColumns(lines)
  if (!header) throw new Error('Não achei o cabeçalho da aba PRAZOS (PROCESSO e ETD) nas 5 primeiras linhas.')
  const { headerIndex, columns } = header
  const rows = []
  const warnings = []
  const stats = { rows: 0, withoutProcess: 0 }
  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    const line = lines[index]
    if (!Array.isArray(line) || line.every((cell) => text(cell) === '')) continue
    stats.rows += 1
    const rowNumber = index + 1
    const processRef = text(line[columns.processRef])
    if (processRef === '') {
      stats.withoutProcess += 1
      continue
    }
    const read = (position, code) => {
      if (position === undefined) return ''
      const value = line[position]
      if (text(value) === '-') return 'na'
      const date = readDate(value, dateFromSerial)
      if (date === null) {
        warnings.push({ code, rowNumber })
        return ''
      }
      return date
    }
    const due = {}
    for (const key of DEADLINE_KEY_LIST) due[key] = read(columns[key], 'data_prazo_invalida')
    const etd = read(columns.etd, 'data_etd_invalida')
    const eta = read(columns.eta, 'data_eta_invalida')
    const notes = columns.notes === undefined ? '' : text(line[columns.notes]).slice(0, DEADLINE_NOTES_MAX)
    rows.push({ processRef, etd: etd === 'na' ? '' : etd, eta: eta === 'na' ? '' : eta, due, notes, rowNumber })
  }
  return { rows, warnings, stats }
}

// Casa cada linha com UM controle vinculado (candidato único pelo `processRef`, sem acento nem caixa). Controle histórico e
// linha sem controle só entram na contagem. -> { matched: [{ row, control }], historic, noControl, ambiguous }
export function matchPrazosToControls(rows, controls) {
  const list = Array.isArray(controls) ? controls : []
  const norm = (value) => normalizeComparableText(text(value)).trim()
  const result = { matched: [], historic: 0, noControl: 0, ambiguous: 0 }
  for (const row of Array.isArray(rows) ? rows : []) {
    const wanted = norm(row.processRef)
    const same = list.filter((control) => norm(control.processRef) === wanted)
    const linked = same.filter((control) => !isHistoricControl(control))
    if (linked.length === 1 && same.length === 1) result.matched.push({ row, control: linked[0] })
    else if (linked.length > 1 || (linked.length === 1 && same.length > 1)) result.ambiguous += 1
    else if (same.length > 0) result.historic += 1
    else result.noControl += 1
  }
  return result
}

// Mescla uma linha da planilha num `deadlines`, SÓ onde está vazio (nunca troca confirmação já registrada, "não se aplica" nem
// observação). As 4 colunas de prazo são a DATA EM QUE O DOCUMENTO FOI CONFIRMADO (P-C5-13): entram como `doneAt`; "-" vira "não
// se aplica"; data futura fica de fora, com o aviso 'data-futura' (só confere com `todayKey`); OBSERVAÇÕES entra em `deadlines.notes`
// só se estiver vazio. ETD e ETA da planilha NÃO são gravados: `datesDiffer` só diz se diferem de Chegadas (a prévia conta; vale
// Chegadas). Idempotente. `base` = `resolveDeadlineBase` do controle.
// -> { deadlines, changed, doneChanged, naChanged, notesChanged, datesDiffer, warnings: [{ code: 'data-futura', key }] }
export function mergeImportedDeadlines(deadlines, row, base, { todayKey = '' } = {}) {
  let next = copy(deadlines)
  let doneChanged = 0
  let naChanged = 0
  let notesChanged = 0
  const warnings = []

  for (const rule of CONTROL_DEADLINES) {
    const wanted = row?.due?.[rule.key]
    const entry = isPlainObject(next[rule.key]) ? next[rule.key] : {}
    if (!wanted || entry.notApplicable || entry.doneAt) continue
    if (wanted === 'na') {
      next = setDeadlineNotApplicable(next, rule.key, true)
      naChanged += 1
    } else if (isValidDateKey(wanted)) {
      if (isValidDateKey(todayKey) && wanted > todayKey) {
        warnings.push({ code: 'data-futura', key: rule.key })
        continue
      }
      next = setDeadlineDone(next, rule.key, wanted)
      doneChanged += 1
    }
  }

  const importedNotes = text(row?.notes).slice(0, DEADLINE_NOTES_MAX)
  if (importedNotes !== '' && text(next.notes) === '') {
    next = setDeadlineNotes(next, importedNotes)
    notesChanged += 1
  }
  const datesDiffer = DATE_FIELDS.some((field) => {
    const wanted = dayOf(row?.[field])
    return wanted !== '' && wanted !== (base?.fromProcess?.[field]?.date ?? null)
  })
  const changed = doneChanged + naChanged + notesChanged > 0
  return { deadlines: changed ? next : deadlines ?? {}, changed, doneChanged, naChanged, notesChanged, datesDiffer, warnings }
}

// "dd/mm/aaaa · em N dias" / "há N dias" / "hoje".
export function describeDue(daysLeft) {
  if (daysLeft === null || daysLeft === undefined) return ''
  if (daysLeft === 0) return 'hoje'
  return daysLeft > 0 ? `em ${daysLeft} ${daysLeft === 1 ? 'dia' : 'dias'}` : `há ${-daysLeft} ${daysLeft === -1 ? 'dia' : 'dias'}`
}
