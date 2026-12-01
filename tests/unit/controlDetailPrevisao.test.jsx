// Detalhe /controle/:controlId da PREVISÃO (F3): selos, metas, ETD "previsto", banner, aba travada, edição (inclusive o ETD
// previsto editável) e Previsão já vinculada. Repositório REAL no fallback local (sem Firebase) para provar a gravação e o
// histórico de ponta a ponta. 100% sintético (ver `previsionSynthetic.js`): CON CN 901-26, ALFA/BETA/TETA, PEDIDO 9xxx.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

const mockUseAuth = vi.fn()
const mockListTariffs = vi.fn()
const mockGetFup = vi.fn()
const listControlsOverride = { current: null } // quando preenchido, substitui a leitura real da lista de controles
const mockListFup = vi.fn()
const processesOverride = { current: null } // quando preenchido, substitui a leitura real dos processos (modal de vínculo)

vi.mock('../../src/hooks/useAuth', () => ({ default: () => mockUseAuth() }))
vi.mock('../../src/services/processesRepository', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, listProcesses: (...args) => (processesOverride.current ?? actual.listProcesses)(...args) }
})
vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/controlTariffsRepository', () => ({
  listControlTariffs: (...args) => mockListTariffs(...args),
}))
// Repositório real, mas com `listControls` substituível (o teste segura a busca do vínculo para ver o estado pendente).
vi.mock('../../src/services/controlsRepository', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, listControls: (...args) => (listControlsOverride.current ?? actual.listControls)(...args) }
})
vi.mock('../../src/services/controlFupRepository', () => ({
  getControlFupPrices: (...args) => mockGetFup(...args),
  listControlFupPrices: (...args) => mockListFup(...args),
}))

import ControlDetailPage from '../../src/features/controle/ControlDetailPage'
import { UnsavedChangesProvider } from '../../src/contexts/UnsavedChangesContext'
import { listConsolidationOrders } from '../../src/features/controle/consolidationOrders'
import { diffControls } from '../../src/features/controle/controlHistory'
import { buildPrevisionFromOrders } from '../../src/features/controle/previsionControl'
import { createPrevisionControl, getControl, listControlHistory } from '../../src/services/controlsRepository'
import { PREVISION_TARIFF_DOCS, PREVISION_TODAY, makePrevisionRows } from './previsionSynthetic'
import { makeControl } from './controlSynthetic'

const PROFILE = { uid: 'admin-1', name: 'Admin', role: 'admin' }
const NAME = 'CON CN 901-26'
const PREVISION_ID = 'prev-con-cn-901-26'
const CONTROLS_KEY = 'sq-comex-controls'

let counter = 0
const createId = () => `pid-${(counter += 1)}`

// Previsão sintética com ETD previsto em 10/12 (vigência nova do Itapoá: mínimo 600) e gravada no fallback local.
async function seedPrevision(overrides = {}) {
  const orders = listConsolidationOrders(makePrevisionRows(), { controls: [], todayKey: PREVISION_TODAY }).orders
  const { control } = buildPrevisionFromOrders({
    name: NAME,
    etdKey: '2026-12-10',
    orders,
    tariffDocs: PREVISION_TARIFF_DOCS,
    ptax: { rate: 5, quotedAt: '2026-11-24', source: 'bcb' },
    todayKey: PREVISION_TODAY,
    createId,
    ...overrides,
  })
  await createPrevisionControl(control, PROFILE)
}

function renderDetail(url = `/controle/${PREVISION_ID}`) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <UnsavedChangesProvider>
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

const header = () => screen.getByRole('heading', { level: 2 })
const fact = (label) => screen.getByText(label, { selector: '.ctl-fact__l' }).nextSibling

beforeEach(() => {
  window.localStorage.clear()
  listControlsOverride.current = null
  processesOverride.current = null
  vi.clearAllMocks()
  mockUseAuth.mockReturnValue({ profile: PROFILE })
  mockListTariffs.mockResolvedValue(PREVISION_TARIFF_DOCS.map((doc) => ({ ...doc, id: `${doc.table}_${doc.validFrom}` })))
  mockGetFup.mockResolvedValue([])
  mockListFup.mockResolvedValue([])
})

afterEach(() => {
  vi.useRealTimers()
})

