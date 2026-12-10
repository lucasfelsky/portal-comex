// Relatorio da sombra (scripts/integrationShadowReport.mjs): o carimbo `at`/`lastAt` do log agora tem segundos
// ('YYYY-MM-DD HH:mm:ss'); documentos antigos tem 'YYYY-MM-DD HH:mm'. O relatorio aceita os DOIS e trabalha em resolucao de
// minuto (rodada = minuto), entao o resultado e' o mesmo. Dados 100% sinteticos (repo publico).
// Arquivo separado de `integrationShadowReport.test.js` de proposito: nao depende de `vite.transformWithEsbuild`.
//
// @vitest-environment node

import { describe, expect, it } from 'vitest'
import { analyzeShadowLog, validateUpdateDoc } from '../../scripts/integrationShadowReport.mjs'

// Quinta 2026-12-10, 10:59 em Brasilia (UTC-3).
const NOW = new Date('2026-12-10T13:59:00Z')

const row = (field, before, after) => ({
  field,
  label: field.toUpperCase(),
  before,
  after,
  deltaDays: ['etd', 'eta'].includes(field) ? Math.round((Date.parse(`${after}T00:00:00Z`) - Date.parse(`${before}T00:00:00Z`)) / 86400000) : null,
  cardKey: field,
  status: 'sombra',
  note: '',
})
const group = (at, rows) => ({ source: 'dbcorp-hub', at, mode: 'sombra', rows })
const doc = (id, groups) => ({
  id,
  data: {
    processId: id,
    pending: true,
    lastAt: groups[groups.length - 1].at,
    seenUpTo: '',
    seenAt: null,
    seenById: '',
    seenByName: '',
    sources: ['dbcorp-hub'],
    groups,
    lastApplied: {},
    diffSignatures: { 'dbcorp-hub': [] },
  },
})
const healthyMeta = {
  outcome: 'gravado',
  hubStatus: 'ok',
  processErrors: 0,
  processErrorCode: null,
  processErrorsTotal: 0,
  processErrorsSince: '2026-12-01 08:03',
  hookPending: false,
  hookPendingDataAsOf: null,
  lastGoodHubSyncedAt: '2026-12-10 10:58:30',
  hubSyncedAt: '2026-12-10 10:58:30',
}

// 3 dias uteis com rodadas de 5 em 5 min (Hub). `suffix` = '' (HH:mm) ou ':30' (HH:mm:ss).
function updates(suffixFor) {
  const at = (stamp, index) => `${stamp}${suffixFor(index)}`
  return [
    doc('proc-sintetico-1', [
      group(at('2026-12-07 09:03', 0), [row('etd', '2026-12-01', '2026-12-03')]),
      group(at('2026-12-08 10:08', 1), [row('eta', '2026-12-20', '2026-12-25')]),
      group(at('2026-12-09 14:13', 2), [row('voyage', 'V1', 'V2')]),
    ]),
    doc('proc-sintetico-2', [
      group(at('2026-12-07 09:08', 3), [row('etd', '2026-12-02', '2026-12-04')]),
      group(at('2026-12-08 10:13', 4), [row('eta', '2026-12-18', '2026-12-19')]),
      group(at('2026-12-09 14:18', 5), [row('eta', '2026-12-19', '2026-12-21')]),
    ]),
  ]
}

const analyze = (list) => analyzeShadowLog({ updates: list, syncMeta: healthyMeta, now: NOW, linkedProcesses: 40 })

describe('relatório da sombra - carimbo com segundos e HH:mm', () => {
  const minutes = analyze(updates(() => ''))
  const seconds = analyze(updates((index) => `:${String(10 + index).padStart(2, '0')}`))
  const mixed = analyze(updates((index) => (index % 2 === 0 ? '' : ':45')))

  it('o log saudável é aceito nos três formatos (só minutos, só segundos, misturado): sem documento malformado', () => {
    for (const analysis of [minutes, seconds, mixed]) {
      expect(analysis.malformed).toEqual([])
      expect(analysis.docsRejectedByFront).toBe(0)
      expect(analysis.criteria.find((item) => item.id === 'docs_malformados').status).toBe('PASS')
    }
  })

  it('a análise é idêntica: janela comercial, grupos por hora, dias úteis, rodadas distintas e período coberto', () => {
    for (const analysis of [seconds, mixed]) {
      expect(analysis.businessDaysWithLog).toBe(minutes.businessDaysWithLog)
      expect(analysis.groupsOutsideWindow).toBe(minutes.groupsOutsideWindow)
      expect(analysis.perHour).toEqual(minutes.perHour)
      expect(analysis.perDay).toEqual(minutes.perDay)
      expect(analysis.totals).toEqual(minutes.totals)
      expect(analysis.verdict).toBe(minutes.verdict)
    }
    // Os segundos nao viram carimbo: o periodo e as rodadas continuam em HH:mm.
    expect(seconds.totals.firstAt).toBe('2026-12-07 09:03')
    expect(seconds.totals.lastAt).toBe('2026-12-09 14:18')
    expect(seconds.totals.distinctRounds).toBe(minutes.totals.distinctRounds)
  })

  it('dedupe por carimbo: duas gravações do mesmo minuto (segundos diferentes) são UMA rodada', () => {
    const sameMinute = analyze([
      doc('proc-sintetico-1', [group('2026-12-09 14:13:05', [row('eta', '2026-12-20', '2026-12-21')])]),
      doc('proc-sintetico-2', [group('2026-12-09 14:13:50', [row('etd', '2026-12-01', '2026-12-02')])]),
    ])
    expect(sameMinute.totals.groups).toBe(2)
    expect(sameMinute.totals.distinctRounds).toBe(1)
  })

  it.each([['2026-12-09 14:13:60'], ['2026-12-09 14:13:7'], ['2026-12-09 14:13:ab'], ['2026-12-09T14:13:05'], ['2026-12-09 14:61:05'], ['2026-12-09 25:13:05']])(
    'carimbo inválido (%s) em lastAt e no grupo é reportado como malformado (códigos fixos, sem valor)',
    (bad) => {
      const data = doc('proc-sintetico-1', [group(bad, [row('eta', '2026-12-20', '2026-12-21')])]).data
      const { reasons } = validateUpdateDoc('proc-sintetico-1', data)
      expect(reasons).toEqual(expect.arrayContaining(['last_at_invalido', 'grupo_at_invalido']))
      expect(JSON.stringify(reasons)).not.toContain(bad)
    }
  )

  it('validateUpdateDoc aceita lastAt e at com segundos ou HH:mm', () => {
    for (const stamp of ['2026-12-09 14:13:05', '2026-12-09 14:13', '2026-12-09 23:59:59']) {
      const { reasons } = validateUpdateDoc('proc-sintetico-1', doc('proc-sintetico-1', [group(stamp, [row('eta', '2026-12-20', '2026-12-21')])]).data)
      expect(reasons).toEqual([])
    }
  })
})
