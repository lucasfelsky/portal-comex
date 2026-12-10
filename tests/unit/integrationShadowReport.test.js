// Relatorio de validacao do log em sombra (scripts/integrationShadowReport.mjs): funcao PURA, sem Firestore.
// Fixtures 100% SINTETICAS (repo publico): ids `proc-sintetico-*`, navios/DUIMP inventados, datas de dezembro/2026.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { transformWithEsbuild } from 'vite'

// O normalizador do front importa o SDK do cliente: para a paridade basta o modulo sem Firebase configurado.
vi.mock('../../src/lib/firebase', () => ({ firestore: null, isFirebaseConfigured: false }))

import {
  DEFAULT_OPTIONS,
  analyzeConflictSnapshot,
  analyzeShadowLog,
  formatReportMarkdown,
  isRejectedByFrontNormalizer,
  main,
  parseArgs,
  resolveOutputPath,
  shortHash,
  validateUpdateDoc,
} from '../../scripts/integrationShadowReport.mjs'
import { normalizeIntegrationUpdate } from '../../src/services/integrationUpdatesRepository.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..')

// Quinta 2026-12-10, 10:59 em Brasilia (UTC-3). Dias uteis anteriores: qua 09, ter 08, seg 07.
const NOW = new Date('2026-12-10T13:59:00Z')
const SATURDAY = new Date('2026-12-12T15:00:00Z') // sab 12:00
const MONDAY_EARLY = new Date('2026-12-14T10:10:00Z') // seg 07:10

const VESSEL_SECRET = 'NAVIO SINTETICO ALFA'
const DUIMP_SECRET = 'DUIMP-SINT-0001'

const row = (field, before, after, extra = {}) => {
  const isDate = ['etd', 'eta', 'duimpRegisteredAt'].includes(field)
  return {
    field,
    label: field.toUpperCase(),
    before,
    after,
    deltaDays: isDate && before !== '' ? Math.round((Date.parse(`${after.slice(0, 10)}T00:00:00Z`) - Date.parse(`${before.slice(0, 10)}T00:00:00Z`)) / 86400000) : null,
    cardKey: field,
    status: 'sombra',
    note: '',
    ...extra,
  }
}
const group = (at, rows, mode = 'sombra') => ({ source: 'dbcorp-hub', at, mode, rows })
const doc = (id, groups, extra = {}) => ({
  id,
  data: {
    processId: id,
    pending: true,
    lastAt: groups.length > 0 ? groups[groups.length - 1].at : '2026-12-09 14:13',
    seenUpTo: '',
    seenAt: null,
    seenById: '',
    seenByName: '',
    sources: ['dbcorp-hub'],
    groups,
    lastApplied: {},
    diffSignatures: { 'dbcorp-hub': [] },
    ...extra,
  },
})

const healthyMeta = (extra = {}) => ({
  outcome: 'gravado',
  hubStatus: 'ok',
  processErrors: 0,
  processErrorCode: null,
  processErrorsTotal: 0,
  processErrorsSince: '2026-12-01 08:03',
  hookPending: false,
  hookPendingDataAsOf: null,
  processesLinked: 3,
  processesUpdated: 2,
  processesConflicted: 1,
  lastGoodHubSyncedAt: '2026-12-10 10:58:30',
  hubSyncedAt: '2026-12-10 10:58:30',
  checkedAt: { toMillis: () => Date.parse('2026-12-10T13:58:40Z') },
  syncedAt: { seconds: Date.parse('2026-12-10T13:58:40Z') / 1000 },
  ...extra,
})

// 3 dias uteis (seg-qua), varias rodadas por dia a cada 5 min, 3 processos.
function healthyUpdates() {
  return [
    doc('proc-sintetico-1', [
      group('2026-12-07 09:03', [row('etd', '2026-12-01', '2026-12-03'), row('eta', '2026-12-20', '2026-12-22')]),
      group('2026-12-08 10:08', [row('eta', '2026-12-20', '2026-12-25')]),
      group('2026-12-09 14:13', [row('vesselName', 'NAVIO A', VESSEL_SECRET), row('voyage', 'V1', 'V2')]),
    ]),
    doc('proc-sintetico-2', [
      group('2026-12-07 09:08', [row('duimpNumber', '', DUIMP_SECRET), row('duimpRegisteredAt', '', '2026-12-05T00:00')]),
      group('2026-12-08 10:13', [row('etd', '2026-12-02', '2026-12-04')]),
      group('2026-12-09 14:18', [row('eta', '2026-12-18', '2026-12-19')]),
    ]),
    doc('proc-sintetico-3', [
      group('2026-12-07 09:13', [row('eta', '2026-12-21', '2026-12-23')]),
      group('2026-12-09 14:23', [row('etd', '2026-12-03', '2026-12-04', { status: 'editado_a_mao', note: 'não aplicado (editado à mão)' })]),
    ]),
  ]
}

const analyze = (overrides = {}) =>
  analyzeShadowLog({ updates: healthyUpdates(), syncMeta: healthyMeta(), now: NOW, linkedProcesses: 40, ...overrides })

const criterionOf = (analysis, id) => analysis.criteria.find((item) => item.id === id)

