// Detalhe /controle/:controlId (C2): abas, valores do caso-base, selos, cards de armazenagem, Atualizar PTAX e estados.
// Dados sinteticos (caso-base do motor: operacional 8806, Net/kg 4,403, tributos 5537,5).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

const mockGetControl = vi.fn()
const mockResolvePtax = vi.fn()
const mockUpdatePtax = vi.fn()
const mockUseAuth = vi.fn()
const mockUpdateDeadlines = vi.fn()
const mockListHistory = vi.fn()
const mockListProcesses = vi.fn()
const mockListDocuments = vi.fn()

vi.mock('../../src/hooks/useAuth', () => ({ default: () => mockUseAuth() }))
vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/controlsRepository', () => ({
  CONTROL_REVISION_CONFLICT_CODE: 'control/revision-conflict',
  getControl: (...args) => mockGetControl(...args),
  resolvePtax: (...args) => mockResolvePtax(...args),
  updateControlPtax: (...args) => mockUpdatePtax(...args),
  updateControlDeadlines: (...args) => mockUpdateDeadlines(...args),
  listControlHistory: (...args) => mockListHistory(...args),
}))
vi.mock('../../src/services/processesRepository', () => ({ listProcesses: (...args) => mockListProcesses(...args) }))
vi.mock('../../src/services/processDocumentsRepository', () => ({ listProcessDocuments: (...args) => mockListDocuments(...args) }))

import ControlDetailPage from '../../src/features/controle/ControlDetailPage'
import { makeControl } from './controlSynthetic'

const PROFILE = { uid: 'admin-1', name: 'Admin', role: 'admin' }

function ProcessProbe() {
  const location = useLocation()
  return <div data-testid="processos">{JSON.stringify(location.state)}</div>
}

function renderDetail(url = '/controle/proc-a') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/controle" element={<div>Lista aberta</div>} />
        <Route path="/processos" element={<ProcessProbe />} />
        <Route path="/controle/:controlId" element={<ControlDetailPage />} />
      </Routes>
    </MemoryRouter>
  )
}

async function renderLoaded(url) {
  const utils = renderDetail(url)
  await screen.findByRole('tablist')
  return utils
}

const kpi = (label) => screen.getByText(label, { selector: '.ctl-kpi__l' }).parentElement

beforeEach(() => {
  vi.clearAllMocks()
  mockUseAuth.mockReturnValue({ profile: PROFILE })
  mockGetControl.mockResolvedValue(makeControl('proc-a'))
  mockUpdateDeadlines.mockResolvedValue({ revision: 4 })
  mockListHistory.mockResolvedValue([])
  mockListProcesses.mockResolvedValue([])
  mockListDocuments.mockResolvedValue([])
})

describe('cabecalho', () => {
  it('referencia, metas, PTAX e datas', async () => {
    await renderLoaded()
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('ACME TESTE 001-26')
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('FCL')
    expect(screen.getByText('FOB')).toBeInTheDocument()
    expect(screen.getByText('Itapoá')).toBeInTheDocument()
    expect(screen.getByText('2 POs · 2 itens')).toBeInTheDocument()
    expect(screen.getByText('1 contêiner')).toBeInTheDocument()
    expect(screen.queryByText('Carga perigosa')).toBeNull()
    // PTAX 5 + 10% = 5,5; origem Banco Central, 24/11
    const box = screen.getByText('PTAX da previsão').parentElement
    expect(box).toHaveTextContent('5,0000')
    expect(screen.getByRole('tooltip')).toHaveTextContent('Com +10% de margem = 5,5000 · Banco Central, 24/11')
    expect(screen.getByText('DDL').nextSibling).toHaveTextContent('04/03/2030')
    expect(screen.getByText('ETD').nextSibling).toHaveTextContent('11/03/2030')
    expect(screen.getByText('ETA').nextSibling).toHaveTextContent('20/04/2030')
    expect(screen.getByText('Trânsito').nextSibling).toHaveTextContent('40 dias')
  })

  it('trilha com links para Chegadas e Controle', async () => {
    await renderLoaded()
    expect(screen.getByRole('link', { name: 'Chegadas' })).toHaveAttribute('href', '/processos')
    expect(screen.getByRole('link', { name: 'Controle' })).toHaveAttribute('href', '/controle')
  })

  it('origem do PTAX: planilha e digitado', async () => {
    mockGetControl.mockResolvedValue(makeControl('proc-a', { ptax: { rate: 5, source: 'planilha', marginPct: 10 } }))
    const { unmount } = await renderLoaded()
    expect(screen.getByRole('tooltip')).toHaveTextContent('Com +10% de margem = 5,5000 · planilha')
    unmount()
    mockGetControl.mockResolvedValue(makeControl('proc-a', { ptax: { rate: 5, source: 'manual', marginPct: 10 } }))
    await renderLoaded()
    expect(screen.getByRole('tooltip')).toHaveTextContent('· digitado')
  })

  it('carga perigosa mostra o selo', async () => {
    mockGetControl.mockResolvedValue(makeControl('proc-a', { dangerousGoods: true }))
    await renderLoaded()
    expect(screen.getByText('Carga perigosa')).toBeInTheDocument()
  })
})

