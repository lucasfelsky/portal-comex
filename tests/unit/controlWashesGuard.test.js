// Guarda estática das lavagens do Controle (C5.1): o nome da coleção só aparece no repositório, o modelo é puro, a
// coleção nunca é apagada pelo cliente e o ERP e os processos não a enxergam. Lê o código como TEXTO (sem comentários,
// pelo tokenizador do esbuild), no mesmo padrão de `controlFupGuard.test.js`.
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
  const { code } = await transformWithEsbuild(raw, file, {
    loader: file.endsWith('.jsx') ? 'jsx' : 'js',
    jsx: 'preserve',
    legalComments: 'none',
    charset: 'utf8',
  })
  return code
}

const sourceFiles = walk(SRC).filter((file) => /\.jsx?$/.test(file))
const code = Object.fromEntries(
  await Promise.all(sourceFiles.map(async (file) => [rel(file), await stripComments(fs.readFileSync(file, 'utf8'), file)]))
)

const MODEL = 'src/features/controle/controlWashes.js'
const REPOSITORY = 'src/services/controlWashesRepository.js'
const specifiersOf = (source) => {
  const statics = [...source.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)].map((match) => match[1])
  for (const match of source.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) statics.push(match[1])
  const dynamics = [...source.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map((match) => match[1])
  return { statics, dynamics }
}

