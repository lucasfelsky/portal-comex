// Aviso "Atualizacoes" - valores do ADMB Hub consolidados POR PROCESSO. Modulo PURO (sem SDK, sem rede, sem relogio).
//
// Entrada:  { links: Map<processId, itemId[]>, items: Map<itemId, row> }
//   links  vinculo processo <-> itens (da ultima importacao manual do DBCorp, quem le o vinculo e' o chamador);
//   items  docs de `erpFupItems/{itemId}` (chaves canonicas do `ErpItemRow`: `etd`, `eta`, `vesselRaw`,
//          `diNumber`, `diDate`; `active: false` = item que sumiu da vw_fup, ignorado).
// Saida:    Map<processId, { etd, eta, vesselName, voyage, duimpNumber, duimpRegisteredAt }> (so' as chaves com valor).
//
// Regras (espelham `groupErpShipments.js` / `erpProcessDraft.js` / `reconcileErp.js`, sem importar de `src/`:
// o deploy empacota so' `functions/`; paridade das funcoes de texto em `tests/unit/fupHubProcessValues.test.js`):
//   - valor vazio no item nao conta; itens do mesmo processo com valores DIFERENTES no campo = conflito -> o campo
//     (e seu par) e' OMITIDO, nunca escolhido. Conflito e' devolvido a parte (`resolveFupHubProcessValues`) para
//     virar contador, nunca silencio;
//   - navio: `vesselName`/`voyage` saem de `parseVessel(vesselRaw)` e conflitam pela forma `squashVessel`; conflito
//     omite os dois; viagem vazia nunca e' enviada;
//   - DUIMP: so' sai com numero E data da DI, sem conflito em nenhum dos dois (senao os dois ficam de fora);
//     `duimpRegisteredAt` = `YYYY-MM-DDT00:00` (formato `datetime-local` do Portal; o Hub so' informa o dia);
//   - datas sempre texto `YYYY-MM-DD` validado no calendario, sem `Date`.

const VESSEL_PLACEHOLDERS = ['AMOSTRA', 'COURIER', 'NACIONAL']

// ---- Espelho de `src/features/erp/erpText.js` (cleanCell, foldText, normalizeDocNumber, parseVessel, squashVessel).
export function cleanCell(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return ''
  return String(value).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
}

export function foldText(value) {
  return cleanCell(value)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim()
}

export function normalizeDocNumber(value) {
  return foldText(value).replace(/[^A-Z0-9]/g, '')
}

export function parseVessel(raw) {
  const text = cleanCell(raw)
  if (text === '' || VESSEL_PLACEHOLDERS.includes(foldText(text))) {
    return { name: '', voyage: '' }
  }

  const parenthesis = /^(.*\S)\s*\(([^()]*)\)$/.exec(text)
  if (parenthesis) {
    return { name: cleanCell(parenthesis[1]), voyage: cleanCell(parenthesis[2]) }
  }

  const slash = text.lastIndexOf('/')
  if (slash > 0 && cleanCell(text.slice(0, slash)) !== '') {
    return { name: cleanCell(text.slice(0, slash)), voyage: cleanCell(text.slice(slash + 1)) }
  }

  const lastWord = /^(.*\S)\s+(\S*\d\S*)$/.exec(text)
  if (lastWord) {
    return { name: cleanCell(lastWord[1]), voyage: cleanCell(lastWord[2]) }
  }

  return { name: text, voyage: '' }
}

export function squashVessel(name, voyage = '') {
  const cleanVoyage = foldText(voyage).replace(/^(?:VOY\.?|V[-.])\s*/, '')
  return (foldText(name) + cleanVoyage).replace(/[^A-Z0-9]/g, '')
}

// ---- Datas em texto (sem `Date`).
function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

function daysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}

// 'YYYY-MM-DD' valido no calendario (31/02 nao existe).
export function isValidIsoDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof value === 'string' ? value : '')
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month)
}