describe('controle vinculado e histórico seguem como antes (sem os deltas da Previsão)', () => {
  it('vinculado: sem selo "Previsão", sem banner, ETD completo, "Prazos e lavagem" livre', async () => {
    await renderLoaded()
    expect(within(screen.getByRole('heading', { level: 2 })).queryByText('Previsão')).toBeNull()
    expect(screen.queryByText(/Este controle ainda não tem processo/)).toBeNull()
    expect(screen.queryByText('previsto')).toBeNull()
    expect(screen.getByText('ETD').nextSibling).toHaveTextContent(/^11\/03\/2030$/)
    const tab = screen.getByRole('tab', { name: 'Prazos e lavagem' })
    expect(tab).toBeEnabled()
    expect(tab).not.toHaveAttribute('title')
    expect(tab.querySelector('svg')).toBeNull()
    expect(screen.queryByLabelText('ETD previsto')).toBeNull()
  })

  it('histórico: mesmas garantias e a aba de prazos continua livre', async () => {
    mockGetControl.mockResolvedValue(makeControl('hist-x', { status: 'historico', processId: null }))
    await renderLoaded('/controle/hist-x')
    expect(within(screen.getByRole('heading', { level: 2 })).queryByText('Previsão')).toBeNull()
    expect(screen.queryByText(/Este controle ainda não tem processo/)).toBeNull()
    expect(screen.getByText('Histórico · somente leitura')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Prazos e lavagem' })).toBeEnabled()
    expect(screen.getByText('FOB')).toBeInTheDocument()
  })

  it('as setas passam por "Prazos e lavagem" no controle vinculado', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(screen.getByRole('tab', { name: 'Custos operacionais' }))
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Prazos e lavagem' })).toHaveAttribute('aria-selected', 'true')
  })
})

describe('cabeçalho: pop-up do PTAX com margem', () => {
  it('a conta da margem não fica visível na faixa: abre ao passar o mouse, ao focar e ao tocar; Esc fecha', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    const value = screen.getByRole('button', { name: '5,0000' })
    const tip = screen.getByRole('tooltip')
    expect(value).toHaveAttribute('aria-describedby', tip.id)
    expect(tip).not.toHaveClass('ctl-hint__tip--open')
    await user.hover(value)
    expect(tip).toHaveClass('ctl-hint__tip--open')
    await user.unhover(value)
    expect(tip).not.toHaveClass('ctl-hint__tip--open')
    await user.click(value)
    expect(tip).toHaveClass('ctl-hint__tip--open')
    await user.keyboard('{Escape}')
    expect(tip).not.toHaveClass('ctl-hint__tip--open')
  })
})

describe('cabeçalho: PTAX na faixa de datas, exportar na lateral', () => {
  it('o PTAX da previsão fica na mesma faixa de DDL/ETD/ETA/Trânsito; "Exportar .xlsx" fica na lateral do cabeçalho e "Atualizar PTAX" dentro do bloco do PTAX', async () => {
    await renderLoaded()
    const exportButton = screen.getByRole('button', { name: /Exportar \.xlsx/ })
    expect(exportButton.closest('.ctl-ptax')).toBeNull()
    expect(exportButton.closest('.ctl-facts')).toBeNull()
    expect(exportButton.closest('.ctl-hdr__export')).not.toBeNull()
    const ptaxLabel = screen.getByText('PTAX da previsão')
    expect(ptaxLabel.closest('.ctl-facts')).not.toBeNull()
    expect(ptaxLabel.closest('.ctl-hdr__side')).toBeNull()
    expect(screen.getByRole('button', { name: 'Atualizar PTAX' }).closest('.ctl-ptax')).not.toBeNull()
  })
})

