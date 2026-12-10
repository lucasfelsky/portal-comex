import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import useAuth from '../hooks/useAuth'
import { useSwipe } from '../hooks/useSwipe'
import { useEdgeSwipeBack } from '../hooks/useEdgeSwipeBack'
import useMediaQuery from '../hooks/useMediaQuery'
import { useToast } from '../components/Toast'
import { runProcessesExport } from '../utils/exportProcesses'
import { MAX_PROCESS_MESSAGES } from '../features/processes/ProcessMessagesPanel'
import PostReceiptGallery from '../features/processes/PostReceiptGallery'
import CollectionStatusEditView from '../features/processes/CollectionStatusEditView'
import ProcessDetailView from '../features/processes/ProcessDetailView'
import ProcessForm from '../features/processes/ProcessForm'
import PostReceiptEditView from '../features/processes/PostReceiptEditView'
import ProcessListView from '../features/processes/ProcessListView'
import ErpReconcileModal from '../features/erp/ErpReconcileModal'
import { dbcorpXlsxSource } from '../features/erp/readDbcorpWorkbook'
import { createFupHubSource } from '../features/erp/fupHubSource'
import {
  findExistingProcessForErpDraft,
  formatErpCreationAuditTarget,
  pickErpDraftProcess,
} from '../features/erp/erpProcessDraft'
import { loadErpReference, saveErpReferenceSnapshot } from '../services/erpReferenceRepository'
import { loadPendingIntegrationUpdates } from '../services/integrationUpdatesRepository'
import {
  loadFupHubMeta,
  loadFupHubRows,
  loadFupPlanilhaRows,
  refreshFupHubNow,
  storeFupPlanilhaRows,
} from '../services/fupHubRepository'
import {
  applyNextShippingProposal,
  dismissNextShippingProposal,
  loadNextShippingProposal,
  refreshNextShippingNow,
} from '../services/nextShippingRepository'
import { createAuditEvent } from '../services/auditRepository'
import Spinner from '../components/Spinner'
import { setActiveProcess } from '../utils/activeProcessContext'
import {
  archiveProcess,
  channelOptions,
  collectionStatusOptions,
  deleteProcess,
  dtaStatusOptions,
  listProcesses,
  processCategoryOptions,
  saveProcessCollectionStatus,
  saveProcessPostReceiptNotes,
  saveProcess,
} from '../services/processesRepository'
import {
  createProcessMessage,
  deleteProcessMessage,
  listProcessMessages,
} from '../services/processMessagesRepository'
import {
  isCollectionScheduleRetainingStatus,
  isDtaLoadingScheduledStatus,
  isDtaTransitCompletedStatus,
  isProcessStatusFinalized,
  normalizeComparableText,
  postCollectionStatusOptions,
  processStatusOptions,
} from '../features/processes/processStatus'
import {
  isMaritimeCategory,
  isAirCategory,
  isLclDtaTransit,
} from '../features/processes/processCategories'
import { isCollectionReleased } from '../features/processes/deriveProcessStatus'
import { projectProcessesForViewer } from '../features/processes/customsVisibility'
import { getPendingFields } from '../features/processes/pendingFields'
import {
  applyArrivalDateEdit,
  applyCustomsEdit,
  EMPTY_CUSTOMS_CLEARANCE_FIELDS,
  hasArrivalSignal,
  hasCargoPresenceSignal,
  hasParameterizationSignal,
  sanitizeCustomsClearanceFields,
} from '../features/processes/arrivalCustoms'
import CollectionWindowsEditor from '../features/processes/CollectionWindowsEditor'
import { getCollectionWindows } from '../utils/collectionWindows'
import { canSeeProcessName } from '../features/processes/processNameAccess'
import {
  canSeePurchaseOrderDetailsForRole,
  clearRemovedPurchaseOrderLinks,
  getPurchaseOrderSearchTerms,
  normalizePurchaseOrders,
} from '../features/processes/purchaseOrders'
import { matchesContainerSearch } from '../features/processes/containers'
import {
  applyEtdEdit,
  applyShipmentConfirmation,
  getLocalDateKey,
  isShipmentConfirmed,
} from '../features/processes/shipmentConfirmation'
import { resolveProcessDangerousGoods } from '../features/processes/operationalOptions'
import {
  canonicalizeIncoterm,
  validateProcessDraft,
} from '../features/processes/processDraftValidation'
import {
  getAutomaticEstimatedDeliveryDate,
  getEstimatedDeliveryDate,
} from '../utils/deliveryForecast'
import {
  buildPendingPostReceiptImages,
  MAX_POST_RECEIPT_IMAGES,
  normalizeDraftPostReceiptImages,
  normalizePostReceiptImages,
  revokePostReceiptImagePreview,
} from '../utils/postReceiptImages'
import {
  deletePostReceiptImages,
  getAddedPostReceiptImages,
  getRemovedPostReceiptImages,
  resolvePostReceiptImagesForSave,
} from '../services/postReceiptImagesStorage'
import { buildActionErrorMessage } from '../utils/errorMessages'
import { getReturnLabel, readProcessLinkFromSearch, readReturnTo } from '../utils/processNavigation'
import { useUnsavedChanges, useUnsavedChangesGuard } from '../contexts/UnsavedChangesContext'
import { areProcessDraftsEquivalent } from '../features/processes/processDraftDirty'
import { applyHouseBlInput } from '../features/processes/houseBl'

// Conciliacao ERP (F1, somente leitura): fontes injetadas no modal. A API do
// DBCorp (F5) entra aqui como mais um objeto `ErpSource`. A fonte "ADMB Hub" le as
// colecoes que o servidor preenche (o modulo da fonte e' puro; as leituras entram aqui).
// Padrao do modal = a 1a fonte (ADMB Hub); a planilha e' o 2o item da lista.
const fupHubSource = createFupHubSource({
  loadMeta: loadFupHubMeta,
  loadHubRows: loadFupHubRows,
  loadPlanilha: loadFupPlanilhaRows,
  refresh: refreshFupHubNow,
})
const ERP_SOURCES = [fupHubSource, dbcorpXlsxSource]

// F3 (criar processos a partir do DBCorp): trava de MODULO (nao de instancia), para
// sobreviver a sair e voltar da pagina com o lote ainda em voo. Nao cobre 2 abas
// nem 2 admins (o Firestore lite nao tem transacao aqui).
let erpCreateInFlight = false

// Observacao do processo que existe no servidor mas cujo `saveProcess` rejeitou
// (o documento foi gravado; so' o que veio depois falhou, como o registro de auditoria).
const ERP_AUDIT_FAILURE_NOTE = 'falha só no registro de auditoria'

// Detalhe empilhado (remake mobile, F5): duracao da saida da camada (igual ao
// `m-push-out` de styles.css) e a camada de baixo (lista) que fica montada.
const DETAIL_LEAVE_MS = 420
// Aviso "Atualizações": por quanto tempo o botão de um processo que ACABOU de passar a pendente
// fica marcado como "novo" (gira + pulso; o anel do CSS dura 2 x 2,4 s).
const INTEGRATION_FRESH_MS = 5200
const NO_INTEGRATION_UPDATES = new Map()
const NO_FRESH_IDS = new Set()

function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)')?.matches)
}

// Quando `enabled` (mobile), envolve a lista num div que o detalhe recua e
// escurece (`m-stack-under`) e torna inerte (`inert` + aria-hidden: foco e leitor
// de tela nao alcancam a lista). O div e' SEMPRE o mesmo no mobile, entao a lista
// nao remonta ao abrir/fechar o detalhe. Fora do mobile devolve os filhos.
function ListStack({ enabled, isUnder, isInert, innerRef, onClickCapture, children }) {
  if (!enabled) return children
  return (
    <div
      className={`m-stack${isUnder ? ' m-stack-under' : ''}`}
      ref={innerRef}
      inert={isInert ? '' : undefined}
      aria-hidden={isInert ? 'true' : undefined}
      onClickCapture={onClickCapture}
    >
      {children}
    </div>
  )
}

const emptyDraft = () => ({
  id: '',
  name: '',
  category: 'FCL',
  processNumber: '',
  destination: '',
  etd: '',
  eta: '',
  etaOriginal: '',
  processStatus: processStatusOptions[0],
  containerQuantity: 0,
  palletQuantity: 0,
  processNotes: '',
  carrierName: '',
  warehouseDeliveryDateOverride: '',
  postReceiptNotes: '',
  postReceiptImages: [],
  cargoReceivedAt: '',
  items: [{ id: `ITEM-${Date.now()}`, commercialName: '', quantity: 0 }],
  berthed: false,
  arrived: false,
  cargoPresenceInformed: false,
  duimpStatus: '',
  parameterizationChannel: '',
  clearanceCompletedAt: '',
  // F17.3b (D-12): DUIMP completa (numero + datas), conferencia, exigencia.
  duimpNumber: '',
  duimpRegisteredAt: '',
  parameterizedAt: '',
  customsInspectionScheduledAt: '',
  customsRequirement: false,
  customsRequirementNotes: '',
  collectionStatus: '',
  collectionWindows: [],
  collectionScheduledAt: '',
  // F17.3a (D-13): chegada com data, CE/terminal, free time, presenca de
  // carga com data, marcador de aproximacao (migracao).
  berthedAt: '',
  arrivedAt: '',
  cargoPresenceInformedAt: '',
  ceMercante: '',
  ceHouse: '',
  terminalName: '',
  freeTimeDays: '',
  demurrageDailyRateUsd: '',
  migratedApproxFields: [],
  licenses: [],
  purchaseOrders: [],
  dtaStatus: '',
  dtaLoadingScheduledAt: '',
  dtaArrivalAtItajai: '',
  // F17.2a (D-1): identificacao, carga por modal, embarque e transito.
  supplierName: '',
  originLocation: '',
  berthPort: '',
  incoterm: '',
  forwarderName: '',
  unNumber: '',
  imoClass: '',
  shippedAt: '',
  vesselName: '',
  voyage: '',
  vesselImo: '',
  flightNumber: '',
  masterBl: '',
  houseBl: '',
  mawb: '',
  hawb: '',
  transshipmentPort: '',
  transshipmentEtd: '',
  dangerousGoods: false,
  transshipment: false,
  grossWeightKg: 0,
  volumeM3: 0,
  chargeableWeightKg: 0,
  packagesQuantity: 0,
  containers: [],
})

const isRestrictedCategory = (category) => ['FCL', 'LCL', 'AEREO'].includes(category)

function getDestinationLabel(category) {
  return category === 'AEREO' ? 'Aeroporto de Destino' : 'Porto de Atracação'
}

function formatDate(value) {
  if (!value) return '-'
  const date = new Date(`${value}T00:00:00`)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date)
}

function getEstimatedDeliveryLabel(process) {
  return formatDate(getEstimatedDeliveryDate(process))
}

function getAutomaticEstimatedDeliveryLabel(process) {
  return formatDate(getAutomaticEstimatedDeliveryDate(process))
}

function canShowProcessName(process, canSeeName) {
  return canSeeName || !isRestrictedCategory(process.category)
}

function hasUpdatedEta(process) {
  return Boolean(process?.eta && process?.etaOriginal && process.etaOriginal !== process.eta)
}

function getEtaDisplayClassName(process, baseClassName = '') {
  return [baseClassName, hasUpdatedEta(process) ? 'eta-detail-highlight' : '']
    .filter(Boolean)
    .join(' ')
}

function hasPostReceiptContent(process) {
  return Boolean(
    String(process?.postReceiptNotes ?? '').trim() ||
      normalizePostReceiptImages(process?.postReceiptImages).length > 0
  )
}

function keepsCollectionSchedule(status) {
  return isCollectionScheduleRetainingStatus(status)
}

function shouldEditCollectionSchedule(status) {
  return status === 'Coleta Agendada' || normalizeComparableText(status) === 'carga a caminho do cd'
}

function canUsePostCollectionStatuses(process) {
  return Boolean(getCollectionWindows(process).length && keepsCollectionSchedule(process.collectionStatus))
}

function getCollectionStatusOptions(process) {
  if (canUsePostCollectionStatuses(process)) return collectionStatusOptions

  return collectionStatusOptions.filter(
    (item) =>
      !postCollectionStatusOptions.includes(item) &&
      normalizeComparableText(item) !== 'carga a caminho do cd'
  )
}

