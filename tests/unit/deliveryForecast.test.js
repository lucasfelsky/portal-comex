// Specs unitarios de getScheduledCollectionDeliveryDate e
// getScheduledCollectionDeliveryShift (PR #12).
// PR #12 (2026-07-09): as funcoes olhavam apenas
// `process.collectionScheduledAt` (campo legado). Quando
// o campo estava vazio mas `process.collectionWindows[0]`
// existia (schema novo usado em processos migrados), as
// funcoes retornavam string vazia e a UI caia no fallback
// de `warehouseDeliveryDateOverride` (que pode estar
// desatualizado). Agora olham os dois schemas.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  getScheduledCollectionDeliveryDate,
  getScheduledCollectionDeliveryShift,
  getEstimatedDeliveryDate,
  getAutomaticEstimatedDeliveryDate,
  countBusinessDaysBetween,
  DTA_TRANSIT_BUSINESS_DAYS,
} from '../../src/utils/deliveryForecast'
import { DEFAULT_FORECAST_SETTINGS } from '../../src/utils/deliveryForecast'
import { isLclDtaTransit } from '../../src/features/processes/processCategories'

describe('getScheduledCollectionDeliveryDate (PR #12)', () => {
  it('usa collectionScheduledAt legado quando presente', () => {
    expect(
      getScheduledCollectionDeliveryDate(
        {
          collectionStatus: 'Coleta Agendada',
          collectionScheduledAt: '2026-07-15T08:00:00-03:00',
          destination: 'Itapoa',
          category: 'FCL',
        },
        DEFAULT_FORECAST_SETTINGS
      )
    ).toBe('2026-07-15')
  })

  it('PR #12: usa collectionWindows[0].scheduledAt quando legado ausente', () => {
    expect(
      getScheduledCollectionDeliveryDate(
        {
          collectionStatus: 'Coleta Agendada',
          collectionWindows: [{ scheduledAt: '2026-07-15T08:00:00-03:00' }],
          destination: 'Itapoa',
          category: 'FCL',
        },
        DEFAULT_FORECAST_SETTINGS
      )
    ).toBe('2026-07-15')
  })

  it('PR #12: janela passada matutino retorna a data da janela', () => {
    expect(
      getScheduledCollectionDeliveryDate(
        {
          collectionStatus: 'Coleta Agendada',
          collectionWindows: [{ scheduledAt: '2026-07-08T08:00:00-03:00' }],
          destination: 'Itapoa',
          category: 'FCL',
        },
        DEFAULT_FORECAST_SETTINGS
      )
    ).toBe('2026-07-08')
  })

  it('PR #12: janela passada vespertino (>cutoff) rola pro proximo business day', () => {
    expect(
      getScheduledCollectionDeliveryDate(
        {
          collectionStatus: 'Coleta Agendada',
          collectionWindows: [{ scheduledAt: '2026-07-08T23:59:00-03:00' }],
          destination: 'Itapoa',
          category: 'FCL',
        },
        DEFAULT_FORECAST_SETTINGS
      )
    ).toBe('2026-07-09')
  })

  it('PR #12: legado tem prioridade sobre collectionWindows', () => {
    expect(
      getScheduledCollectionDeliveryDate(
        {
          collectionStatus: 'Coleta Agendada',
          collectionScheduledAt: '2026-07-15T08:00:00-03:00',
          collectionWindows: [{ scheduledAt: '2026-07-20T08:00:00-03:00' }],
          destination: 'Itapoa',
          category: 'FCL',
        },
        DEFAULT_FORECAST_SETTINGS
      )
    ).toBe('2026-07-15')
  })

  it('retorna vazio se nem legado nem collectionWindows tem data', () => {
    expect(
      getScheduledCollectionDeliveryDate(
        {
          collectionStatus: 'Coleta Agendada',
          destination: 'Itapoa',
          category: 'FCL',
        },
        DEFAULT_FORECAST_SETTINGS
      )
    ).toBe('')
  })

  it('retorna vazio se collectionStatus nao e "Coleta Agendada"', () => {
    expect(
      getScheduledCollectionDeliveryDate(
        {
          collectionStatus: 'Carga a caminho do CD',
          collectionScheduledAt: '2026-07-15T08:00:00-03:00',
          destination: 'Itapoa',
          category: 'FCL',
        },
        DEFAULT_FORECAST_SETTINGS
      )
    ).toBe('')
  })

  it('retorna vazio se collectionWindows tem scheduledAt invalido', () => {
    expect(
      getScheduledCollectionDeliveryDate(
        {
          collectionStatus: 'Coleta Agendada',
          collectionWindows: [
            { scheduledAt: 'invalido' },
            { scheduledAt: null },
          ],
          destination: 'Itapoa',
          category: 'FCL',
        },
        DEFAULT_FORECAST_SETTINGS
      )
    ).toBe('')
  })

  it('retorna vazio se destino nao tem regra', () => {
    expect(
      getScheduledCollectionDeliveryDate(
        {
          collectionStatus: 'Coleta Agendada',
          collectionScheduledAt: '2026-07-15T08:00:00-03:00',
          destination: 'DestinoInexistente',
          category: 'FCL',
        },
        DEFAULT_FORECAST_SETTINGS
      )
    ).toBe('')
  })
})

