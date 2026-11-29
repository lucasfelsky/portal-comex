// Aba Draft (C3): grade de packing list editavel (colar do Excel) e conferencia com o draft do BL. Dados sinteticos.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const mockUpdateControl = vi.fn()
const mockGetControl = vi.fn()
const mockUpdateDeadlines = vi.fn()

vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/controlsRepository', () => ({
  CONTROL_REVISION_CONFLICT_CODE: 'control/revision-conflict',
  updateControl: (...args) => mockUpdateControl(...args),
  getControl: (...args) => mockGetControl(...args),
  updateControlDeadlines: (...args) => mockUpdateDeadlines(...args),
}))

import ControlDraftTab from '../../src/features/controle/ControlDraftTab'
import { makeControl } from './controlSynthetic'

const PROFILE = { uid: 'admin-1', name: 'Admin', role: 'admin' }

function renderTab(overrides = {}, props = {}) {
  const control = makeControl('proc-a', overrides)
  const onSaved = vi.fn()
  const utils = render(<ControlDraftTab control={control} profile={PROFILE} onSaved={onSaved} {...props} />)
  return { ...utils, control, onSaved }
}

const cell = (name) => screen.getByRole('textbox', { name })
const paste = (element, text) => fireEvent.paste(element, { clipboardData: { getData: () => text } })

const HEADER = 'PO\tPeso L (kg)\tPeso B (kg)\tPKGS\tPLT\tCBM'
const BLOCK = `${HEADER}\r\nPO-1\t1.000\t1.050\t10\t2\t0,5\r\nPO-2\t2.000\t2.100\t20\t4\t1,5\r\nPO-3\t3.000\t3.150\t30\t6\t2,5\r\n`

beforeEach(() => {
  vi.clearAllMocks()
  mockUpdateControl.mockResolvedValue({ revision: 4 })
  mockGetControl.mockResolvedValue(makeControl('proc-a', { revision: 4 }))
  mockUpdateDeadlines.mockResolvedValue({ revision: 5 })
})

describe('estrutura e acessibilidade', () => {
  it('cabecalhos, legenda oculta e nomes acessiveis das celulas e dos botoes', () => {
    renderTab()
    expect(screen.getByRole('heading', { name: /Packing list por PO/ })).toBeInTheDocument()
    expect(screen.getByText('digitado ou colado do Excel')).toBeInTheDocument()
    for (const header of ['PO', 'Peso L (kg)', 'Peso B (kg)', 'PKGS', 'PLT', 'CBM']) {
      expect(screen.getByRole('columnheader', { name: header })).toBeInTheDocument()
    }
    expect(screen.getByText('Packing list por PO', { selector: 'caption' })).toBeInTheDocument()
    expect(cell('PO da linha 1')).toHaveValue('PO-A')
    expect(cell('Peso líquido da linha 1')).toHaveValue('2.000')
    expect(cell('Peso bruto da linha 1')).toHaveValue('2.100,0')
    expect(cell('CBM da linha 1')).toHaveValue('30,000')
    expect(screen.getByRole('button', { name: 'Remover linha 1' })).toBeInTheDocument()
    expect(cell('Peso líquido da linha 1')).toHaveAttribute('inputmode', 'decimal')
    expect(screen.getByText(/Clique numa célula e cole \(Ctrl\+V\)/)).toBeInTheDocument()
  })

  it('rodape com os totais nas casas do mock-up', () => {
    renderTab()
    const footer = screen.getAllByRole('row').find((row) => row.textContent.startsWith('Total'))
    expect(footer).toHaveTextContent('Total · 1 PO')
    expect(footer).toHaveTextContent('2.000')
    expect(footer).toHaveTextContent('2.100,0')
    expect(footer).toHaveTextContent('30,00')
  })

  it('sem linhas: 1 linha vazia e o texto do pastebar', () => {
    renderTab({ packingList: [] })
    expect(screen.getAllByRole('row')).toHaveLength(3) // cabecalho + 1 linha + rodape
    expect(cell('PO da linha 1')).toHaveValue('')
    expect(screen.getByText(/Clique numa célula e cole/)).toBeInTheDocument()
  })
})

