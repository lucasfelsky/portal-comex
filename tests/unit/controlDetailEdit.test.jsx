// Detalhe /controle/:controlId: grade da aba "Itens e custos" (G3: sempre editável, "Salvar itens" próprio, prévia ao vivo) e
// edição de valores (C3b: custos, frete, seguro, tarifas e ETD): entrar, editar, salvar, descartar, conflito, guarda de saída,
// exclusão mútua com a aba Draft e avisos de custo incompleto. Dados 100% sintéticos (caso-base do motor).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'

const mockGetControl = vi.fn()
const mockUpdateEdits = vi.fn()
const mockListTariffs = vi.fn()
const mockResolvePtax = vi.fn()
const mockGetFup = vi.fn()
const mockListFup = vi.fn()
const mockUpdatePtax = vi.fn()
const mockUseAuth = vi.fn()

vi.mock('../../src/hooks/useAuth', () => ({ default: () => mockUseAuth() }))
vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/controlsRepository', () => ({
  CONTROL_REVISION_CONFLICT_CODE: 'control/revision-conflict',
  getControl: (...args) => mockGetControl(...args),
  resolvePtax: (...args) => mockResolvePtax(...args),
  updateControlPtax: (...args) => mockUpdatePtax(...args),
  updateControlEdits: (...args) => mockUpdateEdits(...args),
  updateControl: vi.fn(),
}))
vi.mock('../../src/services/controlFupRepository', () => ({
  getControlFupPrices: (...args) => mockGetFup(...args),
  listControlFupPrices: (...args) => mockListFup(...args),
}))
vi.mock('../../src/services/controlTariffsRepository', () => ({
  listControlTariffs: (...args) => mockListTariffs(...args),
}))

import ControlDetailPage from '../../src/features/controle/ControlDetailPage'
import { UnsavedChangesProvider } from '../../src/contexts/UnsavedChangesContext'
import { SYNTHETIC_TARIFFS, makeControl } from './controlSynthetic'

const PROFILE = { uid: 'admin-1', name: 'Admin', role: 'admin' }
const TARIFF_DOCS = Object.entries(SYNTHETIC_TARIFFS).map(([table, entry]) => ({
  id: entry.tariffId,
  table,
  validFrom: entry.tariffId.split('_')[1],
  values: entry.values,
}))

function renderDetail(url = '/controle/proc-a') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <UnsavedChangesProvider>
        <Link to="/controle">Ir para a lista</Link>
        <Routes>
          <Route path="/controle" element={<div>Lista aberta</div>} />
          <Route path="/processos" element={<div>Chegadas</div>} />
          <Route path="/controle/:controlId" element={<ControlDetailPage />} />
        </Routes>
      </UnsavedChangesProvider>
    </MemoryRouter>
  )
}

async function renderLoaded(url) {
  const utils = renderDetail(url)
  await screen.findByRole('tablist', { name: 'Seções do controle' })
  return utils
}

const kpiValue = (label) => screen.getByText(label, { selector: '.ctl-kpi__l' }).parentElement.querySelector('.ctl-kpi__v')
const box = (name) => screen.getByRole('textbox', { name })

// Controle vinculado: itens de Chegadas, sem as linhas do modelo.
const linked = (overrides = {}) =>
  makeControl('proc-a', {
    items: makeControl('proc-a').items.map((item) => ({ ...item, source: 'chegadas', processItemId: `pi-${item.id}` })),
    ...overrides,
  })

beforeEach(() => {
  vi.clearAllMocks()
  mockUseAuth.mockReturnValue({ profile: PROFILE })
  mockGetControl.mockResolvedValue(linked())
  mockListTariffs.mockResolvedValue(TARIFF_DOCS)
  mockUpdateEdits.mockResolvedValue({ revision: 4 })
  mockGetFup.mockResolvedValue([])
  mockListFup.mockResolvedValue([])
})

