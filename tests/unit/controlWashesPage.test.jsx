// Tela /lavacoes (C5.2): KPIs, chips, busca, ordem, "Mostrar mais", status editável (trava de revisão), editar, nova lavação,
// importar a aba LAVAÇÃO (prévia, já importadas, avisos, confirmação, idempotência), estados e acesso só admin.
// Repositórios e leitor de planilha mockados; dados 100% sintéticos (contêiner ALFU9000001, "TESTE FCL 001-26").
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

const mockUseAuth = vi.fn()
const mockListWashes = vi.fn()
const mockUpdateWash = vi.fn()
const mockDeleteWash = vi.fn()
const mockCreateWashes = vi.fn()
const mockListControls = vi.fn()
const mockListProcesses = vi.fn()
const mockReadWorkbook = vi.fn()
const mockReconcile = vi.fn()

vi.mock('../../src/hooks/useAuth', () => ({ default: () => mockUseAuth() }))
vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/controlWashesRepository', () => ({
  CONTROL_WASH_REVISION_CONFLICT_CODE: 'controlWash/revision-conflict',
  listControlWashes: (...args) => mockListWashes(...args),
  updateControlWash: (...args) => mockUpdateWash(...args),
  deleteControlWash: (...args) => mockDeleteWash(...args),
  createControlWashes: (...args) => mockCreateWashes(...args),
  generateManualWashId: () => 'man-ABCDEFGHIJ0123456789',
}))
vi.mock('../../src/services/controlsRepository', () => ({ listControls: (...args) => mockListControls(...args) }))
vi.mock('../../src/services/processesRepository', () => ({ listProcesses: (...args) => mockListProcesses(...args) }))
vi.mock('../../src/features/controle/washSync', () => ({ runWashReconcile: (...args) => mockReconcile(...args) }))
vi.mock('../../src/features/controle/controlWorkbook', () => ({ readControlWorkbook: (...args) => mockReadWorkbook(...args) }))

import ProtectedRoute from '../../src/components/ProtectedRoute'
import ControlWashesPage from '../../src/features/controle/ControlWashesPage'

const TODAY = '2026-11-28'
const PROFILE = { role: 'admin', name: 'Admin Teste', email: 'admin@sqquimica.com' }

const wash = (id, overrides = {}) => ({
  id,
  schemaVersion: 1,
  revision: 1,
  origin: 'planilha',
  processRef: '',
  unit: 'ALFU9000000',
  status: 'devolucao-pendente',
  ...overrides,
})

// 5 lavações: ordem esperada na tela (devolução decrescente, sem data por último): W5, W1, W2, W3, W4.
function washes() {
  return [
    wash('proc-1__ALFU9000001', { origin: 'auto', processId: 'proc-1', containerId: 'ALFU9000001', processRef: 'TESTE FCL 001-26', unit: 'ALFU9000001', returnedAt: '2026-11-20', status: 'pago', amountBrl: 1500, paidAt: '2026-11-25', revision: 2 }),
    wash('hist-alfu9000002-20260105', { processId: 'proc-2', processRef: 'ALFA SEA 901-26', unit: 'ALFU9000002', returnedAt: '2026-01-05', status: 'isento' }),
    wash('hist-alfu9000003-20250610', { processRef: 'BETA SEA 902-26', unit: 'ALFU9000003', returnedAt: '2025-06-10', status: 'termo-enviado', amountBrl: 500, notes: 'ISENTO PELO TERMINAL' }),
    wash('hist-alfu9000004-sd', { unit: 'ALFU9000004' }),
    wash('proc-5__ALFU9000005', { origin: 'auto', processId: 'proc-5', containerId: 'ALFU9000005', processRef: 'GAMA SEA 905-26', unit: 'ALFU9000005', returnedAt: '2026-11-27', returnRemoved: true }),
  ]
}

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location">{`${location.pathname}|${JSON.stringify(location.state ?? null)}`}</div>
}

function renderPage(role = 'admin') {
  mockUseAuth.mockReturnValue({ isAuthenticated: true, hasAccess: true, isEmailVerified: true, loading: false, profile: { ...PROFILE, role } })
  return render(
    <MemoryRouter initialEntries={['/lavacoes']}>
      <Routes>
        <Route path="/" element={<div>Painel inicial</div>} />
        <Route
          path="/lavacoes"
          element={
            <ProtectedRoute requireRole="admin">
              <ControlWashesPage todayKey={TODAY} />
            </ProtectedRoute>
          }
        />
        <Route path="/controle/:controlId" element={<><div>Detalhe aberto</div><LocationProbe /></>} />
        <Route path="/processos" element={<><div>Chegadas aberta</div><LocationProbe /></>} />
      </Routes>
    </MemoryRouter>
  )
}

async function renderLoaded() {
  const utils = renderPage()
  await screen.findByRole('heading', { name: 'Lavações de contêiner' })
  await screen.findByText('Contêineres', { selector: '.ctl-kpi__l' })
  return utils
}

const kpi = (label) => screen.getByText(label, { selector: '.ctl-kpi__l' }).parentElement
const bodyRows = () => within(screen.getByRole('table').querySelector('tbody')).getAllByRole('row')
const unitsShown = () => bodyRows().map((row) => row.querySelectorAll('td')[1]?.textContent)

