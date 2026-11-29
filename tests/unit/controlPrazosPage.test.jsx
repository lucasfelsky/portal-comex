// Sub-aba /prazos (C5.5): cartões por processo, KPIs, faixa de vencidos, busca, 6 chips, "Mostrar mais 8", registro (Concluído grava
// hoje, "Aconteceu em" sem data futura, "Não se aplica"/"Desfazer", observação ao sair do campo), trava de revisão com conflito no
// cartão, guarda de alteração não salva, universo (selo "Encerrado"), foco vindo de "Abrir Prazos" e acesso só admin.
// Repositórios mockados; dados 100% sintéticos; nenhuma sobrescrita de datas.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

const mockUseAuth = vi.fn()
const mockListControls = vi.fn()
const mockGetControl = vi.fn()
const mockUpdate = vi.fn()
const mockListProcesses = vi.fn()
const mockListDocuments = vi.fn()
const mockGuard = vi.fn()

vi.mock('../../src/hooks/useAuth', () => ({ default: () => mockUseAuth() }))
vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/contexts/UnsavedChangesContext', () => ({ useUnsavedChangesGuard: (dirty) => mockGuard(dirty) }))
vi.mock('../../src/services/controlsRepository', () => ({
  CONTROL_REVISION_CONFLICT_CODE: 'control/revision-conflict',
  listControls: (...args) => mockListControls(...args),
  getControl: (...args) => mockGetControl(...args),
  updateControlDeadlines: (...args) => mockUpdate(...args),
}))
vi.mock('../../src/services/processesRepository', () => ({ listProcesses: (...args) => mockListProcesses(...args) }))
vi.mock('../../src/services/processDocumentsRepository', () => ({ listProcessDocuments: (...args) => mockListDocuments(...args) }))

import ProtectedRoute from '../../src/components/ProtectedRoute'
import ControlPrazosPage from '../../src/features/controle/ControlPrazosPage'
import { makeControl } from './controlSynthetic'

const TODAY = '2026-11-25'
const PROFILE = { role: 'admin', name: 'Admin Teste', email: 'admin@sqquimica.com' }
const BL = (ref) => `BL (draft) de ${ref}`

const ctl = (id, ref, etd, eta, extra = {}) => makeControl(id, { processRef: ref, draft: { containers: 1, etd, eta }, ...extra })
const LATE = 'TESTE LATE 001-26'
const ENC = 'TESTE ENCERRADO 002-26'
const SOON = 'ALFA SOON 003-26'
const OK = 'ALFA OK 004-26'
const DONE = 'TESTE DONE 005-26'

// c-enc (encerrado, 4 vencidos) -> c-late (BL vencido, 2 vencem logo) -> c-soon -> c-ok; c-done fora do chip padrão.
function dataset() {
  return [
    ctl('c-ok', OK, '2026-12-20', '2027-02-10'),
    ctl('c-done', DONE, '2026-12-02', '2027-01-10', {
      deadlines: { blApproval: { doneAt: '2026-11-20' }, invPck: { doneAt: '2026-11-21' }, insuranceDocs: { notApplicable: true }, cargoReport: { doneAt: '2026-11-22' } },
    }),
    ctl('c-soon', SOON, '2026-11-28', '2027-01-10'),
    ctl('c-late', LATE, '2026-11-20', '2027-01-10', { dangerousGoods: true }),
    ctl('c-enc', ENC, '2026-11-10', '2026-11-20'),
    makeControl('hist-x', { processId: null, status: 'historico', processRef: 'TESTE HIST 006-24', draft: { containers: 1, etd: '2026-11-20', eta: '2027-01-10' } }),
  ]
}

let store
function resetStore(list = dataset()) {
  store = new Map(list.map((control) => [control.id, control]))
  mockListControls.mockImplementation(async () => [...store.values()].map((control) => structuredClone(control)))
  mockGetControl.mockImplementation(async (id) => (store.has(id) ? structuredClone(store.get(id)) : null))
  mockUpdate.mockImplementation(async (id, deadlines, { expectedRevision }) => {
    const current = store.get(id)
    const next = { ...current, revision: expectedRevision + 1 }
    if (!deadlines || Object.keys(deadlines).length === 0) delete next.deadlines
    else next.deadlines = deadlines
    store.set(id, next)
    return { revision: expectedRevision + 1 }
  })
}

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location">{`${location.pathname}|${JSON.stringify(location.state ?? null)}`}</div>
}

function renderPage({ role = 'admin', state } = {}) {
  mockUseAuth.mockReturnValue({ isAuthenticated: true, hasAccess: true, isEmailVerified: true, loading: false, profile: { ...PROFILE, role } })
  return render(
    <MemoryRouter initialEntries={[{ pathname: '/prazos', state }]}>
      <Routes>
        <Route path="/" element={<div>Painel inicial</div>} />
        <Route
          path="/prazos"
          element={
            <ProtectedRoute requireRole="admin">
              <ControlPrazosPage todayKey={TODAY} />
            </ProtectedRoute>
          }
        />
        <Route path="/controle/:controlId" element={<><div>Detalhe aberto</div><LocationProbe /></>} />
        <Route path="/controle" element={<div>Lista aberta</div>} />
        <Route path="/processos" element={<div>Chegadas aberta</div>} />
      </Routes>
    </MemoryRouter>
  )
}

