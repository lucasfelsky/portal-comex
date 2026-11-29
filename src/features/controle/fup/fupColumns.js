// Colunas do FUP do DBCorp que o CONTROLE lê (C4.1). EXCEÇÃO D-2 (decisão 2 do Lucas): o ERP descarta as colunas
// financeiras do FUP; só este módulo, dentro de `controle/fup`, lê MOEDA, PREÇO FOB, PREÇO CFR e PTAX (DI).
// ADI. FRETE, TOTAL, PAYMENT TERM e VENCIMENTO NÃO são lidas (a guarda controlFupGuard.test.js prova com sentinelas).
// Os cabeçalhos casam pela mesma normalização do ERP (`normalizeDbcorpHeader`). Módulo puro.
import { findDbcorpHeaderRow, normalizeDbcorpHeader } from '../../erp/dbcorpColumns.js'
import { cleanCell } from '../../erp/erpText.js'

// `kind`: 'canonical' = coluna que o ERP já lê; 'financial' = coluna financeira lida só aqui.
export const FUP_COLUMNS = [
  { key: 'pedido', header: 'PEDIDO', required: true, kind: 'canonical' },
  { key: 'po', header: 'PO', required: true, kind: 'canonical' },
  { key: 'sqCode', header: 'CÓD. SQ', required: false, kind: 'canonical' },
  { key: 'name', header: 'NOME COMERCIAL', required: false, kind: 'canonical' },
  { key: 'poDate', header: 'DATA PO', required: false, kind: 'canonical' },
  { key: 'ncm', header: 'NCM', required: false, kind: 'canonical' },
  { key: 'ipiRate', header: 'IPI (%)', required: false, kind: 'canonical' },
  { key: 'iiRate', header: 'II (%)', required: false, kind: 'canonical' },
  { key: 'itemId', header: 'ItemPedCpId', required: false, kind: 'canonical' },
  { key: 'currency', header: 'MOEDA', required: false, kind: 'financial' },
  { key: 'priceFob', header: 'PREÇO FOB', required: false, kind: 'financial' },
  { key: 'priceCfr', header: 'PREÇO CFR', required: false, kind: 'financial' },
  { key: 'ptaxDi', header: 'PTAX (DI)', required: false, kind: 'financial' },
]

// Financeiras que o Controle NÃO lê (só listadas para a prova da guarda e para a mensagem da tela).
export const FUP_IGNORED_FINANCIAL_HEADERS = ['ADI. FRETE', 'TOTAL', 'PAYMENT TERM', 'VENCIMENTO']

const COLUMN_BY_HEADER = new Map(FUP_COLUMNS.map((column) => [normalizeDbcorpHeader(column.header), column]))

// -> { index: { [key]: posição }, missingRequired: string[], duplicated: string[] }
// Em cabeçalho repetido vale o primeiro (os repetidos entram em `duplicated`).
export function resolveFupColumns(headerRow) {
  const cells = Array.isArray(headerRow) ? headerRow : []
  const index = {}
  const duplicated = []
  cells.forEach((cell, position) => {
    const original = cleanCell(cell)
    if (original === '') return
    const column = COLUMN_BY_HEADER.get(normalizeDbcorpHeader(original))
    if (!column) return
    if (Object.prototype.hasOwnProperty.call(index, column.key)) {
      duplicated.push(original)
      return
    }
    index[column.key] = position
  })
  const missingRequired = FUP_COLUMNS.filter((column) => column.required && !(column.key in index)).map((column) => column.header)
  return { index, missingRequired, duplicated }
}

// Cabeçalho nas 5 primeiras linhas, pela mesma regra do ERP. -> { rowIndex, rowNumber } | null
export function findFupHeaderRow(matrix) {
  return findDbcorpHeaderRow(matrix)
}
