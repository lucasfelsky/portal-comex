// Aviso "Atualizacoes": gravador generico (diff puro + transacao com db injetado). Dados 100% sinteticos.
//
// @vitest-environment node

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  FIRST_CONTACT_NOTE,
  INTEGRATION_FIELDS,
  INTEGRATION_MAX_GROUPS,
  INTEGRATION_MAX_ROWS,
  MANUAL_EDIT_NOTE,
  applyIntegrationChanges,
  dayDeltaBetween,
  diffProcessFields,
} from '../../functions/src/integrations/applyIntegrationChanges.js'
import { hasUpdatedEta } from '../../src/features/processes/processListShared.js'

const here = dirname(fileURLToPath(import.meta.url))

const PROCESS_ID = 'proc-1'

function baseProcess(overrides = {}) {
  return {
    name: 'Processo sintético',
    forwarderName: 'agente-exemplo',
    etd: '2099-01-05',
    eta: '2099-02-10',
    vesselName: 'OMEGA STAR',
    voyage: 'V.123',
    duimpNumber: '',
    duimpRegisteredAt: '',
    etaOriginal: '2099-02-01',
    collectionScheduledAt: '2099-03-01T09:00',
    collectionWindows: [{ start: '2099-03-01T09:00' }],
    updatedById: 'uid-humano',
    updatedByName: 'Pessoa Exemplo',
    ...overrides,
  }
}

// Firestore falso em memoria: `runTransaction` com leitura e escrita adiadas para o commit.
function createFakeDb(initial = {}) {
  const store = new Map(Object.entries(initial))
  const writes = []
  const db = {
    store,
    writes,
    collection: (name) => ({ doc: (id) => ({ path: `${name}/${id}` }) }),
    async runTransaction(callback) {
      const staged = []
      const transaction = {
        async get(ref) {
          const data = store.get(ref.path)
          return { exists: data !== undefined, data: () => (data === undefined ? undefined : structuredClone(data)) }
        },
        update(ref, patch) {
          staged.push({ kind: 'update', path: ref.path, data: patch })
        },
        set(ref, data) {
          staged.push({ kind: 'set', path: ref.path, data })
        },
      }
      const result = await callback(transaction)
      for (const write of staged) {
        if (write.kind === 'update') store.set(write.path, { ...store.get(write.path), ...write.data })
        else store.set(write.path, structuredClone(write.data))
        writes.push({ kind: write.kind, path: write.path })
      }
      return result
    },
  }
  return db
}

const serverTimestamp = () => 'SERVER_TS'

function run(db, overrides = {}) {
  return applyIntegrationChanges({
    db,
    sourceId: 'dbcorp-hub',
    processId: PROCESS_ID,
    values: { eta: '2099-02-17' },
    at: '2099-01-15 08:58',
    mode: 'aplicar',
    // Estes testes cobrem o aplicador SEM a protecao do primeiro contato (comportamento por campo com/sem base); a
    // protecao (default de producao) tem o proprio describe, com `runProtected`.
    protectFirstContact: false,
    serverTimestamp,
    ...overrides,
  })
}

// Default de producao do modo 'aplicar': protecao do primeiro contato ligada.
function runProtected(db, overrides = {}) {
  return run(db, { protectFirstContact: true, ...overrides })
}

const processPath = `processes/${PROCESS_ID}`
const updatePath = `integrationUpdates/${PROCESS_ID}`

describe('dayDeltaBetween - aritmética de texto', () => {
  it('conta dias civis, com sinal', () => {
    expect(dayDeltaBetween('2099-02-10', '2099-02-17')).toBe(7)
    expect(dayDeltaBetween('2099-02-17', '2099-02-10')).toBe(-7)
    expect(dayDeltaBetween('2099-02-10', '2099-02-10')).toBe(0)
  })

  it('atravessa mês, ano e fevereiro bissexto e comum', () => {
    expect(dayDeltaBetween('2099-01-31', '2099-02-01')).toBe(1)
    expect(dayDeltaBetween('2096-02-28', '2096-03-01')).toBe(2)
    expect(dayDeltaBetween('2099-02-28', '2099-03-01')).toBe(1)
    expect(dayDeltaBetween('2098-12-31', '2099-01-01')).toBe(1)
    expect(dayDeltaBetween('2099-01-01', '2100-01-01')).toBe(365)
    expect(dayDeltaBetween('2096-01-01', '2097-01-01')).toBe(366)
    expect(dayDeltaBetween('2099-03-29', '2099-03-31')).toBe(2)
  })

  it('aceita data com hora e devolve null para texto inválido', () => {
    expect(dayDeltaBetween('2099-02-10T14:30', '2099-02-12T00:00')).toBe(2)
    expect(dayDeltaBetween('', '2099-02-12')).toBeNull()
    expect(dayDeltaBetween('2099-02-31', '2099-03-01')).toBeNull()
    expect(dayDeltaBetween('abc', 'def')).toBeNull()
  })
})

