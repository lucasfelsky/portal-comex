// Aviso "Atualizações" no tablet e no celular (fatia 7c, decisão 3 do Lucas: "toque abre e fecha", padrão do
// `ErpHint`): botão da lista (`IntegrationRowFlag`), botão do detalhe (`IntegrationUpdatesButton` em
// `placement="stacked"`) e as garantias estáticas do CSS novo (jsdom não carrega folha de estilo). O repositório é
// espiado com `vi.spyOn` (nenhum `vi.mock` novo). Só dados sintéticos (repo público). Fica em tests/unit para não
// entrar na contagem do audit-vault-counts.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import IntegrationRowFlag from '../../src/features/integrationUpdates/IntegrationRowFlag'
import IntegrationUpdatesButton from '../../src/features/integrationUpdates/IntegrationUpdatesButton'
import * as integrationUpdatesRepository from '../../src/services/integrationUpdatesRepository'

function stubMatchMedia({ reduced = false } = {}) {
  window.matchMedia = vi.fn().mockImplementation((query) => ({
    matches: reduced && query.includes('prefers-reduced-motion'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }))
}

beforeEach(() => stubMatchMedia())
afterEach(() => vi.restoreAllMocks())

const ENTRY = { processId: 'p-1', rowCount: 2, sourceIds: ['dbcorp-hub'], allApplied: true }

describe('IntegrationRowFlag - toque abre e fecha (lista, tablet e celular)', () => {
  function renderFlag(props = {}) {
    const onRowClick = vi.fn()
    const utils = render(
      <div>
        {/* o "cartão"/linha que abre o processo ao clicar */}
        <div data-testid="row" onClick={onRowClick}>
          <IntegrationRowFlag entry={ENTRY} {...props} />
        </div>
        <p>fora</p>
      </div>
    )
    const flag = screen.getByRole('button', { name: '2 atualizações de integrações' })
    return { ...utils, flag, onRowClick, isOpen: () => flag.classList.contains('upd-ibtn--open') }
  }

  it('o 1º toque abre fixado, o 2º fecha, e o toque no botão não aciona a linha', async () => {
    const user = userEvent.setup()
    const { flag, isOpen, onRowClick } = renderFlag()
    expect(isOpen()).toBe(false)
    await user.pointer({ keys: '[TouchA]', target: flag })
    expect(isOpen()).toBe(true)
    await user.pointer({ keys: '[TouchA]', target: flag })
    expect(isOpen()).toBe(false)
    await user.pointer({ keys: '[TouchA]', target: flag })
    expect(isOpen()).toBe(true)
    expect(onRowClick).not.toHaveBeenCalled()
  })

  it('o pointerdown de toque sozinho não abre (só o clique ao soltar), e o foco de compatibilidade não reabre depois do 2º toque', async () => {
    const user = userEvent.setup()
    const { flag, isOpen } = renderFlag()
    await user.pointer({ keys: '[TouchA>]', target: flag })
    expect(isOpen()).toBe(false)
    await user.pointer({ keys: '[/TouchA]' })
    expect(isOpen()).toBe(true)
    await user.pointer({ keys: '[TouchA]', target: flag })
    expect(isOpen()).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(isOpen()).toBe(false)
  })

  it('o toque fora fecha', async () => {
    const user = userEvent.setup()
    const { flag, isOpen } = renderFlag()
    await user.pointer({ keys: '[TouchA]', target: flag })
    expect(isOpen()).toBe(true)
    await user.pointer({ keys: '[TouchA]', target: screen.getByText('fora') })
    expect(isOpen()).toBe(false)
  })

  it('o clique fora (mouse) fecha', async () => {
    const user = userEvent.setup()
    const { flag, isOpen } = renderFlag()
    await user.click(flag)
    expect(isOpen()).toBe(true)
    await user.click(screen.getByText('fora'))
    expect(isOpen()).toBe(false)
  })

  it('Esc fecha, com o foco no botão ou fora dele', async () => {
    const user = userEvent.setup()
    const { flag, isOpen } = renderFlag()
    await user.pointer({ keys: '[TouchA]', target: flag })
    expect(isOpen()).toBe(true)
    await user.keyboard('{Escape}')
    expect(isOpen()).toBe(false)

    await user.pointer({ keys: '[TouchA]', target: flag })
    expect(isOpen()).toBe(true)
    flag.blur()
    await user.keyboard('{Escape}')
    expect(isOpen()).toBe(false)
  })

  it('mouse: o hover abre e sair fecha; o clique fixa (sair não fecha) e o 2º clique fecha', async () => {
    const user = userEvent.setup()
    const { flag, isOpen, onRowClick } = renderFlag()
    await user.hover(flag)
    expect(isOpen()).toBe(true)
    await user.unhover(flag)
    expect(isOpen()).toBe(false)

    await user.click(flag)
    expect(isOpen()).toBe(true)
    await user.unhover(flag)
    expect(isOpen()).toBe(true)
    await user.click(flag)
    expect(isOpen()).toBe(false)
    expect(onRowClick).not.toHaveBeenCalled()
  })

  it('teclado: Tab abre pelo foco, sair do foco fecha, Esc fecha', async () => {
    const user = userEvent.setup()
    const { flag, isOpen } = renderFlag()
    await user.tab()
    expect(flag).toHaveFocus()
    expect(isOpen()).toBe(true)
    await user.keyboard('{Escape}')
    expect(isOpen()).toBe(false)
    await user.tab({ shift: true })
    expect(flag).not.toHaveFocus()
    expect(isOpen()).toBe(false)
  })

  it('sem linhas visíveis não renderiza nada; variante "card" e movimento reduzido viram classes', () => {
    const empty = render(<IntegrationRowFlag entry={{ ...ENTRY, rowCount: 0 }} />)
    expect(empty.container).toBeEmptyDOMElement()
    empty.unmount()

    const card = render(<IntegrationRowFlag entry={ENTRY} variant="card" isFresh />)
    expect(card.container.querySelector('.upd-ibtn')).toHaveClass('upd-ibtn--card', 'upd-ibtn--fresh')
    card.unmount()

    stubMatchMedia({ reduced: true })
    const still = render(<IntegrationRowFlag entry={ENTRY} variant="card" isFresh />)
    expect(still.container.querySelector('.upd-ibtn')).toHaveClass('upd-ibtn--card', 'upd-ibtn--still')
    expect(still.container.querySelector('.upd-ibtn')).not.toHaveClass('upd-ibtn--fresh')
  })
})

describe('IntegrationUpdatesButton - detalhe empilhado (placement="stacked")', () => {
  const LAST_AT = '2026-12-09 14:18'
  const entry = {
    processId: 'p-1',
    lastAt: LAST_AT,
    rowCount: 1,
    sourceIds: ['dbcorp-hub'],
    allApplied: true,
    groups: [
      {
        source: 'dbcorp-hub',
        at: LAST_AT,
        mode: 'aplicar',
        rows: [
          { field: 'eta', label: 'ETA', before: '2027-01-09', after: '2027-01-07', deltaDays: -2, cardKey: 'eta', status: 'aplicado', note: '' },
        ],
      },
    ],
  }
  const PROCESS = { id: 'p-1', name: 'Processo exemplo', category: 'FCL', forwarderName: '' }

  function renderStacked() {
    return render(
      <div>
        <IntegrationUpdatesButton processId="p-1" process={PROCESS} actor={{ uid: 'u-1', name: 'Admin Exemplo' }} placement="stacked" />
        <p>fora</p>
      </div>
    )
  }

  beforeEach(() => {
    vi.spyOn(integrationUpdatesRepository, 'loadIntegrationUpdate').mockResolvedValue(entry)
  })

  it('o wrapper leva upd-wrap--stacked (com aviso e em "Em dia"); o padrão do cabeçalho não leva', async () => {
    const stacked = renderStacked()
    const trigger = await screen.findByRole('button', { name: /Atualizações/ })
    expect(trigger.closest('.upd-wrap')).toHaveClass('upd-wrap--stacked')
    stacked.unmount()

    integrationUpdatesRepository.loadIntegrationUpdate.mockResolvedValue(null)
    const empty = renderStacked()
    const done = await screen.findByRole('button', { name: 'Em dia' })
    expect(done.closest('.upd-wrap')).toHaveClass('upd-wrap--stacked')
    empty.unmount()

    integrationUpdatesRepository.loadIntegrationUpdate.mockResolvedValue(entry)
    render(<IntegrationUpdatesButton processId="p-1" process={PROCESS} />)
    const header = await screen.findByRole('button', { name: /Atualizações/ })
    expect(header.closest('.upd-wrap')).not.toHaveClass('upd-wrap--stacked')
  })

  it('toque: o 1º abre fixado, o 2º fecha, e o foco de compatibilidade não reabre', async () => {
    const user = userEvent.setup()
    renderStacked()
    const trigger = await screen.findByRole('button', { name: /Atualizações/ })
    await user.pointer({ keys: '[TouchA]', target: trigger })
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('dialog', { name: 'Atualizações das integrações' })).toBeInTheDocument()
    await user.pointer({ keys: '[TouchA]', target: trigger })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('o toque dentro do pop-up não fecha; o toque fora e o Esc fecham', async () => {
    const user = userEvent.setup()
    renderStacked()
    const trigger = await screen.findByRole('button', { name: /Atualizações/ })
    await user.pointer({ keys: '[TouchA]', target: trigger })
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    await user.pointer({ keys: '[TouchA]', target: screen.getByRole('heading', { name: /atualização automática/ }) })
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    await user.pointer({ keys: '[TouchA]', target: screen.getByText('fora') })
    await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'))

    await user.pointer({ keys: '[TouchA]', target: trigger })
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    await user.keyboard('{Escape}')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })
})

// Garantias estáticas do bloco novo no fim do styles.css (jsdom não carrega CSS): sem media query, sem hex e sem
// rgba (guardas do arquivo), pop-up preso à largura da linha, rolagem interna e alvos de 44 px.
describe('CSS da fatia 7c (bloco no fim do styles.css)', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/styles.css'), 'utf8').replace(/\r\n/g, '\n')
  const start = css.indexOf('Aviso "Atualizações" no tablet e no celular (fatia 7c')
  const block = css.slice(start)

  const declarations = (selector) => {
    const found = []
    const pattern = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`, 'g')
    let match = pattern.exec(block)
    while (match) {
      found.push(match[1].replace(/\s+/g, ' ').trim())
      match = pattern.exec(block)
    }
    return found.join(' ')
  }

  it('o bloco existe, é o último do arquivo e não tem media query, hex nem rgba', () => {
    expect(start).toBeGreaterThan(0)
    expect(block).not.toMatch(/@media|@supports/)
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(block).not.toMatch(/rgba?\(/)
    expect(css.lastIndexOf('@media')).toBeLessThan(start)
  })

  it('pop-up empilhado: ancorado à linha (largura min(430px, 100%)), à esquerda, nunca mais largo que ela', () => {
    expect(declarations('.upd-wrap--stacked')).toContain('position: static')
    expect(declarations('.upd-detail-row')).toContain('position: relative')
    const pop = declarations('.upd-wrap--stacked .upd-pop')
    expect(pop).toContain('left: 0')
    expect(pop).toContain('right: auto')
    expect(pop).toContain('width: min(430px, 100%)')
    expect(declarations('.upd-wrap--stacked .upd-pop::before')).toContain('left: 28px')
  })

  it('rolagem interna do pop-up alto e linha do rodapé que quebra', () => {
    const body = declarations('.upd-wrap--stacked .upd-pop__body')
    expect(body).toMatch(/max-height: min\(340px, 45vh\)/)
    expect(declarations('.upd-wrap--stacked .upd-pop__foot')).toContain('flex-wrap: wrap')
    // a rolagem (overflow: auto) vem do bloco base do pop-up
    expect(css).toMatch(/\.upd-pop__body \{[^}]*overflow: auto/)
  })

  it('alvos de toque de 44 px: "Marcar como visto" e o ponto do cartão (34 px + 5 px de cada lado)', () => {
    expect(declarations('.upd-wrap--stacked .upd-seen-btn')).toContain('min-height: 44px')
    expect(css).toMatch(/\.upd-btn \{[^}]*height: 44px/)
    expect(declarations('.upd-ibtn--card')).toMatch(/width: 34px; height: 34px/)
    expect(declarations('.upd-ibtn--card::before')).toContain('inset: -5px')
  })

  it('balão do cartão: ancorado à direita, com largura limitada por min()/calc() (não sai do cartão)', () => {
    const mini = declarations('.upd-ibtn--card .upd-mini')
    expect(mini).toContain('left: auto')
    expect(mini).toContain('right: -42px')
    expect(mini).toMatch(/max-width: min\(240px, calc\(100vw - 80px\)\)/)
    expect(declarations('.upd-ibtn--card.upd-ibtn--open .upd-mini')).toContain('transform: none')
  })

  it('o texto do balão não é pintado por `.process-item span` (0,1,1): regra mais específica no fim do CSS, depois dela', () => {
    // O balão é um span dentro de .process-item / .m-pc; sem isto o texto fica --ink-soft sobre o fundo --ink (ilegível).
    const legacy = css.indexOf('.process-item span,')
    expect(legacy).toBeGreaterThan(0)
    expect(legacy).toBeLessThan(start)
    const legacyBlock = css.slice(legacy, css.indexOf('}', legacy))
    expect(legacyBlock).toMatch(/color: var\(--ink-soft\)/)
    // `.upd-ibtn .upd-mini` = 2 classes (0,2,0) > `.process-item span` = 1 classe + 1 elemento (0,1,1)
    const mini = declarations('.upd-ibtn .upd-mini')
    expect(mini).toContain('color: var(--surface)')
    expect(mini).toContain('line-height: 1.4')
    // os spans filhos (fonte e contagem) herdam a cor e a altura de linha do balão, também com mais especificidade
    expect(css).toMatch(/\.upd-ibtn \.upd-mini span \{[^}]*color: inherit[^}]*\}/)
    expect(css).toMatch(/\.upd-ibtn \.upd-mini span \{[^}]*line-height: inherit[^}]*\}/)
  })

  it('tablet: o balão da linha (.process-item) ancora à direita e, só na última linha da lista, abre para cima (a lista corta com overflow hidden)', () => {
    const row = '.process-item .upd-ibtn:not(.upd-ibtn--card) .upd-mini'
    const last = '.process-list > .process-swipe-row:last-child .upd-ibtn:not(.upd-ibtn--card) .upd-mini'
    // o corte que motivou a regra segue no CSS do tablet (não se mexe nele): a lista tem overflow hidden
    const mobileCss = readFileSync(resolve(process.cwd(), 'src/mobile-redesign.css'), 'utf8').split(String.fromCharCode(13)).join('')
    expect(mobileCss).toMatch(/\.process-list-card \.process-list \{[^}]*overflow: hidden/)
    // todas as linhas: à direita do botão, nunca passa da borda direita da linha
    const base = declarations(row)
    expect(base).toContain('right: 0')
    expect(base).toContain('left: auto')
    expect(declarations(`${row}::before`)).toMatch(/right: 15px/)
    expect(declarations(row.replace(' .upd-mini', '.upd-ibtn--open .upd-mini'))).toContain('transform: none')
    // última linha: para cima, com a seta embaixo do balão
    const up = declarations(last)
    expect(up).toContain('top: auto')
    expect(up).toContain('bottom: calc(100% + 10px)')
    expect(declarations(`${last}::before`)).toMatch(/top: auto; bottom: -4px/)
    expect(declarations(last.replace(' .upd-mini', '.upd-ibtn--open .upd-mini'))).toContain('transform: none')
    // escopo: nada disso vale para o cartão do celular (--card) nem para o computador (.chg-row)
    expect(block.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/\.chg-row[^{]*\.upd-mini/)
    expect(row).toContain(':not(.upd-ibtn--card)')
    // mais específico que as regras-base do balão (centrado), que vêm antes
    expect(block.indexOf(row)).toBeGreaterThan(block.indexOf('.upd-ibtn--card .upd-mini {'))
  })

  it('o balão da lista abre pela classe upd-ibtn--open (JS), não mais só por :hover/:focus (o :hover do celular é pegajoso)', () => {
    expect(css).toMatch(/\.upd-ibtn--open \.upd-mini \{[^}]*visibility: visible/)
    expect(css).not.toMatch(/\.upd-ibtn:hover \.upd-mini/)
    expect(css).not.toMatch(/\.upd-ibtn:focus-within \.upd-mini/)
  })
})
