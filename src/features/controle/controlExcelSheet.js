import { resolveStorageTable } from './controlEngine'
import {
  CONTROL_EXCEL_COST_SLOTS,
  CONTROL_EXCEL_FIRST_COST_ROW,
  CONTROL_EXCEL_LAYOUTS,
  CONTROL_EXCEL_MAX_ITEMS,
  CONTROL_EXCEL_MAX_PACKING,
  layoutForControl,
} from './controlExcelLayout'
import { isPrevisionControl } from './controlModel'
import { dateKeyToExcelSerial } from './prazosSheet'

// Controle + resultado do motor -> células da aba (C6.1). Módulo PURO (sem React, sem Firestore, sem xlsx).
// Cada célula calculada leva a FÓRMULA do modelo e o VALOR do motor como cache (P-C6-1); as correções do Portal (mínimo Itapoá/NVT,
// IMO) entram como fórmula (P-C6-2). As 3 marcadoras que o parser C2 exige: `Y8 = AD37` (LCL), seguro `(AD4+AD5)*AB22*AC22` e IOF
// `(<ABs>)*<taxa>`. Células: Map<endereço, { t: 'n'|'s'|'e', v, f?, style }>; t 's' com `f` = fórmula de resultado texto.

const s = (fmt, extra = {}) => ({ fmt, ...extra })
const RS = s('rs')
const USD = s('usd')
const CENTER = { h: 'center' }
const FX4 = s('fx4', CENTER)
const INPUT = { fill: 'input' }
const ERR = '#DIV/0!'
const PREFILL_LAST_ROW = 40

const isNum = (value) => typeof value === 'number' && Number.isFinite(value)
const pctOf = (value) => Number((Number(value) / 100).toPrecision(12))

// Cache das linhas de item vazias (I e J vazios): o que a fórmula do modelo devolve com S12 (= S9/S11) possivelmente em erro.
function blankRowCaches(incoterm, itemsKg) {
  const zero = { t: 'n', v: 0 }
  const text = { t: 's', v: '' }
  if (incoterm !== 'FOB' && incoterm !== 'CFR') return { k: text, l: text, m: text }
  if (itemsKg > 0) return { k: zero, l: zero, m: zero }
  // sem itens S12 é erro: o IFERROR devolve vazio na coluna que usa S12
  return incoterm === 'FOB' ? { k: zero, l: text, m: text } : { k: text, l: zero, m: zero }
}

function rowRange(layoutKey, packingCount) {
  return Math.max(layoutKey === 'LCL' ? 41 : 40, 17 + packingCount)
}

// Avisos de exportação (J.2-8). `reimport`: o arquivo não volta igual se for reimportado; `incomplete`: o custo está incompleto.
const WARNING_TEXTS = {
  'outros-custos': ['reimport', 'Há mais de 13 linhas de custo: as excedentes foram somadas em "Outros custos".'],
  'itens-demais': ['reimport', `Há mais de ${CONTROL_EXCEL_MAX_ITEMS} itens: o leitor da planilha só lê ${CONTROL_EXCEL_MAX_ITEMS}.`],
  'packing-demais': ['reimport', `Há mais de ${CONTROL_EXCEL_MAX_PACKING} linhas de packing: o leitor da planilha só lê ${CONTROL_EXCEL_MAX_PACKING}.`],
  'dg-lcl': ['reimport', 'Carga perigosa no LCL: a planilha não guarda esse dado, e a armazenagem voltaria sem o fator IMO.'],
  'usd-por-cbm': ['reimport', 'Há linha de custo em US$ por CBM: ela é exportada só como valor fixo.'],
  'sem-packing-list': ['incomplete', 'Custo incompleto: o controle não tem packing list.'],
  'sem-ptax': ['incomplete', 'Custo incompleto: o controle não tem PTAX.'],
  'incoterm-nao-suportado': ['incomplete', 'Custo incompleto: incoterm diferente de FOB e CFR.'],
}

