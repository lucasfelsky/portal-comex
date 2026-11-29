// Leitor de UMA aba da planilha de controle -> controle + valores esperados (C2). Módulo puro: recebe um leitor
// de célula, não importa `xlsx` e não guarda nenhum dado real. Serve ao teste de paridade e ao seed local; a C4
// reaproveita para a importação. Mapa de células: ver E.5 do plano.
//   cell(addr)         -> { v, f } | undefined   (adaptador SheetJS fica FORA deste módulo)
//   dateFromSerial(n)  -> { y, m, d }            (vem do chamador: XLSX.SSF.parse_date_code)
import { buildHistoricControlId } from './controlModel'

const NOT_CONTROL_SHEETS = new Set(['modelo fcl', 'modelo lcl', 'prazos', 'lavação', 'lavacao'])
const TOLERANCE = 0.005
const FIRST_ITEM_ROW = 2
const LAST_ITEM_ROW = 200
const FIRST_PACKING_ROW = 18
const LAST_PACKING_ROW = 60
const FIRST_COST_ROW = 9
const LAST_COST_ROW = 23

export function isControlSheetName(name) {
  return typeof name === 'string' && !NOT_CONTROL_SHEETS.has(name.trim().toLowerCase())
}

function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function round6(value) {
  return Number(value.toFixed(6))
}

function near(a, b) {
  return isNumber(a) && isNumber(b) && Math.abs(a - b) <= TOLERANCE
}

function stripSpaces(formula) {
  return String(formula ?? '').replace(/\s+/g, '').replace(/^=/, '')
}

