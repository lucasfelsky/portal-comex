// F17.0 (bugfixes de processos): cobre bugs 1, 3, 5, 6 no caminho Firebase
// de `saveProcess`/`listProcesses` (Firestore mockado). Mesmo padrao de
// mock de `tests/services/usersRepository.test.js`.
//
// Environment: node (default do vitest.config.mjs para tests/services/**).

import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockSetDoc, mockDoc, mockGetDocs, mockCreateAuditEvent } = vi.hoisted(() => {
  return {
    mockSetDoc: vi.fn(),
    mockDoc: vi.fn(),
    mockGetDocs: vi.fn(),
    mockCreateAuditEvent: vi.fn(),
  }
})

vi.mock('../../src/lib/firebase', () => ({
  isFirebaseConfigured: true,
  firestore: {},
}))

const { mockUpdateDoc } = vi.hoisted(() => ({ mockUpdateDoc: vi.fn() }))

vi.mock('firebase/firestore/lite', () => ({
  collection: vi.fn(),
  doc: (...args) => mockDoc(...args),
  getDocs: (...args) => mockGetDocs(...args),
  orderBy: vi.fn(),
  query: vi.fn(),
  serverTimestamp: () => 'SERVER_TIMESTAMP',
  setDoc: (...args) => mockSetDoc(...args),
  updateDoc: (...args) => mockUpdateDoc(...args),
  deleteDoc: vi.fn(),
}))

vi.mock('../../src/services/auditRepository', () => ({
  createAuditEvent: (...args) => mockCreateAuditEvent(...args),
}))

import {
  saveProcess,
  saveProcessCollectionStatus,
  listProcesses,
  searchProcesses,
  dtaStatusOptions,
  collectionStatusOptions,
} from '../../src/services/processesRepository'
import { applyShipmentConfirmation } from '../../src/features/processes/shipmentConfirmation'

beforeEach(() => {
  vi.clearAllMocks()
  mockDoc.mockReturnValue({ id: 'fake-doc-ref' })
  mockSetDoc.mockResolvedValue(undefined)
  mockUpdateDoc.mockResolvedValue(undefined)
  mockGetDocs.mockResolvedValue({ docs: [] })
  mockCreateAuditEvent.mockResolvedValue(undefined)
})

function baseAirProcess(overrides = {}) {
  return {
    id: 'PROC-AIR-1',
    name: 'Processo Aereo',
    category: 'AEREO',
    processNumber: 'AER-001',
    destination: 'GRU',
    etd: '2026-01-01',
    eta: '2026-01-05',
    arrived: true,
    ...overrides,
  }
}

function baseMaritimeProcess(overrides = {}) {
  return {
    id: 'PROC-MAR-1',
    name: 'Processo Maritimo',
    category: 'FCL',
    processNumber: 'FCL-001',
    destination: 'Itajai',
    etd: '2026-01-01',
    eta: '2026-01-05',
    berthed: true,
    cargoPresenceInformed: true,
    duimpStatus: 'Parametrizada',
    parameterizationChannel: 'Verde',
    ...overrides,
  }
}

describe('bug 1 - DTA sem acento', () => {
  it('canonicaliza dtaStatus sem acento para o valor acentuado de dtaStatusOptions', async () => {
    await saveProcess(
      baseAirProcess({ dtaStatus: 'Concedida, aguardando programacao de carregamento' })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.dtaStatus).toBe('Concedida, aguardando programação de carregamento')
    expect(dtaStatusOptions.includes(payload.dtaStatus)).toBe(true)
  })

  it('canonicaliza a variante "Registrada, aguardando concessao"', async () => {
    await saveProcess(
      baseAirProcess({ dtaStatus: 'Registrada, aguardando concessao pela RFB' })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.dtaStatus).toBe('Registrada, aguardando concessão pela RFB')
    expect(dtaStatusOptions.includes(payload.dtaStatus)).toBe(true)
  })

  it('valor ja acentuado permanece igual', async () => {
    await saveProcess(
      baseAirProcess({ dtaStatus: 'Concedida, aguardando programação de carregamento' })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.dtaStatus).toBe('Concedida, aguardando programação de carregamento')
  })
})

describe('bug 3 - MAPA vazio nao trava Coleta em maritimo', () => {
  it('mapaStatus vazio preserva collectionStatus', async () => {
    await saveProcess(
      baseMaritimeProcess({
        mapaStatus: '',
        collectionStatus: 'Coleta Agendada',
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.collectionStatus).toBe('Coleta Agendada')
  })

  it('mapaStatus preenchido e nao-liberado continua zerando collectionStatus', async () => {
    await saveProcess(
      baseMaritimeProcess({
        mapaStatus: 'Aguardando MAPA',
        collectionStatus: 'Coleta Agendada',
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.collectionStatus).toBe('')
  })
})

describe('bug 5 - vocabulario da coleta', () => {
  it('collectionStatusOptions usa o vocabulario canonico', () => {
    expect(collectionStatusOptions).toContain('Aguardando agendamento de coleta')
    expect(collectionStatusOptions).not.toContain('Aguardando agendamento')
  })

  // F17.4a (A5): ordem exata fundindo "Carga recebida" +
  // "Carga em Conferência/Etiquetagem" em "Carga recebida, em conferência";
  // "Carga recebida" e "Aguardando liberação no Terminal" saem da lista.
  it('F17.4a - collectionStatusOptions segue a ordem A5, sem "Carga recebida" nem Terminal', () => {
    expect(collectionStatusOptions).toEqual([
      'Aguardando agendamento de coleta',
      'Coleta Agendada',
      'Carga a caminho do CD',
      'Veículo no CD para descarga',
      'Carga recebida, em conferência',
      'Carga em processo de Entrada',
      'Carga disponível em estoque',
    ])
    expect(collectionStatusOptions).not.toContain('Carga recebida')
    expect(collectionStatusOptions).not.toContain('Aguardando liberação no Terminal')
  })

  it('F17.4a - saveProcessCollectionStatus com "Carga recebida" (legado) grava o canonico fundido', async () => {
    await saveProcessCollectionStatus('PROC-A5-1', 'Carga recebida')

    const payload = mockUpdateDoc.mock.calls[0][1]
    expect(payload.collectionStatus).toBe('Carga recebida, em conferência')
  })

  it('save com valor legado grava o canonico', async () => {
    await saveProcess(
      baseMaritimeProcess({
        mapaStatus: 'Liberado',
        collectionStatus: 'Aguardando agendamento',
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.collectionStatus).toBe('Aguardando agendamento de coleta')
  })

  it('F17.4a - listProcesses canonicaliza collectionStatus "Carga recebida" (legado) na leitura', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        {
          id: 'PROC-LEGACY-A5',
          data: () =>
            baseMaritimeProcess({
              mapaStatus: 'Liberado',
              collectionStatus: 'Carga recebida',
            }),
        },
      ],
    })

    const items = await listProcesses()
    expect(items[0].collectionStatus).toBe('Carga recebida, em conferência')
  })

  it('F17.4a - listProcesses canonicaliza collectionStatus "Carga em Conferência/Etiquetagem" (legado) na leitura', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        {
          id: 'PROC-LEGACY-A5-2',
          data: () =>
            baseMaritimeProcess({
              mapaStatus: 'Liberado',
              collectionStatus: 'Carga em Conferência/Etiquetagem',
            }),
        },
      ],
    })

    const items = await listProcesses()
    expect(items[0].collectionStatus).toBe('Carga recebida, em conferência')
  })

  it('listProcesses canonicaliza doc legado na leitura', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        {
          id: 'PROC-LEGACY',
          data: () =>
            baseMaritimeProcess({
              mapaStatus: 'Liberado',
              collectionStatus: 'Aguardando agendamento',
            }),
        },
      ],
    })

    const items = await listProcesses()
    expect(items[0].collectionStatus).toBe('Aguardando agendamento de coleta')
  })
})