describe('cabeçalho da Previsão', () => {
  it('selo do tipo + selo "Previsão" e as metas Origem, pedidos, fornecedores e kg (amostra fora do kg e dos pedidos)', async () => {
    await seedPrevision()
    await renderLoaded()
    expect(header()).toHaveTextContent(NAME)
    expect(within(header()).getByText('Consolidado')).toBeInTheDocument()
    const selo = within(header()).getByText('Previsão')
    expect(selo).toHaveClass('ctl-badge', 'ctl-badge--ok')
    // 3 pedidos (ALFA 901, BETA 902, TETA 908; a amostra BETA 903 não conta), 3 fornecedores, 1.000 + 500,5 + 2.000 + 800 kg
    expect(screen.getByText('Origem SHANGHAI')).toBeInTheDocument()
    expect(screen.getByText('3 pedidos')).toBeInTheDocument()
    expect(screen.getByText('3 fornecedores')).toBeInTheDocument()
    expect(screen.getByText('4.300,5 kg')).toBeInTheDocument()
    // as metas do controle vinculado não aparecem
    expect(screen.queryByText(/contêiner/)).toBeNull()
    expect(screen.queryByText('Vem de Chegadas')).toBeNull()
    expect(screen.queryByText('Vinculado ao processo em Chegadas')).toBeNull()
  })

  it('1 pedido e 1 fornecedor no singular', async () => {
    const [first] = listConsolidationOrders(makePrevisionRows(), { controls: [], todayKey: PREVISION_TODAY }).orders
    await seedPrevision({ orders: [first] })
    await renderLoaded()
    expect(screen.getByText('1 pedido')).toBeInTheDocument()
    expect(screen.getByText('1 fornecedor')).toBeInTheDocument()
  })

  it('DDL, ETA e Trânsito "–"; ETD como "dd/mm previsto"', async () => {
    await seedPrevision()
    await renderLoaded()
    expect(fact('DDL')).toHaveTextContent('–')
    expect(fact('ETA')).toHaveTextContent('–')
    expect(fact('Trânsito')).toHaveTextContent('–')
    expect(fact('ETD')).toHaveTextContent('10/12 previsto')
    expect(within(fact('ETD')).getByText('previsto').tagName).toBe('SMALL')
  })

  it('sem ETD previsto o fato mostra só "–"', async () => {
    await seedPrevision({ etdKey: '' })
    await renderLoaded()
    expect(fact('ETD')).toHaveTextContent(/^–$/)
  })

  it('PTAX da previsão segue no cabeçalho com o botão de atualizar', async () => {
    await seedPrevision()
    await renderLoaded()
    expect(screen.getByText('PTAX da previsão').closest('.ctl-facts')).not.toBeNull()
    // habilita quando a busca do vínculo termina sem achar controle vinculado
    await waitFor(() => expect(screen.getByRole('button', { name: 'Atualizar PTAX' })).toBeEnabled())
  })
})

describe('banner azul', () => {
  it('texto com o nome do CON e o botão "Vincular a um processo" (habilitado: abre o modal de vínculo)', async () => {
    await seedPrevision()
    await renderLoaded()
    const banner = screen.getByText(/Este controle ainda não tem processo em Chegadas/).closest('.ctl-prev-bn')
    expect(banner).toHaveTextContent(`As datas são previstas. Quando o ${NAME} for cadastrado, vincule aqui: os valores digitados ficam.`)
    expect(banner.querySelector('svg')).not.toBeNull()
    const button = within(banner).getByRole('button', { name: 'Vincular a um processo' })
    expect(button.querySelector('svg')).not.toBeNull()
    await waitFor(() => expect(button).toBeEnabled())
    expect(button).not.toHaveAttribute('title')
    // o banner fica logo abaixo do cartão do cabeçalho e antes das abas
    const card = header().closest('.ctl-card')
    expect(card.nextElementSibling).toBe(banner)
  })

  it('o botão do histórico (primário, no cabeçalho) não aparece na Previsão', async () => {
    await seedPrevision()
    await renderLoaded()
    expect(screen.getAllByRole('button', { name: /Vincular a um processo/ })).toHaveLength(1)
  })
})

