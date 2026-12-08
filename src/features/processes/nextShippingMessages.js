// Textos e formatacao da integracao Next Shipping -> usuario (pt-BR). PURO (sem firebase, sem React): os componentes
// importam so' este modulo para nao puxar o Firebase para os testes de tela.

const FIELD_LABELS = Object.freeze({
  etd: 'ETD',
  eta: 'ETA',
  vesselName: 'Navio',
  vesselImo: 'IMO do navio',
  voyage: 'Viagem',
  transshipmentEtd: 'ETD do transbordo',
})
const DATE_FIELDS = new Set(['etd', 'eta', 'transshipmentEtd'])
const EMPTY_VALUE = '—'

// Valor da proposta -> texto. Datas YYYY-MM-DD viram dd/mm/aaaa sem passar por Date (sem deslocar o dia no fuso).
export function formatProposalValue(field, value) {
  const text = String(value ?? '').trim()
  if (!text) return EMPTY_VALUE
  const match = DATE_FIELDS.has(field) ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(text) : null
  return match ? `${match[3]}/${match[2]}/${match[1]}` : text
}

// Documento `nextShippingProposals/{id}` -> { signature, changes:[{field,label,from,to}] } ou null quando nao ha
// proposta pendente utilizavel. So' campos conhecidos entram na lista.
export function normalizeNextShippingProposal(data) {
  if (!data || data.status !== 'pending' || typeof data.signature !== 'string' || !data.signature) return null
  const changes = (Array.isArray(data.changes) ? data.changes : [])
    .filter((change) => change && typeof change.field === 'string' && FIELD_LABELS[change.field])
    .map((change) => ({
      field: change.field,
      label: FIELD_LABELS[change.field],
      from: formatProposalValue(change.field, change.from),
      to: formatProposalValue(change.field, change.to),
    }))
  return changes.length > 0 ? { signature: data.signature, changes } : null
}

export function describeNextShippingResult(result) {
  const outcome = String(result?.outcome ?? '')
  const counts = result?.counts ?? {}
  if (outcome === 'em_andamento') return 'Outra atualização está em andamento. Tente de novo em instantes.'
  if (outcome.startsWith('abortado:')) {
    const code = outcome.slice('abortado:'.length)
    if (code === 'auth_falhou') return 'A Next Shipping recusou as credenciais do Portal.'
    if (code === 'limite_excedido') return 'A Next Shipping limitou as consultas. Tente mais tarde.'
    if (code === 'api_indisponivel') return 'A Next Shipping está indisponível no momento.'
    return 'Não foi possível atualizar pela Next Shipping.'
  }
  if (counts.semChave > 0) return 'Informe o House BL (ou HAWB) do processo para consultar a Next Shipping.'
  if (counts.naoEncontrado > 0) return 'Embarque não encontrado na Next Shipping.'
  if (counts.falhas > 0) return 'A consulta à Next Shipping falhou. Tente novamente.'
  if (counts.candidates === 0) return 'Este processo não é mais acompanhado pela Next Shipping.'
  if (counts.propostas > 0 || counts.pendentes > 0) return 'Há uma atualização da Next Shipping para revisar.'
  if (counts.ignoradas > 0) return 'A atualização da Next Shipping foi ignorada. Aparece de novo se mudar.'
  return 'Dados já estavam iguais aos da Next Shipping.'
}