async function renderLoaded(options) {
  const utils = renderPage(options)
  await screen.findByRole('heading', { name: 'Prazos das documentações' })
  await screen.findByText('Vencidos', { selector: '.ctl-kpi__l' })
  return utils
}

const kpi = (label) => screen.getByText(label, { selector: '.ctl-kpi__l' }).parentElement
const card = (ref) => screen.getByRole('region', { name: `Prazos de ${ref}` })
const shownRefs = () => screen.queryAllByRole('region').map((section) => section.getAttribute('aria-label').replace('Prazos de ', ''))
const chip = (label) => screen.getByRole('button', { name: new RegExp(`^${label}`) })

beforeEach(() => {
  vi.clearAllMocks()
  resetStore()
  mockListProcesses.mockResolvedValue([])
  mockListDocuments.mockResolvedValue([])
})

describe('ControlPrazosPage - leitura', () => {
  it('cabeçalho: trilha, eyebrow, título, texto literal e "Exportar planilha"', async () => {
    await renderLoaded()
    const crumb = document.querySelector('.ctl-crumb')
    expect(crumb).toHaveTextContent('Chegadas›Controle›Prazos')
    expect(within(crumb).getByRole('link', { name: 'Controle' })).toHaveAttribute('href', '/controle')
    expect(document.querySelector('.ctl-pghead__ey')).toHaveTextContent('Controle')
    expect(screen.getByText('Aqui se registra cada documento aprovado, com a data em que aconteceu. O processo em Chegadas só mostra essas datas. Os mais urgentes ficam no topo.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Exportar planilha/ })).toHaveAttribute('aria-expanded', 'false')
  })

  it('4 KPIs e a faixa de vencidos com o prazo mais antigo', async () => {
    await renderLoaded()
    expect(kpi('Vencidos')).toHaveTextContent('5')
    expect(kpi('Vencidos')).toHaveTextContent('em 2 processos')
    expect(kpi('Vencem em até 3 dias')).toHaveTextContent('3')
    expect(kpi('Vencem em até 3 dias')).toHaveTextContent('pedem ação esta semana')
    expect(kpi('Próximos 7 dias')).toHaveTextContent('3')
    expect(kpi('Próximos 7 dias')).toHaveTextContent('BL, INV/PCK, seguro e relatório')
    expect(kpi('Concluídos')).toHaveTextContent('3')
    expect(kpi('Concluídos')).toHaveTextContent('de 19 prazos em 5 processos') // "não se aplica" fora do total; histórico fora
    expect(screen.getByText('5 prazos vencidos em 2 processos. O mais antigo é de 09/11/2026.')).toBeInTheDocument()
  })

  it('chip padrão "Com pendências": cartões pelo próximo prazo pendente; histórico não aparece; contagens nos chips', async () => {
    await renderLoaded()
    expect(shownRefs()).toEqual([ENC, LATE, SOON, OK])
    expect(chip('Com pendências')).toHaveAttribute('aria-pressed', 'true')
    expect(chip('Com pendências')).toHaveTextContent('4')
    expect(chip('Com vencidos')).toHaveTextContent('2')
    expect(chip('Vence logo')).toHaveTextContent('1')
    expect(chip('Em dia')).toHaveTextContent('1')
    expect(chip('Concluídos')).toHaveTextContent('1')
    expect(chip('Todos')).toHaveTextContent('5')
    expect(screen.queryByText('TESTE HIST 006-24')).toBeNull()
  })

  it('cartão: referência, tipo, carga perigosa, estado, ETD → ETA com a origem, barra "N de 4" e "Abrir controle"', async () => {
    await renderLoaded()
    const section = card(LATE)
    expect(within(section).getByText('FCL')).toBeInTheDocument()
    expect(within(section).getByText('Carga perigosa')).toBeInTheDocument()
    expect(within(section).getByText('1 vencido')).toBeInTheDocument()
    expect(within(section).getByText('ETD 20/11 → ETA 10/01')).toHaveAttribute('title', 'ETD do controle · ETA do controle')
    expect(within(section).getByText('0 de 4')).toBeInTheDocument()
    expect(within(section).queryByText('Encerrado')).toBeNull()
    expect(section.querySelectorAll('.ctl-pz-seg i')).toHaveLength(4)
    expect(card(ENC)).toHaveTextContent('Encerrado')
    expect(within(card(ENC)).getByText('4 vencidos')).toBeInTheDocument()
    expect(within(card(SOON)).getByText('Vence logo')).toBeInTheDocument()
    expect(within(card(OK)).getByText('Em dia')).toBeInTheDocument()
  })

  it('os 4 documentos lado a lado com título, regra, data do prazo e "há N dias"/"em N dias"', async () => {
    await renderLoaded()
    const section = card(LATE)
    for (const title of ['BL (draft)', 'Invoice e Packing List', 'Documentos do seguro', 'Relatório de Carga']) expect(within(section).getByText(title)).toBeInTheDocument()
    expect(within(section).getByText('antes do ETD')).toBeInTheDocument()
    expect(within(section).getAllByText('até 7 dias após o embarque')).toHaveLength(2)
    expect(within(section).getByText('até 14 dias após o embarque')).toBeInTheDocument()
    expect(within(section).getByText('19/11/2026')).toBeInTheDocument()
    expect(within(section).getByText('há 6 dias')).toBeInTheDocument()
    expect(within(section).getAllByText('em 2 dias')).toHaveLength(2)
    expect(within(section).getByText('em 9 dias')).toBeInTheDocument()
    expect(within(section).getAllByRole('button', { name: 'Não se aplica' })).toHaveLength(4)
  })

  it('concluído mostra "Aconteceu em", o atraso e a caixa marcada; "não se aplica" mostra "Desfazer"', async () => {
    await renderLoaded()
    await userEvent.setup().click(chip('Concluídos'))
    const section = card(DONE)
    expect(within(section).getByText('Tudo concluído')).toBeInTheDocument()
    expect(within(section).getByText('4 de 4')).toBeInTheDocument() // 3 datas + 1 "não se aplica" = 4 resolvidos
    expect(within(section).getAllByText('Aconteceu em')).toHaveLength(3)
    expect(within(section).getByLabelText(`Data em que BL (draft) de ${DONE} aconteceu`)).toHaveValue('2026-11-20')
    expect(within(section).getByLabelText(`Data em que Invoice e Packing List de ${DONE} aconteceu`)).toHaveValue('2026-11-21')
    expect(within(section).getAllByText('dentro do prazo', { exact: false })).toHaveLength(3)
    expect(within(section).getByText('Não se aplica')).toBeInTheDocument()
    expect(within(section).getByRole('button', { name: 'Desfazer' })).toBeInTheDocument()
    expect(within(section).getAllByRole('checkbox', { checked: true })).toHaveLength(3)
  })

  it('doc antigo (dueDate/overridden/base) é ignorado: vencimentos sempre pela regra, nada de "Ajustar datas"/"Alterar"/"Voltar à regra"', async () => {
    resetStore([ctl('c-old', OK, '2026-12-20', '2027-02-10', { deadlines: { base: { etd: { date: '2027-03-01', source: 'manual' } }, invPck: { dueDate: '2027-04-01', overridden: true } } })])
    await renderLoaded()
    expect(within(card(OK)).getByText('19/12/2026')).toBeInTheDocument()
    expect(within(card(OK)).getAllByText('27/12/2026')).toHaveLength(2) // INV e seguro: ETD + 7, o dueDate gravado (01/04/2027) é ignorado
    expect(screen.queryByText(/Ajustar datas|Voltar à regra|O processo diz|editado/)).toBeNull()
    expect(screen.queryByRole('button', { name: /^Alterar/ })).toBeNull()
  })

  it('a data do processo em Chegadas vale mais que a do controle (origem "do processo" no title)', async () => {
    mockListProcesses.mockResolvedValue([{ id: 'c-ok', name: OK, etd: '2026-12-22', eta: '2027-02-12' }])
    await renderLoaded()
    const meta = within(card(OK)).getByText('ETD 22/12 → ETA 12/02')
    expect(meta).toHaveAttribute('title', 'ETD do processo · ETA do processo')
    expect(within(card(OK)).getByText('21/12/2026')).toBeInTheDocument()
  })
})

describe('ControlPrazosPage - chips, busca e "Mostrar mais"', () => {
  it('"Com vencidos", "Vence logo", "Em dia" e "Todos" filtram; a busca ignora acento e caixa e atualiza as contagens', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(chip('Com vencidos'))
    expect(shownRefs()).toEqual([ENC, LATE])
    await user.click(chip('Vence logo'))
    expect(shownRefs()).toEqual([SOON])
    await user.click(chip('Em dia'))
    expect(shownRefs()).toEqual([OK])
    await user.click(chip('Todos'))
    expect(shownRefs()).toEqual([ENC, LATE, SOON, OK, DONE])
    await user.type(screen.getByLabelText('Buscar processo'), 'ALFA')
    expect(shownRefs()).toEqual([SOON, OK])
    expect(chip('Todos')).toHaveTextContent('2')
    expect(chip('Com vencidos')).toHaveTextContent('0')
    await user.clear(screen.getByLabelText('Buscar processo'))
    await user.type(screen.getByLabelText('Buscar processo'), 'encerrado')
    expect(shownRefs()).toEqual([ENC])
  })

  it('sem resultado: "Nenhum processo com esses filtros."; "Ver processos" da faixa liga "Com vencidos"', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.type(screen.getByLabelText('Buscar processo'), 'zzz')
    expect(screen.getByText('Nenhum processo com esses filtros.')).toBeInTheDocument()
    await user.clear(screen.getByLabelText('Buscar processo'))
    await user.click(chip('Em dia'))
    await user.click(screen.getByRole('button', { name: 'Ver processos' }))
    expect(chip('Com vencidos')).toHaveAttribute('aria-pressed', 'true')
    expect(shownRefs()).toEqual([ENC, LATE])
  })

  it('"Mostrar mais 8 de N": 12 cartões, 8 de início, depois "Mostrar mais 4 de 4"', async () => {
    const lote = Array.from({ length: 12 }, (_, index) => ctl(`lote-${index}`, `TESTE LOTE ${String(index).padStart(2, '0')}-26`, `2026-12-${String(10 + index).padStart(2, '0')}`, '2027-02-10'))
    resetStore(lote)
    const user = userEvent.setup()
    await renderLoaded()
    expect(shownRefs()).toHaveLength(8)
    const more = screen.getByRole('button', { name: 'Mostrar mais 4 de 4' })
    await user.click(more)
    expect(shownRefs()).toHaveLength(12)
    expect(screen.queryByRole('button', { name: /Mostrar mais/ })).toBeNull()
  })
})

