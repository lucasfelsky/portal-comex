// Lista /controle (C2): KPIs, filtros, busca, ordem, paginacao, estados e acesso so admin. Dados sinteticos.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

const mockListControls = vi.fn()
const mockUseAuth = vi.fn()
const mockDownload = vi.fn()
const mockCollect = vi.fn()

vi.mock('../../src/hooks/useAuth', () => ({ default: () => mockUseAuth() }))
vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/controlsRepository', () => ({
  listControls: (...args) => mockListControls(...args),
}))
vi.mock('../../src/features/controle/controlExcel', () => ({
  downloadControlsWorkbook: (...args) => mockDownload(...args),
  collectExportWarnings: (...args) => mockCollect(...args),
}))
vi.mock('../../src/services/processesRepository', () => ({
  listProcesses: vi.fn().mockResolvedValue([]),
}))

import ProtectedRoute from '../../src/components/ProtectedRoute'
import ControlListPage from '../../src/features/controle/ControlListPage'
import { makeControl } from './controlSynthetic'

const TODAY = '2026-11-25'

// 4 controles: A (andamento, aguardando embarque), B (andamento, em transito, DG, LCL), C (encerrado, aereo), D (previa).
function controls() {
  return [
    makeControl('proc-a', { processRef: 'TESTE ITAPOÁ 001-26' }),
    makeControl('proc-b', {
      processRef: 'TESTE NVT 002-26',
      kind: 'LCL',
      pod: 'NVT',
      dangerousGoods: false,
      draft: { oceanFreightPerCntrUsd: 1000, containers: 1, etd: '2026-11-20', eta: '2026-12-30', pod: 'NVT' },
    }),
    makeControl('proc-c', {
      processRef: 'TESTE AIR 003-26',
      kind: 'AEREO',
      pod: 'NAVEGANTES',
      status: 'historico',
      processId: null,
      draft: { oceanFreightPerCntrUsd: 1000, containers: 1, etd: '2026-10-01', eta: '2026-11-01', pod: 'NAVEGANTES' },
    }),
    makeControl('proc-d', { processRef: 'TESTE PREVIA 004-26', draft: { oceanFreightPerCntrUsd: 1000, containers: 1, pod: 'ITAPOA' } }),
  ]
}

function renderList(role = 'admin') {
  mockUseAuth.mockReturnValue({ isAuthenticated: true, hasAccess: true, isEmailVerified: true, loading: false, profile: { role } })
  return render(
    <MemoryRouter initialEntries={['/controle']}>
      <Routes>
        <Route path="/" element={<div>Painel inicial</div>} />
        <Route
          path="/controle"
          element={
            <ProtectedRoute requireRole="admin">
              <ControlListPage todayKey={TODAY} />
            </ProtectedRoute>
          }
        />
        <Route path="/controle/importar" element={<div>Tela de importação</div>} />
        <Route path="/controle/:controlId" element={<div>Detalhe aberto</div>} />
      </Routes>
    </MemoryRouter>
  )
}

async function renderLoaded() {
  const utils = renderList()
  await screen.findByRole('heading', { name: 'Controle' })
  await screen.findByText('Em andamento', { selector: '.ctl-kpi__l' })
  return utils
}

beforeEach(() => {
  vi.clearAllMocks()
  mockListControls.mockResolvedValue(controls())
})

