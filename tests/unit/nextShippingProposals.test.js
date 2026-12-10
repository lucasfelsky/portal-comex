// Proposta da Next Shipping: gravacao no store (assinatura, ignorada, notificada) e decisao do admin (aplicar/ignorar)
// com um Firestore falso em memoria. Dados sinteticos.
import { describe, expect, it } from 'vitest'

import { applyIntegrationChanges, diffProcessFields } from '../../functions/src/integrations/applyIntegrationChanges.js'
import { pickRebaselineFields, rebaselineLastApplied } from '../../functions/src/integrations/rebaselineLastApplied.js'
import { createNextShippingProposals, ProposalError } from '../../functions/src/nextShipping/nextShippingProposals.js'
import { createNextShippingStore } from '../../functions/src/nextShipping/nextShippingStore.js'

function createFakeDb(initial = {}) {
  const data = new Map(Object.entries(initial))
  const key = (collection, id) => `${collection}/${id}`
  const writes = []
  const snap = (path) => ({
    exists: data.has(path),
    data: () => (data.has(path) ? structuredClone(data.get(path)) : undefined),
  })
  const ref = (path) => ({
    path,
    get: async () => snap(path),
    set: async (value, options) => {
      writes.push(['set', path])
      data.set(path, options?.merge ? { ...(data.get(path) ?? {}), ...value } : value)
    },
    update: async (value) => {
      writes.push(['update', path])
      data.set(path, { ...data.get(path), ...value })
    },
    delete: async () => {
      writes.push(['delete', path])
      data.delete(path)
    },
  })
  const db = {
    collection: (collection) => ({ doc: (id) => ref(key(collection, id)) }),
    runTransaction: async (callback) => {
      const pending = []
      const transaction = {
        get: async (target) => target.get(),
        set: (target, value) => pending.push(() => target.set(value)),
        update: (target, value) => pending.push(() => target.update(value)),
      }
      const result = await callback(transaction)
      for (const apply of pending) await apply()
      return result
    },
  }
  return { db, data, writes }
}

const CHANGES = [
  { field: 'eta', from: '2099-02-01', to: '2099-02-05' },
  { field: 'vesselName', from: '', to: 'MV TESTE' },
]
const PATCH = { eta: '2099-02-05', vesselName: 'MV TESTE', etaOriginal: '2099-02-01' }
const proposalInput = (signature = 'sig-1') => ({ signature, patch: PATCH, changes: CHANGES, shipmentId: 5 })
const ADMIN = { uid: 'admin-1', name: 'Admin Teste' }

