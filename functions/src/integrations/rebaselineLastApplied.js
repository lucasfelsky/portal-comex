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

// Campos que a Next e o Hub tem em comum e que entram em `lastApplied`. O Hub nao toca vesselImo nem transshipmentEtd; ele
// preenche `etaOriginal` (so' se vazio) ao aplicar um ETA, mas `etaOriginal` nunca entra em `lastApplied`.
const SHARED_FIELDS = Object.freeze(['etd', 'eta', 'vesselName', 'voyage'].filter((field) => INTEGRATION_FIELDS.includes(field)))
// Navio e viagem andam juntos no Hub (o par e' uma unidade): se a proposta grava so' um, o outro e' completado com o valor
// ATUAL do processo (que ja' e' o valor da Next/Hub), desde que a base do Hub nao registre uma edicao manual nele.
const PAIRS = Object.freeze([['vesselName', 'voyage']])

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

// Campos do `update` (o que foi gravado em `processes/{id}`) que viram base do Hub: { campo: valor }.
// `processData` = processo ANTES da gravacao (usado so' para completar o par); `lastApplied` = base atual do Hub.
export function pickRebaselineFields(update, processData = {}, lastApplied = {}) {
  const written = isRecord(update) ? update : {}
  const processValues = isRecord(processData) ? processData : {}
  const baseline = isRecord(lastApplied) ? lastApplied : {}
  const picked = {}
  for (const field of SHARED_FIELDS) {
    if (typeof written[field] === 'string') picked[field] = written[field]
  }
  for (const pair of PAIRS) {
    const present = pair.filter((field) => field in picked)
    if (present.length === 0 || present.length === pair.length) continue
    const missing = pair.find((field) => !(field in picked))
    const value = String(processValues[missing] ?? '')
    // Base que ja' registra OUTRO valor para o campo faltante = edicao manual: nao a adota como referencia (o par fica de fora).
    const manualEdit = Object.prototype.hasOwnProperty.call(baseline, missing) && String(baseline[missing] ?? '') !== value
    if (manualEdit) {
      for (const field of pair) delete picked[field]
    } else {
      picked[missing] = value
    }
  }
  return picked
}

// Doc existente (ou null) + o que foi gravado no processo -> doc a gravar em `integrationUpdates/{processId}`, ou null
// quando nao ha nada a mudar (nenhum campo em comum, ou a base ja' tem exatamente esses valores).
export function rebaselineLastApplied(existing, processId, update, processData = {}) {
  const current = isRecord(existing) ? existing : null
  const lastApplied = isRecord(current?.lastApplied) ? current.lastApplied : {}
  const adds = pickRebaselineFields(update, processData, lastApplied)
  if (Object.keys(adds).length === 0) return null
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
export function stageLastAppliedRebaseline({ transaction, updateRef, snapshot, processId, update, processData }) {
  const next = rebaselineLastApplied(snapshot?.exists ? snapshot.data() : null, processId, update, processData)
  if (next) transaction.set(updateRef, next)
  return Boolean(next)
}
