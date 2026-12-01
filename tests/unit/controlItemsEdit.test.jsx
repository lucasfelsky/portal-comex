// Aba "Itens e custos" como grade de planilha (G3): leitura idêntica à C2/C3 e grade sempre editável, com teclado do Excel,
// célula inválida em vermelho, marca de campo digitado e aviso do vínculo. Dados sintéticos (caso-base).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useMemo, useState } from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/controlsRepository', () => ({
  CONTROL_REVISION_CONFLICT_CODE: 'control/revision-conflict',
  getControl: vi.fn(),
  updateControlEdits: vi.fn(),
}))
// O limite real é 500 itens: renderizar 500 linhas editáveis no jsdom leva mais de 1 minuto. Aqui ele vale 3.
vi.mock('../../src/features/controle/controlModel', async (importOriginal) => ({ ...(await importOriginal()), CONTROL_MAX_ITEMS: 3 }))

import ControlItemsTab from '../../src/features/controle/ControlItemsTab'
import useControlItemsGrid from '../../src/features/controle/useControlItemsGrid'
import { computeControl } from '../../src/features/controle/controlEngine'
import { ITEM_LINK_WARNING } from '../../src/features/controle/controlItemsGrid'
import { getControl, updateControlEdits } from '../../src/services/controlsRepository'
import { makeControl } from './controlSynthetic'

const PROFILE = { uid: 'admin-1', name: 'Admin', role: 'admin' }

// Faz o papel da página: a grade vive no nível de cima e a prévia (controle + motor) vem dos itens dela.
function Harness({ control, readOnly = false, locked = false }) {
  const grid = useControlItemsGrid({ control, profile: PROFILE, onSaved: () => {} })
  const shown = useMemo(() => (grid.touched ? { ...control, items: grid.items } : control), [control, grid.touched, grid.items])
  const result = useMemo(() => computeControl(shown, shown.tariffs), [shown])
  return (
    <ControlItemsTab control={shown} result={result} grid={grid} readOnly={readOnly} locked={locked} />
  )
}

// Como a página: o `onSaved` troca o controle (revisão nova e itens gravados), sem a ressincronização que o Harness fixo provoca.
function LiveHarness({ initial }) {
  const [control, setControl] = useState(initial)
  const grid = useControlItemsGrid({ control, profile: PROFILE, onSaved: setControl })
  const shown = useMemo(() => (grid.touched ? { ...control, items: grid.items } : control), [control, grid.touched, grid.items])
  const result = useMemo(() => computeControl(shown, shown.tariffs), [shown])
  return <ControlItemsTab control={shown} result={result} grid={grid} />
}

function ItemsRead({ control }) {
  return <ControlItemsTab control={control} result={computeControl(control, control.tariffs)} />
}

const linked = (overrides = {}) =>
  makeControl('proc-a', {
    items: makeControl('proc-a').items.map((item) => ({ ...item, source: 'chegadas', processItemId: `pi-${item.id}` })),
    ...overrides,
  })
const prevision = () =>
  makeControl('prev-con-cn-901-26', {
    processId: null,
    status: 'previsao',
    processRef: 'CON CN 901-26',
    items: [
      { id: 'd-1', order: 0, orderNumber: '9101', po: 'ALFA SEA 901-26', sqCode: 'SQ-0001', description: 'RESINA OMEGA', qtyKg: 1000, supplier: 'ALFA CHEM', source: 'dbcorp' },
    ],
  })
const box = (name) => screen.getByRole('textbox', { name })
const readRow = (text) => screen.getByText(text).closest('tr')
// Linha da grade pelo nome do item (nas células editáveis o texto está no `value`, não em nó de texto).
const gridRow = (name) => box(`PO de ${name}`).closest('tr')

beforeEach(() => vi.clearAllMocks())

