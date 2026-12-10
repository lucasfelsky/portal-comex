// Filtro "Etapa operacional" da Fila de chegadas: UMA etapa do ciclo por
// processo (operationStage.js). Modulos REAIS (sem mock). Fixtures sinteticas:
// nenhum dado real (repo publico).
import { describe, expect, it } from 'vitest'
import {
  getOperationFilterLabel,
  getOperationFilterOptions,
  getOperationStage,
  normalizeOperationFilter,
  OPERATION_FILTER_ALL,
  OPERATION_STAGES,
  PENDING_DATA_FILTER,
} from '../../src/features/processes/operationStage'
import { getProcessDerivedStatus } from '../../src/features/processes/processDerivedStatus'
import { processStatusOptions } from '../../src/features/processes/processStatus'
import { collectionStatusOptions } from '../../src/services/processesRepository'

// "Agora" montado com componentes LOCAIS (22:30), como a pagina usa o dia local:
// nunca toISOString para dia.
const NOW = new Date(2026, 9, 1, 22, 30, 0)
const TODAY = '2026-10-01'
const TOMORROW = '2026-10-02'
const YESTERDAY = '2026-09-30'

const STAGE_KEYS = OPERATION_STAGES.map((stage) => stage.key)
const ARRIVAL = { berthedAt: '2026-09-21T10:00', arrivedAt: '2026-09-21T10:00' }
const PRESENCE = { cargoPresenceInformedAt: '2026-09-22T09:00' }
const FUTURE_WINDOW = [{ id: 't-win-1', containerNumber: 1, scheduledAt: '2026-10-20T09:00' }]
const PAST_WINDOW = [{ id: 't-win-2', containerNumber: 1, scheduledAt: '2026-09-25T09:00' }]
const DTA_PORT = { berthPort: 'TESTE PORTO A', destination: 'TESTE DESTINO B' }

function make(overrides = {}) {
  return {
    id: 't-proc',
    name: 'TESTE Processo',
    category: 'FCL',
    processStatus: '',
    collectionStatus: '',
    eta: TOMORROW,
    ...overrides,
  }
}

function stageOf(overrides) {
  return getOperationStage(make(overrides), NOW)
}

