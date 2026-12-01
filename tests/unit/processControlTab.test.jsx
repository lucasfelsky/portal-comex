// Aba "Controle" no detalhe do processo (C3): criar a partir do processo, sincronia, divergencia e "Atualizar".
// 100% sintetico. `todayKey` fixo; repositorios mockados.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'

const mockGetControl = vi.fn()
const mockCreate = vi.fn()
const mockUpdate = vi.fn()
const mockResolvePtax = vi.fn()
const mockListTariffs = vi.fn()
const forceEmptyPatch = { on: false }

vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
const prazosRoute = { ready: false }
vi.mock('../../src/features/controle/prazosRoute', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    get PRAZOS_PAGE_READY() {
      return prazosRoute.ready
    },
  }
})
vi.mock('../../src/services/controlsRepository', () => ({
  CONTROL_ALREADY_EXISTS_CODE: 'control/already-exists',
  CONTROL_REVISION_CONFLICT_CODE: 'control/revision-conflict',
  getControl: (...args) => mockGetControl(...args),
  createControlFromProcess: (...args) => mockCreate(...args),
  updateControl: (...args) => mockUpdate(...args),
  resolvePtax: (...args) => mockResolvePtax(...args),
}))
vi.mock('../../src/services/controlTariffsRepository', () => ({
  listControlTariffs: (...args) => mockListTariffs(...args),
}))

// Passa direto, menos quando o teste força um patch vazio (seleção que não gera nenhuma alteração).
vi.mock('../../src/features/controle/processToControl', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, applyProcessChanges: (...args) => (forceEmptyPatch.on ? {} : actual.applyProcessChanges(...args)) }
})

import ProcessControlTab from '../../src/features/controle/ProcessControlTab'
import { buildControlFromProcess } from '../../src/features/controle/processToControl'
import { SYNTHETIC_TARIFFS, makeControl } from './controlSynthetic'

const PROFILE = { uid: 'admin-1', name: 'Admin', role: 'admin' }
const TODAY = '2026-11-25'

const TARIFF_DOCS = Object.entries(SYNTHETIC_TARIFFS).map(([table, entry]) => ({
  id: entry.tariffId,
  table,
  validFrom: '2020-01-01',
  values: entry.values,
}))

const fclProcess = (overrides = {}) => ({
  id: 'p-fcl',
  name: 'TESTE FCL 001-26',
  category: 'FCL',
  processNumber: '1001',
  incoterm: 'FOB',
  destination: 'ITAPOA',
  etd: '2030-03-11',
  eta: '2030-04-20',
  containers: [{ id: 'c1' }, { id: 'c2' }],
  items: [
    { id: 'i1', commercialName: 'PROD A', quantity: 1000 },
    { id: 'i2', commercialName: 'PROD B', quantity: 2000 },
  ],
  ...overrides,
})

// Processo CONSOLIDADO e controle sincronizado equivalente (mesmos POs, itens, datas e contêineres).
const conProcess = (overrides = {}) => ({
  id: 'p-con',
  name: 'ACME TESTE 001-26',
  category: 'CONSOLIDADO',
  incoterm: 'FOB',
  destination: 'ITAPOA',
  etd: '2030-03-11',
  eta: '2030-04-20',
  containers: [{ id: 'c1' }],
  purchaseOrders: [{ po: 'PO-A' }, { po: 'PO-B' }],
  items: [
    { id: 'i1', commercialName: 'Item A', quantity: 1000, poNumber: 'PO-A' },
    { id: 'i2', commercialName: 'Item B', quantity: 1000, poNumber: 'PO-B' },
  ],
  ...overrides,
})