describe('leitura', () => {
  it('sem grade: sem inputs, mesmas colunas, valores formatados e selos de origem', () => {
    render(<ItemsRead control={linked()} />)
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'PO · pedido', 'SQ', 'Descrição', 'NCM', 'IPI', 'II', 'Qtd kg', 'Preço US$', 'T.FOB US$', 'T.CFR US$', 'II R$', 'IPI R$', 'Net/kg R$',
    ])
    expect(within(readRow('PO-A')).getByText('10,00%')).toBeInTheDocument()
    expect(screen.getByText('Chegadas', { selector: '.ctl-src' })).toBeInTheDocument()
    expect(screen.getByText('Digitado', { selector: '.ctl-src' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Adicionar item' })).toBeNull()
  })

  it('histórico e somente leitura (readOnly): sem input, sem botões de edição e sem barra de gravação', () => {
    render(<Harness control={linked()} readOnly />)
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Adicionar item' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Salvar itens' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Preencher com o DBCorp/ })).toBeNull()
    expect(screen.queryByText('Salve ou descarte a edição de valores antes de mexer nos itens.')).toBeNull()
  })

  it('com a edição de valores aberta (locked): leitura com a nota', () => {
    render(<Harness control={linked()} locked />)
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(screen.getByText('Salve ou descarte a edição de valores antes de mexer nos itens.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Salvar itens' })).toBeNull()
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

describe('grade', () => {
  it('abre sempre editável: caption, 8 colunas digitáveis por item de Chegadas e barra de gravação desligada', () => {
    render(<Harness control={linked()} />)
    expect(screen.getByRole('table').querySelector('caption')).toHaveTextContent('Itens do controle')
    expect(screen.getAllByRole('textbox')).toHaveLength(16)
    for (const label of ['PO de Item A', 'SQ de Item A', 'Descrição do item 1', 'NCM de Item A', 'IPI % de Item A', 'II % de Item A', 'Quantidade kg de Item A', 'Preço US$ de Item A']) {
      expect(box(label)).toBeInTheDocument()
    }
    expect(box('PO de Item A')).toHaveValue('PO-A')
    expect(box('Quantidade kg de Item A')).toHaveValue('1.000')
    expect(box('Preço US$ de Item A')).toHaveValue('2,00')
    expect(box('PO de Item A')).toHaveAttribute('id', 'ctl-icell-0-0')
    expect(box('Preço US$ de Item B')).toHaveAttribute('id', 'ctl-icell-1-7')
    expect(box('PO de Item A')).toHaveAttribute('maxlength', '60')
    expect(box('Descrição do item 1')).toHaveAttribute('maxlength', '300')
    expect(screen.getByRole('button', { name: 'Salvar itens' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Descartar alterações' })).toBeDisabled()
  })

  it('digitar a quantidade de item de Chegadas muda T.FOB, marca "Digitado" (title explica) e conta como alteração', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    const qty = box('Quantidade kg de Item A')
    expect(qty).not.toHaveClass('ctl-cell--typed')
    await user.clear(qty)
    await user.type(qty, '1.500')
    expect(qty).toHaveClass('ctl-cell--typed')
    expect(qty).toHaveAttribute('title', 'Digitado no Controle (difere de Chegadas)')
    // T.FOB_A = 2 x 1500 = 3000
    expect(within(gridRow('Item A')).getByText('3.000,00')).toBeInTheDocument()
    expect(screen.getByText('Alterações não salvas')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Salvar itens' })).toBeEnabled()
    expect(box('Preço US$ de Item A')).not.toHaveClass('ctl-cell--typed')
    // voltar ao valor de Chegadas tira a marca
    await user.clear(qty)
    await user.type(qty, '1000')
    expect(qty).not.toHaveClass('ctl-cell--typed')
  })

  it('PO, SQ e descrição de item de Chegadas também se digitam e levam a marca', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    await user.clear(box('PO de Item A'))
    await user.type(box('PO de Item A'), 'PO-X')
    expect(box('PO de Item A')).toHaveClass('ctl-cell--typed')
    await user.clear(box('SQ de Item B'))
    await user.type(box('SQ de Item B'), 'SQ-X')
    expect(box('SQ de Item B')).toHaveClass('ctl-cell--typed')
    await user.clear(box('Descrição do item 1'))
    await user.type(box('Descrição do item 1'), 'Item AA')
    expect(box('Descrição do item 1')).toHaveClass('ctl-cell--typed')
    expect(box('Descrição do item 1')).toHaveValue('Item AA')
  })

  it('digitar "2,5" no preço atualiza T.FOB e Net/kg na hora; o blur reformata; "abc" fica vermelho e o valor anterior segue', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    const price = box('Preço US$ de Item A')
    await user.clear(price)
    await user.type(price, '2,5')
    // T.FOB_A = 2,5 x 1000 = 2500; Net/kg do item = 2,5 x 5 + 4,409875 + II/qtd (1500/1000) = 18,409875
    const rowA = gridRow('Item A')
    expect(within(rowA).getByText('2.500,00')).toBeInTheDocument()
    expect(within(rowA).getByText('18,41')).toBeInTheDocument()
    await user.tab()
    expect(price).toHaveValue('2,50')

    await user.type(price, 'x') // o clique seleciona o texto: 'x' substitui; inválido, o valor anterior segue
    expect(price).toHaveAttribute('aria-invalid', 'true')
    expect(price).toHaveClass('ctl-edit-invalid')
    expect(document.getElementById(price.getAttribute('aria-describedby'))).toHaveTextContent('Informe um número maior ou igual a zero.')
    // o valor anterior (2,5) continua valendo: T.FOB não vira zero
    expect(within(rowA).getByText('2.500,00')).toBeInTheDocument()
    expect(screen.getByText('Alterações não salvas · 1 campo com erro')).toBeInTheDocument()
    await user.tab()
    expect(price).toHaveValue('x')
  })

  it('NCM inválido e percentual fora de 0 a 100 mostram a mensagem; quantidade zero mostra a de quantidade', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    await user.clear(box('NCM de Item A'))
    await user.type(box('NCM de Item A'), '2916129')
    expect(screen.getByText('NCM deve ter 8 dígitos.')).toBeInTheDocument()
    await user.type(box('NCM de Item A'), '0')
    expect(screen.queryByText('NCM deve ter 8 dígitos.')).toBeNull()
    await user.clear(box('II % de Item B'))
    await user.type(box('II % de Item B'), '120')
    expect(screen.getByText('Use um percentual de 0 a 100.')).toBeInTheDocument()
    await user.clear(box('Quantidade kg de Item B'))
    await user.type(box('Quantidade kg de Item B'), '0')
    expect(screen.getByText('Informe uma quantidade maior que zero.')).toBeInTheDocument()
  })

  it('"Adicionar item" cria uma linha manual vazia (sem erro) e o foco vai para a PO dela; erro só com dado parcial', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    await user.click(screen.getByRole('button', { name: 'Adicionar item' }))
    expect(screen.getByRole('textbox', { name: 'Descrição do item 3' })).toBeInTheDocument()
    await waitFor(() => expect(box('PO de item sem nome')).toHaveFocus())
    expect(screen.queryByText('Informe a descrição do item.')).toBeNull()
    expect(screen.getByRole('button', { name: 'Salvar itens' })).toBeDisabled() // linha vazia não conta como alteração
    await user.type(box('Preço US$ de item sem nome'), '4')
    expect(screen.getByText('Informe a descrição do item.')).toBeInTheDocument()
    expect(screen.getByText('Informe uma quantidade maior que zero.')).toBeInTheDocument()
    expect(screen.getByText('Alterações não salvas · 2 campos com erro')).toBeInTheDocument()
  })

  it('item manual completo entra na soma de kg; × pede confirmação (item com dados) e Remover tira da soma', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    await user.click(screen.getByRole('button', { name: 'Adicionar item' }))
    await user.type(box('Descrição do item 3'), 'PROD M')
    await user.type(box('PO de PROD M'), 'PO-M')
    await user.type(box('SQ de PROD M'), 'SQ-M')
    await user.type(box('Quantidade kg de PROD M'), '500')
    await user.type(box('Preço US$ de PROD M'), '4')
    // o item manual entra na soma de kg: 1000 + 1000 + 500
    expect(screen.getByText('2.500', { selector: 'tfoot td' })).toBeInTheDocument()
    expect(screen.getByText('Alterações não salvas')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Remover item PROD M' }))
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('"PROD M" será removido deste controle')
    await user.click(screen.getByRole('button', { name: 'Remover' }))
    expect(screen.queryByRole('textbox', { name: 'Quantidade kg de PROD M' })).toBeNull()
    expect(screen.getByText('2.000', { selector: 'tfoot td' })).toBeInTheDocument()
  })

  it('item de Chegadas também sai: a confirmação avisa que pode voltar no Atualizar; Cancelar mantém; Remover tira da soma', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    expect(screen.getByText('2.000', { selector: 'tfoot td' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Remover item Item A' }))
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('vem de Chegadas')
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Atualizar')
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(screen.getByText('2.000', { selector: 'tfoot td' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Remover item Item A' }))
    await user.click(await screen.findByRole('button', { name: 'Remover' }))
    expect(screen.queryByRole('button', { name: 'Remover item Item A' })).toBeNull()
    expect(screen.getByText('1.000', { selector: 'tfoot td' })).toBeInTheDocument()
  })

  it('item digitado ainda em branco sai direto, sem confirmação', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    await user.click(screen.getByRole('button', { name: 'Adicionar item' }))
    await user.click(screen.getByRole('button', { name: 'Remover item item sem nome' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByText('2.000', { selector: 'tfoot td' })).toBeInTheDocument()
  })

  it('"Adicionar item" fica desabilitado no limite de itens (aqui 3; ver o vi.mock de controlModel) e Enter na última linha não cria', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    await user.click(screen.getByRole('button', { name: 'Adicionar item' }))
    expect(screen.getByRole('button', { name: 'Adicionar item' })).toBeDisabled()
    box('Preço US$ de item sem nome').focus()
    await user.keyboard('{Enter}')
    expect(screen.getAllByRole('textbox', { name: /^PO de / })).toHaveLength(3)
  })

  it('"Sem valor comercial" alterna e apaga T.FOB, T.CFR, II e IPI do item', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    const toggle = screen.getByRole('button', { name: 'Sem valor comercial: Item B' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(within(gridRow('Item B')).getAllByTitle('Sem valor comercial na planilha').length).toBeGreaterThanOrEqual(4)
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
  })

  it('Desfazer (botão da barra): volta a grade ao estado anterior', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    await user.clear(box('Preço US$ de Item A'))
    await user.type(box('Preço US$ de Item A'), '9')
    expect(within(gridRow('Item A')).getByText('9.000,00')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Desfazer' }))
    expect(box('Preço US$ de Item A')).toHaveValue('2,00')
  })
})

describe('aviso de erro ao salvar', () => {
  // as simulações de erro daqui não vazam para os testes seguintes
  beforeEach(() => {
    updateControlEdits.mockReset()
    getControl.mockReset()
  })

  it('a mensagem de erro da célula fica no DOM para o leitor de tela (aria-describedby) e não vira texto em fluxo na linha', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    await user.clear(box('Preço US$ de Item A'))
    await user.type(box('Preço US$ de Item A'), 'x')
    const message = document.getElementById(box('Preço US$ de Item A').getAttribute('aria-describedby'))
    expect(message).toHaveTextContent('Informe um número maior ou igual a zero.')
    expect(message).toHaveClass('ctl-edit-msg') // posicionada fora do fluxo pelo CSS (controle-edit.css), só aparece no foco/hover
  })

  it('dois saves seguidos com a MESMA mensagem de erro devolvem o foco ao banner nas duas vezes (o erro anterior fica na tela entre elas)', async () => {
    const user = userEvent.setup()
    updateControlEdits.mockRejectedValue({ code: 'unavailable' })
    render(<Harness control={linked()} />)
    await user.clear(box('Preço US$ de Item A'))
    await user.type(box('Preço US$ de Item A'), '9')
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    const banner = await screen.findByRole('alert')
    await waitFor(() => expect(banner).toHaveFocus())
    const message = banner.textContent
    expect(message).toContain('Não foi possível salvar os itens')
    // o foco sai do banner SEM mexer na grade (não há blur de célula limpando o erro)
    act(() => screen.getByRole('button', { name: 'Adicionar item' }).focus())
    expect(banner).not.toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    await waitFor(() => expect(updateControlEdits).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('alert').textContent).toBe(message) // a MESMA mensagem
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus())
  })

  // Salva com falha e deixa o banner na tela (grade com o preço do Item A trocado por 9).
  async function failFirstSave(user) {
    updateControlEdits.mockRejectedValueOnce({ code: 'unavailable' })
    getControl.mockResolvedValue(linked({ revision: 4 }))
    await user.clear(box('Preço US$ de Item A'))
    await user.type(box('Preço US$ de Item A'), '9')
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    return screen.findByRole('alert')
  }

  it('Desfazer depois de um save falho tira o banner de erro (Salvar e Descartar não ficam presos)', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    await failFirstSave(user)
    await user.click(screen.getByRole('button', { name: 'Desfazer' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(box('Preço US$ de Item A')).toHaveValue('2,00')
  })

  it('o banner de erro permanece enquanto o retry está pendente (não pisca)', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    await failFirstSave(user)
    updateControlEdits.mockReturnValueOnce(new Promise(() => {}))
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    await screen.findByRole('button', { name: 'Salvando…' })
    expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível salvar os itens')
  })

  it('o banner de erro some depois do sucesso do retry', async () => {
    const user = userEvent.setup()
    render(<LiveHarness initial={linked()} />)
    await failFirstSave(user)
    // o save que dá certo devolve o controle gravado (preço 9): o controle da página muda e a grade fica limpa
    const saved = linked({ revision: 4 })
    getControl.mockResolvedValue({ ...saved, items: saved.items.map((item) => (item.id === 'a' ? { ...item, priceUsd: 9 } : item)) })
    updateControlEdits.mockResolvedValueOnce({ revision: 4 })
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(screen.getByText('Itens salvos.')).toBeInTheDocument()
  })

  it('"Recarregar e descartar" que falha duas vezes com a mesma mensagem devolve o foco ao banner nas duas (o erro não muda, o contador de ocorrência sim)', async () => {
    const user = userEvent.setup()
    updateControlEdits.mockRejectedValue({ code: 'control/revision-conflict' })
    getControl.mockRejectedValue({ code: 'unavailable' })
    render(<Harness control={linked()} />)
    await user.clear(box('Preço US$ de Item A'))
    await user.type(box('Preço US$ de Item A'), '9')
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    const banner = await screen.findByRole('alert')
    await waitFor(() => expect(banner).toHaveFocus())
    const reload = screen.getByRole('button', { name: 'Recarregar e descartar' })
    await user.click(reload) // 1ª falha: a mensagem de erro aparece pela 1ª vez
    await waitFor(() => expect(getControl).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus())
    expect(screen.getByRole('alert')).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Recarregar e descartar' })) // 2ª falha: o MESMO erro (o foco foi para o botão)
    await waitFor(() => expect(getControl).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus())
  })
})

describe('teclado (como no Excel)', () => {
  it('Enter e ↓ descem, ↑ sobe na mesma coluna', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    box('Preço US$ de Item A').focus()
    await user.keyboard('{Enter}')
    expect(box('Preço US$ de Item B')).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(box('Preço US$ de Item A')).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(box('Preço US$ de Item B')).toHaveFocus()
  })

  it('Tab NÃO é interceptado: segue a ordem natural do DOM e alcança os botões s/v e × (última coluna) de cada linha (WCAG 2.1.1)', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    const toggle = (name) => screen.getByRole('button', { name: `Sem valor comercial: ${name}` })
    const remove = (name) => screen.getByRole('button', { name: `Remover item ${name}` })
    // o s/v saiu da célula da PO: depois da PO vem direto a SQ
    box('PO de Item A').focus()
    await user.tab()
    expect(box('SQ de Item A')).toHaveFocus()
    // do preço, o Tab vai ao s/v e ao × da MESMA linha (última coluna) e só depois à PO da linha de baixo
    box('Preço US$ de Item A').focus()
    await user.tab()
    expect(toggle('Item A')).toHaveFocus()
    await user.tab()
    expect(remove('Item A')).toHaveFocus()
    await user.tab()
    expect(box('PO de Item B')).toHaveFocus()
    await user.tab({ shift: true })
    expect(remove('Item A')).toHaveFocus()
    await user.tab({ shift: true })
    expect(toggle('Item A')).toHaveFocus()
    await user.tab({ shift: true })
    expect(box('Preço US$ de Item A')).toHaveFocus()
    // o s/v e o × da última linha também são alcançáveis por teclado
    box('Preço US$ de Item B').focus()
    await user.tab()
    expect(toggle('Item B')).toHaveFocus()
    await user.tab()
    expect(remove('Item B')).toHaveFocus()
  })

  it('o s/v e o × ficam na ÚLTIMA coluna (junto do Net/kg); a célula da PO só tem o campo da PO', () => {
    render(<Harness control={linked()} />)
    const row = gridRow('Item A')
    const cells = within(row).getAllByRole('cell')
    expect(within(cells[0]).queryByRole('button')).toBeNull()
    expect(within(cells[0]).getByRole('textbox', { name: 'PO de Item A' })).toBeInTheDocument()
    const last = cells[cells.length - 1]
    const toggle = within(last).getByRole('button', { name: 'Sem valor comercial: Item A' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(toggle).toHaveAttribute('title', 'Sem valor comercial: o item não entra no custo')
    expect(within(last).getByRole('button', { name: 'Remover item Item A' })).toBeInTheDocument()
  })

  it('←/→ trocam de célula com o texto todo selecionado (o foco da célula vizinha também seleciona)', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    box('Preço US$ de Item A').focus()
    await user.keyboard('{ArrowLeft}')
    expect(box('Quantidade kg de Item A')).toHaveFocus()
    await user.keyboard('{ArrowRight}')
    expect(box('Preço US$ de Item A')).toHaveFocus()
  })

  it('← no meio do texto só move o cursor; ao entrar na célula o texto vem selecionado', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    const desc = box('Descrição do item 1')
    desc.focus()
    expect(desc.selectionStart).toBe(0)
    expect(desc.selectionEnd).toBe('Item A'.length)
    desc.setSelectionRange(3, 3)
    await user.keyboard('{ArrowLeft}')
    expect(desc).toHaveFocus()
    desc.setSelectionRange(0, 0)
    await user.keyboard('{ArrowLeft}')
    expect(box('SQ de Item A')).toHaveFocus()
  })

  it('Enter na última linha cria um item manual e foca a mesma coluna nele', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    box('Preço US$ de Item B').focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.getAllByRole('textbox', { name: /^PO de / })).toHaveLength(3))
    await waitFor(() => expect(box('Preço US$ de item sem nome')).toHaveFocus())
  })
})