describe('analyzeShadowLog - caso PRONTO', () => {
  it('log saudavel de 3 dias uteis, sem erro, Hub atual: todos os criterios PASS e veredito PRONTO', () => {
    const analysis = analyze()
    expect(analysis.criteria.map((item) => [item.id, item.status])).toEqual([
      ['dias_uteis_com_log', 'PASS'],
      ['grupo_por_dia_util', 'PASS'],
      ['docs_malformados', 'PASS'],
      ['process_errors', 'PASS'],
      ['deltas_implausiveis', 'PASS'],
      ['oscilacao', 'PASS'],
      ['hub_nao_parado', 'PASS'],
    ])
    expect(analysis.verdict).toBe('PRONTO')
    expect(analysis.verdictText).toBe("PRONTO PARA 'aplicar'")
    expect(analysis.businessDaysWithLog).toBe(3)
    expect(analysis.referenceDay).toBe('2026-12-09')
    expect(analysis.generatedAt).toBe('2026-12-10 10:59')
  })

  it('contagens: processos, grupos, linhas, rodadas, por campo e por status', () => {
    const analysis = analyze()
    expect(analysis.totals).toMatchObject({
      processesWithLog: 3,
      linkedProcesses: 40,
      pendingDocs: 3,
      groups: 8,
      rows: 11,
      distinctRounds: 8,
      firstAt: '2026-12-07 09:03',
      lastAt: '2026-12-09 14:23',
    })
    expect(analysis.rows.byStatus).toEqual({ sombra: 10, editado_a_mao: 1 })
    expect(analysis.rows.byMode).toEqual({ sombra: 8 })
    expect(analysis.rows.byField.etd).toMatchObject({ total: 3, sombra: 2, editado_a_mao: 1 })
    expect(analysis.rows.byField.eta.total).toBe(4)
    expect(analysis.manualEdits).toMatchObject({ rows: 1, docs: 1, docsWithTwoOrMoreFields: 0 })
    expect(analysis.manualEdits.rowShare).toBeCloseTo(1 / 11)
  })

  it('por dia e por hora, com intervalo entre rodadas', () => {
    const analysis = analyze()
    expect(analysis.perDay.map((day) => [day.day, day.businessDay, day.groups, day.rounds, day.processes])).toEqual([
      ['2026-12-07', true, 3, 3, 3],
      ['2026-12-08', true, 2, 2, 2],
      ['2026-12-09', true, 3, 3, 3],
    ])
    // 09:03, 09:08, 09:13 -> intervalos de 5 min
    expect(analysis.perDay[0]).toMatchObject({ medianGapMin: 5, maxGapMin: 5 })
    expect(analysis.perHour).toEqual([
      { hour: '09', groups: 3, rounds: 3 },
      { hour: '10', groups: 2, rounds: 2 },
      { hour: '14', groups: 3, rounds: 3 },
    ])
    expect(analysis.groupsOutsideWindow).toBe(0)
  })

  it('histograma de deltaDays so conta linhas de data; sem valor de campo no resultado', () => {
    const analysis = analyze()
    expect(analysis.deltaHistogram['1..7']).toBeGreaterThan(0)
    expect(Object.values(analysis.deltaHistogram).reduce((sum, count) => sum + count, 0)).toBe(11)
  })

  it('meta: Timestamps em varios formatos, contadores e idade do Hub', () => {
    const { meta } = analyze()
    expect(meta).toMatchObject({
      present: true,
      outcome: 'gravado',
      hubStatus: 'ok',
      processErrors: 0,
      hookPending: false,
      processesLinked: 3,
      processesConflicted: 1,
      lastGoodHubSyncedAt: '2026-12-10 10:58',
      checkedAt: '2026-12-10 10:58',
      hubAgeMinutes: 1,
      inBusinessHours: true,
    })
  })
})

