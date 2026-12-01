// Modal "Novo controle" (F5): modalidade -> processo (FCL, LCL, Aéreo) ou pedidos do DBCorp (Consolidada -> Previsão).
// Migra os casos do antigo CreateFromProcessModal. Dados 100% sintéticos (ALFA/BETA/TETA, CON CN 901-26); o leitor da
// planilha é mockado com as linhas de `previsionSynthetic.js`.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { useState } from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation, useParams } from 'react-router-dom'

const mockListProcesses = vi.fn()
const mockRead = vi.fn()
const mockListTariffs = vi.fn()
const mockResolvePtax = vi.fn()
const mockCreatePrevision = vi.fn()

vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/processesRepository', () => ({
  listProcesses: (...args) => mockListProcesses(...args),
}))
vi.mock('../../src/services/controlTariffsRepository', () => ({
  listControlTariffs: (...args) => mockListTariffs(...args),
}))
vi.mock('../../src/services/controlsRepository', () => ({
  CONTROL_ALREADY_EXISTS_CODE: 'control/already-exists',
  resolvePtax: (...args) => mockResolvePtax(...args),
  createPrevisionControl: (...args) => mockCreatePrevision(...args),
}))
vi.mock('../../src/features/erp/readDbcorpWorkbook', () => ({
  readDbcorpWorkbook: (...args) => mockRead(...args),
}))

import NewControlModal from '../../src/features/controle/NewControlModal'
import ConsolidationConfirmStep from '../../src/features/controle/ConsolidationConfirmStep'
import { listConsolidationOrders } from '../../src/features/controle/consolidationOrders'
import { clearConsolidationSheetCache, getCachedConsolidationSheet, readConsolidationSheet } from '../../src/features/controle/consolidationSheet'
import { validateControlDraft } from '../../src/features/controle/controlModel'
import { makeLooseRow } from '../fixtures/erp/dbcorpSynthetic.js'
import { PREVISION_TARIFF_DOCS, PREVISION_TODAY, makePrevisionLooseRows, makePrevisionRows } from './previsionSynthetic.js'

function ProcessProbe() {
  const location = useLocation()
  return <div data-testid="processos">{JSON.stringify(location.state)}</div>
}

function ControlProbe() {
  const { controlId } = useParams()
  return <div data-testid="controle">{controlId}</div>
}

const PROCESSES = [
  { id: 'p-1', name: 'TESTE FCL 001-26', category: 'FCL', processNumber: '1001', etd: '2030-03-11', items: [{ id: 'a' }, { id: 'b' }] },
  { id: 'p-2', name: 'TESTE NVT ÁGUA 002-26', category: 'LCL', processNumber: '1002', etd: '', items: [{ id: 'a' }] },
  { id: 'p-3', name: 'TESTE ARQUIVADO 003-26', category: 'FCL', archived: true, items: [] },
  { id: 'p-4', name: 'TESTE COM CONTROLE 004-26', category: 'FCL', items: [] },
  { id: 'p-5', name: '', processNumber: '9005', category: 'AEREO', etd: '2030-03-12', items: [] },
  { id: 'p-6', name: 'TESTE FCL 006-26', category: 'FCL', processNumber: '1006', etd: '2030-04-02', items: [{ id: 'a' }] },
  { id: 'p-7', name: 'CON CN 903-25', category: 'CONSOLIDADO', items: [] },
]
const CONTROL_P4 = { id: 'p-4', processRef: 'TESTE COM CONTROLE 004-26', sheetName: 'TESTE COM CONTROLE 004-26', items: [] }
// Já existe o 900 do ano: a sugestão do CON CN vira 901 (faixa 9xx, que nenhuma aba real usa).
const CONTROL_CON900 = { id: 'prev-con-cn-900-26', processRef: 'CON CN 900-26', sheetName: 'CON CN 900-26', items: [] }
const ACTOR = { role: 'admin', name: 'Admin Teste' }

function sheetResult(rows = makePrevisionLooseRows(), fileName = 'FUP_TESTE.xlsx') {
  return { rows, warnings: [], meta: { fileName, sheetName: 'Sheet', rowCount: rows.length } }
}

async function renderModal({ controls = [CONTROL_P4, CONTROL_CON900], onClose = vi.fn() } = {}) {
  const utils = render(
    <MemoryRouter initialEntries={['/controle']}>
      <Routes>
        <Route path="/controle" element={<NewControlModal onClose={onClose} controls={controls} todayKey={PREVISION_TODAY} profile={ACTOR} />} />
        <Route path="/controle/:controlId" element={<ControlProbe />} />
        <Route path="/processos" element={<ProcessProbe />} />
      </Routes>
    </MemoryRouter>
  )
  // o Modal move o foco para o 1º botão 30 ms depois de abrir: espera isso antes de digitar/clicar (senão, em máquina
  // lenta, o foco sai do campo no meio da digitação e o texto se perde)
  await waitFor(() => expect(screen.getByRole('button', { name: 'Fechar' })).toHaveFocus())
  return { ...utils, onClose }
}

const file = () => new File(['x'], 'FUP_TESTE.xlsx')

async function openConsolidada(user) {
  await user.click(screen.getByRole('button', { name: /^Consolidada/ }))
  return screen.findByLabelText('Escolher planilha')
}

async function attachSheet(user) {
  await user.upload(await openConsolidada(user), file())
  return screen.findByRole('checkbox', { name: 'Incluir ALFA SEA 901-26' })
}

const footer = () => document.querySelector('.ctl-nc-tot')

beforeEach(() => {
  vi.clearAllMocks()
  clearConsolidationSheetCache()
  mockListProcesses.mockResolvedValue(PROCESSES)
  mockRead.mockResolvedValue(sheetResult())
  mockListTariffs.mockResolvedValue(PREVISION_TARIFF_DOCS)
  mockResolvePtax.mockResolvedValue({ rate: 5.4, quotedAt: '2026-11-25', source: 'bcb' })
  mockCreatePrevision.mockResolvedValue({ id: 'prev-con-cn-901-26', revision: 1 })
})

