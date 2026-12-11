// Aviso "Atualizações" no detalhe do processo (fatia 6): botão, pop-up, "Em dia" e "Marcar como visto".
// O serviço roda de verdade; só o Firebase é mock (sem ele um teste que escapasse falaria com o projeto real).
// Só dados sintéticos (repo público).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const { mockDoc, mockGetDoc, mockUpdateDoc, state } = vi.hoisted(() => ({
  mockDoc: vi.fn((...args) => ({ kind: 'doc', args })),
  mockGetDoc: vi.fn(),
  mockUpdateDoc: vi.fn(),
  state: { configured: true },
}))

vi.mock('../../src/lib/firebase', () => ({
  get isFirebaseConfigured() {
    return state.configured
  },
  firestore: {},
}))

vi.mock('firebase/firestore/lite', () => ({
  collection: vi.fn(),
  doc: (...args) => mockDoc(...args),
  getDoc: (...args) => mockGetDoc(...args),
  getDocs: vi.fn(),
  query: vi.fn(),
  serverTimestamp: () => ({ __serverTimestamp: true }),
  updateDoc: (...args) => mockUpdateDoc(...args),
  where: vi.fn(),
}))

import IntegrationUpdatesButton, { formatIntegrationValue } from '../../src/features/integrationUpdates/IntegrationUpdatesButton'
import { DetailHeaderCard } from '../../src/features/processes/ProcessDetailDesktop'

const LAST_AT = '2026-12-09 14:18'
const NEWER_AT = '2026-12-09 15:02'
const ACTOR = { uid: 'u-admin', name: 'Admin Exemplo' }
const PROCESS = { id: 'p-1', name: 'Processo exemplo', category: 'FCL', processStatus: 'Embarcou', forwarderName: '' }

function row(overrides = {}) {
  return {
    field: 'eta',
    label: 'ETA',
    before: '2027-01-09',
    after: '2027-01-07',
    deltaDays: -2,
    cardKey: 'eta',
    status: 'aplicado',
    note: '',
    ...overrides,
  }
}

function group(overrides = {}) {
  return { source: 'dbcorp-hub', at: LAST_AT, mode: 'aplicar', rows: [row()], ...overrides }
}

function snapshot(data) {
  return { id: 'p-1', exists: () => data !== undefined, data: () => data }
}

function docData(overrides = {}) {
  return { processId: 'p-1', pending: true, lastAt: LAST_AT, groups: [group()], ...overrides }
}

function renderButton(props = {}) {
  const onSeen = vi.fn()
  const onHighlightChange = vi.fn()
  const utils = render(
    <IntegrationUpdatesButton
      processId="p-1"
      process={PROCESS}
      actor={ACTOR}
      onSeen={onSeen}
      onHighlightChange={onHighlightChange}
      {...props}
    />
  )
  return { ...utils, onSeen, onHighlightChange }
}

const triggerButton = () => screen.getByRole('button', { name: /Atualizações/ })

beforeEach(() => {
  state.configured = true
  mockDoc.mockClear()
  mockGetDoc.mockReset()
  mockUpdateDoc.mockReset()
  mockUpdateDoc.mockResolvedValue(undefined)
  window.matchMedia = vi.fn().mockImplementation((query) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }))
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('formatIntegrationValue', () => {
  it('data ISO vira dd/mm/aaaa, com hora quando houver; vazio vira travessão; texto livre passa', () => {
    expect(formatIntegrationValue('2027-01-09')).toBe('09/01/2027')
    expect(formatIntegrationValue('2026-12-09 14:18')).toBe('09/12/2026 14:18')
    expect(formatIntegrationValue('2026-12-09T08:30')).toBe('09/12/2026 08:30')
    // Carimbo gravado com segundos ('YYYY-MM-DD HH:mm:ss'): exibe dd/mm/aaaa HH:mm, sem os segundos; os dois formatos convivem.
    expect(formatIntegrationValue('2026-12-09 14:18:42')).toBe('09/12/2026 14:18')
    expect(formatIntegrationValue('2026-12-09 14:18:00')).toBe(formatIntegrationValue('2026-12-09 14:18'))
    expect(formatIntegrationValue('')).toBe('—')
    expect(formatIntegrationValue(undefined)).toBe('—')
    expect(formatIntegrationValue('Navio Exemplo II')).toBe('Navio Exemplo II')
  })
})