describe('ControlPrazosPage - registro', () => {
  it('"Concluído" grava a data de HOJE com a revisão lida e relê o controle; o cartão passa a mostrar "Aconteceu em" e o atraso', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(within(card(LATE)).getByRole('checkbox', { name: `Concluir ${BL(LATE)}` }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
    expect(mockUpdate).toHaveBeenCalledWith('c-late', { blApproval: { doneAt: TODAY } }, { expectedRevision: 3 }, expect.objectContaining({ role: 'admin' }))
    expect(mockGetControl).toHaveBeenCalledWith('c-late')
    const done = await within(card(LATE)).findByRole('checkbox', { name: `Concluído: ${BL(LATE)}` })
    expect(done).toBeChecked()
    const date = within(card(LATE)).getByLabelText(`Data em que BL (draft) de ${LATE} aconteceu`)
    expect(date).toHaveValue(TODAY)
    expect(date).toHaveAttribute('max', TODAY)
    expect(within(card(LATE)).getByText('6 dias após o prazo · prazo 19/11')).toBeInTheDocument()
    expect(within(card(LATE)).getByText('1 de 4')).toBeInTheDocument() // BL concluído conta como resolvido
  })

  it('a próxima gravação usa a revisão NOVA (4) relida do controle', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(within(card(LATE)).getByRole('checkbox', { name: `Concluir ${BL(LATE)}` }))
    await within(card(LATE)).findByRole('checkbox', { name: `Concluído: ${BL(LATE)}` })
    await user.click(within(card(LATE)).getByRole('checkbox', { name: `Concluir Invoice e Packing List de ${LATE}` }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2))
    expect(mockUpdate.mock.calls[1][1]).toEqual({ blApproval: { doneAt: TODAY }, invPck: { doneAt: TODAY } })
    expect(mockUpdate.mock.calls[1][2]).toEqual({ expectedRevision: 4 })
  })

  it('"Aconteceu em": data passada grava e mostra "dentro do prazo"; ano parcial é ignorado; futura NÃO grava e avisa', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(within(card(SOON)).getByRole('checkbox', { name: `Concluir ${BL(SOON)}` }))
    const input = await within(card(SOON)).findByLabelText(`Data em que BL (draft) de ${SOON} aconteceu`)
    mockUpdate.mockClear()

    fireEvent.change(input, { target: { value: '0002-11-18' } })
    expect(mockUpdate).not.toHaveBeenCalled()
    expect(within(card(SOON)).queryByRole('alert')).toBeNull() // ano parcial é ignorado em silêncio

    fireEvent.change(input, { target: { value: '2026-11-26' } })
    expect(mockUpdate).not.toHaveBeenCalled()
    expect(within(card(SOON)).getByRole('alert')).toHaveTextContent('A data não pode ser futura.')
    // o campo volta para a data registrada (a futura não fica na tela)
    expect(within(card(SOON)).getByLabelText(`Data em que BL (draft) de ${SOON} aconteceu`)).toHaveValue(TODAY)

    fireEvent.change(within(card(SOON)).getByLabelText(`Data em que BL (draft) de ${SOON} aconteceu`), { target: { value: '2026-11-24' } })
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
    expect(mockUpdate.mock.calls[0][1]).toEqual({ blApproval: { doneAt: '2026-11-24' } })
    expect(await within(card(SOON)).findByText('dentro do prazo · prazo 27/11')).toBeInTheDocument()
    expect(within(card(SOON)).queryByRole('alert')).toBeNull()
  })

  it('desmarcar "Concluído" remove a data (o doc volta a ficar sem deadlines)', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(within(card(SOON)).getByRole('checkbox', { name: `Concluir ${BL(SOON)}` }))
    await user.click(await within(card(SOON)).findByRole('checkbox', { name: `Concluído: ${BL(SOON)}` }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2))
    expect(mockUpdate.mock.calls[1][1]).toEqual({})
    expect(await within(card(SOON)).findByRole('checkbox', { name: `Concluir ${BL(SOON)}` })).not.toBeChecked()
    expect(store.get('c-soon').deadlines).toBeUndefined()
  })

  it('"Não se aplica" grava e vira "Não se aplica" + "Desfazer"; "Desfazer" volta ao pendente', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    const seguro = () => within(card(OK)).getByText('Documentos do seguro').closest('.ctl-pz-doc')
    await user.click(within(seguro()).getByRole('button', { name: 'Não se aplica' }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
    expect(mockUpdate.mock.calls[0][1]).toEqual({ insuranceDocs: { notApplicable: true } })
    expect(await within(seguro()).findByText('Não se aplica')).toBeInTheDocument()
    await user.click(within(seguro()).getByRole('button', { name: 'Desfazer' }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2))
    expect(mockUpdate.mock.calls[1][1]).toEqual({})
    expect(await within(seguro()).findByRole('button', { name: 'Não se aplica' })).toBeInTheDocument()
  })

  it('cartão que grava fica com os controles desabilitados até terminar', async () => {
    const user = userEvent.setup()
    let release
    mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ revision: 4 }) }))
    await renderLoaded()
    await user.click(within(card(OK)).getByRole('checkbox', { name: `Concluir ${BL(OK)}` }))
    await waitFor(() => expect(card(OK)).toHaveAttribute('aria-busy', 'true'))
    for (const box of within(card(OK)).getAllByRole('checkbox')) expect(box).toBeDisabled()
    expect(within(card(OK)).getByLabelText('Observações')).toBeDisabled()
    // outro cartão fica livre para ler, mas uma segunda gravação em paralelo é recusada
    release()
    await waitFor(() => expect(card(OK)).not.toHaveAttribute('aria-busy'))
  })

  it('outro erro de gravação: faixa de erro e nada mudou no cartão', async () => {
    const user = userEvent.setup()
    mockUpdate.mockRejectedValueOnce(Object.assign(new Error('sem rede'), { code: 'unavailable' }))
    await renderLoaded()
    await user.click(within(card(OK)).getByRole('checkbox', { name: `Concluir ${BL(OK)}` }))
    expect(await screen.findByText(/Não foi possível salvar o prazo/)).toBeInTheDocument()
    expect(within(card(OK)).getByRole('checkbox', { name: `Concluir ${BL(OK)}` })).not.toBeChecked()
  })
})

