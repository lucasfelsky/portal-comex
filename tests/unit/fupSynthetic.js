// FUP do DBCorp SINTÉTICO para os testes do Controle (repo público: nenhum dado real). Não é arquivo de teste.
// Vocabulário do ERP: PEDIDO 9000 a 9999, PO "ALFA SEA 901-26", nomes comerciais gregos. As 4 colunas financeiras que o
// Controle NÃO lê (ADI. FRETE, TOTAL, PAYMENT TERM e VENCIMENTO) saem sempre com as sentinelas do ERP.
import * as XLSX from 'xlsx'
import { DBCORP_HEADERS, FINANCIAL_SENTINELS } from '../fixtures/erp/dbcorpSynthetic.js'

let sequence = 0

const IGNORED = {
  'ADI. FRETE': FINANCIAL_SENTINELS.number,
  TOTAL: FINANCIAL_SENTINELS.number,
  'PAYMENT TERM': FINANCIAL_SENTINELS.text,
  VENCIMENTO: FINANCIAL_SENTINELS.date,
}

// Linha do FUP por NOME de coluna; `overrides` usa chaves curtas.
export function fupRow(overrides = {}) {
  sequence += 1
  const values = {
    PEDIDO: 9001,
    PO: 'ALFA SEA 901-26',
    'CÓD. SQ': 'SQ-0001',
    'NOME COMERCIAL': 'RESINA OMEGA',
    'DATA PO': '',
    NCM: '29161290',
    'IPI (%)': 0.05,
    'II (%)': 0.1,
    ItemPedCpId: `ITEM-${sequence}`,
    MOEDA: 'U$',
    'PREÇO FOB': 2.5,
    'PREÇO CFR': '',
    'PTAX (DI)': 5.1,
    ...IGNORED,
  }
  const alias = {
    pedido: 'PEDIDO',
    po: 'PO',
    sq: 'CÓD. SQ',
    name: 'NOME COMERCIAL',
    poDate: 'DATA PO',
    ncm: 'NCM',
    ipi: 'IPI (%)',
    ii: 'II (%)',
    itemId: 'ItemPedCpId',
    moeda: 'MOEDA',
    fob: 'PREÇO FOB',
    cfr: 'PREÇO CFR',
    ptax: 'PTAX (DI)',
  }
  for (const [key, value] of Object.entries(overrides)) values[alias[key] ?? key] = value
  return values
}

// Matriz (aoa): linhas em branco opcionais + cabeçalho exato do DBCorp + corpo.
export function fupMatrix(rows, { leadingRows = [], headers = DBCORP_HEADERS } = {}) {
  return [...leadingRows, headers, ...rows.map((row) => headers.map((header) => (header in row ? row[header] : '')))]
}

export function makeFupXlsx(matrix, { sheetName = 'Sheet', mutate } = {}) {
  const workbook = XLSX.utils.book_new()
  const sheet = XLSX.utils.aoa_to_sheet(matrix)
  if (mutate) mutate(sheet, workbook)
  XLSX.utils.book_append_sheet(workbook, sheet, sheetName)
  return XLSX.write(workbook, { type: 'array', bookType: 'xlsx' })
}

// Zip montado à mão (STORE, CRC 0): a inspeção só lê cabeçalhos. `declaredSize` é o tamanho descompactado DECLARADO.
export function buildStoredZip(entries) {
  const encoder = new TextEncoder()
  const locals = []
  const centrals = []
  let offset = 0
  for (const entry of entries) {
    const name = encoder.encode(entry.name)
    const data = entry.data ?? new Uint8Array(0)
    const declared = entry.declaredSize ?? data.length
    const local = new Uint8Array(30 + name.length)
    const localView = new DataView(local.buffer)
    localView.setUint32(0, 0x04034b50, true)
    localView.setUint16(4, 20, true)
    localView.setUint32(18, data.length, true)
    localView.setUint32(22, declared, true)
    localView.setUint16(26, name.length, true)
    local.set(name, 30)
    const central = new Uint8Array(46 + name.length)
    const centralView = new DataView(central.buffer)
    centralView.setUint32(0, 0x02014b50, true)
    centralView.setUint16(4, 20, true)
    centralView.setUint16(6, 20, true)
    centralView.setUint32(20, data.length, true)
    centralView.setUint32(24, declared, true)
    centralView.setUint16(28, name.length, true)
    centralView.setUint32(42, offset, true)
    central.set(name, 46)
    locals.push(local, data)
    centrals.push(central)
    offset += local.length + data.length
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0)
  const end = new Uint8Array(22)
  const endView = new DataView(end.buffer)
  endView.setUint32(0, 0x06054b50, true)
  endView.setUint16(8, entries.length, true)
  endView.setUint16(10, entries.length, true)
  endView.setUint32(12, centralSize, true)
  endView.setUint32(16, offset, true)
  const parts = [...locals, ...centrals, end]
  const zip = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let cursor = 0
  for (const part of parts) {
    zip.set(part, cursor)
    cursor += part.length
  }
  return zip
}