describe('IntegrationUpdatesButton: sem aviso', () => {
  it('"Em dia" desabilitado, com o title das fontes do processo (ADMB Hub; sem FUP manual)', async () => {
    mockGetDoc.mockResolvedValue(snapshot(undefined))
    renderButton()
    const button = await screen.findByRole('button', { name: 'Em dia' })
    expect(button).toBeDisabled()
    expect(button.getAttribute('title')).toBe('Fontes deste processo: ADMB Hub. Nenhuma atualização automática nova.')
    expect(button.getAttribute('title')).not.toMatch(/FUP/i)
    expect(mockDoc).toHaveBeenCalledWith({}, 'integrationUpdates', 'p-1')
    expect(mockGetDoc).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
  })

  it('já visto (pending false) também é "Em dia"', async () => {
    mockGetDoc.mockResolvedValue(snapshot(docData({ pending: false })))
    renderButton()
    expect(await screen.findByRole('button', { name: 'Em dia' })).toBeDisabled()
  })

  it('só linhas de sombra: "Em dia", e nada de sombra aparece no DOM', async () => {
    mockGetDoc.mockResolvedValue(
      snapshot(
        docData({
          groups: [
            group({ mode: 'sombra', rows: [row({ status: 'sombra', after: '2030-05-05' })] }),
            group({ mode: 'aplicar', rows: [row({ status: 'sombra', after: '2031-06-06' })] }),
          ],
        })
      )
    )
    const { container } = renderButton()
    expect(await screen.findByRole('button', { name: 'Em dia' })).toBeDisabled()
    expect(container.textContent).not.toMatch(/05\/05\/2030|06\/06\/2031/)
  })

  it('Firebase não configurado: "Em dia", sem consulta', async () => {
    state.configured = false
    renderButton()
    expect(await screen.findByRole('button', { name: 'Em dia' })).toBeDisabled()
    expect(mockGetDoc).not.toHaveBeenCalled()
  })

  it('falha de leitura (ex.: regras ainda não publicadas): não mostra nada (nunca "Em dia" falso) e não derruba', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockGetDoc.mockRejectedValue(Object.assign(new Error('negado'), { code: 'permission-denied' }))
    const { container } = renderButton()
    await waitFor(() => expect(warn).toHaveBeenCalled())
    expect(container.querySelector('.upd-wrap')).toBeNull()
  })

  it('sem processId: nada é consultado', () => {
    const { container } = renderButton({ processId: '' })
    expect(mockGetDoc).not.toHaveBeenCalled()
    expect(container.querySelector('.upd-wrap')).toBeNull()
  })
})

