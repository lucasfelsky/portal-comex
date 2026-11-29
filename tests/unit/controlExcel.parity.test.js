// Paridade da EXPORTAÇÃO do controle (C6.1) com a planilha. Repo PÚBLICO: este arquivo não tem nenhum dado real.
// Os dados reais ficam em arquivos locais FORA do repo, apontados por variáveis de ambiente:
//   CONTROLE_PARITY_XLSX      a planilha (193 abas de controle)
//   CONTROLE_PARITY_TARIFFS   tarifas-seed.json (mesmo formato do importador da C1)
// Sem as duas variáveis o teste é PULADO. Console: só contagens (nunca nome de aba, preço ou kg).
// Para cada aba: parse -> exporta (as 193 num único arquivo) -> lê -> parse de novo. Prova:
//  (a) as 193 abas exportadas dão EXATA na paridade do motor (valores em cache = motor sobre as entradas lidas de volta);
//  (b) o cache bate com a aba original nas abas EXATA da paridade C2 e difere só na cadeia da armazenagem nas ITAPOA/NVT_MINIMUM;
//  (c) as fórmulas dos endereços FIXOS do modelo são as da aba original, exceto a lista fechada abaixo (cada uma com o motivo);
//  (d) recalcular as fórmulas do arquivo (avaliador mínimo) dá o mesmo número do cache: o Excel abrindo não muda nada.
// A zona variável (linhas de custo 9..23, onde a planilha muda a posição do seguro e do IOF de aba para aba) fica fora de (c):
// ela é provada pela ida e volta do parser e pelo recálculo.
import { readFileSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import * as XLSX from 'xlsx'
import { beforeAll, describe, expect, it } from 'vitest'
import { CONTROL_ENGINE_SHEET_OPTIONS, computeControl } from '../../src/features/controle/controlEngine.js'
import { buildControlsWorkbook } from '../../src/features/controle/controlExcel.js'
import { applyImportDecisions, buildImportPreview } from '../../src/features/controle/controlImport.js'
import { buildHistoricControlId } from '../../src/features/controle/controlModel.js'
import { isControlSheetName, parseControlSheet } from '../../src/features/controle/controlSheetParser.js'
import { readControlWorkbook } from '../../src/features/controle/controlWorkbook.js'
import { parseTariffSeedFile } from '../../src/features/controle/controlTariffsImport.js'
import { recalcMismatches } from './controlFormulaEval.js'

const ENV = { xlsx: process.env.CONTROLE_PARITY_XLSX, tariffs: process.env.CONTROLE_PARITY_TARIFFS }
const enabled = Boolean(ENV.xlsx && ENV.tariffs)
const TOLERANCE = 0.01
const EXPECTED_SHEETS = 193
const STORAGE_CHAIN = new Set(['storageBrl', 'storageTotalBrl', 'netKgBrl', 'netKgUsd', 'item.netKgBrl'])

function isInsideRepo(filePath) {
  const rel = relative(resolve(process.cwd()), resolve(filePath))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

describe('paridade da exportação: guarda anti-vazamento', () => {
  it('nenhum caminho de dados reais aponta para dentro do repo', () => {
    for (const [name, value] of Object.entries(ENV)) {
      if (!value) continue
      expect(isInsideRepo(value), `arquivo de dados reais dentro do repo (${name})`).toBe(false)
    }
  })
})

// Compara `expected` (células lidas) com o resultado do motor. -> [{ field }]
function compare(expected, result) {
  const diffs = []
  const check = (field, exp, got) => {
    if (typeof exp !== 'number') return
    const value = typeof got === 'number' ? got : 0
    if (Math.abs(exp - value) > TOLERANCE + 1e-9) diffs.push({ field })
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

// Campos escalares de `expected` comparados entre a aba original e a exportada (nome do campo -> valor).
function flatExpected(expected) {
  const out = {}
  for (const [key, value] of Object.entries(expected)) if (key !== 'items') out[key] = value
  expected.items.forEach((item, index) => {
    for (const key of ['fobUsd', 'cfrUsd', 'iiBrl', 'ipiBrl', 'netKgBrl']) out[`item${index}.${key}`] = item[key]
  })
  return out
}

const normFormula = (f) => String(f ?? '').replace(/\s+/g, '').replace(/\$/g, '').replace(/^=/, '').replace(/_xlfn\./g, '')
// IFS de 2 pares (K/L do modelo) -> IF aninhado: a forma que a exportação escreve (J.2-3), para comparar a função, não o texto.
const asNestedIf = (f) => f.replace(/^IFERROR\(IFS\((V12="FOB",[^,]+,)V12="CFR",(.+)\),""\)$/, (m, a, b) => `IFERROR(IF(${a}IF(V12="CFR",${b},"")),"")`)

// Endereços FIXOS do modelo (fora da zona variável de custos 9..23): comparados aba a aba.
const FIXED_BOTH = ['S8', 'S9', 'S10', 'S11', 'S12', 'S13', 'R16', 'S16', 'T16', 'U16', 'V16', 'W16', 'W15', 'Y2', 'Y3', 'Y4', 'Y5', 'Y6', 'Y7', 'Y8', 'Y9', 'Y11', 'Y13', 'W4', 'W5', 'AB3', 'AB4', 'AC4', 'AD4', 'AB5', 'AC5', 'AD5', 'AC7', 'AB8', 'AC8', 'AD8', 'AD24', 'AB27', 'AD27', 'AD2', 'AF2']
const FIXED_FCL = ['AD28', 'AD29', 'AD30', 'AD33', 'AD35', 'AD40']
const FIXED_LCL = ['AC27', 'AC28', 'AD28', 'AD29', 'AD31', 'AD32', 'AD33', 'AC34', 'AD34', 'AD35', 'AD37', 'AD40', 'AD41', 'AD42', 'AD45', 'AD46', 'AD47']
const ITEM_COLS = ['K', 'L', 'M', 'N', 'O']

// Lista FECHADA de diferenças intencionais de fórmula. -> motivo | null (fora da lista). Só endereços e motivos, sem números.
const EXPLAINED = {
  'tipo-moeda': 'AD2/AF2: o tipo de dado de moeda (#VALUE! no Excel sem o recurso) vira número; AF2 = AD2 (J.2-3)',
  'ifs-matriz': 'K/L: IFS de matriz vira IF aninhado, sem _xlfn (J.2-3)',
  'linhas-vazias': 'K..O das linhas de item vazias: o modelo FCL traz as fórmulas até a linha 40 e as abas LCL não',
  'item-sem-valor': 'O de item sem valor comercial: sem a parcela M/I (K..N ficam vazios)',
  'ab8-ifs': 'AB8: IFS vira IF (mesma função)',
  'ab8-lcl': 'AB8 no LCL: a planilha usa V8 (frete por contêiner), a exportação usa S9 (= V8 x contêineres) para valer com N contêineres',
  w16: 'W16: número (draft.containers) em vez de ROUNDUP(V16/56,0), para o arquivo manter o número de contêineres do Portal',
  w15: 'W15: só existe quando o controle tem ETD e ETA',
  max: 'AD27/AD28: MAX com o mínimo (correções D-4 e P-C2-3 do Portal)',
  'alt-ptax': 'AC5/AC8: a aba apontava para a taxa alternativa AG2 (tabela alternativa AG:AL fica fora do arquivo)',
  'ad29-lcl': 'AD29 (LCL): o modelo traz o valor digitado em AC29 e AD29; a exportação mantém valor nos dois',
  'ad40-lcl': 'AD40 (LCL): a aba tinha o valor digitado; a exportação escreve AC40*AD5 (AFRMM = % do frete)',
  'soma-intervalo': 'SUM com intervalo diferente: a aba tinha mais linhas de packing/custo que o modelo',
}

function explain(layout, addr, fo, fe) {
  const col = addr.replace(/\d+$/, '')
  const row = Number(addr.replace(/\D/g, ''))
  if (addr === 'AD2' || addr === 'AF2') return 'tipo-moeda'
  if (ITEM_COLS.includes(col)) {
    if (fo === '') return 'linhas-vazias'
    if (col === 'O' && fe.endsWith(',"")') && !fe.includes('/I') && fo.includes('/I')) return 'item-sem-valor'
    if (col === 'O' && fo === '') return 'linhas-vazias'
  }
  if (addr === 'AB8') return layout === 'LCL' ? 'ab8-lcl' : 'ab8-ifs'
  if (addr === 'W16') return 'w16'
  if (addr === 'W15') return 'w15'
  if ((addr === 'AD27' || addr === 'AD28') && fe.startsWith('MAX(')) return 'max'
  if ((addr === 'AC5' || addr === 'AC8') && /AG\d/.test(fo)) return 'alt-ptax'
  if (addr === 'AD29' && layout === 'LCL') return 'ad29-lcl'
  if (addr === 'AD40' && layout === 'LCL') return 'ad40-lcl'
  if (fo.startsWith('SUM(') && fe.startsWith('SUM(') && row) return 'soma-intervalo'
  return null
}

if (!enabled) {
  describe.skip('paridade da exportação PULADA: defina CONTROLE_PARITY_XLSX e CONTROLE_PARITY_TARIFFS (arquivos locais, fora do repo)', () => {
    it('pulado', () => {})
  })
} else {
  describe('paridade da exportação com a planilha (dados locais)', () => {
    const rows = []
    const reasonCount = {}
    let unexplained = []
    let formulaCells = 0
    let recalcBad = 0
    let warnings = 0
    let reimport = null
    let exportedBytes = 0

    beforeAll(async () => {
      const parsedTariffs = parseTariffSeedFile(readFileSync(ENV.tariffs, 'utf8'))
      if (!parsedTariffs.valid) throw new Error(`tarifas locais invalidas (${parsedTariffs.errors.length} problema(s))`)
      const tariffDocs = parsedTariffs.entries
      const workbook = XLSX.read(readFileSync(ENV.xlsx), { type: 'buffer', cellFormula: true, cellDates: false })
      const reader = (sheet) => (address) => sheet[address] && { v: sheet[address].v, f: sheet[address].f }
      const dateFromSerial = (serial) => XLSX.SSF.parse_date_code(serial)

      const originals = []
      for (const sheetName of workbook.SheetNames) {
        if (!isControlSheetName(sheetName)) continue
        const sheet = workbook.Sheets[sheetName]
        originals.push({ sheetName, sheet, parsed: parseControlSheet({ sheetName, cell: reader(sheet), dateFromSerial, tariffDocs }) })
      }

      const report = []
      const controls = originals.map(({ parsed }) => ({ ...parsed.control, id: parsed.id, revision: 1 }))
      const bytes = await buildControlsWorkbook(controls, { exportedAtKey: '2026-11-28', report })
      exportedBytes = bytes.length
      const exported = XLSX.read(bytes, { type: 'array', cellFormula: true, cellDates: false })

      // (e) as 193 abas num arquivo só passam pelo leitor da C4 e a importação não cria nada: todas "já existiam"
      const read = await readControlWorkbook(bytes)
      const existingIds = new Set(originals.map(({ parsed }) => parsed.id))
      const preview = buildImportPreview({ sheets: read.sheets, processes: [], existingIds, tariffDocs })
      const applied = applyImportDecisions(preview, {})
      reimport = { sheets: read.meta.controlCount, ...applied.counts, pending: applied.pending.length, hist: originals.every(({ sheetName }) => existingIds.has(buildHistoricControlId(sheetName))) }

      originals.forEach((original, index) => {
        const name = report[index].name
        warnings += report[index].warnings.length
        const exSheet = exported.Sheets[name]
        const back = parseControlSheet({ sheetName: name, cell: reader(exSheet), dateFromSerial, tariffDocs })
        const layout = back.layout

        // (a) EXATA no arquivo exportado (motor padrão, entradas lidas de volta)
        const exportedDiffs = compare(back.expected, computeControl(back.control, back.control.tariffs))

        // (b) cache x aba original
        const { control, expected } = original.parsed
        const portal = compare(expected, computeControl(control, control.tariffs))
        let category = 'EXATA'
        if (portal.length > 0) {
          const sheetMode = compare(expected, computeControl(control, control.tariffs, CONTROL_ENGINE_SHEET_OPTIONS))
          category = sheetMode.length === 0 && portal.every((diff) => STORAGE_CHAIN.has(diff.field)) ? 'MINIMO' : 'MANUAL'
        }
        const exp1 = flatExpected(expected)
        const exp2 = flatExpected(back.expected)
        const cacheDiffs = []
        for (const [field, value] of Object.entries(exp1)) {
          if (typeof value !== 'number') continue
          const other = typeof exp2[field] === 'number' ? exp2[field] : 0
          if (Math.abs(value - other) > TOLERANCE + 1e-9) cacheDiffs.push(field.replace(/^item\d+\./, 'item.'))
        }

        // (c) fórmulas dos endereços fixos
        const addrs = [...FIXED_BOTH, ...(layout === 'LCL' ? FIXED_LCL : FIXED_FCL)]
        for (const col of ITEM_COLS) for (let r = 2; r <= 40; r += 1) addrs.push(`${col}${r}`)
        const outside = []
        for (const addr of addrs) {
          const fo = asNestedIf(normFormula(original.sheet[addr]?.f))
          const fe = asNestedIf(normFormula(exSheet[addr]?.f))
          if (fo === fe) {
            if (fo) formulaCells += 1
            continue
          }
          const reason = explain(layout, addr, fo, fe)
          if (reason) reasonCount[reason] = (reasonCount[reason] ?? 0) + 1
          else outside.push(`${layout} ${addr.replace(/^([KLMNO])\d+$/, '$1#')}`)
        }

        // (d) recálculo
        const mismatches = recalcMismatches(exSheet)
        if (mismatches.length > 0) recalcBad += 1

        rows.push({ category, exportedDiffs: exportedDiffs.length, cacheDiffs, outside, recalc: mismatches.length })
      })
      unexplained = rows.flatMap((row) => row.outside)
      // eslint-disable-next-line no-console
      console.log(
        `paridade da exportação: exportadas ${rows.length} · EXATA ${rows.filter((row) => row.exportedDiffs === 0).length} · fórmulas fora da lista ${unexplained.length} · ` +
          `recálculo diferente ${recalcBad} · avisos ${warnings} · reimportação ${JSON.stringify(reimport)} · fórmulas iguais conferidas ${formulaCells} · categorias ${JSON.stringify(
            rows.reduce((acc, row) => ({ ...acc, [row.category]: (acc[row.category] ?? 0) + 1 }), {})
          )} · diferenças explicadas ${JSON.stringify(reasonCount)}`
      )
    }, 600000)

    it(`exporta as ${EXPECTED_SHEETS} abas de controle`, () => {
      expect(rows).toHaveLength(EXPECTED_SHEETS)
    })

    it('(a) 193/193 EXATA no arquivo exportado (motor sobre as entradas lidas de volta = cache)', () => {
      expect(rows.filter((row) => row.exportedDiffs > 0)).toHaveLength(0)
    })

    it('(b) o cache bate com a aba original nas abas EXATA e só a cadeia da armazenagem difere nas de mínimo', () => {
      const exata = rows.filter((row) => row.category === 'EXATA')
      expect(exata.length).toBeGreaterThan(0)
      expect(exata.filter((row) => row.cacheDiffs.length > 0)).toHaveLength(0)
      const minimo = rows.filter((row) => row.category === 'MINIMO')
      for (const row of minimo) expect(row.cacheDiffs.every((field) => STORAGE_CHAIN.has(field))).toBe(true)
    })

    it('(c) as fórmulas dos endereços fixos são as da aba original, exceto a lista fechada (cada diferença com motivo)', () => {
      expect(unexplained).toEqual([])
      expect(formulaCells).toBeGreaterThan(1000)
      for (const reason of Object.keys(reasonCount)) expect(Object.keys(EXPLAINED), reason).toContain(reason)
    })

    it('(d) recalcular as fórmulas do arquivo dá o mesmo número do cache nas 193 abas', () => {
      expect(recalcBad).toBe(0)
    })

    it('(e) reimportar o arquivo exportado (193 abas) pela leitura da C4: 0 a criar, 193 já existiam, sem pendência', () => {
      expect(reimport).toMatchObject({ sheets: EXPECTED_SHEETS, create: 0, alreadyImported: EXPECTED_SHEETS, errors: 0, pending: 0, hist: true })
      expect(exportedBytes).toBeLessThan(10 * 1024 * 1024)
    })

    it('nenhuma aba real exigiu aviso de limite (13 linhas de custo, 199 itens, 43 linhas de packing, IMO no LCL)', () => {
      expect(warnings).toBe(0)
    })
  })
}
