// Tela /analises (C8): KPIs formatados (média ponderada), filtros que mudam os números, SVG com role="img" + tabela alternativa com os
// mesmos valores, ranking que abre o controle (clique e Enter), estados carregando/erro/vazio e acesso só admin.
// Repositórios mockados; dados 100% sintéticos; o custo esperado vem do motor (nada recalculado no teste).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

const mockUseAuth = vi.fn()
const mockListControls = vi.fn()
const mockListProcesses = vi.fn()

vi.mock('../../src/hooks/useAuth', () => ({ default: () => mockUseAuth() }))
vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/controlsRepository', () => ({ listControls: (...args) => mockListControls(...args) }))
vi.mock('../../src/services/processesRepository', () => ({ listProcesses: (...args) => mockListProcesses(...args) }))

import ProtectedRoute from '../../src/components/ProtectedRoute'
import ControlAnalisesPage from '../../src/features/controle/ControlAnalisesPage'
import { computeControl } from '../../src/features/controle/controlEngine'
import { formatNumber } from '../../src/features/controle/controlView'
import { makeControl } from './controlSynthetic'

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../src/features/controle/controle-analises.css'), 'utf8').replace(/\r\n/g, '\n')

const TODAY = '2026-11-29'
const PROFILE = { role: 'admin', name: 'Admin Teste', email: 'admin@sqquimica.com' }

const A = 'TESTE FCL 001-26'
const B = 'ALFA SEA 901-26'
const C = 'TESTE NVT 003-26'
const D = 'TESTE 2025 004-26'
const E = 'TESTE 2024 005-26'
const F = 'TESTE AEREO 006-26'
const G = 'TESTE PREVIA 007-26'
const H = 'TESTE SEMTARIFA 008-26'

// kg líquidos via packing list; as tarifas sintéticas calculam o custo de verdade.
const ctl = (id, ref, etd, netKg, extra = {}) =>
  makeControl(id, {
    processRef: ref,
    draft: { oceanFreightPerCntrUsd: 1000, containers: 1, etd, eta: '2027-06-01', pod: extra.pod ?? 'ITAPOA' },
    packingList: [{ id: 'p1', po: 'PO-A', netKg, grossKg: netKg + 100, plt: 4, cbm: 30 }],
    ...extra,
  })

function dataset() {
  return [
    ctl('c-a', A, '2026-03-10', 2000),
    ctl('c-b', B, '2026-04-15', 5000, { kind: 'LCL' }),
    ctl('c-c', C, '2026-04-20', 1500, { pod: 'NVT' }),
    ctl('c-d', D, '2025-12-20', 3000),
    ctl('c-e', E, '2024-05-05', 4000),
    makeControl('c-f', { processId: null, status: 'historico', processRef: F, kind: 'AEREO', draft: { containers: 1, etd: '2026-07-01', eta: '2026-08-01', pod: 'ITAPOA' }, packingList: [{ id: 'p1', po: 'PO-A', netKg: 800, grossKg: 900, plt: 1, cbm: 3 }] }),
    makeControl('c-g', { processRef: G, draft: { containers: 1, etd: null, eta: null } }),
    ctl('c-h', H, '2026-05-05', 2500, { tariffs: {} }),
  ]
}

const byId = (id) => dataset().find((control) => control.id === id)
const engine = (id) => {
  const control = byId(id)
  return computeControl(control, control.tariffs)
}
function expected(ids) {
  const results = ids.map(engine)
  const kg = results.reduce((sum, item) => sum + item.quantities.netKg, 0)
  const cost = results.reduce((sum, item) => sum + item.totals.operationalBrl, 0)
  const fob = results.reduce((sum, item) => sum + item.merchandise.fobBrl, 0)
  return { n: ids.length, kg, cost, net: cost / kg, over: cost / fob }
}

function setup(list = dataset(), processes = []) {
  mockListControls.mockImplementation(async () => structuredClone(list))
  mockListProcesses.mockImplementation(async () => processes)
}