function syncedControl(overrides = {}) {
  return makeControl('p-con', {
    kind: 'CONSOLIDADO',
    items: [
      { id: 'c-i1', order: 0, processItemId: 'i1', po: 'PO-A', description: 'Item A', qtyKg: 1000, priceUsd: 2, ncm: '29000000', iiPct: 10, ipiPct: 5, source: 'chegadas' },
      { id: 'c-i2', order: 1, processItemId: 'i2', po: 'PO-B', description: 'Item B', qtyKg: 1000, priceUsd: 3, iiPct: 0, ipiPct: 0, source: 'chegadas' },
    ],
    packingList: [
      { id: 'p1', po: 'PO-A', netKg: 1000, grossKg: 1050, pkgs: 5, plt: 2, cbm: 15 },
      { id: 'p2', po: 'PO-B', netKg: 1000, grossKg: 1050, pkgs: 5, plt: 2, cbm: 15 },
    ],
    ...overrides,
  })
}

function renderTab(process = fclProcess(), props = {}) {
  return render(
    <MemoryRouter>
      <ProcessControlTab process={process} profile={PROFILE} todayKey={TODAY} {...props} />
    </MemoryRouter>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  forceEmptyPatch.on = false
  prazosRoute.ready = false
  mockGetControl.mockResolvedValue(null)
  mockListTariffs.mockResolvedValue(TARIFF_DOCS)
  mockResolvePtax.mockResolvedValue({ rate: 5, quotedAt: '2026-11-24', source: 'bcb' })
  mockCreate.mockResolvedValue({ id: 'p-fcl', revision: 1 })
  mockUpdate.mockResolvedValue({ revision: 4 })
})

