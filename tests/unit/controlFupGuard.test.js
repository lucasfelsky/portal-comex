// Guarda estática da EXCEÇÃO D-2 do Controle (C4.1): só `src/features/controle/fup/` lê as colunas financeiras do FUP
// do DBCorp (MOEDA, PREÇO FOB, PREÇO CFR e PTAX (DI)); o ERP continua cego para elas. Lê o código como TEXTO (sem
// comentários, pelo tokenizador do esbuild, igual à guarda do ERP). A guarda do ERP (`erpReadOnlyGuard.test.js`) e os
// módulos do ERP ficam sem diff; esta guarda é a que vigia a fronteira nova.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { transformWithEsbuild } from 'vite'
import { DBCORP_COLUMNS } from '../../src/features/erp/dbcorpColumns.js'
import { parseDbcorpRows } from '../../src/features/erp/parseDbcorpRows.js'
import { parseFupRows } from '../../src/features/controle/fup/parseFupRows.js'
import { DBCORP_HEADERS, FINANCIAL_SENTINELS, looseRowsToMatrix, makeLooseRow } from '../fixtures/erp/dbcorpSynthetic.js'

const ROOT = process.cwd()
const SRC = path.resolve(ROOT, 'src')
const FUP_DIR = path.resolve(SRC, 'features/controle/fup')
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
const fupFiles = Object.keys(code).filter((name) => name.startsWith('src/features/controle/fup/'))
const erpFiles = Object.keys(code).filter((name) => name.startsWith('src/features/erp/'))

const FINANCIAL_HEADER_LITERALS = ['PREÇO FOB', 'PRECO FOB', 'PREÇO CFR', 'PRECO CFR', 'PTAX (DI)', 'ADI. FRETE', 'PAYMENT TERM', 'VENCIMENTO']
const HEADER_ALLOWED = ['src/features/erp/dbcorpColumns.js', 'src/features/controle/fup/fupColumns.js']

const specifiersOf = (source) => {
  const statics = [...source.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)].map((match) => match[1])
  for (const match of source.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) statics.push(match[1])
  for (const match of source.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) statics.push(match[1])
  const dynamics = [...source.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map((match) => match[1])
  return { statics, dynamics }
}