describe('colar do Excel', () => {
  it('bloco com cabecalho: mensagem literal, linhas criadas e totais', () => {
    renderTab()
    paste(cell('PO da linha 1'), BLOCK)
    expect(screen.getByText('Colou 3 linhas × 6 colunas a partir de "PO", linha 1. O cabeçalho do Excel foi ignorado.')).toBeInTheDocument()
    expect(cell('PO da linha 3')).toHaveValue('PO-3')
    expect(cell('Peso líquido da linha 2')).toHaveValue('2.000')
    const footer = screen.getAllByRole('row').find((row) => row.textContent.startsWith('Total'))
    expect(footer).toHaveTextContent('Total · 3 POs')
    expect(footer).toHaveTextContent('6.000')
    expect(footer).toHaveTextContent('6.300,0')
    expect(footer).toHaveTextContent('4,50')
  })

  it('1 celula grava so a celula, sem mensagem', () => {
    renderTab()
    paste(cell('Peso bruto da linha 1'), '2.500,5')
    expect(cell('Peso bruto da linha 1')).toHaveValue('2.500,5')
    expect(cell('PO da linha 1')).toHaveValue('PO-A')
    expect(screen.queryByText(/Colou/)).toBeNull()
  })

  it('celulas nao reconhecidas e colunas alem de CBM aparecem na mensagem', () => {
    renderTab()
    paste(cell('PO da linha 1'), 'PO-9\tabc\t10\t1\t1\t1\t9\t9')
    expect(screen.getByText(/1 célula não reconhecida ficou vazia\./)).toBeInTheDocument()
    expect(screen.getByText(/Colunas além de CBM foram ignoradas\./)).toBeInTheDocument()
  })

  it('Desfazer volta ao estado anterior e fica desabilitado com a pilha vazia', async () => {
    const user = userEvent.setup()
    renderTab()
    const undo = screen.getByRole('button', { name: 'Desfazer' })
    expect(undo).toBeDisabled()
    paste(cell('PO da linha 1'), BLOCK)
    expect(undo).toBeEnabled()
    await user.click(undo)
    expect(screen.getAllByRole('row')).toHaveLength(3)
    expect(cell('PO da linha 1')).toHaveValue('PO-A')
    expect(undo).toBeDisabled()
  })
})

