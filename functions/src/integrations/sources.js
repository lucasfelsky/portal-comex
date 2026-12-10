// Registro das fontes de integracao do aviso "Atualizacoes" (Portal COMEX).
//
// Fonte unica: `functions/src/integrations/sources.js`. Espelho de conteudo IDENTICO:
// `src/features/integrationUpdates/integrationSources.js` (o deploy empacota so' `functions/`, entao o front nao
// importa de la'). `tests/unit/integrationSources.test.js` compara os dois arquivos e o comportamento.
// ZERO imports: modulo puro, sem SDK e sem rede.
//
// Entrada: { id, name, short, color, kind, forwarderAliases }
//   kind 'permanent'  fonte que vale para todo processo (ex.: ADMB Hub);
//   kind 'agent'      fonte de um agente de carga: so' vale para o processo cujo `forwarderName`
//                     (texto livre) casa com algum dos `forwarderAliases` (comparacao sem acento/caixa).
// Integracao nova = 1 entrada aqui + chamar o gravador generico (`applyIntegrationChanges`).
// Nenhum nome de agente real fica neste repositorio publico: aliases entram so' quando a integracao existir.

export const INTEGRATION_SOURCE_KINDS = Object.freeze(['permanent', 'agent'])

// NFD, sem diacritico, minusculas, trim (mesma regra de `normalizeComparable` de `functions/src/process/milestones.js`).
export function normalizeComparable(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
}

function defineSource({ id, name, short, color, kind, forwarderAliases = [] }) {
  return Object.freeze({
    id,
    name,
    short,
    color,
    kind,
    forwarderAliases: Object.freeze([...forwarderAliases]),
  })
}

export const INTEGRATION_SOURCES = Object.freeze([
  defineSource({
    id: 'dbcorp-hub',
    name: 'ADMB Hub (DBCorp)',
    short: 'ADMB Hub',
    color: '#1e6fb6',
    kind: 'permanent',
  }),
])

export function getIntegrationSource(id) {
  return INTEGRATION_SOURCES.find((source) => source.id === id) ?? null
}

// `permanent` vale para todo processo; `agent` so' quando o agente de carga do processo esta nos aliases da fonte.
export function isSourceEligible(source, process) {
  if (!source || typeof source !== 'object') return false
  if (source.kind === 'permanent') return true
  if (source.kind !== 'agent') return false
  const forwarder = normalizeComparable(process?.forwarderName)
  if (forwarder === '') return false
  const aliases = Array.isArray(source.forwarderAliases) ? source.forwarderAliases : []
  return aliases.some((alias) => {
    const normalized = normalizeComparable(alias)
    return normalized !== '' && normalized === forwarder
  })
}