describe('ControlListPage: conteudo', () => {
  it('cabecalho (sem frase de apoio), com "Importar planilha" (C4) e "Novo controle" (C3)', async () => {
    await renderLoaded()
    expect(screen.getByText('Chegadas', { selector: '.ctl-pghead__ey' })).toBeInTheDocument()
    expect(screen.queryByText(/Cada linha é um processo de Chegadas/)).toBeNull()
    expect(screen.getByRole('button', { name: /Importar planilha/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Novo controle/ })).toBeInTheDocument()
  })

  it('"Importar planilha" navega para /controle/importar (antes de "Novo controle")', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    const buttons = screen.getAllByRole('button', { name: /Importar planilha|Novo controle/ })
    expect(buttons.map((button) => button.textContent.trim())).toEqual(['Importar planilha', 'Novo controle'])
    await user.click(buttons[0])
    expect(await screen.findByText('Tela de importação')).toBeInTheDocument()
  })

  it('lista vazia: o estado vazio também oferece "Importar planilha"', async () => {
    mockListControls.mockResolvedValue([])
    renderList()
    expect(await screen.findByText('Nenhum controle ainda')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /Importar planilha/ })).toHaveLength(2)
  })

  it('KPIs: em andamento, kg liquidos, mercadoria e prazos na semana', async () => {
    await renderLoaded()
    const kpi = (label) => screen.getByText(label, { selector: '.ctl-kpi__l' }).parentElement
    expect(kpi('Em andamento')).toHaveTextContent('2')
    expect(kpi('Em andamento')).toHaveTextContent('de 4 controles')
    // 2 em andamento (A e B; D e previa) x 2.000 kg
    expect(kpi('Kg líquidos previstos')).toHaveTextContent('4.000')
    // 2 x R$ 25.000 = R$ 50.000 = 0,05 mi
    expect(kpi('Mercadoria prevista')).toHaveTextContent('R$ 0,05 mi')
    // Net/kg: A = 8.806 / 2.000 = 4,403; B (NVT) = 10.376 / 2.000 = 5,188; media ponderada = 4,7955
    expect(kpi('Mercadoria prevista')).toHaveTextContent('Net/kg médio R$ 4,80')
    // B (ETD 20/11): INV e seguro vencem em 27/11 (2 dias) = 2 pontos; A: BL em 06/12 (fora da semana)
    expect(kpi('Prazos na semana')).toHaveTextContent('2')
  })

  it('chips com contagem e linha com os valores do motor', async () => {
    await renderLoaded()
    expect(screen.getByRole('button', { name: /Em andamento\s*2/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /Prévia\s*1/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Encerrados\s*1/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Todos\s*4/ })).toBeInTheDocument()

    const row = screen.getByText('TESTE ITAPOÁ 001-26').closest('tr')
    expect(within(row).getByText('FCL')).toBeInTheDocument()
    expect(within(row).getByText('FOB')).toBeInTheDocument()
    expect(row).toHaveTextContent('2 / 2') // POs / itens
    expect(row).toHaveTextContent('Itapoá')
    expect(row).toHaveTextContent('11/03 → 20/04')
    expect(row).toHaveTextContent('2.000') // kg liquidos
    expect(row).toHaveTextContent('8.806') // custo operacional, 0 casas
    expect(row).toHaveTextContent('0,5000') // Adicional CFR (US$/kg, 4 casas): frete 1.000 ÷ 2.000 kg
    expect(screen.getByRole('columnheader', { name: 'Adicional CFR US$' })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: /Net\/kg op/ })).toBeNull()
    expect(within(row).getByText('Aguardando embarque')).toBeInTheDocument()
    expect(within(screen.getByText('TESTE NVT 002-26').closest('tr')).getByText('Em trânsito')).toBeInTheDocument()
  })

  it('ordem: por ETD crescente e sem ETD no fim; encerrados por ETD decrescente', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    const order = () => screen.getAllByRole('row').slice(1).map((row) => row.querySelector('b')?.textContent)
    expect(order()).toEqual(['TESTE NVT 002-26', 'TESTE ITAPOÁ 001-26'])
    await user.click(screen.getByRole('button', { name: /Todos/ }))
    expect(order()).toEqual(['TESTE AIR 003-26', 'TESTE NVT 002-26', 'TESTE ITAPOÁ 001-26', 'TESTE PREVIA 004-26'])
    await user.click(screen.getByRole('button', { name: /Encerrados/ }))
    expect(order()).toEqual(['TESTE AIR 003-26'])
  })
})

describe('ControlListPage: histórico já vinculado some', () => {
  it('o hist-* da aba que já tem controle vinculado não aparece nem conta; os outros históricos ficam', async () => {
    mockListControls.mockResolvedValue([
      makeControl('proc-a', { processRef: 'ALFA SEA 901-26', sheetName: 'ALFA SEA 901-26' }),
      makeControl('hist-alfa-sea-901-26', { processId: null, status: 'historico', processRef: 'ALFA SEA 901-26 (HIST)', sheetName: 'ALFA SEA 901-26' }),
      makeControl('hist-beta-sea-902-26', { processId: null, status: 'historico', processRef: 'BETA SEA 902-26 (HIST)', sheetName: 'BETA SEA 902-26' }),
    ])
    renderList()
    expect(await screen.findByText('de 2 controles')).toBeInTheDocument()
    expect(screen.queryByText('ALFA SEA 901-26 (HIST)')).toBeNull()
  })
})

