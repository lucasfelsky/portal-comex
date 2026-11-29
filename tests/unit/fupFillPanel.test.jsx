// Painel "Preencher com o DBCorp" (C4.3): lê o FUP gravado, preenche só o vazio, mostra divergências e aplica na edição.
// Repositório mockado; controle e FUP 100% sintéticos.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'

const mockGet = vi.fn()
const mockList = vi.fn()

vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/controlFupRepository', () => ({
  getControlFupPrices: (...args) => mockGet(...args),
  listControlFupPrices: (...args) => mockList(...args),
}))

import FupFillPanel from '../../src/features/controle/FupFillPanel'

const fupLine = (overrides = {}) => ({
  po: 'ALFA SEA 901-26',
  sqCode: 'SQ-0001',
  name: 'RESINA OMEGA',
  itemId: 'I-1',
  poDate: '',
  ncm: '29161290',
  ipiPct: 5,
  iiPct: 10,
  currency: 'USD',
  priceFob: 2.5,
  priceCfr: null,
  ptaxDi: 5.1,
  rowNumber: 2,
  ...overrides,
})
const doc = (lines, overrides = {}) => ({ id: 'ped-9001', pedido: '9001', lines, importedAt: new Date(2026, 10, 3, 9, 0), ...overrides })

const item = (overrides) => ({ id: 'c-a', order: 0, source: 'chegadas', po: 'ALFA SEA 901-26', sqCode: 'SQ-0001', orderNumber: '9001', description: 'RESINA OMEGA', qtyKg: 1000, ...overrides })
const ITEMS = [
  item(), // vazio: preenche preço, NCM, II e IPI
  item({ id: 'c-b', sqCode: 'SQ-0002', description: 'RESINA ZETA', priceUsd: 3, ncm: '39011000', iiPct: 10, ipiPct: 5, priceSource: 'planilha' }), // difere do FUP
  item({ id: 'c-c', sqCode: 'SQ-0003', description: 'RESINA SEM PAR' }), // sem par
  item({ id: 'c-d', sqCode: 'SQ-0004', description: 'RESINA EM REAIS' }), // R$
  item({ id: 'c-e', sqCode: 'SQ-0005', description: 'RESINA SEM VALOR', excludedFromCost: true }),
]
const LINES = [fupLine(), fupLine({ sqCode: 'SQ-0002', priceFob: 4, ncm: '39011000' }), fupLine({ sqCode: 'SQ-0004', currency: 'BRL', priceFob: 9, ncm: '', iiPct: null, ipiPct: null })]

function renderPanel({ items = ITEMS, editor = { applyValues: vi.fn() }, onClose = vi.fn(), onApplied = vi.fn() } = {}) {
  const utils = render(
    <MemoryRouter>
      <FupFillPanel control={{ id: 'proc-a', items }} editor={editor} onClose={onClose} onApplied={onApplied} />
    </MemoryRouter>
  )
  return { ...utils, editor, onClose, onApplied }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockGet.mockResolvedValue([doc(LINES)])
  mockList.mockResolvedValue([doc(LINES)])
})

