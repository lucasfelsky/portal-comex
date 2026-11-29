// Aba "Prazos e lavagem" do controle (C5.4b): prazos SOMENTE LEITURA sobre a data-base (origem sempre à vista), selos
// ("Concluído em", "Pendente", "Vence logo", "Vencido há N dias", "Não se aplica"), "Abrir Prazos" e o card de lavagem.
// A edição foi para Chegadas › Prazos (C5.5): os testes de gravação desta aba estão guardados em
// controle-local\c55-testes-movidos\ para a C5.5 reaproveitar. Repositórios mockados; dados 100% sintéticos.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

const mockListProcesses = vi.fn()
const mockLoadErp = vi.fn()
const mockListWashes = vi.fn()
const route = { ready: false }

vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/processesRepository', () => ({ listProcesses: (...args) => mockListProcesses(...args) }))
vi.mock('../../src/services/erpReferenceRepository', () => ({ loadErpProcessReference: (...args) => mockLoadErp(...args) }))
vi.mock('../../src/services/controlWashesRepository', () => ({ listControlWashesByProcess: (...args) => mockListWashes(...args) }))
vi.mock('../../src/features/controle/prazosRoute', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    get PRAZOS_PAGE_READY() {
      return route.ready
    },
  }
})

import ControlDeadlinesTab from '../../src/features/controle/ControlDeadlinesTab'
import { makeControl } from './controlSynthetic'

const TODAY = '2026-11-28'
const PROCESS = { id: 'proc-1', name: 'TESTE FCL 001-26', etd: '2026-12-01', eta: '2027-01-10' }
const linked = (overrides = {}) => makeControl('proc-1', { processRef: 'TESTE FCL 001-26', draft: { etd: '2026-11-01', eta: '2026-12-01', containers: 1 }, ...overrides })

function Probe() {
  const location = useLocation()
  return <div data-testid="prazos">{`Tela de prazos|${JSON.stringify(location.state)}`}</div>
}

function renderTab(control = linked()) {
  return render(
    <MemoryRouter initialEntries={['/controle/proc-1']}>
      <Routes>
        <Route path="/controle/:id" element={<ControlDeadlinesTab control={control} todayKey={TODAY} />} />
        <Route path="/lavacoes" element={<div>Tela de lavações</div>} />
        <Route path="/prazos" element={<Probe />} />
      </Routes>
    </MemoryRouter>
  )
}

const RULES = {
  bl: 'Aprovar o BL antes do ETD',
  inv: 'Aprovar INV e PCK',
  seg: 'Documentos para o seguro',
  rel: 'Preparar o Relatório de Carga',
}
const row = (label) => screen.getByText(label).closest('li')

beforeEach(() => {
  vi.clearAllMocks()
  route.ready = false
  mockListProcesses.mockResolvedValue([PROCESS])
  mockLoadErp.mockResolvedValue(null)
  mockListWashes.mockResolvedValue([])
})

