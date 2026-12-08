// Mapeamento PURO embarque da Next Shipping (Cloud) -> campos do processo + foto do embarque.
//
// Regras (decisao do Lucas, 2026-12-08): a Next VENCE nas datas (`etd`, `eta`, `transshipmentEtd`) e no navio
// (`vesselName`, `vesselImo`, `voyage`). Valor vazio da Next NUNCA apaga o que o Portal ja' tem.
// Ficam FORA do processo (so' na foto `nextShippingShipments/{id}`): confirmacao de atracacao (`berthedAt` dispara
// a cascata de desembaraco/marcos) e a lista de containers (`containers[]` tem vinculos com janelas de coleta).
//
// Sem import de `src/` (o deploy empacota so' `functions/`): a normalizacao de data e o IMO espelham o Portal.

const MAX_TEXT = 300
const MAX_FUP = 2000
const MAX_CONTAINERS = 40

const text = (value, max = MAX_TEXT) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/
const HAS_ZONE = /(Z|[+-]\d{2}:?\d{2})$/
const BRT_OFFSET_MS = 3 * 60 * 60 * 1000

function shiftToBrasilia(raw) {
  const time = new Date(raw).getTime()
  if (!Number.isFinite(time)) return ''
  return new Date(time - BRT_OFFSET_MS).toISOString().slice(0, 10)
}

// Data/hora da Next -> 'YYYY-MM-DD' ou ''. Sem fuso no texto = horario de Brasilia: pega a data como veio.
// Com fuso (Z/offset): converte para Brasilia. Nunca `toISOString()` sobre data local (quebra em BRT).
export function toDateKey(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  const head = /^(\d{4}-\d{2}-\d{2})/.exec(raw)
  if (!head) return ''
  const candidate = HAS_ZONE.test(raw) && raw.length > 10 ? shiftToBrasilia(raw) : head[1]
  const match = DATE_ONLY.exec(candidate)
  if (!match) return ''
  const [, year, month, day] = match.map(Number)
  const check = new Date(Date.UTC(year, month - 1, day))
  const valid = check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day
  return valid ? candidate : ''
}

// IMO: 7 digitos com digito verificador (pesos 7..2). Aceita "IMO 9074729". Invalido -> ''.
export function normalizeImo(value) {
  const digits = String(value ?? '').replace(/\D/g, '')
  if (digits.length !== 7) return ''
  const sum = [...digits.slice(0, 6)].reduce((total, digit, index) => total + Number(digit) * (7 - index), 0)
  return sum % 10 === Number(digits[6]) ? digits : ''
}

function isMaritime(category) {
  return category === 'FCL' || category === 'LCL' || category === 'CONSOLIDADO'
}

// Chave de busca na Next: maritimo = house BL (ou master); aereo = HAWB (ou MAWB). Sem chave -> ''.
export function resolveShipmentKey(process) {
  if (process?.category === 'AEREO') return text(process?.hawb) || text(process?.mawb)
  return text(process?.houseBl) || text(process?.masterBl)
}

function latestFup(shipment) {
  const log = Array.isArray(shipment?.followUpDescriptionLog) ? shipment.followUpDescriptionLog : []
  let best = null
  for (const entry of log) {
    const time = new Date(entry?.date ?? '').getTime()
    if (!Number.isFinite(time)) continue
    if (!best || time > best.time) best = { time, description: entry?.description }
  }
  return text(best?.description ?? shipment?.descricaoFup, MAX_FUP)
}

function firstTransshipmentDeparture(shipment) {
  const list = Array.isArray(shipment?.processoTransbordos) ? shipment.processoTransbordos : []
  const sorted = [...list].sort((a, b) => (Number(a?.numeroSequencia) || 0) - (Number(b?.numeroSequencia) || 0))
  for (const stop of sorted) {
    const key = toDateKey(stop?.dataSaida)
    if (key) return key
  }
  return ''
}

function numberOrNull(value) {
  const number = Number(value)
  return value != null && value !== '' && Number.isFinite(number) ? number : null
}