describe('getScheduledCollectionDeliveryShift (PR #12)', () => {
  it('usa collectionScheduledAt legado quando presente', () => {
    expect(
      getScheduledCollectionDeliveryShift(
        {
          collectionStatus: 'Coleta Agendada',
          collectionScheduledAt: '2026-07-15T08:00:00-03:00',
          destination: 'Itapoa',
          category: 'FCL',
        },
        DEFAULT_FORECAST_SETTINGS
      )
    ).toBe('Vespertino')
  })

  it('PR #12: usa collectionWindows[0].scheduledAt quando legado ausente', () => {
    expect(
      getScheduledCollectionDeliveryShift(
        {
          collectionStatus: 'Coleta Agendada',
          collectionWindows: [{ scheduledAt: '2026-07-15T08:00:00-03:00' }],
          destination: 'Itapoa',
          category: 'FCL',
        },
        DEFAULT_FORECAST_SETTINGS
      )
    ).toBe('Vespertino')
  })

  it('PR #12: apos cutoff do Itapoa (12h) retorna Matutino', () => {
    expect(
      getScheduledCollectionDeliveryShift(
        {
          collectionStatus: 'Coleta Agendada',
          collectionWindows: [{ scheduledAt: '2026-07-15T14:00:00-03:00' }],
          destination: 'Itapoa',
          category: 'FCL',
        },
        DEFAULT_FORECAST_SETTINGS
      )
    ).toBe('Matutino')
  })

  it('retorna vazio se nem legado nem collectionWindows tem data', () => {
    expect(
      getScheduledCollectionDeliveryShift(
        {
          collectionStatus: 'Coleta Agendada',
          destination: 'Itapoa',
          category: 'FCL',
        },
        DEFAULT_FORECAST_SETTINGS
      )
    ).toBe('')
  })
})