describe('digitar, teclado e linhas', () => {
  it('digitacao atualiza os totais e o Net/kg com este packing list', async () => {
    const user = userEvent.setup()
    renderTab()
    // base: operacional 8.806 / 2.000 kg = 4,40
    expect(screen.getByText('Net/kg operacional com este packing list: R$ 4,40')).toBeInTheDocument()
    const net = cell('Peso líquido da linha 1')
    await user.clear(net)
    await user.type(net, '3000')
    const footer = screen.getAllByRole('row').find((row) => row.textContent.startsWith('Total'))
    expect(footer).toHaveTextContent('3.000')
    // 8.806 / 3.000 = 2,94
    expect(screen.getByText('Net/kg operacional com este packing list: R$ 2,94')).toBeInTheDocument()
  })

  it('ao sair da celula o numero e reformatado', async () => {
    const user = userEvent.setup()
    renderTab()
    const gross = cell('Peso bruto da linha 1')
    await user.clear(gross)
    await user.type(gross, '1234,5')
    expect(gross).toHaveValue('1234,5')
    await user.tab()
    expect(gross).toHaveValue('1.234,5')
  })

  it('Enter na ultima linha cria linha e move o foco; setas movem entre linhas', async () => {
    const user = userEvent.setup()
    renderTab()
    cell('PO da linha 1').focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(cell('PO da linha 2')).toHaveFocus())
    expect(screen.getAllByRole('row')).toHaveLength(4)
    await user.keyboard('{ArrowUp}')
    expect(cell('PO da linha 1')).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(cell('PO da linha 2')).toHaveFocus()
  })

  it('adicionar e remover linha (nunca fica sem linhas)', async () => {
    const user = userEvent.setup()
    renderTab()
    await user.click(screen.getByRole('button', { name: /Adicionar linha/ }))
    expect(cell('PO da linha 2')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Remover linha 2' }))
    expect(screen.queryByRole('textbox', { name: 'PO da linha 2' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Remover linha 1' }))
    expect(cell('PO da linha 1')).toHaveValue('')
  })
})

describe('conferencia com o draft do BL', () => {
  it('4 linhas com o total do controle; sem valor nao mostra mensagem', () => {
    renderTab()
    for (const label of ['Peso bruto (kg)', 'Peso líquido (kg)', 'Volumes (PKGS)', 'CBM']) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0)
    }
    expect(screen.getByText('Conferir com o draft do BL', { exact: false })).toBeInTheDocument()
    expect(screen.queryByText(/Draft confere/)).toBeNull()
    expect(screen.queryByText(/diverge/)).toBeNull()
  })

  it('OK, Divergente com sinal e as 2 mensagens literais', async () => {
    const user = userEvent.setup()
    renderTab()
    const gross = screen.getByRole('textbox', { name: 'Draft do BL: Peso bruto (kg)' })
    await user.type(gross, '2.100')
    expect(screen.getByText('OK')).toBeInTheDocument()
    expect(screen.getByText('Draft confere com o controle nos campos preenchidos.')).toBeInTheDocument()

    await user.clear(gross)
    await user.type(gross, '2.105')
    expect(screen.getByText('Divergente')).toBeInTheDocument()
    expect(screen.getByText('+5,0')).toBeInTheDocument()
    expect(screen.getByText('1 campo diverge do draft. Peça a correção ao agente antes de aprovar o BL.')).toBeInTheDocument()

    await user.type(screen.getByRole('textbox', { name: 'Draft do BL: Peso líquido (kg)' }), '1.990')
    expect(screen.getByText('2 campos divergem do draft. Peça a correção ao agente antes de aprovar o BL.')).toBeInTheDocument()
    expect(screen.getByText('-10')).toBeInTheDocument()
  })

  it('valores do BL gravados no controle voltam preenchidos', () => {
    renderTab({ draft: { ...makeControl('x').draft, blGrossKg: 2100, blNetKg: 2000, blPkgs: 10, blCbm: 30 } })
    expect(screen.getByRole('textbox', { name: 'Draft do BL: Peso bruto (kg)' })).toHaveValue('2.100')
    expect(screen.getByRole('textbox', { name: 'Draft do BL: CBM' })).toHaveValue('30')
  })
})

describe('salvar', () => {
  it('"Salvar packing list" grava packingList e draft numa escrita, sem as linhas vazias', async () => {
    const user = userEvent.setup()
    const { control, onSaved } = renderTab()
    expect(screen.getByRole('button', { name: 'Salvar packing list' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: /Adicionar linha/ })) // linha 2 fica vazia
    const gross = screen.getByRole('textbox', { name: 'Draft do BL: Peso bruto (kg)' })
    await user.type(gross, '2.100')
    expect(screen.getByText('Alterações não salvas')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Salvar packing list' }))
    await waitFor(() => expect(mockUpdateControl).toHaveBeenCalledTimes(1))
    const [id, patch, options, actor] = mockUpdateControl.mock.calls[0]
    expect(id).toBe('proc-a')
    expect(patch.packingList).toHaveLength(1)
    expect(patch.packingList[0]).toMatchObject({ po: 'PO-A', netKg: 2000 })
    expect(patch.draft).toMatchObject({ ...control.draft, blGrossKg: 2100 })
    expect('blNetKg' in patch.draft).toBe(false)
    expect(options).toEqual({ expectedRevision: 3 })
    expect(actor).toBe(PROFILE)
    expect(await screen.findByText('Salvo')).toBeInTheDocument()
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ revision: 4 }))
  })

  it('conflito de revisao mostra a mensagem pedida', async () => {
    const user = userEvent.setup()
    mockUpdateControl.mockRejectedValue(Object.assign(new Error('x'), { code: 'control/revision-conflict' }))
    renderTab()
    await user.type(cell('PO da linha 1'), '-X')
    await user.click(screen.getByRole('button', { name: 'Salvar packing list' }))
    expect(await screen.findByText('O controle mudou em outra sessão. Recarregue.')).toBeInTheDocument()
  })

  it('"Descartar alteracoes" volta ao salvo e limpa a pilha', async () => {
    const user = userEvent.setup()
    renderTab()
    paste(cell('PO da linha 1'), BLOCK)
    await user.click(screen.getByRole('button', { name: 'Descartar alterações' }))
    expect(cell('PO da linha 1')).toHaveValue('PO-A')
    expect(screen.getAllByRole('row')).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Desfazer' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Salvar packing list' })).toBeDisabled()
  })

  it('erro generico vira mensagem amigavel', async () => {
    const user = userEvent.setup()
    mockUpdateControl.mockRejectedValue(Object.assign(new Error('x'), { code: 'unavailable' }))
    renderTab()
    await user.type(cell('PO da linha 1'), '-X')
    await user.click(screen.getByRole('button', { name: 'Salvar packing list' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível salvar o packing list')
  })
})

describe('historico (somente leitura)', () => {
  it('celulas readonly, sem colar, sem botoes e conferencia desabilitada', () => {
    renderTab({ status: 'historico', processId: null }, { readOnly: true })
    expect(cell('PO da linha 1')).toHaveAttribute('readonly')
    paste(cell('PO da linha 1'), BLOCK)
    expect(screen.queryByText(/Colou/)).toBeNull()
    expect(cell('PO da linha 1')).toHaveValue('PO-A')
    for (const name of [/Desfazer/, /Adicionar linha/, /Salvar packing list/, /Descartar/, /Remover linha/]) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
    expect(screen.getByRole('textbox', { name: 'Draft do BL: CBM' })).toBeDisabled()
    expect(within(screen.getByRole('table')).getAllByRole('textbox').every((input) => input.hasAttribute('readonly'))).toBe(true)
  })
})

describe('C3b: locked, onDirtyChange e mensagem de colagem', () => {
  it('locked deixa a grade somente leitura, sem botões, com a nota de exclusão mútua', () => {
    renderTab({}, { locked: true })
    expect(screen.getByText('Salve ou descarte a edição de itens e custos antes de mexer no packing list.')).toBeInTheDocument()
    expect(cell('PO da linha 1')).toHaveAttribute('readonly')
    expect(screen.queryByRole('button', { name: 'Salvar packing list' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Desfazer' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Adicionar linha' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Remover linha 1' })).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Draft do BL: Peso bruto (kg)' })).toBeDisabled()
    // colar não altera nada
    paste(cell('Peso líquido da linha 1'), '9.999')
    expect(cell('Peso líquido da linha 1')).toHaveValue('2.000')
  })

  it('histórico (readOnly) não mostra a nota do locked', () => {
    renderTab({}, { readOnly: true, locked: true })
    expect(screen.queryByText(/Salve ou descarte a edição/)).toBeNull()
  })

  it('onDirtyChange(true) ao digitar, false ao descartar e ao salvar, e false ao desmontar sujo', async () => {
    const user = userEvent.setup()
    const onDirtyChange = vi.fn()
    const { unmount } = renderTab({}, { onDirtyChange })
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    await user.clear(cell('Peso líquido da linha 1'))
    await user.type(cell('Peso líquido da linha 1'), '1.500')
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    await user.click(screen.getByRole('button', { name: 'Descartar alterações' }))
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)

    await user.clear(cell('Peso líquido da linha 1'))
    await user.type(cell('Peso líquido da linha 1'), '1.700')
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    await user.click(screen.getByRole('button', { name: 'Salvar packing list' }))
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))

    await user.clear(cell('Peso líquido da linha 1'))
    await user.type(cell('Peso líquido da linha 1'), '1.800')
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    unmount()
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('a mensagem de colagem usa o estilo de aviso, não o verde de sucesso', () => {
    renderTab()
    paste(cell('PO da linha 1'), BLOCK)
    const message = screen.getByText(/Colou 3 linhas/)
    const box = message.closest('.ctl-alert')
    expect(box).not.toBeNull()
    expect(box).not.toHaveClass('ctl-alert--ok')
  })
})