// Foto do embarque (sem dado financeiro nem contato): vai para `nextShippingShipments/{processId}`.
export function buildShipmentSnapshot(shipment) {
  const containers = (Array.isArray(shipment?.processoContainerIdentificacao) ? shipment.processoContainerIdentificacao : [])
    .map((entry) => text(entry?.numeroContainer, 20))
    .filter(Boolean)
    .slice(0, MAX_CONTAINERS)
  const dates = {
    etd: toDateKey(shipment?.etd),
    rtd: toDateKey(shipment?.rtd),
    eta: toDateKey(shipment?.eta),
    rta: toDateKey(shipment?.rta),
    etaDestino: toDateKey(shipment?.etaDestino),
    previsaoAtracacao: toDateKey(shipment?.previsaoAtracacao),
    confirmacaoAtracacao: toDateKey(shipment?.confirmacaoAtracacao),
    previsaoChegadaBrasil: toDateKey(shipment?.previsaoChegadaBrasil),
    chegada: toDateKey(shipment?.chegada),
    liberacaoAlfandega: toDateKey(shipment?.liberacaoAlfandega),
    deadlineVGM: toDateKey(shipment?.deadlineVGM),
    deadlineDraft: toDateKey(shipment?.deadlineDraft),
    deadlineCargo: toDateKey(shipment?.deadlineCargo),
  }
  return {
    shipmentId: numberOrNull(shipment?.id),
    numeroProcesso: numberOrNull(shipment?.numeroProcesso),
    produto: text(shipment?.produto, 20),
    status: text(shipment?.dsStatus),
    house: text(shipment?.getHouse, 60),
    master: text(shipment?.getMaster, 60),
    vesselName: text(shipment?.navio?.nome),
    vesselImo: normalizeImo(shipment?.navio?.imo),
    voyage: text(shipment?.viagem, 60),
    lastFup: latestFup(shipment),
    containers,
    dates: Object.fromEntries(Object.entries(dates).filter(([, value]) => value)),
  }
}

// Campos do processo que a Next quer mudar. `process` = estado atual (so' os campos lidos). Devolve
// { patch, changes }: `patch` so' com campos que DIFEREM e vem preenchidos da Next; `changes` = [{ field, from, to }].
export function buildProcessPatch(shipment, process) {
  const candidates = {}
  const etd = toDateKey(shipment?.etd)
  const eta = toDateKey(shipment?.eta)
  if (etd) candidates.etd = etd
  if (eta) candidates.eta = eta

  if (isMaritime(process?.category)) {
    const vesselName = text(shipment?.navio?.nome)
    const vesselImo = normalizeImo(shipment?.navio?.imo)
    const voyage = text(shipment?.viagem, 60)
    if (vesselName) candidates.vesselName = vesselName
    if (vesselImo) candidates.vesselImo = vesselImo
    if (voyage) candidates.voyage = voyage
    // Transbordo so' quando o processo ja' marca transbordo (a Next nao liga/desliga essa flag).
    if (process?.transshipment === true) {
      const transshipmentEtd = firstTransshipmentDeparture(shipment)
      if (transshipmentEtd) candidates.transshipmentEtd = transshipmentEtd
    }
  }

  const patch = {}
  const changes = []
  for (const [field, to] of Object.entries(candidates)) {
    const from = text(process?.[field], MAX_TEXT)
    if (from === to) continue
    patch[field] = to
    changes.push({ field, from, to })
  }
  // O Portal le `etaOriginal ?? eta`: se o ETA muda e o processo ainda nao guardou o original, guarda o anterior.
  // Nao conta como "campo alterado" (e' consequencia do ETA).
  if (patch.eta && !text(process?.etaOriginal) && text(process?.eta)) patch.etaOriginal = text(process.eta)
  return { patch, changes }
}

// ---------------------------------------------------------------------------
// Proposta de atualizacao (a Next NAO grava no processo: o COMEX revisa e aplica)
// ---------------------------------------------------------------------------

export const PROPOSAL_FIELD_LABELS = Object.freeze({
  etd: 'ETD',
  eta: 'ETA',
  vesselName: 'Navio',
  vesselImo: 'IMO do navio',
  voyage: 'Viagem',
  transshipmentEtd: 'ETD do transbordo',
})

const DATE_FIELDS = new Set(['etd', 'eta', 'transshipmentEtd'])

// 'YYYY-MM-DD' -> 'dd/mm/aaaa' sem `Date` (sem fuso). Vazio -> '—'.
function formatValue(field, value) {
  const raw = String(value ?? '').trim()
  if (!raw) return '—'
  const match = DATE_FIELDS.has(field) ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw) : null
  return match ? `${match[3]}/${match[2]}/${match[1]}` : raw
}

// Assinatura deterministica da proposta: campos, valor atual (from) e valor da Next (to), mais o `patch` (inclui
// `etaOriginal`). Mudou o que a Next diz OU o que o Portal tem -> nova assinatura -> nova proposta (e nova notificacao).
export function buildProposalSignature(patch, changes) {
  const parts = (Array.isArray(changes) ? changes : [])
    .map(({ field, from, to }) => `${field}:${text(from)}>${text(to)}`)
    .sort()
  const extras = Object.keys(patch ?? {})
    .filter((field) => !(changes ?? []).some((change) => change.field === field))
    .sort()
    .map((field) => `${field}=${text(patch[field])}`)
  return [...parts, ...extras].join('|')
}

// Linhas legiveis ("ETA: 01/02/2099 → 05/02/2099") para a notificacao e a tela.
export function describeChanges(changes) {
  return (Array.isArray(changes) ? changes : []).map(
    ({ field, from, to }) => `${PROPOSAL_FIELD_LABELS[field] ?? field}: ${formatValue(field, from)} → ${formatValue(field, to)}`
  )
}
