// Aviso "Atualizações" (fatia 5): leitura dos avisos pendentes. Mock OBRIGATÓRIO de Firebase: sem ele um teste
// que escapasse falaria com o projeto real. Só dados sintéticos (repo público).

import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockCollection, mockGetDocs, mockQuery, mockWhere, state } = vi.hoisted(() => ({
  mockCollection: vi.fn((...args) => ({ kind: 'collection', args })),
  mockGetDocs: vi.fn(),
  mockQuery: vi.fn((...args) => ({ kind: 'query', args })),
  mockWhere: vi.fn((...args) => ({ kind: 'where', args })),
  state: { configured: true },
}))

vi.mock('../../src/lib/firebase', () => ({
  get isFirebaseConfigured() {
    return state.configured
  },
  firestore: {},
}))

vi.mock('firebase/firestore/lite', () => ({
  collection: (...args) => mockCollection(...args),
  getDocs: (...args) => mockGetDocs(...args),
  query: (...args) => mockQuery(...args),
  where: (...args) => mockWhere(...args),
}))

import {
  SHOW_SHADOW_GROUPS,
  getVisibleIntegrationUpdate,
  loadPendingIntegrationUpdates,
  normalizeIntegrationUpdate,
} from '../../src/services/integrationUpdatesRepository'

function row(overrides = {}) {
  return {
    field: 'eta',
    label: 'ETA',
    before: '2027-01-09',
    after: '2027-01-07',
    deltaDays: -2,
    cardKey: 'eta',
    status: 'aplicado',
    note: '',
    ...overrides,
  }
}

function group(overrides = {}) {
  return { source: 'dbcorp-hub', at: '2026-12-09 14:18', mode: 'aplicar', rows: [row()], ...overrides }
}

function doc(id, data) {
  return { id, data: () => data }
}

beforeEach(() => {
  mockGetDocs.mockReset()
  mockCollection.mockClear()
  mockQuery.mockClear()
  mockWhere.mockClear()
  state.configured = true
})

describe('SHOW_SHADOW_GROUPS', () => {
  it('vem desligado: o front não anuncia o que o servidor só simulou', () => {
    expect(SHOW_SHADOW_GROUPS).toBe(false)
  })
})

describe('normalizeIntegrationUpdate (defensivo)', () => {
  it('doc que não é objeto ou id vazio vira null', () => {
    expect(normalizeIntegrationUpdate('p-1', null)).toBeNull()
    expect(normalizeIntegrationUpdate('p-1', 'texto')).toBeNull()
    expect(normalizeIntegrationUpdate('p-1', [])).toBeNull()
    expect(normalizeIntegrationUpdate('', { groups: [] })).toBeNull()
    expect(normalizeIntegrationUpdate(undefined, { groups: [] })).toBeNull()
  })

  it('campos ausentes ou de tipo errado não quebram', () => {
    expect(normalizeIntegrationUpdate('p-1', {})).toEqual({ processId: 'p-1', lastAt: '', pending: true, groups: [] })
    expect(normalizeIntegrationUpdate('p-1', { groups: 'x', lastAt: {}, pending: 'sim' })).toEqual({
      processId: 'p-1',
      lastAt: '',
      pending: true,
      groups: [],
    })
  })

  it('descarta grupos e linhas que não são objetos e normaliza os valores', () => {
    const normalized = normalizeIntegrationUpdate('p-1', {
      lastAt: '2026-12-09 14:18',
      groups: [
        null,
        'x',
        {
          source: 'dbcorp-hub',
          at: '2026-12-09 14:18',
          mode: 'aplicar',
          rows: [
            null,
            7,
            { field: 'eta', label: 'ETA', before: 5, after: { a: 1 }, deltaDays: 1.5, cardKey: true, status: 'aplicado' },
            { field: 'etd', before: '2026-12-01', after: '2026-12-03', deltaDays: 2 },
          ],
        },
        { source: ['x'], rows: 'nada' },
      ],
    })
    expect(normalized.groups).toHaveLength(2)
    const [first, second] = normalized.groups
    expect(first.rows).toHaveLength(2)
    expect(first.rows[0]).toMatchObject({ before: '5', after: '', deltaDays: null, cardKey: '', status: 'aplicado' })
    // sem label, usa o nome do campo
    expect(first.rows[1]).toMatchObject({ field: 'etd', label: 'etd', deltaDays: 2, status: '' })
    expect(second).toEqual({ source: '', at: '', mode: '', rows: [] })
  })

  it('repara texto com mojibake', () => {
    const normalized = normalizeIntegrationUpdate('p-1', {
      groups: [group({ rows: [row({ label: 'NÂº da DUIMP', field: 'duimpNumber' })] })],
    })
    expect(normalized.groups[0].rows[0].label).toBe('Nº da DUIMP')
  })

  it('pending false é preservado', () => {
    expect(normalizeIntegrationUpdate('p-1', { pending: false, groups: [] }).pending).toBe(false)
  })
})