describe('diffProcessFields', () => {
  it('compara com o valor ATUAL do processo e calcula o delta em dias', () => {
    const { rows, patch } = diffProcessFields(baseProcess(), { etd: '2099-01-02', eta: '2099-02-17' }, {})
    expect(patch).toEqual({ etd: '2099-01-02', eta: '2099-02-17' })
    expect(rows).toEqual([
      { field: 'etd', label: 'ETD', before: '2099-01-05', after: '2099-01-02', deltaDays: -3, cardKey: 'etd', status: 'aplicar', note: '' },
      { field: 'eta', label: 'ETA', before: '2099-02-10', after: '2099-02-17', deltaDays: 7, cardKey: 'eta', status: 'aplicar', note: '' },
    ])
  })

  it('valor igual ao do processo não gera linha; valor vazio da fonte nunca apaga', () => {
    const { rows, patch } = diffProcessFields(baseProcess(), { etd: '2099-01-05', eta: '', vesselName: '', duimpNumber: undefined }, {})
    expect(rows).toEqual([])
    expect(patch).toEqual({})
  })

  it('formatos equivalentes de navio, DUIMP e hora da DUIMP não geram linha', () => {
    const process = baseProcess({ vesselName: 'OMEGA STAR', voyage: 'V.123', duimpNumber: '99/123456-0', duimpRegisteredAt: '2099-01-22T14:30' })
    const { rows } = diffProcessFields(
      process,
      { vesselName: 'omega star', voyage: 'v.123', duimpNumber: '99 123456 0', duimpRegisteredAt: '2099-01-22T00:00' },
      {}
    )
    expect(rows).toEqual([])
  })

  it('navio com a viagem dentro do nome (voyage vazio) é equivalente ao par nome + viagem', () => {
    const process = baseProcess({ vesselName: 'OMEGA STAR / V.123', voyage: '' })
    expect(diffProcessFields(process, { vesselName: 'OMEGA STAR', voyage: 'V.123' }, {}).rows).toEqual([])
  })

  it('navio novo grava nome e viagem; DUIMP nova preserva a hora já informada quando só o dia muda', () => {
    const process = baseProcess({ duimpNumber: '99/123456-0', duimpRegisteredAt: '2099-01-22T14:30' })
    const { rows, patch } = diffProcessFields(
      process,
      { vesselName: 'ALFA WAVE', voyage: 'V.9', duimpRegisteredAt: '2099-01-25T00:00' },
      {}
    )
    expect(patch).toEqual({ vesselName: 'ALFA WAVE', voyage: 'V.9', duimpRegisteredAt: '2099-01-25T14:30' })
    expect(rows.find((row) => row.field === 'duimpRegisteredAt')).toMatchObject({ before: '2099-01-22T14:30', deltaDays: 3, cardKey: 'duimp' })
    expect(rows.find((row) => row.field === 'vesselName')).toMatchObject({ deltaDays: null, cardKey: 'vessel' })
  })

  it('campo editado à mão depois da última aplicação NÃO entra no patch e vira linha "editado à mão"', () => {
    const process = baseProcess({ eta: '2099-02-12' })
    const { rows, patch } = diffProcessFields(process, { eta: '2099-02-17', etd: '2099-01-02' }, { lastApplied: { eta: '2099-02-10' } })
    expect(patch).toEqual({ etd: '2099-01-02' })
    const manual = rows.find((row) => row.field === 'eta')
    expect(manual).toMatchObject({ before: '2099-02-12', after: '2099-02-17', deltaDays: 5, status: 'editado_a_mao', note: MANUAL_EDIT_NOTE })
    expect(MANUAL_EDIT_NOTE).toBe('não aplicado (editado à mão)')
  })

  it('processo igual ao último valor aplicado continua recebendo; campo sem registro em lastApplied também', () => {
    const process = baseProcess({ eta: '2099-02-10' })
    expect(diffProcessFields(process, { eta: '2099-02-17' }, { lastApplied: { eta: '2099-02-10' } }).patch).toEqual({ eta: '2099-02-17' })
    expect(diffProcessFields(process, { eta: '2099-02-17' }, { lastApplied: { etd: '2000-01-01' } }).patch).toEqual({ eta: '2099-02-17' })
    expect(diffProcessFields(process, { eta: '2099-02-17' }, undefined).patch).toEqual({ eta: '2099-02-17' })
  })

  it('só mexe nos campos da lista permitida', () => {
    expect(INTEGRATION_FIELDS).toEqual(['etd', 'eta', 'vesselName', 'voyage', 'duimpNumber', 'duimpRegisteredAt'])
    const { patch } = diffProcessFields(baseProcess(), { etaOriginal: '2000-01-01', collectionWindows: [], status: 'x', eta: '2099-02-17' }, {})
    expect(Object.keys(patch)).toEqual(['eta'])
  })
})

describe('applyIntegrationChanges - modo aplicar', () => {
  it('grava o que mudou no processo com autor sintético e atualiza o log no mesmo commit', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    const result = await run(db, { values: { eta: '2099-02-17', etd: '2099-01-05' } })
    expect(result).toEqual({ outcome: 'aplicado', changes: 1, notApplied: 0 })

    const process = db.store.get(processPath)
    expect(process.eta).toBe('2099-02-17')
    expect(process.updatedById).toBe('integracao:dbcorp-hub')
    expect(process.updatedByName).toBe('ADMB Hub')
    expect(process.updatedAt).toBe('SERVER_TS')
    // Nada além do campo mudado e do autor: dual schema e etaOriginal intactos.
    expect(process.etaOriginal).toBe('2099-02-01')
    expect(process.collectionScheduledAt).toBe('2099-03-01T09:00')
    expect(process.collectionWindows).toEqual([{ start: '2099-03-01T09:00' }])
    expect(process.etd).toBe('2099-01-05')

    expect(db.store.get(updatePath)).toEqual({
      processId: PROCESS_ID,
      pending: true,
      lastAt: '2099-01-15 08:58',
      seenUpTo: '',
      seenAt: null,
      seenById: '',
      seenByName: '',
      sources: ['dbcorp-hub'],
      groups: [
        {
          source: 'dbcorp-hub',
          at: '2099-01-15 08:58',
          mode: 'aplicar',
          rows: [{ field: 'eta', label: 'ETA', before: '2099-02-10', after: '2099-02-17', deltaDays: 7, cardKey: 'eta', status: 'aplicado', note: '' }],
        },
      ],
      lastApplied: { eta: '2099-02-17' },
      diffSignatures: { 'dbcorp-hub': [] },
    })
    expect(db.writes.map((write) => write.path).sort()).toEqual([processPath, updatePath].sort())
  })

  it('o autor gravado nunca é um uid real (sentinela integracao:*)', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    await run(db)
    const { updatedById } = db.store.get(processPath)
    expect(updatedById).toMatch(/^integracao:/)
    expect(updatedById).not.toBe('uid-humano')
  })

  it('em modo aplicar o autor e exatamente a sentinela integracao:dbcorp-hub, mesmo com um uid real no processo, e o log fica com lastAt em texto', async () => {
    const db = createFakeDb({ [processPath]: baseProcess({ updatedById: 'uid-real-0001', updatedByName: 'Pessoa Real' }) })
    await run(db, { values: { eta: '2099-02-17', vesselName: 'OMEGA STAR II' } })
    const process = db.store.get(processPath)
    expect(process.updatedById).toBe('integracao:dbcorp-hub')
    expect(process.updatedByName).toBe('ADMB Hub')
    expect(JSON.stringify(process)).not.toContain('uid-real-0001')
    const log = db.store.get(updatePath)
    expect(typeof log.lastAt).toBe('string')
    expect(log.lastAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    expect(log.groups.at(-1).mode).toBe('aplicar')
  })

  it('idempotente: a 2ª chamada com os mesmos valores acha 0 mudanças e não escreve nada', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    await run(db)
    const writesAfterFirst = db.writes.length
    const snapshot = structuredClone([...db.store.entries()])
    const second = await run(db, { at: '2099-01-15 09:10' })
    expect(second).toEqual({ outcome: 'sem_mudanca', changes: 0, notApplied: 0 })
    expect(db.writes).toHaveLength(writesAfterFirst)
    expect([...db.store.entries()]).toEqual(snapshot)
  })

  it('edição manual depois da aplicação é respeitada: só avisa, não sobrescreve, e não repete o aviso', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    await run(db)
    db.store.set(processPath, { ...db.store.get(processPath), eta: '2099-02-20', updatedById: 'uid-humano' })

    const result = await run(db, { values: { eta: '2099-02-25' }, at: '2099-01-16 10:00' })
    expect(result).toEqual({ outcome: 'aplicado', changes: 0, notApplied: 1 })
    expect(db.store.get(processPath).eta).toBe('2099-02-20')
    expect(db.store.get(processPath).updatedById).toBe('uid-humano')

    const update = db.store.get(updatePath)
    expect(update.pending).toBe(true)
    expect(update.lastAt).toBe('2099-01-16 10:00')
    expect(update.lastApplied).toEqual({ eta: '2099-02-17' })
    expect(update.groups.at(-1).rows).toEqual([
      { field: 'eta', label: 'ETA', before: '2099-02-20', after: '2099-02-25', deltaDays: 5, cardKey: 'eta', status: 'editado_a_mao', note: MANUAL_EDIT_NOTE },
    ])

    const again = await run(db, { values: { eta: '2099-02-25' }, at: '2099-01-16 10:05' })
    expect(again).toEqual({ outcome: 'sem_mudanca', changes: 0, notApplied: 0 })
    expect(db.store.get(updatePath).groups).toHaveLength(2)
  })

  it('preserva o "visto" anterior e volta a pending: true com aviso novo', async () => {
    const db = createFakeDb({
      [processPath]: baseProcess(),
      [updatePath]: {
        processId: PROCESS_ID,
        pending: false,
        lastAt: '2099-01-10 08:00',
        seenUpTo: '2099-01-10 08:00',
        seenAt: 'TS_VISTO',
        seenById: 'uid-admin',
        seenByName: 'Admin Exemplo',
        sources: ['dbcorp-hub'],
        groups: [],
        lastApplied: {},
      },
    })
    await run(db)
    const update = db.store.get(updatePath)
    expect(update).toMatchObject({ pending: true, lastAt: '2099-01-15 08:58', seenUpTo: '2099-01-10 08:00', seenAt: 'TS_VISTO', seenById: 'uid-admin', seenByName: 'Admin Exemplo' })
    expect(update.sources).toEqual(['dbcorp-hub'])
  })
})