describe('singular e plural da contagem (polimento C7)', () => {
  it('1 PO e 1 item: "1 PO · 1 item" no cabeçalho e "Total · 1 item" na aba Itens e custos', async () => {
    const one = makeControl('proc-a', { items: [makeControl('proc-a').items[0]] })
    mockGetControl.mockResolvedValue(one)
    await renderLoaded('/controle/proc-a?aba=itens')
    expect(screen.getByText('1 PO · 1 item')).toBeInTheDocument()
    expect(screen.getByText('Total · 1 item')).toBeInTheDocument()
    expect(screen.queryByText(/1 POs|1 itens/)).toBeNull()
  })

  it('trânsito de 1 dia: "1 dia"', async () => {
    mockGetControl.mockResolvedValue(makeControl('proc-a', { draft: { ...makeControl('proc-a').draft, etd: '2030-03-11', eta: '2030-03-12' } }))
    await renderLoaded()
    expect(screen.getByText('1 dia')).toBeInTheDocument()
  })
})

describe('abas', () => {
  it('6 abas na ordem do mock-up (a 5ª é Prazos e lavagem, a 6ª Histórico) e Resumo ativa por padrao', async () => {
    await renderLoaded()
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Resumo', 'Itens e custos', 'Draft', 'Custos operacionais', 'Prazos e lavagem', 'Histórico'])
    expect(screen.getByRole('tab', { name: 'Resumo' })).toHaveAttribute('aria-selected', 'true')
  })

  it('?aba= abre a aba pedida e clicar troca', async () => {
    const user = userEvent.setup()
    await renderLoaded('/controle/proc-a?aba=custos')
    expect(screen.getByRole('tab', { name: 'Custos operacionais' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Armazenagem Itapoá')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Itens e custos' }))
    expect(screen.getByRole('tab', { name: 'Itens e custos' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Total · 2 itens')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Resumo' }))
    expect(screen.getByText('Net/kg operacional', { selector: '.ctl-kpi__l' })).toBeInTheDocument()
  })

  it('a11y: aria-controls, tabpanel rotulado pela aba ativa e foco so na aba selecionada', async () => {
    await renderLoaded()
    const resumo = screen.getByRole('tab', { name: 'Resumo' })
    expect(resumo).toHaveAttribute('aria-controls', 'ctl-tabpanel')
    expect(resumo).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('tab', { name: 'Itens e custos' })).toHaveAttribute('tabindex', '-1')
    const panel = screen.getByRole('tabpanel')
    expect(panel).toHaveAttribute('id', 'ctl-tabpanel')
    expect(panel).toHaveAttribute('aria-labelledby', resumo.id)
    expect(screen.getByRole('tabpanel', { name: 'Resumo' })).toBe(panel)
  })

  it('setas esquerda/direita, Home e End trocam e focam a aba', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    screen.getByRole('tab', { name: 'Resumo' }).focus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Itens e custos' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Itens e custos' })).toHaveFocus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Draft' })).toHaveFocus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Custos operacionais' })).toHaveFocus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Prazos e lavagem' })).toHaveFocus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Histórico' })).toHaveFocus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Resumo' })).toHaveFocus()
    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('tab', { name: 'Histórico' })).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{Home}')
    expect(screen.getByRole('tab', { name: 'Resumo' })).toHaveFocus()
    await user.keyboard('{End}')
    expect(screen.getByRole('tab', { name: 'Histórico' })).toHaveFocus()
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'ctl-tab-hist')
  })

  it('aba invalida cai no Resumo', async () => {
    await renderLoaded('/controle/proc-a?aba=lixo')
    expect(screen.getByRole('tab', { name: 'Resumo' })).toHaveAttribute('aria-selected', 'true')
  })
})

describe('Resumo', () => {
  it('KPIs do caso-base', async () => {
    await renderLoaded()
    expect(kpi('Net/kg operacional')).toHaveTextContent('R$ 4,40')
    expect(kpi('Net/kg operacional')).toHaveTextContent('US$ 0,881 por kg')
    expect(kpi('Mercadoria')).toHaveTextContent('US$ 5.000,00')
    expect(kpi('Mercadoria')).toHaveTextContent('R$ 25.000,00 no PTAX')
    expect(kpi('Custo operacional')).toHaveTextContent('R$ 8.806,00')
    expect(kpi('Custo operacional')).toHaveTextContent('2.000 kg líquidos')
    expect(screen.queryByText('Tributos', { selector: '.ctl-kpi__l' })).toBeNull()
  })

  it('barra, legenda e formula', async () => {
    await renderLoaded()
    expect(screen.getByRole('img', { name: 'Composição do custo operacional' })).toBeInTheDocument()
    expect(screen.getByText('AFRMM + taxa do CE').parentElement).toHaveTextContent('R$ 520,00 · 5,9%')
    expect(screen.getByText('Agente (inclui frete)').parentElement).toHaveTextContent('R$ 6.536,00 · 74,2%')
    expect(screen.getByText('Armazenagem').parentElement).toHaveTextContent('R$ 650,00 · 7,4%')
    expect(screen.getByText('Despachante').parentElement).toHaveTextContent('R$ 1.100,00 · 12,5%')
    expect(screen.getByText('net/kg do item = preço × PTAX + 4,4030 + (II ÷ quantidade)')).toBeInTheDocument()
  })

  it('tributos com os percentuais do snapshot', async () => {
    await renderLoaded()
    const card = screen.getByText('Tributos', { selector: 'h3' }).closest('.ctl-card')
    expect(within(card).getByText('II').nextSibling).toHaveTextContent('1.250,00')
    expect(within(card).getByText('IPI').nextSibling).toHaveTextContent('687,50')
    expect(within(card).getByText('PIS 2,00%').nextSibling).toHaveTextContent('600,00')
    expect(within(card).getByText('COFINS 10,00%').nextSibling).toHaveTextContent('3.000,00')
    expect(card).toHaveTextContent('5.537,50')
  })
})