describe('getOperationStage: particao (uma etapa por processo)', () => {
  const CATEGORIES = [
    { label: 'FCL', fields: { category: 'FCL' } },
    { label: 'LCL', fields: { category: 'LCL' } },
    { label: 'LCL com DTA', fields: { category: 'LCL', ...DTA_PORT } },
    { label: 'AEREO', fields: { category: 'AEREO' } },
    { label: 'CONSOLIDADO', fields: { category: 'CONSOLIDADO' } },
  ]
  const PROCESS_STATUSES = [
    ...processStatusOptions,
    '',
    'Aguardando registro e parametrização da DUIMP',
    'TESTE status desconhecido',
  ]
  const COLLECTION_STATUSES = [
    '',
    ...collectionStatusOptions,
    'Aguardando agendamento',
    'Carga recebida',
    'Carga em Conferência/Etiquetagem',
    'Carga sendo descarregada no CD',
  ]
  const PROFILES = [
    { label: 'sem sinal', fields: { eta: '' } },
    { label: 'chegada', fields: { ...ARRIVAL, eta: YESTERDAY } },
    { label: 'chegada + presenca', fields: { ...ARRIVAL, ...PRESENCE, eta: YESTERDAY } },
    {
      label: 'DUIMP registrada sem chegada (sob aguas)',
      fields: { duimpRegisteredAt: '2026-09-23T09:00', duimpStatus: 'Aguardando parametrização da DUIMP', eta: TOMORROW },
    },
    {
      label: 'parametrizada + verde + presenca',
      fields: {
        ...ARRIVAL,
        ...PRESENCE,
        duimpRegisteredAt: '2026-09-23T09:00',
        parameterizedAt: '2026-09-24T09:00',
        duimpStatus: 'Parametrizada',
        eta: YESTERDAY,
      },
    },
    { label: 'janela futura', fields: { ...ARRIVAL, ...PRESENCE, collectionWindows: FUTURE_WINDOW } },
    { label: 'janela passada', fields: { ...ARRIVAL, ...PRESENCE, collectionWindows: PAST_WINDOW } },
    { label: 'janela sem scheduledAt', fields: { ...ARRIVAL, ...PRESENCE, collectionWindows: [{ id: 't-win-3', scheduledAt: '' }] } },
    { label: 'legado collectionScheduledAt', fields: { ...ARRIVAL, ...PRESENCE, collectionScheduledAt: '2026-10-20T09:00' } },
    { label: 'DTA em andamento', fields: { ...ARRIVAL, dtaStatus: 'Pendente', eta: YESTERDAY } },
    { label: 'DTA concluida', fields: { ...ARRIVAL, dtaStatus: 'Trânsito concluído', eta: YESTERDAY } },
    { label: 'DTA + presenca', fields: { ...ARRIVAL, ...PRESENCE, dtaStatus: 'Pendente', eta: YESTERDAY } },
    { label: 'embarcado, ETA passada', fields: { shippedAt: '2026-09-10', eta: YESTERDAY } },
    { label: 'embarcado, ETA hoje', fields: { shippedAt: '2026-09-10', eta: TODAY } },
    { label: 'embarcado, ETA futura', fields: { shippedAt: '2026-09-10', eta: TOMORROW } },
    { label: 'embarcado, ETA vazia', fields: { shippedAt: '2026-09-10', eta: '' } },
  ]

  // Fases do selo (getProcessDerivedStatus) -> etapas permitidas. Pega drift
  // entre a regra do filtro e a regra da linha.
  const ANY_BUT_CD = STAGE_KEYS.filter((key) => key !== 'no_cd' && key !== 'coleta_agendada')
  const ALLOWED_BY_PHASE = {
    concluido: ['no_cd'],
    pos_recebimento: ['no_cd'],
    em_rota: ['coleta_agendada'],
    coleta_agendada: ['coleta_agendada'],
    liberado_coleta: ['agendar_coleta'],
    aguardando_desembaraco: ['duimp_parametrizacao', 'em_desembaraco'],
    no_porto: ['atracado'],
    atracado: ['atracado', 'em_dta'],
    embarcado: ['em_transito', 'aguardando_atracacao'],
    aguardando_atracacao: ['em_transito', 'aguardando_atracacao'],
    aguardando_embarque: ['aguardando_embarque'],
    atrasado: ANY_BUT_CD,
    em_transito: ANY_BUT_CD,
  }

  it('cada combinacao categoria x processStatus x collectionStatus x perfil cai em exatamente uma etapa, coerente com o selo da linha', () => {
    const partitionFailures = []
    const consistencyFailures = []
    let total = 0

    for (const category of CATEGORIES) {
      for (const processStatus of PROCESS_STATUSES) {
        for (const collectionStatus of COLLECTION_STATUSES) {
          for (const profile of PROFILES) {
            total += 1
            const process = make({ ...profile.fields, ...category.fields, processStatus, collectionStatus })
            const label = `${category.label} | ${processStatus || '(vazio)'} | ${collectionStatus || '(vazio)'} | ${profile.label}`
            const stage = getOperationStage(process, NOW)
            const matches = OPERATION_STAGES.filter((item) => getOperationStage(process, NOW) === item.key)
            if (matches.length !== 1 || matches[0].key !== stage) partitionFailures.push(`${label} -> ${stage}`)

            const { phase } = getProcessDerivedStatus(process, NOW)
            const allowed = ALLOWED_BY_PHASE[phase]
            if (!allowed || !allowed.includes(stage)) consistencyFailures.push(`${label} -> fase ${phase}, etapa ${stage}`)
          }
        }
      }
    }

    expect(total).toBe(CATEGORIES.length * PROCESS_STATUSES.length * COLLECTION_STATUSES.length * PROFILES.length)
    expect(partitionFailures).toEqual([])
    expect(consistencyFailures).toEqual([])
  })

  it('processo ausente ou vazio devolve uma etapa valida', () => {
    expect(STAGE_KEYS).toContain(getOperationStage(null, NOW))
    expect(STAGE_KEYS).toContain(getOperationStage(undefined, NOW))
    expect(STAGE_KEYS).toContain(getOperationStage({}, NOW))
  })
})

