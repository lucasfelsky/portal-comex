// Motor de cálculo do Controle (C2): puro, sem React, sem Firestore, sem relógio e sem constante de tarifa.
// Reproduz as fórmulas das abas "Modelo FCL" e "Modelo LCL" da planilha. As tarifas chegam por parâmetro
// (`control.tariffs`, o snapshot gravado, ou o retorno de `selectControlTariffs`). Percentuais chegam em
// PONTOS PERCENTUAIS (3,25 = 3,25%) e o motor divide por 100. O motor devolve números crus: quem arredonda é
// a tela. Tarifa faltando vira `null` na parte afetada, com aviso `sem-tarifa:<tabela>`; nunca lança erro.
import { CONTROL_TARIFF_TABLE_IDS, buildTariffId, isValidDateKey, pickActiveTariff } from './controlTariffs'

// `options` existe SÓ para o teste de paridade reproduzir a planilha ("modo planilha" = os 3 flags em false).
// A tela nunca passa `options`.
export const CONTROL_ENGINE_DEFAULT_OPTIONS = {
  itapoaMinimum: true, // D-4: armazenagem Itapoá = MAX(% do CIF, mínimo)
  nvtMinimum: true, // achado 3: o mesmo MAX no NVT (armazenagem e seguro de armazenagem)
  applyImo: true, // D-3: carga IMO no LCL multiplica os serviços NVT por `imoFactor`
  containerCbm: 56, // W16 = ROUNDUP(CBM / 56)
}

// "Modo planilha": exatamente o que a planilha calcula (sem as 3 correções decididas).
export const CONTROL_ENGINE_SHEET_OPTIONS = { ...CONTROL_ENGINE_DEFAULT_OPTIONS, itapoaMinimum: false, nvtMinimum: false, applyImo: false }

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

// Data de referência das tarifas (D-5): ETA -> ETD -> data de criação. -> 'YYYY-MM-DD' | null
export function controlReferenceDate(control, createdAtKey) {
  const eta = control?.draft?.eta
  const etd = control?.draft?.etd
  if (isValidDateKey(eta)) return eta
  if (isValidDateKey(etd)) return etd
  return isValidDateKey(createdAtKey) ? createdAtKey : null
}

// Tabela de armazenagem pelo TIPO (achado 8): FCL/CONSOLIDADO -> Itapoá (ou Itapoá DG); LCL/AEREO -> NVT.
export function resolveStorageTable(control) {
  const kind = control?.kind
  if (kind === 'LCL' || kind === 'AEREO') {
    return control?.tariffs?.nvtPoly ? 'nvtPoly' : 'nvtBarraDoRio'
  }
  return control?.dangerousGoods === true ? 'itapoaDg' : 'itapoa'
}

// Escolhe as vigências pela data. Data anterior a todas -> vigência mais antiga + aviso 'vigencia-anterior'.
// -> { tariffs: { [table]: { tariffId, values } }, warnings: string[] }
export function selectControlTariffs(tariffDocs, referenceDateKey) {
  const tariffs = {}
  const warnings = []
  const docs = Array.isArray(tariffDocs) ? tariffDocs : []

  for (const table of CONTROL_TARIFF_TABLE_IDS) {
    let doc = pickActiveTariff(docs, table, referenceDateKey)
    if (!doc) {
      const oldest = docs
        .filter((entry) => entry?.table === table && typeof entry.validFrom === 'string')
        .sort((a, b) => (a.validFrom < b.validFrom ? -1 : 1))[0]
      if (oldest) {
        doc = oldest
        if (!warnings.includes('vigencia-anterior')) warnings.push('vigencia-anterior')
      }
    }
    if (doc) {
      tariffs[table] = { tariffId: doc.id ?? buildTariffId(doc.table, doc.validFrom), values: { ...doc.values } }
    }
  }
  return { tariffs, warnings }
}

// PTAX e PTAX+margem SEM arredondar. A tela mostra 4 casas, mas a conta usa o valor cheio: arredondar estoura
// a tolerância (R$ 0,03 por US$ 6.000). NÃO usar ptaxWithMargin() de controlTariffs.js aqui (ela arredonda).
export function resolveControlRates(control, tariffs) {
  const ptax = num(control?.ptax?.rate)
  const marginSource = control?.ptax?.marginPct ?? tariffs?.cambio?.values?.ptaxMarginPct
  const marginPct = num(marginSource)
  return { ptax, marginPct, ptaxWithMargin: ptax * (1 + marginPct / 100) }
}

