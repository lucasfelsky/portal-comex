// CSS da grade de itens (controle-edit.css): só tokens (sem cor literal) e especificidade. `.ctl-cell` (controle-draft.css) pode
// carregar DEPOIS de controle-edit.css; por isso a fonte mono e o vermelho do erro precisam ganhar por especificidade, não por
// ordem (bug visual: PO/SQ/NCM saíam na fonte do texto e a célula inválida não ficava vermelha).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const dir = join(dirname(fileURLToPath(import.meta.url)), '../../src/features/controle')
const read = (name) => readFileSync(join(dir, name), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')

// Regras de nível topo (fora de @media): [{ selector, body }]
function rules(css) {
  const found = []
  let depth = 0
  let buffer = ''
  let selector = ''
  for (const char of css) {
    if (char === '{') {
      if (depth === 0) selector = buffer.trim()
      depth += 1
      buffer = ''
    } else if (char === '}') {
      depth -= 1
      if (depth === 0 && selector && !selector.startsWith('@')) found.push({ selector, body: buffer })
      if (depth === 0) selector = ''
      buffer = ''
    } else buffer += char
  }
  return found.flatMap((rule) => rule.selector.split(',').map((selector) => ({ selector: selector.trim(), body: rule.body })))
}

// Especificidade [ids, classes+atributos+pseudo-classes, elementos] (pseudo-elementos ignorados; :not(x) vale x).
function specificity(selector) {
  let text = selector
  let classes = 0
  let elements = 0
  let ids = 0
  text = text.replace(/:not\(([^)]*)\)/g, (_, inner) => {
    const [i, c, e] = specificity(inner)
    ids += i
    classes += c
    elements += e
    return ''
  })
  ids += (text.match(/#[\w-]+/g) ?? []).length
  classes += (text.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+(\([^)]*\))?/g) ?? []).length
  elements += (text.replace(/\[[^\]]*\]|[.#:][\w-]+(\([^)]*\))?/g, ' ').match(/(^|[\s>+~])[a-z][\w-]*/gi) ?? []).length
  return [ids, classes, elements]
}

const beats = (a, b) => {
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] > b[index]
  }
  return false
}

const edit = rules(read('controle-edit.css'))
const draft = rules(read('controle-draft.css'))
const spec = (list, selector) => specificity(list.find((rule) => rule.selector === selector)?.selector ?? '')

