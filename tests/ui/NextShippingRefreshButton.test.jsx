// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import NextShippingRefreshButton from '../../src/features/processes/NextShippingRefreshButton'
import { describeNextShippingResult } from '../../src/features/processes/nextShippingMessages'

afterEach(cleanup)

describe('NextShippingRefreshButton', () => {
  it('sem onRefresh (nao admin) nao renderiza nada', () => {
    const { container } = render(<NextShippingRefreshButton />)
    expect(container).toBeEmptyDOMElement()
  })

  it('mostra "Atualizando…" enquanto roda e depois o resultado', async () => {
    let finish
    const onRefresh = vi.fn(() => new Promise((resolve) => { finish = resolve }))
    render(<NextShippingRefreshButton onRefresh={onRefresh} />)

    await userEvent.click(screen.getByRole('button', { name: 'Atualizar pela Next Shipping' }))
    expect(screen.getByRole('button', { name: 'Atualizando…' })).toBeDisabled()

    finish({ outcome: 'ok', counts: { candidates: 1, propostas: 1, campos: 2 } })
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Há uma atualização da Next Shipping para revisar.'))
    expect(screen.getByRole('button', { name: 'Atualizar pela Next Shipping' })).toBeEnabled()
  })

  it('erro da chamada aparece como alerta, sem quebrar o botao', async () => {
    const onRefresh = vi.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 'functions/internal' }))
    render(<NextShippingRefreshButton onRefresh={onRefresh} />)
    await userEvent.click(screen.getByRole('button'))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível atualizar pela Next Shipping (functions/internal).'))
  })

  it('aborto da rodada aparece como alerta com texto amigavel', async () => {
    const onRefresh = vi.fn().mockResolvedValue({ outcome: 'abortado:auth_falhou', counts: {} })
    render(<NextShippingRefreshButton onRefresh={onRefresh} />)
    await userEvent.click(screen.getByRole('button'))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('recusou as credenciais'))
  })

  it('desmontar durante a chamada nao gera erro de estado', async () => {
    let finish
    const onRefresh = vi.fn(() => new Promise((resolve) => { finish = resolve }))
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { unmount } = render(<NextShippingRefreshButton onRefresh={onRefresh} />)
    await userEvent.click(screen.getByRole('button'))
    unmount()
    finish({ outcome: 'ok', counts: { candidates: 1 } })
    await Promise.resolve()
    expect(errorSpy).not.toHaveBeenCalled()
    errorSpy.mockRestore()
  })
})

describe('describeNextShippingResult', () => {
  it.each([
    [{ outcome: 'em_andamento' }, 'em andamento'],
    [{ outcome: 'abortado:limite_excedido' }, 'limitou'],
    [{ outcome: 'abortado:api_indisponivel' }, 'indisponível'],
    [{ outcome: 'abortado:outro' }, 'Não foi possível atualizar'],
    [{ outcome: 'ok', counts: { candidates: 1, semChave: 1 } }, 'House BL'],
    [{ outcome: 'ok', counts: { candidates: 1, naoEncontrado: 1 } }, 'não encontrado'],
    [{ outcome: 'parcial', counts: { candidates: 1, falhas: 1 } }, 'falhou'],
    [{ outcome: 'ok', counts: { candidates: 0 } }, 'não é mais acompanhado'],
    [{ outcome: 'ok', counts: { candidates: 1, propostas: 1, campos: 1 } }, 'para revisar'],
    [{ outcome: 'ok', counts: { candidates: 1, pendentes: 1, campos: 1 } }, 'para revisar'],
    [{ outcome: 'ok', counts: { candidates: 1, ignoradas: 1 } }, 'foi ignorada'],
    [{ outcome: 'ok', counts: { candidates: 1, semMudanca: 1 } }, 'já estavam iguais'],
  ])('%j', (result, expected) => {
    expect(describeNextShippingResult(result).toLowerCase()).toContain(expected.toLowerCase())
  })
})
