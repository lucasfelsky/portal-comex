// Tarifas do Controle por vigência (C1): módulo puro, sem React e sem Firestore.
// Espelhado em `firestore.rules` (isValidControlTariff / isValidControlTariffValues); a paridade é
// testada em tests/unit/controlRulesParity.test.js. Percentuais são gravados em PONTOS PERCENTUAIS,
// como aparecem na tela (1,5% -> 1.5): o motor divide por 100. Valores em R$ são gravados como número.

export const CONTROL_TARIFF_SCHEMA_VERSION = 1

// Fixa o formato de moeda/percentual da tela: 2 casas no mínimo, até 4 quando o valor pede.
const MIN_FRACTION_DIGITS = 2
const MAX_FRACTION_DIGITS = 4

const PCT = 'pct'
const BRL = 'brl'
const FACTOR = 'factor'

// Rótulos LITERAIS do quadro 5 do mock-up aprovado (versão 6).
const ITAPOA_FIELDS = [
  { key: 'storagePctCif', label: 'Armazenagem (% do CIF)', unit: PCT },
  { key: 'minimumBrl', label: 'Mínimo (R$)', unit: BRL },
  { key: 'containerPickupBrl', label: 'Retirada de contêiner (R$)', unit: BRL },
  { key: 'weighingBrl', label: 'Pesagem (R$)', unit: BRL },
]

const NVT_FIELDS = [
  { key: 'storagePctCif', label: 'Armazenagem (% do CIF)', unit: PCT },
  { key: 'minimumBrl', label: 'Mínimo (R$)', unit: BRL },
  { key: 'storageInsurancePctCif', label: 'Seguro de armazenagem (% CIF)', unit: PCT },
  { key: 'primaryZoneBrl', label: 'Zona primária (R$)', unit: BRL },
  { key: 'adminFeePerHblBrl', label: 'Taxa administrativa por HBL (R$)', unit: BRL },
  { key: 'weighingInOutPerHblBrl', label: 'Pesagem IN e OUT por HBL (R$)', unit: BRL },
  { key: 'lclLoadingPerHblBrl', label: 'Carregamento LCL por HBL (R$)', unit: BRL },
  { key: 'emptyReturnWashPerHblBrl', label: 'Devolução e lavagem de vazio (R$)', unit: BRL },
  { key: 'pickingPerPalletBrl', label: 'Picking por pallet (R$)', unit: BRL },
  { key: 'washingPerHblBrl', label: 'Lavagem por HBL (R$)', unit: BRL },
  { key: 'storageInsuranceMinBrl', label: 'Seguro de armazenagem, mínimo (R$)', unit: BRL },
  { key: 'imoFactor', label: 'Fator da carga IMO (×)', unit: FACTOR },
]

const IMO_NOTE = 'Carga IMO: +150% sobre os serviços (fator 2,5).'

// Ordem = ordem dos cards da tela (a tabela `cambio` fica no card "Câmbio", no topo).
export const CONTROL_TARIFF_TABLES = [
  {
    table: 'cambio',
    title: 'Câmbio',
    subtitle: 'PTAX do Banco Central',
    fields: [{ key: 'ptaxMarginPct', label: 'Margem sobre o PTAX (%)', unit: PCT }],
  },
  {
    table: 'tributos',
    title: 'Tributos e taxas',
    badge: true,
    fields: [
      { key: 'pisPct', label: 'PIS', unit: PCT },
      { key: 'cofinsPct', label: 'COFINS', unit: PCT },
      { key: 'afrmmPct', label: 'AFRMM (% do frete)', unit: PCT },
      { key: 'ceFeeBrl', label: 'Taxa de utilização do CE (R$)', unit: BRL },
      { key: 'insurancePct', label: 'Seguro internacional, estimativa (% do valor)', unit: PCT },
      { key: 'iofPct', label: 'IOF sobre custos em US$', unit: PCT },
    ],
  },
  { table: 'itapoa', title: 'Itapoá', fields: ITAPOA_FIELDS, versioned: true, badge: true },
  { table: 'itapoaDg', title: 'Itapoá, carga perigosa (DG)', fields: ITAPOA_FIELDS, versioned: true, badge: true },
  { table: 'nvtBarraDoRio', title: 'NVT · Barra do Rio (LCL)', fields: NVT_FIELDS, note: IMO_NOTE },
  { table: 'nvtPoly', title: 'NVT · Poly (LCL)', fields: NVT_FIELDS, note: IMO_NOTE },
  {
    table: 'despachante',
    title: 'Despachante (Krueger)',
    fields: [
      { key: 'brokerFeeBrl', label: 'Honorário de importação (R$)', unit: BRL },
      { key: 'siscomexMinBrl', label: 'Siscomex, mínimo (R$)', unit: BRL },
    ],
    note: 'Fixos em todas as 170 abas FCL e CON.',
  },
]