// Previsão (Consolidada sem processo): chip com contador, selo, "previsto", sem prazos e fora dos KPIs (P10).
const prevision = (overrides = {}) =>
  makeControl('prev-con-cn-901-26', {
    processId: null,
    status: 'previsao',
    kind: 'CONSOLIDADO',
    incoterm: 'FOB',
    processRef: 'CON CN 901-26',
    sheetName: 'CON CN 901-26',
    pod: 'NAVEGANTES',
    draft: { etd: '2026-12-10', pod: 'NAVEGANTES' },
    ...overrides,
  })

describe('ControlListPage: Previsão', () => {
  it('o chip "Previsão" não aparece sem nenhuma Previsão', async () => {
    await renderLoaded()
    expect(screen.queryByRole('button', { name: /Previsão/ })).toBeNull()
  })

  it('com Previsão: chip com contador logo depois de "Todos"; a linha só aparece nele (e em Todos), com selo verde', async () => {
    const user = userEvent.setup()
    mockListControls.mockResolvedValue([...controls(), prevision()])
    await renderLoaded()
    const chips = screen.getAllByRole('button', { name: /^(Em andamento|Prévia|Encerrados|Todos|Previsão)\s*\d+$/ })
    expect(chips.map((chip) => chip.textContent.replace(/\d+$/, ''))).toEqual(['Em andamento', 'Prévia', 'Encerrados', 'Todos', 'Previsão'])
    expect(screen.getByRole('button', { name: /Previsão\s*1/ })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: /Todos\s*5/ })).toBeInTheDocument()
    expect(screen.queryByText('CON CN 901-26')).toBeNull() // o filtro inicial é "Em andamento"

    await user.click(screen.getByRole('button', { name: /Previsão\s*1/ }))
    const row = screen.getByText('CON CN 901-26').closest('tr')
    expect(within(row).getByText('Consolidado')).toHaveClass('ctl-badge--ok')
    const selo = within(row).getByText('Previsão')
    expect(selo).toHaveClass('ctl-badge', 'ctl-badge--ok')
    expect(screen.getAllByRole('row').slice(1)).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: /Todos/ }))
    expect(screen.getByText('CON CN 901-26')).toBeInTheDocument()
  })

  it('ETD da Previsão: "dd/mm previsto → –" e nenhum ponto de prazo', async () => {
    const user = userEvent.setup()
    mockListControls.mockResolvedValue([prevision()])
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: /Previsão\s*1/ }))
    const row = screen.getByText('CON CN 901-26').closest('tr')
    expect(row).toHaveTextContent('10/12 previsto → –')
    expect(within(row).getByText('previsto').tagName).toBe('SMALL')
    expect(within(row).getByText('previsto')).toHaveClass('ctl-muted')
    expect(row.querySelector('.ctl-dots')).toBeNull()
  })

  it('sem ETD previsto a célula mostra "– → –" (sem o "previsto")', async () => {
    const user = userEvent.setup()
    mockListControls.mockResolvedValue([prevision({ draft: { pod: 'NAVEGANTES' } })])
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: /Previsão\s*1/ }))
    const row = screen.getByText('CON CN 901-26').closest('tr')
    expect(row).toHaveTextContent('– → –')
    expect(row).not.toHaveTextContent('previsto')
  })

  it('fica fora dos KPIs (andamento, kg, mercadoria, prazos e o "de N controles")', async () => {
    mockListControls.mockResolvedValue([...controls(), prevision({ draft: { etd: '2026-11-26', pod: 'NAVEGANTES' } })])
    await renderLoaded()
    const kpi = (label) => screen.getByText(label, { selector: '.ctl-kpi__l' }).parentElement
    expect(kpi('Em andamento')).toHaveTextContent('2')
    expect(kpi('Em andamento')).toHaveTextContent('de 4 controles')
    expect(kpi('Kg líquidos previstos')).toHaveTextContent('4.000')
    expect(kpi('Mercadoria prevista')).toHaveTextContent('R$ 0,05 mi')
    expect(kpi('Prazos na semana')).toHaveTextContent('2')
  })

  it('a Previsão já vinculada (mesmo nome em controle com processo) some da lista e da contagem', async () => {
    mockListControls.mockResolvedValue([
      prevision(),
      makeControl('proc-con', { processRef: 'CON CN 901-26', sheetName: 'CON CN 901-26', kind: 'CONSOLIDADO' }),
      prevision({ id: 'prev-con-cn-902-26', processRef: 'CON CN 902-26', sheetName: 'CON CN 902-26', draft: { oceanFreightPerCntrUsd: 1000, containers: 1, etd: '2026-12-10', pod: 'NAVEGANTES' } }),
    ])
    const user = userEvent.setup()
    await renderLoaded()
    expect(screen.getByRole('button', { name: /Previsão\s*1/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Todos\s*2/ }))
    expect(screen.getAllByText('CON CN 901-26')).toHaveLength(1) // só o controle vinculado
    expect(screen.getByText('CON CN 902-26')).toBeInTheDocument()
  })

  it('Adicional CFR: "–" (sem negrito) enquanto a Previsão não tem frete; com frete mostra o valor; o vinculado sem frete segue 0,0000', async () => {
    const user = userEvent.setup()
    const noFreight = { draft: { etd: '2026-12-10', pod: 'NAVEGANTES' } }
    mockListControls.mockResolvedValue([
      prevision(noFreight),
      prevision({ id: 'prev-con-cn-902-26', processRef: 'CON CN 902-26', sheetName: 'CON CN 902-26', draft: { oceanFreightPerCntrUsd: 1000, containers: 1, etd: '2026-12-10', pod: 'NAVEGANTES' } }),
      makeControl('proc-z', { processRef: 'TESTE SEM FRETE 009-26', draft: { containers: 1, etd: '2026-11-20', eta: '2026-12-30', pod: 'ITAPOA' } }),
    ])
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: /Todos/ }))
    const cfrCell = (name) => screen.getByText(name).closest('tr').querySelectorAll('td')[7]
    expect(cfrCell('CON CN 901-26')).toHaveTextContent(/^–$/)
    expect(cfrCell('CON CN 901-26').querySelector('b')).toBeNull()
    expect(cfrCell('CON CN 902-26')).toHaveTextContent('0,5000')
    expect(cfrCell('CON CN 902-26').querySelector('b')).not.toBeNull()
    expect(cfrCell('TESTE SEM FRETE 009-26')).toHaveTextContent('0,0000')
  })

  it('a busca por nome vale para a Previsão', async () => {
    const user = userEvent.setup()
    mockListControls.mockResolvedValue([...controls(), prevision()])
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: /Todos/ }))
    await user.type(screen.getByRole('searchbox', { name: 'Buscar controle' }), 'con cn')
    expect(screen.getAllByRole('row').slice(1).map((row) => row.querySelector('b')?.textContent)).toEqual(['CON CN 901-26'])
  })
})