function isDtaLoadingScheduled(status) {
  return isDtaLoadingScheduledStatus(status)
}

function isDtaTransitCompleted(status) {
  return isDtaTransitCompletedStatus(status)
}

function sanitizeProcessItems(items) {
  const normalizedItems = Array.isArray(items) ? items : []

  return normalizedItems
    .map((item, index) => ({
      id:
        typeof item?.id === 'string' && item.id.trim()
          ? item.id.trim()
          : `ITEM-${Date.now()}-${index}`,
      commercialName: String(item?.commercialName ?? '').trim(),
      quantity: Math.max(0, Number(item?.quantity) || 0),
      // F17.2c (D-4): preserva `poNumber` bruto - a filtragem por
      // categoria/lista de POs valida e' do repositorio (D-3).
      ...(typeof item?.poNumber === 'string' && item.poNumber.trim()
        ? { poNumber: String(item.poNumber).trim() }
        : {}),
      // F17.2d-1 (D-3): preserva o cru de carga perigosa POR ITEM - a
      // normalizacao/allowlist e' do repositorio.
      ...(item?.dangerousGoods === true
        ? {
            dangerousGoods: true,
            unNumber: String(item.unNumber ?? '').trim(),
            imoClass: String(item.imoClass ?? ''),
          }
        : {}),
    }))
    .filter((item) => item.commercialName || item.quantity > 0)
}

function isCdEnRouteStatusForFilter(value) {
  return normalizeComparableText(value) === 'carga a caminho do cd'
}

function normalizeItemName(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
}

function normalizeSpreadsheetHeader(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
}

function extractItemsFromWorksheet(file) {
  return file.arrayBuffer().then((buffer) => {
    return import('xlsx').then(({ read, utils }) => {
      const workbook = read(buffer, { type: 'array' })
      const firstSheetName = workbook.SheetNames[0]

      if (!firstSheetName) {
        throw new Error('A planilha não possui abas válidas.')
      }

      const sheet = workbook.Sheets[firstSheetName]
      const rows = utils.sheet_to_json(sheet, { header: 1, defval: '' })

      if (rows.length === 0) {
        throw new Error('A planilha enviada está vazia.')
      }

      const headerRow = rows[0].map((value) => normalizeSpreadsheetHeader(value))
      let commercialNameIndex = headerRow.findIndex(
        (value) => value.includes('nome') || value.includes('descricao') || value.includes('produto')
      )
      let quantityIndex = headerRow.findIndex(
        (value) => value.includes('quant') || value.includes('qtd')
      )

      if (commercialNameIndex < 0) commercialNameIndex = 0
      if (quantityIndex < 0) quantityIndex = 1

      const importedItems = rows
        .slice(1)
        .map((row, index) => ({
          id: `ITEM-IMPORT-${Date.now()}-${index}`,
          commercialName: String(row[commercialNameIndex] ?? '').trim(),
          quantity: Math.max(0, Number(row[quantityIndex]) || 0),
        }))
        .filter((item) => item.commercialName || item.quantity > 0)

      if (importedItems.length === 0) {
        throw new Error('Nenhum item válido foi encontrado na planilha.')
      }

      return importedItems
    })
  })
}

// DUIMP sob aguas (D-2): sem presenca de carga o rascunho MANTEM n./datas/
// canal da DUIMP (o admin registra antes da atracacao); so' o desembaraco e
// a coleta sao zerados.
function sanitizeCustomsWithoutPresence(draft) {
  return sanitizeCustomsClearanceFields(
    { ...draft, cargoPresenceInformed: false, cargoPresenceInformedAt: '' },
    { trimText: false }
  )
}

// Sem atracacao/chegada a DUIMP so' sobrevive com "Embarque confirmado"
// (`shippedAt` real, `isShipmentConfirmed`); sem embarque, zera tudo.
function sanitizeCustomsWithoutArrival(draft) {
  if (!isShipmentConfirmed(draft)) return { ...EMPTY_CUSTOMS_CLEARANCE_FIELDS }
  return sanitizeCustomsWithoutPresence(draft)
}

function sanitizeCustoms(draft, incomingWindows = null) {
  if (!hasCargoPresenceSignal(draft)) {
    return {
      ...draft,
      cargoPresenceInformed: false,
      cargoPresenceInformedAt: '',
      ...sanitizeCustomsWithoutPresence(draft),
      collectionStatus: '',
      collectionWindows: [],
      collectionScheduledAt: '',
    }
  }
  // F17.3b (D-12): DUIMP completa (numero + datas), canal, conferencia,
  // exigencia e desembaraco (pre-preenchido no Verde) derivados a partir das
  // datas/legado (`sanitizeCustomsClearanceFields`).
  const next = { ...draft, ...sanitizeCustomsClearanceFields(draft, { trimText: false }) }
  if (!hasParameterizationSignal(next)) {
    return { ...next, collectionStatus: '', collectionWindows: [], collectionScheduledAt: '' }
  }
  // F17.2b (D-4/D-5): gate unico - desembaraco concluido (AD-1) E todas as
  // anuencias (`licenses[]`, com compat MAPA) deferidas. Bloqueia tambem o
  // AEREO (mudanca intencional do spec D5).
  if (!isCollectionReleased(next)) {
    return { ...next, collectionStatus: '', collectionWindows: [], collectionScheduledAt: '' }
  }
  if (!keepsCollectionSchedule(next.collectionStatus)) {
    return { ...next, collectionWindows: [], collectionScheduledAt: '' }
  }
  if (incomingWindows !== null) {
    return { ...next, collectionWindows: incomingWindows }
  }
  return next
}

function sanitizeDraft(currentDraft, overrides = {}) {
  const draft = {
    ...currentDraft,
    ...overrides,
    // AD-1: canonicaliza o incoterm (trim + maiusculas) ANTES de validar/
    // gravar - incoterm legado em caixa baixa/com espaco ('fob', ' Fob ')
    // nao pode travar o save; so' bloqueia (na validacao) se, depois de
    // canonicalizado, continuar fora da lista de Incoterms 2020.
    incoterm: canonicalizeIncoterm(overrides.incoterm ?? currentDraft.incoterm),
    containerQuantity: Math.max(
      0,
      Number(overrides.containerQuantity ?? currentDraft.containerQuantity) || 0
    ),
    palletQuantity: Math.max(0, Number(overrides.palletQuantity ?? currentDraft.palletQuantity) || 0),
    items: Array.isArray(overrides.items ?? currentDraft.items)
      ? [...(overrides.items ?? currentDraft.items)]
      : [],
  }
  const incomingWindows = Array.isArray(overrides.collectionWindows)
    ? overrides.collectionWindows
    : null

  if (isMaritimeCategory(draft.category)) {
    // LCL que atraca em porto diferente do destino segue por DTA: o fluxo de
    // DTA so' e' mantido com atracacao (mesmo gating do aereo, sem travar a
    // presenca de carga).
    const keepsDta = isLclDtaTransit(draft)
    const next = {
      ...draft,
      arrived: false,
      arrivedAt: '',
    }
    if (!keepsDta) {
      next.dtaStatus = ''
      next.dtaLoadingScheduledAt = ''
      next.dtaArrivalAtItajai = ''
    }
    if (!hasArrivalSignal(next)) {
      return {
        ...next,
        dtaStatus: '',
        dtaLoadingScheduledAt: '',
        dtaArrivalAtItajai: '',
        cargoPresenceInformed: false,
        cargoPresenceInformedAt: '',
        ...sanitizeCustomsWithoutArrival(next),
        collectionStatus: '',
        collectionWindows: [],
        collectionScheduledAt: '',
      }
    }
    if (keepsDta && !isDtaLoadingScheduled(next.dtaStatus)) {
      next.dtaLoadingScheduledAt = ''
      next.dtaArrivalAtItajai = ''
    }
    return sanitizeCustoms(next, incomingWindows)
  }

  if (isAirCategory(draft.category)) {
    const next = { ...draft, berthed: false, berthedAt: '' }
    if (!hasArrivalSignal(next)) {
      return {
        ...next,
        dtaStatus: '',
        dtaLoadingScheduledAt: '',
        dtaArrivalAtItajai: '',
        cargoPresenceInformed: false,
        cargoPresenceInformedAt: '',
        ...sanitizeCustomsWithoutArrival(next),
        collectionStatus: '',
        collectionWindows: [],
        collectionScheduledAt: '',
      }
    }
    if (!isDtaLoadingScheduled(next.dtaStatus)) {
      next.dtaLoadingScheduledAt = ''
      next.dtaArrivalAtItajai = ''
    }
    if (!isDtaTransitCompleted(next.dtaStatus)) {
      next.cargoPresenceInformed = false
      next.cargoPresenceInformedAt = ''
    }
    return sanitizeCustoms(next, incomingWindows)
  }

  return {
    ...draft,
    berthed: false,
    arrived: false,
    berthedAt: '',
    arrivedAt: '',
    dtaStatus: '',
    dtaLoadingScheduledAt: '',
    dtaArrivalAtItajai: '',
    cargoPresenceInformed: false,
    cargoPresenceInformedAt: '',
    ...EMPTY_CUSTOMS_CLEARANCE_FIELDS,
    collectionStatus: '',
    collectionWindows: [],
    collectionScheduledAt: '',
  }
}