describe('aba "Prazos e lavagem" travada', () => {
  it('desabilitada, com cadeado e title "Começa com o processo"; clicar não troca de aba', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    const tab = screen.getByRole('tab', { name: 'Prazos e lavagem' })
    expect(tab).toBeDisabled()
    expect(tab).toHaveAttribute('title', 'Começa com o processo')
    expect(tab).toHaveClass('ctl-tab--locked')
    expect(tab.querySelector('svg')).not.toBeNull()
    await user.click(tab)
    expect(screen.getByRole('tab', { name: 'Resumo' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByText(/Prazos de/)).toBeNull()
  })

  it('as outras abas continuam livres (sem cadeado, sem title)', async () => {
    await seedPrevision()
    await renderLoaded()
    for (const name of ['Resumo', 'Itens e custos', 'Draft', 'Custos operacionais', 'Histórico']) {
      const tab = screen.getByRole('tab', { name })
      expect(tab).toBeEnabled()
      expect(tab).not.toHaveAttribute('title')
      expect(tab.querySelector('svg')).toBeNull()
    }
  })

  it('?aba=prazos cai em Resumo', async () => {
    await seedPrevision()
    await renderLoaded(`/controle/${PREVISION_ID}?aba=prazos`)
    expect(screen.getByRole('tab', { name: 'Resumo' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Prazos e lavagem' })).toHaveAttribute('aria-selected', 'false')
  })

  it('as setas pulam a aba travada (Custos operacionais → Histórico, e de volta)', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await user.click(screen.getByRole('tab', { name: 'Custos operacionais' }))
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Histórico' })).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('tab', { name: 'Custos operacionais' })).toHaveAttribute('aria-selected', 'true')
  })
})

describe('edição da Previsão', () => {
  it('a aba Itens abre a grade editável com "Preencher com o DBCorp" e "Adicionar pedidos", sem "Editar valores"; as outras abas mantêm o botão', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await user.click(screen.getByRole('tab', { name: 'Itens e custos' }))
    expect(screen.queryByRole('button', { name: /Editar valores/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Preencher com o DBCorp/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Adicionar pedidos' })).toBeEnabled()
    expect(screen.getByRole('textbox', { name: 'Preço US$ de RESINA OMEGA' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Salvar itens' })).toBeDisabled()
    await user.click(screen.getByRole('tab', { name: 'Custos operacionais' }))
    expect(screen.getByRole('button', { name: /Editar valores/ })).toBeEnabled()
  })

  it('Previsão com a busca do vínculo pendente ou já vinculada: a aba Itens fica em leitura (sem inputs, sem botões de edição)', async () => {
    await seedPrevision()
    listControlsOverride.current = () => new Promise(() => {})
    const { unmount } = await renderLoaded(`/controle/${PREVISION_ID}?aba=itens`)
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Salvar itens' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Adicionar pedidos' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Preencher com o DBCorp/ })).toBeNull()
    unmount()

    const linkedControl = { ...makeControl('proc-linked', { processRef: NAME, sheetName: NAME }), createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' }
    listControlsOverride.current = async () => [linkedControl]
    await renderLoaded(`/controle/${PREVISION_ID}?aba=itens`)
    expect(await screen.findByText(/já foi vinculada ao processo/)).toBeInTheDocument()
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Salvar itens' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Adicionar pedidos' })).toBeNull()
  })

  it('a Previsão não tem prazos: nem aba, nem pontos', async () => {
    await seedPrevision()
    await renderLoaded()
    expect(screen.getByRole('tab', { name: 'Prazos e lavagem' })).toBeDisabled()
    expect(screen.queryByText(/Aprovar o BL/)).toBeNull()
  })

  it('mostra os avisos de custo incompleto (preço, NCM, frete e custos do agente)', async () => {
    await seedPrevision()
    await renderLoaded()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Controle com custo incompleto')
    expect(alert).toHaveTextContent('Preço ainda não informado em 4 de 4 itens.')
    expect(alert).toHaveTextContent('Frete internacional ainda não informado.')
  })
})

describe('ETD previsto editável', () => {
  const etdBox = () => screen.getByLabelText('ETD previsto')

  async function enterEdit(user) {
    await user.click(screen.getByRole('button', { name: /Editar valores/ }))
    await waitFor(() => expect(etdBox()).toBeEnabled())
  }

  it('fora da edição é texto; na edição vira um campo de data com o valor atual', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    expect(screen.queryByLabelText('ETD previsto')).toBeNull()
    await enterEdit(user)
    expect(etdBox()).toHaveAttribute('type', 'date')
    expect(etdBox()).toHaveValue('2026-12-10')
    await user.click(screen.getByRole('button', { name: 'Sair da edição' }))
    expect(screen.queryByLabelText('ETD previsto')).toBeNull()
    expect(fact('ETD')).toHaveTextContent('10/12 previsto')
  })

  it('só existe na Previsão: o controle vinculado segue com o ETD em texto', async () => {
    const user = userEvent.setup()
    window.localStorage.setItem(CONTROLS_KEY, JSON.stringify([{ ...makeControl('proc-a'), createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' }]))
    await renderLoaded('/controle/proc-a')
    await user.click(screen.getByRole('button', { name: /Editar valores/ }))
    expect(screen.queryByLabelText('ETD previsto')).toBeNull()
    expect(fact('ETD')).toHaveTextContent('11/03/2030')
  })

  it('trocar a data atualiza o campo e re-seleciona as tarifas não fixadas; salvar grava draft.etd e as tarifas em 1 revisão', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await enterEdit(user)
    expect((await getControl(PREVISION_ID)).tariffs.itapoa.values.minimumBrl).toBe(600)

    await user.clear(etdBox())
    await user.type(etdBox(), '2026-11-30')
    expect(etdBox()).toHaveValue('2026-11-30')
    expect(screen.getByRole('button', { name: 'Salvar alterações' })).toBeEnabled()
    expect(screen.getByText('Alterações não salvas')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Salvar alterações' }))
    expect(await screen.findByText('Alterações salvas.')).toBeInTheDocument()

    const saved = await getControl(PREVISION_ID)
    expect(saved.draft.etd).toBe('2026-11-30')
    expect(saved.draft.pod).toBe('NAVEGANTES')
    expect(saved.tariffs.itapoa.values.minimumBrl).toBe(500)
    expect(saved.tariffs.itapoa.tariffId).toBe('itapoa_2020-01-01')
    expect(saved.processId).toBeNull()
    expect(saved.status).toBe('previsao')
    expect(saved.revision).toBe(2)
    expect(fact('ETD')).toHaveTextContent('30/11 previsto')
  })

  it('registra exatamente 1 evento no histórico, com a linha "ETD"', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await enterEdit(user)
    await user.clear(etdBox())
    await user.type(etdBox(), '2026-11-30')
    await user.click(screen.getByRole('button', { name: 'Salvar alterações' }))
    await screen.findByText('Alterações salvas.')

    const entries = await listControlHistory(PREVISION_ID)
    expect(entries.map((entry) => entry.revision)).toEqual([2, 1])
    const [edit, creation] = entries
    expect(creation.kind).toBe('criacao')
    // a edição de valores é gravada como "valores" (mudaram a data e as tarifas escolhidas por ela)
    expect(edit.kind).toBe('valores')
    expect(edit.changes.some((change) => change.label === 'ETD' && change.before === '10/12/2026' && change.after === '30/11/2026')).toBe(true)
  })

  it('aceita vazio: apaga draft.etd e grava; o ETD volta a "–"', async () => {
    const user = userEvent.setup()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 25, 12, 0, 0))
    await seedPrevision()
    await renderLoaded()
    await enterEdit(user)
    await user.clear(etdBox())
    expect(etdBox()).toHaveValue('')
    await user.click(screen.getByRole('button', { name: 'Salvar alterações' }))
    expect(await screen.findByText('Alterações salvas.')).toBeInTheDocument()

    const saved = await getControl(PREVISION_ID)
    expect(saved.draft).not.toHaveProperty('etd')
    expect(saved.draft.pod).toBe('NAVEGANTES')
    // sem ETD vale a data de hoje (25/11): a vigência de 01/12 não entra
    expect(saved.tariffs.itapoa.values.minimumBrl).toBe(500)
    expect(fact('ETD')).toHaveTextContent(/^–$/)
  })

  it('a tabela fixada (pinned) não troca de vigência', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    const stored = JSON.parse(window.localStorage.getItem(CONTROLS_KEY))
    stored[0].tariffs.itapoa = { ...stored[0].tariffs.itapoa, pinned: true }
    window.localStorage.setItem(CONTROLS_KEY, JSON.stringify(stored))
    await renderLoaded()
    await enterEdit(user)
    await user.clear(etdBox())
    await user.type(etdBox(), '2026-11-30')
    await user.click(screen.getByRole('button', { name: 'Salvar alterações' }))
    await screen.findByText('Alterações salvas.')
    const saved = await getControl(PREVISION_ID)
    expect(saved.draft.etd).toBe('2026-11-30')
    expect(saved.tariffs.itapoa.values.minimumBrl).toBe(600)
    expect(saved.tariffs.itapoa.pinned).toBe(true)
  })

  it('descartar volta ao ETD gravado', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await enterEdit(user)
    await user.clear(etdBox())
    await user.type(etdBox(), '2026-11-30')
    await user.click(screen.getByRole('button', { name: 'Descartar alterações' }))
    await user.click(await screen.findByRole('button', { name: 'Descartar' }))
    expect(screen.queryByLabelText('ETD previsto')).toBeNull()
    expect(fact('ETD')).toHaveTextContent('10/12 previsto')
    expect((await getControl(PREVISION_ID)).draft.etd).toBe('2026-12-10')
  })

  it('o campo espera as vigências carregarem (desabilitado enquanto lê)', async () => {
    const user = userEvent.setup()
    let release
    mockListTariffs.mockReturnValue(new Promise((resolve) => { release = resolve }))
    await seedPrevision()
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: /Editar valores/ }))
    expect(etdBox()).toBeDisabled()
    release(PREVISION_TARIFF_DOCS.map((doc) => ({ ...doc, id: `${doc.table}_${doc.validFrom}` })))
    await waitFor(() => expect(etdBox()).toBeEnabled())
  })
})

