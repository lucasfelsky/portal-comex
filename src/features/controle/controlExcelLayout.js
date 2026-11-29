import { isControlSheetName } from './controlSheetParser'

// Layout do arquivo exportado do Controle (C6): o mapa do "Modelo FCL" / "Modelo LCL" da planilha, SEM nenhum número real
// e sem nome próprio (rótulos genéricos). Módulo puro: células fixas (rótulos), mesclagens, larguras e estilos.
// FCL e Consolidado usam o layout FCL; LCL e Aéreo usam o layout LCL (o parser C2 só conhece esses 2: o tipo vem do NOME da aba).

export const CONTROL_EXCEL_COST_SLOTS = 13 // linhas 9..21
export const CONTROL_EXCEL_FIRST_COST_ROW = 9
export const CONTROL_EXCEL_MAX_ITEMS = 199 // linhas 2..200 (limite do parser)
export const CONTROL_EXCEL_MAX_PACKING = 43 // linhas 18..60 (limite do parser)
export const CONTROL_EXCEL_MAX_SHEETS = 300
const SHEET_NAME_MAX = 31

// Formatos de número (os do modelo): contábil R$ e US$, 0.0000, 0.00%, data dd/mm/yy;@.
export const CONTROL_EXCEL_FORMATS = {
  general: null,
  rs: '_-[$R$-416]\\ * #,##0.00_-;\\-[$R$-416]\\ * #,##0.00_-;_-[$R$-416]\\ * "-"??_-;_-@_-',
  rs4: '_-[$R$-416]\\ * #,##0.0000_-;\\-[$R$-416]\\ * #,##0.0000_-;_-[$R$-416]\\ * "-"??_-;_-@_-',
  usd: '_-[$$-409]* #,##0.00_ ;_-[$$-409]* \\-#,##0.00\\ ;_-[$$-409]* "-"??_ ;_-@_ ',
  usd4: '_-[$$-409]* #,##0.0000_ ;_-[$$-409]* \\-#,##0.0000\\ ;_-[$$-409]* "-"??_ ;_-@_ ',
  fx4: '0.0000',
  pct2: '0.00%',
  pct1: '0.0%',
  pct3: '0.000%',
  pct4: '0.0000%',
  pct0: '0%',
  date: 'dd/mm/yy;@',
  dm: 'dd/mm',
  n2: '#,##0.00',
  n3: '#,##0.000',
  n0: '#,##0',
  n1: '0.0',
  int: '0',
}

// Cores de preenchimento (hex ARGB no styles.xml do ARQUIVO, nunca no CSS do app): as do modelo.
export const CONTROL_EXCEL_FILLS = {
  head: 'FFC5E0B3', // verde claro do cabeçalho (tema do modelo)
  total: 'FFD9D9D9', // cinza dos totais
  input: 'FFFFFF00', // amarelo das células de entrada
  orange: 'FFFFC000', // laranja (POD, Adicional CFR)
  red: 'FFFF0000', // vermelho (DDL)
  incoterm: 'FFF8CBAD', // salmão do incoterm
}

// Especificação de estilo: { fmt, b, fill, h, v, wrap }. `fmt` e `fill` são chaves das tabelas acima.
const s = (fmt, extra = {}) => ({ fmt, ...extra })
const HEAD = s('general', { b: true, fill: 'head', h: 'center' })
const HEAD_LEFT = s('general', { b: true, fill: 'head', h: 'left' })
const BOLD = s('general', { b: true })
const PLAIN = s('general')
const TOTAL_LABEL = s('general', { b: true, fill: 'total', h: 'right' })

export const STYLE_PRESETS = { HEAD, HEAD_LEFT, BOLD, PLAIN, TOTAL_LABEL }

const ITEM_HEADERS = [
  ['A1', 'PEDIDO'],
  ['B1', 'DATA PO'],
  ['C1', 'PO'],
  ['D1', 'SQ CODE'],
  ['E1', 'Descrição'],
  ['F1', 'NCM'],
  ['G1', 'IPI (%)'],
  ['H1', 'II (%)'],
  ['I1', 'QTDE'],
  ['J1', 'PREÇO'],
  ['K1', 'T.FOB'],
  ['L1', 'T.CFR'],
  ['M1', 'T. II'],
  ['N1', 'T. IPI'],
  ['O1', 'Net/Kg (R$)'],
]

