import { isValidDateKey } from './controlTariffs'
import { deadlinesForControl, isHistoricControl, resolveDeadlineBase } from './controlDeadlines'
import { PRAZOS_DOCS, prazosGroupOf } from './prazosBoard'

// Planilha PRAZOS (C5.5): linhas e cabeçalhos da exportação, módulo PURO. As 8 colunas são as da aba PRAZOS da planilha real
// (cabeçalhos com quebra de linha). D:G = data em que o documento foi CONFIRMADO (`doneAt`); "-" = não se aplica; em BRANCO = sem
// registro (pendente ou "sem registro"): nunca uma data presumida (P-C5-14).

export const PRAZOS_SHEET_HEADERS = [
  'PROCESSO',
  'ETD',
  'ETA',
  'Aprov. BL\nAntes do ETD',
  'Aprov. INV e PCK\nAté 1 Sem. após emb.',
  'Docs p/ seguro\nAté 1 Sem. após emb.',
  'Prep. Relat. De Carga\nAté 2 Sem. após emb.',
  'OBSERVAÇÕES',
]

export const PRAZOS_SCOPES = ['andamento', 'todos']

// Serial de data do Excel (dias desde 1899-12-30, o calendário de 1900 do Excel). Montado com Date.UTC (nunca toISOString).
// '1900-03-01' -> 61; '2026-01-01' -> 46023; '2026-12-31' -> 46387. Data inválida -> null.
export function dateKeyToExcelSerial(dateKey) {
  if (typeof dateKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null
  const [year, month, day] = dateKey.split('-').map(Number)
  const utc = Date.UTC(year, month - 1, day)
  const check = new Date(utc)
  // data de calendário real (rejeita 2026-02-30); o ano não é limitado (a data-base do Controle só usa 2000-2099)
  if (year < 1900 || check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null
  return Math.round((utc - Date.UTC(1899, 11, 30)) / 86400000)
}

export function prazosFileName(todayKey) {
  return `PRAZOS-${todayKey}.xlsx`
}

function lookup(collection, id) {
  return (collection instanceof Map ? collection.get(id) : collection?.[id]) ?? null
}

// -> [{ controlId, processRef, etd, eta, cells: [4 x ('AAAA-MM-DD' | '-' | '')], notes }] por ordem de ETD e depois processRef.
// scope 'andamento': controles vinculados em andamento (ETA não anterior a hoje). scope 'todos': vinculados e históricos com ETD
// resolvido no ano de `todayKey` ("Todos os controles de AAAA"). Sem ETD resolvido o controle fica de fora.
export function buildPrazosSheetRows(controls, { processesById, todayKey, scope = 'andamento' } = {}) {
  const year = String(todayKey ?? '').slice(0, 4)
  const rows = []
  for (const control of Array.isArray(controls) ? controls : []) {
    const historic = isHistoricControl(control)
    const base = resolveDeadlineBase(control, { process: lookup(processesById, control.processId) })
    const etd = base.etd.date
    if (!isValidDateKey(etd)) continue
    if (scope === 'andamento') {
      if (historic || prazosGroupOf(base, todayKey) !== 'andamento') continue
    } else if (etd.slice(0, 4) !== year) continue

    const entries = new Map(deadlinesForControl(control, base, todayKey).map((entry) => [entry.key, entry]))
    const cells = PRAZOS_DOCS.map((doc) => {
      const entry = entries.get(doc.key)
      if (!entry) return ''
      if (entry.notApplicable) return '-'
      return entry.doneAt ?? ''
    })
    const notes = typeof control.deadlines?.notes === 'string' ? control.deadlines.notes : ''
    rows.push({ controlId: control.id, processRef: String(control.processRef ?? ''), etd, eta: base.eta.date ?? '', cells, notes })
  }
  return rows.sort((a, b) => a.etd.localeCompare(b.etd) || a.processRef.localeCompare(b.processRef))
}

// Datas confirmadas (D:G com data) das linhas: serve para o "N datas confirmadas em M processos" do painel.
export function countConfirmedDates(rows) {
  return rows.reduce((total, row) => total + row.cells.filter((cell) => cell !== '' && cell !== '-').length, 0)
}