function renderPage({ role = 'admin', todayKey = TODAY } = {}) {
  mockUseAuth.mockReturnValue({ isAuthenticated: true, hasAccess: true, isEmailVerified: true, loading: false, profile: { ...PROFILE, role } })
  return render(
    <MemoryRouter initialEntries={['/analises']}>
      <Routes>
        <Route path="/" element={<div>Painel inicial</div>} />
        <Route
          path="/analises"
          element={
            <ProtectedRoute requireRole="admin">
              <ControlAnalisesPage todayKey={todayKey} />
            </ProtectedRoute>
          }
        />
        <Route path="/controle/:controlId" element={<div>Detalhe aberto</div>} />
        <Route path="/controle" element={<div>Lista aberta</div>} />
        <Route path="/processos" element={<div>Chegadas aberta</div>} />
      </Routes>
    </MemoryRouter>
  )
}

async function renderLoaded(options) {
  const utils = renderPage(options)
  await screen.findByRole('heading', { name: 'Análises de custo' })
  await screen.findByText('Net/kg médio', { selector: '.ctl-kpi__l' })
  return utils
}

const kpi = (label) => screen.getByText(label, { selector: '.ctl-kpi__l' }).parentElement
const chooseOption = async (user, label, option) => user.selectOptions(screen.getByLabelText(label), option)
const reais = (value) => `R$ ${formatNumber(value, 2)}`

beforeEach(() => {
  mockUseAuth.mockReset()
  mockListControls.mockReset()
  mockListProcesses.mockReset()
  setup()
})

describe('fixture', () => {
  it('as linhas do período calculam custo no motor (a tela não cai em exclusão por engano)', () => {
    for (const id of ['c-a', 'c-b', 'c-c', 'c-d', 'c-e', 'c-f']) {
      expect(engine(id).totals.operationalBrl, id).not.toBeNull()
    }
    expect(engine('c-h').warnings.some((code) => code.startsWith('sem-tarifa:'))).toBe(true)
  })
})

describe('KPIs', () => {
  it('período padrão "Embarques de 2026": só 2026, com média ponderada e valores formatados pelo motor', async () => {
    await renderLoaded()
    const want = expected(['c-a', 'c-b', 'c-c', 'c-f'])
    expect(screen.getByLabelText('Período')).toHaveValue('ano')
    expect(within(kpi('Controles')).getByText('4')).toBeInTheDocument()
    expect(within(kpi('Controles')).getByText(`${formatNumber(want.kg, 0)} kg líquidos`)).toBeInTheDocument()
    expect(within(kpi('Net/kg médio')).getByText(reais(want.net))).toBeInTheDocument()
    expect(within(kpi('Net/kg médio')).getByText('ponderado pelo peso')).toBeInTheDocument()
    expect(within(kpi('Custo operacional')).getByText(`R$ ${formatNumber(want.cost / 1e3, 1)} mil`)).toBeInTheDocument()
    expect(within(kpi('Custo sobre a mercadoria')).getByText(`${formatNumber(want.over * 100, 1)}%`)).toBeInTheDocument()
    // Média simples dos Net/kg seria outro número.
    const simple = ['c-a', 'c-b', 'c-c', 'c-f'].reduce((sum, id) => sum + engine(id).totals.netKgBrl, 0) / 4
    expect(reais(simple)).not.toBe(reais(want.net))
  })

  it('o rótulo do período acompanha o ano de hoje', async () => {
    await renderLoaded({ todayKey: '2031-02-10' })
    expect(screen.getByRole('option', { name: 'Embarques de 2031' })).toBeInTheDocument()
    expect(within(kpi('Controles')).getByText('0')).toBeInTheDocument()
    expect(screen.getByText('Nenhum controle com esses filtros.')).toBeInTheDocument()
  })

  it('aviso de controle sem custo calculável (singular e plural) e prévia sem ETD fora da conta', async () => {
    await renderLoaded()
    expect(screen.getByText(/^1 controle sem custo calculável não entra nas análises/)).toBeInTheDocument()
    expect(screen.queryByText(G)).toBeNull()
  })

  it('plural: 2 controles sem custo calculável "não entram"', async () => {
    setup([...dataset(), ctl('c-i', 'TESTE SEMTARIFA 009-26', '2026-06-06', 1000, { tariffs: {} })])
    await renderLoaded()
    expect(screen.getByText(/^2 controles sem custo calculável não entram nas análises/)).toBeInTheDocument()
  })
})

