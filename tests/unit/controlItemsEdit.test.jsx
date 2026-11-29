// Aba "Itens e custos" (C3b): leitura idêntica à C2/C3 e edição inline com prévia ao vivo. Dados sintéticos (caso-base).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/controlsRepository', () => ({
  CONTROL_REVISION_CONFLICT_CODE: 'control/revision-conflict',
  getControl: vi.fn(),
  updateControlEdits: vi.fn(),
}))
vi.mock('../../src/services/controlTariffsRepository', () => ({ listControlTariffs: vi.fn().mockResolvedValue([]) }))

import ControlItemsTab from '../../src/features/controle/ControlItemsTab'
import useControlEditor from '../../src/features/controle/useControlEditor'
import { computeControl } from '../../src/features/controle/controlEngine'
import { makeControl } from './controlSynthetic'

const PROFILE = { uid: 'admin-1', name: 'Admin', role: 'admin' }

function Harness({ control }) {
  const editor = useControlEditor({ control, profile: PROFILE, onSaved: () => {} })
  return (
    <>
      {editor.editing ? null : (
        <button type="button" onClick={editor.start}>
          iniciar
        </button>
      )}
      <ControlItemsTab control={editor.control} result={editor.result} edit={editor.editing ? editor : null} />
    </>
  )
}

function ItemsRead({ control }) {
  return <ControlItemsTab control={control} result={computeControl(control, control.tariffs)} />
}

const linked = (overrides = {}) =>
  makeControl('proc-a', {
    items: makeControl('proc-a').items.map((item) => ({ ...item, source: 'chegadas', processItemId: `pi-${item.id}` })),
    ...overrides,
  })
const box = (name) => screen.getByRole('textbox', { name })
const row = (text) => screen.getByText(text).closest('tr')

beforeEach(() => vi.clearAllMocks())

