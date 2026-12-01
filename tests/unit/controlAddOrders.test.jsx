// "Adicionar pedidos" na grade de itens da PREVISÃO (F6 + G3): reabre a lista de pedidos do DBCorp (planilha anexada, lida no navegador),
// acrescenta os escolhidos como itens `dbcorp` no fim da grade da aba Itens (sem "Editar valores") e grava no "Salvar itens" com a
// trava de revisão e 1 registro de histórico. Repositório REAL no fallback local (sem Firebase); só o leitor da planilha e as
// vigências são mockados. 100% sintético (ver `previsionSynthetic.js`): CON CN 901-26, ALFA/BETA/TETA, PEDIDO 9xxx.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

const mockUseAuth = vi.fn()
const mockListTariffs = vi.fn()
const mockRead = vi.fn()
const listControlsOverride = { current: null } // quando preenchido, substitui a leitura real da lista de controles
const updateEditsOverride = { current: null } // quando preenchido, substitui a gravação real da edição (segura o "salvando")

vi.mock('../../src/hooks/useAuth', () => ({ default: () => mockUseAuth() }))
vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/controlTariffsRepository', () => ({
  listControlTariffs: (...args) => mockListTariffs(...args),
}))
vi.mock('../../src/services/controlsRepository', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    listControls: (...args) => (listControlsOverride.current ?? actual.listControls)(...args),
    updateControlEdits: (...args) => (updateEditsOverride.current ?? actual.updateControlEdits)(...args),
  }
})
vi.mock('../../src/services/controlFupRepository', () => ({
  getControlFupPrices: vi.fn().mockResolvedValue([]),
  listControlFupPrices: vi.fn().mockResolvedValue([]),
}))
vi.mock('../../src/features/erp/readDbcorpWorkbook', () => ({
  readDbcorpWorkbook: (...args) => mockRead(...args),
}))
// O limite real é 500 itens: renderizar 500 linhas editáveis no jsdom leva mais de 1 minuto. Aqui ele vale 4 (a Previsão
// sintética tem 2 itens; ALFA + BETA + TETA ocupam 4). A validação de `validateControlDraft` segue com o limite real.
vi.mock('../../src/features/controle/controlModel', async (importOriginal) => ({ ...(await importOriginal()), CONTROL_MAX_ITEMS: 4 }))

import ControlDetailPage from '../../src/features/controle/ControlDetailPage'
import { UnsavedChangesProvider } from '../../src/contexts/UnsavedChangesContext'
import { listConsolidationOrders } from '../../src/features/controle/consolidationOrders'
import { clearConsolidationSheetCache } from '../../src/features/controle/consolidationSheet'
import { buildPrevisionFromOrders } from '../../src/features/controle/previsionControl'
import { createPrevisionControl, getControl, listControlHistory } from '../../src/services/controlsRepository'
import { PREVISION_TARIFF_DOCS, PREVISION_TODAY, makePrevisionLooseRows, makePrevisionRows } from './previsionSynthetic'
import { makeControl } from './controlSynthetic'

const PROFILE = { uid: 'admin-1', name: 'Admin', role: 'admin' }
const NAME = 'CON CN 901-26'
const PREVISION_ID = 'prev-con-cn-901-26'
const CONTROLS_KEY = 'sq-comex-controls'
const ITEMS_URL = `/controle/${PREVISION_ID}?aba=itens`

let counter = 0
const createId = () => `pid-${(counter += 1)}`

// Previsão sintética SÓ com o pedido ALFA SEA 901-26 (2 itens, 1.500,5 kg): BETA, a amostra BETA e TETA ficam para adicionar.
async function seedPrevision({ pedidos = ['ALFA SEA 901-26'] } = {}) {
  const all = listConsolidationOrders(makePrevisionRows(), { controls: [], todayKey: PREVISION_TODAY }).orders
  const { control } = buildPrevisionFromOrders({
    name: NAME,
    etdKey: '2026-12-10',
    orders: all.filter((order) => pedidos.includes(order.poRef)),
    tariffDocs: PREVISION_TARIFF_DOCS,
    ptax: { rate: 5, quotedAt: '2026-11-24', source: 'bcb' },
    todayKey: PREVISION_TODAY,
    createId,
  })
  await createPrevisionControl(control, PROFILE)
}

