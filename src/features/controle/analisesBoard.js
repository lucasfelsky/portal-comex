// Agregação das Análises de custo (C8). Módulo PURO: sem React, sem Firestore e sem relógio (a data de hoje chega como `todayKey`).
// O custo NÃO é calculado aqui: a página roda o motor de custo (o mesmo da lista) e passa o resultado em cada linha.
// Este módulo só filtra e SOMA o que o motor devolveu (custo operacional, kg líquidos e mercadoria em R$).
//
// linha = { control, result, etd }   (result = ControlResult do motor; etd = data-base 'YYYY-MM-DD' resolvida pela página)
import { isValidDateKey } from './controlTariffs'
import { addDays, formatNumber, podLabel } from './controlView'

export const ANALISES_PERIODS = ['ano', '12m', 'tudo']
export const ANALISES_RANK_MIN_KG = 1000
export const ANALISES_RANK_SIZE = 5
// "Custo sobre a mercadoria": com a mercadoria somada abaixo deste piso (R$) o percentual não diz nada (R$ 9 mil de custo sobre R$ 800 de
// mercadoria dá mais de 1.000%). A conta continua em `aggregate().costOverFob`; a TELA mostra "–" com o motivo no title.
export const COST_OVER_FOB_MIN_FOB_BRL = 10000
const LAST_12_MONTHS_DAYS = 365

const compareText = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'pt-BR')

export function rowPod(row) {
  return podLabel(row?.control?.pod ?? row?.control?.draft?.pod)
}

export function rowKind(row) {
  return row?.control?.kind ?? ''
}

// Ano do período "Embarques de AAAA": o ano de hoje (nada fixo no código).
export function analisesYear(todayKey) {
  return isValidDateKey(todayKey) ? todayKey.slice(0, 4) : ''
}

// Por que a linha não entra: 'sem-etd' (prévia), 'sem-peso' (sem kg líquidos) ou 'sem-custo' (tarifa/PTAX faltando no motor).
// null = entra nas análises.
export function exclusionReason(row) {
  if (!isValidDateKey(row?.etd)) return 'sem-etd'
  const result = row?.result
  if (!(result?.quantities?.netKg > 0)) return 'sem-peso'
  const warnings = Array.isArray(result?.warnings) ? result.warnings : []
  const missingRate = warnings.some((code) => code.startsWith('sem-tarifa:') || code === 'sem-ptax')
  if (missingRate || result?.totals?.operationalBrl == null || result?.totals?.netKgBrl == null) return 'sem-custo'
  return null
}

function inPeriod(etd, period, todayKey) {
  if (period === 'tudo') return true
  if (period === '12m') {
    const limit = addDays(todayKey, -LAST_12_MONTHS_DAYS)
    return limit !== null && etd >= limit
  }
  const year = analisesYear(todayKey)
  return year !== '' && etd.startsWith(`${year}-`)
}

// Aplica universo + filtros. -> { rows, excluded: { semEtd, semPeso, semCusto } }
// `semEtd` conta as prévias (sem ETD não há período); `semPeso` e `semCusto` contam só o que passou pelos filtros de período,
// tipo e porto (assim "N controles sem custo calculável" descreve o que o admin está olhando).
export function filterAnalisesRows(rows, { period = 'tudo', kind = 'all', pod = 'all', todayKey } = {}) {
  const kept = []
  const excluded = { semEtd: 0, semPeso: 0, semCusto: 0 }
  for (const row of rows ?? []) {
    const reason = exclusionReason(row)
    if (reason === 'sem-etd') {
      excluded.semEtd += 1
      continue
    }
    if (kind !== 'all' && rowKind(row) !== kind) continue
    if (pod !== 'all' && rowPod(row) !== pod) continue
    if (!inPeriod(row.etd, period, todayKey)) continue
    if (reason === 'sem-peso') excluded.semPeso += 1
    else if (reason === 'sem-custo') excluded.semCusto += 1
    else kept.push(row)
  }
  return { rows: kept, excluded }
}

