// Aviso "Atualizacoes": TESTE CRUZADO entre integracoes. Vale para QUALQUER par/conjunto de fontes que passe pelo
// gravador generico (`applyIntegrationChanges`): ADMB Hub (`dbcorp-hub`, permanente), agentes de carga futuros
// (`kind: 'agent'`, aplicacao automatica) e integracoes "proposta + admin aplica" (Next Shipping, #344).
// Dados 100% sinteticos (repo publico): datas 2099-xx-xx, navios "NAVIO TESTE A/B", fontes "fonte-a/b/p".
//
// Como as fontes sinteticas entram sem mexer na producao: `vi.mock` de `sources.js` envolve o modulo real e acrescenta
// `fonte-a`, `fonte-b` (agent) e `fonte-p` (permanent) a `getIntegrationSource`. O registro de producao (`INTEGRATION_SOURCES`)
// nao muda (ha um teste que garante isso).
//
// Convencoes de leitura:
//   - `it(...)`        comportamento ATUAL de `main`, que e' tambem o desejado.
//   - `it.fails(...)`  DEFEITO documentado: o teste afirma o comportamento DESEJADO e HOJE FALHA. Quando alguem corrigir a
//                      producao o vitest passa a reclamar ("esperava falhar"): troque por `it` na mesma PR.
//
// Escritor "proposta + admin aplica" (#344): simulado so' pelo CONTRATO generico (processes/{id} mudado com
// `updatedById` de um humano, nos campos da whitelist, com ou sem rebaseline). O rebaseline e' helper LOCAL deste teste.
//
// @vitest-environment node

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const registry = vi.hoisted(() => ({ extra: [] }))

vi.mock('../../functions/src/integrations/sources.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    getIntegrationSource: (id) => actual.getIntegrationSource(id) ?? registry.extra.find((source) => source.id === id) ?? null,
  }
})

// A leitura do aviso no front importa `lib/firebase`; sem este mock um teste poderia falar com o projeto real.
vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false, firestore: null }))

import {
  FIRST_CONTACT_NOTE,
  INTEGRATION_ACTOR_PREFIX,
  INTEGRATION_FIELDS,
  INTEGRATION_MAX_GROUPS,
  INTEGRATION_MAX_ROWS,
  MANUAL_EDIT_NOTE,
  applyIntegrationChanges,
} from '../../functions/src/integrations/applyIntegrationChanges.js'
import { normalizeDocNumber } from '../../functions/src/integrations/fupHubProcessValues.js'
import { INTEGRATION_SOURCES, getIntegrationSource } from '../../functions/src/integrations/sources.js'
import { getVisibleIntegrationUpdate, normalizeIntegrationUpdate } from '../../src/services/integrationUpdatesRepository.js'

const here = dirname(fileURLToPath(import.meta.url))

const PROCESS_ID = 'proc-cross-1'
const processPath = `processes/${PROCESS_ID}`
const updatePath = `integrationUpdates/${PROCESS_ID}`

const HUB = 'dbcorp-hub'
const FONTE_A = 'fonte-a'
const FONTE_B = 'fonte-b'
const FONTE_P = 'fonte-p'
const FORWARDER = 'Agente Sintético'
const FORWARDER_ALIASES = ['agente sintetico']

// Pares de fontes: permanente x agente, agente x agente, permanente sintetico x agente.
const PAIRS = [
  [HUB, FONTE_A],
  [FONTE_A, FONTE_B],
  [FONTE_P, FONTE_B],
]

function defineSynthetic(id, kind) {
  return Object.freeze({
    id,
    name: `Fonte sintética ${id}`,
    short: id.toUpperCase(),
    color: '#6b7280',
    kind,
    forwarderAliases: Object.freeze(kind === 'agent' ? [...FORWARDER_ALIASES] : []),
  })
}

function registerSyntheticSources(ids = [FONTE_A, FONTE_B, FONTE_P]) {
  const kinds = { [FONTE_A]: 'agent', [FONTE_B]: 'agent', [FONTE_P]: 'permanent' }
  registry.extra.length = 0
  for (const id of ids) registry.extra.push(defineSynthetic(id, kinds[id]))
}

