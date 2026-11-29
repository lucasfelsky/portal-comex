// Avaliador MÍNIMO de fórmulas (só para os testes da C6): reproduz o recálculo do Excel nas fórmulas que a exportação escreve
// (+ - * /, comparações, strings, SUM, MAX, IF, IFERROR, ROUNDUP, referências, intervalos e colunas inteiras). Não é um arquivo de teste
// (não casa com *.test.*). `sheet` = aba lida com `xlsx` (cellFormula: true).

const ERR = (code) => ({ error: code })
const isErr = (value) => value !== null && typeof value === 'object' && 'error' in value

function tokenize(text) {
  const tokens = []
  const re = /\s*(?:(\d+\.?\d*(?:[eE][-+]?\d+)?)|("(?:[^"]|"")*")|(\$?[A-Z]+\$?\d+:\$?[A-Z]+\$?\d+)|(\$?[A-Z]+:\$?[A-Z]+)|(\$?[A-Z]+\$?\d+)|([A-Z]+)(?=\()|(<>|<=|>=|[-+*/(),=<>]))/y
  let pos = 0
  while (pos < text.length) {
    re.lastIndex = pos
    const m = re.exec(text)
    if (!m) throw new Error(`fórmula não suportada em "${text.slice(pos)}": ${text}`)
    pos = re.lastIndex
    if (m[1] !== undefined) tokens.push({ k: 'num', v: Number(m[1]) })
    else if (m[2] !== undefined) tokens.push({ k: 'str', v: m[2].slice(1, -1).replace(/""/g, '"') })
    else if (m[3] !== undefined) tokens.push({ k: 'range', v: m[3].replace(/\$/g, '') })
    else if (m[4] !== undefined) tokens.push({ k: 'col', v: m[4].replace(/\$/g, '') })
    else if (m[5] !== undefined) tokens.push({ k: 'ref', v: m[5].replace(/\$/g, '') })
    else if (m[6] !== undefined) tokens.push({ k: 'fn', v: m[6] })
    else tokens.push({ k: 'op', v: m[7] })
  }
  return tokens
}

const colNum = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0)
const colName = (n) => {
  let out = ''
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) out = String.fromCharCode(65 + ((x - 1) % 26)) + out
  return out
}

