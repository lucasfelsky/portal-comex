// Modal "Criar controle a partir de um processo" (C3): lista so os processos ativos sem controle, busca sem acento,
// clique navega para a aba Controle do processo e estados. Dados sinteticos.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

const mockListProcesses = vi.fn()

vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/processesRepository', () => ({
  listProcesses: (...args) => mockListProcesses(...args),
}))

import CreateFromProcessModal from '../../src/features/controle/CreateFromProcessModal'

function Probe() {
  const location = useLocation()
  return <div data-testid="processos">{JSON.stringify(location.state)}</div>
}

const PROCESSES = [
  { id: 'p-1', name: 'TESTE FCL 001-26', category: 'FCL', processNumber: '1001', etd: '2030-03-11', items: [{ id: 'a' }, { id: 'b' }] },
  { id: 'p-2', name: 'TESTE NVT ÁGUA 002-26', category: 'LCL', processNumber: '1002', etd: '', items: [{ id: 'a' }] },
  { id: 'p-3', name: 'TESTE ARQUIVADO 003-26', category: 'FCL', archived: true, items: [] },
  { id: 'p-4', name: 'TESTE COM CONTROLE 004-26', category: 'FCL', items: [] },
  { id: 'p-5', name: '', processNumber: '9005', category: 'AEREO', etd: '2030-03-12', items: [] },
]

function renderModal(existing = ['p-4'], onClose = vi.fn()) {
  const utils = render(
    <MemoryRouter initialEntries={['/controle']}>
      <Routes>
        <Route path="/controle" element={<CreateFromProcessModal onClose={onClose} existingIds={new Set(existing)} />} />
        <Route path="/processos" element={<Probe />} />
      </Routes>
    </MemoryRouter>
  )
  return { ...utils, onClose }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockListProcesses.mockResolvedValue(PROCESSES)
})

describe('CreateFromProcessModal', () => {
  it('lista so processos ativos e sem controle, com tipo, ETD e itens', async () => {
    renderModal()
    expect(await screen.findByRole('button', { name: 'Criar controle de TESTE FCL 001-26' })).toBeInTheDocument()
    expect(screen.queryByText('TESTE ARQUIVADO 003-26')).toBeNull()
    expect(screen.queryByText('TESTE COM CONTROLE 004-26')).toBeNull()
    const fcl = screen.getByRole('button', { name: 'Criar controle de TESTE FCL 001-26' })
    expect(fcl).toHaveTextContent('ETD 11/03 · 2 itens')
    expect(fcl.closest('li')).toHaveTextContent('FCL')
    expect(screen.getByRole('button', { name: 'Criar controle de TESTE NVT ÁGUA 002-26' })).toHaveTextContent('ETD – · 1 item')
    // sem nome: usa o numero do processo
    expect(screen.getByRole('button', { name: 'Criar controle de 9005' })).toBeInTheDocument()
  })

  it('busca sem acento e sem caixa, por nome ou PO; busca vazia mostra a mensagem', async () => {
    const user = userEvent.setup()
    renderModal()
    await screen.findByRole('button', { name: 'Criar controle de TESTE FCL 001-26' })
    // o Modal move o foco para o 1º botão 30 ms depois de abrir: espera isso antes de digitar (senão, em máquina lenta,
    // o foco sai do campo no meio da digitação e o texto se perde)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fechar' })).toHaveFocus())
    await user.type(screen.getByLabelText('Buscar processo'), 'agua')
    // a lista filtra após o último caractere: espera (no CI, com a máquina carregada, o filtro chegava depois da checagem)
    await waitFor(() => expect(screen.queryByText('TESTE FCL 001-26')).toBeNull())
    expect(screen.getByText('TESTE NVT ÁGUA 002-26')).toBeInTheDocument()

    await user.clear(screen.getByLabelText('Buscar processo'))
    await user.type(screen.getByLabelText('Buscar processo'), '1001')
    expect(await screen.findByText('TESTE FCL 001-26')).toBeInTheDocument()

    await user.clear(screen.getByLabelText('Buscar processo'))
    await user.type(screen.getByLabelText('Buscar processo'), 'zzz')
    expect(await screen.findByText('Nenhum processo com essa busca.')).toBeInTheDocument()
  })

  it('clicar fecha o modal e navega para /processos com o state da aba Controle', async () => {
    const user = userEvent.setup()
    const { onClose } = renderModal()
    await user.click(await screen.findByRole('button', { name: 'Criar controle de TESTE FCL 001-26' }))
    expect(onClose).toHaveBeenCalled()
    const state = JSON.parse((await screen.findByTestId('processos')).textContent)
    expect(state).toEqual({ selectedProcessId: 'p-1', detailTab: 'controle', returnTo: '/controle' })
  })

  it('todos os processos ativos ja tem controle', async () => {
    renderModal(['p-1', 'p-2', 'p-4', 'p-5'])
    expect(await screen.findByText('Todos os processos ativos já têm controle.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Buscar processo')).toBeNull()
  })

  it('carregando mostra o skeleton', () => {
    mockListProcesses.mockReturnValue(new Promise(() => {}))
    renderModal()
    expect(screen.getByRole('status', { name: 'Carregando processos' })).toBeInTheDocument()
  })

  it('erro mostra a faixa e "Tentar de novo" recarrega', async () => {
    const user = userEvent.setup()
    mockListProcesses.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'permission-denied' }))
    renderModal()
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar os processos')
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('button', { name: 'Criar controle de TESTE FCL 001-26' })).toBeInTheDocument()
    expect(mockListProcesses).toHaveBeenCalledTimes(2)
  })
})
