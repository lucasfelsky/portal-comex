// Colagem do Excel na grade de itens (G4): bloco a partir da célula ativa, cabeçalho ignorado, itens novos além do fim, célula
// inválida em vermelho que bloqueia o Salvar, texto longo cortado, marca "Digitado", relatório, Desfazer (botão e Ctrl+Z) e
// leitura que não aceita colagem. Dados 100% sintéticos (ALFA/BETA, Item A/B); nada de planilha real.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useMemo } from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/controlsRepository', () => ({
  CONTROL_REVISION_CONFLICT_CODE: 'control/revision-conflict',
  getControl: vi.fn(),
  updateControlEdits: vi.fn(),
}))
// O limite real é 500 itens: renderizar 500 linhas editáveis no jsdom leva mais de 1 minuto. Aqui ele vale 3 (a mensagem do
// relatório usa o mesmo número; o texto com 500 está no teste puro de `describeItemsPasteReport`).
vi.mock('../../src/features/controle/controlModel', async (importOriginal) => ({ ...(await importOriginal()), CONTROL_MAX_ITEMS: 3 }))

import ControlItemsTab from '../../src/features/controle/ControlItemsTab'
import useControlItemsGrid from '../../src/features/controle/useControlItemsGrid'
import { computeControl } from '../../src/features/controle/controlEngine'
import { ITEM_LINK_WARNING, describeItemsPasteReport } from '../../src/features/controle/controlItemsGrid'
import { getControl, updateControlEdits } from '../../src/services/controlsRepository'
import { makeControl } from './controlSynthetic'

const PROFILE = { uid: 'admin-1', name: 'Admin', role: 'admin' }