describe('getEstimatedDeliveryDate — override manual x "coleta agendada em diante" (2026-07)', () => {
  const NAVEGANTES_SCHEDULED = {
    destination: 'Navegantes',
    category: 'FCL',
    eta: '2026-07-10',
    collectionScheduledAt: '2026-07-15T08:00:00-03:00', // dia util, antes do cutoff 14h
    warehouseDeliveryDateOverride: '2026-08-20', // bem depois — pra distinguir
  }

  it('aplica o override manual ANTES de "coleta agendada" (ex.: Coleta Pendente)', () => {
    const process = { ...NAVEGANTES_SCHEDULED, collectionStatus: 'Coleta Pendente' }
    expect(getEstimatedDeliveryDate(process, process.category, DEFAULT_FORECAST_SETTINGS)).toBe(
      '2026-08-20'
    )
  })

  it('aplica o override quando nao ha status de coleta', () => {
    const process = { ...NAVEGANTES_SCHEDULED, collectionStatus: '' }
    expect(getEstimatedDeliveryDate(process, process.category, DEFAULT_FORECAST_SETTINGS)).toBe(
      '2026-08-20'
    )
  })

  it('IGNORA o override em "Coleta Agendada" — usa a data automatica da janela', () => {
    const process = { ...NAVEGANTES_SCHEDULED, collectionStatus: 'Coleta Agendada' }
    const auto = getAutomaticEstimatedDeliveryDate(process, process.category, DEFAULT_FORECAST_SETTINGS)
    const estimated = getEstimatedDeliveryDate(process, process.category, DEFAULT_FORECAST_SETTINGS)
    expect(estimated).toBe(auto)
    expect(estimated).not.toBe('2026-08-20')
    expect(estimated).toBe('2026-07-15') // coleta 15/07 dia util antes do cutoff
  })

  it('IGNORA o override em status posterior (Carga a caminho do CD)', () => {
    const process = { ...NAVEGANTES_SCHEDULED, collectionStatus: 'Carga a caminho do CD' }
    const auto = getAutomaticEstimatedDeliveryDate(process, process.category, DEFAULT_FORECAST_SETTINGS)
    expect(getEstimatedDeliveryDate(process, process.category, DEFAULT_FORECAST_SETTINGS)).toBe(auto)
    expect(getEstimatedDeliveryDate(process, process.category, DEFAULT_FORECAST_SETTINGS)).not.toBe(
      '2026-08-20'
    )
  })

  it('IGNORA o override em "Carga recebida"', () => {
    const process = { ...NAVEGANTES_SCHEDULED, collectionStatus: 'Carga recebida' }
    expect(getEstimatedDeliveryDate(process, process.category, DEFAULT_FORECAST_SETTINGS)).not.toBe(
      '2026-08-20'
    )
  })

  // F17.4a (A5): valor novo fundido tambem ignora o override manual.
  it('IGNORA o override em "Carga recebida, em conferência"', () => {
    const process = {
      ...NAVEGANTES_SCHEDULED,
      collectionStatus: 'Carga recebida, em conferência',
    }
    expect(getEstimatedDeliveryDate(process, process.category, DEFAULT_FORECAST_SETTINGS)).not.toBe(
      '2026-08-20'
    )
  })
})

// Previsao rolante (apos atracacao) le o sinal compat (data OU boolean legado).
// ETA no passado distante separa os dois caminhos: rolante parte de "hoje",
// a regra por categoria parte da ETA.
describe('getAutomaticEstimatedDeliveryDate - previsao rolante usa o sinal de atracacao', () => {
  const base = { category: 'FCL', eta: '2020-01-06', destination: 'Navegantes' }
  const ROLLING_FLOOR = '2025-01-01'

  it('berthedAt preenchido com berthed false usa a previsao rolante', () => {
    const date = getAutomaticEstimatedDeliveryDate(
      { ...base, berthed: false, berthedAt: '2026-01-10T10:00' },
      base.category,
      DEFAULT_FORECAST_SETTINGS
    )
    expect(date > ROLLING_FLOOR).toBe(true)
  })

  it('legado berthed true sem berthedAt usa a previsao rolante', () => {
    const date = getAutomaticEstimatedDeliveryDate(
      { ...base, berthed: true, berthedAt: '' },
      base.category,
      DEFAULT_FORECAST_SETTINGS
    )
    expect(date > ROLLING_FLOOR).toBe(true)
  })

  it('sem data e sem boolean nao usa a rolante (parte da ETA)', () => {
    const date = getAutomaticEstimatedDeliveryDate(
      { ...base, berthed: false, berthedAt: '' },
      base.category,
      DEFAULT_FORECAST_SETTINGS
    )
    expect(date < '2021-01-01').toBe(true)
  })

  it('AEREO com arrivedAt nao entra na rolante mesmo se o admin aplicar a AEREO', () => {
    const settings = {
      ...DEFAULT_FORECAST_SETTINGS,
      rollingCustoms: { ...DEFAULT_FORECAST_SETTINGS.rollingCustoms, appliesTo: ['AEREO'] },
    }
    const date = getAutomaticEstimatedDeliveryDate(
      { ...base, category: 'AEREO', arrived: false, arrivedAt: '2026-01-10T10:00' },
      'AEREO',
      settings
    )
    expect(date < '2021-01-01').toBe(true)
  })
})

