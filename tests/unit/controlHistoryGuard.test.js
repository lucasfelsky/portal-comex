// Guarda estática do histórico do Controle (C9), lendo o código como TEXTO (sem comentários, pelo tokenizador do esbuild), no padrão de
// controlWashesGuard.test.js: o nome da coleção só aparece no repositório e nas rules; só controlsRepository grava `controlHistory`
// (sem deleteDoc nem escrita fora da transação); e TODA gravação de controle passa pelo caminho que registra o histórico.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { transformWithEsbuild } from 'vite'

const ROOT = process.cwd()
const SRC = path.resolve(ROOT, 'src')
const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/')

function walk(dir) {
  const found = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) found.push(...walk(full))
    else found.push(full)
  }
  return found
}

async function stripComments(raw, file) {
  const { code } = await transformWithEsbuild(raw, file, { loader: file.endsWith('.jsx') ? 'jsx' : 'js', jsx: 'preserve', legalComments: 'none', charset: 'utf8' })
  return code
}

const sourceFiles = walk(SRC).filter((file) => /\.jsx?$/.test(file))
const code = Object.fromEntries(await Promise.all(sourceFiles.map(async (file) => [rel(file), await stripComments(fs.readFileSync(file, 'utf8'), file)])))

const REPOSITORY = 'src/services/controlsRepository.js'
const MODEL = 'src/features/controle/controlHistory.js'
const filesWith = (pattern, except = []) => Object.entries(code).filter(([file, source]) => !except.includes(file) && pattern.test(source)).map(([file]) => file)