describe('Itens e custos', () => {
  // A tabela de leitura (selos, rodapé, "–") é a do controle histórico: o controle em andamento abre como grade editável (controlItemsEdit).
  it('tabela com os itens, rodape e selos de menor e maior Net/kg', async () => {
    mockGetControl.mockResolvedValue(makeControl('proc-a', { status: 'historico', processId: null }))
    await renderLoaded('/controle/proc-a?aba=itens')
    const rows = screen.getAllByRole('row')
    // cabecalho + 2 itens + rodape
    expect(rows).toHaveLength(4)
    const first = rows[1]
    expect(first).toHaveTextContent('PO-A')
    expect(first).toHaveTextContent('pedido 1001')
    expect(first).toHaveTextContent('SQ-A')
    expect(first).toHaveTextContent('5,00%') // IPI
    expect(first).toHaveTextContent('10,00%') // II
    expect(first).toHaveTextContent('1.000') // kg
    expect(first).toHaveTextContent('2.000,00') // T.FOB
    expect(first).toHaveTextContent('2.500,00') // T.CFR
    expect(first).toHaveTextContent('1.250,00') // II R$
    expect(first).toHaveTextContent('687,50') // IPI R$
    expect(within(first).getByText('15,65').className).toMatch(/ctl-badge--ok/)
    expect(within(rows[2]).getByText('19,40').className).toMatch(/ctl-badge--danger/)
    const footer = rows[3]
    expect(footer).toHaveTextContent('Total · 2 itens')
    expect(footer).toHaveTextContent('2.000') // kg
    expect(footer).toHaveTextContent('5.000,00') // T.FOB
    expect(footer).toHaveTextContent('6.000,00') // T.CFR
  })

  it('legenda de origem e nota do mock-up', async () => {
    await renderLoaded('/controle/proc-a?aba=itens')
    expect(screen.getByText('Planilha')).toBeInTheDocument()
    expect(screen.getByText('Calculado')).toBeInTheDocument()
    expect(
      screen.getByText('Selo verde = menor Net/kg, vermelho = maior. Colunas de preço e imposto só aparecem para quem tem acesso ao Controle.')
    ).toBeInTheDocument()
  })

  it('item sem valor comercial mostra "–" com a explicacao', async () => {
    const control = makeControl('proc-a', { status: 'historico', processId: null })
    control.items.push({ id: 'x', order: 2, po: 'PO-X', sqCode: 'SQ-X', description: 'Amostra', ncm: '1', qtyKg: 100, priceUsd: 0, iiPct: 0, ipiPct: 0, source: 'planilha', excludedFromCost: true })
    mockGetControl.mockResolvedValue(control)
    await renderLoaded('/controle/proc-a?aba=itens')
    const row = screen.getByText('PO-X').closest('tr')
    expect(within(row).getAllByTitle('Sem valor comercial na planilha')).toHaveLength(4)
  })
})