describe('sem controle', () => {
  it('texto com as contagens do processo (singular certo)', async () => {
    renderTab()
    expect(await screen.findByRole('heading', { name: 'Este processo ainda não tem controle' })).toBeInTheDocument()
    expect(
      screen.getByText(
        'Ao criar, o Controle copia 1 PO, 2 itens e 3.000 kg, ETD, ETA, porto, incoterm e contêineres. Preço, NCM, II e IPI vêm do DBCorp na próxima importação do FUP.'
      )
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Criar controle a partir do processo/ })).toBeInTheDocument()
  })

  it('so consulta o controle deste processo', async () => {
    renderTab()
    await screen.findByRole('heading', { name: 'Este processo ainda não tem controle' })
    expect(mockGetControl).toHaveBeenCalledWith('p-fcl')
  })

  it('criar: dialogo com o resumo; confirmar chama createControlFromProcess com o controle montado', async () => {
    const user = userEvent.setup()
    renderTab()
    await user.click(await screen.findByRole('button', { name: /Criar controle a partir do processo/ }))
    const dialog = await screen.findByRole('alertdialog')
    expect(await within(dialog).findByText(/Serão copiados 1 PO, 2 itens e 3.000 kg/)).toBeInTheDocument()
    mockGetControl.mockResolvedValue(makeControl('p-fcl'))
    await user.click(within(dialog).getByRole('button', { name: 'Criar controle' }))

    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1))
    const [control, actor] = mockCreate.mock.calls[0]
    expect(control).toMatchObject({ processId: 'p-fcl', processRef: 'TESTE FCL 001-26', status: 'andamento', source: 'portal', kind: 'FCL' })
    expect(control.ptax).toMatchObject({ rate: 5, source: 'bcb', marginPct: 10 })
    expect(control.items).toHaveLength(2)
    expect(actor).toBe(PROFILE)
    expect(await screen.findByText('Controle criado.')).toBeInTheDocument()
  })

  it('o controle criado e exatamente o de buildControlFromProcess', async () => {
    const user = userEvent.setup()
    renderTab()
    await user.click(await screen.findByRole('button', { name: /Criar controle a partir do processo/ }))
    const dialog = await screen.findByRole('alertdialog')
    await within(dialog).findByText(/Serão copiados/)
    await user.click(within(dialog).getByRole('button', { name: 'Criar controle' }))
    await waitFor(() => expect(mockCreate).toHaveBeenCalled())
    const expected = buildControlFromProcess({
      process: fclProcess(),
      tariffDocs: TARIFF_DOCS,
      ptax: { rate: 5, quotedAt: '2026-11-24', source: 'bcb' },
      todayKey: TODAY,
      createId: () => 'x',
    }).control
    const actual = mockCreate.mock.calls[0][0]
    expect({ ...actual, packingList: [] }).toEqual({ ...expected, packingList: [] })
  })

  it('tarifas vazias: mensagem com link para Parametros e nenhuma criacao', async () => {
    const user = userEvent.setup()
    mockListTariffs.mockResolvedValue([])
    renderTab()
    await user.click(await screen.findByRole('button', { name: /Criar controle a partir do processo/ }))
    expect(await screen.findByText('Cadastre as tarifas em Admin › Parâmetros do Controle antes de criar controles.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Abrir Parâmetros do Controle' })).toHaveAttribute('href', '/admin/controle-parametros')
    expect(screen.queryByRole('button', { name: 'Criar controle' })).toBeNull()
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('tabela faltando: cria e o dialogo lista as tarifas ausentes', async () => {
    const user = userEvent.setup()
    mockListTariffs.mockResolvedValue(TARIFF_DOCS.filter((doc) => doc.table !== 'despachante'))
    renderTab()
    await user.click(await screen.findByRole('button', { name: /Criar controle a partir do processo/ }))
    const dialog = await screen.findByRole('alertdialog')
    expect(await within(dialog).findByText('Tarifas ausentes: Despachante (Krueger).')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Criar controle' }))
    await waitFor(() => expect(mockCreate).toHaveBeenCalled())
  })

  it('PTAX falhando: cria sem ptax e mostra a nota', async () => {
    const user = userEvent.setup()
    mockResolvePtax.mockRejectedValue(Object.assign(new Error('x'), { code: 'control/ptax-unavailable' }))
    renderTab()
    await user.click(await screen.findByRole('button', { name: /Criar controle a partir do processo/ }))
    const dialog = await screen.findByRole('alertdialog')
    expect(await within(dialog).findByText('PTAX indisponível agora: use Atualizar PTAX no controle.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Criar controle' }))
    await waitFor(() => expect(mockCreate).toHaveBeenCalled())
    expect('ptax' in mockCreate.mock.calls[0][0]).toBe(false)
  })

  it('processo com mais de 500 itens: o dialogo so avisa, sem criar', async () => {
    const user = userEvent.setup()
    const many = Array.from({ length: 501 }, (_, index) => ({ id: `i${index}`, commercialName: `PROD ${index}`, quantity: 1 }))
    renderTab(fclProcess({ items: many }))
    await user.click(await screen.findByRole('button', { name: /Criar controle a partir do processo/ }))
    const dialog = await screen.findByRole('alertdialog')
    expect(await within(dialog).findByText('Máximo de 500 itens por controle.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Criar controle' }))
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('already-exists: fecha, avisa e recarrega', async () => {
    const user = userEvent.setup()
    mockCreate.mockRejectedValue(Object.assign(new Error('x'), { code: 'control/already-exists' }))
    renderTab()
    await user.click(await screen.findByRole('button', { name: /Criar controle a partir do processo/ }))
    const dialog = await screen.findByRole('alertdialog')
    await within(dialog).findByText(/Serão copiados/)
    mockGetControl.mockResolvedValue(syncedControl())
    await user.click(within(dialog).getByRole('button', { name: 'Criar controle' }))
    expect(await screen.findByText('Este processo já tem controle.')).toBeInTheDocument()
    await waitFor(() => expect(mockGetControl).toHaveBeenCalledTimes(2))
  })

  it('erro ao carregar mostra a faixa e "Tentar de novo"', async () => {
    const user = userEvent.setup()
    mockGetControl.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'permission-denied' }))
    renderTab()
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar o controle')
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('heading', { name: 'Este processo ainda não tem controle' })).toBeInTheDocument()
  })

  it('carregando mostra o skeleton', () => {
    mockGetControl.mockReturnValue(new Promise(() => {}))
    renderTab()
    expect(screen.getByRole('status', { name: 'Carregando controle' })).toBeInTheDocument()
  })
})