describe('entrada na edição', () => {
  it('histórico não tem "Editar valores"', async () => {
    mockGetControl.mockResolvedValue(makeControl('hist-x', { processId: null, status: 'historico' }))
    await renderLoaded('/controle/hist-x')
    expect(screen.queryByRole('button', { name: /Editar valores/ })).toBeNull()
  })

  it('o controle vinculado tem o botão; na aba Draft ele some; ao entrar aparece a barra de gravação', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    expect(screen.queryByRole('button', { name: 'Salvar alterações' })).toBeNull()
    await user.click(screen.getByRole('button', { name: /Editar valores/ }))
    expect(screen.getByRole('button', { name: 'Salvar alterações' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Descartar alterações' })).toBeDisabled()
    expect(screen.getByText('Nenhuma alteração')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sair da edição' })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Draft' }))
    expect(screen.queryByRole('button', { name: 'Sair da edição' })).toBeNull()
  })

  it('na aba Itens e custos não existe "Editar valores": a grade abre editável com "Salvar itens" próprio', async () => {
    await renderLoaded('/controle/proc-a?aba=itens')
    expect(screen.queryByRole('button', { name: /Editar valores/ })).toBeNull()
    expect(box('Preço US$ de Item A')).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Salvar itens' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Descartar alterações' })).toBeDisabled()
    // fora da aba Itens o botão segue lá, para custos, frete, seguro, tarifas e ETD
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Custos operacionais' }))
    expect(screen.getByRole('button', { name: /Editar valores/ })).toBeEnabled()
  })

  it('com a sessão "Editar valores" aberta, a aba Itens fica em leitura, com a nota, e só mostra "Sair da edição"', async () => {
    const user = userEvent.setup()
    await renderLoaded('/controle/proc-a?aba=custos')
    await user.click(screen.getByRole('button', { name: /Editar valores/ }))
    await user.click(screen.getByRole('tab', { name: 'Itens e custos' }))
    expect(screen.getByText('Salve ou descarte a edição de valores antes de mexer nos itens.')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Preço US$ de Item A' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Salvar itens' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Editar valores/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Sair da edição' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Sair da edição' }))
    expect(box('Preço US$ de Item A')).toBeEnabled()
  })

  it('histórico: a aba Itens fica só leitura (sem inputs nem "Salvar itens")', async () => {
    mockGetControl.mockResolvedValue(makeControl('hist-x', { processId: null, status: 'historico' }))
    await renderLoaded('/controle/hist-x?aba=itens')
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Salvar itens' })).toBeNull()
  })
})