describe('bug 6 - promocao para estoque preservada', () => {
  it('canal nao-verde com processo ja recebido e em estoque preserva collectionStatus', async () => {
    await saveProcess(
      baseMaritimeProcess({
        parameterizationChannel: 'Amarelo',
        processStatus: 'Carga recebida',
        collectionStatus: 'Carga disponível em estoque',
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.collectionStatus).toBe('Carga disponível em estoque')
    expect(payload.collectionWindows).toEqual([])
  })

  it('canal nao-verde com processo ainda nao recebido continua travando a coleta', async () => {
    await saveProcess(
      baseMaritimeProcess({
        parameterizationChannel: 'Amarelo',
        processStatus: 'Coleta Agendada',
        collectionStatus: 'Coleta Agendada',
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.collectionStatus).toBe('')
  })
})

// F17.1a: `processStatus`/`cargoReceivedAt` derivados no save (D-C).
describe('F17.1a - derivacao no saveProcess', () => {
  it('maritimo Verde parametrizado grava "Aguardando agendamento de coleta" mesmo com processStatus "Embarcou" no input', async () => {
    await saveProcess(
      baseMaritimeProcess({
        processStatus: 'Embarcou',
        mapaStatus: 'Liberado',
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.processStatus).toBe('Aguardando agendamento de coleta')
  })

  it('Amarelo grava "Aguardando desembaraço"', async () => {
    await saveProcess(
      baseMaritimeProcess({
        parameterizationChannel: 'Amarelo',
        processStatus: 'Embarcou',
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.processStatus).toBe('Aguardando desembaraço')
  })

  it('berthed:false + input "Embarcou" (legado, eta futura) preserva "Embarcou"', async () => {
    // F17.2a (D-3): legado sem `shippedAt` segue a regra automatica da ETA -
    // eta futura mantem "Embarcou" (eta vencida regrediria pra "Aguardando
    // atracação", comportamento aceito da D-3).
    await saveProcess(
      baseMaritimeProcess({
        berthed: false,
        cargoPresenceInformed: false,
        duimpStatus: '',
        parameterizationChannel: '',
        processStatus: 'Embarcou',
        eta: '2099-01-01',
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.processStatus).toBe('Embarcou')
  })

  it('collectionStatus "Carga disponível em estoque" grava "Carga recebida" e cargoReceivedAt ISO', async () => {
    await saveProcess(
      baseMaritimeProcess({
        mapaStatus: 'Liberado',
        collectionStatus: 'Carga disponível em estoque',
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.processStatus).toBe('Carga recebida')
    expect(typeof payload.cargoReceivedAt).toBe('string')
    expect(payload.cargoReceivedAt).not.toBe('')
  })

  it('cargoReceivedAt existente e preservado', async () => {
    await saveProcess(
      baseMaritimeProcess({
        mapaStatus: 'Liberado',
        collectionStatus: 'Carga disponível em estoque',
        cargoReceivedAt: '2026-01-01T00:00:00.000Z',
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.cargoReceivedAt).toBe('2026-01-01T00:00:00.000Z')
  })
})

describe('F17.1a - derivacao em saveProcessCollectionStatus (logistica)', () => {
  it('com currentProcess (janela agendada) avancando pra "Veículo no CD para descarga" grava processStatus "Carga recebida" + cargoReceivedAt', async () => {
    const currentProcess = {
      id: 'PROC-LOG-1',
      category: 'FCL',
      collectionScheduledAt: '2026-01-01T10:00:00.000Z',
      collectionStatus: 'Coleta Agendada',
      collectionWindows: [{ scheduledAt: '2026-01-01T10:00:00.000Z' }],
      cargoReceivedAt: '',
    }

    await saveProcessCollectionStatus(
      'PROC-LOG-1',
      'Veículo no CD para descarga',
      null,
      currentProcess
    )

    const payload = mockUpdateDoc.mock.calls[0][1]
    expect(payload.processStatus).toBe('Carga recebida')
    expect(typeof payload.cargoReceivedAt).toBe('string')
    expect(payload.cargoReceivedAt).not.toBe('')
  })

  it('avancando pra "Carga a caminho do CD" grava processStatus "Coleta Agendada"', async () => {
    const currentProcess = {
      id: 'PROC-LOG-2',
      category: 'FCL',
      collectionScheduledAt: '2026-01-01T10:00:00.000Z',
      collectionStatus: 'Coleta Agendada',
      collectionWindows: [{ scheduledAt: '2026-01-01T10:00:00.000Z' }],
    }

    await saveProcessCollectionStatus('PROC-LOG-2', 'Carga a caminho do CD', null, currentProcess)

    const payload = mockUpdateDoc.mock.calls[0][1]
    expect(payload.processStatus).toBe('Coleta Agendada')
  })

  it('sem currentProcess -> payload so com collectionStatus (retrocompat)', async () => {
    await saveProcessCollectionStatus('PROC-LOG-3', 'Carga a caminho do CD')

    const payload = mockUpdateDoc.mock.calls[0][1]
    expect(payload.collectionStatus).toBe('Carga a caminho do CD')
    expect(payload.processStatus).toBeUndefined()
    expect(payload.cargoReceivedAt).toBeUndefined()
  })
})

// F17.4b (B-2): divergencia no recebimento - `normalizeProcess`/`saveProcess`
// gravam as 3 chaves SEMPRE; `saveProcessCollectionStatus` so' as inclui no
// 5o argumento com status pos-recebimento.
describe('F17.4b - divergencia no recebimento (normalizeProcess/saveProcess/saveProcessCollectionStatus)', () => {
  it('normalizeProcess de legado sem as chaves -> false/""/""', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        {
          id: 'PROC-LEGACY-DIV',
          data: () => baseMaritimeProcess({ mapaStatus: 'Liberado' }),
        },
      ],
    })

    const items = await listProcesses()
    expect(items[0].receiptDivergence).toBe(false)
    expect(items[0].receiptDivergenceType).toBe('')
    expect(items[0].receiptDivergenceNotes).toBe('')
  })

  it('saveProcess grava as 3 chaves no setDoc', async () => {
    await saveProcess(
      baseMaritimeProcess({
        receiptDivergence: true,
        receiptDivergenceType: 'Avaria',
        receiptDivergenceNotes: 'caixa amassada',
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.receiptDivergence).toBe(true)
    expect(payload.receiptDivergenceType).toBe('Avaria')
    expect(payload.receiptDivergenceNotes).toBe('caixa amassada')
  })

  it('saveProcessCollectionStatus com status pos-recebimento e 5o argumento grava os 3 normalizados', async () => {
    const currentProcess = {
      id: 'PROC-DIV-1',
      category: 'FCL',
      collectionScheduledAt: '2026-01-01T10:00:00.000Z',
      collectionStatus: 'Coleta Agendada',
      collectionWindows: [{ scheduledAt: '2026-01-01T10:00:00.000Z' }],
    }

    await saveProcessCollectionStatus(
      'PROC-DIV-1',
      'Carga disponível em estoque',
      null,
      currentProcess,
      { receiptDivergence: true, receiptDivergenceType: 'Avaria', receiptDivergenceNotes: ' caixa amassada ' }
    )

    const payload = mockUpdateDoc.mock.calls[0][1]
    expect(payload.receiptDivergence).toBe(true)
    expect(payload.receiptDivergenceType).toBe('Avaria')
    expect(payload.receiptDivergenceNotes).toBe('caixa amassada')
  })

  it('mesmo 5o argumento com status pre-recebimento -> payload SEM as chaves', async () => {
    const currentProcess = {
      id: 'PROC-DIV-2',
      category: 'FCL',
      collectionScheduledAt: '2026-01-01T10:00:00.000Z',
      collectionStatus: 'Coleta Agendada',
      collectionWindows: [{ scheduledAt: '2026-01-01T10:00:00.000Z' }],
    }

    await saveProcessCollectionStatus(
      'PROC-DIV-2',
      'Carga a caminho do CD',
      null,
      currentProcess,
      { receiptDivergence: true, receiptDivergenceType: 'Avaria', receiptDivergenceNotes: 'x' }
    )

    const payload = mockUpdateDoc.mock.calls[0][1]
    expect(payload.receiptDivergence).toBeUndefined()
    expect(payload.receiptDivergenceType).toBeUndefined()
    expect(payload.receiptDivergenceNotes).toBeUndefined()
  })

  it('sem 5o argumento -> payload identico ao atual (sem as chaves de divergencia)', async () => {
    const currentProcess = {
      id: 'PROC-DIV-3',
      category: 'FCL',
      collectionScheduledAt: '2026-01-01T10:00:00.000Z',
      collectionStatus: 'Coleta Agendada',
      collectionWindows: [{ scheduledAt: '2026-01-01T10:00:00.000Z' }],
    }

    await saveProcessCollectionStatus('PROC-DIV-3', 'Carga disponível em estoque', null, currentProcess)

    const payload = mockUpdateDoc.mock.calls[0][1]
    expect(payload.receiptDivergence).toBeUndefined()
    expect(payload.receiptDivergenceType).toBeUndefined()
    expect(payload.receiptDivergenceNotes).toBeUndefined()
  })

  it('"Lote" e\' preservado como receiptDivergenceType valido', async () => {
    const currentProcess = {
      id: 'PROC-DIV-LOTE',
      category: 'FCL',
      collectionScheduledAt: '2026-01-01T10:00:00.000Z',
      collectionStatus: 'Coleta Agendada',
      collectionWindows: [{ scheduledAt: '2026-01-01T10:00:00.000Z' }],
    }

    await saveProcessCollectionStatus(
      'PROC-DIV-LOTE',
      'Carga disponível em estoque',
      null,
      currentProcess,
      { receiptDivergence: true, receiptDivergenceType: 'Lote', receiptDivergenceNotes: 'lote trocado' }
    )

    const payload = mockUpdateDoc.mock.calls[0][1]
    expect(payload.receiptDivergenceType).toBe('Lote')
  })
})

// F18b-1 (B1): `documentIndex` e' gravado SO' pelo trigger
// `syncProcessDocumentIndex` - o cliente NUNCA envia essa chave no
// `setDoc`/`updateDoc`, so' le (normalizeProcess).
describe('F18b-1 - documentIndex (normalizeProcess/saveProcess)', () => {
  it('listProcesses normaliza documentIndex ausente -> vazio', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [{ id: 'PROC-DOC-1', data: () => baseMaritimeProcess() }],
    })
    const items = await listProcesses()
    expect(items[0].documentIndex).toEqual({ fispqItemIds: [], containerWashIds: [], processSlotKeys: [] })
  })

  it('listProcesses normaliza documentIndex com lixo -> vazio/limpo', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        {
          id: 'PROC-DOC-2',
          data: () =>
            baseMaritimeProcess({
              documentIndex: {
                fispqItemIds: ['ITEM-2', 'ITEM-1', 'ITEM-1', 123, null],
                containerWashIds: 'nao-e-array',
              },
            }),
        },
      ],
    })
    const items = await listProcesses()
    expect(items[0].documentIndex).toEqual({
      fispqItemIds: ['ITEM-1', 'ITEM-2'],
      containerWashIds: [],
      processSlotKeys: null,
    })
  })

  it('listProcesses normaliza processSlotKeys (dedup/ordenado)', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        {
          id: 'PROC-DOC-3',
          data: () => baseMaritimeProcess({ documentIndex: { processSlotKeys: ['invoice', 'bl', 'bl'] } }),
        },
      ],
    })
    const items = await listProcesses()
    expect(items[0].documentIndex.processSlotKeys).toEqual(['bl', 'invoice'])
  })

  it('saveProcess com documentIndex no objeto NAO o envia no payload do setDoc', async () => {
    await saveProcess(
      baseMaritimeProcess({
        documentIndex: { fispqItemIds: ['ITEM-1'], containerWashIds: ['CNT-1'] },
      })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.documentIndex).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(payload, 'documentIndex')).toBe(false)
  })
})