describe('data-base e origem (só texto)', () => {
  it('ETD/ETA do processo, com a origem "do processo", a frase do título e a nota literal; vencimentos pela regra', async () => {
    renderTab()
    expect(await screen.findByText(/calculados pelo ETD 01\/12\/2026 · do processo/i)).toBeInTheDocument()
    const bases = screen.getByLabelText('Datas-base')
    expect(bases).toHaveTextContent('ETD 01/12/2026')
    expect(bases).toHaveTextContent('ETA 10/01/2027')
    expect(within(bases).getAllByText('do processo')).toHaveLength(2)
    expect(screen.getByText('Aqui aparece só a data em que cada documento aconteceu. Para registrar, corrigir ou marcar "não se aplica", use Chegadas › Prazos.')).toBeInTheDocument()
    expect(row(RULES.bl)).toHaveTextContent('Prazo 30/11/2026')
    expect(row(RULES.inv)).toHaveTextContent('Prazo 08/12/2026')
    expect(row(RULES.seg)).toHaveTextContent('Prazo 08/12/2026')
    expect(row(RULES.rel)).toHaveTextContent('Prazo 15/12/2026')
    expect(mockLoadErp).not.toHaveBeenCalled() // o processo tem as duas datas: DBCorp não é lido
  })

  it('DBCorp só como reserva: processo sem ETD usa o do hint e mostra "do DBCorp"', async () => {
    mockListProcesses.mockResolvedValue([{ ...PROCESS, etd: '' }])
    mockLoadErp.mockResolvedValue({ hint: { shipment: { transport: { etd: '2026-12-05', eta: '2027-01-10' } } } })
    renderTab()
    expect(await screen.findByText(/calculados pelo ETD 05\/12\/2026 · do DBCorp/i)).toBeInTheDocument()
    expect(mockLoadErp).toHaveBeenCalledWith('proc-1')
  })

  it('sem processo, sem DBCorp: usa o draft do controle (origem "do controle")', async () => {
    mockListProcesses.mockResolvedValue([])
    renderTab()
    expect(await screen.findByText(/calculados pelo ETD 01\/11\/2026 · do controle/i)).toBeInTheDocument()
  })

  it('doc antigo (formato da C5.4) com data-base gravada: IGNORADA, vale o ETD do processo e não há aviso nem selo de sobrescrita', async () => {
    renderTab(linked({ deadlines: { base: { etd: { date: '2026-12-10', source: 'planilha' } } } }))
    expect(await screen.findByText(/calculados pelo ETD 01\/12\/2026 · do processo/i)).toBeInTheDocument()
    expect(screen.queryByText(/O processo diz|da planilha|manual|editado/)).toBeNull()
    expect(row(RULES.bl)).toHaveTextContent('Prazo 30/11/2026')
  })

  it('falha ao ler o processo: avisa, usa a próxima fonte (draft) e tenta o DBCorp', async () => {
    mockListProcesses.mockRejectedValue(new Error('offline'))
    renderTab()
    expect(await screen.findByText('Não foi possível ler o processo agora: usando do controle.')).toBeInTheDocument()
    expect(screen.getByText(/calculados pelo ETD 01\/11\/2026/i)).toBeInTheDocument()
    expect(mockLoadErp).toHaveBeenCalled()
  })

  it('falha ao ler o DBCorp avisa e mantém as datas que existem', async () => {
    mockListProcesses.mockResolvedValue([{ ...PROCESS, etd: '' }])
    mockLoadErp.mockRejectedValue(new Error('negado'))
    renderTab()
    expect(await screen.findByText(/Não foi possível ler o DBCorp agora/)).toBeInTheDocument()
    expect(screen.getByText(/calculados pelo ETD 01\/11\/2026 · do controle/i)).toBeInTheDocument()
  })

  it('sem ETD em nenhuma fonte: prazos ocultos e o texto manda informar em Chegadas', async () => {
    mockListProcesses.mockResolvedValue([{ ...PROCESS, etd: '', eta: '' }])
    renderTab(linked({ draft: { containers: 1 } }))
    expect(await screen.findByText('Sem ETD no processo: informe em Chegadas.')).toBeInTheDocument()
    expect(screen.queryByText(RULES.bl)).toBeNull()
    expect(screen.getByLabelText('Datas-base')).toHaveTextContent('ETD —')
  })
})