describe('Custos operacionais', () => {
  it('linhas com valor, seguro Estimado, IOF, total e linhas zeradas', async () => {
    await renderLoaded('/controle/proc-a?aba=custos')
    expect(screen.getByText('US$ × PTAX+10% (5,5000)')).toBeInTheDocument()
    const rows = screen.getAllByRole('row')
    const text = rows.map((row) => row.textContent)
    expect(text.some((line) => line.includes('Frete marítimo') && line.includes('1.000,00') && line.includes('5.500,00'))).toBe(true)
    expect(text.some((line) => line.includes('ISPS (destino)') && line.includes('100,00') && line.includes('550,00'))).toBe(true)
    expect(text.some((line) => line.includes('Liberação do BL (destino)') && line.includes('200,00'))).toBe(true)
    const insurance = rows.find((row) => row.textContent.includes('Seguro internacional'))
    expect(insurance).toHaveTextContent('Estimado')
    expect(insurance).toHaveTextContent('0,10%')
    expect(insurance).toHaveTextContent('165,00')
    expect(text.some((line) => line.includes('IOF (3,5%)') && line.includes('22,00') && line.includes('121,00'))).toBe(true)
    expect(text.some((line) => line.startsWith('Total') && line.includes('6.536,00'))).toBe(true)
    // so as linhas com R$ > 0: a zerada ("Desova") fica fora da tabela e entra no paragrafo
    expect(text.some((line) => line.includes('Desova'))).toBe(false)
    expect(screen.getByText('1 linha sem valor neste processo: Desova.')).toBeInTheDocument()
  })

  it('linha com valor negativo (desconto) aparece na tabela e nao conta como "sem valor"', async () => {
    const control = makeControl('proc-a')
    control.operationalCosts.splice(2, 0, { key: 'desconto', label: 'DISCOUNT', currency: 'BRL', basis: 'shipment', value: -50 })
    mockGetControl.mockResolvedValue(control)
    await renderLoaded('/controle/proc-a?aba=custos')
    const row = screen.getAllByRole('row').find((item) => item.textContent.includes('DISCOUNT'))
    expect(row).toHaveTextContent('-50,00')
    // total do caso-base 6.536,00 menos 50,00
    expect(screen.getAllByRole('row').some((item) => item.textContent.startsWith('Total') && item.textContent.includes('6.486,00'))).toBe(true)
    expect(screen.getByText('1 linha sem valor neste processo: Desova.')).toBeInTheDocument()
  })

  it('seguro Negociado: valor com a marca e selo', async () => {
    mockGetControl.mockResolvedValue(makeControl('proc-a', { insurance: { mode: 'manual', valueUsd: 40 } }))
    await renderLoaded('/controle/proc-a?aba=custos')
    const insurance = screen.getAllByRole('row').find((row) => row.textContent.includes('Seguro internacional'))
    expect(insurance).toHaveTextContent('Negociado')
    expect(insurance).toHaveTextContent('40,00 ✎')
    expect(insurance).toHaveTextContent('220,00')
  })

  it('Itapoa: armazenagem, retirada, pesagem e minimo aplicado', async () => {
    await renderLoaded('/controle/proc-a?aba=custos')
    const card = screen.getByText('Armazenagem Itapoá', { exact: false, selector: 'h3' }).closest('.ctl-card')
    expect(card).toHaveTextContent('1º período, 5 dias')
    expect(card).toHaveTextContent('Armazenagem (% do CIF) · 1% do CIF · mínimo aplicado')
    expect(card).toHaveTextContent('500,00')
    expect(card).toHaveTextContent('Retirada de contêiner · 1 contêiner × 100,00')
    expect(card).toHaveTextContent('Pesagem · 1 contêiner × 50,00')
    expect(card).toHaveTextContent('650,00')
  })

  it('Itapoa DG usa o titulo "carga perigosa"', async () => {
    mockGetControl.mockResolvedValue(makeControl('proc-a', { dangerousGoods: true }))
    await renderLoaded('/controle/proc-a?aba=custos')
    expect(screen.getByText('Armazenagem Itapoá, carga perigosa', { exact: false, selector: 'h3' })).toBeInTheDocument()
  })

  it('NVT: 9 linhas com os rotulos da C1, fator IMO e total', async () => {
    mockGetControl.mockResolvedValue(makeControl('proc-a', { kind: 'LCL', pod: 'NVT', dangerousGoods: true }))
    await renderLoaded('/controle/proc-a?aba=custos')
    const card = screen.getByText('Armazenagem NVT · Barra do Rio', { exact: false, selector: 'h3' }).closest('.ctl-card')
    expect(card).toHaveTextContent('1º período, 10 dias')
    for (const label of [
      'Armazenagem (% do CIF)',
      'Seguro de armazenagem (% CIF)',
      'Zona primária (R$)',
      'Taxa administrativa por HBL (R$)',
      'Pesagem IN e OUT por HBL (R$)',
      'Carregamento LCL por HBL (R$)',
      'Devolução e lavagem de vazio (R$)',
      'Picking por pallet (R$)',
      'Lavagem por HBL (R$)',
    ]) {
      expect(within(card).getByText(label)).toBeInTheDocument()
    }
    // 2220 x 2,5 = 5550; o acrescimo da carga IMO = 3330
    expect(card).toHaveTextContent('Carga IMO · × fator 2,5')
    expect(card).toHaveTextContent('3.330,00')
    expect(card).toHaveTextContent('5.550,00')
  })

  it('AFRMM e despachante com os valores do snapshot', async () => {
    await renderLoaded('/controle/proc-a?aba=custos')
    const card = screen.getByText('AFRMM e despachante').closest('.ctl-card')
    expect(card).toHaveTextContent('AFRMM 10% do frete')
    expect(card).toHaveTextContent('500,00')
    expect(card).toHaveTextContent('Taxa de utilização do CE')
    expect(card).toHaveTextContent('20,00')
    expect(card).toHaveTextContent('Honorário de importação')
    expect(card).toHaveTextContent('1.000,00')
    expect(card).toHaveTextContent('Siscomex (mínimo)')
    expect(card).toHaveTextContent('100,00')
  })
})