describe('aviso do vínculo (Previsão, item do DBCorp)', () => {
  it('trocar a PO de item dbcorp mostra o aviso na linha e marca o campo; quantidade não gera o aviso', async () => {
    const user = userEvent.setup()
    render(<Harness control={prevision()} />)
    expect(screen.queryByText(ITEM_LINK_WARNING)).toBeNull()
    await user.clear(box('PO de RESINA OMEGA'))
    await user.type(box('PO de RESINA OMEGA'), 'PO-SYN-9')
    expect(screen.getByText(ITEM_LINK_WARNING)).toBeInTheDocument()
    expect(box('PO de RESINA OMEGA')).toHaveClass('ctl-cell--typed')
    expect(box('PO de RESINA OMEGA')).toHaveAttribute('title', 'Digitado no Controle (difere do DBCorp)')
    // com a linha do aviso depois dela, a última linha de ITEM continua marcada (o balão de erro abre para cima nela)
    const itemRow = box('PO de RESINA OMEGA').closest('tr')
    expect(itemRow).toHaveClass('ctl-edit-lastrow')
    expect(itemRow.nextElementSibling).toHaveClass('ctl-edit-linkwarn-row')
    expect(document.querySelectorAll('tbody tr.ctl-edit-lastrow')).toHaveLength(1)
    // voltar ao valor do DBCorp tira o aviso
    await user.clear(box('PO de RESINA OMEGA'))
    await user.type(box('PO de RESINA OMEGA'), 'ALFA SEA 901-26')
    expect(screen.queryByText(ITEM_LINK_WARNING)).toBeNull()
    await user.clear(box('Quantidade kg de RESINA OMEGA'))
    await user.type(box('Quantidade kg de RESINA OMEGA'), '900')
    expect(screen.queryByText(ITEM_LINK_WARNING)).toBeNull()
  })

  it('no controle vinculado a mesma troca de PO não mostra o aviso', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    await user.clear(box('PO de Item A'))
    await user.type(box('PO de Item A'), 'PO-X')
    expect(screen.queryByText(ITEM_LINK_WARNING)).toBeNull()
  })
})