describe('exportar .xlsx no cabeçalho (C6.1)', () => {
  it('vinculado e histórico têm o botão habilitado', async () => {
    await renderLoaded()
    expect(screen.getByRole('button', { name: /Exportar \.xlsx/ })).toBeEnabled()
  })

  it('histórico também exporta', async () => {
    mockGetControl.mockResolvedValue(makeControl('hist-x', { processId: null, status: 'historico' }))
    await renderLoaded('/controle/hist-x')
    expect(screen.getByRole('button', { name: /Exportar \.xlsx/ })).toBeEnabled()
  })

  it('com a grade de itens suja fica desabilitado, com o motivo no title; ao descartar, volta', async () => {
    const user = userEvent.setup()
    await renderLoaded('/controle/proc-a?aba=itens')
    await user.clear(box('Preço US$ de Item A'))
    await user.type(box('Preço US$ de Item A'), '2,5')
    const button = screen.getByRole('button', { name: /Exportar \.xlsx/ })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('title', 'Salve ou descarte as alterações antes de exportar')
    await user.click(screen.getByRole('button', { name: 'Descartar alterações' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Descartar' }))
    await waitFor(() => expect(screen.getByRole('button', { name: /Exportar \.xlsx/ })).toBeEnabled())
  })

  it('com a edição de valores suja também fica desabilitado; ao descartar, volta', async () => {
    const user = userEvent.setup()
    await renderLoaded('/controle/proc-a?aba=custos')
    await user.click(screen.getByRole('button', { name: /Editar valores/ }))
    await user.type(box('Frete US$ por contêiner'), '1')
    expect(screen.getByRole('button', { name: /Exportar \.xlsx/ })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Descartar alterações' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Descartar' }))
    await waitFor(() => expect(screen.getByRole('button', { name: /Exportar \.xlsx/ })).toBeEnabled())
  })
})

describe('grade de itens: prévia e salvar', () => {
  it('editar preço atualiza a prévia no Resumo, mostra o selo e "Salvar itens" chama updateControlEdits só com { items } e a revisão', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    expect(kpiValue('Net/kg operacional')).toHaveTextContent('R$ 4,40')
    await user.click(screen.getByRole('tab', { name: 'Itens e custos' }))
    await user.clear(box('Preço US$ de Item A'))
    await user.type(box('Preço US$ de Item A'), '2,5')
    expect(screen.getByText('Prévia: alterações não salvas')).toBeInTheDocument()
    expect(screen.getByText('Alterações não salvas')).toBeInTheDocument()

    // trocar de aba não perde o que foi digitado; o Resumo mostra a prévia (Net/kg 4,409875 -> 4,41)
    await user.click(screen.getByRole('tab', { name: 'Resumo' }))
    expect(kpiValue('Net/kg operacional')).toHaveTextContent('R$ 4,41')
    await user.click(screen.getByRole('tab', { name: 'Itens e custos' }))
    expect(box('Preço US$ de Item A')).toHaveValue('2,50')

    const updated = linked({ revision: 4, updatedByName: 'Admin', updatedAt: new Date(2026, 10, 27, 14, 5) })
    updated.items[0] = { ...updated.items[0], priceUsd: 2.5 }
    mockGetControl.mockResolvedValue(updated)
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))

    await waitFor(() => expect(mockUpdateEdits).toHaveBeenCalledTimes(1))
    const [id, patch, options, actor] = mockUpdateEdits.mock.calls[0]
    expect(id).toBe('proc-a')
    expect(Object.keys(patch)).toEqual(['items'])
    expect(patch.items).toHaveLength(2)
    expect(patch.items[0]).toMatchObject({ id: 'a', order: 0, priceUsd: 2.5, source: 'chegadas', processItemId: 'pi-a' })
    expect(patch.items[1]).toMatchObject({ id: 'b', order: 1, priceUsd: 3, source: 'chegadas', processItemId: 'pi-b' })
    expect(options).toEqual({ expectedRevision: 3 })
    expect(actor).toBe(PROFILE)
    expect(await screen.findByText('Itens salvos.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Salvar itens' })).toBeDisabled()
    expect(screen.queryByText('Prévia: alterações não salvas')).toBeNull()
    expect(screen.getByText('Última alteração: Admin, 27/11/2026 às 14:05')).toBeInTheDocument()
  })

  it('digitar o kg de item de Chegadas e salvar grava o valor e a marca manualFields, preservando processItemId e source', async () => {
    const user = userEvent.setup()
    await renderLoaded('/controle/proc-a?aba=itens')
    await user.clear(box('Quantidade kg de Item A'))
    await user.type(box('Quantidade kg de Item A'), '1.200')
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    await waitFor(() => expect(mockUpdateEdits).toHaveBeenCalledTimes(1))
    expect(mockUpdateEdits.mock.calls[0][1].items[0]).toMatchObject({ id: 'a', qtyKg: 1200, manualFields: ['qtyKg'], source: 'chegadas', processItemId: 'pi-a' })
    expect(mockUpdateEdits.mock.calls[0][1].items[1]).not.toHaveProperty('manualFields')
  })

  it('preencher o preço na grade (sem sessão) faz sumir o aviso de custo incompleto ao vivo', async () => {
    const user = userEvent.setup()
    mockGetControl.mockResolvedValue(linked({ items: linked().items.map(({ priceUsd, ...rest }) => rest) }))
    await renderLoaded('/controle/proc-a?aba=itens')
    const alert = () => screen.queryByText(/Preço ainda não informado em/)
    expect(alert()).toHaveTextContent('Preço ainda não informado em 2 de 2 itens.')
    await user.type(box('Preço US$ de Item A'), '2')
    expect(alert()).toHaveTextContent('Preço ainda não informado em 1 de 2 itens.')
    await user.type(box('Preço US$ de Item B'), '3')
    expect(alert()).toBeNull()
  })

  it('com a grade suja "Editar valores" fica desabilitado (title) e "Atualizar PTAX" segue liberado', async () => {
    const user = userEvent.setup()
    await renderLoaded('/controle/proc-a?aba=itens')
    await user.clear(box('Preço US$ de Item A'))
    await user.type(box('Preço US$ de Item A'), '2,5')
    await user.click(screen.getByRole('tab', { name: 'Custos operacionais' }))
    const edit = screen.getByRole('button', { name: /Editar valores/ })
    expect(edit).toBeDisabled()
    expect(edit).toHaveAttribute('title', 'Salve os itens antes')
    expect(screen.getByRole('button', { name: 'Atualizar PTAX' })).toBeEnabled()
    // o digitado sobrevive à troca de aba
    await user.click(screen.getByRole('tab', { name: 'Itens e custos' }))
    expect(box('Preço US$ de Item A')).toHaveValue('2,50')
  })

  it('grade suja ativa a guarda de saída da página', async () => {
    const user = userEvent.setup()
    await renderLoaded('/controle/proc-a?aba=itens')
    await user.clear(box('Preço US$ de Item A'))
    await user.type(box('Preço US$ de Item A'), '2,5')
    await user.click(screen.getByRole('link', { name: 'Ir para a lista' }))
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument()
    expect(screen.queryByText('Lista aberta')).toBeNull()
  })
})