describe('Previsão fica fora das análises (P10)', () => {
  const prevision = (id, ref, extra = {}) => ctl(id, ref, '2026-05-05', 3000, { processId: null, status: 'previsao', kind: 'CONSOLIDADO', ...extra })

  it('uma Previsão com ETD, kg e custo calculável não muda KPIs, ranking nem a contagem de controles', async () => {
    const first = await renderLoaded()
    const before = within(kpi('Controles')).getByText(/kg líquidos/).textContent
    const costBefore = kpi('Custo operacional').textContent
    first.unmount()
    setup([...dataset(), prevision('prev-con-cn-901-26', 'CON CN 901-26')])
    await renderLoaded()
    expect(within(kpi('Controles')).getByText('4')).toBeInTheDocument()
    expect(within(kpi('Controles')).getByText(/kg líquidos/).textContent).toBe(before)
    expect(kpi('Custo operacional').textContent).toBe(costBefore)
    expect(screen.queryByText('CON CN 901-26')).toBeNull()
  })

  it('nem entra na contagem de "sem custo calculável" quando falta tarifa', async () => {
    setup([...dataset(), prevision('prev-con-cn-902-26', 'CON CN 902-26', { tariffs: {} })])
    await renderLoaded()
    expect(screen.getByText(/^1 controle sem custo calculável não entra nas análises/)).toBeInTheDocument()
  })

  it('o porto da Previsão também não vira opção do filtro', async () => {
    setup([...dataset(), prevision('prev-con-cn-903-26', 'CON CN 903-26', { pod: 'NAVEGANTES', draft: { oceanFreightPerCntrUsd: 1000, containers: 1, etd: '2026-05-05', pod: 'NAVEGANTES' } })])
    await renderLoaded()
    expect(screen.queryByRole('option', { name: 'Navegantes' })).toBeNull()
  })
})

describe('KPIs com poucos dados (nits da C8)', () => {
  it('custo abaixo de 1 milhão sai em "mil" (nunca "R$ 0,03 mi") e o do caso-base confere com o motor', async () => {
    await renderLoaded()
    const text = within(kpi('Custo operacional')).getByText(/^R\$ .* mil$/).textContent
    expect(text).toBe(`R$ ${formatNumber(expected(['c-a', 'c-b', 'c-c', 'c-f']).cost / 1e3, 1)} mil`)
    expect(text).not.toMatch(/mi$/)
  })

  it('mercadoria somada abaixo de R$ 10.000: "–" com o motivo no title (e a conta continua no módulo)', async () => {
    const user = userEvent.setup()
    // Preço de R$ 0,50/kg em 1.000 kg x PTAX 5 = mercadoria de R$ 2.500 (< R$ 10.000).
    const cheap = ctl('c-cheap', 'TESTE BARATO 010-26', '2026-06-06', 1000, {
      kind: 'CONSOLIDADO',
      items: [{ id: 'a', order: 0, orderNumber: '1', po: 'PO-A', sqCode: 'SQ-A', description: 'Item', ncm: '29000000', qtyKg: 1000, priceUsd: 0.5, iiPct: 0, ipiPct: 0, source: 'planilha' }],
    })
    setup([...dataset(), cheap])
    await renderLoaded()
    await chooseOption(user, 'Tipo', 'Consolidado')
    const value = within(kpi('Custo sobre a mercadoria')).getByText('–')
    expect(value).toHaveAttribute('title', expect.stringMatching(/^Mercadoria somada de R\$ .*, abaixo de R\$ 10\.000: o percentual não é significativo\.$/))
    // Com mercadoria suficiente o percentual volta (sem title).
    await chooseOption(user, 'Tipo', 'Todos os tipos')
    const percent = within(kpi('Custo sobre a mercadoria')).getByText(/%$/)
    expect(percent).not.toHaveAttribute('title')
  })

  it('sem controles: "–" sem title', async () => {
    setup([])
    await renderLoaded()
    expect(within(kpi('Custo sobre a mercadoria')).getByText('–')).not.toHaveAttribute('title')
  })
})