function Harness({ control, readOnly = false, locked = false }) {
  const grid = useControlItemsGrid({ control, profile: PROFILE, onSaved: () => {} })
  const shown = useMemo(() => (grid.touched ? { ...control, items: grid.items } : control), [control, grid.touched, grid.items])
  const result = useMemo(() => computeControl(shown, shown.tariffs), [shown])
  return <ControlItemsTab control={shown} result={result} grid={grid} readOnly={readOnly} locked={locked} />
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
// `fireEvent.paste` devolve false quando o handler chamou preventDefault.
const paste = (element, text) => fireEvent.paste(element, { clipboardData: { getData: () => text } })
const report = () => document.querySelector('.ctl-edit-pastereport')

beforeEach(() => {
  vi.clearAllMocks()
  updateControlEdits.mockResolvedValue({ revision: 4 })
  getControl.mockResolvedValue(linked({ revision: 4 }))
})

describe('barra e relatório', () => {
  it('mostra a dica de colagem e o botão Desfazer (desligado sem histórico) e a região de status', () => {
    render(<Harness control={linked()} />)
    expect(
      screen.getByText('Clique numa célula e cole (Ctrl+V). A tabela do Excel entra a partir dela, e as linhas que faltarem viram itens novos.')
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Desfazer' })).toBeDisabled()
    expect(report()).toBeNull()
  })

  it('o relatório da colagem usa os textos do checklist (singular, plural e todos os avisos)', () => {
    const base = { rows: 3, columns: 2, startColumnName: 'Preço US$', startRow: 3, headerSkipped: false, createdItems: 0, truncatedRows: 0, ignoredColumns: 0, invalidCells: 0, cutTexts: 0, sourceEdited: 0 }
    expect(describeItemsPasteReport(base)).toBe('Colou 3 linhas × 2 colunas a partir de "Preço US$", linha 3.')
    expect(describeItemsPasteReport({ ...base, rows: 1, columns: 1, headerSkipped: true, createdItems: 1, invalidCells: 1, cutTexts: 1, truncatedRows: 1, ignoredColumns: 1, sourceEdited: 1 })).toBe(
      'Colou 1 linha × 1 coluna a partir de "Preço US$", linha 3. O cabeçalho do Excel foi ignorado. 1 item novo foi criado. 1 célula não reconhecida ficou marcada em vermelho. 1 texto passou do limite e foi cortado. 1 linha passou do limite de 3 itens e foi ignorada. Colunas além de Preço US$ foram ignoradas. 1 valor de Chegadas ou do DBCorp ficou como digitado.'
    )
    expect(describeItemsPasteReport({ ...base, createdItems: 2, invalidCells: 2, cutTexts: 2, truncatedRows: 2, sourceEdited: 2 })).toBe(
      'Colou 3 linhas × 2 colunas a partir de "Preço US$", linha 3. 2 itens novos foram criados. 2 células não reconhecidas ficaram marcadas em vermelho. 2 textos passaram do limite e foram cortados. 2 linhas passaram do limite de 3 itens e foram ignoradas. 2 valores de Chegadas ou do DBCorp ficaram como digitados.'
    )
    expect(describeItemsPasteReport({ ...base, rows: 0 })).toBe('')
  })
})

describe('colar um bloco', () => {
  it('bloco com cabeçalho a partir de "Qtd kg": cabeçalho ignorado, valores nas linhas 1 e 2, coluna extra ignorada e foco na última célula', async () => {
    render(<Harness control={linked()} />)
    const text = 'Qtd kg\tPreço US$\tOutra\r\n1.500\t2,50\tx\r\n800\t3,75\ty\r\n'
    expect(paste(box('Quantidade kg de Item A'), text)).toBe(false)
    expect(box('Quantidade kg de Item A')).toHaveValue('1.500')
    expect(box('Preço US$ de Item A')).toHaveValue('2,50')
    expect(box('Quantidade kg de Item B')).toHaveValue('800')
    expect(box('Preço US$ de Item B')).toHaveValue('3,75')
    expect(report()).toHaveTextContent(
      'Colou 2 linhas × 2 colunas a partir de "Qtd kg", linha 1. O cabeçalho do Excel foi ignorado. Colunas além de Preço US$ foram ignoradas. 2 valores de Chegadas ou do DBCorp ficaram como digitados.'
    )
    // a região de status avisa o leitor de tela
    expect(report().parentElement).toHaveAttribute('aria-live', 'polite')
    expect(report().parentElement).toHaveAttribute('role', 'status')
    await waitFor(() => expect(box('Preço US$ de Item B')).toHaveFocus())
    // a prévia ao vivo segue a colagem: T.FOB do item A = 2,5 x 1500
    expect(within(box('PO de Item A').closest('tr')).getByText('3.750,00')).toBeInTheDocument()
    expect(screen.getByText('Alterações não salvas')).toBeInTheDocument()
  })

  it('colar 1x1 troca só a célula e não mostra relatório', () => {
    render(<Harness control={linked()} />)
    paste(box('NCM de Item A'), '2916.12.90')
    expect(box('NCM de Item A')).toHaveValue('29161290')
    expect(report()).toBeNull()
  })

  it('bloco que passa do fim CRIA itens novos (e conta no relatório); item novo vem como digitado, sem marca de origem', async () => {
    render(<Harness control={linked()} />)
    paste(box('PO de Item B'), 'PO-B2\tSQ-B2\tItem B2\r\nPO-C\tSQ-C\tItem C')
    expect(screen.getAllByRole('textbox', { name: /^PO de / })).toHaveLength(3)
    expect(box('PO de Item C')).toHaveValue('PO-C')
    expect(box('SQ de Item C')).toHaveValue('SQ-C')
    expect(box('PO de Item C')).not.toHaveClass('ctl-cell--typed') // item manual não tem origem para diferir
    expect(report()).toHaveTextContent(
      'Colou 2 linhas × 3 colunas a partir de "PO", linha 2. 1 item novo foi criado. 3 valores de Chegadas ou do DBCorp ficaram como digitados.'
    )
    await waitFor(() => expect(box('Descrição do item 3')).toHaveFocus())
    expect(screen.getByRole('button', { name: 'Salvar itens' })).toBeEnabled()
  })

  it('no limite de itens as linhas que sobram são ignoradas e contadas (aqui o limite é 3)', () => {
    render(<Harness control={linked()} />)
    paste(box('Descrição do item 2'), 'Item B2\r\nItem C\r\nItem D')
    expect(screen.getAllByRole('textbox', { name: /^PO de / })).toHaveLength(3)
    expect(report()).toHaveTextContent('1 item novo foi criado. 1 linha passou do limite de 3 itens e foi ignorada.')
  })

  it('célula vazia limpa o valor (NCM) e a quantidade vazia é ignorada', () => {
    render(<Harness control={linked()} />)
    paste(box('NCM de Item A'), '\t7\r\n\t8')
    expect(box('NCM de Item A')).toHaveValue('')
    expect(box('NCM de Item B')).toHaveValue('')
    expect(box('IPI % de Item A')).toHaveValue('7,00')
    paste(box('Quantidade kg de Item A'), '\t5\r\n\t6')
    expect(box('Quantidade kg de Item A')).toHaveValue('1.000')
    expect(box('Quantidade kg de Item B')).toHaveValue('1.000')
  })

  it('número pt-BR inválido não vira zero: célula vermelha com a mensagem, contagem na barra e o Salvar não grava', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    paste(box('Quantidade kg de Item A'), '1.500\tabc')
    expect(box('Quantidade kg de Item A')).toHaveValue('1.500')
    const price = box('Preço US$ de Item A')
    expect(price).toHaveAttribute('aria-invalid', 'true')
    expect(price).toHaveClass('ctl-edit-invalid')
    expect(price).toHaveValue('abc')
    expect(document.getElementById(price.getAttribute('aria-describedby'))).toHaveTextContent('Informe um número maior ou igual a zero.')
    // o preço anterior segue valendo (T.FOB = 2 x 1500), não vira zero
    expect(within(price.closest('tr')).getByText('3.000,00')).toBeInTheDocument()
    expect(report()).toHaveTextContent('1 célula não reconhecida ficou marcada em vermelho.')
    expect(screen.getByText('Alterações não salvas · 1 campo com erro')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    expect(updateControlEdits).not.toHaveBeenCalled()
    expect(price).toHaveFocus()
  })

  it('texto longo é cortado no limite da coluna (PO 60) e contado', () => {
    render(<Harness control={linked()} />)
    paste(box('PO de Item A'), `${'P'.repeat(70)}\tSQ-1`)
    expect(box('PO de Item A')).toHaveValue('P'.repeat(60))
    expect(report()).toHaveTextContent('1 texto passou do limite e foi cortado.')
  })

  it('colar em item de Chegadas marca "Digitado" e o Salvar grava a lista preservando processItemId e source', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    paste(box('Quantidade kg de Item A'), '1.500')
    expect(box('Quantidade kg de Item A')).toHaveClass('ctl-cell--typed')
    expect(box('Quantidade kg de Item A')).toHaveAttribute('title', 'Digitado no Controle (difere de Chegadas)')
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    await waitFor(() => expect(updateControlEdits).toHaveBeenCalledTimes(1))
    const [id, patch, options, profile] = updateControlEdits.mock.calls[0]
    expect([id, options, profile]).toEqual(['proc-a', { expectedRevision: 3 }, PROFILE])
    expect(Object.keys(patch)).toEqual(['items'])
    const [itemA, itemB] = patch.items
    expect(itemA).toMatchObject({ id: 'a', processItemId: 'pi-a', source: 'chegadas', qtyKg: 1500, manualFields: ['qtyKg'] })
    expect(itemB).toMatchObject({ id: 'b', processItemId: 'pi-b', source: 'chegadas', qtyKg: 1000 })
    expect(itemB.manualFields).toBeUndefined()
  })

  it('na Previsão, colar a PO de item do DBCorp mostra o aviso de casamento na linha', () => {
    render(<Harness control={prevision()} />)
    expect(screen.queryByText(ITEM_LINK_WARNING)).toBeNull()
    paste(box('PO de RESINA OMEGA'), 'PO-SYN-9')
    expect(screen.getByText(ITEM_LINK_WARNING)).toBeInTheDocument()
    expect(box('PO de RESINA OMEGA')).toHaveClass('ctl-cell--typed')
  })

  it('texto vazio na área de transferência não faz nada (e o padrão do navegador é cancelado, como no Draft)', () => {
    render(<Harness control={linked()} />)
    expect(paste(box('PO de Item A'), '')).toBe(false)
    expect(box('PO de Item A')).toHaveValue('PO-A')
    expect(screen.getByRole('button', { name: 'Desfazer' })).toBeDisabled()
  })
})

describe('Desfazer', () => {
  it('o botão volta a grade ao estado de antes da colagem, tira o relatório e desliga o Salvar', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    paste(box('PO de Item B'), 'PO-B2\tSQ-B2\tItem B2\r\nPO-C\tSQ-C\tItem C')
    expect(screen.getAllByRole('textbox', { name: /^PO de / })).toHaveLength(3)
    await user.click(screen.getByRole('button', { name: 'Desfazer' }))
    expect(screen.getAllByRole('textbox', { name: /^PO de / })).toHaveLength(2)
    expect(box('PO de Item B')).toHaveValue('PO-B')
    expect(box('PO de Item B')).not.toHaveClass('ctl-cell--typed')
    expect(report()).toBeNull()
    expect(screen.getByRole('button', { name: 'Salvar itens' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Desfazer' })).toBeDisabled()
  })

  it('Ctrl+Z na célula desfaz a colagem (o atalho não mexe no texto do navegador)', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    paste(box('Preço US$ de Item A'), '9')
    expect(box('Preço US$ de Item A')).toHaveValue('9,00')
    await waitFor(() => expect(box('Preço US$ de Item A')).toHaveFocus())
    await user.keyboard('{Control>}z{/Control}')
    expect(box('Preço US$ de Item A')).toHaveValue('2,00')
    expect(screen.getByRole('button', { name: 'Desfazer' })).toBeDisabled()
    // sem nada a desfazer o atalho não faz nada
    await user.keyboard('{Control>}z{/Control}')
    expect(box('Preço US$ de Item A')).toHaveValue('2,00')
  })

  it('Ctrl+Z (e Cmd+Z) cancela o desfazer nativo do texto: preventDefault com e sem histórico; outras teclas seguem', () => {
    render(<Harness control={linked()} />)
    const price = box('Preço US$ de Item A')
    // fireEvent devolve false quando o handler chamou preventDefault
    expect(fireEvent.keyDown(price, { key: 'z', ctrlKey: true })).toBe(false) // sem histórico
    paste(price, '9')
    expect(price).toHaveValue('9,00')
    expect(fireEvent.keyDown(price, { key: 'z', ctrlKey: true })).toBe(false) // com histórico
    expect(price).toHaveValue('2,00')
    paste(price, '8')
    expect(fireEvent.keyDown(price, { key: 'Z', metaKey: true })).toBe(false)
    expect(price).toHaveValue('2,00')
    expect(fireEvent.keyDown(price, { key: 'z' })).toBe(true)
    expect(fireEvent.keyDown(price, { key: 'z', ctrlKey: true, shiftKey: true })).toBe(true)
  })

  it('colar depois de um save falho também tira o banner de erro', async () => {
    const user = userEvent.setup()
    updateControlEdits.mockRejectedValueOnce({ code: 'unavailable' })
    render(<Harness control={linked()} />)
    paste(box('Preço US$ de Item A'), '9')
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    await screen.findByRole('alert')
    paste(box('Preço US$ de Item B'), '7')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('Desfazer depois de um save falho tira o banner de erro', async () => {
    const user = userEvent.setup()
    updateControlEdits.mockRejectedValueOnce({ code: 'unavailable' })
    render(<Harness control={linked()} />)
    paste(box('Preço US$ de Item A'), '9')
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    await screen.findByRole('alert')
    await user.click(screen.getByRole('button', { name: 'Desfazer' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('desfaz a colagem de uma célula inválida e a marca vermelha some', async () => {
    const user = userEvent.setup()
    render(<Harness control={linked()} />)
    paste(box('Preço US$ de Item A'), 'abc')
    expect(box('Preço US$ de Item A')).toHaveAttribute('aria-invalid', 'true')
    await user.click(screen.getByRole('button', { name: 'Desfazer' }))
    expect(box('Preço US$ de Item A')).not.toHaveAttribute('aria-invalid')
    expect(box('Preço US$ de Item A')).toHaveValue('2,00')
  })
})

describe('onde a colagem NÃO vale', () => {
  it('leitura (histórico/readOnly) e edição de valores aberta (locked): sem input, logo sem colagem nem barra', () => {
    const { unmount } = render(<Harness control={linked()} readOnly />)
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(screen.queryByText(/Clique numa célula e cole/)).toBeNull()
    unmount()
    render(<Harness control={linked()} locked />)
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Desfazer' })).toBeNull()
  })

  it('grade salvando: a colagem é ignorada e o Desfazer fica desligado', async () => {
    const user = userEvent.setup()
    updateControlEdits.mockReturnValue(new Promise(() => {}))
    render(<Harness control={linked()} />)
    paste(box('Preço US$ de Item A'), '5')
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    await screen.findByRole('button', { name: 'Salvando…' })
    expect(paste(box('Preço US$ de Item B'), '9')).toBe(false)
    expect(box('Preço US$ de Item B')).toHaveValue('3,00')
    expect(screen.getByRole('button', { name: 'Desfazer' })).toBeDisabled()
  })
})