export function createEvaluator(sheet) {
  const memo = new Map()
  const busy = new Set()

  function cellValue(addr) {
    if (memo.has(addr)) return memo.get(addr)
    const cell = sheet[addr]
    if (!cell) return null
    let value
    if (cell.f) {
      if (busy.has(addr)) return ERR('#CYCLE!')
      busy.add(addr)
      try {
        value = evaluate(cell.f)
      } finally {
        busy.delete(addr)
      }
    } else if (cell.t === 'e') value = ERR(String(cell.w ?? cell.v))
    else value = cell.v
    memo.set(addr, value)
    return value
  }

  function rangeValues(from, to) {
    const a = /^([A-Z]+)(\d+)$/.exec(from)
    const b = /^([A-Z]+)(\d+)$/.exec(to)
    const out = []
    for (let r = Number(a[2]); r <= Number(b[2]); r += 1) for (let c = colNum(a[1]); c <= colNum(b[1]); c += 1) out.push(cellValue(`${colName(c)}${r}`))
    return out
  }

  function columnValues(letters) {
    const [from, to] = letters.split(':')
    const out = []
    const lastRow = Number(/!ref/.test('') ? 0 : (sheet['!ref'] ? sheet['!ref'].split(':')[1].replace(/\D/g, '') : 0))
    for (let r = 1; r <= lastRow; r += 1) for (let c = colNum(from); c <= colNum(to); c += 1) out.push(cellValue(`${colName(c)}${r}`))
    return out
  }

  function evaluate(formula) {
    const tokens = tokenize(formula)
    let i = 0
    const peek = () => tokens[i]
    const take = () => tokens[i++]
    const isOp = (v) => peek()?.k === 'op' && peek().v === v
    const num = (value) => {
      if (isErr(value)) return value
      if (value === null || value === undefined) return 0
      if (typeof value === 'number') return value
      if (typeof value === 'boolean') return value ? 1 : 0
      return ERR('#VALUE!')
    }

    function parseComparison() {
      const left = parseAdditive()
      if (peek()?.k === 'op' && ['=', '<>', '<', '>', '<=', '>='].includes(peek().v)) {
        const op = take().v
        const right = parseAdditive()
        if (isErr(left)) return left
        if (isErr(right)) return right
        const a = left === null ? (typeof right === 'string' ? '' : 0) : left
        const b = right === null ? (typeof left === 'string' ? '' : 0) : right
        return { '=': a === b, '<>': a !== b, '<': a < b, '>': a > b, '<=': a <= b, '>=': a >= b }[op]
      }
      return left
    }
    function parseAdditive() {
      let left = parseTerm()
      while (isOp('+') || isOp('-')) {
        const op = take().v
        const right = parseTerm()
        const a = num(left)
        const b = num(right)
        if (isErr(a)) left = a
        else if (isErr(b)) left = b
        else left = op === '+' ? a + b : a - b
      }
      return left
    }
    function parseTerm() {
      let left = parseUnary()
      while (isOp('*') || isOp('/')) {
        const op = take().v
        const right = parseUnary()
        const a = num(left)
        const b = num(right)
        if (isErr(a)) left = a
        else if (isErr(b)) left = b
        else if (op === '*') left = a * b
        else left = b === 0 ? ERR('#DIV/0!') : a / b
      }
      return left
    }
    function parseUnary() {
      if (isOp('-')) {
        take()
        const value = num(parseUnary())
        return isErr(value) ? value : -value
      }
      return parsePrimary()
    }
    function parseArgs() {
      const args = []
      if (isOp(')')) return args
      for (;;) {
        args.push(parseArg())
        if (isOp(',')) take()
        else break
      }
      return args
    }
    // argumento: intervalo (lista) ou expressão (valor); IF/IFERROR avaliam na ordem normal (sem curto-circuito: sem efeito colateral)
    function parseArg() {
      const t = peek()
      if (t.k === 'range' && (tokens[i + 1]?.k === 'op' && [',', ')'].includes(tokens[i + 1].v))) {
        take()
        const [from, to] = t.v.split(':')
        return { list: rangeValues(from, to) }
      }
      if (t.k === 'col' && (tokens[i + 1]?.k === 'op' && [',', ')'].includes(tokens[i + 1].v))) {
        take()
        return { list: columnValues(t.v) }
      }
      return parseComparison()
    }
    function parsePrimary() {
      const t = take()
      if (!t) throw new Error(`fórmula incompleta: ${formula}`)
      if (t.k === 'num') return t.v
      if (t.k === 'str') return t.v
      if (t.k === 'ref') return cellValue(t.v)
      if (t.k === 'op' && t.v === '(') {
        const value = parseComparison()
        take() // ')'
        return value
      }
      if (t.k === 'fn') {
        take() // '('
        const args = parseArgs()
        take() // ')'
        return callFn(t.v, args)
      }
      throw new Error(`token inesperado ${t.k} ${t.v} em ${formula}`)
    }
    function flat(args) {
      return args.flatMap((arg) => (arg !== null && typeof arg === 'object' && 'list' in arg ? arg.list.map((v) => ({ v, fromRange: true })) : [{ v: arg, fromRange: false }]))
    }
    function callFn(name, args) {
      if (name === 'SUM' || name === 'MAX') {
        const items = flat(args)
        const err = items.find((item) => isErr(item.v))
        if (err) return err.v
        const numbers = items.filter((item) => typeof item.v === 'number' || (!item.fromRange && (item.v === null || typeof item.v === 'boolean'))).map((item) => num(item.v))
        if (name === 'SUM') return numbers.reduce((s, n) => s + n, 0)
        return numbers.length ? Math.max(...numbers) : 0
      }
      if (name === 'IF') {
        const cond = args[0]
        if (isErr(cond)) return cond
        return cond ? args[1] : args.length > 2 ? args[2] : false
      }
      if (name === 'IFERROR') return isErr(args[0]) ? args[1] : args[0]
      if (name === 'ROUNDUP') {
        const x = num(args[0])
        const n = num(args[1])
        if (isErr(x)) return x
        const factor = 10 ** n
        return (x >= 0 ? Math.ceil(x * factor - 1e-12) : -Math.ceil(-x * factor - 1e-12)) / factor
      }
      throw new Error(`função não suportada: ${name}`)
    }

    const result = parseComparison()
    if (i < tokens.length) throw new Error(`sobrou texto na fórmula: ${formula}`)
    return result
  }

  return { value: cellValue, isError: isErr }
}

// Compara o recálculo com o cache de cada célula de fórmula. -> [{ addr, formula, cached, computed }]
export function recalcMismatches(sheet, { tolerance = 0.01 } = {}) {
  const evaluator = createEvaluator(sheet)
  const out = []
  for (const addr of Object.keys(sheet)) {
    if (addr.startsWith('!')) continue
    const cell = sheet[addr]
    if (!cell.f) continue
    const computed = evaluator.value(addr)
    const cached = cell.t === 'e' ? { error: String(cell.w ?? cell.v) } : cell.v
    let same
    if (typeof cached === 'number') same = typeof computed === 'number' && Math.abs(cached - computed) <= tolerance
    else if (cached !== null && typeof cached === 'object') same = isErr(computed) && computed.error === cached.error
    else if (cached === '' || cached === undefined) same = computed === '' || computed === null || computed === undefined
    else same = computed === cached
    if (!same) out.push({ addr, formula: cell.f, cached, computed })
  }
  return out
}