describe('controlFupGuard - cabeçalhos financeiros', () => {
  it('o texto dos 8 cabeçalhos financeiros só aparece no mapa de colunas do ERP e no de colunas do FUP do Controle', () => {
    const offenders = []
    for (const [name, source] of Object.entries(code)) {
      if (HEADER_ALLOWED.includes(name)) continue
      for (const literal of FINANCIAL_HEADER_LITERALS) {
        if (source.includes(literal)) offenders.push(`${name}: ${literal}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('os dois mapas de colunas existem e citam os cabeçalhos (a guarda não é vazia)', () => {
    for (const name of HEADER_ALLOWED) expect(Object.keys(code)).toContain(name)
    expect(code['src/features/erp/dbcorpColumns.js']).toContain('ADI. FRETE')
    expect(code['src/features/controle/fup/fupColumns.js']).toContain('PREÇO FOB')
  })

  it('as 8 financeiras do ERP continuam com key null e group financial', () => {
    const financial = DBCORP_COLUMNS.filter((column) => column.group === 'financial')
    expect(financial.map((column) => column.header)).toEqual(['MOEDA', 'PREÇO FOB', 'ADI. FRETE', 'PREÇO CFR', 'TOTAL', 'PAYMENT TERM', 'VENCIMENTO', 'PTAX (DI)'])
    for (const column of financial) expect(column.key, column.header).toBeNull()
  })
})

describe('controlFupGuard - sentinelas', () => {
  const rows = [makeLooseRow({ pedido: 9001, poRef: 'ALFA SEA 901-26' }), makeLooseRow({ pedido: 9002, poRef: 'BETA SEA 902-26' })]

  it('o parse do ERP não devolve nenhuma sentinela financeira (matriz com as 8 colunas preenchidas)', () => {
    const matrix = looseRowsToMatrix(rows)
    expect(matrix[1]).toContain(FINANCIAL_SENTINELS.text)
    const text = JSON.stringify(parseDbcorpRows(matrix))
    expect(text).not.toContain(FINANCIAL_SENTINELS.text)
    expect(text).not.toContain(String(FINANCIAL_SENTINELS.number))
    expect(text).not.toContain(FINANCIAL_SENTINELS.date)
  })

  it('o parse do FUP do Controle devolve MOEDA, PREÇO FOB, PREÇO CFR e PTAX (DI) e NÃO devolve ADI. FRETE, TOTAL, PAYMENT TERM nem VENCIMENTO', () => {
    // 1 valor DISTINTO por coluna financeira: dá para dizer qual coluna vazou.
    const distinct = { MOEDA: 'U$', 'PREÇO FOB': 111111.11, 'PREÇO CFR': 222222.22, 'PTAX (DI)': 333333.33, 'ADI. FRETE': 444444.44, TOTAL: 555555.55, 'PAYMENT TERM': 'PAGAMENTO-SENTINELA-1', VENCIMENTO: '01/01/2098' }
    const matrix = looseRowsToMatrix(rows)
    for (const row of matrix.slice(1)) {
      for (const [header, value] of Object.entries(distinct)) row[DBCORP_HEADERS.indexOf(header)] = value
    }
    const result = parseFupRows(matrix)
    const line = result.lines[0]
    expect(line).toMatchObject({ currency: 'USD', priceFob: 111111.11, priceCfr: 222222.22, ptaxDi: 333333.33 })
    const text = JSON.stringify(result)
    for (const leaked of ['444444.44', '555555.55', 'PAGAMENTO-SENTINELA-1', '01/01/2098', '2098-01-01']) expect(text).not.toContain(leaked)
  })

  it('com as sentinelas do ERP: o texto e a data nunca saem; o número só sai nas 3 colunas que o Controle lê', () => {
    const result = parseFupRows(looseRowsToMatrix(rows))
    const text = JSON.stringify(result)
    expect(text).not.toContain(FINANCIAL_SENTINELS.text)
    expect(text).not.toContain(FINANCIAL_SENTINELS.date)
    const withNumber = Object.entries(result.lines[0]).filter(([, value]) => value === FINANCIAL_SENTINELS.number).map(([key]) => key)
    expect(withNumber.sort()).toEqual(['priceCfr', 'priceFob', 'ptaxDi'])
  })
})

describe('controlFupGuard - fronteira do ERP', () => {
  it('src/features/erp/** não cita controle, controlFup nem fup/', () => {
    const offenders = []
    for (const name of erpFiles) {
      const source = code[name]
      if (/controle|controlFup|\bfup\//i.test(source)) offenders.push(name)
    }
    expect(erpFiles.length).toBeGreaterThan(10)
    expect(offenders).toEqual([])
  })

  it('só src/features/controle/** e src/services/controlFupRepository.js importam controle/fup', () => {
    const offenders = []
    for (const [name, source] of Object.entries(code)) {
      if (name.startsWith('src/features/controle/')) continue
      if (name === 'src/services/controlFupRepository.js') continue
      const { statics, dynamics } = specifiersOf(source)
      for (const specifier of [...statics, ...dynamics]) {
        if (/(^|\/)fup(\/|$)/.test(specifier)) offenders.push(`${name}: ${specifier}`)
      }
    }
    expect(offenders).toEqual([])
    const importsFromRepository = specifiersOf(code['src/services/controlFupRepository.js']).statics
    expect(importsFromRepository).toContain('../features/controle/fup/fupPrices')
  })

  it('processes/**, pages/** e erpReferenceRepository.js não citam a coleção, priceFob, priceCfr nem ptaxDi', () => {
    const watched = Object.keys(code).filter(
      (name) => name.startsWith('src/features/processes/') || name.startsWith('src/pages/') || name === 'src/services/erpReferenceRepository.js'
    )
    expect(watched.length).toBeGreaterThan(5)
    const offenders = watched.filter((name) => /controlFupPrices|\bpriceFob\b|\bpriceCfr\b|\bptaxDi\b/.test(code[name]))
    expect(offenders).toEqual([])
  })

  it('nenhum módulo do ERP importa de controle nem do repositório de preços', () => {
    for (const name of erpFiles) {
      const { statics, dynamics } = specifiersOf(code[name])
      for (const specifier of [...statics, ...dynamics]) {
        expect(specifier, name).not.toMatch(/controle|controlFup|\/fup\//)
      }
    }
  })
})

describe('controlFupGuard - fup/ é puro', () => {
  const FORBIDDEN = [
    ['firebase', /\bfirebase\b/],
    ['saveProcess', /\bsaveProcess\b/],
    ['setDoc', /\bsetDoc\b/],
    ['updateDoc', /\bupdateDoc\b/],
    ['addDoc', /\baddDoc\b/],
    ['deleteDoc', /\bdeleteDoc\b/],
    ['writeBatch', /\bwriteBatch\b/],
    ['runTransaction', /\brunTransaction\b/],
    ['httpsCallable', /\bhttpsCallable\b/],
    ['fetch(', /\bfetch\s*\(/],
    ['sendBeacon', /\bsendBeacon\b/],
    ['localStorage', /\blocalStorage\b/],
    ['sessionStorage', /\bsessionStorage\b/],
    ['indexedDB', /\bindexedDB\b/],
    ['dangerouslySetInnerHTML', /\bdangerouslySetInnerHTML\b/],
    ['toISOString/toJSON', /\btoISOString\b|\btoJSON\b/],
    ['XMLHttpRequest', /\bXMLHttpRequest\b/],
    ['WebSocket', /\bWebSocket\b/],
    ['postMessage', /\bpostMessage\b/],
    ['Date.now/new Date', /\bDate\.now\b|\bnew\s+Date\b|\bDate\.parse\b/],
    ['Math.random', /\bMath\.random\b/],
  ]

  it('a pasta tem os 5 módulos esperados', () => {
    expect(fupFiles.map((name) => path.basename(name)).sort()).toEqual(['fupColumns.js', 'fupPrices.js', 'parseFupRows.js', 'readFupWorkbook.js'])
    expect(fs.readdirSync(FUP_DIR).sort()).toEqual(['fupColumns.js', 'fupPrices.js', 'parseFupRows.js', 'readFupWorkbook.js'])
  })

  for (const [label, pattern] of FORBIDDEN) {
    it(`nenhum arquivo de fup/ usa ${label}`, () => {
      const offenders = fupFiles.filter((name) => pattern.test(code[name]))
      expect(offenders).toEqual([])
    })
  }

  it('nenhum especificador importa firebase, services/ nem React', () => {
    for (const name of fupFiles) {
      const { statics, dynamics } = specifiersOf(code[name])
      for (const specifier of [...statics, ...dynamics]) {
        expect(specifier, name).not.toMatch(/firebase|services\/|^react/)
      }
    }
  })

  it('xlsx só entra por import("xlsx") dinâmico, e só em readFupWorkbook.js', () => {
    for (const name of fupFiles) {
      const { statics, dynamics } = specifiersOf(code[name])
      expect(statics, name).not.toContain('xlsx')
      const isReader = name.endsWith('readFupWorkbook.js')
      expect(dynamics.filter((specifier) => specifier === 'xlsx').length, name).toBe(isReader ? 1 : 0)
      const calls = [...code[name].matchAll(/\bimport\s*\(/g)].length
      expect(calls, name).toBe(isReader ? 1 : 0)
    }
  })

  it('sem import.meta, require(, eval( nem Function(', () => {
    for (const name of fupFiles) {
      expect(code[name], name).not.toMatch(/\bimport\.meta\b|\brequire\s*\(|\beval\s*\(|\bFunction\s*\(/)
    }
  })

  it('do ERP, fup/ importa só dbcorpColumns (normalizeDbcorpHeader, findDbcorpHeaderRow), erpText (cleanCell, foldText, digitsOnly, parseErpDate) e readDbcorpWorkbook (inspectZipExpansion)', () => {
    const allowed = {
      'dbcorpColumns.js': ['normalizeDbcorpHeader', 'findDbcorpHeaderRow'],
      'erpText.js': ['cleanCell', 'foldText', 'digitsOnly', 'parseErpDate'],
      'readDbcorpWorkbook.js': ['inspectZipExpansion'],
    }
    const imported = {}
    for (const name of fupFiles) {
      for (const match of code[name].matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
        const specifier = match[2]
        if (!/\/erp\//.test(specifier)) continue
        const file = path.basename(specifier)
        expect(Object.keys(allowed), `${name}: ${specifier}`).toContain(file)
        const names = match[1].split(',').map((part) => part.trim().split(/\s+as\s+/)[0].trim()).filter(Boolean)
        for (const imp of names) expect(allowed[file], `${name}: ${imp} de ${file}`).toContain(imp)
        imported[file] = [...(imported[file] ?? []), ...names]
      }
      // nenhum import de ERP sem chaves (namespace ou default)
      expect(code[name], name).not.toMatch(/import\s+(\*\s+as\s+\w+|\w+)\s+from\s*['"][^'"]*\/erp\//)
    }
    expect(Object.keys(imported).sort()).toEqual(['dbcorpColumns.js', 'erpText.js', 'readDbcorpWorkbook.js'])
  })
})

describe('controlFupGuard - literal da coleção', () => {
  it("'controlFupPrices' só aparece em controlFupRepository.js, firestore.rules e nos testes", () => {
    const scanned = [
      ...walk(SRC),
      ...walk(path.resolve(ROOT, 'scripts')),
      ...(fs.existsSync(path.resolve(ROOT, 'functions/src')) ? walk(path.resolve(ROOT, 'functions/src')) : []),
      ...(fs.existsSync(path.resolve(ROOT, 'functions/index.js')) ? [path.resolve(ROOT, 'functions/index.js')] : []),
    ].filter((file) => /\.(jsx?|cjs|mjs|json|css|html)$/.test(file))
    const hits = scanned.filter((file) => fs.readFileSync(file, 'utf8').includes('controlFupPrices')).map(rel)
    // o repositório cita o nome nos comentários e no código; os demais arquivos de src não citam nem nos comentários
    expect(hits).toEqual(['src/services/controlFupRepository.js'])
    expect(code['src/services/controlFupRepository.js']).toMatch(/['"]controlFupPrices['"]/)
    expect(fs.readFileSync(path.resolve(ROOT, 'firestore.rules'), 'utf8')).toContain('match /controlFupPrices/{docId}')
  })
})
