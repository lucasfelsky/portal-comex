// Servico do cliente da Next Shipping: so' a regiao das callables. Firebase e' FALSO (nenhuma rede).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const getCallableMock = vi.fn()
const callableMock = vi.fn()

async function loadRepository() {
  vi.resetModules()
  getCallableMock.mockResolvedValue(callableMock)
  vi.doMock('../../src/lib/firebase', () => ({
    firestore: { fake: 'firestore' },
    isFirebaseConfigured: true,
    getCallable: (...args) => getCallableMock(...args),
  }))
  vi.doMock('firebase/firestore/lite', () => ({
    doc: (_db, collectionName, id) => ({ path: `${collectionName}/${id}` }),
    getDoc: vi.fn(),
  }))
  return import('../../src/services/nextShippingRepository.js')
}

beforeEach(() => {
  getCallableMock.mockReset()
  callableMock.mockReset()
  callableMock.mockResolvedValue({ data: { outcome: 'ok', counts: { candidates: 1 } } })
})

describe('nextShippingRepository: regiao das callables', () => {
  it('atualizar pela Next chama refreshNextShipping em southamerica-east1, com timeout de 130 s', async () => {
    const { refreshNextShippingNow, NEXT_SHIPPING_REFRESH_TIMEOUT_MS } = await loadRepository()
    await refreshNextShippingNow({ processId: 'p1' })
    expect(getCallableMock).toHaveBeenCalledWith('refreshNextShipping', { timeout: NEXT_SHIPPING_REFRESH_TIMEOUT_MS }, 'southamerica-east1')
    expect(callableMock).toHaveBeenCalledWith({ processId: 'p1' })
  })

  it('aplicar e ignorar seguem na regiao padrao (so mexem no Firestore)', async () => {
    const { applyNextShippingProposal, dismissNextShippingProposal } = await loadRepository()
    await applyNextShippingProposal({ processId: 'p1', signature: 's' })
    await dismissNextShippingProposal({ processId: 'p1', signature: 's' })
    expect(getCallableMock).toHaveBeenNthCalledWith(1, 'applyNextShippingProposal', undefined, undefined)
    expect(getCallableMock).toHaveBeenNthCalledWith(2, 'dismissNextShippingProposal', undefined, undefined)
  })
})
