// Matriz do FUP do DBCorp -> linhas de preço do Controle (C4.1). Puro: sem React, sem Firestore, sem relógio.
// Lê as colunas de `fupColumns.js` (inclui as 4 financeiras da exceção D-2) e descarta o resto.
import { cleanCell, digitsOnly, foldText, parseErpDate } from '../../erp/erpText.js'
import { findFupHeaderRow, resolveFupColumns } from './fupColumns.js'

const MAX_PO = 200
const MAX_SQ = 60
const MAX_NAME = 200
const MAX_ITEM_ID = 40
const MAX_NCM = 20
const PERCENT_DECIMALS = 1e6
const USD_ALIASES = ['U$', 'US$', 'USD']
const BRL_ALIASES = ['R$', 'BRL']

// Número de célula: número finito, ou texto "1.234,56" / "1.234" (milhar) / "1234,56" / "0.143". Vazio, "-" e lixo -> null.
function parseNumberCell(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const text = cleanCell(value).replace(/\s/g, '')
  if (text === '' || text === '-') return null
  if (/^-?\d{1,3}(\.\d{3})*,\d+$/.test(text)) return Number(text.replace(/\./g, '').replace(',', '.'))
  if (/^-?\d+,\d+$/.test(text)) return Number(text.replace(',', '.'))
  // "1.234" sem vírgula é milhar pt-BR (1234), não 1,234. O 1º grupo nunca começa com 0: "0.143" (fração do IPI)
  // e "2.5" seguem decimais.
  if (/^-?[1-9]\d{0,2}(\.\d{3})+$/.test(text)) return Number(text.replace(/\./g, ''))
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text)
  return null
}

// 'U$'/'US$'/'USD' -> 'USD'; 'R$'/'BRL' -> 'BRL'; vazio -> ''; outra -> 'OUTRA'.
export function normalizeFupCurrency(value) {
  const folded = foldText(value)
  if (folded === '') return ''
  if (USD_ALIASES.includes(folded)) return 'USD'
  if (BRL_ALIASES.includes(folded)) return 'BRL'
  return 'OUTRA'
}

function isBlankRow(row) {
  return !Array.isArray(row) || row.every((cell) => cleanCell(cell) === '')
}

// IPI e II chegam em fração (0,143 = 14,3%). Acima de 1 vira aviso e campo vazio (provável percentual já pronto).
function parseFractionPercent(raw, warn) {
  const value = parseNumberCell(raw)
  if (value === null) return null
  if (value < 0) {
    warn('percentual_negativo')
    return null
  }
  if (value > 1) {
    warn('percentual_acima_de_1')
    return null
  }
  return Math.round(value * 100 * PERCENT_DECIMALS) / PERCENT_DECIMALS
}

function parseAmount(raw, warn) {
  const value = parseNumberCell(raw)
  if (value === null) return null
  if (value < 0) {
    warn('valor_negativo')
    return null
  }
  return value
}

// -> { lines, warnings: [{ code, rowNumber }], stats: { rows, withoutPedido, withoutPo, currencies, headerRow } }
// Linha: { pedido, po, sqCode, name, itemId, poDate, ncm, ipiPct, iiPct, currency, priceFob, priceCfr, ptaxDi, rowNumber }.
// Linha sem PEDIDO ou sem PO é descartada e contada. Lança Error sem cabeçalho ou sem PEDIDO/PO.
export function parseFupRows(matrix) {
  const rows = Array.isArray(matrix) ? matrix : []
  const header = findFupHeaderRow(rows)
  if (!header) throw new Error('Não achei o cabeçalho do FUP nas 5 primeiras linhas. Envie o .xlsx exportado do DBCorp.')
  const { index, missingRequired } = resolveFupColumns(rows[header.rowIndex])
  if (missingRequired.length > 0) throw new Error(`Faltam colunas obrigatórias no FUP: ${missingRequired.join(', ')}.`)

  const lines = []
  const warnings = []
  const stats = { rows: 0, withoutPedido: 0, withoutPo: 0, currencies: {}, headerRow: header.rowNumber }
  const cell = (row, key) => (key in index ? row[index[key]] : '')

  for (let rowIndex = header.rowIndex + 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex]
    if (isBlankRow(row)) continue
    stats.rows += 1
    const rowNumber = rowIndex + 1
    const warn = (code) => warnings.push({ code, rowNumber })

    const pedido = digitsOnly(cell(row, 'pedido'))
    if (pedido === '') {
      stats.withoutPedido += 1
      continue
    }
    const po = cleanCell(cell(row, 'po')).slice(0, MAX_PO)
    if (po === '') {
      stats.withoutPo += 1
      continue
    }

    const poDate = parseErpDate(cell(row, 'poDate'))
    if (poDate.warning) warn(poDate.warning)
    const currency = normalizeFupCurrency(cell(row, 'currency'))
    if (currency === 'OUTRA') warn('moeda_nao_suportada')
    stats.currencies[currency] = (stats.currencies[currency] ?? 0) + 1

    lines.push({
      pedido,
      po,
      sqCode: cleanCell(cell(row, 'sqCode')).slice(0, MAX_SQ),
      name: cleanCell(cell(row, 'name')).slice(0, MAX_NAME),
      itemId: cleanCell(cell(row, 'itemId')).slice(0, MAX_ITEM_ID),
      poDate: poDate.date,
      ncm: cleanCell(cell(row, 'ncm')).replace(/\D/g, '').slice(0, MAX_NCM),
      ipiPct: parseFractionPercent(cell(row, 'ipiRate'), warn),
      iiPct: parseFractionPercent(cell(row, 'iiRate'), warn),
      currency,
      priceFob: parseAmount(cell(row, 'priceFob'), warn),
      priceCfr: parseAmount(cell(row, 'priceCfr'), warn),
      ptaxDi: parseAmount(cell(row, 'ptaxDi'), warn),
      rowNumber,
    })
  }

  return { lines, warnings, stats }
}