// PLANILHA (AD22), reproduzida de propósito: multiplica o CIF JÁ EM R$ por 0,02% e de novo pelo PTAX+margem
// (erro de unidade, achado 1 / pendência P-C2-1). Para corrigir, trocar o corpo desta função por
// `cifUsd * (insurancePct / 100) * ptaxWithMargin`.
export function insuranceEstimateBrl({ cifBrl, insurancePct, ptaxWithMargin }) {
  return cifBrl * (insurancePct / 100) * ptaxWithMargin
}

// PLANILHA (AB23), reproduzida de propósito: o IOF soma o valor UNITÁRIO (por contêiner) das linhas em US$, e
// só o frete entra pelo total (achado 2 / pendência P-C2-2). Para corrigir, usar o total (valor × contêineres).
export function iofBaseUsd({ freightUsd, lines, insuranceUsd = 0 }) {
  return num(freightUsd) + num(insuranceUsd) + lines.reduce((sum, line) => sum + num(line.value), 0)
}

function multiplier(basis, quantities) {
  if (basis === 'container') return quantities.containers
  if (basis === 'cbm') return quantities.cbm
  return 1
}

function dateKeyToUtcDay(dateKey) {
  if (!isValidDateKey(dateKey)) return null
  const [year, month, day] = dateKey.split('-').map(Number)
  return Date.UTC(year, month - 1, day) / 86400000
}

const NVT_SERVICE_KEYS = [
  'primaryZoneBrl',
  'adminFeePerHblBrl',
  'weighingInOutPerHblBrl',
  'lclLoadingPerHblBrl',
  'emptyReturnWashPerHblBrl',
  'washingPerHblBrl',
]