describe('analyzeShadowLog - NAO PRONTO por cada criterio', () => {
  it('dias uteis insuficientes (parametro --days)', () => {
    expect(criterionOf(analyze({ options: { minBusinessDays: 4 } }), 'dias_uteis_com_log')).toMatchObject({ status: 'FAIL', value: 3 })
    const two = healthyUpdates().map((entry) => ({ id: entry.id, data: { ...entry.data, groups: entry.data.groups.filter((item) => !item.at.startsWith('2026-12-09')) } }))
    const analysis = analyze({ updates: two })
    expect(criterionOf(analysis, 'dias_uteis_com_log').status).toBe('FAIL')
    expect(analysis.verdict).toBe('NAO_PRONTO')
  })

  it('log vazio: NAO PRONTO (sem dias, sem grupo)', () => {
    const analysis = analyze({ updates: [] })
    expect(analysis.verdict).toBe('NAO_PRONTO')
    expect(criterionOf(analysis, 'dias_uteis_com_log').status).toBe('FAIL')
    expect(criterionOf(analysis, 'grupo_por_dia_util').status).toBe('FAIL')
  })

  it('dia util sem nenhum grupo no meio do periodo', () => {
    const noTuesday = healthyUpdates().map((entry) => ({ id: entry.id, data: { ...entry.data, groups: entry.data.groups.filter((item) => !item.at.startsWith('2026-12-08')) } }))
    const analysis = analyze({ updates: noTuesday })
    expect(criterionOf(analysis, 'grupo_por_dia_util')).toMatchObject({ status: 'FAIL', value: 1 })
    expect(analysis.missingBusinessDays).toEqual(['2026-12-08'])
  })

  it('feriado nao conta como dia util faltante; fim de semana tambem nao', () => {
    const noTuesday = healthyUpdates().map((entry) => ({ id: entry.id, data: { ...entry.data, groups: entry.data.groups.filter((item) => !item.at.startsWith('2026-12-08')) } }))
    const analysis = analyze({ updates: noTuesday, options: { holidays: ['2026-12-08'], minBusinessDays: 2 } })
    expect(criterionOf(analysis, 'grupo_por_dia_util').status).toBe('PASS')
  })

  it('o dia de hoje so entra na exigencia depois de fechar a janela (18:10)', () => {
    const closed = analyze({ now: new Date('2026-12-10T21:30:00Z'), syncMeta: healthyMeta({ lastGoodHubSyncedAt: '2026-12-10 18:08:10' }) })
    expect(closed.referenceDay).toBe('2026-12-10')
    expect(criterionOf(closed, 'grupo_por_dia_util').status).toBe('FAIL') // hoje (qui) sem grupo
    expect(closed.missingBusinessDays).toEqual(['2026-12-10'])
  })

  it('documentos malformados (inclui os que o normalizador do front rejeitaria)', () => {
    const bad = [
      ...healthyUpdates(),
      { id: 'proc-sintetico-x', data: null },
      { id: '', data: { groups: [] } },
      { id: 'proc-sintetico-y', data: { processId: 'proc-sintetico-y', pending: 'sim', lastAt: 'ontem', groups: 'nao-e-lista' } },
      doc('proc-sintetico-z', [group('2026-12-09 14:13', [{ field: 'campo_inexistente', before: 1, after: 2, deltaDays: 1.5, status: 'qualquer' }], 'turbo')]),
    ]
    const analysis = analyze({ updates: bad })
    expect(criterionOf(analysis, 'docs_malformados')).toMatchObject({ status: 'FAIL', value: 4 })
    expect(analysis.docsRejectedByFront).toBe(2)
    const reasons = Object.fromEntries(analysis.malformed.map((item) => [item.processHash, item.reasons]))
    expect(reasons[shortHash('proc-sintetico-x')]).toEqual(['doc_nao_objeto'])
    expect(reasons[shortHash('proc-sintetico-y')]).toEqual(expect.arrayContaining(['pending_invalido', 'last_at_invalido', 'groups_nao_lista']))
    expect(reasons[shortHash('proc-sintetico-z')]).toEqual(
      expect.arrayContaining(['grupo_modo_invalido', 'linha_campo_desconhecido', 'linha_valor_invalido', 'linha_delta_invalido', 'linha_status_invalido'])
    )
  })

  it('documento acima do teto 20x20 e id diferente do processId sao malformados', () => {
    const many = Array.from({ length: 21 }, (_, index) => group(`2026-12-09 14:${String(index).padStart(2, '0')}`, [row('eta', '2026-12-20', `2026-12-${String(21 + (index % 5)).padStart(2, '0')}`)]))
    const analysis = analyze({ updates: [...healthyUpdates(), doc('proc-sintetico-w', many, { processId: 'outro-id' })] })
    expect(analysis.malformed[0].reasons).toEqual(expect.arrayContaining(['groups_acima_do_teto', 'process_id_diferente']))
  })

  describe('processErrors no periodo (historico do meta)', () => {
    const errors = (meta, options) => criterionOf(analyze({ syncMeta: healthyMeta(meta), options }), 'process_errors')

    it('janela de 3 dias uteis (seg 07 a qua 09) sem erro, contador cobrindo a janela: PASS', () => {
      expect(errors({})).toMatchObject({ status: 'PASS', indeterminate: false, value: 'total=0' })
    })

    it('erro na ultima rodada ou hookPending: FAIL definitivo', () => {
      expect(errors({ processErrors: 2, processErrorCode: 'unavailable' })).toMatchObject({ status: 'FAIL', indeterminate: false })
      expect(errors({ hookPending: true })).toMatchObject({ status: 'FAIL', indeterminate: false })
    })

    it('erro RECENTE (dentro da janela): FAIL, mesmo com a ultima rodada limpa', () => {
      const result = errors({ processErrorsTotal: 2, lastProcessErrorAt: '2026-12-08 10:03' })
      expect(result).toMatchObject({ status: 'FAIL', indeterminate: false })
      expect(result.detail).toContain('2026-12-07')
      const sameDayAsStart = errors({ processErrorsTotal: 1, lastProcessErrorAt: '2026-12-07 07:03' })
      expect(sameDayAsStart.status).toBe('FAIL')
    })

    it('erro ANTIGO, fora da janela: PASS', () => {
      const result = errors({ processErrorsTotal: 2, lastProcessErrorAt: '2026-12-04 10:03' })
      expect(result).toMatchObject({ status: 'PASS', indeterminate: false })
      expect(result.value).toContain('fora da janela')
    })

    it('a janela segue o --days: com 5 dias uteis o mesmo erro de 12-04 entra na janela', () => {
      const result = errors({ processErrorsTotal: 2, lastProcessErrorAt: '2026-12-04 10:03' }, { minBusinessDays: 5 })
      expect(result).toMatchObject({ status: 'FAIL', indeterminate: false })
    })

    it('meta SEM os campos novos (funcao antiga no ar): indeterminado = FAIL, veredito NAO PRONTO com o motivo', () => {
      const meta = healthyMeta()
      delete meta.processErrorsTotal
      delete meta.processErrorsSince
      const analysis = analyze({ syncMeta: meta })
      const result = criterionOf(analysis, 'process_errors')
      expect(result).toMatchObject({ status: 'FAIL', indeterminate: true, value: 'indeterminado' })
      expect(analysis.verdict).toBe('NAO_PRONTO')
      expect(analysis.verdictReasons.join('\n')).toMatch(/INDETERMINADO.*processErrorsTotal/)
      expect(formatReportMarkdown(analysis)).toContain('FAIL (indeterminado)')
      // --process-errors 0 so' complementa: nao transforma indeterminado em PASS.
      const complemented = analyze({ syncMeta: meta, options: { processErrorsInPeriod: 0 } })
      expect(criterionOf(complemented, 'process_errors')).toMatchObject({ status: 'FAIL', indeterminate: true })
    })

    it('contador iniciado depois do comeco da janela: indeterminado', () => {
      expect(errors({ processErrorsSince: '2026-12-09 08:03' })).toMatchObject({ status: 'FAIL', indeterminate: true })
      expect(errors({ processErrorsSince: null })).toMatchObject({ status: 'FAIL', indeterminate: true })
    })

    it('contador > 0 sem lastProcessErrorAt: indeterminado', () => {
      expect(errors({ processErrorsTotal: 3 })).toMatchObject({ status: 'FAIL', indeterminate: true })
    })

    it('soma informada dos logs complementa: > 0 reprova, 0 mantem PASS; sem meta: indeterminado', () => {
      expect(errors({}, { processErrorsInPeriod: 1 })).toMatchObject({ status: 'FAIL', indeterminate: false })
      expect(errors({}, { processErrorsInPeriod: 0 }).status).toBe('PASS')
      expect(criterionOf(analyze({ syncMeta: null }), 'process_errors')).toMatchObject({ status: 'FAIL', indeterminate: true })
    })

    it('valores do meta fora do formato (contador negativo, carimbo livre) nao passam', () => {
      expect(errors({ processErrorsTotal: -1 })).toMatchObject({ status: 'FAIL', indeterminate: true })
      expect(errors({ processErrorsTotal: 1, lastProcessErrorAt: 'NAVIO SINTETICO' })).toMatchObject({ status: 'FAIL', indeterminate: true })
    })
  })

  it('delta implausivel (> 60 dias), ETA antes do ETD, data fora de 2020-2030: FAIL; explicada por hash: PASS', () => {
    const delta = doc('proc-sintetico-d', [group('2026-12-09 14:13', [row('eta', '2026-12-20', '2027-03-30')])])
    const analysis = analyze({ updates: [...healthyUpdates(), delta] })
    expect(criterionOf(analysis, 'deltas_implausiveis')).toMatchObject({ status: 'FAIL', value: 1 })
    expect(analysis.anomalies[0]).toMatchObject({ kind: 'delta_implausivel', processHash: shortHash('proc-sintetico-d'), field: 'eta', deltaDays: 100, explained: false })

    const explained = analyze({ updates: [...healthyUpdates(), delta], options: { explained: [shortHash('proc-sintetico-d').toUpperCase()] } })
    expect(criterionOf(explained, 'deltas_implausiveis').status).toBe('PASS')
    expect(explained.anomalies[0].explained).toBe(true)

    const inverted = doc('proc-sintetico-e', [group('2026-12-09 14:13', [row('etd', '2026-12-01', '2026-12-30'), row('eta', '2026-12-20', '2026-12-25')])])
    const invertedAnalysis = analyze({ updates: [...healthyUpdates(), inverted] })
    expect(invertedAnalysis.anomalies.map((item) => item.kind)).toEqual(['eta_antes_do_etd'])

    const farYear = doc('proc-sintetico-f', [group('2026-12-09 14:13', [row('eta', '2026-12-20', '2035-12-20', { deltaDays: 1 })])])
    expect(analyze({ updates: [...healthyUpdates(), farYear] }).anomalies.map((item) => item.kind)).toEqual(['data_fora_do_intervalo'])

    const invalid = doc('proc-sintetico-g', [group('2026-12-09 14:13', [row('eta', '2026-12-20', '2026-02-31', { deltaDays: null })])])
    expect(analyze({ updates: [...healthyUpdates(), invalid] }).anomalies.map((item) => item.kind)).toEqual(['data_invalida'])
  })

  it('limite exato: |delta| = 60 nao e implausivel', () => {
    const edge = doc('proc-sintetico-h', [group('2026-12-09 14:13', [row('eta', '2026-12-20', '2027-02-18')])])
    expect(row('eta', '2026-12-20', '2027-02-18').deltaDays).toBe(60)
    expect(criterionOf(analyze({ updates: [...healthyUpdates(), edge] }), 'deltas_implausiveis').status).toBe('PASS')
  })

  describe('oscilacao (A -> B -> A)', () => {
    // N docs estaveis (1 campo cada) + 1 doc que oscila em `eta`.
    const stable = (count) => Array.from({ length: count }, (_, index) => doc(`proc-sintetico-s${index}`, [group('2026-12-08 10:08', [row('eta', '2026-12-20', '2026-12-22')])]))
    const sombraOscillation = doc('proc-sintetico-o', [
      group('2026-12-07 09:03', [row('eta', '2026-12-20', '2026-12-22')]),
      group('2026-12-08 10:08', [row('eta', '2026-12-20', '2026-12-24')]),
      group('2026-12-09 14:13', [row('eta', '2026-12-20', '2026-12-22')]), // diff P->B voltou depois de uma excursao
    ])
    const aplicarOscillation = doc('proc-sintetico-p', [
      group('2026-12-07 09:03', [row('eta', '2026-12-20', '2026-12-22', { status: 'aplicado' })], 'aplicar'),
      group('2026-12-09 14:13', [row('eta', '2026-12-22', '2026-12-20', { status: 'aplicado' })], 'aplicar'), // B -> P
    ])

    it('1 de 3 campos oscilando (33%): FAIL', () => {
      const analysis = analyze({ updates: [...healthyUpdates(), sombraOscillation] })
      expect(analysis.oscillation).toMatchObject({ oscillatingPairs: 1 })
      expect(criterionOf(analysis, 'oscilacao').status).toBe('FAIL')
      expect(analysis.oscillation.examples).toEqual([{ processHash: shortHash('proc-sintetico-o'), field: 'eta' }])
    })

    it('em modo aplicar: voltar ao valor anterior tambem conta', () => {
      const analysis = analyze({ updates: [...healthyUpdates(), aplicarOscillation] })
      expect(analysis.oscillation.oscillatingPairs).toBe(1)
    })

    it('1 em 100 campos (1%) passa; 3 em 100 (3%) reprova (limiar 2%)', () => {
      const base = stable(97)
      const one = analyze({ updates: [...healthyUpdates(), ...base.slice(0, 85), sombraOscillation] })
      // 3 docs saudaveis (6 campos distintos por doc somados) + 85 estaveis + 1 oscilante
      const ratio = one.oscillation.oscillatingPairs / one.oscillation.fieldPairs
      expect(ratio).toBeLessThan(0.02)
      expect(criterionOf(one, 'oscilacao').status).toBe('PASS')

      const three = analyze({
        updates: [
          ...healthyUpdates(),
          ...base.slice(0, 60),
          sombraOscillation,
          doc('proc-sintetico-o2', sombraOscillation.data.groups),
          doc('proc-sintetico-o3', sombraOscillation.data.groups),
        ],
      })
      expect(three.oscillation.oscillatingPairs).toBe(3)
      expect(three.oscillation.ratio).toBeGreaterThan(0.02)
      expect(criterionOf(three, 'oscilacao').status).toBe('FAIL')
    })

    it('mudancas em sequencia sem volta (P->B, depois P->C) nao sao oscilacao', () => {
      const progressive = doc('proc-sintetico-q', [
        group('2026-12-07 09:03', [row('eta', '2026-12-20', '2026-12-22')]),
        group('2026-12-08 10:08', [row('eta', '2026-12-20', '2026-12-24')]),
        group('2026-12-09 14:13', [row('eta', '2026-12-20', '2026-12-26')]),
      ])
      expect(analyze({ updates: [progressive] }).oscillation.oscillatingPairs).toBe(0)
    })
  })

  describe('Hub parado', () => {
    it('em horario comercial com o dataAsOf de 3 h atras: FAIL', () => {
      const analysis = analyze({ syncMeta: healthyMeta({ lastGoodHubSyncedAt: '2026-12-10 07:58:30' }) })
      expect(criterionOf(analysis, 'hub_nao_parado')).toMatchObject({ status: 'FAIL', value: '181 min' })
    })

    it('limiar: 30 min passa, 31 reprova (parametro hubStaleMinutes)', () => {
      expect(criterionOf(analyze({ syncMeta: healthyMeta({ lastGoodHubSyncedAt: '2026-12-10 10:29:00' }) }), 'hub_nao_parado').status).toBe('PASS')
      expect(criterionOf(analyze({ syncMeta: healthyMeta({ lastGoodHubSyncedAt: '2026-12-10 10:28:00' }) }), 'hub_nao_parado').status).toBe('FAIL')
    })

    it('fim de semana: a referencia e o fim da janela de sexta; dado de sexta 18:08 passa, de sexta 12:00 reprova', () => {
      expect(criterionOf(analyze({ now: SATURDAY, syncMeta: healthyMeta({ lastGoodHubSyncedAt: '2026-12-11 18:08:00' }) }), 'hub_nao_parado').status).toBe('PASS')
      expect(criterionOf(analyze({ now: SATURDAY, syncMeta: healthyMeta({ lastGoodHubSyncedAt: '2026-12-11 12:00:00' }) }), 'hub_nao_parado').status).toBe('FAIL')
    })

    it('abertura da janela: segunda 07:10 com dado de sexta 18:08 passa (carencia), sem inflar a idade', () => {
      const analysis = analyze({ now: MONDAY_EARLY, syncMeta: healthyMeta({ lastGoodHubSyncedAt: '2026-12-11 18:08:00' }) })
      expect(criterionOf(analysis, 'hub_nao_parado').status).toBe('PASS')
      expect(analysis.meta.inBusinessHours).toBe(false)
    })

    it('sem meta ou sem carimbo: FAIL', () => {
      expect(criterionOf(analyze({ syncMeta: null }), 'hub_nao_parado').status).toBe('FAIL')
      expect(criterionOf(analyze({ syncMeta: healthyMeta({ lastGoodHubSyncedAt: '', hubSyncedAt: '' }) }), 'hub_nao_parado')).toMatchObject({ status: 'FAIL', value: 'desconhecida' })
    })
  })
})