describe('controlHistoryGuard - literal da coleção', () => {
  it("'controlHistory' como nome de coleção só aparece em controlsRepository.js (código) e firestore.rules", () => {
    expect(filesWith(/['"`]controlHistory['"`]/, [REPOSITORY])).toEqual([])
    expect(code[REPOSITORY]).toMatch(/HISTORY_COLLECTION_ID\s*=\s*['"]controlHistory['"]/)
    const withPath = filesWith(/controlHistory\//, [REPOSITORY])
    expect(withPath).toEqual([])
  })

  it('a coleção é citada fora de src só nas rules (e nos testes/scripts de apoio)', () => {
    const rules = fs.readFileSync(path.resolve(ROOT, 'firestore.rules'), 'utf8')
    expect(rules).toMatch(/match\s+\/controlHistory\//)
    for (const dir of ['functions', 'scripts']) {
      const base = path.resolve(ROOT, dir)
      if (!fs.existsSync(base)) continue
      const hits = walk(base)
        .filter((file) => /\.(c?js|mjs|jsx?)$/.test(file) && !file.includes('node_modules'))
        .filter((file) => /controlHistory/.test(fs.readFileSync(file, 'utf8')))
      expect(hits.map(rel)).toEqual([])
    }
  })
})

describe('controlHistoryGuard - só o repositório grava, só por transação, nunca apaga', () => {
  const repository = code[REPOSITORY]

  it('o repositório não importa deleteDoc, setDoc, updateDoc, addDoc nem writeBatch: toda escrita é transaction.set', () => {
    const imports = repository.match(/import\s*\{([^}]*)\}\s*from\s*['"]firebase\/firestore\/lite['"]/)[1]
    for (const name of ['deleteDoc', 'setDoc', 'updateDoc', 'addDoc', 'writeBatch']) expect(imports).not.toMatch(new RegExp(`\\b${name}\\b`))
    expect(repository).not.toMatch(/\bdeleteDoc\b|\bupdateDoc\b|\bsetDoc\b|\baddDoc\b|\bwriteBatch\b|transaction\.(update|delete)\s*\(/)
  })

  it('nenhum outro arquivo do app escreve em controles ou no histórico (nem importa escrita do Firestore junto de "controls")', () => {
    const offenders = filesWith(/['"`]controls['"`]/, [REPOSITORY]).filter((file) => /\b(setDoc|updateDoc|deleteDoc|addDoc|writeBatch|runTransaction)\b/.test(code[file]))
    expect(offenders).toEqual([])
    expect(filesWith(/['"`]controls['"`]/, [REPOSITORY]).filter((file) => !file.startsWith('src/services/') || /controlsRepository/.test(file))).toEqual(
      filesWith(/['"`]controls['"`]/, [REPOSITORY]).filter((file) => !file.startsWith('src/services/'))
    )
  })

  it('nenhum arquivo fora do repositório importa funções de escrita do Firestore junto do módulo do histórico', () => {
    for (const file of filesWith(/controlHistory['"]/, [REPOSITORY])) expect(code[file], file).not.toMatch(/firebase\/firestore/)
  })

  it('o módulo do histórico é puro (sem React, Firestore, serviços)', () => {
    expect(code[MODEL]).not.toMatch(/from\s*['"](react|firebase)/)
    expect(code[MODEL]).not.toMatch(/\/services\//)
  })
})

describe('controlHistoryGuard - TODA gravação de controle registra o histórico', () => {
  const repository = code[REPOSITORY]
  const exportedWriters = [...repository.matchAll(/export async function (update\w+|create\w+|link\w+)\s*\(/g)].map((match) => match[1])

  function bodyOf(name) {
    const start = repository.indexOf(`export async function ${name}(`)
    const next = repository.indexOf('\nexport ', start + 10)
    return repository.slice(start, next === -1 ? undefined : next)
  }

  it('as 8 funções públicas de escrita existem (se surgir uma nova, este teste obriga a decidir o histórico dela)', () => {
    expect(exportedWriters.sort()).toEqual([
      'createControlFromProcess',
      'createImportedControls',
      'createPrevisionControl',
      'linkPrevisionToProcess',
      'updateControl',
      'updateControlDeadlines',
      'updateControlEdits',
      'updateControlPtax',
    ])
  })

  it('cada uma passa por writeControlUpdate (que grava o registro) ou grava o próprio registro na transação', () => {
    for (const name of exportedWriters) {
      const body = bodyOf(name)
      const viaCommon = /writeControlUpdate\(/.test(body)
      const own = /HISTORY_COLLECTION_ID/.test(body) || /histories\.get\(/.test(body)
      expect(viaCommon || own, name).toBe(true)
    }
  })

  it('todo transaction.set de controle (6 pontos de escrita) tem o seu transaction.set do histórico', () => {
    const sets = [...repository.matchAll(/transaction\.set\(([^\n]*)/g)].map((match) => match[1])
    const historySets = sets.filter((line) => /HISTORY_COLLECTION_ID/.test(line))
    const controlSets = sets.filter((line) => !/HISTORY_COLLECTION_ID/.test(line))
    expect(controlSets).toHaveLength(6)
    expect(historySets).toHaveLength(6)
  })

  it('o vínculo grava, na MESMA transação, os 2 controles (o do processo e a Previsão) e os 2 registros, depois de ler os 2 docs', () => {
    const body = bodyOf('linkPrevisionToProcess')
    const transaction = body.slice(body.indexOf('runTransaction('))
    const sets = [...transaction.matchAll(/transaction\.set\(([^\n]*)/g)].map((match) => match[1])
    expect(sets).toHaveLength(4)
    expect(sets.map((line) => /HISTORY_COLLECTION_ID/.test(line))).toEqual([false, true, false, true])
    expect(transaction.lastIndexOf('transaction.get(')).toBeLessThan(transaction.indexOf('transaction.set('))
    expect(transaction.indexOf('buildHistoryOrThrow(')).toBeLessThan(transaction.indexOf('transaction.set('))
    expect([...transaction.matchAll(/buildHistoryOrThrow\(/g)]).toHaveLength(2)
  })

  it('o registro é montado e validado ANTES de transaction.set (buildHistoryOrThrow vem antes de cada set de controle)', () => {
    const updateBlock = repository.slice(repository.indexOf('async function writeControlUpdate'))
    expect(updateBlock.indexOf('buildHistoryOrThrow(')).toBeGreaterThan(-1)
    expect(updateBlock.indexOf('buildHistoryOrThrow(')).toBeLessThan(updateBlock.indexOf('transaction.set(ref, next)'))
    expect(repository).toMatch(/validateHistoryEntry\(entry\)/)
  })
})
