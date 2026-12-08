// Leitor Postgres do ADMB Hub (Supabase) - 3 views do schema `comex`, 1 conexao por rodada, so' leitura.
//
// - A string de conexao (usuario, host, senha) vem do Secret Manager (`FUP_HUB_PG_URL`) e entra aqui como argumento.
//   Nada dela fica em codigo, teste, fixture ou log. Erros saem SANITIZADOS (so' `code` generico): a mensagem do
//   driver pode trazer host/endereco.
// - TLS: o pooler do Supabase usa a CA propria do Supabase (certificado PUBLICO, versionado em `./certs/`).
//   `ssl: { ca, rejectUnauthorized: true }`. A verificacao do certificado nunca e' desligada.
// - A string e' decomposta aqui (host/porta/usuario/senha/banco) e o `pg` recebe campos soltos, sem `connectionString`:
//   um `sslmode=...` dentro da URL faria o `pg` sobrescrever o objeto `ssl` e descartar a CA.
// - Pooler na porta 6543 = modo transacao: sem `SET`, sem prepared statement nomeado, sem parametro (consulta de
//   texto puro, sem `name`). Timeout de consulta no cliente (`query_timeout`) abaixo de 30 s; `statement_timeout`
//   ja' esta no papel do banco (nao vai como parametro de startup, que o pooler pode recusar).
// - `pg` e' importado de forma DINAMICA e so' quando conecta: os testes (e o resto das functions) nunca o carregam.

import { readFileSync } from 'node:fs'
import {
  FUP_HUB_FINANCE_COLUMNS,
  FUP_HUB_FINGERPRINT_COLUMNS,
  FUP_HUB_OPERATIONAL_HUB_COLUMNS,
  FUP_HUB_SYNC_COLUMNS,
  assertExpectedColumns,
  buildFinanceSelect,
  buildFingerprintSelect,
  buildOperationalSelect,
  buildSyncSelect,
  mapFinanceRow,
  mapFingerprintRow,
  mapOperationalRow,
  mapSyncRow,
} from './fupHubMapping.js'

export const FUP_HUB_CA_FILE = new URL('./certs/supabase-prod-ca-2021.crt', import.meta.url)

export const FUP_HUB_TIMEOUTS = Object.freeze({
  connectionTimeoutMillis: 10000,
  query_timeout: 25000,
})

// Formato de um codigo curto do driver/Node (ECONNREFUSED, 28P01, SELF_SIGNED_CERT_IN_CHAIN, ...): so' letras,
// digitos e `_`. Largo o bastante para os codigos de TLS do Node (ate' 33 caracteres). O sync reusa este formato
// para expor `driverCode` no meta e no log - nunca a mensagem.
export const FUP_HUB_DRIVER_CODE = /^[A-Za-z0-9_]{2,40}$/

// Teto para fechar a conexao: `end()` pendurado nao pode prender a rodada.
export const FUP_HUB_END_TIMEOUT_MS = 5000

// Erros do proprio mapeamento/validacao: a mensagem so' tem nomes de coluna, nunca valores.
const PASS_THROUGH_CODES = new Set([
  'colunas_divergentes',
  'tipo_inesperado',
  'numero_invalido',
  'timestamp_invalido',
  'sync_invalido',
])

export class FupHubReadError extends Error {
  constructor(code, stage) {
    super(code)
    this.name = 'FupHubReadError'
    this.code = code
    this.stage = stage
  }
}

// Erro do driver -> erro sem host/endereco/credencial. `code` do driver (ex.: ECONNREFUSED, 28P01) so' vira
// `driverCode` se tiver o formato de um codigo curto.
function sanitizeError(error, stage) {
  if (error instanceof FupHubReadError) return error
  if (error && PASS_THROUGH_CODES.has(error.code)) return error
  const wrapped = new FupHubReadError(stage === 'connect' ? 'conexao_falhou' : 'consulta_falhou', stage)
  const driverCode = typeof error?.code === 'string' && FUP_HUB_DRIVER_CODE.test(error.code) ? error.code : null
  wrapped.driverCode = driverCode
  return wrapped
}

export function loadSupabaseCa(readFile = readFileSync) {
  const text = String(readFile(FUP_HUB_CA_FILE, 'utf8'))
  if (!text.includes('-----BEGIN CERTIFICATE-----') || text.includes('PRIVATE KEY')) {
    throw new FupHubReadError('ca_invalida', 'connect')
  }
  return text
}