describe('edição de valores: prévia e salvar', () => {
  async function startValuesEdit(user, url = '/controle/proc-a?aba=custos') {
    await renderLoaded(url)
    await user.click(screen.getByRole('button', { name: /Editar valores/ }))
  }

  it('editar o frete atualiza a prévia, mostra o selo e "Salvar alterações" grava só o draft', async () => {
    const user = userEvent.setup()
    await startValuesEdit(user)
    await user.clear(box('Frete US$ por contêiner'))
    await user.type(box('Frete US$ por contêiner'), '1200')
    expect(screen.getByText('Prévia: alterações não salvas')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Salvar alterações' }))
    await waitFor(() => expect(mockUpdateEdits).toHaveBeenCalledTimes(1))
    const [id, patch, options] = mockUpdateEdits.mock.calls[0]
    expect(id).toBe('proc-a')
    expect(Object.keys(patch)).toEqual(['draft'])
    expect(patch.draft.oceanFreightPerCntrUsd).toBe(1200)
    expect(options).toEqual({ expectedRevision: 3 })
    expect(await screen.findByText('Alterações salvas.')).toBeInTheDocument()
  })

  it('seguro Negociado: sugere a estimativa, grava { mode: manual, valueUsd } e o Total muda na hora', async () => {
    const user = userEvent.setup()
    await renderLoaded('/controle/proc-a?aba=custos')
    await user.click(screen.getByRole('button', { name: /Editar valores/ }))
    await user.click(screen.getByRole('button', { name: /^Negociado/ }))
    // estimativa 165 / 5,5 = US$ 30,00 como sugestão
    expect(box('Valor do seguro negociado em US$')).toHaveValue('30,00')
    await user.clear(box('Valor do seguro negociado em US$'))
    await user.type(box('Valor do seguro negociado em US$'), '40')
    const total = screen.getByText('Total (Agente)').closest('tr')
    // seguro 40 x 5,5 = 220 (antes 165): Agente 6591
    expect(total).toHaveTextContent('6.591,00')
    await user.click(screen.getByRole('button', { name: 'Salvar alterações' }))
    await waitFor(() => expect(mockUpdateEdits).toHaveBeenCalledTimes(1))
    expect(mockUpdateEdits.mock.calls[0][1]).toEqual({ insurance: { mode: 'manual', valueUsd: 40 } })
  })

})

describe('grade de itens: erro e falha', () => {
  it('campo com erro (vermelho) bloqueia o salvar, conta na barra e recebe o foco ao clicar em Salvar itens', async () => {
    const user = userEvent.setup()
    await renderLoaded('/controle/proc-a?aba=itens')
    await user.type(box('Preço US$ de Item A'), 'abc')
    expect(box('Preço US$ de Item A')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText('Informe um número maior ou igual a zero.')).toBeInTheDocument()
    expect(screen.getByText('Alterações não salvas · 1 campo com erro')).toBeInTheDocument()
    await user.click(box('Preço US$ de Item B'))
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    expect(mockUpdateEdits).not.toHaveBeenCalled()
    expect(box('Preço US$ de Item A')).toHaveFocus()
  })

  it('falha de gravação mostra a mensagem e mantém a grade', async () => {
    const user = userEvent.setup()
    mockUpdateEdits.mockRejectedValue(new Error('rede caiu'))
    await renderLoaded('/controle/proc-a?aba=itens')
    await user.clear(box('Preço US$ de Item B'))
    await user.type(box('Preço US$ de Item B'), '4')
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    expect(await screen.findByText(/Não foi possível salvar os itens/)).toBeInTheDocument()
    expect(box('Preço US$ de Item B')).toHaveValue('4,00')
  })
})

describe('conflito, descarte e saída', () => {
  it('conflito de revisão na grade: mensagem, valores continuam e "Recarregar e descartar" recarrega o controle', async () => {
    const user = userEvent.setup()
    mockUpdateEdits.mockRejectedValue(Object.assign(new Error('x'), { code: 'control/revision-conflict' }))
    await renderLoaded('/controle/proc-a?aba=itens')
    await user.clear(box('Preço US$ de Item A'))
    await user.type(box('Preço US$ de Item A'), '9')
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    expect(await screen.findByText(/O controle mudou em outra sessão\. Suas alterações continuam na tela/)).toBeInTheDocument()
    expect(box('Preço US$ de Item A')).toHaveValue('9,00')
    expect(screen.getByRole('button', { name: 'Salvar itens' })).toBeDisabled()

    mockGetControl.mockClear()
    mockGetControl.mockResolvedValue(linked({ revision: 5 }))
    await user.click(screen.getByRole('button', { name: 'Recarregar e descartar' }))
    await waitFor(() => expect(mockGetControl).toHaveBeenCalledWith('proc-a'))
    await waitFor(() => expect(box('Preço US$ de Item A')).toHaveValue('2,00'))
    expect(screen.queryByText(/O controle mudou em outra sessão/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Salvar itens' })).toBeDisabled()
  })

  it('conflito de revisão na edição de valores: valores continuam e "Recarregar e descartar" recarrega o controle', async () => {
    const user = userEvent.setup()
    mockUpdateEdits.mockRejectedValue(Object.assign(new Error('x'), { code: 'control/revision-conflict' }))
    await renderLoaded('/controle/proc-a?aba=custos')
    await user.click(screen.getByRole('button', { name: /Editar valores/ }))
    await user.clear(box('Frete US$ por contêiner'))
    await user.type(box('Frete US$ por contêiner'), '900')
    await user.click(screen.getByRole('button', { name: 'Salvar alterações' }))
    expect(await screen.findByText(/O controle mudou em outra sessão\. Suas alterações continuam na tela/)).toBeInTheDocument()
    expect(box('Frete US$ por contêiner')).toHaveValue('900,00')
    expect(screen.getByRole('button', { name: 'Salvar alterações' })).toBeDisabled()

    mockGetControl.mockClear()
    mockGetControl.mockResolvedValue(linked({ revision: 5 }))
    await user.click(screen.getByRole('button', { name: 'Recarregar e descartar' }))
    await waitFor(() => expect(mockGetControl).toHaveBeenCalledWith('proc-a'))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Salvar alterações' })).toBeNull())
  })

  it('"Descartar alterações" da edição de valores pede confirmação com o texto novo; confirmar restaura os valores', async () => {
    const user = userEvent.setup()
    await renderLoaded('/controle/proc-a?aba=custos')
    await user.click(screen.getByRole('button', { name: /Editar valores/ }))
    await user.clear(box('Frete US$ por contêiner'))
    await user.type(box('Frete US$ por contêiner'), '700')
    await user.click(screen.getByRole('button', { name: 'Descartar alterações' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('Descartar alterações?')).toBeInTheDocument()
    expect(within(dialog).getByText('As alterações de valores deste controle serão perdidas.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Continuar editando' }))
    expect(box('Frete US$ por contêiner')).toHaveValue('700,00')
    await user.click(screen.getByRole('button', { name: 'Descartar alterações' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Descartar' }))
    expect(screen.queryByRole('button', { name: 'Salvar alterações' })).toBeNull()
    expect(mockUpdateEdits).not.toHaveBeenCalled()
  })

  it('"Sair da edição" sem mudança fecha direto', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: /Editar valores/ }))
    await user.click(screen.getByRole('button', { name: 'Sair da edição' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByRole('button', { name: /Editar valores/ })).toBeInTheDocument()
  })

  it('guarda de saída: com edição suja, clicar num link interno abre o diálogo e "Continuar editando" mantém a página', async () => {
    const user = userEvent.setup()
    await renderLoaded('/controle/proc-a?aba=custos')
    await user.click(screen.getByRole('button', { name: /Editar valores/ }))
    await user.clear(box('Frete US$ por contêiner'))
    await user.type(box('Frete US$ por contêiner'), '800')
    await user.click(screen.getByRole('link', { name: 'Ir para a lista' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('Descartar alterações?')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Continuar editando' }))
    expect(screen.queryByText('Lista aberta')).toBeNull()
    expect(box('Frete US$ por contêiner')).toHaveValue('800,00')
  })

  it('sem alteração, o link interno navega sem diálogo', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: /Editar valores/ }))
    await user.click(screen.getByRole('link', { name: 'Ir para a lista' }))
    expect(await screen.findByText('Lista aberta')).toBeInTheDocument()
  })
})

describe('exclusão mútua com PTAX e Draft', () => {
  it('na edição: "Atualizar PTAX" desabilitado, aba Draft com a nota e sem "Salvar packing list"', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: /Editar valores/ }))
    expect(screen.getByRole('button', { name: 'Atualizar PTAX' })).toBeDisabled()
    await user.click(screen.getByRole('tab', { name: 'Draft' }))
    expect(screen.getByText('Salve ou descarte a edição de valores antes de mexer no packing list.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Salvar packing list' })).toBeNull()
  })

  it('packing list sujo desabilita "Editar valores" e o estado do Draft sobrevive à troca de aba', async () => {
    const user = userEvent.setup()
    await renderLoaded('/controle/proc-a?aba=draft')
    await user.clear(box('Peso líquido da linha 1'))
    await user.type(box('Peso líquido da linha 1'), '1.500')
    await user.click(screen.getByRole('tab', { name: 'Resumo' }))
    // o texto digitado continua lá (a aba só fica oculta)
    await user.click(screen.getByRole('tab', { name: 'Custos operacionais' }))
    const edit = screen.getByRole('button', { name: /Editar valores/ })
    expect(edit).toBeDisabled()
    expect(edit).toHaveAttribute('title', 'Salve o packing list antes')
    await user.click(screen.getByRole('tab', { name: 'Draft' }))
    expect(box('Peso líquido da linha 1')).toHaveValue('1.500')
  })

  it('packing list sujo ativa a guarda de saída da página', async () => {
    const user = userEvent.setup()
    await renderLoaded('/controle/proc-a?aba=draft')
    await user.clear(box('Peso líquido da linha 1'))
    await user.type(box('Peso líquido da linha 1'), '1.500')
    await user.click(screen.getByRole('link', { name: 'Ir para a lista' }))
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument()
    expect(screen.queryByText('Lista aberta')).toBeNull()
  })
})