describe('ControlPrazosPage - observação', () => {
  const field = (ref) => within(card(ref)).getByLabelText('Observações')

  it('placeholder do mock-up, limite de 500 e gravação AO SAIR do campo (trim); sem mudança não grava', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    expect(field(OK)).toHaveAttribute('placeholder', 'Opcional. Vai para a última coluna da planilha')
    expect(field(OK)).toHaveAttribute('maxLength', '500')
    await user.click(field(OK))
    await user.tab() // sai sem mudar
    expect(mockUpdate).not.toHaveBeenCalled()

    await user.type(field(OK), '  Aguardando o original  ')
    expect(mockUpdate).not.toHaveBeenCalled() // digitar não grava
    await user.tab()
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
    expect(mockUpdate).toHaveBeenCalledWith('c-ok', { notes: 'Aguardando o original' }, { expectedRevision: 3 }, expect.anything())
    await waitFor(() => expect(field(OK)).toHaveValue('Aguardando o original'))

    // voltar a sair sem mudar (agora com o texto gravado) não grava de novo
    await user.click(field(OK))
    await user.tab()
    expect(mockUpdate).toHaveBeenCalledTimes(1)
  })

  it('apagar o texto e sair remove a observação do doc', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.type(field(OK), 'x')
    await user.tab()
    await waitFor(() => expect(store.get('c-ok').deadlines).toEqual({ notes: 'x' }))
    await user.clear(field(OK))
    await user.tab()
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2))
    expect(mockUpdate.mock.calls[1][1]).toEqual({})
    expect(store.get('c-ok').deadlines).toBeUndefined()
  })

  it('observação alterada e não gravada aciona a guarda de alteração não salva; gravada, solta', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    expect(mockGuard).toHaveBeenLastCalledWith(false)
    await user.type(field(OK), 'abc')
    expect(mockGuard).toHaveBeenLastCalledWith(true)
    await user.tab()
    await waitFor(() => expect(mockGuard).toHaveBeenLastCalledWith(false))
    expect(mockUpdate).toHaveBeenCalledTimes(1)
  })

  it('a observação existente aparece no campo', async () => {
    resetStore([ctl('c-ok', OK, '2026-12-20', '2027-02-10', { deadlines: { notes: 'Já registrada' } })])
    await renderLoaded()
    expect(field(OK)).toHaveValue('Já registrada')
    // espaço digitado e sair: o texto (trim) é igual ao gravado, então não grava
    const user = userEvent.setup()
    await user.type(field(OK), ' ')
    expect(mockGuard).toHaveBeenLastCalledWith(false) // não conta como alteração
    await user.tab()
    expect(mockUpdate).not.toHaveBeenCalled()
  })
})