describe('ControlListPage: singular da contagem (polimento C7)', () => {
  it('KPI "Em andamento" com 1 controle: "de 1 controle" (e "de 4 controles" no plural)', async () => {
    mockListControls.mockResolvedValue([makeControl('proc-a', { processRef: 'TESTE ITAPOÁ 001-26' })])
    renderList()
    expect(await screen.findByText('de 1 controle')).toBeInTheDocument()
    expect(screen.queryByText('de 1 controles')).toBeNull()
  })

  it('com 4 controles: "de 4 controles"', async () => {
    await renderLoaded()
    expect(screen.getByText('de 4 controles')).toBeInTheDocument()
  })
})

describe('ControlListPage: filtros e busca', () => {
  it('chips trocam o grupo', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: /Encerrados/ }))
    expect(screen.getByText('TESTE AIR 003-26')).toBeInTheDocument()
    expect(screen.queryByText('TESTE ITAPOÁ 001-26')).toBeNull()
    expect(screen.getByText('Encerrado')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Prévia/ }))
    expect(screen.getByText('TESTE PREVIA 004-26')).toBeInTheDocument()
    expect(screen.getByText('Prévia, sem ETD')).toBeInTheDocument()
  })

  it('filtros de tipo e de porto', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: /Todos/ }))
    await user.selectOptions(screen.getByLabelText('Tipo'), 'AEREO')
    expect(screen.getAllByRole('row')).toHaveLength(2)
    expect(screen.getByText('TESTE AIR 003-26')).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('Tipo'), 'all')
    await user.selectOptions(screen.getByLabelText('Porto de destino'), 'Navegantes (NVT)')
    // NVT e NAVEGANTES entram juntos no mesmo porto: as 2 linhas Navegantes + o cabeçalho.
    expect(screen.getAllByRole('row')).toHaveLength(3)
    expect(screen.getByText('TESTE NVT 002-26')).toBeInTheDocument()
    expect(screen.getAllByRole('option', { name: 'Navegantes (NVT)' })).toHaveLength(1)
    // opcoes de porto com rotulos
    expect(screen.getByRole('option', { name: 'Navegantes (NVT)' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Itapoá' })).toBeInTheDocument()
  })

  it('busca sem acento: "itapoa" acha "Itapoá"', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: /Todos/ }))
    await user.type(screen.getByLabelText('Buscar controle'), 'itapoa')
    expect(screen.getByText('TESTE ITAPOÁ 001-26')).toBeInTheDocument()
    expect(screen.queryByText('TESTE NVT 002-26')).toBeNull()
  })

  it('filtro sem resultado mostra a linha vazia', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.type(screen.getByLabelText('Buscar controle'), 'zzz')
    expect(screen.getByText('Nenhum controle com esses filtros.')).toBeInTheDocument()
  })
})