describe('FupFillPanel', () => {
  it('carrega o FUP gravado: região, data do FUP, PTAX da DI e "Vai preencher: 1 item"', async () => {
    renderPanel()
    expect(screen.getByRole('status', { name: 'Carregando o FUP gravado' })).toBeInTheDocument()
    const region = await screen.findByRole('region', { name: 'Preencher com o DBCorp' })
    expect(await within(region).findByText('FUP de 03/11/2026 · PTAX da DI 5,10')).toBeInTheDocument()
    expect(within(region).getByText('Vai preencher: 1 item')).toBeInTheDocument()
    expect(within(region).getByText(/nada é gravado até "Salvar alterações"/)).toBeInTheDocument()
  })

  it('PTAX da DI diferente entre os pedidos: "varia por pedido"', async () => {
    mockGet.mockResolvedValue([doc([fupLine(), fupLine({ sqCode: 'SQ-0002', ptaxDi: 5.3 })])])
    renderPanel()
    expect(await screen.findByText('FUP de 03/11/2026 · PTAX da DI varia por pedido')).toBeInTheDocument()
  })

  it('lê só os pedidos dos itens; sem pedido em algum item lê o FUP inteiro', async () => {
    renderPanel()
    await screen.findByText(/Vai preencher/)
    expect(mockGet).toHaveBeenCalledWith(['9001'])
    expect(mockList).not.toHaveBeenCalled()

    vi.clearAllMocks()
    mockList.mockResolvedValue([doc(LINES)])
    renderPanel({ items: [item({ orderNumber: '' }), item({ id: 'c-z', orderNumber: '9002', excludedFromCost: true })] })
    await screen.findAllByText(/Vai preencher/)
    expect(mockList).toHaveBeenCalledTimes(1)
    expect(mockGet).not.toHaveBeenCalled()
  })

  it('"Diferente do DBCorp": padrão "Manter"; mostra valor do DBCorp e do controle', async () => {
    renderPanel()
    const table = await screen.findByRole('table', { name: 'Valores do controle diferentes do FUP do DBCorp' })
    const row = within(table).getByText('RESINA ZETA · ALFA SEA 901-26').closest('tr')
    expect(within(row).getByText('Preço US$')).toBeInTheDocument()
    expect(within(row).getByText('4,00')).toBeInTheDocument()
    expect(within(row).getByText('3,00')).toBeInTheDocument()
    expect(within(row).getByRole('combobox')).toHaveValue('manter')
    expect(screen.getByRole('button', { name: /Aplicar na edição/ })).toBeEnabled()
  })

  it('"Aplicar na edição" sem trocar nada: só o vazio entra (preço, origem "fup", NCM, II e IPI) e o painel fecha', async () => {
    const user = userEvent.setup()
    const { editor, onClose, onApplied } = renderPanel()
    await user.click(await screen.findByRole('button', { name: /Aplicar na edição/ }))
    expect(editor.applyValues).toHaveBeenCalledTimes(1)
    expect(editor.applyValues.mock.calls[0][0]).toEqual([{ itemId: 'c-a', values: { priceUsd: 2.5, priceSource: 'fup', ncm: '29161290', iiPct: 10, ipiPct: 5 } }])
    expect(onApplied).toHaveBeenCalledWith(1)
    expect(onClose).toHaveBeenCalled()
  })

  it('"Usar DBCorp" numa divergência troca o valor e marca a origem "fup" só no preço', async () => {
    const user = userEvent.setup()
    const { editor } = renderPanel()
    await user.selectOptions(await screen.findByLabelText('Preço US$ de RESINA ZETA · ALFA SEA 901-26'), 'fup')
    await user.click(screen.getByRole('button', { name: /Aplicar na edição/ }))
    const changes = editor.applyValues.mock.calls[0][0]
    expect(changes).toHaveLength(2)
    expect(changes.find((change) => change.itemId === 'c-b')).toEqual({ itemId: 'c-b', values: { priceUsd: 4, priceSource: 'fup' } })
  })

  it('avisos: item sem par, preço em R$, sem valor comercial e mais de um preço', async () => {
    mockGet.mockResolvedValue([doc([...LINES, fupLine({ sqCode: 'SQ-0006', priceFob: 1 }), fupLine({ sqCode: 'SQ-0006', priceFob: 2, itemId: 'I-9' })])])
    renderPanel({ items: [...ITEMS, item({ id: 'c-f', sqCode: 'SQ-0006', description: 'RESINA AMBIGUA' })] })
    expect(await screen.findByText('1 item sem par no FUP: ficam como estão.')).toBeInTheDocument()
    expect(screen.getByText('1 item com preço em R$ no FUP: o preço não é preenchido.')).toBeInTheDocument()
    expect(screen.getByText('1 item sem valor comercial: não é tocado.')).toBeInTheDocument()
    expect(screen.getByText('1 item com mais de um preço no DBCorp: não preenche.')).toBeInTheDocument()
  })

  it('o casamento por PO + nome (3º nível) entra no painel para item sem SQ nem pedido', async () => {
    mockList.mockResolvedValue([doc([fupLine({ sqCode: '' })])])
    const user = userEvent.setup()
    const { editor } = renderPanel({ items: [item({ sqCode: '', orderNumber: '', description: 'resina omega' })] })
    await user.click(await screen.findByRole('button', { name: /Aplicar na edição/ }))
    expect(editor.applyValues.mock.calls[0][0][0].values.priceUsd).toBe(2.5)
  })

  it('sem FUP gravado: mensagem com o link para a importação e "Aplicar" desabilitado', async () => {
    mockGet.mockResolvedValue([])
    renderPanel()
    expect(await screen.findByText(/Nenhum FUP gravado\. Importe o FUP em/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Controle › Importar planilha' })).toHaveAttribute('href', '/controle/importar')
    expect(screen.getByRole('button', { name: /Aplicar na edição/ })).toBeDisabled()
  })

  it('FUP gravado sem nada a preencher: "Aplicar" desabilitado', async () => {
    renderPanel({ items: [item({ priceUsd: 2.5, ncm: '29161290', iiPct: 10, ipiPct: 5 })] })
    expect(await screen.findByText('Vai preencher: 0 itens')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Aplicar na edição/ })).toBeDisabled()
  })

  it('erro ao carregar: mensagem padrão e "Tentar de novo"', async () => {
    const user = userEvent.setup()
    mockGet.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'permission-denied' }))
    renderPanel()
    expect(await screen.findByText(/Não foi possível carregar o FUP gravado/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText(/Vai preencher/)).toBeInTheDocument()
    expect(mockGet).toHaveBeenCalledTimes(2)
  })

  it('"Fechar" fecha sem aplicar', async () => {
    const user = userEvent.setup()
    const { editor, onClose } = renderPanel()
    await user.click(await screen.findByRole('button', { name: 'Fechar' }))
    expect(onClose).toHaveBeenCalled()
    expect(editor.applyValues).not.toHaveBeenCalled()
  })
})