describe('título do card: "calculados pelo ETD" num pop-up', () => {
  it('o texto não fica na tela: vai num pop-up ligado ao ícone de ajuda do título, sem "·" solto', async () => {
    renderTab()
    const tip = await screen.findByRole('tooltip')
    const trigger = screen.getByRole('button', { name: 'Como os prazos são calculados' })
    expect(trigger).toHaveAttribute('aria-describedby', tip.id)
    expect(tip).not.toHaveClass('ctl-hint__tip--open')
    // a origem muda de "do controle" para "do processo" quando o processo termina de carregar: espera o texto final
    await waitFor(() => expect(tip.textContent).toBe('Calculados pelo ETD 01/12/2026 · do processo'))
    expect(tip.textContent.trim().startsWith('·')).toBe(false)
  })

  it('sem ETD não há ícone nem pop-up', async () => {
    mockListProcesses.mockResolvedValue([{ ...PROCESS, etd: '', eta: '' }])
    renderTab(linked({ draft: { containers: 1 } }))
    await screen.findByText('Sem ETD no processo: informe em Chegadas.')
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
})

describe('selos dos prazos', () => {
  it('Vence logo (<= 3 dias) e Pendente', async () => {
    renderTab(linked({ deadlines: {} }))
    // espera o processo carregar (a origem muda de "do controle" para "do processo"): só então os selos valem
    await screen.findByText(/calculados pelo ETD [^·]+· do processo/i)
    expect(within(row(RULES.bl)).getByText('Vence logo')).toBeInTheDocument()
    expect(within(row(RULES.inv)).getByText('Pendente')).toBeInTheDocument()
  })

  it('Vencido há N dias quando o prazo passou sem confirmação', async () => {
    mockListProcesses.mockResolvedValue([{ ...PROCESS, etd: '2026-11-20' }])
    renderTab(linked({ deadlines: {} }))
    await screen.findByText(/calculados pelo ETD 20\/11\/2026/i)
    expect(within(row(RULES.bl)).getByText('Vencido há 9 dias')).toBeInTheDocument()
  })

  it('Vencido há 1 dia usa o singular', async () => {
    mockListProcesses.mockResolvedValue([{ ...PROCESS, etd: '2026-11-28' }])
    renderTab(linked({ deadlines: {} }))
    await screen.findByText(/calculados pelo ETD 28\/11\/2026/i)
    expect(within(row(RULES.bl)).getByText('Vencido há 1 dia')).toBeInTheDocument()
  })

  it('"Concluído em dd/mm/aaaa" com "dentro do prazo" ou "N dias após o prazo"', async () => {
    renderTab(
      linked({
        deadlines: {
          blApproval: { doneAt: '2026-11-25' }, // prazo 30/11: dentro
          invPck: { doneAt: '2026-12-09' }, // prazo 08/12: 1 dia após
          insuranceDocs: { doneAt: '2026-12-13' }, // prazo 08/12: 5 dias após
          cargoReport: { doneAt: '2026-12-15' }, // prazo 15/12: no dia = dentro
        },
      })
    )
    await screen.findByText(/calculados pelo ETD [^·]+· do processo/i)
    expect(within(row(RULES.bl)).getByText('Concluído em 25/11/2026')).toBeInTheDocument()
    expect(row(RULES.bl)).toHaveTextContent('Prazo 30/11/2026 · dentro do prazo')
    expect(within(row(RULES.inv)).getByText('Concluído em 09/12/2026')).toBeInTheDocument()
    expect(row(RULES.inv)).toHaveTextContent('1 dia após o prazo')
    expect(row(RULES.seg)).toHaveTextContent('5 dias após o prazo')
    expect(row(RULES.rel)).toHaveTextContent('dentro do prazo')
  })

  it('"Não se aplica" aparece como selo; vencimento gravado em doc antigo (dueDate/overridden) é ignorado: vale a regra', async () => {
    renderTab(linked({ deadlines: { insuranceDocs: { notApplicable: true }, invPck: { dueDate: '2026-12-09', overridden: true, source: 'planilha' } } }))
    await screen.findByText(/calculados pelo ETD [^·]+· do processo/i)
    expect(within(row(RULES.seg)).getByText('Não se aplica')).toBeInTheDocument()
    expect(row(RULES.inv)).toHaveTextContent('Prazo 08/12/2026')
    expect(within(row(RULES.inv)).queryByText(/editado/)).toBeNull()
  })

  it('controle EM ANDAMENTO sem deadlines e ETD há mais de 21 dias NÃO aparece concluído: o prazo vencido sem registro é "Vencido" (nenhuma conclusão inventada)', async () => {
    mockListProcesses.mockResolvedValue([{ ...PROCESS, etd: '2026-10-01', eta: '2027-01-10' }])
    const control = linked()
    delete control.deadlines
    renderTab(control)
    await screen.findByText(/calculados pelo ETD 01\/10\/2026/i)
    for (const label of Object.values(RULES)) {
      expect(within(row(label)).queryByText(/Concluído em/)).toBeNull()
      expect(within(row(label)).getByText(/^Vencido há \d+ dias$/)).toBeInTheDocument()
    }
  })

  it('controle ENCERRADO antigo sem registro: "Sem registro" (nunca data presumida nem concluído); o que foi registrado continua à mostra', async () => {
    mockListProcesses.mockResolvedValue([{ ...PROCESS, etd: '2026-10-01', eta: '2026-11-10' }])
    const control = linked({ deadlines: { cargoReport: { doneAt: '2026-10-20' }, insuranceDocs: { notApplicable: true } } })
    renderTab(control)
    await screen.findByText(/calculados pelo ETD 01\/10\/2026/i)
    expect(within(row(RULES.bl)).getByText('Sem registro')).toBeInTheDocument()
    expect(within(row(RULES.inv)).getByText('Sem registro')).toBeInTheDocument()
    expect(within(row(RULES.seg)).getByText('Não se aplica')).toBeInTheDocument()
    expect(within(row(RULES.rel)).getByText('Concluído em 20/10/2026')).toBeInTheDocument()
    expect(row(RULES.bl)).toHaveTextContent('Prazo 30/09/2026')
    expect(within(row(RULES.bl)).queryByText(/Concluído|Vencido/)).toBeNull()
  })
})

describe('somente leitura', () => {
  it('nenhuma caixa, campo de data nem botão de gravação na aba (só a dica do título e "Ver todas as lavações")', async () => {
    renderTab(linked({ deadlines: { blApproval: { doneAt: '2026-11-25' } } }))
    await screen.findByText(/calculados pelo ETD [^·]+· do processo/i)
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    expect(document.querySelectorAll('input')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: /Alterar|Salvar|Voltar à regra|Não se aplica|Aplicar|Usar a do processo/ })).toBeNull()
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['Como os prazos são calculados', 'Ver todas as lavações'])
  })

  it('o módulo da aba não importa o repositório de controles nem funções de edição (não grava)', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/features/controle/ControlDeadlinesTab.jsx'), 'utf8').replace(/\/\/[^\n]*/g, '')
    expect(source).not.toMatch(/controlsRepository|updateControlDeadlines|setBaseDate|setDeadline|confirmDeadline|getControl\b/)
  })

  it('controle histórico: prazos pela regra sobre o draft ("da planilha"), sem ler processo, DBCorp nem lavações', async () => {
    renderTab(linked({ id: 'hist-x', processId: null, status: 'historico', draft: { etd: '2024-03-01', eta: '2024-04-10' }, deadlines: { blApproval: { doneAt: '2024-02-20' } } }))
    expect(await screen.findByText(/calculados pelo ETD 01\/03\/2024 · da planilha/i)).toBeInTheDocument()
    expect(within(row(RULES.bl)).getByText('Concluído em 20/02/2024')).toBeInTheDocument()
    expect(mockListProcesses).not.toHaveBeenCalled()
    expect(mockLoadErp).not.toHaveBeenCalled()
    expect(mockListWashes).not.toHaveBeenCalled()
  })
})

