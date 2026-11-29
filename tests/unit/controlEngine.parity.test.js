// Paridade do motor do Controle com a planilha (C2). Repo PUBLICO: este arquivo nao tem nenhum dado real.
// Os dados reais ficam em arquivos locais FORA do repo, apontados por variaveis de ambiente:
//   CONTROLE_PARITY_XLSX      a planilha (193 abas de controle)
//   CONTROLE_PARITY_TARIFFS   tarifas-seed.json (mesmo formato do importador da C1)
//   CONTROLE_PARITY_EXPECTED  lista nominal de divergencias esperadas ([{ sheet, category, reason }])
//   CONTROLE_PARITY_REPORT    (opcional) onde gravar o relatorio de classificacao (JSON)
// Sem XLSX e TARIFFS o teste e PULADO. Console: so contagens (nunca nome de aba, preco ou kg).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import * as XLSX from 'xlsx'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  CONTROL_ENGINE_SHEET_OPTIONS,
  computeControl,
  controlReferenceDate,
  selectControlTariffs,
} from '../../src/features/controle/controlEngine.js'
import { validateControlDraft } from '../../src/features/controle/controlModel.js'
import { isControlSheetName, parseControlSheet } from '../../src/features/controle/controlSheetParser.js'
import { parseTariffSeedFile } from '../../src/features/controle/controlTariffsImport.js'

const ENV = {
  xlsx: process.env.CONTROLE_PARITY_XLSX,
  tariffs: process.env.CONTROLE_PARITY_TARIFFS,
  expected: process.env.CONTROLE_PARITY_EXPECTED,
  report: process.env.CONTROLE_PARITY_REPORT,
}
const enabled = Boolean(ENV.xlsx && ENV.tariffs)
const TOLERANCE = 0.01
const EXPECTED_SHEETS = 193
const KNOWN_CATEGORIES = ['ITAPOA_MINIMUM', 'NVT_MINIMUM', 'IMO_FACTOR', 'MANUAL']
// Campos que as 3 correcoes decididas (minimos e IMO) afetam: a cadeia da armazenagem.
const STORAGE_CHAIN = new Set(['storageBrl', 'storageTotalBrl', 'netKgBrl', 'netKgUsd', 'item.netKgBrl'])