describe('IntegrationUpdatesButton: com aviso', () => {
  beforeEach(() => {
    mockGetDoc.mockResolvedValue(
      snapshot(
        docData({
          groups: [
            group({
              rows: [
                row(),
                row({ field: 'vesselName', label: 'Navio', before: 'Navio Exemplo', after: 'Navio Exemplo II', deltaDays: null, cardKey: 'vessel' }),
              ],
            }),
          ],
        })
      )
    )
  })

  it('botão com contador e popup fechado (aria-expanded false, aria-haspopup dialog)', async () => {
    renderButton()
    const button = await screen.findByRole('button', { name: /Atualizações/ })
    expect(button).toHaveTextContent('2')
    expect(button).toHaveAttribute('aria-haspopup', 'dialog')
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(button).toHaveAttribute('aria-controls', screen.getByRole('dialog', { hidden: true }).id)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('foco de teclado abre (com atraso); Esc fecha', async () => {
    const user = userEvent.setup()
    renderButton()
    const button = await screen.findByRole('button', { name: /Atualizações/ })
    await user.tab()
    expect(button).toHaveFocus()
    await waitFor(() => expect(button).toHaveAttribute('aria-expanded', 'true'))
    expect(screen.getByRole('dialog', { name: 'Atualizações das integrações' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(button).toHaveFocus()
  })

  it('Esc com o foco dentro do pop-up fecha e devolve o foco ao botão sem reabrir', async () => {
    const user = userEvent.setup()
    renderButton()
    const button = await screen.findByRole('button', { name: /Atualizações/ })
    await user.tab()
    await waitFor(() => expect(button).toHaveAttribute('aria-expanded', 'true'))
    await user.tab()
    expect(screen.getByRole('button', { name: /Marcar como visto/ })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(button).toHaveFocus()
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(button).toHaveAttribute('aria-expanded', 'false')
  })

  it('hover abre (com atraso) e sair fecha (com atraso maior)', async () => {
    const user = userEvent.setup()
    renderButton()
    const button = await screen.findByRole('button', { name: /Atualizações/ })
    await user.hover(button)
    expect(button).toHaveAttribute('aria-expanded', 'false')
    await waitFor(() => expect(button).toHaveAttribute('aria-expanded', 'true'))
    await user.unhover(button)
    await waitFor(() => expect(button).toHaveAttribute('aria-expanded', 'false'))
  })

  it('clique/toque abre fixado; o segundo fecha; toque fora fecha', async () => {
    const user = userEvent.setup()
    renderButton()
    const button = await screen.findByRole('button', { name: /Atualizações/ })
    await user.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    await user.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'false')
    await user.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    await user.click(document.body)
    expect(button).toHaveAttribute('aria-expanded', 'false')
  })

  it('conteúdo: título, antes riscado -> agora, delta em dias, fonte, "Última leitura" e "aplicadas"', async () => {
    const user = userEvent.setup()
    const { container } = renderButton()
    await user.click(await screen.findByRole('button', { name: /Atualizações/ }))
    const dialog = screen.getByRole('dialog', { name: 'Atualizações das integrações' })
    expect(within(dialog).getByRole('heading', { name: '2 atualizações automáticas' })).toBeInTheDocument()
    expect(dialog).toHaveTextContent('Já aplicadas ao processo pelas integrações. Antes → agora.')
    expect(dialog).toHaveTextContent('ADMB Hub (DBCorp)')
    expect(dialog).toHaveTextContent('09/12/2026 14:18')
    expect(container.querySelector('.upd-old')).toHaveTextContent('09/01/2027')
    expect(container.querySelector('.upd-new')).toHaveTextContent('07/01/2027')
    const delta = container.querySelector('.upd-delta')
    expect(delta).toHaveTextContent('−2 dias')
    expect(delta).toHaveClass('upd-delta--good')
    expect(dialog).toHaveTextContent('Navio Exemplo')
    expect(dialog).toHaveTextContent('Navio Exemplo II')
    expect(dialog).toHaveTextContent('Última leitura: 09/12/2026 14:18')
    // fontes: pílulas no topo, ao lado do cabeçalho (o registro: ADMB Hub permanente), nunca a FUP manual; sem faixa no rodapé
    const pills = container.querySelector('.upd-pop__head .upd-srcpills')
    expect(pills).toHaveAttribute('aria-label', 'Fontes deste processo')
    expect(pills).toHaveTextContent('ADMB Hub')
    expect(pills).not.toHaveTextContent(/FUP/i)
    expect(pills.querySelector('li')).toHaveAttribute('title', 'ADMB Hub (DBCorp)')
    expect(container.querySelector('.upd-pop__srcs')).not.toBeInTheDocument()
    // stagger: cabeçalho 0, grupo 1, rodapé 2
    expect(container.querySelector('.upd-pop__head').style.getPropertyValue('--i')).toBe('0')
    expect(container.querySelector('.upd-grp').style.getPropertyValue('--i')).toBe('1')
    expect(container.querySelector('.upd-pop__foot').style.getPropertyValue('--i')).toBe('2')
  })

  it('cartões do resumo: avisa o destaque (cardKeys das linhas) só com o pop-up aberto e limpa ao fechar/desmontar', async () => {
    const user = userEvent.setup()
    const { onHighlightChange, unmount } = renderButton()
    await user.click(await screen.findByRole('button', { name: /Atualizações/ }))
    expect(onHighlightChange).toHaveBeenLastCalledWith(['eta', 'vessel'])
    await user.keyboard('{Escape}')
    expect(onHighlightChange).toHaveBeenLastCalledWith([])
    await user.click(screen.getByRole('button', { name: /Atualizações/ }))
    expect(onHighlightChange).toHaveBeenLastCalledWith(['eta', 'vessel'])
    unmount()
    expect(onHighlightChange).toHaveBeenLastCalledWith([])
  })

  it('movimento reduzido: classe upd-wrap--still (o CSS do bloco não tem media query)', async () => {
    window.matchMedia = vi.fn().mockImplementation((query) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }))
    const { container } = renderButton()
    await screen.findByRole('button', { name: /Atualizações/ })
    expect(container.querySelector('.upd-wrap')).toHaveClass('upd-wrap--still')
  })
})

// Proposta da Next Shipping (`normalizeNextShippingProposal`): a Next não aplica nada, então a proposta pendente aparece no
// mesmo botão como grupo "Next Shipping · proposta". Sem proposta o botão é o de sempre (testes acima).
const NEXT_PROPOSAL = {
  signature: 'sig-1',
  changes: [
    { field: 'eta', label: 'ETA', from: '28/12/2026', to: '02/01/2027' },
    { field: 'vesselImo', label: 'IMO do navio', from: '—', to: '9717204' },
  ],
}

describe('IntegrationUpdatesButton: proposta da Next Shipping', () => {
  it('sem aviso do Hub mas com proposta: o botão NÃO é "Em dia"; contador = campos propostos; título e subtítulo da Next', async () => {
    mockGetDoc.mockResolvedValue(snapshot(undefined))
    const user = userEvent.setup()
    renderButton({ nextProposal: NEXT_PROPOSAL, onReviewNextProposal: vi.fn() })
    const button = await screen.findByRole('button', { name: /Atualizações/ })
    expect(button).toBeEnabled()
    expect(button).toHaveTextContent('2')
    expect(screen.queryByRole('button', { name: 'Em dia' })).not.toBeInTheDocument()

    await user.click(button)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: '2 alterações propostas pela Next Shipping' })).toBeInTheDocument()
    expect(within(dialog).getByText('Nada foi aplicado ao processo. Revise e aplique ou ignore.')).toBeInTheDocument()
    expect(within(dialog).getByText('Next Shipping')).toBeInTheDocument()
    expect(within(dialog).getByText('proposta')).toBeInTheDocument()
    expect(within(dialog).getByText('28/12/2026')).toBeInTheDocument()
    expect(within(dialog).getByText('02/01/2027')).toBeInTheDocument()
    expect(within(dialog).getByText('9717204')).toBeInTheDocument()
    // Sem aviso do Hub não há "Última leitura" nem "Marcar como visto" (não há o que marcar).
    expect(within(dialog).queryByText(/Última leitura/)).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /Marcar como visto/ })).not.toBeInTheDocument()
  })

  it('1 campo proposto usa o singular', async () => {
    mockGetDoc.mockResolvedValue(snapshot(undefined))
    const user = userEvent.setup()
    renderButton({ nextProposal: { signature: 's', changes: [NEXT_PROPOSAL.changes[0]] } })
    await user.click(await screen.findByRole('button', { name: /Atualizações/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: '1 alteração proposta pela Next Shipping' })).toBeInTheDocument()
  })

  it('Hub + Next: contador soma, subtítulo cita a Next e o "Marcar como visto" do Hub continua', async () => {
    mockGetDoc.mockResolvedValue(snapshot(docData()))
    const user = userEvent.setup()
    renderButton({ nextProposal: NEXT_PROPOSAL, onReviewNextProposal: vi.fn() })
    const button = await screen.findByRole('button', { name: /Atualizações/ })
    expect(button).toHaveTextContent('3')
    await user.click(button)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('1 atualização automática')).toBeInTheDocument()
    expect(within(dialog).getByText(/A Next Shipping também propôs 2 alterações \(ainda não aplicadas\)\./)).toBeInTheDocument()
    expect(within(dialog).getByText('ADMB Hub (DBCorp)')).toBeInTheDocument()
    expect(within(dialog).getByText('Next Shipping')).toBeInTheDocument()
    expect(within(dialog).getByText(/Última leitura/)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: /Marcar como visto/ })).toBeInTheDocument()
    // pílulas no topo: ADMB Hub (registro) e Next (só enquanto há proposta pendente)
    const pills = within(dialog).getByRole('list', { name: 'Fontes deste processo' })
    expect(within(pills).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['ADMB Hub', 'Next'])
    expect(within(pills).getByTitle('Next Shipping · agente de carga · só propõe')).toBeInTheDocument()
  })

  it('"Revisar e aplicar" chama onReviewNextProposal e fecha o pop-up; sem o callback o atalho não existe', async () => {
    mockGetDoc.mockResolvedValue(snapshot(undefined))
    const user = userEvent.setup()
    const onReview = vi.fn()
    const { rerender } = renderButton({ nextProposal: NEXT_PROPOSAL, onReviewNextProposal: onReview })
    const button = await screen.findByRole('button', { name: /Atualizações/ })
    await user.click(button)
    await user.click(await screen.findByRole('button', { name: /Revisar e aplicar/ }))
    expect(onReview).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(button).toHaveAttribute('aria-expanded', 'false'))

    rerender(
      <IntegrationUpdatesButton processId="p-1" process={PROCESS} actor={ACTOR} nextProposal={NEXT_PROPOSAL} />
    )
    await user.click(screen.getByRole('button', { name: /Atualizações/ }))
    expect(screen.queryByRole('button', { name: /Revisar e aplicar/ })).not.toBeInTheDocument()
  })

  it('falha de leitura do Hub não esconde a proposta da Next', async () => {
    mockGetDoc.mockRejectedValue(Object.assign(new Error('boom'), { code: 'unavailable' }))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    renderButton({ nextProposal: NEXT_PROPOSAL })
    expect(await screen.findByRole('button', { name: /Atualizações/ })).toHaveTextContent('2')
  })

  it('sem proposta (nulo, vazio ou só campos sem mudança) o botão é o de sempre: "Em dia"', async () => {
    mockGetDoc.mockResolvedValue(snapshot(undefined))
    renderButton({ nextProposal: { signature: 's', changes: [] } })
    expect(await screen.findByRole('button', { name: 'Em dia' })).toBeDisabled()
  })
})