describe('leitura', () => {
  it('sem sessão: sem inputs, mesmas colunas, valores formatados e selos de origem', () => {
    render(<ItemsRead control={linked()} />)
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'PO · pedido', 'SQ', 'Descrição', 'NCM', 'IPI', 'II', 'Qtd kg', 'Preço US$', 'T.FOB US$', 'T.CFR US$', 'II R$', 'IPI R$', 'Net/kg R$',
    ])
    expect(within(row('PO-A')).getByText('10,00%')).toBeInTheDocument()
    expect(screen.getByText('Chegadas', { selector: '.ctl-src' })).toBeInTheDocument()
    expect(screen.getByText('Digitado', { selector: '.ctl-src' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Adicionar item' })).toBeNull()
  })

  it('item com preço do FUP mostra o selo "DBCorp" (C4); sem priceSource "fup" ele não aparece', () => {
    const control = linked()
    const withFup = { ...control, items: control.items.map((item, index) => (index === 0 ? { ...item, priceSource: 'fup' } : item)) }
    const { unmount } = render(<ItemsRead control={withFup} />)
    expect(screen.getByText('DBCorp', { selector: '.ctl-src' })).toHaveClass('ctl-src--d')
    unmount()
    render(<ItemsRead control={control} />)
    expect(screen.queryByText('DBCorp', { selector: '.ctl-src' })).toBeNull()
  })

  it('controle da planilha não mostra o selo "Digitado"', () => {
    render(<ItemsRead control={makeControl('hist-x', { processId: null, status: 'historico' })} />)
    expect(screen.getByText('Planilha', { selector: '.ctl-src' })).toBeInTheDocument()
    expect(screen.queryByText('Digitado', { selector: '.ctl-src' })).toBeNull()
  })

  it('sem itens mostra a linha "Nenhum item neste controle."', () => {
    render(<ItemsRead control={linked({ items: [] })} />)
    expect(screen.getByText('Nenhum item neste controle.')).toBeInTheDocument()
  })
})

describe('edição', () => {
  it('digitar "2,5" no preço de A atualiza T.FOB e Net/kg na hora; o blur reformata; "abc" marca o erro', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    await user.click(screen.getByRole('button', { name: 'iniciar' }))
    const price = box('Preço US$ de Item A')
    expect(price).toHaveValue('2,00')
    await user.clear(price)
    await user.type(price, '2,5')
    // T.FOB_A = 2,5 x 1000 = 2500; Net/kg do item = 2,5 x 5 + 4,409875 + II/qtd (1500/1000) = 18,409875
    const rowA = row('PO-A')
    expect(within(rowA).getByText('2.500,00')).toBeInTheDocument()
    expect(within(rowA).getByText('18,41')).toBeInTheDocument()
    await user.tab()
    expect(price).toHaveValue('2,50')

    await user.clear(price)
    await user.type(price, 'abc')
    expect(price).toHaveAttribute('aria-invalid', 'true')
    const describedBy = price.getAttribute('aria-describedby')
    expect(document.getElementById(describedBy)).toHaveTextContent('Informe um número maior ou igual a zero.')
    await user.tab()
    expect(price).toHaveValue('abc')
  })

  it('NCM inválido e percentual fora de 0 a 100 mostram a mensagem', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    await user.click(screen.getByRole('button', { name: 'iniciar' }))
    await user.clear(box('NCM de Item A'))
    await user.type(box('NCM de Item A'), '2916129')
    expect(screen.getByText('NCM deve ter 8 dígitos.')).toBeInTheDocument()
    await user.type(box('NCM de Item A'), '0')
    expect(screen.queryByText('NCM deve ter 8 dígitos.')).toBeNull()
    await user.clear(box('II % de Item B'))
    await user.type(box('II % de Item B'), '120')
    expect(screen.getByText('Use um percentual de 0 a 100.')).toBeInTheDocument()
  })

  it('item de Chegadas: PO, descrição e quantidade sem input; item manual: todos os inputs; os dois têm o ×', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    await user.click(screen.getByRole('button', { name: 'iniciar' }))
    expect(screen.queryByRole('textbox', { name: 'Quantidade kg de Item A' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: /^PO de Item A/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Remover item Item A' })).toBeInTheDocument()
    expect(screen.getAllByTitle('Vem de Chegadas: altere no processo e use Atualizar').length).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: 'Adicionar item' }))
    expect(screen.getByText('Informe a descrição do item.')).toBeInTheDocument()
    await user.type(box('Descrição do item 3'), 'PROD M')
    await user.type(box('PO de PROD M'), 'PO-M')
    await user.type(box('SQ de PROD M'), 'SQ-M')
    await user.type(box('Quantidade kg de PROD M'), '500')
    await user.type(box('Preço US$ de PROD M'), '4')
    // o item manual entra na soma de kg: 1000 + 1000 + 500
    expect(screen.getByText('2.500', { selector: 'tfoot td' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Remover item PROD M' }))
    // item digitado com dados pede confirmação antes de sair
    expect(screen.getByRole('alertdialog')).toHaveTextContent('"PROD M" será removido deste controle')
    await user.click(screen.getByRole('button', { name: 'Remover' }))
    expect(screen.queryByRole('textbox', { name: 'Quantidade kg de PROD M' })).toBeNull()
    expect(screen.getByText('2.000', { selector: 'tfoot td' })).toBeInTheDocument()
  })

  it('item de Chegadas também sai: confirmação avisa que pode voltar no Atualizar; Cancelar mantém; Remover tira da soma', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    await user.click(screen.getByRole('button', { name: 'iniciar' }))
    expect(screen.getByText('2.000', { selector: 'tfoot td' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Remover item Item A' }))
    expect(screen.getByRole('alertdialog')).toHaveTextContent('vem de Chegadas')
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Atualizar')
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(screen.getByText('2.000', { selector: 'tfoot td' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Remover item Item A' }))
    await user.click(screen.getByRole('button', { name: 'Remover' }))
    expect(screen.queryByRole('button', { name: 'Remover item Item A' })).toBeNull()
    expect(screen.getByText('1.000', { selector: 'tfoot td' })).toBeInTheDocument()
  })

  it('item digitado ainda em branco sai direto, sem confirmação', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    await user.click(screen.getByRole('button', { name: 'iniciar' }))
    await user.click(screen.getByRole('button', { name: 'Adicionar item' }))
    await user.click(screen.getByRole('button', { name: 'Remover item item sem nome' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByText('2.000', { selector: 'tfoot td' })).toBeInTheDocument()
  })

  it('"Sem valor comercial" alterna e apaga T.FOB, T.CFR, II e IPI do item', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    await user.click(screen.getByRole('button', { name: 'iniciar' }))
    const toggle = screen.getByRole('button', { name: 'Sem valor comercial: Item B' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(within(row('PO-B')).getAllByTitle('Sem valor comercial na planilha').length).toBeGreaterThanOrEqual(4)
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
  })

  it('Enter e as setas movem entre as linhas da mesma coluna', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    await user.click(screen.getByRole('button', { name: 'iniciar' }))
    box('Preço US$ de Item A').focus()
    await user.keyboard('{Enter}')
    expect(box('Preço US$ de Item B')).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(box('Preço US$ de Item A')).toHaveFocus()
  })
})