describe('applyIntegrationChanges - modo sombra', () => {
  it('grava só o log: o processo não é tocado e lastApplied não avança', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    const before = structuredClone(db.store.get(processPath))
    const result = await run(db, { mode: 'sombra' })
    expect(result).toEqual({ outcome: 'sombra', changes: 1, notApplied: 0 })

    expect(db.store.get(processPath)).toEqual(before)
    expect(db.writes.map((write) => write.path)).toEqual([updatePath])
    const update = db.store.get(updatePath)
    expect(update.lastApplied).toEqual({})
    expect(update.groups[0]).toMatchObject({ mode: 'sombra', rows: [{ field: 'eta', before: '2099-02-10', after: '2099-02-17', status: 'sombra' }] })
  })

  it('é o modo padrão quando mode não é informado', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    const result = await applyIntegrationChanges({
      db,
      sourceId: 'dbcorp-hub',
      processId: PROCESS_ID,
      values: { eta: '2099-02-17' },
      at: '2099-01-15 08:58',
      serverTimestamp,
    })
    expect(result.outcome).toBe('sombra')
    expect(db.writes.map((write) => write.path)).toEqual([updatePath])
  })

  it('repetir a mesma rodada em sombra não duplica o log', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    await run(db, { mode: 'sombra' })
    const second = await run(db, { mode: 'sombra', at: '2099-01-15 09:10' })
    expect(second).toEqual({ outcome: 'sem_mudanca', changes: 0, notApplied: 0 })
    expect(db.store.get(updatePath).groups).toHaveLength(1)
    expect(db.writes.every((write) => write.path === updatePath)).toBe(true)
  })

  it('valor novo diferente em sombra gera novo grupo, ainda sem tocar o processo', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    await run(db, { mode: 'sombra' })
    await run(db, { mode: 'sombra', values: { eta: '2099-02-24' }, at: '2099-01-15 11:00' })
    expect(db.store.get(updatePath).groups).toHaveLength(2)
    expect(db.store.get(processPath).eta).toBe('2099-02-10')
    expect(db.writes.every((write) => write.path === updatePath)).toBe(true)
  })
})

