// Precedencia planilha x ADMB Hub (decisao D2) - modulo PURO (sem rede, sem Firebase, sem relogio).
//
// O Hub entrega as 28 colunas operacionais canonicas, mas NAO o STATUS (controle manual do COMEX): o STATUS
// vem sempre da ultima planilha enviada (`erpFupPlanilha`). Quando as duas fontes trazem o mesmo item, a
// politica abaixo decide qual valor vale em cada campo. Trocar a politica = editar a constante (1 linha).
//
//   'hub'                o Hub vence nos campos operacionais (padrao adotado: decisao do Lucas, 2026-12-03);
//   'planilha'           a planilha vence nos campos operacionais;
//   'campo-mais-recente' campo a campo: o valor NAO vazio da fonte com `asOf` mais recente vence; vazio cai
//                        para a outra fonte (empate: Hub).
//
// Nas politicas 'hub' e 'planilha' a fonte preferida e' a dona da linha inteira quando ela tem o item (um
// campo vazio no Hub significa vazio no DBCorp: nao ressuscitamos o valor de uma planilha antiga).
// So' em 'campo-mais-recente' o vazio cai para a outra fonte.
//
// `asOf` = texto 'YYYY-MM-DD HH:mm:ss' em horario de Brasilia, comparado como TEXTO (sem Date, sem fuso).
import { DBCORP_COLUMNS } from './dbcorpColumns.js'
import { cleanCell, makeErpWarning } from './erpText.js'

export const FUP_PRECEDENCE_VALUES = Object.freeze(['campo-mais-recente', 'hub', 'planilha'])
export const FUP_SOURCE_PRECEDENCE = 'hub'

// Campos manuais: sempre da planilha, nunca do Hub (o Hub nem tem a coluna).
export const FUP_MANUAL_FIELDS = Object.freeze(['status'])

// As 29 chaves canonicas (28 do Hub + status) = o que a planilha e o Hub podem entregar; nenhuma financeira.
export const FUP_CANONICAL_KEYS = Object.freeze(
  DBCORP_COLUMNS.filter((column) => column.group === 'canonical').map((column) => column.key)
)

const OPERATIONAL_KEYS = FUP_CANONICAL_KEYS.filter((key) => !FUP_MANUAL_FIELDS.includes(key))

const AS_OF_PATTERN = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/

// 'YYYY-MM-DD HH:mm:ss' valido -> o proprio texto; qualquer outra coisa -> ''.
function cleanAsOf(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  return AS_OF_PATTERN.test(text) ? text : ''
}

// 'YYYY-MM-DD HH:mm:ss' (ou 'YYYY-MM-DDTHH:mm...') -> 'DD/MM/AAAA HH:mm'. Formata o TEXTO: nenhum Date. Texto fora do
// formato -> '' (nunca "Invalid Date"/"undefined").
export function formatFupAsOf(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(typeof value === 'string' ? value.trim() : '')
  return match ? `${match[3]}/${match[2]}/${match[1]} ${match[4]}:${match[5]}` : ''
}

function isEmpty(value) {
  return cleanCell(value) === ''
}

function rowId(row) {
  return row && typeof row === 'object' ? cleanCell(row.itemId) : ''
}

// itemId -> linha. Linha sem itemId nao pode ser casada e fica de fora; repetido: vale a 1a.
function indexRows(rows) {
  const byId = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    const id = rowId(row)
    if (id !== '' && !byId.has(id)) byId.set(id, row)
  }
  return byId
}

function emptyRow() {
  return Object.fromEntries(FUP_CANONICAL_KEYS.map((key) => [key, '']))
}

function pickCanonical(row) {
  const picked = emptyRow()
  for (const key of FUP_CANONICAL_KEYS) {
    const value = row?.[key]
    if (value !== undefined && value !== null) picked[key] = value
  }
  return picked
}

