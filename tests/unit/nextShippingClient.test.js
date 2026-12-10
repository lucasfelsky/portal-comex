// Cliente da Next Shipping com fetch falso (sem rede). Credenciais e tokens fake.
import { describe, expect, it, vi } from 'vitest'

import { createNextShippingClient, NextShippingError } from '../../functions/src/nextShipping/nextShippingClient.js'

const LOGIN = 'login-fake'
const API_TOKEN = 'api-token-fake-0451'
const BASE = 'https://exemplo.test/developers'

const json = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body })
const authBody = (token, extra = {}) => ({
  data: {
    token,
    refreshToken: `refresh-${token}`,
    expirateTokenDate: '2099-01-01T00:00:00Z',
    expirateRefreshTokenDate: '2099-01-02T00:00:00Z',
    ...extra,
  },
})

function build(fetchImpl, options = {}) {
  return createNextShippingClient({ login: LOGIN, apiToken: API_TOKEN, fetchImpl, baseUrl: BASE, now: () => Date.UTC(2098, 0, 1), ...options })
}

describe('createNextShippingClient', () => {
  it('exige login e token', () => {
    expect(() => createNextShippingClient({ login: '', apiToken: 'x' })).toThrow(NextShippingError)
  })

  it('autentica uma vez, usa Bearer e reaproveita o token', async () => {
    const fetchImpl = vi.fn(async (url) => {
      if (url.endsWith('/v2/auth/api-auth')) return json(200, authBody('tok1'))
      return json(200, { data: { id: 1, getHouse: 'H' } })
    })
    const client = build(fetchImpl)
    await expect(client.getShipmentByHouse('H 1/2')).resolves.toEqual({ id: 1, getHouse: 'H' })
    await client.getShipmentByHouse('H3')

    const authCalls = fetchImpl.mock.calls.filter(([url]) => url.endsWith('/v2/auth/api-auth'))
    expect(authCalls).toHaveLength(1)
    expect(JSON.parse(authCalls[0][1].body)).toEqual({ login: LOGIN, tokenAPI: API_TOKEN })
    const dataCall = fetchImpl.mock.calls.find(([url]) => url.includes('/cloud/by-house'))
    expect(dataCall[0]).toBe(`${BASE}/cloud/by-house?house=H%201%2F2`)
    expect(dataCall[1].headers.Authorization).toBe('Bearer tok1')
  })

  it('401 refaz a sessao uma vez e repete a chamada', async () => {
    let auths = 0
    const fetchImpl = vi.fn(async (url, init) => {
      if (url.endsWith('/v2/auth/api-auth')) {
        auths += 1
        return json(200, authBody(`tok${auths}`))
      }
      return init.headers.Authorization === 'Bearer tok1' ? json(401, {}) : json(200, { data: { id: 7 } })
    })
    await expect(build(fetchImpl).getShipmentByHouse('H1')).resolves.toEqual({ id: 7 })
    expect(auths).toBe(2)
  })

  it('401 persistente vira auth_falhou', async () => {
    const fetchImpl = vi.fn(async (url) => (url.endsWith('/v2/auth/api-auth') ? json(200, authBody('t')) : json(401, {})))
    await expect(build(fetchImpl).getShipmentByHouse('H1')).rejects.toMatchObject({ code: 'auth_falhou' })
  })

  it('login recusado vira auth_falhou sem vazar credencial na mensagem', async () => {
    const fetchImpl = vi.fn(async () => json(401, { errors: [`login ${LOGIN} invalido`] }))
    const error = await build(fetchImpl).getShipmentByHouse('H1').catch((caught) => caught)
    expect(error.code).toBe('auth_falhou')
    expect(`${error.message} ${JSON.stringify(error)}`).not.toContain(LOGIN)
    expect(`${error.message} ${JSON.stringify(error)}`).not.toContain(API_TOKEN)
  })

  it('token perto de vencer e renovado pelo refresh-token', async () => {
    let clock = Date.UTC(2098, 0, 1)
    const fetchImpl = vi.fn(async (url) => {
      if (url.endsWith('/v2/auth/api-auth')) return json(200, authBody('tok1', { expirateTokenDate: '2098-01-01T00:10:00Z' }))
      if (url.endsWith('/v2/auth/refresh-token')) return json(200, authBody('tok2'))
      return json(200, { data: { id: 1 } })
    })
    const client = build(fetchImpl, { now: () => clock })
    await client.getShipmentByHouse('A')
    clock += 11 * 60000
    await client.getShipmentByHouse('B')
    const refreshCall = fetchImpl.mock.calls.find(([url]) => url.endsWith('/v2/auth/refresh-token'))
    expect(refreshCall).toBeTruthy()
    expect(JSON.parse(refreshCall[1].body)).toMatchObject({ token: 'tok1', refreshToken: 'refresh-tok1', login: LOGIN })
    const last = fetchImpl.mock.calls.at(-1)
    expect(last[1].headers.Authorization).toBe('Bearer tok2')
  })

  it('204, 404, envelope com erros e corpo sem data viram null', async () => {
    const responses = [json(204, null), json(404, {}), json(200, { errors: ['x'], data: { id: 1 } }), json(200, { data: null })]
    const fetchImpl = vi.fn(async (url) => (url.endsWith('/v2/auth/api-auth') ? json(200, authBody('t')) : responses.shift()))
    const client = build(fetchImpl)
    for (let index = 0; index < 4; index += 1) await expect(client.getShipmentByHouse(`H${index}`)).resolves.toBeNull()
  })

  it('house vazio nem chama a API', async () => {
    const fetchImpl = vi.fn()
    await expect(build(fetchImpl).getShipmentByHouse('  ')).resolves.toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('classifica 429, 5xx, rede e JSON invalido', async () => {
    const make = (response) => vi.fn(async (url) => (url.endsWith('/v2/auth/api-auth') ? json(200, authBody('t')) : response()))
    await expect(build(make(() => json(429, {}))).getShipmentByHouse('H')).rejects.toMatchObject({ code: 'limite_excedido' })
    await expect(build(make(() => json(503, {}))).getShipmentByHouse('H')).rejects.toMatchObject({ code: 'api_indisponivel', status: 503 })
    await expect(build(make(() => { throw new Error('ECONNRESET host-secreto') })).getShipmentByHouse('H')).rejects.toMatchObject({ code: 'rede_falhou' })
    const badJson = make(() => ({ status: 200, ok: true, json: async () => { throw new Error('x') } }))
    await expect(build(badJson).getShipmentByHouse('H')).rejects.toMatchObject({ code: 'resposta_invalida' })
  })

  it('rede_falhou leva rota, causa e duracao do fetch, sem mensagem, host nem House BL', async () => {
    const connectTimeout = Object.assign(new TypeError('fetch failed host-secreto'), { cause: Object.assign(new Error('x'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) })
    const onConsulta = vi.fn(async (url) => {
      if (url.includes('/v2/auth/api-auth')) return json(200, authBody('t'))
      throw connectTimeout
    })
    const consulta = await build(onConsulta).getShipmentByHouse('H-SECRETA').catch((error) => error)
    expect(consulta).toMatchObject({ code: 'rede_falhou', info: { endpoint: '/cloud/by-house', cause: 'UND_ERR_CONNECT_TIMEOUT', errorName: 'TypeError', elapsedMs: 0 } })
    expect(JSON.stringify(consulta.info)).not.toMatch(/H-SECRETA|host-secreto/)

    const noLogin = vi.fn(async () => {
      throw Object.assign(new Error('boom'), { name: 'AbortError' })
    })
    const login = await build(noLogin).getShipmentByHouse('H1').catch((error) => error)
    expect(login).toMatchObject({ code: 'rede_falhou', info: { endpoint: '/v2/auth/api-auth', cause: null, errorName: 'AbortError' } })
  })

  it('400 na consulta por house vale so para aquele processo (null), nao e fatal', async () => {
    const fetchImpl = vi.fn(async (url) =>
      url.endsWith('/v2/auth/api-auth') ? json(200, authBody('t')) : json(400, { errors: ['house invalido'] })
    )
    await expect(build(fetchImpl).getShipmentByHouse('BL-RUIM')).resolves.toBeNull()
  })

  it('400 no login continua sendo auth_falhou', async () => {
    const fetchImpl = vi.fn(async () => json(400, {}))
    await expect(build(fetchImpl).getShipmentByHouse('H')).rejects.toMatchObject({ code: 'auth_falhou' })
  })

  it('chamadas concorrentes com sessao vazia fazem UM unico login', async () => {
    let auths = 0
    const fetchImpl = vi.fn(async (url) => {
      if (url.endsWith('/v2/auth/api-auth')) {
        auths += 1
        await new Promise((resolve) => setTimeout(resolve, 5))
        return json(200, authBody(`tok${auths}`))
      }
      return json(200, { data: { id: 1 } })
    })
    const client = build(fetchImpl)
    await Promise.all(['A', 'B', 'C', 'D'].map((house) => client.getShipmentByHouse(house)))
    expect(auths).toBe(1)
  })

  it('401 com varios workers: um unico novo login e nenhum aborta', async () => {
    let auths = 0
    const fetchImpl = vi.fn(async (url, init) => {
      if (url.endsWith('/v2/auth/api-auth')) {
        auths += 1
        await new Promise((resolve) => setTimeout(resolve, 5))
        return json(200, authBody(`tok${auths}`))
      }
      // O 1o token foi invalidado pela Next; so' o segundo funciona.
      return init.headers.Authorization === 'Bearer tok1' ? json(401, {}) : json(200, { data: { id: 1 } })
    })
    const client = build(fetchImpl)
    const results = await Promise.all(['A', 'B', 'C', 'D'].map((house) => client.getShipmentByHouse(house)))
    expect(results.every((entry) => entry?.id === 1)).toBe(true)
    expect(auths).toBe(2)
  })
})