function renderDetail(url) {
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

async function renderLoaded(url = ITEMS_URL) {
  const utils = renderDetail(url)
  await screen.findByRole('tablist', { name: 'Seções do controle' })
  return utils
}

const file = () => new File(['x'], 'FUP_TESTE.xlsx')
const addButton = () => screen.queryByRole('button', { name: 'Adicionar pedidos' })
const dialog = () => screen.getByRole('dialog', { name: 'Adicionar pedidos' })
const itemRows = () => [...screen.getAllByRole('table')[0].querySelectorAll('tbody tr')]
const poList = () => itemRows().map((row) => row.querySelector('input[data-col="po"]')?.value)

// A grade da aba Itens já abre editável: só espera o botão (que depende da busca do vínculo terminar).
async function startEdit() {
  await waitFor(() => expect(addButton()).toBeEnabled())
}

// Abre a lista; anexa a planilha só quando o passo a pede (depois de lida, ela fica na sessão do navegador).
async function openList(user) {
  await user.click(addButton())
  await screen.findByRole('dialog', { name: 'Adicionar pedidos' })
  // o Modal move o foco para o 1º botão 30 ms depois de abrir: espera isso antes de digitar/clicar
  await waitFor(() => expect(screen.getByRole('button', { name: 'Fechar' })).toHaveFocus())
  await waitFor(() => expect(screen.queryByLabelText('Escolher planilha') ?? screen.queryByLabelText('Buscar pedido')).not.toBeNull())
  const picker = screen.queryByLabelText('Escolher planilha')
  if (picker) await user.upload(picker, file())
  await screen.findByLabelText('Buscar pedido')
}

const box = (po) => screen.getByRole('checkbox', { name: `Incluir ${po}` })

beforeEach(() => {
  window.localStorage.clear()
  listControlsOverride.current = null
  updateEditsOverride.current = null
  clearConsolidationSheetCache()
  vi.clearAllMocks()
  mockUseAuth.mockReturnValue({ profile: PROFILE })
  mockListTariffs.mockResolvedValue(PREVISION_TARIFF_DOCS.map((doc) => ({ ...doc, id: `${doc.table}_${doc.validFrom}` })))
  mockRead.mockResolvedValue({ rows: makePrevisionLooseRows(), warnings: [], meta: { fileName: 'FUP_TESTE.xlsx', sheetName: 'Sheet', rowCount: 9 } })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('botão "Adicionar pedidos"', () => {
  it('aparece na grade da aba Itens da Previsão (sem "Editar valores"), ao lado de "Preencher com o DBCorp"', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    expect(addButton()).toBeNull() // aba Resumo
    await user.click(screen.getByRole('tab', { name: 'Itens e custos' }))
    await startEdit(user)
    expect(screen.queryByRole('button', { name: /Editar valores/ })).toBeNull()
    const fill = screen.getByRole('button', { name: /Preencher com o DBCorp/ })
    expect(addButton().parentElement).toBe(fill.parentElement)
    expect(addButton().querySelector('svg')).not.toBeNull()

    await user.click(screen.getByRole('tab', { name: 'Custos operacionais' }))
    expect(addButton()).toBeNull()
    // com a sessão "Editar valores" aberta a grade fica só leitura: o botão some
    await user.click(screen.getByRole('button', { name: /Editar valores/ }))
    await user.click(screen.getByRole('tab', { name: 'Itens e custos' }))
    expect(addButton()).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Sair da edição' }))
    expect(addButton()).toBeEnabled()
  })

  it('não existe no controle vinculado a um processo', async () => {
    const user = userEvent.setup()
    window.localStorage.setItem(CONTROLS_KEY, JSON.stringify([{ ...makeControl('proc-a'), createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' }]))
    await renderLoaded('/controle/proc-a?aba=itens')
    expect(screen.getByRole('button', { name: /Preencher com o DBCorp/ })).toBeInTheDocument()
    expect(addButton()).toBeNull()
  })

  it('não existe no histórico (somente leitura)', async () => {
    const hist = { ...makeControl('hist-x', { status: 'historico', processId: null, sheetName: 'ABA X' }), createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' }
    window.localStorage.setItem(CONTROLS_KEY, JSON.stringify([hist]))
    await renderLoaded('/controle/hist-x?aba=itens')
    expect(screen.queryByRole('button', { name: /Editar valores/ })).toBeNull()
    expect(addButton()).toBeNull()
  })

  it('não existe na Previsão já vinculada a um processo (edição desligada)', async () => {
    await seedPrevision()
    const linked = { ...makeControl('proc-linked', { processRef: NAME, sheetName: NAME }), createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' }
    listControlsOverride.current = async () => [linked]
    await renderLoaded()
    expect(await screen.findByText(/já foi vinculada ao processo/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Editar valores/ })).toBeNull()
    expect(addButton()).toBeNull()
  })

  it('não existe enquanto a busca do vínculo está pendente', async () => {
    await seedPrevision()
    listControlsOverride.current = () => new Promise(() => {})
    await renderLoaded()
    expect(screen.queryByRole('button', { name: /Editar valores/ })).toBeNull()
    expect(addButton()).toBeNull()
  })
})

describe('lista de pedidos do DBCorp', () => {
  it('abre com os mesmos passos da Consolidada: planilha anexada aqui, busca, amostras e escolha', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await startEdit(user)
    await user.click(addButton())

    const modal = await screen.findByRole('dialog', { name: 'Adicionar pedidos' })
    expect(within(modal).getByRole('heading', { name: 'Adicionar pedidos' })).toBeInTheDocument()
    expect(within(modal).getByText('Escolha os pedidos do DBCorp que entram nesta previsão. Os itens vão para o fim da lista.')).toBeInTheDocument()
    expect(await within(modal).findByText('Anexe a planilha do DBCorp')).toBeInTheDocument()
    expect(mockRead).not.toHaveBeenCalled()

    await user.upload(within(modal).getByLabelText('Escolher planilha'), file())
    expect(await within(modal).findByText('Planilha do DBCorp: FUP_TESTE.xlsx')).toBeInTheDocument()
    expect(within(modal).getByText(/nada é guardado no Portal/)).toBeInTheDocument()
    expect(within(modal).getByLabelText('Buscar pedido')).toBeInTheDocument()
    expect(within(modal).getByText('REF. EMBARQUE = LCL - FOB SHANGHAI')).toBeInTheDocument()
    expect(within(modal).getByRole('checkbox', { name: 'Mostrar amostras' })).toBeChecked()
    // BETA, a amostra BETA e TETA; o ALFA já está nesta Previsão (inclusive o que ainda não foi salvo) e some
    expect(box('BETA SEA 902-26')).not.toBeChecked()
    expect(box('BETA SAMPLE 903-26')).toBeInTheDocument()
    expect(box('TETA SEA 908-26')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'Incluir ALFA SEA 901-26' })).toBeNull()
    expect(within(modal).getByText(/Pedidos que já estão em outro controle consolidado não aparecem \(ex\.: os do CON CN 901-26\)\./)).toBeInTheDocument()
    expect(within(modal).getByRole('button', { name: 'Adicionar à previsão' })).toBeDisabled()
    expect(within(modal).queryByRole('button', { name: 'Continuar' })).toBeNull()
  })

  it('a busca filtra pelo pedido, fornecedor ou produto', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await startEdit(user)
    await openList(user)
    await user.type(screen.getByLabelText('Buscar pedido'), 'glicol')
    expect(screen.queryByRole('checkbox', { name: 'Incluir BETA SEA 902-26' })).toBeNull()
    expect(box('TETA SEA 908-26')).toBeInTheDocument()
    await user.clear(screen.getByLabelText('Buscar pedido'))
    await user.type(screen.getByLabelText('Buscar pedido'), 'nada disso')
    expect(screen.getByText('Nenhum pedido com essa busca.')).toBeInTheDocument()
  })

  it('o total do rodapé conta pedidos, kg e fornecedores (amostra fora de pedidos e kg)', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await startEdit(user)
    await openList(user)
    await user.click(box('BETA SEA 902-26'))
    await user.click(box('BETA SAMPLE 903-26'))
    await user.click(box('TETA SEA 908-26'))
    const footer = dialog().querySelector('.ctl-nc-tot')
    expect(footer).toHaveTextContent('2 pedidos · 2.800 kg · 2 fornecedores')
  })

  it('"Fechar" e Esc descartam a escolha sem mexer na edição', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await startEdit(user)
    await openList(user)
    await user.click(box('BETA SEA 902-26'))
    await user.click(screen.getByRole('button', { name: 'Fechar' }))
    expect(screen.queryByRole('dialog', { name: 'Adicionar pedidos' })).toBeNull()
    expect(poList()).toEqual(['ALFA SEA 901-26', 'ALFA SEA 901-26'])
    expect(screen.getByRole('button', { name: 'Salvar itens' })).toBeDisabled()
    expect(addButton()).toHaveFocus()

    await openList(user)
    expect(box('BETA SEA 902-26')).not.toBeChecked()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Adicionar pedidos' })).toBeNull()
  })

  it('pedido que está em OUTRO controle não aparece (a lista é lida de novo ao abrir)', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await startEdit(user)
    const other = { ...makeControl('proc-x', { sheetName: 'OUTRO' }), items: [{ id: 'x', order: 0, po: 'TETA SEA 908-26', description: 'X', qtyKg: 1, source: 'planilha' }] }
    listControlsOverride.current = async () => [other]
    await openList(user)
    expect(screen.queryByRole('checkbox', { name: 'Incluir TETA SEA 908-26' })).toBeNull()
    expect(box('BETA SEA 902-26')).toBeInTheDocument()
    expect(screen.getByText(/Pedidos que já estão em outro controle consolidado não aparecem/)).toBeInTheDocument()
  })

  it('sair da aba Itens enquanto a lista ainda carrega: ela não abre sozinha ao voltar', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await startEdit(user)
    let release
    listControlsOverride.current = () => new Promise((resolve) => { release = resolve })
    await user.click(addButton())
    expect(addButton()).toBeDisabled()
    await user.click(screen.getByRole('tab', { name: 'Resumo' }))
    release([])
    listControlsOverride.current = null
    await user.click(screen.getByRole('tab', { name: 'Itens e custos' }))
    await startEdit(user)
    expect(screen.queryByRole('dialog', { name: 'Adicionar pedidos' })).toBeNull()
    expect(addButton()).toBeEnabled()
  })

  it('sair e voltar à aba Itens ANTES de a primeira leitura terminar: a resposta antiga não abre a janela', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await startEdit(user)
    let release
    listControlsOverride.current = () => new Promise((resolve) => { release = resolve })
    await user.click(addButton())
    await user.click(screen.getByRole('tab', { name: 'Resumo' }))
    listControlsOverride.current = null
    await user.click(screen.getByRole('tab', { name: 'Itens e custos' }))
    await startEdit(user) // já está na grade de novo quando a leitura antiga responde
    await act(async () => {
      release([])
    })
    expect(screen.queryByRole('dialog', { name: 'Adicionar pedidos' })).toBeNull()
    expect(addButton()).toBeEnabled()
    // e a lista segue abrindo normalmente num clique novo
    await openList(user)
    expect(box('BETA SEA 902-26')).toBeInTheDocument()
  })

  it('tirar com × os itens JÁ GRAVADOS de um pedido o devolve à lista (a Previsão salva não o esconde mais)', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await startEdit(user)
    await openList(user)
    expect(screen.queryByRole('checkbox', { name: 'Incluir ALFA SEA 901-26' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Fechar' }))

    for (const name of ['RESINA OMEGA', 'SOLVENTE PI']) {
      await user.click(screen.getByRole('button', { name: `Remover item ${name}` }))
      await user.click(await screen.findByRole('button', { name: 'Remover' }))
    }
    expect(screen.getByText('Nenhum item neste controle.')).toBeInTheDocument()
    expect((await getControl(PREVISION_ID)).items).toHaveLength(2) // ainda gravado: só a prévia mudou
    await openList(user)
    expect(box('ALFA SEA 901-26')).toBeInTheDocument()
  })

  it('erro ao conferir os outros controles: avisa, não abre a lista e deixa tentar de novo', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await startEdit(user)
    listControlsOverride.current = async () => {
      throw Object.assign(new Error('x'), { code: 'permission-denied' })
    }
    await user.click(addButton())
    // o aviso de custo incompleto da Previsão também é um alert: acha o nosso pelo texto
    expect((await screen.findByText(/Não foi possível conferir os pedidos já usados em outros controles/)).closest('[role="alert"]')).not.toBeNull()
    expect(screen.queryByRole('dialog', { name: 'Adicionar pedidos' })).toBeNull()
    expect(mockRead).not.toHaveBeenCalled()

    listControlsOverride.current = null
    await openList(user)
    expect(box('BETA SEA 902-26')).toBeInTheDocument()
    expect(screen.queryByText(/Não foi possível conferir os pedidos/)).toBeNull()
  })
})