describe('com controle: sincronizado', () => {
  it('texto de sincronia e card financeiro com KPIs em "mil"', async () => {
    mockGetControl.mockResolvedValue(syncedControl())
    renderTab(conProcess())
    expect(await screen.findByText('Sincronizado com o processo: 2 itens, 2.000 kg, ETD 11/03, ETA 20/04, 1 contêiner e porto Itapoá conferem.')).toBeInTheDocument()
    expect(screen.queryByText('Chegadas mudou.')).toBeNull()
    expect(screen.getByText('Restrito')).toBeInTheDocument()
    const kpi = (label) => screen.getByText(label, { selector: '.ctl-kpi__l' }).parentElement
    // o motor do caso-base: Net/kg 4,40 (8.806 / 2.000), custo 8.806 e tributos 5.537,5
    expect(kpi('Net/kg op.')).toHaveTextContent('R$ 4,40')
    expect(kpi('Custo op.')).toHaveTextContent('R$ 8,8 mil')
    expect(kpi('Tributos')).toHaveTextContent('R$ 5,5 mil')
    // Adicional CFR = frete 1.000 ÷ 2.000 kg (4 casas), como o S12 da planilha e o cartão do Resumo do controle
    expect(kpi('Adicional CFR')).toHaveTextContent('US$ 0,5000')
  })

  it('card financeiro: Adicional CFR mostra "–" quando os itens não têm kg (sem divisão por zero)', async () => {
    const control = syncedControl()
    mockGetControl.mockResolvedValue({ ...control, items: control.items.map((item) => ({ ...item, qtyKg: 0 })) })
    renderTab(conProcess())
    await screen.findByText('Restrito')
    expect(screen.getByText('Adicional CFR', { selector: '.ctl-kpi__l' }).parentElement).toHaveTextContent('–')
  })

  it('link "Abrir no Controle", selo do draft e proximos prazos', async () => {
    mockGetControl.mockResolvedValue(syncedControl())
    renderTab(conProcess())
    const link = await screen.findByRole('link', { name: /Abrir no Controle/ })
    expect(link).toHaveAttribute('href', '/controle/p-con')
    expect(screen.getByText('Draft ainda não conferido')).toBeInTheDocument()
    expect(screen.getByText('Aprovar o BL antes do ETD')).toBeInTheDocument()
    expect(screen.getByText('Aprovar INV e PCK')).toBeInTheDocument()
    expect(screen.getByText('10/03/2030')).toBeInTheDocument()
    expect(screen.getByText('18/03/2030')).toBeInTheDocument()
    expect(screen.getAllByText(/dias/).length).toBeGreaterThanOrEqual(2)
  })

  it('"Draft conferido" quando os 4 campos do BL conferem', async () => {
    const control = syncedControl()
    control.draft = { ...control.draft, blGrossKg: 2100, blNetKg: 2000, blPkgs: 10, blCbm: 30 }
    mockGetControl.mockResolvedValue(control)
    renderTab(conProcess())
    expect(await screen.findByText('Draft conferido')).toBeInTheDocument()
  })

  it('sem ETD: texto proprio no lugar dos prazos', async () => {
    const control = syncedControl()
    control.draft = { ...control.draft }
    delete control.draft.etd
    mockGetControl.mockResolvedValue(control)
    renderTab(conProcess({ etd: '' }))
    expect(await screen.findByText('Os prazos aparecem quando o processo tiver ETD.')).toBeInTheDocument()
  })
})