describe('Atualizar PTAX', () => {
  it('presente em controle nao historico: resolvePtax + updateControlPtax com a revisao', async () => {
    const user = userEvent.setup()
    mockResolvePtax.mockResolvedValue({ rate: 5.5, quotedAt: '2026-11-27 13:00', source: 'bcb' })
    mockUpdatePtax.mockResolvedValue({ revision: 4 })
    await renderLoaded()
    mockGetControl.mockResolvedValue(makeControl('proc-a', { revision: 4, ptax: { rate: 5.5, quotedAt: '2026-11-27 13:00', source: 'bcb', marginPct: 10 } }))

    await user.click(screen.getByRole('button', { name: 'Atualizar PTAX' }))

    await waitFor(() => expect(mockUpdatePtax).toHaveBeenCalledTimes(1))
    expect(mockUpdatePtax).toHaveBeenCalledWith(
      'proc-a',
      { rate: 5.5, quotedAt: '2026-11-27 13:00', source: 'bcb', marginPct: 10 },
      { expectedRevision: 3 },
      PROFILE
    )
    expect(await screen.findByText('PTAX atualizado.')).toBeInTheDocument()
    expect(screen.getByText('PTAX da previsão').parentElement).toHaveTextContent('5,5000')
    expect(screen.getByText('PTAX da previsão').parentElement).toHaveTextContent('Banco Central, 27/11')
  })

  it('o histórico tem o botão "Vincular a um processo"; o controle vinculado não', async () => {
    mockGetControl.mockResolvedValue(makeControl('hist-x', { status: 'historico', processId: null }))
    const { unmount } = await renderLoaded('/controle/hist-x')
    expect(screen.getByRole('button', { name: /Vincular a um processo/ })).toBeInTheDocument()
    unmount()
    mockGetControl.mockResolvedValue(makeControl('proc-a'))
    await renderLoaded()
    expect(screen.queryByRole('button', { name: /Vincular a um processo/ })).toBeNull()
  })

  it('ausente em controle historico, que mostra o selo somente leitura', async () => {
    mockGetControl.mockResolvedValue(makeControl('hist-x', { status: 'historico', processId: null }))
    await renderLoaded('/controle/hist-x')
    expect(screen.queryByRole('button', { name: 'Atualizar PTAX' })).toBeNull()
    expect(screen.getByText('Histórico · somente leitura')).toBeInTheDocument()
  })

  it('durante a chamada o botao fica desabilitado', async () => {
    const user = userEvent.setup()
    let release
    mockResolvePtax.mockReturnValue(new Promise((resolve) => { release = resolve }))
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: 'Atualizar PTAX' }))
    expect(screen.getByRole('button', { name: 'Atualizando…' })).toBeDisabled()
    release({ rate: 5, quotedAt: null, source: 'bcb' })
    mockUpdatePtax.mockResolvedValue({ revision: 4 })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Atualizar PTAX' })).toBeEnabled())
  })

  it('conflito de revisao mostra a mensagem pedida', async () => {
    const user = userEvent.setup()
    mockResolvePtax.mockResolvedValue({ rate: 5, quotedAt: null, source: 'bcb' })
    mockUpdatePtax.mockRejectedValue(Object.assign(new Error('x'), { code: 'control/revision-conflict' }))
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: 'Atualizar PTAX' }))
    expect(await screen.findByText('O controle mudou em outra sessão. Recarregue.')).toBeInTheDocument()
  })

  it('PTAX de compra indisponivel mostra erro amigavel', async () => {
    const user = userEvent.setup()
    mockResolvePtax.mockRejectedValue(Object.assign(new Error('x'), { code: 'unavailable' }))
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: 'Atualizar PTAX' }))
    expect(await screen.findByText(/Não foi possível atualizar o PTAX/)).toBeInTheDocument()
    expect(mockUpdatePtax).not.toHaveBeenCalled()
  })
})