// ---- Firestore falso em memoria (mesmo contrato de `integrationApply.test.js`): leitura e escrita adiadas para o commit.
function createFakeDb(initial = {}) {
  const store = new Map(Object.entries(initial))
  const writes = []
  return {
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
}

const serverTimestamp = () => 'SERVER_TS'

let tick = 0
// Relogio sintetico: cada chamada e' 1 minuto depois (formato do aplicador: 'YYYY-MM-DD HH:mm:ss', com segundos).
function nextAt() {
  const minutes = 8 * 60 + tick++
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0')
  const mm = String(minutes % 60).padStart(2, '0')
  return `2099-01-15 ${hh}:${mm}:07`
}

function apply(db, sourceId, values, overrides = {}) {
  return applyIntegrationChanges({
    db,
    sourceId,
    processId: PROCESS_ID,
    values,
    at: nextAt(),
    mode: 'aplicar',
    serverTimestamp,
    ...overrides,
  })
}

function baseProcess(overrides = {}) {
  return {
    name: 'Processo sintético',
    forwarderName: FORWARDER,
    etd: '2099-01-05',
    eta: '2099-02-10',
    vesselName: 'NAVIO TESTE A',
    voyage: 'V.1',
    duimpNumber: '',
    duimpRegisteredAt: '',
    etaOriginal: '2099-02-01',
    collectionScheduledAt: '2099-03-01T09:00',
    collectionWindows: [{ start: '2099-03-01T09:00' }],
    updatedById: 'uid-humano-0',
    updatedByName: 'Pessoa Exemplo',
    ...overrides,
  }
}

function newDb(overrides = {}) {
  return createFakeDb({ [processPath]: baseProcess(overrides) })
}

// Campos da whitelist que o Portal ja tem preenchidos, no formato que uma fonte envia.
function portalValues(process) {
  const values = {}
  for (const field of INTEGRATION_FIELDS) if (String(process[field] ?? '') !== '') values[field] = process[field]
  return values
}

// Rodada inicial "tudo igual ao Portal": so' grava a base (`lastApplied`) dos campos preenchidos, sem aviso.
async function baselinedDb(sourceId, overrides = {}) {
  const db = newDb(overrides)
  const result = await apply(db, sourceId, portalValues(db.store.get(processPath)))
  expect(result.outcome).toBe('sem_mudanca')
  expect(db.writes.map((write) => write.path)).toEqual([updatePath])
  return db
}

const proc = (db) => db.store.get(processPath)
const log = (db) => db.store.get(updatePath)
const processWrites = (db) => db.writes.filter((write) => write.path === processPath).length
const snapshotOf = (db) => structuredClone([...db.store.entries()])

// Edicao manual comum (humano): muda `processes/{id}` sem passar pelo aplicador e SEM rebaseline.
function humanEdit(db, patch, actor = { uid: 'uid-humano-1', name: 'Pessoa Exemplo' }) {
  db.store.set(processPath, { ...proc(db), ...patch, updatedById: actor.uid, updatedByName: actor.name })
}

// REBASELINE (decisao do Lucas): quando um admin APLICA uma proposta de integracao, o valor aplicado vira a nova referencia
// das fontes automaticas (`lastApplied[campo]` = valor gravado). Edicao manual comum e proposta ignorada NAO rebaselineiam.
// HELPER LOCAL DO TESTE: a versao real vem do #344 (feat/next-shipping-embarques); aqui so' o CONTRATO generico, para
// provar que o aplicador atual respeita o rebaseline. So' campos da whitelist entram (etaOriginal etc. nao).
function rebaselineFromProposal(db, patch) {
  const existing = log(db) ?? {
    processId: PROCESS_ID,
    pending: false,
    lastAt: '',
    seenUpTo: '',
    seenAt: null,
    seenById: '',
    seenByName: '',
    sources: [],
    groups: [],
    lastApplied: {},
    diffSignatures: {},
  }
  const lastApplied = { ...existing.lastApplied }
  for (const field of INTEGRATION_FIELDS) if (field in patch) lastApplied[field] = patch[field]
  db.store.set(updatePath, { ...existing, lastApplied })
}

// Admin aplica uma proposta de integracao: escritor externo humano (nunca a sentinela `integracao:*`).
function adminAppliesProposal(db, patch, { rebaseline }) {
  humanEdit(db, patch, { uid: 'uid-admin-1', name: 'Admin Sintético' })
  if (rebaseline) rebaselineFromProposal(db, patch)
}

// "Marcar como visto": espelho da rule `integrationUpdates` (conferida por regex em um teste abaixo): o cliente manda
// `seenUpTo` = o `lastAt` que CARREGOU, e a rule exige `seenUpTo == resource.data.lastAt` (trava otimista).
function markSeen(db, loadedLastAt, actor = { uid: 'uid-admin-1', name: 'Admin Sintético' }) {
  const current = log(db)
  if (loadedLastAt !== current.lastAt) return { denied: true }
  db.store.set(updatePath, {
    ...current,
    pending: false,
    seenUpTo: loadedLastAt,
    seenAt: 'SERVER_TS_VISTO',
    seenById: actor.uid,
    seenByName: actor.name,
  })
  return { denied: false }
}

// O que o front mostraria (modo producao: sem sombra).
function viewOf(db) {
  const data = log(db)
  return data ? getVisibleIntegrationUpdate(normalizeIntegrationUpdate(PROCESS_ID, data), { includeShadow: false }) : null
}

function expectProtectedFieldsIntact(db) {
  const process = proc(db)
  expect(process.etaOriginal).toBe('2099-02-01')
  expect(process.collectionScheduledAt).toBe('2099-03-01T09:00')
  expect(process.collectionWindows).toEqual([{ start: '2099-03-01T09:00' }])
}

beforeEach(() => {
  tick = 0
  registerSyntheticSources()
})

describe('registro de fontes sinteticas (sem tocar a producao)', () => {
  it('fonte-a/b sao agent e fonte-p e permanent; o registro real continua so com o Hub', () => {
    expect(getIntegrationSource(FONTE_A)).toMatchObject({ kind: 'agent', forwarderAliases: FORWARDER_ALIASES })
    expect(getIntegrationSource(FONTE_B)).toMatchObject({ kind: 'agent' })
    expect(getIntegrationSource(FONTE_P)).toMatchObject({ kind: 'permanent', forwarderAliases: [] })
    expect(getIntegrationSource(HUB)).toMatchObject({ kind: 'permanent' })
    expect(INTEGRATION_SOURCES.map((source) => source.id)).toEqual([HUB])
  })

  it('a rule de "visto" que o helper espelha existe em firestore.rules', () => {
    const rules = readFileSync(join(here, '../../firestore.rules'), 'utf8')
    const block = rules.slice(rules.indexOf('match /integrationUpdates/{processId}'))
    const body = block.slice(0, block.indexOf('match /announcements'))
    expect(body).toContain("hasOnly(['pending', 'seenUpTo', 'seenAt', 'seenById', 'seenByName'])")
    expect(body).toContain('request.resource.data.pending == false')
    expect(body).toContain('request.resource.data.seenUpTo == resource.data.lastAt')
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('(1) convergência: duas fontes dizem o mesmo valor', () => {
  describe.each(PAIRS)('%s x %s', (s1, s2) => {
    it.each([
      ['s1 depois s2', s1, s2],
      ['s2 depois s1', s2, s1],
    ])('aplica uma vez; a outra não gera linha nem escrita (%s)', async (_label, first, second) => {
      const db = await baselinedDb(first)
      const values = { eta: '2099-02-17', etd: '2099-01-02' }

      expect(await apply(db, first, values)).toEqual({ outcome: 'aplicado', changes: 2, notApplied: 0 })
      const writesAfterFirst = db.writes.length
      const stateAfterFirst = snapshotOf(db)

      expect(await apply(db, second, values)).toEqual({ outcome: 'sem_mudanca', changes: 0, notApplied: 0 })
      expect(db.writes).toHaveLength(writesAfterFirst)
      expect(snapshotOf(db)).toEqual(stateAfterFirst)
      expect(log(db).groups).toHaveLength(1)
      expect(log(db).sources).toEqual([first])
      expect(proc(db).updatedById).toBe(`${INTEGRATION_ACTOR_PREFIX}${first}`)
    })

    it('formas equivalentes (caixa do navio, DUIMP e hora) convergem: a 2ª fonte não gera linha', async () => {
      const db = await baselinedDb(s1)
      await apply(db, s1, {
        vesselName: 'NAVIO TESTE B',
        voyage: 'V.2',
        duimpNumber: '99/123456-0',
        duimpRegisteredAt: '2099-03-01',
      })
      const writesAfterFirst = db.writes.length
      const result = await apply(db, s2, {
        vesselName: 'navio teste b',
        voyage: 'v.2',
        duimpNumber: '99 123456 0',
        duimpRegisteredAt: '2099-03-01T00:00',
      })
      expect(result).toEqual({ outcome: 'sem_mudanca', changes: 0, notApplied: 0 })
      expect(db.writes).toHaveLength(writesAfterFirst)
      expect(proc(db).vesselName).toBe('NAVIO TESTE B')
      expect(proc(db).duimpNumber).toBe('99/123456-0')
    })
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('(2) divergência automática x automática (A diz X, B diz Y no mesmo campo)', () => {
  const EA = '2099-02-17'
  const EB = '2099-02-24'

  describe.each(PAIRS)('%s x %s', (s1, s2) => {
    it('mesmo divergindo, o valor é sempre o de UMA das fontes, com lastApplied acompanhando o processo e autor sentinela', async () => {
      const db = await baselinedDb(s1)
      for (let round = 0; round < 3; round += 1) {
        await apply(db, s1, { eta: EA })
        expect([EA, EB]).toContain(proc(db).eta)
        expect(log(db).lastApplied.eta).toBe(proc(db).eta)
        expect(proc(db).updatedById).toBe(`${INTEGRATION_ACTOR_PREFIX}${s1}`)
        await apply(db, s2, { eta: EB })
        expect([EA, EB]).toContain(proc(db).eta)
        expect(log(db).lastApplied.eta).toBe(proc(db).eta)
        expect(proc(db).updatedById).toMatch(/^integracao:/)
      }
      expect(log(db).groups.length).toBeLessThanOrEqual(INTEGRATION_MAX_GROUPS)
      expectProtectedFieldsIntact(db)
    })

    // DEFEITO 1 (flip-flop) - ADIADO por decisao do Lucas (2026-12-10): "prioridade por fonte", a implementar quando existir o
    // 1o agente com aplicacao automatica (hoje so' o Hub aplica sozinho, entao nao ha flip-flop em producao). O `it.fails`
    // abaixo PERMANECE ate la'. Hoje cada rodada "A,B,A,B" regrava o campo e cria grupo no aviso, indefinidamente, SEM mudanca
    // de dado em nenhuma fonte. Causa: a regra e' por ESTADO ("processo === lastApplied, entao aplica"), e depois que B
    // aplica Y o `lastApplied` vira Y, liberando A para aplicar X de novo (e assim por diante).
    // Regra sugerida (nao implementada): decidir por MUDANCA DA PROPRIA FONTE, nao por estado - guardar por fonte o ultimo
    // valor visto (`lastSeen[fonte][campo]`) e so' aplicar quando o valor que a fonte manda e' DIFERENTE do que ELA mesma
    // mandou na rodada anterior. Fontes estaveis e divergentes aplicam uma vez cada e param; tambem serve registrar uma
    // linha "divergente entre fontes" (sem escrita) quando a fonte repete um valor que difere do processo.
    it.fails('DESEJADO: com as fontes divergentes e sem mudança de dado, o campo não troca de valor a cada rodada', async () => {
      const db = await baselinedDb(s1)
      await apply(db, s1, { eta: EA })
      await apply(db, s2, { eta: EB })
      const writesAfterWarmUp = processWrites(db)
      const groupsAfterWarmUp = log(db).groups.length
      const etaAfterWarmUp = proc(db).eta

      for (let round = 0; round < 3; round += 1) {
        await apply(db, s1, { eta: EA })
        await apply(db, s2, { eta: EB })
      }

      expect(processWrites(db)).toBe(writesAfterWarmUp)
      expect(log(db).groups).toHaveLength(groupsAfterWarmUp)
      expect(proc(db).eta).toBe(etaAfterWarmUp)
    })
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('(3) edição manual (humano) trava TODAS as fontes naquele campo', () => {
  describe.each(PAIRS)('%s x %s', (s1, s2) => {
    async function lockedDb() {
      const db = await baselinedDb(s1)
      await apply(db, s1, { eta: '2099-02-17' })
      humanEdit(db, { eta: '2099-02-20' })
      return db
    }

    it('cada fonte ganha a sua linha editado_a_mao, sem escrever no processo', async () => {
      const db = await lockedDb()
      const writesBefore = processWrites(db)
      const edited = structuredClone(proc(db))

      expect(await apply(db, s1, { eta: '2099-03-01' })).toEqual({ outcome: 'aplicado', changes: 0, notApplied: 1 })
      expect(await apply(db, s2, { eta: '2099-03-05' })).toEqual({ outcome: 'aplicado', changes: 0, notApplied: 1 })

      expect(proc(db)).toEqual(edited)
      expect(processWrites(db)).toBe(writesBefore)
      const [, groupOne, groupTwo] = log(db).groups
      expect(groupOne).toMatchObject({ source: s1, rows: [{ field: 'eta', before: '2099-02-20', after: '2099-03-01', status: 'editado_a_mao', note: MANUAL_EDIT_NOTE }] })
      expect(groupTwo).toMatchObject({ source: s2, rows: [{ field: 'eta', before: '2099-02-20', after: '2099-03-05', status: 'editado_a_mao', note: MANUAL_EDIT_NOTE }] })
      expect(log(db).lastApplied.eta).toBe('2099-02-17')
      expectProtectedFieldsIntact(db)
    })

    it('dedupe por diffSignatures POR FONTE: repetir a rodada não grava; valor novo de uma fonte gera linha só dela', async () => {
      const db = await lockedDb()
      await apply(db, s1, { eta: '2099-03-01' })
      await apply(db, s2, { eta: '2099-03-01' }) // mesmo valor da outra fonte: linha propria (assinatura por fonte)
      expect(log(db).groups.map((group) => group.source)).toEqual([s1, s1, s2])
      const settled = snapshotOf(db)
      const writes = db.writes.length

      for (let round = 0; round < 3; round += 1) {
        expect((await apply(db, s1, { eta: '2099-03-01' })).outcome).toBe('sem_mudanca')
        expect((await apply(db, s2, { eta: '2099-03-01' })).outcome).toBe('sem_mudanca')
      }
      expect(db.writes).toHaveLength(writes)
      expect(snapshotOf(db)).toEqual(settled)
      expect(Object.keys(log(db).diffSignatures).sort()).toEqual([s1, s2].sort())

      expect(await apply(db, s2, { eta: '2099-03-09' })).toEqual({ outcome: 'aplicado', changes: 0, notApplied: 1 })
      expect(log(db).groups.at(-1).source).toBe(s2)
      expect(log(db).groups).toHaveLength(4)
    })

    it('a trava é por campo: outro campo da mesma rodada continua aplicando', async () => {
      const db = await lockedDb()
      const result = await apply(db, s2, { eta: '2099-03-05', etd: '2099-01-02' })
      expect(result).toEqual({ outcome: 'aplicado', changes: 1, notApplied: 1 })
      expect(proc(db)).toMatchObject({ eta: '2099-02-20', etd: '2099-01-02', updatedById: `${INTEGRATION_ACTOR_PREFIX}${s2}` })
    })

    it('com o aviso já visto, repetir rodadas travadas não acende pending de novo', async () => {
      const db = await lockedDb()
      await apply(db, s1, { eta: '2099-03-01' })
      await apply(db, s2, { eta: '2099-03-05' })
      expect(markSeen(db, log(db).lastAt)).toEqual({ denied: false })

      await apply(db, s1, { eta: '2099-03-01' })
      await apply(db, s2, { eta: '2099-03-05' })
      expect(log(db).pending).toBe(false)
    })
  })

  it('conjunto de 3 fontes: Hub, fonte-a e fonte-b respeitam a mesma edição manual', async () => {
    const db = await baselinedDb(HUB)
    await apply(db, HUB, { eta: '2099-02-17' })
    humanEdit(db, { eta: '2099-02-20' })
    const edited = structuredClone(proc(db))
    for (const [index, id] of [HUB, FONTE_A, FONTE_B].entries()) {
      const result = await apply(db, id, { eta: `2099-03-0${index + 1}` })
      expect(result).toEqual({ outcome: 'aplicado', changes: 0, notApplied: 1 })
    }
    expect(proc(db)).toEqual(edited)
    expect(log(db).groups.slice(1).map((group) => group.source)).toEqual([HUB, FONTE_A, FONTE_B])
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('(4) rebaseline após apply de proposta por admin (contrato do #344)', () => {
  describe.each(PAIRS)('%s x %s', (s1, s2) => {
    it('o helper de proposta respeita o contrato: autor humano (nunca sentinela) e só campos da whitelist entram na base', async () => {
      const db = await baselinedDb(s1)
      adminAppliesProposal(db, { eta: '2099-02-20', etaOriginal: '2099-01-01' }, { rebaseline: true })
      expect(proc(db).updatedById).toBe('uid-admin-1')
      expect(proc(db).updatedById).not.toMatch(/^integracao:/)
      expect(log(db).lastApplied.eta).toBe('2099-02-20')
      expect(log(db).lastApplied).not.toHaveProperty('etaOriginal')
    })

    it.each([
      ['s1 aplica e s2 converge', s1, s2],
      ['s2 aplica e s1 converge', s2, s1],
    ])('COM rebaseline as fontes automáticas voltam a aplicar a partir do novo valor (%s)', async (_label, first, second) => {
      const db = await baselinedDb(s1)
      adminAppliesProposal(db, { eta: '2099-02-20' }, { rebaseline: true })

      expect(await apply(db, first, { eta: '2099-03-01' })).toEqual({ outcome: 'aplicado', changes: 1, notApplied: 0 })
      expect(proc(db)).toMatchObject({ eta: '2099-03-01', updatedById: `${INTEGRATION_ACTOR_PREFIX}${first}` })
      expect(log(db).groups[0].rows[0]).toMatchObject({ before: '2099-02-20', after: '2099-03-01', status: 'aplicado' })

      const writes = db.writes.length
      expect((await apply(db, second, { eta: '2099-03-01' })).outcome).toBe('sem_mudanca')
      expect(db.writes).toHaveLength(writes)
    })

    it('COM rebaseline, a fonte que já estava travada por edição manual destrava', async () => {
      const db = await baselinedDb(s1)
      humanEdit(db, { eta: '2099-02-18' })
      expect((await apply(db, s1, { eta: '2099-03-01' })).changes).toBe(0)
      expect(proc(db).eta).toBe('2099-02-18')

      adminAppliesProposal(db, { eta: '2099-02-20' }, { rebaseline: true })
      expect(await apply(db, s1, { eta: '2099-03-01' })).toEqual({ outcome: 'aplicado', changes: 1, notApplied: 0 })
      expect(proc(db).eta).toBe('2099-03-01')
    })

    it('SEM rebaseline (edição manual comum) as duas fontes continuam travadas', async () => {
      const db = await baselinedDb(s1)
      adminAppliesProposal(db, { eta: '2099-02-20' }, { rebaseline: false })
      const edited = structuredClone(proc(db))
      const writes = processWrites(db)

      for (const id of [s1, s2]) {
        expect(await apply(db, id, { eta: '2099-03-01' })).toEqual({ outcome: 'aplicado', changes: 0, notApplied: 1 })
      }
      expect(proc(db)).toEqual(edited)
      expect(processWrites(db)).toBe(writes)
      expect(log(db).lastApplied.eta).toBe('2099-02-10')
    })

    it('proposta IGNORADA não rebaselineia: campo já travado segue travado e campo limpo segue aplicando', async () => {
      const db = await baselinedDb(s1)
      humanEdit(db, { etd: '2099-01-09' }) // travou o ETD
      // proposta de ETD/ETA chega e o admin ignora: nada e' gravado no processo nem na base (zero chamadas do helper).
      const before = snapshotOf(db)

      expect(await apply(db, s2, { etd: '2099-01-20' })).toEqual({ outcome: 'aplicado', changes: 0, notApplied: 1 })
      expect(proc(db).etd).toBe('2099-01-09')
      expect(await apply(db, s1, { eta: '2099-02-17' })).toEqual({ outcome: 'aplicado', changes: 1, notApplied: 0 })
      expect(proc(db).eta).toBe('2099-02-17')
      expect(log(db).lastApplied.etd).toBe(before.find(([path]) => path === updatePath)[1].lastApplied.etd)
    })

    it('o rebaseline é por campo: ETA destrava, o ETD editado à mão antes continua travado', async () => {
      const db = await baselinedDb(s1)
      humanEdit(db, { etd: '2099-01-09' })
      adminAppliesProposal(db, { eta: '2099-02-20' }, { rebaseline: true })

      const result = await apply(db, s2, { eta: '2099-03-01', etd: '2099-01-20' })
      expect(result).toEqual({ outcome: 'aplicado', changes: 1, notApplied: 1 })
      expect(proc(db)).toMatchObject({ eta: '2099-03-01', etd: '2099-01-09' })
    })

    it('rebaseline de um par (navio/viagem): a fonte aplica o par novo inteiro', async () => {
      const db = await baselinedDb(s1)
      adminAppliesProposal(db, { vesselName: 'NAVIO TESTE B', voyage: 'V.2' }, { rebaseline: true })
      const result = await apply(db, s2, { vesselName: 'NAVIO TESTE A', voyage: 'V.3' })
      expect(result).toEqual({ outcome: 'aplicado', changes: 2, notApplied: 0 })
      expect(proc(db)).toMatchObject({ vesselName: 'NAVIO TESTE A', voyage: 'V.3' })
    })
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('(5) primeiro contato com duas fontes diferentes (Portal com valor próprio)', () => {
  describe.each(PAIRS)('%s x %s', (s1, s2) => {
    it.each([
      ['s1 primeiro', s1, s2],
      ['s2 primeiro', s2, s1],
    ])('respeita o Portal, base por campo e nenhuma fonte sobrescreve (%s)', async (_label, first, second) => {
      const db = newDb()
      const original = structuredClone(proc(db))

      // `first` fala do ETA: Portal difere -> mantido, base do ETA = valor de `first`.
      expect(await apply(db, first, { eta: '2099-02-17' })).toEqual({ outcome: 'aplicado', changes: 0, notApplied: 1 })
      expect(log(db).groups[0].rows[0]).toMatchObject({ field: 'eta', before: '2099-02-10', after: '2099-02-17', status: 'editado_a_mao', note: FIRST_CONTACT_NOTE })
      expect(log(db).lastApplied).toEqual({ eta: '2099-02-17' })

      // `second` fala do ETD (campo SEM base): tambem e' primeiro contato dele, base por campo = valor de `second`.
      expect(await apply(db, second, { etd: '2099-01-09' })).toEqual({ outcome: 'aplicado', changes: 0, notApplied: 1 })
      expect(log(db).groups[1].rows[0]).toMatchObject({ field: 'etd', before: '2099-01-05', after: '2099-01-09', status: 'editado_a_mao', note: FIRST_CONTACT_NOTE })
      expect(log(db).lastApplied).toEqual({ eta: '2099-02-17', etd: '2099-01-09' })

      // Agora as bases existem: valores novos das duas fontes caem na regra normal (Portal !== base = "a mao").
      expect((await apply(db, second, { eta: '2099-02-24' })).notApplied).toBe(1)
      expect((await apply(db, first, { etd: '2099-01-12' })).notApplied).toBe(1)
      for (const group of log(db).groups.slice(2)) {
        expect(group.rows[0]).toMatchObject({ status: 'editado_a_mao', note: MANUAL_EDIT_NOTE })
      }

      expect(proc(db)).toEqual(original) // processo nunca escrito (nem updatedAt/updatedBy*)
      expect(processWrites(db)).toBe(0)
      expect(db.writes.every((write) => write.path === updatePath)).toBe(true)
    })

    it('reprocessar as rodadas do primeiro contato não regrava nada', async () => {
      const db = newDb()
      await apply(db, s1, { eta: '2099-02-17' })
      await apply(db, s2, { etd: '2099-01-09' })
      const writes = db.writes.length
      const state = snapshotOf(db)
      for (let round = 0; round < 3; round += 1) {
        expect((await apply(db, s1, { eta: '2099-02-17' })).outcome).toBe('sem_mudanca')
        expect((await apply(db, s2, { etd: '2099-01-09' })).outcome).toBe('sem_mudanca')
      }
      expect(db.writes).toHaveLength(writes)
      expect(snapshotOf(db)).toEqual(state)
    })

    it('Portal igual à fonte só grava a base e uma 2ª fonte com o mesmo valor não gera linha', async () => {
      const db = newDb()
      await apply(db, s1, { eta: '2099-02-10' })
      expect(log(db)).toMatchObject({ pending: false, groups: [], lastApplied: { eta: '2099-02-10' } })
      expect((await apply(db, s2, { eta: '2099-02-10' })).outcome).toBe('sem_mudanca')
      expect(log(db).groups).toEqual([])
      expect(processWrites(db)).toBe(0)
    })
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('(6) pares (navio/viagem; número/data da DUIMP) com fontes divergentes', () => {
  const portalDuimp = { duimpNumber: '99/000000-0', duimpRegisteredAt: '2099-02-27T10:00' }
  const pair1 = { vesselName: 'NAVIO TESTE B', voyage: 'V.2', duimpNumber: '99/111111-1', duimpRegisteredAt: '2099-03-01' }
  const pair2 = { vesselName: 'NAVIO TESTE A', voyage: 'V.9', duimpNumber: '99/222222-2', duimpRegisteredAt: '2099-03-05' }

  const vesselPair = (db) => `${proc(db).vesselName}|${proc(db).voyage}`
  const duimpPair = (db) => `${normalizeDocNumber(proc(db).duimpNumber)}|${proc(db).duimpRegisteredAt.slice(0, 10)}`

  describe.each(PAIRS)('%s x %s', (s1, s2) => {
    it('nunca mistura o navio de uma fonte com a viagem de outra, nem o nº de uma DUIMP com a data de outra', async () => {
      const db = await baselinedDb(s1, portalDuimp)
      const vessels = new Set(['NAVIO TESTE A|V.1', `${pair1.vesselName}|${pair1.voyage}`, `${pair2.vesselName}|${pair2.voyage}`])
      const duimps = new Set([
        `${normalizeDocNumber(portalDuimp.duimpNumber)}|2099-02-27`,
        `${normalizeDocNumber(pair1.duimpNumber)}|${pair1.duimpRegisteredAt}`,
        `${normalizeDocNumber(pair2.duimpNumber)}|${pair2.duimpRegisteredAt}`,
      ])
      for (let round = 0; round < 3; round += 1) {
        for (const [id, values] of [[s1, pair1], [s2, pair2]]) {
          await apply(db, id, values)
          expect(vessels.has(vesselPair(db))).toBe(true)
          expect(duimps.has(duimpPair(db))).toBe(true)
          // As duas metades de cada par sempre saem do MESMO write: o log nunca tem uma linha so' de uma delas.
          for (const group of log(db).groups) {
            const fields = group.rows.map((row) => row.field)
            expect(fields.includes('vesselName')).toBe(fields.includes('voyage'))
            expect(fields.includes('duimpNumber')).toBe(fields.includes('duimpRegisteredAt'))
          }
        }
      }
      expectProtectedFieldsIntact(db)
    })

    it('a hora da DUIMP já informada no Portal é preservada quando a fonte só sabe o dia', async () => {
      const db = await baselinedDb(s1, portalDuimp)
      await apply(db, s2, { duimpNumber: pair1.duimpNumber, duimpRegisteredAt: pair1.duimpRegisteredAt })
      expect(proc(db).duimpRegisteredAt).toBe('2099-03-01T10:00')
    })

    // DEFEITO 2 CORRIGIDO (decisao do Lucas, 2026-12-10: "meia edicao manual TRAVA o par inteiro"): o par e' atomico tambem
    // fora do primeiro contato - se qualquer metade esta "editada a mao", a outra tambem vira `editado_a_mao`
    // (MANUAL_EDIT_NOTE, sem escrita, `lastApplied` intacto). Antes, a fonte seguinte aplicava a OUTRA metade (navio novo) e o
    // processo ficava com navio da fonte + viagem do humano. Mais cenarios (par incompleto, depois de aplicado, sombra) em
    // `describe('(6b) ...')`.
    it('metade do par editada à mão trava o par inteiro (navio novo + viagem do humano é mistura)', async () => {
      const db = await baselinedDb(s1)
      await apply(db, s1, { vesselName: 'NAVIO TESTE B', voyage: 'V.2' })
      humanEdit(db, { voyage: 'V.HUMANA' })
      await apply(db, s2, { vesselName: 'NAVIO TESTE A', voyage: 'V.9' })
      expect(`${proc(db).vesselName}|${proc(db).voyage}`).toBe('NAVIO TESTE B|V.HUMANA')
    })

    it('metade da DUIMP editada à mão trava o par inteiro (nº novo + data do humano é mistura)', async () => {
      const db = await baselinedDb(s1, portalDuimp)
      await apply(db, s1, { duimpNumber: pair1.duimpNumber, duimpRegisteredAt: pair1.duimpRegisteredAt })
      humanEdit(db, { duimpRegisteredAt: '2099-03-02T08:00' })
      await apply(db, s2, { duimpNumber: pair2.duimpNumber, duimpRegisteredAt: pair2.duimpRegisteredAt })
      expect(`${normalizeDocNumber(proc(db).duimpNumber)}|${proc(db).duimpRegisteredAt}`).toBe(`${normalizeDocNumber(pair1.duimpNumber)}|2099-03-02T08:00`)
    })
  })

  it('primeiro contato: navio diferente mantém também a viagem; DUIMP com número diferente mantém também a data (qualquer fonte)', async () => {
    for (const id of [HUB, FONTE_A, FONTE_P]) {
      const db = newDb(portalDuimp)
      const original = structuredClone(proc(db))
      const result = await apply(db, id, pair1)
      expect(result.notApplied).toBe(4) // navio, viagem, nº da DUIMP e data: os dois pares ficam inteiros no Portal
      expect(proc(db)).toEqual(original)
      expect(log(db).groups[0].rows.every((row) => row.note === FIRST_CONTACT_NOTE)).toBe(true)
    }
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// Defeito 2 (corrigido): o par e' atomico SEMPRE em 'aplicar'. Meia edicao manual (em qualquer metade) trava o par inteiro.
describe('(6b) par atômico fora do primeiro contato: meia edição manual trava o par inteiro', () => {
  const portalDuimp = { duimpNumber: '99/000000-0', duimpRegisteredAt: '2099-02-27T10:00' }
  const vesselOf = (db) => `${proc(db).vesselName}|${proc(db).voyage}`
  const duimpOf = (db) => `${normalizeDocNumber(proc(db).duimpNumber)}|${proc(db).duimpRegisteredAt}`
  const lastRowsOf = (db) => log(db).groups.at(-1).rows
  const held = (rows) => rows.map((row) => [row.field, row.status, row.note])

  // A fonte ja' aplicou o par (lastApplied de AMBAS as metades existe).
  async function vesselAppliedDb(sourceId) {
    const db = await baselinedDb(sourceId)
    await apply(db, sourceId, { vesselName: 'NAVIO TESTE B', voyage: 'V.2' })
    expect(vesselOf(db)).toBe('NAVIO TESTE B|V.2')
    expect(log(db).lastApplied).toMatchObject({ vesselName: 'NAVIO TESTE B', voyage: 'V.2' })
    return db
  }

  async function duimpAppliedDb(sourceId) {
    const db = await baselinedDb(sourceId, portalDuimp)
    await apply(db, sourceId, { duimpNumber: '99/111111-1', duimpRegisteredAt: '2099-03-01' })
    expect(duimpOf(db)).toBe(normalizeDocNumber('99/111111-1') + '|2099-03-01T10:00')
    return db
  }

  describe.each(PAIRS)('%s x %s', (s1, s2) => {
    it('humano edita a VIAGEM depois de a fonte já ter aplicado o par: nenhuma metade é aplicada, base intacta, sem escrita no processo', async () => {
      const db = await vesselAppliedDb(s1)
      humanEdit(db, { voyage: 'V.HUMANA' })
      const writes = processWrites(db)
      const processBefore = structuredClone(proc(db))
      const lastAppliedBefore = structuredClone(log(db).lastApplied)

      const result = await apply(db, s2, { vesselName: 'NAVIO TESTE C', voyage: 'V.9' })

      expect(result).toEqual({ outcome: 'aplicado', changes: 0, notApplied: 2 })
      expect(held(lastRowsOf(db))).toEqual([
        ['vesselName', 'editado_a_mao', MANUAL_EDIT_NOTE],
        ['voyage', 'editado_a_mao', MANUAL_EDIT_NOTE],
      ])
      expect(processWrites(db)).toBe(writes)
      expect(proc(db)).toEqual(processBefore)
      expect(log(db).lastApplied).toEqual(lastAppliedBefore)
      expectProtectedFieldsIntact(db)
    })

    it('humano edita o NAVIO depois de a fonte já ter aplicado o par: a viagem nova também não entra', async () => {
      const db = await vesselAppliedDb(s1)
      humanEdit(db, { vesselName: 'NAVIO HUMANO' })

      expect(await apply(db, s2, { vesselName: 'NAVIO TESTE C', voyage: 'V.9' })).toEqual({ outcome: 'aplicado', changes: 0, notApplied: 2 })
      expect(vesselOf(db)).toBe('NAVIO HUMANO|V.2')
      expect(held(lastRowsOf(db)).every(([, status, note]) => status === 'editado_a_mao' && note === MANUAL_EDIT_NOTE)).toBe(true)
    })

    it('DUIMP: edição à mão do nº OU da data (depois de aplicado) trava os dois; as duas fontes respeitam', async () => {
      for (const edit of [{ duimpNumber: '99/333333-3' }, { duimpRegisteredAt: '2099-03-02T08:00' }]) {
        const db = await duimpAppliedDb(s1)
        humanEdit(db, edit)
        const edited = duimpOf(db)
        for (const id of [s1, s2]) {
          await apply(db, id, { duimpNumber: '99/444444-4', duimpRegisteredAt: '2099-03-09' })
          expect(duimpOf(db)).toBe(edited)
        }
        expect(held(lastRowsOf(db))).toEqual([
          ['duimpNumber', 'editado_a_mao', MANUAL_EDIT_NOTE],
          ['duimpRegisteredAt', 'editado_a_mao', MANUAL_EDIT_NOTE],
        ])
      }
    })

    it('idempotência e dedupe: a mesma rodada travada repetida não grava nada nem cria grupo; a 1ª linha entra 1x por fonte', async () => {
      const db = await vesselAppliedDb(s1)
      humanEdit(db, { voyage: 'V.HUMANA' })
      await apply(db, s2, { vesselName: 'NAVIO TESTE C', voyage: 'V.9' })
      const state = snapshotOf(db)
      const writes = db.writes.length

      for (let round = 0; round < 3; round += 1) {
        expect(await apply(db, s2, { vesselName: 'NAVIO TESTE C', voyage: 'V.9' })).toEqual({ outcome: 'sem_mudanca', changes: 0, notApplied: 0 })
      }
      expect(db.writes).toHaveLength(writes)
      expect(snapshotOf(db)).toEqual(state)
      expect(log(db).diffSignatures[s2]).toHaveLength(2)
    })

    it('humano desfaz a edição (volta ao valor da base): o par destrava e a fonte aplica as duas metades juntas', async () => {
      const db = await vesselAppliedDb(s1)
      humanEdit(db, { voyage: 'V.HUMANA' })
      await apply(db, s2, { vesselName: 'NAVIO TESTE C', voyage: 'V.9' })
      humanEdit(db, { voyage: 'V.2' })

      expect(await apply(db, s2, { vesselName: 'NAVIO TESTE C', voyage: 'V.9' })).toMatchObject({ outcome: 'aplicado', changes: 2, notApplied: 0 })
      expect(vesselOf(db)).toBe('NAVIO TESTE C|V.9')
    })
  })

  describe('par incompleto (a fonte envia só uma metade)', () => {
    it('só a viagem vem do Hub e o NAVIO está editado à mão: a viagem não aplica (MANUAL_EDIT_NOTE)', async () => {
      const db = await vesselAppliedDb(HUB)
      humanEdit(db, { vesselName: 'NAVIO HUMANO' })
      const writes = processWrites(db)

      expect(await apply(db, HUB, { voyage: 'V.9' })).toEqual({ outcome: 'aplicado', changes: 0, notApplied: 1 })
      expect(held(lastRowsOf(db))).toEqual([['voyage', 'editado_a_mao', MANUAL_EDIT_NOTE]])
      expect(vesselOf(db)).toBe('NAVIO HUMANO|V.2')
      expect(processWrites(db)).toBe(writes)
    })

    it('só o nº da DUIMP vem do Hub e a DATA está editada à mão: o nº não aplica', async () => {
      const db = await duimpAppliedDb(HUB)
      humanEdit(db, { duimpRegisteredAt: '2099-03-02T08:00' })

      expect(await apply(db, HUB, { duimpNumber: '99/555555-5' })).toEqual({ outcome: 'aplicado', changes: 0, notApplied: 1 })
      expect(proc(db).duimpNumber).toBe('99/111111-1')
    })

    it('a outra metade NÃO foi enviada e NÃO está editada: a enviada aplica normalmente e a ausente fica como está', async () => {
      const db = await vesselAppliedDb(HUB)

      expect(await apply(db, HUB, { voyage: 'V.9' })).toMatchObject({ outcome: 'aplicado', changes: 1, notApplied: 0 })
      expect(vesselOf(db)).toBe('NAVIO TESTE B|V.9')
      expect(log(db).lastApplied).toMatchObject({ vesselName: 'NAVIO TESTE B', voyage: 'V.9' })

      expect(await apply(db, HUB, { vesselName: 'NAVIO TESTE C' })).toMatchObject({ outcome: 'aplicado', changes: 1, notApplied: 0 })
      expect(vesselOf(db)).toBe('NAVIO TESTE C|V.9')
    })

    it('a metade ausente sem base (nunca vista pela fonte) não conta como editada: a enviada aplica', async () => {
      const db = newDb()
      await apply(db, HUB, { vesselName: 'NAVIO TESTE A' }) // 1o contato so' do navio: base so' do navio
      expect(log(db).lastApplied).toEqual({ vesselName: 'NAVIO TESTE A' })

      expect(await apply(db, HUB, { vesselName: 'NAVIO TESTE C' })).toMatchObject({ outcome: 'aplicado', changes: 1, notApplied: 0 })
      expect(vesselOf(db)).toBe('NAVIO TESTE C|V.1')
    })
  })

  it('metade com base editada à mão + outra metade só no primeiro contato: nenhuma entra (uma com cada nota)', async () => {
    const db = newDb()
    await apply(db, HUB, { vesselName: 'NAVIO TESTE A' }) // base so' do navio; a viagem nao tem base
    humanEdit(db, { vesselName: 'NAVIO HUMANO' })

    expect(await apply(db, HUB, { vesselName: 'NAVIO TESTE C', voyage: 'V.9' })).toEqual({ outcome: 'aplicado', changes: 0, notApplied: 2 })
    expect(held(lastRowsOf(db))).toEqual([
      ['vesselName', 'editado_a_mao', MANUAL_EDIT_NOTE],
      ['voyage', 'editado_a_mao', FIRST_CONTACT_NOTE],
    ])
    expect(vesselOf(db)).toBe('NAVIO HUMANO|V.1')
  })

  it('primeiro contato continua igual: par diferente fica inteiro no Portal com FIRST_CONTACT_NOTE e a base vira o valor do Hub', async () => {
    const db = newDb(portalDuimp)
    const original = structuredClone(proc(db))
    const result = await apply(db, HUB, { vesselName: 'NAVIO TESTE B', voyage: 'V.2', duimpNumber: '99/111111-1', duimpRegisteredAt: '2099-03-01' })

    expect(result).toEqual({ outcome: 'aplicado', changes: 0, notApplied: 4 })
    expect(proc(db)).toEqual(original)
    expect(lastRowsOf(db).every((row) => row.note === FIRST_CONTACT_NOTE && row.status === 'editado_a_mao')).toBe(true)
    expect(log(db).lastApplied).toMatchObject({ vesselName: 'NAVIO TESTE B', voyage: 'V.2', duimpNumber: '99/111111-1', duimpRegisteredAt: '2099-03-01T10:00' })
  })

  it('a trava vale só em aplicar: a SOMBRA fica idêntica (só log; o par não é travado por metade editada)', async () => {
    const db = await vesselAppliedDb(HUB)
    humanEdit(db, { voyage: 'V.HUMANA' })
    const processBefore = structuredClone(proc(db))
    const lastAppliedBefore = structuredClone(log(db).lastApplied)

    expect(await apply(db, HUB, { vesselName: 'NAVIO TESTE C', voyage: 'V.9' }, { mode: 'sombra' })).toMatchObject({ outcome: 'sombra' })
    // Regra de sombra de sempre: so' a metade editada vira `editado_a_mao`; a outra e' so' "prevista" (`sombra`), sem nota.
    expect(held(lastRowsOf(db))).toEqual([
      ['vesselName', 'sombra', ''],
      ['voyage', 'editado_a_mao', MANUAL_EDIT_NOTE],
    ])
    expect(proc(db)).toEqual(processBefore)
    expect(log(db).lastApplied).toEqual(lastAppliedBefore)
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('(7) fonte nova registrada depois do Hub em processo que já tem a base e os grupos do Hub', () => {
  async function hubHistoryDb() {
    registerSyntheticSources([]) // so' o Hub existe
    const db = await baselinedDb(HUB)
    await apply(db, HUB, { eta: '2099-02-17' })
    expect(markSeen(db, log(db).lastAt)).toEqual({ denied: false })
    await apply(db, HUB, { vesselName: 'NAVIO TESTE B', voyage: 'V.2' })
    humanEdit(db, { eta: '2099-02-19' })
    await apply(db, HUB, { eta: '2099-02-24' }) // editado_a_mao do Hub: deixa diffSignatures[HUB] preenchido
    return db
  }

  it('a fonte nova só passa a valer depois de registrada (antes, fecha sem escrita)', async () => {
    const db = await hubHistoryDb()
    const state = snapshotOf(db)
    const writes = db.writes.length
    await expect(apply(db, FONTE_A, { etd: '2099-01-02' })).rejects.toThrow('fonte_desconhecida')
    expect(db.writes).toHaveLength(writes)
    expect(snapshotOf(db)).toEqual(state)
  })

  it('preserva sources, groups, seen*, lastApplied e diffSignatures do Hub e soma a fonte nova', async () => {
    const db = await hubHistoryDb()
    const before = structuredClone(log(db))
    expect(before.sources).toEqual([HUB])
    expect(before.seenUpTo).not.toBe('')
    expect(before.diffSignatures[HUB]).toHaveLength(1)

    registerSyntheticSources([FONTE_A])
    expect(await apply(db, FONTE_A, { etd: '2099-01-02' })).toEqual({ outcome: 'aplicado', changes: 1, notApplied: 0 })

    const after = log(db)
    expect(after.sources).toEqual([HUB, FONTE_A])
    expect(after.groups.slice(0, before.groups.length)).toEqual(before.groups)
    expect(after.groups.at(-1)).toMatchObject({ source: FONTE_A, mode: 'aplicar', rows: [{ field: 'etd', after: '2099-01-02', status: 'aplicado' }] })
    expect(after).toMatchObject({
      seenUpTo: before.seenUpTo,
      seenAt: before.seenAt,
      seenById: before.seenById,
      seenByName: before.seenByName,
      pending: true,
    })
    expect(after.lastApplied).toEqual({ ...before.lastApplied, etd: '2099-01-02' })
    expect(after.diffSignatures[HUB]).toEqual(before.diffSignatures[HUB])
    expect(after.diffSignatures[FONTE_A]).toEqual([])
    expect(proc(db).updatedById).toBe(`${INTEGRATION_ACTOR_PREFIX}${FONTE_A}`)
    expect(proc(db).eta).toBe('2099-02-19') // a edicao manual segue intacta
  })

  it('o dedupe do Hub continua funcionando depois que a fonte nova entrou', async () => {
    const db = await hubHistoryDb()
    registerSyntheticSources([FONTE_A])
    await apply(db, FONTE_A, { etd: '2099-01-02' })
    const writes = db.writes.length
    expect((await apply(db, HUB, { eta: '2099-02-24' })).outcome).toBe('sem_mudanca')
    expect(db.writes).toHaveLength(writes)
  })

  it('teto 20 x 20 preservado: o grupo da fonte nova entra e corta só o mais antigo do Hub', async () => {
    registerSyntheticSources([])
    const db = await baselinedDb(HUB)
    for (let day = 1; day <= INTEGRATION_MAX_GROUPS; day += 1) {
      await apply(db, HUB, { eta: `2099-03-${String(day).padStart(2, '0')}` })
    }
    expect(log(db).groups).toHaveLength(INTEGRATION_MAX_GROUPS)
    const hubGroups = structuredClone(log(db).groups)

    registerSyntheticSources([FONTE_A])
    await apply(db, FONTE_A, { etd: '2099-01-02' })
    const { groups, sources } = log(db)
    expect(groups).toHaveLength(INTEGRATION_MAX_GROUPS)
    expect(groups.slice(0, -1)).toEqual(hubGroups.slice(1))
    expect(groups.at(-1).source).toBe(FONTE_A)
    expect(sources).toEqual([HUB, FONTE_A])
    for (const group of groups) expect(group.rows.length).toBeLessThanOrEqual(INTEGRATION_MAX_ROWS)
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('(8) pending/aviso entre fontes', () => {
  describe.each(PAIRS)('%s x %s', (s1, s2) => {
    it('a mudança da fonte B acende pending mesmo com o aviso da fonte A já visto, e o "visto" antigo é preservado', async () => {
      const db = await baselinedDb(s1)
      await apply(db, s1, { eta: '2099-02-17' })
      const lastAtA = log(db).lastAt
      expect(viewOf(db)).toMatchObject({ sourceIds: [s1], rowCount: 1 })
      expect(markSeen(db, lastAtA)).toEqual({ denied: false })
      expect(viewOf(db)).toBeNull()

      await apply(db, s2, { etd: '2099-01-02' })
      const entry = log(db)
      expect(entry.pending).toBe(true)
      expect(entry.lastAt).not.toBe(lastAtA)
      expect(entry).toMatchObject({ seenUpTo: lastAtA, seenAt: 'SERVER_TS_VISTO', seenById: 'uid-admin-1' })
      // seenUpTo separa o que ja' foi visto (grupos com `at` <= seenUpTo) do que a fonte B trouxe depois.
      expect(entry.groups.filter((group) => group.at > entry.seenUpTo).map((group) => group.source)).toEqual([s2])
      const view = viewOf(db)
      expect(view.sourceIds).toContain(s2)
      expect(view.groups.at(-1)).toMatchObject({ source: s2, rows: [{ field: 'etd', after: '2099-01-02' }] })
    })

    it('"Marcar como visto" com o aviso carregado ANTES de B é negado e não apaga o que B trouxe', async () => {
      const db = await baselinedDb(s1)
      await apply(db, s1, { eta: '2099-02-17' })
      const loadedByTheScreen = log(db).lastAt
      await apply(db, s2, { etd: '2099-01-02' }) // B grava depois que a tela carregou

      expect(markSeen(db, loadedByTheScreen)).toEqual({ denied: true })
      expect(log(db).pending).toBe(true)
      expect(viewOf(db).sourceIds).toContain(s2)

      // Com o lastAt novo o visto passa e apaga SO' o aviso (pending), nunca os grupos nem a base.
      const groupsBefore = structuredClone(log(db).groups)
      const lastAppliedBefore = structuredClone(log(db).lastApplied)
      expect(markSeen(db, log(db).lastAt)).toEqual({ denied: false })
      expect(log(db)).toMatchObject({ pending: false, groups: groupsBefore, lastApplied: lastAppliedBefore })
      expect(viewOf(db)).toBeNull()
    })

    it('depois do visto, reprocessar as mesmas rodadas das duas fontes não acende pending; valor novo acende', async () => {
      const db = await baselinedDb(s1)
      await apply(db, s1, { eta: '2099-02-17' })
      await apply(db, s2, { etd: '2099-01-02' })
      markSeen(db, log(db).lastAt)
      const seenState = snapshotOf(db)
      const writes = db.writes.length

      expect((await apply(db, s1, { eta: '2099-02-17' })).outcome).toBe('sem_mudanca')
      expect((await apply(db, s2, { etd: '2099-01-02' })).outcome).toBe('sem_mudanca')
      expect(db.writes).toHaveLength(writes)
      expect(snapshotOf(db)).toEqual(seenState)
      expect(log(db).pending).toBe(false)

      await apply(db, s1, { vesselName: 'NAVIO TESTE B', voyage: 'V.2' })
      expect(log(db).pending).toBe(true)
    })

    it('uma linha só editado_a_mao de B também acende o aviso (a trava manual é informação)', async () => {
      const db = await baselinedDb(s1)
      await apply(db, s1, { etd: '2099-01-02' })
      humanEdit(db, { etd: '2099-01-03' })
      markSeen(db, log(db).lastAt)

      expect(await apply(db, s2, { etd: '2099-01-20' })).toEqual({ outcome: 'aplicado', changes: 0, notApplied: 1 })
      expect(log(db).pending).toBe(true)
      expect(viewOf(db)).toMatchObject({ sourceIds: expect.arrayContaining([s2]), allApplied: false })
    })

    // DEFEITO 3 CORRIGIDO (decisao do Lucas, 2026-12-10: horario COM SEGUNDOS): `lastAt`/`at` tinham resolucao de MINUTO e a
    // trava da rule e' `seenUpTo == lastAt`. Se A e B gravavam no mesmo minuto e o admin carregava o aviso entre as duas, o
    // "visto" de A era aceito depois da gravacao de B e escondia o que B trouxe. Agora o carimbo e' 'YYYY-MM-DD HH:mm:ss'
    // (sem mudar as rules). Limite residual: duas gravacoes no MESMO segundo ainda colidem (teste abaixo documenta).
    it('aviso carregado antes de B gravar NO MESMO MINUTO (segundos diferentes) não pode ser marcado como visto', async () => {
      const db = await baselinedDb(s1)
      await apply(db, s1, { eta: '2099-02-17' }, { at: '2099-01-15 09:00:05' })
      const loadedByTheScreen = log(db).lastAt
      await apply(db, s2, { etd: '2099-01-02' }, { at: '2099-01-15 09:00:35' })

      expect(log(db).lastAt).toBe('2099-01-15 09:00:35')
      expect(markSeen(db, loadedByTheScreen)).toEqual({ denied: true })
      expect(log(db).pending).toBe(true)
      expect(viewOf(db).sourceIds).toContain(s2)
    })

    it('LIMITE RESIDUAL: duas gravações no MESMO segundo ainda colidem (o visto antigo é aceito); o contador `revision` foi descartado', async () => {
      const db = await baselinedDb(s1)
      const second = '2099-01-15 09:00:05'
      await apply(db, s1, { eta: '2099-02-17' }, { at: second })
      const loadedByTheScreen = log(db).lastAt
      await apply(db, s2, { etd: '2099-01-02' }, { at: second })

      expect(markSeen(db, loadedByTheScreen)).toEqual({ denied: false })
      expect(log(db).pending).toBe(false)
    })
  })

  describe('formato do carimbo: com segundos (novo) e HH:mm (documentos antigos) convivem', () => {
    const LEGACY = '2099-01-15 09:00'
    const NEW = '2099-01-15 09:00:30'

    it('grava `lastAt` e `at` do grupo exatamente como recebidos (com segundos ou HH:mm); `nextAt()` já usa segundos', async () => {
      const db = await baselinedDb(HUB)
      await apply(db, HUB, { eta: '2099-02-17' })
      expect(log(db).lastAt).toMatch(/^2099-01-15 \d{2}:\d{2}:\d{2}$/)
      expect(log(db).groups.at(-1).at).toBe(log(db).lastAt)

      await apply(db, HUB, { etd: '2099-01-02' }, { at: LEGACY })
      expect(log(db).lastAt).toBe(LEGACY)
      await apply(db, HUB, { etd: '2099-01-03' }, { at: NEW })
      expect(log(db)).toMatchObject({ lastAt: NEW })
      expect(log(db).groups.map((group) => group.at).slice(-2)).toEqual([LEGACY, NEW])
    })

    it.each([
      ['2099-01-15T09:00:30'],
      ['2099-01-15 09:00:3'],
      ['2099-01-15 09:00:30.5'],
      ['2099-01-15 9:00:30'],
      ['2099-02-31 09:00:30'],
    ])('carimbo fora do formato (%s) é rejeitado antes de abrir a transação', async (at) => {
      const db = newDb()
      await expect(apply(db, HUB, { eta: '2099-02-17' }, { at })).rejects.toThrow('data_invalida')
      expect(db.writes).toEqual([])
    })

    it('ordenação como texto: HH:mm < HH:mm:ss do mesmo minuto < minuto seguinte (grupos antigos e novos no mesmo documento)', () => {
      const stamps = ['2099-01-15 09:01', NEW, LEGACY, '2099-01-15 09:00:05', '2099-01-14 23:59:59']
      expect([...stamps].sort()).toEqual(['2099-01-14 23:59:59', LEGACY, '2099-01-15 09:00:05', NEW, '2099-01-15 09:01'])
    })

    it('leitura mista: visto gravado com HH:mm e aviso novo com segundos no mesmo minuto => pending, visto antigo negado, grupo novo > seenUpTo', async () => {
      const db = await baselinedDb(HUB)
      await apply(db, HUB, { eta: '2099-02-17' }, { at: LEGACY })
      expect(markSeen(db, log(db).lastAt)).toEqual({ denied: false })
      expect(log(db).seenUpTo).toBe(LEGACY)
      expect(viewOf(db)).toBeNull()

      await apply(db, HUB, { etd: '2099-01-02' }, { at: NEW })
      const entry = log(db)
      expect(entry).toMatchObject({ pending: true, lastAt: NEW, seenUpTo: LEGACY })
      expect(entry.groups.filter((group) => group.at > entry.seenUpTo).map((group) => group.at)).toEqual([NEW])
      expect(viewOf(db)).toMatchObject({ lastAt: NEW, rowCount: 2 }) // a tela mostra todos os grupos ainda pendentes
      expect(markSeen(db, LEGACY)).toEqual({ denied: true })
      expect(markSeen(db, NEW)).toEqual({ denied: false })
      expect(viewOf(db)).toBeNull()
    })

    it('o front guarda o `lastAt` com segundos como veio (é o que a rule compara) e o visto só passa com o valor exato', () => {
      const normalized = normalizeIntegrationUpdate(PROCESS_ID, { lastAt: NEW, pending: true, groups: [{ source: HUB, at: NEW, mode: 'aplicar', rows: [{ field: 'eta', status: 'aplicado' }] }] })
      expect(normalized).toMatchObject({ lastAt: NEW, groups: [{ at: NEW }] })
      expect(getVisibleIntegrationUpdate(normalized, { includeShadow: false })).toMatchObject({ lastAt: NEW })
    })

    it('a rule não valida formato nem tamanho de lastAt/seenUpTo (só igualdade): nada a mudar em firestore.rules', () => {
      const rules = readFileSync(join(here, '../../firestore.rules'), 'utf8')
      const block = /match \/integrationUpdates\/\{processId\} \{[\s\S]*?\n    \}/.exec(rules)[0]
      expect(block).toContain('request.resource.data.seenUpTo == resource.data.lastAt')
      expect(block).not.toMatch(/matches\(|\.size\(\)|lastAt\.|seenUpTo\./)
    })
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('(9) processo inexistente, modo inválido, fonte desconhecida e fonte inelegível fecham sem escrita', () => {
  describe.each([HUB, FONTE_A, FONTE_B, FONTE_P])('fonte %s', (id) => {
    it('processo inexistente: sem escrita', async () => {
      const empty = createFakeDb()
      expect(await apply(empty, id, { eta: '2099-02-17' })).toEqual({ outcome: 'processo_inexistente', changes: 0, notApplied: 0 })
      expect(empty.writes).toEqual([])
      expect(empty.store.size).toBe(0)
    })

    it('modo inválido, processo e data inválidos: lançam antes de abrir a transação e não escrevem', async () => {
      const db = newDb()
      const state = snapshotOf(db)
      await expect(apply(db, id, { eta: '2099-02-17' }, { mode: 'talvez' })).rejects.toThrow('modo_invalido')
      await expect(apply(db, id, { eta: '2099-02-17' }, { processId: '' })).rejects.toThrow('processo_invalido')
      await expect(apply(db, id, { eta: '2099-02-17' }, { at: '2099-02-31 08:00' })).rejects.toThrow('data_invalida')
      expect(db.writes).toEqual([])
      expect(snapshotOf(db)).toEqual(state)
    })
  })

  it('fonte desconhecida (nunca registrada) lança e não escreve', async () => {
    const db = newDb()
    await expect(apply(db, 'fonte-z', { eta: '2099-02-17' })).rejects.toThrow('fonte_desconhecida')
    expect(db.writes).toEqual([])
  })

  it('db inválido lança', async () => {
    await expect(apply({}, HUB, { eta: '2099-02-17' })).rejects.toThrow('db_invalido')
  })

  it.each([
    ['forwarder de outro agente', { forwarderName: 'Outro Agente Sintético' }],
    ['forwarder vazio', { forwarderName: '' }],
  ])('agente fora dos aliases do processo (%s) fecha como fonte_inelegivel, sem escrita; as permanentes seguem valendo', async (_label, overrides) => {
    const db = newDb(overrides)
    const state = snapshotOf(db)
    for (const id of [FONTE_A, FONTE_B]) {
      expect(await apply(db, id, { eta: '2099-02-17' })).toEqual({ outcome: 'fonte_inelegivel', changes: 0, notApplied: 0 })
    }
    expect(db.writes).toEqual([])
    expect(snapshotOf(db)).toEqual(state)

    for (const id of [HUB, FONTE_P]) {
      const permanentDb = newDb(overrides)
      expect((await apply(permanentDb, id, { eta: '2099-02-17' })).outcome).not.toBe('fonte_inelegivel')
    }
  })

  it('a fonte inelegível não perturba o que a elegível já gravou', async () => {
    const db = await baselinedDb(HUB)
    await apply(db, HUB, { eta: '2099-02-17' })
    humanEdit(db, { forwarderName: 'Outro Agente Sintético' })
    const state = snapshotOf(db)
    expect((await apply(db, FONTE_A, { eta: '2099-02-24' })).outcome).toBe('fonte_inelegivel')
    expect(snapshotOf(db)).toEqual(state)
  })
})

// ---------------------------------------------------------------------------------------------------------------------
describe('(10) idempotência: reprocessar a mesma rodada de cada fonte não duplica linha nem regrava', () => {
  describe.each(PAIRS)('%s x %s', (s1, s2) => {
    it('aplicar: rodada mista (aplicado + editado à mão + primeiro contato) repetida N vezes = estado idêntico', async () => {
      const db = await baselinedDb(s1)
      humanEdit(db, { etd: '2099-01-09' }) // trava o ETD
      const roundOne = { eta: '2099-02-17', etd: '2099-01-20', duimpNumber: '99/333333-3', duimpRegisteredAt: '2099-03-01' }
      const roundTwo = { etd: '2099-01-25', voyage: 'V.1' }
      await apply(db, s1, roundOne)
      await apply(db, s2, roundTwo)
      const state = snapshotOf(db)
      const writes = db.writes.length

      for (let pass = 0; pass < 3; pass += 1) {
        expect(await apply(db, s1, roundOne)).toEqual({ outcome: 'sem_mudanca', changes: 0, notApplied: 0 })
        expect(await apply(db, s2, roundTwo)).toEqual({ outcome: 'sem_mudanca', changes: 0, notApplied: 0 })
      }
      expect(db.writes).toHaveLength(writes)
      expect(snapshotOf(db)).toEqual(state)
      expectProtectedFieldsIntact(db)
    })

    it('sombra: duas fontes em sombra só gravam o log; repetir não duplica e o processo e a base ficam intactos', async () => {
      const db = await baselinedDb(s1)
      const original = structuredClone(proc(db))
      const baseBefore = structuredClone(log(db).lastApplied)
      const r1 = await apply(db, s1, { eta: '2099-02-17' }, { mode: 'sombra' })
      const r2 = await apply(db, s2, { eta: '2099-02-24' }, { mode: 'sombra' })
      expect([r1.outcome, r2.outcome]).toEqual(['sombra', 'sombra'])
      expect(log(db).groups.map((group) => [group.source, group.mode, group.rows[0].status])).toEqual([
        [s1, 'sombra', 'sombra'],
        [s2, 'sombra', 'sombra'],
      ])
      const state = snapshotOf(db)
      const writes = db.writes.length

      for (let pass = 0; pass < 3; pass += 1) {
        expect((await apply(db, s1, { eta: '2099-02-17' }, { mode: 'sombra' })).outcome).toBe('sem_mudanca')
        expect((await apply(db, s2, { eta: '2099-02-24' }, { mode: 'sombra' })).outcome).toBe('sem_mudanca')
      }
      expect(db.writes).toHaveLength(writes)
      expect(snapshotOf(db)).toEqual(state)
      expect(proc(db)).toEqual(original)
      expect(log(db).lastApplied).toEqual(baseBefore)
    })

    it('modos misturados: fonte em sombra nunca altera o processo nem a base que a fonte em aplicar construiu', async () => {
      const db = await baselinedDb(s1)
      await apply(db, s1, { eta: '2099-02-17' })
      const processAfterApply = structuredClone(proc(db))
      const baseAfterApply = structuredClone(log(db).lastApplied)

      expect((await apply(db, s2, { eta: '2099-02-24', etd: '2099-01-02' }, { mode: 'sombra' })).outcome).toBe('sombra')
      expect(proc(db)).toEqual(processAfterApply)
      expect(log(db).lastApplied).toEqual(baseAfterApply)
      expect(log(db).groups.at(-1)).toMatchObject({ source: s2, mode: 'sombra' })

      const writes = db.writes.length
      expect((await apply(db, s2, { eta: '2099-02-24', etd: '2099-01-02' }, { mode: 'sombra' })).outcome).toBe('sem_mudanca')
      expect((await apply(db, s1, { eta: '2099-02-17' })).outcome).toBe('sem_mudanca')
      expect(db.writes).toHaveLength(writes)
    })
  })

  it('o aplicador nunca usa toISOString (datas em texto)', () => {
    const text = readFileSync(join(here, '../../functions/src/integrations/applyIntegrationChanges.js'), 'utf8')
    expect(text).not.toMatch(/toISOString/)
  })
})