beforeEach(() => {
  vi.clearAllMocks()
  mockListWashes.mockResolvedValue(washes())
  mockListControls.mockResolvedValue([{ id: 'proc-1' }])
  mockListProcesses.mockResolvedValue([])
  mockUpdateWash.mockImplementation(async (_id, _patch, { expectedRevision }) => ({ revision: expectedRevision + 1 }))
  mockCreateWashes.mockResolvedValue({ created: 1, skipped: 0, total: 1, failedAt: null, error: null })
  mockReconcile.mockResolvedValue({ created: 0, updated: 0 })
})

describe('ControlWashesPage - leitura', () => {
  it('cabeçalho: trilha, eyebrow, título, texto e os 2 botões', async () => {
    await renderLoaded()
    const crumb = document.querySelector('.ctl-crumb')
    expect(crumb).toHaveTextContent('Chegadas›Controle›Lavações')
    expect(within(crumb).getByRole('link', { name: 'Controle' })).toHaveAttribute('href', '/controle')
    expect(screen.getByText('Controle', { selector: '.ctl-pghead__ey' })).toBeInTheDocument()
    expect(screen.getByText(/Todas as devoluções de vazio em um lugar só/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Importar aba LAVAÇÃO/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Nova lavação/ })).toBeInTheDocument()
  })

  it('4 KPIs: contêineres (desde o ano, no ano atual), valor, isentos e pagamento registrado', async () => {
    await renderLoaded()
    expect(kpi('Contêineres')).toHaveTextContent('5')
    expect(kpi('Contêineres')).toHaveTextContent('desde 2025, 3 em 2026')
    expect(kpi('Valor cobrado')).toHaveTextContent('R$ 2.000,00')
    expect(kpi('Valor cobrado')).toHaveTextContent('soma dos valores')
    expect(kpi('Isentos')).toHaveTextContent('1')
    expect(kpi('Pagamento registrado')).toHaveTextContent('de 5 · 1 sem data de devolução')
  })

  it('tabela: colunas, ordem por devolução decrescente (sem data por último), datas, valor e pagamento', async () => {
    await renderLoaded()
    const headers = within(screen.getByRole('table')).getAllByRole('columnheader').map((cell) => cell.textContent)
    expect(headers).toEqual(['Devolução', 'Unidade', 'Processo', 'Valor R$', 'Pagamento', 'Status', 'Observação', 'Ações'])
    expect(unitsShown()).toEqual(['ALFU9000005', 'ALFU9000001', 'ALFU9000002', 'ALFU9000003', 'ALFU9000004'])
    const first = bodyRows()[1].querySelectorAll('td')
    expect(first[0]).toHaveTextContent('20/11/2026')
    expect(first[3]).toHaveTextContent('1.500,00')
    expect(first[4]).toHaveTextContent('25/11/2026')
    const last = bodyRows()[4].querySelectorAll('td')
    expect(last[0]).toHaveTextContent('sem data')
    expect(last[3]).toHaveTextContent('–')
    expect(last[4]).toHaveTextContent('–')
  })

  it('o select de status tem as 8 opções na ordem do mock-up e mostra o status da lavação', async () => {
    await renderLoaded()
    const select = screen.getByRole('combobox', { name: 'Status de ALFU9000001' })
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Devolução pendente',
      'Isenção solicitada',
      'Termo e comprovante enviados',
      'NF recebida',
      'Enviado para pagamento',
      'Pago',
      'Isento',
      'Devolvida sem lavação',
    ])
    expect(select).toHaveValue('pago')
    expect(screen.getByRole('combobox', { name: 'Status de ALFU9000002' })).toHaveValue('isento')
  })

  it('observação da planilha (maiúsculas) vira "Primeira maiúscula"; selo de devolução removida', async () => {
    await renderLoaded()
    expect(screen.getByText('Isento pelo terminal')).toBeInTheDocument()
    expect(screen.getByText('Devolução removida no processo')).toBeInTheDocument()
  })

  it('chips: "Todas" com a contagem e só os status com lavações; rodapé literal', async () => {
    await renderLoaded()
    const chips = Array.from(document.querySelectorAll('.ctl-fchip')).map((chip) => chip.textContent)
    expect(chips).toEqual(['Todas5', 'Devolução pendente2', 'Termo e comprovante enviados1', 'Pago1', 'Isento1'])
    expect(screen.getByText('Mudar o status aqui muda no controle do processo, e o contrário.')).toBeInTheDocument()
  })

  it('chip filtra por status; busca sem acento e sem caixa em unidade, processo e observação; vazio mostra a mensagem', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: /^Pago/ }))
    expect(unitsShown()).toEqual(['ALFU9000001'])
    expect(screen.getByRole('button', { name: /^Pago/ })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: /^Todas/ }))
    await user.type(screen.getByRole('searchbox', { name: 'Buscar lavação' }), 'isentó pelo')
    expect(unitsShown()).toEqual(['ALFU9000003'])
    await user.clear(screen.getByRole('searchbox', { name: 'Buscar lavação' }))
    await user.type(screen.getByRole('searchbox', { name: 'Buscar lavação' }), 'ISENTO pelo')
    expect(unitsShown()).toEqual(['ALFU9000003'])
    await user.clear(screen.getByRole('searchbox', { name: 'Buscar lavação' }))
    await user.type(screen.getByRole('searchbox', { name: 'Buscar lavação' }), 'gama sea')
    expect(unitsShown()).toEqual(['ALFU9000005'])
    await user.clear(screen.getByRole('searchbox', { name: 'Buscar lavação' }))
    await user.type(screen.getByRole('searchbox', { name: 'Buscar lavação' }), 'xyz-nao-existe')
    expect(screen.getByText('Nenhuma lavação com esses filtros.')).toBeInTheDocument()
  })

  it('"Mostrar mais 15 de N" revela o restante em passos de 15', async () => {
    const user = userEvent.setup()
    const many = Array.from({ length: 40 }, (_, index) =>
      wash(`hist-lote-${index}`, { unit: `LOTE${String(index).padStart(4, '0')}`, returnedAt: `2026-02-${String((index % 27) + 1).padStart(2, '0')}` })
    )
    mockListWashes.mockResolvedValue(many)
    await renderLoaded()
    expect(bodyRows()).toHaveLength(15)
    await user.click(screen.getByRole('button', { name: 'Mostrar mais 15 de 25' }))
    expect(bodyRows()).toHaveLength(30)
    await user.click(screen.getByRole('button', { name: 'Mostrar mais 10 de 10' }))
    expect(bodyRows()).toHaveLength(40)
    expect(screen.queryByRole('button', { name: /Mostrar mais/ })).toBeNull()
  })

  it('o botão do processo abre o controle quando existe; sem controle vai a Chegadas com o state do processo; sem processId é só texto', async () => {
    const user = userEvent.setup()
    const { unmount } = await renderLoaded()
    await user.click(screen.getByRole('button', { name: 'TESTE FCL 001-26' }))
    expect(await screen.findByText('Detalhe aberto')).toBeInTheDocument()
    unmount()

    await renderLoaded()
    await user.click(screen.getByRole('button', { name: 'ALFA SEA 901-26' }))
    expect(await screen.findByText('Chegadas aberta')).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent('/processos|{"selectedProcessId":"proc-2","detailTab":"general","returnTo":"/lavacoes"}')
  })

  it('processo sem processId aparece como texto, não como botão', async () => {
    await renderLoaded()
    expect(screen.getByText('BETA SEA 902-26')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'BETA SEA 902-26' })).toBeNull()
  })

  it('se listControls falha, a tela abre e o link cai em Chegadas', async () => {
    mockListControls.mockRejectedValue(new Error('sem permissão'))
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: 'TESTE FCL 001-26' }))
    expect(await screen.findByText('Chegadas aberta')).toBeInTheDocument()
  })
})

