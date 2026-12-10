// Aviso "Atualizacoes": registro de fontes (servidor) + espelho no front. Paridade no padrao de
// `milestones.js` <-> `processMilestones.test.js`. Nenhum nome de agente real: so' `agente-exemplo`.
//
// @vitest-environment node

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import * as server from '../../functions/src/integrations/sources.js'
import * as mirror from '../../src/features/integrationUpdates/integrationSources.js'

const here = dirname(fileURLToPath(import.meta.url))
const SERVER_PATH = join(here, '../../functions/src/integrations/sources.js')
const MIRROR_PATH = join(here, '../../src/features/integrationUpdates/integrationSources.js')

function readNormalized(path) {
  return readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
}

const agentSource = {
  id: 'agente-exemplo',
  name: 'Agente Exemplo',
  short: 'Exemplo',
  color: '#2f8f5b',
  kind: 'agent',
  forwarderAliases: ['Agente Exemplo Logística Ltda', 'AGX'],
}

describe('registro de fontes - paridade servidor x espelho', () => {
  it('o espelho do front tem conteúdo idêntico ao do servidor', () => {
    expect(readNormalized(MIRROR_PATH)).toBe(readNormalized(SERVER_PATH))
  })

  it('exporta as mesmas chaves e o mesmo registro', () => {
    expect(Object.keys(mirror).sort()).toEqual(Object.keys(server).sort())
    expect(mirror.INTEGRATION_SOURCES).toEqual(server.INTEGRATION_SOURCES)
    expect(mirror.INTEGRATION_SOURCE_KINDS).toEqual(server.INTEGRATION_SOURCE_KINDS)
  })

  it('mesma resposta de elegibilidade e de normalização nos dois lados', () => {
    const processes = [
      { forwarderName: 'agente exemplo logistica ltda' },
      { forwarderName: ' AGX ' },
      { forwarderName: 'Outro' },
      { forwarderName: '' },
      {},
      null,
    ]
    for (const process of processes) {
      expect(mirror.isSourceEligible(agentSource, process)).toBe(server.isSourceEligible(agentSource, process))
      expect(mirror.isSourceEligible(server.INTEGRATION_SOURCES[0], process)).toBe(
        server.isSourceEligible(server.INTEGRATION_SOURCES[0], process)
      )
    }
    for (const text of ['Logística', ' ÁGUA Ñ ', '', null, undefined, 12]) {
      expect(mirror.normalizeComparable(text)).toBe(server.normalizeComparable(text))
    }
  })

  it('não usa toISOString nem importa de outros módulos', () => {
    const text = readNormalized(SERVER_PATH)
    expect(text).not.toMatch(/toISOString/)
    expect(text).not.toMatch(/^import\s/m)
  })
})

describe('registro de fontes - conteúdo', () => {
  it('v1 tem só o ADMB Hub, permanente, com nome, sigla e cor definidos', () => {
    expect(server.INTEGRATION_SOURCES).toHaveLength(1)
    expect(server.getIntegrationSource('dbcorp-hub')).toEqual({
      id: 'dbcorp-hub',
      name: 'ADMB Hub (DBCorp)',
      short: 'ADMB Hub',
      color: '#1e6fb6',
      kind: 'permanent',
      forwarderAliases: [],
    })
    expect(server.getIntegrationSource('nao-existe')).toBeNull()
  })

  it('o registro e as entradas são imutáveis', () => {
    expect(Object.isFrozen(server.INTEGRATION_SOURCES)).toBe(true)
    expect(Object.isFrozen(server.INTEGRATION_SOURCES[0])).toBe(true)
    expect(Object.isFrozen(server.INTEGRATION_SOURCES[0].forwarderAliases)).toBe(true)
  })

  it('toda fonte tem kind conhecido e id único', () => {
    const ids = server.INTEGRATION_SOURCES.map((source) => source.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const source of server.INTEGRATION_SOURCES) {
      expect(server.INTEGRATION_SOURCE_KINDS).toContain(source.kind)
      expect(source.color).toMatch(/^#[0-9a-f]{6}$/i)
    }
  })
})

describe('isSourceEligible', () => {
  const hub = server.getIntegrationSource('dbcorp-hub')

  it('fonte permanente vale para todo processo, com ou sem agente de carga', () => {
    expect(server.isSourceEligible(hub, { forwarderName: 'agente-exemplo' })).toBe(true)
    expect(server.isSourceEligible(hub, { forwarderName: '' })).toBe(true)
    expect(server.isSourceEligible(hub, {})).toBe(true)
  })

  it('fonte de agente só vale quando o agente do processo está nos aliases (sem acento, caixa ou espaços)', () => {
    expect(server.isSourceEligible(agentSource, { forwarderName: 'Agente Exemplo Logística Ltda' })).toBe(true)
    expect(server.isSourceEligible(agentSource, { forwarderName: '  agente exemplo logistica ltda ' })).toBe(true)
    expect(server.isSourceEligible(agentSource, { forwarderName: 'agx' })).toBe(true)
  })

  it('fonte de agente não vale para outro agente, agente vazio ou processo sem dado', () => {
    expect(server.isSourceEligible(agentSource, { forwarderName: 'outro-agente' })).toBe(false)
    expect(server.isSourceEligible(agentSource, { forwarderName: 'Agente Exemplo' })).toBe(false)
    expect(server.isSourceEligible(agentSource, { forwarderName: '' })).toBe(false)
    expect(server.isSourceEligible(agentSource, {})).toBe(false)
    expect(server.isSourceEligible(agentSource, null)).toBe(false)
  })

  it('fonte de agente sem aliases nunca é elegível, nem para agente vazio', () => {
    const semAlias = { ...agentSource, forwarderAliases: [''] }
    expect(server.isSourceEligible(semAlias, { forwarderName: '' })).toBe(false)
    expect(server.isSourceEligible({ ...agentSource, forwarderAliases: undefined }, { forwarderName: 'agx' })).toBe(false)
  })

  it('fonte inválida ou de kind desconhecido não é elegível', () => {
    expect(server.isSourceEligible(null, { forwarderName: 'agx' })).toBe(false)
    expect(server.isSourceEligible({ ...agentSource, kind: 'outro' }, { forwarderName: 'agx' })).toBe(false)
  })
})