describe('acrescentar e salvar', () => {
  async function addBetaAndTeta(user) {
    await openList(user)
    await user.click(box('BETA SEA 902-26'))
    await user.click(box('TETA SEA 908-26'))
    await user.click(screen.getByRole('button', { name: 'Adicionar à previsão' }))
  }

  it('os itens entram no FIM da lista, a janela fecha e nada é gravado até o "Salvar alterações"', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await startEdit(user)
    await addBetaAndTeta(user)

    expect(screen.queryByRole('dialog', { name: 'Adicionar pedidos' })).toBeNull()
    expect(poList()).toEqual(['ALFA SEA 901-26', 'ALFA SEA 901-26', 'BETA SEA 902-26', 'TETA SEA 908-26'])
    expect(screen.getByText('2 itens adicionados do DBCorp. Salve os itens para gravar.')).toBeInTheDocument()
    expect(screen.getByText('Alterações não salvas')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Salvar itens' })).toBeEnabled()
    // os itens do DBCorp chegam sem marca de digitado e prontos para o preço e o NCM
    expect(document.querySelector('.ctl-cell--typed')).toBeNull()
    expect(screen.getByLabelText('Preço US$ de ACIDO PSI')).toBeInTheDocument()
    expect((await getControl(PREVISION_ID)).items).toHaveLength(2)
    expect(mockRead).toHaveBeenCalledTimes(1)
  })

  it('1 item adicionado fica no singular', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await startEdit(user)
    await openList(user)
    await user.click(box('TETA SEA 908-26'))
    await user.click(screen.getByRole('button', { name: 'Adicionar à previsão' }))
    expect(screen.getByText('1 item adicionado do DBCorp. Salve os itens para gravar.')).toBeInTheDocument()
    // o foco volta para o botão que abriu a janela
    expect(addButton()).toHaveFocus()
  })

  it('salvar grava os itens dbcorp em ordem sequencial, com a trava de revisão e 1 registro de histórico', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await startEdit(user)
    await addBetaAndTeta(user)
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    expect(await screen.findByText('Itens salvos.')).toBeInTheDocument()

    const saved = await getControl(PREVISION_ID)
    expect(saved.revision).toBe(2)
    expect(saved.processId).toBeNull()
    expect(saved.status).toBe('previsao')
    expect(saved.items.map((item) => item.order)).toEqual([0, 1, 2, 3])
    expect(new Set(saved.items.map((item) => item.id)).size).toBe(4)
    expect(saved.items.slice(2)).toEqual([
      { id: 'd-T-201', order: 2, po: 'BETA SEA 902-26', orderNumber: '9102', sqCode: 'SQ-0002', description: 'ACIDO PSI', qtyKg: 2000, supplier: 'BETA TRADING', source: 'dbcorp' },
      { id: 'd-T-801', order: 3, po: 'TETA SEA 908-26', orderNumber: '9108', description: 'GLICOL UPSILON', qtyKg: 800, supplier: 'TETA TRADING', source: 'dbcorp' },
    ])
    // sem preço (guarda D-2): o preço só entra pelo "Preencher com o DBCorp"
    for (const item of saved.items.slice(2)) expect(item).not.toHaveProperty('priceUsd')
    // tarifas, ETD e packing list ficam como estavam (o packing list dos pedidos novos é da aba Draft)
    expect(saved.draft.etd).toBe('2026-12-10')
    expect(saved.packingList.map((line) => line.po)).toEqual(['ALFA SEA 901-26'])

    const entries = await listControlHistory(PREVISION_ID)
    expect(entries.map((entry) => entry.revision)).toEqual([2, 1])
    expect(entries[0].kind).toBe('valores')
    expect(entries[0].summary).toContain('Itens: 2 novos')
  })

  it('meta do cabeçalho: pedidos, fornecedores e kg passam a contar os itens novos depois de salvar', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    expect(screen.getByText('1 pedido')).toBeInTheDocument()
    expect(screen.getByText('1.500,5 kg')).toBeInTheDocument()
    await startEdit(user)
    await addBetaAndTeta(user)
    // a prévia ao vivo já mostra os números novos
    expect(screen.getByText('3 pedidos')).toBeInTheDocument()
    expect(screen.getByText('3 fornecedores')).toBeInTheDocument()
    expect(screen.getByText('4.300,5 kg')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    await screen.findByText('Itens salvos.')
    expect(screen.getByText('4.300,5 kg')).toBeInTheDocument()
  })

  it('amostra: entra desmarcada do custo (sem valor comercial) e fora do kg e da contagem de pedidos; pode entrar sozinha', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await startEdit(user)
    await openList(user)
    await user.click(box('BETA SAMPLE 903-26'))
    // só amostra escolhida: o botão libera (a Previsão já tem pedido) e não há aviso de "ao menos um que não seja amostra"
    expect(screen.getByRole('button', { name: 'Adicionar à previsão' })).toBeEnabled()
    expect(dialog().querySelector('.ctl-nc-tot')).toHaveTextContent('0 pedidos · 0 kg · 1 fornecedor')
    expect(dialog()).not.toHaveTextContent('Amostra não conta como pedido')
    await user.click(screen.getByRole('button', { name: 'Adicionar à previsão' }))

    expect(poList()).toEqual(['ALFA SEA 901-26', 'ALFA SEA 901-26', 'BETA SAMPLE 903-26'])
    expect(screen.getByRole('button', { name: 'Sem valor comercial: AMOSTRA ACIDO PSI' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('1 pedido')).toBeInTheDocument()
    expect(screen.getByText('1.500,5 kg')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    await screen.findByText('Itens salvos.')
    expect((await getControl(PREVISION_ID)).items[2].excludedFromCost).toBe(true)
  })

  it('reabrir a lista antes de salvar não oferece de novo o pedido já adicionado; remover o item com × o devolve', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await startEdit(user)
    await openList(user)
    await user.click(box('BETA SEA 902-26'))
    await user.click(screen.getByRole('button', { name: 'Adicionar à previsão' }))

    await openList(user) // a planilha segue na sessão: não pede de novo
    expect(mockRead).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('checkbox', { name: 'Incluir BETA SEA 902-26' })).toBeNull()
    expect(box('TETA SEA 908-26')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Fechar' }))

    await user.click(screen.getByRole('button', { name: 'Remover item ACIDO PSI' }))
    await user.click(await screen.findByRole('button', { name: 'Remover' }))
    expect(poList()).toEqual(['ALFA SEA 901-26', 'ALFA SEA 901-26'])
    await openList(user)
    expect(box('BETA SEA 902-26')).toBeInTheDocument()
  })

  it('acrescentar na grade e depois mudar o ETD previsto na edição de valores: 2 revisões, cada uma com o seu registro', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await startEdit(user)
    await openList(user)
    await user.click(box('TETA SEA 908-26'))
    await user.click(screen.getByRole('button', { name: 'Adicionar à previsão' }))
    // com a grade por salvar o botão "Vincular" e o "Editar valores" (outras abas) seguem desligados
    expect(screen.getByRole('button', { name: 'Vincular a um processo' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    await screen.findByText('Itens salvos.')

    let saved = await getControl(PREVISION_ID)
    expect(saved.items.map((item) => item.po)).toEqual(['ALFA SEA 901-26', 'ALFA SEA 901-26', 'TETA SEA 908-26'])
    expect(saved.revision).toBe(2)
    expect(saved.draft.etd).toBe('2026-12-10')

    // o ETD vem da edição de valores (outra aba), numa gravação própria
    await user.click(screen.getByRole('tab', { name: 'Custos operacionais' }))
    await user.click(screen.getByRole('button', { name: /Editar valores/ }))
    await waitFor(() => expect(screen.getByLabelText('ETD previsto')).toBeEnabled())
    await user.clear(screen.getByLabelText('ETD previsto'))
    await user.type(screen.getByLabelText('ETD previsto'), '2026-11-30')
    await user.click(screen.getByRole('button', { name: 'Salvar alterações' }))
    await screen.findByText('Alterações salvas.')

    saved = await getControl(PREVISION_ID)
    expect(saved.draft.etd).toBe('2026-11-30')
    expect(saved.items).toHaveLength(3)
    expect(saved.revision).toBe(3)
    const entries = await listControlHistory(PREVISION_ID)
    expect(entries.map((entry) => entry.revision)).toEqual([3, 2, 1])
    expect(entries[1].summary).toContain('Itens: 1 novo')
    expect(entries[0].changes.some((change) => change.label === 'ETD')).toBe(true)
  })

  it('adicionar em DUAS rodadas na mesma grade, com preço digitado: salva os 2 pedidos novos e o preço em 1 revisão', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await startEdit(user)
    await openList(user)
    await user.click(box('BETA SEA 902-26'))
    await user.click(screen.getByRole('button', { name: 'Adicionar à previsão' }))
    await user.type(screen.getByLabelText('Preço US$ de ACIDO PSI'), '12,5')
    await openList(user) // 2ª rodada: parte da grade (com o BETA), não do controle gravado
    await user.click(box('TETA SEA 908-26'))
    await user.click(screen.getByRole('button', { name: 'Adicionar à previsão' }))
    expect(poList()).toEqual(['ALFA SEA 901-26', 'ALFA SEA 901-26', 'BETA SEA 902-26', 'TETA SEA 908-26'])
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    await screen.findByText('Itens salvos.')

    const saved = await getControl(PREVISION_ID)
    expect(saved.items.map((item) => item.id)).toEqual(['d-T-101', 'd-T-102', 'd-T-201', 'd-T-801'])
    expect(saved.items.map((item) => item.order)).toEqual([0, 1, 2, 3])
    expect(saved.items[2].priceUsd).toBe(12.5)
    expect(saved.items[2]).not.toHaveProperty('manualFields') // o preço não é campo de origem
    expect(saved.draft.etd).toBe('2026-12-10')
    expect(saved.revision).toBe(2)
    expect((await listControlHistory(PREVISION_ID)).map((entry) => entry.revision)).toEqual([2, 1])
  })

  it('enquanto salva (gravação pendente) o botão "Adicionar pedidos" fica desabilitado', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await startEdit(user)
    await openList(user)
    await user.click(box('TETA SEA 908-26'))
    await user.click(screen.getByRole('button', { name: 'Adicionar à previsão' }))
    let release
    updateEditsOverride.current = () => new Promise((resolve) => { release = resolve })
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    expect(await screen.findByRole('button', { name: 'Salvando…' })).toBeDisabled()
    expect(addButton()).toBeDisabled()
    await act(async () => {
      release()
    })
  })

  it('"Descartar alterações" desfaz os itens acrescentados', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await startEdit(user)
    await addBetaAndTeta(user)
    await user.click(screen.getByRole('button', { name: 'Descartar alterações' }))
    await user.click(await screen.findByRole('button', { name: 'Descartar' }))
    expect(poList()).toEqual(['ALFA SEA 901-26', 'ALFA SEA 901-26'])
    expect((await getControl(PREVISION_ID)).items).toHaveLength(2)
  })

  it('outra sessão salvou antes: o conflito de revisão aparece e nada é sobrescrito', async () => {
    const user = userEvent.setup()
    await seedPrevision()
    await renderLoaded()
    await startEdit(user)
    await addBetaAndTeta(user)
    const stored = JSON.parse(window.localStorage.getItem(CONTROLS_KEY))
    stored[0].revision = 5
    window.localStorage.setItem(CONTROLS_KEY, JSON.stringify(stored))
    await user.click(screen.getByRole('button', { name: 'Salvar itens' }))
    expect(await screen.findByText(/O controle mudou em outra sessão/)).toBeInTheDocument()
    expect((await getControl(PREVISION_ID)).items).toHaveLength(2)
  })
})