describe('avisos de custo incompleto', () => {
  it('controle só com IOF, sem preço e sem frete mostra o título e os 4 itens; preencher faz sumir ao vivo', async () => {
    const user = userEvent.setup()
    const bare = linked({
      items: linked().items.map(({ priceUsd, ncm, iiPct, ipiPct, ...rest }) => rest),
      draft: { containers: 1, etd: '2030-03-11', eta: '2030-04-20' },
      operationalCosts: [{ key: 'iof', label: 'IOF (3,5%)', currency: 'USD', basis: 'shipment', value: null }],
    })
    mockGetControl.mockResolvedValue(bare)
    await renderLoaded('/controle/proc-a?aba=itens')
    const alert = () => screen.getAllByRole('alert')[0]
    expect(alert()).toHaveTextContent('Controle com custo incompleto: o Net/kg ainda não é o final.')
    expect(alert()).toHaveTextContent('Preço ainda não informado em 2 de 2 itens.')
    expect(alert()).toHaveTextContent('NCM, II ou IPI vazios em 2 itens.')
    expect(alert()).toHaveTextContent('Frete internacional ainda não informado.')
    expect(alert()).toHaveTextContent('Nenhuma linha de custo do agente com valor.')

    // a grade de itens atualiza o aviso ao vivo, sem sessão de edição
    await user.type(box('Preço US$ de Item A'), '2')
    expect(alert()).toHaveTextContent('Preço ainda não informado em 1 de 2 itens.')
    await user.type(box('Preço US$ de Item B'), '3')
    expect(alert()).not.toHaveTextContent('Preço ainda não informado')
    // o frete vem da edição de valores (com a grade suja ela fica desligada: descarta a grade antes)
    await user.click(screen.getByRole('button', { name: 'Descartar alterações' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Descartar' }))
    await user.click(screen.getByRole('tab', { name: 'Custos operacionais' }))
    await user.click(screen.getByRole('button', { name: /Editar valores/ }))
    await user.type(box('Frete US$ por contêiner'), '0')
    expect(alert()).not.toHaveTextContent('Frete internacional ainda não informado')
  })

  it('controle completo não mostra o título de custo incompleto', async () => {
    await renderLoaded()
    expect(screen.queryByText(/custo incompleto/)).toBeNull()
  })
})

describe('última alteração', () => {
  it('formata nome, data e hora locais; histórico diz "Importado da planilha"', async () => {
    mockGetControl.mockResolvedValue(linked({ updatedByName: 'Fulano', updatedAt: new Date(2026, 0, 5, 9, 7) }))
    const first = await renderLoaded()
    expect(screen.getByText('Última alteração: Fulano, 05/01/2026 às 09:07')).toBeInTheDocument()
    first.unmount()
    mockGetControl.mockResolvedValue(makeControl('hist-x', { processId: null, status: 'historico' }))
    await renderLoaded('/controle/hist-x')
    expect(screen.getByText('Importado da planilha')).toBeInTheDocument()
  })
})

describe('C4.3: Preencher com o DBCorp', () => {
  const bare = (overrides = {}) => linked({ items: linked().items.map(({ priceUsd, ncm, iiPct, ipiPct, ...rest }) => rest), ...overrides })
  const fupDoc = () => ({
    id: 'ped-1001',
    pedido: '1001',
    importedAt: new Date(2026, 10, 3, 9, 0),
    lines: [{ po: 'PO-A', sqCode: 'SQ-A', name: 'Item A', itemId: 'I-1', poDate: '', ncm: '29161290', ipiPct: 5, iiPct: 10, currency: 'USD', priceFob: 2.5, priceCfr: null, ptaxDi: 5.1, rowNumber: 2 }],
  })

  it('o botão está na grade da aba Itens e custos (sem "Editar valores") e some nas outras abas e com a edição de valores aberta', async () => {
    const user = userEvent.setup()
    await renderLoaded('/controle/proc-a?aba=itens')
    expect(screen.getByRole('button', { name: /Preencher com o DBCorp/ })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Custos operacionais' }))
    expect(screen.queryByRole('button', { name: /Preencher com o DBCorp/ })).toBeNull()
    await user.click(screen.getByRole('button', { name: /Editar valores/ }))
    await user.click(screen.getByRole('tab', { name: 'Itens e custos' }))
    expect(screen.queryByRole('button', { name: /Preencher com o DBCorp/ })).toBeNull()
  })

  it('histórico não tem o botão (nem a edição)', async () => {
    mockGetControl.mockResolvedValue(makeControl('hist-x', { processId: null, status: 'historico' }))
    await renderLoaded('/controle/hist-x?aba=itens')
    expect(screen.queryByRole('button', { name: /Preencher com o DBCorp/ })).toBeNull()
  })

  it('abre o painel, aplica só na grade (nada gravado) e o "Salvar itens" grava priceSource "fup"', async () => {
    const user = userEvent.setup()
    mockGetControl.mockResolvedValue(bare())
    mockGetFup.mockResolvedValue([fupDoc()])
    await renderLoaded('/controle/proc-a?aba=itens')
    await user.click(screen.getByRole('button', { name: /Preencher com o DBCorp/ }))
    expect(await screen.findByRole('region', { name: 'Preencher com o DBCorp' })).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /Aplicar na edição/ }))

    expect(screen.queryByRole('region', { name: 'Preencher com o DBCorp' })).toBeNull()
    expect(box('Preço US$ de Item A')).toHaveValue('2,50')
    expect(box('NCM de Item A')).toHaveValue('29161290')
    expect(screen.getByText('1 item preenchido com o DBCorp. Salve os itens para gravar.')).toBeInTheDocument()
    expect(mockUpdateEdits).not.toHaveBeenCalled()
    expect(screen.getByText('Prévia: alterações não salvas')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    await waitFor(() => expect(mockUpdateEdits).toHaveBeenCalledTimes(1))
    const patch = mockUpdateEdits.mock.calls[0][1]
    expect(patch.items[0]).toMatchObject({ id: 'a', priceUsd: 2.5, priceSource: 'fup', ncm: '29161290', iiPct: 10, ipiPct: 5 })
    expect(patch.items[1]).not.toHaveProperty('priceSource')
    expect(await screen.findByText('Itens salvos.')).toBeInTheDocument()
    expect(screen.queryByText(/preenchido com o DBCorp/)).toBeNull()
  })

  it('sem FUP gravado o painel mostra a mensagem com o link; trocar de aba fecha o painel', async () => {
    const user = userEvent.setup()
    await renderLoaded('/controle/proc-a?aba=itens')
    await user.click(screen.getByRole('button', { name: /Preencher com o DBCorp/ }))
    expect(await screen.findByText(/Nenhum FUP gravado\. Importe o FUP em/)).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Resumo' }))
    await user.click(screen.getByRole('tab', { name: 'Itens e custos' }))
    expect(screen.queryByRole('region', { name: 'Preencher com o DBCorp' })).toBeNull()
  })
})

describe('aba Prazos e lavagem: só leitura (C5.4b)', () => {
  it('abre com os prazos pela data do controle (sem processo lido), sem botões de edição, e a edição de valores não muda nada nela', async () => {
    const user = userEvent.setup()
    await renderLoaded('/controle/proc-a?aba=prazos')
    expect(await screen.findByText(/calculados pelo ETD 11\/03\/2030 · do controle/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Alterar|Não se aplica/ })).toBeNull()
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: /Editar valores/ }))
    expect(screen.getByText(/calculados pelo ETD 11\/03\/2030/i)).toBeInTheDocument()
    expect(screen.queryByText(/ficam só para leitura/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Alterar|Não se aplica/ })).toBeNull()
  })

  it('controle histórico: a aba abre só leitura (sem botões de edição)', async () => {
    mockGetControl.mockResolvedValue(makeControl('hist-x', { processId: null, status: 'historico' }))
    await renderLoaded('/controle/hist-x?aba=prazos')
    expect(await screen.findByText(/calculados pelo ETD 11\/03\/2030 · da planilha/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Alterar|Não se aplica/ })).toBeNull()
  })
})