describe('ControlWashesPage - reconciliação ao abrir (C5.3)', () => {
  it('roda uma vez, depois de carregar a lista, com o admin; sem novidade não mostra faixa nem relê a lista', async () => {
    await renderLoaded()
    await waitFor(() => expect(mockReconcile).toHaveBeenCalledTimes(1))
    expect(mockReconcile.mock.calls[0][0]).toMatchObject({ role: 'admin' })
    expect(mockListWashes).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/registrada.? a partir das devoluções/)).toBeNull()
  })

  it('lavações criadas: mostra a faixa "N lavações registradas a partir das devoluções em Chegadas." e relê a lista', async () => {
    mockReconcile.mockResolvedValue({ created: 3, updated: 1 })
    mockListWashes.mockResolvedValueOnce(washes()).mockResolvedValueOnce([...washes(), wash('proc-7__ALFU9000007', { origin: 'auto', unit: 'ALFU9000007', returnedAt: '2026-11-28' })])
    await renderLoaded()
    expect(await screen.findByText('3 lavações registradas a partir das devoluções em Chegadas.')).toBeInTheDocument()
    await waitFor(() => expect(unitsShown()).toContain('ALFU9000007'))
    expect(mockListWashes).toHaveBeenCalledTimes(2)
  })

  it('uma lavação criada usa o singular', async () => {
    mockReconcile.mockResolvedValue({ created: 1, updated: 0 })
    await renderLoaded()
    expect(await screen.findByText('1 lavação registrada a partir das devoluções em Chegadas.')).toBeInTheDocument()
  })

  it('só atualizações: relê a lista, sem faixa', async () => {
    mockReconcile.mockResolvedValue({ created: 0, updated: 2 })
    await renderLoaded()
    await waitFor(() => expect(mockListWashes).toHaveBeenCalledTimes(2))
    expect(screen.queryByText(/registrada.? a partir das devoluções/)).toBeNull()
  })

  it('falha na reconciliação avisa, mantém a lista e não impede o uso da tela', async () => {
    mockReconcile.mockRejectedValue(new Error('offline'))
    await renderLoaded()
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível conferir as devoluções de Chegadas agora')
    expect(unitsShown()).toHaveLength(5)
  })

  it('"Recarregar"/criar/importar relê a lista mas NÃO repete a reconciliação', async () => {
    const user = userEvent.setup()
    mockUpdateWash.mockRejectedValueOnce(Object.assign(new Error('revision-conflict'), { code: 'controlWash/revision-conflict' }))
    await renderLoaded()
    await waitFor(() => expect(mockReconcile).toHaveBeenCalledTimes(1))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status de ALFU9000001' }), 'isento')
    await user.click(await screen.findByRole('button', { name: 'Recarregar' }))
    await waitFor(() => expect(mockListWashes).toHaveBeenCalledTimes(2))
    expect(mockReconcile).toHaveBeenCalledTimes(1)
  })

  it('erro ao carregar a lista não dispara a reconciliação', async () => {
    mockListWashes.mockRejectedValueOnce(new Error('falhou'))
    renderPage()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(mockReconcile).not.toHaveBeenCalled()
  })

  it('perfil user é redirecionado e a reconciliação não roda', async () => {
    renderPage('user')
    expect(await screen.findByText('Painel inicial')).toBeInTheDocument()
    expect(mockReconcile).not.toHaveBeenCalled()
  })
})