describe('NewControlModal: quadro 1 (modalidade)', () => {
  it('mostra o título, a pergunta e os 4 cartões com ícone, legenda e contagem de processos sem controle', async () => {
    await renderModal()
    const dialog = screen.getByRole('dialog', { name: 'Novo controle' })
    expect(within(dialog).getByRole('heading', { name: 'Novo controle' })).toBeInTheDocument()
    expect(within(dialog).getByText('Qual a modalidade do embarque?')).toBeInTheDocument()

    const fcl = await screen.findByRole('button', { name: /^FCL/ })
    await waitFor(() => expect(fcl).toHaveTextContent('Processo de Chegadas · 2 processos sem controle'))
    expect(fcl).toHaveTextContent('Contêiner fechado de um fornecedor.')
    expect(screen.getByRole('button', { name: /^LCL/ })).toHaveTextContent('Carga fracionada, um processo por fornecedor.')
    expect(screen.getByRole('button', { name: /^LCL/ })).toHaveTextContent('Processo de Chegadas · 1 processo sem controle')
    const aereo = screen.getByRole('button', { name: /^Aéreo/ })
    expect(aereo).toHaveTextContent('Carga aérea (usa o modelo de custos de LCL).')
    expect(aereo).toHaveTextContent('Processo de Chegadas · 1 processo sem controle')
    const consolidada = screen.getByRole('button', { name: /^Consolidada/ })
    expect(consolidada).toHaveTextContent('Novo')
    expect(consolidada).toHaveTextContent('Vários pedidos LCL num só embarque, antes de o processo existir.')
    expect(consolidada).toHaveTextContent('Pedidos do DBCorp · anexe a planilha')
    expect(consolidada).toHaveClass('ctl-nc-mod--new')
    // cada cartão traz o ícone (svg) da modalidade
    for (const card of document.querySelectorAll('.ctl-nc-mod')) expect(card.querySelector('.ctl-nc-mod__ico svg')).not.toBeNull()
  })

  it('processo CONSOLIDADO sem controle não entra na contagem (a Consolidada vai para os pedidos)', async () => {
    await renderModal()
    await waitFor(() => expect(screen.getByRole('button', { name: /^FCL/ })).toHaveTextContent('2 processos'))
    expect(screen.getByRole('button', { name: /^Consolidada/ })).toHaveTextContent('Pedidos do DBCorp')
  })

  it('erro ao ler os processos: a faixa tem "Tentar de novo" e recarrega a contagem', async () => {
    const user = userEvent.setup()
    mockListProcesses.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'permission-denied' }))
    await renderModal()
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar os processos')
    expect(screen.getByRole('button', { name: /^FCL/ })).toHaveTextContent('Processo de Chegadas')
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => expect(screen.getByRole('button', { name: /^FCL/ })).toHaveTextContent('2 processos sem controle'))
    expect(mockListProcesses).toHaveBeenCalledTimes(2)
  })

  it('fechar chama onClose', async () => {
    const user = userEvent.setup()
    const { onClose } = await renderModal()
    await user.click(screen.getByRole('button', { name: 'Fechar' }))
    expect(onClose).toHaveBeenCalled()
  })
})

