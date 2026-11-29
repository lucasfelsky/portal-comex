// As rotas do Controle só abrem para admin (C4.2): lê o App.jsx como TEXTO e confere o ProtectedRoute de cada rota.
// Um mutante que tire o requireRole="admin" de uma delas reprova aqui (o teste das telas só cobre o redirecionamento).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(new URL('../../src/App.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

// Texto do <Route ...> que tem este path, até o fechamento do próprio <Route />.
function routeBlock(path) {
  const start = source.indexOf(`path="${path}"`)
  expect(start, `rota ${path} não encontrada no App.jsx`).toBeGreaterThan(-1)
  const open = source.lastIndexOf('<Route', start)
  const close = source.indexOf('/>', source.indexOf('</ProtectedRoute>', start))
  return source.slice(open, close + 2)
}

describe('rotas do Controle, das Lavações e dos Prazos: só admin', () => {
  for (const [path, component] of [
    ['/controle', 'ControlListPage'],
    ['/controle/:controlId', 'ControlDetailPage'],
    ['/controle/importar', 'ControlImportPage'],
    ['/lavacoes', 'ControlWashesPage'],
    ['/prazos', 'ControlPrazosPage'],
    ['/analises', 'ControlAnalisesPage'],
  ]) {
    it(`${path} usa <ProtectedRoute requireRole="admin"> em volta de ${component}`, () => {
      const block = routeBlock(path)
      expect(block).toMatch(/<ProtectedRoute requireRole="admin">/)
      expect(block).toContain(`<${component} />`)
      expect(block.indexOf('<ProtectedRoute')).toBeLessThan(block.indexOf(`<${component}`))
      expect(block).not.toMatch(/requireRole="(?!admin")/)
    })
  }

  it('o bloco de cada rota termina antes da rota seguinte (a leitura do texto não vaza)', () => {
    for (const path of ['/controle', '/controle/:controlId', '/controle/importar', '/lavacoes', '/prazos', '/analises']) {
      expect((routeBlock(path).match(/<Route/g) ?? []).length).toBe(1)
    }
  })

  it('/controle/importar vem antes de /controle/:controlId', () => {
    expect(source.indexOf('path="/controle/importar"')).toBeLessThan(source.indexOf('path="/controle/:controlId"'))
  })

  it('nenhuma rota /controle* fica fora de um ProtectedRoute admin', () => {
    const paths = [...source.matchAll(/path="(\/controle[^"]*)"/g)].map((match) => match[1])
    expect(paths.sort()).toEqual(['/controle', '/controle/:controlId', '/controle/importar'])
  })

  it('/prazos (C5.5) aparece uma única vez no App.jsx, em lazy, dentro de um ProtectedRoute admin (e nenhuma variante /prazos/* escapa)', () => {
    const paths = [...source.matchAll(/path="(\/prazos[^"]*)"/g)].map((match) => match[1])
    expect(paths).toEqual(['/prazos'])
    expect(routeBlock('/prazos')).toMatch(/<ProtectedRoute requireRole="admin">\s*<ControlPrazosPage \/>\s*<\/ProtectedRoute>/)
    expect(source).toMatch(/const ControlPrazosPage = lazyWithRetry\(\(\) => import\('\.\/features\/controle\/ControlPrazosPage'\)/)
  })

  it('/analises (C8) aparece uma única vez no App.jsx, em lazy, dentro de um ProtectedRoute admin (e nenhuma variante /analises/* escapa)', () => {
    const paths = [...source.matchAll(/path="(\/analis[^"]*)"/g)].map((match) => match[1])
    expect(paths).toEqual(['/analises'])
    expect(routeBlock('/analises')).toMatch(/<ProtectedRoute requireRole="admin">\s*<ControlAnalisesPage \/>\s*<\/ProtectedRoute>/)
    expect(source).toMatch(/const ControlAnalisesPage = lazyWithRetry\(\(\) => import\('\.\/features\/controle\/ControlAnalisesPage'\)/)
  })

  it('/lavacoes aparece uma única vez no App.jsx, dentro de um ProtectedRoute admin (e nenhuma variante /lavacoes/* escapa)', () => {
    const paths = [...source.matchAll(/path="(\/lavac[^"]*)"/g)].map((match) => match[1])
    expect(paths).toEqual(['/lavacoes'])
    expect(routeBlock('/lavacoes')).toMatch(/<ProtectedRoute requireRole="admin">\s*<ControlWashesPage \/>\s*<\/ProtectedRoute>/)
  })
})