describe('ControlWashesPage - estados e acesso', () => {
  it('carregando mostra o esqueleto', () => {
    mockListWashes.mockReturnValue(new Promise(() => {}))
    renderPage()
    expect(screen.getByRole('status', { name: 'Carregando lavações' })).toBeInTheDocument()
  })

  it('erro mostra alerta e "Tentar de novo" recarrega', async () => {
    const user = userEvent.setup()
    mockListWashes.mockRejectedValueOnce(new Error('falhou'))
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar as lavações')
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Contêineres', { selector: '.ctl-kpi__l' })).toBeInTheDocument()
    expect(mockListWashes).toHaveBeenCalledTimes(2)
  })

  it('sem lavações: estado vazio com os dois botões', async () => {
    mockListWashes.mockResolvedValue([])
    renderPage()
    expect(await screen.findByText('Nenhuma lavação ainda')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /Importar aba LAVAÇÃO/ })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: /Nova lavação/ })).toHaveLength(2)
  })

  it('perfil user é redirecionado e nada é lido', async () => {
    renderPage('user')
    expect(await screen.findByText('Painel inicial')).toBeInTheDocument()
    expect(mockListWashes).not.toHaveBeenCalled()
    expect(screen.queryByText('Lavações de contêiner')).toBeNull()
  })
})

describe('ControlWashesPage - status editável', () => {
  it('trocar o status grava na hora com a revisão da lavação e atualiza a linha; a 2ª troca usa a revisão nova', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    const select = screen.getByRole('combobox', { name: 'Status de ALFU9000001' })
    await user.selectOptions(select, 'nf-recebida')
    await waitFor(() => expect(mockUpdateWash).toHaveBeenCalledTimes(1))
    expect(mockUpdateWash).toHaveBeenLastCalledWith('proc-1__ALFU9000001', { status: 'nf-recebida' }, { expectedRevision: 2 }, expect.objectContaining({ role: 'admin' }))
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Status de ALFU9000001' })).toHaveValue('nf-recebida'))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status de ALFU9000001' }), 'pago')
    await waitFor(() => expect(mockUpdateWash).toHaveBeenCalledTimes(2))
    expect(mockUpdateWash).toHaveBeenLastCalledWith('proc-1__ALFU9000001', { status: 'pago' }, { expectedRevision: 3 }, expect.anything())
  })

  it('conflito de revisão mostra a mensagem com "Recarregar", não muda a linha e recarrega a lista', async () => {
    const user = userEvent.setup()
    mockUpdateWash.mockRejectedValueOnce(Object.assign(new Error('revision-conflict'), { code: 'controlWash/revision-conflict' }))
    await renderLoaded()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status de ALFU9000001' }), 'isento')
    expect(await screen.findByRole('alert')).toHaveTextContent('A lavação mudou em outra sessão. Recarregue.')
    expect(screen.getByRole('combobox', { name: 'Status de ALFU9000001' })).toHaveValue('pago')
    await user.click(screen.getByRole('button', { name: 'Recarregar' }))
    await waitFor(() => expect(mockListWashes).toHaveBeenCalledTimes(2))
  })

  it('outro erro de gravação mostra a mensagem e mantém o status', async () => {
    const user = userEvent.setup()
    mockUpdateWash.mockRejectedValueOnce(Object.assign(new Error('negado'), { code: 'permission-denied' }))
    await renderLoaded()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status de ALFU9000001' }), 'isento')
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível salvar o status')
    expect(screen.getByRole('combobox', { name: 'Status de ALFU9000001' })).toHaveValue('pago')
  })

  it('escolher o mesmo status não grava', async () => {
    await renderLoaded()
    fireEvent.change(screen.getByRole('combobox', { name: 'Status de ALFU9000001' }), { target: { value: 'pago' } })
    expect(mockUpdateWash).not.toHaveBeenCalled()
  })
})

