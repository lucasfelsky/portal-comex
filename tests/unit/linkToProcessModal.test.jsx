// Modal "Vincular a um processo" (controle histórico): lista, confirmação, gravação e estados. 100% sintético.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

const mockUseAuth = vi.fn()
const mockListProcesses = vi.fn()
const mockListControls = vi.fn()
const mockCreateImported = vi.fn()

vi.mock('../../src/hooks/useAuth', () => ({ default: () => mockUseAuth() }))
vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/controlsRepository', () => ({
  listControls: (...args) => mockListControls(...args),
  createImportedControls: (...args) => mockCreateImported(...args),
}))
vi.mock('../../src/services/processesRepository', () => ({ listProcesses: (...args) => mockListProcesses(...args) }))

import LinkToProcessModal from '../../src/features/controle/LinkToProcessModal'
import { makeProcess } from './controlImportSynthetic.js'
import { makeControl } from './controlSynthetic.js'

const PROFILE = { uid: 'admin-1', name: 'Admin', role: 'admin' }

const historic = (overrides = {}) =>
  makeControl('hist-alfa-sea-901-26', {
    processId: null,
    status: 'historico',
    source: 'planilha',
    sheetName: 'ALFA SEA 901-26',
    processRef: 'ALFA SEA 901-26',
    items: [
      { id: 'r2', order: 0, po: 'ALFA SEA 901-26', description: 'RESINA OMEGA', qtyKg: 1000, priceUsd: 2, source: 'planilha' },
      { id: 'r3', order: 1, po: 'ALFA SEA 901-26', description: 'SEM PAR', qtyKg: 500, priceUsd: 3, source: 'planilha' },
    ],
    ...overrides,
  })

const PROCESSES = [
  makeProcess({ id: 'proc-z', name: 'ZETA SEA 777-26', processNumber: 'ZETA SEA 777-26' }),
  makeProcess(), // ALFA SEA 901-26: nome parecido com o da aba, vem primeiro
  makeProcess({ id: 'proc-l', name: 'LIMA AIR 300-26', processNumber: 'LIMA AIR 300-26', category: 'LCL' }),
  makeProcess({ id: 'proc-ctl', name: 'JA TEM CONTROLE 001-26', processNumber: 'JA TEM CONTROLE 001-26' }),
  makeProcess({ id: 'proc-arq', name: 'ARQUIVADO 002-26', processNumber: 'ARQUIVADO 002-26', archived: true }),
]

function renderModal(control = historic()) {
  return render(
    <MemoryRouter initialEntries={['/controle/hist-alfa-sea-901-26']}>
      <Routes>
        <Route
          path="/controle/:controlId"
          element={
            <>
              <LinkToProcessModal historic={control} onClose={() => {}} />
              <div>detalhe</div>
            </>
          }
        />
      </Routes>
    </MemoryRouter>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mockUseAuth.mockReturnValue({ profile: PROFILE })
  mockListProcesses.mockResolvedValue(PROCESSES)
  mockListControls.mockResolvedValue([makeControl('proc-ctl'), historic()])
  mockCreateImported.mockResolvedValue({ created: 1, skipped: 0, total: 1, failedAt: null, error: null })
})