// F17.4b-fix: fotos do recebimento gravadas no MESMO update de
// saveProcessCollectionStatus (D1), so' com status pos-recebimento.
describe('F17.4b-fix - postReceiptImages em saveProcessCollectionStatus', () => {
  it('6o argumento com status pos-recebimento grava postReceiptImages normalizadas', async () => {
    const currentProcess = {
      id: 'PROC-IMG-1',
      category: 'FCL',
      collectionScheduledAt: '2026-01-01T10:00:00.000Z',
      collectionStatus: 'Coleta Agendada',
      collectionWindows: [{ scheduledAt: '2026-01-01T10:00:00.000Z' }],
    }

    await saveProcessCollectionStatus(
      'PROC-IMG-1',
      'Carga disponível em estoque',
      null,
      currentProcess,
      null,
      [{ id: 'img-1', url: 'https://example.com/img-1.jpg', name: 'foto.jpg', mimeType: 'image/jpeg' }]
    )

    const payload = mockUpdateDoc.mock.calls[0][1]
    expect(payload.postReceiptImages).toEqual([
      {
        id: 'img-1',
        url: 'https://example.com/img-1.jpg',
        storagePath: '',
        name: 'foto.jpg',
        mimeType: 'image/jpeg',
        size: null,
        uploadedAt: '',
      },
    ])
  })

  it('6o argumento com status "Carga a caminho do CD" (pre-recebimento) -> payload SEM postReceiptImages', async () => {
    const currentProcess = {
      id: 'PROC-IMG-2',
      category: 'FCL',
      collectionScheduledAt: '2026-01-01T10:00:00.000Z',
      collectionStatus: 'Coleta Agendada',
      collectionWindows: [{ scheduledAt: '2026-01-01T10:00:00.000Z' }],
    }

    await saveProcessCollectionStatus(
      'PROC-IMG-2',
      'Carga a caminho do CD',
      null,
      currentProcess,
      null,
      [{ id: 'img-1', url: 'https://example.com/img-1.jpg' }]
    )

    const payload = mockUpdateDoc.mock.calls[0][1]
    expect(payload.postReceiptImages).toBeUndefined()
  })

  it('6o argumento null -> payload SEM postReceiptImages', async () => {
    const currentProcess = {
      id: 'PROC-IMG-3',
      category: 'FCL',
      collectionScheduledAt: '2026-01-01T10:00:00.000Z',
      collectionStatus: 'Coleta Agendada',
      collectionWindows: [{ scheduledAt: '2026-01-01T10:00:00.000Z' }],
    }

    await saveProcessCollectionStatus('PROC-IMG-3', 'Carga disponível em estoque', null, currentProcess)

    const payload = mockUpdateDoc.mock.calls[0][1]
    expect(payload.postReceiptImages).toBeUndefined()
  })
})