export default function ProcessesPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const { profile, toggleFavoriteProcess } = useAuth()
  const toast = useToast()
  const isAdmin = profile?.role === 'admin'
  const canSeeName = canSeeProcessName(profile?.role)
  // Referencia/fornecedor de cada PO do CONSOLIDADO: so admin/logistica (independe do nome).
  const canSeePoDetails = canSeePurchaseOrderDetailsForRole(profile?.role)
  // Refino F4b: na lista, o desktop (>= 1041px) tem cabecalho proprio
  // (eyebrow + "Fila de chegadas" + acoes) dentro do ProcessListView.
  const isDesktopLayout = useMediaQuery('(min-width: 1041px)')
  // Remake mobile (F5): <= 720px o detalhe e' uma camada empilhada sobre a lista,
  // que continua montada atras (`inert`). Leitura LAZY: sem piscar a arvore errada.
  const isMobileStackQuery = useMediaQuery('(max-width: 720px)')
  const isMobileStack = isMobileStackQuery && !isDesktopLayout
  // S11 (K): pós-recebimento legado só leitura; fotos e avarias ficam na Conferência do Relatório de Carga.
  const canEditPostReceiptNotes = false
  const canEditCollectionStatus = isAdmin || profile?.role === 'logistica'
  const hasUnlimitedMessages = isAdmin
  const favoriteProcessIds = profile?.favoriteProcessIds ?? []
  // DUIMP sob aguas (D-1/D-3): `rawProcesses` e' o que veio do Firestore;
  // `processes` e' a visao por perfil (roles restritos nao veem os campos
  // aduaneiros nem o status de DUIMP antes da atracacao). Admin/logistica =
  // identidade. Todo o resto da pagina le `processes`.
  const [rawProcesses, setProcesses] = useState([])
  const processes = useMemo(
    () => projectProcessesForViewer(rawProcesses, profile?.role),
    [rawProcesses, profile?.role]
  )
  const [selectedProcessId, setSelectedProcessId] = useState(null)
  // Tela de origem quando o detalhe foi aberto por deep link (Dashboard, paleta,
  // notificacoes): o "Voltar" retorna a ela. Vazio = abriu pela fila -> volta a fila.
  const [detailReturnTo, setDetailReturnTo] = useState('')
  const [draft, setDraft] = useState(emptyDraft())
  const [viewMode, setViewMode] = useState('list')
  const [detailTab, setDetailTab] = useState('general')

  // UX-3a (D6): baseline gravada no MESMO objeto passado ao setDraft ao
  // entrar em create/edit (handleCreateMode/handleEditMode, unicos pontos
  // que entram nesses viewModes). isDirty compara o draft atual contra ela.
  const baselineRef = useRef(null)
  const { requestLeave } = useUnsavedChanges()
  const isDirty = useMemo(() => {
    if (viewMode !== 'create' && viewMode !== 'edit') return false
    return !areProcessDraftsEquivalent(draft, baselineRef.current)
  }, [draft, viewMode])
  useUnsavedChangesGuard(isDirty)

  // UX-3b (D4): validacao ao vivo so' DEPOIS da 1a tentativa de salvar
  // (`hasAttemptedSave`) - falso ao entrar em create/edit e apos salvar com
  // sucesso. Roda sobre o rascunho SANEADO (D2) - a cascata de `sanitizeDraft`
  // ja zera os campos que o form esconde, entao nao ha erro em campo invisivel.
  const [hasAttemptedSave, setHasAttemptedSave] = useState(false)
  const [processFocusRequest, setProcessFocusRequest] = useState(null)
  const processFieldErrors = useMemo(() => {
    if (!hasAttemptedSave) return {}
    return validateProcessDraft(sanitizeDraft(draft)).errors
  }, [hasAttemptedSave, draft])

  // F15.3: swipe-back (borda esquerda) volta detalhe→lista e sub-edições→
  // detalhe, imitando o gesto do iOS. Touch-only (desktop não é afetado).
  // O wizard (create/edit) trata o próprio swipe por passo no ProcessForm.
  // F5: no mobile o detalhe empilhado volta pelo `useEdgeSwipeBack` (acompanha o
  // dedo); o `useSwipe` segue no tablet e nos sub-modos de edicao, e os dois
  // nunca ficam ativos juntos.
  useSwipe({
    enabled:
      (viewMode === 'detail' && !isMobileStack) ||
      viewMode === 'collection-status-edit' ||
      viewMode === 'post-receipt-edit',
    onSwipeRight: () => (viewMode === 'detail' ? handleBackFromDetail() : setViewMode('detail')),
  })

  // Detalhe empilhado (F5): estado da saida animada, refs da camada de baixo
  // (lista) e do que abriu o detalhe (foco e rolagem voltam ao fechar).
  const [isDetailLeaving, setIsDetailLeaving] = useState(false)
  const surfaceRef = useRef(null)
  const listStackRef = useRef(null)
  const detailLeaveTimerRef = useRef(0)
  const lastListTargetRef = useRef(null)
  const detailOpenerRef = useRef(null)
  const listScrollYRef = useRef(0)
  const wasDetailRef = useRef(false)
  const backFromDetailRef = useRef(null)
  useEdgeSwipeBack({
    enabled: isMobileStack && viewMode === 'detail',
    getTarget: () => {
      const root = surfaceRef.current
      if (!root) return null
      return Array.from(root.children).find((node) => node.classList.contains('process-detail-view')) ?? null
    },
    getUnder: () => listStackRef.current,
    onBack: () => requestCloseDetail(),
  })

  useEffect(() => {
    if (viewMode === 'detail') return
    window.clearTimeout(detailLeaveTimerRef.current)
    detailLeaveTimerRef.current = 0
    setIsDetailLeaving(false)
  }, [viewMode])

  useEffect(() => () => window.clearTimeout(detailLeaveTimerRef.current), [])

  // Ao voltar da camada de detalhe para a lista (mobile): rolagem da lista e foco
  // no cartao/botao que abriu o detalhe. A lista nao remonta (continua atras).
  useEffect(() => {
    const isDetail = viewMode === 'detail'
    const wasDetail = wasDetailRef.current
    wasDetailRef.current = isDetail
    if (!isMobileStack || !wasDetail || viewMode !== 'list') return undefined
    const opener = detailOpenerRef.current
    detailOpenerRef.current = null
    const savedScrollY = listScrollYRef.current
    const frame = window.requestAnimationFrame(() => {
      if (Math.abs(window.scrollY - savedScrollY) > 1) window.scrollTo(0, savedScrollY)
      if (opener?.isConnected) opener.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [viewMode, isMobileStack])

  // F15.3: transição push/pop — a lista só anima quando o usuário VOLTA de
  // outra view (pop); no primeiro mount fica parada. Flag one-shot: liga na
  // primeira saída da lista e nunca desliga — a classe só tem efeito no
  // MOUNT do ProcessListView (o conditional remonta a cada retorno), e todo
  // mount depois da primeira saída é um retorno. Um ref não funciona aqui:
  // re-renders logo após o retorno removeriam a classe e cancelariam a
  // animação no meio.
  const [hasLeftListOnce, setHasLeftListOnce] = useState(false)
  useEffect(() => {
    if (viewMode !== 'list') setHasLeftListOnce(true)
  }, [viewMode])
  const listReturnClass = hasLeftListOnce ? 'view-pop' : ''
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [isExporting, setIsExporting] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('Todos')
  const [etaStartDate, setEtaStartDate] = useState('')
  const [etaEndDate, setEtaEndDate] = useState('')
  const [operationFilter, setOperationFilter] = useState('Todos')
  const [isErpReconcileOpen, setIsErpReconcileOpen] = useState(false)
  // PR 3 (Importar do DBCorp): referencia do ERP, so' admin. Lida de uma vez
  // (`latest` + hints do mesmo snapshot) e trocada pelo retorno do save. A trava
  // de gravacao e' da PAGINA (o modal continua montado ao fechar).
  const [erpReference, setErpReference] = useState(null)
  const [isSavingErpReference, setIsSavingErpReference] = useState(false)
  const [isCreatingErpProcesses, setIsCreatingErpProcesses] = useState(false)
  const erpSaveInFlightRef = useRef(false)
  const erpReferenceSeqRef = useRef(0)
  // Aviso "Atualizações" das integrações (so' admin): Map<processId, aviso> lido ao montar e ao voltar o foco
  // da janela, e o Set dos que passaram a pendente entre duas leituras (anima so' esses).
  const [integrationUpdates, setIntegrationUpdates] = useState(NO_INTEGRATION_UPDATES)
  const [integrationFreshIds, setIntegrationFreshIds] = useState(NO_FRESH_IDS)
  const isPageMountedRef = useRef(true)

  // Filtros ativos: usado pra renderizar pills de filtros com X
  const hasActiveFilters =
    Boolean(searchTerm) ||
    categoryFilter !== 'Todos' ||
    Boolean(etaStartDate) ||
    Boolean(etaEndDate) ||
    operationFilter !== 'Todos'
  const [error, setError] = useState('')
  const [messagesError, setMessagesError] = useState('')
  const [processMessages, setProcessMessages] = useState([])
  const [isLoadingMessages, setIsLoadingMessages] = useState(false)
  const [nextShippingProposal, setNextShippingProposal] = useState(null)
  const [nextShippingReloadKey, setNextShippingReloadKey] = useState(0)
  const [isSendingMessage, setIsSendingMessage] = useState(false)
  const [deletingMessageId, setDeletingMessageId] = useState('')
  const [isImportingItems, setIsImportingItems] = useState(false)
  const [isUploadingPostReceiptImages, setIsUploadingPostReceiptImages] = useState(false)
  const [selectedPostReceiptImageIndex, setSelectedPostReceiptImageIndex] = useState(-1)
  const [itemSearchTerm, setItemSearchTerm] = useState('')
  const [messageDraft, setMessageDraft] = useState('')
  const [selectedItemName, setSelectedItemName] = useState('')
  const itemsSectionRef = useRef(null)
  const itemsFileInputRef = useRef(null)
  const latestDraftPostReceiptImagesRef = useRef([])
  const postReceiptGalleryTouchStartXRef = useRef(null)

  function cleanupPostReceiptImagePreviews(images) {
    normalizeDraftPostReceiptImages(images).forEach((image) => {
      revokePostReceiptImagePreview(image)
    })
  }

  useEffect(() => {
    let isMounted = true

    async function load() {
      setIsLoading(true)
      setError('')
      try {
        const loaded = await listProcesses()
        if (!isMounted) return
        setProcesses(loaded)
        setSelectedProcessId((currentId) => currentId ?? loaded.find((item) => !item.autoArchived)?.id ?? null)
      } catch (loadError) {
        if (isMounted) {
          setError(buildActionErrorMessage('Não foi possível carregar os processos.', loadError))
        }
      } finally {
        if (isMounted) setIsLoading(false)
      }
    }

    load()

    return () => {
      isMounted = false
    }
  }, [])

  useEffect(() => {
    isPageMountedRef.current = true
    return () => {
      isPageMountedRef.current = false
    }
  }, [])

  // PR 3: le a referencia do ERP (so' admin). Falha de leitura nao usa o `error`
  // da pagina: so' o console, e o detalhe segue sem aviso. O resultado so' vale
  // se nenhuma gravacao comecou depois do inicio da leitura (seq).
  useEffect(() => {
    if (!isAdmin) return undefined
    let isMounted = true
    const seqAtStart = erpReferenceSeqRef.current

    async function loadReference() {
      try {
        const loaded = await loadErpReference()
        if (!isMounted || erpReferenceSeqRef.current !== seqAtStart) return
        setErpReference(loaded)
      } catch (loadError) {
        console.warn('Não foi possível carregar a referência do ERP.', loadError)
      }
    }

    loadReference()

    return () => {
      isMounted = false
    }
  }, [isAdmin])

  // Aviso "Atualizações": le os avisos pendentes (so' admin; os demais perfis nao fazem consulta alguma) ao
  // montar e quando a aba volta a ficar visivel. Falha de leitura (ex.: regras ainda nao publicadas) nao usa o
  // `error` da pagina: so' o console, e a lista segue com o que ja tinha. A 1a leitura nao anima nada;
  // depois, so' o processo que PASSOU a pendente ganha gira + pulso.
  useEffect(() => {
    if (!isAdmin) return undefined
    let isMounted = true
    let isLoadingUpdates = false
    let previousIds = null
    let freshTimer = null

    async function loadUpdates() {
      if (isLoadingUpdates) return
      isLoadingUpdates = true
      try {
        const loaded = await loadPendingIntegrationUpdates()
        if (!isMounted) return
        const fresh = new Set()
        // Movimento reduzido: nenhum botão é marcado como "novo" (sem gira + pulso).
        if (previousIds && !prefersReducedMotion()) {
          for (const processId of loaded.keys()) {
            if (!previousIds.has(processId)) fresh.add(processId)
          }
        }
        previousIds = new Set(loaded.keys())
        setIntegrationUpdates(loaded)
        setIntegrationFreshIds(fresh.size > 0 ? fresh : NO_FRESH_IDS)
        window.clearTimeout(freshTimer)
        if (fresh.size > 0) {
          freshTimer = window.setTimeout(() => {
            if (isMounted) setIntegrationFreshIds(NO_FRESH_IDS)
          }, INTEGRATION_FRESH_MS)
        }
      } catch (loadError) {
        console.warn(
          buildActionErrorMessage('Não foi possível carregar as atualizações das integrações.', loadError)
        )
      } finally {
        isLoadingUpdates = false
      }
    }

    function handleVisibility() {
      if (document.visibilityState === 'visible') loadUpdates()
    }

    loadUpdates()
    document.addEventListener('visibilitychange', handleVisibility)

    return () => {
      isMounted = false
      window.clearTimeout(freshTimer)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [isAdmin])

  // Detalhe: "Marcar como visto" gravou. A lista deixa de mostrar o aviso sem recarregar (o efeito acima só
  // relê ao montar e ao voltar o foco da aba) e o admin recebe a confirmação.
  const handleIntegrationUpdatesSeen = useCallback(
    (processId) => {
      setIntegrationUpdates((current) => {
        if (!current.has(processId)) return current
        const next = new Map(current)
        next.delete(processId)
        return next
      })
      toast.success('Atualizações marcadas como vistas.')
    },
    [toast]
  )

  // Formulario de edicao (so' admin; fatia 7a): liga os marcadores "Atualizacoes" no lugar do chip ERP dos campos que a
  // integracao cobre. O "visto" reaproveita o handler do detalhe (tira o aviso da lista e avisa o admin).
  const formIntegrationUpdates = useMemo(
    () => (isAdmin ? { actor: profile, onSeen: handleIntegrationUpdatesSeen } : null),
    [isAdmin, profile, handleIntegrationUpdatesSeen]
  )

  useEffect(() => {
    latestDraftPostReceiptImagesRef.current = draft.postReceiptImages
  }, [draft.postReceiptImages])

  useEffect(() => {
    return () => {
      cleanupPostReceiptImagePreviews(latestDraftPostReceiptImagesRef.current)
    }
  }, [])

  // Filtro da lista de Chegadas. Recebe os valores como parametro (em vez de ler
  // o estado) para a folha de filtros do mobile contar o resultado com valores
  // de rascunho (`applyListFilters` -> ProcessListView); `filteredProcesses`
  // abaixo usa os filtros aplicados de sempre.
  const applyListFilters = useCallback(({ searchTerm, categoryFilter, etaStartDate, etaEndDate, operationFilter }) => {
    return processes
      .filter((item) => {
        const query = searchTerm.trim().toLowerCase()
        const normalizedQuery = normalizeItemName(searchTerm)
        const today = getLocalDateKey(new Date())
        // F16.8 (swipe-to-arquivar): processos arquivados somem da lista
        // principal — só aparecem na seção "Arquivados" (admin), via
        // archivedProcesses abaixo.
        if (item.archived) return false

        const matchesCategory = categoryFilter === 'Todos' || item.category === categoryFilter
        const matchesEta =
          (!etaStartDate && !etaEndDate) ||
          (item.eta &&
            (!etaStartDate || item.eta >= etaStartDate) &&
            (!etaEndDate || item.eta <= etaEndDate))

        const matchesOperation =
          operationFilter === 'Todos' ||
          (operationFilter === 'Pós-chegada pendente' &&
            item.eta &&
            item.eta <= today &&
            ((isMaritimeCategory(item.category) && !hasArrivalSignal(item)) ||
              (isAirCategory(item.category) && !hasArrivalSignal(item)))) ||
          (operationFilter === 'Aguardando presença de carga' &&
            ((isMaritimeCategory(item.category) &&
              hasArrivalSignal(item) &&
              !hasCargoPresenceSignal(item)) ||
              (isAirCategory(item.category) &&
                isDtaTransitCompleted(item.dtaStatus) &&
                !hasCargoPresenceSignal(item)))) ||
          (operationFilter === 'DUIMP pendente' &&
            hasCargoPresenceSignal(item) &&
            (!item.duimpStatus || item.duimpStatus !== 'Parametrizada')) ||
          (operationFilter === 'Coleta pendente' &&
            isCollectionReleased(item) &&
            (!item.collectionStatus || !keepsCollectionSchedule(item.collectionStatus))) ||
          (operationFilter === 'Coleta agendada' && keepsCollectionSchedule(item.collectionStatus)) ||
          (operationFilter === 'DTA em andamento' &&
            (isAirCategory(item.category) || isLclDtaTransit(item)) &&
            hasArrivalSignal(item) &&
            item.dtaStatus &&
            !isDtaTransitCompleted(item.dtaStatus)) ||
          (operationFilter === 'Dados pendentes' && getPendingFields(item).length > 0)

        if (!matchesCategory || !matchesEta || !matchesOperation) {
          return false
        }

        if (!query) return true
        const visibleName = canShowProcessName(item, canSeeName) ? item.name : ''
        const matchesItemName = (item.items ?? []).some((processItem) =>
          normalizeItemName(processItem?.commercialName).includes(normalizedQuery)
        )
        return [
          item.id,
          visibleName,
          item.destination,
          item.processNumber,
          item.category,
          item.eta,
          item.etd,
          item.processStatus,
          item.collectionStatus,
          ...getPurchaseOrderSearchTerms(item.purchaseOrders, canSeePoDetails),
          ...(item.items ?? []).map((processItem) => processItem?.poNumber ?? ''),
        ]
          .join(' ')
          .toLowerCase()
          .includes(query) || matchesItemName || matchesContainerSearch(item.containers, query)
      })
      .sort((left, right) => {
        if (!left.eta && !right.eta) return 0
        if (!left.eta) return 1
        if (!right.eta) return -1
        return left.eta.localeCompare(right.eta)
      })
  }, [canSeeName, canSeePoDetails, processes])

  const filteredProcesses = useMemo(
    () => applyListFilters({ searchTerm, categoryFilter, etaStartDate, etaEndDate, operationFilter }),
    [applyListFilters, categoryFilter, etaEndDate, etaStartDate, operationFilter, searchTerm]
  )

  // F16.8 (swipe-to-arquivar, admin-only): fonte da seção "Arquivados" —
  // sem os filtros de busca/categoria/ETA (é uma tela de gestão à parte,
  // não uma view filtrada da fila de chegadas).
  const archivedProcesses = useMemo(
    () => processes.filter((item) => item.archived),
    [processes]
  )

  const selectedProcess =
    processes.find((item) => item.id === selectedProcessId) ?? filteredProcesses[0] ?? null

  // PR 3: referencia do ERP do processo aberto (so' admin): o snapshot vigente +
  // o hint dele. `useMemo` mantem a identidade enquanto nada muda.
  const detailErpReference = useMemo(
    () =>
      isAdmin && erpReference && selectedProcess
        ? { snapshot: erpReference.snapshot, hint: erpReference.hintsByProcessId[selectedProcess.id] ?? null }
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- so' o id do processo importa
    [isAdmin, erpReference, selectedProcess?.id]
  )

  // Mesma referencia, para o formulario de edicao (so' admin e so' em edicao):
  // o chip "ERP" preenche o campo do rascunho. Mesmo shape do `detailErpReference`.
  const formErpReference = useMemo(
    () =>
      isAdmin && viewMode === 'edit' && erpReference && draft?.id
        ? { snapshot: erpReference.snapshot, hint: erpReference.hintsByProcessId[draft.id] ?? null }
        : null,
    [isAdmin, viewMode, erpReference, draft?.id]
  )

  // Atualiza o contexto de processo ativo para o SupportButton
  // Refino F2: `category` e `viewMode` alimentam o breadcrumb da topbar
  // ("Chegadas › <processo>", com a mascara de nome por categoria/role).
  useEffect(() => {
    setActiveProcess(selectedProcess ? { id: selectedProcess.id, name: selectedProcess.name, processNumber: selectedProcess.processNumber, destination: selectedProcess.destination, category: selectedProcess.category, viewMode } : null)
    return () => setActiveProcess(null)
  }, [selectedProcess?.id, selectedProcess?.name, selectedProcess?.processNumber, selectedProcess?.destination, selectedProcess?.category, viewMode])
  const canEditSelectedCollectionStatus =
    canEditCollectionStatus && canUsePostCollectionStatuses(selectedProcess)
  const draftPostReceiptImages = normalizeDraftPostReceiptImages(draft.postReceiptImages)
  const selectedProcessPostReceiptImages = normalizePostReceiptImages(selectedProcess?.postReceiptImages)
  const selectedPostReceiptImage =
    selectedPostReceiptImageIndex >= 0
      ? selectedProcessPostReceiptImages[selectedPostReceiptImageIndex] ?? null
      : null
  const isPostReceiptGalleryOpen = Boolean(selectedPostReceiptImage)

  useEffect(() => {
    setSelectedPostReceiptImageIndex(-1)
    postReceiptGalleryTouchStartXRef.current = null
  }, [selectedProcess?.id, viewMode])

  useEffect(() => {
    if (!isPostReceiptGalleryOpen) return undefined

    const previousBodyOverflow = document.body.style.overflow

    function handleKeyDown(event) {
      if (selectedProcessPostReceiptImages.length <= 1) return

      if (event.key === 'ArrowLeft') {
        setSelectedPostReceiptImageIndex((currentIndex) => {
          const safeCurrentIndex = currentIndex >= 0 ? currentIndex : 0
          return (
            (safeCurrentIndex - 1 + selectedProcessPostReceiptImages.length) %
            selectedProcessPostReceiptImages.length
          )
        })
      }

      if (event.key === 'ArrowRight') {
        setSelectedPostReceiptImageIndex((currentIndex) => {
          const safeCurrentIndex = currentIndex >= 0 ? currentIndex : 0
          return (safeCurrentIndex + 1) % selectedProcessPostReceiptImages.length
        })
      }
    }

    document.body.style.overflow = 'hidden'
    document.addEventListener('keydown', handleKeyDown)

    return () => {
      document.body.style.overflow = previousBodyOverflow
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isPostReceiptGalleryOpen, selectedProcessPostReceiptImages.length])

  const canShowMaritimeFlow = viewMode === 'edit' && isMaritimeCategory(draft.category)
  const canShowAirFlow = viewMode === 'edit' && isAirCategory(draft.category)
  const relatedActiveProcesses = useMemo(() => {
    if (!selectedItemName) return []

    const comparableItemName = normalizeItemName(selectedItemName)

    return processes
      .filter((process) => !isProcessStatusFinalized(process.processStatus))
      .map((process) => {
        const matchedItems = (process.items ?? []).filter(
          (item) => normalizeItemName(item.commercialName) === comparableItemName
        )

        if (matchedItems.length === 0) return null

        return {
          process,
          quantity: matchedItems.reduce((total, item) => total + (Number(item.quantity) || 0), 0),
        }
      })
      .filter(Boolean)
  }, [processes, selectedItemName])

  const visibleProcessItems = useMemo(() => {
    if (!selectedProcess) return []

    const normalizedQuery = normalizeItemName(itemSearchTerm)

    return [...(selectedProcess.items ?? [])]
      .sort((left, right) =>
        String(left?.commercialName ?? '').localeCompare(String(right?.commercialName ?? ''), 'pt-BR', {
          sensitivity: 'base',
        })
      )
      .filter((item) => {
        if (!normalizedQuery) return true
        return normalizeItemName(item?.commercialName).includes(normalizedQuery)
      })
  }, [itemSearchTerm, selectedProcess])

  const remainingMessages = Math.max(0, MAX_PROCESS_MESSAGES - processMessages.length)
  const messageLimitReached = !hasUnlimitedMessages && processMessages.length >= MAX_PROCESS_MESSAGES

  // Refino F2 (D7): a paleta de comandos ("Novo processo", so admin) navega
  // para /processos com state.openCreate e a pagina abre o modo de criacao —
  // mesmo caminho do botao "Novo processo" da lista (handleCreateMode).
  useEffect(() => {
    if (location.state?.openCreate && isAdmin) {
      handleCreateMode()
      // Consome o pedido: sem isso, recarregar a pagina reabriria a criacao
      // (o state fica no history entry).
      navigate(location.pathname, { replace: true, state: null })
    }
    // handleCreateMode e' declarada logo abaixo (function declaration);
    // a chave e' a navegacao (location.key), nao a identidade da funcao.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key, location.state?.openCreate, isAdmin])

  useEffect(() => {
    // Deep link por URL (`?processo=<id>&aba=<tab>`, e-mail do Relatorio de
    // Carga): o state tem prioridade (fluxos de notificacao/Dashboard).
    const linkFromSearch = location.state?.selectedProcessId
      ? null
      : readProcessLinkFromSearch(location.search)
    const processIdFromNotification =
      location.state?.selectedProcessId ?? linkFromSearch?.selectedProcessId

    if (!processIdFromNotification || processes.length === 0) {
      return
    }

    const processFromNotification = processes.find((item) => item.id === processIdFromNotification)

    if (!processFromNotification) {
      if (linkFromSearch) navigate(location.pathname, { replace: true, state: null })
      return
    }

    setSelectedProcessId(processFromNotification.id)
    setDraft(processFromNotification)
    setViewMode('detail')
    setDetailReturnTo(linkFromSearch ? '' : readReturnTo(location.state))
    setDetailTab(linkFromSearch ? linkFromSearch.detailTab : (location.state?.detailTab ?? 'messages'))
    setMessageDraft('')
    setMessagesError('')

    // Consome a query: sem isso, cada recarga de `processes` reabriria a aba
    // e a URL ficaria "grudada".
    if (linkFromSearch) navigate(location.pathname, { replace: true, state: null })
  }, [location.key, location.state, location.search, processes])

  useEffect(() => {
    if (viewMode !== 'detail' || !selectedProcess?.id) {
      setProcessMessages([])
      setIsLoadingMessages(false)
      setMessagesError('')
      return undefined
    }

    let isMounted = true

    async function loadMessages() {
      setIsLoadingMessages(true)
      setMessagesError('')
      try {
        const messages = await listProcessMessages(selectedProcess.id)
        if (isMounted) setProcessMessages(messages)
      } catch (loadError) {
        if (isMounted) {
          setMessagesError(
            buildActionErrorMessage('Não foi possível carregar as mensagens do processo.', loadError)
          )
        }
      } finally {
        if (isMounted) setIsLoadingMessages(false)
      }
    }

    loadMessages()

    return () => {
      isMounted = false
    }
  }, [selectedProcess?.id, viewMode])

  // Sugestao pendente da Next Shipping para o processo aberto (so' admin). Falha de leitura nao bloqueia a tela:
  // sem proposta visivel o admin ainda pode consultar a Next pelo botao.
  useEffect(() => {
    if (!isAdmin || viewMode !== 'detail' || !selectedProcess?.id) {
      setNextShippingProposal(null)
      return undefined
    }

    let isMounted = true
    loadNextShippingProposal(selectedProcess.id)
      .then((proposal) => {
        if (isMounted) setNextShippingProposal(proposal)
      })
      .catch(() => {
        if (isMounted) setNextShippingProposal(null)
      })

    return () => {
      isMounted = false
    }
  }, [isAdmin, selectedProcess?.id, viewMode, nextShippingReloadKey])

  function handleDraftChange(field, value) {
    setDraft((current) => {
      if (field === 'category') {
        return sanitizeDraft(current, {
          category: value,
          processNumber: value === 'CONSOLIDADO' ? '' : current.processNumber,
        })
      }
      if (field === 'destination') return { ...current, destination: String(value ?? '').toUpperCase() }
      // D-F3-1: campo unico "House BL" nos maritimos (limpa o `masterBl` legado e
      // restaura o par original se o valor voltar ao de antes).
      if (field === 'houseBl') return applyHouseBlInput(current, value, baselineRef.current)
      if (field === 'containerQuantity' || field === 'palletQuantity') {
        return { ...current, [field]: Math.max(0, Number(value) || 0) }
      }
      if (field === 'collectionWindows') {
        return sanitizeDraft(current, { [field]: value })
      }
      // F17.2d-1 (D-1, Q5): "Embarque confirmado" - editar o ETD sincroniza
      // `shippedAt` so' quando ja' estava sincronizado (`applyEtdEdit`); o
      // checkbox marca/desmarca copiando/zerando `shippedAt`.
      if (field === 'etd') {
        return applyEtdEdit(current, value)
      }
      if (field === 'shipmentConfirmed') {
        return applyShipmentConfirmation(current, Boolean(value))
      }
      // F17.2d-1 (D-5, Q4): editar `items` recalcula a flag/trio de carga
      // perigosa DERIVADA do processo (`resolveProcessDangerousGoods`).
      if (field === 'items') {
        return sanitizeDraft(current, {
          items: value,
          ...resolveProcessDangerousGoods(current, value),
        })
      }
      // F17.2d-1 (D-5, Q4): "Descartar classificação do processo" (legado
      // nao-perigoso de fato) - zera o trio manualmente.
      if (field === 'dangerousGoods' && value === false) {
        return { ...current, dangerousGoods: false, unNumber: '', imoClass: '' }
      }
      // F17.2c (D-4): remover uma PO limpa o vinculo dos itens que a
      // usavam (`clearRemovedPurchaseOrderLinks`).
      if (field === 'purchaseOrders') {
        // F17.2d-2 (D-8): `trimText: false` - o trim acontece so' na
        // gravacao (senao' o espaco digitado entre palavras em
        // referencia/fornecedor some a cada tecla).
        const nextPurchaseOrders = normalizePurchaseOrders(value, { trimText: false })
        return {
          ...current,
          purchaseOrders: nextPurchaseOrders,
          items: clearRemovedPurchaseOrderLinks(current.items ?? [], nextPurchaseOrders),
        }
      }
      // F17.2a (D-4): containerQuantity acompanha o tamanho do editor -
      // remover todos os containers zera a quantidade (a expansao lazy do
      // repositorio NAO ressuscita, ver D-4).
      if (field === 'containers') {
        const nextContainers = Array.isArray(value) ? value : []
        return { ...current, containers: nextContainers, containerQuantity: nextContainers.length }
      }
      // F17.3a (D-13): editar a data espelha o bool legado (`applyArrivalDateEdit`)
      // e passa pela cascata (limpar a data zera presenca/DUIMP/coleta).
      if (['berthedAt', 'arrivedAt', 'cargoPresenceInformedAt'].includes(field)) {
        return sanitizeDraft(applyArrivalDateEdit(current, field, value))
      }
      // F17.3b (D-12): editar registro/parametrizacao/canal passa por
      // `applyCustomsEdit` (recalcula `duimpStatus` pelas datas e
      // pre-preenche o desembaraco no Verde) antes da cascata.
      if (['duimpRegisteredAt', 'parameterizedAt', 'parameterizationChannel'].includes(field)) {
        return sanitizeDraft(applyCustomsEdit(current, field, value))
      }
      if (
        [
          'berthed',
          'arrived',
          'cargoPresenceInformed',
          'duimpStatus',
          'customsRequirement',
          'collectionStatus',
          'collectionScheduledAt',
          'licenses',
          'dtaStatus',
          'dtaLoadingScheduledAt',
          'dtaArrivalAtItajai',
          'berthPort',
        ].includes(field)
      ) {
        return sanitizeDraft(current, { [field]: value })
      }
      return { ...current, [field]: value }
    })
  }

  // "Voltar" do detalhe: para a tela de origem do deep link, senao para a fila.
  function handleBackFromDetail() {
    if (detailReturnTo) {
      const target = detailReturnTo
      setDetailReturnTo('')
      navigate(target)
      return
    }
    setViewMode('list')
  }
  backFromDetailRef.current = handleBackFromDetail

  // F5: no mobile o "Voltar" (botao ou gesto da borda) primeiro anima a saida da
  // camada (a lista volta do recuo) e so' depois troca o viewMode; movimento
  // reduzido e tablet/desktop voltam na hora, como sempre.
  function requestCloseDetail() {
    if (!isMobileStack || prefersReducedMotion()) {
      handleBackFromDetail()
      return
    }
    if (detailLeaveTimerRef.current) return
    setIsDetailLeaving(true)
    detailLeaveTimerRef.current = window.setTimeout(() => {
      detailLeaveTimerRef.current = 0
      backFromDetailRef.current?.()
    }, DETAIL_LEAVE_MS)
  }

  function rememberListTarget(event) {
    const node = event.target instanceof Element ? event.target.closest('[role="button"], button, a[href]') : null
    lastListTargetRef.current = node
  }

  function handleSelectProcess(processId) {
    if (isMobileStack) {
      const stack = listStackRef.current
      const active = document.activeElement
      detailOpenerRef.current =
        stack && active && active !== stack && stack.contains(active) ? active : lastListTargetRef.current
      listScrollYRef.current = window.scrollY
    }
    const process = processes.find((item) => item.id === processId)
    setDetailReturnTo('')
    setSelectedProcessId(processId)
    setDraft(process ?? emptyDraft())
    setViewMode('detail')
    setDetailTab('general')
    setMessageDraft('')
    setMessagesError('')
  }

  function handleCreateMode() {
    if (!isAdmin) return
    const nextDraft = emptyDraft()
    setDraft(nextDraft)
    baselineRef.current = nextDraft
    setHasAttemptedSave(false)
    setProcessFocusRequest(null)
    setViewMode('create')
  }

  // `focusKey` (opcional, string): campo para focar ao abrir o formulario — usado
  // por "Completar agora" (Dados pendentes). Chamado como onClick direto o 1o
  // argumento e' o evento, que e' ignorado.
  function handleEditMode(focusKey) {
    if (!selectedProcess || !isAdmin) return
    const nextDraft = {
      ...selectedProcess,
      items:
        selectedProcess.items?.length > 0
          ? selectedProcess.items
          : [{ id: `ITEM-${Date.now()}`, commercialName: '', quantity: 0 }],
    }
    setDraft(nextDraft)
    baselineRef.current = nextDraft
    setHasAttemptedSave(false)
    setProcessFocusRequest(
      typeof focusKey === 'string' && focusKey ? { key: focusKey, nonce: Date.now() } : null
    )
    setViewMode('edit')
  }

  function handlePostReceiptEditMode() {
    if (!selectedProcess || !canEditPostReceiptNotes) return
    cleanupPostReceiptImagePreviews(draft.postReceiptImages)
    setDraft({
      ...selectedProcess,
      items:
        selectedProcess.items?.length > 0
          ? selectedProcess.items
          : [{ id: `ITEM-${Date.now()}`, commercialName: '', quantity: 0 }],
    })
    setViewMode('post-receipt-edit')
  }

  function handleCollectionStatusEditMode() {
    if (!selectedProcess || !canEditCollectionStatus || !canUsePostCollectionStatuses(selectedProcess)) {
      return
    }
    cleanupPostReceiptImagePreviews(draft.postReceiptImages)
    setDraft({
      ...selectedProcess,
      collectionStatus: postCollectionStatusOptions.includes(selectedProcess.collectionStatus)
        ? selectedProcess.collectionStatus
        : '',
      items:
        selectedProcess.items?.length > 0
          ? selectedProcess.items
          : [{ id: `ITEM-${Date.now()}`, commercialName: '', quantity: 0 }],
    })
    setViewMode('collection-status-edit')
  }

  function handleCloseCollectionStatusEditMode() {
    cleanupPostReceiptImagePreviews(draft.postReceiptImages)
    setDraft(
      selectedProcess
        ? {
            ...selectedProcess,
            items:
              selectedProcess.items?.length > 0
                ? selectedProcess.items
                : [{ id: `ITEM-${Date.now()}`, commercialName: '', quantity: 0 }],
          }
        : emptyDraft()
    )
    setViewMode('detail')
    setDetailTab('process')
  }

  function handleClosePostReceiptEditMode() {
    cleanupPostReceiptImagePreviews(draft.postReceiptImages)
    setDraft(
      selectedProcess
        ? {
            ...selectedProcess,
            items:
              selectedProcess.items?.length > 0
                ? selectedProcess.items
                : [{ id: `ITEM-${Date.now()}`, commercialName: '', quantity: 0 }],
          }
        : emptyDraft()
    )
    setViewMode('detail')
    setDetailTab('process')
  }

  function handleOpenPostReceiptGallery(index) {
    if (selectedProcessPostReceiptImages.length === 0) return

    setSelectedPostReceiptImageIndex(
      Math.min(Math.max(Number(index) || 0, 0), selectedProcessPostReceiptImages.length - 1)
    )
  }

  function handleClosePostReceiptGallery() {
    setSelectedPostReceiptImageIndex(-1)
    postReceiptGalleryTouchStartXRef.current = null
  }

  function handleNavigatePostReceiptGallery(direction) {
    if (selectedProcessPostReceiptImages.length <= 1) return

    setSelectedPostReceiptImageIndex((currentIndex) => {
      const safeCurrentIndex = currentIndex >= 0 ? currentIndex : 0
      return (
        (safeCurrentIndex + Number(direction) + selectedProcessPostReceiptImages.length) %
        selectedProcessPostReceiptImages.length
      )
    })
  }

  function handlePostReceiptGalleryTouchStart(event) {
    postReceiptGalleryTouchStartXRef.current = event.touches?.[0]?.clientX ?? null
  }

  function handlePostReceiptGalleryTouchEnd(event) {
    const touchStartX = postReceiptGalleryTouchStartXRef.current
    const touchEndX = event.changedTouches?.[0]?.clientX ?? null

    postReceiptGalleryTouchStartXRef.current = null

    if (!Number.isFinite(touchStartX) || !Number.isFinite(touchEndX)) return

    const deltaX = touchEndX - touchStartX

    if (Math.abs(deltaX) < 48) return

    handleNavigatePostReceiptGallery(deltaX > 0 ? -1 : 1)
  }

  function handlePostReceiptDetailClick(event) {
    const clickedElement =
      event.target instanceof Element
        ? event.target.closest('.post-receipt-image-card--detail')
        : null

    if (!(clickedElement instanceof HTMLAnchorElement)) return

    const clickedImageUrl = String(clickedElement.getAttribute('href') ?? '').trim()
    const clickedImageIndex = selectedProcessPostReceiptImages.findIndex(
      (image) => image.url === clickedImageUrl
    )

    if (clickedImageIndex < 0) return

    event.preventDefault()
    handleOpenPostReceiptGallery(clickedImageIndex)
  }

  async function handlePostReceiptImagesUpload(event) {
    setIsUploadingPostReceiptImages(true)
    setError('')

    try {
      const uploadedImages = buildPendingPostReceiptImages(event.target.files)
      const currentImages = normalizeDraftPostReceiptImages(draft.postReceiptImages)

      if (currentImages.length + uploadedImages.length > MAX_POST_RECEIPT_IMAGES) {
        throw new Error(`Adicione no maximo ${MAX_POST_RECEIPT_IMAGES} imagens por observacao de CD.`)
      }

      setDraft((current) => ({
        ...current,
        postReceiptImages: [
          ...normalizeDraftPostReceiptImages(current.postReceiptImages),
          ...uploadedImages,
        ],
      }))
    } catch (uploadError) {
      setError(buildActionErrorMessage('Não foi possível carregar as imagens do CD.', uploadError))
    } finally {
      setIsUploadingPostReceiptImages(false)
      event.target.value = ''
    }
  }

  function handleRemovePostReceiptImage(imageId) {
    setDraft((current) => {
      const currentImages = normalizeDraftPostReceiptImages(current.postReceiptImages)
      const removedImage = currentImages.find((image) => image.id === imageId)

      if (removedImage) {
        revokePostReceiptImagePreview(removedImage)
      }

      return {
        ...current,
        postReceiptImages: currentImages.filter((image) => image.id !== imageId),
      }
    })
  }

  async function refreshProcesses(nextSelectedId = selectedProcessId) {
    const refreshed = await listProcesses()
    setProcesses(refreshed)
    setSelectedProcessId(nextSelectedId)
    return refreshed
  }

  // "Atualizar pela Next Shipping" no processo aberto (so' admin). So' esse processo. A Next nao altera o processo:
  // se trouxe algo novo, vira uma sugestao que aparece no card (recarregada aqui) para o admin aplicar ou ignorar.
  async function handleRefreshNextShipping() {
    if (!isAdmin || !selectedProcess?.id) return { outcome: '', counts: null }
    const result = await refreshNextShippingNow({ processId: selectedProcess.id })
    setNextShippingReloadKey((key) => key + 1)
    return result
  }

  // Aplicar grava as datas/navio no processo (servidor, com o admin como autor) e recarrega a lista.
  async function handleApplyNextShippingProposal() {
    if (!isAdmin || !selectedProcess?.id || !nextShippingProposal) return
    try {
      await applyNextShippingProposal({ processId: selectedProcess.id, signature: nextShippingProposal.signature })
    } catch (error) {
      // Sugestao velha ou processo editado: recarrega a sugestao para o card nao manter botoes que vao falhar de novo.
      setNextShippingReloadKey((key) => key + 1)
      throw error
    }
    setNextShippingProposal(null)
    try {
      await refreshProcesses(selectedProcess.id)
    } catch {
      // Ja aplicado: falha ao recarregar a lista nao pode aparecer como falha de "Aplicar" (a lista atualiza no proximo acesso).
    }
  }

  async function handleDismissNextShippingProposal() {
    if (!isAdmin || !selectedProcess?.id || !nextShippingProposal) return
    try {
      await dismissNextShippingProposal({ processId: selectedProcess.id, signature: nextShippingProposal.signature })
    } catch (error) {
      setNextShippingReloadKey((key) => key + 1)
      throw error
    }
    setNextShippingProposal(null)
  }

  async function handleSaveProcess() {
    if (!isAdmin) return
    setIsSaving(true)
    setError('')
    try {
      // UX-3b (D2/D4): valida o rascunho SANEADO (sanitizeDraft ja zera
      // campos que o form esconde) ANTES de sanitizeProcessItems (que
      // grampeia quantity - esconderia negativo/nao-numerico). Erro
      // bloqueia o save, liga a validacao ao vivo e manda o form pro 1o
      // campo invalido (passo + foco).
      const validation = validateProcessDraft(sanitizeDraft(draft))
      if (validation.firstKey) {
        setHasAttemptedSave(true)
        setProcessFocusRequest({ key: validation.firstKey, nonce: Date.now() })
        return
      }

      const payload = sanitizeDraft({
        ...draft,
        items: sanitizeProcessItems(draft.items),
      })
      if (viewMode === 'create') payload.etaOriginal = draft.eta
      else if (selectedProcess?.eta && draft.eta && selectedProcess.eta !== draft.eta) {
        payload.etaOriginal = selectedProcess.etaOriginal || selectedProcess.eta
      } else {
        payload.etaOriginal = selectedProcess?.etaOriginal || draft.etaOriginal || draft.eta
      }
      // F17.1a: `processStatus`/`cargoReceivedAt` agora sao resolvidos pelo
      // repositorio (deriveProcessStatus + resolveCargoReceivedAt no
      // `saveProcess`) - o atalho manual "Carga recebida -> estoque" saiu
      // daqui de proposito (ver PLAN.md D-B consequencia 3).
      const saved = await saveProcess(payload, profile)
      // C5.3 (Controle): devolução do vazio registrada -> nasce a lavação em Lavações. Só admin (acima), no navegador,
      // sem bloquear o save; se falhar, avisa e a reconciliação refaz ao abrir /lavacoes.
      import('../features/controle/washSync')
        .then(({ runWashSyncAfterProcessSave }) => runWashSyncAfterProcessSave({ before: selectedProcess, after: saved, actor: profile }))
        .then((result) => result?.created > 0 && toast.success('Lavação do contêiner registrada em Controle › Lavações.'))
        .catch(() => toast.warning('Processo salvo, mas a lavação do contêiner não foi registrada. Ela será refeita ao abrir Lavações.'))
      await refreshProcesses(saved.id)
      setDraft(saved)
      setViewMode('detail')
      setDetailTab('general')
      setHasAttemptedSave(false)
      setProcessFocusRequest(null)
      } catch (saveError) {
      const message = buildActionErrorMessage('Não foi possível salvar o processo.', saveError)
      setError(message)
      toast.error(message)
    } finally {
      setIsSaving(false)
    }
  }

  // Falha do save (lote parcial ou conferencia pos-save acusando incompleto): a
  // referencia em memoria nao e' mais confiavel (hints antigos podem ter sido
  // sobrescritos). Por isso recarrega do servidor (`loadErpReference` ja aplica a
  // checagem de completude); se a releitura tambem falhar, limpa a referencia
  // (sem chips) e avisa. O seq NAO volta atras: uma leitura que estava em voo
  // antes do save pode ter lido o estado de antes das gravacoes e e' descartada.
  async function reloadErpReferenceAfterFailedSave(seq) {
    let reloaded = null
    let reloadFailed = false
    try {
      reloaded = await loadErpReference()
    } catch (reloadError) {
      reloadFailed = true
      console.warn('Não foi possível recarregar a referência do ERP depois da falha ao salvar.', reloadError)
    }
    if (!isPageMountedRef.current || erpReferenceSeqRef.current !== seq) return
    setErpReference(reloadFailed ? null : reloaded)
    if (reloadFailed) {
      toast.warning(
        'Não foi possível confirmar a referência do ERP depois da falha ao salvar. Os avisos "ERP" foram ocultados: recarregue a página ou importe a planilha de novo.'
      )
    }
  }

  // PR 3 ("Importar do DBCorp"): grava a planilha ja conciliada como referencia
  // do ERP. Chamado pelo modal logo apos a conciliacao. A trava fica AQUI: o
  // modal continua montado e zera o estado local ao fechar, mas o save segue em
  // voo; um 2o save e' recusado ate o 1o terminar. Nada em `processes/{id}` e'
  // gravado: so' as colecoes da referencia (via servico).
  // `context` ({ loaded, source }, so' na importacao feita pelo modal): quando a fonte e' a planilha, as linhas lidas
  // vao para o servidor guardar o STATUS por item (o ADMB Hub nao tem STATUS). Falha aqui NUNCA derruba o save da
  // referencia: so' avisa. Nada em `processes/{id}`.
  async function keepFupPlanilhaStatus(context) {
    if (context?.source?.id !== 'dbcorp-xlsx') return
    const rows = context.loaded?.rows
    if (!Array.isArray(rows) || rows.length === 0) return
    try {
      await storeFupPlanilhaRows(rows)
    } catch (planilhaError) {
      if (isPageMountedRef.current) {
        toast.warning(
          buildActionErrorMessage(
            'A referência do ERP foi salva, mas não foi possível guardar o STATUS da planilha para o ADMB Hub.',
            planilhaError
          )
        )
      }
    }
  }

  async function handleSaveErpReference(result, context) {
    if (!isAdmin) throw new Error('Somente administradores podem salvar a referência do ERP.')
    if (erpSaveInFlightRef.current) {
      throw new Error('Outra importação ainda está salvando a referência do ERP. Aguarde e importe de novo.')
    }
    erpSaveInFlightRef.current = true
    erpReferenceSeqRef.current += 1
    const seq = erpReferenceSeqRef.current
    setIsSavingErpReference(true)
    try {
      const saved = await saveErpReferenceSnapshot(result, profile)
      if (isPageMountedRef.current && erpReferenceSeqRef.current === seq) setErpReference(saved.reference)
      await keepFupPlanilhaStatus(context)
      return saved
    } catch (saveError) {
      await reloadErpReferenceAfterFailedSave(seq)
      throw saveError
    } finally {
      erpSaveInFlightRef.current = false
      if (isPageMountedRef.current) setIsSavingErpReference(false)
    }
  }

  // F3 ("Criar processos" do Importar do DBCorp): cria os rascunhos escolhidos pelo
  // MESMO caminho do "Novo processo" (sanitizeDraft + validateProcessDraft +
  // saveProcess), um por vez. Antes de gravar, le a lista do servidor e reconfere
  // os embarques com ela (`recheck`, do modal): o que ja foi coberto e' pulado.
  // Nada financeiro entra: o rascunho so' tem as 18 chaves do nucleo puro, e
  // `pickErpDraftProcess` barra qualquer outra.
  async function handleCreateErpProcesses(drafts, { onProgress, recheck } = {}) {
    if (!isAdmin) throw new Error('Somente administradores podem criar processos a partir do DBCorp.')
    if (erpCreateInFlight) throw new Error('Outra criação de processos ainda está em andamento.')
    erpCreateInFlight = true
    setIsCreatingErpProcesses(true)
    try {
      const requested = Array.isArray(drafts) ? drafts : []
      // Lista fresca do servidor: vazia levaria a duplicar em massa, entao nao cria nada.
      const fresh = await listProcesses()
      if (!Array.isArray(fresh) || fresh.length === 0) {
        throw new Error('A lista de processos do servidor veio vazia: nada foi criado.')
      }
      const status = typeof recheck === 'function' ? recheck(fresh) : null
      if (!(status instanceof Map) || status.size === 0) {
        throw new Error('Não foi possível reconferir os embarques com a lista atual.')
      }

      const known = [...fresh]
      const createdEntries = []
      const created = []
      const skipped = []
      const failed = []
      let savesStarted = 0
      // Saves que rejeitaram (com o rascunho): so' viram "Com erro" se a lista recarregada nao
      // tiver um processo novo que case com o rascunho (mesma regra da reconferencia).
      const rejectedSaves = []

      for (let index = 0; index < requested.length; index += 1) {
        const draft = requested[index]
        const key = String(draft?.key ?? '')
        let name = String(draft?.process?.name ?? '').trim() || key
        let attemptedDraft = null
        try {
          const shape = pickErpDraftProcess(draft?.process)
          if (!shape.ok) {
            failed.push({ key, name, message: 'Rascunho inválido (forma)' })
          } else {
            name = String(shape.process.name).trim()
            const state = status.get(key)
            const twin = state?.creatable
              ? findExistingProcessForErpDraft({ ...draft, process: shape.process }, createdEntries)
              : null
            if (!state?.creatable) {
              skipped.push({ key, name, existingName: state?.existingName ?? '' })
            } else if (twin) {
              skipped.push({ key, name, existingName: String(twin.name ?? '') })
            } else {
              const payload = sanitizeDraft({
                ...emptyDraft(),
                ...shape.process,
                id: '',
                items: sanitizeProcessItems(shape.process.items),
              })
              payload.etaOriginal = shape.process.eta
              const invalidKey = validateProcessDraft(payload).firstKey
              if (invalidKey) {
                failed.push({ key, name, message: `Rascunho inválido (${invalidKey})` })
              } else {
                // Id = PROC-<ms>: um 2o create no mesmo milissegundo sobrescreveria o 1o.
                if (savesStarted > 0) await new Promise((resolve) => setTimeout(resolve, 1))
                savesStarted += 1
                attemptedDraft = { ...draft, process: shape.process }
                const saved = await saveProcess(payload, profile)
                attemptedDraft = null
                const entry = saved && typeof saved === 'object' ? saved : { ...payload, id: '' }
                const clash = entry.id ? known.find((item) => item.id === entry.id) : null
                if (clash) {
                  failed.push({
                    key,
                    name,
                    message: `Id repetido (${entry.id}): confira o processo ${clash.name ?? ''}`.trim(),
                  })
                } else {
                  known.push(entry)
                  createdEntries.push(entry)
                  created.push({ key, id: entry.id ?? '', name: entry.name ?? name })
                }
              }
            }
          }
        } catch (itemError) {
          const failure = { key, name, message: buildActionErrorMessage('Não foi possível salvar o processo.', itemError) }
          failed.push(failure)
          if (attemptedDraft) rejectedSaves.push({ failure, draft: attemptedDraft })
        }
        onProgress?.({ done: index + 1, total: requested.length })
      }

      let processes = known
      let refreshFailed = false
      try {
        processes = await refreshProcesses(selectedProcessId)
      } catch (refreshError) {
        refreshFailed = true
        console.warn('Não foi possível recarregar a lista depois de criar os processos.', refreshError)
        if (isPageMountedRef.current) setProcesses(known)
      }

      // Save que rejeitou depois de gravar o documento (o `setDoc` confirmou e o que veio
      // depois falhou, como o registro de auditoria): a reconferencia ja garantiu que nao
      // havia processo para o embarque, entao um processo NOVO na lista recarregada que case
      // com o rascunho (mesma regra da reconferencia, `findExistingProcessForErpDraft`) foi
      // criado neste lote e entra em `created` com a observacao. Ja' contados (lista fresca,
      // criados do lote e recuperados antes) nao valem. Sem casamento, ou sem a releitura
      // para confirmar, o item continua "Com erro".
      if (!refreshFailed && rejectedSaves.length > 0) {
        const reloaded = Array.isArray(processes) ? processes : []
        const claimedIds = new Set(known.map((item) => String(item?.id ?? '').trim()))
        for (const rejected of rejectedSaves) {
          const candidates = reloaded.filter((item) => !claimedIds.has(String(item?.id ?? '').trim()))
          const match = findExistingProcessForErpDraft(rejected.draft, candidates)
          if (!match) continue
          const matchId = String(match.id ?? '').trim()
          claimedIds.add(matchId)
          const failureIndex = failed.indexOf(rejected.failure)
          if (failureIndex >= 0) failed.splice(failureIndex, 1)
          created.push({
            key: rejected.failure.key,
            id: matchId,
            name: String(match.name ?? '').trim() || rejected.failure.name,
            note: ERP_AUDIT_FAILURE_NOTE,
          })
        }
      }

      // 1 audit do lote (alem do "Processo criado" de cada um, que o saveProcess grava).
      let auditFailed = false
      if (created.length > 0) {
        try {
          await createAuditEvent({
            action: 'Processos criados via DBCorp',
            actor: profile?.name ?? profile?.email ?? 'Sistema',
            target: formatErpCreationAuditTarget(created),
          })
        } catch (auditError) {
          auditFailed = true
          console.warn('Não foi possível registrar o audit do lote de criação via DBCorp.', auditError)
        }
      }

      if (isPageMountedRef.current) {
        if (created.length > 0 && failed.length === 0) {
          toast.success(
            created.length === 1
              ? '1 processo criado via DBCorp.'
              : `${created.length} processos criados via DBCorp.`
          )
        }
        if (failed.length > 0) {
          toast.warning(
            `${created.length} criado(s), ${failed.length} com erro. Veja o resultado na aba Criar processos.`
          )
        }
        if (refreshFailed) {
          toast.warning('A lista de processos não foi recarregada. Recarregue a página para ver os criados.')
        }
      }

      return { created, skipped, failed, processes, auditFailed, refreshFailed }
    } finally {
      erpCreateInFlight = false
      if (isPageMountedRef.current) setIsCreatingErpProcesses(false)
    }
  }

  async function handleSaveCollectionStatus() {
    if (!canEditCollectionStatus || !selectedProcess) return
    setIsSaving(true)
    setError('')

    const isPostReceiptStatus = postCollectionStatusOptions.includes(draft.collectionStatus)
    let previousImages = []
    let normalizedImages = []
    let saved = false

    try {
      const currentDraftImages = normalizeDraftPostReceiptImages(draft.postReceiptImages)
      previousImages = normalizePostReceiptImages(selectedProcess.postReceiptImages)

      // F17.4b-fix (D1): fotos do recebimento so' entram no upload/payload
      // quando o status escolhido e' pos-recebimento (mesmo racional da
      // divergencia - B-2).
      normalizedImages = isPostReceiptStatus
        ? await resolvePostReceiptImagesForSave(
            selectedProcess.id,
            currentDraftImages,
            profile?.uid ?? profile?.id ?? ''
          )
        : []

      await saveProcessCollectionStatus(
        selectedProcess.id,
        draft.collectionStatus,
        profile,
        selectedProcess,
        {
          receiptDivergence: draft.receiptDivergence,
          receiptDivergenceType: draft.receiptDivergenceType,
          receiptDivergenceNotes: draft.receiptDivergenceNotes,
        },
        isPostReceiptStatus ? normalizedImages : null
      )
      saved = true

      if (isPostReceiptStatus) {
        await deletePostReceiptImages(getRemovedPostReceiptImages(previousImages, normalizedImages)).catch(
          (deleteError) => {
            console.error('Falha ao remover imagens antigas do recebimento no CD.', deleteError)
          }
        )
      }
      cleanupPostReceiptImagePreviews(currentDraftImages)

      const refreshed = await refreshProcesses(selectedProcess.id)
      const savedProcess = refreshed.find((item) => item.id === selectedProcess.id)
      if (savedProcess) setDraft(savedProcess)
      setViewMode('detail')
      setDetailTab('process')
    } catch (saveError) {
      if (normalizedImages.length > 0 && !saved) {
        await deletePostReceiptImages(getAddedPostReceiptImages(previousImages, normalizedImages)).catch(
          (cleanupError) => {
            console.error(
              'Falha ao limpar imagens novas do recebimento no CD apos erro no salvamento.',
              cleanupError
            )
          }
        )
      }

      const message = buildActionErrorMessage('Não foi possível salvar o status de coleta.', saveError)
      setError(message)
      toast.error(message)
    } finally {
      setIsSaving(false)
    }
  }

  // F16.8 (swipe-to-arquivar, admin-only): some da lista principal e entra
  // na seção "Arquivados"; reversível via a mesma função (nextArchived
  // false = restaurar). Chamado pelo swipe em ProcessListView/ProcessRow.
  async function handleArchiveProcess(processId, nextArchived) {
    if (!isAdmin) return
    setError('')
    try {
      await archiveProcess(processId, nextArchived, profile)
      await refreshProcesses(selectedProcessId)
      toast.success(nextArchived ? 'Processo arquivado.' : 'Processo restaurado.')
    } catch (archiveError) {
      const message = buildActionErrorMessage(
        nextArchived ? 'Não foi possível arquivar o processo.' : 'Não foi possível restaurar o processo.',
        archiveError
      )
      setError(message)
      toast.error(message)
    }
  }

  async function handleSavePostReceiptNotes() {
    if (!canEditPostReceiptNotes || !selectedProcess) return
    setIsSaving(true)
    setError('')

    let previousImages = []
    let normalizedImages = []
    let saved = null

    try {
      const normalizedNotes = String(draft.postReceiptNotes ?? '').trim()
      const currentDraftImages = normalizeDraftPostReceiptImages(draft.postReceiptImages)
      const previousNotes = String(selectedProcess.postReceiptNotes ?? '').trim()
      previousImages = normalizePostReceiptImages(selectedProcess.postReceiptImages)
      normalizedImages = await resolvePostReceiptImagesForSave(
        selectedProcess.id,
        currentDraftImages,
        profile?.uid ?? profile?.id ?? ''
      )
      saved = await saveProcessPostReceiptNotes(
        selectedProcess.id,
        normalizedNotes,
        normalizedImages,
        profile
      )
      await deletePostReceiptImages(getRemovedPostReceiptImages(previousImages, normalizedImages)).catch(
        (deleteError) => {
          console.error('Falha ao remover imagens antigas do recebimento no CD.', deleteError)
        }
      )
      cleanupPostReceiptImagePreviews(currentDraftImages)
      await refreshProcesses(saved.id)
      setDraft(saved)
      setViewMode('detail')
      setDetailTab('process')
    } catch (saveError) {
      if (normalizedImages.length > 0 && !saved) {
        await deletePostReceiptImages(getAddedPostReceiptImages(previousImages, normalizedImages)).catch(
          (cleanupError) => {
            console.error(
              'Falha ao limpar imagens novas do recebimento no CD apos erro no salvamento.',
              cleanupError
            )
          }
        )
      }

      const message = buildActionErrorMessage(
        'Não foi possível salvar as observações pós-recebimento da carga.',
        saveError
      )
      setError(message)
      toast.error(message)
    } finally {
      setIsSaving(false)
    }
  }

  async function handleDeleteProcess() {
    if (!draft.id) return
    setIsSaving(true)
    setError('')
    try {
      const refreshed = await (async () => {
        await deleteProcess(draft.id, profile)
        return refreshProcesses(null)
      })()
      setDraft(refreshed[0] ?? emptyDraft())
      setDetailReturnTo('')
      setViewMode('list')
    } catch (saveError) {
      setError(buildActionErrorMessage('Não foi possível excluir o processo.', saveError))
    } finally {
      setIsSaving(false)
    }
  }

  function handleAddItem() {
    handleDraftChange('items', [
      { id: `ITEM-${Date.now()}`, commercialName: '', quantity: 0 },
      ...(draft.items ?? []),
    ])
  }

  // UX-3b (D11): "quantidade" para de ser grampeada NA DIGITACAO (o valor cru
  // fica visivel pra validacao inline bloquear negativo/nao-numerico);
  // `sanitizeProcessItems` continua convertendo no save.
  function handleItemChange(itemId, field, value) {
    handleDraftChange(
      'items',
      (draft.items ?? []).map((item) => (item.id === itemId ? { ...item, [field]: value } : item))
    )
  }

  function handleRemoveItem(itemId) {
    const nextItems = (draft.items ?? []).filter((item) => item.id !== itemId)
    handleDraftChange(
      'items',
      nextItems.length > 0 ? nextItems : [{ id: `ITEM-${Date.now()}`, commercialName: '', quantity: 0 }]
    )
  }

  async function handleImportItemsFile(event) {
    const file = event.target.files?.[0]

    if (!file) return

    setIsImportingItems(true)
    setError('')

    try {
      const importedItems = await extractItemsFromWorksheet(file)
      const existingItems = sanitizeProcessItems(draft.items)
      const shouldReplacePlaceholder =
        existingItems.length === 0 ||
        (existingItems.length === 1 &&
          !existingItems[0].commercialName &&
          Number(existingItems[0].quantity) === 0)

      handleDraftChange(
        'items',
        shouldReplacePlaceholder ? importedItems : [...existingItems, ...importedItems]
      )
    } catch (importError) {
      setError(
        buildActionErrorMessage(
          'Não foi possível importar os itens. Verifique se a planilha possui colunas de nome comercial e quantidade.',
          importError
        )
      )
    } finally {
      setIsImportingItems(false)
      event.target.value = ''
    }
  }

  function handleOpenItemsTab() {
    handleDetailTabChange('items')
    window.setTimeout(() => {
      itemsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 0)
  }

  function handleDetailTabChange(nextTab) {
    setDetailTab(nextTab)
    if (nextTab !== 'related-item') {
      setSelectedItemName('')
    }
    if (nextTab !== 'items') {
      setItemSearchTerm('')
    }
  }

  function handleOpenRelatedItemTab(itemName) {
    setSelectedItemName(itemName)
    setDetailTab('related-item')
  }

  function handleOpenProcessDetail(process) {
    if (!process?.id) return

    setSelectedProcessId(process.id)
    setDraft(process)
    setViewMode('detail')
    setDetailTab('general')
    setMessageDraft('')
    setMessagesError('')
  }

  async function handleSendMessage() {
    if (!selectedProcess?.id || !profile) return
    if (messageLimitReached) {
      setMessagesError(`Este processo atingiu o limite de ${MAX_PROCESS_MESSAGES} mensagens para este perfil.`)
      return
    }

    setIsSendingMessage(true)
    setMessagesError('')
    try {
      await createProcessMessage(
        selectedProcess.id,
        {
          content: messageDraft,
        },
        profile
      )
      const refreshedMessages = await listProcessMessages(selectedProcess.id)
      setProcessMessages(refreshedMessages)
      setMessageDraft('')
    } catch (sendError) {
      setMessagesError(buildActionErrorMessage('Não foi possível registrar a mensagem.', sendError))
    } finally {
      setIsSendingMessage(false)
    }
  }

  async function handleDeleteMessage(message, onError = setMessagesError) {
    if (!isAdmin || !selectedProcess?.id || !message?.id) return false

    setDeletingMessageId(message.id)
    setMessagesError('')
    try {
      await deleteProcessMessage(selectedProcess.id, message.id, profile)
      const refreshedMessages = await listProcessMessages(selectedProcess.id)
      setProcessMessages(refreshedMessages)
      return true
    } catch (deleteError) {
      onError(buildActionErrorMessage('Não foi possível excluir a mensagem.', deleteError))
      return false
    } finally {
      setDeletingMessageId('')
    }
  }

  // Refino F4d: no desktop (>= 1041px) criar/editar abre como MODAL sobre a propria
  // pagina (ProcessoForm.dc.html): criar fica sobre a lista, editar sobre o detalhe
  // do processo. Tablet/mobile seguem como antes (a vista do formulario substitui a
  // pagina). Fechar o modal de edicao devolve o detalhe; o de criacao, a lista.
  const isFormDialog = isDesktopLayout && isAdmin && (viewMode === 'create' || viewMode === 'edit')
  const pageBehindForm = isFormDialog ? (viewMode === 'edit' && selectedProcess ? 'detail' : 'list') : null
  const showList = viewMode === 'list' || pageBehindForm === 'list'
  const showDetail = (viewMode === 'detail' || pageBehindForm === 'detail') && Boolean(selectedProcess)
  const isDesktopList = isDesktopLayout && showList
  // Refino F4c: no detalhe desktop o cabecalho e' o card do proprio processo
  // (Processo.dc.html); a pagina nao repete o titulo "Fila de chegadas".
  const isDesktopDetail = isDesktopLayout && showDetail
  // F5: no mobile a lista continua montada atras do detalhe.
  const showListBehind = isMobileStack && showDetail

  return (
    <section
      ref={surfaceRef}
      className={`surface${isDesktopList ? ' surface--arrivals' : ''}${isDesktopDetail ? ' surface--process-detail' : ''}`}
    >
      {isDesktopList || isDesktopDetail ? null : (
        <div className="section-heading">
          <div>
            <h2>Fila de chegadas</h2>
          </div>
        </div>
      )}

      {error ? <div className="error-banner">{error}</div> : null}
      {messagesError ? <div className="error-banner">{messagesError}</div> : null}

      {showList || showListBehind ? (
        <ListStack
          enabled={isMobileStack}
          isUnder={showListBehind && !isDetailLeaving}
          isInert={showListBehind}
          innerRef={listStackRef}
          onClickCapture={rememberListTarget}
        >
        <ProcessListView
          rootClassName={isMobileStack ? '' : listReturnClass}
          filteredProcesses={filteredProcesses}
          totalCount={processes.length - archivedProcesses.length}
          isLoading={isLoading}
          isExporting={isExporting}
          selectedProcessId={selectedProcessId}
          isAdmin={isAdmin}
          canViewArchivedProp={isAdmin || profile?.role === 'logistica'}
          canSeeName={canSeeName}
          searchTerm={searchTerm}
          categoryFilter={categoryFilter}
          etaStartDate={etaStartDate}
          etaEndDate={etaEndDate}
          operationFilter={operationFilter}
          applyListFilters={applyListFilters}
          hasActiveFilters={hasActiveFilters}
          processCategoryOptions={processCategoryOptions}
          onSearchTermChange={setSearchTerm}
          onCategoryFilterChange={setCategoryFilter}
          onEtaStartDateChange={setEtaStartDate}
          onEtaEndDateChange={setEtaEndDate}
          onOperationFilterChange={setOperationFilter}
          onClearAllFilters={() => {
            setSearchTerm('')
            setCategoryFilter('Todos')
            setEtaStartDate('')
            setEtaEndDate('')
            setOperationFilter('Todos')
          }}
          onSelectProcess={handleSelectProcess}
          favoriteProcessIds={favoriteProcessIds}
          onToggleFavorite={toggleFavoriteProcess}
          archivedProcesses={archivedProcesses}
          onArchiveProcess={isAdmin ? handleArchiveProcess : undefined}
          onNewProcess={isAdmin ? handleCreateMode : undefined}
          onReconcileErp={isAdmin ? () => setIsErpReconcileOpen(true) : undefined}
          integrationUpdatesByProcessId={isAdmin ? integrationUpdates : undefined}
          integrationFreshIds={isAdmin ? integrationFreshIds : undefined}
          onExport={async (rows, exportOptions) => {
            setIsExporting(true)
            try {
              // A arvore desktop manda as linhas que o botao conta (filtradas ou
              // arquivadas); a legada chama sem argumento (so as filtradas).
              // A folha do mobile pede o aviso "Gerando planilha…" (showProgress).
              await runProcessesExport({
                rows: Array.isArray(rows) ? rows : filteredProcesses,
                toast,
                canSeeName,
                canSeePoDetails,
                showProgress: exportOptions?.showProgress === true,
              })
            } finally {
              setIsExporting(false)
            }
          }}
        />
        </ListStack>
      ) : null}

      {isAdmin ? (
        <ErpReconcileModal
          open={isErpReconcileOpen}
          onClose={() => setIsErpReconcileOpen(false)}
          processes={processes}
          sources={ERP_SOURCES}
          onSaveReference={handleSaveErpReference}
          referenceInfo={erpReference?.snapshot ?? null}
          isSavingReference={isSavingErpReference}
          onCreateProcesses={handleCreateErpProcesses}
          isCreatingProcesses={isCreatingErpProcesses}
        />
      ) : null}

      {(viewMode === 'create' || viewMode === 'edit') && isAdmin ? (
        <ProcessForm
          viewMode={viewMode}
          draft={draft}
          isSaving={isSaving}
          isImportingItems={isImportingItems}
          canShowMaritimeFlow={canShowMaritimeFlow}
          canShowAirFlow={canShowAirFlow}
          itemsFileInputRef={itemsFileInputRef}
          channelOptions={channelOptions}
          collectionStatusOptions={collectionStatusOptions}
          dtaStatusOptions={dtaStatusOptions}
          processCategoryOptions={processCategoryOptions}
          onDraftChange={handleDraftChange}
          onSetViewModeList={() =>
            requestLeave(() => setViewMode(pageBehindForm === 'detail' ? 'detail' : 'list'))
          }
          onSave={handleSaveProcess}
          onImportItemsFile={handleImportItemsFile}
          onAddItem={handleAddItem}
          onItemChange={handleItemChange}
          onRemoveItem={handleRemoveItem}
          onClickCapture={handlePostReceiptDetailClick}
          fieldErrors={processFieldErrors}
          focusRequest={processFocusRequest}
          erpReference={formErpReference}
          integrationUpdates={formIntegrationUpdates}
        />
      ) : null}

      {viewMode === 'collection-status-edit' && selectedProcess && canEditCollectionStatus ? (
        <CollectionStatusEditView
          process={selectedProcess}
          collectionStatus={draft.collectionStatus}
          canSeeName={canSeeName}
          isSaving={isSaving}
          receiptDivergenceFields={{
            receiptDivergence: draft.receiptDivergence,
            receiptDivergenceType: draft.receiptDivergenceType,
            receiptDivergenceNotes: draft.receiptDivergenceNotes,
          }}
          draftPostReceiptImages={draftPostReceiptImages}
          isUploadingPostReceiptImages={isUploadingPostReceiptImages}
          onStatusChange={(value) => handleDraftChange('collectionStatus', value)}
          onDivergenceChange={handleDraftChange}
          onSave={handleSaveCollectionStatus}
          onClose={handleCloseCollectionStatusEditMode}
          onImagesUpload={handlePostReceiptImagesUpload}
          onRemoveImage={handleRemovePostReceiptImage}
        />
      ) : null}

      {viewMode === 'post-receipt-edit' && selectedProcess && canEditPostReceiptNotes ? (
        <PostReceiptEditView
          selectedProcess={selectedProcess}
          draft={draft}
          draftPostReceiptImages={draftPostReceiptImages}
          isSaving={isSaving}
          isUploadingPostReceiptImages={isUploadingPostReceiptImages}
          canSeeName={canSeeName}
          onDraftChange={handleDraftChange}
          onClose={handleClosePostReceiptEditMode}
          onSave={handleSavePostReceiptNotes}
          onImagesUpload={handlePostReceiptImagesUpload}
          onRemoveImage={handleRemovePostReceiptImage}
        />
      ) : null}

      {showDetail ? (
        <ProcessDetailView
          selectedProcess={selectedProcess}
          detailTab={detailTab}
          isAdmin={isAdmin}
          canSeeName={canSeeName}
          canSeePoDetails={canSeePoDetails}
          isSaving={isSaving}
          favoriteProcessIds={favoriteProcessIds}
          canEditPostReceiptNotes={canEditPostReceiptNotes}
          canEditSelectedCollectionStatus={canEditSelectedCollectionStatus}
          itemSearchTerm={itemSearchTerm}
          selectedItemName={selectedItemName}
          processMessages={processMessages}
          isLoadingMessages={isLoadingMessages}
          messageDraft={messageDraft}
          deletingMessageId={deletingMessageId}
          isSendingMessage={isSendingMessage}
          messageLimitReached={messageLimitReached}
          remainingMessages={remainingMessages}
          hasUnlimitedMessages={hasUnlimitedMessages}
          visibleProcessItems={visibleProcessItems}
          relatedActiveProcesses={relatedActiveProcesses}
          selectedProcessPostReceiptImages={selectedProcessPostReceiptImages}
          profile={profile}
          erpReference={detailErpReference}
          itemsSectionRef={itemsSectionRef}
          onDetailTabChange={handleDetailTabChange}
          onSetItemSearchTerm={setItemSearchTerm}
          onMessageDraftChange={setMessageDraft}
          onOpenRelatedItemTab={handleOpenRelatedItemTab}
          onOpenProcessDetail={handleOpenProcessDetail}
          onToggleFavorite={toggleFavoriteProcess}
          onSetViewModeList={requestCloseDetail}
          isLeaving={isDetailLeaving}
          backLabel={getReturnLabel(detailReturnTo) || (detailReturnTo ? 'Voltar' : '')}
          onEditMode={handleEditMode}
          onPostReceiptEditMode={handlePostReceiptEditMode}
          onCollectionStatusEditMode={handleCollectionStatusEditMode}
          onOpenPostReceiptGallery={handleOpenPostReceiptGallery}
          onDeleteProcess={handleDeleteProcess}
          onSendMessage={handleSendMessage}
          onDeleteMessage={handleDeleteMessage}
          onRefreshNextShipping={isAdmin ? handleRefreshNextShipping : undefined}
          nextShippingProposal={isAdmin ? nextShippingProposal : undefined}
          onApplyNextShippingProposal={isAdmin ? handleApplyNextShippingProposal : undefined}
          onDismissNextShippingProposal={isAdmin ? handleDismissNextShippingProposal : undefined}
          onIntegrationUpdatesSeen={isAdmin ? handleIntegrationUpdatesSeen : undefined}
        />
      ) : null}

      {isPostReceiptGalleryOpen ? (
        <PostReceiptGallery
          image={selectedPostReceiptImage}
          index={selectedPostReceiptImageIndex}
          images={selectedProcessPostReceiptImages}
          onClose={handleClosePostReceiptGallery}
          onNavigate={handleNavigatePostReceiptGallery}
          onTouchStart={handlePostReceiptGalleryTouchStart}
          onTouchEnd={handlePostReceiptGalleryTouchEnd}
        />
      ) : null}
    </section>
  )
}