describe('getVisibleIntegrationUpdate (visibilidade com modo sombra)', () => {
  it('grupo aplicado com linhas aplicado/editado_a_mao é visível; conta linhas e fontes', () => {
    const normalized = normalizeIntegrationUpdate('p-1', {
      lastAt: '2026-12-09 14:18',
      groups: [
        group({ rows: [row(), row({ field: 'etd', label: 'ETD', status: 'aplicado' })] }),
        group({ source: 'agente-exemplo', rows: [row({ field: 'voyage', label: 'Viagem', status: 'editado_a_mao' })] }),
      ],
    })
    const entry = getVisibleIntegrationUpdate(normalized)
    expect(entry.processId).toBe('p-1')
    expect(entry.lastAt).toBe('2026-12-09 14:18')
    expect(entry.rowCount).toBe(3)
    expect(entry.sourceIds).toEqual(['dbcorp-hub', 'agente-exemplo'])
    expect(entry.allApplied).toBe(false)
  })

  it('allApplied só quando toda linha visível é "aplicado"', () => {
    const entry = getVisibleIntegrationUpdate(normalizeIntegrationUpdate('p-1', { groups: [group()] }))
    expect(entry.allApplied).toBe(true)
    expect(entry.sourceIds).toEqual(['dbcorp-hub'])
  })

  it('grupo de sombra fica oculto por padrão (mesmo com linhas "aplicado" mal-formadas)', () => {
    const shadowOnly = normalizeIntegrationUpdate('p-1', {
      groups: [group({ mode: 'sombra', rows: [row({ status: 'sombra' }), row({ status: 'aplicado' })] })],
    })
    expect(getVisibleIntegrationUpdate(shadowOnly)).toBeNull()
  })

  it('linha de sombra dentro de grupo aplicado também fica oculta', () => {
    const mixed = normalizeIntegrationUpdate('p-1', {
      groups: [group({ rows: [row({ status: 'sombra' }), row({ field: 'etd', label: 'ETD' })] })],
    })
    const entry = getVisibleIntegrationUpdate(mixed)
    expect(entry.rowCount).toBe(1)
    expect(entry.groups[0].rows[0].field).toBe('etd')
  })

  it('sem nenhuma linha visível não há aviso', () => {
    expect(getVisibleIntegrationUpdate(normalizeIntegrationUpdate('p-1', { groups: [] }))).toBeNull()
    expect(
      getVisibleIntegrationUpdate(normalizeIntegrationUpdate('p-1', { groups: [group({ rows: [row({ status: 'outro' })] })] }))
    ).toBeNull()
    expect(getVisibleIntegrationUpdate(null)).toBeNull()
    expect(getVisibleIntegrationUpdate({ ...normalizeIntegrationUpdate('p-1', { groups: [group()] }), pending: false })).toBeNull()
  })

  it('com includeShadow (SHOW_SHADOW_GROUPS ligado) mostra os de sombra', () => {
    const normalized = normalizeIntegrationUpdate('p-1', {
      groups: [
        group({ mode: 'sombra', rows: [row({ status: 'sombra' })] }),
        group({ mode: 'sombra', source: 'agente-exemplo', rows: [row({ status: 'editado_a_mao' })] }),
      ],
    })
    expect(getVisibleIntegrationUpdate(normalized)).toBeNull()
    const entry = getVisibleIntegrationUpdate(normalized, { includeShadow: true })
    expect(entry.rowCount).toBe(2)
    expect(entry.sourceIds).toEqual(['dbcorp-hub', 'agente-exemplo'])
    expect(entry.allApplied).toBe(false)
  })

  it('grupo com modo desconhecido nunca é visível', () => {
    const normalized = normalizeIntegrationUpdate('p-1', { groups: [group({ mode: 'qualquer' })] })
    expect(getVisibleIntegrationUpdate(normalized, { includeShadow: true })).toBeNull()
  })
})

describe('loadPendingIntegrationUpdates', () => {
  it('Firebase não configurado: Map vazio, sem consulta e sem seed local', async () => {
    state.configured = false
    const result = await loadPendingIntegrationUpdates()
    expect(result).toBeInstanceOf(Map)
    expect(result.size).toBe(0)
    expect(mockGetDocs).not.toHaveBeenCalled()
    expect(mockCollection).not.toHaveBeenCalled()
  })

  it('consulta só pending == true na coleção integrationUpdates (campo único, sem índice composto)', async () => {
    mockGetDocs.mockResolvedValue({ docs: [] })
    await loadPendingIntegrationUpdates()
    expect(mockCollection).toHaveBeenCalledWith({}, 'integrationUpdates')
    expect(mockWhere).toHaveBeenCalledTimes(1)
    expect(mockWhere).toHaveBeenCalledWith('pending', '==', true)
    expect(mockQuery).toHaveBeenCalledTimes(1)
  })

  it('devolve Map<processId, aviso> só dos processos com linha visível', async () => {
    mockGetDocs.mockResolvedValue({
      docs: [
        doc('p-aplicado', { pending: true, lastAt: '2026-12-09 14:18', groups: [group()] }),
        doc('p-sombra', { pending: true, groups: [group({ mode: 'sombra', rows: [row({ status: 'sombra' })] })] }),
        doc('p-quebrado', { pending: true, groups: 'x' }),
        doc('p-lixo', null),
      ],
    })
    const result = await loadPendingIntegrationUpdates()
    expect([...result.keys()]).toEqual(['p-aplicado'])
    expect(result.get('p-aplicado')).toMatchObject({ processId: 'p-aplicado', rowCount: 1, sourceIds: ['dbcorp-hub'] })
  })

  it('erro de leitura propaga (a página trata e segue sem derrubar a lista)', async () => {
    mockGetDocs.mockRejectedValue(Object.assign(new Error('negado'), { code: 'permission-denied' }))
    await expect(loadPendingIntegrationUpdates()).rejects.toMatchObject({ code: 'permission-denied' })
  })
})