// -> ControlResult (ver a lista de campos em E.4 do plano). A entrada não é mutada.
export function computeControl(control, tariffs, options = CONTROL_ENGINE_DEFAULT_OPTIONS) {
  const opts = { ...CONTROL_ENGINE_DEFAULT_OPTIONS, ...options }
  const warnings = []
  const warn = (code) => {
    if (!warnings.includes(code)) warnings.push(code)
  }
  const T = tariffs ?? {}
  const values = (table) => {
    const found = T[table]?.values ?? null
    if (!found) warn(`sem-tarifa:${table}`)
    return found
  }

  const rates = resolveControlRates(control, T)
  const { ptax, ptaxWithMargin } = rates
  const items = Array.isArray(control?.items) ? control.items : []
  const packing = Array.isArray(control?.packingList) ? control.packingList : []
  const costs = Array.isArray(control?.operationalCosts) ? control.operationalCosts : []
  const draft = control?.draft ?? {}

  // --- quantidades (S11, R16..V16, W16)
  const itemsKg = items.reduce((sum, item) => sum + num(item.qtyKg), 0)
  const netKg = packing.reduce((sum, line) => sum + num(line.netKg), 0)
  const grossKg = packing.reduce((sum, line) => sum + num(line.grossKg), 0)
  const pallets = packing.reduce((sum, line) => sum + num(line.plt), 0)
  const cbm = packing.reduce((sum, line) => sum + num(line.cbm), 0)
  const containers =
    Number.isInteger(draft.containers) && draft.containers >= 0 ? draft.containers : cbm > 0 ? Math.ceil(cbm / opts.containerCbm) : 0
  const quantities = { itemsKg, netKg, grossKg, pallets, cbm, containers }

  // --- frete (S9, S12)
  const totalFreightUsd = num(draft.oceanFreightPerCntrUsd) * containers
  const cfrAddPerKgUsd = itemsKg > 0 ? totalFreightUsd / itemsKg : 0
  const freight = { totalUsd: totalFreightUsd, cfrAddPerKgUsd }

  const incoterm = control?.incoterm
  const isFob = incoterm === 'FOB'
  const isCfr = incoterm === 'CFR'
  if (!isFob && !isCfr && items.length > 0) warn('incoterm-nao-suportado')

  const tributos = values('tributos')

  // --- itens K..N (O depois, porque depende do Net/kg total)
  const itemResults = items.map((item) => {
    const qty = num(item.qtyKg)
    const price = num(item.priceUsd)
    if (item.excludedFromCost === true || (!isFob && !isCfr)) {
      return { id: item.id, fobUsd: null, cfrUsd: null, iiBrl: null, ipiBrl: null, netKgBrl: null }
    }
    const fobUsd = isFob ? price * qty : (price - cfrAddPerKgUsd) * qty
    const cfrUsd = isFob ? (price + cfrAddPerKgUsd) * qty : price * qty
    const iiBrl = cfrUsd * (num(item.iiPct) / 100) * ptax
    const ipiBrl = (cfrUsd * ptax + iiBrl) * (num(item.ipiPct) / 100)
    return { id: item.id, fobUsd, cfrUsd, iiBrl, ipiBrl, netKgBrl: null }
  })
  const sumOf = (key) => itemResults.reduce((sum, item) => sum + (item[key] ?? 0), 0)

  // --- mercadoria (AB4, AD4, AD5)
  const fobUsd = sumOf('fobUsd')
  const fobBrl = fobUsd * ptax
  const freightBrl = totalFreightUsd * ptax
  const merchandise = { fobUsd, fobBrl, freightBrl, cifBrl: fobBrl + freightBrl }

  // --- tributos (Y2..Y5)
  const sumCfrUsd = sumOf('cfrUsd')
  const ii = sumOf('iiBrl')
  const ipi = sumOf('ipiBrl')
  const pis = tributos ? sumCfrUsd * ptax * (num(tributos.pisPct) / 100) : null
  const cofins = tributos ? sumCfrUsd * ptax * (num(tributos.cofinsPct) / 100) : null
  const taxes = { ii, ipi, pis, cofins, total: pis === null ? null : ii + ipi + pis + cofins }

  // --- custos operacionais (AD7..AD24)
  const freightLine = { usd: isFob ? totalFreightUsd : 0, brl: isFob ? totalFreightUsd * ptaxWithMargin : 0 }
  const lines = []
  let iofLine = null
  for (const cost of costs) {
    if (cost.key === 'iof') {
      iofLine = cost
      continue
    }
    const mult = multiplier(cost.basis ?? 'shipment', quantities)
    const isUsd = cost.currency === 'USD'
    const amount = num(cost.value) * mult
    lines.push({
      key: cost.key,
      label: cost.label ?? cost.key,
      currency: cost.currency,
      basis: cost.basis ?? 'shipment',
      value: num(cost.value),
      usd: isUsd ? amount : null,
      brl: isUsd ? amount * ptaxWithMargin : amount,
      override: cost.override === true,
    })
  }

  const insurance = { mode: control?.insurance?.mode ?? null, pct: null, usd: null, brl: 0 }
  if (control?.insurance?.mode === 'manual') {
    insurance.usd = num(control.insurance.valueUsd)
    insurance.brl = insurance.usd * ptaxWithMargin
  } else if (control?.insurance?.mode === 'auto') {
    insurance.pct = tributos ? num(tributos.insurancePct) : null
    insurance.brl = tributos
      ? insuranceEstimateBrl({ cifBrl: merchandise.cifBrl, insurancePct: num(tributos.insurancePct), ptaxWithMargin })
      : 0
  }

  let iof = null
  if (iofLine) {
    let usd = null
    let mode = 'manual'
    if (iofLine.value === null || iofLine.value === undefined) {
      mode = 'auto'
      if (tributos) {
        const base = iofBaseUsd({
          // Na linha do IOF, `iofBase: false` tira o frete da base (a planilha nem sempre o inclui).
          freightUsd: iofLine.iofBase === false ? 0 : freightLine.usd,
          lines: costs.filter(
            (cost) => cost.key !== 'iof' && (cost.iofBase === true || (cost.iofBase === undefined && cost.currency === 'USD'))
          ),
          insuranceUsd: num(iofLine.insuranceBaseUsd),
        })
        usd = base * (num(tributos.iofPct) / 100)
      }
    } else {
      usd = num(iofLine.value)
    }
    iof = { mode, usd, brl: usd === null ? 0 : usd * ptaxWithMargin }
  }

  const operationalTotalBrl =
    freightLine.brl + lines.reduce((sum, line) => sum + line.brl, 0) + insurance.brl + (iof ? iof.brl : 0)
  const operational = { freight: freightLine, lines, insurance, iof, totalBrl: operationalTotalBrl }

  // --- armazenagem (AD27..AD37)
  const storageTable = resolveStorageTable({ ...control, tariffs: T })
  const storageValues = values(storageTable)
  let storage = { table: storageTable, totalBrl: null, lines: [], minimumApplied: false }
  if (storageValues) {
    const pct = (storageValues.storagePctCif / 100) * merchandise.cifBrl
    if (storageTable === 'itapoa' || storageTable === 'itapoaDg') {
      const minimumApplied = opts.itapoaMinimum && num(storageValues.minimumBrl) > pct
      const storageBrl = opts.itapoaMinimum ? Math.max(pct, num(storageValues.minimumBrl)) : pct
      const pickupBrl = num(storageValues.containerPickupBrl) * containers
      const weighingBrl = num(storageValues.weighingBrl) * containers
      storage = {
        table: storageTable,
        minimumApplied,
        lines: [
          { key: 'storage', brl: storageBrl },
          { key: 'containerPickup', brl: pickupBrl, unitBrl: num(storageValues.containerPickupBrl), count: containers },
          { key: 'weighing', brl: weighingBrl, unitBrl: num(storageValues.weighingBrl), count: containers },
        ],
        totalBrl: storageBrl + pickupBrl + weighingBrl,
      }
    } else {
      const storageMin = num(storageValues.minimumBrl)
      const insurancePctBrl = (num(storageValues.storageInsurancePctCif) / 100) * merchandise.cifBrl
      const insuranceMin = num(storageValues.storageInsuranceMinBrl)
      const storageBrl = opts.nvtMinimum ? Math.max(pct, storageMin) : pct
      const insuranceBrl = opts.nvtMinimum ? Math.max(insurancePctBrl, insuranceMin) : insurancePctBrl
      const pickingBrl = num(storageValues.pickingPerPalletBrl) * pallets
      const serviceLines = NVT_SERVICE_KEYS.map((key) => ({ key, brl: num(storageValues[key]) }))
      const subtotal =
        storageBrl + insuranceBrl + pickingBrl + serviceLines.reduce((sum, line) => sum + line.brl, 0)
      const imoApplied = control?.dangerousGoods === true && opts.applyImo
      const imoFactor = imoApplied ? num(storageValues.imoFactor) : 1
      storage = {
        table: storageTable,
        minimumApplied: opts.nvtMinimum && (storageMin > pct || insuranceMin > insurancePctBrl),
        imoApplied,
        imoFactor,
        lines: [
          { key: 'storage', brl: storageBrl },
          { key: 'storageInsurance', brl: insuranceBrl },
          ...serviceLines,
          { key: 'pickingPerPallet', brl: pickingBrl, unitBrl: num(storageValues.pickingPerPalletBrl), count: pallets },
        ],
        subtotalBrl: subtotal,
        totalBrl: subtotal * imoFactor,
      }
    }
  }

  // --- AFRMM + taxa do CE e despachante
  const afrmm = tributos
    ? {
        afrmmBrl: (num(tributos.afrmmPct) / 100) * freightBrl,
        ceFeeBrl: num(tributos.ceFeeBrl),
        brl: (num(tributos.afrmmPct) / 100) * freightBrl + num(tributos.ceFeeBrl),
      }
    : { afrmmBrl: null, ceFeeBrl: null, brl: null }
  const brokerValues = values('despachante')
  const broker = brokerValues
    ? {
        feeBrl: num(brokerValues.brokerFeeBrl),
        siscomexBrl: num(brokerValues.siscomexMinBrl),
        totalBrl: num(brokerValues.brokerFeeBrl) + num(brokerValues.siscomexMinBrl),
      }
    : { feeBrl: null, siscomexBrl: null, totalBrl: null }

  const parts = [afrmm.brl, operational.totalBrl, storage.totalBrl, broker.totalBrl]
  const operationalBrl = parts.some((part) => part === null) ? null : parts.reduce((sum, part) => sum + part, 0)
  let netKgBrl = null
  if (operationalBrl !== null && netKg > 0) netKgBrl = operationalBrl / netKg
  if (netKg <= 0) warn('sem-packing-list')
  const totals = {
    operationalBrl,
    netKgBrl,
    netKgUsd: netKgBrl !== null && ptax > 0 ? netKgBrl / ptax : null,
  }

  // --- Net/kg por item (O)
  items.forEach((item, index) => {
    const qty = num(item.qtyKg)
    const result = itemResults[index]
    if (qty <= 0 || netKgBrl === null) return
    result.netKgBrl = num(item.priceUsd) * ptax + netKgBrl + (result.iiBrl === null ? 0 : result.iiBrl / qty)
  })

  // --- conferência com o draft do BL (exibição)
  const etdDay = dateKeyToUtcDay(draft.etd)
  const etaDay = dateKeyToUtcDay(draft.eta)
  const draftCheck = {
    freightPerGrossKgUsd: num(draft.grossWeightKg) > 0 ? totalFreightUsd / num(draft.grossWeightKg) : null,
    cfrAddPerKgUsd,
    thcTotalBrl: num(draft.thcPerCntrBrl) * containers,
    transitDays: etdDay !== null && etaDay !== null ? etaDay - etdDay : null,
  }

  return {
    rates,
    quantities,
    freight,
    items: itemResults,
    merchandise,
    taxes,
    operational,
    storage,
    afrmm,
    broker,
    totals,
    draftCheck,
    warnings,
  }
}