function isInsideRepo(filePath) {
  const rel = relative(resolve(process.cwd()), resolve(filePath))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

describe('paridade: guarda anti-vazamento', () => {
  it('nenhum caminho de dados reais aponta para dentro do repo', () => {
    for (const [name, value] of Object.entries(ENV)) {
      if (!value) continue
      expect(isInsideRepo(value), `arquivo de dados reais dentro do repo (${name})`).toBe(false)
    }
  })
})

// Compara o resultado do motor com os valores da planilha. -> [{ field, expected, got }]
function compare(expected, result) {
  const diffs = []
  const check = (field, exp, got) => {
    if (typeof exp !== 'number') return
    const value = typeof got === 'number' ? got : 0
    if (Math.abs(exp - value) > TOLERANCE + 1e-9) diffs.push({ field, expected: exp, got: typeof got === 'number' ? got : null })
  }
  expected.items.forEach((item, index) => {
    const engine = result.items[index]
    check('item.fobUsd', item.fobUsd, engine?.fobUsd)
    check('item.cfrUsd', item.cfrUsd, engine?.cfrUsd)
    check('item.iiBrl', item.iiBrl, engine?.iiBrl)
    check('item.ipiBrl', item.ipiBrl, engine?.ipiBrl)
    check('item.netKgBrl', item.netKgBrl, engine?.netKgBrl)
  })
  check('ii', expected.ii, result.taxes.ii)
  check('ipi', expected.ipi, result.taxes.ipi)
  check('pis', expected.pis, result.taxes.pis)
  check('cofins', expected.cofins, result.taxes.cofins)
  check('afrmmBrl', expected.afrmmBrl, result.afrmm.brl)
  check('operationalBrl', expected.operationalBrl, result.operational.totalBrl)
  check('storageBrl', expected.storageBrl, result.storage.totalBrl)
  check('brokerBrl', expected.brokerBrl, result.broker.totalBrl)
  check('netKgBrl', expected.netKgBrl, result.totals.netKgBrl)
  check('netKgUsd', expected.netKgUsd, result.totals.netKgUsd)
  check('fobBrl', expected.fobBrl, result.merchandise.fobBrl)
  check('freightBrl', expected.freightBrl, result.merchandise.freightBrl)
  check('insuranceBrl', expected.insuranceBrl, result.operational.insurance.brl)
  check('iofBrl', expected.iofBrl, result.operational.iof ? result.operational.iof.brl : 0)
  check('storageTotalBrl', expected.storageTotalBrl, result.storage.totalBrl)
  check('afrmmTotalBrl', expected.afrmmTotalBrl, result.afrmm.brl)
  check('brokerTotalBrl', expected.brokerTotalBrl, result.broker.totalBrl)
  return diffs
}

function categorize(kind, dangerousGoods) {
  if (kind === 'FCL' || kind === 'CONSOLIDADO') return 'ITAPOA_MINIMUM'
  return dangerousGoods ? 'IMO_FACTOR' : 'NVT_MINIMUM'
}

if (!enabled) {
  describe.skip('paridade com a planilha PULADA: defina CONTROLE_PARITY_XLSX e CONTROLE_PARITY_TARIFFS (arquivos locais, fora do repo)', () => {
    it('pulado', () => {})
  })
} else {
  describe('paridade com a planilha (dados locais)', () => {
    const rows = []
    let tariffEntries = []
    let vigenciaDifferences = 0

    beforeAll(() => {
      const parsedTariffs = parseTariffSeedFile(readFileSync(ENV.tariffs, 'utf8'))
      if (!parsedTariffs.valid) throw new Error(`tarifas locais invalidas (${parsedTariffs.errors.length} problema(s))`)
      tariffEntries = parsedTariffs.entries

      const workbook = XLSX.readFile(ENV.xlsx, { cellFormula: true, cellDates: false })
      for (const sheetName of workbook.SheetNames) {
        if (!isControlSheetName(sheetName)) continue
        const sheet = workbook.Sheets[sheetName]
        const parsed = parseControlSheet({
          sheetName,
          cell: (address) => sheet[address] && { v: sheet[address].v, f: sheet[address].f },
          dateFromSerial: (serial) => XLSX.SSF.parse_date_code(serial),
          tariffDocs: tariffEntries,
        })
        const { control, expected } = parsed
        const portal = compare(expected, computeControl(control, control.tariffs))
        let category = 'EXATA'
        let diffs = []
        if (portal.length > 0) {
          diffs = portal
          const sheetMode = compare(expected, computeControl(control, control.tariffs, CONTROL_ENGINE_SHEET_OPTIONS))
          const onlyStorageChain = portal.every((diff) => STORAGE_CHAIN.has(diff.field))
          category = sheetMode.length === 0 && onlyStorageChain ? categorize(control.kind, control.dangerousGoods) : 'MANUAL'
        }
        // Vigencia pela ETA (informativo): difere do snapshot da aba?
        const selected = selectControlTariffs(tariffEntries, controlReferenceDate(control, null))
        const differs = Object.keys(control.tariffs).some(
          (table) => selected.tariffs[table] && selected.tariffs[table].tariffId !== control.tariffs[table].tariffId
        )
        if (differs) vigenciaDifferences += 1
        rows.push({
          sheet: sheetName,
          category,
          diffs,
          notes: parsed.notes,
          validation: validateControlDraft(control),
          kind: control.kind,
        })
      }

      if (ENV.report) {
        mkdirSync(dirname(resolve(ENV.report)), { recursive: true })
        writeFileSync(
          ENV.report,
          JSON.stringify(
            rows.map(({ sheet, category, diffs, notes, kind }) => ({ sheet, category, kind, diffs, notes })),
            null,
            2
          )
        )
      }
      const counts = {}
      for (const row of rows) counts[row.category] = (counts[row.category] ?? 0) + 1
      console.info(`paridade: ${rows.length} abas`, JSON.stringify(counts), `vigencia-pela-ETA-difere: ${vigenciaDifferences}`)
    }, 120000)

    it(`le exatamente ${EXPECTED_SHEETS} abas de controle`, () => {
      expect(rows).toHaveLength(EXPECTED_SHEETS)
    })

    it('todo controle gerado passa em validateControlDraft', () => {
      const invalid = rows.filter((row) => !row.validation.valid)
      expect(invalid.length, 'abas com controle invalido').toBe(0)
    })

    it('nenhuma tabela do snapshot fica com tariffId nulo (tarifa fora do JSON)', () => {
      const orphans = rows.filter((row) => row.notes.some((note) => note.startsWith('tarifa-fora-das-vigencias')))
      expect(orphans.length, 'abas com tarifa fora das vigencias').toBe(0)
    })

    it('toda divergencia esta na lista nominal, com a categoria certa', () => {
      expect(ENV.expected, 'defina CONTROLE_PARITY_EXPECTED').toBeTruthy()
      const list = JSON.parse(readFileSync(ENV.expected, 'utf8'))
      expect(Array.isArray(list)).toBe(true)
      const bySheet = new Map(list.map((entry) => [entry.sheet, entry]))
      expect(bySheet.size, 'abas repetidas na lista').toBe(list.length)

      const problems = { notListed: 0, wrongCategory: 0, staleEntry: 0, manualWithoutReason: 0, unknownCategory: 0, unknownSheet: 0 }
      const sheetNames = new Set(rows.map((row) => row.sheet))
      for (const entry of list) {
        if (!sheetNames.has(entry.sheet)) problems.unknownSheet += 1
        if (!KNOWN_CATEGORIES.includes(entry.category)) problems.unknownCategory += 1
        if (entry.category === 'MANUAL' && !String(entry.reason ?? '').trim()) problems.manualWithoutReason += 1
      }
      for (const row of rows) {
        const entry = bySheet.get(row.sheet)
        if (row.category === 'EXATA') {
          if (entry) problems.staleEntry += 1
        } else if (!entry) {
          problems.notListed += 1
        } else if (entry.category !== row.category) {
          problems.wrongCategory += 1
        }
      }
      console.info('paridade: lista nominal', JSON.stringify(problems))
      expect(problems).toEqual({ notListed: 0, wrongCategory: 0, staleEntry: 0, manualWithoutReason: 0, unknownCategory: 0, unknownSheet: 0 })
    })
  })
}
