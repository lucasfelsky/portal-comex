// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import NextShippingProposalCard from '../../src/features/processes/NextShippingProposalCard'
import { formatProposalValue, normalizeNextShippingProposal } from '../../src/features/processes/nextShippingMessages'

afterEach(cleanup)

const PROPOSAL = {
  signature: 'sig-1',
  changes: [
    { field: 'eta', label: 'ETA', from: '01/02/2099', to: '05/02/2099' },
    { field: 'vesselName', label: 'Navio', from: '—', to: 'MV TESTE' },
  ],
}

describe('NextShippingProposalCard', () => {
  it('sem proposta (ou sem mudancas) nao renderiza nada', () => {
    const { container, rerender } = render(<NextShippingProposalCard proposal={null} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<NextShippingProposalCard proposal={{ signature: 's', changes: [] }} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('lista o que mudaria, de -> para', () => {
    render(<NextShippingProposalCard proposal={PROPOSAL} onApply={vi.fn()} onDismiss={vi.fn()} />)
    expect(screen.getByText(/ETA:/).closest('li')).toHaveTextContent('ETA: 01/02/2099 → 05/02/2099')
    expect(screen.getByText(/Navio:/).closest('li')).toHaveTextContent('Navio: — → MV TESTE')
  })

  it('Aplicar chama onApply e desabilita os dois botoes enquanto roda', async () => {
    let finish
    const onApply = vi.fn(() => new Promise((resolve) => { finish = resolve }))
    render(<NextShippingProposalCard proposal={PROPOSAL} onApply={onApply} onDismiss={vi.fn()} />)

    await userEvent.click(screen.getByRole('button', { name: 'Aplicar atualização' }))
    expect(onApply).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Aplicando…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Ignorar' })).toBeDisabled()

    finish()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Aplicar atualização' })).toBeEnabled())
  })

  it('Ignorar chama onDismiss', async () => {
    const onDismiss = vi.fn().mockResolvedValue(undefined)
    render(<NextShippingProposalCard proposal={PROPOSAL} onApply={vi.fn()} onDismiss={onDismiss} />)
    await userEvent.click(screen.getByRole('button', { name: 'Ignorar' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('erro ao aplicar aparece como alerta com a mensagem do servidor e os botoes voltam', async () => {
    const onApply = vi.fn().mockRejectedValue(new Error('O processo foi alterado depois da sugestão da Next Shipping'))
    render(<NextShippingProposalCard proposal={PROPOSAL} onApply={onApply} onDismiss={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Aplicar atualização' }))
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Não foi possível aplicar a atualização (O processo foi alterado depois da sugestão da Next Shipping).'
      )
    )
    expect(screen.getByRole('button', { name: 'Aplicar atualização' })).toBeEnabled()
  })

  it('desmontar durante a chamada nao gera erro de estado', async () => {
    let finish
    const onApply = vi.fn(() => new Promise((resolve) => { finish = resolve }))
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { unmount } = render(<NextShippingProposalCard proposal={PROPOSAL} onApply={onApply} onDismiss={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Aplicar atualização' }))
    unmount()
    finish()
    await Promise.resolve()
    expect(errorSpy).not.toHaveBeenCalled()
    errorSpy.mockRestore()
  })
})

describe('normalizeNextShippingProposal / formatProposalValue', () => {
  it('formata data sem Date e usa traco para vazio', () => {
    expect(formatProposalValue('eta', '2099-02-05')).toBe('05/02/2099')
    expect(formatProposalValue('eta', '')).toBe('—')
    expect(formatProposalValue('vesselName', '2099-02-05')).toBe('2099-02-05')
  })

  it('so devolve proposta pendente com campos conhecidos', () => {
    const doc = {
      status: 'pending',
      signature: 'sig-1',
      changes: [
        { field: 'eta', from: '2099-02-01', to: '2099-02-05' },
        { field: 'processStatus', from: 'a', to: 'b' },
      ],
    }
    expect(normalizeNextShippingProposal(doc)).toEqual({
      signature: 'sig-1',
      changes: [{ field: 'eta', label: 'ETA', from: '01/02/2099', to: '05/02/2099' }],
    })
    expect(normalizeNextShippingProposal({ ...doc, status: 'dismissed' })).toBeNull()
    expect(normalizeNextShippingProposal({ ...doc, status: 'applied' })).toBeNull()
    expect(normalizeNextShippingProposal({ ...doc, signature: '' })).toBeNull()
    expect(normalizeNextShippingProposal({ ...doc, changes: [{ field: 'processStatus' }] })).toBeNull()
    expect(normalizeNextShippingProposal(null)).toBeNull()
  })
})