describe('ControlPrazosPage - conflito de revisão', () => {
  it('conflito: faixa no cartão ("O controle mudou em outra sessão. Recarregue o cartão."), nada é sobrescrito; "Recarregar" relê o controle', async () => {
    const user = userEvent.setup()
    mockUpdate.mockRejectedValueOnce(Object.assign(new Error('revision-conflict'), { code: 'control/revision-conflict' }))
    await renderLoaded()
    await user.click(within(card(OK)).getByRole('checkbox', { name: `Concluir ${BL(OK)}` }))
    const alert = await within(card(OK)).findByRole('alert')
    expect(alert).toHaveTextContent('O controle mudou em outra sessão. Recarregue o cartão.')
    expect(screen.queryByText(/Não foi possível salvar o prazo/)).toBeNull()
    for (const box of within(card(OK)).getAllByRole('checkbox')) expect(box).toBeDisabled()
    expect(mockUpdate).toHaveBeenCalledTimes(1)

    // a outra sessão já tinha concluído o INV: "Recarregar" mostra o estado novo (revisão 7)
    store.set('c-ok', { ...store.get('c-ok'), revision: 7, deadlines: { invPck: { doneAt: '2026-11-22' } } })
    mockGetControl.mockClear()
    await user.click(within(card(OK)).getByRole('button', { name: 'Recarregar' }))
    await waitFor(() => expect(within(card(OK)).queryByRole('alert')).toBeNull())
    expect(mockGetControl).toHaveBeenCalledWith('c-ok')
    expect(within(card(OK)).getByRole('checkbox', { name: `Concluído: Invoice e Packing List de ${OK}` })).toBeChecked()
    // e a próxima gravação usa a revisão 7
    await user.click(within(card(OK)).getByRole('checkbox', { name: `Concluir ${BL(OK)}` }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2))
    expect(mockUpdate.mock.calls[1][2]).toEqual({ expectedRevision: 7 })
  })
})