describe('store: saveProposal', () => {
  it('sem proposta: grava pendente e pede aviso; nunca toca em processes', async () => {
    const { db, data, writes } = createFakeDb({ 'processes/p1': { eta: '2099-02-01' } })
    const store = createNextShippingStore({ db, serverTimestamp: () => 'TS' })

    const saved = await store.saveProposal('p1', proposalInput())

    expect(saved).toEqual({ state: 'nova', needsNotify: true })
    expect(data.get('nextShippingProposals/p1')).toMatchObject({
      status: 'pending',
      signature: 'sig-1',
      patch: PATCH,
      changes: CHANGES,
      shipmentId: 5,
      notifiedSignature: null,
    })
    expect(writes.some(([, path]) => path.startsWith('processes/'))).toBe(false)
  })

  it('mesma assinatura pendente: nao reescreve; avisa so se a notificacao ainda nao saiu', async () => {
    const { db } = createFakeDb()
    const store = createNextShippingStore({ db, serverTimestamp: () => 'TS' })
    await store.saveProposal('p1', proposalInput())

    expect(await store.saveProposal('p1', proposalInput())).toEqual({ state: 'pendente', needsNotify: true })
    await store.markProposalNotified('p1', 'sig-1')
    expect(await store.saveProposal('p1', proposalInput())).toEqual({ state: 'pendente', needsNotify: false })
  })

  it('assinatura diferente substitui a proposta e avisa de novo', async () => {
    const { db, data } = createFakeDb()
    const store = createNextShippingStore({ db, serverTimestamp: () => 'TS' })
    await store.saveProposal('p1', proposalInput('sig-1'))
    await store.markProposalNotified('p1', 'sig-1')

    expect(await store.saveProposal('p1', proposalInput('sig-2'))).toEqual({ state: 'nova', needsNotify: true })
    expect(data.get('nextShippingProposals/p1')).toMatchObject({ signature: 'sig-2', notifiedSignature: null })
  })

  it('mesma assinatura ja ignorada continua ignorada, sem aviso', async () => {
    const { db, data } = createFakeDb({
      'nextShippingProposals/p1': { status: 'dismissed', signature: 'sig-1' },
    })
    const store = createNextShippingStore({ db, serverTimestamp: () => 'TS' })

    expect(await store.saveProposal('p1', proposalInput('sig-1'))).toEqual({ state: 'ignorada', needsNotify: false })
    expect(data.get('nextShippingProposals/p1').status).toBe('dismissed')
  })

  it('mesma assinatura ja aplicada (rodada leu o processo antes do aplicar) nao ressuscita a proposta nem avisa', async () => {
    const { db, data } = createFakeDb({ 'nextShippingProposals/p1': { status: 'applied', signature: 'sig-1' } })
    const store = createNextShippingStore({ db, serverTimestamp: () => 'TS' })
    expect(await store.saveProposal('p1', proposalInput('sig-1'))).toEqual({ state: 'ignorada', needsNotify: false })
    expect(data.get('nextShippingProposals/p1').status).toBe('applied')
  })

  it('assinatura diferente de proposta ja aplicada gera proposta nova', async () => {
    const { db, data } = createFakeDb({ 'nextShippingProposals/p1': { status: 'applied', signature: 'sig-0' } })
    const store = createNextShippingStore({ db, serverTimestamp: () => 'TS' })
    expect(await store.saveProposal('p1', proposalInput('sig-1'))).toEqual({ state: 'nova', needsNotify: true })
    expect(data.get('nextShippingProposals/p1').status).toBe('pending')
  })

  it('markProposalNotified ignora proposta que mudou no meio da rodada', async () => {
    const { db, data } = createFakeDb({ 'nextShippingProposals/p1': { status: 'pending', signature: 'sig-2', notifiedSignature: null } })
    await createNextShippingStore({ db }).markProposalNotified('p1', 'sig-1')
    expect(data.get('nextShippingProposals/p1').notifiedSignature).toBeNull()
  })

  it('clearProposal apaga a proposta existente e e silencioso quando nao ha', async () => {
    const { db, data } = createFakeDb({ 'nextShippingProposals/p1': { status: 'pending', signature: 'sig-1' } })
    const store = createNextShippingStore({ db })
    await store.clearProposal('p1')
    await store.clearProposal('p2')
    expect(data.has('nextShippingProposals/p1')).toBe(false)
  })
})

