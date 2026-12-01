// Modal "Vincular a um processo" (controle histórico e Previsão): lista, confirmação, gravação e estados. 100% sintético.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

const mockUseAuth = vi.fn()
const mockListProcesses = vi.fn()
const mockListControls = vi.fn()
const mockCreateImported = vi.fn()
const mockLinkPrevision = vi.fn()
const mockListTariffs = vi.fn()

vi.mock('../../src/hooks/useAuth', () => ({ default: () => mockUseAuth() }))
vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/controlsRepository', () => ({
  CONTROL_ALREADY_EXISTS_CODE: 'control/already-exists',
  CONTROL_REVISION_CONFLICT_CODE: 'control/revision-conflict',
  listControls: (...args) => mockListControls(...args),
  createImportedControls: (...args) => mockCreateImported(...args),
  linkPrevisionToProcess: (...args) => mockLinkPrevision(...args),
}))
vi.mock('../../src/services/controlTariffsRepository', () => ({ listControlTariffs: (...args) => mockListTariffs(...args) }))
vi.mock('../../src/services/processesRepository', () => ({ listProcesses: (...args) => mockListProcesses(...args) }))

import LinkToProcessModal from '../../src/features/controle/LinkToProcessModal'
import { makeProcess } from './controlImportSynthetic.js'
import { makeControl } from './controlSynthetic.js'
import { PREVISION_TARIFF_DOCS } from './previsionSynthetic.js'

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

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>
}

