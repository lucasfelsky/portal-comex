// Cliente da API publica da Next Shipping (Cloud). So' servidor: login + tokenAPI vem do Secret Manager.
//
// Autenticacao: POST /v2/auth/api-auth devolve { data: { token, refreshToken, expirateTokenDate, ... } }; as demais
// chamadas usam `Authorization: Bearer <token>`. O token e' renovado por /v2/auth/refresh-token (ou novo login) e,
// se uma chamada voltar 401, refaz a sessao UMA vez e repete.
//
// Seguranca: nenhum erro daqui carrega corpo de resposta, URL com parametro, token ou login - so' `code` curto
// (`auth_falhou`, `rede_falhou`, `api_indisponivel`, `resposta_invalida`, `limite_excedido`) e `status` HTTP.

export const NEXT_SHIPPING_BASE_URL = 'https://api.nextshipping.com.br/developers'
const DEFAULT_TIMEOUT_MS = 15000
// Renova o token um pouco antes de vencer.
const EXPIRY_MARGIN_MS = 60000

export class NextShippingError extends Error {
  // `info` (opcional, so' diagnostico de rede): { endpoint, cause, errorName, elapsedMs }. Nunca a mensagem do erro
  // original (poderia trazer host/URL) nem a query da consulta (traz o House BL).
  constructor(code, status = null, info = null) {
    super(code)
    this.name = 'NextShippingError'
    this.code = code
    this.status = status
    this.info = info
  }
}

const SAFE_TOKEN = /^[A-Za-z][A-Za-z0-9_]{1,40}$/

function safeToken(value) {
  return typeof value === 'string' && SAFE_TOKEN.test(value) ? value : null
}

// Por que o fetch lancou: nome do erro e codigo da causa (ex.: TimeoutError / AbortError, UND_ERR_CONNECT_TIMEOUT,
// ECONNRESET, ENOTFOUND), sem texto livre.
function describeFetchError(error, path, startedAt, now) {
  return {
    endpoint: String(path).split('?')[0].slice(0, 60),
    cause: safeToken(error?.cause?.code) ?? safeToken(error?.code),
    errorName: safeToken(error?.name),
    elapsedMs: Math.max(0, now() - startedAt),
  }
}

function parseExpiry(value, now) {
  const time = value ? new Date(value).getTime() : NaN
  // Sem data valida: considera 10 minutos (renova cedo em vez de usar token vencido).
  return Number.isFinite(time) ? time : now() + 10 * 60000
}

export function createNextShippingClient({
  login,
  apiToken,
  fetchImpl = globalThis.fetch,
  baseUrl = NEXT_SHIPPING_BASE_URL,
  now = () => Date.now(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  if (!login || !apiToken) throw new NextShippingError('credenciais_ausentes')

  let session = null

  async function rawRequest(method, path, { body, token } = {}) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const startedAt = now()
    try {
      return await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      })
    } catch (error) {
      throw new NextShippingError('rede_falhou', null, describeFetchError(error, path, startedAt, now))
    } finally {
      clearTimeout(timer)
    }
  }

  function adoptSession(payload) {
    const data = payload?.data
    if (!data || typeof data.token !== 'string' || !data.token) throw new NextShippingError('auth_falhou')
    session = {
      token: data.token,
      refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : '',
      expiresAt: parseExpiry(data.expirateTokenDate, now),
      refreshExpiresAt: parseExpiry(data.expirateRefreshTokenDate, now),
    }
  }

  async function readJson(response) {
    try {
      return await response.json()
    } catch {
      throw new NextShippingError('resposta_invalida', response.status)
    }
  }

  async function authenticate() {
    session = null
    const response = await rawRequest('POST', '/v2/auth/api-auth', { body: { login, tokenAPI: apiToken } })
    if (response.status === 400 || response.status === 401) throw new NextShippingError('auth_falhou', response.status)
    if (!response.ok) throw new NextShippingError('api_indisponivel', response.status)
    adoptSession(await readJson(response))
  }

  async function refresh() {
    const previous = session
    session = null
    const response = await rawRequest('POST', '/v2/auth/refresh-token', {
      body: { token: previous.token, refreshToken: previous.refreshToken, login, sistema: 'portal-comex' },
    })
    // Refresh recusado: cai para o login completo.
    if (!response.ok) return authenticate()
    adoptSession(await readJson(response))
  }

  // Single-flight: com varios workers e sessao vazia/vencida, so' UM login (ou refresh) roda; os demais esperam o
  // mesmo resultado. Evita N logins paralelos (a Next pode invalidar o token anterior a cada login).
  let sessionPromise = null

  async function ensureSession() {
    const current = now()
    if (session && session.expiresAt - EXPIRY_MARGIN_MS > current) return session
    if (!sessionPromise) {
      sessionPromise = (async () => {
        try {
          if (session?.refreshToken && session.refreshExpiresAt - EXPIRY_MARGIN_MS > now()) await refresh()
          else await authenticate()
        } finally {
          sessionPromise = null
        }
      })()
    }
    await sessionPromise
    if (!session) throw new NextShippingError('auth_falhou')
    return session
  }

  // GET autenticado. Devolve { status, json } (json null em 204/404 e, se `badRequestIsNull`, em 400).
  // 401 -> descarta a sessao USADA (se outro worker ja' renovou, nao a derruba) e refaz 1 vez.
  async function authedGet(path, { retried = false, badRequestIsNull = false } = {}) {
    const active = await ensureSession()
    const response = await rawRequest('GET', path, { token: active.token })
    if (response.status === 401 && !retried) {
      if (session === active) session = null
      return authedGet(path, { retried: true, badRequestIsNull })
    }
    if (response.status === 401 || response.status === 403) throw new NextShippingError('auth_falhou', response.status)
    if (response.status === 429) throw new NextShippingError('limite_excedido', 429)
    if (response.status === 204 || response.status === 404) return { status: response.status, json: null }
    // 400 de consulta por house (BL inexistente/mal digitado) vale so' para aquele processo, nunca para a rodada.
    if (response.status === 400 && badRequestIsNull) return { status: 400, json: null }
    if (!response.ok) throw new NextShippingError('api_indisponivel', response.status)
    return { status: response.status, json: await readJson(response) }
  }

  return {
    // Embarque pelo house (HBL/MBL/HAWB). Devolve o detalhe ou null (nao encontrado/sem dado/envelope com erro).
    async getShipmentByHouse(house) {
      const key = String(house ?? '').trim()
      if (!key) return null
      const { json } = await authedGet(`/cloud/by-house?house=${encodeURIComponent(key)}`, { badRequestIsNull: true })
      if (!json || typeof json !== 'object') return null
      if (Array.isArray(json.errors) && json.errors.length > 0) return null
      const data = json.data ?? null
      return data && typeof data === 'object' ? data : null
    },
  }
}