describe('applyProposal / dismissProposal', () => {
  const pendingDb = (processData = { eta: '2099-02-01', vesselName: '' }) =>
    createFakeDb({
      'processes/p1': processData,
      'nextShippingProposals/p1': { status: 'pending', signature: 'sig-1', patch: PATCH, changes: CHANGES },
    })

  it('aplica so os campos permitidos, com o admin como autor, e marca a proposta como aplicada', async () => {
    const { db, data } = pendingDb()
    const proposals = createNextShippingProposals({ db, serverTimestamp: () => 'TS' })

    const result = await proposals.applyProposal({ processId: 'p1', signature: 'sig-1', actor: ADMIN })

    expect(result.fields.sort()).toEqual(['eta', 'etaOriginal', 'vesselName'])
    expect(data.get('processes/p1')).toEqual({
      eta: '2099-02-05',
      etaOriginal: '2099-02-01',
      vesselName: 'MV TESTE',
      updatedById: 'admin-1',
      updatedByName: 'Admin Teste',
      updatedAt: 'TS',
    })
    expect(data.get('nextShippingProposals/p1')).toMatchObject({ status: 'applied', appliedById: 'admin-1' })
  })

  it('nao sobrescreve etaOriginal que alguem preencheu depois da sugestao', async () => {
    const { db, data } = pendingDb({ eta: '2099-02-01', vesselName: '', etaOriginal: '2099-01-20' })
    await createNextShippingProposals({ db, serverTimestamp: () => 'TS' }).applyProposal({
      processId: 'p1',
      signature: 'sig-1',
      actor: ADMIN,
    })
    expect(data.get('processes/p1')).toMatchObject({ eta: '2099-02-05', etaOriginal: '2099-01-20' })
  })

  it('campo fora da lista permitida no patch e descartado', async () => {
    const { db, data } = createFakeDb({
      'processes/p1': { eta: '2099-02-01', vesselName: '' },
      'nextShippingProposals/p1': {
        status: 'pending',
        signature: 'sig-1',
        patch: { eta: '2099-02-05', processStatus: 'Carga recebida', berthedAt: '2099-02-04' },
        changes: [{ field: 'eta', from: '2099-02-01', to: '2099-02-05' }],
      },
    })
    await createNextShippingProposals({ db, serverTimestamp: () => 'TS' }).applyProposal({
      processId: 'p1',
      signature: 'sig-1',
      actor: ADMIN,
    })
    const process = data.get('processes/p1')
    expect(process.processStatus).toBeUndefined()
    expect(process.berthedAt).toBeUndefined()
    expect(process.eta).toBe('2099-02-05')
  })

  it('assinatura diferente da que o admin viu: proposta_mudou, nada gravado', async () => {
    const { db, data } = pendingDb()
    await expect(
      createNextShippingProposals({ db }).applyProposal({ processId: 'p1', signature: 'outra', actor: ADMIN })
    ).rejects.toMatchObject({ code: 'proposta_mudou' })
    expect(data.get('processes/p1')).toEqual({ eta: '2099-02-01', vesselName: '' })
    expect(data.get('nextShippingProposals/p1').status).toBe('pending')
  })

  it('processo editado depois da sugestao: processo_mudou, nada gravado', async () => {
    const { db, data } = pendingDb({ eta: '2099-02-03', vesselName: '' })
    await expect(
      createNextShippingProposals({ db }).applyProposal({ processId: 'p1', signature: 'sig-1', actor: ADMIN })
    ).rejects.toMatchObject({ code: 'processo_mudou' })
    expect(data.get('processes/p1').eta).toBe('2099-02-03')
    expect(data.get('nextShippingProposals/p1').status).toBe('pending')
  })

  it('sem proposta pendente (ja aplicada, ignorada ou inexistente): proposta_inexistente', async () => {
    for (const status of ['applied', 'dismissed']) {
      const { db } = createFakeDb({
        'processes/p1': { eta: '2099-02-01' },
        'nextShippingProposals/p1': { status, signature: 'sig-1', patch: PATCH, changes: CHANGES },
      })
      await expect(
        createNextShippingProposals({ db }).applyProposal({ processId: 'p1', signature: 'sig-1', actor: ADMIN })
      ).rejects.toBeInstanceOf(ProposalError)
    }
    const { db } = createFakeDb()
    await expect(
      createNextShippingProposals({ db }).applyProposal({ processId: 'p9', signature: 'sig-1', actor: ADMIN })
    ).rejects.toMatchObject({ code: 'proposta_inexistente' })
  })

  it('processo apagado: processo_inexistente', async () => {
    const { db } = createFakeDb({
      'nextShippingProposals/p1': { status: 'pending', signature: 'sig-1', patch: PATCH, changes: CHANGES },
    })
    await expect(
      createNextShippingProposals({ db }).applyProposal({ processId: 'p1', signature: 'sig-1', actor: ADMIN })
    ).rejects.toMatchObject({ code: 'processo_inexistente' })
  })

  it('ignorar marca a proposta como ignorada sem tocar no processo', async () => {
    const { db, data, writes } = pendingDb()
    await createNextShippingProposals({ db, serverTimestamp: () => 'TS' }).dismissProposal({
      processId: 'p1',
      signature: 'sig-1',
      actor: ADMIN,
    })
    expect(data.get('nextShippingProposals/p1')).toMatchObject({ status: 'dismissed', dismissedById: 'admin-1' })
    expect(writes.some(([, path]) => path.startsWith('processes/'))).toBe(false)
  })

  it('ignorar com assinatura errada falha', async () => {
    const { db } = pendingDb()
    await expect(
      createNextShippingProposals({ db }).dismissProposal({ processId: 'p1', signature: 'x', actor: ADMIN })
    ).rejects.toMatchObject({ code: 'proposta_mudou' })
  })
})