describe('controlWashesGuard - literal da coleção', () => {
  it("'controlWashes' como nome de coleção só aparece em controlWashesRepository.js (código) e firestore.rules", () => {
    const scanned = [
      ...walk(SRC),
      ...walk(path.resolve(ROOT, 'scripts')),
      ...(fs.existsSync(path.resolve(ROOT, 'functions/src')) ? walk(path.resolve(ROOT, 'functions/src')) : []),
      ...(fs.existsSync(path.resolve(ROOT, 'functions/index.js')) ? [path.resolve(ROOT, 'functions/index.js')] : []),
    ].filter((file) => /\.(jsx?|cjs|mjs|json|css|html)$/.test(file))
    // Nome entre aspas ou seguido de "/" depois de aspas ('controlWashes', 'controlWashes/<id>'); o caminho de import
    // `./controlWashes` (o módulo do modelo) não conta.
    const asCollection = /['"`]controlWashes(['"`/])/
    const hits = scanned.filter((file) => asCollection.test(fs.readFileSync(file, 'utf8'))).map(rel)
    expect(hits).toEqual([REPOSITORY])
    expect(code[REPOSITORY]).toMatch(/COLLECTION_ID = ['"]controlWashes['"]/)
    const rules = fs.readFileSync(path.resolve(ROOT, 'firestore.rules'), 'utf8')
    expect(rules).toContain('match /controlWashes/{washId}')
  })

  it('o repositório exporta as 5 operações e a lista de campos alteráveis (a única que apaga é deleteControlWash, em transação)', () => {
    const exported = [...code[REPOSITORY].matchAll(/export\s+(?:async\s+)?(?:function|const)\s+(\w+)/g)].map((match) => match[1])
    expect(exported.sort()).toEqual(
      [
        'CONTROL_WASH_INVALID_CODE',
        'CONTROL_WASH_INVALID_PATCH_CODE',
        'CONTROL_WASH_NOT_FOUND_CODE',
        'CONTROL_WASH_PATCH_FIELDS',
        'CONTROL_WASH_REVISION_CONFLICT_CODE',
        'createControlWashes',
        'deleteControlWash',
        'generateManualWashId',
        'listControlWashes',
        'listControlWashesByProcess',
        'updateControlWash',
      ].sort()
    )
  })
})

describe('controlWashesGuard - o cliente só apaga por transação (deleteControlWash) e nunca escuta a coleção', () => {
  const FORBIDDEN = [
    ['deleteDoc', /\bdeleteDoc\b/],
    ['writeBatch', /\bwriteBatch\b/],
    ['addDoc', /\baddDoc\b/],
    ['updateDoc', /\bupdateDoc\b/],
    ['setDoc', /\bsetDoc\b/],
    ['onSnapshot', /\bonSnapshot\b/],
    ['deleteField', /\bdeleteField\b/],
    ['{ merge', /\bmerge\s*:/],
  ]
  for (const [label, pattern] of FORBIDDEN) {
    it(`o repositório não usa ${label} (só transação com doc inteiro; o delete vai por transaction.delete, só admin nas rules)`, () => {
      expect(code[REPOSITORY]).not.toMatch(pattern)
    })
  }

  it('o repositório importa de firebase/firestore/lite (nunca do pacote completo)', () => {
    const { statics } = specifiersOf(code[REPOSITORY])
    expect(statics.filter((specifier) => specifier.startsWith('firebase/'))).toEqual(['firebase/firestore/lite'])
  })

  it('só o repositório importa o modelo com Firestore; o modelo não importa nada de Firebase, React, xlsx nem services', () => {
    const { statics, dynamics } = specifiersOf(code[MODEL])
    for (const specifier of [...statics, ...dynamics]) expect(specifier).not.toMatch(/firebase|^react|xlsx|services\//)
  })
})

describe('controlWashesGuard - o modelo é puro', () => {
  const FORBIDDEN = [
    ['firebase', /\bfirebase\b/],
    ['setDoc', /\bsetDoc\b/],
    ['runTransaction', /\brunTransaction\b/],
    ['fetch(', /\bfetch\s*\(/],
    ['localStorage', /\blocalStorage\b/],
    ['sessionStorage', /\bsessionStorage\b/],
    ['dangerouslySetInnerHTML', /\bdangerouslySetInnerHTML\b/],
    ['toISOString/toJSON', /\btoISOString\b|\btoJSON\b/],
    ['Date.now/new Date/Date.parse', /\bDate\.now\b|\bnew\s+Date\b|\bDate\.parse\b/],
    ['Math.random', /\bMath\.random\b/],
    ['import.meta/require/eval/Function', /\bimport\.meta\b|\brequire\s*\(|\beval\s*\(|\bFunction\s*\(/],
  ]
  for (const [label, pattern] of FORBIDDEN) {
    it(`controlWashes.js não usa ${label}`, () => {
      expect(code[MODEL]).not.toMatch(pattern)
    })
  }

  it('controlWashes.js só importa processStatus (normalizeComparableText) e controlTariffs (isValidDateKey)', () => {
    expect(specifiersOf(code[MODEL]).statics.sort()).toEqual(['../processes/processStatus', './controlTariffs'])
    expect(specifiersOf(code[MODEL]).dynamics).toEqual([])
  })
})

describe('controlWashesGuard - fronteiras do ERP e dos processos', () => {
  it('src/features/erp/** e os módulos de processos não citam lavagem nem importam o modelo ou o repositório', () => {
    const watched = Object.keys(code).filter(
      (name) =>
        name.startsWith('src/features/erp/') ||
        name.startsWith('src/features/processes/') ||
        name === 'src/services/processesRepository.js' ||
        name === 'src/services/erpReferenceRepository.js'
    )
    expect(watched.filter((name) => name.startsWith('src/features/erp/')).length).toBeGreaterThan(10)
    expect(watched.filter((name) => name.startsWith('src/features/processes/')).length).toBeGreaterThan(5)
    const offenders = watched.filter((name) => /controlWash|ControlWash/.test(code[name]))
    expect(offenders).toEqual([])
  })

  it('o repositório não importa nada do ERP nem de processos (só o modelo do Controle e a auditoria)', () => {
    const { statics } = specifiersOf(code[REPOSITORY])
    expect(statics.filter((specifier) => /erp|processes|processesRepository/.test(specifier))).toEqual([])
    expect(statics).toContain('../features/controle/controlWashes')
    expect(statics).toContain('./auditRepository')
  })
})