describe('applyIntegrationChanges - idempotência com vários campos', () => {
  const rounds = async (db, count, overrides) => {
    for (let index = 0; index < count; index += 1) {
      await run(db, { ...overrides, at: `2099-01-15 09:${String(10 + index).padStart(2, '0')}` })
    }
  }

  it('sombra: valores estáveis em 2 campos pendentes não criam grupo novo nem mexem em pending', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    const values = { eta: '2099-02-17', etd: '2099-01-02' }
    await run(db, { mode: 'sombra', values })
    expect(db.store.get(updatePath).groups).toHaveLength(1)
    expect(db.store.get(updatePath).groups[0].rows.map((row) => row.field)).toEqual(['etd', 'eta'])

    // O admin marca como visto; as rodadas seguintes com o mesmo diff não podem reacender o aviso.
    db.store.set(updatePath, { ...db.store.get(updatePath), pending: false, seenUpTo: '2099-01-15 08:58' })
    const writesBefore = db.writes.length
    for (let index = 0; index < 6; index += 1) {
      const result = await run(db, { mode: 'sombra', values, at: `2099-01-15 09:${String(10 + index).padStart(2, '0')}` })
      expect(result).toEqual({ outcome: 'sem_mudanca', changes: 0, notApplied: 0 })
    }
    expect(db.writes).toHaveLength(writesBefore)
    expect(db.store.get(updatePath)).toMatchObject({ pending: false, lastAt: '2099-01-15 08:58' })
    expect(db.store.get(updatePath).groups).toHaveLength(1)
  })

  it('sombra: mudança real de UM dos campos gera exatamente 1 grupo novo, só com a linha nova', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    await run(db, { mode: 'sombra', values: { eta: '2099-02-17', etd: '2099-01-02' } })
    await rounds(db, 3, { mode: 'sombra', values: { eta: '2099-02-17', etd: '2099-01-02' } })
    expect(db.store.get(updatePath).groups).toHaveLength(1)

    await run(db, { mode: 'sombra', values: { eta: '2099-02-24', etd: '2099-01-02' }, at: '2099-01-15 12:00' })
    const { groups } = db.store.get(updatePath)
    expect(groups).toHaveLength(2)
    expect(groups[1].rows).toEqual([expect.objectContaining({ field: 'eta', after: '2099-02-24', status: 'sombra' })])

    await rounds(db, 4, { mode: 'sombra', values: { eta: '2099-02-24', etd: '2099-01-02' } })
    expect(db.store.get(updatePath).groups).toHaveLength(2)
    expect(db.store.get(processPath).eta).toBe('2099-02-10')
  })

  it('sombra: diff que esvazia ou encolhe não grava grupo nem pending; o que volta depois é registrado de novo', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    await run(db, { mode: 'sombra', values: { eta: '2099-02-17', etd: '2099-01-02' } })
    db.store.set(updatePath, { ...db.store.get(updatePath), pending: false })

    // Hub volta ao valor do processo no ETA: sobra só o ETD (conhecido).
    const shrunk = await run(db, { mode: 'sombra', values: { eta: '2099-02-10', etd: '2099-01-02' }, at: '2099-01-15 10:00' })
    expect(shrunk.outcome).toBe('sem_mudanca')
    expect(db.store.get(updatePath).pending).toBe(false)
    expect(db.store.get(updatePath).groups).toHaveLength(1)

    // Diff vazio.
    expect((await run(db, { mode: 'sombra', values: { eta: '2099-02-10', etd: '2099-01-05' }, at: '2099-01-15 10:05' })).outcome).toBe('sem_mudanca')
    expect(db.store.get(updatePath).pending).toBe(false)

    // O ETA divergente volta: vira grupo novo.
    await run(db, { mode: 'sombra', values: { eta: '2099-02-17' }, at: '2099-01-15 10:10' })
    expect(db.store.get(updatePath).groups).toHaveLength(2)
    expect(db.store.get(updatePath).pending).toBe(true)
  })

  it('aplicar: linha "editado à mão" não reaparece depois que OUTRO campo é aplicado', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    await run(db, { values: { eta: '2099-02-17' } })
    db.store.set(processPath, { ...db.store.get(processPath), eta: '2099-02-20', updatedById: 'uid-humano' })

    await run(db, { values: { eta: '2099-02-25' }, at: '2099-01-16 10:00' })
    expect(db.store.get(updatePath).groups).toHaveLength(2)

    // ETD muda no Hub: 1 grupo novo, só com o ETD aplicado (o ETA manual já era conhecido).
    await run(db, { values: { eta: '2099-02-25', etd: '2099-01-02' }, at: '2099-01-16 10:05' })
    const { groups } = db.store.get(updatePath)
    expect(groups).toHaveLength(3)
    expect(groups[2].rows).toEqual([expect.objectContaining({ field: 'etd', status: 'aplicado' })])

    for (let index = 0; index < 5; index += 1) {
      const result = await run(db, { values: { eta: '2099-02-25', etd: '2099-01-02' }, at: `2099-01-16 11:0${index}` })
      expect(result).toEqual({ outcome: 'sem_mudanca', changes: 0, notApplied: 0 })
    }
    expect(db.store.get(updatePath).groups).toHaveLength(3)
    expect(db.store.get(processPath)).toMatchObject({ eta: '2099-02-20', etd: '2099-01-02' })
  })

  it('aplicar: 2 campos aplicados e repetidos N vezes = 1 grupo', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    await rounds(db, 6, { values: { eta: '2099-02-17', etd: '2099-01-02' } })
    expect(db.store.get(updatePath).groups).toHaveLength(1)
    expect(db.store.get(updatePath).groups[0].rows).toHaveLength(2)
  })
})

