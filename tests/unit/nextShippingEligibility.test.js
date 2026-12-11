// Quais processos a Next Shipping atende: só os cujo agente de carga é a Next. Regra pura + espelho idêntico no front
// + filtro do store (quem decide quem é consultado na rodada e no botão "Atualizar").
// Dados sinteticos (repo publico).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { isNextShippingForwarder } from '../../functions/src/nextShipping/nextShippingEligibility.js'
import * as mirror from '../../src/features/processes/nextShippingEligibility.js'
import { createNextShippingStore, isEligible } from '../../functions/src/nextShipping/nextShippingStore.js'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

describe('isNextShippingForwarder', () => {
  it('casa a palavra "next" inteira, sem acento nem caixa', () => {
    for (const name of ['NEXT', 'Next', ' next ', 'Next Shipping', 'NEXT SHIPPING LTDA', 'Agente Next-Log']) {
      expect(isNextShippingForwarder({ forwarderName: name })).toBe(true)
    }
  })

  it('outros agentes, vazio e ausente nao casam', () => {
    for (const name of ['Nextel', 'Outro Agente', 'ANX', '', '   ', undefined, null, 42]) {
      expect(isNextShippingForwarder({ forwarderName: name })).toBe(false)
    }
    expect(isNextShippingForwarder({})).toBe(false)
    expect(isNextShippingForwarder(null)).toBe(false)
    expect(isNextShippingForwarder(undefined)).toBe(false)
  })

  it('espelho do front: conteudo identico e mesmo comportamento', () => {
    expect(read('../../src/features/processes/nextShippingEligibility.js')).toBe(
      read('../../functions/src/nextShipping/nextShippingEligibility.js')
    )
    for (const forwarderName of ['NEXT', 'Next Shipping', 'Outro', '', undefined]) {
      expect(mirror.isNextShippingForwarder({ forwarderName })).toBe(isNextShippingForwarder({ forwarderName }))
    }
  })
})

describe('isEligible (candidato da Next)', () => {
  it('exige em andamento E agente Next', () => {
    expect(isEligible({ forwarderName: 'NEXT', processStatus: 'Embarcou' })).toBe(true)
    expect(isEligible({ forwarderName: 'NEXT', processStatus: 'Carga recebida' })).toBe(false)
    expect(isEligible({ forwarderName: 'NEXT', processStatus: 'Embarcou', archived: true })).toBe(false)
    expect(isEligible({ forwarderName: 'Outro Agente', processStatus: 'Embarcou' })).toBe(false)
    expect(isEligible({ processStatus: 'Embarcou' })).toBe(false)
  })
})

describe('store.listCandidates: só processos do agente Next', () => {
  const docs = [
    { id: 'p-next', forwarderName: 'NEXT', processStatus: 'Embarcou' },
    { id: 'p-outro', forwarderName: 'Outro Agente', processStatus: 'Embarcou' },
    { id: 'p-sem', processStatus: 'Embarcou' },
    { id: 'p-recebido', forwarderName: 'Next Shipping', processStatus: 'Carga recebida' },
    { id: 'p-next-2', forwarderName: 'Next Shipping', processStatus: 'Aguardando Embarque' },
  ]
  const entry = (data) => ({ id: data.id, exists: true, data: () => data })
  function fakeDb(selected) {
    const collection = {
      doc: (id) => ({ get: async () => (docs.some((d) => d.id === id) ? entry(docs.find((d) => d.id === id)) : { exists: false }) }),
      select: (...fields) => {
        selected.push(...fields)
        return { get: async () => ({ docs: docs.map(entry) }) }
      },
    }
    return { collection: () => collection }
  }

  it('rodada completa: só Next em andamento; o campo forwarderName é lido do banco', async () => {
    const selected = []
    const store = createNextShippingStore({ db: fakeDb(selected) })
    const candidates = await store.listCandidates()
    expect(candidates.map((c) => c.id)).toEqual(['p-next', 'p-next-2'])
    expect(selected).toContain('forwarderName')
  })

  it('um processo só (botão Atualizar): vazio quando o agente não é a Next', async () => {
    const store = createNextShippingStore({ db: fakeDb([]) })
    expect((await store.listCandidates({ processId: 'p-next' })).map((c) => c.id)).toEqual(['p-next'])
    expect(await store.listCandidates({ processId: 'p-outro' })).toEqual([])
    expect(await store.listCandidates({ processId: 'p-sem' })).toEqual([])
    expect(await store.listCandidates({ processId: 'p-inexistente' })).toEqual([])
  })
})