// -> { n, kg, cost, fob, net, costOverFob }. `net` é ponderado pelo peso (Σ custo ÷ Σ kg), nunca a média dos Net/kg.
export function aggregate(rows) {
  let kg = 0
  let cost = 0
  let fob = 0
  for (const row of rows ?? []) {
    kg += row.result.quantities.netKg
    cost += row.result.totals.operationalBrl
    fob += row.result.merchandise?.fobBrl ?? 0
  }
  return {
    n: (rows ?? []).length,
    kg,
    cost,
    fob,
    net: kg > 0 ? cost / kg : null,
    costOverFob: fob > 0 ? cost / fob : null,
  }
}

// -> [{ key, n, kg, cost, fob, net, costOverFob }] na ordem em que as chaves aparecem.
export function groupBy(rows, keyFn) {
  const groups = new Map()
  for (const row of rows ?? []) {
    const key = keyFn(row)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
  }
  return [...groups.entries()].map(([key, list]) => ({ key, ...aggregate(list) }))
}

// Mês de EMBARQUE ('AAAA-MM' do ETD), do mais antigo para o mais novo.
export function byMonth(rows) {
  return groupBy(rows, (row) => row.etd.slice(0, 7)).sort((a, b) => compareText(a.key, b.key))
}

const byCountDesc = (a, b) => b.n - a.n || compareText(a.key, b.key)

export function byPod(rows) {
  return groupBy(rows, rowPod).sort(byCountDesc)
}

export function byKind(rows) {
  return groupBy(rows, rowKind).sort(byCountDesc)
}

// Ranking por Net/kg do controle (o do motor), só de quem tem ao menos 1.000 kg líquidos. Empate: ordem do processo.
// -> { top: 5 mais caros (maior primeiro), bottom: 5 mais baratos (menor primeiro) }
export function ranking(rows) {
  const eligible = (rows ?? [])
    .filter((row) => row.result.quantities.netKg >= ANALISES_RANK_MIN_KG)
    .map((row) => ({ ...row, kg: row.result.quantities.netKg, net: row.result.totals.netKgBrl }))
  const tie = (a, b) => compareText(a.control?.processRef, b.control?.processRef)
  const top = [...eligible].sort((a, b) => b.net - a.net || tie(a, b)).slice(0, ANALISES_RANK_SIZE)
  const bottom = [...eligible].sort((a, b) => a.net - b.net || tie(a, b)).slice(0, ANALISES_RANK_SIZE)
  return { top, bottom }
}

// "R$ 8,47 mi" (a partir de 1 milhão), "R$ 9,3 mil" (de mil a 1 milhão) ou "R$ 812,35" (abaixo de mil). Arredondar para cima até
// "1.000,0 mil" passa para "mi".
export function formatCostCompact(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '–'
  if (value >= 1e6 || (value >= 1e3 && Math.round(value / 100) / 10 >= 1000)) return `R$ ${formatNumber(value / 1e6, 2)} mi`
  if (value >= 1e3) return `R$ ${formatNumber(value / 1e3, 1)} mil`
  return `R$ ${formatNumber(value, 2)}`
}

// Texto do KPI "Custo sobre a mercadoria" a partir de `aggregate()`. -> { text, title }: percentual com 1 casa, ou "–" (e, com
// controles na conta, o motivo no title) quando não há mercadoria ou ela está abaixo do piso.
export function costOverFobView(agg) {
  if (!agg || !(agg.n > 0)) return { text: '–', title: '' }
  if (!(agg.fob > 0)) return { text: '–', title: 'Sem valor de mercadoria nos controles deste filtro.' }
  if (agg.fob < COST_OVER_FOB_MIN_FOB_BRL || agg.costOverFob === null) {
    return {
      text: '–',
      title: `Mercadoria somada de R$ ${formatNumber(agg.fob, 0)}, abaixo de R$ ${formatNumber(COST_OVER_FOB_MIN_FOB_BRL, 0)}: o percentual não é significativo.`,
    }
  }
  return { text: `${formatNumber(agg.costOverFob * 100, 1)}%`, title: '' }
}

// Escala do gráfico de barras: topo no teto PAR do maior Net/kg (mínimo 2) e 3 marcas (0, metade, topo).
export function chartScale(maxNet) {
  const max = Math.max(Number.isFinite(maxNet) ? maxNet : 0, 1)
  const top = Math.ceil(max / 2) * 2
  return { top, ticks: [0, top / 2, top] }
}