// -> [{ code, kind: 'reimport' | 'incomplete', text }]
export function describeExportWarnings(warnings) {
  return (Array.isArray(warnings) ? warnings : []).map((code) => {
    if (WARNING_TEXTS[code]) return { code, kind: WARNING_TEXTS[code][0], text: WARNING_TEXTS[code][1] }
    if (String(code).startsWith('sem-tarifa:')) return { code, kind: 'incomplete', text: `Custo incompleto: falta a tarifa ${String(code).slice('sem-tarifa:'.length)}.` }
    return { code, kind: 'incomplete', text: `Aviso: ${code}.` }
  })
}

function dmy(dateKey) {
  const [year, month, day] = String(dateKey ?? '').split('-')
  return year && month && day ? `${day}/${month}/${year}` : ''
}

function exportNote(control, warnings, { exportedAtKey, exportedAtTime }) {
  const prevision = isPrevisionControl(control)
  const historic = !prevision && (control?.status === 'historico' || control?.processId === null || control?.processId === undefined)
  const origin = historic ? 'Histórico (somente leitura) · PTAX da planilha' : prevision ? 'Previsão (sem processo) · datas previstas' : 'Vinculado ao processo'
  const lines = [`Exportado do Portal COMEX em ${dmy(exportedAtKey)}${exportedAtTime ? ` às ${exportedAtTime}` : ''} · revisão ${control?.revision ?? '-'} · ${origin}`]
  for (const warning of describeExportWarnings(warnings)) lines.push(warning.text)
  return lines.join('\n')
}

// Linha de custo na ordem da tela: bases e moedas -> como o modelo calcula a coluna AD (o parser reconhece por casamento numérico).
function writeCostLine(put, row, line, cost, rates, warnings) {
  const ab = `AB${row}`
  const ad = `AD${row}`
  put(`AA${row}`, { t: 's', v: String(line.label ?? line.key ?? ''), style: s('general') })
  const brl = line.brl
  const usd = cost.currency === 'USD'
  const basis = cost.basis ?? 'shipment'
  // linha 'override' (valor fixo) que a planilha deixa na base do IOF: o motor soma o valor, então a linha leva a AB (e a fórmula AD = AB)
  const asOverride = cost.override === true && cost.iofBase !== true
  if (asOverride || (usd && basis === 'cbm')) {
    if (usd && basis === 'cbm' && cost.override !== true) warnings.add('usd-por-cbm')
    put(ad, { t: 'n', v: brl, style: s('rs', CENTER) })
    return
  }
  const value = Number.isFinite(Number(cost.value)) ? Number(cost.value) : 0
  put(ab, { t: 'n', v: value, style: usd ? s('usd', { h: 'center' }) : s('rs', { h: 'center' }) })
  if (usd) put(`AC${row}`, { t: 'n', v: rates.ptaxWithMargin, f: '$AC$7', style: FX4 })
  const formula = {
    'USD|container': `AB${row}*$W$16*AC${row}`,
    'USD|shipment': `AB${row}*AC${row}`,
    'BRL|container': `AB${row}*$W$16`,
    'BRL|shipment': `AB${row}`,
    'BRL|cbm': `AB${row}*$V$16`,
  }[`${usd ? 'USD' : 'BRL'}|${basis}`]
  put(ad, { t: 'n', v: brl, f: formula, style: s('rs', CENTER) })
}