// C7: "Draft do BL conferido" = os 4 valores do draft batem com o packing list ao salvar -> draft.blConfirmedAt.
describe('blConfirmedAt ao salvar (registro automático do BL)', () => {
  const TODAY = '2026-11-29'
  const DRAFT_OK = { blGrossKg: 2100, blNetKg: 2000, blPkgs: 0, blCbm: 30 }
  const drafted = (extra = {}) => ({ draft: { ...makeControl('x').draft, ...extra } })
  const typeBl = async (user) => {
    await user.type(screen.getByRole('textbox', { name: 'Draft do BL: Peso bruto (kg)' }), '2.100')
    await user.type(screen.getByRole('textbox', { name: 'Draft do BL: Peso líquido (kg)' }), '2.000')
    await user.type(screen.getByRole('textbox', { name: 'Draft do BL: Volumes (PKGS)' }), '0')
    await user.type(screen.getByRole('textbox', { name: 'Draft do BL: CBM' }), '30')
  }
  const save = (user) => user.click(screen.getByRole('button', { name: 'Salvar packing list' }))

  it('os 4 valores batendo: grava blConfirmedAt = hoje e registra o prazo do BL na hora (revisão lida, autor)', async () => {
    const user = userEvent.setup()
    mockGetControl.mockResolvedValue(makeControl('proc-a', { revision: 4, ...drafted({ ...DRAFT_OK, blConfirmedAt: TODAY }) }))
    renderTab({}, { todayKey: TODAY })
    await typeBl(user)
    await save(user)
    await waitFor(() => expect(mockUpdateControl).toHaveBeenCalledTimes(1))
    expect(mockUpdateControl.mock.calls[0][1].draft).toMatchObject({ ...DRAFT_OK, blConfirmedAt: TODAY })
    await waitFor(() => expect(mockUpdateDeadlines).toHaveBeenCalledTimes(1))
    const [id, deadlines, options, actor] = mockUpdateDeadlines.mock.calls[0]
    expect(id).toBe('proc-a')
    expect(deadlines).toEqual({ blApproval: { doneAt: TODAY, auto: { event: 'draftConfirmed', eventDate: TODAY } } })
    expect(options).toEqual({ expectedRevision: 4, history: { auto: true, event: 'draftConfirmed' } })
    expect(actor).toBe(PROFILE)
  })

  it('já confirmado antes: salvar de novo mantém a data ORIGINAL', async () => {
    const user = userEvent.setup()
    const original = '2026-11-10'
    mockGetControl.mockResolvedValue(makeControl('proc-a', { revision: 4, ...drafted({ ...DRAFT_OK, blConfirmedAt: original }) }))
    renderTab(drafted({ ...DRAFT_OK, blConfirmedAt: original }), { todayKey: TODAY })
    await user.type(cell('PO da linha 1'), '-X')
    await save(user)
    await waitFor(() => expect(mockUpdateControl).toHaveBeenCalledTimes(1))
    expect(mockUpdateControl.mock.calls[0][1].draft.blConfirmedAt).toBe(original)
  })

  it('deixou de bater: a data sai do draft e nada é registrado', async () => {
    const user = userEvent.setup()
    renderTab(drafted({ ...DRAFT_OK, blConfirmedAt: '2026-11-10' }), { todayKey: TODAY })
    const gross = screen.getByRole('textbox', { name: 'Draft do BL: Peso bruto (kg)' })
    await user.clear(gross)
    await user.type(gross, '2.500')
    await save(user)
    await waitFor(() => expect(mockUpdateControl).toHaveBeenCalledTimes(1))
    const { draft } = mockUpdateControl.mock.calls[0][1]
    expect('blConfirmedAt' in draft).toBe(false)
    expect(draft.blGrossKg).toBe(2500)
    expect(mockUpdateDeadlines).not.toHaveBeenCalled()
  })

  it('draft incompleto (só 1 valor) não confirma', async () => {
    const user = userEvent.setup()
    renderTab({}, { todayKey: TODAY })
    await user.type(screen.getByRole('textbox', { name: 'Draft do BL: Peso bruto (kg)' }), '2.100')
    await save(user)
    await waitFor(() => expect(mockUpdateControl).toHaveBeenCalledTimes(1))
    expect('blConfirmedAt' in mockUpdateControl.mock.calls[0][1].draft).toBe(false)
  })

  it('packing list vazio com o draft em zero não confirma nada', async () => {
    const user = userEvent.setup()
    renderTab({ packingList: [] }, { todayKey: TODAY })
    for (const name of ['Peso bruto (kg)', 'Peso líquido (kg)', 'Volumes (PKGS)', 'CBM']) await user.type(screen.getByRole('textbox', { name: `Draft do BL: ${name}` }), '0')
    await save(user)
    await waitFor(() => expect(mockUpdateControl).toHaveBeenCalledTimes(1))
    expect('blConfirmedAt' in mockUpdateControl.mock.calls[0][1].draft).toBe(false)
  })

  it('falha ao registrar o prazo não desfaz o salvamento do packing list', async () => {
    const user = userEvent.setup()
    mockGetControl.mockResolvedValue(makeControl('proc-a', { revision: 4, ...drafted({ ...DRAFT_OK, blConfirmedAt: TODAY }) }))
    mockUpdateDeadlines.mockRejectedValue(new Error('rede'))
    const { onSaved } = renderTab({}, { todayKey: TODAY })
    await typeBl(user)
    await save(user)
    expect(await screen.findByText('Salvo')).toBeInTheDocument()
    expect(onSaved).toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