// LCL que atraca em porto diferente do destino e segue por DTA: previsao =
// atracacao (ou ETA) + 15 dias uteis. Portos ficticios; "Navegantes" so' por
// ser chave de regra default (coleta agendada / corte 14h).
describe('getAutomaticEstimatedDeliveryDate - LCL com DTA (15 dias uteis)', () => {
  // 2026-08-03 e' segunda-feira; +15 uteis (sem feriado em agosto) = 2026-08-24.
  const BERTHED_MONDAY = '2026-08-03T10:30'
  const LCL_DTA = {
    category: 'LCL',
    destination: 'Navegantes',
    berthPort: 'Porto Alfa',
    eta: '2026-07-30',
    berthedAt: BERTHED_MONDAY,
  }
  const auto = (process, settings = DEFAULT_FORECAST_SETTINGS) =>
    getAutomaticEstimatedDeliveryDate(process, process.category, settings)

  it('a) porto diferente do destino + atracacao => atracacao + 15 uteis', () => {
    expect(isLclDtaTransit(LCL_DTA)).toBe(true)
    expect(auto(LCL_DTA)).toBe('2026-08-24')
  })

  it('b) sem atracacao a base e a ETA', () => {
    expect(auto({ ...LCL_DTA, berthedAt: '', eta: '2026-08-03' })).toBe('2026-08-24')
  })

  it('b2) sem atracacao e sem ETA nao calcula', () => {
    expect(auto({ ...LCL_DTA, berthedAt: '', eta: '' })).toBe('')
  })

  it('c) porto igual ao destino (acento/caixa diferentes) segue a regra atual (ETA + 7)', () => {
    const process = { ...LCL_DTA, destination: 'Itapoá', berthPort: 'ITAPOA' }
    expect(isLclDtaTransit(process)).toBe(false)
    expect(auto(process)).toBe('2026-08-10')
    expect(isLclDtaTransit({ ...LCL_DTA, destination: 'Porto Beta', berthPort: '  porto beta ' })).toBe(false)
  })

  it('c2) destino vazio com porto preenchido dispara a regra', () => {
    expect(isLclDtaTransit({ ...LCL_DTA, destination: '' })).toBe(true)
  })

  it('d) porto vazio segue a regra atual (ETA + 7)', () => {
    expect(auto({ ...LCL_DTA, berthPort: '' })).toBe('2026-08-10')
    expect(auto({ ...LCL_DTA, berthPort: '   ' })).toBe('2026-08-10')
    const { berthPort: _omitted, ...withoutBerthPort } = LCL_DTA
    expect(auto(withoutBerthPort)).toBe('2026-08-10')
  })

  it('e) feriado nacional dentro da janela nao conta (20/11)', () => {
    // segunda 2026-11-09 + 15 uteis: sem o feriado seria 2026-11-30.
    expect(auto({ ...LCL_DTA, berthedAt: '2026-11-09T08:00', eta: '2026-11-05' })).toBe('2026-12-01')
    // segunda 2026-12-07 + 15 uteis: 25/12 nao conta.
    expect(auto({ ...LCL_DTA, berthedAt: '2026-12-07T08:00', eta: '2026-12-03' })).toBe('2026-12-29')
  })

  it.each(['FCL', 'AEREO', 'CONSOLIDADO'])('f) %s com berthPort preenchido ignora o helper', (category) => {
    const process = { ...LCL_DTA, category }
    const { berthPort: _omitted, ...withoutBerthPort } = process
    expect(isLclDtaTransit(process)).toBe(false)
    expect(auto(process)).toBe(auto(withoutBerthPort))
  })

  it.each([
    ['collectionScheduledAt (legado)', { collectionScheduledAt: '2026-08-26T08:00:00-03:00' }, '2026-08-26'],
    ['collectionWindows[0] (novo)', { collectionWindows: [{ scheduledAt: '2026-08-26T08:00:00-03:00' }] }, '2026-08-26'],
    ['legado depois do corte das 14h', { collectionScheduledAt: '2026-08-26T15:00:00-03:00' }, '2026-08-27'],
    ['janela nova depois do corte das 14h', { collectionWindows: [{ scheduledAt: '2026-08-26T15:00:00-03:00' }] }, '2026-08-27'],
  ])('g) coleta agendada prevalece sobre os 15 dias - %s', (_label, schedule, expected) => {
    expect(auto({ ...LCL_DTA, collectionStatus: 'Coleta Agendada', ...schedule })).toBe(expected)
  })

  it('h) override manual vence antes da coleta agendada e e ignorado dali em diante', () => {
    const process = {
      ...LCL_DTA,
      warehouseDeliveryDateOverride: '2026-09-30',
      collectionScheduledAt: '2026-08-26T08:00:00-03:00',
    }
    const estimate = (collectionStatus) =>
      getEstimatedDeliveryDate({ ...process, collectionStatus }, 'LCL', DEFAULT_FORECAST_SETTINGS)

    expect(estimate('Coleta Pendente')).toBe('2026-09-30')
    expect(estimate('')).toBe('2026-09-30')
    expect(estimate('Coleta Agendada')).toBe('2026-08-26')
  })

  it('i) dtaArrivalAtItajai nao entra no calculo', () => {
    const withDta = {
      ...LCL_DTA,
      dtaStatus: 'Carregamento Programado',
      dtaLoadingScheduledAt: '2026-08-10T08:00',
      dtaArrivalAtItajai: '2026-09-15T08:00',
    }
    expect(auto(withDta)).toBe(auto(LCL_DTA))
    expect(auto(withDta)).toBe('2026-08-24')
  })

  it('j) DTA_TRANSIT_BUSINESS_DAYS e 15', () => {
    expect(DTA_TRANSIT_BUSINESS_DAYS).toBe(15)
  })

  it('k) os 15 dias vencem a previsao rolante quando o admin aplica o rolling ao LCL', () => {
    const settings = {
      ...DEFAULT_FORECAST_SETTINGS,
      rollingCustoms: {
        ...DEFAULT_FORECAST_SETTINGS.rollingCustoms,
        appliesTo: ['FCL', 'CONSOLIDADO', 'LCL'],
      },
    }
    expect(auto(LCL_DTA, settings)).toBe('2026-08-24')
  })

  it('a previsao nunca fica antes da ETA', () => {
    expect(auto({ ...LCL_DTA, eta: '2026-12-31' })).toBe('2026-12-31')
  })
})