describe('com controle: "Abrir Prazos" (C5.4b)', () => {
  it('oculto enquanto a rota /prazos não existe; com a rota pronta é um link para /prazos (só leitura nesta aba)', async () => {
    mockGetControl.mockResolvedValue(syncedControl())
    const { unmount } = renderTab(conProcess())
    await screen.findByText('Próximos prazos')
    expect(screen.queryByRole('link', { name: 'Abrir Prazos' })).toBeNull()
    unmount()

    prazosRoute.ready = true
    renderTab(conProcess())
    const link = await screen.findByRole('link', { name: 'Abrir Prazos' })
    expect(link).toHaveAttribute('href', '/prazos')
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('controle histórico não tem "Abrir Prazos"', async () => {
    prazosRoute.ready = true
    mockGetControl.mockResolvedValue(syncedControl({ status: 'historico', processId: null }))
    renderTab(conProcess())
    await screen.findByText('Próximos prazos')
    expect(screen.queryByRole('link', { name: 'Abrir Prazos' })).toBeNull()
  })
})

describe('com controle: próximos prazos sobre a data do processo (C5.4)', () => {
  it('o processo mudou o ETD depois: os prazos acompanham o processo, sem nova leitura (nenhum listProcesses/erp)', async () => {
    mockGetControl.mockResolvedValue(syncedControl())
    renderTab(conProcess({ etd: '2030-05-01' }))
    expect(await screen.findByText('Aprovar o BL antes do ETD')).toBeInTheDocument()
    expect(screen.getByText('30/04/2030')).toBeInTheDocument()
    expect(screen.getByText('08/05/2030')).toBeInTheDocument()
  })

  it('sem sobrescrita (P-C5-15): data-base gravada em doc antigo é ignorada, vale sempre o processo', async () => {
    mockGetControl.mockResolvedValue(syncedControl({ deadlines: { base: { etd: { date: '2030-06-10', source: 'manual' } } } }))
    renderTab(conProcess({ etd: '2030-05-01' }))
    expect(await screen.findByText('30/04/2030')).toBeInTheDocument()
    expect(screen.queryByText('09/06/2030')).toBeNull()
  })

  it('DBCorp só como reserva: processo sem ETD usa o ETD do hint que a tela já tem', async () => {
    mockGetControl.mockResolvedValue(syncedControl())
    const erpReference = { snapshot: { snapshotId: 's1' }, hint: { snapshotId: 's1', shipment: { transport: { etd: '2030-07-01', eta: '2030-08-10' } } } }
    renderTab(conProcess({ etd: '' }), { erpReference })
    expect(await screen.findByText('30/06/2030')).toBeInTheDocument()
  })

  it('hint de outro snapshot (velho) é ignorado: cai no draft', async () => {
    mockGetControl.mockResolvedValue(syncedControl())
    const erpReference = { snapshot: { snapshotId: 's2' }, hint: { snapshotId: 's1', shipment: { transport: { etd: '2030-07-01', eta: '' } } } }
    renderTab(conProcess({ etd: '' }), { erpReference })
    expect(await screen.findByText('10/03/2030')).toBeInTheDocument()
  })

  it('sem conclusão presumida (P-C5-14): ETD antigo sem registro em andamento segue vencido; encerrado antigo sem registro não aparece', async () => {
    mockGetControl.mockResolvedValue(syncedControl())
    const { unmount } = renderTab(conProcess({ etd: '2026-09-01', eta: '2030-04-20' }))
    expect(await screen.findByText('Aprovar o BL antes do ETD')).toBeInTheDocument()
    expect(screen.getByText('Aprovar INV e PCK')).toBeInTheDocument()
    unmount()

    renderTab(conProcess({ etd: '2026-09-01', eta: '2026-10-05' }))
    await screen.findByText('Próximos prazos')
    expect(screen.queryByText('Aprovar o BL antes do ETD')).toBeNull()
    expect(screen.queryByText('Aprovar INV e PCK')).toBeNull()
    expect(screen.queryByText('Documentos para o seguro')).toBeNull()
    expect(screen.getByText('Nenhum prazo em aberto.')).toBeInTheDocument() // há ETD: não diz que falta
  })

  it('concluídos e "não se aplica" saem de "Próximos prazos"', async () => {
    mockGetControl.mockResolvedValue(syncedControl({ deadlines: { blApproval: { doneAt: '2030-03-01' }, invPck: { notApplicable: true } } }))
    renderTab(conProcess())
    expect(await screen.findByText('Documentos para o seguro')).toBeInTheDocument()
    expect(screen.queryByText('Aprovar o BL antes do ETD')).toBeNull()
    expect(screen.queryByText('Aprovar INV e PCK')).toBeNull()
    expect(screen.getByText('Preparar o Relatório de Carga')).toBeInTheDocument()
  })
})

describe('com controle: divergencia e Atualizar', () => {
  const changed = () => conProcess({ eta: '2030-04-22', items: [{ id: 'i1', commercialName: 'Item A', quantity: 900, poNumber: 'PO-A' }, { id: 'i2', commercialName: 'Item B', quantity: 1000, poNumber: 'PO-B' }] })

  it('aviso com resumo e botao Atualizar; o painel abre com as linhas marcadas', async () => {
    const user = userEvent.setup()
    mockGetControl.mockResolvedValue(syncedControl())
    renderTab(changed())
    expect(await screen.findByText('Chegadas mudou.')).toBeInTheDocument()
    expect(screen.getByText(/2 alterações: .*O ETA passou de 20\/04 para 22\/04/)).toBeInTheDocument()
    expect(screen.getByText(/O Controle recalcula frete por kg, Net\/kg e armazenagem\. Confira antes de aceitar\./)).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Diferenças entre Chegadas e o Controle' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Atualizar' }))
    const panel = screen.getByRole('region', { name: 'Diferenças entre Chegadas e o Controle' })
    const boxes = within(panel).getAllByRole('checkbox')
    expect(boxes).toHaveLength(2)
    expect(boxes.every((box) => box.checked)).toBe(true)
    expect(within(panel).getByText('20/04 → 22/04')).toBeInTheDocument()
    expect(within(panel).getByText('Quantidade 1.000 kg → 900 kg')).toBeInTheDocument()
  })

  it('"Aceitar e recalcular" grava so o que esta marcado', async () => {
    const user = userEvent.setup()
    const control = syncedControl()
    mockGetControl.mockResolvedValue(control)
    renderTab(changed())
    await user.click(await screen.findByRole('button', { name: 'Atualizar' }))
    const panel = screen.getByRole('region', { name: 'Diferenças entre Chegadas e o Controle' })
    await user.click(within(panel).getByRole('checkbox', { name: /Item alterado/ })) // desmarca a quantidade
    await user.click(within(panel).getByRole('button', { name: 'Aceitar e recalcular' }))

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
    const [id, patch, options, actor] = mockUpdate.mock.calls[0]
    expect(id).toBe('p-con')
    expect(Object.keys(patch)).toEqual(['draft'])
    expect(patch.draft.eta).toBe('2030-04-22')
    expect(options).toEqual({ expectedRevision: 3, history: { kind: 'vinculo', auto: true } })
    expect(actor).toBe(PROFILE)
    expect(await screen.findByText('Controle atualizado e recalculado.')).toBeInTheDocument()
  })

  it('sem nenhuma caixa marcada o botao fica desabilitado; "Agora nao" fecha o painel e o aviso continua', async () => {
    const user = userEvent.setup()
    mockGetControl.mockResolvedValue(syncedControl())
    renderTab(changed())
    await user.click(await screen.findByRole('button', { name: 'Atualizar' }))
    const panel = screen.getByRole('region', { name: 'Diferenças entre Chegadas e o Controle' })
    for (const box of within(panel).getAllByRole('checkbox')) await user.click(box)
    expect(within(panel).getByRole('button', { name: 'Aceitar e recalcular' })).toBeDisabled()
    await user.click(within(panel).getByRole('button', { name: 'Agora não' }))
    expect(screen.queryByRole('region', { name: 'Diferenças entre Chegadas e o Controle' })).toBeNull()
    expect(screen.getByText('Chegadas mudou.')).toBeInTheDocument()
  })

  it('conflito de revisao mostra a mensagem e mantem o painel', async () => {
    const user = userEvent.setup()
    mockGetControl.mockResolvedValue(syncedControl())
    mockUpdate.mockRejectedValue(Object.assign(new Error('x'), { code: 'control/revision-conflict' }))
    renderTab(changed())
    await user.click(await screen.findByRole('button', { name: 'Atualizar' }))
    await user.click(screen.getByRole('button', { name: 'Aceitar e recalcular' }))
    expect(await screen.findByText('O controle mudou em outra sessão. Recarregue.')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Diferenças entre Chegadas e o Controle' })).toBeInTheDocument()
  })

  it('item removido com valores digitados vem desmarcado, com a nota', async () => {
    const user = userEvent.setup()
    mockGetControl.mockResolvedValue(syncedControl())
    renderTab(conProcess({ items: [{ id: 'i2', commercialName: 'Item B', quantity: 1000, poNumber: 'PO-B' }] }))
    await user.click(await screen.findByRole('button', { name: 'Atualizar' }))
    const panel = screen.getByRole('region', { name: 'Diferenças entre Chegadas e o Controle' })
    const box = within(panel).getByRole('checkbox', { name: /Item removido/ })
    expect(box.checked).toBe(false)
    expect(within(panel).getByText('Tem valores digitados no Controle.')).toBeInTheDocument()
  })
})