describe('IntegrationUpdatesButton: linha editada à mão', () => {
  it('"não aplicado (editado à mão)" com a nota, e o texto não afirma "aplicadas"', async () => {
    const user = userEvent.setup()
    mockGetDoc.mockResolvedValue(
      snapshot(
        docData({
          groups: [
            group({
              rows: [
                row({ status: 'editado_a_mao', note: 'não aplicado (editado à mão)', before: '2027-01-12', after: '2027-01-07', deltaDays: -5 }),
              ],
            }),
          ],
        })
      )
    )
    const { container } = renderButton()
    await user.click(await screen.findByRole('button', { name: /Atualizações/ }))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('não aplicado (editado à mão)')
    expect(dialog).toHaveTextContent('ADMB Hub enviou 07/01/2027')
    expect(dialog).not.toHaveTextContent(/aplicadas/)
    expect(within(dialog).getByRole('heading', { name: '1 atualização' })).toBeInTheDocument()
    expect(dialog).toHaveTextContent('Nada foi aplicado')
    // o valor do Portal não vira "antes riscado" e não há chip de delta de dias
    expect(container.querySelector('.upd-old')).toBeNull()
    expect(container.querySelector('.upd-new')).toBeNull()
    expect(container.textContent).not.toMatch(/−5 dias/)
  })

  it('aplicada + editada à mão: subtítulo conta cada uma; "aplicadas" só para a que foi aplicada', async () => {
    const user = userEvent.setup()
    mockGetDoc.mockResolvedValue(
      snapshot(
        docData({
          groups: [group({ rows: [row(), row({ field: 'etd', label: 'ETD', cardKey: 'etd', status: 'editado_a_mao', note: 'Nota exemplo' })] })],
        })
      )
    )
    renderButton()
    await user.click(await screen.findByRole('button', { name: /Atualizações/ }))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('1 aplicada ao processo; 1 não aplicada (editada à mão).')
    expect(dialog).toHaveTextContent('Nota exemplo')
  })
})