describe('avisos e estados', () => {
  it('sem packing list: aviso em portugues e Net/kg nao calculado', async () => {
    mockGetControl.mockResolvedValue(makeControl('proc-a', { packingList: [] }))
    await renderLoaded()
    expect(screen.getByRole('alert')).toHaveTextContent('Sem packing list: o Net/kg não pode ser calculado.')
    expect(kpi('Net/kg operacional')).toHaveTextContent('–')
  })

  it('tarifa ausente e vigencia anterior', async () => {
    const control = makeControl('proc-a')
    control.tariffs = { ...control.tariffs }
    delete control.tariffs.itapoa
    mockGetControl.mockResolvedValue(control)
    await renderLoaded()
    expect(screen.getByRole('alert')).toHaveTextContent('Tarifa Itapoá ausente.')
  })

  it('carregando mostra o skeleton', () => {
    mockGetControl.mockReturnValue(new Promise(() => {}))
    renderDetail()
    expect(screen.getByRole('status', { name: 'Carregando controle' })).toBeInTheDocument()
  })

  it('controle nao encontrado com link de volta', async () => {
    mockGetControl.mockResolvedValue(null)
    renderDetail('/controle/nao-existe')
    expect(await screen.findByText('Controle não encontrado')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Voltar para Controle' })).toHaveAttribute('href', '/controle')
    expect(mockGetControl).toHaveBeenCalledWith('nao-existe')
  })

  it('erro mostra a faixa e "Tentar de novo" recarrega', async () => {
    const user = userEvent.setup()
    mockGetControl.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'permission-denied' }))
    renderDetail()
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível abrir o controle')
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('tablist')).toBeInTheDocument()
    expect(mockGetControl).toHaveBeenCalledTimes(2)
  })

  it('o id da URL vai so para getControl, sem virar HTML', async () => {
    mockGetControl.mockResolvedValue(null)
    renderDetail('/controle/%3Cimg%20src%3Dx%3E')
    await screen.findByText('Controle não encontrado')
    expect(document.querySelector('img')).toBeNull()
    expect(mockGetControl).toHaveBeenCalledWith('<img src=x>')
  })
})

describe('C3: vinculo com Chegadas, aba Draft e itens sem preco', () => {
  it('controle vinculado mostra o selo-botao que abre o processo na aba Controle', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: /Vinculado ao processo em Chegadas/ }))
    const state = JSON.parse((await screen.findByTestId('processos')).textContent)
    expect(state).toEqual({ selectedProcessId: 'proc-a', detailTab: 'controle', returnTo: '/controle/proc-a' })
  })

  it('historico mantem o selo antigo e nao tem o selo de vinculo', async () => {
    mockGetControl.mockResolvedValue(makeControl('hist-x', { status: 'historico', processId: null }))
    await renderLoaded('/controle/hist-x')
    expect(screen.getByText('Histórico · somente leitura')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Vinculado ao processo/ })).toBeNull()
  })

  it('?aba=draft abre a grade de packing list', async () => {
    await renderLoaded('/controle/proc-a?aba=draft')
    expect(screen.getByRole('tab', { name: 'Draft' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('textbox', { name: 'PO da linha 1' })).toBeInTheDocument()
  })

  it('historico abre o Draft somente leitura', async () => {
    mockGetControl.mockResolvedValue(makeControl('hist-x', { status: 'historico', processId: null }))
    await renderLoaded('/controle/hist-x?aba=draft')
    expect(screen.getByRole('textbox', { name: 'PO da linha 1' })).toHaveAttribute('readonly')
    expect(screen.queryByRole('button', { name: 'Salvar packing list' })).toBeNull()
  })

  it('item sem preco mostra "–" com a explicacao e a legenda "Chegadas"', async () => {
    const control = makeControl('proc-a', { status: 'historico', processId: null })
    control.items = [{ id: 'c-1', order: 0, processItemId: '1', po: 'PO-A', description: 'PROD A', qtyKg: 1000, source: 'chegadas' }]
    mockGetControl.mockResolvedValue(control)
    await renderLoaded('/controle/proc-a?aba=itens')
    const row = screen.getByText('PO-A').closest('tr')
    expect(within(row).getAllByTitle('Preço ainda não informado')).toHaveLength(6)
    expect(screen.getByText('Chegadas', { selector: '.ctl-src' })).toBeInTheDocument()
    expect(screen.queryByText('Planilha', { selector: '.ctl-src' })).toBeNull()
  })

  it('avisos de tela: preco/NCM/II/IPI e frete ainda nao informados', async () => {
    const control = makeControl('proc-a')
    control.items = control.items.map((item) => ({ ...item, source: 'chegadas', priceUsd: undefined }))
    delete control.draft.oceanFreightPerCntrUsd
    mockGetControl.mockResolvedValue(control)
    await renderLoaded()
    const alert = screen.getByRole('alert')
    // C3b: os dois avisos da C3 viram os códigos de custo incompleto, com contagem e título
    expect(alert).toHaveTextContent('Controle com custo incompleto: o Net/kg ainda não é o final.')
    expect(alert).toHaveTextContent('Preço ainda não informado em 2 de 2 itens.')
    expect(alert).toHaveTextContent('Frete internacional ainda não informado.')
  })

  it('controle completo nao mostra os avisos de custo incompleto', async () => {
    await renderLoaded()
    expect(screen.queryByText(/custo incompleto/)).toBeNull()
    expect(screen.queryByText(/Frete internacional ainda não informado/)).toBeNull()
  })
})