describe('ControlListPage: paginacao e navegacao', () => {
  it('"Mostrar mais" de 12 em 12', async () => {
    const user = userEvent.setup()
    const many = Array.from({ length: 30 }, (_, index) =>
      makeControl(`proc-${index}`, { processRef: `TESTE LOTE ${String(index).padStart(3, '0')}-26` })
    )
    mockListControls.mockResolvedValue(many)
    renderList()
    await screen.findByText('TESTE LOTE 000-26')
    expect(screen.getAllByRole('row')).toHaveLength(13)
    await user.click(screen.getByRole('button', { name: 'Mostrar mais 12 de 18' }))
    expect(screen.getAllByRole('row')).toHaveLength(25)
    await user.click(screen.getByRole('button', { name: 'Mostrar mais 6 de 6' }))
    expect(screen.getAllByRole('row')).toHaveLength(31)
    expect(screen.queryByRole('button', { name: /Mostrar mais/ })).toBeNull()
  })

  it('a11y: a referencia e um link real; Enter abre e a linha nao vira 2o ponto de foco', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    const link = screen.getByRole('link', { name: 'TESTE ITAPOÁ 001-26' })
    expect(link).toHaveAttribute('href', '/controle/proc-a')
    expect(link.closest('tr')).not.toHaveAttribute('tabindex')
    link.focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByText('Detalhe aberto')).toBeInTheDocument()
  })

  it('clicar na linha abre o detalhe', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(screen.getByText('TESTE ITAPOÁ 001-26'))
    expect(await screen.findByText('Detalhe aberto')).toBeInTheDocument()
  })
})