describe('F17.2a - containers[]/campos de embarque e transito (D-4/D-5)', () => {
  it('FCL legado (containerQuantity: 2, sem containers) expande pra CNT-1/CNT-2 e containerQuantity 2', async () => {
    await saveProcess(baseMaritimeProcess({ category: 'FCL', containerQuantity: 2 }))

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.containers.map((c) => c.id)).toEqual(['CNT-1', 'CNT-2'])
    expect(payload.containerQuantity).toBe(2)
  })

  it('FCL com 3 containers e containerQuantity 1 -> containerQuantity vira 3 (deriva do array)', async () => {
    await saveProcess(
      baseMaritimeProcess({
        category: 'FCL',
        containerQuantity: 1,
        containers: [{ number: 'a' }, { number: 'b' }, { number: 'c' }],
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.containers).toHaveLength(3)
    expect(payload.containerQuantity).toBe(3)
  })

  it('LCL com containers e mawb -> ambos limpos', async () => {
    await saveProcess(
      baseMaritimeProcess({
        category: 'LCL',
        containers: [{ number: 'a' }],
        mawb: 'MAWB-123',
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.containers).toEqual([])
    expect(payload.mawb).toBe('')
  })

  it('dangerousGoods:false limpa unNumber/imoClass', async () => {
    await saveProcess(
      baseMaritimeProcess({
        dangerousGoods: false,
        unNumber: 'UN 1203',
        imoClass: '3',
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.unNumber).toBe('')
    expect(payload.imoClass).toBe('')
  })

  it('dangerousGoods:true preserva unNumber/imoClass normalizados', async () => {
    await saveProcess(
      baseMaritimeProcess({
        dangerousGoods: true,
        unNumber: 'UN 1203',
        imoClass: '3',
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.unNumber).toBe('1203')
    expect(payload.imoClass).toBe('3')
  })

  it('transshipment:false limpa transshipmentPort', async () => {
    await saveProcess(
      baseMaritimeProcess({
        transshipment: false,
        transshipmentPort: 'Singapura',
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.transshipmentPort).toBe('')
  })

  it('vesselImo: FCL normaliza "IMO 9787027"; AEREO e IMO invalido gravam ""', async () => {
    await saveProcess(baseMaritimeProcess({ vesselImo: 'IMO 9787027' }))
    expect(mockSetDoc.mock.calls[0][1].vesselImo).toBe('9787027')

    mockSetDoc.mockClear()
    await saveProcess(baseAirProcess({ vesselImo: '9787027' }))
    expect(mockSetDoc.mock.calls[0][1].vesselImo).toBe('')

    mockSetDoc.mockClear()
    await saveProcess(baseMaritimeProcess({ vesselImo: '9787028' }))
    expect(mockSetDoc.mock.calls[0][1].vesselImo).toBe('')

    mockSetDoc.mockClear()
    await saveProcess(baseMaritimeProcess())
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload).toHaveProperty('vesselImo')
    expect(payload.vesselImo).toBe('')
  })

  it('payload contem as 22 chaves novas e nenhuma undefined', async () => {
    await saveProcess(baseMaritimeProcess())

    const payload = mockSetDoc.mock.calls[0][1]
    const newFields = [
      'supplierName', 'originLocation', 'incoterm', 'forwarderName', 'unNumber',
      'imoClass', 'shippedAt', 'vesselName', 'voyage', 'flightNumber', 'masterBl',
      'houseBl', 'mawb', 'hawb', 'transshipmentPort', 'dangerousGoods',
      'transshipment', 'grossWeightKg', 'volumeM3', 'chargeableWeightKg',
      'packagesQuantity', 'containers',
    ]
    expect(newFields).toHaveLength(22)
    newFields.forEach((field) => {
      expect(payload).toHaveProperty(field)
      expect(payload[field]).not.toBeUndefined()
    })
  })
})

// F17.2b (D-3/D-4): `licenses[]` multi-orgao substitui MAPA (compat de
// leitura 1 release) - gate de coleta unico `isCollectionReleased`.
describe('F17.2b - licenses[] (D-3/D-4)', () => {
  it('leitura de doc legado "Vistoria agendada, aguardando realização" + data vira licenses[0] LIC-MAPA/Vistoria agendada e mapaStatus ""', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        {
          id: 'PROC-LEGACY-2',
          data: () =>
            baseMaritimeProcess({
              mapaStatus: 'Vistoria agendada, aguardando realização',
              mapaInspectionScheduledAt: '2026-09-20T10:00',
            }),
        },
      ],
    })

    const items = await listProcesses()
    expect(items[0].licenses).toHaveLength(1)
    expect(items[0].licenses[0].id).toBe('LIC-MAPA')
    expect(items[0].licenses[0].status).toBe('Vistoria agendada')
    expect(items[0].licenses[0].inspectionScheduledAt).toBe('2026-09-20T10:00')
    expect(items[0].mapaStatus).toBe('')
  })

  it('payload do save contem licenses + mapaStatus "" + mapaInspectionScheduledAt "" e nenhuma chave undefined', async () => {
    await saveProcess(baseMaritimeProcess({ mapaStatus: 'Liberado' }))

    const payload = mockSetDoc.mock.calls[0][1]
    expect(Array.isArray(payload.licenses)).toBe(true)
    expect(payload.mapaStatus).toBe('')
    expect(payload.mapaInspectionScheduledAt).toBe('')
    expect(payload.licenses).not.toBeUndefined()
  })

  it('AEREO com licenses [Em análise] zera collectionStatus (bloqueia a coleta - D5)', async () => {
    await saveProcess(
      baseAirProcess({
        dtaStatus: 'Trânsito concluído',
        cargoPresenceInformed: true,
        duimpStatus: 'Parametrizada',
        parameterizationChannel: 'Verde',
        collectionStatus: 'Coleta Agendada',
        licenses: [{ id: 'LIC-1', agency: 'ANVISA', status: 'Em análise' }],
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.collectionStatus).toBe('')
  })

  it('AEREO com licenses [Deferida] preserva a coleta', async () => {
    await saveProcess(
      baseAirProcess({
        dtaStatus: 'Trânsito concluído',
        cargoPresenceInformed: true,
        duimpStatus: 'Parametrizada',
        parameterizationChannel: 'Verde',
        collectionStatus: 'Coleta Agendada',
        licenses: [{ id: 'LIC-1', agency: 'ANVISA', status: 'Deferida' }],
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.collectionStatus).toBe('Coleta Agendada')
  })

  it('11 licencas -> 10 no payload (teto MAX_LICENSES)', async () => {
    const licenses = Array.from({ length: 11 }, (_, index) => ({
      id: `LIC-${index + 1}`,
      agency: 'MAPA',
      status: 'Aguardando registro',
    }))
    await saveProcess(baseMaritimeProcess({ licenses }))

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.licenses).toHaveLength(10)
  })
})

// F17.2c (D-3): purchaseOrders[] do CONSOLIDADO + items[].poNumber +
// collectionWindows[].containerId ligado a containers[].
function baseConsolidatedProcess(overrides = {}) {
  return {
    id: 'PROC-CONS-1',
    name: 'Consolidado Delta',
    category: 'CONSOLIDADO',
    destination: 'Rotterdam',
    etd: '2026-01-01',
    eta: '2026-01-10',
    ...overrides,
  }
}

describe('F17.2c/F17.2d-2 - purchaseOrders[]/items[].poNumber/collectionWindows[].containerId', () => {
  it('CONSOLIDADO legado (strings) + supplierName do processo -> payload purchaseOrders com supplierName em cada PO e supplierName do processo ""', async () => {
    await saveProcess(
      baseConsolidatedProcess({ purchaseOrders: [' PO-A ', 'po-a', 'PO-B'], supplierName: 'ACME' })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.purchaseOrders).toEqual([
      { po: 'PO-A', reference: '', supplierName: 'ACME' },
      { po: 'PO-B', reference: '', supplierName: 'ACME' },
    ])
    expect(payload.processNumber).toBe('')
    expect(payload.supplierName).toBe('')
  })

  it('CONSOLIDADO com objetos -> preservados (trim)', async () => {
    await saveProcess(
      baseConsolidatedProcess({
        purchaseOrders: [{ po: ' PO-A ', reference: ' REF-1 ', supplierName: ' ACME ' }],
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.purchaseOrders).toEqual([{ po: 'PO-A', reference: 'REF-1', supplierName: 'ACME' }])
  })

  it('FCL mantem supplierName e purchaseOrders: []', async () => {
    await saveProcess(baseMaritimeProcess({ supplierName: 'Fornecedor Atlas' }))

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.purchaseOrders).toEqual([])
    expect(payload.supplierName).toBe('Fornecedor Atlas')
  })

  it('FCL grava purchaseOrders: [] e itens SEM a chave poNumber', async () => {
    await saveProcess(
      baseMaritimeProcess({
        purchaseOrders: ['PO-A'],
        items: [{ id: 'i1', commercialName: 'Item', quantity: 1, poNumber: 'PO-A' }],
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.purchaseOrders).toEqual([])
    expect(payload.items[0]).not.toHaveProperty('poNumber')
  })

  it('item do CONSOLIDADO com PO fora da lista grava poNumber ""', async () => {
    await saveProcess(
      baseConsolidatedProcess({
        purchaseOrders: ['PO-A', 'PO-B'],
        items: [{ id: 'i1', commercialName: 'Item', quantity: 1, poNumber: 'PO-Z' }],
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.items[0].poNumber).toBe('')
  })

  it('item do CONSOLIDADO com PO valida preserva poNumber', async () => {
    await saveProcess(
      baseConsolidatedProcess({
        purchaseOrders: ['PO-A', 'PO-B'],
        items: [{ id: 'i1', commercialName: 'Item', quantity: 1, poNumber: 'PO-B' }],
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.items[0].poNumber).toBe('PO-B')
  })

  it('janela FCL legada (containerNumber, sem containerId) ganha containerId do container correspondente', async () => {
    await saveProcess(
      baseMaritimeProcess({
        category: 'FCL',
        containers: [{ number: 'a' }, { number: 'b' }],
        collectionWindows: [{ id: 'W1', containerNumber: 2, scheduledAt: '2026-01-01T10:00:00' }],
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.collectionWindows[0].containerId).toBe('CNT-2')
  })

  it('janela LCL grava containerId ""', async () => {
    await saveProcess(
      baseMaritimeProcess({
        category: 'LCL',
        collectionWindows: [{ id: 'W1', containerNumber: 1, scheduledAt: '2026-01-01T10:00:00' }],
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.collectionWindows[0].containerId).toBe('')
  })

  it('leitura de CONSOLIDADO com processNumber cru vira purchaseOrders: [{ po: valor, ... }]', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        {
          id: 'PROC-CONS-LEGACY',
          data: () => ({
            id: 'PROC-CONS-LEGACY',
            name: 'Consolidado legado',
            category: 'CONSOLIDADO',
            processNumber: '9999',
          }),
        },
      ],
    })

    const items = await listProcesses()
    expect(items[0].purchaseOrders).toEqual([{ po: '9999', reference: '', supplierName: '' }])
  })

  it('item poNumber valido contra lista de POs em objetos', async () => {
    await saveProcess(
      baseConsolidatedProcess({
        purchaseOrders: [
          { po: 'PO-A', reference: '', supplierName: '' },
          { po: 'PO-B', reference: '', supplierName: '' },
        ],
        items: [{ id: 'i1', commercialName: 'Item', quantity: 1, poNumber: 'PO-B' }],
      })
    )

    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.items[0].poNumber).toBe('PO-B')
  })
})

// 2026-09-30: a busca rapida (Ctrl+K) tambem acha pelo numero de conteiner.
describe('searchProcesses - numero de conteiner', () => {
  it('acha pelo numero de um dos conteineres, com espaco e traco', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        {
          id: 'p-cnt',
          data: () => ({
            id: 'p-cnt',
            name: 'Processo Zeta',
            category: 'FCL',
            processNumber: 'FCL-9',
            containers: [{ id: 'CNT-1', number: 'MSKU4821930' }, { id: 'CNT-2', number: 'TGHU7710253' }],
          }),
        },
      ],
    })

    expect(await searchProcesses('TGHU 771025-3')).toHaveLength(1)
    expect(await searchProcesses('ZZZU9999999')).toHaveLength(0)
  })
})

// F17.2d-2 (AD-1): `searchProcesses` mascara `name` de categoria restrita
// (isRestrictedCategory) e referencia/fornecedor da PO do CONSOLIDADO.
describe('F17.2d-2 - searchProcesses mascarado (AD-1)', () => {
  it('sem canSeeName: user NAO acha FCL/LCL/AEREO pelo nome', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        {
          id: 'p-fcl',
          data: () => ({
            id: 'p-fcl',
            name: 'Importacao Secreta',
            category: 'FCL',
            processNumber: 'FCL-1',
          }),
        },
      ],
    })

    const results = await searchProcesses('Secreta')
    expect(results).toEqual([])
  })

  it('sem canSeeName: user acha FCL pela PO/codigo (processNumber)', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        {
          id: 'p-fcl',
          data: () => ({
            id: 'p-fcl',
            name: 'Importacao Secreta',
            category: 'FCL',
            processNumber: 'FCL-1',
          }),
        },
      ],
    })

    const results = await searchProcesses('FCL-1')
    expect(results).toHaveLength(1)
  })

  it('com canSeeName: admin/logistica acham FCL pelo nome', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        {
          id: 'p-fcl',
          data: () => ({
            id: 'p-fcl',
            name: 'Importacao Secreta',
            category: 'FCL',
            processNumber: 'FCL-1',
          }),
        },
      ],
    })

    const results = await searchProcesses('Secreta', { canSeeName: true })
    expect(results).toHaveLength(1)
  })

  it('CONSOLIDADO: sem canSeeName nao acha por referencia/fornecedor da PO, acha pelo numero', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        {
          id: 'p-cons',
          data: () => ({
            id: 'p-cons',
            name: 'Consolidado X',
            category: 'CONSOLIDADO',
            purchaseOrders: [{ po: 'PO-9', reference: 'REF-X', supplierName: 'ACME' }],
          }),
        },
      ],
    })

    expect(await searchProcesses('REF-X')).toEqual([])
    expect(await searchProcesses('ACME')).toEqual([])
    expect(await searchProcesses('PO-9')).toHaveLength(1)
  })

  // DUIMP sob aguas: a busca global nao tem status nem campos de DUIMP no
  // haystack - guarda contra vazamento para o usuario sem permissao.
  it('DUIMP sob aguas: busca por numero da DUIMP / status de DUIMP nao acha o processo', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        {
          id: 'p-fcl',
          data: () => ({
            id: 'p-fcl',
            name: 'Importacao Secreta',
            category: 'FCL',
            processNumber: 'FCL-1',
            shippedAt: '2026-09-01',
            duimpNumber: 'DU-123',
            duimpRegisteredAt: '2026-09-18T09:00',
            duimpStatus: 'Aguardando parametrização da DUIMP',
            processStatus: 'Aguardando parametrização da DUIMP',
          }),
        },
      ],
    })

    expect(await searchProcesses('DU-123', { canSeeName: false })).toEqual([])
    expect(await searchProcesses('parametriza')).toEqual([])
  })

  it('CONSOLIDADO: com canSeeName acha por referencia/fornecedor da PO', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        {
          id: 'p-cons',
          data: () => ({
            id: 'p-cons',
            name: 'Consolidado X',
            category: 'CONSOLIDADO',
            purchaseOrders: [{ po: 'PO-9', reference: 'REF-X', supplierName: 'ACME' }],
          }),
        },
      ],
    })

    expect(await searchProcesses('REF-X', { canSeeName: true })).toHaveLength(1)
    expect(await searchProcesses('ACME', { canSeeName: true })).toHaveLength(1)
  })

  // tecnico/faturamento: veem o nome do processo, mas NAO a referencia/fornecedor das POs.
  it('canSeeName sem canSeePoDetails (tecnico/faturamento): acha FCL pelo nome e NAO acha CONSOLIDADO por referencia/fornecedor da PO', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        {
          id: 'p-fcl',
          data: () => ({
            id: 'p-fcl',
            name: 'Importacao Secreta',
            category: 'FCL',
            processNumber: 'FCL-1',
          }),
        },
        {
          id: 'p-cons',
          data: () => ({
            id: 'p-cons',
            name: 'Consolidado X',
            category: 'CONSOLIDADO',
            purchaseOrders: [{ po: 'PO-9', reference: 'REF-X', supplierName: 'ACME' }],
          }),
        },
      ],
    })

    const options = { canSeeName: true, canSeePoDetails: false }
    expect(await searchProcesses('Secreta', options)).toHaveLength(1)
    expect(await searchProcesses('REF-X', options)).toEqual([])
    expect(await searchProcesses('ACME', options)).toEqual([])
    expect(await searchProcesses('PO-9', options)).toHaveLength(1)
  })
})

