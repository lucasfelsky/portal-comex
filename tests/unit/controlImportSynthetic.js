// Abas, processos, tarifas e FUP SINTÉTICOS para os testes da importação da planilha (C4.2). Repo público: nenhum dado
// real. Não é arquivo de teste. Vocabulário do ERP: PEDIDO 9000 a 9999, PO "ALFA SEA 901-26", nomes gregos.
// `makeSheet` devolve o que `readControlWorkbook` devolve por aba: { sheetName, cell, dateFromSerial }.

// Serial do Excel -> { y, m, d } (mesmo contrato de XLSX.SSF.parse_date_code).
export function dateFromSerial(serial) {
  const date = new Date(Date.UTC(1899, 11, 30) + serial * 86400000)
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() }
}

export function serialOf(iso) {
  const [year, month, day] = iso.split('-').map(Number)
  return Math.round((Date.UTC(year, month - 1, day) - Date.UTC(1899, 11, 30)) / 86400000)
}

export const TARIFF_DOCS = [
  { id: 'cambio_2020-01-01', table: 'cambio', validFrom: '2020-01-01', values: { ptaxMarginPct: 10 } },
  { id: 'tributos_2020-01-01', table: 'tributos', validFrom: '2020-01-01', values: { pisPct: 2, cofinsPct: 10, afrmmPct: 10, ceFeeBrl: 20, insurancePct: 0.1, iofPct: 2 } },
  { id: 'despachante_2020-01-01', table: 'despachante', validFrom: '2020-01-01', values: { brokerFeeBrl: 1000, siscomexMinBrl: 100 } },
  { id: 'itapoa_2020-01-01', table: 'itapoa', validFrom: '2020-01-01', values: { storagePctCif: 1, minimumBrl: 500, containerPickupBrl: 100, weighingBrl: 50 } },
  {
    id: 'nvtBarraDoRio_2020-01-01',
    table: 'nvtBarraDoRio',
    validFrom: '2020-01-01',
    values: { storagePctCif: 1, minimumBrl: 800, storageInsurancePctCif: 0.5, storageInsuranceMinBrl: 200, primaryZoneBrl: 1000, adminFeePerHblBrl: 100, weighingInOutPerHblBrl: 10, lclLoadingPerHblBrl: 20, emptyReturnWashPerHblBrl: 30, pickingPerPalletBrl: 5, washingPerHblBrl: 40, imoFactor: 2.5 },
  },
]

const DEFAULT_ITEMS = [{ pedido: 9001, po: 'ALFA SEA 901-26', sq: 'SQ-0001', desc: 'RESINA OMEGA', ncm: '29161290', ipi: 0.05, ii: 0.1, qty: 1000, price: 2 }]

// Aba sintética. layout 'FCL' (Itapoá) ou 'LCL' (NVT). Itens nas linhas 2..; packing na linha 18; custo ISPS na 9.
export function makeSheet({ sheetName = 'TS001-26', q17 = '', layout = 'FCL', items = DEFAULT_ITEMS, etd = '2030-03-11', eta = '2030-04-20', incoterm = 'FOB' } = {}) {
  const cells = {
    AD2: { v: 5 },
    AC7: { v: 5.5 },
    W16: { v: 1 },
    V16: { v: layout === 'LCL' ? 10 : 0 },
    V8: { v: 1000 },
    V12: { v: incoterm },
    R15: { v: layout === 'LCL' ? 'BARRA DO RIO' : 'ITAPOA' },
    T15: { v: serialOf('2030-03-04') },
    U15: { v: serialOf(etd) },
    V15: { v: serialOf(eta) },
    S16: { v: 2100 },
    Q17: q17 === '' ? undefined : { v: q17 },
    W4: { v: 0.02 },
    W5: { v: 0.1 },
    AB27: { v: 0.01 },
    AF27: { v: layout === 'LCL' ? 800 : 500 },
    AA9: { v: 'ISPS (DESTINO)' },
    AB9: { v: 100 },
    AD9: { v: 550 },
    AA23: { v: 'IOF (3,5%)' },
    AB23: { v: 0, f: '(AB8+AB9)*0.02' },
    Q18: { v: 'PO-1' },
    R18: { v: 2000 },
    S18: { v: 2100 },
    T18: { v: 10 },
    U18: { v: 4 },
    V18: { v: layout === 'LCL' ? 10 : 30 },
  }
  if (layout === 'LCL') {
    Object.assign(cells, { Y8: { v: 0, f: 'AD37' }, AB28: { v: 0.005 }, AF28: { v: 200 } })
  } else {
    Object.assign(cells, { Y8: { v: 0, f: 'AD30' }, AC28: { v: 100 }, AC29: { v: 50 } })
  }
  items.forEach((item, position) => {
    const row = 2 + position
    Object.assign(cells, {
      [`A${row}`]: item.pedido === undefined ? undefined : { v: item.pedido },
      [`C${row}`]: { v: item.po },
      [`D${row}`]: item.sq === undefined ? undefined : { v: item.sq },
      [`E${row}`]: { v: item.desc },
      [`F${row}`]: item.ncm === undefined ? undefined : { v: item.ncm },
      [`G${row}`]: { v: item.ipi ?? 0 },
      [`H${row}`]: { v: item.ii ?? 0 },
      [`I${row}`]: { v: item.qty },
      [`J${row}`]: item.price === undefined ? undefined : { v: item.price },
      [`K${row}`]: item.excluded ? undefined : { v: (item.price ?? 0) * item.qty },
    })
  })
  return { sheetName, cell: (address) => cells[address], dateFromSerial }
}

// Processo de Chegadas já no formato lido por `listProcesses` (o que o Controle usa).
export function makeProcess(overrides = {}) {
  return {
    id: 'proc-1',
    name: 'ALFA SEA 901-26',
    category: 'FCL',
    processNumber: 'ALFA SEA 901-26',
    incoterm: 'FOB',
    destination: 'ITAPOA',
    etd: '2030-03-11',
    eta: '2030-04-20',
    containers: [{ id: 'c1' }],
    items: [{ id: 'pi-1', commercialName: 'RESINA OMEGA', quantity: 1000 }],
    ...overrides,
  }
}

// Linha do FUP no formato do parse (com pedido).
export function fupLine(overrides = {}) {
  return {
    pedido: '9001',
    po: 'ALFA SEA 901-26',
    sqCode: 'SQ-0001',
    name: 'RESINA OMEGA',
    itemId: 'I-1',
    poDate: '',
    ncm: '29161290',
    ipiPct: 5,
    iiPct: 10,
    currency: 'USD',
    priceFob: 2.5,
    priceCfr: null,
    ptaxDi: 5.1,
    rowNumber: 2,
    ...overrides,
  }
}