// Rótulos comuns aos 2 layouts: [endereço, texto, estilo].
function commonLabels() {
  const labels = ITEM_HEADERS.map(([addr, text]) => [addr, text, HEAD])
  labels.push(
    ['Q1', 'Dados para conferência do DRAFT', HEAD],
    ['X1', 'CUSTOS E IMPOSTOS', HEAD],
    ['AA1', 'CUSTOS OPERACIONAIS', s('general', { b: true, fill: 'head', h: 'center', v: 'center' })],
    ['AD1', 'USD/BRL', HEAD],
    ['AF1', 'USD/BRL', HEAD],
    ['X2', 'II', BOLD],
    ['X3', 'IPI', BOLD],
    ['X4', 'PIS', BOLD],
    ['X5', 'COFINS', BOLD],
    ['X6', 'AFRMM', BOLD],
    ['X7', 'AGENTE', BOLD],
    ['X8', 'ARMAZENAGEM', BOLD],
    ['X9', 'DESPACHANTE', BOLD],
    ['X11', 'Custo Net/Kg (R$)', HEAD_LEFT],
    ['X13', 'Custo Net/Kg (USD)', HEAD_LEFT],
    ['X17', 'NAVIO:', HEAD],
    ['X20', 'HBL:', HEAD],
    ['X23', 'CNTR(s)', HEAD],
    ['AA3', 'QTDE (KG)', BOLD],
    ['AC3', 'PTAX', HEAD],
    ['AD3', '*Previsão', s('general', { b: true, fill: 'input', h: 'center' })],
    ['AA4', 'Custo da Mercadoria', BOLD],
    ['AA5', 'FRETE MARITIMO', PLAIN],
    ['AA6', 'CUSTO OPERACIONAL', s('general', { b: true, fill: 'head' })],
    ['AB6', 'USD', HEAD],
    ['AC6', 'PTAX', HEAD],
    ['AD6', 'R$', HEAD],
    ['AA8', 'FRETE MARITIMO', PLAIN],
    ['AA24', 'TOTAL', TOTAL_LABEL],
    ['S7', 'TOTAL', s('general', { b: true, h: 'center' })],
    ['T7', 'DADOS ADICIONAIS', s('general', { b: true, h: 'center' })],
    ['Q8', 'Peso Bruto Total', HEAD_LEFT],
    ['Q9', 'Frete Marítimo Total', HEAD_LEFT],
    ['Q10', 'Frete/KG', HEAD_LEFT],
    ['Q11', 'Peso Liq. Total', HEAD_LEFT],
    ['Q12', 'Adicional CFR', HEAD_LEFT],
    ['Q13', 'THC (CAPATAZIA) Total', HEAD_LEFT],
    ['T8', 'FRETE', s('general', { b: true, h: 'left' })],
    ['T9', 'THC', s('general', { b: true, h: 'left' })],
    ['T12', 'INCOTERM', s('general', { b: true, fill: 'incoterm' })],
    ['T14', 'DDL', s('general', { b: true, h: 'center' })],
    ['U14', 'ETD', s('general', { b: true, h: 'center' })],
    ['V14', 'ETA', s('general', { b: true, h: 'center' })],
    ['W14', 'TT', s('general', { b: true, h: 'center' })],
    ['Q15', 'POD:', s('general', { b: true, fill: 'orange', h: 'center' })],
    ['R17', 'Peso L', HEAD],
    ['S17', 'Peso B', HEAD],
    ['T17', 'PKGS', HEAD],
    ['U17', 'PLT', HEAD],
    ['V17', 'CBM', HEAD]
  )
  return labels
}

const BLOCK_HEAD = s('general', { b: true, fill: 'head' })
const LABEL_FIXED = s('general', { h: 'center' })

// Blocos de armazenagem, AFRMM e despachante (as linhas mudam de um layout para o outro).
const FCL_LABELS = [
  ['AA26', 'ARMAZENAGEM (1º Periodo: 5 dias)', BLOCK_HEAD],
  ['AB26', null, BLOCK_HEAD],
  ['AC26', null, BLOCK_HEAD],
  ['AD26', 'R$', HEAD],
  ['AA27', 'Armazenagem (% CIF)', PLAIN],
  ['AE27', 'Min.', s('general', { fill: 'input' })],
  ['AA28', 'RETIRADA DE CNTR', PLAIN],
  ['AB28', 'POR CNTR', LABEL_FIXED],
  ['AA29', 'PESAGEM', PLAIN],
  ['AB29', 'POR CNTR', LABEL_FIXED],
  ['AA30', 'TOTAL', TOTAL_LABEL],
  ['AA32', 'AFRMM', BLOCK_HEAD],
  ['AB32', null, BLOCK_HEAD],
  ['AC32', null, BLOCK_HEAD],
  ['AD32', 'R$', HEAD],
  ['AA33', 'AFRMM', PLAIN],
  ['AB33', '% do frete', LABEL_FIXED],
  ['AA34', 'Taxa de Utilização do CE', PLAIN],
  ['AB34', 'Fixo', LABEL_FIXED],
  ['AA35', 'TOTAL', TOTAL_LABEL],
  ['AA37', 'DESPACHANTE', BLOCK_HEAD],
  ['AB37', null, BLOCK_HEAD],
  ['AC37', null, BLOCK_HEAD],
  ['AD37', 'R$', HEAD],
  ['AA38', 'HONORARIO IMPO', PLAIN],
  ['AB38', 'FIXO', LABEL_FIXED],
  ['AA39', 'SISCOMEX (MIN.)', PLAIN],
  ['AB39', 'FIXO', LABEL_FIXED],
  ['AA40', 'TOTAL', TOTAL_LABEL],
]

