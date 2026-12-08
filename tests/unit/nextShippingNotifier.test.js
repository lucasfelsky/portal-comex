// Aviso aos admins da atualizacao proposta pela Next Shipping (sem Firestore, sem FCM). Dados sinteticos.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { createNotificationsMock, listAdminsMock } = vi.hoisted(() => ({
  createNotificationsMock: vi.fn(),
  listAdminsMock: vi.fn(),
}))

vi.mock('../../functions/src/core/shared.js', () => ({
  buildProcessLabel: (process) => process?.name || (process?.processNumber ? `PO ${process.processNumber}` : 'processo'),
  createNotifications: createNotificationsMock,
  listActiveAdminUsers: listAdminsMock,
}))

const { createNextShippingNotifier, NEXT_SHIPPING_NOTIFICATION_TYPE } = await import(
  '../../functions/src/nextShipping/nextShippingNotifier.js'
)

const CHANGES = [
  { field: 'eta', from: '2099-02-01', to: '2099-02-05' },
  { field: 'vesselName', from: '', to: 'MV TESTE' },
]

beforeEach(() => {
  vi.clearAllMocks()
  createNotificationsMock.mockResolvedValue(undefined)
})

describe('createNextShippingNotifier', () => {
  it('notifica cada admin ativo, sem ator humano, abrindo a aba de detalhes gerais', async () => {
    listAdminsMock.mockResolvedValue([{ id: 'admin-1' }, { id: 'admin-2' }])
    const sent = await createNextShippingNotifier().notifyProposal({
      processId: 'p1',
      candidate: { id: 'p1', name: 'Processo Teste' },
      changes: CHANGES,
    })

    expect(sent).toBe(2)
    const entries = createNotificationsMock.mock.calls[0][0]
    expect(entries.map((entry) => entry.recipientUserId)).toEqual(['admin-1', 'admin-2'])
    expect(entries[0]).toEqual({
      recipientUserId: 'admin-1',
      actorUserId: '',
      actorName: 'Next Shipping',
      type: NEXT_SHIPPING_NOTIFICATION_TYPE,
      processId: 'p1',
      title: 'Next Shipping: atualização em Processo Teste',
      body: 'ETA: 01/02/2099 → 05/02/2099; Navio: — → MV TESTE',
      targetTab: 'general',
    })
  })

  it('usa o numero do processo quando nao ha nome', async () => {
    listAdminsMock.mockResolvedValue([{ id: 'admin-1' }])
    await createNextShippingNotifier().notifyProposal({ processId: 'p1', candidate: { id: 'p1', processNumber: '123' }, changes: CHANGES })
    expect(createNotificationsMock.mock.calls[0][0][0].title).toContain('PO 123')
  })

  it('sem admin ativo nao chama createNotifications e devolve 0', async () => {
    listAdminsMock.mockResolvedValue([])
    const sent = await createNextShippingNotifier().notifyProposal({ processId: 'p1', candidate: { id: 'p1' }, changes: CHANGES })
    expect(sent).toBe(0)
    expect(createNotificationsMock).not.toHaveBeenCalled()
  })

  it('falha ao notificar propaga o erro (a rodada re-tenta na proxima)', async () => {
    listAdminsMock.mockResolvedValue([{ id: 'admin-1' }])
    createNotificationsMock.mockRejectedValue(new Error('fcm fora'))
    await expect(
      createNextShippingNotifier().notifyProposal({ processId: 'p1', candidate: { id: 'p1' }, changes: CHANGES })
    ).rejects.toThrow('fcm fora')
  })
})