describe('filtros', () => {
  it('"Últimos 12 meses" inclui dez/2025; "Tudo" inclui 2024; os KPIs mudam', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await chooseOption(user, 'Período', 'Últimos 12 meses')
    const w12 = expected(['c-a', 'c-b', 'c-c', 'c-d', 'c-f'])
    expect(within(kpi('Controles')).getByText('5')).toBeInTheDocument()
    expect(within(kpi('Net/kg médio')).getByText(reais(w12.net))).toBeInTheDocument()
    await chooseOption(user, 'Período', 'Tudo')
    const all = expected(['c-a', 'c-b', 'c-c', 'c-d', 'c-e', 'c-f'])
    expect(within(kpi('Controles')).getByText('6')).toBeInTheDocument()
    expect(within(kpi('Net/kg médio')).getByText(reais(all.net))).toBeInTheDocument()
    expect(within(kpi('Custo operacional')).getByText(`R$ ${formatNumber(all.cost / 1e3, 1)} mil`)).toBeInTheDocument()
  })

  it('tipo e porto', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await chooseOption(user, 'Tipo', 'LCL')
    expect(within(kpi('Controles')).getByText('1')).toBeInTheDocument()
    expect(within(kpi('Net/kg médio')).getByText(reais(engine('c-b').totals.netKgBrl))).toBeInTheDocument()
    await chooseOption(user, 'Tipo', 'Todos os tipos')
    await chooseOption(user, 'Porto', 'Navegantes (NVT)')
    expect(within(kpi('Controles')).getByText('1')).toBeInTheDocument()
    expect(within(kpi('Net/kg médio')).getByText(reais(engine('c-c').totals.netKgBrl))).toBeInTheDocument()
    await chooseOption(user, 'Tipo', 'Aéreo')
    expect(screen.getByText('Nenhum controle com esses filtros.')).toBeInTheDocument()
    expect(within(kpi('Net/kg médio')).getByText('–')).toBeInTheDocument()
  })

  it('a data de embarque vem do processo quando o controle está ligado a um (e não da ETA nem do controle)', async () => {
    setup(dataset(), [{ id: 'c-a', etd: '2026-08-02', eta: '2026-09-02' }])
    await renderLoaded()
    const table = screen.getByRole('table', { name: 'Net/kg médio por mês' })
    const months = within(table).getAllByRole('rowheader').map((cell) => cell.textContent)
    expect(months).toEqual(['Abr/2026', 'Jul/2026', 'Ago/2026'])
  })

  it('se os processos não carregarem, vale a data do controle', async () => {
    mockListProcesses.mockImplementation(async () => {
      throw new Error('falhou')
    })
    await renderLoaded()
    const table = screen.getByRole('table', { name: 'Net/kg médio por mês' })
    expect(within(table).getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['Mar/2026', 'Abr/2026', 'Jul/2026'])
  })
})