// C9: a aba Histórico (6ª) só carrega os registros ao abrir; o botão "Editar valores" não aparece nela.
describe('aba Histórico (C9)', () => {
  it('?aba=hist abre a aba, lê o histórico do controle e esconde "Editar valores"', async () => {
    mockListHistory.mockResolvedValue([{ id: 'proc-a__r4', revision: 4, kind: 'cambio', auto: true, summary: 'PTAX da previsão atualizada', changes: [], truncated: false, at: new Date(2026, 10, 25, 14, 10), actorName: 'Admin' }])
    await renderLoaded('/controle/proc-a?aba=hist')
    expect(screen.getByRole('tab', { name: 'Histórico' })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByText('PTAX da previsão atualizada')).toBeInTheDocument()
    expect(mockListHistory).toHaveBeenCalledWith('proc-a')
    expect(screen.queryByRole('button', { name: /Editar valores/ })).toBeNull()
  })

  it('não lê o histórico enquanto a aba não é aberta', async () => {
    await renderLoaded()
    expect(mockListHistory).not.toHaveBeenCalled()
  })
})

// C7: ao abrir o controle vinculado, o registro automático preenche o que já aconteceu e está sem registro.
describe('registro automático ao abrir (C7)', () => {
  const withBl = (extra = {}) => makeControl('proc-a', { draft: { containers: 1, etd: '2026-12-20', eta: '2027-02-10', blConfirmedAt: '2026-11-20' }, ...extra })

  it('grava o prazo do BL conferido (1 vez, revisão lida) e recarrega o controle', async () => {
    mockGetControl.mockResolvedValueOnce(withBl()).mockResolvedValue(withBl({ revision: 4 }))
    await renderLoaded()
    await waitFor(() => expect(mockUpdateDeadlines).toHaveBeenCalledTimes(1))
    const [id, deadlines, options, actor] = mockUpdateDeadlines.mock.calls[0]
    expect(id).toBe('proc-a')
    expect(deadlines).toEqual({ blApproval: { doneAt: '2026-11-20', auto: { event: 'draftConfirmed', eventDate: '2026-11-20' } } })
    expect(options).toEqual({ expectedRevision: 3, history: { auto: true, event: 'draftConfirmed' } })
    expect(actor).toBe(PROFILE)
    await waitFor(() => expect(mockGetControl).toHaveBeenCalledTimes(2))
  })

  it('sem prazo aberto com evento: não busca processos nem grava', async () => {
    mockGetControl.mockResolvedValue(withBl({ deadlines: { blApproval: { doneAt: '2026-11-01' }, invPck: { notApplicable: true }, cargoReport: { autoDismissed: true } } }))
    await renderLoaded()
    expect(mockListProcesses).not.toHaveBeenCalled()
    expect(mockUpdateDeadlines).not.toHaveBeenCalled()
  })

  it('controle histórico: nada é lido nem gravado', async () => {
    mockGetControl.mockResolvedValue(makeControl('hist-teste', { processId: null, status: 'historico', draft: { containers: 1, etd: '2026-01-10', blConfirmedAt: '2026-01-05' } }))
    await renderLoaded('/controle/hist-teste')
    expect(mockListProcesses).not.toHaveBeenCalled()
    expect(mockUpdateDeadlines).not.toHaveBeenCalled()
  })

  it('conflito de revisão: a página abre normalmente, sem erro', async () => {
    mockGetControl.mockResolvedValue(withBl())
    mockUpdateDeadlines.mockRejectedValue(Object.assign(new Error('x'), { code: 'control/revision-conflict' }))
    await renderLoaded()
    await waitFor(() => expect(mockUpdateDeadlines).toHaveBeenCalledTimes(1))
    expect(screen.queryByText(/Não foi possível|mudou em outra sessão/)).toBeNull()
    expect(screen.getByRole('tablist')).toBeInTheDocument()
  })
})
