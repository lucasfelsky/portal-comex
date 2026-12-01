// Aba Histórico (C9): chips com contagem, tabela Quando/Quem/O que mudou/Tipo/Revisão, antes → depois, selo "Automático" (com o nome de
// quem estava na tela), "Mostrar mais 20", estados carregando/erro/vazio e controle histórico. Repositório mockado; dados sintéticos.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const mockListHistory = vi.fn()

vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/controlsRepository', () => ({ listControlHistory: (...args) => mockListHistory(...args) }))

import ControlHistoryTab from '../../src/features/controle/ControlHistoryTab'
import { makeControl } from './controlSynthetic'

const entry = (revision, kind, summary, extra = {}) => ({
  id: `proc-a__r${revision}`,
  revision,
  kind,
  auto: false,
  summary,
  changes: [],
  truncated: false,
  actorName: 'Admin Teste',
  at: new Date(2026, 10, 25, 9, revision % 60),
  ...extra,
})
const price = { field: 'items.a.priceUsd', label: 'SQ-A · preço', before: 'US$ 3,05', after: 'US$ 3,12' }

const DATASET = () => [
  entry(14, 'valores', 'Item SQ-A: preço alterado', { changes: [price] }),
  entry(13, 'cambio', 'PTAX da previsão atualizada', { auto: true, changes: [{ field: 'ptax.rate', label: 'PTAX', before: '5,0000', after: '5,1234' }] }),
  entry(12, 'prazos', 'BL (draft) registrado em 24/11 (Draft do BL conferido)', { auto: true, actorName: 'Admin Teste' }),
  entry(11, 'packing', 'Packing list: 21 linhas, 21.000 kg (antes: 0 linhas)'),
  entry(10, 'draft', 'Draft alterado: 1 campo', { changes: [{ field: 'draft.blGrossKg', label: 'Draft do BL: peso bruto', before: '–', after: '2.100 kg' }] }),
  entry(9, 'vinculo', 'Itens: 2 novos', { auto: true, actorName: undefined }),
  entry(1, 'criacao', 'Controle criado a partir do processo em Chegadas'),
]

function renderTab(control = makeControl('proc-a'), list = DATASET()) {
  mockListHistory.mockResolvedValue(list)
  return render(<ControlHistoryTab control={control} />)
}
const chip = (label) => screen.getByRole('button', { name: new RegExp(`^${label}`) })
const rows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1)

beforeEach(() => {
  vi.clearAllMocks()
})