const LCL_LABELS = [
  ['AA26', 'ARMAZ. NVT (1º Periodo: 10 dias)', BLOCK_HEAD],
  ['AB26', null, BLOCK_HEAD],
  ['AC26', null, BLOCK_HEAD],
  ['AD26', 'MÍNIMO', s('general', { b: true, fill: 'input' })],
  ['AA27', 'Armazenagem (% CIF)', PLAIN],
  ['AE27', 'Min.', s('general', { fill: 'input' })],
  ['AA28', 'Seguro de armazenagem (% CIF)', PLAIN],
  ['AE28', 'Min.', s('general', { fill: 'input' })],
  ['AA29', 'ZONA PRIMARIA (NVT)', PLAIN],
  ['AA30', 'TAXA ADMINISTRATIVA CONSOLIDADO', PLAIN],
  ['AB30', 'por HBL', LABEL_FIXED],
  ['AA31', 'Pesagem (IN e OUT)', PLAIN],
  ['AB31', 'por HBL', LABEL_FIXED],
  ['AA32', 'Carregamento LCL', PLAIN],
  ['AB32', 'por HBL', LABEL_FIXED],
  ['AA33', 'Devolução/Lavagem de vazio NVT', PLAIN],
  ['AB33', 'por HBL', LABEL_FIXED],
  ['AA34', 'PICKING', PLAIN],
  ['AB34', 'por PALLET', LABEL_FIXED],
  ['AA35', 'Lavação', PLAIN],
  ['AB35', 'por HBL', LABEL_FIXED],
  ['AA37', 'TOTAL', TOTAL_LABEL],
  ['AA39', 'AFRMM', BLOCK_HEAD],
  ['AB39', null, BLOCK_HEAD],
  ['AC39', null, BLOCK_HEAD],
  ['AD39', 'R$', HEAD],
  ['AA40', 'AFRMM', PLAIN],
  ['AB40', '% do frete', LABEL_FIXED],
  ['AA41', 'Taxa de Utilização do CE', PLAIN],
  ['AB41', 'Fixo', LABEL_FIXED],
  ['AA42', 'TOTAL', TOTAL_LABEL],
  ['AA44', 'DESPACHANTE', BLOCK_HEAD],
  ['AB44', null, BLOCK_HEAD],
  ['AC44', null, BLOCK_HEAD],
  ['AD44', 'R$', HEAD],
  ['AA45', 'HONORARIO IMPO', PLAIN],
  ['AB45', 'FIXO', LABEL_FIXED],
  ['AA46', 'SISCOMEX (MIN.)', PLAIN],
  ['AB46', 'FIXO', LABEL_FIXED],
  ['AA47', 'TOTAL', TOTAL_LABEL],
]

const COMMON_MERGES = ['Q1:V1', 'X1:Y1', 'AA1:AC1', 'Q2:V6', 'Q8:R8', 'Q9:R9', 'Q10:R10', 'Q11:R11', 'Q12:R12', 'Q13:R13', 'T7:V7', 'T8:U8', 'T9:U9', 'T12:U12', 'AA24:AC24']

const COMMON_COLS = { A: 6.33, B: 10.11, C: 19.33, D: 8.44, E: 26, F: 11, G: 7.33, H: 9, I: 9, J: 8.33, K: 11.11, L: 11.11, M: 11.89, N: 11.11, O: 12.66, P: 3.55, W: 6.66, X: 16.33, Y: 13.89, Z: 3.44, AA: 22.89, AB: 12.33, AC: 11.89, AD: 14.11, AE: 5.55, AF: 12.11 }

