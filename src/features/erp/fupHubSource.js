// Fonte "ADMB Hub" do modal "Importar do DBCorp" (contrato `ErpSource`, `inputKind: 'request'`) - modulo PURO:
// as leituras do servidor entram por injecao (`createFupHubSource`), a pagina liga o repositorio real. Aqui nao ha
// rede nem Firebase: datas saem do TEXTO 'YYYY-MM-DD HH:mm:ss' (Brasília) já gravado pelo servidor. O relógio entra
// por injeção (`now`) e só serve ao aviso de dado desatualizado; a hora de Brasília vem de `Intl` com o fuso
// explícito (nunca o fuso do navegador, nunca `toISOString()`).
//
// O carimbo mostrado é o do DADO do DBCorp (`lastGoodHubSyncedAt`, intradiário: o Hub sincroniza a cada 5 min, de 07:03
// às 18:08 (seg-sex), e o Portal confere a cada 5 min; o aviso de dado desatualizado só dispara após 30 min); sem ele (meta antigo), a carga da madrugada (`lastGoodAsOf`).
//
// `load()` junta as linhas ativas do Hub (`erpFupItems`) com as da ultima planilha (`erpFupPlanilha`, so' para o
// STATUS manual e como 2a fonte) via `mergeFupRows` e entrega `looseRows` canonicas: o resto do pipeline
// (normalizacao, agrupamento, casamento, guarda de STATUS) e' o MESMO da planilha.
//
// `refresh({ forceDrop })` pede ao servidor a leitura do Hub ("Atualizar agora") e devolve o resultado ja
// interpretado: { status, message, asOf, counts }. `forceDrop` so' vai ao servidor quando for exatamente `true`
// (o modal so' o envia depois da confirmacao explicita do admin).
import { makeErpWarning } from './erpText.js'
import { FUP_SOURCE_PRECEDENCE, formatFupAsOf, mergeFupRows } from './fupSourcePrecedence.js'

export const FUP_HUB_SOURCE_ID = 'dbcorp-hub'
export const FUP_HUB_SOURCE_LABEL = 'ADMB Hub (DBCorp)'

const NOT_LOADED_MESSAGE =
  'O ADMB Hub ainda não gravou nenhuma carga no Portal. Use "Atualizar agora" ou aguarde a próxima rodada.'

// Motivo (codigo curto do aborto do servidor) -> texto para o admin.
const ABORT_REASONS = {
  queda_itens: 'queda de mais de 20% nos itens ativos em relação à última carga gravada',
  lista_vazia: 'o Hub devolveu uma lista vazia',
  item_repetido: 'o Hub devolveu itens repetidos',
  financeiro_vazio: 'o financeiro do Hub veio vazio',
  financeiro_repetido: 'o financeiro do Hub veio com itens repetidos',
  colunas_divergentes: 'as colunas do Hub mudaram',
  conexao_falhou: 'não foi possível conectar ao Hub',
  consulta_falhou: 'a consulta ao Hub falhou',
  leitura_falhou: 'não foi possível ler o Hub',
  conexao_invalida: 'a conexão com o Hub não está configurada',
  asof_ausente: 'o Hub não informou a data da carga',
}

const ABORT_PREFIX = 'abortado:'

// Aviso de dado desatualizado (só no intradiário): mais de 30 min sem leitura confirmada, dentro da janela útil
// (seg-sex, de 07:35 = 1ª rodada do Hub 07:03 + 30 min, a 18:40 = última 18:08 + 30 min).
export const FUP_HUB_STALE_AFTER_MS = 30 * 60 * 1000
const STALE_WINDOW_START_MINUTES = 7 * 60 + 35
const STALE_WINDOW_END_MINUTES = 18 * 60 + 40
const WEEKDAYS = new Set(['Mon', 'Tue', 'Wed', 'Thu', 'Fri'])

const brasiliaClock = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Sao_Paulo',
  hourCycle: 'h23',
  weekday: 'short',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