describe('descartar', () => {
  it('"Descartar alterações" pede confirmação; "Continuar editando" mantém e "Descartar" restaura', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    await user.clear(box('Preço US$ de Item A'))
    await user.type(box('Preço US$ de Item A'), '7')
    await user.click(screen.getByRole('button', { name: 'Descartar alterações' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('Descartar alterações dos itens?')).toBeInTheDocument()
    expect(within(dialog).getByText('As alterações na grade de itens serão perdidas.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Continuar editando' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(box('Preço US$ de Item A')).toHaveValue('7,00')
    await user.click(screen.getByRole('button', { name: 'Descartar alterações' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Descartar' }))
    await waitFor(() => expect(box('Preço US$ de Item A')).toHaveValue('2,00'))
    expect(screen.getByRole('button', { name: 'Salvar itens' })).toBeDisabled()
  })
})

describe('durante o salvamento', () => {
  it('inputs ficam somente leitura e s/v e × desabilitados enquanto grava; depois voltam', async () => {
    const user = userEvent.setup()
    let release
    updateControlEdits.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve
        })
    )
    const control = linked()
    getControl.mockResolvedValue(control)
    render(<Harness control={control} />)
    await user.clear(box('Preço US$ de Item A'))
    await user.type(box('Preço US$ de Item A'), '3')
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    expect(await screen.findByRole('button', { name: 'Salvando…' })).toBeDisabled()
    for (const input of screen.getAllByRole('textbox')) expect(input).toHaveAttribute('readonly')
    expect(screen.getByRole('button', { name: 'Sem valor comercial: Item A' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Remover item Item A' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Adicionar item' })).toBeDisabled()
    // digitar agora não muda nada
    await user.type(box('Preço US$ de Item B'), '9')
    expect(box('Preço US$ de Item B')).toHaveValue('3,00')
    await act(async () => {
      release({ revision: 4 })
    })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Salvar itens' })).toBeDisabled())
    for (const input of screen.getAllByRole('textbox')) expect(input).not.toHaveAttribute('readonly')
    expect(screen.getByRole('button', { name: 'Remover item Item A' })).toBeEnabled()
  })
})

describe('ressincronização com o controle (a sujeira se mede contra o controle de ORIGEM)', () => {
  const withPrice = (price) => {
    const control = linked()
    return { ...control, items: control.items.map((item, index) => (index === 0 ? { ...item, priceUsd: price } : item)) }
  }

  it('grade limpa que recebe controle com itens diferentes ressincroniza', () => {
    const { rerender } = render(<Harness control={withPrice(2)} />)
    expect(box('Preço US$ de Item A')).toHaveValue('2,00')
    rerender(<Harness control={withPrice(7)} />)
    expect(box('Preço US$ de Item A')).toHaveValue('7,00')
    expect(screen.getByRole('button', { name: 'Salvar itens' })).toBeDisabled()
  })

  it('grade com alteração pendente mantém o digitado quando o controle é relido', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<Harness control={withPrice(2)} />)
    await user.clear(box('Preço US$ de Item A'))
    await user.type(box('Preço US$ de Item A'), '5')
    rerender(<Harness control={withPrice(7)} />)
    expect(box('Preço US$ de Item A')).toHaveValue('5')
    expect(screen.getByRole('button', { name: 'Salvar itens' })).toBeEnabled()
  })
})

describe('marca "Digitado" volta ao original', () => {
  it('PO de item de Chegadas digitada e devolvida ao valor original perde a marca (e a de item dbcorp também)', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<Harness control={linked()} />)
    const po = box('PO de Item A')
    await user.clear(po)
    await user.type(po, 'PO-X')
    expect(po).toHaveClass('ctl-cell--typed')
    await user.clear(po)
    await user.type(po, 'PO-A')
    expect(po).not.toHaveClass('ctl-cell--typed')
    expect(po).not.toHaveAttribute('title', 'Digitado no Controle (difere de Chegadas)')
    unmount()

    render(<Harness control={prevision()} />)
    const dbPo = box('PO de RESINA OMEGA')
    await user.clear(dbPo)
    await user.type(dbPo, 'PO-SYN-9')
    expect(dbPo).toHaveClass('ctl-cell--typed')
    await user.clear(dbPo)
    await user.type(dbPo, 'ALFA SEA 901-26')
    expect(dbPo).not.toHaveClass('ctl-cell--typed')
  })
})