export const CONTROL_EXCEL_LAYOUTS = {
  FCL: {
    key: 'FCL',
    labels: [...commonLabels(), ...FCL_LABELS],
    merges: [...COMMON_MERGES, 'AA30:AC30', 'AA35:AC35', 'AA40:AC40'],
    cols: { ...COMMON_COLS, Q: 17.89, R: 9.66, S: 10.33, T: 7.33, U: 8.89, V: 12 },
    rowHeights: { 8: 15, 14: 15, 19: 13.5, 20: 15, 23: 15, 26: 15.75, 27: 15, 28: 15, 29: 15, 31: 14.25, 33: 15.75, 36: 15 },
    // Células da planilha por bloco (endereços usados pelo montador).
    cells: {
      afrmmPct: 'AC33',
      ceFee: 'AD34',
      afrmmTotal: 'AD35',
      brokerFee: 'AD38',
      brokerSiscomex: 'AD39',
      brokerTotal: 'AD40',
      storageTotal: 'AD30',
    },
  },
  LCL: {
    key: 'LCL',
    labels: [...commonLabels(), ...LCL_LABELS],
    merges: [...COMMON_MERGES, 'AA37:AC37', 'AA42:AC42', 'AA47:AC47'],
    cols: { ...COMMON_COLS, Q: 18.44, R: 9.44, S: 10.33, T: 7.89, U: 8.89, V: 12 },
    rowHeights: { 8: 15, 14: 15, 19: 13.5, 20: 15, 23: 15, 26: 15.75, 27: 15, 28: 15, 29: 15, 31: 14.25, 33: 15.75, 36: 15 },
    cells: {
      afrmmPct: 'AC40',
      ceFee: 'AD41',
      afrmmTotal: 'AD42',
      brokerFee: 'AD45',
      brokerSiscomex: 'AD46',
      brokerTotal: 'AD47',
      storageTotal: 'AD37',
    },
  },
}

// 'FCL' (FCL e CONSOLIDADO) | 'LCL' (LCL e AEREO).
export function layoutForControl(control) {
  return control?.kind === 'LCL' || control?.kind === 'AEREO' ? 'LCL' : 'FCL'
}

const FORBIDDEN_SHEET_CHARS = /[[\]:*?/\\]/g

function cleanSheetName(raw) {
  return String(raw ?? '')
    .replace(FORBIDDEN_SHEET_CHARS, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^'+|'+$/g, '')
}

function shortSheetName(control) {
  const ref = String(control?.processRef ?? '').trim()
  if (control?.kind === 'CONSOLIDADO') {
    // "CON CN 91-26" -> "CN91-26" (ou DG com carga perigosa); o parser reconhece CONSOLIDADO por ^(CN|DG)\d.
    const match = /(\d{1,3})-(\d{2})\s*$/.exec(ref)
    if (match) return `${control.dangerousGoods === true ? 'DG' : 'CN'}${String(Number(match[1])).padStart(2, '0')}-${match[2]}`
  }
  if (control?.kind === 'AEREO') return /AIR/i.test(ref) ? ref : `AIR ${ref}`.trim()
  return ref
}

// Nome da aba (J.2-5): o nome original quando o controle veio da planilha; senão a abreviação do padrão da planilha.
// Até 31 caracteres, sem []:*?/\, nunca nome de modelo/PRAZOS/LAVAÇÃO, único (sufixo " (2)", " (3)"...), sem diferenciar caixa.
export function buildExportSheetName(control, usedNames = new Set()) {
  let base = cleanSheetName(control?.sheetName) || cleanSheetName(shortSheetName(control)) || 'Controle'
  // nomes que o parser trata como não-controle (modelo, PRAZOS, LAVAÇÃO) e o reservado do Excel ("History") ganham prefixo
  if (!isControlSheetName(base) || /^modelo\s/i.test(base) || /^history$/i.test(base)) base = `Controle ${base}`
  base = base.slice(0, SHEET_NAME_MAX).trim()
  const taken = new Set([...usedNames].map((name) => String(name).toLowerCase()))
  let name = base
  for (let n = 2; taken.has(name.toLowerCase()); n += 1) {
    const suffix = ` (${n})`
    name = `${base.slice(0, SHEET_NAME_MAX - suffix.length).trim()}${suffix}`
  }
  return name
}

// Nome do arquivo (J.2-6): "Controle <processRef> AAAA-MM-DD.xlsx" (um controle) ou "CONTROLES-AAAA-MM-DD.xlsx" (lista).
export function exportFileName(control, todayKey) {
  if (!control) return `CONTROLES-${todayKey}.xlsx`
  const ref = String(control.processRef ?? control.sheetName ?? 'controle')
    .replace(/[\\/:*?"<>|\u0000-\u001F]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
  return `Controle ${ref || 'controle'} ${todayKey}.xlsx`
}