describe('especificidade da grade de itens', () => {
  it('a calculadora de especificidade bate com casos conhecidos', () => {
    expect(specificity('.ctl-cell')).toEqual([0, 1, 0])
    expect(specificity('.ctl-cell:hover:not(:disabled):not([readonly])')).toEqual([0, 4, 0])
    expect(specificity('.ctl-stk tbody td:last-child')).toEqual([0, 2, 2])
  })

  it('fonte mono vence o `.ctl-cell` do Draft', () => {
    const mono = edit.find((rule) => rule.selector.includes('ctl-cell--mono') && /font-family/.test(rule.body))
    expect(mono).toBeTruthy()
    expect(beats(specificity(mono.selector), spec(draft, '.ctl-cell'))).toBe(true)
  })

  it('o vermelho do erro vence o repouso, o foco e o hover do `.ctl-cell` do Draft', () => {
    const invalid = (state) => edit.find((rule) => rule.selector.startsWith('.ctl-cell.ctl-edit-invalid') && rule.selector.includes(state))
    const base = edit.find((rule) => rule.selector === '.ctl-cell.ctl-edit-invalid')
    expect(base).toBeTruthy()
    expect(beats(specificity(base.selector), spec(draft, '.ctl-cell'))).toBe(true)
    expect(beats(specificity(invalid(':focus').selector), spec(draft, '.ctl-cell:focus'))).toBe(true)
    const hover = invalid(':hover')
    expect(beats(specificity(hover.selector), spec(draft, '.ctl-cell:hover:not(:disabled):not([readonly])'))).toBe(true)
    expect(base.body).toMatch(/border-color:\s*var\(--danger\)/)
    expect(base.body).toMatch(/background:\s*var\(--danger-50\)/)
  })

  it('a coluna PO mostra o número de PO inteiro (17-18 caracteres em mono) e a Descrição elástica fica com a sobra', () => {
    const body = (selector) => edit.find((rule) => rule.selector === selector).body
    const px = (text, property) => parseFloat(text.split(';').map((declaration) => declaration.trim()).find((declaration) => declaration.startsWith(property + ':'))?.slice(property.length + 1))
    // 18 caracteres mono = ~162 px com o padding de 3 px; o s/v não divide mais a célula com a PO
    expect(px(body(".ctl-edit-items input[data-col='po']"), 'width')).toBeGreaterThanOrEqual(162)
    expect(px(body(".ctl-edit-items input[data-col='po']"), 'width')).toBeLessThanOrEqual(172)
    const elastic = body('.ctl-edit-items td.ctl-desc')
    expect(elastic).toMatch(/min-width:\s*120px/)
    expect(elastic).toMatch(/width:\s*100%/)
    // colunas compactas que liberam largura para a Descrição (alvo >= 170 px em 1440 com valores normais)
    expect(px(body(".ctl-edit-items input[data-col='ncm']"), 'width')).toBeLessThanOrEqual(78)
    expect(px(body('.ctl-edit-items th'), 'padding-inline')).toBeLessThanOrEqual(2)
  })

  it('o s/v mora na última coluna, ao lado do ×, e não na célula da PO', () => {
    const tools = edit.find((rule) => rule.selector === '.ctl-edit-items .ctl-edit-rowtools')
    expect(tools.body).toMatch(/display:\s*inline-flex/)
    expect(edit.some((rule) => rule.selector.includes('.ctl-edit-po'))).toBe(false) // o wrapper flex da PO + s/v acabou na grade
  })

  it('a mensagem de erro da célula numérica não infla a linha: fora do fluxo, aparece só no foco/hover (visibility) e abre para cima na última linha', () => {
    const message = edit.find((rule) => rule.selector === '.ctl-edit-items .ctl-edit-msg')
    expect(message.body).toMatch(/position:\s*absolute/)
    // visibility (não display:none): continua no DOM para o aria-describedby do leitor de tela
    expect(message.body).toMatch(/visibility:\s*hidden/)
    expect(message.body).not.toMatch(/display:\s*none/)
    const shown = edit.filter((rule) => rule.selector.endsWith('+ .ctl-edit-msg'))
    expect(shown.map((rule) => rule.selector).sort()).toEqual(['.ctl-edit-items .ctl-cell:focus + .ctl-edit-msg', '.ctl-edit-items .ctl-cell:hover + .ctl-edit-msg'])
    for (const rule of shown) expect(rule.body).toMatch(/visibility:\s*visible/)
    expect(beats(specificity('.ctl-edit-items .ctl-cell:focus + .ctl-edit-msg'), specificity('.ctl-edit-items .ctl-edit-msg'))).toBe(true)
    // última linha de itens: o balão sobe, para não passar da borda do wrapper rolável (nem aumentar a rolagem)
    const last = edit.find((rule) => rule.selector === '.ctl-edit-items tbody tr.ctl-edit-lastrow .ctl-edit-msg')
    expect(last.body).toMatch(/bottom:\s*100%/)
    expect(last.body).toMatch(/top:\s*auto/)
    expect(beats(specificity(last.selector), specificity('.ctl-edit-items .ctl-edit-msg'))).toBe(true)
  })

  it('os ícones da barra e do relatório de colagem não encolhem em tela estreita', () => {
    for (const selector of ['.ctl-pastebar svg', '.ctl-edit-pastereport svg']) {
      const rule = edit.find((entry) => entry.selector === selector)
      expect(rule?.body).toMatch(/flex:\s*0 0 auto/)
    }
  })

  it('a marca "Digitado" usa só tokens de aviso (sem cor literal) e a Descrição elástica vence o piso do DBCorp', () => {
    const typed = edit.find((rule) => rule.selector.startsWith('.ctl-cell--typed'))
    expect(typed.body).toContain('var(--warning-50)')
    expect(typed.body).toContain('var(--warning-700)')
    const css = read('controle-edit.css')
    expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([])
    const elastic = edit.find((rule) => rule.selector === '.ctl-edit-items.ctl-items-dbcorp td.ctl-desc')
    const dbcorpFloor = read('controle-previsao.css')
    expect(dbcorpFloor).toContain('.ctl-items-dbcorp .ctl-desc {')
    expect(beats(specificity(elastic.selector), specificity('.ctl-items-dbcorp .ctl-desc'))).toBe(true)
  })
})
