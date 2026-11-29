// Controle e tarifas SINTETICOS para os testes das telas (repo publico: nenhum dado real).
// Nao e um arquivo de teste (nao casa com *.test.*). Caso-base = o do motor (E.10.1): FCL FOB, PTAX 5 + 10%.

export const SYNTHETIC_TARIFFS = {
  cambio: { tariffId: 'cambio_2020-01-01', values: { ptaxMarginPct: 10 } },
  tributos: {
    tariffId: 'tributos_2020-01-01',
    values: { pisPct: 2, cofinsPct: 10, afrmmPct: 10, ceFeeBrl: 20, insurancePct: 0.1, iofPct: 2 },
  },
  itapoa: {
    tariffId: 'itapoa_2020-01-01',
    values: { storagePctCif: 1, minimumBrl: 500, containerPickupBrl: 100, weighingBrl: 50 },
  },
  itapoaDg: {
    tariffId: 'itapoaDg_2020-01-01',
    values: { storagePctCif: 2, minimumBrl: 900, containerPickupBrl: 200, weighingBrl: 80 },
  },
  despachante: { tariffId: 'despachante_2020-01-01', values: { brokerFeeBrl: 1000, siscomexMinBrl: 100 } },
  nvtBarraDoRio: {
    tariffId: 'nvtBarraDoRio_2020-01-01',
    values: {
      storagePctCif: 1,
      minimumBrl: 800,
      storageInsurancePctCif: 0.5,
      storageInsuranceMinBrl: 200,
      primaryZoneBrl: 1000,
      adminFeePerHblBrl: 100,
      weighingInOutPerHblBrl: 10,
      lclLoadingPerHblBrl: 20,
      emptyReturnWashPerHblBrl: 30,
      pickingPerPalletBrl: 5,
      washingPerHblBrl: 40,
      imoFactor: 2.5,
    },
  },
}

// Controle vinculado (andamento) do caso-base. Resultado esperado (ver controlEngine.test.js): operacional 8806,
// Net/kg 4,403, tributos 5537,5. `overrides` sobrescreve qualquer chave.
export function makeControl(id, overrides = {}) {
  return {
    id,
    schemaVersion: 1,
    revision: 3,
    processId: id,
    processRef: 'ACME TESTE 001-26',
    sheetName: null,
    status: 'andamento',
    kind: 'FCL',
    incoterm: 'FOB',
    pod: 'ITAPOA',
    dangerousGoods: false,
    source: 'portal',
    ptax: { rate: 5, quotedAt: '2026-11-24', source: 'bcb', marginPct: 10 },
    tariffs: SYNTHETIC_TARIFFS,
    draft: {
      oceanFreightPerCntrUsd: 1000,
      containers: 1,
      ddl: '2030-03-04',
      etd: '2030-03-11',
      eta: '2030-04-20',
      pod: 'ITAPOA',
      grossWeightKg: 2100,
    },
    items: [
      { id: 'a', order: 0, orderNumber: '1001', po: 'PO-A', sqCode: 'SQ-A', description: 'Item A', ncm: '29000000', qtyKg: 1000, priceUsd: 2, iiPct: 10, ipiPct: 5, source: 'planilha' },
      { id: 'b', order: 1, orderNumber: '1002', po: 'PO-B', sqCode: 'SQ-B', description: 'Item B', ncm: '39000000', qtyKg: 1000, priceUsd: 3, iiPct: 0, ipiPct: 0, source: 'planilha' },
    ],
    packingList: [{ id: 'p1', po: 'PO-A', netKg: 2000, grossKg: 2100, plt: 4, cbm: 30 }],
    operationalCosts: [
      { key: 'linha-usd', label: 'ISPS (DESTINO)', currency: 'USD', basis: 'container', value: 100 },
      { key: 'linha-brl', label: 'LIBERAÇÃO BL (DESTINO)', currency: 'BRL', basis: 'shipment', value: 200 },
      { key: 'desova', label: 'Desova', currency: 'USD', basis: 'container', value: 0 },
      { key: 'iof', label: 'IOF (3,5%)', currency: 'USD', basis: 'shipment', value: null },
    ],
    insurance: { mode: 'auto' },
    createdAt: new Date(2026, 0, 1),
    updatedAt: new Date(2026, 5, 1),
    ...overrides,
  }
}
