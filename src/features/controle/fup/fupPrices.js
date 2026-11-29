// Preços do FUP por PEDIDO (C4.1): documentos da coleção de preços do FUP, índice de casamento com os itens do
// controle e preenchimento do que está vazio. Módulo puro: sem React, sem Firestore, sem relógio (o nome da coleção
// fica só no repositório; as datas e o `importId` entram por parâmetro).
//
// Regras (H.2, ponto 4): nunca sobrescreve o que foi digitado; só preenche campo vazio; o preço do item é o
// PREÇO FOB do FUP e só entra quando a MOEDA é USD (R$ gera aviso); divergência = diferença ≥ 0,00005.
import { cleanCell, digitsOnly, foldText } from '../../erp/erpText.js'
import { toDateKey } from '../controlTariffs.js'

export const CONTROL_FUP_SCHEMA_VERSION = 1
// As 9 chaves do documento (hasOnly = hasAll nas rules; paridade em controlFupRulesParity.test.js).
export const CONTROL_FUP_DOC_FIELDS = [
  'schemaVersion',
  'revision',
  'pedido',
  'lines',
  'importId',
  'fileName',
  'importedAt',
  'importedById',
  'importedByName',
]
export const CONTROL_FUP_MAX_LINES = 100
export const CONTROL_FUP_ID_PATTERN = /^ped-[0-9]{1,12}$/
export const CONTROL_FUP_IMPORT_ID_PATTERN = /^[A-Za-z0-9]{20}$/
export const CONTROL_FUP_MAX_FILE_NAME = 255
export const CONTROL_FUP_MAX_ACTOR_NAME = 120

const DIVERGENCE_THRESHOLD = 0.00005

// '9036' -> 'ped-9036'; pedido vazio, não numérico ou com mais de 12 dígitos -> null.
export function buildFupDocId(pedido) {
  const digits = digitsOnly(pedido)
  return /^[0-9]{1,12}$/.test(digits) ? `ped-${digits}` : null
}

// Linha como é gravada no documento: sem `pedido` (ele é do documento).
function toStoredLine(line) {
  return {
    po: line.po,
    sqCode: line.sqCode ?? '',
    name: line.name ?? '',
    itemId: line.itemId ?? '',
    poDate: line.poDate ?? '',
    ncm: line.ncm ?? '',
    ipiPct: line.ipiPct ?? null,
    iiPct: line.iiPct ?? null,
    currency: line.currency ?? '',
    priceFob: line.priceFob ?? null,
    priceCfr: line.priceCfr ?? null,
    ptaxDi: line.ptaxDi ?? null,
    rowNumber: Number.isInteger(line.rowNumber) ? line.rowNumber : 0,
  }
}

// Map pedido -> linhas (na ordem do arquivo). Linha sem pedido válido é ignorada.
export function groupFupByPedido(lines) {
  const groups = new Map()
  for (const line of Array.isArray(lines) ? lines : []) {
    const pedido = digitsOnly(line?.pedido)
    if (pedido === '') continue
    if (!groups.has(pedido)) groups.set(pedido, [])
    groups.get(pedido).push(line)
  }
  return groups
}

// -> { docs: [{ id, data }], skipped: [{ pedido, lines, reason }] }. `data` não tem revision nem autoria (o repositório
// preenche). Pedido com mais de 100 linhas ou com id inválido vai para `skipped` (nunca é cortado em silêncio).
export function buildFupPriceDocs(lines, { importId, fileName }) {
  const docs = []
  const skipped = []
  const ordered = [...groupFupByPedido(lines).entries()].sort((a, b) => Number(a[0]) - Number(b[0]) || (a[0] < b[0] ? -1 : 1))
  for (const [pedido, group] of ordered) {
    const id = buildFupDocId(pedido)
    if (id === null) {
      skipped.push({ pedido, lines: group.length, reason: 'pedido-invalido' })
    } else if (group.length > CONTROL_FUP_MAX_LINES) {
      skipped.push({ pedido, lines: group.length, reason: 'linhas-demais' })
    } else {
      docs.push({
        id,
        data: {
          schemaVersion: CONTROL_FUP_SCHEMA_VERSION,
          pedido,
          lines: group.map(toStoredLine),
          importId,
          fileName: String(fileName ?? '').slice(0, CONTROL_FUP_MAX_FILE_NAME),
        },
      })
    }
  }
  return { docs, skipped }
}

const comparable = (line) => JSON.stringify({ ...line, rowNumber: 0 })