describe('ControlListPage: exportar planilha (C6.2)', () => {
  beforeEach(() => {
    mockCollect.mockReturnValue([])
    mockDownload.mockResolvedValue('CONTROLES.xlsx')
  })

  it('o botão "Exportar planilha" fica no cabeçalho, antes de "Importar prazos"', async () => {
    await renderLoaded()
    const buttons = screen.getAllByRole('button', { name: /Exportar planilha|Importar prazos|Importar planilha|Novo controle/ })
    expect(buttons.map((button) => button.textContent.trim())).toEqual(['Exportar planilha', 'Importar prazos', 'Importar planilha', 'Novo controle'])
  })

  it('exporta só os controles do filtro atual, na ordem da lista, com o nome CONTROLES-AAAA-MM-DD.xlsx', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    // filtro padrão "Em andamento": A e B (o encerrado e a prévia ficam de fora)
    await user.click(screen.getByRole('button', { name: /Exportar planilha/ }))
    await waitFor(() => expect(mockDownload).toHaveBeenCalledTimes(1))
    const [controls, fileName] = mockDownload.mock.calls[0]
    expect(controls.map((control) => control.id)).toEqual(['proc-b', 'proc-a']) // a ordem da lista: ETD mais próximo primeiro
    expect(fileName).toBe('CONTROLES-2026-11-25.xlsx')

    // filtro "Encerrados": só o aéreo
    await user.click(screen.getByRole('button', { name: /Encerrados/ }))
    await user.click(screen.getByRole('button', { name: /Exportar planilha/ }))
    await waitFor(() => expect(mockDownload).toHaveBeenCalledTimes(2))
    expect(mockDownload.mock.calls[1][0].map((control) => control.id)).toEqual(['proc-c'])
  })

  it('respeita busca, tipo e porto', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: /Todos/ }))
    await user.type(screen.getByLabelText('Buscar controle'), 'itapoa')
    await user.click(screen.getByRole('button', { name: /Exportar planilha/ }))
    await waitFor(() => expect(mockDownload).toHaveBeenCalledTimes(1))
    expect(mockDownload.mock.calls[0][0].map((control) => control.id)).toEqual(['proc-a'])
    await user.clear(screen.getByLabelText('Buscar controle'))
    await user.selectOptions(screen.getByLabelText('Tipo'), 'AEREO')
    await user.click(screen.getByRole('button', { name: /Exportar planilha/ }))
    await waitFor(() => expect(mockDownload).toHaveBeenCalledTimes(2))
    expect(mockDownload.mock.calls[1][0].map((control) => control.id)).toEqual(['proc-c'])
  })

  it('exporta TODOS os do filtro, não só a página visível ("Mostrar mais")', async () => {
    const user = userEvent.setup()
    mockListControls.mockResolvedValue(Array.from({ length: 30 }, (_, index) => makeControl(`proc-${index}`, { processRef: `TESTE LOTE ${String(index).padStart(3, '0')}-26` })))
    renderList()
    await screen.findByText('TESTE LOTE 000-26')
    expect(screen.getAllByRole('row')).toHaveLength(13) // 12 na tela
    await user.click(screen.getByRole('button', { name: /Exportar planilha/ }))
    await waitFor(() => expect(mockDownload).toHaveBeenCalledTimes(1))
    expect(mockDownload.mock.calls[0][0]).toHaveLength(30)
  })

  it('mais de 300 controles no filtro: botão desabilitado com o motivo (o arquivo aceita 300 abas)', async () => {
    mockListControls.mockResolvedValue(Array.from({ length: 301 }, (_, index) => makeControl(`proc-${index}`, { processRef: `TESTE LOTE ${index}-26` })))
    renderList()
    await screen.findByText('TESTE LOTE 0-26')
    const button = screen.getByRole('button', { name: /Exportar planilha/ })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('title', 'O arquivo aceita até 300 abas e o filtro tem 301 controles: refine o filtro')
  })

  it('300 exatos ainda exporta; filtro vazio e carregamento deixam o botão desabilitado', async () => {
    const user = userEvent.setup()
    mockListControls.mockResolvedValue(Array.from({ length: 300 }, (_, index) => makeControl(`proc-${index}`, { processRef: `TESTE LOTE ${index}-26` })))
    renderList()
    expect(screen.getByRole('button', { name: /Exportar planilha/ })).toBeDisabled() // carregando
    await screen.findByText('TESTE LOTE 0-26')
    expect(screen.getByRole('button', { name: /Exportar planilha/ })).toBeEnabled()
    await user.type(screen.getByLabelText('Buscar controle'), 'zzz')
    expect(screen.getByRole('button', { name: /Exportar planilha/ })).toBeDisabled()
  })

  it('aviso agregado antes de baixar e "Baixar mesmo assim" baixa', async () => {
    const user = userEvent.setup()
    mockCollect.mockReturnValue([{ controlId: 'proc-a', processRef: 'TESTE ITAPOÁ 001-26', warnings: ['sem-packing-list'] }])
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: /Exportar planilha/ }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('1 controle tem aviso neste arquivo:')
    expect(mockDownload).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Baixar mesmo assim' }))
    await waitFor(() => expect(mockDownload).toHaveBeenCalledTimes(1))
  })

  it('erro ao gerar: error-banner "Não foi possível exportar a planilha"', async () => {
    const user = userEvent.setup()
    mockDownload.mockRejectedValueOnce(new Error('sem memória'))
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: /Exportar planilha/ }))
    expect(await screen.findByText(/Não foi possível exportar a planilha/)).toBeInTheDocument()
  })
})