describe('lacunas', () => {
  it('aviso do vínculo NÃO aparece em controle VINCULADO com item dbcorp; na Previsão é uma linha extra com role="note" ligada às células', async () => {
    const user = userEvent.setup()
    const vinculado = linked({
      items: linked().items.map((item, index) => (index === 0 ? { ...item, source: 'dbcorp', processItemId: undefined } : item)),
    })
    const { unmount } = render(<Harness control={vinculado} />)
    await user.clear(box('PO de Item A'))
    await user.type(box('PO de Item A'), 'PO-X')
    expect(box('PO de Item A')).toHaveClass('ctl-cell--typed')
    expect(screen.queryByText(ITEM_LINK_WARNING)).toBeNull()
    expect(screen.queryByRole('note')).toBeNull()
    unmount()

    render(<Harness control={prevision()} />)
    await user.clear(box('PO de RESINA OMEGA'))
    await user.type(box('PO de RESINA OMEGA'), 'PO-SYN-9')
    const note = screen.getByRole('note')
    expect(note).toHaveTextContent(ITEM_LINK_WARNING)
    // linha própria, cobrindo a tabela (não mora na coluna da PO)
    expect(note.closest('td')).toHaveAttribute('colspan', '13')
    expect(note.closest('tr')).toHaveClass('ctl-edit-linkwarn-row')
    expect(box('PO de RESINA OMEGA')).toHaveAttribute('aria-describedby', note.id)
    expect(box('Descrição do item 1')).toHaveAttribute('aria-describedby', note.id)
  })

  it('item sem preço mostra o traço "–" com a explicação nas 5 colunas calculadas do modo grade', () => {
    const control = linked({ items: linked().items.map(({ priceUsd, ...rest }) => rest) })
    render(<Harness control={control} />)
    expect(within(gridRow('Item A')).getAllByTitle('Preço ainda não informado')).toHaveLength(5)
  })
})