describe('historico', () => {
  it('controle historico nao acusa divergencia', async () => {
    mockGetControl.mockResolvedValue(syncedControl({ status: 'historico', processId: null }))
    renderTab(conProcess({ eta: '2030-04-22' }))
    await screen.findByText('Controle financeiro', { exact: false })
    expect(screen.queryByText('Chegadas mudou.')).toBeNull()
  })
})

describe('C3b: custo incompleto e patch vazio', () => {
  it('controle sem preço mostra o selo "Custo incompleto"; o completo não', async () => {
    const incomplete = syncedControl({ items: syncedControl().items.map(({ priceUsd, ...rest }) => rest) })
    mockGetControl.mockResolvedValue(incomplete)
    const { unmount } = renderTab(fclProcess({ id: 'p-con' }))
    expect(await screen.findByText('Custo incompleto')).toBeInTheDocument()
    unmount()

    // preço, NCM, II e IPI em todos os itens + frete informado + uma linha do agente com valor
    const base = syncedControl()
    const complete = syncedControl({
      items: base.items.map((item) => ({ ...item, priceUsd: 2, ncm: '29161290', iiPct: 1, ipiPct: 1 })),
      draft: { ...base.draft, oceanFreightPerCntrUsd: 1000 },
      operationalCosts: [{ key: 'thc', label: 'THC', currency: 'BRL', basis: 'container', value: 50 }, ...base.operationalCosts],
    })
    mockGetControl.mockResolvedValue(complete)
    renderTab(fclProcess({ id: 'p-con' }))
    expect(await screen.findByRole('heading', { name: /Controle financeiro/ })).toBeInTheDocument()
    expect(screen.queryByText('Custo incompleto')).toBeNull()
  })

  it('"Aceitar e recalcular" com seleção que gera patch vazio mostra "Nada selecionado para atualizar." e não grava', async () => {
    const user = userEvent.setup()
    mockGetControl.mockResolvedValue(syncedControl())
    forceEmptyPatch.on = true
    renderTab(conProcess({ eta: '2030-04-22' }))
    await user.click(await screen.findByRole('button', { name: 'Atualizar' }))
    await user.click(screen.getByRole('button', { name: 'Aceitar e recalcular' }))
    expect(await screen.findByText('Nada selecionado para atualizar.')).toBeInTheDocument()
    expect(screen.queryByText('Alteração não permitida no controle.')).toBeNull()
    expect(mockUpdate).not.toHaveBeenCalled()
    expect(screen.getByRole('region', { name: 'Diferenças entre Chegadas e o Controle' })).toBeInTheDocument()
  })
})