// Linha casada nas duas fontes. O STATUS e' da planilha em qualquer politica.
function mergeMatched(hubRow, planilhaRow, precedence, hubIsNewerOrEqual) {
  const merged = emptyRow()
  const hub = pickCanonical(hubRow)
  const planilha = pickCanonical(planilhaRow)
  const hubWins = precedence === 'hub' || (precedence === 'campo-mais-recente' && hubIsNewerOrEqual)
  const primary = hubWins ? hub : planilha
  const secondary = hubWins ? planilha : hub
  for (const key of OPERATIONAL_KEYS) {
    if (precedence === 'campo-mais-recente') {
      merged[key] = isEmpty(primary[key]) && !isEmpty(secondary[key]) ? secondary[key] : primary[key]
    } else {
      merged[key] = primary[key]
    }
  }
  for (const key of FUP_MANUAL_FIELDS) merged[key] = planilha[key]
  return merged
}

// hubRows / planilhaRows: `looseRows` (so' chaves canonicas). -> { rows, warnings, counts }
//   - item nos dois: merge conforme a politica; status da planilha;
//   - item so' no Hub: entra com status vazio e aviso `status_sem_planilha`;
//   - item so' na planilha: entra com aviso `item_so_na_planilha` quando a planilha e' a politica ou e' MAIS NOVA
//     que a carga do Hub; se o Hub e' mais novo e nao o traz mais, o item saiu do ERP depois da planilha: fica de
//     fora (um unico aviso `itens_planilha_defasados` conta quantos).
export function mergeFupRows({
  hubRows = [],
  hubAsOf = '',
  planilhaRows = [],
  planilhaAsOf = '',
  precedence = FUP_SOURCE_PRECEDENCE,
} = {}) {
  if (!FUP_PRECEDENCE_VALUES.includes(precedence)) {
    throw new Error(`Precedência da FUP inválida: ${String(precedence)}.`)
  }
  const hubStamp = cleanAsOf(hubAsOf)
  const planilhaStamp = cleanAsOf(planilhaAsOf)
  const hubIsNewerOrEqual = hubStamp >= planilhaStamp
  const planilhaIsNewer = planilhaStamp > hubStamp

  const hubById = indexRows(hubRows)
  const planilhaById = indexRows(planilhaRows)
  const rows = []
  const warnings = []
  const counts = { merged: 0, hubOnly: 0, planilhaOnly: 0, planilhaIgnored: 0 }

  for (const [id, hubRow] of hubById) {
    const planilhaRow = planilhaById.get(id)
    if (planilhaRow) {
      rows.push(mergeMatched(hubRow, planilhaRow, precedence, hubIsNewerOrEqual))
      counts.merged += 1
      continue
    }
    const row = pickCanonical(hubRow)
    for (const key of FUP_MANUAL_FIELDS) row[key] = ''
    rows.push(row)
    counts.hubOnly += 1
    warnings.push(
      makeErpWarning(
        'status_sem_planilha',
        `Item ${id}: sem STATUS (nenhuma planilha enviada trouxe este item); o estágio fica indefinido.`,
        { itemId: id, pedido: cleanCell(hubRow.pedido) }
      )
    )
  }

  const stampLabel = formatFupAsOf(planilhaStamp)
  for (const [id, planilhaRow] of planilhaById) {
    if (hubById.has(id)) continue
    if (precedence !== 'planilha' && !planilhaIsNewer) {
      counts.planilhaIgnored += 1
      continue
    }
    rows.push(pickCanonical(planilhaRow))
    counts.planilhaOnly += 1
    warnings.push(
      makeErpWarning(
        'item_so_na_planilha',
        `Item ${id}: existe só na planilha${stampLabel ? ` de ${stampLabel}` : ''}; o ADMB Hub ainda não o trouxe.`,
        { itemId: id, pedido: cleanCell(planilhaRow.pedido) }
      )
    )
  }

  if (counts.planilhaIgnored > 0) {
    warnings.push(
      makeErpWarning(
        'itens_planilha_defasados',
        `${counts.planilhaIgnored} ${
          counts.planilhaIgnored === 1 ? 'item da planilha não está' : 'itens da planilha não estão'
        } mais no ADMB Hub (carga mais recente que a planilha) e ${
          counts.planilhaIgnored === 1 ? 'foi ignorado' : 'foram ignorados'
        }.`
      )
    )
  }

  return { rows, warnings, counts }
}