export const CONTROL_TARIFF_TABLE_IDS = CONTROL_TARIFF_TABLES.map((entry) => entry.table)

// Os VALORES das tarifas (tabelas comerciais) NAO ficam no repositorio (publico): entram por importacao de
// arquivo JSON local na tela Parametros do Controle (ver controlTariffsImport.js).

export function getControlTariffTable(table) {
  return CONTROL_TARIFF_TABLES.find((entry) => entry.table === table) ?? null
}

export function getControlTariffFields(table) {
  return getControlTariffTable(table)?.fields ?? []
}

// -> 'YYYY-MM-DD' válido no calendário (rejeita 2026-02-30) ou false.
export function isValidDateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  if (year < 2000 || year > 2099) return false
  const date = new Date(year, month - 1, day)
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
}

// Data local em 'YYYY-MM-DD' montada à mão (nunca toISOString: vira o dia anterior em BRT).
export function toDateKey(date) {
  const pad = (number) => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function buildTariffId(table, validFrom) {
  return `${table}_${validFrom}`
}

// Aceita "1.234,50", "1234,5", "1,50%", "R$ 20,00" e "0.5". Com vírgula, os pontos são milhar. Sem
// vírgula, um ponto seguido de exatamente 3 dígitos é milhar ("1.234" = 1234, como em pt-BR) e
// qualquer outro ponto único é decimal ("0.5"). -> número finito >= 0, ou null quando inválido/vazio.
export function parsePtBrNumber(input) {
  if (typeof input === 'number') return Number.isFinite(input) && input >= 0 ? input : null
  if (typeof input !== 'string') return null

  let text = input.replace(/R\$/gi, '').replace(/[%×]/g, '').replace(/\s/g, '')
  if (text === '') return null

  if (text.includes(',')) {
    if (!/^\d{1,3}(\.\d{3})*,\d+$|^\d+,\d+$|^\d+,$/.test(text)) return null
    text = text.replace(/\./g, '').replace(',', '.')
  } else if (/^\d{1,3}(\.\d{3})+$/.test(text)) {
    text = text.replace(/\./g, '')
  } else if (!/^\d+(\.\d+)?$/.test(text)) {
    return null
  }

  const value = Number(text)
  return Number.isFinite(value) && value >= 0 ? value : null
}

// Número no padrão pt-BR: 2 casas no mínimo e até 4 quando o valor pede (1,234 · 1.234,00 · 12,50).
export function formatPtBr(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ''
  return value.toLocaleString('pt-BR', {
    minimumFractionDigits: MIN_FRACTION_DIGITS,
    maximumFractionDigits: MAX_FRACTION_DIGITS,
  })
}

// Texto exibido no input: percentual leva o "%" (como o mock-up); R$ e fator, só o número.
export function formatTariffField(unit, value) {
  const text = formatPtBr(value)
  if (text === '') return ''
  return unit === PCT ? `${text}%` : text
}

// Resumo curto de um valor, sem zeros à direita desnecessários (0,5% · R$ 1.234 · R$ 1.234,40).
export function formatTariffSummary(unit, value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ''
  const text = value.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: MAX_FRACTION_DIGITS })
  if (unit === PCT) return `${text}%`
  if (unit === BRL) {
    // Inteiro sem casas (R$ 1.234); com centavos, sempre 2 casas (R$ 1.234,40).
    const fractionDigits = Number.isInteger(value) ? 0 : 2
    return `R$ ${value.toLocaleString('pt-BR', { minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits })}`
  }
  return text
}