describe('NewControlModal: quadro 2 (processos de FCL, LCL e Aéreo)', () => {
  it('FCL lista só os processos ativos e sem controle da categoria, com tipo, ETD e itens', async () => {
    const user = userEvent.setup()
    await renderModal()
    await user.click(await screen.findByRole('button', { name: /^FCL/ }))

    expect(screen.getByRole('dialog', { name: 'Novo controle · FCL' })).toBeInTheDocument()
    // trocar de passo remove o botão que tinha o foco: o foco vai para o 1º controle do passo novo
    await waitFor(() => expect(screen.getByRole('button', { name: '← Modalidades' })).toHaveFocus())
    expect(screen.getByText('Escolha o processo de Chegadas. O controle nasce na aba Controle do processo, como hoje.')).toBeInTheDocument()
    const first = await screen.findByRole('button', { name: 'Criar controle de TESTE FCL 001-26' })
    expect(first).toHaveTextContent('ETD 11/03 · 2 itens')
    expect(first.closest('li')).toHaveTextContent('FCL')
    expect(screen.getByRole('button', { name: 'Criar controle de TESTE FCL 006-26' })).toHaveTextContent('ETD 02/04 · 1 item')
    // fora: arquivado, com controle, outras modalidades
    expect(screen.queryByText('TESTE ARQUIVADO 003-26')).toBeNull()
    expect(screen.queryByText('TESTE COM CONTROLE 004-26')).toBeNull()
    expect(screen.queryByText('TESTE NVT ÁGUA 002-26')).toBeNull()
    expect(screen.queryByText('CON CN 903-25')).toBeNull()
    expect(screen.getByText('Só aparecem processos ativos da modalidade que ainda não têm controle.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '← Modalidades' })).toBeInTheDocument()
  })

  it('LCL e Aéreo listam a própria categoria; sem nome usa o número do processo; ETD vazio vira –', async () => {
    const user = userEvent.setup()
    await renderModal()
    await user.click(await screen.findByRole('button', { name: /^LCL/ }))
    expect(screen.getByRole('dialog', { name: 'Novo controle · LCL' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Criar controle de TESTE NVT ÁGUA 002-26' })).toHaveTextContent('ETD – · 1 item')
    expect(screen.queryByText('TESTE FCL 001-26')).toBeNull()

    await user.click(screen.getByRole('button', { name: '← Modalidades' }))
    await user.click(await screen.findByRole('button', { name: /^Aéreo/ }))
    expect(screen.getByRole('dialog', { name: 'Novo controle · Aéreo' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Criar controle de 9005' })).toHaveTextContent('ETD 12/03')
  })

  it('busca sem acento e sem caixa, por nome ou PO; busca sem resultado mostra a mensagem', async () => {
    const user = userEvent.setup()
    await renderModal()
    await user.click(await screen.findByRole('button', { name: /^LCL/ }))
    await screen.findByRole('button', { name: 'Criar controle de TESTE NVT ÁGUA 002-26' })
    await user.type(screen.getByLabelText('Buscar processo'), 'agua')
    expect(screen.getByRole('button', { name: 'Criar controle de TESTE NVT ÁGUA 002-26' })).toBeInTheDocument()
    await user.clear(screen.getByLabelText('Buscar processo'))
    await user.type(screen.getByLabelText('Buscar processo'), '1002')
    expect(await screen.findByText('TESTE NVT ÁGUA 002-26')).toBeInTheDocument()
    await user.clear(screen.getByLabelText('Buscar processo'))
    await user.type(screen.getByLabelText('Buscar processo'), 'zzz')
    expect(await screen.findByText('Nenhum processo com essa busca.')).toBeInTheDocument()
  })

  it('escolher um processo fecha o modal e navega para /processos com o state da aba Controle', async () => {
    const user = userEvent.setup()
    const { onClose } = await renderModal()
    await user.click(await screen.findByRole('button', { name: /^FCL/ }))
    await user.click(await screen.findByRole('button', { name: 'Criar controle de TESTE FCL 001-26' }))
    expect(onClose).toHaveBeenCalled()
    const state = JSON.parse((await screen.findByTestId('processos')).textContent)
    expect(state).toEqual({ selectedProcessId: 'p-1', detailTab: 'controle', returnTo: '/controle' })
  })

  it('modalidade sem processo livre mostra a mensagem e nenhuma busca', async () => {
    const user = userEvent.setup()
    await renderModal({ controls: [CONTROL_P4, { id: 'p-2', items: [] }] })
    await user.click(await screen.findByRole('button', { name: /^LCL/ }))
    expect(await screen.findByText('Nenhum processo ativo de LCL sem controle.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Buscar processo')).toBeNull()
  })

  it('carregando mostra o skeleton', async () => {
    const user = userEvent.setup()
    mockListProcesses.mockReturnValueOnce(new Promise(() => {}))
    await renderModal()
    await user.click(screen.getByRole('button', { name: /^FCL/ }))
    expect(screen.getByRole('status', { name: 'Carregando processos' })).toBeInTheDocument()
  })

  it('"← Modalidades" volta ao seletor', async () => {
    const user = userEvent.setup()
    await renderModal()
    await user.click(await screen.findByRole('button', { name: /^FCL/ }))
    await user.click(screen.getByRole('button', { name: '← Modalidades' }))
    expect(screen.getByText('Qual a modalidade do embarque?')).toBeInTheDocument()
  })
})

describe('NewControlModal: quadro 3 (pedidos da Consolidada)', () => {
  it('sem planilha: pede o anexo, não lê nada sozinho e não mostra rodapé', async () => {
    const user = userEvent.setup()
    await renderModal()
    await openConsolidada(user)
    await waitFor(() => expect(screen.getByRole('button', { name: '← Modalidades' })).toHaveFocus())
    const dialog = screen.getByRole('dialog', { name: 'Novo controle · Consolidada' })
    expect(within(dialog).getByText('Escolha os pedidos que vão no consolidado. Cada pedido vira itens do controle.')).toBeInTheDocument()
    expect(screen.getByText('Anexe a planilha do DBCorp')).toBeInTheDocument()
    expect(screen.getByText(/Ele é lido agora no navegador e nada é guardado no Portal/)).toBeInTheDocument()
    // o botão "Importar do DBCorp" existe em Chegadas, não em /controle: o texto aponta para lá
    expect(screen.getByText(/a mesma planilha que você importa em Chegadas, no botão Importar do DBCorp/)).toBeInTheDocument()
    expect(screen.queryByText(/o mesmo do Importar do DBCorp/)).toBeNull()
    expect(mockRead).not.toHaveBeenCalled()
    expect(footer()).toBeNull()
    expect(screen.getByRole('button', { name: '← Modalidades' })).toBeInTheDocument()
  })

  it('lendo: mostra o estado "Lendo a planilha…" com role status até terminar', async () => {
    const user = userEvent.setup()
    let finish
    mockRead.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    await renderModal()
    await user.upload(await openConsolidada(user), file())
    expect(await screen.findByRole('status')).toHaveTextContent('Lendo a planilha…')
    finish(sheetResult())
    expect(await screen.findByRole('checkbox', { name: 'Incluir ALFA SEA 901-26' })).toBeInTheDocument()
    expect(screen.queryByText('Lendo a planilha…')).toBeNull()
  })

  it('lista só LCL - FOB SHANGHAI sem embarque, com barra da planilha, REF, prontidão, produtos e kg (amostra desmarcada)', async () => {
    const user = userEvent.setup()
    await renderModal()
    await attachSheet(user)

    expect(screen.getByText('Planilha do DBCorp: FUP_TESTE.xlsx')).toBeInTheDocument()
    expect(screen.getByText('Lida agora no navegador · 9 linhas · nada é guardado no Portal')).toBeInTheDocument()
    expect(screen.getByLabelText('Trocar planilha')).toBeInTheDocument()
    expect(screen.getByText('REF. EMBARQUE = LCL - FOB SHANGHAI')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Mostrar amostras' })).toBeChecked()
    expect(screen.getByLabelText('Buscar pedido')).toHaveAttribute('placeholder', 'Buscar pedido, fornecedor ou produto')
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['', 'Pedido', 'Fornecedor', 'Produto', 'Prontidão', 'kg'])

    const alfa = screen.getByText('ALFA SEA 901-26').closest('tr')
    expect(alfa).toHaveTextContent('ALFA CHEM')
    expect(alfa).toHaveTextContent('RESINA OMEGA · SOLVENTE PI')
    expect(alfa).toHaveTextContent('04/12')
    expect(alfa).toHaveTextContent('1.500,5')
    expect(screen.getByText('BETA SEA 902-26').closest('tr')).toHaveTextContent('03/01')
    const sample = screen.getByText('BETA SAMPLE 903-26').closest('tr')
    expect(sample).toHaveTextContent('Amostra')
    expect(sample).toHaveTextContent('junto com a PO 902-26')
    expect(screen.getByText('TETA SEA 908-26').closest('tr')).toHaveTextContent('–')
    // ruído do DBCorp fora: CIF, NINGBO, FCL, embarcado
    for (const po of ['GAMA SEA 904-26', 'DELTA SEA 905-26', 'EPSILON SEA 906-26', 'ZETA SEA 907-26']) expect(screen.queryByText(po)).toBeNull()
    // ordem: prontidão (sem data por último), depois a PO
    expect(screen.getAllByRole('row').slice(1).map((row) => row.querySelector('b').textContent)).toEqual([
      'ALFA SEA 901-26',
      'BETA SEA 902-26',
      'BETA SAMPLE 903-26',
      'TETA SEA 908-26',
    ])
    // seleção inicial vazia: nada marcado, Continuar desabilitado
    for (const box of screen.getAllByRole('checkbox', { name: /^Incluir / })) expect(box).not.toBeChecked()
    expect(footer()).toHaveTextContent('0 pedidos · 0 kg · 0 fornecedores')
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeDisabled()
    expect(screen.getByText('Pedidos que já estão em outro controle consolidado não aparecem.')).toBeInTheDocument()
  })

  it('o total mostra "N pedidos · X kg · N fornecedores"; a amostra fica fora de pedidos e kg e dentro de fornecedores', async () => {
    const user = userEvent.setup()
    await renderModal()
    await attachSheet(user)

    await user.click(screen.getByRole('checkbox', { name: 'Incluir ALFA SEA 901-26' }))
    expect(footer()).toHaveTextContent('1 pedido · 1.500,5 kg · 1 fornecedor')
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeEnabled()
    await user.click(screen.getByRole('checkbox', { name: 'Incluir BETA SEA 902-26' }))
    expect(footer()).toHaveTextContent('2 pedidos · 3.500,5 kg · 2 fornecedores')
    await user.click(screen.getByRole('checkbox', { name: 'Incluir BETA SAMPLE 903-26' }))
    expect(footer()).toHaveTextContent('2 pedidos · 3.500,5 kg · 2 fornecedores')
    expect(screen.getByText('BETA SAMPLE 903-26').closest('tr')).toHaveClass('ctl-nc-row--smp', 'ctl-nc-row--on')
    await user.click(screen.getByRole('checkbox', { name: 'Incluir TETA SEA 908-26' }))
    expect(footer()).toHaveTextContent('3 pedidos · 4.300,5 kg · 3 fornecedores')
  })

  it('clicar na linha alterna a seleção e "Limpar" desmarca tudo', async () => {
    const user = userEvent.setup()
    await renderModal()
    await attachSheet(user)
    await user.click(screen.getByText('TETA SEA 908-26'))
    expect(screen.getByRole('checkbox', { name: 'Incluir TETA SEA 908-26' })).toBeChecked()
    expect(screen.getByText('TETA SEA 908-26').closest('tr')).toHaveClass('ctl-nc-row--on')
    await user.click(screen.getByText('TETA SEA 908-26'))
    expect(screen.getByRole('checkbox', { name: 'Incluir TETA SEA 908-26' })).not.toBeChecked()

    await user.click(screen.getByRole('checkbox', { name: 'Incluir ALFA SEA 901-26' }))
    await user.click(screen.getByRole('checkbox', { name: 'Incluir BETA SEA 902-26' }))
    await user.click(screen.getByRole('button', { name: 'Limpar' }))
    for (const box of screen.getAllByRole('checkbox', { name: /^Incluir / })) expect(box).not.toBeChecked()
    expect(footer()).toHaveTextContent('0 pedidos · 0 kg · 0 fornecedores')
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeDisabled()
  })

  it('"Mostrar amostras" desligado esconde a amostra e a tira da seleção', async () => {
    const user = userEvent.setup()
    await renderModal()
    await attachSheet(user)
    await user.click(screen.getByRole('checkbox', { name: 'Incluir BETA SAMPLE 903-26' }))
    await user.click(screen.getByRole('checkbox', { name: 'Mostrar amostras' }))
    expect(screen.queryByText('BETA SAMPLE 903-26')).toBeNull()
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: 'Mostrar amostras' }))
    expect(screen.getByRole('checkbox', { name: 'Incluir BETA SAMPLE 903-26' })).not.toBeChecked()
  })

  it('busca por pedido, fornecedor ou produto, sem acento nem caixa; sem resultado mostra a mensagem', async () => {
    const user = userEvent.setup()
    await renderModal()
    await attachSheet(user)
    const search = screen.getByLabelText('Buscar pedido')
    await user.type(search, 'solvente')
    expect(screen.getByText('ALFA SEA 901-26')).toBeInTheDocument()
    expect(screen.queryByText('BETA SEA 902-26')).toBeNull()
    await user.clear(search)
    await user.type(search, 'beta')
    expect(screen.getByText('BETA SEA 902-26')).toBeInTheDocument()
    expect(screen.getByText('BETA SAMPLE 903-26')).toBeInTheDocument()
    expect(screen.queryByText('ALFA SEA 901-26')).toBeNull()
    await user.clear(search)
    await user.type(search, 'zzz')
    expect(await screen.findByText('Nenhum pedido com essa busca.')).toBeInTheDocument()
  })

  it('pedido que já está em outro controle some, com o exemplo na nota; volta quando o item sai', async () => {
    const user = userEvent.setup()
    const other = { id: 'prev-con-cn-910-26', processRef: 'CON CN 910-26', sheetName: 'CON CN 910-26', items: [{ id: 'x', po: 'TETA SEA 908-26' }] }
    const { unmount } = await renderModal({ controls: [CONTROL_P4, other] })
    await attachSheet(user)
    expect(screen.queryByText('TETA SEA 908-26')).toBeNull()
    expect(screen.getByText('Pedidos que já estão em outro controle consolidado não aparecem (ex.: os do CON CN 910-26).')).toBeInTheDocument()
    unmount()

    await renderModal({ controls: [CONTROL_P4, { ...other, items: [] }] })
    await user.click(screen.getByRole('button', { name: /^Consolidada/ }))
    expect(await screen.findByText('TETA SEA 908-26')).toBeInTheDocument()
  })

  it('a planilha lida fica na sessão: o cartão passa a mostrar "N disponíveis" e o passo abre sem pedir o anexo', async () => {
    const user = userEvent.setup()
    const { unmount } = await renderModal()
    await attachSheet(user)
    unmount()

    await renderModal()
    const card = screen.getByRole('button', { name: /^Consolidada/ })
    expect(card).toHaveTextContent('Pedidos do DBCorp · 4 disponíveis')
    await userEvent.setup().click(card)
    expect(await screen.findByRole('checkbox', { name: 'Incluir ALFA SEA 901-26' })).toBeInTheDocument()
    expect(mockRead).toHaveBeenCalledTimes(1)
  })

  it('"Trocar planilha" relê e zera a seleção; falha na leitura mantém a planilha anterior', async () => {
    const user = userEvent.setup()
    await renderModal()
    await attachSheet(user)
    await user.click(screen.getByRole('checkbox', { name: 'Incluir ALFA SEA 901-26' }))

    mockRead.mockRejectedValueOnce(new Error('O arquivo passa de 10 MB.'))
    await user.upload(screen.getByLabelText('Trocar planilha'), file())
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível ler a planilha. O arquivo passa de 10 MB.')
    expect(screen.getByRole('checkbox', { name: 'Incluir ALFA SEA 901-26' })).toBeChecked()

    mockRead.mockResolvedValueOnce(sheetResult(makePrevisionLooseRows().slice(0, 3), 'OUTRA.xlsx'))
    await user.upload(screen.getByLabelText('Trocar planilha'), file())
    expect(await screen.findByText('Planilha do DBCorp: OUTRA.xlsx')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Incluir ALFA SEA 901-26' })).not.toBeChecked()
    expect(screen.queryByText('TETA SEA 908-26')).toBeNull()
  })

  it('arquivo inválido ou grande demais: faixa de erro e o anexo continua disponível', async () => {
    const user = userEvent.setup()
    mockRead.mockRejectedValueOnce(new Error('Envie o .xlsx exportado do DBCorp (.xls/CSV/HTML não é aceito)'))
    await renderModal()
    await user.upload(await openConsolidada(user), file())
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível ler a planilha. Envie o .xlsx exportado do DBCorp')
    expect(screen.getByLabelText('Escolher planilha')).toBeInTheDocument()
    expect(footer()).toBeNull()
  })

  it('planilha sem pedido a consolidar: mensagem própria', async () => {
    const user = userEvent.setup()
    const noise = makePrevisionLooseRows().filter((row) => !/\bFOB SHANGHAI\b/.test(row.refEmbarque) || row.status === 'EMBARCOU')
    mockRead.mockResolvedValueOnce(sheetResult(noise))
    await renderModal()
    await user.upload(await openConsolidada(user), file())
    expect(await screen.findByText('Nenhum pedido da REF LCL - FOB SHANGHAI sem embarque nesta planilha.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeDisabled()
  })

  it('"← Modalidades" volta e a seleção sobrevive ao ir e voltar dos pedidos', async () => {
    const user = userEvent.setup()
    await renderModal()
    await attachSheet(user)
    await user.click(screen.getByRole('checkbox', { name: 'Incluir ALFA SEA 901-26' }))
    await user.click(screen.getByRole('button', { name: '← Modalidades' }))
    expect(screen.getByText('Qual a modalidade do embarque?')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^Consolidada/ }))
    expect(await screen.findByRole('checkbox', { name: 'Incluir ALFA SEA 901-26' })).toBeChecked()
  })
})

describe('NewControlModal: quadro 4 (nome e confirmar) e criação da Previsão', () => {
  async function toConfirm(user, { controls, picks = ['ALFA SEA 901-26', 'BETA SEA 902-26'] } = {}) {
    await renderModal(controls ? { controls } : undefined)
    await attachSheet(user)
    for (const po of picks) await user.click(screen.getByRole('checkbox', { name: `Incluir ${po}` }))
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    const prefix = await screen.findByLabelText('Prefixo')
    // o passo vive num Suspense lazy: o foco entra pelo próprio passo (1º controle = Prefixo)
    await waitFor(() => expect(prefix).toHaveFocus())
    return prefix
  }

  it('mostra o nome sugerido, o ETD previsto, a origem, a tabela dos pedidos com subtotal e o que acontece', async () => {
    const user = userEvent.setup()
    await toConfirm(user, { picks: ['ALFA SEA 901-26', 'BETA SEA 902-26', 'BETA SAMPLE 903-26'] })

    const dialog = screen.getByRole('dialog', { name: 'Novo controle · Consolidada' })
    expect(within(dialog).getByText('Dê o nome do consolidado e confira os pedidos.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '← Pedidos' })).toBeInTheDocument()
    expect(screen.getByLabelText('Prefixo')).toHaveValue('CON CN')
    expect([...screen.getByLabelText('Prefixo').options].map((option) => option.value)).toEqual(['CON CN', 'CON DG', 'CON TW'])
    expect(screen.getByLabelText('Número')).toHaveValue('901')
    expect(screen.getByLabelText('Número')).toHaveAttribute('inputmode', 'numeric')
    expect(screen.getByText('-26')).toBeInTheDocument()
    expect(screen.getByLabelText('ETD previsto (opcional)')).toHaveAttribute('type', 'date')
    expect(screen.getByLabelText('ETD previsto (opcional)')).toHaveValue('')
    expect(screen.getByLabelText('Origem')).toHaveValue('SHANGHAI')
    expect(screen.getByLabelText('Origem')).toBeDisabled()
    expect(screen.getByText('Use o nome que o processo vai ter em Chegadas: o vínculo depois acha o CON pelo nome. Próximo número livre de CON CN: 901.')).toBeInTheDocument()

    const table = screen.getByRole('table')
    expect(within(table).getByText('ALFA SEA 901-26').closest('tr')).toHaveTextContent('1.500,5')
    expect(within(table).getByText('BETA SAMPLE 903-26').closest('tr')).toHaveTextContent('Amostra')
    expect(within(table).getByText('2 pedidos · 2 fornecedores').closest('tr')).toHaveTextContent('3.500,5')
    expect(screen.getByText('Nasce como Previsão')).toBeInTheDocument()
    expect(screen.getByText(/sem processo de Chegadas, editável \(frete, custos operacionais, packing list\)\./)).toBeInTheDocument()
    expect(screen.getByText('Itens do DBCorp:')).toBeInTheDocument()
    expect(screen.getByText('Datas e documentos')).toBeInTheDocument()
    expect(screen.getByText(/O ETD do processo substitui o previsto\./)).toBeInTheDocument()
    expect(screen.getByText('Nada é enviado nem alterado no DBCorp.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Voltar' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Criar controle CON CN 901-26' })).toBeEnabled()
  })

  it('sugere o próximo número livre do prefixo (controles e processos) e acompanha o prefixo enquanto não digita', async () => {
    const user = userEvent.setup()
    mockListProcesses.mockResolvedValue([...PROCESSES, { id: 'p-9', name: 'CON DG 904-26', category: 'CONSOLIDADO', items: [] }])
    await toConfirm(user, { controls: [CONTROL_P4, { id: 'prev-x', processRef: 'CON CN 907-26', sheetName: 'CON CN 907-26', items: [] }] })
    await waitFor(() => expect(screen.getByLabelText('Número')).toHaveValue('908'))
    await user.selectOptions(screen.getByLabelText('Prefixo'), 'CON DG')
    expect(screen.getByLabelText('Número')).toHaveValue('905')
    expect(screen.getByText(/Próximo número livre de CON DG: 905\./)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Criar controle CON DG 905-26' })).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Prefixo'), 'CON TW')
    expect(screen.getByLabelText('Número')).toHaveValue('001')
  })

  it('o número aceita só dígitos (até 3) e depois de digitado não acompanha mais o prefixo', async () => {
    const user = userEvent.setup()
    await toConfirm(user)
    const number = screen.getByLabelText('Número')
    await user.clear(number)
    await user.type(number, '9a0b1c7')
    expect(number).toHaveValue('901')
    expect(screen.getByRole('button', { name: 'Criar controle CON CN 901-26' })).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Prefixo'), 'CON DG')
    expect(number).toHaveValue('901')
  })

  it('número vazio desabilita a criação', async () => {
    const user = userEvent.setup()
    await toConfirm(user)
    await user.clear(screen.getByLabelText('Número'))
    expect(screen.getByRole('button', { name: 'Criar controle' })).toBeDisabled()
    expect(screen.getByText('Informe o número do consolidado (de 1 a 999).')).toBeInTheDocument()
  })

  it('nome já usado por um controle ou por um processo de Chegadas bloqueia com mensagem', async () => {
    const user = userEvent.setup()
    mockListProcesses.mockResolvedValue([...PROCESSES, { id: 'p-8', name: 'CON DG 902-26', category: 'CONSOLIDADO', items: [] }])
    await toConfirm(user, { controls: [CONTROL_P4, { id: 'prev-con-cn-901-26', processRef: 'CON CN 901-26', sheetName: 'CON CN 901-26', items: [] }] })
    await waitFor(() => expect(screen.getByLabelText('Número')).toHaveValue('902'))
    const number = screen.getByLabelText('Número')
    await user.clear(number)
    await user.type(number, '901')
    expect(screen.getByRole('alert')).toHaveTextContent('Já existe um controle com esse nome (CON CN 901-26). Escolha outro número.')
    expect(screen.getByRole('button', { name: 'Criar controle CON CN 901-26' })).toBeDisabled()

    await user.selectOptions(screen.getByLabelText('Prefixo'), 'CON DG')
    await user.clear(number)
    await user.type(number, '902')
    expect(screen.getByRole('alert')).toHaveTextContent('Já existe um processo em Chegadas com esse nome (CON DG 902-26)')
    expect(screen.getByRole('button', { name: 'Criar controle CON DG 902-26' })).toBeDisabled()
  })

  it('falha ao ler os processos: avisa que o nome só foi conferido entre os controles e deixa criar', async () => {
    const user = userEvent.setup()
    mockListProcesses.mockRejectedValue(new Error('offline'))
    await toConfirm(user)
    expect(await screen.findByText(/o nome só foi conferido entre os controles/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Criar controle CON CN 901-26' })).toBeEnabled()
  })

  it('"← Pedidos" e "Voltar" retornam aos pedidos com a seleção', async () => {
    const user = userEvent.setup()
    await toConfirm(user)
    await user.click(screen.getByRole('button', { name: '← Pedidos' }))
    expect(await screen.findByRole('checkbox', { name: 'Incluir ALFA SEA 901-26' })).toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    await user.click(await screen.findByRole('button', { name: 'Voltar' }))
    expect(await screen.findByRole('checkbox', { name: 'Incluir BETA SEA 902-26' })).toBeChecked()
  })

  it('criar grava a Previsão válida pelo repositório (sem preço), fecha o modal e abre /controle/prev-<slug>', async () => {
    const user = userEvent.setup()
    const { onClose } = await renderModal()
    await attachSheet(user)
    await user.click(screen.getByRole('checkbox', { name: 'Incluir ALFA SEA 901-26' }))
    await user.click(screen.getByRole('checkbox', { name: 'Incluir BETA SEA 902-26' }))
    await user.click(screen.getByRole('checkbox', { name: 'Incluir BETA SAMPLE 903-26' }))
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    const number = await screen.findByLabelText('Número')
    await user.clear(number)
    await user.type(number, '901')
    await user.type(screen.getByLabelText('ETD previsto (opcional)'), '2026-12-20')
    await user.click(screen.getByRole('button', { name: 'Criar controle CON CN 901-26' }))

    await waitFor(() => expect(mockCreatePrevision).toHaveBeenCalledTimes(1))
    const [control, actor] = mockCreatePrevision.mock.calls[0]
    expect(actor).toEqual(ACTOR)
    expect(control).toMatchObject({
      processId: null,
      processRef: 'CON CN 901-26',
      sheetName: 'CON CN 901-26',
      status: 'previsao',
      kind: 'CONSOLIDADO',
      incoterm: 'FOB',
      pod: 'NAVEGANTES',
      source: 'portal',
    })
    expect(control.draft).toEqual({ etd: '2026-12-20', pod: 'NAVEGANTES' })
    expect(control.ptax).toMatchObject({ rate: 5.4, source: 'bcb' })
    expect(validateControlDraft(control).valid).toBe(true)
    expect(control.items).toHaveLength(4)
    expect(control.items.filter((item) => item.excludedFromCost)).toHaveLength(1)
    expect(control.items.every((item) => item.source === 'dbcorp')).toBe(true)
    expect(control.items.map((item) => item.po)).toEqual(['ALFA SEA 901-26', 'ALFA SEA 901-26', 'BETA SEA 902-26', 'BETA SAMPLE 903-26'])
    // guarda D-2: nenhum campo de preço/moeda no fluxo do modal
    for (const item of control.items) for (const key of Object.keys(item)) expect(key).not.toMatch(/price|preco|currency|moeda|fob/i)

    expect(onClose).toHaveBeenCalled()
    expect(await screen.findByTestId('controle')).toHaveTextContent('prev-con-cn-901-26')
  })

  it('sem ETD previsto a Previsão nasce sem draft.etd', async () => {
    const user = userEvent.setup()
    await toConfirm(user)
    await user.click(screen.getByRole('button', { name: 'Criar controle CON CN 901-26' }))
    await waitFor(() => expect(mockCreatePrevision).toHaveBeenCalled())
    expect(mockCreatePrevision.mock.calls[0][0].draft).toEqual({ pod: 'NAVEGANTES' })
  })

  it('PTAX indisponível: a Previsão é criada mesmo assim, sem o campo ptax', async () => {
    const user = userEvent.setup()
    mockResolvePtax.mockRejectedValue(new Error('offline'))
    await toConfirm(user)
    await user.click(screen.getByRole('button', { name: 'Criar controle CON CN 901-26' }))
    await waitFor(() => expect(mockCreatePrevision).toHaveBeenCalled())
    expect(mockCreatePrevision.mock.calls[0][0].ptax).toBeUndefined()
    expect(await screen.findByTestId('controle')).toBeInTheDocument()
  })

  it('control/already-exists mostra "Já existe um controle com esse nome" e mantém o modal aberto', async () => {
    const user = userEvent.setup()
    mockCreatePrevision.mockRejectedValue(Object.assign(new Error('x'), { code: 'control/already-exists' }))
    const { onClose } = await renderModal()
    await attachSheet(user)
    await user.click(screen.getByRole('checkbox', { name: 'Incluir ALFA SEA 901-26' }))
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    await user.click(await screen.findByRole('button', { name: 'Criar controle CON CN 901-26' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Já existe um controle com esse nome.')
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Criar controle CON CN 901-26' })).toBeEnabled()
  })

  it('falha ao gravar mostra a mensagem e deixa tentar de novo', async () => {
    const user = userEvent.setup()
    mockCreatePrevision.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'permission-denied' }))
    await toConfirm(user)
    await user.click(screen.getByRole('button', { name: 'Criar controle CON CN 901-26' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível criar o controle')
    await user.click(screen.getByRole('button', { name: 'Criar controle CON CN 901-26' }))
    expect(await screen.findByTestId('controle')).toBeInTheDocument()
    expect(mockCreatePrevision).toHaveBeenCalledTimes(2)
  })

  it('sem tarifas cadastradas ou falha ao lê-las: não grava e explica', async () => {
    const user = userEvent.setup()
    mockListTariffs.mockResolvedValueOnce([])
    await toConfirm(user)
    await user.click(screen.getByRole('button', { name: 'Criar controle CON CN 901-26' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Não há tarifas do Controle cadastradas')
    expect(mockCreatePrevision).not.toHaveBeenCalled()

    mockListTariffs.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'unavailable' }))
    await user.click(screen.getByRole('button', { name: 'Criar controle CON CN 901-26' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível carregar as tarifas do Controle'))
    expect(mockCreatePrevision).not.toHaveBeenCalled()
  })
})

// ---- Rodada de correções da F5 ----

describe('NewControlModal: só amostra não basta (B3)', () => {
  it('amostra escolhida sozinha mantém "Continuar" desabilitado, com dica; com 1 pedido real habilita', async () => {
    const user = userEvent.setup()
    await renderModal()
    await attachSheet(user)
    await user.click(screen.getByRole('checkbox', { name: 'Incluir BETA SAMPLE 903-26' }))
    expect(footer()).toHaveTextContent('0 pedidos · 0 kg · 1 fornecedor')
    const next = screen.getByRole('button', { name: 'Continuar' })
    expect(next).toBeDisabled()
    expect(next).toHaveAttribute('title', 'Escolha ao menos um pedido que não seja amostra')
    expect(screen.getByText(/Amostra não conta como pedido/)).toBeInTheDocument()
    await user.click(screen.getByRole('checkbox', { name: 'Incluir ALFA SEA 901-26' }))
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeEnabled()
    expect(screen.queryByText(/Amostra não conta como pedido/)).toBeNull()
  })

  it('o passo Nome não deixa criar sem pedido que não seja amostra (defesa)', async () => {
    const samples = listConsolidationOrders(makePrevisionRows(), { controls: [], todayKey: PREVISION_TODAY }).orders.filter((order) => order.isSample)
    expect(samples).toHaveLength(1)
    render(
      <MemoryRouter>
        <ConsolidationConfirmStep
          orders={samples}
          controls={[CONTROL_CON900]}
          processes={[]}
          processesStatus="ready"
          todayKey={PREVISION_TODAY}
          profile={ACTOR}
          draft={{ prefix: 'CON CN', typedNumber: null, etd: '' }}
          onDraftChange={vi.fn()}
          onBack={vi.fn()}
          onCreated={vi.fn()}
        />
      </MemoryRouter>
    )
    const create = screen.getByRole('button', { name: 'Criar controle CON CN 901-26' })
    expect(create).toBeDisabled()
    expect(create).toHaveAttribute('title', 'Escolha ao menos um pedido que não seja amostra para criar o controle.')
    expect(screen.getByRole('status')).toHaveTextContent('Escolha ao menos um pedido que não seja amostra')
  })
})

describe('NewControlModal: o passo Nome guarda o que foi digitado (B4)', () => {
  async function toNameStep(user) {
    await renderModal()
    await attachSheet(user)
    await user.click(screen.getByRole('checkbox', { name: 'Incluir ALFA SEA 901-26' }))
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    const prefix = await screen.findByLabelText('Prefixo')
    await waitFor(() => expect(prefix).toHaveFocus())
    return prefix
  }

  it('voltar aos pedidos e continuar mantém prefixo, número e ETD', async () => {
    const user = userEvent.setup()
    await toNameStep(user)
    await user.selectOptions(screen.getByLabelText('Prefixo'), 'CON DG')
    const number = screen.getByLabelText('Número')
    await user.clear(number)
    await user.type(number, '905')
    await user.type(screen.getByLabelText('ETD previsto (opcional)'), '2026-12-20')
    await user.click(screen.getByRole('button', { name: '← Pedidos' }))
    await user.click(await screen.findByRole('button', { name: 'Continuar' }))
    expect(await screen.findByLabelText('Prefixo')).toHaveValue('CON DG')
    expect(screen.getByLabelText('Número')).toHaveValue('905')
    expect(screen.getByLabelText('ETD previsto (opcional)')).toHaveValue('2026-12-20')
  })

  it('mudar a seleção de pedidos zera o que foi digitado', async () => {
    const user = userEvent.setup()
    await toNameStep(user)
    await user.selectOptions(screen.getByLabelText('Prefixo'), 'CON DG')
    await user.type(screen.getByLabelText('ETD previsto (opcional)'), '2026-12-20')
    await user.click(screen.getByRole('button', { name: '← Pedidos' }))
    await user.click(await screen.findByRole('checkbox', { name: 'Incluir BETA SEA 902-26' }))
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    expect(await screen.findByLabelText('Prefixo')).toHaveValue('CON CN')
    expect(screen.getByLabelText('Número')).toHaveValue('901')
    expect(screen.getByLabelText('ETD previsto (opcional)')).toHaveValue('')
  })

  it('trocar a planilha zera o que foi digitado', async () => {
    const user = userEvent.setup()
    await toNameStep(user)
    await user.selectOptions(screen.getByLabelText('Prefixo'), 'CON TW')
    await user.click(screen.getByRole('button', { name: '← Pedidos' }))
    await user.upload(await screen.findByLabelText('Trocar planilha'), file())
    await user.click(await screen.findByRole('checkbox', { name: 'Incluir ALFA SEA 901-26' }))
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    expect(await screen.findByLabelText('Prefixo')).toHaveValue('CON CN')
  })
})

describe('NewControlModal: gravação em andamento (R2, R7)', () => {
  async function pickAlfaAndContinue(user) {
    await attachSheet(user)
    await user.click(screen.getByRole('checkbox', { name: 'Incluir ALFA SEA 901-26' }))
    await user.click(screen.getByRole('button', { name: 'Continuar' }))
    return screen.findByRole('button', { name: 'Criar controle CON CN 901-26' })
  }

  it('duplo clique em "Criar" grava uma vez só; o botão fica desabilitado como "Criando…"', async () => {
    const user = userEvent.setup()
    let finish
    mockCreatePrevision.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    await renderModal()
    const create = await pickAlfaAndContinue(user)
    await user.dblClick(create)
    await waitFor(() => expect(mockCreatePrevision).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('button', { name: 'Criando…' })).toBeDisabled()
    expect(mockCreatePrevision).toHaveBeenCalledTimes(1)
    finish({ id: 'prev-con-cn-901-26', revision: 1 })
    expect(await screen.findByTestId('controle')).toHaveTextContent('prev-con-cn-901-26')
    expect(mockCreatePrevision).toHaveBeenCalledTimes(1)
  })

  it('"Criar" fica desabilitado enquanto os processos de Chegadas ainda carregam', async () => {
    const user = userEvent.setup()
    mockListProcesses.mockReturnValue(new Promise(() => {}))
    await renderModal()
    const create = await pickAlfaAndContinue(user)
    expect(create).toBeDisabled()
    await user.click(create)
    expect(mockCreatePrevision).not.toHaveBeenCalled()
  })

  it('modal fechado durante a gravação: o controle é criado, mas não navega', async () => {
    const user = userEvent.setup()
    let finish
    mockCreatePrevision.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    function Harness() {
      const [open, setOpen] = useState(true)
      return open ? <NewControlModal onClose={() => setOpen(false)} controls={[CONTROL_P4, CONTROL_CON900]} todayKey={PREVISION_TODAY} profile={ACTOR} /> : <div>Lista fechada</div>
    }
    render(
      <MemoryRouter initialEntries={['/controle']}>
        <Routes>
          <Route path="/controle" element={<Harness />} />
          <Route path="/controle/:controlId" element={<ControlProbe />} />
        </Routes>
      </MemoryRouter>
    )
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fechar' })).toHaveFocus())
    const create = await pickAlfaAndContinue(user)
    await user.click(create)
    await waitFor(() => expect(mockCreatePrevision).toHaveBeenCalledTimes(1))
    await user.click(screen.getByRole('button', { name: 'Fechar' }))
    expect(await screen.findByText('Lista fechada')).toBeInTheDocument()
    finish({ id: 'prev-con-cn-901-26', revision: 1 })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByTestId('controle')).toBeNull()
    expect(screen.getByText('Lista fechada')).toBeInTheDocument()
  })
})

describe('NewControlModal: busca de processo com maiúscula e acento (R4)', () => {
  it('"ÁGUA" e "TESTE" acham o processo sem acento e sem caixa', async () => {
    const user = userEvent.setup()
    await renderModal()
    await user.click(await screen.findByRole('button', { name: /^LCL/ }))
    await screen.findByRole('button', { name: 'Criar controle de TESTE NVT ÁGUA 002-26' })
    const search = screen.getByLabelText('Buscar processo')
    await user.type(search, 'ÁGUA')
    expect(screen.getByRole('button', { name: 'Criar controle de TESTE NVT ÁGUA 002-26' })).toBeInTheDocument()
    await user.clear(search)
    await user.type(search, 'TESTE')
    expect(screen.getByRole('button', { name: 'Criar controle de TESTE NVT ÁGUA 002-26' })).toBeInTheDocument()
    await user.clear(search)
    await user.type(search, 'nvt agua')
    expect(screen.getByRole('button', { name: 'Criar controle de TESTE NVT ÁGUA 002-26' })).toBeInTheDocument()
    expect(screen.queryByText('Nenhum processo com essa busca.')).toBeNull()
  })
})

describe('readConsolidationSheet (R3)', () => {
  it('lê, normaliza e guarda na sessão; o cache limpa com clearConsolidationSheetCache', async () => {
    expect(getCachedConsolidationSheet()).toBeNull()
    const sheet = await readConsolidationSheet(file())
    expect(sheet).toMatchObject({ fileName: 'FUP_TESTE.xlsx', rowCount: 9 })
    expect(sheet.rows).toHaveLength(9)
    expect(getCachedConsolidationSheet()).toBe(sheet)
    // nenhuma coluna financeira nas linhas guardadas
    for (const row of sheet.rows) for (const key of Object.keys(row)) expect(key).not.toMatch(/price|preco|currency|moeda|fob|ptax/i)
    clearConsolidationSheetCache()
    expect(getCachedConsolidationSheet()).toBeNull()
  })

  const unreadableDates = () =>
    Array.from({ length: 6 }, (_, index) => makeLooseRow({ itemId: `B-${index}`, pedido: 9300 + index, poRef: `ALFA SEA 93${index}-26`, etd: 'xx', eta: 'yy', diDate: 'zz' }))

  it('coluna de data irreconhecível (mais de 50%) vira erro e não troca a planilha anterior', async () => {
    const good = await readConsolidationSheet(file())
    mockRead.mockResolvedValueOnce(sheetResult(unreadableDates(), 'RUIM.xlsx'))
    await expect(readConsolidationSheet(file())).rejects.toThrow(/irreconhecível/)
    expect(getCachedConsolidationSheet()).toBe(good)
  })

  it('no modal: a faixa mostra a mensagem do bloqueio e o anexo continua disponível', async () => {
    const user = userEvent.setup()
    mockRead.mockResolvedValueOnce(sheetResult(unreadableDates(), 'RUIM.xlsx'))
    await renderModal()
    await user.upload(await openConsolidada(user), file())
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Não foi possível ler a planilha.')
    expect(alert).toHaveTextContent('irreconhecível')
    expect(screen.getByLabelText('Escolher planilha')).toBeInTheDocument()
  })
})

describe('CSS do modal Novo controle (B1, B2)', () => {
  const css = readFileSync(join(process.cwd(), 'src/features/controle/controle-previsao.css'), 'utf8').replace(/\r\n/g, '\n')
  const block = (selector) => {
    const start = css.indexOf(`${selector} {`)
    expect(start, selector).toBeGreaterThan(-1)
    return css.slice(start, css.indexOf('}', start) + 1)
  }

  it('a raiz e o passo têm min-width:0 (o grid do .modal__body não estica com a tabela) e as tabelas rolam no próprio wrapper', () => {
    expect(block('.ctl-nc-root,\n.ctl-nc-step')).toContain('min-width: 0')
    expect(block('.ctl-tw.ctl-nc-tw')).toContain('overflow: auto')
    expect(block('.ctl-nc-field')).toContain('min-width: 0')
  })

  it('o rodapé fixo usa o padding do .modal (24px; no celular o do bottom sheet, com safe-area) nos 3 pontos', () => {
    const foot = block('.ctl-nc-foot')
    expect(foot).toContain('bottom: calc(-1 * var(--ctl-nc-pad-b, 24px))')
    expect(foot).toContain('margin: 14px 0 calc(-1 * var(--ctl-nc-pad-b, 24px))')
    expect(foot).toContain('padding: 14px 0 var(--ctl-nc-pad-b, 24px)')
    expect(css).toContain('--ctl-nc-pad-b: 24px;')
    expect(css).toMatch(/@media \(max-width: 720px\) \{\n {2}\.modal\.ctl-nc,\n {2}\.modal\.ctl-nc-wide \{\n {4}--ctl-nc-pad-b: max\(20px, env\(safe-area-inset-bottom\)\);/)
  })

  it('rótulos e busca neutralizam o label global (maiúsculo, 12px, cinza) só dentro do modal', () => {
    const scoped = block('.ctl-nc-root .ctl-search,\n.ctl-nc-root .ctl-nc-smp')
    expect(scoped).toContain('text-transform: none')
    expect(scoped).toContain('margin-bottom: 0')
    const search = block('.ctl-nc-root .ctl-search')
    expect(search).toContain('font-size: 15px')
    expect(search).toContain('font-weight: 400')
    expect(search).toContain('color: var(--ink)')
    const smpStart = css.indexOf('.ctl-nc-smp {\n  display')
    const smp = css.slice(smpStart, css.indexOf('}', smpStart) + 1)
    expect(smp).toContain('font-size: 13.5px')
    expect(smp).toContain('color: var(--ink)')
    const field = block('.ctl-nc-field')
    expect(field).toContain('text-transform: none')
    expect(field).toContain('margin: 0')
    // nada global: nenhuma regra de `label` solta
    expect(css).not.toMatch(/^label\b/m)
  })

  it('a raiz do modal existe no DOM com a classe ctl-nc-root dentro do corpo do modal', async () => {
    await renderModal()
    const root = document.querySelector('.ctl-nc-root')
    expect(root).not.toBeNull()
    expect(root.parentElement).toHaveClass('modal__body')
    expect(document.querySelector('.modal.ctl-nc')).not.toBeNull()
  })
})
