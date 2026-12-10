// Filtro "Etapa operacional" da Fila de chegadas: UMA etapa do ciclo por
// processo (particao). Funcao pura (sem React, sem firebase).
//
// A precedencia espelha `getProcessDerivedStatus` (processDerivedStatus.js)
// para que "filtrei X e a linha diz X": estoque/CD -> a caminho do CD ->
// janela de coleta com data -> status canonico gravado (com a regra "DUIMP sob
// aguas") -> derivacao ao vivo so quando o status gravado esta vazio/desconhecido.
// `Embarcou` x `Aguardando atracacao` usa a ETA AO VIVO (mesma regra de
// `deriveProcessStatus.js`), porque o status gravado so e recalculado no save.
// DTA e etapa propria (AEREO ou LCL com `berthPort` diferente do destino).

import {
  canonicalizeProcessStatus,
  isCdEnRouteStatus,
  isCdUnloadingOrReceivedStatus,
  isDtaTransitCompletedStatus,
  isProcessInStock,
  isProcessStatusFinalized,
} from './processStatus.js'
import { deriveProcessStatus } from './deriveProcessStatus.js'
import { hasArrivalSignal, hasCargoPresenceSignal, isDuimpUnderWater } from './arrivalCustoms.js'
import { isAirCategory, isLclDtaTransit } from './processCategories.js'
import { getLocalDateKey } from './shipmentConfirmation.js'
import { getCollectionWindows } from '../../utils/collectionWindows.js'

export const OPERATION_FILTER_ALL = 'Todos'
// Filtro extra (so admin): NAO e etapa, pode sobrepor etapas.
export const PENDING_DATA_FILTER = 'Dados pendentes'

// Ordem do ciclo = ordem das opcoes. Rotulos <= 28 caracteres (select fechado).
export const OPERATION_STAGES = Object.freeze(
  [
    { key: 'aguardando_embarque', label: 'Aguardando embarque' },
    { key: 'em_transito', label: 'Em trânsito' },
    { key: 'aguardando_atracacao', label: 'Aguardando atracação' },
    { key: 'em_dta', label: 'Em DTA (trânsito aduaneiro)' },
    { key: 'atracado', label: 'Atracado (DUIMP a registrar)' },
    { key: 'duimp_parametrizacao', label: 'DUIMP em parametrização' },
    { key: 'em_desembaraco', label: 'Em desembaraço (canal/MAPA)' },
    { key: 'agendar_coleta', label: 'Agendar coleta' },
    { key: 'coleta_agendada', label: 'Coleta agendada ou a caminho' },
    { key: 'no_cd', label: 'No CD (descarga/conferência)' },
  ].map((stage) => Object.freeze(stage)),
)

const STAGE_KEYS = new Set(OPERATION_STAGES.map((stage) => stage.key))

const STATUSES_AFFECTED_BY_UNDER_WATER_DUIMP = new Set([
  'Atracação Confirmada',
  'Aguardando registro da DUIMP',
  'Aguardando parametrização da DUIMP',
  'Aguardando desembaraço',
  'Aguardando agendamento de coleta',
])

function hasDatedCollectionWindow(process) {
  return getCollectionWindows(process).some(
    (window) => window?.scheduledAt && Number.isFinite(new Date(window.scheduledAt).getTime()),
  )
}

function isDtaInProgress(process) {
  return (
    (isAirCategory(process?.category) || isLclDtaTransit(process)) &&
    hasArrivalSignal(process) &&
    Boolean(process?.dtaStatus) &&
    !isDtaTransitCompletedStatus(process.dtaStatus) &&
    !hasCargoPresenceSignal(process)
  )
}

function getPreArrivalStage(process, now) {
  const eta = String(process?.eta ?? '').slice(0, 10)
  return eta && eta <= getLocalDateKey(now) ? 'aguardando_atracacao' : 'em_transito'
}

export function getOperationStage(process, now = new Date()) {
  const p = process ?? {}

  if (
    isProcessInStock(p) ||
    isCdUnloadingOrReceivedStatus(p.collectionStatus) ||
    isProcessStatusFinalized(p.processStatus)
  ) {
    return 'no_cd'
  }

  if (isCdEnRouteStatus(p.collectionStatus) || hasDatedCollectionWindow(p)) {
    return 'coleta_agendada'
  }

  const status =
    canonicalizeProcessStatus(p.processStatus, p.duimpStatus) ||
    canonicalizeProcessStatus(deriveProcessStatus(p, now))

  if (STATUSES_AFFECTED_BY_UNDER_WATER_DUIMP.has(status) && isDuimpUnderWater(p)) {
    return getPreArrivalStage(p, now)
  }

  switch (status) {
    case 'Aguardando Embarque':
      return 'aguardando_embarque'
    case 'Embarcou':
    case 'Aguardando atracação':
      return getPreArrivalStage(p, now)
    case 'Atracação Confirmada':
      return isDtaInProgress(p) ? 'em_dta' : 'atracado'
    case 'Aguardando registro da DUIMP':
      return 'atracado'
    case 'Aguardando parametrização da DUIMP':
      return 'duimp_parametrizacao'
    case 'Aguardando desembaraço':
      return 'em_desembaraco'
    case 'Aguardando agendamento de coleta':
    case 'Coleta Agendada':
      // `Coleta Agendada` sem janela com data (passo 2 nao casou) = liberado
      // para coleta, igual ao selo da linha.
      return 'agendar_coleta'
    default:
      // Inalcancavel: a derivacao sempre devolve um item de processStatusOptions.
      return 'aguardando_embarque'
  }
}

export function getOperationFilterOptions({ isAdmin = false } = {}) {
  const options = OPERATION_STAGES.map((stage) => ({ value: stage.key, label: stage.label }))
  if (isAdmin) options.push({ value: PENDING_DATA_FILTER, label: PENDING_DATA_FILTER })
  return options
}

// Valor desconhecido/antigo (ou "Dados pendentes" para nao-admin) -> "Todos".
export function normalizeOperationFilter(value, { isAdmin = false } = {}) {
  if (typeof value === 'string') {
    if (STAGE_KEYS.has(value)) return value
    if (isAdmin && value === PENDING_DATA_FILTER) return PENDING_DATA_FILTER
  }
  return OPERATION_FILTER_ALL
}

export function getOperationFilterLabel(value) {
  const stage = OPERATION_STAGES.find((item) => item.key === value)
  if (stage) return stage.label
  return value
}
