// Sondagem SOMENTE LEITURA das faturas da Next Shipping (Cloud): confere se a API entrega o que o Portal precisaria
// (lista de faturas dos ultimos 360 dias + detalhe com situacao, vencimento, house e PDF), SEM gravar nada no Portal.
//
// Uso (PowerShell, na raiz do repo; credenciais so' no ambiente da sessao, nunca em argumento nem em arquivo):
//   $env:NEXT_SHIPPING_LOGIN = '...'
//   $env:NEXT_SHIPPING_TOKEN = '...'
//   node scripts/probe-next-shipping-invoices.mjs
//   Remove-Item Env:NEXT_SHIPPING_LOGIN, Env:NEXT_SHIPPING_TOKEN
//
// A saida mostra SO' a estrutura: status HTTP, chaves, tipos, contagens e quantos itens tem cada campo preenchido.
// Nenhum valor (numero de fatura, valor, pagador, house, link) e' impresso. Chama apenas:
//   POST /v2/auth/api-auth, GET /v2/Invoice e GET /v2/Invoice/{product}/{invoiceNumber} (max. 3 detalhes).
// NUNCA chama GET /Boleto/Altera/... (apesar do GET, ele ALTERA o boleto no Itau) nem /Boleto/.../atualizar-no-banco.

const BASE = 'https://api.nextshipping.com.br/developers'
const MAX_DETAILS = 3

const login = process.env.NEXT_SHIPPING_LOGIN
const apiToken = process.env.NEXT_SHIPPING_TOKEN
if (!login || !apiToken) {
  console.error('Defina NEXT_SHIPPING_LOGIN e NEXT_SHIPPING_TOKEN no ambiente da sessao.')
  process.exit(1)
}

const typeOf = (value) => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value)
const filled = (value) => value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0)

async function call(method, path, { body, token } = {}) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  let json = null
  try {
    json = await response.json()
  } catch {
    json = null
  }
  return { status: response.status, json }
}

function describeEnvelope(label, { status, json }) {
  console.log(`\n== ${label}`)
  console.log(`HTTP ${status}`)
  if (!json || typeof json !== 'object') {
    console.log('corpo: (vazio ou nao-JSON)')
    return null
  }
  console.log('chaves:', Object.keys(json).join(', '))
  for (const key of ['errors', 'warnings', 'infos']) {
    if (Array.isArray(json[key])) console.log(`${key}: ${json[key].length} item(ns)`)
  }
  return json.data ?? null
}

function describeFields(items) {
  const keys = new Set(items.flatMap((item) => Object.keys(item ?? {})))
  for (const key of [...keys].sort()) {
    const values = items.map((item) => item?.[key])
    const types = [...new Set(values.map(typeOf))].join('|')
    console.log(`  ${key.padEnd(26)} tipo=${types.padEnd(18)} preenchido em ${values.filter(filled).length}/${items.length}`)
  }
}

const auth = await call('POST', '/v2/auth/api-auth', { body: { login, tokenAPI: apiToken } })
const session = auth.json?.data
if (auth.status !== 200 || !session?.token) {
  console.error(`Autenticacao falhou (HTTP ${auth.status}).`)
  process.exit(1)
}
console.log('Autenticacao: ok')

const listResponse = await call('GET', '/v2/Invoice', { token: session.token })
const list = describeEnvelope('GET /v2/Invoice (ultimos 360 dias)', listResponse)
if (!Array.isArray(list)) {
  console.log('Lista ausente: nada a detalhar.')
  process.exit(0)
}
console.log(`faturas na lista: ${list.length}`)
if (list.length > 0) {
  console.log('campos da lista:')
  describeFields(list)
}

const details = []
for (const entry of list.slice(0, MAX_DETAILS)) {
  const product = String(entry?.product ?? '')
  const number = Number(entry?.invoiceNumber)
  // O produto vem da resposta da API: so' aceita o formato esperado (nada de `..` ou barras no caminho).
  if (!/^[A-Za-z0-9_-]{1,12}$/.test(product) || !Number.isInteger(number)) continue
  const detail = await call('GET', `/v2/Invoice/${encodeURIComponent(product)}/${number}`, { token: session.token })
  const data = describeEnvelope(`GET /v2/Invoice/{product}/{numero} (fatura ${details.length + 1} de ${Math.min(MAX_DETAILS, list.length)})`, detail)
  if (data && typeof data === 'object') details.push(data)
}

if (details.length > 0) {
  console.log(`\n== campos do detalhe (${details.length} fatura(s))`)
  describeFields(details)
  const withHouse = details.filter((detail) => filled(detail.house)).length
  const withPdf = details.filter((detail) => detail.hasInvoicePDF === true).length
  console.log(`\nresumo: house preenchido em ${withHouse}/${details.length}; PDF disponivel em ${withPdf}/${details.length}`)
}