describe('aplicar pela Next destrava o Hub (rebaseline de integrationUpdates.lastApplied)', () => {
  const HUB_BASE = {
    processId: 'p1',
    pending: false,
    lastAt: '',
    seenUpTo: '',
    seenAt: null,
    seenById: '',
    seenByName: '',
    sources: [],
    groups: [],
    diffSignatures: {},
  }
  const proposal = (patch, changes) => ({ status: 'pending', signature: 'sig-1', patch, changes })
  const apply = (db) =>
    createNextShippingProposals({ db, serverTimestamp: () => 'TS' }).applyProposal({ processId: 'p1', signature: 'sig-1', actor: ADMIN })
  const touchedIntegration = (writes) => writes.some(([, path]) => path.startsWith('integrationUpdates/'))
  const pendingDb = (processData = { eta: '2099-02-01', vesselName: '' }) =>
    createFakeDb({
      'processes/p1': processData,
      'nextShippingProposals/p1': proposal(PATCH, CHANGES),
    })

  it('(a) doc inexistente: cria o doc so-base (sem aviso) com lastApplied.eta', async () => {
    const { db, data } = createFakeDb({
      'processes/p1': { eta: '2099-02-01' },
      'nextShippingProposals/p1': proposal({ eta: '2099-02-05' }, [{ field: 'eta', from: '2099-02-01', to: '2099-02-05' }]),
    })
    await apply(db)
    expect(data.get('integrationUpdates/p1')).toEqual({ ...HUB_BASE, lastApplied: { eta: '2099-02-05' } })
  })

  it('(b) doc existente: preserva grupos, pending, visto e lastApplied de outros campos; muda so o campo', async () => {
    const existing = {
      processId: 'p1',
      pending: true,
      lastAt: '2099-02-02 10:00',
      seenUpTo: '2099-02-01 09:00',
      seenAt: 'T0',
      seenById: 'u1',
      seenByName: 'Fulano',
      sources: ['dbcorp-hub'],
      groups: [{ source: 'dbcorp-hub', at: '2099-02-02 10:00', mode: 'aplicar', rows: [{ field: 'etd' }] }],
      lastApplied: { etd: '2099-01-10', eta: '2099-02-01', duimpNumber: 'D1' },
      diffSignatures: { 'dbcorp-hub': ['sig'] },
    }
    const { db, data } = createFakeDb({
      'processes/p1': { eta: '2099-02-01' },
      'integrationUpdates/p1': structuredClone(existing),
      'nextShippingProposals/p1': proposal({ eta: '2099-02-05' }, [{ field: 'eta', from: '2099-02-01', to: '2099-02-05' }]),
    })
    await apply(db)
    expect(data.get('integrationUpdates/p1')).toEqual({ ...existing, lastApplied: { ...existing.lastApplied, eta: '2099-02-05' } })
  })

  it('(c) campos fora do Hub (vesselImo, transshipmentEtd, etaOriginal) nao entram em lastApplied; sem campo em comum nao escreve', async () => {
    const { db, data, writes } = createFakeDb({
      'processes/p1': { vesselImo: '', transshipmentEtd: '', eta: '2099-02-01' },
      'nextShippingProposals/p1': proposal({ vesselImo: '9074729', transshipmentEtd: '2099-02-03' }, [
        { field: 'vesselImo', from: '', to: '9074729' },
        { field: 'transshipmentEtd', from: '', to: '2099-02-03' },
      ]),
    })
    await apply(db)
    expect(touchedIntegration(writes)).toBe(false)
    expect(data.has('integrationUpdates/p1')).toBe(false)

    const mixed = createFakeDb({
      'processes/p1': { eta: '2099-02-01' },
      'nextShippingProposals/p1': proposal({ eta: '2099-02-05', etaOriginal: '2099-02-01', vesselImo: '9074729' }, [
        { field: 'eta', from: '2099-02-01', to: '2099-02-05' },
        { field: 'vesselImo', from: '', to: '9074729' },
      ]),
    })
    await apply(mixed.db)
    expect(mixed.data.get('integrationUpdates/p1').lastApplied).toEqual({ eta: '2099-02-05' })
  })

  it('navio e viagem andam em par: so rebaselineia se os dois foram gravados', async () => {
    const both = createFakeDb({
      'processes/p1': { vesselName: '', voyage: '' },
      'nextShippingProposals/p1': proposal({ vesselName: 'MV TESTE', voyage: '12E' }, [
        { field: 'vesselName', from: '', to: 'MV TESTE' },
        { field: 'voyage', from: '', to: '12E' },
      ]),
    })
    await apply(both.db)
    expect(both.data.get('integrationUpdates/p1').lastApplied).toEqual({ vesselName: 'MV TESTE', voyage: '12E' })

    const neither = createFakeDb({
      'processes/p1': { eta: '2099-02-01', vesselName: 'MV ANTIGO', voyage: '11W' },
      'nextShippingProposals/p1': proposal({ eta: '2099-02-05' }, [{ field: 'eta', from: '2099-02-01', to: '2099-02-05' }]),
    })
    await apply(neither.db)
    expect(neither.data.get('integrationUpdates/p1').lastApplied).toEqual({ eta: '2099-02-05' })
  })

  it('(a) proposta so com navio e viagem igual: lastApplied traz os dois (o faltante vem do processo)', async () => {
    const { db, data } = createFakeDb({
      'processes/p1': { vesselName: '', voyage: '12E' },
      'nextShippingProposals/p1': proposal({ vesselName: 'MV TESTE' }, [{ field: 'vesselName', from: '', to: 'MV TESTE' }]),
    })
    await apply(db)
    expect(data.get('integrationUpdates/p1')).toEqual({ ...HUB_BASE, lastApplied: { vesselName: 'MV TESTE', voyage: '12E' } })

    // Simetrico: so' a viagem muda, o navio ja' e' igual.
    const onlyVoyage = createFakeDb({
      'processes/p1': { vesselName: 'MV TESTE', voyage: '' },
      'nextShippingProposals/p1': proposal({ voyage: '12E' }, [{ field: 'voyage', from: '', to: '12E' }]),
    })
    await apply(onlyVoyage.db)
    expect(onlyVoyage.data.get('integrationUpdates/p1').lastApplied).toEqual({ vesselName: 'MV TESTE', voyage: '12E' })
  })

  it('par completado respeita edicao manual ja registrada na base (nao a adota como referencia)', async () => {
    const { db, data, writes } = createFakeDb({
      'processes/p1': { vesselName: '', voyage: '12E-manual' },
      // Base do Hub registra outra viagem: o processo foi editado a mao depois.
      'integrationUpdates/p1': { ...HUB_BASE, lastApplied: { voyage: '12E-hub' } },
      'nextShippingProposals/p1': proposal({ vesselName: 'MV TESTE' }, [{ field: 'vesselName', from: '', to: 'MV TESTE' }]),
    })
    await apply(db)
    expect(touchedIntegration(writes)).toBe(false)
    expect(data.get('integrationUpdates/p1').lastApplied).toEqual({ voyage: '12E-hub' })
  })

  it('(b) depois do par completado o Hub aplica navio novo; edicao manual posterior continua travando', async () => {
    const { db, data } = createFakeDb({
      'processes/p1': { vesselName: '', voyage: '12E' },
      'nextShippingProposals/p1': proposal({ vesselName: 'MV TESTE' }, [{ field: 'vesselName', from: '', to: 'MV TESTE' }]),
    })
    const hub = (values, at) =>
      applyIntegrationChanges({ db, sourceId: 'dbcorp-hub', processId: 'p1', values, at, mode: 'aplicar', serverTimestamp: () => 'TS' })
    await apply(db)

    const afterNext = await hub({ vesselName: 'MV NOVO', voyage: '13E' }, '2099-02-06 09:00')
    expect(afterNext.outcome).toBe('aplicado')
    expect(data.get('processes/p1')).toMatchObject({ vesselName: 'MV NOVO', voyage: '13E', updatedById: 'integracao:dbcorp-hub' })

    data.set('processes/p1', { ...data.get('processes/p1'), vesselName: 'MV MANUAL' })
    const afterManual = await hub({ vesselName: 'MV OUTRO' }, '2099-02-07 09:00')
    expect(afterManual).toMatchObject({ changes: 0, notApplied: 1 })
    expect(data.get('processes/p1').vesselName).toBe('MV MANUAL')
  })

  it('(d) ignorar e proposta nao aplicada nao mexem em integrationUpdates', async () => {
    const { db, data, writes } = pendingDb()
    data.set('integrationUpdates/p1', { ...HUB_BASE, lastApplied: { eta: '2099-02-01' } })
    await createNextShippingProposals({ db, serverTimestamp: () => 'TS' }).dismissProposal({
      processId: 'p1',
      signature: 'sig-1',
      actor: ADMIN,
    })
    expect(touchedIntegration(writes)).toBe(false)
    expect(data.get('integrationUpdates/p1').lastApplied).toEqual({ eta: '2099-02-01' })
  })

  it('(f) proposta_mudou / processo_mudou / erros nao gravam nada em integrationUpdates', async () => {
    const stale = pendingDb()
    await expect(
      createNextShippingProposals({ db: stale.db }).applyProposal({ processId: 'p1', signature: 'outra', actor: ADMIN })
    ).rejects.toMatchObject({ code: 'proposta_mudou' })
    expect(touchedIntegration(stale.writes)).toBe(false)

    const edited = pendingDb({ eta: '2099-02-03', vesselName: '' })
    await expect(apply(edited.db)).rejects.toMatchObject({ code: 'processo_mudou' })
    expect(touchedIntegration(edited.writes)).toBe(false)
    expect(edited.data.has('integrationUpdates/p1')).toBe(false)
  })

  it('(e) integracao: depois do apply o Hub volta a aplicar; edicao manual comum continua travando', async () => {
    const { db, data } = createFakeDb({
      'processes/p1': { eta: '2099-02-01' },
      // Hub ja' tinha base = valor do Portal (primeiro contato resolvido).
      'integrationUpdates/p1': { ...HUB_BASE, lastApplied: { eta: '2099-02-01' } },
      'nextShippingProposals/p1': proposal({ eta: '2099-02-05' }, [{ field: 'eta', from: '2099-02-01', to: '2099-02-05' }]),
    })
    const hub = (values, at) => applyIntegrationChanges({ db, sourceId: 'dbcorp-hub', processId: 'p1', values, at, mode: 'aplicar', serverTimestamp: () => 'TS' })

    // Sem o rebaseline, o admin aplicando pela Next deixaria processo (02-05) !== lastApplied (02-01): Hub travado.
    expect(diffProcessFields({ eta: '2099-02-05' }, { eta: '2099-02-09' }, { lastApplied: { eta: '2099-02-01' } }).rows[0].status).toBe('editado_a_mao')

    await apply(db)
    expect(data.get('processes/p1').eta).toBe('2099-02-05')

    const afterNext = await hub({ eta: '2099-02-09' }, '2099-02-06 09:00')
    expect(afterNext.outcome).toBe('aplicado')
    expect(data.get('processes/p1')).toMatchObject({ eta: '2099-02-09', updatedById: 'integracao:dbcorp-hub' })
    expect(data.get('integrationUpdates/p1').lastApplied.eta).toBe('2099-02-09')

    // Edicao manual comum (nao pela Next) continua travando o Hub.
    data.set('processes/p1', { ...data.get('processes/p1'), eta: '2099-02-12' })
    const afterManual = await hub({ eta: '2099-02-15' }, '2099-02-07 09:00')
    expect(afterManual).toMatchObject({ changes: 0, notApplied: 1 })
    expect(data.get('processes/p1').eta).toBe('2099-02-12')
  })
})

describe('rebaselineLastApplied (puro)', () => {
  it('sem mudanca de valor devolve null (nada a gravar)', () => {
    expect(rebaselineLastApplied({ lastApplied: { eta: '2099-02-05' } }, 'p1', { eta: '2099-02-05' })).toBeNull()
    expect(rebaselineLastApplied(null, 'p1', {})).toBeNull()
  })

  it('so devolve campos em comum com o Hub', () => {
    expect(pickRebaselineFields({ etd: 'a', eta: 'b', vesselImo: 'c', transshipmentEtd: 'd', etaOriginal: 'e', duimpNumber: 'f' })).toEqual({
      etd: 'a',
      eta: 'b',
    })
  })
})
