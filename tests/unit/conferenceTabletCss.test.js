// Conferência no tablet: guarda de texto do CSS novo (src/conference-tablet.css) e da ordem do import em main.jsx.
// Os valores medidos no navegador ficam no harness Playwright; aqui só se trava o que o texto do arquivo tem que respeitar.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (file) => readFileSync(resolve(process.cwd(), file), 'utf8').replace(/\r\n/g, '\n')
const css = read('src/conference-tablet.css')
const styles = read('src/styles.css')
const main = read('src/main.jsx')

// Remove os comentários e devolve [{ selector, body }] de cada regra (o arquivo não tem @media nem aninhamento).
function rules(source) {
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selector: match[1].trim(),
    body: match[2].replace(/\s+/g, ' ').trim(),
  }))
}

const all = rules(css)
const find = (selector) => all.filter((rule) => rule.selector.split(',').map((part) => part.trim()).includes(selector))
const declaration = (selector, property) => {
  for (const rule of find(selector)) {
    const match = new RegExp(`(?:^|;|\\s)${property}:\\s*([^;]+)`).exec(rule.body)
    if (match) return match[1].trim()
  }
  return null
}

describe('conference-tablet.css: import e escopo', () => {
  it('main.jsx importa conference-tablet.css depois de notebook.css (e este depois de mobile-redesign e styles)', () => {
    const order = ['./styles.css', './mobile-redesign.css', './notebook.css', './conference-tablet.css'].map((name) =>
      main.indexOf(`import '${name}'`)
    )
    expect(order.every((index) => index >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it('o arquivo não tem @media, !important, cor literal nem position: fixed', () => {
    expect(css).not.toMatch(/@media/)
    expect(css).not.toMatch(/!important/)
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(css).not.toMatch(/\brgba?\(/)
    expect(css).not.toMatch(/position:\s*fixed/)
  })

  it('todo seletor começa por .ccf-page--tablet, body.ccf-tablet ou body.ccf-tablet-wide (nada vaza para celular/desktop)', () => {
    expect(all.length).toBeGreaterThan(10)
    const allowed = /^(\.ccf-page--tablet|body\.ccf-tablet(-wide)?)(?![\w-])/
    for (const rule of all) {
      for (const part of rule.selector.split(',').map((item) => item.trim())) {
        expect(part, `seletor fora do escopo: ${part}`).toMatch(allowed)
      }
    }
  })

  it('todo var(--x) usado existe em styles.css (ou é definido no próprio arquivo)', () => {
    const used = new Set([...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/var\((--[\w-]+)/g)].map((match) => match[1]))
    expect(used.size).toBeGreaterThan(5)
    for (const name of used) {
      const defined = new RegExp(`${name}\\s*:`)
      expect(defined.test(styles) || defined.test(css), `variável ${name} não existe`).toBe(true)
    }
  })
})

describe('conference-tablet.css: regras travadas', () => {
  it('retrato: uma coluna centralizada com largura máxima 720 e a lista some com processo aberto', () => {
    expect(declaration('.ccf-page--tablet', 'max-width')).toBe('720px')
    expect(declaration('.ccf-page--tablet', 'margin-inline')).toBe('auto')
    expect(declaration('.ccf-page--tablet', 'width')).toBe('100%')
    expect(declaration('.ccf-page--tablet.ccf-page--has-detail:not(.ccf-page--wide) .ccf-split__list', 'display')).toBe('none')
    expect(declaration('.ccf-page--tablet:not(.ccf-page--has-detail):not(.ccf-page--wide) .ccf-split__detail', 'display')).toBe('none')
  })

  it('paisagem larga: duas colunas, lista que rola sozinha e detalhe com largura máxima', () => {
    expect(declaration('.ccf-page--tablet.ccf-page--wide', 'grid-template-columns')).toBe('minmax(300px, 360px) minmax(0, 1fr)')
    expect(declaration('.ccf-page--tablet.ccf-page--wide', 'max-width')).toBe('none')
    expect(declaration('.ccf-page--tablet.ccf-page--wide .ccf-split__list', 'position')).toBe('sticky')
    expect(declaration('.ccf-page--tablet.ccf-page--wide .ccf-split__list', 'overflow-y')).toBe('auto')
    expect(declaration('.ccf-page--tablet.ccf-page--wide .ccf-split__detail', 'max-width')).toBe('760px')
  })

  it('a barra de ações na paisagem larga começa depois da sidebar do desktop (256 px; 72 px recolhida)', () => {
    expect(declaration('body.ccf-tablet-wide .ccf-actionbar', 'left')).toBe('256px')
    expect(declaration('body.ccf-tablet-wide:has(.shell--sidebar-colapsada) .ccf-actionbar', 'left')).toBe('72px')
    // Os literais são a largura da sidebar em styles.css (bloco >= 1041 px, onde a paisagem larga vive): se ela mudar, este
    // teste acusa. (A regra base `.sidebar { width: 280px }` é a do drawer do retrato, que não ocupa espaço.)
    expect(styles).toMatch(/\.sidebar \{[^}]*width: 256px;/)
    expect(styles).toMatch(/\.shell--sidebar-colapsada \.sidebar \{\s*width: 72px;/)
  })

  it('botões da barra, contadores e abas têm alvo de toque >= 48 px', () => {
    const minHeight = (selector) => Number.parseInt(declaration(selector, 'min-height') ?? '0', 10)
    for (const selector of [
      '.ccf-page--tablet .secondary-button',
      '.ccf-page--tablet .primary-button',
      'body.ccf-tablet .ccf-actionbar > button',
      '.ccf-page--tablet .ccf-pal__btn',
      '.ccf-page--tablet .ccf-cbtn',
      '.ccf-page--tablet .ccf-tab',
      '.ccf-page--tablet .ccf-check',
      '.ccf-page--tablet .ccf-field input',
    ]) {
      expect(minHeight(selector), selector).toBeGreaterThanOrEqual(48)
    }
    expect(minHeight('.ccf-page--tablet .ccf-pal__btn')).toBeGreaterThanOrEqual(64)
    expect(minHeight('.ccf-page--tablet .ccf-irow')).toBeGreaterThanOrEqual(80)
  })

  it('barra de ações centralizada e escondida com o teclado virtual aberto', () => {
    expect(declaration('body.ccf-tablet .ccf-actionbar', 'justify-content')).toBe('center')
    expect(declaration('body.ccf-tablet .ccf-actionbar > button', 'flex')).toBe('0 1 320px')
    expect(declaration('body.ccf-tablet.ccf-kbd-open .ccf-actionbar', 'display')).toBe('none')
  })

  it('folha "Pallet parcial" e visualizador de fotos dimensionados para o tablet', () => {
    expect(declaration('body.ccf-tablet .ccf-psheet', 'width')).toBe('min(560px, calc(100vw - 48px))')
    expect(declaration('body.ccf-tablet .cph-viewer', 'width')).toBe('min(960px, calc(100vw - 48px))')
    expect(declaration('body.ccf-tablet .cph-viewer__img', 'max-height')).toBe('calc(100dvh - 200px)')
    expect(declaration('body.ccf-tablet .cph-viewer__img', 'object-fit')).toBe('contain')
  })

  it('o safe-area do rodapé continua valendo (barra base e espaço sob o detalhe)', () => {
    expect(styles).toMatch(/\.ccf-actionbar \{[^}]*env\(safe-area-inset-bottom, 0px\)/)
    expect(declaration('.ccf-page--tablet.ccf-page--has-detail', 'padding-bottom')).toContain('env(safe-area-inset-bottom, 0px)')
  })

  it('o sticky "Buscar item" tem valor próprio no retrato e na paisagem larga', () => {
    expect(declaration('.ccf-page--tablet .ccf-screen', '--ccf-sticky-top')).toMatch(/^\d+px$/)
    expect(declaration('.ccf-page--tablet.ccf-page--wide .ccf-screen', '--ccf-sticky-top')).toMatch(/^\d+px$/)
  })
})