function renderModal(control = historic(), onClose = () => {}) {
  return render(
    <MemoryRouter initialEntries={['/controle/hist-alfa-sea-901-26']}>
      <Routes>
        <Route
          path="/controle/:controlId"
          element={
            <>
              <LinkToProcessModal control={control} onClose={onClose} />
              <div>detalhe</div>
              <Where />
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
  mockLinkPrevision.mockResolvedValue({ id: 'proc-con', revision: 1 })
  mockListTariffs.mockResolvedValue(PREVISION_TARIFF_DOCS.map((doc) => ({ ...doc, id: `${doc.table}_${doc.validFrom}` })))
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
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/controle/proc-1'))
    // o histórico segue pelo caminho antigo: nem lê as vigências nem usa a transação da Previsão
    expect(mockListTariffs).not.toHaveBeenCalled()
    expect(mockLinkPrevision).not.toHaveBeenCalled()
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

  it('permission-denied no vínculo do histórico mantém a mensagem antiga (a amigável é só da Previsão)', async () => {
    mockCreateImported.mockRejectedValue(Object.assign(new Error('x'), { code: 'permission-denied' }))
    const user = userEvent.setup()
    renderModal()
    await user.click(await screen.findByRole('button', { name: 'Vincular a ALFA SEA 901-26' }))
    await user.click(screen.getByRole('button', { name: 'Vincular e abrir' }))
    const alert = await screen.findByRole('alert')
    // texto padrão do util de erros (permission-denied → "Você não tem permissão..."), como antes
    expect(alert).toHaveTextContent('Não foi possível vincular')
    expect(alert).toHaveTextContent('Você não tem permissão para esta ação.')
    expect(alert).not.toHaveTextContent('Outra sessão pode ter alterado')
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

describe('LinkToProcessModal — Previsão', () => {
  const PREVISION_ID = 'prev-con-cn-901-26'
  const prevision = (overrides = {}) =>
    makeControl(PREVISION_ID, {
      processId: null,
      status: 'previsao',
      kind: 'CONSOLIDADO',
      sheetName: 'CON CN 901-26',
      processRef: 'CON CN 901-26',
      revision: 4,
      draft: { etd: '2026-11-30', pod: 'NAVEGANTES' },
      items: [
        { id: 'd-1', order: 0, po: 'ALFA SEA 901-26', description: 'RESINA OMEGA', qtyKg: 1000, priceUsd: 2, source: 'dbcorp' },
        { id: 'd-2', order: 1, po: 'BETA SEA 902-26', description: 'ACIDO PSI', qtyKg: 2000, source: 'dbcorp' },
        { id: 'd-3', order: 2, po: 'TETA SEA 908-26', description: 'GLICOL UPSILON', qtyKg: 800, source: 'dbcorp' },
      ],
      ...overrides,
    })
  const conProcess = (overrides = {}) =>
    makeProcess({
      id: 'proc-con',
      name: 'CON CN 901-26',
      processNumber: 'CON CN 901-26',
      category: 'CONSOLIDADO',
      etd: '2026-12-20',
      eta: '2027-01-30',
      items: [
        { id: 'pi-1', commercialName: 'RESINA OMEGA', quantity: 1000, poNumber: 'ALFA SEA 901-26' },
        { id: 'pi-2', commercialName: 'ACIDO PSI GRADE B', quantity: 1900, poNumber: 'BETA SEA 902-26' },
        { id: 'pi-9', commercialName: 'SEM PAR NA PREVISAO', quantity: 50, poNumber: 'LAMBDA SEA 909-26' },
      ],
      ...overrides,
    })
  const CON_PROCESSES = [
    makeProcess({ id: 'proc-con-dg', name: 'CON DG 905-26', processNumber: 'CON DG 905-26', category: 'CONSOLIDADO' }),
    conProcess(), // nome igual ao da Previsão: vem primeiro
    makeProcess({ id: 'proc-con-ctl', name: 'CON CN 910-26', processNumber: 'CON CN 910-26', category: 'CONSOLIDADO' }), // já tem controle
    makeProcess({ id: 'proc-con-arq', name: 'CON CN 911-26', processNumber: 'CON CN 911-26', category: 'CONSOLIDADO', archived: true }),
    makeProcess({ id: 'proc-fcl', name: 'OMEGA SEA 777-26', processNumber: 'OMEGA SEA 777-26', category: 'FCL' }),
    makeProcess({ id: 'proc-lcl', name: 'LIMA AIR 300-26', processNumber: 'LIMA AIR 300-26', category: 'LCL' }),
  ]

  beforeEach(() => {
    mockListProcesses.mockResolvedValue(CON_PROCESSES)
    mockListControls.mockResolvedValue([makeControl('proc-con-ctl'), prevision()])
  })

  async function openPicked(user, name = 'CON CN 901-26') {
    renderModal(prevision())
    await user.click(await screen.findByRole('button', { name: `Vincular a ${name}` }))
  }

  it('lista só processo Consolidado (CON) ativo e sem controle; o de nome igual ao da Previsão vem primeiro', async () => {
    renderModal(prevision())
    await screen.findByRole('button', { name: 'Vincular a CON CN 901-26' })
    const names = screen.getAllByRole('button', { name: /^Vincular a / }).map((button) => button.getAttribute('aria-label'))
    expect(names).toEqual(['Vincular a CON CN 901-26', 'Vincular a CON DG 905-26'])
    expect(mockListTariffs).toHaveBeenCalledTimes(1)
  })

  it('escolher mostra o que vai acontecer: itens casados, ETD do processo no lugar do previsto, valores digitados ficam, sem desfazer', async () => {
    const user = userEvent.setup()
    await openPicked(user)
    // d-1 casa por (PO, descrição); d-2 por PO (1 de cada lado); d-3 (TETA) não casa
    expect(screen.getByText('2 itens casados com o processo de 3 da previsão.')).toBeInTheDocument()
    expect(screen.getByText(/O ETD do processo substitui o previsto/)).toBeInTheDocument()
    expect(screen.getByText(/Os valores digitados \(preços, custos, frete, câmbio\) ficam/)).toBeInTheDocument()
    expect(screen.getByText(/a previsão some da lista/)).toBeInTheDocument()
    expect(screen.getByText('Não dá para desfazer pelo Portal.')).toBeInTheDocument()
    expect(screen.getByText('1 item da previsão não casa com os do processo e continuam como "DBCorp".')).toBeInTheDocument()
    expect(screen.getByText(/1 item do processo não entrou: o "Atualizar" pode acrescentá-lo depois/)).toBeInTheDocument()
    // nada do vocabulário do histórico
    expect(screen.queryByText(/aba/)).toBeNull()
    expect(mockLinkPrevision).not.toHaveBeenCalled()
  })

  it('"Escolher outro" volta à lista sem gravar', async () => {
    const user = userEvent.setup()
    await openPicked(user)
    await user.click(screen.getByRole('button', { name: 'Escolher outro' }))
    expect(screen.getByRole('button', { name: 'Vincular a CON DG 905-26' })).toBeInTheDocument()
    expect(mockLinkPrevision).not.toHaveBeenCalled()
  })

  it('confirmar chama a transação com a revisão da tela, o processo e o construtor; fecha e abre o controle do processo', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()
    renderModal(prevision(), onClose)
    await user.click(await screen.findByRole('button', { name: 'Vincular a CON CN 901-26' }))
    await user.click(screen.getByRole('button', { name: 'Vincular e abrir' }))
    await waitFor(() => expect(mockLinkPrevision).toHaveBeenCalledTimes(1))
    const [input, actor] = mockLinkPrevision.mock.calls[0]
    expect(actor).toBe(PROFILE)
    expect(input).toMatchObject({ previsionId: PREVISION_ID, expectedRevision: 4, process: { id: 'proc-con' } })
    expect(mockCreateImported).not.toHaveBeenCalled()
    // o construtor remonta o controle do processo a partir da Previsão que a transação leu
    const built = input.buildLinked(prevision({ notes: 'lida agora' }))
    expect(built.ok).toBe(true)
    expect(built.control).toMatchObject({ processId: 'proc-con', status: 'andamento', notes: 'lida agora' })
    expect(built.control.draft).toMatchObject({ etd: '2026-12-20', eta: '2027-01-30' })
    // as vigências lidas entram: ETA de 30/01/2027 pega a de 01/12/2026
    expect(built.control.tariffs.itapoa.values.minimumBrl).toBe(600)
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId('where')).toHaveTextContent('/controle/proc-con')
  })

  it('conflito de revisão, processo que já ganhou controle e erro genérico têm mensagem própria e deixam tentar de novo', async () => {
    const user = userEvent.setup()
    await openPicked(user)
    mockLinkPrevision.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'control/revision-conflict' }))
    await user.click(screen.getByRole('button', { name: 'Vincular e abrir' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('A previsão mudou em outra sessão. Feche esta janela, recarregue a tela e vincule de novo.')
    expect(screen.getByRole('button', { name: 'Vincular e abrir' })).toBeEnabled()

    mockLinkPrevision.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'control/already-exists' }))
    await user.click(screen.getByRole('button', { name: 'Vincular e abrir' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Esse processo já tem um controle. Atualize a lista e abra o controle dele.'))

    mockLinkPrevision.mockRejectedValueOnce(new Error('rede'))
    await user.click(screen.getByRole('button', { name: 'Vincular e abrir' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível vincular'))
    expect(screen.getByTestId('where')).toHaveTextContent('/controle/hist-alfa-sea-901-26') // não navegou
  })

  it('permission-denied (perdedor de corrida: o commit exige revision + 1) vira a mensagem amigável, sem navegar e deixando tentar de novo', async () => {
    const user = userEvent.setup()
    await openPicked(user)
    mockLinkPrevision.mockRejectedValueOnce(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }))
    await user.click(screen.getByRole('button', { name: 'Vincular e abrir' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Outra sessão pode ter alterado a previsão ou o processo. Recarregue a página e tente de novo.')
    expect(alert).not.toHaveTextContent('permission-denied')
    expect(screen.getByRole('button', { name: 'Vincular e abrir' })).toBeEnabled()
    expect(screen.getByTestId('where')).toHaveTextContent('/controle/hist-alfa-sea-901-26') // não navegou
  })

  it('Previsão que já foi vinculada: avisa e oferece abrir o controle vinculado (sem lista)', async () => {
    mockListControls.mockResolvedValue([makeControl('proc-con', { sheetName: 'CON CN 901-26', processRef: 'CON CN 901-26', kind: 'CONSOLIDADO' }), prevision()])
    renderModal(prevision())
    expect(await screen.findByText(/Esta previsão já foi vinculada ao processo/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Abrir controle vinculado' })).toBeInTheDocument()
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('sem CON elegível, explica (FCL/LCL não servem para a Previsão)', async () => {
    mockListProcesses.mockResolvedValue([CON_PROCESSES[4], CON_PROCESSES[5]])
    renderModal(prevision())
    expect(await screen.findByText(/Não há processo Consolidado \(CON\) de Chegadas sem controle/)).toBeInTheDocument()
  })

  it('a busca filtra a lista de CON', async () => {
    const user = userEvent.setup()
    renderModal(prevision())
    await screen.findByRole('button', { name: 'Vincular a CON DG 905-26' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fechar' })).toHaveFocus())
    await user.type(screen.getByRole('searchbox', { name: 'Buscar processo' }), 'dg 905')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Vincular a CON CN 901-26' })).toBeNull())
    expect(screen.getByRole('button', { name: 'Vincular a CON DG 905-26' })).toBeInTheDocument()
  })

  it('falha ao ler as vigências é erro de carga, com "Tentar de novo"', async () => {
    mockListTariffs.mockRejectedValueOnce(new Error('sem rede'))
    const user = userEvent.setup()
    renderModal(prevision())
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar os processos')
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('button', { name: 'Vincular a CON CN 901-26' })).toBeInTheDocument()
  })

  it('processo de nome longo demais: mostra o motivo e não deixa confirmar', async () => {
    const long = 'CON CN '.concat('9'.repeat(130))
    mockListProcesses.mockResolvedValue([conProcess({ name: long, processNumber: long })])
    const user = userEvent.setup()
    renderModal(prevision())
    await user.click(await screen.findByRole('button', { name: `Vincular a ${long}` }))
    expect(screen.getByRole('alert')).toHaveTextContent('O nome do processo é longo demais para o controle.')
    expect(screen.getByRole('button', { name: 'Vincular e abrir' })).toBeDisabled()
  })
})
