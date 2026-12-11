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

const { createNextShippingNotifier, NEXT_SHIPPING_NOTIFICATION_TYPE, NEXT_SHIPPING_DIGEST_MAX_LABELS } = await import(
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

const item = (id, extra = {}) => ({ processId: id, candidate: { id, name: `Processo ${id}`, ...extra }, changes: CHANGES })

describe('createNextShippingNotifier (digest)', () => {
  it('1 processo: aviso do proprio processo para cada admin ativo, sem ator humano, abrindo a aba de detalhes gerais', async () => {
    listAdminsMock.mockResolvedValue([{ id: 'admin-1' }, { id: 'admin-2' }])
    const sent = await createNextShippingNotifier().notifyDigest({ items: [item('p1', { name: 'Processo Teste' })] })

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

  it('2 ou mais processos: UM aviso por admin, sem processo, com a contagem e os nomes', async () => {
    listAdminsMock.mockResolvedValue([{ id: 'admin-1' }, { id: 'admin-2' }])
    const sent = await createNextShippingNotifier().notifyDigest({ items: [item('p1'), item('p2'), item('p3')] })

    expect(sent).toBe(2)
    expect(createNotificationsMock).toHaveBeenCalledTimes(1)
    const entries = createNotificationsMock.mock.calls[0][0]
    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({
      processId: '',
      type: NEXT_SHIPPING_NOTIFICATION_TYPE,
      title: 'Next Shipping: 3 processos com atualização',
      body: 'Processo p1; Processo p2; Processo p3. Abra cada processo para aplicar ou ignorar.',
      targetTab: 'general',
    })
  })

  it('lista so os primeiros nomes e resume o resto', async () => {
    listAdminsMock.mockResolvedValue([{ id: 'admin-1' }])
    const many = Array.from({ length: NEXT_SHIPPING_DIGEST_MAX_LABELS + 4 }, (_, index) => item(`p${index + 1}`))
    await createNextShippingNotifier().notifyDigest({ items: many })
    const [entry] = createNotificationsMock.mock.calls[0][0]
    expect(entry.title).toBe(`Next Shipping: ${many.length} processos com atualização`)
    expect(entry.body).toContain(`Processo p${NEXT_SHIPPING_DIGEST_MAX_LABELS}`)
    expect(entry.body).not.toContain(`Processo p${NEXT_SHIPPING_DIGEST_MAX_LABELS + 1};`)
    expect(entry.body).toContain('e mais 4.')
  })

  it('usa o numero do processo quando nao ha nome', async () => {
    listAdminsMock.mockResolvedValue([{ id: 'admin-1' }])
    await createNextShippingNotifier().notifyDigest({ items: [{ processId: 'p1', candidate: { id: 'p1', processNumber: '123' }, changes: CHANGES }] })
    expect(createNotificationsMock.mock.calls[0][0][0].title).toContain('PO 123')
  })

  it('sem admin ativo ou sem itens nao chama createNotifications e devolve 0', async () => {
    listAdminsMock.mockResolvedValue([])
    expect(await createNextShippingNotifier().notifyDigest({ items: [item('p1')] })).toBe(0)
    listAdminsMock.mockResolvedValue([{ id: 'admin-1' }])
    expect(await createNextShippingNotifier().notifyDigest({ items: [] })).toBe(0)
    expect(createNotificationsMock).not.toHaveBeenCalled()
  })

  it('falha ao notificar propaga o erro (a rodada re-tenta na proxima)', async () => {
    listAdminsMock.mockResolvedValue([{ id: 'admin-1' }])
    createNotificationsMock.mockRejectedValue(new Error('fcm fora'))
    await expect(createNextShippingNotifier().notifyDigest({ items: [item('p1')] })).rejects.toThrow('fcm fora')
  })
})