// F17.3a (D-14): chegada com data, CE/terminal/free time, presenca de carga.
// LCL com DTA: porto de atracacao (so LCL) diferente do destino mantem o fluxo
// de DTA depois da atracacao. Portos ficticios.
describe('LCL com DTA - berthPort e fluxo de DTA', () => {
  const lclDta = (overrides = {}) =>
    baseMaritimeProcess({
      category: 'LCL',
      destination: 'Navegantes',
      berthPort: 'Porto Alfa',
      berthed: false,
      berthedAt: '2026-01-10T10:00',
      ...overrides,
    })

  it('LCL grava berthPort com trim', async () => {
    await saveProcess(lclDta({ berthPort: '  Porto Alfa  ' }))
    expect(mockSetDoc.mock.calls[0][1].berthPort).toBe('Porto Alfa')
  })

  it.each(['FCL', 'CONSOLIDADO', 'AEREO'])('%s zera berthPort', async (category) => {
    await saveProcess(lclDta({ category, arrived: true }))
    expect(mockSetDoc.mock.calls[0][1].berthPort).toBe('')
  })

  it('processo sem berthPort grava string vazia', async () => {
    await saveProcess(baseMaritimeProcess({ category: 'LCL' }))
    expect(mockSetDoc.mock.calls[0][1].berthPort).toBe('')
  })

  it('LCL com gatilho + atracacao mantem dtaStatus canonicalizado', async () => {
    const saved = await saveProcess(
      lclDta({ dtaStatus: 'Concedida, aguardando programacao de carregamento' })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.dtaStatus).toBe('Concedida, aguardando programação de carregamento')
    expect(saved.dtaStatus).toBe('Concedida, aguardando programação de carregamento')
  })

  it('LCL com gatilho mantem as datas da DTA so com "Carregamento Programado"', async () => {
    await saveProcess(
      lclDta({
        dtaStatus: 'Carregamento Programado',
        dtaLoadingScheduledAt: '2026-01-12T08:00',
        dtaArrivalAtItajai: '2026-01-14T08:00',
      })
    )
    const scheduled = mockSetDoc.mock.calls[0][1]
    expect(scheduled.dtaStatus).toBe('Carregamento Programado')
    expect(scheduled.dtaLoadingScheduledAt).toBe('2026-01-12T08:00')
    expect(scheduled.dtaArrivalAtItajai).toBe('2026-01-14T08:00')

    await saveProcess(
      lclDta({
        dtaStatus: 'Chegada confirmada',
        dtaLoadingScheduledAt: '2026-01-12T08:00',
        dtaArrivalAtItajai: '2026-01-14T08:00',
      })
    )
    const confirmed = mockSetDoc.mock.calls[1][1]
    expect(confirmed.dtaStatus).toBe('Chegada confirmada')
    expect(confirmed.dtaLoadingScheduledAt).toBe('')
    expect(confirmed.dtaArrivalAtItajai).toBe('')
  })

  it('LCL sem gatilho (porto vazio ou igual ao destino) zera a DTA', async () => {
    const dta = {
      dtaStatus: 'Carregamento Programado',
      dtaLoadingScheduledAt: '2026-01-12T08:00',
      dtaArrivalAtItajai: '2026-01-14T08:00',
    }
    await saveProcess(lclDta({ ...dta, berthPort: '' }))
    await saveProcess(lclDta({ ...dta, berthPort: 'NAVEGANTES' }))

    for (const [, payload] of mockSetDoc.mock.calls) {
      expect(payload.dtaStatus).toBe('')
      expect(payload.dtaLoadingScheduledAt).toBe('')
      expect(payload.dtaArrivalAtItajai).toBe('')
    }
  })

  it('LCL com gatilho mas sem atracacao zera a DTA', async () => {
    await saveProcess(
      lclDta({
        berthedAt: '',
        berthed: false,
        dtaStatus: 'Carregamento Programado',
        dtaLoadingScheduledAt: '2026-01-12T08:00',
        dtaArrivalAtItajai: '2026-01-14T08:00',
      })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.dtaStatus).toBe('')
    expect(payload.dtaLoadingScheduledAt).toBe('')
    expect(payload.dtaArrivalAtItajai).toBe('')
  })

  it('FCL com berthPort e DTA continua zerando a DTA (regressao)', async () => {
    await saveProcess(
      lclDta({ category: 'FCL', dtaStatus: 'Chegada confirmada' })
    )
    expect(mockSetDoc.mock.calls[0][1].dtaStatus).toBe('')
  })

  it('o fluxo de DTA nao trava a presenca de carga do LCL', async () => {
    await saveProcess(
      lclDta({
        dtaStatus: 'Aguardando registro',
        cargoPresenceInformed: true,
        cargoPresenceInformedAt: '2026-01-11T08:00',
      })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.cargoPresenceInformed).toBe(true)
    expect(payload.cargoPresenceInformedAt).toBe('2026-01-11T08:00')
  })

  it('listProcesses normaliza docs legados sem berthPort para vazio', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [{ id: 'legado', data: () => ({ id: 'legado', name: 'x', category: 'LCL' }) }],
    })
    const [item] = await listProcesses()
    expect(item.berthPort).toBe('')
  })
})