function compareText(a, b) {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

// Valor unico (nao vazio, apos normalizacao) -> esse valor; mais de um -> conflito. Na mesma classe normalizada vale o
// menor texto (nao depende da ordem dos itens).
function resolveUnique(rows, pick) {
  const rawsByNorm = new Map()
  for (const row of rows) {
    const { norm, raw } = pick(row)
    if (norm === '') continue
    if (!rawsByNorm.has(norm)) rawsByNorm.set(norm, [])
    rawsByNorm.get(norm).push(raw)
  }
  const chosen = [...rawsByNorm.values()].map((raws) => [...raws].sort(compareText)[0])
  if (chosen.length === 0) return { value: '', conflict: false }
  if (chosen.length === 1) return { value: chosen[0], conflict: false }
  return { value: '', conflict: true }
}

function pickDate(key) {
  return (row) => {
    const text = cleanCell(row[key])
    return isValidIsoDate(text) ? { norm: text, raw: text } : { norm: '', raw: '' }
  }
}

function pickDoc(key) {
  return (row) => ({ norm: normalizeDocNumber(row[key]), raw: cleanCell(row[key]) })
}

// Slots `vesselName`/`voyage` da linha (se a fonte ja os manda) ou `parseVessel(vesselRaw)`.
function vesselOf(row) {
  if (cleanCell(row.vesselName) !== '' || cleanCell(row.voyage) !== '') {
    return { name: cleanCell(row.vesselName), voyage: cleanCell(row.voyage) }
  }
  return parseVessel(row.vesselRaw)
}

function vesselLabelOf(vessel) {
  return cleanCell(`${vessel.name} ${vessel.voyage}`)
}

function resolveVessel(rows) {
  const parsed = rows.map((row) => vesselOf(row))
  const resolved = resolveUnique(parsed, (vessel) => ({
    norm: squashVessel(vessel.name, vessel.voyage),
    raw: vesselLabelOf(vessel),
  }))
  if (resolved.conflict) return { conflict: true, name: '', voyage: '' }
  if (resolved.value === '') return { conflict: false, name: '', voyage: '' }
  const chosen = parsed
    .filter((vessel) => squashVessel(vessel.name, vessel.voyage) !== '' && vesselLabelOf(vessel) === resolved.value)
    .sort((a, b) => compareText(a.name, b.name) || compareText(a.voyage, b.voyage))[0]
  return { conflict: false, name: chosen.name, voyage: chosen.voyage }
}

// -> { values: { etd?, eta?, vesselName?, voyage?, duimpNumber?, duimpRegisteredAt? }, conflicts: string[] }
// `conflicts` usa os nomes dos grupos: 'etd', 'eta', 'vessel', 'di'.
export function resolveProcessValues(rows) {
  const values = {}
  const conflicts = []

  for (const key of ['etd', 'eta']) {
    const resolved = resolveUnique(rows, pickDate(key))
    if (resolved.conflict) conflicts.push(key)
    else if (resolved.value !== '') values[key] = resolved.value
  }

  const vessel = resolveVessel(rows)
  if (vessel.conflict) {
    conflicts.push('vessel')
  } else {
    if (vessel.name !== '') values.vesselName = vessel.name
    if (vessel.voyage !== '') values.voyage = vessel.voyage
  }

  const diNumber = resolveUnique(rows, pickDoc('diNumber'))
  const diDate = resolveUnique(rows, pickDate('diDate'))
  if (diNumber.conflict || diDate.conflict) {
    conflicts.push('di')
  } else if (diNumber.value !== '' && diDate.value !== '') {
    values.duimpNumber = diNumber.value
    values.duimpRegisteredAt = `${diDate.value}T00:00`
  }

  return { values, conflicts }
}

// -> { values: Map<processId, valores>, conflicts: Map<processId, string[]> }. So' entram processos com algum valor
// (ou conflito). Itens ausentes de `items` ou com `active === false` sao ignorados.
export function resolveFupHubProcessValues({ links, items } = {}) {
  const values = new Map()
  const conflicts = new Map()
  const itemMap = items instanceof Map ? items : new Map()
  const linkMap = links instanceof Map ? links : new Map()

  for (const [processId, itemIds] of linkMap) {
    const rows = []
    for (const itemId of Array.isArray(itemIds) ? itemIds : []) {
      const row = itemMap.get(itemId)
      if (row && typeof row === 'object' && row.active !== false) rows.push(row)
    }
    if (rows.length === 0) continue
    const resolved = resolveProcessValues(rows)
    if (Object.keys(resolved.values).length > 0) values.set(processId, resolved.values)
    if (resolved.conflicts.length > 0) conflicts.set(processId, resolved.conflicts)
  }

  return { values, conflicts }
}

export function buildFupHubProcessValues(input) {
  return resolveFupHubProcessValues(input).values
}