const MONTH_NAMES = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
]

// "julho" para vigência no dia 1º do ano de `todayKey`; "julho de 2025" no dia 1º de outro ano;
// "15/07/2026" quando não começa no dia 1º. Usado em "Vigente nas atracações a partir de …".
export function describeValidFrom(validFrom, todayKey) {
  if (!isValidDateKey(validFrom)) return ''
  const [year, month, day] = validFrom.split('-')
  if (day !== '01') return `${day}/${month}/${year}`
  const monthName = MONTH_NAMES[Number(month) - 1]
  return isValidDateKey(todayKey) && todayKey.slice(0, 4) === year ? monthName : `${monthName} de ${year}`
}

// Limites de sanidade do cliente (as rules só validam as chaves).
function limitsFor(unit) {
  if (unit === PCT) return { min: 0, max: 100, message: 'Informe um percentual entre 0 e 100.' }
  if (unit === FACTOR) return { min: 1, max: 10, message: 'Informe um fator entre 1 e 10.' }
  return { min: 0, max: 10_000_000, message: 'Informe um valor em reais maior ou igual a zero.' }
}

// -> { valid, errors: { [chave]: mensagem }, values } onde `values` só tem os números válidos.
// `values` pode vir com strings da tela (parseadas aqui) ou com números já prontos.
export function validateTariffValues(table, values) {
  const fields = getControlTariffFields(table)
  const errors = {}
  const parsed = {}

  if (fields.length === 0) {
    return { valid: false, errors: { table: 'Tabela de tarifas desconhecida.' }, values: parsed }
  }

  for (const field of fields) {
    const raw = values?.[field.key]
    const number = parsePtBrNumber(raw)
    const limits = limitsFor(field.unit)

    if (number === null || number < limits.min || number > limits.max) {
      errors[field.key] = limits.message
    } else {
      parsed[field.key] = number
    }
  }

  const known = new Set(fields.map((field) => field.key))
  for (const key of Object.keys(values ?? {})) {
    if (!known.has(key)) errors[key] = 'Campo desconhecido para esta tabela.'
  }

  return { valid: Object.keys(errors).length === 0, errors, values: parsed }
}

function byValidFromDesc(a, b) {
  return a.validFrom < b.validFrom ? 1 : a.validFrom > b.validFrom ? -1 : 0
}

// Vigência aplicada = maior `validFrom <= dateKey` da tabela. -> doc da tarifa ou null.
export function pickActiveTariff(tariffs, table, dateKey) {
  if (!Array.isArray(tariffs) || !isValidDateKey(dateKey)) return null
  return (
    tariffs
      .filter((tariff) => tariff?.table === table && typeof tariff.validFrom === 'string' && tariff.validFrom <= dateKey)
      .sort(byValidFromDesc)[0] ?? null
  )
}

// Versão imediatamente anterior à vigente em `dateKey`. -> doc da tarifa ou null.
export function pickPreviousTariff(tariffs, table, dateKey) {
  const active = pickActiveTariff(tariffs, table, dateKey)
  if (!active) return null
  return (
    tariffs
      .filter((tariff) => tariff?.table === table && typeof tariff.validFrom === 'string' && tariff.validFrom < active.validFrom)
      .sort(byValidFromDesc)[0] ?? null
  )
}

function roundTo(value, digits) {
  return Number(`${Math.round(Number(`${value}e${digits}`))}e-${digits}`)
}

// PTAX com a margem dos agentes de carga, em 4 casas (5,0000 com 10% -> 5,5000), só para exibição. -> número ou null.
export function ptaxWithMargin(ptax, marginPct) {
  if (marginPct === null || marginPct === undefined || marginPct === '') return null
  const rate = Number(ptax)
  const margin = Number(marginPct)
  if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(margin)) return null
  return roundTo(rate * (1 + margin / 100), 4)
}
