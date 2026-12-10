// F17.1b: painel da aba "Histórico" (D-8).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import ProcessHistoryPanel from '../../src/features/processes/ProcessHistoryPanel'

const mockListProcessEvents = vi.fn()
vi.mock('../../src/services/processEventsRepository', () => ({
  listProcessEvents: (...args) => mockListProcessEvents(...args),
}))

beforeEach(() => {
  vi.clearAllMocks()
})

describe('ProcessHistoryPanel', () => {
  it('renderiza data/marco/quem para cada evento, na ordem vinda do repositorio', async () => {
    mockListProcessEvents.mockResolvedValue([
      { id: 'e1', type: 'berthed', value: true, previousValue: false, actorName: 'Admin Um', occurredAt: '2026-09-20T10:00:00.000Z' },
      { id: 'e2', type: 'received', value: '2026-09-21T09:00:00.000Z', previousValue: 'Coleta Agendada', actorName: 'Logi da Silva', occurredAt: '2026-09-21T09:00:00.000Z' },
    ])
    render(<ProcessHistoryPanel processId="p1" />)

    await waitFor(() => expect(screen.getByText('Atracação confirmada')).toBeInTheDocument())
    const items = screen.getAllByRole('article')
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('Atracação confirmada')
    expect(items[0]).toHaveTextContent('Admin Um')
    expect(items[1]).toHaveTextContent('Carga recebida')
    expect(items[1]).toHaveTextContent('Logi da Silva')
  })

  it('tipo desconhecido usa o fallback "Marco: <type>"', async () => {
    mockListProcessEvents.mockResolvedValue([
      { id: 'e1', type: 'unknownType', value: '', previousValue: '', actorName: 'Admin', occurredAt: '2026-09-20T10:00:00.000Z' },
    ])
    render(<ProcessHistoryPanel processId="p1" />)
    await waitFor(() => expect(screen.getByText('Marco: unknownType')).toBeInTheDocument())
  })

  it("tipo 'shipped' (F17.2a D-9) usa o label Embarque realizado", async () => {
    mockListProcessEvents.mockResolvedValue([
      { id: 'e1', type: 'shipped', value: '2026-09-20', previousValue: '', actorName: 'Admin', occurredAt: '2026-09-20T03:00:00.000Z' },
    ])
    render(<ProcessHistoryPanel processId="p1" />)
    await waitFor(() => expect(screen.getByText('Embarque realizado')).toBeInTheDocument())
  })

  // F17.4b (B-8): marcos `divergence` e `emptyReturned`.
  it("tipo 'divergence' usa o label com o tipo entre parenteses", async () => {
    mockListProcessEvents.mockResolvedValue([
      { id: 'e1', type: 'divergence', value: 'Avaria', previousValue: '', actorName: 'Logi', occurredAt: '2026-09-20T10:00:00.000Z' },
    ])
    render(<ProcessHistoryPanel processId="p1" />)
    await waitFor(() =>
      expect(screen.getByText('Divergência no recebimento (Avaria)')).toBeInTheDocument()
    )
  })

  it("tipo 'emptyReturned' usa o label com o numero do container", async () => {
    mockListProcessEvents.mockResolvedValue([
      { id: 'e1', type: 'emptyReturned', value: 'ABCU1234567', previousValue: '', actorName: 'Admin', occurredAt: '2026-09-20T10:00:00.000Z' },
    ])
    render(<ProcessHistoryPanel processId="p1" />)
    await waitFor(() =>
      expect(screen.getByText('Vazio devolvido (ABCU1234567)')).toBeInTheDocument()
    )
  })

  // F18b-1 (B3): marcos de upload de documento.
  it("tipo 'blUploaded' usa o label fixo (sem escopo)", async () => {
    mockListProcessEvents.mockResolvedValue([
      { id: 'e1', type: 'blUploaded', value: '', previousValue: '', actorName: 'Admin', occurredAt: '2026-09-20T10:00:00.000Z' },
    ])
    render(<ProcessHistoryPanel processId="p1" />)
    await waitFor(() => expect(screen.getByText('BL/AWB enviado')).toBeInTheDocument())
  })

  it("tipo 'fispqUploaded' usa o label com o nome do item entre parenteses", async () => {
    mockListProcessEvents.mockResolvedValue([
      { id: 'e1', type: 'fispqUploaded', value: 'Resina Atlas', previousValue: '', actorName: 'Admin', occurredAt: '2026-09-20T10:00:00.000Z' },
    ])
    render(<ProcessHistoryPanel processId="p1" />)
    await waitFor(() => expect(screen.getByText('FISPQ enviada (Resina Atlas)')).toBeInTheDocument())
  })

  it("tipo 'containerWashUploaded' usa o label com o numero do conteiner entre parenteses", async () => {
    mockListProcessEvents.mockResolvedValue([
      { id: 'e1', type: 'containerWashUploaded', value: 'MSCU1234567', previousValue: '', actorName: 'Logi', occurredAt: '2026-09-20T10:00:00.000Z' },
    ])
    render(<ProcessHistoryPanel processId="p1" />)
    await waitFor(() =>
      expect(screen.getByText('Relatório de lavação enviado (MSCU1234567)')).toBeInTheDocument()
    )
  })

  it('vazio mostra a mensagem de sem retroativos', async () => {
    mockListProcessEvents.mockResolvedValue([])
    render(<ProcessHistoryPanel processId="p1" />)
    await waitFor(() => expect(screen.getByText('Nenhum marco registrado')).toBeInTheDocument())
    expect(
      screen.getByText('O histórico registra marcos a partir da ativação desta funcionalidade.')
    ).toBeInTheDocument()
  })

  it('erro mostra alerta com mensagem amigavel (sem o code cru)', async () => {
    mockListProcessEvents.mockRejectedValue({ code: 'permission-denied', message: 'nope' })
    render(<ProcessHistoryPanel processId="p1" />)
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument())
    expect(screen.getByRole('alert')).toHaveTextContent('Você não tem permissão')
    expect(screen.getByRole('alert')).not.toHaveTextContent('permission-denied')
  })

  it('botao "Atualizar" chama listProcessEvents de novo', async () => {
    mockListProcessEvents.mockResolvedValue([])
    render(<ProcessHistoryPanel processId="p1" />)
    await waitFor(() => expect(mockListProcessEvents).toHaveBeenCalledTimes(1))
    screen.getByRole('button', { name: 'Atualizar' }).click()
    await waitFor(() => expect(mockListProcessEvents).toHaveBeenCalledTimes(2))
  })

  it('desmontar antes da promise resolver nao gera warning de setState (guard isMounted)', async () => {
    let resolvePromise
    mockListProcessEvents.mockReturnValue(
      new Promise((resolve) => {
        resolvePromise = resolve
      })
    )
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { unmount } = render(<ProcessHistoryPanel processId="p1" />)
    unmount()
    resolvePromise([])
    await Promise.resolve()
    expect(
      consoleErrorSpy.mock.calls.some((call) => String(call[0]).includes('not wrapped in act'))
    ).toBe(false)
    consoleErrorSpy.mockRestore()
  })
})