describe('LinkToProcessModal', () => {
  it('lista só processo ativo, sem controle e da mesma família; o de nome parecido vem primeiro', async () => {
    renderModal()
    await screen.findByRole('button', { name: 'Vincular a ALFA SEA 901-26' })
    const names = screen.getAllByRole('button', { name: /^Vincular a / }).map((button) => button.getAttribute('aria-label'))
    expect(names).toEqual(['Vincular a ALFA SEA 901-26', 'Vincular a ZETA SEA 777-26'])
  })

  it('a busca filtra a lista', async () => {
    const user = userEvent.setup()
    renderModal()
    await screen.findByRole('button', { name: 'Vincular a ZETA SEA 777-26' })
    // o Modal move o foco para o 1º botão 30 ms depois de abrir: espera antes de digitar
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fechar' })).toHaveFocus())
    await user.type(screen.getByRole('searchbox', { name: 'Buscar processo' }), 'zeta')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Vincular a ALFA SEA 901-26' })).toBeNull())
    expect(screen.getByRole('button', { name: 'Vincular a ZETA SEA 777-26' })).toBeInTheDocument()
  })

  it('escolher mostra o que vai acontecer; confirmar grava o controle do processo e abre ele', async () => {
    const user = userEvent.setup()
    renderModal()
    await user.click(await screen.findByRole('button', { name: 'Vincular a ALFA SEA 901-26' }))
    expect(screen.getByText(/1 item casado com o processo de 2 da aba/)).toBeInTheDocument()
    expect(screen.getByText(/1 item da aba não casa/)).toBeInTheDocument()
    expect(screen.getByText('Não dá para desfazer pelo Portal.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Vincular e abrir' }))
    await waitFor(() => expect(mockCreateImported).toHaveBeenCalledTimes(1))
    const [controls, actor] = mockCreateImported.mock.calls[0]
    expect(actor).toBe(PROFILE)
    expect(controls).toHaveLength(1)
    expect(controls[0]).toMatchObject({ processId: 'proc-1', processRef: 'ALFA SEA 901-26', status: 'andamento', sheetName: 'ALFA SEA 901-26' })
    expect(controls[0].items[0]).toMatchObject({ source: 'chegadas', processItemId: 'pi-1' })
  })

  it('"Escolher outro" volta à lista sem gravar', async () => {
    const user = userEvent.setup()
    renderModal()
    await user.click(await screen.findByRole('button', { name: 'Vincular a ALFA SEA 901-26' }))
    await user.click(screen.getByRole('button', { name: 'Escolher outro' }))
    expect(screen.getByRole('button', { name: 'Vincular a ZETA SEA 777-26' })).toBeInTheDocument()
    expect(mockCreateImported).not.toHaveBeenCalled()
  })

  it('processo que ganhou controle no meio do caminho: mensagem, sem navegar', async () => {
    mockCreateImported.mockResolvedValue({ created: 0, skipped: 1, total: 1, failedAt: null, error: null })
    const user = userEvent.setup()
    renderModal()
    await user.click(await screen.findByRole('button', { name: 'Vincular a ALFA SEA 901-26' }))
    await user.click(screen.getByRole('button', { name: 'Vincular e abrir' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Esse processo já tem um controle')
  })

  it('falha na gravação mostra o erro e deixa tentar de novo', async () => {
    mockCreateImported.mockRejectedValue(new Error('rede'))
    const user = userEvent.setup()
    renderModal()
    await user.click(await screen.findByRole('button', { name: 'Vincular a ALFA SEA 901-26' }))
    await user.click(screen.getByRole('button', { name: 'Vincular e abrir' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível vincular')
    expect(screen.getByRole('button', { name: 'Vincular e abrir' })).toBeEnabled()
  })

  it('aba que já foi vinculada: avisa e oferece abrir o controle vinculado (sem lista)', async () => {
    mockListControls.mockResolvedValue([makeControl('proc-1', { sheetName: 'ALFA SEA 901-26', processRef: 'ALFA SEA 901-26' }), historic()])
    renderModal()
    expect(await screen.findByText(/Esta aba já foi vinculada ao processo/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Abrir controle vinculado' })).toBeInTheDocument()
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('sem processo elegível, explica', async () => {
    mockListProcesses.mockResolvedValue([])
    renderModal()
    expect(await screen.findByText(/Não há processo de Chegadas sem controle e do mesmo tipo/)).toBeInTheDocument()
  })

  it('erro ao carregar: Tentar de novo', async () => {
    mockListProcesses.mockRejectedValueOnce(new Error('x'))
    const user = userEvent.setup()
    renderModal()
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar os processos')
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('button', { name: 'Vincular a ALFA SEA 901-26' })).toBeInTheDocument()
  })
})