describe('"Abrir Prazos"', () => {
  it('oculto enquanto a rota /prazos não existe (C5.5); aparece quando a rota está pronta e navega com focusControlId', async () => {
    const user = userEvent.setup()
    const { unmount } = renderTab()
    await screen.findByText(/calculados pelo ETD/i)
    expect(screen.queryByRole('button', { name: 'Abrir Prazos' })).toBeNull()
    unmount()

    route.ready = true
    renderTab()
    await user.click(await screen.findByRole('button', { name: 'Abrir Prazos' }))
    expect(await screen.findByTestId('prazos')).toHaveTextContent('Tela de prazos|{"focusControlId":"proc-1"}')
  })

  it('controle histórico não tem "Abrir Prazos" (não entra na sub-aba)', async () => {
    route.ready = true
    renderTab(linked({ id: 'hist-x', processId: null, status: 'historico' }))
    await screen.findByText(/calculados pelo ETD/i)
    expect(screen.queryByRole('button', { name: 'Abrir Prazos' })).toBeNull()
  })
})

describe('card "Lavagem de contêineres"', () => {
  it('sem lavações: mensagem; com lavações: tabela Unidade | Processo | Valor | Status; botão leva a /lavacoes', async () => {
    const user = userEvent.setup()
    const { unmount } = renderTab()
    expect(await screen.findByText('Os contêineres entram aqui quando a devolução do vazio é registrada no processo.')).toBeInTheDocument()
    expect(mockListWashes).toHaveBeenCalledWith('proc-1')
    unmount()

    mockListWashes.mockResolvedValue([{ id: 'proc-1__A1', unit: 'ALFU9000001', processRef: 'TESTE FCL 001-26', amountBrl: 1500, status: 'termo-enviado' }, { id: 'proc-1__A2', unit: 'ALFU9000002', processRef: '', status: 'devolucao-pendente' }])
    renderTab()
    const table = await screen.findByRole('table')
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Unidade', 'Processo', 'Valor', 'Status'])
    expect(table).toHaveTextContent('ALFU9000001')
    expect(table).toHaveTextContent('1.500,00')
    expect(table).toHaveTextContent('Termo e comprovante enviados')
    await user.click(screen.getByRole('button', { name: 'Ver todas as lavações' }))
    expect(await screen.findByText('Tela de lavações')).toBeInTheDocument()
  })

  it('falha ao ler as lavações avisa sem derrubar os prazos', async () => {
    mockListWashes.mockRejectedValue(new Error('x'))
    renderTab()
    expect(await screen.findByText('Não foi possível ler as lavações agora.')).toBeInTheDocument()
    expect(screen.getByText(RULES.bl)).toBeInTheDocument()
  })
})