describe('ControlPrazosPage - navegação e foco', () => {
  it('"Abrir controle" leva ao detalhe do controle', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    await user.click(within(card(OK)).getByRole('button', { name: /Abrir controle/ }))
    expect(await screen.findByText('Detalhe aberto')).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent('/controle/c-ok')
  })

  it('vindo de "Abrir Prazos" com focusControlId: liga "Todos", mostra o cartão do controle (mesmo concluído) e leva o foco até ele', async () => {
    await renderLoaded({ state: { focusControlId: 'c-done' } })
    await waitFor(() => expect(chip('Todos')).toHaveAttribute('aria-pressed', 'true'))
    await waitFor(() => expect(card(DONE)).toHaveFocus())
  })

  it('focusControlId de controle fora do universo (histórico) avisa e não quebra', async () => {
    await renderLoaded({ state: { focusControlId: 'hist-x' } })
    expect(await screen.findByText('Este controle não tem prazos em aberto.')).toBeInTheDocument()
    expect(chip('Com pendências')).toHaveAttribute('aria-pressed', 'true')
  })

  it('focusControlId além do "Mostrar mais": a lista cresce até incluir o cartão', async () => {
    const lote = Array.from({ length: 12 }, (_, index) => ctl(`lote-${index}`, `TESTE LOTE ${String(index).padStart(2, '0')}-26`, `2026-12-${String(10 + index).padStart(2, '0')}`, '2027-02-10'))
    resetStore(lote)
    await renderLoaded({ state: { focusControlId: 'lote-11' } })
    await waitFor(() => expect(card('TESTE LOTE 11-26')).toHaveFocus())
    expect(shownRefs()).toHaveLength(12)
  })
})

describe('ControlPrazosPage - estados e acesso', () => {
  it('carregando: skeleton; erro: faixa com "Tentar de novo" que recarrega', async () => {
    mockListControls.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'permission-denied' }))
    const user = userEvent.setup()
    renderPage()
    expect(screen.getByRole('status', { name: 'Carregando prazos' })).toBeInTheDocument()
    expect(await screen.findByText(/Não foi possível carregar os prazos/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Vencidos', { selector: '.ctl-kpi__l' })).toBeInTheDocument()
  })

  it('sem controles com prazos: "Nenhum processo com prazos"', async () => {
    resetStore([makeControl('hist-x', { processId: null, status: 'historico', processRef: 'TESTE HIST 006-24' })])
    renderPage()
    expect(await screen.findByText('Nenhum processo com prazos')).toBeInTheDocument()
  })

  it('listProcesses falhou: avisa e usa as datas dos controles (a tela abre)', async () => {
    mockListProcesses.mockRejectedValue(new Error('offline'))
    await renderLoaded()
    expect(screen.getByText('Não foi possível ler os processos agora: usando as datas dos controles.')).toBeInTheDocument()
    expect(shownRefs()).toEqual([ENC, LATE, SOON, OK])
  })

  it('perfil user é redirecionado para / e nada é lido', async () => {
    renderPage({ role: 'user' })
    await waitFor(() => expect(screen.getByText('Painel inicial')).toBeInTheDocument())
    expect(mockListControls).not.toHaveBeenCalled()
  })

  it('"Exportar planilha" abre e fecha o painel de exportação', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    const button = screen.getByRole('button', { name: /Exportar planilha/ })
    await user.click(button)
    expect(await screen.findByRole('heading', { name: /Exportar planilha de prazos/ })).toBeInTheDocument()
    expect(button).toHaveAttribute('aria-expanded', 'true')
    await user.click(screen.getByRole('button', { name: 'Fechar' }))
    expect(screen.queryByRole('heading', { name: /Exportar planilha de prazos/ })).toBeNull()
    expect(button).toHaveAttribute('aria-expanded', 'false')
  })

  it('rodapé: a regra literal com "O prazo acompanha o ETD do processo em Chegadas", sem "Referência do mock", e a frase do que ficou de fora', async () => {
    await renderLoaded()
    expect(screen.getByText(/O prazo acompanha o ETD do processo em Chegadas/)).toBeInTheDocument()
    expect(screen.getByText(/Processo encerrado continua aqui por 30 dias depois de um prazo vencido sem registro/)).toBeInTheDocument()
    expect(screen.queryByText(/Referência do mock/)).toBeNull()
    expect(screen.getByText(/Fora desta fatia: aviso automático na aba Notificações 3 dias antes do vencimento/)).toBeInTheDocument()
  })
})