describe('getOperationStage: tabela processStatus -> etapa', () => {
  it.each([
    ['Aguardando Embarque', { eta: TOMORROW }, 'aguardando_embarque'],
    ['Embarcou', { eta: TOMORROW }, 'em_transito'],
    ['Embarcou', { eta: '' }, 'em_transito'],
    ['Embarcou', { eta: TODAY }, 'aguardando_atracacao'],
    ['Embarcou', { eta: YESTERDAY }, 'aguardando_atracacao'],
    ['Aguardando atracação', { eta: TOMORROW }, 'em_transito'],
    ['Aguardando atracação', { eta: TODAY }, 'aguardando_atracacao'],
    ['Atracação Confirmada', { ...ARRIVAL }, 'atracado'],
    ['Aguardando registro da DUIMP', { ...ARRIVAL, ...PRESENCE }, 'atracado'],
    [
      'Aguardando parametrização da DUIMP',
      { ...ARRIVAL, ...PRESENCE, duimpRegisteredAt: '2026-09-23T09:00' },
      'duimp_parametrizacao',
    ],
    ['Aguardando desembaraço', { ...ARRIVAL, ...PRESENCE }, 'em_desembaraco'],
    ['Aguardando agendamento de coleta', { ...ARRIVAL, ...PRESENCE }, 'agendar_coleta'],
    ['Coleta Agendada', { ...ARRIVAL, ...PRESENCE }, 'agendar_coleta'],
    ['Coleta Agendada', { ...ARRIVAL, ...PRESENCE, collectionWindows: FUTURE_WINDOW }, 'coleta_agendada'],
    ['Coleta Agendada', { ...ARRIVAL, ...PRESENCE, collectionWindows: PAST_WINDOW }, 'coleta_agendada'],
    // dual schema: legado `collectionScheduledAt` (sem collectionWindows[]) conta como janela
    ['Coleta Agendada', { ...ARRIVAL, ...PRESENCE, collectionScheduledAt: '2026-10-20T09:00' }, 'coleta_agendada'],
    ['Coleta Agendada', { ...ARRIVAL, ...PRESENCE, collectionWindows: [{ id: 't-w', scheduledAt: '' }] }, 'agendar_coleta'],
    ['Carga recebida', { ...ARRIVAL, ...PRESENCE }, 'no_cd'],
    [
      'Aguardando registro e parametrização da DUIMP',
      { ...ARRIVAL, ...PRESENCE, duimpRegisteredAt: '2026-09-23T09:00', duimpStatus: 'Aguardando parametrização da DUIMP' },
      'duimp_parametrizacao',
    ],
    ['Aguardando registro e parametrização da DUIMP', { ...ARRIVAL, ...PRESENCE, duimpStatus: '' }, 'atracado'],
    // vazio / desconhecido: derivado ao vivo
    ['', {}, 'aguardando_embarque'],
    ['TESTE status desconhecido', {}, 'aguardando_embarque'],
    ['', { shippedAt: '2026-09-10', eta: TOMORROW }, 'em_transito'],
    ['', { shippedAt: '2026-09-10', eta: TODAY }, 'aguardando_atracacao'],
    ['', { ...ARRIVAL }, 'atracado'],
    ['', { ...ARRIVAL, ...PRESENCE }, 'atracado'],
    ['', { ...ARRIVAL, ...PRESENCE, parameterizedAt: '2026-09-24T09:00', duimpStatus: 'Parametrizada' }, 'em_desembaraco'],
    [
      '',
      { ...ARRIVAL, ...PRESENCE, parameterizedAt: '2026-09-24T09:00', duimpStatus: 'Parametrizada', clearanceCompletedAt: '2026-09-25T09:00' },
      'agendar_coleta',
    ],
  ])('processStatus %j com %j -> %s', (processStatus, fields, expected) => {
    expect(stageOf({ processStatus, ...fields })).toBe(expected)
  })

  it.each([
    'Atracação Confirmada',
    'Aguardando registro da DUIMP',
    'Aguardando parametrização da DUIMP',
    'Aguardando desembaraço',
    'Aguardando agendamento de coleta',
  ])('DUIMP sob aguas com status %s: etapa pre-chegada (nunca atracado a coleta)', (processStatus) => {
    const underWater = { duimpRegisteredAt: '2026-09-23T09:00', duimpStatus: 'Aguardando parametrização da DUIMP' }
    expect(stageOf({ processStatus, ...underWater, eta: TOMORROW })).toBe('em_transito')
    expect(stageOf({ processStatus, ...underWater, eta: TODAY })).toBe('aguardando_atracacao')
  })

  it('categorias: FCL/CONSOLIDADO nunca caem em Em DTA; AEREO e LCL com DTA caem; LCL com berthPort igual ao destino nao', () => {
    const base = { processStatus: 'Atracação Confirmada', dtaStatus: 'Pendente', ...ARRIVAL }
    expect(stageOf({ ...base, category: 'FCL' })).toBe('atracado')
    expect(stageOf({ ...base, category: 'CONSOLIDADO' })).toBe('atracado')
    expect(stageOf({ ...base, category: 'AEREO' })).toBe('em_dta')
    expect(stageOf({ ...base, category: 'LCL', ...DTA_PORT })).toBe('em_dta')
    expect(stageOf({ ...base, category: 'LCL', berthPort: 'TESTE PORTO A', destination: 'teste porto a' })).toBe('atracado')
  })

  it('AEREO: dtaStatus vazio, DTA concluida ou presenca de carga ficam em Atracado; DTA pendente fica em Em DTA', () => {
    const base = { category: 'AEREO', processStatus: 'Atracação Confirmada', arrived: true }
    expect(stageOf({ ...base, dtaStatus: '' })).toBe('atracado')
    expect(stageOf({ ...base, dtaStatus: 'Trânsito concluído' })).toBe('atracado')
    expect(stageOf({ ...base, dtaStatus: 'Pendente', ...PRESENCE })).toBe('atracado')
    expect(stageOf({ ...base, dtaStatus: 'Pendente' })).toBe('em_dta')
    // sem sinal de chegada nao ha DTA
    expect(stageOf({ category: 'AEREO', processStatus: 'Atracação Confirmada', dtaStatus: 'Pendente' })).toBe('atracado')
  })
})