describe('IntegrationUpdatesButton: Marcar como visto', () => {
  it('envia seenUpTo = lastAt carregado (e só as 5 chaves), avisa onSeen e vira "Em dia" depois da saída', async () => {
    const user = userEvent.setup()
    mockGetDoc
      .mockResolvedValueOnce(snapshot(docData()))
      .mockResolvedValue(snapshot(docData({ pending: false })))
    const { onSeen, onHighlightChange } = renderButton()
    await user.click(await screen.findByRole('button', { name: /Atualizações/ }))
    await user.click(screen.getByRole('button', { name: /Marcar como visto/ }))

    await waitFor(() => expect(mockUpdateDoc).toHaveBeenCalledTimes(1))
    const [, payload] = mockUpdateDoc.mock.calls[0]
    expect(payload).toEqual({
      pending: false,
      seenUpTo: LAST_AT,
      seenAt: { __serverTimestamp: true },
      seenById: 'u-admin',
      seenByName: 'Admin Exemplo',
    })
    await waitFor(() => expect(onSeen).toHaveBeenCalledWith('p-1'))
    expect(onSeen).toHaveBeenCalledTimes(1)
    // o pop-up sai e, passada a animação de saída, o doc é relido e o botão vira "Em dia"
    expect(await screen.findByRole('button', { name: 'Em dia' })).toBeDisabled()
    expect(mockGetDoc).toHaveBeenCalledTimes(2)
    expect(onHighlightChange).toHaveBeenLastCalledWith([])
  })

  it('permission-denied: recarrega o doc e mostra o aviso NOVO; não chama onSeen; o próximo "visto" usa o lastAt novo', async () => {
    const user = userEvent.setup()
    mockGetDoc.mockResolvedValueOnce(snapshot(docData())).mockResolvedValue(
      snapshot(
        docData({
          lastAt: NEWER_AT,
          groups: [group(), group({ at: NEWER_AT, rows: [row({ field: 'etd', label: 'ETD', cardKey: 'etd', before: '2026-12-01', after: '2026-12-03', deltaDays: 2 })] })],
        })
      )
    )
    mockUpdateDoc.mockRejectedValueOnce(Object.assign(new Error('negado'), { code: 'permission-denied' }))
    const { onSeen } = renderButton()
    await user.click(await screen.findByRole('button', { name: /Atualizações/ }))
    await user.click(screen.getByRole('button', { name: /Marcar como visto/ }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Chegou uma atualização nova')
    expect(mockGetDoc).toHaveBeenCalledTimes(2)
    expect(onSeen).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('03/12/2026')
    expect(dialog).toHaveTextContent('Última leitura: 09/12/2026 15:02')
    expect(screen.getByRole('button', { name: /Atualizações/ })).toHaveTextContent('2')

    await user.click(screen.getByRole('button', { name: /Marcar como visto/ }))
    await waitFor(() => expect(mockUpdateDoc).toHaveBeenCalledTimes(2))
    expect(mockUpdateDoc.mock.calls[1][1].seenUpTo).toBe(NEWER_AT)
    await waitFor(() => expect(onSeen).toHaveBeenCalledTimes(1))
  })

  it('permission-denied e o doc já foi visto por outro admin: vira "Em dia" sem erro', async () => {
    const user = userEvent.setup()
    mockGetDoc.mockResolvedValueOnce(snapshot(docData())).mockResolvedValue(snapshot(docData({ pending: false })))
    mockUpdateDoc.mockRejectedValueOnce(Object.assign(new Error('negado'), { code: 'permission-denied' }))
    const { onSeen } = renderButton()
    await user.click(await screen.findByRole('button', { name: /Atualizações/ }))
    await user.click(screen.getByRole('button', { name: /Marcar como visto/ }))
    expect(await screen.findByRole('button', { name: 'Em dia' })).toBeDisabled()
    expect(onSeen).not.toHaveBeenCalled()
  })

  it('outro erro: mostra a falha com o código, mantém o aviso e não chama onSeen', async () => {
    const user = userEvent.setup()
    mockGetDoc.mockResolvedValue(snapshot(docData()))
    mockUpdateDoc.mockRejectedValueOnce(Object.assign(new Error('fora do ar'), { code: 'unavailable' }))
    const { onSeen } = renderButton()
    await user.click(await screen.findByRole('button', { name: /Atualizações/ }))
    await user.click(screen.getByRole('button', { name: /Marcar como visto/ }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Não foi possível marcar como visto. (unavailable)')
    expect(onSeen).not.toHaveBeenCalled()
    expect(mockGetDoc).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: /Marcar como visto/ })).toBeEnabled()
  })
})

describe('DetailHeaderCard: só admin vê o botão e só admin consulta', () => {
  const baseProps = {
    process: { ...PROCESS, etd: '2026-12-01', eta: '2027-01-07' },
    deliveryDate: '',
    canSeeName: true,
    isSaving: false,
    isFavorite: false,
    favoriteStarPop: false,
    canEditPostReceiptNotes: false,
    canEditCollectionStatus: true,
    isMoreOpen: false,
    moreContainerRef: { current: null },
    moreTriggerRef: { current: null },
    firstMenuItemRef: { current: null },
    onToggleMore: vi.fn(),
    onOpenDeleteConfirm: vi.fn(),
    onBack: vi.fn(),
    onToggleFavorite: vi.fn(),
    onEditMode: vi.fn(),
    onPostReceiptEditMode: vi.fn(),
    onCollectionStatusEditMode: vi.fn(),
    integrationUpdates: { actor: ACTOR, onSeen: vi.fn(), onHighlightChange: vi.fn() },
  }

  it('admin: o botão aparece ANTES de "Editar processo"', async () => {
    mockGetDoc.mockResolvedValue(snapshot(docData()))
    const { container } = render(<DetailHeaderCard {...baseProps} isAdmin />)
    await screen.findByRole('button', { name: /Atualizações/ })
    const labels = [...container.querySelectorAll('.pdv-head__actions button')]
      .filter((button) => !button.closest('.upd-pop'))
      .map((button) => button.getAttribute('aria-label') || button.textContent.trim())
    const updatesAt = labels.findIndex((label) => /^Atualizações\s*1$/.test(label))
    expect(updatesAt).toBeGreaterThan(-1)
    expect(updatesAt).toBeLessThan(labels.indexOf('Editar processo'))
  })

  it('admin com proposta da Next e sem aviso do Hub: o cabeçalho repassa a proposta e o atalho ao botão', async () => {
    mockGetDoc.mockResolvedValue(snapshot(undefined))
    const onReviewNextProposal = vi.fn()
    const user = userEvent.setup()
    render(
      <DetailHeaderCard
        {...baseProps}
        isAdmin
        integrationUpdates={{ ...baseProps.integrationUpdates, nextProposal: NEXT_PROPOSAL, onReviewNextProposal }}
      />
    )
    const button = await screen.findByRole('button', { name: /Atualizações/ })
    expect(button).toHaveTextContent('2')
    await user.click(button)
    await user.click(await screen.findByRole('button', { name: /Revisar e aplicar/ }))
    expect(onReviewNextProposal).toHaveBeenCalledTimes(1)
  })

  it('não-admin: sem botão e sem consulta ao Firestore', async () => {
    mockGetDoc.mockResolvedValue(snapshot(docData()))
    render(<DetailHeaderCard {...baseProps} isAdmin={false} />)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(screen.queryByRole('button', { name: /Atualizações/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Em dia' })).not.toBeInTheDocument()
    expect(mockGetDoc).not.toHaveBeenCalled()
    expect(mockDoc).not.toHaveBeenCalled()
  })
})