describe('lista e filtros', () => {
  it('lê o histórico do controle uma vez e mostra a tabela Quando | Quem | O que mudou | Tipo | Revisão', async () => {
    renderTab()
    await screen.findByText('Item SQ-A: preço alterado')
    expect(mockListHistory).toHaveBeenCalledTimes(1)
    expect(mockListHistory).toHaveBeenCalledWith('proc-a')
    expect(within(screen.getByRole('table')).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Quando', 'Quem', 'O que mudou', 'Tipo', 'Revisão'])
    expect(rows()).toHaveLength(7)
    const first = rows()[0]
    expect(first).toHaveTextContent('25/11/2026 09:14')
    expect(first).toHaveTextContent('Admin Teste')
    expect(first).toHaveTextContent('Valores')
    expect(first).toHaveTextContent('r14')
  })

  it('chips com contagem; criação aparece só em "Tudo"', async () => {
    renderTab()
    await screen.findByText('Item SQ-A: preço alterado')
    expect(chip('Tudo')).toHaveTextContent('7')
    expect(chip('Valores')).toHaveTextContent('1')
    expect(chip('Câmbio')).toHaveTextContent('1')
    expect(chip('Packing')).toHaveTextContent('1')
    expect(chip('Draft')).toHaveTextContent('1')
    expect(chip('Prazos')).toHaveTextContent('1')
    expect(chip('Vínculo')).toHaveTextContent('1')
    expect(screen.queryByRole('button', { name: /^Criação/ })).toBeNull()
    expect(chip('Tudo')).toHaveAttribute('aria-pressed', 'true')
  })

  it('filtrar por tipo mostra só aquele tipo; tipo sem registro mostra a mensagem do filtro', async () => {
    const user = userEvent.setup()
    renderTab(makeControl('proc-a'), DATASET().filter((item) => item.kind !== 'cambio'))
    await screen.findByText('Item SQ-A: preço alterado')
    await user.click(chip('Prazos'))
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toHaveTextContent('BL (draft) registrado em 24/11')
    await user.click(chip('Câmbio'))
    expect(screen.getByText('Nenhuma alteração desse tipo.')).toBeInTheDocument()
    await user.click(chip('Tudo'))
    expect(rows()).toHaveLength(6)
  })
})

describe('o que mudou', () => {
  it('antes → depois com o valor antigo riscado e o novo em destaque', async () => {
    renderTab()
    await screen.findByText('Item SQ-A: preço alterado')
    const cell = rows()[0].querySelector('.ctl-hd-what')
    expect(within(cell).getByText('SQ-A · preço')).toBeInTheDocument()
    expect(within(cell).getByText('US$ 3,05')).toHaveClass('ctl-hd-old')
    expect(within(cell).getByText('US$ 3,12')).toHaveClass('ctl-hd-new')
    expect(within(cell).getByLabelText('para')).toBeInTheDocument()
  })

  it('linha única: o rótulo da mudança só aparece quando o resumo ainda não o diz', async () => {
    renderTab(makeControl('proc-a'), [
      entry(8, 'cambio', 'PTAX da previsão atualizada', { changes: [{ field: 'ptax.rate', label: 'PTAX', before: '5,0000', after: '5,1234' }] }),
      entry(7, 'valores', 'Dados gerais: Incoterm', { changes: [{ field: 'header.incoterm', label: 'Incoterm', before: 'FOB', after: 'CFR' }, { field: 'header.pod', label: 'Porto', before: 'A', after: 'B' }] }),
    ])
    await screen.findByText('PTAX da previsão atualizada')
    const [ptax, general] = rows()
    expect(within(ptax).queryByText('PTAX', { selector: '.ctl-hd-label' })).toBeNull()
    expect(within(ptax).getByText('5,1234')).toBeInTheDocument()
    expect(within(general).getByText('Incoterm', { selector: '.ctl-hd-label' })).toBeInTheDocument() // 2 linhas: os rótulos ficam
  })

  it('selo "Automático" (com "por <nome>") só nos registros automáticos', async () => {
    renderTab()
    await screen.findByText('Item SQ-A: preço alterado')
    const auto = rows()[1]
    expect(within(auto).getByText('Automático')).toBeInTheDocument()
    expect(auto).toHaveTextContent('por Admin Teste')
    expect(within(rows()[0]).queryByText('Automático')).toBeNull()
    // Automático sem nome de autor: só o selo.
    expect(rows()[5]).toHaveTextContent('Automático')
    expect(rows()[5]).not.toHaveTextContent('por ')
  })

  it('mais de 3 linhas de detalhe ficam recolhidas ("Ver N linhas de detalhe"); até 3 aparecem direto', async () => {
    const user = userEvent.setup()
    const many = Array.from({ length: 5 }, (_, index) => ({ field: `f${index}`, label: `Campo ${index}`, before: 'a', after: 'b' }))
    renderTab(makeControl('proc-a'), [entry(5, 'valores', 'Itens: 5 alterados', { changes: many }), entry(4, 'valores', 'Item X: preço alterado', { changes: [price] })])
    await screen.findByText('Itens: 5 alterados')
    const details = screen.getByText('Ver 5 linhas de detalhe').closest('details')
    expect(details.open).toBe(false)
    await user.click(screen.getByText('Ver 5 linhas de detalhe'))
    expect(details.open).toBe(true)
    expect(within(details).getByText('Campo 4')).toBeInTheDocument()
    expect(screen.getByText('SQ-A · preço')).toBeInTheDocument() // o de 1 linha já está à vista
  })

  it('"+N alterações" (lista truncada) aparece sem seta', async () => {
    renderTab(makeControl('proc-a'), [entry(3, 'valores', 'Itens: 15 alterados', { truncated: true, changes: [price, { field: '+mais', label: '+5 alterações', before: '', after: '' }] })])
    await screen.findByText('Itens: 15 alterados')
    expect(screen.getByText('+5 alterações')).toHaveClass('ctl-hd-more')
    expect(screen.getAllByLabelText('para')).toHaveLength(1)
  })
})

describe('paginação', () => {
  it('20 por vez: "Mostrar mais 20 de 25" e depois "Mostrar mais 5 de 5"', async () => {
    const user = userEvent.setup()
    const list = Array.from({ length: 45 }, (_, index) => entry(45 - index, 'valores', `Alteração ${45 - index}`))
    renderTab(makeControl('proc-a'), list)
    await screen.findByText('Alteração 45')
    expect(rows()).toHaveLength(20)
    await user.click(screen.getByRole('button', { name: 'Mostrar mais 20 de 25' }))
    expect(rows()).toHaveLength(40)
    await user.click(screen.getByRole('button', { name: 'Mostrar mais 5 de 5' }))
    expect(rows()).toHaveLength(45)
    expect(screen.queryByRole('button', { name: /Mostrar mais/ })).toBeNull()
  })

  it('trocar o filtro volta para a 1ª página', async () => {
    const user = userEvent.setup()
    const list = Array.from({ length: 45 }, (_, index) => entry(45 - index, index % 2 === 0 ? 'valores' : 'draft', `Alteração ${45 - index}`))
    renderTab(makeControl('proc-a'), list)
    await screen.findByText('Alteração 45')
    await user.click(screen.getByRole('button', { name: /^Mostrar mais/ }))
    await user.click(chip('Draft'))
    expect(rows()).toHaveLength(20)
    expect(screen.getByRole('button', { name: 'Mostrar mais 2 de 2' })).toBeInTheDocument()
  })
})

describe('estados', () => {
  it('carregando: indicador e nenhuma tabela', () => {
    mockListHistory.mockImplementation(() => new Promise(() => {}))
    render(<ControlHistoryTab control={makeControl('proc-a')} />)
    expect(screen.getByRole('status', { name: 'Carregando histórico' })).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('erro: mensagem e "Tentar de novo" lê de novo', async () => {
    const user = userEvent.setup()
    mockListHistory.mockRejectedValueOnce(new Error('sem rede')).mockResolvedValue(DATASET())
    render(<ControlHistoryTab control={makeControl('proc-a')} />)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Não foi possível ler o histórico')
    await user.click(within(alert).getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByText('Item SQ-A: preço alterado')).toBeInTheDocument()
    expect(mockListHistory).toHaveBeenCalledTimes(2)
  })

  it('vazio (controle vinculado sem registros): explica que os importados começam sem histórico', async () => {
    renderTab(makeControl('proc-a'), [])
    expect(await screen.findByText('O histórico começa a ser registrado a partir da ativação desta aba. Controles importados da planilha não têm alterações anteriores.')).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('controle histórico (hist-*): texto próprio e nenhuma leitura', () => {
    mockListHistory.mockResolvedValue([])
    render(<ControlHistoryTab control={makeControl('hist-x', { processId: null, status: 'historico' })} />)
    expect(screen.getByText('Controle histórico (somente leitura): sem alterações registradas.')).toBeInTheDocument()
    expect(mockListHistory).not.toHaveBeenCalled()
  })

  it('Previsão (sem processo, status previsao): lê os registros e não mostra o texto de histórico', async () => {
    mockListHistory.mockResolvedValue([entry(1, 'criacao', 'Previsão criada a partir dos pedidos do DBCorp', { id: 'prev-con-cn-901-26__r1' })])
    render(<ControlHistoryTab control={makeControl('prev-con-cn-901-26', { processId: null, status: 'previsao', kind: 'CONSOLIDADO' })} />)
    expect(await screen.findByText('Previsão criada a partir dos pedidos do DBCorp')).toBeInTheDocument()
    expect(mockListHistory).toHaveBeenCalledWith('prev-con-cn-901-26')
    expect(screen.queryByText(/Controle histórico \(somente leitura\)/)).toBeNull()
  })

  it('a revisão do controle mudou (nova gravação): recarrega o histórico', async () => {
    mockListHistory.mockResolvedValue(DATASET())
    const { rerender } = render(<ControlHistoryTab control={makeControl('proc-a', { revision: 3 })} />)
    await screen.findByText('Item SQ-A: preço alterado')
    rerender(<ControlHistoryTab control={makeControl('proc-a', { revision: 4 })} />)
    await waitFor(() => expect(mockListHistory).toHaveBeenCalledTimes(2))
  })
})

describe('CSS (controle-historico.css)', () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../src/features/controle/controle-historico.css'), 'utf8')
    .split(String.fromCharCode(13, 10))
    .join(String.fromCharCode(10))

  it('só tokens (claro e escuro): nenhuma cor literal; valor antigo riscado e novo em destaque', () => {
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/)
    expect(css).toMatch(/\.ctl-hd-old\s*\{[^}]*text-decoration: line-through/)
    expect(css).toMatch(/\.ctl-hd-new\s*\{[^}]*font-weight: 700[^}]*var\(--primary-700\)/)
  })

  it('celular (<= 560 px): cada registro vira um cartão, sem rolagem horizontal, e o texto quebra linha', () => {
    expect(css).toMatch(/@media \(max-width: 560px\)/)
    expect(css).toMatch(/tbody tr\s*\{\s*display: grid/)
    expect(css).toMatch(/\.ctl-hd \.ctl-tw thead\s*\{\s*display: none/)
    expect(css).toMatch(/td\.ctl-hd-what\s*\{\s*white-space: normal/)
  })
})