// `date` -> relógio de parede de Brasília { weekday, minutes, utcMs } (utcMs = esse relógio lido como UTC, só para subtrair).
function readBrasiliaClock(date) {
  if (typeof date?.getTime !== 'function' || Number.isNaN(date.getTime())) return null
  const parts = Object.fromEntries(brasiliaClock.formatToParts(date).map((part) => [part.type, part.value]))
  const [year, month, day, hour, minute, second] = ['year', 'month', 'day', 'hour', 'minute', 'second'].map((key) =>
    Number(parts[key])
  )
  if (![year, month, day, hour, minute, second].every(Number.isFinite)) return null
  return {
    weekday: parts.weekday,
    minutes: hour * 60 + minute,
    utcMs: Date.UTC(year, month - 1, day, hour, minute, second),
  }
}

const STAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/

// 'YYYY-MM-DD HH:mm:ss' (Brasília) -> ms (só para subtrair do relógio de Brasília acima), ou null.
function stampToMs(stamp) {
  const match = STAMP_PATTERN.exec(stamp)
  if (!match) return null
  const [year, month, day, hour, minute, second] = match.slice(1).map((value) => Number(value ?? 0))
  return Date.UTC(year, month - 1, day, hour, minute, second)
}

// Dado do DBCorp sem atualização há mais de 30 min, em dia útil dentro da janela? `lastGoodHubSyncedAt` vazio
// (meta legado) ou ilegível: sem aviso.
function isDataStale(lastGoodHubSyncedAt, now) {
  const lastMs = stampToMs(lastGoodHubSyncedAt)
  const clock = readBrasiliaClock(now())
  if (lastMs === null || clock === null) return false
  if (!WEEKDAYS.has(clock.weekday)) return false
  if (clock.minutes < STALE_WINDOW_START_MINUTES || clock.minutes > STALE_WINDOW_END_MINUTES) return false
  return clock.utcMs - lastMs > FUP_HUB_STALE_AFTER_MS
}

export function describeFupAbortReason(code) {
  const text = typeof code === 'string' ? code : ''
  return Object.prototype.hasOwnProperty.call(ABORT_REASONS, text) ? ABORT_REASONS[text] : 'motivo não identificado'
}

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

// "dados do DBCorp de dd/mm/aaaa hh:mm" (nunca "Invalid Date"/"undefined").
function dataLabel(stamp) {
  return `dados do DBCorp de ${stamp}`
}

// "mantendo os dados do DBCorp de dd/mm/aaaa hh:mm" ou, sem data válida, "mantendo os dados anteriores".
function keepingLabel(stamp) {
  return stamp ? `mantendo os ${dataLabel(stamp)}` : 'mantendo os dados anteriores'
}

// Meta tolerante: `erpFupSync/latest` pode ter so' o campo da trava (antes da 1a rodada) ou faltar campos.
function readMeta(meta) {
  const source = meta && typeof meta === 'object' ? meta : {}
  const lastGoodAsOf = text(source.lastGoodAsOf)
  const lastGoodHubSyncedAt = text(source.lastGoodHubSyncedAt)
  // Carimbo do dado: a leitura do Hub (intradiário); meta antigo (sem ela) usa a carga da madrugada.
  const reference = lastGoodHubSyncedAt || lastGoodAsOf
  const outcome = text(source.outcome)
  return {
    lastGoodAsOf,
    lastGoodHubSyncedAt,
    reference,
    stamp: formatFupAsOf(reference),
    hubStatus: text(source.hubStatus),
    hubReason: text(source.hubReason),
    outcome,
    abortCode: outcome.startsWith(ABORT_PREFIX) ? outcome.slice(ABORT_PREFIX.length) : '',
  }
}

// Avisos do Hub: rodada do Hub com falha (mantem a ultima carga boa) e/ou atualizacao nossa abortada.
function buildHubNotices(info, now) {
  const notices = []
  const keeping = keepingLabel(info.stamp)
  if (info.hubStatus !== '' && info.hubStatus !== 'ok') {
    const reason = info.hubReason !== '' ? ` (${info.hubReason})` : ''
    notices.push({
      code: 'hub_rodada_falhou',
      message: `Última rodada do Hub falhou${reason}: ${keeping}.`,
    })
  }
  if (info.abortCode !== '') {
    notices.push({
      code: 'hub_atualizacao_abortada',
      message: `Última atualização do Hub não foi gravada (${describeFupAbortReason(info.abortCode)}): ${keeping}.`,
    })
  }
  if (isDataStale(info.lastGoodHubSyncedAt, now)) {
    notices.push({
      code: 'hub_dados_desatualizados',
      message: `Os dados do DBCorp estão sem atualização há mais de 30 minutos (última leitura: ${formatFupAsOf(info.lastGoodHubSyncedAt)}).`,
    })
  }
  return notices
}

