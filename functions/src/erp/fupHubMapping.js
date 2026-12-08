// Leitura da FUP pelo ADMB Hub (Supabase) - modulo PURO (sem rede, sem SDK, sem relogio).
//
// O Portal le SO' 3 views do schema `comex`, no servidor, com um papel somente leitura:
//   - `comex.vw_fup`            operacional, sem valores (55 colunas; aqui lemos so' as 28 canonicas);
//   - `comex.vw_fup_financeiro` 19 colunas financeiras (so' admin, nunca no operacional);
//   - `comex.vw_fup_sync`       1 linha: carga da DBCorp usada + resultado da ultima rodada do Hub.
// Mais uma consulta leve de IMPRESSÃO DIGITAL (contagem + md5 das duas views, calculados no Postgres, 1 linha):
// é o critério que diz se a rodada intradiária precisa ler os itens (ver `fupHubSync.js`).
//
// Regras de tipo (o driver `pg` entrega `date`/`timestamp` como `Date` e `numeric`/`bigint` como string):
//   - datas e timestamps saem do SELECT com `::text` e NUNCA viram `Date` aqui (bug BRT, dia anterior);
//   - timestamp sem fuso da carga = horario de Brasilia; os `timestamptz` da vw_fup_sync sao convertidos
//     para Brasilia no proprio SELECT (`AT TIME ZONE`, uma expressao, nao um `SET`: o pooler nao aceita `SET`);
//   - `numeric` vira `Number()` explicito (um ponto decimal nunca passa por `parseQuantityKg`, que o leria como milhar);
//   - IPI e II chegam em PERCENTUAL (3.25) e o resto do Portal usa FRACAO (0.0325): dividimos por 100 aqui.
//
// Consultas sem parametro e sem `SET` (pooler em modo transacao). Nunca `SELECT *`.
// Nada de host, usuario, senha ou URL de conexao neste arquivo: isso vive so' no Secret Manager.

export const FUP_HUB_VIEWS = Object.freeze({
  operational: 'comex.vw_fup',
  finance: 'comex.vw_fup_financeiro',
  sync: 'comex.vw_fup_sync',
})

// kind: text | id | date | number | percent
//   id      bigint -> string de digitos (nunca Number: o id e' chave de documento);
//   date    `date` do Postgres -> 'YYYY-MM-DD';
//   number  `numeric`/`int` -> number (ou '' quando nulo);
//   percent `numeric` em percentual -> fracao (divide por 100 sem ruido de ponto flutuante).
// `key` = chave canonica do `ErpItemRow` (`src/features/erp/dbcorpColumns.js`). Sem `status` (manual, vem da planilha)
// e sem `qtd_kg` (a quantidade e' `qtd`).
const OPERATIONAL_COLUMN_LIST = [
  { hub: 'item_ped_cp_id', key: 'itemId', kind: 'id' },
  { hub: 'exportador', key: 'exporter', kind: 'text' },
  { hub: 'pedido', key: 'pedido', kind: 'id' },
  { hub: 'po', key: 'poRef', kind: 'text' },
  { hub: 'ref_embarque', key: 'refEmbarque', kind: 'text' },
  { hub: 'data_po', key: 'poDate', kind: 'date' },
  { hub: 'prontidao', key: 'readinessText', kind: 'text' },
  { hub: 'cod_sq', key: 'sqCode', kind: 'text' },
  { hub: 'ref_fornecedor', key: 'supplierRef', kind: 'text' },
  { hub: 'nome_comercial', key: 'commercialName', kind: 'text' },
  { hub: 'ncm', key: 'ncm', kind: 'text' },
  { hub: 'ipi_item', key: 'ipiRate', kind: 'percent' },
  { hub: 'ii', key: 'iiRate', kind: 'percent' },
  { hub: 'qtd', key: 'quantityKg', kind: 'number' },
  { hub: 'invoice', key: 'invoice', kind: 'text' },
  { hub: 'bl', key: 'blAwb', kind: 'text' },
  { hub: 'tracking', key: 'tracking', kind: 'text' },
  { hub: 'pol', key: 'origin', kind: 'text' },
  { hub: 'pod', key: 'destination', kind: 'text' },
  { hub: 'navio', key: 'vesselRaw', kind: 'text' },
  { hub: 'etd_data', key: 'etd', kind: 'date' },
  { hub: 'eta_data', key: 'eta', kind: 'date' },
  { hub: 'eta_final', key: 'etaFinal', kind: 'date' },
  { hub: 'di_num', key: 'diNumber', kind: 'text' },
  { hub: 'di_emissao', key: 'diDate', kind: 'date' },
  { hub: 'nf_num', key: 'nfNumbers', kind: 'text' },
  { hub: 'nf_emissao', key: 'nfDate', kind: 'date' },
  { hub: 'status_nf', key: 'statusNf', kind: 'text' },
]