// Mesmo conteúdo, ignorando `rowNumber` (reordenar o arquivo não é mudança de preço).
export function fupLinesEqual(a, b) {
  const left = Array.isArray(a) ? a : []
  const right = Array.isArray(b) ? b : []
  return left.length === right.length && left.every((line, position) => comparable(line) === comparable(right[position]))
}

// `currentDocs`: documentos já gravados ({ id, lines }); `nextDocs`: saída de buildFupPriceDocs.
// -> { changed: docs novos ou com mudança, unchanged: docs iguais, created: quantos de `changed` não existiam }
export function diffFupDocs(currentDocs, nextDocs) {
  const current = new Map((Array.isArray(currentDocs) ? currentDocs : []).map((doc) => [doc.id, doc]))
  const changed = []
  const unchanged = []
  let created = 0
  for (const next of Array.isArray(nextDocs) ? nextDocs : []) {
    const existing = current.get(next.id)
    if (!existing) {
      created += 1
      changed.push(next)
    } else if (fupLinesEqual(existing.lines, next.data.lines)) {
      unchanged.push(next)
    } else {
      changed.push(next)
    }
  }
  return { changed, unchanged, created }
}

const pushTo = (map, key, value) => {
  if (!map.has(key)) map.set(key, [])
  map.get(key).push(value)
}

// Índice de casamento. Aceita documentos gravados ({ pedido, lines, importedAt }) ou linhas soltas ({ pedido, ... }).
export function buildFupIndex(docsOrLines) {
  const index = {
    byPedidoSqPo: new Map(),
    bySqPo: new Map(),
    byPoName: new Map(),
    pedidos: new Set(),
    lineCount: 0,
    latestImportedAt: null,
  }
  const add = (pedidoValue, line) => {
    const pedido = digitsOnly(pedidoValue)
    if (pedido === '') return
    const entry = { ...line, pedido }
    const sq = foldText(entry.sqCode)
    const po = foldText(entry.po)
    index.pedidos.add(pedido)
    index.lineCount += 1
    if (sq && po) {
      pushTo(index.byPedidoSqPo, `${pedido}|${sq}|${po}`, entry)
      pushTo(index.bySqPo, `${sq}|${po}`, entry)
    }
    if (po) {
      const name = foldText(entry.name)
      if (name) pushTo(index.byPoName, `${po}|${name}`, entry)
    }
  }
  for (const item of Array.isArray(docsOrLines) ? docsOrLines : []) {
    if (Array.isArray(item?.lines)) {
      for (const line of item.lines) add(item.pedido, line)
      const at = item.importedAt instanceof Date && !Number.isNaN(item.importedAt.getTime()) ? item.importedAt : null
      if (at && (!index.latestImportedAt || at > index.latestImportedAt)) index.latestImportedAt = at
    } else if (item) {
      add(item.pedido, item)
    }
  }
  return index
}

// -> { pedidos, lines, latestImportedAtKey: 'YYYY-MM-DD' | '' } (data local, montada à mão).
export function summarizeFup(index) {
  return {
    pedidos: index.pedidos.size,
    lines: index.lineCount,
    latestImportedAtKey: index.latestImportedAt ? toDateKey(index.latestImportedAt) : '',
  }
}

const samePrice = (a, b) => a.currency === b.currency && a.priceFob === b.priceFob

// Casamento sempre com candidato único. 1º (PEDIDO, CÓD. SQ, PO); 2º (CÓD. SQ, PO) só quando o item não tem pedido;
// 3º (PO, NOME COMERCIAL) só com `allowNameMatch` e item sem SQ. Várias linhas com o mesmo preço casam; com preços
// diferentes é 'ambiguo' (não preenche). -> { status: 'match'|'match-sem-pedido'|'match-nome'|'ambiguo'|'sem-par', line, candidates }
export function matchFupLine(item, index, { allowNameMatch = false } = {}) {
  const pedido = digitsOnly(item?.orderNumber)
  const sq = foldText(item?.sqCode)
  const po = foldText(item?.po)
  let status = 'sem-par'
  let candidates = []
  if (sq && po) {
    if (pedido) {
      candidates = index.byPedidoSqPo.get(`${pedido}|${sq}|${po}`) ?? []
      status = 'match'
    } else {
      candidates = index.bySqPo.get(`${sq}|${po}`) ?? []
      status = 'match-sem-pedido'
    }
  }
  if (candidates.length === 0 && allowNameMatch && !sq && po) {
    const name = foldText(item?.description)
    candidates = name ? index.byPoName.get(`${po}|${name}`) ?? [] : []
    status = 'match-nome'
  }
  if (candidates.length === 0) return { status: 'sem-par', line: null, candidates: 0 }
  if (!candidates.every((candidate) => samePrice(candidate, candidates[0]))) {
    return { status: 'ambiguo', line: null, candidates: candidates.length }
  }
  return { status, line: candidates[0], candidates: candidates.length }
}

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value)
const ncmOf = (value) => cleanCell(value).replace(/\D/g, '')