describe('limite de itens por controle (aqui 4; ver o vi.mock de controlModel)', () => {
  it('passar do limite: aviso dentro da janela e nada entra; chegar ao limite entra e trava o botão', async () => {
    const user = userEvent.setup()
    await seedPrevision() // 2 itens: BETA + amostra BETA + TETA = 3 novos passariam de 4
    await renderLoaded()
    await startEdit(user)
    await openList(user)
    await user.click(box('BETA SEA 902-26'))
    await user.click(box('BETA SAMPLE 903-26'))
    await user.click(box('TETA SEA 908-26'))
    await user.click(screen.getByRole('button', { name: 'Adicionar à previsão' }))
    expect(await within(dialog()).findByText(/passaria de 4 itens \(o máximo por controle\)/)).toBeInTheDocument()
    expect(itemRows()).toHaveLength(2)
    expect(screen.getByRole('dialog', { name: 'Adicionar pedidos' })).toBeInTheDocument()

    // mexer na escolha limpa o aviso; sem a amostra são 2 itens novos e cabem
    await user.click(box('BETA SAMPLE 903-26'))
    expect(within(dialog()).queryByText(/passaria de 4 itens/)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Adicionar à previsão' }))
    expect(itemRows()).toHaveLength(4)
    expect(addButton()).toBeDisabled()
    expect(addButton()).toHaveAttribute('title', 'Máximo de 4 itens por controle')
    // o botão que abriu a janela travou: o foco não se perde, vai para "Salvar alterações"
    expect(screen.getByRole('button', { name: 'Salvar itens' })).toHaveFocus()
  })
})