// Mapa coluna do Hub -> { key, kind }.
export const FUP_HUB_OPERATIONAL_COLUMNS = Object.freeze(
  Object.fromEntries(
    OPERATIONAL_COLUMN_LIST.map(({ hub, key, kind }) => [hub, Object.freeze({ key, kind })])
  )
)

const FINANCE_COLUMN_LIST = [
  { hub: 'item_ped_cp_id', kind: 'id' },
  { hub: 'pedido', kind: 'id' },
  { hub: 'moeda', kind: 'text' },
  { hub: 'qtd', kind: 'number' },
  { hub: 'preco_fob', kind: 'number' },
  { hub: 'item_frete', kind: 'number' },
  { hub: 'adi_frete', kind: 'number' },
  { hub: 'adi_frete_bruto', kind: 'number' },
  { hub: 'preco_cfr', kind: 'number' },
  { hub: 'total', kind: 'number' },
  { hub: 'ptax', kind: 'number' },
  { hub: 'payment_term', kind: 'text' },
  { hub: 'pagto_dias_maior', kind: 'number' },
  { hub: 'pagto_parcelas', kind: 'number' },
  { hub: 'pagto_dias_soma', kind: 'number' },
  { hub: 'pagto_dias_lista', kind: 'text' },
  { hub: 'vencimento_soma', kind: 'date' },
  { hub: 'vencimento_ultima_parcela', kind: 'date' },
  { hub: 'carga_gateway_fim', kind: 'timestamp' },
]

// As 19 colunas de `vw_fup_financeiro`, nos nomes do Hub (o documento financeiro as guarda como vieram).
export const FUP_HUB_FINANCE_COLUMNS = Object.freeze(FINANCE_COLUMN_LIST.map(({ hub }) => hub))

// kind: text | id | number | timestamp (sem fuso, Brasilia) | timestamptz (convertido para Brasilia no SELECT)
const SYNC_COLUMN_LIST = [
  { hub: 'ultima_rodada_em', key: 'lastRunAt', kind: 'timestamptz' },
  { hub: 'ultima_rodada_status', key: 'hubStatus', kind: 'text' },
  { hub: 'ultima_rodada_motivo', key: 'hubReason', kind: 'text' },
  { hub: 'dados_carga_gateway_inicio', key: 'asOfStart', kind: 'timestamp' },
  { hub: 'dados_carga_gateway_fim', key: 'asOf', kind: 'timestamp' },
  { hub: 'dados_sincronizados_em', key: 'hubSyncedAt', kind: 'timestamptz' },
  { hub: 'linhas_lidas', key: 'linesRead', kind: 'number' },
  { hub: 'novos', key: 'newCount', kind: 'number' },
  { hub: 'alterados', key: 'changedCount', kind: 'number' },
  { hub: 'inativados', key: 'inactivatedCount', kind: 'number' },
  { hub: 'itens_ativos', key: 'activeCount', kind: 'number' },
]

export const FUP_HUB_SYNC_COLUMNS = Object.freeze(SYNC_COLUMN_LIST.map(({ hub }) => hub))

export const FUP_HUB_OPERATIONAL_HUB_COLUMNS = Object.freeze(OPERATIONAL_COLUMN_LIST.map(({ hub }) => hub))

const SQL_IDENTIFIER = /^[a-z][a-z0-9_]*$/

function selectExpression({ hub, kind }) {
  if (!SQL_IDENTIFIER.test(hub)) throw new Error('coluna_invalida')
  switch (kind) {
    case 'text':
      return hub
    case 'timestamptz':
      return `(${hub} AT TIME ZONE 'America/Sao_Paulo')::text AS ${hub}`
    default:
      // id, date, number, percent, timestamp: texto deterministico, nunca `Date`/bigint do driver.
      return `${hub}::text AS ${hub}`
  }
}