describe('primeiro contato (protectFirstContact) - respeita o valor do Portal e so avisa', () => {
  const HUB = { etd: '2099-01-05', eta: '2099-02-17', duimpNumber: '99/123456-0', duimpRegisteredAt: '2099-01-22T00:00' }

  it('diff puro: igual so grava a base; vazio aplica; diferente e mantido (linha editado_a_mao) e vira base = valor do Hub', () => {
    const { rows, patch, baseline } = diffProcessFields(baseProcess(), HUB, { protectFirstContact: true })
    expect(patch).toEqual({ duimpNumber: '99/123456-0', duimpRegisteredAt: '2099-01-22T00:00' })
    expect(rows.map((row) => [row.field, row.status, row.note])).toEqual([
      ['eta', 'editado_a_mao', FIRST_CONTACT_NOTE],
      ['duimpNumber', 'aplicar', ''],
      ['duimpRegisteredAt', 'aplicar', ''],
    ])
    expect(rows[0]).toMatchObject({ before: '2099-02-10', after: '2099-02-17' })
    // etd igual: base = valor atual do Portal; eta mantido: base = valor do Hub (a linha do duimp vira base ao aplicar).
    expect(baseline).toEqual({ etd: '2099-01-05', eta: '2099-02-17' })
  })

  it('sem a opcao o diff puro segue como antes (so a transacao em aplicar a liga) e baseline vem vazio', () => {
    const { rows, patch, baseline } = diffProcessFields(baseProcess(), HUB, {})
    expect(patch.eta).toBe('2099-02-17')
    expect(rows.every((row) => row.status === 'aplicar')).toBe(true)
    expect(baseline).toEqual({})
  })

  it('pares andam juntos: DUIMP com numero diferente mantem tambem a data; navio diferente mantem a viagem', () => {
    const duimp = diffProcessFields(baseProcess({ duimpNumber: '99/000001-0' }), HUB, { protectFirstContact: true })
    expect(duimp.patch).toEqual({})
    expect(duimp.rows.filter((row) => row.field.startsWith('duimp')).map((row) => [row.status, row.note])).toEqual([
      ['editado_a_mao', FIRST_CONTACT_NOTE],
      ['editado_a_mao', FIRST_CONTACT_NOTE],
    ])
    const vessel = diffProcessFields(baseProcess({ vesselName: 'ALFA STAR', voyage: '' }), { vesselName: 'OMEGA STAR', voyage: 'V.123' }, { protectFirstContact: true })
    expect(vessel.patch).toEqual({})
    expect(vessel.rows.map((row) => row.field)).toEqual(['vesselName', 'voyage'])
    expect(vessel.baseline).toEqual({ vesselName: 'OMEGA STAR', voyage: 'V.123' })
  })

  it('campo com base ja gravada segue a regra normal, sem nota de primeiro contato', () => {
    const { rows, patch } = diffProcessFields(baseProcess(), { eta: '2099-02-17' }, { protectFirstContact: true, lastApplied: { eta: '2099-02-10' } })
    expect(patch).toEqual({ eta: '2099-02-17' })
    expect(rows[0].note).toBe('')
  })

  describe('par atomico fora do primeiro contato (meia edicao manual trava o par inteiro)', () => {
    const applied = { vesselName: 'OMEGA STAR', voyage: 'V.123', duimpNumber: '99/000001-0', duimpRegisteredAt: '2099-01-20T10:00' }
    const lastApplied = { ...applied }
    const held = (rows) => rows.map((row) => [row.field, row.status, row.note])

    it('viagem editada a mao: o navio novo tambem nao aplica (MANUAL_EDIT_NOTE), patch vazio, base intacta', () => {
      const process = baseProcess({ ...applied, voyage: 'V.HUMANA' })
      const { rows, patch, baseline } = diffProcessFields(process, { vesselName: 'ALFA STAR', voyage: 'V.9' }, { protectFirstContact: true, lastApplied })
      expect(patch).toEqual({})
      expect(baseline).toEqual({})
      expect(held(rows)).toEqual([
        ['vesselName', 'editado_a_mao', MANUAL_EDIT_NOTE],
        ['voyage', 'editado_a_mao', MANUAL_EDIT_NOTE],
      ])
    })

    it('par incompleto: so o nº da DUIMP vem e a data esta editada a mao -> o nº nao aplica; sem edicao -> aplica', () => {
      const locked = diffProcessFields(baseProcess({ ...applied, duimpRegisteredAt: '2099-01-21T08:00' }), { duimpNumber: '99/000002-0' }, { protectFirstContact: true, lastApplied })
      expect(locked.patch).toEqual({})
      expect(held(locked.rows)).toEqual([['duimpNumber', 'editado_a_mao', MANUAL_EDIT_NOTE]])

      const free = diffProcessFields(baseProcess(applied), { duimpNumber: '99/000002-0' }, { protectFirstContact: true, lastApplied })
      expect(free.patch).toEqual({ duimpNumber: '99/000002-0' })
    })

    it('sem protectFirstContact (sombra) nada muda: so a metade editada fica como editado_a_mao, a outra segue "aplicar"', () => {
      const process = baseProcess({ ...applied, voyage: 'V.HUMANA' })
      const { rows, patch } = diffProcessFields(process, { vesselName: 'ALFA STAR', voyage: 'V.9' }, { lastApplied })
      expect(patch).toEqual({ vesselName: 'ALFA STAR' })
      expect(held(rows)).toEqual([
        ['vesselName', 'aplicar', ''],
        ['voyage', 'editado_a_mao', MANUAL_EDIT_NOTE],
      ])
    })

    it('metade sem edicao nao trava; o outro par continua independente', () => {
      const process = baseProcess({ ...applied, duimpNumber: '99/000009-0' }) // so' a DUIMP editada
      const { patch } = diffProcessFields(process, { vesselName: 'ALFA STAR', voyage: 'V.9', duimpNumber: '99/000002-0', duimpRegisteredAt: '2099-02-01' }, { protectFirstContact: true, lastApplied })
      expect(patch).toEqual({ vesselName: 'ALFA STAR', voyage: 'V.9' })
    })
  })

  it('transacao: grava so o que o Portal tinha vazio, mantem o diferente com linha e nota, e grava a base de todos', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    const result = await runProtected(db, { values: HUB })

    expect(result).toEqual({ outcome: 'aplicado', changes: 2, notApplied: 1 })
    expect(db.store.get(processPath)).toMatchObject({
      etd: '2099-01-05',
      eta: '2099-02-10', // valor do Portal mantido
      duimpNumber: '99/123456-0',
      duimpRegisteredAt: '2099-01-22T00:00',
      updatedById: 'integracao:dbcorp-hub',
      updatedByName: 'ADMB Hub',
    })
    const update = db.store.get(updatePath)
    expect(update.pending).toBe(true)
    expect(update.lastApplied).toEqual({ etd: '2099-01-05', eta: '2099-02-17', duimpNumber: '99/123456-0', duimpRegisteredAt: '2099-01-22T00:00' })
    expect(update.groups).toHaveLength(1)
    expect(update.groups[0].rows.map((row) => [row.field, row.status, row.note])).toEqual([
      ['eta', 'editado_a_mao', FIRST_CONTACT_NOTE],
      ['duimpNumber', 'aplicado', ''],
      ['duimpRegisteredAt', 'aplicado', ''],
    ])
  })

  it('so primeiro contato mantido: processes NAO e escrito (autor humano intacto) e a linha aparece no aviso', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    const before = structuredClone(db.store.get(processPath))

    const result = await runProtected(db, { values: { eta: '2099-02-17' } })

    expect(result).toEqual({ outcome: 'aplicado', changes: 0, notApplied: 1 })
    expect(db.writes.map((write) => write.path)).toEqual([updatePath])
    expect(db.store.get(processPath)).toEqual(before)
    expect(db.store.get(updatePath)).toMatchObject({ pending: true, lastApplied: { eta: '2099-02-17' } })
  })

  it('tudo igual ao Hub: grava SO a base em integrationUpdates (sem aviso), nao toca processes e a 2a rodada nao escreve nada', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    const before = structuredClone(db.store.get(processPath))
    const values = { etd: '2099-01-05', eta: '2099-02-10', vesselName: 'OMEGA STAR', voyage: 'V.123' }

    const result = await runProtected(db, { values })

    expect(result).toEqual({ outcome: 'sem_mudanca', changes: 0, notApplied: 0 })
    expect(db.writes.map((write) => write.path)).toEqual([updatePath])
    expect(db.store.get(processPath)).toEqual(before) // updatedAt/updatedById/updatedByName intactos
    expect(db.store.get(updatePath)).toMatchObject({
      processId: PROCESS_ID,
      pending: false,
      lastAt: '',
      groups: [],
      lastApplied: { etd: '2099-01-05', eta: '2099-02-10', vesselName: 'OMEGA STAR', voyage: 'V.123' },
    })

    const snapshot = structuredClone([...db.store.entries()])
    const writes = db.writes.length
    expect((await runProtected(db, { values, at: '2099-01-15 09:10' })).outcome).toBe('sem_mudanca')
    expect(db.writes).toHaveLength(writes)
    expect([...db.store.entries()]).toEqual(snapshot)
  })

  it('base sem linha com doc ja existente (ex.: log da sombra) preserva pending, lastAt e grupos', async () => {
    const db = createFakeDb({
      [processPath]: baseProcess(),
      [updatePath]: { processId: PROCESS_ID, pending: true, lastAt: '2099-01-14 10:00', sources: ['dbcorp-hub'], groups: [{ source: 'dbcorp-hub', at: '2099-01-14 10:00', mode: 'sombra', rows: [] }], lastApplied: {} },
    })
    await runProtected(db, { values: { etd: '2099-01-05' } })
    expect(db.store.get(updatePath)).toMatchObject({ pending: true, lastAt: '2099-01-14 10:00', lastApplied: { etd: '2099-01-05' } })
    expect(db.store.get(updatePath).groups).toHaveLength(1)
  })

  it('2a rodada, Portal === lastApplied (veio igual ao Hub): o Hub mudando de novo APLICA', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    await runProtected(db, { values: { eta: '2099-02-10' } }) // base = valor do Portal
    const result = await runProtected(db, { values: { eta: '2099-03-01' }, at: '2099-01-16 09:00' })

    expect(result).toEqual({ outcome: 'aplicado', changes: 1, notApplied: 0 })
    expect(db.store.get(processPath)).toMatchObject({ eta: '2099-03-01', updatedById: 'integracao:dbcorp-hub' })
    expect(db.store.get(updatePath).groups.at(-1).rows).toEqual([expect.objectContaining({ field: 'eta', before: '2099-02-10', after: '2099-03-01', status: 'aplicado', note: '' })])
  })

  it('2a rodada, Portal !== lastApplied (valor mantido no 1o contato): o Hub mudando de novo so AVISA como editado a mao', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    await runProtected(db, { values: { eta: '2099-02-17' } })
    const result = await runProtected(db, { values: { eta: '2099-03-01' }, at: '2099-01-16 09:00' })

    expect(result).toEqual({ outcome: 'aplicado', changes: 0, notApplied: 1 })
    expect(db.store.get(processPath).eta).toBe('2099-02-10')
    expect(db.store.get(updatePath).groups.at(-1).rows).toEqual([
      expect.objectContaining({ field: 'eta', before: '2099-02-10', after: '2099-03-01', status: 'editado_a_mao', note: MANUAL_EDIT_NOTE }),
    ])
    expect(db.store.get(updatePath).lastApplied.eta).toBe('2099-02-17')
  })

  it('reprocesso (mesmos valores N vezes) nao duplica linha nem regrava a base', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    await runProtected(db, { values: HUB })
    const snapshot = structuredClone([...db.store.entries()])
    const writes = db.writes.length
    for (let index = 0; index < 4; index += 1) {
      const result = await runProtected(db, { values: HUB, at: `2099-01-15 09:1${index}` })
      expect(result).toEqual({ outcome: 'sem_mudanca', changes: 0, notApplied: 0 })
    }
    expect(db.writes).toHaveLength(writes)
    expect([...db.store.entries()]).toEqual(snapshot)
    expect(db.store.get(updatePath).groups).toHaveLength(1)
  })

  it('sombra nao muda com a opcao ligada: so log, sem base, processo intacto', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    const before = structuredClone(db.store.get(processPath))
    const result = await runProtected(db, { mode: 'sombra', values: { etd: '2099-01-05', eta: '2099-02-17' } })

    expect(result).toEqual({ outcome: 'sombra', changes: 1, notApplied: 0 })
    expect(db.store.get(processPath)).toEqual(before)
    expect(db.store.get(updatePath).lastApplied).toEqual({})
    expect(db.store.get(updatePath).groups[0].rows).toEqual([expect.objectContaining({ field: 'eta', status: 'sombra', note: '' })])
  })

  it('o default da transacao e ligado (producao nao precisa passar a opcao)', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    await applyIntegrationChanges({ db, sourceId: 'dbcorp-hub', processId: PROCESS_ID, values: { eta: '2099-02-17' }, at: '2099-01-15 08:58', mode: 'aplicar', serverTimestamp })
    expect(db.store.get(processPath).eta).toBe('2099-02-10')
  })
})