describe('ControlListPage: estados', () => {
  it('carregando mostra o skeleton', () => {
    mockListControls.mockReturnValue(new Promise(() => {}))
    renderList()
    expect(screen.getByRole('status', { name: 'Carregando controles' })).toBeInTheDocument()
  })

  it('erro mostra a faixa e "Tentar de novo" recarrega', async () => {
    const user = userEvent.setup()
    mockListControls.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'permission-denied' }))
    renderList()
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar os controles')
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('TESTE ITAPOÁ 001-26')).toBeInTheDocument()
    expect(mockListControls).toHaveBeenCalledTimes(2)
  })

  it('colecao vazia mostra o estado vazio', async () => {
    mockListControls.mockResolvedValue([])
    renderList()
    expect(await screen.findByText('Nenhum controle ainda')).toBeInTheDocument()
    expect(screen.getByText('Os controles entram pela importação da planilha ou a partir de um processo de Chegadas.')).toBeInTheDocument()
  })

  it('perfil user e redirecionado para /', async () => {
    renderList('user')
    await waitFor(() => expect(screen.getByText('Painel inicial')).toBeInTheDocument())
    expect(mockListControls).not.toHaveBeenCalled()
  })
})

describe('ControlListPage: novo controle', () => {
  it('o botao abre o modal "Novo controle" na pergunta da modalidade (a lista ja leu 1 vez, para as datas; o modal le ao abrir)', async () => {
    const { listProcesses } = await import('../../src/services/processesRepository')
    const user = userEvent.setup()
    await renderLoaded()
    expect(listProcesses).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: /Novo controle/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Novo controle' })
    expect(within(dialog).getByText('Qual a modalidade do embarque?')).toBeInTheDocument()
    expect(within(dialog).getAllByRole('button').map((button) => button.textContent)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^FCL/), expect.stringMatching(/^LCL/), expect.stringMatching(/^Aéreo/), expect.stringMatching(/^Consolidada/)])
    )
    await waitFor(() => expect(listProcesses).toHaveBeenCalledTimes(2))
  })

  it('o modal usa os controles da lista: o processo que já tem controle não é oferecido', async () => {
    const { listProcesses } = await import('../../src/services/processesRepository')
    const user = userEvent.setup()
    await renderLoaded()
    listProcesses.mockResolvedValueOnce([
      { id: 'proc-a', name: 'TESTE ITAPOÁ 001-26', category: 'FCL', items: [] },
      { id: 'proc-z', name: 'TESTE LIVRE 009-26', category: 'FCL', items: [] },
    ])
    await user.click(screen.getByRole('button', { name: /Novo controle/ }))
    await user.click(await screen.findByRole('button', { name: /^FCL/ }))
    expect(await screen.findByRole('button', { name: 'Criar controle de TESTE LIVRE 009-26' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Criar controle de TESTE ITAPOÁ 001-26' })).toBeNull()
  })

  it('o botao fica desabilitado enquanto a lista carrega', async () => {
    mockListControls.mockReturnValue(new Promise(() => {}))
    renderList()
    expect(await screen.findByRole('button', { name: /Novo controle/ })).toBeDisabled()
  })
})

describe('ControlListPage: datas do processo e prazos (C5.4)', () => {
  const rowOf = (ref) => screen.getByText(ref).closest('tr')
  const dotsTitle = (ref) => rowOf(ref).querySelector('.ctl-dots')?.getAttribute('title') ?? ''

  it('ETD → ETA e pontos usam a data do PROCESSO quando ele a tem (o draft do controle fica para trás)', async () => {
    const { listProcesses } = await import('../../src/services/processesRepository')
    listProcesses.mockResolvedValueOnce([{ id: 'proc-a', name: 'TESTE ITAPOÁ 001-26', etd: '2026-12-01', eta: '2027-01-05' }])
    await renderLoaded()
    expect(rowOf('TESTE ITAPOÁ 001-26')).toHaveTextContent('01/12 → 05/01')
    expect(dotsTitle('TESTE ITAPOÁ 001-26')).toContain('BL: 30/11')
    expect(dotsTitle('TESTE ITAPOÁ 001-26')).toContain('INV: 08/12')
    // o outro controle (sem processo na lista) segue o draft
    expect(rowOf('TESTE NVT 002-26')).toHaveTextContent('20/11 → 30/12')
  })

  it('sem sobrescrita (P-C5-15): data-base gravada em doc antigo é ignorada, vale sempre o processo', async () => {
    const { listProcesses } = await import('../../src/services/processesRepository')
    listProcesses.mockResolvedValueOnce([{ id: 'proc-a', name: 'X', etd: '2026-12-01', eta: '2027-01-05' }])
    mockListControls.mockResolvedValue([makeControl('proc-a', { processRef: 'TESTE ITAPOÁ 001-26', deadlines: { base: { etd: { date: '2026-12-20', source: 'manual' } } } })])
    await renderLoaded()
    expect(rowOf('TESTE ITAPOÁ 001-26')).toHaveTextContent('01/12 → 05/01')
    expect(rowOf('TESTE ITAPOÁ 001-26')).not.toHaveTextContent('20/12')
    expect(dotsTitle('TESTE ITAPOÁ 001-26')).toContain('BL: 30/11')
  })

  it('controle antigo sem registro (P-C5-14): ETD há mais de 21 dias NUNCA vira concluído; em andamento fica vermelho, encerrado fica "sem registro"', async () => {
    const { listProcesses } = await import('../../src/services/processesRepository')
    listProcesses.mockResolvedValueOnce([
      { id: 'proc-a', name: 'X', etd: '2026-10-01', eta: '2026-12-20' }, // em andamento, prazos vencidos
      { id: 'proc-b', name: 'Y', etd: '2026-09-01', eta: '2026-10-05' }, // encerrado há mais de 30 dias
    ])
    mockListControls.mockResolvedValue([
      makeControl('proc-a', { processRef: 'TESTE ANDAMENTO 010-26' }),
      makeControl('proc-b', { processRef: 'TESTE ENCERRADO 011-26', deadlines: { cargoReport: { doneAt: '2026-09-20' } } }),
    ])
    await renderLoaded()
    const dotClasses = (ref) => [...rowOf(ref).querySelectorAll('.ctl-dots i')].map((dot) => dot.className)
    expect(dotClasses('TESTE ANDAMENTO 010-26')).toEqual(['late', 'late', 'late', 'late'])
    expect(dotClasses('TESTE ENCERRADO 011-26')).toEqual(['norecord', 'norecord', 'norecord', 'done'])
    expect(dotsTitle('TESTE ENCERRADO 011-26')).toContain('BL: 31/08 (sem registro)')
    expect(dotsTitle('TESTE ENCERRADO 011-26')).toMatch(/REL: 15\/09$/)
    expect(screen.getByText(/cinza claro = sem registro/)).toBeInTheDocument()
  })

  it('falha ao ler os processos: usa o draft e a lista abre normalmente', async () => {
    const { listProcesses } = await import('../../src/services/processesRepository')
    listProcesses.mockRejectedValueOnce(new Error('offline'))
    await renderLoaded()
    expect(rowOf('TESTE ITAPOÁ 001-26')).toHaveTextContent('11/03 → 20/04')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('prazo concluído ou "não se aplica" não conta em "Prazos na semana"', async () => {
    mockListControls.mockResolvedValue([
      makeControl('proc-b', {
        processRef: 'TESTE NVT 002-26',
        draft: { oceanFreightPerCntrUsd: 1000, containers: 1, etd: '2026-11-20', eta: '2026-12-30', pod: 'NVT' },
        deadlines: { invPck: { doneAt: '2026-11-25' }, insuranceDocs: { notApplicable: true } },
      }),
    ])
    await renderLoaded()
    expect(screen.getByText('Prazos na semana', { selector: '.ctl-kpi__l' }).parentElement).toHaveTextContent('0')
  })

  it('o botão "Importar prazos" fica no cabeçalho, antes de "Importar planilha"', async () => {
    await renderLoaded()
    const buttons = screen.getAllByRole('button', { name: /Importar prazos|Importar planilha|Novo controle/ })
    expect(buttons.map((button) => button.textContent.trim())).toEqual(['Importar prazos', 'Importar planilha', 'Novo controle'])
  })
})