// 'postgres(ql)://usuario:senha@host:porta/banco' -> campos. Mensagem de erro generica (nunca ecoa a entrada).
export function parseConnectionString(raw) {
  let url
  try {
    url = new URL(String(raw ?? '').trim())
  } catch {
    throw new FupHubReadError('conexao_invalida', 'connect')
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.username) {
    throw new FupHubReadError('conexao_invalida', 'connect')
  }
  try {
    return {
      host: url.hostname,
      port: url.port ? Number(url.port) : 5432,
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: decodeURIComponent(url.pathname.replace(/^\//, '')) || 'postgres',
    }
  } catch {
    // `%` solto numa credencial lanca URIError (cuja mensagem poderia ecoar a entrada): vira codigo generico.
    throw new FupHubReadError('conexao_invalida', 'connect')
  }
}

// Corrida contra o relogio: rejeita com `end_timeout` se `promise` nao acabar em `ms`. Sempre limpa o timer.
function raceWithTimeout(promise, ms) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new FupHubReadError('end_timeout', 'end')), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

// Configuracao do `pg.Client`: campos soltos + TLS verificado com a CA do Supabase.
export function buildClientConfig(connectionString, ca) {
  return {
    ...parseConnectionString(connectionString),
    ssl: { ca, rejectUnauthorized: true },
    ...FUP_HUB_TIMEOUTS,
  }
}

async function defaultConnect({ connectionString, ca, importPg }) {
  const config = buildClientConfig(connectionString, ca)
  const loaded = await importPg()
  const Client = loaded?.Client ?? loaded?.default?.Client
  if (typeof Client !== 'function') throw new FupHubReadError('driver_indisponivel', 'connect')
  const client = new Client(config)
  // Queda de conexao ociosa emite 'error'; sem handler o processo cairia. O erro real nao e' logado (pode ter host).
  client.on?.('error', () => {})
  await client.connect()
  return client
}

// Especificador em variavel: o bundler/analisador de imports dos testes nao tenta resolver `pg` (CI nao instala
// `functions/node_modules`). Em producao resolve normalmente pelo node_modules de `functions/`.
const PG_SPECIFIER = 'pg'
const defaultImportPg = () => import(/* @vite-ignore */ PG_SPECIFIER)

// `connect` (injetavel) devolve um cliente com `query({ text })` -> `{ rows, fields }` e `end()`.
// A conexao e' aberta na primeira consulta e fechada por `end()`; consultas em serie.
export function createFupHubReader({
  connectionString,
  connect,
  ca,
  importPg = defaultImportPg,
  endTimeoutMs = FUP_HUB_END_TIMEOUT_MS,
} = {}) {
  let clientPromise = null

  async function getClient() {
    if (!clientPromise) {
      clientPromise = (async () => {
        try {
          if (typeof connect === 'function') return await connect()
          return await defaultConnect({ connectionString, ca: ca ?? loadSupabaseCa(), importPg })
        } catch (error) {
          throw sanitizeError(error, 'connect')
        }
      })()
    }
    return clientPromise
  }

  async function run(text, expectedColumns) {
    const client = await getClient()
    let result
    try {
      result = await client.query({ text })
    } catch (error) {
      throw sanitizeError(error, 'query')
    }
    assertExpectedColumns(result?.fields, expectedColumns)
    return Array.isArray(result?.rows) ? result.rows : []
  }

  return {
    // `vw_fup_sync`: exatamente 1 linha.
    async readSync() {
      const rows = await run(buildSyncSelect(), FUP_HUB_SYNC_COLUMNS)
      if (rows.length !== 1) throw new FupHubReadError('sync_invalido', 'query')
      return mapSyncRow(rows[0])
    },
    // Impressão digital da FUP (contagem + md5 das duas views, calculados no Postgres): exatamente 1 linha.
    // -> 'op:<n>:<md5>|fin:<n>:<md5>' ou '' (formato inválido = desconhecida; quem chama trata como "mudou").
    async readFingerprint() {
      const rows = await run(buildFingerprintSelect(), FUP_HUB_FINGERPRINT_COLUMNS)
      if (rows.length !== 1) throw new FupHubReadError('sync_invalido', 'query')
      return mapFingerprintRow(rows[0])
    },
    // `vw_fup`: looseRows canonicos (sem status, sem financeiro).
    async readOperational() {
      const rows = await run(buildOperationalSelect(), FUP_HUB_OPERATIONAL_HUB_COLUMNS)
      return rows.map(mapOperationalRow)
    },
    // `vw_fup_financeiro`: documentos financeiros (19 colunas).
    async readFinance() {
      const rows = await run(buildFinanceSelect(), FUP_HUB_FINANCE_COLUMNS)
      return rows.map(mapFinanceRow)
    },
    async end() {
      const pending = clientPromise
      clientPromise = null
      if (!pending) return
      try {
        const client = await pending
        await raceWithTimeout(client.end(), endTimeoutMs)
      } catch {
        // fechar nunca derruba a rodada (nem a prende alem de `endTimeoutMs`); o erro de abrir/consultar ja' foi
        // tratado quando ocorreu
      }
    },
  }
}
