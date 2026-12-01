// Fixture SINTÉTICA da Previsão do Controle (não casa `*.test.*`). Nenhum dado real: fornecedores gregos (ALFA, BETA...),
// PEDIDO em 9000-9999, PO `<GREGO> <SEA|SAMPLE> 9nn-26` e consolidado `CON CN 901-26`. As colunas financeiras nem entram.
import { normalizeErpItemRows } from '../../src/features/erp/erpItemRow.js'
import { makeLooseRow } from '../fixtures/erp/dbcorpSynthetic.js'

export const PREVISION_TODAY = '2026-11-25'

const HUB = 'LCL - FOB SHANGHAI'

// Linhas soltas (chaves canônicas, valores crus). 8 POs; só 4 são "a consolidar" (LCL + FOB + SHANGHAI + estágio 0):
// ALFA 901, BETA 902, BETA SAMPLE 903 e TETA 908. Os demais são ruído (CIF, NINGBO, FCL, embarcado).
export function makePrevisionLooseRows() {
  const open = { status: 'AG. PRONT. DA CARGA', refEmbarque: HUB, destination: 'NAVEGANTES' }
  return [
    makeLooseRow({ ...open, itemId: 'T-101', exporter: 'ALFA CHEM', pedido: 9101, poRef: 'ALFA SEA 901-26', readinessText: 'DEC 04TH', sqCode: 'SQ-0001', commercialName: 'RESINA OMEGA', quantityKg: 1000 }),
    makeLooseRow({ ...open, itemId: 'T-102', exporter: 'ALFA CHEM', pedido: 9101, poRef: 'ALFA SEA 901-26', readinessText: 'DEC 04TH', commercialName: 'SOLVENTE PI', quantityKg: 500.5 }),
    makeLooseRow({ ...open, itemId: 'T-201', exporter: 'BETA TRADING', pedido: 9102, poRef: 'BETA SEA 902-26', readinessText: 'JAN 3RD', sqCode: 'SQ-0002', commercialName: 'ACIDO PSI', quantityKg: 2000 }),
    makeLooseRow({ ...open, itemId: 'T-301', exporter: 'BETA TRADING', pedido: 9103, poRef: 'BETA SAMPLE 903-26', readinessText: 'WITH PO 902-26', commercialName: 'AMOSTRA ACIDO PSI', quantityKg: 5 }),
    makeLooseRow({ ...open, itemId: 'T-801', exporter: 'TETA TRADING', pedido: 9108, poRef: 'TETA SEA 908-26', readinessText: '', commercialName: 'GLICOL UPSILON', quantityKg: 800 }),
    makeLooseRow({ ...open, itemId: 'T-401', exporter: 'GAMA TRADING', pedido: 9104, poRef: 'GAMA SEA 904-26', refEmbarque: 'LCL - CIF SHANGHAI', readinessText: 'DEC 01ST', commercialName: 'OLEO FI', quantityKg: 300 }),
    makeLooseRow({ ...open, itemId: 'T-501', exporter: 'DELTA TRADING', pedido: 9105, poRef: 'DELTA SEA 905-26', refEmbarque: 'LCL - FOB NINGBO', readinessText: 'DEC 02ND', commercialName: 'SAL TAU', quantityKg: 400 }),
    makeLooseRow({ ...open, itemId: 'T-601', exporter: 'EPSILON TRADING', pedido: 9106, poRef: 'EPSILON SEA 906-26', refEmbarque: 'FCL - FOB SHANGHAI', readinessText: 'DEC 03RD', commercialName: 'RESINA QUI', quantityKg: 600 }),
    makeLooseRow({ ...open, itemId: 'T-701', exporter: 'ZETA TRADING', pedido: 9107, poRef: 'ZETA SEA 907-26', status: 'EMBARCOU', readinessText: 'NOV 20TH', commercialName: 'SOLVENTE SIGMA', quantityKg: 700 }),
  ]
}

// Linhas já normalizadas (como saem do leitor da planilha). `normalizeErpItemRows` deriva os slots da REF.
export function makePrevisionRows() {
  return normalizeErpItemRows(makePrevisionLooseRows(), { source: 'teste' }).rows
}

// Vigências sintéticas das tabelas que a Previsão usa (CONSOLIDADO sem carga perigosa), com 2 versões do Itapoá.
export const PREVISION_TARIFF_DOCS = [
  { table: 'cambio', validFrom: '2020-01-01', values: { ptaxMarginPct: 10 } },
  { table: 'tributos', validFrom: '2020-01-01', values: { pisPct: 2, cofinsPct: 10, afrmmPct: 10, ceFeeBrl: 20, insurancePct: 0.1, iofPct: 2 } },
  { table: 'despachante', validFrom: '2020-01-01', values: { brokerFeeBrl: 1000, siscomexMinBrl: 100 } },
  { table: 'itapoa', validFrom: '2020-01-01', values: { storagePctCif: 1, minimumBrl: 500, containerPickupBrl: 100, weighingBrl: 50 } },
  { table: 'itapoa', validFrom: '2026-12-01', values: { storagePctCif: 2, minimumBrl: 600, containerPickupBrl: 110, weighingBrl: 60 } },
]
