// Polimento C7: as regras de CSS do Controle que a revisão no navegador pediu (lidas como TEXTO; o navegador confirma o resultado).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = (file) => readFileSync(resolve(process.cwd(), 'src/features/controle', file), 'utf8').replace(/\r\n/g, '\n')
const block = (source, selectorStart) => {
  const at = source.indexOf(selectorStart)
  expect(at, selectorStart).toBeGreaterThan(-1)
  return source.slice(at, source.indexOf('}', at) + 1)
}

describe('polimento C7 (CSS do Controle)', () => {
  const base = css('controle.css')

  it('a trilha não é sublinhada (vence o a:not([class]) global) e mantém o foco visível', () => {
    expect(block(base, '.ctl-crumb a:not([class]),')).toContain('text-decoration: none')
    expect(base).toContain('.ctl-crumb a:not([class]):hover')
    expect(block(base, '.ctl-crumb a:focus-visible')).toContain('outline: 2px solid var(--focus-ring)')
  })

  it('KPIs e fatos do detalhe em grade 2x2 no celular e compactos abaixo de 480 px', () => {
    const at = base.indexOf('/* Celular: KPIs e fatos')
    expect(base.slice(at, at + 400)).toContain('repeat(2, minmax(0, 1fr))')
    expect(base).toContain('@media (max-width: 480px)')
    expect(block(base.slice(base.indexOf('@media (max-width: 480px)')), '.ctl-kpi__l')).toContain('font-size: 10.5px')
  })

  it('o grupo de botões do cabeçalho vai à direita e, no celular, vira grade de 2 colunas com o primário em largura total', () => {
    // a regra base declara o flex e o gap sozinha: controle-import.css (onde o grupo nasceu) só carrega sob demanda (/lavacoes em carga direta)
    const baseRule = block(base, '.ctl-pghead .ctl-pghead__actions {')
    expect(baseRule).toContain('display: flex')
    expect(baseRule).toContain('flex-wrap: wrap')
    expect(baseRule).toContain('gap: 8px')
    expect(baseRule).toContain('margin-left: auto')
    const mobile = base.slice(base.indexOf('@media (max-width: 560px)'))
    expect(mobile).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))')
    expect(block(mobile.slice(mobile.indexOf('.ctl-pghead .ctl-pghead__actions {')), '.ctl-pghead .ctl-pghead__actions {')).toContain('gap: 8px')
    expect(mobile).toContain('.ctl-pghead .ctl-pghead__actions > .primary-button')
    expect(mobile).toContain('grid-column: 1 / -1')
  })

  it('o botão de exportar do detalhe tem coluna própria à direita (e à esquerda no celular)', () => {
    expect(block(base, '.ctl-hdr__export {')).toContain('justify-content: flex-end')
    expect(base.slice(base.indexOf('.ctl-hdr__export {'))).toContain('justify-content: flex-start')
  })

  it('prazos: 2 colunas já a partir de ~340 px (1 só abaixo de 340) e a nota da aba com respiro', () => {
    const prazos = css('controle-prazos.css')
    expect(prazos).toContain('@media (max-width: 339px)')
    expect(prazos).not.toContain('@media (max-width: 560px) {\n  .ctl-pz-docs {\n    grid-template-columns: minmax(0, 1fr);')
    expect(block(prazos, '.ctl-pz-act {')).toContain('flex-direction: column')
    expect(css('controle-washes.css')).toMatch(/\.ctl-steps \+ \.ctl-footnote \{\n  margin-top: 12px;/)
  })
})