describe('com controle: valor digitado diferente de Chegadas (G2)', () => {
  const typedControl = (count = 1) => {
    const control = syncedControl()
    const items = control.items.map((item, index) => (index < count ? { ...item, qtyKg: item.qtyKg + 500, manualFields: ['qtyKg'] } : item))
    return { ...control, items }
  }

  it('só divergência digitada: segue a faixa verde, sem "Chegadas mudou.", com a linha e o botão "Revisar"', async () => {
    mockGetControl.mockResolvedValue(typedControl())
    renderTab(conProcess())
    expect(await screen.findByText(/^Sincronizado com o processo:/)).toBeInTheDocument()
    expect(screen.queryByText('Chegadas mudou.')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Atualizar' })).toBeNull()
    expect(screen.getByText('1 item com valor digitado diferente de Chegadas.')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Diferenças entre Chegadas e o Controle' })).toBeNull()
  })

  it('plural: 2 itens', async () => {
    mockGetControl.mockResolvedValue(typedControl(2))
    renderTab(conProcess())
    expect(await screen.findByText('2 itens com valor digitado diferente de Chegadas.')).toBeInTheDocument()
  })

  it('"Revisar" abre o painel com a caixa desmarcada e a nota; "Aceitar e recalcular" fica desabilitado até marcar', async () => {
    const user = userEvent.setup()
    mockGetControl.mockResolvedValue(typedControl())
    renderTab(conProcess())
    await user.click(await screen.findByRole('button', { name: 'Revisar' }))
    const panel = screen.getByRole('region', { name: 'Diferenças entre Chegadas e o Controle' })
    const box = within(panel).getByRole('checkbox', { name: /Item com valor digitado: Item A/ })
    expect(box.checked).toBe(false)
    expect(within(panel).getByText('Quantidade 1.500 kg → 1.000 kg')).toBeInTheDocument()
    expect(within(panel).getByText('Digitado no Controle. Marque para trocar pelo valor de Chegadas.')).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: 'Aceitar e recalcular' })).toBeDisabled()
  })

  it('marcar e aceitar grava o kg de Chegadas e tira a marca; o histórico é o do vínculo', async () => {
    const user = userEvent.setup()
    mockGetControl.mockResolvedValue(typedControl())
    renderTab(conProcess())
    await user.click(await screen.findByRole('button', { name: 'Revisar' }))
    const panel = screen.getByRole('region', { name: 'Diferenças entre Chegadas e o Controle' })
    await user.click(within(panel).getByRole('checkbox', { name: /Item com valor digitado/ }))
    await user.click(within(panel).getByRole('button', { name: 'Aceitar e recalcular' }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
    const [id, patch, options] = mockUpdate.mock.calls[0]
    expect(id).toBe('p-con')
    expect(Object.keys(patch)).toEqual(['items'])
    expect(patch.items[0]).toMatchObject({ id: 'c-i1', processItemId: 'i1', qtyKg: 1000 })
    expect(patch.items[0]).not.toHaveProperty('manualFields')
    expect(patch.items[1]).toEqual({ ...syncedControl().items[1], order: 1 })
    expect(options).toEqual({ expectedRevision: 3, history: { kind: 'vinculo', auto: true } })
  })

  it('com divergência de Chegadas e valor digitado juntos: o aviso fala só da divergência e o painel traz as duas linhas', async () => {
    const user = userEvent.setup()
    mockGetControl.mockResolvedValue(typedControl())
    renderTab(conProcess({ eta: '2030-04-22' }))
    expect(await screen.findByText('Chegadas mudou.')).toBeInTheDocument()
    expect(screen.getByText(/O ETA passou de 20\/04 para 22\/04\. O Controle recalcula/)).toBeInTheDocument()
    expect(screen.getByText('1 item com valor digitado diferente de Chegadas.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Atualizar' }))
    const boxes = within(screen.getByRole('region', { name: 'Diferenças entre Chegadas e o Controle' })).getAllByRole('checkbox')
    expect(boxes.map((box) => box.checked)).toEqual([true, false])
  })

  it('controle sem manualFields não mostra a linha', async () => {
    mockGetControl.mockResolvedValue(syncedControl())
    renderTab(conProcess())
    await screen.findByText(/^Sincronizado com o processo:/)
    expect(screen.queryByText(/com valor digitado diferente de Chegadas/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Revisar' })).toBeNull()
  })
})