describe('viagem parcial do Hub (espelho de classifyPartialVoyage)', () => {
  const hub = (voyage, vesselName = 'OMEGA STAR') => ({ vesselName, voyage })

  it('trecho do split("/") da viagem do Portal e início da viagem do Portal não divergem', () => {
    const split = baseProcess({ voyage: 'V.1/V.2' })
    expect(diffProcessFields(split, hub('V.1'), {}).rows).toEqual([])
    expect(diffProcessFields(split, hub('V.2'), {}).rows).toEqual([])
    const prefix = baseProcess({ voyage: 'V.123ABC' })
    expect(diffProcessFields(prefix, hub('V.123'), {}).rows).toEqual([])
    expect(diffProcessFields(prefix, hub('v.123abc'), {}).rows).toEqual([])
  })

  it('viagem do Hub ausente nunca apaga; viagem em voyage vazio com o nome completo também é equivalente', () => {
    expect(diffProcessFields(baseProcess({ voyage: 'V.1/V.2' }), { vesselName: 'OMEGA STAR' }, {}).rows).toEqual([])
    const embedded = baseProcess({ vesselName: 'OMEGA STAR V.123', voyage: '' })
    expect(diffProcessFields(embedded, hub('V.123'), {}).rows).toEqual([])
    expect(diffProcessFields(embedded, hub('V.12'), {}).rows).toEqual([])
    expect(diffProcessFields(embedded, hub('V.999'), {}).patch).toEqual({ vesselName: 'OMEGA STAR', voyage: 'V.999' })
  })

  it('viagem realmente divergente continua sendo aplicada; nome diferente também', () => {
    const process = baseProcess({ voyage: 'V.1/V.2' })
    const diverging = diffProcessFields(process, hub('V.3'), {})
    expect(diverging.patch).toEqual({ voyage: 'V.3' })
    expect(diverging.rows).toEqual([expect.objectContaining({ field: 'voyage', before: 'V.1/V.2', after: 'V.3' })])
    const otherVessel = diffProcessFields(process, hub('V.1', 'ALFA WAVE'), {})
    expect(otherVessel.patch).toEqual({ vesselName: 'ALFA WAVE', voyage: 'V.1' })
  })

  it('Portal sem viagem recebe a viagem do Hub', () => {
    expect(diffProcessFields(baseProcess({ voyage: '' }), hub('V.1'), {}).patch).toEqual({ voyage: 'V.1' })
  })

  it('em aplicar, o Hub com V.1 não troca V.1/V.2 do Portal', async () => {
    const db = createFakeDb({ [processPath]: baseProcess({ voyage: 'V.1/V.2' }) })
    const result = await run(db, { values: { vesselName: 'OMEGA STAR', voyage: 'V.1' } })
    expect(result.outcome).toBe('sem_mudanca')
    expect(db.store.get(processPath).voyage).toBe('V.1/V.2')
    expect(db.writes).toEqual([])
  })
})