describe('gráfico no celular (nits da C8)', () => {
  const original = window.matchMedia
  afterEach(() => {
    window.matchMedia = original
  })
  const mockMedia = (matches) => {
    window.matchMedia = () => ({ matches, addEventListener: () => {}, removeEventListener: () => {} })
  }

  it('desktop: desenho de 720 de largura; celular (<= 560 px): 360, com textos maiores em relação ao desenho', async () => {
    mockMedia(false)
    const desktop = await renderLoaded()
    expect(screen.getByRole('img', { name: 'Net/kg médio por mês de embarque' }).getAttribute('viewBox')).toMatch(/^0 0 720 /)
    desktop.unmount()
    mockMedia(true)
    await renderLoaded()
    const svg = screen.getByRole('img', { name: 'Net/kg médio por mês de embarque' })
    expect(svg.getAttribute('viewBox')).toMatch(/^0 0 360 /)
    expect(svg).toHaveClass('ctl-an-svg--compact')
    // As mesmas barras e a mesma tabela alternativa.
    expect(svg.querySelectorAll('rect.ctl-an-bar')).toHaveLength(3)
    expect(within(screen.getByRole('table', { name: 'Net/kg médio por mês' })).getAllByRole('rowheader')).toHaveLength(3)
  })

  it('celular com muitos meses: valores só nas barras pares e na maior (não se sobrepõem)', async () => {
    mockMedia(true)
    const user = userEvent.setup()
    const many = []
    for (let index = 0; index < 12; index += 1) many.push(ctl(`m-${index}`, `TESTE MES ${String(index).padStart(3, '0')}-26`, `2026-${String(index + 1).padStart(2, '0')}-10`, 1000 + index * 300))
    setup(many)
    await renderLoaded()
    const svg = screen.getByRole('img', { name: 'Net/kg médio por mês de embarque' })
    expect(svg.querySelectorAll('rect.ctl-an-bar')).toHaveLength(12)
    const values = svg.querySelectorAll('text.ctl-an-val').length
    expect(values).toBeGreaterThanOrEqual(6)
    expect(values).toBeLessThan(12)
    expect(user).toBeDefined()
  })

  it('o CSS do celular: rótulos dos filtros com a mesma largura e textos do gráfico compacto a 12 px do desenho (~10 px na tela)', () => {
    expect(css).toMatch(/\.ctl-an-lbl\s*{\s*flex: 0 0 76px;/)
    expect(css).toMatch(/\.ctl-an-svg--compact \.ctl-an-tick\s*{\s*font-size: 12px;/)
  })
})

describe('gráficos', () => {
  it('SVG com role="img" e nome; tabela alternativa com os mesmos números das barras', async () => {
    await renderLoaded()
    const svg = screen.getByRole('img', { name: 'Net/kg médio por mês de embarque' })
    expect(svg.tagName.toLowerCase()).toBe('svg')
    const table = screen.getByRole('table', { name: 'Net/kg médio por mês' })
    expect(within(table).getByText('Net/kg médio por mês', { selector: 'caption' })).toBeInTheDocument()
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(3) // mar, abr, jul
    const april = expected(['c-b', 'c-c'])
    const aprilRow = rows[1]
    expect(within(aprilRow).getByRole('rowheader')).toHaveTextContent('Abr/2026')
    const cells = within(aprilRow).getAllByRole('cell').map((cell) => cell.textContent)
    expect(cells).toEqual(['2', formatNumber(april.kg, 0), formatNumber(april.net, 2)])
    // O texto da barra e o <title> trazem o mesmo número da tabela.
    const titles = [...svg.querySelectorAll('title')].map((node) => node.textContent)
    expect(titles).toContain(`Abr/2026: 2 controles, Net/kg R$ ${formatNumber(april.net, 2)}`)
    expect(titles).toContain(`Mar/2026: 1 controle, Net/kg R$ ${formatNumber(engine('c-a').totals.netKgBrl, 2)}`)
    expect([...svg.querySelectorAll('text.ctl-an-val')].map((node) => node.textContent)).toContain(formatNumber(april.net, 2))
  })

  it('as barras vêm em ordem cronológica mesmo com os controles fora de ordem', async () => {
    setup([...dataset()].reverse())
    await renderLoaded()
    const svg = screen.getByRole('img', { name: 'Net/kg médio por mês de embarque' })
    const labels = [...svg.querySelectorAll('title')].map((node) => node.textContent.slice(0, 8))
    expect(labels).toEqual(['Mar/2026', 'Abr/2026', 'Jul/2026'])
  })

  it('período "Tudo" com mais de um ano escreve o ano sob a primeira barra', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await chooseOption(user, 'Período', 'Tudo')
    const svg = screen.getByRole('img', { name: 'Net/kg médio por mês de embarque' })
    const labels = [...svg.querySelectorAll('text.ctl-an-tick')].map((node) => node.textContent)
    expect(labels).toEqual(expect.arrayContaining(['2024', '2025', '2026']))
  })

  it('muitos meses: o nome do mês aparece a cada 3 barras e só o maior valor fica escrito (legendas não se tocam)', async () => {
    const user = userEvent.setup()
    const many = []
    for (let index = 0; index < 30; index += 1) {
      const year = 2024 + Math.floor(index / 12)
      const month = String((index % 12) + 1).padStart(2, '0')
      many.push(ctl(`m-${index}`, `TESTE MES ${String(index).padStart(3, '0')}-26`, `${year}-${month}-10`, 1000 + index * 100))
    }
    setup(many)
    await renderLoaded()
    await chooseOption(user, 'Período', 'Tudo')
    const svg = screen.getByRole('img', { name: 'Net/kg médio por mês de embarque' })
    expect(svg.querySelectorAll('rect.ctl-an-bar')).toHaveLength(30)
    const monthLabels = [...svg.querySelectorAll('text.ctl-an-tick')].map((node) => node.textContent).filter((text) => /^[A-Z][a-z]{2}$/.test(text))
    expect(monthLabels).toHaveLength(10)
    expect(svg.querySelectorAll('text.ctl-an-val')).toHaveLength(1)
    // A tabela alternativa continua com os 30 meses.
    expect(within(screen.getByRole('table', { name: 'Net/kg médio por mês' })).getAllByRole('rowheader')).toHaveLength(30)
  })

  it('barras por porto e por tipo com o valor escrito, mais controles primeiro', async () => {
    await renderLoaded()
    const ports = screen.getByRole('list', { name: 'Net/kg médio por porto' })
    const items = within(ports).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    const itapoa = expected(['c-a', 'c-b', 'c-f'])
    expect(items[0]).toHaveTextContent('Itapoá')
    expect(items[0]).toHaveTextContent('3 controles')
    expect(items[0]).toHaveTextContent(formatNumber(itapoa.net, 2))
    expect(items[1]).toHaveTextContent('Navegantes (NVT)')
    expect(items[1]).toHaveTextContent('1 controle')
    expect(items[1]).not.toHaveTextContent('1 controles')
    const kinds = within(screen.getByRole('list', { name: 'Net/kg médio por tipo de carga' })).getAllByRole('listitem')
    expect(kinds.map((item) => item.querySelector('b').textContent)).toEqual(['FCL', 'Aéreo', 'LCL'])
  })

  it('o porto do filtro só lista rótulos existentes (sem "–")', async () => {
    await renderLoaded()
    const options = within(screen.getByLabelText('Porto')).getAllByRole('option').map((option) => option.textContent)
    expect(options).toEqual(['Todos os portos', 'Itapoá', 'Navegantes (NVT)'])
  })

  it('rodapé repete os limites da 2ª etapa (agente de carga e categoria de custo)', async () => {
    await renderLoaded()
    expect(screen.getByText(/não há corte por agente de carga nem por categoria de custo/)).toBeInTheDocument()
  })
})

describe('ranking', () => {
  it('"Mais caros" e "Mais baratos" ordenados por Net/kg; controle com menos de 1.000 kg não entra', async () => {
    await renderLoaded()
    const ids = ['c-a', 'c-b', 'c-c'] // c-f tem 800 kg e fica fora
    const sorted = [...ids].sort((x, y) => engine(y).totals.netKgBrl - engine(x).totals.netKgBrl)
    const refOf = { 'c-a': A, 'c-b': B, 'c-c': C }
    const top = screen.getByRole('table', { name: /^Mais caros/ })
    expect(within(top).getAllByRole('link').map((link) => link.textContent)).toEqual(sorted.map((id) => refOf[id]))
    const bottom = screen.getByRole('table', { name: /^Mais baratos/ })
    expect(within(bottom).getAllByRole('link').map((link) => link.textContent)).toEqual([...sorted].reverse().map((id) => refOf[id]))
    expect(screen.queryByText(F, { selector: 'b' })).toBeNull()
    expect(within(top).getAllByRole('row')[1]).toHaveTextContent(formatNumber(engine(sorted[0]).totals.netKgBrl, 2))
  })

  it('clicar na linha abre o controle', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    const top = screen.getByRole('table', { name: /^Mais caros/ })
    const row = within(top).getAllByRole('row')[1]
    await user.click(within(row).getAllByRole('cell')[3])
    expect(await screen.findByText('Detalhe aberto')).toBeInTheDocument()
  })

  it('Enter no número do processo abre o controle (teclado)', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    const link = within(screen.getByRole('table', { name: /^Mais baratos/ })).getAllByRole('link')[0]
    link.focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByText('Detalhe aberto')).toBeInTheDocument()
  })
})

