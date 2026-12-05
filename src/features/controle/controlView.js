// Helpers PUROS das telas do Controle (C2): formatos pt-BR, grupo/status da lista, pontos de prazo e rótulos.
import { normalizeComparableText } from '../processes/processStatus'
import { isPrevisionControl } from './controlModel'
import { isValidDateKey } from './controlTariffs'

// Número no padrão pt-BR com `digits` casas fixas (1.234,50 · 5,5000 · 0,125). Inválido -> '–'.
export function formatNumber(value, digits = 2) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '–'
  return value.toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

export function formatBrl(value, digits = 2) {
  const text = formatNumber(value, digits)
  return text === '–' ? text : `R$ ${text}`
}

export function formatUsd(value, digits = 2) {
  const text = formatNumber(value, digits)
  return text === '–' ? text : `US$ ${text}`
}

// 'YYYY-MM-DD' -> 'dd/mm' e 'dd/mm/aaaa' (montado à mão, sem Date e sem fuso). Inválido -> '–'.
export function formatDayMonth(dateKey) {
  return isValidDateKey(dateKey) ? `${dateKey.slice(8, 10)}/${dateKey.slice(5, 7)}` : '–'
}

export function formatDate(dateKey) {
  return isValidDateKey(dateKey) ? `${dateKey.slice(8, 10)}/${dateKey.slice(5, 7)}/${dateKey.slice(0, 4)}` : '–'
}

const KIND_LABELS = { FCL: 'FCL', LCL: 'LCL', CONSOLIDADO: 'Consolidado', AEREO: 'Aéreo' }

export function kindLabel(kind) {
  return KIND_LABELS[kind] ?? String(kind ?? '')
}

export function kindTone(kind) {
  if (kind === 'AEREO') return 'warn'
  if (kind === 'CONSOLIDADO') return 'ok'
  return 'info'
}

const PARTICLES = new Set(['de', 'da', 'do', 'das', 'dos', 'e'])