export function buildControlSheetCells(control, result, { exportedAtKey = '', exportedAtTime = '' } = {}) {
  const layoutKey = layoutForControl(control)
  const layout = CONTROL_EXCEL_LAYOUTS[layoutKey]
  const lcl = layoutKey === 'LCL'
  const cells = new Map()
  const put = (addr, cell) => cells.set(addr, cell)
  const warnings = new Set()
  const draft = control?.draft ?? {}
  const items = Array.isArray(control?.items) ? control.items : []
  const packing = Array.isArray(control?.packingList) ? control.packingList : []
  const costs = (Array.isArray(control?.operationalCosts) ? control.operationalCosts : []).filter((cost) => cost.key !== 'iof')
  const iofLine = (control?.operationalCosts ?? []).find((cost) => cost.key === 'iof') ?? null
  const q = result.quantities
  const rates = result.rates
  const tariffs = control?.tariffs ?? {}
  const tributos = tariffs.tributos?.values ?? null
  const cacheNum = (value, fallback = '') => (isNum(value) ? { t: 'n', v: value } : { t: fallback === ERR ? 'e' : 's', v: fallback })

  // --- rótulos fixos do modelo
  for (const [addr, text, style] of layout.labels) put(addr, { t: 's', v: text ?? '', style })

  // --- avisos de limite do parser
  if (items.length > CONTROL_EXCEL_MAX_ITEMS) warnings.add('itens-demais')
  if (packing.length > CONTROL_EXCEL_MAX_PACKING) warnings.add('packing-demais')
  if (lcl && control?.dangerousGoods === true) warnings.add('dg-lcl')
  if (!(rates.ptax > 0)) warnings.add('sem-ptax')
  for (const code of result.warnings ?? []) warnings.add(code)

  // --- itens (linha 2 em diante): A:J entradas; K:O fórmulas do modelo (sem IFS de matriz) com o cache do motor
  items.forEach((item, index) => {
    const r = index + 2
    const res = result.items[index]
    const order = String(item.orderNumber ?? '')
    if (order !== '') put(`A${r}`, /^[1-9]\d{0,14}$/.test(order) ? { t: 'n', v: Number(order) } : { t: 's', v: order })
    const poSerial = dateKeyToExcelSerial(item.poDate)
    if (poSerial !== null) put(`B${r}`, { t: 'n', v: poSerial, style: s('date') })
    if (item.po) put(`C${r}`, { t: 's', v: String(item.po) })
    if (item.sqCode) put(`D${r}`, { t: 's', v: String(item.sqCode) })
    if (item.description) put(`E${r}`, { t: 's', v: String(item.description) })
    if (item.ncm) put(`F${r}`, { t: 's', v: String(item.ncm) })
    put(`G${r}`, { t: 'n', v: pctOf(item.ipiPct ?? 0), style: s('pct2') })
    put(`H${r}`, { t: 'n', v: pctOf(item.iiPct ?? 0), style: s('pct2') })
    put(`I${r}`, { t: 'n', v: Number(item.qtyKg) || 0 })
    put(`J${r}`, { t: 'n', v: Number(item.priceUsd) || 0 })
    if (item.excludedFromCost === true) {
      put(`O${r}`, { ...cacheNum(res.netKgBrl), f: `IFERROR((J${r}*$AF$2)+$Y$11,"")`, style: s('rs', { h: 'right' }) })
      return
    }
    put(`K${r}`, { ...cacheNum(res.fobUsd), f: `IFERROR(IF($V$12="FOB",J${r}*I${r},IF($V$12="CFR",(J${r}-$S$12)*I${r},"")),"")`, style: s('usd', { h: 'right' }) })
    put(`L${r}`, { ...cacheNum(res.cfrUsd), f: `IFERROR(IF($V$12="FOB",(J${r}+$S$12)*I${r},IF($V$12="CFR",J${r}*I${r},"")),"")`, style: s('usd', { h: 'right' }) })
    put(`M${r}`, { ...cacheNum(res.iiBrl), f: `IFERROR(L${r}*H${r}*$AF$2,"")`, style: s('rs', { h: 'right' }) })
    put(`N${r}`, { ...cacheNum(res.ipiBrl), f: `IFERROR(((L${r}*$AF$2)+M${r})*G${r},"")`, style: s('rs', { h: 'right' }) })
    put(`O${r}`, { ...cacheNum(res.netKgBrl), f: `IFERROR((J${r}*$AF$2)+$Y$11+(M${r}/I${r}),"")`, style: s('rs', { h: 'right' }) })
  })

  // linhas de item vazias até a 40: o modelo já traz K..O preenchidos (quem edita só digita A:J). O cache vem da mesma fórmula.
  const blank = blankRowCaches(control?.incoterm, q.itemsKg)
  for (let r = items.length + 2; r <= PREFILL_LAST_ROW; r += 1) {
    put(`K${r}`, { ...blank.k, f: `IFERROR(IF($V$12="FOB",J${r}*I${r},IF($V$12="CFR",(J${r}-$S$12)*I${r},"")),"")`, style: s('usd', { h: 'right' }) })
    put(`L${r}`, { ...blank.l, f: `IFERROR(IF($V$12="FOB",(J${r}+$S$12)*I${r},IF($V$12="CFR",J${r}*I${r},"")),"")`, style: s('usd', { h: 'right' }) })
    put(`M${r}`, { ...blank.m, f: `IFERROR(L${r}*H${r}*$AF$2,"")`, style: s('rs', { h: 'right' }) })
    put(`N${r}`, { ...blank.m, f: `IFERROR(((L${r}*$AF$2)+M${r})*G${r},"")`, style: s('rs', { h: 'right' }) })
    put(`O${r}`, { t: 's', v: '', f: `IFERROR((J${r}*$AF$2)+$Y$11+(M${r}/I${r}),"")`, style: s('rs', { h: 'right' }) })
  }

  // --- packing (linha 18 em diante) e totais R16:W16
  packing.forEach((line, index) => {
    const r = 18 + index
    if (line.po) put(`Q${r}`, { t: 's', v: String(line.po) })
    for (const [col, key, fmt] of [['R', 'netKg', 'n2'], ['S', 'grossKg', 'n2'], ['T', 'pkgs', 'n0'], ['U', 'plt', 'n0'], ['V', 'cbm', 'n3']]) {
      put(`${col}${r}`, { t: 'n', v: Number(line[key]) || 0, style: s(fmt) })
    }
  })
  const lastPacking = rowRange(layoutKey, packing.length)
  const pkgs = packing.reduce((sum, line) => sum + (Number(line.pkgs) || 0), 0)
  const sums = [['R', q.netKg, 'n2'], ['S', q.grossKg, 'n2'], ['T', pkgs, 'n0'], ['U', q.pallets, 'n0'], ['V', q.cbm, 'n3']]
  for (const [col, value, fmt] of sums) {
    put(`${col}16`, { t: 'n', v: value, f: `SUM(${col}18:${col}${lastPacking})`, style: s(fmt, { h: 'center', ...(col === 'R' ? { b: true, fill: 'input' } : {}) }) })
  }
  if (Number.isInteger(draft.containers) && draft.containers >= 0) put('W16', { t: 'n', v: draft.containers, style: s('n1', { h: 'center', ...INPUT }) })
  else put('W16', { t: 'n', v: q.containers, f: 'ROUNDUP(V16/56,0)', style: s('n1', { h: 'center', ...INPUT }) })

  // --- dados do draft (Q17, R15, T15:V15, V8, V9, V12)
  put('Q17', { t: 's', v: String(control?.processRef ?? ''), style: s('general', INPUT) })
  put('R15', { t: 's', v: String(draft.pod ?? control?.pod ?? ''), style: s('general', { b: true, fill: 'orange', h: 'center' }) })
  put('S15', { t: 's', v: '', style: s('general', { b: true, fill: 'orange', h: 'center' }) })
  for (const [addr, key, fill, fmt] of [['T15', 'ddl', 'red', 'dm'], ['U15', 'etd', 'input', 'dm'], ['V15', 'eta', 'input', 'date']]) {
    const serial = dateKeyToExcelSerial(draft[key])
    if (serial !== null) put(addr, { t: 'n', v: serial, style: s(fmt, { b: true, fill, h: 'center' }) })
    else put(addr, { t: 's', v: '', style: s(fmt, { b: true, fill, h: 'center' }) })
  }
  if (isNum(result.draftCheck.transitDays)) {
    put('W15', { t: 'n', v: result.draftCheck.transitDays, f: 'V15-U15', style: s('general', CENTER) })
  }
  if (isNum(draft.oceanFreightPerCntrUsd)) put('V8', { t: 'n', v: draft.oceanFreightPerCntrUsd, style: s('usd', INPUT) })
  else put('V8', { t: 's', v: '', style: s('usd', INPUT) })
  if (isNum(draft.thcPerCntrBrl)) put('V9', { t: 'n', v: draft.thcPerCntrBrl, style: s('rs', INPUT) })
  put('V12', { t: 's', v: String(control?.incoterm ?? ''), style: s('general', { b: true, fill: 'incoterm', h: 'center' }) })
  const gross = q.grossKg
  put('S8', { t: 'n', v: gross, f: 'S16', style: s('n2') })
  put('S9', { t: 'n', v: result.freight.totalUsd, f: 'V8*$W$16', style: USD })
  put('S10', { ...cacheNum(gross > 0 ? result.freight.totalUsd / gross : null, ERR), f: 'S9/S8', style: s('usd4') })
  put('S11', { t: 'n', v: q.itemsKg, f: 'SUM(I:I)', style: s('n2') })
  put('S12', { ...cacheNum(q.itemsKg > 0 ? result.freight.cfrAddPerKgUsd : null, ERR), f: 'S9/S11', style: s('usd4', { b: true, fill: 'orange' }) })
  put('S13', { t: 'n', v: result.draftCheck.thcTotalBrl, f: 'V9*$W$16', style: s('rs', INPUT) })

  // --- câmbio: AD2 (número), AF2, AC7 (PTAX + margem), AB3..AD5
  put('AD2', { t: 'n', v: rates.ptax, style: s('rs4', { b: true, fill: 'head', h: 'center' }) })
  put('AF2', { t: 'n', v: rates.ptax, f: 'AD2', style: s('rs4', { b: true, fill: 'head', h: 'center' }) })
  const marginText = String(Number(rates.marginPct.toFixed(4))).replace('.', ',')
  put('AA7', { t: 's', v: `PTAX + ${marginText}%`, style: s('general', { b: true }) })
  put('AC7', { t: 'n', v: rates.ptaxWithMargin, f: `AD2*${Number((1 + rates.marginPct / 100).toPrecision(12))}`, style: s('fx4', { h: 'center', fill: 'total' }) })
  put('AB3', { t: 'n', v: q.itemsKg, f: 'S11', style: s('usd', { b: true }) })
  put('AB4', { t: 'n', v: result.merchandise.fobUsd, f: 'SUM(K:K)', style: s('usd', { b: true }) })
  put('AC4', { t: 'n', v: rates.ptax, f: '$AD$2', style: FX4 })
  put('AD4', { t: 'n', v: result.merchandise.fobBrl, f: 'AC4*AB4', style: s('rs', { b: true }) })
  put('AB5', { t: 'n', v: result.freight.totalUsd, f: 'S9', style: s('usd', CENTER) })
  put('AC5', { t: 'n', v: rates.ptax, f: '$AD$2', style: FX4 })
  put('AD5', { t: 'n', v: result.merchandise.freightBrl, f: 'AC5*AB5', style: s('rs', { b: true }) })

  // --- custos operacionais: frete (linha 8), linhas 9..21, seguro (22), IOF (23), total (24)
  const fob = control?.incoterm === 'FOB'
  put('AB8', fob ? { t: 'n', v: result.freight.totalUsd, f: 'IF($V$12="FOB",S9,"")', style: s('usd', { h: 'right' }) } : { t: 's', v: '', f: 'IF($V$12="FOB",S9,"")', style: s('usd', { h: 'right' }) })
  put('AC8', { t: 'n', v: rates.ptaxWithMargin, f: '$AC$7', style: FX4 })
  put('AD8', fob ? { t: 'n', v: result.operational.freight.brl, f: 'IFERROR(AC8*AB8,"")', style: s('rs', CENTER) } : { t: 's', v: '', f: 'IFERROR(AC8*AB8,"")', style: s('rs', CENTER) })

  const lines = result.operational.lines
  let shown = costs.map((cost, index) => ({ cost, line: lines[index] }))
  let collapsedAffectsIof = false
  if (shown.length > CONTROL_EXCEL_COST_SLOTS) {
    const rest = shown.slice(CONTROL_EXCEL_COST_SLOTS - 1)
    shown = shown.slice(0, CONTROL_EXCEL_COST_SLOTS - 1)
    const total = rest.reduce((sum, entry) => sum + (entry.line?.brl ?? 0), 0)
    collapsedAffectsIof = rest.some(({ cost }) => cost.iofBase === true || (cost.iofBase === undefined && cost.currency === 'USD'))
    shown.push({
      cost: { currency: 'BRL', basis: 'shipment', override: true, value: total },
      line: { label: `Outros custos (${rest.length} linhas)`, brl: total },
    })
    warnings.add('outros-custos')
  }
  const rowOfShown = []
  shown.forEach((entry, index) => {
    const row = CONTROL_EXCEL_FIRST_COST_ROW + index
    rowOfShown.push(row)
    writeCostLine(put, row, entry.line, entry.cost, rates, warnings)
  })

  // seguro (22): automático -> fórmula marcadora; negociado -> só valor; sem seguro -> linha vazia
  const insurance = result.operational.insurance
  put('AA22', { t: 's', v: 'Seguro Internacional', style: s('general') })
  let insuranceBaseUsd = 0
  if (insurance.mode === 'auto') {
    put('AB22', { t: 'n', v: pctOf(tributos?.insurancePct ?? 0), style: s('pct4', CENTER) })
    put('AC22', { t: 'n', v: rates.ptaxWithMargin, f: '$AC$7', style: FX4 })
    put('AD22', { t: 'n', v: insurance.brl, f: '(AD4+AD5)*AB22*AC22', style: s('rs', CENTER) })
  } else if (insurance.mode === 'manual') {
    insuranceBaseUsd = Number(iofLine?.insuranceBaseUsd) || 0
    if (insuranceBaseUsd > 0) put('AB22', { t: 'n', v: insuranceBaseUsd, style: s('usd', CENTER) })
    put('AD22', { t: 'n', v: insurance.brl, style: s('rs', CENTER) })
  }

  // IOF (23): automático -> (ABs da base)*taxa; digitado -> valor; sem linha -> vazio
  if (iofLine) {
    const iof = result.operational.iof
    const iofPct = tributos?.iofPct ?? 0
    put('AA23', { t: 's', v: `IOF (${String(Number(Number(iofPct).toFixed(4))).replace('.', ',')}%)`, style: s('general') })
    put('AC23', { t: 'n', v: rates.ptaxWithMargin, f: '$AC$7', style: FX4 })
    if (iof?.mode === 'auto' && !collapsedAffectsIof) {
      const refs = []
      if (iofLine.iofBase !== false && fob) refs.push('AB8')
      shown.forEach((entry, index) => {
        const { cost } = entry
        const inBase = cost.iofBase === true || (cost.iofBase === undefined && cost.currency === 'USD')
        if (inBase && !(cost.override === true && cost.iofBase !== true)) refs.push(`AB${rowOfShown[index]}`)
      })
      if (insuranceBaseUsd > 0) refs.push('AB22')
      put('AB23', { t: 'n', v: iof.usd ?? 0, f: `(${refs.length ? refs.join('+') : '0'})*${Number(pctOf(iofPct))}`, style: s('usd', CENTER) })
    } else {
      put('AB23', { t: 'n', v: iof?.usd ?? 0, style: s('usd', CENTER) })
    }
    put('AD23', { t: 'n', v: iof?.brl ?? 0, f: 'AC23*AB23', style: s('rs', CENTER) })
  }
  put('AD24', { t: 'n', v: result.operational.totalBrl, f: 'SUM(AD7:AD23)', style: s('rs', { b: true, fill: 'total' }) })

  // --- armazenagem, AFRMM e despachante (blocos por layout)
  writeStorage(put, { layoutKey, control, result, tariffs })
  const c = layout.cells
  const afrmmRow = Number(c.afrmmPct.slice(2))
  put(c.afrmmPct, { t: 'n', v: pctOf(tributos?.afrmmPct ?? 0), style: s('pct1', CENTER) })
  put(`AD${afrmmRow}`, { t: 'n', v: result.afrmm.afrmmBrl ?? 0, f: `AC${afrmmRow}*AD5`, style: RS })
  put(c.ceFee, { t: 'n', v: tributos?.ceFeeBrl ?? 0, style: RS })
  put(c.afrmmTotal, { t: 'n', v: result.afrmm.brl ?? 0, f: `SUM(AD${afrmmRow}:${c.ceFee})`, style: s('rs', { b: true, fill: 'total' }) })
  const broker = tariffs.despachante?.values ?? null
  put(c.brokerFee, { t: 'n', v: broker?.brokerFeeBrl ?? 0, style: RS })
  put(c.brokerSiscomex, { t: 'n', v: broker?.siscomexMinBrl ?? 0, style: RS })
  put(c.brokerTotal, { t: 'n', v: result.broker.totalBrl ?? 0, f: `SUM(${c.brokerFee}:${c.brokerSiscomex})`, style: s('rs', { b: true, fill: 'total' }) })

  // --- resumo X:Y
  const ySummary = [
    ['Y2', result.taxes.ii, 'SUM(M:M)'],
    ['Y3', result.taxes.ipi, 'SUM(N:N)'],
    ['Y4', result.taxes.pis, 'SUM(L:L)*AF2*W4'],
    ['Y5', result.taxes.cofins, 'SUM(L:L)*AF2*W5'],
    ['Y6', result.afrmm.brl, c.afrmmTotal],
    ['Y7', result.operational.totalBrl, 'AD24'],
    ['Y8', result.storage.totalBrl, c.storageTotal],
    ['Y9', result.broker.totalBrl, c.brokerTotal],
  ]
  for (const [addr, value, formula] of ySummary) put(addr, { ...cacheNum(value, ERR), f: formula, style: RS })
  put('W4', { t: 'n', v: pctOf(tributos?.pisPct ?? 0), style: s('pct2', INPUT) })
  put('W5', { t: 'n', v: pctOf(tributos?.cofinsPct ?? 0), style: s('pct2', INPUT) })
  put('Y11', { ...cacheNum(result.totals.netKgBrl, ERR), f: '(SUM(Y6:Y9)/R16)', style: RS })
  put('Y13', { ...cacheNum(result.totals.netKgUsd, ERR), f: 'Y11/AF2', style: USD })

  const warningList = [...warnings]
  put('Q2', { t: 's', v: exportNote(control, warningList, { exportedAtKey, exportedAtTime }), style: s('general', { b: true, h: 'left', v: 'center', wrap: true }) })

  return { cells, merges: layout.merges, cols: layout.cols, rowHeights: layout.rowHeights, layoutKey, warnings: warningList }
}