describe('estados e acesso', () => {
  it('carregando: indicador e nenhum número', async () => {
    mockListControls.mockImplementation(() => new Promise(() => {}))
    renderPage()
    expect(await screen.findByRole('status', { name: 'Carregando análises' })).toBeInTheDocument()
    expect(screen.queryByText('Net/kg médio', { selector: '.ctl-kpi__l' })).toBeNull()
  })

  it('erro: mensagem e "Tentar de novo" recarrega', async () => {
    const user = userEvent.setup()
    mockListControls.mockRejectedValueOnce(new Error('sem rede'))
    renderPage()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Não foi possível carregar as análises')
    await user.click(within(alert).getByRole('button', { name: 'Tentar de novo' }))
    await screen.findByText('Net/kg médio', { selector: '.ctl-kpi__l' })
    expect(within(kpi('Controles')).getByText('4')).toBeInTheDocument()
  })

  it('vazio: sem controles, mensagem do filtro e KPIs sem divisão por zero', async () => {
    setup([])
    await renderLoaded()
    expect(screen.getByText('Nenhum controle com esses filtros.')).toBeInTheDocument()
    expect(within(kpi('Net/kg médio')).getByText('–')).toBeInTheDocument()
    expect(within(kpi('Custo sobre a mercadoria')).getByText('–')).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: /Net\/kg médio por mês/ })).toBeNull()
  })

  it('user é redirecionado e nada é lido', async () => {
    renderPage({ role: 'user' })
    expect(await screen.findByText('Painel inicial')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Análises de custo' })).toBeNull()
    await waitFor(() => expect(mockListControls).not.toHaveBeenCalled())
  })
})

describe('CSS (controle-analises.css)', () => {

  it('só tokens: nenhuma cor literal (claro e escuro)', () => {
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/)
    expect(css).toMatch(/var\(--primary-700\)/)
  })

  it('os 2 cards lado a lado viram coluna abaixo de 1040 px', () => {
    expect(css).toMatch(/@media \(max-width: 1040px\)\s*{\s*\.ctl-an-grid2\s*{\s*grid-template-columns: minmax\(0, 1fr\);/)
  })

  it('a tabela alternativa fica oculta só visualmente', () => {
    expect(css).toMatch(/\.ctl-an-sr\s*{[^}]*clip: rect\(0, 0, 0, 0\)/)
    expect(css).not.toMatch(/\.ctl-an-sr\s*{[^}]*display:\s*none/)
  })
})