describe('revisão da G3', () => {
  it('histórico com processId preenchido: o status sozinho bloqueia a edição (sem inputs, sem "Salvar itens", sem "Editar valores")', async () => {
    mockGetControl.mockResolvedValue(makeControl('proc-a', { status: 'historico', processId: 'proc-a' }))
    await renderLoaded('/controle/proc-a?aba=itens')
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Salvar itens' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Editar valores/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Preencher com o DBCorp/ })).toBeNull()
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Custos operacionais' }))
    expect(screen.queryByRole('button', { name: /Editar valores/ })).toBeNull()
  })

  it('o aviso "N itens preenchidos com o DBCorp" some ao descartar a grade', async () => {
    const user = userEvent.setup()
    mockGetControl.mockResolvedValue(linked({ items: linked().items.map(({ priceUsd, ncm, iiPct, ipiPct, ...rest }) => rest) }))
    mockGetFup.mockResolvedValue([
      {
        id: 'ped-1001',
        pedido: '1001',
        importedAt: new Date(2026, 10, 3, 9, 0),
        lines: [{ po: 'PO-A', sqCode: 'SQ-A', name: 'Item A', itemId: 'I-1', poDate: '', ncm: '29161290', ipiPct: 5, iiPct: 10, currency: 'USD', priceFob: 2.5, priceCfr: null, ptaxDi: 5.1, rowNumber: 2 }],
      },
    ])
    await renderLoaded('/controle/proc-a?aba=itens')
    await user.click(screen.getByRole('button', { name: /Preencher com o DBCorp/ }))
    await user.click(await screen.findByRole('button', { name: /Aplicar na edição/ }))
    expect(screen.getByText('1 item preenchido com o DBCorp. Salve os itens para gravar.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Descartar alterações' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Descartar' }))
    await waitFor(() => expect(screen.queryByText(/preenchido com o DBCorp/)).toBeNull())
    expect(box('Preço US$ de Item A')).toHaveValue('')
  })

  it('erro e conflito ao salvar aparecem ACIMA da tabela (role="alert") e recebem o foco', async () => {
    const user = userEvent.setup()
    mockUpdateEdits.mockRejectedValue(Object.assign(new Error('x'), { code: 'control/revision-conflict' }))
    await renderLoaded('/controle/proc-a?aba=itens')
    await user.clear(box('Preço US$ de Item A'))
    await user.type(box('Preço US$ de Item A'), '9')
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    const banner = (await screen.findByText(/O controle mudou em outra sessão/)).closest('[role="alert"]')
    expect(banner).not.toBeNull()
    const table = screen.getByRole('table')
    expect(banner.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await waitFor(() => expect(banner).toHaveFocus())
    expect(within(banner).getByRole('button', { name: 'Recarregar e descartar' })).toBeInTheDocument()
  })
})