describe('getOperationStage: tabela collectionStatus -> etapa', () => {
  it.each([
    ['', 'em_transito'],
    ['Aguardando agendamento de coleta', 'em_transito'],
    ['Aguardando agendamento', 'em_transito'],
    ['Coleta Agendada', 'em_transito'],
    ['Carga a caminho do CD', 'coleta_agendada'],
    ['Veículo no CD para descarga', 'no_cd'],
    ['Carga sendo descarregada no CD', 'no_cd'],
    ['Carga recebida, em conferência', 'no_cd'],
    ['Carga recebida', 'no_cd'],
    ['Carga em Conferência/Etiquetagem', 'no_cd'],
    ['Carga em processo de Entrada', 'no_cd'],
    ['Carga disponível em estoque', 'no_cd'],
  ])('collectionStatus %j (processo Embarcou, ETA futura) -> %s', (collectionStatus, expected) => {
    expect(stageOf({ processStatus: 'Embarcou', shippedAt: '2026-09-10', eta: TOMORROW, collectionStatus })).toBe(expected)
  })

  it.each(['Aguardando agendamento de coleta', 'Aguardando agendamento', 'Coleta Agendada'])(
    'collectionStatus %j nao muda o status que decide (Aguardando agendamento de coleta -> Agendar coleta)',
    (collectionStatus) => {
      expect(stageOf({ processStatus: 'Aguardando agendamento de coleta', ...ARRIVAL, ...PRESENCE, collectionStatus })).toBe(
        'agendar_coleta',
      )
    },
  )

  it('estoque e Carga recebida (7 dias de retencao) vencem janela de coleta e status gravado', () => {
    expect(
      stageOf({ processStatus: 'Atracação Confirmada', collectionStatus: 'Carga disponível em estoque', collectionWindows: FUTURE_WINDOW }),
    ).toBe('no_cd')
    expect(stageOf({ processStatus: 'Carga recebida', collectionStatus: '' })).toBe('no_cd')
  })
})

describe('getOperationStage: data local (BRT), sem toISOString', () => {
  it('Embarcou com ETA igual ao dia local de hoje (22:30, UTC ja pode estar no dia seguinte) -> Aguardando atracacao; amanha -> Em transito', () => {
    const now = new Date(2026, 9, 1, 22, 30, 0)
    const hoje = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    expect(hoje).toBe(TODAY)
    expect(getOperationStage(make({ processStatus: 'Embarcou', eta: hoje }), now)).toBe('aguardando_atracacao')
    expect(getOperationStage(make({ processStatus: 'Embarcou', eta: TOMORROW }), now)).toBe('em_transito')
    expect(getOperationStage(make({ processStatus: 'Embarcou', eta: '2026-10-01T08:00' }), now)).toBe('aguardando_atracacao')
  })

  it('o dia local do "agora" decide: 00:10 de amanha ja e Aguardando atracacao', () => {
    const midnight = new Date(2026, 9, 2, 0, 10, 0)
    expect(getOperationStage(make({ processStatus: 'Embarcou', eta: TOMORROW }), midnight)).toBe('aguardando_atracacao')
  })
})