describe('applyIntegrationChanges - teto do log e guardas', () => {
  it('mantém no máximo 20 grupos, cortando os mais antigos', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    for (let index = 1; index <= 25; index += 1) {
      const day = String(index).padStart(2, '0')
      await run(db, { values: { eta: `2099-03-${day}` }, at: `2099-01-15 08:${day}` })
    }
    const { groups, lastAt } = db.store.get(updatePath)
    expect(INTEGRATION_MAX_GROUPS).toBe(20)
    expect(groups).toHaveLength(20)
    expect(groups[0].at).toBe('2099-01-15 08:06')
    expect(groups.at(-1).at).toBe('2099-01-15 08:25')
    expect(lastAt).toBe('2099-01-15 08:25')
    expect(db.store.get(processPath).eta).toBe('2099-03-25')
  })

  it('mantém no máximo 20 linhas por grupo, cortando as mais antigas', async () => {
    const rows = Array.from({ length: 30 }, (_, index) => ({
      field: 'eta', label: 'ETA', before: `a${index}`, after: `b${index}`, deltaDays: null, cardKey: 'eta', status: 'aplicado', note: '',
    }))
    const db = createFakeDb({
      [processPath]: baseProcess(),
      [updatePath]: { processId: PROCESS_ID, pending: false, lastAt: '2099-01-01 00:00', sources: ['dbcorp-hub'], groups: [{ source: 'dbcorp-hub', at: '2099-01-01 00:00', mode: 'aplicar', rows }], lastApplied: {} },
    })
    await run(db)
    const [old] = db.store.get(updatePath).groups
    expect(INTEGRATION_MAX_ROWS).toBe(20)
    expect(old.rows).toHaveLength(20)
    expect(old.rows[0].before).toBe('a10')
    expect(old.rows.at(-1).before).toBe('a29')
  })

  it('processo inexistente não escreve nada', async () => {
    const empty = createFakeDb()
    expect(await run(empty)).toEqual({ outcome: 'processo_inexistente', changes: 0, notApplied: 0 })
    expect(empty.writes).toEqual([])
  })

  it('rejeita fonte desconhecida, modo, processo e data inválidos antes de abrir a transação', async () => {
    const db = createFakeDb({ [processPath]: baseProcess() })
    await expect(run(db, { sourceId: 'agente-exemplo' })).rejects.toThrow('fonte_desconhecida')
    await expect(run(db, { mode: 'talvez' })).rejects.toThrow('modo_invalido')
    await expect(run(db, { processId: '' })).rejects.toThrow('processo_invalido')
    await expect(run(db, { at: '2099-01-15T08:58:00.000Z' })).rejects.toThrow('data_invalida')
    await expect(run(db, { at: '2099-02-31 08:58' })).rejects.toThrow('data_invalida')
    await expect(run(db, { at: '2099-01-15 08:58:3' })).rejects.toThrow('data_invalida')
    await expect(run({}, {})).rejects.toThrow('db_invalido')
    expect(db.writes).toEqual([])
  })

  it('não usa toISOString', () => {
    const text = readFileSync(join(here, '../../functions/src/integrations/applyIntegrationChanges.js'), 'utf8')
    expect(text).not.toMatch(/toISOString/)
  })
})