export function podLabel(pod) {
  const text = String(pod ?? '').trim()
  if (text === '') return '–'
  const key = text.toUpperCase()
  if (key === 'ITAPOA' || key === 'ITAPOÁ') return 'Itapoá'
  // NVT e Navegantes são o mesmo porto: um rótulo só (corte por porto das Análises e lista).
  if (key === 'NVT' || key === 'NAVEGANTES') return 'Navegantes (NVT)'
  // Cada palavra com inicial maiúscula, menos as partículas ("Barra do Rio", "Porto de Santos").
  return text
    .toLowerCase()
    .split(/\s+/)
    .map((word, index) => (index > 0 && PARTICLES.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ')
}

function utcDay(dateKey) {
  if (!isValidDateKey(dateKey)) return null
  const [year, month, day] = dateKey.split('-').map(Number)
  return Date.UTC(year, month - 1, day) / 86400000
}

// Dias de `fromKey` até `toKey` (to - from). null se alguma data for inválida.
export function diffDays(fromKey, toKey) {
  const from = utcDay(fromKey)
  const to = utcDay(toKey)
  return from === null || to === null ? null : to - from
}

export function addDays(dateKey, amount) {
  const day = utcDay(dateKey)
  if (day === null) return null
  const date = new Date((day + amount) * 86400000)
  const pad = (number) => String(number).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
}

// Grupo da lista: Previsão (sem processo) -> previsão; sem ETD -> prévia; ETA anterior a hoje -> encerrados; senão em andamento.
export function controlGroup(control, todayKey) {
  if (isPrevisionControl(control)) return 'previsao'
  const etd = control?.draft?.etd
  const eta = control?.draft?.eta
  if (!isValidDateKey(etd)) return 'previa'
  const toEta = diffDays(todayKey, eta)
  if (toEta !== null && toEta < 0) return 'encerrados'
  return 'andamento'
}

// Selo "Chegadas" da lista. -> { text, tone }
export function controlStatus(control, todayKey) {
  if (isPrevisionControl(control)) return { text: 'Previsão', tone: 'ok' }
  const etd = control?.draft?.etd
  const eta = control?.draft?.eta
  if (!isValidDateKey(etd)) return { text: 'Prévia, sem ETD', tone: '' }
  if (diffDays(todayKey, etd) > 0) return { text: 'Aguardando embarque', tone: 'info' }
  const toEta = diffDays(todayKey, eta)
  if (toEta !== null && toEta >= 0) return { text: 'Em trânsito', tone: 'info' }
  return { text: 'Encerrado', tone: 'ok' }
}

// Os 4 prazos (decisão 7): BL antes do ETD, INV/PCK e seguro 1 semana depois, relatório 2 semanas depois.
export const CONTROL_DEADLINES = [
  { key: 'blApproval', short: 'BL', label: 'Aprovar o BL antes do ETD', offset: -1 },
  { key: 'invPck', short: 'INV', label: 'Aprovar INV e PCK até 1 semana após o embarque', offset: 7 },
  { key: 'insuranceDocs', short: 'SEG', label: 'Documentos para o seguro até 1 semana após o embarque', offset: 7 },
  { key: 'cargoReport', short: 'REL', label: 'Preparar o Relatório de Carga até 2 semanas após o embarque', offset: 14 },
]

const SOON_DAYS = 3
// Controle encerrado: prazo sem registro vencido há mais de 30 dias fica "sem registro" (nunca concluído presumido).
export const NORECORD_AFTER_DAYS = 30

// -> [{ key, short, label, dueDate, daysLeft, state }] com state 'na' (não se aplica) | 'done' (`doneAt` registrado) | 'late' |
// 'soon' | 'norecord' (só com `closed`: sem registro e vencido há mais de 30 dias) | ''. O vencimento é SEMPRE a regra sobre o ETD
// (decisão P-C5-15); só `doneAt` e `notApplicable` de `deadlines` entram, e nada é presumido concluído (P-C5-14).
// Sem ETD válido -> [].
export function deadlineDots(etd, todayKey, deadlines, { closed = false } = {}) {
  if (!isValidDateKey(etd)) return []
  return CONTROL_DEADLINES.map((deadline) => {
    const saved = deadlines?.[deadline.key]
    const dueDate = addDays(etd, deadline.offset)
    const daysLeft = diffDays(todayKey, dueDate)
    let state = ''
    if (saved?.notApplicable) state = 'na'
    else if (saved?.doneAt) state = 'done'
    else if (closed && daysLeft !== null && daysLeft < -NORECORD_AFTER_DAYS) state = 'norecord'
    else if (daysLeft !== null && daysLeft < 0) state = 'late'
    else if (daysLeft !== null && daysLeft <= SOON_DAYS) state = 'soon'
    return { key: deadline.key, short: deadline.short, label: deadline.label, dueDate, daysLeft, state }
  })
}

// Rótulos das linhas de custo operacional, com acento. Chave = rótulo normalizado (sem acento, minúsculo).
const OPERATIONAL_LABELS = {
  'frete maritimo': 'Frete marítimo',
  'thc destino (capatazia)': 'THC destino (capatazia)',
  'isps (destino)': 'ISPS (destino)',
  'liberacao bl (destino)': 'Liberação do BL (destino)',
  'liberacao de bl': 'Liberação do BL',
  desconsolidacao: 'Desconsolidação',
  'ser e psi': 'SER e PSI',
  trs: 'TRS',
  'logistic fee': 'Logistic fee',
  'protection fee': 'Protection fee',
  bunker: 'Bunker',
  'equipment fee': 'Equipment fee',
  eff: 'EFF',
  'drop off': 'Drop off',
  'equipament management fee': 'Equipment management fee',
  'equipment management fee': 'Equipment management fee',
  'seguro internacional': 'Seguro internacional',
  'iof (3,5%)': 'IOF (3,5%)',
  iof: 'IOF',
  desova: 'Desova',
  handling: 'Handling',
  'telex release': 'Telex release',
  'courier fee': 'Courier fee',
}

// Rótulo fora do catálogo aparece como está gravado.
export function operationalLineLabel(key, label) {
  const raw = String(label || key || '').trim()
  return OPERATIONAL_LABELS[normalizeComparableText(raw).trim()] ?? raw
}

// POs distintas dos itens ("17 POs · 21 itens").
export function distinctPoCount(items) {
  return new Set((items ?? []).map((item) => String(item?.po ?? '').trim()).filter(Boolean)).size
}

// Percentual sem zeros à direita desnecessários (0,5 · 1,234 · 9).
export function formatPct(value) {
  return typeof value === 'number' && Number.isFinite(value)
    ? value.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 3 })
    : '–'
}