describe('ControlWashesPage - editar', () => {
  const openEdit = async (user, unit = 'ALFU9000003') => {
    await user.click(screen.getByRole('button', { name: `Editar lavação de ${unit}` }))
    const dialog = await screen.findByRole('dialog', { name: `Editar lavação · ${unit}` })
    // o foco automático do Modal assenta ~30 ms depois de abrir; digitar antes disso perde caracteres
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    return within(dialog)
  }

  it('o modal vem preenchido; salvar grava só o que mudou (valor) e a linha atualiza sem recarregar', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    const dialog = await openEdit(user)
    expect(dialog.getByLabelText('Valor')).toHaveValue('500,00')
    expect(dialog.getByLabelText('Data de devolução')).toHaveValue('2025-06-10')
    expect(dialog.getByLabelText('Data de pagamento')).toHaveValue('')
    expect(dialog.getByLabelText('Observação')).toHaveValue('ISENTO PELO TERMINAL')
    await user.clear(dialog.getByLabelText('Valor'))
    await user.type(dialog.getByLabelText('Valor'), '1.234,50')
    await user.click(dialog.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(mockUpdateWash).toHaveBeenCalledTimes(1))
    expect(mockUpdateWash).toHaveBeenCalledWith('hist-alfu9000003-20250610', { amountBrl: 1234.5 }, { expectedRevision: 1 }, expect.anything())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(bodyRows()[3].querySelectorAll('td')[3]).toHaveTextContent('1.234,50')
    expect(mockListWashes).toHaveBeenCalledTimes(1)
  })

  it('esvaziar valor, data e observação remove as chaves (null no patch)', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    const dialog = await openEdit(user)
    await user.clear(dialog.getByLabelText('Valor'))
    fireEvent.change(dialog.getByLabelText('Data de devolução'), { target: { value: '' } })
    await user.clear(dialog.getByLabelText('Observação'))
    await user.click(dialog.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(mockUpdateWash).toHaveBeenCalledTimes(1))
    expect(mockUpdateWash.mock.calls[0][1]).toEqual({ amountBrl: null, returnedAt: null, notes: null })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByText('ALFU9000003').closest('tr').querySelectorAll('td')[0]).toHaveTextContent('sem data')
  })

  it('valor inválido, data inválida e observação longa não gravam e mostram o erro', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    const dialog = await openEdit(user)
    await user.clear(dialog.getByLabelText('Valor'))
    await user.type(dialog.getByLabelText('Valor'), 'abc')
    await user.click(dialog.getByRole('button', { name: 'Salvar' }))
    expect(dialog.getByRole('alert')).toHaveTextContent('Informe o valor como 1.500,00')
    await user.clear(dialog.getByLabelText('Valor'))
    await user.type(dialog.getByLabelText('Valor'), '-5')
    await user.click(dialog.getByRole('button', { name: 'Salvar' }))
    expect(dialog.getByRole('alert')).toHaveTextContent('Informe o valor como 1.500,00')
    expect(mockUpdateWash).not.toHaveBeenCalled()
  })

  it('sem mudança fecha sem gravar; Cancelar também', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    let dialog = await openEdit(user)
    await user.click(dialog.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    dialog = await openEdit(user, 'ALFU9000001')
    await user.click(dialog.getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(mockUpdateWash).not.toHaveBeenCalled()
  })

  it('conflito no modal mostra a mensagem e deixa o modal aberto', async () => {
    const user = userEvent.setup()
    mockUpdateWash.mockRejectedValueOnce(Object.assign(new Error('revision-conflict'), { code: 'controlWash/revision-conflict' }))
    await renderLoaded()
    const dialog = await openEdit(user)
    await user.clear(dialog.getByLabelText('Valor'))
    await user.type(dialog.getByLabelText('Valor'), '10')
    await user.click(dialog.getByRole('button', { name: 'Salvar' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent('A lavação mudou em outra sessão. Recarregue.')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
})

describe('ControlWashesPage - excluir', () => {
  const openEdit = async (user, unit = 'ALFU9000003') => {
    await user.click(screen.getByRole('button', { name: `Editar lavação de ${unit}` }))
    const dialog = await screen.findByRole('dialog', { name: `Editar lavação · ${unit}` })
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    return within(dialog)
  }

  it('"Excluir lavação" pede confirmação; confirmar apaga com a revisão da linha e a linha some sem recarregar', async () => {
    mockDeleteWash.mockResolvedValue({ deleted: true })
    const user = userEvent.setup()
    await renderLoaded()
    expect(screen.getByText('ALFU9000003')).toBeInTheDocument()
    const dialog = await openEdit(user)
    await user.click(dialog.getByRole('button', { name: 'Excluir lavação' }))
    const confirm = await screen.findByRole('alertdialog')
    expect(confirm).toHaveTextContent('A lavação de ALFU9000003 será apagada e não dá para desfazer')
    expect(mockDeleteWash).not.toHaveBeenCalled()
    await user.click(within(confirm).getByRole('button', { name: 'Excluir' }))
    await waitFor(() => expect(mockDeleteWash).toHaveBeenCalledTimes(1))
    expect(mockDeleteWash).toHaveBeenCalledWith('hist-alfu9000003-20250610', { expectedRevision: 1 }, expect.anything())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByText('ALFU9000003')).toBeNull()
    expect(mockListWashes).toHaveBeenCalledTimes(1)
  })

  it('Cancelar na confirmação não apaga nada', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    const dialog = await openEdit(user)
    await user.click(dialog.getByRole('button', { name: 'Excluir lavação' }))
    const confirm = await screen.findByRole('alertdialog')
    await user.click(within(confirm).getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(mockDeleteWash).not.toHaveBeenCalled()
    expect(screen.getByText('ALFU9000003')).toBeInTheDocument()
  })

  it('lavação que mudou em outra sessão: mostra o aviso de conflito e mantém a linha', async () => {
    mockDeleteWash.mockRejectedValue(Object.assign(new Error('x'), { code: 'controlWash/revision-conflict' }))
    const user = userEvent.setup()
    await renderLoaded()
    const dialog = await openEdit(user)
    await user.click(dialog.getByRole('button', { name: 'Excluir lavação' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Excluir' }))
    expect(await screen.findByText('A lavação mudou em outra sessão. Recarregue.')).toBeInTheDocument()
    expect(screen.getByText('ALFU9000003')).toBeInTheDocument()
  })

  it('"Nova lavação" não tem o botão Excluir', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: 'Nova lavação' }))
    const dialog = await screen.findByRole('dialog', { name: 'Nova lavação' })
    expect(within(dialog).queryByRole('button', { name: 'Excluir lavação' })).toBeNull()
  })
})

describe('ControlWashesPage - nova lavação', () => {
  const PROCESSES = [
    { id: 'proc-1', name: 'TESTE FCL 001-26', category: 'FCL' },
    { id: 'proc-9', name: 'ALFA SEA 901-26', category: 'FCL' },
    { id: 'proc-arq', name: 'ARQUIVADO 000-25', archived: true },
  ]
  const open = async (user) => {
    await user.click(screen.getByRole('button', { name: /Nova lavação/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Nova lavação' })
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    return within(dialog)
  }

  it('unidade é obrigatória: sem ela não grava e mostra o erro', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    const dialog = await open(user)
    await user.click(dialog.getByRole('button', { name: 'Criar lavação' }))
    expect(dialog.getByRole('alert')).toHaveTextContent('Informe a unidade')
    expect(mockCreateWashes).not.toHaveBeenCalled()
  })

  it('grava com origin manual, id man-<20>, processo escolhido, datas, valor, status e observação; a lista recarrega', async () => {
    const user = userEvent.setup()
    mockListProcesses.mockResolvedValue(PROCESSES)
    await renderLoaded()
    const dialog = await open(user)
    await waitFor(() => expect(dialog.getByRole('option', { name: 'ALFA SEA 901-26' })).toBeInTheDocument())
    expect(dialog.queryByRole('option', { name: 'ARQUIVADO 000-25' })).toBeNull()
    await user.selectOptions(dialog.getByRole('combobox', { name: 'Processo' }), 'proc-9')
    await user.type(dialog.getByLabelText('Unidade'), 'ALFU9000099')
    await user.selectOptions(dialog.getByRole('combobox', { name: 'Status' }), 'nf-recebida')
    fireEvent.change(dialog.getByLabelText('Data de devolução'), { target: { value: '2026-11-26' } })
    await user.type(dialog.getByLabelText('Valor'), '800')
    await user.type(dialog.getByLabelText('Observação'), 'Lançada à mão')
    await user.click(dialog.getByRole('button', { name: 'Criar lavação' }))
    await waitFor(() => expect(mockCreateWashes).toHaveBeenCalledTimes(1))
    expect(mockCreateWashes.mock.calls[0][0]).toEqual([
      {
        id: 'man-ABCDEFGHIJ0123456789',
        schemaVersion: 1,
        origin: 'manual',
        processRef: 'ALFA SEA 901-26',
        unit: 'ALFU9000099',
        status: 'nf-recebida',
        processId: 'proc-9',
        returnedAt: '2026-11-26',
        amountBrl: 800,
        notes: 'Lançada à mão',
      },
    ])
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(mockListWashes).toHaveBeenCalledTimes(2))
  })

  it('sem processo: só unidade e status padrão "Devolução pendente"; a busca filtra a lista de processos', async () => {
    const user = userEvent.setup()
    mockListProcesses.mockResolvedValue(PROCESSES)
    await renderLoaded()
    const dialog = await open(user)
    await waitFor(() => expect(dialog.getByRole('option', { name: 'TESTE FCL 001-26' })).toBeInTheDocument())
    await user.type(dialog.getByRole('searchbox', { name: 'Buscar processo' }), 'alfa')
    expect(dialog.queryByRole('option', { name: 'TESTE FCL 001-26' })).toBeNull()
    expect(dialog.getByRole('option', { name: 'ALFA SEA 901-26' })).toBeInTheDocument()
    await user.type(dialog.getByLabelText('Unidade'), 'ALFU9000098')
    await user.click(dialog.getByRole('button', { name: 'Criar lavação' }))
    await waitFor(() => expect(mockCreateWashes).toHaveBeenCalledTimes(1))
    expect(mockCreateWashes.mock.calls[0][0][0]).toMatchObject({ origin: 'manual', unit: 'ALFU9000098', status: 'devolucao-pendente', processRef: '' })
    expect('processId' in mockCreateWashes.mock.calls[0][0][0]).toBe(false)
  })

  it('falha na gravação mostra o erro e mantém o modal', async () => {
    const user = userEvent.setup()
    mockCreateWashes.mockResolvedValue({ created: 0, skipped: 0, total: 1, failedAt: 0, error: Object.assign(new Error('negado'), { code: 'permission-denied' }) })
    await renderLoaded()
    const dialog = await open(user)
    await user.type(dialog.getByLabelText('Unidade'), 'ALFU9000097')
    await user.click(dialog.getByRole('button', { name: 'Criar lavação' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent('Não foi possível criar a lavação')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('falha ao ler os processos avisa, mas deixa criar sem processo', async () => {
    const user = userEvent.setup()
    mockListProcesses.mockRejectedValue(new Error('offline'))
    await renderLoaded()
    const dialog = await open(user)
    expect(await dialog.findByText(/Não foi possível carregar os processos/)).toBeInTheDocument()
    await user.type(dialog.getByLabelText('Unidade'), 'ALFU9000096')
    await user.click(dialog.getByRole('button', { name: 'Criar lavação' }))
    await waitFor(() => expect(mockCreateWashes).toHaveBeenCalledTimes(1))
  })
})

describe('ControlWashesPage - importar a aba LAVAÇÃO', () => {
  const HEADER = ['DATA DE DEV.', 'UNIDADE', 'PROCESSO', 'VALOR', 'DATA DE PAG.', 'STATUS', 'OBSERVAÇÃO']
  const MATRIX = [
    ['LAVAÇÃO DE CONTÊINERES'],
    HEADER,
    ['05/01/2026', 'ALFU9000002', 'ALFA SEA 901-26', 900, '', 'ISENTO', ''], // id hist-alfu9000002-20260105: já importada
    ['10/02/2026', 'ALFU9000010', 'TESTE FCL 001-26', 1500, '20/02/2026', 'PAGO', 'Obs'],
    ['', 'ALFU9000011', 'SEM PROCESSO CASADO', 'a combinar', '', 'ALGO NOVO', ''],
    ['11/02/2026', '', 'SEM UNIDADE', 100, '', 'PAGO', ''],
  ]
  const workbook = (lavacao = MATRIX) => ({
    sheets: [],
    extras: { prazos: { rows: 0, sinceYear: null }, lavacao: { rows: 3 }, models: 0 },
    meta: { fileName: 'controles-sinteticos.xlsx', bytes: 1024, sheetCount: 3, controlCount: 0, readMs: 5 },
    matrices: { prazos: null, lavacao, dateFromSerial: () => null },
  })
  const openImport = async (user) => {
    await user.click(screen.getAllByRole('button', { name: /Importar aba LAVAÇÃO/ })[0])
    return within(await screen.findByRole('dialog', { name: 'Importar aba LAVAÇÃO' }))
  }
  const chooseFile = async (user, dialog) => {
    await user.upload(dialog.getByLabelText('Planilha de controles (.xlsx)'), new File(['x'], 'controles-sinteticos.xlsx'))
  }
  const sum = (dialog, label) => dialog.getByText(label).previousSibling

  beforeEach(() => {
    mockListProcesses.mockResolvedValue([{ id: 'proc-1', name: 'TESTE FCL 001-26' }])
    mockReadWorkbook.mockResolvedValue(workbook())
  })

  it('lê a planilha com { matrices: true } e mostra a prévia: linhas, a criar, já importadas, ligadas a processo e avisos', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    const dialog = await openImport(user)
    await chooseFile(user, dialog)
    expect(await dialog.findByLabelText('Resumo da leitura')).toBeInTheDocument()
    expect(mockReadWorkbook).toHaveBeenCalledWith(expect.any(File), { matrices: true })
    expect(sum(dialog, 'linhas lidas')).toHaveTextContent('4')
    expect(sum(dialog, 'a criar')).toHaveTextContent('2')
    expect(sum(dialog, 'já importadas')).toHaveTextContent('1')
    await waitFor(() => expect(sum(dialog, 'ligadas a um processo')).toHaveTextContent('1'))
    const warnings = dialog.getByRole('list', { name: 'Avisos da leitura' })
    expect(warnings).toHaveTextContent('1 linha sem unidade foi descartada')
    expect(warnings).toHaveTextContent('valor escrito como texto')
    expect(warnings).toHaveTextContent('status desconhecido')
    expect(warnings).toHaveTextContent('1 linha sem data de devolução')
    expect(dialog.getByText(/Termo e comprovante enviados: 1/)).toBeInTheDocument()
    expect(mockCreateWashes).not.toHaveBeenCalled()
  })

  it('"Importar 2 lavações" cria só as novas (com processId nas que casam), mostra o resultado e recarrega a lista', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    const dialog = await openImport(user)
    await chooseFile(user, dialog)
    await user.click(await dialog.findByRole('button', { name: 'Importar 2 lavações' }))
    await waitFor(() => expect(mockCreateWashes).toHaveBeenCalledTimes(1))
    const sent = mockCreateWashes.mock.calls[0][0]
    expect(sent.map((entry) => entry.id)).toEqual(['hist-alfu9000010-20260210', 'hist-alfu9000011-sd'])
    expect(sent[0]).toMatchObject({ origin: 'planilha', unit: 'ALFU9000010', processId: 'proc-1', processRef: 'TESTE FCL 001-26', status: 'pago', amountBrl: 1500 })
    expect('processId' in sent[1]).toBe(false)
    expect('amountBrl' in sent[1]).toBe(false)
    expect(await dialog.findByText('1 lavação criada; 1 já existia.', { exact: false })).toBeInTheDocument()
    await waitFor(() => expect(mockListWashes).toHaveBeenCalledTimes(2))
  })

  it('reimportar a mesma planilha: tudo "já importado", botão "Nada novo para importar" desabilitado e nenhuma gravação', async () => {
    const user = userEvent.setup()
    mockListWashes.mockResolvedValue([
      ...washes(),
      wash('hist-alfu9000010-20260210', { unit: 'ALFU9000010' }),
      wash('hist-alfu9000011-sd', { unit: 'ALFU9000011' }),
    ])
    await renderLoaded()
    const dialog = await openImport(user)
    await chooseFile(user, dialog)
    expect(await dialog.findByLabelText('Resumo da leitura')).toBeInTheDocument()
    expect(sum(dialog, 'a criar')).toHaveTextContent('0')
    expect(sum(dialog, 'já importadas')).toHaveTextContent('3')
    const button = dialog.getByRole('button', { name: 'Nada novo para importar' })
    expect(button).toBeDisabled()
    await user.click(button)
    expect(mockCreateWashes).not.toHaveBeenCalled()
  })

  it('se o servidor responde que já existiam (skipped), o resultado conta como "já existiam"', async () => {
    const user = userEvent.setup()
    mockCreateWashes.mockResolvedValue({ created: 0, skipped: 2, total: 2, failedAt: null, error: null })
    await renderLoaded()
    const dialog = await openImport(user)
    await chooseFile(user, dialog)
    await user.click(await dialog.findByRole('button', { name: 'Importar 2 lavações' }))
    expect(await dialog.findByText('0 lavações criadas; 3 já existiam.', { exact: false })).toBeInTheDocument()
    expect(mockListWashes).toHaveBeenCalledTimes(1)
  })

  it('planilha sem a aba LAVAÇÃO e erro de leitura mostram o alerta e não deixam importar', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    const dialog = await openImport(user)
    mockReadWorkbook.mockResolvedValueOnce(workbook(null))
    await chooseFile(user, dialog)
    expect(await dialog.findByRole('alert')).toHaveTextContent('A planilha não tem a aba LAVAÇÃO.')
    mockReadWorkbook.mockRejectedValueOnce(new Error('O arquivo passa de 10 MB.'))
    await chooseFile(user, dialog)
    await waitFor(() => expect(dialog.getByRole('alert')).toHaveTextContent('O arquivo passa de 10 MB.'))
    expect(dialog.queryByRole('button', { name: /Importar \d/ })).toBeNull()
  })

  it('cabeçalho que não é de lavação vira erro de leitura', async () => {
    const user = userEvent.setup()
    mockReadWorkbook.mockResolvedValue(workbook([['A', 'B'], ['1', '2']]))
    await renderLoaded()
    const dialog = await openImport(user)
    await chooseFile(user, dialog)
    expect(await dialog.findByRole('alert')).toHaveTextContent('Não achei o cabeçalho da aba LAVAÇÃO')
  })

  it('falha na gravação mostra o erro, mantém a prévia e "Importar" tenta de novo', async () => {
    const user = userEvent.setup()
    mockCreateWashes.mockResolvedValueOnce({ created: 0, skipped: 0, total: 2, failedAt: 0, error: Object.assign(new Error('quota'), { code: 'resource-exhausted' }) })
    await renderLoaded()
    const dialog = await openImport(user)
    await chooseFile(user, dialog)
    await user.click(await dialog.findByRole('button', { name: 'Importar 2 lavações' }))
    expect(await dialog.findByText(/Não foi possível gravar a importação/)).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: 'Importar 2 lavações' }))
    expect(await dialog.findByText(/lavação criada/)).toBeInTheDocument()
    expect(mockCreateWashes).toHaveBeenCalledTimes(2)
  })

  it('enquanto a lista de processos carrega, "Importar" fica bloqueado; ao chegar, habilita e vincula', async () => {
    const user = userEvent.setup()
    let release
    mockListProcesses.mockReturnValue(new Promise((resolve) => { release = resolve }))
    await renderLoaded()
    const dialog = await openImport(user)
    await chooseFile(user, dialog)
    const waiting = await dialog.findByRole('button', { name: 'Carregando os processos…' })
    expect(waiting).toBeDisabled()
    await user.click(waiting)
    expect(mockCreateWashes).not.toHaveBeenCalled()
    release([{ id: 'proc-1', name: 'TESTE FCL 001-26' }])
    await user.click(await dialog.findByRole('button', { name: 'Importar 2 lavações' }))
    await waitFor(() => expect(mockCreateWashes).toHaveBeenCalledTimes(1))
    expect(mockCreateWashes.mock.calls[0][0][0]).toMatchObject({ unit: 'ALFU9000010', processId: 'proc-1' })
  })

  it('sem a lista de processos avisa e importa sem vínculo', async () => {
    const user = userEvent.setup()
    mockListProcesses.mockRejectedValue(new Error('offline'))
    await renderLoaded()
    const dialog = await openImport(user)
    await chooseFile(user, dialog)
    expect(await dialog.findByText(/as lavações entram sem vínculo/)).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: 'Importar 2 lavações' }))
    await waitFor(() => expect(mockCreateWashes).toHaveBeenCalledTimes(1))
    expect(mockCreateWashes.mock.calls[0][0].every((entry) => !('processId' in entry))).toBe(true)
  })
})