// Mesma convencao do save humano e da Next Shipping: o Portal le `etaOriginal ?? eta`; ETA que muda num processo sem
// original guarda o ETA anterior em `etaOriginal`. Nunca sobrescreve, nunca na sombra, nunca em `lastApplied`.
describe('etaOriginal - preenchido pelo aplicador quando a ETA e aplicada', () => {
  const withoutOriginal = (overrides = {}) => {
    const process = baseProcess(overrides)
    if (process.etaOriginal === undefined || !('etaOriginal' in overrides)) delete process.etaOriginal
    return process
  }

  it('(a) ETA aplicada em processo sem etaOriginal grava etaOriginal = ETA anterior, no mesmo update do processo', async () => {
    for (const absent of [undefined, '', '   ']) {
      const db = createFakeDb({ [processPath]: withoutOriginal({ etaOriginal: absent }) })
      const result = await run(db, { values: { eta: '2099-02-17' } })
      expect(result).toEqual({ outcome: 'aplicado', changes: 1, notApplied: 0 })
      expect(db.store.get(processPath)).toMatchObject({
        eta: '2099-02-17',
        etaOriginal: '2099-02-10',
        updatedById: 'integracao:dbcorp-hub',
        updatedByName: 'ADMB Hub',
        updatedAt: 'SERVER_TS',
      })
      // um unico commit em processes (etaOriginal vai junto com a ETA) + o log
      expect(db.writes.filter((write) => write.path === processPath)).toHaveLength(1)
      // etaOriginal nao e campo da integracao: fora de lastApplied, do log e da whitelist
      const log = db.store.get(updatePath)
      expect(log.lastApplied).toEqual({ eta: '2099-02-17' })
      expect(JSON.stringify(log)).not.toContain('etaOriginal')
      expect(log.groups[0].rows.map((row) => row.field)).toEqual(['eta'])
    }
    expect(INTEGRATION_FIELDS).not.toContain('etaOriginal')
  })

  it('(a) com a protecao do primeiro contato ligada e base em lastApplied, a ETA aplicada tambem preenche etaOriginal', async () => {
    const db = createFakeDb({
      [processPath]: withoutOriginal(),
      [updatePath]: { processId: PROCESS_ID, pending: false, lastApplied: { eta: '2099-02-10' }, groups: [], diffSignatures: {} },
    })
    await runProtected(db, { values: { eta: '2099-02-17' } })
    expect(db.store.get(processPath)).toMatchObject({ eta: '2099-02-17', etaOriginal: '2099-02-10' })
  })

  it('(b) etaOriginal ja preenchido nunca e sobrescrito, nem em ETAs sucessivas', async () => {
    const db = createFakeDb({ [processPath]: baseProcess({ etaOriginal: '2099-02-01' }) })
    await run(db, { values: { eta: '2099-02-17' } })
    expect(db.store.get(processPath)).toMatchObject({ eta: '2099-02-17', etaOriginal: '2099-02-01' })
    await run(db, { values: { eta: '2099-03-05' }, at: '2099-01-16 08:58' })
    expect(db.store.get(processPath)).toMatchObject({ eta: '2099-03-05', etaOriginal: '2099-02-01' })
  })

  it('ETAs sucessivas em processo sem original guardam so a PRIMEIRA ETA anterior', async () => {
    const db = createFakeDb({ [processPath]: withoutOriginal() })
    await run(db, { values: { eta: '2099-02-17' } })
    await run(db, { values: { eta: '2099-03-05' }, at: '2099-01-16 08:58' })
    expect(db.store.get(processPath)).toMatchObject({ eta: '2099-03-05', etaOriginal: '2099-02-10' })
  })

  it('(c) processo sem ETA anterior nao grava etaOriginal (o front cai em etaOriginal ?? eta)', async () => {
    const db = createFakeDb({ [processPath]: withoutOriginal({ eta: '' }) })
    const result = await run(db, { values: { eta: '2099-02-17' } })
    expect(result.outcome).toBe('aplicado')
    const process = db.store.get(processPath)
    expect(process.eta).toBe('2099-02-17')
    expect(process).not.toHaveProperty('etaOriginal')
  })

  it('(d) sombra: so log, etaOriginal nunca e gravado', async () => {
    const db = createFakeDb({ [processPath]: withoutOriginal() })
    const before = structuredClone(db.store.get(processPath))
    const result = await run(db, { mode: 'sombra', values: { eta: '2099-02-17' } })
    expect(result.outcome).toBe('sombra')
    expect(db.store.get(processPath)).toEqual(before)
    expect(db.writes.map((write) => write.path)).toEqual([updatePath])
  })

  it('(d) primeiro contato: ETA mantida (Portal diferente) ou igual (so base) nao grava etaOriginal', async () => {
    const kept = createFakeDb({ [processPath]: withoutOriginal() })
    await runProtected(kept, { values: { eta: '2099-02-17' } })
    expect(kept.store.get(processPath)).toEqual(withoutOriginal())
    expect(kept.writes.map((write) => write.path)).toEqual([updatePath])

    const same = createFakeDb({ [processPath]: withoutOriginal() })
    await runProtected(same, { values: { eta: '2099-02-10' } })
    expect(same.store.get(processPath)).toEqual(withoutOriginal())
  })

  it('(d) primeiro contato com ETA do Portal vazia: aplica a ETA, mas sem ETA anterior nao ha etaOriginal', async () => {
    const db = createFakeDb({ [processPath]: withoutOriginal({ eta: '' }) })
    await runProtected(db, { values: { eta: '2099-02-17' } })
    const process = db.store.get(processPath)
    expect(process.eta).toBe('2099-02-17')
    expect(process).not.toHaveProperty('etaOriginal')
  })

  it('(d) ETA editada a mao depois da ultima aplicacao e mantida: nao grava etaOriginal', async () => {
    const db = createFakeDb({
      [processPath]: withoutOriginal({ eta: '2099-02-12' }),
      [updatePath]: { processId: PROCESS_ID, pending: false, lastApplied: { eta: '2099-02-10' }, groups: [], diffSignatures: {} },
    })
    await run(db, { values: { eta: '2099-02-17', etd: '2099-01-02' } })
    const process = db.store.get(processPath)
    expect(process).toMatchObject({ eta: '2099-02-12', etd: '2099-01-02' })
    expect(process).not.toHaveProperty('etaOriginal')
  })

  it('(e) outros campos aplicados (etd, navio) sozinhos nao gravam etaOriginal', async () => {
    const db = createFakeDb({ [processPath]: withoutOriginal() })
    await run(db, { values: { etd: '2099-01-02', vesselName: 'ALFA WAVE', voyage: 'V.9', eta: '2099-02-10' } })
    const process = db.store.get(processPath)
    expect(process).toMatchObject({ etd: '2099-01-02', vesselName: 'ALFA WAVE', voyage: 'V.9', eta: '2099-02-10' })
    expect(process).not.toHaveProperty('etaOriginal')
  })

  it('ETA junto com outros campos: etaOriginal sai no mesmo update e o dual schema fica intacto', async () => {
    const db = createFakeDb({ [processPath]: withoutOriginal() })
    await run(db, { values: { eta: '2099-02-17', etd: '2099-01-02', vesselName: 'ALFA WAVE' } })
    const process = db.store.get(processPath)
    expect(process).toMatchObject({ eta: '2099-02-17', etd: '2099-01-02', vesselName: 'ALFA WAVE', etaOriginal: '2099-02-10' })
    expect(process.collectionScheduledAt).toBe('2099-03-01T09:00')
    expect(process.collectionWindows).toEqual([{ start: '2099-03-01T09:00' }])
  })

  it('(f) o front le etaOriginal ?? eta: antes do fix a ETA "atualizada" sumia; agora o helper acende', async () => {
    // Normalizacao do Portal (processesRepository.normalizeProcess): etaOriginal ?? eta.
    const asFrontSees = (doc) => ({ ...doc, etaOriginal: doc.etaOriginal ?? doc.eta })

    const db = createFakeDb({ [processPath]: withoutOriginal() })
    expect(hasUpdatedEta(asFrontSees(db.store.get(processPath)))).toBe(false)
    await run(db, { values: { eta: '2099-02-17' } })
    const after = asFrontSees(db.store.get(processPath))
    expect(after.etaOriginal).toBe('2099-02-10')
    expect(hasUpdatedEta(after)).toBe(true)

    // Sem o preenchimento (processo sem ETA anterior), o front nao acusa atualizacao.
    const blank = createFakeDb({ [processPath]: withoutOriginal({ eta: '' }) })
    await run(blank, { values: { eta: '2099-02-17' } })
    expect(hasUpdatedEta(asFrontSees(blank.store.get(processPath)))).toBe(false)
  })
})