// C7: selo do registro automático abaixo de "Concluído em" (só leitura).
describe('selo do registro automático (C7)', () => {
  const AUTO = { event: 'invPckAttached', eventDate: '2026-11-12' }

  it('"Automático: <evento>", "· data corrigida" e "Registrado manualmente" só nos prazos concluídos', async () => {
    renderTab(
      linked({
        deadlines: {
          blApproval: { doneAt: '2026-11-20', auto: { event: 'draftConfirmed', eventDate: '2026-11-20' } },
          invPck: { doneAt: '2026-11-15', auto: AUTO, dateFixed: true },
          cargoReport: { doneAt: '2026-11-22' },
        },
      })
    )
    await screen.findByText(RULES.bl)
    expect(within(row(RULES.bl)).getByText('Automático: Draft do BL conferido')).toBeInTheDocument()
    expect(within(row(RULES.inv)).getByText('Automático · data corrigida: Invoice e Packing List anexados')).toBeInTheDocument()
    expect(within(row(RULES.rel)).getByText('Registrado manualmente')).toBeInTheDocument()
    expect(within(row(RULES.seg)).queryByText(/Automático|Registrado manualmente/)).toBeNull()
  })

  it('prazo desfeito (só autoDismissed) volta a aparecer como pendente, sem selo', async () => {
    renderTab(linked({ deadlines: { invPck: { autoDismissed: true } } }))
    await screen.findByText(RULES.inv)
    expect(within(row(RULES.inv)).queryByText(/Automático|Registrado manualmente/)).toBeNull()
    expect(within(row(RULES.inv)).queryByText(/^Concluído em/)).toBeNull()
  })
})