// `orderBy` vai QUALIFICADO com a view: `ORDER BY item_ped_cp_id` solto casaria com o alias `item_ped_cp_id::text`
// (coluna de saida) e ordenaria como texto ("10" antes de "9"); qualificado, ordena pela coluna bigint.
function buildSelect(columns, view, orderBy) {
  const list = columns.map(selectExpression).join(', ')
  return `SELECT ${list} FROM ${view}${orderBy ? ` ORDER BY ${orderBy}` : ''}`
}

export function buildOperationalSelect() {
  return buildSelect(OPERATIONAL_COLUMN_LIST, FUP_HUB_VIEWS.operational, `${FUP_HUB_VIEWS.operational}.item_ped_cp_id`)
}

export function buildFinanceSelect() {
  return buildSelect(FINANCE_COLUMN_LIST, FUP_HUB_VIEWS.finance, `${FUP_HUB_VIEWS.finance}.item_ped_cp_id`)
}

export function buildSyncSelect() {
  return buildSelect(SYNC_COLUMN_LIST, FUP_HUB_VIEWS.sync, '')
}

// Colunas da consulta de impressão digital (1 linha): contagem e md5 do operacional e do financeiro.
export const FUP_HUB_FINGERPRINT_COLUMNS = Object.freeze(['op_count', 'op_hash', 'fin_count', 'fin_hash'])

// Subselect BRUTO (sem `::text AS`) só com as colunas que o Portal lê, para o md5 refletir exatamente o que o
// Portal grava. Cada coluna passa pela mesma validação `SQL_IDENTIFIER` dos outros SELECTs.
function rawColumnSelect(columns, view) {
  const list = columns
    .map(({ hub }) => {
      if (!SQL_IDENTIFIER.test(hub)) throw new Error('coluna_invalida')
      return hub
    })
    .join(', ')
  return `SELECT ${list} FROM ${view}`
}

// `ORDER BY t.item_ped_cp_id` ordena pelo bigint (a coluna entra bruta no subselect), nunca pelo texto.
function fingerprintPair(columns, view, countAlias, hashAlias) {
  const inner = rawColumnSelect(columns, view)
  return (
    `(SELECT count(*) FROM (${inner}) t)::text AS ${countAlias}, ` +
    `(SELECT coalesce(md5(string_agg(t::text, '|' ORDER BY t.item_ped_cp_id)), '') FROM (${inner}) t) AS ${hashAlias}`
  )
}

// Impressão digital da FUP no Hub, calculada DENTRO do Postgres (1 linha, 4 colunas, sem tráfego de itens).
// Sem parâmetro e sem `SET` (pooler em modo transação).
export function buildFingerprintSelect() {
  return `SELECT ${fingerprintPair(OPERATIONAL_COLUMN_LIST, FUP_HUB_VIEWS.operational, 'op_count', 'op_hash')}, ${fingerprintPair(
    FINANCE_COLUMN_LIST,
    FUP_HUB_VIEWS.finance,
    'fin_count',
    'fin_hash'
  )}`
}

const FINGERPRINT_COUNT = /^\d{1,12}$/
const FINGERPRINT_HASH = /^(?:[0-9a-f]{32})?$/

// Linha crua da consulta de impressão digital -> 'op:<n>:<md5>|fin:<n>:<md5>'. Formato inválido -> '' (desconhecida:
// quem chama trata como "mudou", nunca como "igual").
export function mapFingerprintRow(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const parts = {}
  for (const name of FUP_HUB_FINGERPRINT_COLUMNS) {
    const value = source[name]
    if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && name.endsWith('_count')) {
      parts[name] = String(value)
    } else if (typeof value === 'string') {
      parts[name] = value.trim()
    } else {
      return ''
    }
  }
  if (!FINGERPRINT_COUNT.test(parts.op_count) || !FINGERPRINT_COUNT.test(parts.fin_count)) return ''
  if (!FINGERPRINT_HASH.test(parts.op_hash) || !FINGERPRINT_HASH.test(parts.fin_hash)) return ''
  return `op:${parts.op_count}:${parts.op_hash}|fin:${parts.fin_count}:${parts.fin_hash}`
}

function fieldName(field) {
  if (typeof field === 'string') return field
  if (field && typeof field.name === 'string') return field.name
  return ''
}

