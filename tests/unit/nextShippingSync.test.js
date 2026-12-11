// Rodada da Next Shipping com cliente e store falsos (sem rede, sem Firestore). Dados sinteticos.
import { describe, expect, it, vi } from 'vitest'

import {
  NEXT_SHIPPING_MAX_PROCESSES,
  runNextShippingSync,
} from '../../functions/src/nextShipping/nextShippingSync.js'
import { isTrackable, NEXT_SHIPPING_PROCESS_FIELDS } from '../../functions/src/nextShipping/nextShippingStore.js'

const SHIPMENT = { id: 5, etd: '2099-01-10T00:00:00', eta: '2099-02-05T00:00:00', navio: { nome: 'MV TESTE', imo: '9074729' } }

function makeStore(candidates, { leased = true } = {}) {
  return {
    acquireLease: vi.fn().mockResolvedValue(leased),
    releaseLease: vi.fn().mockResolvedValue(undefined),
    listCandidates: vi.fn().mockResolvedValue(candidates),
    saveProposal: vi.fn().mockResolvedValue({ state: 'nova', needsNotify: true }),
    markProposalNotified: vi.fn().mockResolvedValue(undefined),
    clearProposal: vi.fn().mockResolvedValue(undefined),
    writeSnapshot: vi.fn().mockResolvedValue(undefined),
    writeMeta: vi.fn().mockResolvedValue(undefined),
  }
}

const fcl = (id, houseBl = `H-${id}`, extra = {}) => ({ id, category: 'FCL', houseBl, etd: '', eta: '', ...extra })