describe('F17.3a - chegada com data / CE / free time / presenca', () => {
  it('(a) FCL salva berthedAt -> payload/retorno com berthed: true', async () => {
    const saved = await saveProcess(
      baseMaritimeProcess({ berthed: false, berthedAt: '2026-01-10T10:00' })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.berthed).toBe(true)
    expect(payload.berthedAt).toBe('2026-01-10T10:00')
    expect(saved.berthed).toBe(true)
  })

  // DUIMP sob aguas (D-2): a cascata sem atracacao zera presenca/coleta, mas
  // a DUIMP registrada/parametrizada sobrevive (so' o desembaraco depende de
  // presenca).
  it('(b) limpar berthedAt de doc sem bool legado -> berthed: false; zera presenca/coleta e preserva a DUIMP', async () => {
    await saveProcess(
      baseMaritimeProcess({
        berthed: false,
        berthedAt: '',
        cargoPresenceInformed: true,
        cargoPresenceInformedAt: '2026-01-11T08:00',
        shippedAt: '2026-01-02',
        duimpStatus: 'Parametrizada',
        parameterizationChannel: 'Verde',
        collectionStatus: 'Coleta Agendada',
      })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.berthed).toBe(false)
    expect(payload.cargoPresenceInformedAt).toBe('')
    expect(payload.cargoPresenceInformed).toBe(false)
    expect(payload.duimpStatus).toBe('Parametrizada')
    expect(payload.parameterizationChannel).toBe('Verde')
    expect(payload.collectionStatus).toBe('')
    expect(payload.collectionWindows).toEqual([])
  })

  it('(c) legado berthed: true sem berthedAt -> continua true', async () => {
    const saved = await saveProcess(baseMaritimeProcess({ berthed: true, berthedAt: undefined }))
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.berthed).toBe(true)
    expect(payload.berthedAt).toBe('')
    expect(saved.berthed).toBe(true)
  })

  it('(d) LCL grava freeTimeDays: null; AEREO grava ceMercante: ""', async () => {
    await saveProcess(
      baseMaritimeProcess({ category: 'LCL', processNumber: '', houseBl: 'HBL-1', freeTimeDays: '5' })
    )
    const lclPayload = mockSetDoc.mock.calls[0][1]
    expect(lclPayload.freeTimeDays).toBeNull()

    await saveProcess(baseAirProcess({ ceMercante: 'CE-1' }))
    const airPayload = mockSetDoc.mock.calls[1][1]
    expect(airPayload.ceMercante).toBe('')
  })

  it("(e) freeTimeDays: '0' -> 0 (valor valido, distinto de nao informado)", async () => {
    await saveProcess(baseMaritimeProcess({ freeTimeDays: '0' }))
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.freeTimeDays).toBe(0)
  })

  it('(f) migratedApproxFields: filtra por APPROX_DATE_FIELDS e exige data preenchida', async () => {
    await saveProcess(
      baseMaritimeProcess({
        berthedAt: '2026-01-10T10:00',
        migratedApproxFields: ['berthedAt', 'x'],
      })
    )
    const withDatePayload = mockSetDoc.mock.calls[0][1]
    expect(withDatePayload.migratedApproxFields).toEqual(['berthedAt'])

    await saveProcess(
      baseMaritimeProcess({ berthed: false, berthedAt: '', migratedApproxFields: ['berthedAt'] })
    )
    const withoutDatePayload = mockSetDoc.mock.calls[1][1]
    expect(withoutDatePayload.migratedApproxFields).toEqual([])
  })

  it('(g) regressao DTA sem acento: AEREO arrivedAt + "Transito concluido" + presenca -> dtaStatus acentuado e presenca preservada', async () => {
    await saveProcess(
      baseAirProcess({
        arrived: true,
        arrivedAt: '2026-01-10T10:00',
        dtaStatus: 'Transito concluido',
        cargoPresenceInformed: true,
        cargoPresenceInformedAt: '2026-01-11T08:00',
      })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.dtaStatus).toBe('Trânsito concluído')
    expect(payload.cargoPresenceInformed).toBe(true)
    expect(payload.cargoPresenceInformedAt).toBe('2026-01-11T08:00')
  })
})

