// Vincular controle histórico a um processo de Chegadas (puro). 100% sintético.
import { describe, expect, it } from 'vitest'
import {
  buildLinkedFromHistoric,
  findLinkedFor,
  hideSupersededHistoric,
  isHistoricControl,
  sameFamily,
  supersededHistoricIds,
} from '../../src/features/controle/controlLink.js'
import { validateControlDraft } from '../../src/features/controle/controlModel.js'
import { makeProcess } from './controlImportSynthetic.js'
import { makeControl } from './controlSynthetic.js'

const historic = (overrides = {}) =>
  makeControl('hist-alfa-sea-901-26', {
    processId: null,
    status: 'historico',
    source: 'planilha',
    sheetName: 'ALFA SEA 901-26',
    processRef: 'ALFA SEA 901-26',
    revision: 1,
    createdAt: 'x',
    createdById: 'u1',
    updatedAt: 'x',
    updatedById: 'u1',
    updatedByName: 'Fulano',
    deadlines: { blApproval: { doneAt: '2026-11-01' } },
    items: [
      { id: 'r2', order: 0, po: 'ALFA SEA 901-26', description: 'RESINA OMEGA', qtyKg: 1000, priceUsd: 2, ncm: '29000000', iiPct: 10, ipiPct: 5, source: 'planilha' },
      { id: 'r3', order: 1, po: 'ALFA SEA 901-26', description: 'SEM PAR', qtyKg: 500, priceUsd: 3, source: 'planilha' },
    ],
    ...overrides,
  })

describe('isHistoricControl / sameFamily', () => {
  it('histórico = sem processo; vinculado não', () => {
    expect(isHistoricControl(historic())).toBe(true)
    expect(isHistoricControl(makeControl('proc-1'))).toBe(false)
  })

  it('família: FCL e Consolidado juntos, LCL e Aéreo juntos, e nunca misturados', () => {
    expect(sameFamily('CONSOLIDADO', 'FCL')).toBe(true)
    expect(sameFamily('FCL', 'CONSOLIDADO')).toBe(true)
    expect(sameFamily('LCL', 'AEREO')).toBe(true)
    expect(sameFamily('FCL', 'LCL')).toBe(false)
    expect(sameFamily('XXX', 'FCL')).toBe(false)
  })
})

describe('buildLinkedFromHistoric', () => {
  const process = makeProcess()

  it('cria o controle do processo: id do processo, andamento, itens casados e valores da aba mantidos', () => {
    const result = buildLinkedFromHistoric(historic(), process)
    expect(result.ok).toBe(true)
    const { control, stats } = result
    expect(control).toMatchObject({ processId: 'proc-1', processRef: 'ALFA SEA 901-26', status: 'andamento', kind: 'FCL', source: 'planilha', sheetName: 'ALFA SEA 901-26' })
    expect(control.items[0]).toMatchObject({ source: 'chegadas', processItemId: 'pi-1', priceUsd: 2, ncm: '29000000', iiPct: 10, ipiPct: 5, qtyKg: 1000, order: 0 })
    expect(control.items[1]).toMatchObject({ source: 'planilha', order: 1, priceUsd: 3 })
    expect(stats).toEqual({ paired: 1, unpaired: 1, processWithoutPair: 0, total: 2 })
    expect(validateControlDraft(control).valid).toBe(true)
  })

  it('não leva campos de banco nem os prazos do histórico; mantém PTAX, tarifas, custos e packing', () => {
    const { control } = buildLinkedFromHistoric(historic(), process)
    for (const key of ['id', 'revision', 'createdAt', 'createdById', 'updatedAt', 'updatedById', 'updatedByName', 'deadlines']) expect(control).not.toHaveProperty(key)
    expect(control.ptax).toEqual(historic().ptax)
    expect(control.tariffs).toEqual(historic().tariffs)
    expect(control.operationalCosts).toEqual(historic().operationalCosts)
    expect(control.packingList).toEqual(historic().packingList)
  })

  it('recusa: não-histórico, sem processo, tipo diferente e referência longa', () => {
    expect(buildLinkedFromHistoric(makeControl('proc-1'), process)).toMatchObject({ ok: false, reason: 'nao-historico' })
    expect(buildLinkedFromHistoric(historic(), null)).toMatchObject({ ok: false, reason: 'sem-processo' })
    expect(buildLinkedFromHistoric(historic(), makeProcess({ category: 'LCL' }))).toMatchObject({ ok: false, reason: 'tipo-diferente' })
    expect(buildLinkedFromHistoric(historic(), makeProcess({ name: 'X'.repeat(121), processNumber: 'X'.repeat(121) }))).toMatchObject({ ok: false, reason: 'referencia-longa' })
  })

  it('consolidado histórico vincula a processo Consolidado e fica CONSOLIDADO', () => {
    const consolidated = historic({ kind: 'CONSOLIDADO' })
    const result = buildLinkedFromHistoric(consolidated, makeProcess({ category: 'CONSOLIDADO' }))
    expect(result.ok).toBe(true)
    expect(result.control.kind).toBe('CONSOLIDADO')
  })
})

describe('histórico substituído some da lista', () => {
  const linked = makeControl('proc-1', { sheetName: 'ALFA SEA 901-26' })

  it('esconde o hist-* quando há vinculado com a mesma aba e mantém os demais', () => {
    const other = historic({ id: 'hist-beta-sea-902-26', sheetName: 'BETA SEA 902-26' })
    const list = [historic(), other, linked, makeControl('proc-2')]
    expect([...supersededHistoricIds(list)]).toEqual(['hist-alfa-sea-901-26'])
    expect(hideSupersededHistoric(list).map((control) => control.id)).toEqual(['hist-beta-sea-902-26', 'proc-1', 'proc-2'])
  })

  it('findLinkedFor acha o vinculado da aba e devolve null sem par', () => {
    expect(findLinkedFor(historic(), [historic(), linked])?.id).toBe('proc-1')
    expect(findLinkedFor(historic(), [historic()])).toBeNull()
    expect(findLinkedFor(historic({ sheetName: null }), [linked])).toBeNull()
  })
})