describe('analyzeShadowLog - teto 20x20, status e janela', () => {
  it('processo com 20 grupos esta no teto; 16+ conta como proximo', () => {
    const groups = (count) => Array.from({ length: count }, (_, index) => group(`2026-12-09 ${String(8 + Math.floor(index / 12)).padStart(2, '0')}:${String((index % 12) * 5).padStart(2, '0')}`, [row('eta', '2026-12-20', `2026-12-${String(21 + (index % 6)).padStart(2, '0')}`)]))
    const analysis = analyze({ updates: [doc('proc-sintetico-1', groups(20)), doc('proc-sintetico-2', groups(16)), doc('proc-sintetico-3', groups(3))] })
    expect(analysis.groupSize).toMatchObject({ maxGroupsInDoc: 20, docsAtGroupCap: 1, docsNearGroupCap: 2, groupCap: 20, rowCap: 20 })
  })

  it('grupo com muitas linhas e contado no histograma; linha no teto de 20 e sinalizada', () => {
    const rows = Array.from({ length: 20 }, () => row('eta', '2026-12-20', '2026-12-21'))
    const analysis = analyze({ updates: [doc('proc-sintetico-1', [group('2026-12-09 14:13', rows), group('2026-12-09 14:18', [row('etd', '2026-12-01', '2026-12-02')])])] })
    expect(analysis.groupSize).toMatchObject({ maxRowsInGroup: 20, groupsAtRowCap: 1, rowsPerGroupHistogram: { 20: 1, 1: 1 } })
  })

  it('2+ campos editados a mao no mesmo processo e status desconhecido virando (outro)', () => {
    const manual = doc('proc-sintetico-m', [
      group('2026-12-09 14:13', [
        row('etd', '2026-12-01', '2026-12-02', { status: 'editado_a_mao' }),
        row('eta', '2026-12-20', '2026-12-21', { status: 'editado_a_mao' }),
        row('voyage', 'V1', 'V2', { status: 'valor-real-secreto' }),
      ]),
    ])
    const analysis = analyze({ updates: [manual] })
    expect(analysis.manualEdits).toMatchObject({ rows: 2, docs: 1, docsWithTwoOrMoreFields: 1 })
    expect(analysis.rows.byStatus['(outro)']).toBe(1)
    expect(JSON.stringify(analysis)).not.toContain('valor-real-secreto')
  })

  it('grupos fora da janela comercial ou em fim de semana sao contados a parte', () => {
    const off = doc('proc-sintetico-n', [group('2026-12-12 10:00', [row('eta', '2026-12-20', '2026-12-21')]), group('2026-12-09 19:30', [row('etd', '2026-12-01', '2026-12-02')])])
    const analysis = analyze({ updates: [...healthyUpdates(), off] })
    expect(analysis.groupsOutsideWindow).toBe(2)
    expect(analysis.perDay.find((day) => day.day === '2026-12-12').businessDay).toBe(false)
    expect(analysis.businessDaysWithLog).toBe(3)
  })

  it('entrada vazia ou lixo nao lanca', () => {
    expect(() => analyzeShadowLog()).not.toThrow()
    expect(analyzeShadowLog().verdict).toBe('NAO_PRONTO')
    expect(() => analyzeShadowLog({ updates: [null, undefined, { id: 'x' }, { data: 1 }], syncMeta: 'texto', now: 'ontem' })).not.toThrow()
  })
})