// Diferenças entre o que o item já tem e o FUP, só onde os dois lados têm valor.
// -> [{ field: 'priceUsd'|'ncm'|'iiPct'|'ipiPct', sheet, fup }]
export function compareItemWithFup(item, line) {
  const out = []
  if (isNumber(item.priceUsd) && line.currency === 'USD' && isNumber(line.priceFob) && Math.abs(item.priceUsd - line.priceFob) >= DIVERGENCE_THRESHOLD) {
    out.push({ field: 'priceUsd', sheet: item.priceUsd, fup: line.priceFob })
  }
  const itemNcm = ncmOf(item.ncm)
  if (itemNcm !== '' && ncmOf(line.ncm) !== '' && itemNcm !== ncmOf(line.ncm)) {
    out.push({ field: 'ncm', sheet: itemNcm, fup: ncmOf(line.ncm) })
  }
  for (const field of ['iiPct', 'ipiPct']) {
    if (isNumber(item[field]) && isNumber(line[field]) && Math.abs(item[field] - line[field]) >= DIVERGENCE_THRESHOLD) {
      out.push({ field, sheet: item[field], fup: line[field] })
    }
  }
  return out
}

// Preenche SÓ o que está vazio (preço, NCM, II e IPI); nunca troca o digitado. Item "sem valor comercial" não é
// tocado. O preço só entra com MOEDA USD (`priceSource: 'fup'`); R$ e outras moedas geram aviso.
// -> { items, filled: { priceUsd, ncm, iiPct, ipiPct }, divergences: [{ itemId, field, sheet, fup }],
//      warnings: [{ itemId, code }], stats: { matched, ambiguous, withoutMatch, skippedExcluded } }
export function fillEmptyFromFup(items, index, { allowNameMatch = false } = {}) {
  const filled = { priceUsd: 0, ncm: 0, iiPct: 0, ipiPct: 0 }
  const divergences = []
  const warnings = []
  const stats = { matched: 0, ambiguous: 0, withoutMatch: 0, skippedExcluded: 0 }

  const next = (Array.isArray(items) ? items : []).map((item) => {
    if (item.excludedFromCost === true) {
      stats.skippedExcluded += 1
      return item
    }
    const match = matchFupLine(item, index, { allowNameMatch })
    if (match.status === 'sem-par') {
      stats.withoutMatch += 1
      return item
    }
    if (match.status === 'ambiguo') {
      stats.ambiguous += 1
      divergences.push({ itemId: item.id, field: 'ambiguo', sheet: null, fup: null })
      return item
    }
    stats.matched += 1
    const { line } = match
    let updated = item

    if (!isNumber(item.priceUsd)) {
      if (line.currency === 'USD' && isNumber(line.priceFob)) {
        updated = { ...updated, priceUsd: line.priceFob, priceSource: 'fup' }
        filled.priceUsd += 1
      } else if (line.currency === 'BRL') {
        warnings.push({ itemId: item.id, code: 'preco-em-reais' })
      } else if (line.currency === 'OUTRA') {
        warnings.push({ itemId: item.id, code: 'moeda-nao-suportada' })
      } else {
        warnings.push({ itemId: item.id, code: 'sem-preco-no-fup' })
      }
    }
    if (ncmOf(item.ncm) === '' && ncmOf(line.ncm) !== '') {
      updated = { ...updated, ncm: ncmOf(line.ncm) }
      filled.ncm += 1
    }
    for (const field of ['iiPct', 'ipiPct']) {
      if (!isNumber(item[field]) && isNumber(line[field])) {
        updated = { ...updated, [field]: line[field] }
        filled[field] += 1
      }
    }
    for (const difference of compareItemWithFup(updated, line)) divergences.push({ itemId: item.id, ...difference })
    return updated
  })

  return { items: next, filled, divergences, warnings, stats }
}