function writeStorage(put, { layoutKey, control, result, tariffs }) {
  const table = resolveStorageTable({ ...control, tariffs })
  const values = tariffs?.[table]?.values ?? null
  const storage = result.storage
  if (!values || !storage || storage.totalBrl === null) return
  const lineBrl = (key) => storage.lines.find((line) => line.key === key)?.brl ?? 0
  const pct = (value) => pctOf(value ?? 0)
  if (layoutKey === 'FCL') {
    const dg = table === 'itapoaDg'
    put('AA26', { t: 's', v: `ARMAZENAGEM${dg ? ' DG' : ''} (1º Periodo: 5 dias)`, style: s('general', { b: true, fill: 'head' }) })
    put('AB27', { t: 'n', v: pct(values.storagePctCif), style: s('pct3', CENTER) })
    put('AD27', { t: 'n', v: lineBrl('storage'), f: 'MAX(AB27*(AD5+AD4),AF27)', style: RS })
    put('AF27', { t: 'n', v: values.minimumBrl ?? 0, style: s('rs', INPUT) })
    put('AC28', { t: 'n', v: values.containerPickupBrl ?? 0, style: RS })
    put('AD28', { t: 'n', v: lineBrl('containerPickup'), f: 'AC28*W16', style: RS })
    put('AC29', { t: 'n', v: values.weighingBrl ?? 0, style: RS })
    put('AD29', { t: 'n', v: lineBrl('weighing'), f: 'AC29*W16', style: RS })
    put('AD30', { t: 'n', v: storage.totalBrl, f: 'SUM(AD27:AD29)', style: s('rs', { b: true, fill: 'total' }) })
    return
  }
  put('AA26', { t: 's', v: `ARMAZ. ${table === 'nvtPoly' ? 'POLY' : 'NVT'} (1º Periodo: 10 dias)`, style: s('general', { b: true, fill: 'head' }) })
  put('AB27', { t: 'n', v: pct(values.storagePctCif), style: s('pct3', { h: 'center', ...INPUT }) })
  const cifBrl = result.merchandise.cifBrl
  put('AC27', { t: 'n', v: (Number(values.storagePctCif) / 100) * cifBrl, f: '($AD$4+$AD$5)*$AB$27', style: RS })
  put('AD27', { t: 'n', v: lineBrl('storage'), f: 'MAX(($AD$4+$AD$5)*$AB$27,$AF$27)', style: RS })
  put('AF27', { t: 'n', v: values.minimumBrl ?? 0, style: RS })
  put('AB28', { t: 'n', v: pct(values.storageInsurancePctCif), style: s('pct3', { h: 'center', ...INPUT }) })
  put('AC28', { t: 'n', v: (Number(values.storageInsurancePctCif) / 100) * cifBrl, f: '($AD$5+$AD$4)*$AB$28', style: RS })
  put('AD28', { t: 'n', v: lineBrl('storageInsurance'), f: 'MAX(($AD$5+$AD$4)*$AB$28,$AF$28)', style: RS })
  put('AF28', { t: 'n', v: values.storageInsuranceMinBrl ?? 0, style: RS })
  put('AC29', { t: 'n', v: values.primaryZoneBrl ?? 0, style: RS })
  put('AD29', { t: 'n', v: values.primaryZoneBrl ?? 0, style: RS })
  for (const [row, key] of [[30, 'adminFeePerHblBrl'], [31, 'weighingInOutPerHblBrl'], [32, 'lclLoadingPerHblBrl'], [33, 'emptyReturnWashPerHblBrl'], [35, 'washingPerHblBrl']]) {
    put(`AC${row}`, { t: 'n', v: values[key] ?? 0, style: RS })
    put(`AD${row}`, { t: 'n', v: values[key] ?? 0, f: `AC${row}`, style: RS })
  }
  put('AC34', { t: 'n', v: values.pickingPerPalletBrl ?? 0, style: RS })
  put('AD34', { t: 'n', v: lineBrl('pickingPerPallet'), f: 'AC34*$U$16', style: RS })
  const factor = storage.imoApplied === true ? Number(values.imoFactor) : 0
  put('AD37', { t: 'n', v: storage.totalBrl, f: factor > 0 ? `SUM(AD27:AD35)*${factor}` : 'SUM(AD27:AD35)', style: s('rs', { b: true, fill: 'total' }) })
}