describe('formatReportMarkdown - privacidade', () => {
  it('nao imprime valor de campo nem id de processo; so contagens, hashes e deltas', () => {
    const updates = [
      ...healthyUpdates(),
      doc('proc-sintetico-d', [group('2026-12-09 14:13', [row('eta', '2026-12-20', '2027-03-30'), row('vesselName', VESSEL_SECRET, 'OUTRO NAVIO SINT')])]),
      { id: 'proc-sintetico-bad', data: { groups: 'x', processId: 'proc-sintetico-bad', pending: null } },
    ]
    const text = formatReportMarkdown(analyze({ updates }))

    for (const secret of [VESSEL_SECRET, DUIMP_SECRET, 'OUTRO NAVIO SINT', 'NAVIO A', 'proc-sintetico', '2027-03-30', '2026-12-20']) {
      expect(text).not.toContain(secret)
    }
    expect(text).toContain(shortHash('proc-sintetico-d'))
    expect(text).toContain('delta_implausivel')
    expect(text).toContain("NÃO PRONTO PARA 'aplicar'")
    expect(text).toMatch(/## Veredito/)
    expect(text).toMatch(/\| PASS \|/)
    expect(text).toMatch(/\| FAIL \|/)
  })

  it('caso PRONTO tem o texto do veredito e todos os criterios com limiar', () => {
    const text = formatReportMarkdown(analyze())
    expect(text).toContain("## Veredito: PRONTO PARA 'aplicar'")
    expect(text).not.toContain('FAIL')
    for (const label of ['Dias úteis com log', 'Documentos malformados', 'Hub não parado']) expect(text).toContain(label)
    expect(text).toContain('>= 3')
    expect(text).toContain('< 2%')
  })

  it('hookPendingDataAsOf nunca sai cru: data valida e reconstruida, texto livre vira "inválido"', () => {
    const show = (value) => formatReportMarkdown(analyze({ syncMeta: healthyMeta({ hookPending: true, hookPendingDataAsOf: value }) }))
    expect(show('2026-12-09 14:13:20')).toContain('hookPending: true desde 2026-12-09 14:13')
    const trailing = show('2026-12-09 14:13 NAVIO SINTETICO ALFA')
    expect(trailing).not.toContain('NAVIO SINTETICO')
    expect(trailing).toContain('desde 2026-12-09 14:13')
    const free = show('NAVIO SINTETICO ALFA 4321')
    expect(free).not.toContain('NAVIO SINTETICO')
    expect(free).toContain('desde inválido')
    expect(show(null)).not.toMatch(/hookPending: true desde/)
  })

  it('o codigo do meta so sai se tiver formato seguro (mensagem livre vira vazio)', () => {
    const text = formatReportMarkdown(analyze({ syncMeta: healthyMeta({ processErrors: 1, processErrorCode: 'Falha com NAVIO SINTETICO ALFA' }) }))
    expect(text).not.toContain('NAVIO SINTETICO ALFA')
  })
})

describe('paridade com o normalizador do front', () => {
  const samples = [
    ['proc-sintetico-1', { groups: [] }],
    ['proc-sintetico-1', {}],
    ['', { groups: [] }],
    ['   ', { groups: [] }],
    ['proc-sintetico-1', null],
    ['proc-sintetico-1', undefined],
    ['proc-sintetico-1', []],
    ['proc-sintetico-1', 'texto'],
    ['proc-sintetico-1', { groups: 'x', pending: 'y' }],
    [undefined, { groups: [] }],
  ]
  it.each(samples)('id %j / dado %j', (id, data) => {
    expect(isRejectedByFrontNormalizer(id, data)).toBe(normalizeIntegrationUpdate(id, data) === null)
    expect(validateUpdateDoc(id, data).frontRejected).toBe(normalizeIntegrationUpdate(id, data) === null)
  })
})

describe('CLI: argumentos, --out fora do repo e somente leitura', () => {
  it('parseArgs: valores validos e erros', () => {
    expect(parseArgs(['--days', '5', '--explained', 'ab12cd34, EF56', '--holidays', '2026-12-25', '--process-errors', '0'])).toMatchObject({
      options: { minBusinessDays: 5, explained: ['ab12cd34', 'EF56'], holidays: ['2026-12-25'], processErrorsInPeriod: 0 },
      out: null,
      project: 'sq-comex-updates-3d22f',
    })
    for (const bad of [['--days', '0'], ['--days', 'x'], ['--holidays', '2026-02-31'], ['--process-errors', '-1'], ['--out'], ['--nada']]) {
      expect(() => parseArgs(bad)).toThrow()
    }
  })

  it('resolveOutputPath recusa caminho dentro do repositorio (relativo, absoluto, subpasta nova, .. que volta)', () => {
    expect(() => resolveOutputPath('relatorio.md', ROOT)).toThrow(/repositório/)
    expect(() => resolveOutputPath(path.join(ROOT, 'docs', 'novo', 'r.md'), ROOT)).toThrow(/repositório/)
    expect(() => resolveOutputPath(path.join(ROOT, 'scripts', '..', 'x.md'), ROOT)).toThrow(/repositório/)
    expect(() => resolveOutputPath('', ROOT)).toThrow()
  })

  it('resolveOutputPath: pasta chamada `..foo` DENTRO do repositorio e recusada; `..foo` FORA dele e aceita', () => {
    expect(() => resolveOutputPath(path.join(ROOT, '..foo', 'r.md'), ROOT)).toThrow(/repositório/)
    expect(() => resolveOutputPath(path.join(ROOT, '..', 'x.md').replace(/x\.md$/, '') + path.basename(ROOT) + path.sep + '..bar' + path.sep + 'r.md', ROOT)).toThrow(/repositório/)
    const outsideDotted = path.join(path.dirname(ROOT), '..foo', 'r.md')
    expect(resolveOutputPath(outsideDotted, ROOT)).toBe(path.resolve(outsideDotted))
  })

  it('resolveOutputPath aceita caminho fora do repositorio', () => {
    const outside = path.join(os.tmpdir(), 'sombra-relatorio-teste', 'r.md')
    expect(resolveOutputPath(outside, ROOT)).toBe(path.resolve(outside))
    const sibling = path.join(path.dirname(ROOT), `${path.basename(ROOT)}-outro`, 'r.md')
    expect(resolveOutputPath(sibling, ROOT)).toBe(path.resolve(sibling))
  })

  it('main com --out dentro do repositorio sai 2 sem ler o Firestore nem criar arquivo', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const target = path.join(ROOT, 'relatorio-sombra-teste.md')
    expect(await main(['--out', target])).toBe(2)
    expect(fs.existsSync(target)).toBe(false)
    expect(await main(['--days', '0'])).toBe(2)
    error.mockRestore()
  })

  describe('main: codigos de saida e falhas inesperadas', () => {
    const quiet = () => ({
      log: vi.spyOn(console, 'log').mockImplementation(() => {}),
      error: vi.spyOn(console, 'error').mockImplementation(() => {}),
    })
    const readHealthy = async () => ({ updates: healthyUpdates(), syncMeta: healthyMeta(), linkedProcesses: 40, conflicts: null })

    it('PRONTO sai 0 e NAO PRONTO sai 1', async () => {
      const spies = quiet()
      expect(await main([], { read: readHealthy, now: () => NOW })).toBe(0)
      expect(await main(['--days', '9'], { read: readHealthy, now: () => NOW })).toBe(1)
      spies.log.mockRestore()
      spies.error.mockRestore()
    })

    it('falha na leitura sai 3 com mensagem curta (sem objeto de erro)', async () => {
      const spies = quiet()
      const read = async () => {
        throw Object.assign(new Error('credencial ausente em C:\\segredo\\chave.json'), { code: 'sem-credencial' })
      }
      expect(await main([], { read, now: () => NOW })).toBe(3)
      expect(spies.error.mock.calls[0][0]).toContain('sem-credencial')
      expect(spies.log).not.toHaveBeenCalled()
      spies.log.mockRestore()
      spies.error.mockRestore()
    })

    it('crash inesperado depois da leitura sai 3, sem stack e sem mensagem (que pode ter dado)', async () => {
      const spies = quiet()
      const now = () => {
        throw new Error('quebrou com NAVIO SINTETICO ALFA 4321')
      }
      expect(await main([], { read: readHealthy, now })).toBe(3)
      const printed = JSON.stringify([...spies.error.mock.calls, ...spies.log.mock.calls])
      expect(printed).not.toContain('NAVIO SINTETICO')
      expect(printed).not.toContain('at ')
      spies.log.mockRestore()
      spies.error.mockRestore()
    })

    it('--out fora do repo grava o arquivo; falha ao gravar tambem sai 3', async () => {
      const spies = quiet()
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sombra-'))
      const target = path.join(dir, 'sub', 'r.md')
      expect(await main(['--out', target], { read: readHealthy, now: () => NOW })).toBe(0)
      expect(fs.readFileSync(target, 'utf8')).toContain("PRONTO PARA 'aplicar'")
      // destino que e' um diretorio existente: a gravacao falha
      expect(await main(['--out', dir], { read: readHealthy, now: () => NOW })).toBe(3)
      fs.rmSync(dir, { recursive: true, force: true })
      spies.log.mockRestore()
      spies.error.mockRestore()
    })
  })

  describe('analyzeConflictSnapshot (snapshot de conflito, so contagens)', () => {
    const hint = (id, itemIds) => ({ id, data: { shipment: { items: itemIds.map((itemId) => ({ itemId })) } } })
    const item = (id, row, active = true) => ({ id, data: { row: { itemId: id, ...row }, active } })

    it('conta processos com conflito, por campo e com 2+ campos; ignora item inativo e vinculo sem item', () => {
      const result = analyzeConflictSnapshot({
        hints: [
          hint('proc-sintetico-1', ['990001', 990002]), // conflito de ETA
          hint('proc-sintetico-2', ['990003', '990004']), // ETD e ETA em conflito
          hint('proc-sintetico-3', ['990005', '990006']), // consistentes
          hint('proc-sintetico-4', ['990007', '990008']), // o 2o item esta inativo: sem conflito
          hint('proc-sintetico-5', ['990009', '990010']), // navio e DUIMP diferentes
          { id: 'proc-sintetico-6', data: { shipment: { items: [] } } },
        ],
        items: [
          item('990001', { eta: '2026-12-20', etd: '2026-12-01' }),
          item('990002', { eta: '2026-12-22', etd: '2026-12-01' }),
          item('990003', { eta: '2026-12-20', etd: '2026-12-01' }),
          item('990004', { eta: '2026-12-25', etd: '2026-12-03' }),
          item('990005', { eta: '2026-12-20' }),
          item('990006', { eta: '2026-12-20' }),
          item('990007', { eta: '2026-12-20' }),
          item('990008', { eta: '2027-01-30' }, false),
          item('990009', { vesselRaw: 'NAVIO SINTETICO ALFA (V1)', diNumber: 'DUIMP-SINT-0001', diDate: '2026-12-05' }),
          item('990010', { vesselRaw: 'NAVIO SINTETICO BETA (V2)', diNumber: 'DUIMP-SINT-0002', diDate: '2026-12-05' }),
        ],
      })
      expect(result).toEqual({
        linkedProcesses: 5,
        processesWithConflict: 3,
        processesWithTwoOrMoreConflicts: 2,
        byGroup: { etd: 1, eta: 2, vessel: 1, di: 1 },
      })
      expect(JSON.stringify(result)).not.toMatch(/NAVIO|DUIMP|proc-sintetico|99000/)
    })

    it('entrada vazia ou lixo nao lanca; o relatorio mostra o snapshot ou "indisponivel"', () => {
      expect(analyzeConflictSnapshot()).toMatchObject({ linkedProcesses: 0, processesWithConflict: 0 })
      expect(() => analyzeConflictSnapshot({ hints: [null, { id: 1 }], items: [undefined, { id: 'x', data: 3 }] })).not.toThrow()
      const withSnapshot = formatReportMarkdown(analyze({ conflicts: { linkedProcesses: 5, processesWithConflict: 3, processesWithTwoOrMoreConflicts: 2, byGroup: { etd: 1, eta: 2, vessel: 1, di: 1 } } }))
      expect(withSnapshot).toContain('com algum campo em conflito: 3')
      expect(withSnapshot).toContain('ETA 2')
      expect(formatReportMarkdown(analyze())).toContain('Indisponível')
    })
  })

  // ---- Guard de leitura-so: qualquer API de escrita do Firestore, em QUALQUER posicao (cadeia em varias linhas,
  // colchetes, desestruturacao, import), depois de tirar os comentarios com o tokenizador do esbuild. O script nao tem
  // excecao nenhuma (Maps/Sets sao montados por construcao, o hash usa `hash()` de uma chamada).
  const WRITE_NAMES = 'set|update|delete|create|add|commit|batch|bulkWriter|recursiveDelete|runTransaction|writeBatch'
  const WRITE_PATTERNS = [
    ['membro', new RegExp(String.raw`\.\s*(?:${WRITE_NAMES})\b`)],
    ['colchetes', new RegExp(String.raw`\[\s*['"` + '`' + String.raw`](?:${WRITE_NAMES})['"` + '`' + String.raw`]\s*\]`)],
    ['desestruturacao', new RegExp(String.raw`[{,]\s*(?:${WRITE_NAMES})\s*[:,}=]`)],
    ['identificador', /\b(?:runTransaction|writeBatch|WriteBatch|bulkWriter|recursiveDelete|FieldValue|serverTimestamp|setDoc|updateDoc|deleteDoc|addDoc)\b/],
  ]
  async function findWriteApis(raw) {
    const { code } = await transformWithEsbuild(raw, 'amostra.mjs', { loader: 'js', legalComments: 'none', charset: 'utf8' })
    return WRITE_PATTERNS.filter(([, pattern]) => pattern.test(code)).map(([name]) => name)
  }
  const scriptSource = fs.readFileSync(path.join(ROOT, 'scripts', 'integrationShadowReport.mjs'), 'utf8')

  it('o script nunca escreve no Firestore: nenhuma API de escrita em posicao alguma, sem excecao', async () => {
    expect(await findWriteApis(scriptSource)).toEqual([])
    const { code } = await transformWithEsbuild(scriptSource, 'integrationShadowReport.mjs', { loader: 'js', legalComments: 'none' })
    // Toda colecao lida vem de constante (nenhum nome literal) e o acesso e' `.get()`.
    const collections = [...code.matchAll(/\.collection\(([^)]*)\)/g)].map((match) => match[1])
    expect(collections.length).toBeGreaterThanOrEqual(4)
    for (const argument of collections) expect(argument).toMatch(/^[A-Z_]+$/)
    expect(code).toMatch(/\.collection\(UPDATES_COLLECTION\)\.get\(\)/)
    expect(code).not.toMatch(/toISOString/)
  })

  describe('o guard reprova cada forma de escrita (testes negativos)', () => {
    const samples = {
      'db.doc(...).set': "db.doc('a/b').set({ x: 1 })",
      'cadeia em varias linhas': "await db\n  .collection('lit')\n  .doc()\n  .set({ x: 1 })",
      'set com espaco/quebra antes do parentese': "ref.set\n  ({ x: 1 })",
      'ref["set"](...)': "ref['set']({ x: 1 })",
      'ref[`set`]': 'ref[`set`]({ x: 1 })',
      'desestruturacao { set }': 'const { set } = ref\nset({ x: 1 })',
      'chave set: de um ref': 'const api = { set: ref.set }',
      '.update': 'await ref.update({ x: 1 })',
      '.delete': 'await ref.delete()',
      '.add': "await db.collection('c').add({ x: 1 })",
      '.create': 'await ref.create({ x: 1 })',
      '.commit': 'await batch.commit()',
      '.batch()': 'const b = db.batch()',
      'writeBatch': 'const b = writeBatch(db)',
      'runTransaction': 'await db.runTransaction(async (t) => t.get(ref))',
      'bulkWriter': 'const w = db.bulkWriter()',
      'recursiveDelete': 'await db.recursiveDelete(ref)',
      'optional chaining ?.set': 'ref?.set({ x: 1 })',
      'FieldValue': "const v = FieldValue.increment(1)",
      'setDoc (SDK web)': 'await setDoc(ref, {})',
      'Set/Map mutavel tambem reprova': 'const seen = new Set()\nseen.add(1)',
    }
    for (const [label, sample] of Object.entries(samples)) {
      it(`reprova ${label}`, async () => {
        expect((await findWriteApis(sample)).length).toBeGreaterThan(0)
      })
    }

    it('nao reprova leitura nem codigo comum; comentario com .set( nao conta', async () => {
      expect(await findWriteApis("const snap = await db.collection(UPDATES_COLLECTION).get()\nconst n = (await db.collection(X).count().get()).data().count")).toEqual([])
      expect(await findWriteApis("const m = new Map([['a', 1]])\nconst s = [...new Set([1, 2])]\nconst h = hash('sha256', 'x', 'hex')")).toEqual([])
      expect(await findWriteApis("// ref.set({})\n/* batch.commit() */\nconst a = 1")).toEqual([])
    })
  })

  it('nem src/ nem functions/ importam o script (e o guard do ERP nao varre scripts/)', () => {
    const walk = (dir) =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : walk(full)
        return [full]
      })
    const offenders = [...walk(path.join(ROOT, 'src')), ...walk(path.join(ROOT, 'functions', 'src')), path.join(ROOT, 'functions', 'index.js')]
      .filter((file) => /integrationShadowReport/.test(fs.readFileSync(file, 'utf8')))
    expect(offenders).toEqual([])
    const guard = fs.readFileSync(path.join(ROOT, 'tests', 'unit', 'erpReadOnlyGuard.test.js'), 'utf8')
    expect(guard).not.toMatch(/['"`/]scripts['"`/]/)
  })

  it('opcoes padrao documentadas: 3 dias uteis, 2% e 60 dias', () => {
    expect(DEFAULT_OPTIONS).toMatchObject({ minBusinessDays: 3, oscillationMaxRatio: 0.02, implausibleDeltaDays: 60, minYear: 2020, maxYear: 2030 })
  })
})