function slug(label) {
  return String(label)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function text(value) {
  if (value === undefined || value === null) return ''
  return String(value).trim()
}

// Tipo (decisão 9): layout LCL e nome com AIR -> AEREO; layout LCL -> LCL; CN/DG + dígito -> CONSOLIDADO; senão FCL.
function resolveKind(sheetName, layout) {
  if (layout === 'LCL') return /AIR/i.test(sheetName) ? 'AEREO' : 'LCL'
  return /^(CN|DG)\d/i.test(sheetName.trim()) ? 'CONSOLIDADO' : 'FCL'
}

function pad(number) {
  return String(number).padStart(2, '0')
}

// Serial do Excel -> 'YYYY-MM-DD' montado à mão (nunca toISOString: desloca o dia em BRT).
function dateKey(cellValue, dateFromSerial) {
  if (!isNumber(cellValue) || cellValue <= 0) return null
  const parts = dateFromSerial(cellValue)
  if (!parts || !isNumber(parts.y)) return null
  return `${parts.y}-${pad(parts.m)}-${pad(parts.d)}`
}

function sameValues(a, b, keys) {
  return keys.every((key) => near(a[key], b[key]))
}

// Procura a vigência cujos valores de taxa batem. -> tariffId ou null.
function matchTariffId(tariffDocs, table, values, keys) {
  const found = (tariffDocs ?? []).find(
    (doc) => doc?.table === table && doc.values && sameValues(doc.values, values, keys)
  )
  return found ? `${found.table}_${found.validFrom}` : null
}

// Chaves que identificam a vigência. O mínimo (digitado à mão em várias abas) e o % do seguro (estimativa que
// varia por negociação) não entram no casamento.
const TABLE_MATCH_KEYS = {
  cambio: ['ptaxMarginPct'],
  tributos: ['pisPct', 'cofinsPct', 'afrmmPct', 'ceFeeBrl', 'iofPct'],
  itapoa: ['storagePctCif', 'containerPickupBrl', 'weighingBrl'],
  itapoaDg: ['storagePctCif', 'containerPickupBrl', 'weighingBrl'],
  nvtBarraDoRio: ['storagePctCif', 'storageInsurancePctCif'],
  nvtPoly: ['storagePctCif', 'storageInsurancePctCif'],
  despachante: ['brokerFeeBrl', 'siscomexMinBrl'],
}

// Vigência mais recente por tabela (usada só como valor padrão quando a célula da aba está vazia).
function latestValues(tariffDocs, table) {
  const docs = (tariffDocs ?? []).filter((doc) => doc?.table === table && doc.values)
  docs.sort((a, b) => (a.validFrom < b.validFrom ? 1 : -1))
  return docs[0]?.values ?? null
}

// Linha de custo operacional: a base vem por CASAMENTO NUMÉRICO com a coluna AD (ordem do plano, E.5).
function parseCostLine(row, label, ctx) {
  const { cell, containers, cbm, ptaxWithMargin, thcPerCntrBrl, usedKeys } = ctx
  const ab = cell(`AB${row}`)
  const ad = cell(`AD${row}`)
  const adValue = isNumber(ad?.v) ? ad.v : 0
  let key = slug(label) || `linha-${row}`
  if (usedKeys.has(key)) key = `${key}-${row}`
  usedKeys.add(key)
  const base = { key, label }

  const abValue = isNumber(ab?.v) ? ab.v : null
  // THC do FCL: AD = S13 (= V9 x W16, em R$ e sem PTAX) -> BRL por contêiner com o valor V9.
  if (stripSpaces(ad?.f) === 'S13' && isNumber(thcPerCntrBrl)) {
    return { ...base, currency: 'BRL', basis: 'container', value: thcPerCntrBrl, override: false }
  }
  if (abValue === null) {
    if (adValue === 0) return { ...base, currency: 'USD', basis: 'container', value: 0, override: false }
    return { ...base, currency: 'BRL', basis: 'shipment', value: adValue, override: true }
  }
  // AB com valor e AD vazia (sem número): a planilha não soma a linha no custo (esquecimento), mas a conta do IOF a conta.
  // O Portal soma a linha normalmente (decisão do Lucas, 2026-11-29): US$ por contêiner, como as outras taxas de
  // terminal/segurança, e dentro da base do IOF (a marca `iofBase` vem logo abaixo, pela fórmula do IOF).
  if (abValue !== 0 && !isNumber(ad?.v)) return { ...base, currency: 'USD', basis: 'container', value: abValue, override: false }
  if (near(abValue * containers * ptaxWithMargin, adValue)) return { ...base, currency: 'USD', basis: 'container', value: abValue, override: false }
  if (near(abValue * containers, adValue)) return { ...base, currency: 'BRL', basis: 'container', value: abValue, override: false }
  if (near(abValue * ptaxWithMargin, adValue)) return { ...base, currency: 'USD', basis: 'shipment', value: abValue, override: false }
  if (near(abValue, adValue)) return { ...base, currency: 'BRL', basis: 'shipment', value: abValue, override: false }
  if (near(abValue * cbm, adValue)) return { ...base, currency: 'BRL', basis: 'cbm', value: abValue, override: false }
  return { ...base, currency: 'BRL', basis: 'shipment', value: adValue, override: true }
}

// -> { id, control, expected, layout: 'FCL'|'LCL', notes: string[] }
export function parseControlSheet({ sheetName, cell, dateFromSerial, tariffDocs = [] }) {
  const notes = []
  const layout = stripSpaces(cell('Y8')?.f) === 'AD37' ? 'LCL' : 'FCL'
  const kind = resolveKind(sheetName, layout)

  const ptaxRate = isNumber(cell('AD2')?.v) ? cell('AD2').v : 0
  const ptaxWithMargin = isNumber(cell('AC7')?.v) ? cell('AC7').v : ptaxRate
  const marginPct = ptaxRate > 0 ? round6((ptaxWithMargin / ptaxRate - 1) * 100) : 0
  const containers = isNumber(cell('W16')?.v) ? cell('W16').v : 0
  const cbm = isNumber(cell('V16')?.v) ? cell('V16').v : 0
  const thcPerCntrBrl = isNumber(cell('V9')?.v) ? cell('V9').v : null

  // --- itens
  const items = []
  for (let row = FIRST_ITEM_ROW; row <= LAST_ITEM_ROW; row += 1) {
    const qty = cell(`I${row}`)?.v
    const price = cell(`J${row}`)?.v
    if (!isNumber(qty) && !isNumber(price)) continue
    const k = cell(`K${row}`)?.v
    const item = {
      id: `r${row}`,
      order: items.length,
      orderNumber: text(cell(`A${row}`)?.v) || null,
      poDate: dateKey(cell(`B${row}`)?.v, dateFromSerial),
      po: text(cell(`C${row}`)?.v),
      sqCode: text(cell(`D${row}`)?.v),
      description: text(cell(`E${row}`)?.v),
      ncm: text(cell(`F${row}`)?.v),
      ipiPct: round6((isNumber(cell(`G${row}`)?.v) ? cell(`G${row}`).v : 0) * 100),
      iiPct: round6((isNumber(cell(`H${row}`)?.v) ? cell(`H${row}`).v : 0) * 100),
      qtyKg: isNumber(qty) ? qty : 0,
      priceUsd: isNumber(price) ? price : 0,
      source: 'planilha',
    }
    if (k === undefined || k === null || k === '') item.excludedFromCost = true
    items.push(item)
  }

  // --- packing list
  const packingList = []
  for (let row = FIRST_PACKING_ROW; row <= LAST_PACKING_ROW; row += 1) {
    const values = ['R', 'S', 'T', 'U', 'V'].map((col) => cell(`${col}${row}`)?.v)
    if (!values.some(isNumber)) continue
    const [netKg, grossKg, pkgs, plt, lineCbm] = values.map((value) => (isNumber(value) ? value : 0))
    packingList.push({ id: `p${row}`, po: text(cell(`Q${row}`)?.v), netKg, grossKg, pkgs, plt, cbm: lineCbm })
  }

  // --- linhas de custo operacional (9..23), exceto seguro e IOF
  const usedKeys = new Set()
  const operationalCosts = []
  const ctx = { cell, containers, cbm, ptaxWithMargin, thcPerCntrBrl, usedKeys }
  const costRows = []
  // As linhas de seguro e de IOF mudam de posição de uma aba para outra: acha pelo rótulo.
  let insuranceRow = null
  let iofRow = null
  for (let row = FIRST_COST_ROW; row <= LAST_COST_ROW; row += 1) {
    const label = text(cell(`AA${row}`)?.v)
    if (!label) continue
    if (/^seguro/i.test(label)) {
      insuranceRow = row
      continue
    }
    if (/^iof/i.test(label)) {
      iofRow = row
      continue
    }
    costRows.push({ row, label })
  }
  for (const { row, label } of costRows) operationalCosts.push({ ...parseCostLine(row, label, ctx), __row: row })

  // --- IOF (AB23)
  const iofCell = iofRow ? cell(`AB${iofRow}`) : undefined
  const iofFormula = stripSpaces(iofCell?.f)
  const iofMatch = iofFormula.match(/^\((.*)\)\*([\d.]+)$/)
  let iofPct = null
  if (iofMatch) {
    iofPct = round6(Number(iofMatch[2]) * 100)
    const referenced = new Set([...iofMatch[1].matchAll(/AB(\d+)/g)].map((m) => Number(m[1])))
    // A base do IOF da planilha é uma lista de células AB qualquer (moeda e seguro inclusive): marca linha a linha.
    for (const cost of operationalCosts) cost.iofBase = referenced.has(cost.__row)
    // Na linha do IOF, `iofBase` diz se o FRETE (AB8) entra na base e `insuranceBaseUsd` é o valor unitário
    // do seguro (AB) quando a planilha o inclui;
    // nas demais linhas, `iofBase` diz se a linha entra.
    operationalCosts.push({
      key: 'iof',
      label: text(cell(`AA${iofRow}`)?.v) || 'IOF',
      currency: 'USD',
      basis: 'shipment',
      value: null,
      override: false,
      iofBase: referenced.has(8),
      insuranceBaseUsd:
        insuranceRow !== null && referenced.has(insuranceRow) && isNumber(cell(`AB${insuranceRow}`)?.v) ? cell(`AB${insuranceRow}`).v : 0,
    })
  } else if (iofRow === null) {
    // sem linha de IOF na aba
  } else if (isNumber(iofCell?.v) && iofCell.v !== 0) {
    operationalCosts.push({ key: 'iof', label: text(cell(`AA${iofRow}`)?.v) || 'IOF', currency: 'USD', basis: 'shipment', value: iofCell.v, override: false })
  } else {
    operationalCosts.push({ key: 'iof', label: text(cell(`AA${iofRow}`)?.v) || 'IOF', currency: 'USD', basis: 'shipment', value: 0, override: false })
  }
  for (const cost of operationalCosts) delete cost.__row

  // --- seguro (AD22)
  let insurance
  let insurancePctCell = null
  const insuranceCell = insuranceRow ? cell(`AD${insuranceRow}`) : undefined
  if (insuranceRow && stripSpaces(insuranceCell?.f) === `(AD4+AD5)*AB${insuranceRow}*AC${insuranceRow}`) {
    insurance = { mode: 'auto' }
    if (isNumber(cell(`AB${insuranceRow}`)?.v)) insurancePctCell = round6(cell(`AB${insuranceRow}`).v * 100)
  } else if (isNumber(insuranceCell?.v) && insuranceCell.v !== 0 && ptaxWithMargin > 0) {
    insurance = { mode: 'manual', valueUsd: insuranceCell.v / ptaxWithMargin }
  }

  // --- tarifas efetivas da aba (snapshot)
  const afrmmRow = layout === 'LCL' ? 40 : 33
  const ceRow = layout === 'LCL' ? 41 : 34
  const brokerRows = layout === 'LCL' ? [45, 46] : [38, 39]
  const latestTributos = latestValues(tariffDocs, 'tributos') ?? {}
  const pick = (addr, scale, fallback) => (isNumber(cell(addr)?.v) ? round6(cell(addr).v * scale) : fallback)
  const tributos = {
    pisPct: pick('W4', 100, latestTributos.pisPct ?? 0),
    cofinsPct: pick('W5', 100, latestTributos.cofinsPct ?? 0),
    afrmmPct: pick(`AC${afrmmRow}`, 100, latestTributos.afrmmPct ?? 0),
    ceFeeBrl: pick(`AD${ceRow}`, 1, latestTributos.ceFeeBrl ?? 0),
    insurancePct: insurancePctCell ?? latestTributos.insurancePct ?? 0,
    iofPct: iofPct ?? latestTributos.iofPct ?? 0,
  }
  const latestBroker = latestValues(tariffDocs, 'despachante') ?? {}
  const despachante = {
    brokerFeeBrl: pick(`AD${brokerRows[0]}`, 1, latestBroker.brokerFeeBrl ?? 0),
    siscomexMinBrl: pick(`AD${brokerRows[1]}`, 1, latestBroker.siscomexMinBrl ?? 0),
  }
  const snapshot = { cambio: { ptaxMarginPct: marginPct }, tributos, despachante }

  let dangerousGoods = false
  if (layout === 'FCL') {
    dangerousGoods = /DG/i.test(text(cell('AA26')?.v))
    snapshot[dangerousGoods ? 'itapoaDg' : 'itapoa'] = {
      storagePctCif: pick('AB27', 100, 0),
      minimumBrl: pick('AF27', 1, 0),
      containerPickupBrl: pick('AC28', 1, 0),
      weighingBrl: pick('AC29', 1, 0),
    }
  } else {
    const nvt = {
      storagePctCif: pick('AB27', 100, 0),
      minimumBrl: pick('AF27', 1, 0),
      storageInsurancePctCif: pick('AB28', 100, 0),
      storageInsuranceMinBrl: pick('AF28', 1, 0),
      primaryZoneBrl: pick('AD29', 1, 0),
      adminFeePerHblBrl: pick('AD30', 1, 0),
      weighingInOutPerHblBrl: pick('AD31', 1, 0),
      lclLoadingPerHblBrl: pick('AD32', 1, 0),
      emptyReturnWashPerHblBrl: pick('AD33', 1, 0),
      pickingPerPalletBrl: pick('AC34', 1, 0),
      washingPerHblBrl: pick('AD35', 1, 0),
      imoFactor: 0,
    }
    const poly = (tariffDocs ?? []).find((doc) => doc?.table === 'nvtPoly' && doc.values && sameValues(doc.values, nvt, TABLE_MATCH_KEYS.nvtPoly))
    const table = poly ? 'nvtPoly' : 'nvtBarraDoRio'
    nvt.imoFactor = latestValues(tariffDocs, table)?.imoFactor ?? latestValues(tariffDocs, 'nvtBarraDoRio')?.imoFactor ?? 0
    snapshot[table] = nvt
  }

  const tariffs = {}
  for (const [table, values] of Object.entries(snapshot)) {
    const tariffId = matchTariffId(tariffDocs, table, values, TABLE_MATCH_KEYS[table])
    if (tariffId === null) notes.push(`tarifa-fora-das-vigencias:${table}`)
    tariffs[table] = { tariffId, values }
  }

  const control = {
    schemaVersion: 1,
    processId: null,
    processRef: text(cell('Q17')?.v) || sheetName,
    sheetName,
    status: 'historico',
    kind,
    dangerousGoods,
    incoterm: text(cell('V12')?.v) || null,
    pod: text(cell('R15')?.v) || null,
    ptax: { rate: ptaxRate, quotedAt: null, source: 'planilha', marginPct },
    tariffs,
    items,
    draft: {
      grossWeightKg: isNumber(cell('S16')?.v) ? cell('S16').v : null,
      oceanFreightPerCntrUsd: isNumber(cell('V8')?.v) ? cell('V8').v : null,
      thcPerCntrBrl,
      ddl: dateKey(cell('T15')?.v, dateFromSerial),
      etd: dateKey(cell('U15')?.v, dateFromSerial),
      eta: dateKey(cell('V15')?.v, dateFromSerial),
      pod: text(cell('R15')?.v) || null,
      containers: Number.isInteger(containers) && containers >= 0 ? containers : null,
    },
    packingList,
    operationalCosts,
    source: 'planilha',
  }
  if (insurance) control.insurance = insurance

  // --- valores esperados (para o teste de paridade)
  const num = (addr) => (isNumber(cell(addr)?.v) ? cell(addr).v : null)
  const storageCell = layout === 'LCL' ? 'AD37' : 'AD30'
  const afrmmCell = layout === 'LCL' ? 'AD42' : 'AD35'
  const brokerCell = layout === 'LCL' ? 'AD47' : 'AD40'
  const expected = {
    items: items.map((item) => {
      const row = Number(item.id.slice(1))
      return { id: item.id, fobUsd: num(`K${row}`), cfrUsd: num(`L${row}`), iiBrl: num(`M${row}`), ipiBrl: num(`N${row}`), netKgBrl: num(`O${row}`) }
    }),
    ii: num('Y2'),
    ipi: num('Y3'),
    pis: num('Y4'),
    cofins: num('Y5'),
    afrmmBrl: num('Y6'),
    operationalBrl: num('Y7'),
    storageBrl: num('Y8'),
    brokerBrl: num('Y9'),
    netKgBrl: num('Y11'),
    netKgUsd: num('Y13'),
    fobBrl: num('AD4'),
    freightBrl: num('AD5'),
    insuranceBrl: insuranceRow ? num(`AD${insuranceRow}`) : 0,
    iofBrl: iofRow ? num(`AD${iofRow}`) : 0,
    storageTotalBrl: num(storageCell),
    afrmmTotalBrl: num(afrmmCell),
    brokerTotalBrl: num(brokerCell),
  }

  return { id: buildHistoricControlId(sheetName), control, expected, layout, notes }
}
