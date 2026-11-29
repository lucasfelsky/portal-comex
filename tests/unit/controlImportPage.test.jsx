// Tela /controle/importar (C4.2): passos, seletores, prévia, decisões, confirmar (FUP e depois controles), erros e acesso.
// Repositórios e leitores de arquivo mockados; planilha, processos, tarifas e FUP 100% sintéticos.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'

const mockUseAuth = vi.fn()
const mockListProcesses = vi.fn()
const mockListControls = vi.fn()
const mockCreateImported = vi.fn()
const mockListTariffs = vi.fn()
const mockListFup = vi.fn()
const mockSaveFup = vi.fn()
const mockReadControl = vi.fn()
const mockReadFup = vi.fn()
const calls = []

vi.mock('../../src/hooks/useAuth', () => ({ default: () => mockUseAuth() }))
vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/processesRepository', () => ({ listProcesses: (...args) => mockListProcesses(...args) }))
vi.mock('../../src/services/controlsRepository', () => ({
  listControls: (...args) => mockListControls(...args),
  createImportedControls: (...args) => mockCreateImported(...args),
}))
vi.mock('../../src/services/controlTariffsRepository', () => ({ listControlTariffs: (...args) => mockListTariffs(...args) }))
vi.mock('../../src/services/controlFupRepository', () => ({
  listControlFupPrices: (...args) => mockListFup(...args),
  saveControlFupImport: (...args) => mockSaveFup(...args),
}))
vi.mock('../../src/features/controle/controlWorkbook', () => ({ readControlWorkbook: (...args) => mockReadControl(...args) }))
vi.mock('../../src/features/controle/fup/readFupWorkbook', () => ({ readFupWorkbook: (...args) => mockReadFup(...args) }))

import ProtectedRoute from '../../src/components/ProtectedRoute'
import { UnsavedChangesProvider } from '../../src/contexts/UnsavedChangesContext'
import ControlImportPage from '../../src/features/controle/ControlImportPage'
import { TARIFF_DOCS, fupLine, makeProcess, makeSheet } from './controlImportSynthetic'

const PROFILE = { role: 'admin', name: 'Admin' }

function renderPage(role = 'admin') {
  mockUseAuth.mockReturnValue({ isAuthenticated: true, hasAccess: true, isEmailVerified: true, loading: false, profile: { ...PROFILE, role } })
  return render(
    <MemoryRouter initialEntries={['/controle/importar']}>
      <UnsavedChangesProvider>
        <Link to="/controle">Ir para a lista</Link>
        <Routes>
          <Route path="/" element={<div>Painel inicial</div>} />
          <Route path="/controle" element={<div>Lista aberta</div>} />
          <Route
            path="/controle/importar"
            element={
              <ProtectedRoute requireRole="admin">
                <ControlImportPage />
              </ProtectedRoute>
            }
          />
        </Routes>
      </UnsavedChangesProvider>
    </MemoryRouter>
  )
}

const controlWorkbook = (sheets, overrides = {}) => ({
  sheets,
  extras: { prazos: { rows: 568, sinceYear: 2023 }, lavacao: { rows: 115 }, models: 2 },
  meta: { fileName: 'controles-sinteticos.xlsx', bytes: 2.6 * 1024 * 1024, sheetCount: sheets.length + 4, controlCount: sheets.length, readMs: 1800 },
  ...overrides,
})
const fupWorkbook = (lines) => ({
  lines,
  warnings: [],
  stats: { rows: lines.length, withoutPedido: 0, withoutPo: 0, currencies: { USD: lines.length }, headerRow: 1 },
  meta: { fileName: 'fup-sintetico.xlsx', sheetName: 'Sheet', rowCount: lines.length, readMs: 400 },
})
const file = (name = 'arquivo.xlsx') => new File([new Uint8Array([1, 2, 3])], name)
const pick = async (user, label, name) => user.upload(screen.getByLabelText(label), file(name))

const LINKED_SHEET = () => makeSheet({ sheetName: 'TS001-26', q17: 'ALFA SEA 901-26' })
const NEEDS_FIX_SHEET = () => makeSheet({ sheetName: 'TS002-26', q17: 'ABREV 2', items: [{ pedido: 9002, po: 'BETA SEA 902-26', sq: 'SQ-2', desc: 'RESINA ZETA', qty: 500, price: 3 }] })
const NO_REF_SHEET = () => makeSheet({ sheetName: 'TS003-26', q17: '', items: [{ po: '', desc: 'ITEM SEM PO', qty: 10, price: 1 }] })