// Virada da fatia 3b: o marco gravado pelo trigger com o ator sentinela do Hub (`integracao:dbcorp-hub`, nome "ADMB Hub")
// aparece no Histórico como qualquer outro. O painel só usa `actorName` (nunca `actorId`), com "Sistema" de reserva.
describe('ProcessHistoryPanel com marco do ator sentinela do Hub', () => {
  const HUB_EVENT = {
    id: 'evt-1_duimpRegistered',
    type: 'duimpRegistered',
    value: '99/123456-0',
    previousValue: '',
    actorId: 'integracao:dbcorp-hub',
    actorName: 'ADMB Hub',
    occurredAt: '2099-01-22T03:00:00.000Z',
  }

  it('lista padrão: mostra "DUIMP registrada" e o autor "ADMB Hub", sem exibir o id da sentinela', async () => {
    mockListProcessEvents.mockResolvedValue([HUB_EVENT])
    const { container } = render(<ProcessHistoryPanel processId="p1" />)

    await waitFor(() => expect(screen.getByText('DUIMP registrada')).toBeInTheDocument())
    const items = screen.getAllByRole('article')
    expect(items).toHaveLength(1)
    expect(items[0]).toHaveTextContent('ADMB Hub')
    expect(container.textContent).not.toContain('integracao:')
  })

  it('variante desktop: mesmo marco, mesmo autor, sem quebrar a linha do tempo', async () => {
    mockListProcessEvents.mockResolvedValue([
      HUB_EVENT,
      { id: 'e2', type: 'shipped', value: '2099-01-05', previousValue: '', actorId: 'uid-humano', actorName: 'Pessoa Exemplo', occurredAt: '2099-01-05T03:00:00.000Z' },
    ])
    const { container } = render(<ProcessHistoryPanel processId="p1" variant="desktop" />)

    await waitFor(() => expect(screen.getByText('DUIMP registrada')).toBeInTheDocument())
    expect(screen.getByText('ADMB Hub')).toBeInTheDocument()
    expect(screen.getByText('Pessoa Exemplo')).toBeInTheDocument()
    expect(container.querySelectorAll('.pdv-hist__item')).toHaveLength(2)
    expect(container.textContent).not.toContain('integracao:')
  })

  it('evento com actorName vazio cai em "Sistema" (nunca no actorId)', async () => {
    mockListProcessEvents.mockResolvedValue([{ ...HUB_EVENT, actorName: '' }])
    const { container } = render(<ProcessHistoryPanel processId="p1" />)

    await waitFor(() => expect(screen.getByText('DUIMP registrada')).toBeInTheDocument())
    expect(screen.getAllByRole('article')[0]).toHaveTextContent('Sistema')
    expect(container.textContent).not.toContain('integracao:')
  })
})