describe('classificação da mudança de ETD no histórico (puro)', () => {
  it('diffControls descreve o ETD previsto como "ETD" com a data legível', async () => {
    await seedPrevision()
    const before = await getControl(PREVISION_ID)
    const after = { ...before, draft: { ...before.draft, etd: '2026-11-30' } }
    const { changes } = diffControls(before, after)
    expect(changes).toEqual([expect.objectContaining({ label: 'ETD', before: '10/12/2026', after: '30/11/2026' })])
  })
})

describe('aba Itens da Previsão', () => {
  it('legenda "DBCorp", pedido e fornecedor como subnotas, e a grade editável (item de amostra com s/v ligado)', async () => {
    await seedPrevision()
    await renderLoaded(`/controle/${PREVISION_ID}?aba=itens`)
    const legend = screen.getByText('DBCorp', { selector: '.ctl-src--d' })
    expect(legend.closest('h3')).toHaveTextContent('DBCorp PO, pedido, descrição, kg')
    expect(screen.getAllByText('pedido 9101')).toHaveLength(2)
    expect(screen.getAllByText('ALFA CHEM').length).toBeGreaterThan(0)
    expect(screen.getAllByText('ALFA CHEM')[0]).toHaveClass('ctl-sub-note')

    // PO, SQ, descrição e kg do item do DBCorp também se digitam na grade
    expect(screen.getByRole('textbox', { name: 'Quantidade kg de RESINA OMEGA' })).toBeEnabled()
    expect(screen.queryByTitle(/Vem do DBCorp|Vem de Chegadas/)).toBeNull()
    // o item de amostra entra como "sem valor comercial"
    expect(screen.getByRole('button', { name: /Sem valor comercial: AMOSTRA ACIDO PSI/ })).toHaveAttribute('aria-pressed', 'true')
  })
})