// F17.3b (D-13): DUIMP completa (numero + datas), canal, conferencia,
// exigencia e desembaraco (payload FIXO das 6 chaves novas).
describe('F17.3b - DUIMP completa (payload)', () => {
  it('(a) FCL com presenca + duimpRegisteredAt -> duimpStatus/processStatus "Aguardando parametrização da DUIMP"', async () => {
    await saveProcess(
      baseMaritimeProcess({
        duimpStatus: '',
        parameterizationChannel: '',
        duimpRegisteredAt: '2026-01-10T10:00',
      })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.duimpStatus).toBe('Aguardando parametrização da DUIMP')
    expect(payload.processStatus).toBe('Aguardando parametrização da DUIMP')
  })

  it('(b) + parameterizedAt + Amarelo -> duimpStatus Parametrizada, processStatus "Aguardando desembaraço"', async () => {
    await saveProcess(
      baseMaritimeProcess({
        duimpStatus: '',
        parameterizationChannel: 'Amarelo',
        duimpRegisteredAt: '2026-01-10T10:00',
        parameterizedAt: '2026-01-11T10:00',
      })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.duimpStatus).toBe('Parametrizada')
    expect(payload.processStatus).toBe('Aguardando desembaraço')
  })

  it('(c) legado Parametrizada + Verde sem datas -> continua Parametrizada, 6 chaves novas gravadas vazias/false', async () => {
    await saveProcess(baseMaritimeProcess())
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.duimpStatus).toBe('Parametrizada')
    expect(payload.duimpNumber).toBe('')
    expect(payload.duimpRegisteredAt).toBe('')
    expect(payload.parameterizedAt).toBe('')
    expect(payload.customsInspectionScheduledAt).toBe('')
    expect(payload.customsRequirement).toBe(false)
    expect(payload.customsRequirementNotes).toBe('')
  })

  it('(d) Verde com customsRequirement true + notas -> payload false/vazio (Verde nao pede exigencia)', async () => {
    await saveProcess(
      baseMaritimeProcess({
        parameterizedAt: '2026-01-11T10:00',
        customsRequirement: true,
        customsRequirementNotes: 'nota indevida',
      })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.customsRequirement).toBe(false)
    expect(payload.customsRequirementNotes).toBe('')
  })

  it('(e) Cinza com notas -> preservadas (trim)', async () => {
    await saveProcess(
      baseMaritimeProcess({
        parameterizationChannel: 'Cinza',
        parameterizedAt: '2026-01-11T10:00',
        customsRequirementNotes: '  procedimento especial  ',
      })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.customsRequirementNotes).toBe('procedimento especial')
  })

  it('(f) sem presenca -> mantem n./datas da DUIMP e zera so o desembaraco', async () => {
    await saveProcess(
      baseMaritimeProcess({
        berthed: false,
        cargoPresenceInformed: false,
        shippedAt: '2026-01-02',
        duimpStatus: 'Parametrizada',
        parameterizationChannel: 'Verde',
        duimpNumber: 'DU-1',
        duimpRegisteredAt: '2026-01-10T09:00',
        parameterizedAt: '2026-01-11T10:00',
        clearanceCompletedAt: '2026-01-12T10:00',
      })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.duimpNumber).toBe('DU-1')
    expect(payload.duimpRegisteredAt).toBe('2026-01-10T09:00')
    expect(payload.parameterizedAt).toBe('2026-01-11T10:00')
    expect(payload.clearanceCompletedAt).toBe('')
    expect(payload.customsInspectionScheduledAt).toBe('')
    expect(payload.customsRequirement).toBe(false)
    expect(payload.customsRequirementNotes).toBe('')
  })

  it('FCL sem atracacao + duimpRegisteredAt -> processStatus "Aguardando parametrização da DUIMP" e coleta vazia', async () => {
    const saved = await saveProcess(
      baseMaritimeProcess({
        berthed: false,
        cargoPresenceInformed: false,
        shippedAt: '2026-01-02',
        duimpStatus: '',
        parameterizationChannel: '',
        duimpRegisteredAt: '2026-01-02T09:00',
        collectionStatus: 'Coleta Agendada',
      })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.processStatus).toBe('Aguardando parametrização da DUIMP')
    expect(saved.processStatus).toBe('Aguardando parametrização da DUIMP')
    expect(payload.collectionStatus).toBe('')
    expect(payload.collectionWindows).toEqual([])
  })

  // DUIMP so' com embarque confirmado: sem `shippedAt` (e sem status legado
  // pos-embarque) a DUIMP inteira e' zerada e o status segue "Aguardando Embarque".
  it.each([
    ['FCL', baseMaritimeProcess],
    ['AEREO', baseAirProcess],
  ])('%s sem embarque + DUIMP registrada -> DUIMP zerada e processStatus "Aguardando Embarque"', async (_label, factory) => {
    const saved = await saveProcess(
      factory({
        berthed: false,
        arrived: false,
        cargoPresenceInformed: false,
        processStatus: 'Aguardando Embarque',
        shippedAt: '',
        duimpStatus: '',
        parameterizationChannel: '',
        duimpNumber: 'DU-1',
        duimpRegisteredAt: '2026-01-02T09:00',
        parameterizedAt: '2026-01-03T09:00',
      })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.duimpNumber).toBe('')
    expect(payload.duimpRegisteredAt).toBe('')
    expect(payload.parameterizedAt).toBe('')
    expect(payload.duimpStatus).toBe('')
    expect(payload.processStatus).toBe('Aguardando Embarque')
    expect(saved.processStatus).toBe('Aguardando Embarque')
  })

  // Legado sem `shippedAt` precisa marcar "Embarque confirmado" antes de
  // registrar a DUIMP: o save zera a DUIMP e o status gravado nao regride.
  it('legado "Embarcou" SEM shippedAt + DUIMP -> DUIMP zerada e processStatus continua "Embarcou"', async () => {
    const saved = await saveProcess(
      baseMaritimeProcess({
        berthed: false,
        cargoPresenceInformed: false,
        processStatus: 'Embarcou',
        shippedAt: '',
        eta: '2099-01-15',
        duimpStatus: '',
        parameterizationChannel: '',
        duimpNumber: 'DU-1',
        duimpRegisteredAt: '2026-01-02T09:00',
      })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.duimpNumber).toBe('')
    expect(payload.duimpRegisteredAt).toBe('')
    expect(payload.duimpStatus).toBe('')
    expect(payload.processStatus).toBe('Embarcou')
    expect(saved.processStatus).toBe('Embarcou')
  })

  // Embarque marcado -> DUIMP registrada -> embarque desmarcado
  // (`applyShipmentConfirmation` devolve o status do draft a "Aguardando
  // Embarque"; o save deriva dele e a sanitizacao zera a DUIMP).
  it('embarque desmarcado com DUIMP gravada -> DUIMP zerada e processStatus volta a "Aguardando Embarque"', async () => {
    const withDuimp = baseMaritimeProcess({
      berthed: false,
      cargoPresenceInformed: false,
      processStatus: 'Aguardando parametrização da DUIMP',
      etd: '2026-01-01',
      shippedAt: '2026-01-01',
      duimpStatus: 'Aguardando parametrização da DUIMP',
      parameterizationChannel: '',
      duimpNumber: 'DU-1',
      duimpRegisteredAt: '2026-01-02T09:00',
    })
    const saved = await saveProcess(applyShipmentConfirmation(withDuimp, false))
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.duimpNumber).toBe('')
    expect(payload.duimpRegisteredAt).toBe('')
    expect(payload.duimpStatus).toBe('')
    expect(payload.shippedAt).toBe('')
    expect(payload.processStatus).toBe('Aguardando Embarque')
    expect(saved.processStatus).toBe('Aguardando Embarque')
  })

  // R2: o gate usa o `shippedAt` NORMALIZADO que sera gravado.
  it('shippedAt invalido nao libera a DUIMP (zerada, status "Aguardando Embarque")', async () => {
    const saved = await saveProcess(
      baseMaritimeProcess({
        berthed: false,
        cargoPresenceInformed: false,
        processStatus: 'Aguardando Embarque',
        shippedAt: 'data-invalida',
        duimpStatus: '',
        parameterizationChannel: '',
        duimpNumber: 'DU-1',
        duimpRegisteredAt: '2026-01-02T09:00',
      })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.shippedAt).toBe('')
    expect(payload.duimpNumber).toBe('')
    expect(payload.duimpRegisteredAt).toBe('')
    expect(saved.processStatus).toBe('Aguardando Embarque')
  })

  // Legado pre-F17.2a (sem shippedAt) gravado em status de DUIMP, atracacao
  // desfeita: o status e' o MESMO do HEAD (legado segue contando como embarcado).
  it.each([
    ['Aguardando registro da DUIMP', '2099-01-15', 'Embarcou'],
    ['Aguardando parametrização da DUIMP', '2099-01-15', 'Embarcou'],
    ['Aguardando desembaraço', '2099-01-15', 'Embarcou'],
    ['Aguardando desembaraço', '2026-01-05', 'Aguardando atracação'],
  ])('legado sem shippedAt, status gravado "%s", atracacao desfeita (ETA %s) -> "%s"', async (stored, eta, expected) => {
    const saved = await saveProcess(
      baseMaritimeProcess({
        berthed: false,
        berthedAt: '',
        cargoPresenceInformed: false,
        processStatus: stored,
        shippedAt: '',
        eta,
        duimpStatus: '',
        parameterizationChannel: '',
      })
    )
    expect(mockSetDoc.mock.calls[0][1].processStatus).toBe(expected)
    expect(saved.processStatus).toBe(expected)
  })

  it('sem shippedAt e status de DUIMP gravado (sem passar pelo helper): DUIMP zerada e o status segue a derivacao do HEAD', async () => {
    const saved = await saveProcess(
      baseMaritimeProcess({
        berthed: false,
        cargoPresenceInformed: false,
        processStatus: 'Aguardando parametrização da DUIMP',
        shippedAt: '',
        duimpStatus: 'Aguardando parametrização da DUIMP',
        parameterizationChannel: '',
        duimpNumber: 'DU-1',
        duimpRegisteredAt: '2026-01-02T09:00',
      })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.duimpNumber).toBe('')
    expect(payload.duimpRegisteredAt).toBe('')
    expect(payload.duimpStatus).toBe('')
    // legado pre-F17.2a: o status gravado ainda conta como embarcado (ETA da
    // fixture ja passou -> "Aguardando atracação").
    expect(payload.processStatus).toBe('Aguardando atracação')
    expect(saved.processStatus).toBe('Aguardando atracação')
  })

  it('com atracacao + presenca + Verde + collectionStatus -> coleta preservada (isCollectionReleased recebe a presenca)', async () => {
    await saveProcess(
      baseMaritimeProcess({
        berthed: true,
        cargoPresenceInformed: true,
        duimpStatus: 'Parametrizada',
        parameterizationChannel: 'Verde',
        collectionStatus: 'Aguardando agendamento de coleta',
      })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.collectionStatus).toBe('Aguardando agendamento de coleta')
    expect(payload.processStatus).toBe('Aguardando agendamento de coleta')
  })

  it('(g) payload SEMPRE contem as 6 chaves novas', async () => {
    await saveProcess(baseAirProcess())
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload).toHaveProperty('duimpNumber')
    expect(payload).toHaveProperty('duimpRegisteredAt')
    expect(payload).toHaveProperty('parameterizedAt')
    expect(payload).toHaveProperty('customsInspectionScheduledAt')
    expect(payload).toHaveProperty('customsRequirement')
    expect(payload).toHaveProperty('customsRequirementNotes')
  })
})