// F17.6: inversa de addBusinessDays, usada pra comparar lead time real
// (Atracação/Chegada -> Recebimento) com a previsão (mesmo calendário).
describe('countBusinessDaysBetween', () => {
  it('sex -> seg = 1 dia útil', () => {
    expect(countBusinessDaysBetween('2026-09-25', '2026-09-28')).toBe(1)
  })

  it('mesma data = 0', () => {
    expect(countBusinessDaysBetween('2026-09-25', '2026-09-25')).toBe(0)
  })

  it('pula feriado de segunda (12/10 - Nossa Senhora Aparecida)', () => {
    expect(countBusinessDaysBetween('2026-10-09', '2026-10-13')).toBe(1)
  })

  it('pula feriado (02/11 - Finados)', () => {
    expect(countBusinessDaysBetween('2026-10-30', '2026-11-03')).toBe(1)
  })

  it('fim antes do início -> null', () => {
    expect(countBusinessDaysBetween('2026-09-28', '2026-09-25')).toBeNull()
  })

  it('data inválida -> null', () => {
    expect(countBusinessDaysBetween('lixo', '2026-09-25')).toBeNull()
    expect(countBusinessDaysBetween('2026-09-25', '')).toBeNull()
  })

  it('propriedade inversa de addBusinessDays (via getAutomaticEstimatedDeliveryDate)', () => {
    const start = '2026-09-21'
    for (let n = 1; n <= 10; n += 1) {
      const end = getAutomaticEstimatedDeliveryDate(start, 'FCL', {
        categoryBusinessDays: { FCL: n },
      })
      expect(countBusinessDaysBetween(start, end)).toBe(n)
    }
  })
})