// `fields` = nomes das colunas devolvidas (strings ou `result.fields` do `pg`).
// Falta coluna esperada -> erro `colunas_divergentes` com os NOMES faltantes (nunca valores).
export function assertExpectedColumns(fields, expected) {
  const present = new Set((Array.isArray(fields) ? fields : []).map(fieldName))
  const missing = (Array.isArray(expected) ? expected : []).filter((name) => !present.has(name))
  if (missing.length > 0) {
    const error = new Error(`colunas_divergentes: ${missing.join(', ')}`)
    error.code = 'colunas_divergentes'
    error.missing = missing
    throw error
  }
  return true
}

function isBlank(value) {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '')
}

function rejectDate(value, label) {
  if (value instanceof Date) {
    // Um `Date` do driver ja perdeu a informacao de fuso: nao adivinhamos o dia.
    const error = new Error(`tipo_inesperado: ${label} chegou como Date (o SELECT deve usar ::text)`)
    error.code = 'tipo_inesperado'
    throw error
  }
}

function toText(value, label) {
  if (isBlank(value)) return ''
  rejectDate(value, label)
  return typeof value === 'string' ? value : String(value)
}

function toId(value, label) {
  return toText(value, label).trim()
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/

// 'YYYY-MM-DD' (a data como o Postgres a imprime). Texto fora do formato segue cru: o normalizador do Portal
// (`parseErpDate`) avisa `data_invalida`; aqui nao inventamos data.
function toDate(value, label) {
  if (isBlank(value)) return ''
  rejectDate(value, label)
  const text = String(value).trim()
  const match = ISO_DATE.exec(text)
  if (match) return text
  // `date::text` nao traz hora; se vier timestamp, vale o dia impresso (sem converter fuso).
  const withTime = ISO_DATE_TIME.exec(text)
  return withTime ? `${withTime[1]}-${withTime[2]}-${withTime[3]}` : text
}

// 'YYYY-MM-DD HH:mm:ss' em horario de Brasilia, a partir do texto do Postgres. Sem `Date`, sem fuso.
export function normalizeBrasiliaTimestamp(value) {
  if (isBlank(value)) return ''
  rejectDate(value, 'timestamp')
  const match = ISO_DATE_TIME.exec(String(value).trim())
  if (!match) {
    const error = new Error('timestamp_invalido')
    error.code = 'timestamp_invalido'
    throw error
  }
  const seconds = match[6] === undefined ? '00' : match[6]
  return `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}:${seconds}`
}

function toNumber(value, label) {
  if (isBlank(value)) return ''
  rejectDate(value, label)
  const parsed = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isFinite(parsed)) {
    const error = new Error(`numero_invalido: ${label}`)
    error.code = 'numero_invalido'
    throw error
  }
  return parsed
}

// Percentual -> fracao. Deslocar a virgula no TEXTO (`14.3e-2`) evita o ruido de `14.3 / 100`.
function toFraction(value, label) {
  if (isBlank(value)) return ''
  rejectDate(value, label)
  const text = typeof value === 'number' ? String(value) : String(value).trim()
  if (/^[-+]?\d+(\.\d+)?$/.test(text)) return Number(`${text}e-2`)
  return toNumber(value, label) / 100
}

function convert(kind, value, label) {
  switch (kind) {
    case 'id':
      return toId(value, label)
    case 'date':
      return toDate(value, label)
    case 'number':
      return toNumber(value, label)
    case 'percent':
      return toFraction(value, label)
    case 'timestamp':
    case 'timestamptz':
      return normalizeBrasiliaTimestamp(value)
    default:
      return toText(value, label)
  }
}

// Linha crua da vw_fup -> `looseRow` (so' chaves canonicas; `status` ausente; nenhuma coluna financeira).
export function mapOperationalRow(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const row = {}
  for (const { hub, key, kind } of OPERATIONAL_COLUMN_LIST) {
    row[key] = convert(kind, source[hub], hub)
  }
  return row
}

// Linha crua da vw_fup_financeiro -> documento financeiro (19 colunas, nomes do Hub).
// `payment_term` vem so' da vw_fup_financeiro (a vw_fup nao o expoe mais).
export function mapFinanceRow(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const row = {}
  for (const { hub, kind } of FINANCE_COLUMN_LIST) {
    row[hub] = convert(kind, source[hub], hub)
  }
  return row
}

// Linha crua da vw_fup_sync -> meta da carga. `asOf` = `dados_carga_gateway_fim` (texto, Brasilia, sem fuso).
export function mapSyncRow(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const meta = {}
  for (const { hub, key, kind } of SYNC_COLUMN_LIST) {
    meta[key] = convert(kind, source[hub], hub)
  }
  return meta
}