// F17.2d-1 (D-7/D-8/D-3..D-6): Q2 cubagem FCL/CONSOLIDADO, Q3 ETD do
// transbordo, Q4 carga perigosa por item.
describe('F17.2d-1 - cubagem FCL/CONSOLIDADO, ETD do transbordo, carga perigosa por item', () => {
  it('FCL grava volumeM3; AEREO zera', async () => {
    await saveProcess(baseMaritimeProcess({ category: 'FCL', volumeM3: '12,5' }))
    let payload = mockSetDoc.mock.calls[0][1]
    expect(payload.volumeM3).toBe(12.5)

    await saveProcess(baseAirProcess({ volumeM3: '12,5' }))
    payload = mockSetDoc.mock.calls[1][1]
    expect(payload.volumeM3).toBe(0)
  })

  it('CONSOLIDADO grava volumeM3', async () => {
    await saveProcess(baseConsolidatedProcess({ volumeM3: '4' }))
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.volumeM3).toBe(4)
  })

  it('transshipmentEtd gravado so com transbordo', async () => {
    await saveProcess(
      baseMaritimeProcess({ transshipment: true, transshipmentEtd: '2026-09-20' })
    )
    let payload = mockSetDoc.mock.calls[0][1]
    expect(payload.transshipmentEtd).toBe('2026-09-20')

    await saveProcess(
      baseMaritimeProcess({ transshipment: false, transshipmentEtd: '2026-09-20' })
    )
    payload = mockSetDoc.mock.calls[1][1]
    expect(payload.transshipmentEtd).toBe('')
  })

  it('item perigoso -> chaves esparsas + processo dangerousGoods: true e trio de processo zerado', async () => {
    await saveProcess(
      baseMaritimeProcess({
        dangerousGoods: false,
        unNumber: '',
        imoClass: '',
        items: [
          { id: 'i1', commercialName: 'Resina', quantity: 10, dangerousGoods: true, unNumber: 'UN 1203', imoClass: '3' },
        ],
      })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.items[0]).toMatchObject({ dangerousGoods: true, unNumber: '1203', imoClass: '3' })
    expect(payload.dangerousGoods).toBe(true)
    expect(payload.unNumber).toBe('')
    expect(payload.imoClass).toBe('')
  })

  it('item nao-perigoso NAO ganha chaves de IMO', async () => {
    await saveProcess(
      baseMaritimeProcess({
        items: [{ id: 'i1', commercialName: 'Resina', quantity: 10 }],
      })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.items[0]).not.toHaveProperty('dangerousGoods')
    expect(payload.items[0]).not.toHaveProperty('unNumber')
    expect(payload.items[0]).not.toHaveProperty('imoClass')
  })

  it('legado (flag de processo true, nenhum item perigoso) preserva o trio de processo', async () => {
    await saveProcess(
      baseMaritimeProcess({
        dangerousGoods: true,
        unNumber: 'UN 1203',
        imoClass: '3',
        items: [{ id: 'i1', commercialName: 'Resina', quantity: 10 }],
      })
    )
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload.dangerousGoods).toBe(true)
    expect(payload.unNumber).toBe('1203')
    expect(payload.imoClass).toBe('3')
    expect(payload.items[0]).not.toHaveProperty('dangerousGoods')
  })

  it('payload tem transshipmentEtd definido', async () => {
    await saveProcess(baseMaritimeProcess())
    const payload = mockSetDoc.mock.calls[0][1]
    expect(payload).toHaveProperty('transshipmentEtd')
    expect(payload.transshipmentEtd).not.toBeUndefined()
  })
})

// Recebido ha 7+ dias NAO some mais: entra como arquivado automatico (so leitura).
describe('listProcesses - arquivo automatico dos recebidos ha 7+ dias', () => {
  const dayMs = 24 * 60 * 60 * 1000
  const doc = (id, data) => ({ id, data: () => ({ id, name: id, category: 'FCL', ...data }) })

  it('recebido ha mais de 7 dias volta arquivado + autoArchived; recente e sem recebimento seguem ativos', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        doc('velho', { cargoReceivedAt: new Date(Date.now() - 8 * dayMs).toISOString() }),
        doc('recente', { cargoReceivedAt: new Date(Date.now() - 2 * dayMs).toISOString() }),
        doc('aberto', {}),
      ],
    })

    const byId = Object.fromEntries((await listProcesses()).map((item) => [item.id, item]))

    expect(Object.keys(byId).sort()).toEqual(['aberto', 'recente', 'velho'])
    expect(byId.velho.archived).toBe(true)
    expect(byId.velho.autoArchived).toBe(true)
    expect(byId.recente.archived).toBe(false)
    expect(byId.recente.autoArchived).toBe(false)
    expect(byId.aberto.archived).toBe(false)
    expect(byId.aberto.autoArchived).toBe(false)
  })

  it('"Carga recebida" sem cargoReceivedAt usa updatedAt; arquivado manual recente nao e autoArchived', async () => {
    const old = { toDate: () => new Date(Date.now() - 10 * dayMs) }
    mockGetDocs.mockResolvedValue({
      docs: [
        doc('legado', { processStatus: 'Carga recebida', updatedAt: old }),
        doc('manual', { archived: true }),
      ],
    })

    const byId = Object.fromEntries((await listProcesses()).map((item) => [item.id, item]))

    expect(byId.legado.autoArchived).toBe(true)
    expect(byId.manual.archived).toBe(true)
    expect(byId.manual.autoArchived).toBe(false)
  })

  it('searchProcesses nao devolve arquivados automaticos', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        doc('Zeta velho', { name: 'Zeta velho', cargoReceivedAt: new Date(Date.now() - 9 * dayMs).toISOString() }),
        doc('Zeta novo', { name: 'Zeta novo' }),
      ],
    })

    const found = await searchProcesses('zeta', { canSeeName: true })

    expect(found.map((item) => item.id)).toEqual(['Zeta novo'])
  })

  it('nunca grava nem apaga ao listar', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [doc('velho', { cargoReceivedAt: new Date(Date.now() - 30 * dayMs).toISOString() })],
    })

    await listProcesses()

    expect(mockSetDoc).not.toHaveBeenCalled()
    expect(mockUpdateDoc).not.toHaveBeenCalled()
  })
})
