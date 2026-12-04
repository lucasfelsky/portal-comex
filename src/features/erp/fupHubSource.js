// Fonte "ADMB Hub" do modal "Importar do DBCorp" (contrato `ErpSource`, `inputKind: 'request'`) - modulo PURO:
// as leituras do servidor entram por injecao (`createFupHubSource`), a pagina liga o repositorio real. Aqui nao ha
// rede, Firebase, relogio nem `Date`: datas saem do TEXTO 'YYYY-MM-DD HH:mm:ss' (Brasilia) ja gravado pelo servidor.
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
export const FUP_HUB_SOURCE_LABEL = 'ADMB Hub (DBCorp D-1)'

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

export function describeFupAbortReason(code) {
  const text = typeof code === 'string' ? code : ''
  return Object.prototype.hasOwnProperty.call(ABORT_REASONS, text) ? ABORT_REASONS[text] : 'motivo não identificado'
}

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

// "carga de dd/mm/aaaa hh:mm" ou, sem data valida, "carga anterior" (nunca "Invalid Date"/"undefined").
function loadLabel(stamp) {
  return stamp ? `carga de ${stamp}` : 'carga anterior'
}

// Meta tolerante: `erpFupSync/latest` pode ter so' o campo da trava (antes da 1a rodada) ou faltar campos.
function readMeta(meta) {
  const source = meta && typeof meta === 'object' ? meta : {}
  const lastGoodAsOf = text(source.lastGoodAsOf)
  const outcome = text(source.outcome)
  return {
    lastGoodAsOf,
    stamp: formatFupAsOf(lastGoodAsOf),
    hubStatus: text(source.hubStatus),
    hubReason: text(source.hubReason),
    outcome,
    abortCode: outcome.startsWith(ABORT_PREFIX) ? outcome.slice(ABORT_PREFIX.length) : '',
  }
}

// Avisos do Hub: rodada do Hub com falha (mantem a ultima carga boa) e/ou atualizacao nossa abortada.
function buildHubNotices(info) {
  const notices = []
  const keeping = `mantendo a ${loadLabel(info.stamp)}`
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
  return notices
}

// Resultado do servidor -> { status, message, asOf, counts }
//   status: updated | unchanged | hub_failed | needs_confirmation | aborted | busy
// `needs_confirmation` = so' a queda de itens (unica guarda que o admin pode ignorar com `forceDrop`).
export function interpretFupRefresh(result) {
  const outcome = text(result?.outcome)
  const asOf = text(result?.asOf)
  const counts = result?.counts && typeof result.counts === 'object' ? result.counts : null
  const stamp = formatFupAsOf(asOf)
  const done = (status, message) => ({ status, message, asOf, counts })

  if (outcome === 'gravado') {
    return done('updated', stamp ? `ADMB Hub atualizado: ${loadLabel(stamp)}.` : 'ADMB Hub atualizado.')
  }
  if (outcome === 'sem_mudanca') {
    return done('unchanged', stamp ? `O Hub não tem carga nova (última: ${stamp}).` : 'O Hub não tem carga nova.')
  }
  if (outcome === 'hub_falhou') {
    return done('hub_failed', 'A última rodada do Hub falhou: mantendo a última carga gravada no Portal.')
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
//   refresh(options) -> { outcome, asOf, counts } da callable de atualizacao
export function createFupHubSource({ loadMeta, loadHubRows, loadPlanilha, refresh, precedence = FUP_SOURCE_PRECEDENCE }) {
  return {
    id: FUP_HUB_SOURCE_ID,
    label: FUP_HUB_SOURCE_LABEL,
    inputKind: 'request',

    async load() {
      const info = readMeta(await loadMeta())
      if (info.lastGoodAsOf === '') throw new Error(NOT_LOADED_MESSAGE)

      const [hubRows, planilha] = await Promise.all([loadHubRows(), loadPlanilha()])
      const merged = mergeFupRows({
        hubRows,
        hubAsOf: info.lastGoodAsOf,
        planilhaRows: planilha?.rows,
        planilhaAsOf: planilha?.asOf,
        precedence,
      })
      const notices = buildHubNotices(info)

      return {
        rows: merged.rows,
        warnings: [...notices.map((notice) => makeErpWarning(notice.code, notice.message)), ...merged.warnings],
        meta: {
          fetchedAt: info.lastGoodAsOf,
          fileName: info.stamp ? `ADMB Hub - carga ${info.stamp}` : 'ADMB Hub',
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