// Resultado do servidor -> { status, message, asOf, counts } (a data exibida é `dataAsOf`, com `asOf` de fallback)
//   status: updated | unchanged | hub_failed | needs_confirmation | aborted | busy
// `needs_confirmation` = so' a queda de itens (unica guarda que o admin pode ignorar com `forceDrop`).
export function interpretFupRefresh(result) {
  const outcome = text(result?.outcome)
  const asOf = text(result?.asOf)
  const counts = result?.counts && typeof result.counts === 'object' ? result.counts : null
  const stamp = formatFupAsOf(text(result?.dataAsOf)) || formatFupAsOf(asOf)
  const done = (status, message) => ({ status, message, asOf, counts })

  if (outcome === 'gravado') {
    return done('updated', stamp ? `ADMB Hub atualizado: ${dataLabel(stamp)}.` : 'ADMB Hub atualizado.')
  }
  if (outcome === 'sem_mudanca') {
    return done(
      'unchanged',
      stamp
        ? `Nada mudou no DBCorp desde a última leitura (dados de ${stamp}).`
        : 'Nada mudou no DBCorp desde a última leitura.'
    )
  }
  if (outcome === 'hub_falhou') {
    return done('hub_failed', 'A última rodada do Hub falhou: mantendo os últimos dados gravados no Portal.')
  }
  if (outcome === 'em_andamento') {
    return done('busy', 'Outra atualização do Hub está em andamento. Aguarde alguns segundos e tente de novo.')
  }
  if (outcome.startsWith(ABORT_PREFIX)) {
    const code = outcome.slice(ABORT_PREFIX.length)
    if (code === 'queda_itens') {
      return done(
        'needs_confirmation',
        `A atualização foi interrompida: ${describeFupAbortReason(code)}.`
      )
    }
    return done('aborted', `A atualização do Hub foi interrompida: ${describeFupAbortReason(code)}.`)
  }
  return done('aborted', 'A atualização do Hub terminou de um jeito inesperado. Nada foi gravado.')
}

// deps: { loadMeta, loadHubRows, loadPlanilha, refresh, precedence? }
//   loadMeta()       -> meta de `erpFupSync/latest` | null
//   loadHubRows()    -> linhas ATIVAS do Hub (looseRows canonicas)
//   loadPlanilha()   -> { rows, asOf } da ultima planilha (linhas ativas)
//   refresh(options) -> { outcome, asOf, dataAsOf, counts } da callable de atualizacao
//   now()            -> Date (opcional; padrão `new Date()`): só para o aviso de dado desatualizado
export function createFupHubSource({
  loadMeta,
  loadHubRows,
  loadPlanilha,
  refresh,
  precedence = FUP_SOURCE_PRECEDENCE,
  now = () => new Date(),
}) {
  return {
    id: FUP_HUB_SOURCE_ID,
    label: FUP_HUB_SOURCE_LABEL,
    inputKind: 'request',

    async load() {
      const info = readMeta(await loadMeta())
      if (info.reference === '') throw new Error(NOT_LOADED_MESSAGE)

      const [hubRows, planilha] = await Promise.all([loadHubRows(), loadPlanilha()])
      const merged = mergeFupRows({
        hubRows,
        hubAsOf: info.reference,
        planilhaRows: planilha?.rows,
        planilhaAsOf: planilha?.asOf,
        precedence,
      })
      const notices = buildHubNotices(info, now)

      return {
        rows: merged.rows,
        warnings: [...notices.map((notice) => makeErpWarning(notice.code, notice.message)), ...merged.warnings],
        meta: {
          fetchedAt: info.reference,
          fileName: info.stamp ? `ADMB Hub - dados de ${info.stamp}` : 'ADMB Hub',
          rowCount: merged.rows.length,
          // Para o modal (selo e aviso): so' texto pronto, nada a formatar na tela.
          hub: { stamp: info.stamp, notices: notices.map((notice) => notice.message) },
        },
      }
    },

    async refresh({ forceDrop = false } = {}) {
      return interpretFupRefresh(await refresh({ forceDrop: forceDrop === true }))
    },
  }
}