beforeEach(() => {
  vi.clearAllMocks()
  calls.length = 0
  mockListProcesses.mockResolvedValue([makeProcess()])
  mockListControls.mockResolvedValue([])
  mockListTariffs.mockResolvedValue(TARIFF_DOCS)
  mockListFup.mockResolvedValue([])
  mockReadControl.mockResolvedValue(controlWorkbook([LINKED_SHEET(), NEEDS_FIX_SHEET()]))
  mockReadFup.mockResolvedValue(fupWorkbook([fupLine()]))
  mockSaveFup.mockImplementation(async (docs) => {
    calls.push('fup')
    return { written: docs.length, created: docs.length, updated: 0, unchanged: 0, total: docs.length, failedAt: null, error: null }
  })
  mockCreateImported.mockImplementation(async (controls) => {
    calls.push('controles')
    return { created: controls.length, skipped: 0, total: controls.length, failedAt: null, error: null }
  })
})

describe('estrutura', () => {
  it('cabeçalho literal, passos com aria-current e os dois seletores de arquivo', async () => {
    renderPage()
    expect(screen.getByRole('heading', { name: 'Importar a planilha' })).toBeInTheDocument()
    expect(screen.getByText('Controle', { selector: '.ctl-pghead__ey' })).toBeInTheDocument()
    expect(screen.getByText('Lê o arquivo, mostra o que vai entrar e o que precisa de decisão. Nada é gravado antes de "Confirmar".')).toBeInTheDocument()
    const steps = within(screen.getByRole('list', { name: 'Passos da importação' })).getAllByRole('listitem')
    expect(steps.map((item) => item.textContent)).toEqual(['1 · Arquivo', '2 · Prévia', '3 · Confirmar'])
    expect(steps[0]).toHaveAttribute('aria-current', 'step')
    expect(screen.getByLabelText('Planilha de controles (.xlsx)')).toHaveAttribute('accept', '.xlsx')
    expect(screen.getByLabelText('FUP do DBCorp (.xlsx)')).toHaveAttribute('accept', '.xlsx')
    expect(await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')).toBeInTheDocument()
    // nada de botão de confirmar sem arquivo
    expect(screen.queryByRole('button', { name: /Confirmar importação/ })).toBeNull()
  })

  it('usuário comum é redirecionado e não carrega nada', async () => {
    renderPage('user')
    expect(await screen.findByText('Painel inicial')).toBeInTheDocument()
    expect(mockListProcesses).not.toHaveBeenCalled()
  })

  it('FUP gravado: mostra "FUP gravado em dd/mm/aaaa" quando não há arquivo novo', async () => {
    mockListFup.mockResolvedValue([{ id: 'ped-9001', pedido: '9001', lines: [fupLine()], importedAt: new Date(2026, 10, 3, 10, 0) }])
    renderPage()
    expect(await screen.findByText(/FUP gravado em 03\/11\/2026 · 1 pedido/)).toBeInTheDocument()
  })
})

describe('prévia', () => {
  it('lê a planilha: nome em mono, "x MB · N abas · lido em 1,8 s", KPIs e passo 2', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)', 'controles.xlsx')
    expect(await screen.findByText('controles-sinteticos.xlsx')).toHaveClass('ctl-drop__name')
    expect(screen.getByText('2,6 MB · 6 abas · lido em 1,8 s')).toBeInTheDocument()
    const kpi = (label) => screen.getByText(label, { selector: '.ctl-kpi__l' }).parentElement
    expect(kpi('Controles')).toHaveTextContent('2')
    expect(kpi('Controles')).toHaveTextContent('2 FCL · 0 Consolidado · 0 LCL · 0 Aéreo. Modelos FCL e LCL ignorados')
    expect(kpi('Itens')).toHaveTextContent('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    expect(kpi('Prazos')).toHaveTextContent('568')
    expect(kpi('Prazos')).toHaveTextContent('da aba PRAZOS, desde 2023 · entram com a tela de Prazos')
    expect(kpi('Lavagens')).toHaveTextContent('115')
    expect(kpi('Lavagens')).toHaveTextContent('da aba LAVAÇÃO · entram com a tela de Lavações')
    expect(within(screen.getByRole('list', { name: 'Passos da importação' })).getByText('2 · Prévia')).toHaveAttribute('aria-current', 'step')
    expect(mockReadControl).toHaveBeenCalledTimes(1)
  })

  it('card de referência só com a aba que pede ajuste; "Digitar a referência…" abre o input (até 120)', async () => {
    const user = userEvent.setup()
    mockReadControl.mockResolvedValue(controlWorkbook([LINKED_SHEET(), NEEDS_FIX_SHEET(), NO_REF_SHEET()]))
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    expect(await screen.findByText('2 abas precisam de ajuste')).toBeInTheDocument()
    expect(screen.getByText('As abas são abreviadas para caber no Excel (ex.: TS001-26). No Portal a referência é sempre a completa, a mesma de Chegadas.')).toBeInTheDocument()
    const table = screen.getByRole('table', { name: 'Abas que pedem decisão sobre a referência' })
    expect(within(table).queryByText('TS001-26')).toBeNull()
    expect(within(table).getByText('TS002-26')).toBeInTheDocument()
    const select = screen.getByLabelText('Ação TS003-26')
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['Digitar a referência…', 'Ignorar a aba'])
    expect(screen.getByLabelText('Referência digitada TS003-26')).toHaveAttribute('maxlength', '120')
    expect(within(screen.getByLabelText('Ação TS002-26')).getAllByRole('option').map((option) => option.textContent)).toEqual(['Corrigir pelo PO', 'Usar o nome da célula', 'Digitar a referência…', 'Ignorar a aba'])
  })

  it('sem pendência de referência: "Todas as abas têm a referência completa."', async () => {
    const user = userEvent.setup()
    mockReadControl.mockResolvedValue(controlWorkbook([LINKED_SHEET()]))
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    expect(await screen.findByText('Todas as abas têm a referência completa.')).toBeInTheDocument()
    expect(screen.getByText('0 abas precisam de ajuste')).toBeInTheDocument()
  })

  it('pendência desabilita o botão ("Resolva N pendências…") e a decisão libera', async () => {
    const user = userEvent.setup()
    mockReadControl.mockResolvedValue(controlWorkbook([LINKED_SHEET(), NO_REF_SHEET()]))
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    const blocked = await screen.findByRole('button', { name: 'Resolva 1 pendência antes de confirmar.' })
    expect(blocked).toBeDisabled()
    await user.type(screen.getByLabelText('Referência digitada TS003-26'), 'ZETA SEA 910-26')
    expect(await screen.findByRole('button', { name: 'Confirmar importação de 2 controles' })).toBeEnabled()
  })

  it('"Ignorar a aba" resolve a pendência e tira a aba da contagem', async () => {
    const user = userEvent.setup()
    mockReadControl.mockResolvedValue(controlWorkbook([LINKED_SHEET(), NO_REF_SHEET()]))
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    await user.selectOptions(await screen.findByLabelText('Ação TS003-26'), 'ignorar')
    expect(await screen.findByRole('button', { name: 'Confirmar importação de 1 controle' })).toBeEnabled()
  })

  it('tarifas vazias bloqueiam tudo com a mensagem', async () => {
    const user = userEvent.setup()
    mockListTariffs.mockResolvedValue([])
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    expect(await screen.findByText(/Cadastre as tarifas em Admin › Parâmetros do Controle/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Resolva 1 pendência antes de confirmar.' })).toBeDisabled()
  })

  it('conflito de tipo: select "Escolha…"; "Importar como histórico" libera', async () => {
    const user = userEvent.setup()
    mockReadControl.mockResolvedValue(controlWorkbook([makeSheet({ sheetName: 'TS005-26', q17: 'ALFA SEA 901-26', layout: 'LCL' })]))
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    expect(await screen.findByRole('button', { name: 'Resolva 1 pendência antes de confirmar.' })).toBeDisabled()
    expect(screen.getByRole('heading', { name: /Vínculo com Chegadas/ })).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Conflito de tipo TS005-26'), 'historico')
    expect(await screen.findByRole('button', { name: 'Confirmar importação de 1 controle' })).toBeEnabled()
  })

  it('"Já importado" aparece no card de vínculo e a aba não é criada', async () => {
    const user = userEvent.setup()
    mockListControls.mockResolvedValue([{ id: 'proc-1' }])
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    expect(await screen.findByText('Já importado: 1')).toBeInTheDocument()
  })
})

describe('abas já importadas não pedem decisão', () => {
  it('conflito de tipo e referência de aba já importada somem dos cards (só "Já importado" fica)', async () => {
    const user = userEvent.setup()
    mockListControls.mockResolvedValue([{ id: 'hist-ts005-26' }, { id: 'hist-ts006-26' }])
    mockReadControl.mockResolvedValue(
      controlWorkbook([
        makeSheet({ sheetName: 'TS005-26', q17: 'ALFA SEA 901-26', layout: 'LCL' }),
        makeSheet({ sheetName: 'TS006-26', q17: 'ABREV 6', items: [{ po: 'GAMA SEA 906-26', desc: 'ITEM', qty: 1, price: 1 }] }),
      ])
    )
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    expect(await screen.findByText('Já importado: 2')).toBeInTheDocument()
    expect(screen.queryByLabelText('Conflito de tipo TS005-26')).toBeNull()
    expect(screen.queryByLabelText('Ação TS006-26')).toBeNull()
    expect(screen.getByText('Todas as abas têm a referência completa.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Resolva/ })).toBeNull()
  })

  it('a mesma aba, ainda não importada, continua pedindo a decisão de tipo', async () => {
    const user = userEvent.setup()
    mockReadControl.mockResolvedValue(controlWorkbook([makeSheet({ sheetName: 'TS005-26', q17: 'ALFA SEA 901-26', layout: 'LCL' })]))
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    expect(await screen.findByLabelText('Conflito de tipo TS005-26')).toBeInTheDocument()
  })
})

describe('FUP', () => {
  const PRICE_SHEET = () => makeSheet({ sheetName: 'TS001-26', q17: 'ALFA SEA 901-26', items: [{ pedido: 9001, po: 'ALFA SEA 901-26', sq: 'SQ-0001', desc: 'RESINA OMEGA', qty: 1000, ncm: '39011000', price: 2 }] })

  it('lê o FUP: "N linhas · M pedidos · lido em x s", KPI de casamento e card "Preço diferente do DBCorp"', async () => {
    const user = userEvent.setup()
    mockReadControl.mockResolvedValue(controlWorkbook([PRICE_SHEET()]))
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    await pick(user, 'FUP do DBCorp (.xlsx)')
    expect(await screen.findByText('1 linha · 1 pedido · lido em 0,4 s')).toBeInTheDocument()
    expect(screen.getByText('1 casam com o FUP do DBCorp')).toBeInTheDocument()
    const table = screen.getByRole('table', { name: 'Preços da planilha diferentes do FUP do DBCorp' })
    expect(within(table).getByText('2,50')).toBeInTheDocument()
    expect(screen.getByText('NCM, II ou IPI diferente do DBCorp')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirmar importação de 1 controle e do FUP (1 pedido)' })).toBeEnabled()
  })

  it('o padrão é "Valor da planilha"; "Usar o DBCorp em todos" troca o preço gravado e "Manter a planilha em todos" volta', async () => {
    const user = userEvent.setup()
    mockReadControl.mockResolvedValue(controlWorkbook([PRICE_SHEET()]))
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    await pick(user, 'FUP do DBCorp (.xlsx)')
    const select = await screen.findByLabelText(/^Preço TS001-26/)
    expect(select).toHaveValue('planilha')
    await user.click(screen.getByRole('button', { name: 'Usar o DBCorp em todos' }))
    expect(select).toHaveValue('fup')
    await user.click(screen.getByRole('button', { name: 'Manter a planilha em todos' }))
    expect(select).toHaveValue('planilha')
    await user.selectOptions(select, 'fup')
    await user.click(screen.getByRole('button', { name: /Confirmar importação/ }))
    await screen.findByText(/controle criado/)
    const [controls] = mockCreateImported.mock.calls[0]
    expect(controls[0].items[0]).toMatchObject({ priceUsd: 2.5, priceSource: 'fup' })
  })

  it('só o FUP (sem planilha): "Confirmar importação do FUP (1 pedido)"', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'FUP do DBCorp (.xlsx)')
    await user.click(await screen.findByRole('button', { name: 'Confirmar importação do FUP (1 pedido)' }))
    expect(await screen.findByText('FUP: 1 pedido gravado, 0 sem mudança.')).toBeInTheDocument()
    expect(mockCreateImported).not.toHaveBeenCalled()
  })

  it('divergência de mais de 10 itens: "Mostrar mais" de 10 em 10', async () => {
    const user = userEvent.setup()
    const items = Array.from({ length: 12 }, (_, position) => ({ pedido: 9001, po: 'ALFA SEA 901-26', sq: `SQ-${position}`, desc: `ITEM ${position}`, qty: 10, price: 2, ipi: 0.05, ii: 0.1 }))
    mockReadControl.mockResolvedValue(controlWorkbook([makeSheet({ sheetName: 'TS001-26', q17: 'ALFA SEA 901-26', items })]))
    mockReadFup.mockResolvedValue(fupWorkbook(items.map((item, position) => fupLine({ sqCode: item.sq, itemId: `I-${position}`, priceFob: 5 }))))
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    await pick(user, 'FUP do DBCorp (.xlsx)')
    const table = await screen.findByRole('table', { name: 'Preços da planilha diferentes do FUP do DBCorp' })
    expect(within(table).getAllByRole('row')).toHaveLength(1 + 10)
    await user.click(screen.getByRole('button', { name: 'Mostrar mais' }))
    expect(within(table).getAllByRole('row')).toHaveLength(1 + 12)
    expect(screen.queryByRole('button', { name: 'Mostrar mais' })).toBeNull()
  })
})

describe('confirmar', () => {
  it('grava o FUP primeiro e os controles depois, com progresso e resumo; "Ver controles" navega', async () => {
    const user = userEvent.setup()
    mockCreateImported.mockImplementation(async (controls, _actor, options) => {
      calls.push('controles')
      options.onProgress({ done: controls.length, total: controls.length })
      return { created: controls.length, skipped: 0, total: controls.length, failedAt: null, error: null }
    })
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    await pick(user, 'FUP do DBCorp (.xlsx)')
    await user.click(await screen.findByRole('button', { name: /^Confirmar importação de 2 controles e do FUP/ }))
    expect(await screen.findByText('2 controles criados, 0 já existiam, 0 abas ignoradas. FUP: 1 pedido gravado, 0 sem mudança.')).toBeInTheDocument()
    expect(calls).toEqual(['fup', 'controles'])
    expect(mockSaveFup.mock.calls[0][1]).toEqual({ fileName: 'fup-sintetico.xlsx' })
    expect(mockSaveFup.mock.calls[0][2]).toMatchObject({ role: 'admin' })
    expect(mockCreateImported.mock.calls[0][0]).toHaveLength(2)
    expect(within(screen.getByRole('list', { name: 'Passos da importação' })).getByText('3 · Confirmar')).toHaveAttribute('aria-current', 'step')
    await user.click(screen.getByRole('button', { name: 'Ver controles' }))
    expect(await screen.findByText('Lista aberta')).toBeInTheDocument()
  })

  it('"Importar outro arquivo" volta ao passo 1 e limpa a prévia', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    await user.click(await screen.findByRole('button', { name: /^Confirmar importação de 2 controles/ }))
    await user.click(await screen.findByRole('button', { name: 'Importar outro arquivo' }))
    expect(screen.queryByText('controles-sinteticos.xlsx')).toBeNull()
    expect(screen.queryByRole('button', { name: /Confirmar importação/ })).toBeNull()
    expect(within(screen.getByRole('list', { name: 'Passos da importação' })).getByText('1 · Arquivo')).toHaveAttribute('aria-current', 'step')
  })

  it('reimportar (tudo já existe): "0 controles criados, N já existiam" e o FUP sem mudança', async () => {
    const user = userEvent.setup()
    mockListControls.mockResolvedValue([{ id: 'proc-1' }, { id: 'hist-ts002-26' }])
    mockSaveFup.mockImplementation(async (docs) => ({ written: 0, created: 0, updated: 0, unchanged: docs.length, total: docs.length, failedAt: null, error: null }))
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    await pick(user, 'FUP do DBCorp (.xlsx)')
    await user.click(await screen.findByRole('button', { name: 'Confirmar importação do FUP (1 pedido)' }))
    expect(await screen.findByText('0 controles criados, 2 já existiam, 0 abas ignoradas. FUP: 0 pedidos gravados, 1 sem mudança.')).toBeInTheDocument()
    expect(mockCreateImported).not.toHaveBeenCalled()
  })

  it('falha no lote dos controles: mostra o erro e "Tentar de novo" repete', async () => {
    const user = userEvent.setup()
    mockCreateImported.mockResolvedValueOnce({ created: 0, skipped: 0, total: 2, failedAt: 0, error: Object.assign(new Error('x'), { code: 'unavailable' }) })
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    await user.click(await screen.findByRole('button', { name: /^Confirmar importação de 2 controles/ }))
    expect(await screen.findByText(/Não foi possível gravar a importação/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText(/2 controles criados/)).toBeInTheDocument()
    expect(mockCreateImported).toHaveBeenCalledTimes(2)
  })

  it('falha no FUP não grava nenhum controle', async () => {
    const user = userEvent.setup()
    mockSaveFup.mockResolvedValueOnce({ written: 0, created: 0, updated: 0, unchanged: 0, total: 1, failedAt: 0, error: Object.assign(new Error('x'), { code: 'permission-denied' }) })
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    await pick(user, 'FUP do DBCorp (.xlsx)')
    await user.click(await screen.findByRole('button', { name: /^Confirmar importação de 2 controles e do FUP/ }))
    expect(await screen.findByText(/Não foi possível gravar a importação/)).toBeInTheDocument()
    expect(mockCreateImported).not.toHaveBeenCalled()
  })

  it('nada é gravado antes de "Confirmar"', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    await pick(user, 'FUP do DBCorp (.xlsx)')
    await screen.findByRole('button', { name: /^Confirmar importação/ })
    expect(mockSaveFup).not.toHaveBeenCalled()
    expect(mockCreateImported).not.toHaveBeenCalled()
  })
})

describe('erros', () => {
  it('erro de arquivo mostra a mensagem do leitor e mantém o estado anterior', async () => {
    const user = userEvent.setup()
    mockReadControl.mockRejectedValueOnce(new Error('O arquivo passa de 10 MB.'))
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    expect(await screen.findByText('O arquivo passa de 10 MB.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Confirmar importação/ })).toBeNull()
  })

  it('permissão negada ao carregar: mensagem padrão e "Tentar de novo" recarrega', async () => {
    const user = userEvent.setup()
    mockListControls.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'permission-denied' }))
    renderPage()
    expect(await screen.findByText(/Não foi possível carregar os dados do Controle/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('heading', { name: 'Importar a planilha' })).toBeInTheDocument()
    expect(mockListControls).toHaveBeenCalledTimes(2)
  })

  it('aba com erro: card "Abas com erro" só com "Ignorar a aba"; ignorar libera', async () => {
    const user = userEvent.setup()
    mockReadControl.mockResolvedValue(controlWorkbook([LINKED_SHEET(), makeSheet({ sheetName: 'X'.repeat(41), q17: 'ZETA SEA 910-26', items: [{ po: 'ZETA SEA 910-26', desc: 'ITEM ZETA', qty: 10, price: 1 }] })]))
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    expect(await screen.findByRole('heading', { name: /Abas com erro/ })).toBeInTheDocument()
    const select = screen.getByLabelText(`Erro ${'X'.repeat(41)}`)
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['Escolha…', 'Ignorar a aba'])
    expect(screen.getByRole('button', { name: 'Resolva 1 pendência antes de confirmar.' })).toBeDisabled()
    await user.selectOptions(select, 'ignorar')
    expect(await screen.findByRole('button', { name: 'Confirmar importação de 1 controle' })).toBeEnabled()
  })
})

describe('guarda de saída', () => {
  it('com a prévia carregada, um link interno abre o diálogo de descarte; sem arquivo, navega direto', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await user.click(screen.getByRole('link', { name: 'Ir para a lista' }))
    expect(await screen.findByText('Lista aberta')).toBeInTheDocument()
  })

  it('com a prévia carregada abre o diálogo', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('Sem FUP: escolha o arquivo do DBCorp para comparar preços.')
    await pick(user, 'Planilha de controles (.xlsx)')
    await screen.findByText('controles-sinteticos.xlsx')
    await user.click(screen.getByRole('link', { name: 'Ir para a lista' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('Descartar alterações?')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('Lista aberta')).toBeNull())
  })
})