describe('runNextShippingSync', () => {
  it('lease vigente: nao faz nada e nao libera o lease de outro', async () => {
    const store = makeStore([fcl('p1')], { leased: false })
    const client = { getShipmentByHouse: vi.fn() }
    const result = await runNextShippingSync({ client, store })
    expect(result.outcome).toBe('em_andamento')
    expect(client.getShipmentByHouse).not.toHaveBeenCalled()
    expect(store.listCandidates).not.toHaveBeenCalled()
    expect(store.releaseLease).not.toHaveBeenCalled()
  })

  it('so propoe o que mudou, nunca escreve no processo, grava a foto de todos os encontrados e o meta por ultimo', async () => {
    const store = makeStore([fcl('p1'), fcl('p2', 'H-2', { etd: '2099-01-10', eta: '2099-02-05', vesselName: 'MV TESTE', vesselImo: '9074729' }), fcl('p3', '')])
    const client = { getShipmentByHouse: vi.fn().mockResolvedValue(SHIPMENT) }
    const notifier = { notifyDigest: vi.fn().mockResolvedValue(1) }
    const result = await runNextShippingSync({ client, store, notifier, trigger: 'manual' })

    expect(result.outcome).toBe('ok')
    expect(result.counts).toMatchObject({
      candidates: 3,
      semChave: 1,
      propostas: 1,
      semMudanca: 1,
      notificacoes: 1,
      falhas: 0,
      campos: 4,
    })
    expect(store.saveProposal).toHaveBeenCalledTimes(1)
    expect(store.saveProposal).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({
        shipmentId: 5,
        patch: { etd: '2099-01-10', eta: '2099-02-05', vesselName: 'MV TESTE', vesselImo: '9074729' },
        signature: expect.any(String),
      })
    )
    expect(store.clearProposal).toHaveBeenCalledWith('p2')
    expect(notifier.notifyDigest).toHaveBeenCalledTimes(1)
    expect(notifier.notifyDigest).toHaveBeenCalledWith({ items: [expect.objectContaining({ processId: 'p1' })] })
    const signature = store.saveProposal.mock.calls[0][1].signature
    expect(store.markProposalNotified).toHaveBeenCalledWith('p1', signature)
    expect(store.writeSnapshot).toHaveBeenCalledTimes(2)
    expect(store.writeMeta).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'ok', trigger: 'manual', markSuccess: true }))
    expect(store.releaseLease).toHaveBeenCalledTimes(1)
  })

  it('proposta ja ignorada nao notifica de novo e conta em ignoradas', async () => {
    const store = makeStore([fcl('p1')])
    store.saveProposal.mockResolvedValue({ state: 'ignorada', needsNotify: false })
    const notifier = { notifyDigest: vi.fn() }
    const result = await runNextShippingSync({ client: { getShipmentByHouse: vi.fn().mockResolvedValue(SHIPMENT) }, store, notifier })
    expect(result.counts).toMatchObject({ ignoradas: 1, propostas: 0, pendentes: 0, notificacoes: 0 })
    expect(notifier.notifyDigest).not.toHaveBeenCalled()
  })

  it('proposta pendente ja notificada nao avisa de novo; pendente sem aviso e re-notificada', async () => {
    const store = makeStore([fcl('p1'), fcl('p2')])
    store.saveProposal
      .mockResolvedValueOnce({ state: 'pendente', needsNotify: false })
      .mockResolvedValueOnce({ state: 'pendente', needsNotify: true })
    const notifier = { notifyDigest: vi.fn().mockResolvedValue(1) }
    const result = await runNextShippingSync({
      client: { getShipmentByHouse: vi.fn().mockResolvedValue(SHIPMENT) },
      store,
      notifier,
    })
    expect(result.counts).toMatchObject({ pendentes: 2, notificacoes: 1, propostas: 0 })
    expect(notifier.notifyDigest).toHaveBeenCalledTimes(1)
  })

  it('varias propostas na rodada geram UM aviso (digest) e cada uma e marcada como avisada', async () => {
    const store = makeStore([fcl('p1'), fcl('p2'), fcl('p3')])
    const notifier = { notifyDigest: vi.fn().mockResolvedValue(2) }
    const result = await runNextShippingSync({ client: { getShipmentByHouse: vi.fn().mockResolvedValue(SHIPMENT) }, store, notifier })
    expect(result.counts).toMatchObject({ propostas: 3, notificacoes: 3, falhasNotificacao: 0 })
    expect(notifier.notifyDigest).toHaveBeenCalledTimes(1)
    const { items } = notifier.notifyDigest.mock.calls[0][0]
    expect(items.map((item) => item.processId).sort()).toEqual(['p1', 'p2', 'p3'])
    expect(store.markProposalNotified).toHaveBeenCalledTimes(3)
  })

  it('falha no digest nao marca nenhuma proposta (a proxima rodada avisa de novo) e conta todas como falha de aviso', async () => {
    const store = makeStore([fcl('p1'), fcl('p2')])
    const notifier = { notifyDigest: vi.fn().mockRejectedValue(new Error('fcm fora')) }
    const result = await runNextShippingSync({ client: { getShipmentByHouse: vi.fn().mockResolvedValue(SHIPMENT) }, store, notifier })
    expect(result.outcome).toBe('parcial')
    expect(result.counts).toMatchObject({ propostas: 2, notificacoes: 0, falhasNotificacao: 2 })
    expect(store.markProposalNotified).not.toHaveBeenCalled()
  })

  it('sem proposta que precise de aviso nao chama o digest', async () => {
    const store = makeStore([fcl('p1')])
    store.saveProposal.mockResolvedValue({ state: 'pendente', needsNotify: false })
    const notifier = { notifyDigest: vi.fn() }
    await runNextShippingSync({ client: { getShipmentByHouse: vi.fn().mockResolvedValue(SHIPMENT) }, store, notifier })
    expect(notifier.notifyDigest).not.toHaveBeenCalled()
  })

  it('falha ao notificar deixa a proposta sem marca (tenta de novo na proxima rodada) e a rodada fica parcial', async () => {
    const store = makeStore([fcl('p1')])
    const notifier = { notifyDigest: vi.fn().mockRejectedValue(new Error('fcm fora')) }
    const result = await runNextShippingSync({ client: { getShipmentByHouse: vi.fn().mockResolvedValue(SHIPMENT) }, store, notifier })
    expect(result.outcome).toBe('parcial')
    expect(result.counts).toMatchObject({ propostas: 1, falhasNotificacao: 1, notificacoes: 0 })
    expect(store.markProposalNotified).not.toHaveBeenCalled()
    expect(store.writeSnapshot).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(store.writeMeta.mock.calls)).not.toContain('fcm fora')
  })

  it('nao encontrado na Next conta e nao grava nada', async () => {
    const store = makeStore([fcl('p1')])
    const result = await runNextShippingSync({ client: { getShipmentByHouse: vi.fn().mockResolvedValue(null) }, store })
    expect(result.counts).toMatchObject({ naoEncontrado: 1, propostas: 0 })
    expect(store.saveProposal).not.toHaveBeenCalled()
    expect(store.clearProposal).not.toHaveBeenCalled()
    expect(store.writeSnapshot).not.toHaveBeenCalled()
  })

  it('falha de rede em um processo e parcial: os outros seguem', async () => {
    const store = makeStore([fcl('p1'), fcl('p2')])
    const client = {
      getShipmentByHouse: vi.fn().mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'rede_falhou' })).mockResolvedValue(SHIPMENT),
    }
    const result = await runNextShippingSync({ client, store })
    expect(result.outcome).toBe('parcial')
    expect(result.counts).toMatchObject({ falhas: 1, propostas: 1 })
    expect(store.writeMeta).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'parcial', markSuccess: true }))
  })

  it('onFailure recebe etapa e codigo da falha de um processo (erro do cliente: sem mensagem)', async () => {
    const store = makeStore([fcl('p1')])
    const error = Object.assign(new Error('mensagem do cliente'), { name: 'NextShippingError', code: 'resposta_invalida', status: 200 })
    const client = { getShipmentByHouse: vi.fn().mockRejectedValue(error) }
    const onFailure = vi.fn()
    await runNextShippingSync({ client, store, onFailure })
    expect(onFailure).toHaveBeenCalledWith({
      processId: 'p1',
      stage: 'consulta',
      code: 'resposta_invalida',
      status: 200,
      name: 'NextShippingError',
      detail: null,
    })
  })

  it('onFailure repassa o diagnostico de rede do cliente (rota, causa, duracao)', async () => {
    const store = makeStore([fcl('p1')])
    const info = { endpoint: '/cloud/by-house', cause: 'UND_ERR_CONNECT_TIMEOUT', errorName: 'TypeError', elapsedMs: 10012 }
    const error = Object.assign(new Error('rede_falhou'), { name: 'NextShippingError', code: 'rede_falhou', status: null, info })
    const onFailure = vi.fn()
    await runNextShippingSync({ client: { getShipmentByHouse: vi.fn().mockRejectedValue(error) }, store, onFailure })
    expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ stage: 'consulta', code: 'rede_falhou', network: info }))
  })

  it('onFailure marca a etapa de gravacao e inclui o inicio da mensagem de erro que nao e do cliente', async () => {
    const store = makeStore([fcl('p1')])
    store.writeSnapshot.mockRejectedValue(new Error('Cannot use "undefined" as a Firestore value'))
    const client = { getShipmentByHouse: vi.fn().mockResolvedValue(SHIPMENT) }
    const onFailure = vi.fn()
    const result = await runNextShippingSync({ client, store, onFailure })
    expect(result.counts).toMatchObject({ falhas: 1 })
    expect(onFailure).toHaveBeenCalledWith(
      expect.objectContaining({ processId: 'p1', stage: 'foto', code: 'leitura_falhou', detail: 'Cannot use "undefined" as a Firestore value' })
    )
  })

  it('onFailure que lanca erro nao derruba a rodada', async () => {
    const store = makeStore([fcl('p1')])
    const client = { getShipmentByHouse: vi.fn().mockRejectedValue(new Error('x')) }
    const result = await runNextShippingSync({
      client,
      store,
      onFailure: () => {
        throw new Error('log quebrado')
      },
    })
    expect(result.outcome).toBe('parcial')
    expect(store.releaseLease).toHaveBeenCalledTimes(1)
  })

  it.each(['auth_falhou', 'limite_excedido', 'api_indisponivel'])('%s aborta a rodada e para de chamar a API', async (code) => {
    const candidates = Array.from({ length: 20 }, (_, index) => fcl(`p${index}`))
    const store = makeStore(candidates)
    const client = { getShipmentByHouse: vi.fn().mockRejectedValue(Object.assign(new Error('x'), { code })) }
    const result = await runNextShippingSync({ client, store })

    expect(result.outcome).toBe(`abortado:${code}`)
    expect(client.getShipmentByHouse.mock.calls.length).toBeLessThan(candidates.length)
    expect(store.writeMeta).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: `abortado:${code}`, abortCode: code }))
    expect(store.writeMeta.mock.calls.at(-1)[0].markSuccess).toBeUndefined()
    expect(store.releaseLease).toHaveBeenCalledTimes(1)
  })

  it('erro ao listar candidatos aborta com codigo seguro e libera o lease', async () => {
    const store = makeStore([])
    store.listCandidates.mockRejectedValue(new Error('firestore com detalhe interno'))
    const result = await runNextShippingSync({ client: { getShipmentByHouse: vi.fn() }, store })
    expect(result.outcome).toBe('abortado:leitura_falhou')
    expect(JSON.stringify(store.writeMeta.mock.calls)).not.toContain('detalhe interno')
    expect(store.releaseLease).toHaveBeenCalledTimes(1)
  })

  it('excesso de processos aborta sem chamar a API', async () => {
    const store = makeStore(Array.from({ length: NEXT_SHIPPING_MAX_PROCESSES + 1 }, (_, index) => fcl(`p${index}`)))
    const client = { getShipmentByHouse: vi.fn() }
    const result = await runNextShippingSync({ client, store })
    expect(result.outcome).toBe('abortado:excesso_processos')
    expect(client.getShipmentByHouse).not.toHaveBeenCalled()
  })

  it('processId e repassado ao store (botao no processo)', async () => {
    const store = makeStore([fcl('p9')])
    await runNextShippingSync({ client: { getShipmentByHouse: vi.fn().mockResolvedValue(null) }, store, processId: 'p9' })
    expect(store.listCandidates).toHaveBeenCalledWith({ processId: 'p9' })
  })

  it('lista vazia fecha ok sem chamar a API', async () => {
    const store = makeStore([])
    const client = { getShipmentByHouse: vi.fn() }
    const result = await runNextShippingSync({ client, store })
    expect(result.outcome).toBe('ok')
    expect(client.getShipmentByHouse).not.toHaveBeenCalled()
  })
})