// C7: registro automático (selo, desfazer com confirmação, reconciliação ao abrir, painel "Registro automático").
describe('registro automático dos prazos (C7)', () => {
  const AUTO = { event: 'invPckAttached', eventDate: '2026-11-12' }
  const one = (extra = {}) => ctl('c-one', OK, '2026-12-20', '2027-02-10', extra)
  const withBl = (date = '2026-11-20') => ({ draft: { containers: 1, etd: '2026-12-20', eta: '2027-02-10', blConfirmedAt: date } })
  const at = (year, month, day) => new Date(year, month - 1, day, 12, 0).toISOString()
  const cellOf = (ref, title) => within(card(ref)).getByText(title, { selector: 'b' }).closest('.ctl-pz-doc')

  it('selo "Automático: <evento>", "· data corrigida" e "Registrado manualmente"', async () => {
    resetStore([
      one({
        deadlines: {
          blApproval: { doneAt: '2026-11-20', auto: { event: 'draftConfirmed', eventDate: '2026-11-20' } },
          invPck: { doneAt: '2026-11-15', auto: AUTO, dateFixed: true },
          cargoReport: { doneAt: '2026-11-22' },
        },
      }),
    ])
    await renderLoaded()
    expect(within(cellOf(OK, 'BL (draft)')).getByText('Automático: Draft do BL conferido')).toBeInTheDocument()
    expect(within(cellOf(OK, 'Invoice e Packing List')).getByText('Automático · data corrigida: Invoice e Packing List anexados')).toBeInTheDocument()
    expect(within(cellOf(OK, 'Relatório de Carga')).getByText('Registrado manualmente')).toBeInTheDocument()
    expect(within(cellOf(OK, 'Documentos do seguro')).queryByText(/Automático|Registrado manualmente/)).toBeNull()
  })

  it('desmarcar um automático pede confirmação; "Manter" não grava e "Desfazer" grava autoDismissed', async () => {
    const user = userEvent.setup()
    resetStore([one({ deadlines: { invPck: { doneAt: '2026-11-12', auto: AUTO } } })])
    await renderLoaded()
    const box = () => within(card(OK)).getByRole('checkbox', { name: `Concluído: Invoice e Packing List de ${OK}` })
    await user.click(box())
    expect(await screen.findByRole('heading', { name: 'Desfazer registro automático' })).toBeInTheDocument()
    expect(screen.getByText('Ele não volta sozinho para este documento.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Manter' }))
    expect(mockUpdate).not.toHaveBeenCalled()
    await user.click(box())
    await user.click(screen.getByRole('button', { name: 'Desfazer' }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
    expect(mockUpdate.mock.calls[0][1]).toEqual({ invPck: { autoDismissed: true } })
    // Reabrindo a tela, o automático NÃO volta (mesmo com o índice dos documentos mostrando tudo anexado).
    expect(store.get('c-one').deadlines).toEqual({ invPck: { autoDismissed: true } })
  })

  it('desmarcar um registro MANUAL não pede confirmação', async () => {
    const user = userEvent.setup()
    resetStore([one({ deadlines: { invPck: { doneAt: '2026-11-12' } } })])
    await renderLoaded()
    await user.click(within(card(OK)).getByRole('checkbox', { name: `Concluído: Invoice e Packing List de ${OK}` }))
    expect(screen.queryByText(/Ele não volta sozinho/)).toBeNull()
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
    expect(mockUpdate.mock.calls[0][1]).toEqual({})
  })

  it('corrigir a data de um automático liga "data corrigida"', async () => {
    resetStore([one({ deadlines: { invPck: { doneAt: '2026-11-12', auto: AUTO } } })])
    await renderLoaded()
    fireEvent.change(within(card(OK)).getByLabelText(`Data em que Invoice e Packing List de ${OK} aconteceu`), { target: { value: '2026-11-15' } })
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
    expect(mockUpdate.mock.calls[0][1]).toEqual({ invPck: { doneAt: '2026-11-15', auto: AUTO, dateFixed: true } })
    expect(await within(card(OK)).findByText('Automático · data corrigida: Invoice e Packing List anexados')).toBeInTheDocument()
  })

  it('ao abrir: grava o BL conferido (1 vez, revisão lida), mostra a faixa e o selo', async () => {
    resetStore([one(withBl())])
    await renderLoaded()
    expect(await screen.findByText('1 prazo registrado automaticamente.')).toBeInTheDocument()
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    const [id, deadlines, options, actor] = mockUpdate.mock.calls[0]
    expect(id).toBe('c-one')
    expect(deadlines).toEqual({ blApproval: { doneAt: '2026-11-20', auto: { event: 'draftConfirmed', eventDate: '2026-11-20' } } })
    expect(options).toEqual({ expectedRevision: 3, history: { auto: true, event: 'draftConfirmed' } })
    expect(actor).toMatchObject({ role: 'admin' })
    expect(await within(card(OK)).findByText('Automático: Draft do BL conferido')).toBeInTheDocument()
    expect(mockListDocuments).not.toHaveBeenCalled() // o BL não depende de documentos
  })

  it('ao abrir: Invoice e Packing List anexados (índice + documentos) e Relatório de Carga viram prazos, no plural', async () => {
    resetStore([one()])
    mockListProcesses.mockResolvedValue([{ id: 'c-one', name: OK, etd: '2026-12-20', eta: '2027-02-10', category: 'FCL', documentIndex: { processSlotKeys: ['invoice', 'packingList', 'cargoReport'] } }])
    mockListDocuments.mockResolvedValue([
      { id: 'd1', type: 'invoice', slotKey: 'invoice', uploadedAt: at(2026, 11, 10) },
      { id: 'd2', type: 'packingList', slotKey: 'packingList', uploadedAt: at(2026, 11, 12) },
      { id: 'd3', type: 'cargoReport', slotKey: 'cargoReport', uploadedAt: at(2026, 11, 25) },
    ])
    await renderLoaded()
    expect(await screen.findByText('2 prazos registrados automaticamente.')).toBeInTheDocument()
    expect(mockListDocuments).toHaveBeenCalledTimes(1)
    expect(mockListDocuments).toHaveBeenCalledWith('c-one')
    expect(store.get('c-one').deadlines).toEqual({
      invPck: { doneAt: '2026-11-12', auto: { event: 'invPckAttached', eventDate: '2026-11-12' } },
      cargoReport: { doneAt: '2026-11-25', auto: { event: 'cargoReportSent', eventDate: '2026-11-25' } },
    })
    expect(await within(card(OK)).findByText('Automático: Relatório de Carga enviado')).toBeInTheDocument()
  })

  it('nada a registrar: não grava, não mostra a faixa; documentos já desfeitos não voltam', async () => {
    resetStore([one({ deadlines: { invPck: { autoDismissed: true } } })])
    mockListProcesses.mockResolvedValue([{ id: 'c-one', name: OK, etd: '2026-12-20', eta: '2027-02-10', category: 'FCL', documentIndex: { processSlotKeys: ['invoice', 'packingList'] } }])
    await renderLoaded()
    await waitFor(() => expect(mockListProcesses).toHaveBeenCalled())
    expect(mockUpdate).not.toHaveBeenCalled()
    expect(mockListDocuments).not.toHaveBeenCalled()
    expect(screen.queryByText(/registrados? automaticamente/)).toBeNull()
  })

  it('conflito de revisão ao registrar: nada é sobrescrito e a tela segue sem erro', async () => {
    resetStore([one(withBl())])
    mockUpdate.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'control/revision-conflict' }))
    await renderLoaded()
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
    expect(screen.queryByText(/registrados? automaticamente/)).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(store.get('c-one').deadlines).toBeUndefined()
  })

  it('painel recolhível "Registro automático": fechado por padrão, com os 3 eventos, o seguro manual e as regras', async () => {
    const user = userEvent.setup()
    await renderLoaded()
    const box = document.querySelector('details.ctl-pz-autobox')
    expect(box).not.toBeNull()
    expect(box.open).toBe(false)
    expect(within(box).getByText('Registro automático')).toBeInTheDocument()
    expect(within(box).getByText('3 eventos do Portal marcam o prazo sozinhos')).toBeInTheDocument()
    await user.click(within(box).getByText('Registro automático'))
    expect(box.open).toBe(true)
    expect(within(box).getByText('Invoice e Packing List anexados (Chegadas › Documentos)')).toBeInTheDocument()
    expect(within(box).getByText('Relatório de Carga gerado e enviado')).toBeInTheDocument()
    expect(within(box).getByText('Sem evento no Portal: continua manual')).toBeInTheDocument()
    expect(within(box).getByText(/O Portal só preenche prazo ainda sem registro/)).toBeInTheDocument()
    expect(within(box).queryByText(/conferidos/)).toBeNull()
  })
})