describe('aba Itens da Previsão: layout, selo s/v e total', () => {
  const cssText = () => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../src/features/controle/controle-previsao.css'), 'utf8').replace(/\r\n/g, '\n')

  it('a descrição não encolhe: a tabela leva a classe do DBCorp e a subnota do fornecedor quebra a linha (sem alargar a coluna da PO)', async () => {
    await seedPrevision()
    await renderLoaded(`/controle/${PREVISION_ID}?aba=itens`)
    const table = screen.getAllByRole('table')[0]
    expect(table).toHaveClass('ctl-items-dbcorp')
    expect(screen.getAllByText('ALFA CHEM')[0]).toHaveClass('ctl-sub-note', 'ctl-sub-note--supplier')
    const css = cssText()
    expect(css).toContain('.ctl-items-dbcorp .ctl-desc {\n  min-width: 190px;')
    expect(css).toContain('.ctl-sub-note--supplier {\n  max-width: 160px;\n  white-space: normal;')
  })

  it('o controle vinculado não ganha a classe nem a subnota (layout intacto)', async () => {
    window.localStorage.setItem(CONTROLS_KEY, JSON.stringify([{ ...makeControl('proc-a'), createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' }]))
    await renderLoaded('/controle/proc-a?aba=itens')
    expect(screen.getAllByRole('table')[0]).not.toHaveClass('ctl-items-dbcorp')
    expect(document.querySelector('.ctl-sub-note--supplier')).toBeNull()
  })

  it('visualização (leitura): o item sem valor comercial (amostra) leva o selo "s/v" ao lado da PO; os demais não', async () => {
    await seedPrevision()
    listControlsOverride.current = () => new Promise(() => {}) // busca do vínculo pendente: a aba fica em leitura
    await renderLoaded(`/controle/${PREVISION_ID}?aba=itens`)
    const badges = screen.getAllByText('s/v')
    expect(badges).toHaveLength(1)
    expect(badges[0]).toHaveClass('ctl-badge', 'ctl-badge--warn')
    expect(badges[0]).toHaveAttribute('title', 'Sem valor comercial: o item não entra no custo')
    const row = badges[0].closest('tr')
    expect(row).toHaveTextContent('BETA SAMPLE 903-26')
    expect(row).toHaveTextContent('s/v')
  })

  it('rodapé: o total de kg exclui a amostra, como o kg do cabeçalho', async () => {
    await seedPrevision()
    await renderLoaded(`/controle/${PREVISION_ID}?aba=itens`)
    const footer = screen.getAllByRole('table')[0].querySelector('tfoot')
    // 1.000 + 500,5 + 2.000 + 800 = 4.300,5 (a amostra de 5 kg fica de fora); o rodapé mostra 0 casas
    expect(footer).toHaveTextContent('4.301')
    expect(footer).not.toHaveTextContent('4.306')
    expect(screen.getByText('4.300,5 kg')).toBeInTheDocument()
  })

  it('rodapé do controle vinculado segue somando todos os itens (itemsKg do motor)', async () => {
    window.localStorage.setItem(CONTROLS_KEY, JSON.stringify([{ ...makeControl('proc-a'), createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' }]))
    await renderLoaded('/controle/proc-a?aba=itens')
    expect(screen.getAllByRole('table')[0].querySelector('tfoot')).toHaveTextContent('2.000')
  })

  it('grade: a subnota do fornecedor aparece sob a PO e o selo de visualização some (fica o botão s/v)', async () => {
    await seedPrevision()
    await renderLoaded(`/controle/${PREVISION_ID}?aba=itens`)
    const supplier = screen.getAllByText('ALFA CHEM')[0]
    expect(supplier).toHaveClass('ctl-sub-note', 'ctl-sub-note--supplier')
    expect(supplier.closest('td').querySelector('input')).toHaveValue('ALFA SEA 901-26')
    expect(screen.getAllByText('BETA TRADING', { selector: '.ctl-sub-note' })).toHaveLength(2)
    expect(document.querySelector('.ctl-prev-sv')).toBeNull()
    expect(screen.getAllByRole('button', { name: /Sem valor comercial:/ }).length).toBeGreaterThan(0)
  })
})

describe('Adicional CFR sem frete (Previsão)', () => {
  it('Resumo: "–" e "frete ainda não informado" enquanto não há frete; com frete mostra o valor', async () => {
    await seedPrevision()
    const { unmount } = await renderLoaded()
    const card = screen.getByText('Adicional CFR', { selector: '.ctl-kpi__l' }).parentElement
    expect(within(card).getByText('–', { selector: '.ctl-kpi__v' })).toBeInTheDocument()
    expect(card).toHaveTextContent('frete ainda não informado')
    expect(card).not.toHaveTextContent('0,0000')
    unmount()

    const stored = JSON.parse(window.localStorage.getItem(CONTROLS_KEY))
    stored[0].draft = { ...stored[0].draft, oceanFreightPerCntrUsd: 1000, containers: 1 }
    window.localStorage.setItem(CONTROLS_KEY, JSON.stringify(stored))
    await renderLoaded()
    const withFreight = screen.getByText('Adicional CFR', { selector: '.ctl-kpi__l' }).parentElement
    expect(withFreight).toHaveTextContent(/US\$ 0,2323/) // 1.000 ÷ 4.305,5 kg dos itens
    expect(withFreight).not.toHaveTextContent('frete ainda não informado')
  })

  it('controle vinculado sem frete segue mostrando o valor do motor (comportamento antigo)', async () => {
    const control = makeControl('proc-a', { draft: { containers: 1, etd: '2030-03-11', eta: '2030-04-20', pod: 'ITAPOA' } })
    window.localStorage.setItem(CONTROLS_KEY, JSON.stringify([{ ...control, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' }]))
    await renderLoaded('/controle/proc-a')
    const card = screen.getByText('Adicional CFR', { selector: '.ctl-kpi__l' }).parentElement
    expect(card).toHaveTextContent('US$ 0,0000')
  })
})

describe('meta de kg do cabeçalho', () => {
  it('o item sem PO que não é amostra conta no kg (mas não vira pedido)', async () => {
    await seedPrevision()
    const stored = JSON.parse(window.localStorage.getItem(CONTROLS_KEY))
    stored[0].items.push({ id: 'x-sem-po', order: stored[0].items.length, po: '', description: 'ITEM SEM PO', qtyKg: 100, source: 'manual' })
    window.localStorage.setItem(CONTROLS_KEY, JSON.stringify(stored))
    await renderLoaded()
    expect(screen.getByText('4.400,5 kg')).toBeInTheDocument()
    expect(screen.getByText('3 pedidos')).toBeInTheDocument()
    expect(screen.getByText('3 fornecedores')).toBeInTheDocument()
  })

  it('o item marcado sem valor comercial (s/v) sai do kg mesmo com PO comum', async () => {
    await seedPrevision()
    const stored = JSON.parse(window.localStorage.getItem(CONTROLS_KEY))
    stored[0].items.find((item) => item.po === 'TETA SEA 908-26').excludedFromCost = true
    window.localStorage.setItem(CONTROLS_KEY, JSON.stringify(stored))
    await renderLoaded()
    expect(screen.getByText('3.500,5 kg')).toBeInTheDocument()
  })
})

describe('aba Histórico da Previsão', () => {
  it('lê os registros em vez do texto de "somente leitura"', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await user.click(screen.getByRole('tab', { name: 'Histórico' }))
    expect(await screen.findByText('Previsão criada a partir dos pedidos do DBCorp')).toBeInTheDocument()
    expect(screen.queryByText(/Controle histórico \(somente leitura\)/)).toBeNull()
  })
})

describe('Previsão já vinculada', () => {
  async function seedLinked() {
    await seedPrevision()
    const stored = JSON.parse(window.localStorage.getItem(CONTROLS_KEY))
    stored.push({
      ...makeControl('proc-con'),
      processRef: NAME,
      sheetName: NAME,
      kind: 'CONSOLIDADO',
      createdAt: '2026-11-26T00:00:00.000Z',
      updatedAt: '2026-11-26T00:00:00.000Z',
    })
    window.localStorage.setItem(CONTROLS_KEY, JSON.stringify(stored))
  }

  it('avisa, leva ao controle vinculado e desliga a edição e o vínculo', async () => {
    await seedLinked()
    await renderLoaded()
    const notice = await screen.findByText(/já foi vinculada ao processo/)
    expect(notice).toHaveTextContent(`Esta previsão já foi vinculada ao processo ${NAME}.`)
    expect(screen.getByRole('link', { name: 'Abrir controle vinculado' })).toHaveAttribute('href', '/controle/proc-con')
    expect(screen.queryByRole('button', { name: /Editar valores/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Vincular a um processo' })).toBeNull()
    expect(screen.queryByText(/Este controle ainda não tem processo/)).toBeNull()
  })

  it('já vinculada: o packing list (aba Draft) fica somente leitura e "Atualizar PTAX" fica desligado, com o motivo', async () => {
    const user = userEvent.setup()
    await seedLinked()
    await renderLoaded()
    await screen.findByText(/já foi vinculada ao processo/)
    const ptax = screen.getByRole('button', { name: 'Atualizar PTAX' })
    expect(ptax).toBeDisabled()
    expect(ptax).toHaveAttribute('title', 'Esta previsão já foi vinculada: o PTAX segue no controle do processo')
    await user.click(screen.getByRole('tab', { name: 'Draft' }))
    const cell = screen.getByLabelText('PO da linha 1')
    expect(cell).toHaveAttribute('readonly')
    // sem a barra de colar e sem "Remover linha": nada grava
    expect(screen.queryByRole('button', { name: 'Desfazer' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Remover linha/ })).toBeNull()
  })

  it('sem vínculo: o packing list (aba Draft) e "Atualizar PTAX" seguem graváveis', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await waitFor(() => expect(screen.getByRole('button', { name: /Editar valores/ })).toBeEnabled())
    expect(screen.getByRole('button', { name: 'Atualizar PTAX' })).toBeEnabled()
    await user.click(screen.getByRole('tab', { name: 'Draft' }))
    expect(screen.getByLabelText('PO da linha 1')).not.toHaveAttribute('readonly')
    expect(screen.getByRole('button', { name: 'Desfazer' })).toBeInTheDocument()
  })

  it('busca do vínculo pendente: "Atualizar PTAX", "Vincular" e o packing list (Draft) ficam desligados; ao resolver sem vínculo, ligam', async () => {
    const user = userEvent.setup()
    let release
    listControlsOverride.current = () => new Promise((resolve) => { release = resolve })
    await seedPrevision()
    await renderLoaded()
    const ptax = screen.getByRole('button', { name: 'Atualizar PTAX' })
    const link = screen.getByRole('button', { name: 'Vincular a um processo' })
    expect(ptax).toBeDisabled()
    expect(ptax).toHaveAttribute('title', 'Verificando se a previsão já foi vinculada…')
    expect(link).toBeDisabled()
    expect(link).toHaveAttribute('title', 'Verificando se a previsão já foi vinculada…')
    await user.click(screen.getByRole('tab', { name: 'Draft' }))
    expect(screen.getByLabelText('PO da linha 1')).toHaveAttribute('readonly')
    expect(screen.queryByRole('button', { name: 'Desfazer' })).toBeNull()

    release([])
    await waitFor(() => expect(screen.getByRole('button', { name: 'Atualizar PTAX' })).toBeEnabled())
    expect(screen.getByRole('button', { name: 'Vincular a um processo' })).toBeEnabled()
    expect(screen.getByLabelText('PO da linha 1')).not.toHaveAttribute('readonly')
  })

  it('busca pendente e depois com vínculo: PTAX, Vincular e Draft nunca ficam graváveis', async () => {
    let release
    listControlsOverride.current = () => new Promise((resolve) => { release = resolve })
    await seedLinked()
    await renderLoaded()
    expect(screen.getByRole('button', { name: 'Atualizar PTAX' })).toBeDisabled()
    release(JSON.parse(window.localStorage.getItem(CONTROLS_KEY)).map((item) => ({ ...item, createdAt: null, updatedAt: null })))
    await screen.findByText(/já foi vinculada ao processo/)
    expect(screen.getByRole('button', { name: 'Atualizar PTAX' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Vincular a um processo' })).toBeNull()
  })

  it('packing list sujo (draftDirty) desliga o "Vincular", com o motivo', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Vincular a um processo' })).toBeEnabled())
    await user.click(screen.getByRole('tab', { name: 'Draft' }))
    const cell = screen.getByLabelText('Peso líquido da linha 1')
    await user.click(cell)
    await user.type(cell, '7')
    await user.tab()
    const button = screen.getByRole('button', { name: 'Vincular a um processo' })
    await waitFor(() => expect(button).toBeDisabled())
    expect(button).toHaveAttribute('title', 'Salve ou descarte as alterações antes de vincular')
    // sujo também bloqueia "Editar valores" (mesmo `draftDirty`): o vínculo não abre o modal
    await user.click(button)
    expect(screen.queryByRole('button', { name: 'Fechar' })).toBeNull()
  })

  it('enquanto a busca do vínculo está pendente, "Editar valores" não aparece (sem piscar); ao resolver sem vínculo, aparece', async () => {
    let release
    listControlsOverride.current = () => new Promise((resolve) => { release = resolve })
    await seedPrevision()
    await renderLoaded()
    expect(screen.queryByRole('button', { name: /Editar valores/ })).toBeNull()
    release([])
    expect(await screen.findByRole('button', { name: /Editar valores/ })).toBeEnabled()
  })

  it('enquanto pendente e depois com vínculo: nunca mostra "Editar valores"', async () => {
    let release
    listControlsOverride.current = () => new Promise((resolve) => { release = resolve })
    await seedLinked()
    await renderLoaded()
    expect(screen.queryByRole('button', { name: /Editar valores/ })).toBeNull()
    release(JSON.parse(window.localStorage.getItem(CONTROLS_KEY)).map((item) => ({ ...item, createdAt: null, updatedAt: null })))
    await screen.findByText(/já foi vinculada ao processo/)
    expect(screen.queryByRole('button', { name: /Editar valores/ })).toBeNull()
  })

  it('se a lista falhar, a Previsão abre sem vínculo conhecido e a edição fica disponível', async () => {
    listControlsOverride.current = () => Promise.reject(new Error('sem rede'))
    await seedPrevision()
    await renderLoaded()
    expect(await screen.findByRole('button', { name: /Editar valores/ })).toBeEnabled()
  })

  it('sem controle vinculado o aviso não aparece e a edição fica disponível', async () => {
    await seedPrevision()
    await renderLoaded()
    await waitFor(() => expect(screen.getByRole('button', { name: /Editar valores/ })).toBeEnabled())
    expect(screen.queryByText(/já foi vinculada ao processo/)).toBeNull()
  })

  it('o controle vinculado e o histórico não leem a lista de controles nem ganham o banner', async () => {
    window.localStorage.setItem(CONTROLS_KEY, JSON.stringify([{ ...makeControl('proc-a'), createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' }]))
    await renderLoaded('/controle/proc-a')
    expect(screen.queryByText(/Este controle ainda não tem processo/)).toBeNull()
    expect(screen.getByRole('tab', { name: 'Prazos e lavagem' })).toBeEnabled()
    expect(screen.queryByText('Previsão', { selector: '.ctl-badge' })).toBeNull()
  })
})

describe('vínculo pela tela (botão do banner → modal → transação do repositório real)', () => {
  const CON_PROCESS = {
    id: 'proc-con',
    name: NAME,
    processNumber: NAME,
    category: 'CONSOLIDADO',
    incoterm: 'FOB',
    destination: 'NAVEGANTES',
    etd: '2026-12-20',
    eta: '2027-01-30',
    containers: [{ id: 'c1' }],
    purchaseOrders: [{ po: 'ALFA SEA 901-26' }, { po: 'BETA SEA 902-26' }],
    items: [
      { id: 'pi-1', commercialName: 'RESINA OMEGA', quantity: 1000, poNumber: 'ALFA SEA 901-26' },
      { id: 'pi-2', commercialName: 'ACIDO PSI', quantity: 2000, poNumber: 'BETA SEA 902-26' },
    ],
  }

  it('o botão abre o modal só com o CON; vincular grava o controle do processo, regrava a Previsão e abre o novo controle', async () => {
    const user = userEvent.setup()
    // ETD previsto 30/11 (Itapoá mínimo 500) e preço digitado no 1º item; o ETA do processo (30/01/2027) pega a vigência de 01/12 (600)
    await seedPrevision({ etdKey: '2026-11-30' })
    const stored = JSON.parse(window.localStorage.getItem(CONTROLS_KEY))
    stored[0].items[0].priceUsd = 2.5
    window.localStorage.setItem(CONTROLS_KEY, JSON.stringify(stored))
    processesOverride.current = async () => [
      CON_PROCESS,
      { ...CON_PROCESS, id: 'proc-fcl', name: 'OMEGA SEA 777-26', processNumber: 'OMEGA SEA 777-26', category: 'FCL' },
    ]
    await renderLoaded()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Vincular a um processo' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: 'Vincular a um processo' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fechar' })).toHaveFocus())
    expect(await screen.findByRole('button', { name: `Vincular a ${NAME}` })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Vincular a OMEGA SEA 777-26' })).toBeNull()

    await user.click(screen.getByRole('button', { name: `Vincular a ${NAME}` }))
    expect(screen.getByText(/O ETD do processo substitui o previsto/)).toBeInTheDocument()
    expect(screen.getByText(/Os valores digitados \(preços, custos, frete, câmbio\) ficam/)).toBeInTheDocument()
    expect(screen.getByText('Não dá para desfazer pelo Portal.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Vincular e abrir' }))

    // abre o controle do processo (mesma tela, outra rota): selo de vinculado e ETD do processo, sem "previsto"
    expect(await screen.findByText('Vinculado ao processo em Chegadas')).toBeInTheDocument()
    expect(fact('ETD')).toHaveTextContent('20/12/2026')
    expect(fact('ETD')).not.toHaveTextContent('previsto')

    const linked = await getControl('proc-con')
    expect(linked).toMatchObject({ processId: 'proc-con', processRef: NAME, sheetName: NAME, status: 'andamento', kind: 'CONSOLIDADO', source: 'portal', revision: 1 })
    expect(linked.draft).toMatchObject({ etd: '2026-12-20', eta: '2027-01-30' })
    expect(linked.tariffs.itapoa.values.minimumBrl).toBe(600)
    expect(linked.ptax).toMatchObject({ rate: 5, source: 'bcb' })
    const bySource = Object.fromEntries(linked.items.map((item) => [item.description, item]))
    expect(bySource['RESINA OMEGA']).toMatchObject({ source: 'chegadas', processItemId: 'pi-1', priceUsd: 2.5, qtyKg: 1000 })
    expect(bySource['ACIDO PSI']).toMatchObject({ source: 'chegadas', processItemId: 'pi-2' })
    expect(bySource['SOLVENTE PI'].source).toBe('dbcorp')
    expect(linked.items.reduce((sum, item) => sum + item.qtyKg, 0)).toBe(4305.5) // 1.000 + 500,5 + 2.000 + 5 + 800: nada dobra

    const prevision = await getControl(PREVISION_ID)
    expect(prevision).toMatchObject({ processId: null, status: 'previsao', revision: 2 })
    expect((await listControlHistory('proc-con')).map((entry) => [entry.kind, entry.revision])).toEqual([['criacao', 1]])
    expect((await listControlHistory(PREVISION_ID)).map((entry) => [entry.kind, entry.revision])).toEqual([['vinculo', 2], ['criacao', 1]])
  })

  it('com edição por salvar o botão fica desligado, com o motivo', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await user.click(await screen.findByRole('button', { name: /Editar valores/ }))
    const button = screen.getByRole('button', { name: 'Vincular a um processo' })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('title', 'Salve ou descarte as alterações antes de vincular')
  })
})

describe('CSS (controle-previsao.css)', () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../src/features/controle/controle-previsao.css'), 'utf8').replace(/\r\n/g, '\n')

  it('só tokens: nenhuma cor literal', () => {
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(css).not.toMatch(/\b(?:rgb|hsl)a?\(/)
  })

  it('banner azul com os tokens info, raio 14px e botão à direita; aba travada com opacidade .5 e cursor padrão', () => {
    const banner = css.slice(css.indexOf('.ctl-prev-bn {'), css.indexOf('}', css.indexOf('.ctl-prev-bn {')) + 1)
    expect(banner).toContain('background: var(--info-50)')
    expect(banner).toContain('color: var(--info-700)')
    expect(banner).toContain('border-radius: 14px')
    expect(banner).toContain('padding: 12px 14px')
    expect(banner).toContain('font-size: 14px')
    expect(banner).toContain('font-weight: 600')
    expect(css).toContain('.ctl-prev-bn .ctl-prev-bn__btn {\n  margin-left: auto;')
    // foco do ETD: outline transparente (aparece em forced-colors) + anel por box-shadow
    expect(css).toContain('outline: 2px solid transparent;\n  box-shadow: 0 0 0 3px var(--primary-50);')
    expect(css).not.toMatch(/\.ctl-prev-etd:focus \{[^}]*outline: none/)
    expect(css).toContain('.ctl-tabs button[disabled] {\n  opacity: 0.5;\n  cursor: default;')
  })
})