describe('store: processos rastreaveis e campos permitidos', () => {
  it('ignora recebidos, em estoque e arquivados', () => {
    expect(isTrackable({ processStatus: 'Aguardando Embarque' })).toBe(true)
    expect(isTrackable({ processStatus: 'Embarcou', collectionStatus: '' })).toBe(true)
    expect(isTrackable({ processStatus: 'Carga recebida' })).toBe(false)
    expect(isTrackable({ processStatus: 'Carga disponível em estoque', collectionStatus: '' })).toBe(false)
    expect(isTrackable({ collectionStatus: 'Carga disponível em estoque' })).toBe(false)
    expect(isTrackable({ collectionStatus: 'Veículo no CD para descarga' })).toBe(false)
    expect(isTrackable({ processStatus: 'Embarcou', archived: true })).toBe(false)
  })

  it('so grava datas e navio no processo (nada de berthedAt, containers, status)', () => {
    expect([...NEXT_SHIPPING_PROCESS_FIELDS].sort()).toEqual([
      'eta',
      'etaOriginal',
      'etd',
      'transshipmentEtd',
      'vesselImo',
      'vesselName',
      'voyage',
    ])
  })
})

describe('rodada: meta e lease', () => {
  it('rodada de um processo so (botao) nao marca lastSuccess', async () => {
    const store = makeStore([fcl('p9')])
    await runNextShippingSync({ client: { getShipmentByHouse: vi.fn().mockResolvedValue(SHIPMENT) }, store, processId: 'p9' })
    expect(store.writeMeta).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'ok', markSuccess: false }))
  })

  it('falha ao liberar o lease nao esconde o resultado da rodada', async () => {
    const store = makeStore([fcl('p1')])
    store.releaseLease.mockRejectedValue(new Error('firestore fora'))
    const result = await runNextShippingSync({ client: { getShipmentByHouse: vi.fn().mockResolvedValue(SHIPMENT) }, store })
    expect(result.outcome).toBe('ok')
  })
})