describe('opcoes, rotulos e normalizacao do filtro', () => {
  const EXPECTED_LABELS = [
    'Aguardando embarque',
    'Em trânsito',
    'Aguardando atracação',
    'Em DTA (trânsito aduaneiro)',
    'Atracado (DUIMP a registrar)',
    'DUIMP em parametrização',
    'Em desembaraço (canal/MAPA)',
    'Agendar coleta',
    'Coleta agendada ou a caminho',
    'No CD (descarga/conferência)',
  ]

  it('nao-admin: 10 etapas na ordem do ciclo, sem "Dados pendentes"', () => {
    const options = getOperationFilterOptions({ isAdmin: false })
    expect(options).toHaveLength(10)
    expect(options.map((option) => option.label)).toEqual(EXPECTED_LABELS)
    expect(options.map((option) => option.value)).toEqual(STAGE_KEYS)
    expect(options.map((option) => option.value)).not.toContain(PENDING_DATA_FILTER)
    expect(getOperationFilterOptions()).toEqual(options)
  })

  it('admin: 11 opcoes, "Dados pendentes" por ultimo', () => {
    const options = getOperationFilterOptions({ isAdmin: true })
    expect(options).toHaveLength(11)
    expect(options[10]).toEqual({ value: PENDING_DATA_FILTER, label: 'Dados pendentes' })
    expect(options.slice(0, 10).map((option) => option.label)).toEqual(EXPECTED_LABELS)
  })

  it('rotulos cabem no select fechado (<= 28 caracteres) e as chaves sao unicas', () => {
    for (const stage of OPERATION_STAGES) expect(stage.label.length).toBeLessThanOrEqual(28)
    expect(new Set(STAGE_KEYS).size).toBe(STAGE_KEYS.length)
    expect(Object.isFrozen(OPERATION_STAGES)).toBe(true)
  })

  it('getOperationFilterLabel: rotulo da etapa, "Dados pendentes" ou o proprio valor', () => {
    expect(getOperationFilterLabel('em_transito')).toBe('Em trânsito')
    expect(getOperationFilterLabel('no_cd')).toBe('No CD (descarga/conferência)')
    expect(getOperationFilterLabel(PENDING_DATA_FILTER)).toBe('Dados pendentes')
    expect(getOperationFilterLabel('valor-desconhecido')).toBe('valor-desconhecido')
  })

  it.each([
    'Pós-chegada pendente',
    'Aguardando presença de carga',
    'DTA em andamento',
    'DUIMP pendente',
    'Coleta pendente',
    'Coleta agendada',
    '',
    undefined,
    null,
    'TESTE valor desconhecido',
  ])('valor antigo/invalido %j volta para Todos', (value) => {
    expect(normalizeOperationFilter(value, { isAdmin: true })).toBe(OPERATION_FILTER_ALL)
    expect(normalizeOperationFilter(value, { isAdmin: false })).toBe(OPERATION_FILTER_ALL)
    expect(normalizeOperationFilter(value)).toBe(OPERATION_FILTER_ALL)
  })

  it('"Dados pendentes" so vale para admin; chave valida e "Todos" passam intactos', () => {
    expect(normalizeOperationFilter(PENDING_DATA_FILTER, { isAdmin: true })).toBe(PENDING_DATA_FILTER)
    expect(normalizeOperationFilter(PENDING_DATA_FILTER, { isAdmin: false })).toBe(OPERATION_FILTER_ALL)
    for (const key of STAGE_KEYS) {
      expect(normalizeOperationFilter(key, { isAdmin: false })).toBe(key)
      expect(normalizeOperationFilter(key, { isAdmin: true })).toBe(key)
    }
    expect(normalizeOperationFilter(OPERATION_FILTER_ALL)).toBe(OPERATION_FILTER_ALL)
  })
})
