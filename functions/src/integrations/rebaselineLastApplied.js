// Quando um ADMIN aplica uma proposta da Next Shipping (`nextShippingProposals.js`), o valor gravado no processo passa a ser
// a nova referencia do Hub (`integrationUpdates/{processId}.lastApplied`). Sem isso o Hub enxergaria o campo como
// "editado a mao" (processo !== lastApplied) e ficaria travado nele para sempre. Decisao do Lucas (2026-12-10): so' o
// "aplicado por um usuario" destrava; edicao manual comum continua travando; proposta ignorada ou nunca aplicada nao mexe.
//
// Aditivo: nao altera `applyIntegrationChanges.js` nem `fupHubSync.js`; so' importa as constantes exportadas de la'.
// Nao acende o aviso do Hub: `pending`, `lastAt`, `groups` e `diffSignatures` nunca sao tocados em doc existente, e o doc
// novo nasce no mesmo formato "so' base" do Hub (em dia, sem grupo).

import { INTEGRATION_FIELDS, INTEGRATION_UPDATES_COLLECTION } from './applyIntegrationChanges.js'

export { INTEGRATION_UPDATES_COLLECTION }

// Campos que a Next e o Hub tem em comum (o Hub nao toca vesselImo, transshipmentEtd nem etaOriginal).
const SHARED_FIELDS = Object.freeze(['etd', 'eta', 'vesselName', 'voyage'].filter((field) => INTEGRATION_FIELDS.includes(field)))
// Navio e viagem andam juntos no Hub: so' rebaselineia o par se os dois foram gravados.
const PAIRS = Object.freeze([['vesselName', 'voyage']])

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

// Campos do `update` (o que foi gravado em `processes/{id}`) que viram base do Hub: { campo: valor gravado }.
export function pickRebaselineFields(update) {
  const written = isRecord(update) ? update : {}
  const picked = {}
  for (const field of SHARED_FIELDS) {
    if (typeof written[field] === 'string') picked[field] = written[field]
  }
  for (const pair of PAIRS) {
    if (pair.some((field) => !(field in picked)) && pair.some((field) => field in picked)) {
      for (const field of pair) delete picked[field]
    }
  }
  return picked
}

// Doc existente (ou null) + o que foi gravado no processo -> doc a gravar em `integrationUpdates/{processId}`, ou null
// quando nao ha nada a mudar (nenhum campo em comum, ou a base ja' tem exatamente esses valores).
export function rebaselineLastApplied(existing, processId, update) {
  const adds = pickRebaselineFields(update)
  if (Object.keys(adds).length === 0) return null

  const current = isRecord(existing) ? existing : null
  const lastApplied = isRecord(current?.lastApplied) ? current.lastApplied : {}
  if (Object.entries(adds).every(([field, value]) => lastApplied[field] === value)) return null

  if (!current) {
    // Mesmo formato do "so' base" do Hub (`applyIntegrationChanges`): em dia, sem grupo, sem aviso.
    return {
      processId,
      pending: false,
      lastAt: '',
      seenUpTo: '',
      seenAt: null,
      seenById: '',
      seenByName: '',
      sources: [],
      groups: [],
      lastApplied: adds,
      diffSignatures: {},
    }
  }
  return { ...current, lastApplied: { ...lastApplied, ...adds } }
}

// Dentro da transacao de `applyProposal`: `snapshot` foi lido ANTES de qualquer escrita (regra do Firestore).
export function stageLastAppliedRebaseline({ transaction, updateRef, snapshot, processId, update }) {
  const next = rebaselineLastApplied(snapshot?.exists ? snapshot.data() : null, processId, update)
  if (next) transaction.set(updateRef, next)
  return Boolean(next)
}
