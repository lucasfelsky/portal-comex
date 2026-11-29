// A lavagem automática (C5.3) é ligada em ProcessesPage.jsx por um `import()` dinâmico DEPOIS do `saveProcess`, dentro de
// `handleSaveProcess` (que só roda para admin). Lê o código como TEXTO: assim `tests/ui/ProcessesPage.test.jsx` (mock fechado,
// guardado também pela guarda do ERP) não precisa mudar. Mutante que mova o `import()` para antes do save, para fora do
// ramo admin, ou o torne estático reprova aqui.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = readFileSync(resolve(process.cwd(), 'src/pages/ProcessesPage.jsx'), 'utf8').replace(/\r\n/g, '\n')
const SPECIFIER = "import('../features/controle/washSync')"

const start = source.indexOf('async function handleSaveProcess()')
const end = source.indexOf('\n  }\n', source.indexOf('} finally {', start)) + 4
const body = source.slice(start, end)

describe('ProcessesPage: ligação da lavagem automática', () => {
  it('handleSaveProcess existe e só roda para admin (guarda logo na abertura)', () => {
    expect(start).toBeGreaterThan(-1)
    expect(body.startsWith('async function handleSaveProcess() {\n    if (!isAdmin) return\n')).toBe(true)
  })

  it('o import() dinâmico de washSync aparece uma única vez no arquivo, dentro de handleSaveProcess', () => {
    expect(source.split(SPECIFIER)).toHaveLength(2)
    expect(body).toContain(SPECIFIER)
  })

  it('nenhum import estático (nem outro dinâmico) puxa washSync, controlWashes ou o repositório de lavações', () => {
    expect(source).not.toMatch(/^\s*import\s[^\n]*(washSync|controlWashes)/m)
    expect(source).not.toMatch(/from\s+['"][^'"]*(washSync|controlWashes)/)
    expect(source.match(/washSync/g)).toHaveLength(1)
    expect(source).not.toMatch(/controlWashes/)
  })

  it('vem DEPOIS do saveProcess e ANTES do refresh e do catch (o save não espera a lavação)', () => {
    const save = body.indexOf('await saveProcess(payload, profile)')
    const link = body.indexOf(SPECIFIER)
    const refresh = body.indexOf('await refreshProcesses(saved.id)')
    const catchSave = body.indexOf('} catch (saveError)')
    expect(save).toBeGreaterThan(-1)
    expect(link).toBeGreaterThan(save)
    expect(refresh).toBeGreaterThan(link)
    expect(catchSave).toBeGreaterThan(refresh)
    // o import() não é aguardado (nem `await import(`, nem `return import(`)
    expect(body).not.toMatch(/(await|return)\s+import\(/)
  })

  it('repassa o processo de antes, o salvo e o admin; o catch avisa com toast.warning e a mensagem manda abrir Lavações', () => {
    const chain = body.slice(body.indexOf(SPECIFIER), body.indexOf('await refreshProcesses(saved.id)'))
    expect(chain).toContain('runWashSyncAfterProcessSave({ before: selectedProcess, after: saved, actor: profile })')
    expect(chain).toMatch(/\.catch\(\(\) => toast\.warning\(\s*'Processo salvo, mas a lavação do contêiner não foi registrada\. Ela será refeita ao abrir Lavações\.'/)
    expect(chain).toMatch(/toast\.success\('Lavação do contêiner registrada/)
  })

  it('só handleSaveProcess grava o processo com saveProcess(payload...) antes do import (nenhum outro ponto dispara a lavagem)', () => {
    const outside = source.slice(0, start) + source.slice(end)
    expect(outside).not.toContain(SPECIFIER)
  })
})
