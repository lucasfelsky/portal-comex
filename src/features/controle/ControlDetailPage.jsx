import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import EmptyState from '../../components/EmptyState'
import Icon from '../../components/Icon'
import Modal from '../../components/Modal'
import Skeleton from '../../components/Skeleton'
import useAuth from '../../hooks/useAuth'
import {
  CONTROL_REVISION_CONFLICT_CODE,
  getControl,
  listControls,
  resolvePtax,
  updateControlPtax,
} from '../../services/controlsRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { getControlTariffTable, isValidDateKey, toDateKey } from './controlTariffs'
import {
  distinctPoCount,
  formatDate,
  formatDayMonth,
  formatNumber,
  formatPct,
  kindLabel,
  kindTone,
  podLabel,
} from './controlView'
import { buildProcessLinkState } from '../../utils/processNavigation'
import ConfirmDialog from '../../components/ConfirmDialog'
import { useUnsavedChangesGuard } from '../../contexts/UnsavedChangesContext'
import { formatKgBr, isSampleOrder, supplierKeyOf } from './consolidationOrders'
import ControlCostsTab from './ControlCostsTab'
import ControlDeadlinesTab from './ControlDeadlinesTab'
import ControlHint from './ControlHint'
import ControlDraftTab from './ControlDraftTab'
import ControlExportButton from './ControlExportButton'
import ControlHistoryTab from './ControlHistoryTab'
import ControlItemsTab from './ControlItemsTab'
import LinkToProcessModal from './LinkToProcessModal'
import ControlSummaryTab from './ControlSummaryTab'
import { canAddItem, controlCompleteness } from './controlEditing'
import { findLinkedFor } from './controlLink'
import { computeControl } from './controlEngine'
import { CONTROL_MAX_ITEMS, isPrevisionControl } from './controlModel'
import useControlEditor from './useControlEditor'
import useControlItemsGrid from './useControlItemsGrid'
import { plural } from './plural'
import { runAutoDeadlinesOnOpen } from './prazosAutoSync'
import { appendOrdersToItems, setPrevisionEtd } from './previsionControl'
import './controle.css'
import './controle-draft.css'
import './controle-edit.css'
import './controle-import.css'
import './controle-previsao.css'

// "Adicionar pedidos" (Previsão): o passo de pedidos puxa o leitor de planilha, então só carrega quando o admin o abre.
const ConsolidationOrdersStep = lazy(() => import('./ConsolidationOrdersStep'))

const TABS = [
  ['resumo', 'Resumo'],
  ['itens', 'Itens e custos'],
  ['draft', 'Draft'],
  ['custos', 'Custos operacionais'],
  ['prazos', 'Prazos e lavagem'],
  ['hist', 'Histórico'],
]
const TAB_KEYS = TABS.map(([key]) => key)
// A Previsão ainda não tem processo: a aba de prazos e lavagem começa com o processo (fica travada).
const PREVISION_LOCKED_TABS = ['prazos']
const PREVISION_LOCKED_TITLE = 'Começa com o processo'
const SOURCE_LABELS = { planilha: 'planilha', manual: 'digitado' }

const WARNING_TEXTS = {
  'sem-packing-list': 'Sem packing list: o Net/kg não pode ser calculado.',
  'vigencia-anterior': 'Data anterior à primeira vigência: usada a mais antiga.',
  'incoterm-nao-suportado': 'Incoterm não suportado no cálculo: use FOB ou CFR.',
  'sem-ptax': 'Sem PTAX no controle.',
}

function warningText(code) {
  if (code.startsWith('sem-tarifa:')) {
    const table = code.slice('sem-tarifa:'.length)
    return `Tarifa ${getControlTariffTable(table)?.title ?? table} ausente.`
  }
  return WARNING_TEXTS[code] ?? code
}

function ptaxOrigin(ptax) {
  if (ptax?.source === 'bcb') {
    const day = typeof ptax.quotedAt === 'string' ? ptax.quotedAt.slice(0, 10) : ''
    return isValidDateKey(day) ? `Banco Central, ${formatDayMonth(day)}` : 'Banco Central'
  }
  return SOURCE_LABELS[ptax?.source] ?? '–'
}

const COMPLETENESS_TEXTS = {
  'itens-sem-preco': ({ count, total }) => `Preço ainda não informado em ${count} de ${total} ${total === 1 ? 'item' : 'itens'}.`,
  'itens-sem-ncm': ({ count }) => `NCM, II ou IPI vazios em ${count} ${count === 1 ? 'item' : 'itens'}.`,
  'sem-frete': () => 'Frete internacional ainda não informado.',
  'sem-custos-agente': () => 'Nenhuma linha de custo do agente com valor.',
}

// "Última alteração: Fulano, 27/11/2026 às 14:05" (data local montada à mão; nunca toISOString).
function describeLastChange(control) {
  if (control.status === 'historico') return 'Importado da planilha'
  const at = control.updatedAt instanceof Date && !Number.isNaN(control.updatedAt.getTime()) ? control.updatedAt : null
  if (!at) return ''
  const pad = (number) => String(number).padStart(2, '0')
  const when = `${pad(at.getDate())}/${pad(at.getMonth() + 1)}/${at.getFullYear()} às ${pad(at.getHours())}:${pad(at.getMinutes())}`
  return control.updatedByName ? `Última alteração: ${control.updatedByName}, ${when}` : `Última alteração: ${when}`
}

// Tela /controle/:controlId (quadro 2 do mock-up v6): cabeçalho, 5 abas (Resumo, Itens e custos, Draft, Custos
// operacionais, Prazos e lavagem) e, no controle vinculado, a edição de valores (C3b) com Salvar/Descartar e prévia ao vivo.
export default function ControlDetailPage() {
  const { controlId } = useParams()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const { profile } = useAuth()
  const [linkOpen, setLinkOpen] = useState(false)
  const [state, setState] = useState({ status: 'loading', control: null, error: '' })
  const [reloadToken, setReloadToken] = useState(0)
  const [ptaxBusy, setPtaxBusy] = useState(false)
  const [ptaxMessage, setPtaxMessage] = useState(null)
  const [draftDirty, setDraftDirty] = useState(false)
  // A aba Draft, uma vez aberta, fica montada (oculta) para não perder o packing list ainda não salvo.
  const [draftVisited, setDraftVisited] = useState(() => searchParams.get('aba') === 'draft')
  const [confirmExit, setConfirmExit] = useState(false)
  const [todayKey] = useState(() => toDateKey(new Date()))
  // Controle vinculado que já substituiu esta Previsão (lido só quando a tela abre uma Previsão).
  const [linkedLookup, setLinkedLookup] = useState({ id: '', control: null })
  // "Adicionar pedidos" (Previsão em edição): `status` closed | loading | open; `controls` = lista FRESCA lida ao abrir (os
  // pedidos que outros controles já usam ficam de fora da lista do DBCorp).
  const [addOrders, setAddOrders] = useState({ status: 'closed', controls: [] })
  const [addSelected, setAddSelected] = useState(() => new Set())
  const [addError, setAddError] = useState('')
  const mountedRef = useRef(true)
  // Contador de leituras de "Adicionar pedidos": cada clique e cada entrada/saída da edição o avançam, e a resposta de uma
  // leitura antiga (outro número) é ignorada. Foco: ao fechar com o botão travado (limite de itens) ele vai para "Salvar".
  const addRequestRef = useRef(0)
  const focusSaveRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    let isMounted = true

    async function load() {
      try {
        const control = await getControl(controlId)
        if (isMounted) setState(control ? { status: 'ready', control, error: '' } : { status: 'notfound', control: null, error: '' })
      } catch (error) {
        if (isMounted) {
          setState({ status: 'error', control: null, error: buildActionErrorMessage('Não foi possível abrir o controle', error) })
        }
      }
    }

    load()
    return () => {
      isMounted = false
    }
  }, [controlId, reloadToken])

  // Registro automático dos prazos (C7): ao abrir um controle vinculado, preenche o que já aconteceu e está sem registro.
  const autoOpenedFor = useRef('')
  const openedId = state.status === 'ready' ? state.control?.id : null
  useEffect(() => {
    if (!openedId || autoOpenedFor.current === openedId) return undefined
    autoOpenedFor.current = openedId
    let isMounted = true
    runAutoDeadlinesOnOpen(state.control, { actor: profile, todayKey: toDateKey(new Date()) })
      .then(async (outcome) => {
        if (outcome.status !== 'updated') return
        const fresh = await getControl(openedId)
        if (isMounted && fresh) setState({ status: 'ready', control: fresh, error: '' })
      })
      .catch(() => {})
    return () => {
      isMounted = false
    }
  }, [openedId]) // eslint-disable-line react-hooks/exhaustive-deps

  // Previsão aberta: procura o controle vinculado com o mesmo nome (URL direta de uma Previsão já vinculada).
  const previsionId = state.status === 'ready' && isPrevisionControl(state.control) ? state.control.id : null
  useEffect(() => {
    if (!previsionId) return undefined
    let isMounted = true

    async function lookup() {
      try {
        const controls = await listControls()
        if (isMounted) setLinkedLookup({ id: previsionId, control: findLinkedFor(state.control, controls) })
      } catch {
        // Sem a lista não dá para avisar; a Previsão segue aberta (sem vínculo conhecido) e a trava de revisão protege a gravação.
        if (isMounted) setLinkedLookup({ id: previsionId, control: null })
      }
    }

    lookup()
    return () => {
      isMounted = false
    }
  }, [previsionId]) // eslint-disable-line react-hooks/exhaustive-deps

  const editor = useControlEditor({
    control: state.control,
    profile,
    onSaved: (updated) => setState(updated ? { status: 'ready', control: updated, error: '' } : { status: 'notfound', control: null, error: '' }),
  })
  // Grade da aba "Itens e custos": estado no nível da página (como o editor) para a prévia ao vivo e para a troca de aba.
  const itemsGrid = useControlItemsGrid({
    control: state.control,
    profile,
    onSaved: (updated) => setState(updated ? { status: 'ready', control: updated, error: '' } : { status: 'notfound', control: null, error: '' }),
  })
  // Uma guarda só para a página: edição de valores, packing list ou itens sujos (link interno, paleta e fechar o navegador).
  useUnsavedChangesGuard(editor.dirty || draftDirty || itemsGrid.dirty)

  // Prévia da grade: os itens dela entram no controle (e no motor) assim que ela é mexida; a edição de valores tem a prévia dela.
  const gridPreview = useMemo(
    () => (state.control && itemsGrid.touched ? { ...state.control, items: itemsGrid.items } : null),
    [state.control, itemsGrid.touched, itemsGrid.items]
  )
  const gridResult = useMemo(() => (gridPreview ? computeControl(gridPreview, gridPreview.tariffs) : null), [gridPreview])
  const control = editor.editing ? editor.control : (gridPreview ?? editor.control)
  const result = editor.editing ? editor.result : (gridResult ?? editor.result)
  const prevision = isPrevisionControl(control)
  const lockedTabs = prevision ? PREVISION_LOCKED_TABS : []
  // Abas navegáveis: a travada fica de fora (`?aba=prazos` numa Previsão cai em "Resumo"; as setas a pulam).
  const openTabKeys = TAB_KEYS.filter((key) => !lockedTabs.includes(key))
  const requestedTab = searchParams.get('aba')
  const tab = openTabKeys.includes(requestedTab) ? requestedTab : 'resumo'
  const edit = editor.editing ? editor : null
  // Quem edita: Previsão e controle vinculado em andamento (histórico, Previsão já vinculada e verificação pendente ficam só leitura).
  const historic = control?.status === 'historico'
  // Previsão já vinculada a um processo: a edição e o botão de vincular ficam desligados (o aviso leva ao controle do processo).
  // Enquanto a busca do vínculo não termina, a edição da Previsão fica desligada (o botão não aparece e some depois).
  const lookupDone = !prevision || linkedLookup.id === control?.id
  const linkedControl = prevision && lookupDone ? linkedLookup.control : null
  const canEdit = !historic && (Boolean(control?.processId) || prevision) && lookupDone && linkedControl === null
  // A grade está aberta para digitar (aba Itens, sem a sessão "Editar valores"): é onde "Adicionar pedidos" da Previsão atua.
  const gridActive = canEdit && tab === 'itens' && !editor.editing
  const addActive = prevision && gridActive
  // Saiu da grade (outra aba, "Editar valores" aberto) com a lista dos pedidos ainda abrindo ou com aviso pendente: nada disso
  // pode reaparecer depois (ajuste de estado durante a renderização, o padrão do React para derivar estado de uma prop).
  useEffect(() => {
    addRequestRef.current += 1
  }, [addActive])
  // A janela fechou e o botão "Adicionar pedidos" ficou desabilitado (limite de itens): o foco que o Modal devolveria a ele se
  // perde; vai para o "Salvar itens", que existe e está habilitado (a grade ficou suja).
  useEffect(() => {
    if (addOrders.status !== 'closed' || !focusSaveRef.current) return
    focusSaveRef.current = false
    document.getElementById('ctl-items-save')?.focus()
  }, [addOrders.status])
  const [wasAddActive, setWasAddActive] = useState(false)
  if (wasAddActive !== addActive) {
    setWasAddActive(addActive)
    if (!addActive) {
      setAddOrders({ status: 'closed', controls: [] })
      setAddError('')
    }
  }
  // Controles que ocupam pedidos: os lidos ao abrir "Adicionar pedidos" com ESTA Previsão trocada pela prévia da edição (os
  // itens ainda não salvos também escondem o pedido, e o item removido com × o devolve à lista).
  const addOrdersControls = useMemo(
    () => (control ? [...addOrders.controls.filter((item) => item.id !== control.id), control] : addOrders.controls),
    [addOrders.controls, control]
  )

  async function openAddOrders() {
    if (!addActive || addOrders.status !== 'closed') return
    setAddError('')
    setAddOrders({ status: 'loading', controls: [] })
    addRequestRef.current += 1
    const token = addRequestRef.current
    try {
      const controls = await listControls()
      if (!mountedRef.current || token !== addRequestRef.current) return // saiu da edição (ou editou de novo) enquanto lia
      setAddSelected(new Set())
      setAddOrders({ status: 'open', controls })
    } catch (error) {
      if (!mountedRef.current || token !== addRequestRef.current) return
      setAddOrders({ status: 'closed', controls: [] })
      setAddError(buildActionErrorMessage('Não foi possível conferir os pedidos já usados em outros controles', error))
    }
  }

  function closeAddOrders() {
    setAddOrders({ status: 'closed', controls: [] })
    setAddError('')
  }

  // Pedidos escolhidos entram na grade de itens (fim da lista); quem grava é o "Salvar itens".
  function applyAddedOrders(orders) {
    if (!addActive) return
    const before = itemsGrid.items
    const next = appendOrdersToItems(before, orders, itemsGrid.createId)
    const added = next.length - before.length
    // Defesa: pela tela não se chega aqui (a lista já esconde pedido cujo item está na sessão); só se o `id` repetir.
    if (added === 0) {
      setAddError('Esses pedidos já estão na lista de itens desta previsão.')
      return
    }
    if (next.length > CONTROL_MAX_ITEMS) {
      setAddError(`Com esses pedidos a previsão passaria de ${CONTROL_MAX_ITEMS} itens (o máximo por controle). Escolha menos pedidos.`)
      return
    }
    itemsGrid.replaceItems(next)
    itemsGrid.setNotice(`${added} ${added === 1 ? 'item adicionado' : 'itens adicionados'} do DBCorp. Salve os itens para gravar.`)
    focusSaveRef.current = !canAddItem(next)
    closeAddOrders()
  }

  function selectTab(key) {
    if (key === 'draft') setDraftVisited(true)
    setSearchParams(key === 'resumo' ? {} : { aba: key }, { replace: true })
  }

  // Setas esquerda/direita (e Home/End) movem entre as abas, com foco e seleção (padrão WAI-ARIA de abas).
  function handleTabKeyDown(event) {
    const offsets = { ArrowRight: 1, ArrowLeft: -1 }
    let nextIndex = null
    if (event.key in offsets) nextIndex = (openTabKeys.indexOf(tab) + offsets[event.key] + openTabKeys.length) % openTabKeys.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = openTabKeys.length - 1
    if (nextIndex === null) return
    event.preventDefault()
    selectTab(openTabKeys[nextIndex])
    document.getElementById(`ctl-tab-${openTabKeys[nextIndex]}`)?.focus()
  }

  function reload() {
    setState({ status: 'loading', control: null, error: '' })
    setReloadToken((token) => token + 1)
  }

  async function handleRefreshPtax() {
    if (!state.control || ptaxBusy || editor.editing) return
    const current = state.control
    setPtaxBusy(true)
    setPtaxMessage(null)
    try {
      const fresh = await resolvePtax()
      const marginPct = current.ptax?.marginPct ?? current.tariffs?.cambio?.values?.ptaxMarginPct ?? 0
      await updateControlPtax(current.id, { ...fresh, marginPct }, { expectedRevision: current.revision }, profile)
      const updated = await getControl(current.id)
      setState(updated ? { status: 'ready', control: updated, error: '' } : { status: 'notfound', control: null, error: '' })
      setPtaxMessage({ type: 'success', text: 'PTAX atualizado.' })
    } catch (error) {
      setPtaxMessage({
        type: 'error',
        text:
          error?.code === CONTROL_REVISION_CONFLICT_CODE
            ? 'O controle mudou em outra sessão. Recarregue.'
            : buildActionErrorMessage('Não foi possível atualizar o PTAX', error),
      })
    } finally {
      setPtaxBusy(false)
    }
  }

  async function handleSave() {
    const outcome = await editor.save()
    if (!outcome.ok && outcome.firstCellKey) {
      document.querySelector(`[data-cell="${outcome.firstCellKey}"]`)?.focus()
    }
  }

  function handleExit() {
    if (editor.dirty) setConfirmExit(true)
    else editor.discard()
  }

  if (state.status === 'loading') {
    return (
      <div className="ctl-page" role="status" aria-label="Carregando controle">
        <Skeleton variant="card" style={{ height: 160 }} />
        <Skeleton variant="card" style={{ height: 320 }} />
      </div>
    )
  }

  if (state.status === 'notfound') {
    return (
      <div className="ctl-page">
        <EmptyState
          illustration="search"
          title="Controle não encontrado"
          message="Este controle não existe ou foi removido."
          action={
            <Link className="secondary-button" to="/controle">
              Voltar para Controle
            </Link>
          }
        />
      </div>
    )
  }

  if (state.status === 'error') {
    return (
      <div className="ctl-page">
        <div className="error-banner" role="alert">
          {state.error}
          <div className="ctl-error-actions">
            <button type="button" className="secondary-button" onClick={reload}>
              Tentar de novo
            </button>
          </div>
        </div>
      </div>
    )
  }

  // Previsão com vínculo conhecido OU ainda em verificação (URL direta de uma Previsão já vinculada): nada grava nela.
  const previsionFrozen = prevision && (!lookupDone || linkedControl !== null)
  const previsionFrozenReason = linkedControl !== null ? 'Esta previsão já foi vinculada: o PTAX segue no controle do processo' : 'Verificando se a previsão já foi vinculada…'
  const ptax = control.ptax
  const { rates, quantities, draftCheck, warnings } = result
  const completeness = historic ? [] : controlCompleteness(control)
  const lastChange = describeLastChange(control)
  const editDisabledReason = draftDirty ? 'Salve o packing list antes' : itemsGrid.dirty ? 'Salve os itens antes' : undefined
  // Metas da Previsão: pedidos (PO sem amostra), fornecedores (prefixo da PO, amostra conta) e kg sem amostra. Amostra =
  // PO "SAMPLE" ou item sem valor comercial; o item sem PO conta no kg (não é amostra), mas não vira pedido.
  const previsionOrders = new Set()
  const previsionSuppliers = new Set()
  let previsionKg = 0
  if (prevision) {
    for (const item of control.items) {
      const po = String(item.po ?? '').trim()
      const supplier = po === '' ? '' : supplierKeyOf(po)
      if (supplier !== '') previsionSuppliers.add(supplier)
      if (item.excludedFromCost === true || (po !== '' && isSampleOrder(po))) continue
      if (po !== '') previsionOrders.add(po)
      previsionKg += Number.isFinite(item.qtyKg) ? item.qtyKg : 0
    }
  }

  return (
    <div className="ctl-page">
      <div className="ctl-crumb">
        <Link to="/processos">Chegadas</Link>
        <span>›</span>
        <Link to="/controle">Controle</Link>
        <span>›</span>
        <span className="ctl-mono">{control.processRef}</span>
      </div>

      <div className="ctl-card">
        <div className="ctl-hdr">
          <div>
            <h2>
              <span className="ctl-mono">{control.processRef}</span>
              <span className={`ctl-badge ctl-badge--${kindTone(control.kind)}`}>{kindLabel(control.kind)}</span>
              {prevision ? <span className="ctl-badge ctl-badge--ok">Previsão</span> : null}
            </h2>
            <div className="ctl-metas">
              {prevision ? (
                <>
                  <span className="ctl-badge">Origem SHANGHAI</span>
                  <span className="ctl-badge">{plural(previsionOrders.size, 'pedido', 'pedidos')}</span>
                  <span className="ctl-badge">{plural(previsionSuppliers.size, 'fornecedor', 'fornecedores')}</span>
                  <span className="ctl-badge">{`${formatKgBr(previsionKg)} kg`}</span>
                </>
              ) : (
                <>
                  <span className="ctl-badge" title={canEdit ? 'Vem de Chegadas' : undefined}>
                    {control.incoterm || '–'}
                  </span>
                  <span className="ctl-badge">{podLabel(control.pod ?? control.draft?.pod)}</span>
                  <span className="ctl-badge">{`${plural(distinctPoCount(control.items), 'PO', 'POs')} · ${plural(control.items.length, 'item', 'itens')}`}</span>
                  <span className="ctl-badge">{plural(quantities.containers, 'contêiner', 'contêineres')}</span>
                </>
              )}
              {control.dangerousGoods ? <span className="ctl-badge ctl-badge--danger">Carga perigosa</span> : null}
              {historic ? <span className="ctl-badge">Histórico · somente leitura</span> : null}
              {!historic && control.processId ? (
                <button
                  type="button"
                  className="ctl-badge ctl-badge--ok"
                  style={{ border: 0, cursor: 'pointer' }}
                  onClick={() => navigate('/processos', { state: buildProcessLinkState(control.processId, 'controle', `/controle/${encodeURIComponent(control.id)}`) })}
                >
                  <Icon name="link" size={12} />
                  Vinculado ao processo em Chegadas
                </button>
              ) : null}
            </div>
            {lastChange ? <p className="ctl-edit-updated">{lastChange}</p> : null}
          </div>
          <div className="ctl-hdr__side">
          <div className="ctl-hdr__export">
            {historic ? (
              <button type="button" className="primary-button" onClick={() => setLinkOpen(true)}>
                <Icon name="link" size={14} /> Vincular a um processo
              </button>
            ) : null}
            <ControlExportButton
              controls={state.control ? [state.control] : []}
              disabled={editor.dirty || draftDirty || itemsGrid.dirty}
              disabledReason="Salve ou descarte as alterações antes de exportar"
            />
          </div>
          </div>
        </div>
        <div className="ctl-facts">
          <div>
            <div className="ctl-fact__l">DDL</div>
            <div className="ctl-fact__v">{formatDate(control.draft?.ddl)}</div>
          </div>
          <div>
            <div className="ctl-fact__l">ETD</div>
            <div className="ctl-fact__v">
              {prevision && edit ? (
                <input
                  type="date"
                  className="ctl-prev-etd"
                  aria-label="ETD previsto"
                  value={isValidDateKey(edit.session.draft?.etd) ? edit.session.draft.etd : ''}
                  // As vigências só chegam depois de carregadas: antes disso a data não troca as tarifas.
                  disabled={editor.saving || editor.tariffs.status === 'idle' || editor.tariffs.status === 'loading'}
                  onChange={(event) => edit.update((session) => setPrevisionEtd(session, event.target.value, { tariffDocs: edit.tariffs.docs, todayKey }))}
                />
              ) : prevision ? (
                isValidDateKey(control.draft?.etd) ? (
                  <>
                    {formatDayMonth(control.draft.etd)} <small className="ctl-prev-tag">previsto</small>
                  </>
                ) : (
                  '–'
                )
              ) : (
                formatDate(control.draft?.etd)
              )}
            </div>
          </div>
          <div>
            <div className="ctl-fact__l">ETA</div>
            <div className="ctl-fact__v">{formatDate(control.draft?.eta)}</div>
          </div>
          <div>
            <div className="ctl-fact__l">Trânsito</div>
            <div className="ctl-fact__v">{draftCheck.transitDays === null ? '–' : plural(draftCheck.transitDays, 'dia', 'dias')}</div>
          </div>
          <div className="ctl-ptax">
            <div className="ctl-ptax__l">PTAX da previsão</div>
            <div className="ctl-ptax__row">
              <ControlHint
                className="ctl-ptax__v"
                tip={
                  <>
                    {`Com +${formatPct(rates.marginPct)}% de margem = `}
                    <b className="ctl-mono">{formatNumber(rates.ptaxWithMargin, 4)}</b>
                    {` · ${ptaxOrigin(ptax)}`}
                  </>
                }
              >
                {formatNumber(rates.ptax, 4)}
              </ControlHint>
              {!historic ? (
                <button
                  type="button"
                  className="secondary-button ctl-ptax__btn"
                  onClick={handleRefreshPtax}
                  disabled={ptaxBusy || editor.editing || previsionFrozen}
                  title={
                    previsionFrozen
                      ? previsionFrozenReason
                      : editor.editing
                        ? 'Salve ou descarte a edição antes de atualizar o PTAX'
                        : undefined
                  }
                >
                  {ptaxBusy ? 'Atualizando…' : 'Atualizar PTAX'}
                </button>
              ) : null}
            </div>
            {(editor.editing && editor.dirty) || itemsGrid.dirty ? <span className="ctl-edit-preview">Prévia: alterações não salvas</span> : null}
          </div>
        </div>
      </div>

      {prevision && linkedControl ? (
        <div className="ctl-prev-linked" role="status">
          <span>{`Esta previsão já foi vinculada ao processo ${linkedControl.processRef}. Os valores seguem no controle do processo.`}</span>
          <Link className="secondary-button ctl-prev-linked__btn" to={`/controle/${encodeURIComponent(linkedControl.id)}`}>
            Abrir controle vinculado
          </Link>
        </div>
      ) : null}

      {prevision && !linkedControl ? (
        <div className="ctl-prev-bn">
          <Icon name="info" size={20} />
          <span>
            {`Este controle ainda não tem processo em Chegadas. As datas são previstas. Quando o ${control.processRef} for cadastrado, vincule aqui: os valores digitados ficam.`}
          </span>
          {/* O vínculo regrava a Previsão (revisão +1): com edição ou packing list por salvar, ficaria uma gravação em conflito. */}
          <button
            type="button"
            className="secondary-button ctl-prev-bn__btn"
            onClick={() => setLinkOpen(true)}
            disabled={editor.editing || draftDirty || itemsGrid.dirty || !lookupDone}
            title={editor.editing || draftDirty || itemsGrid.dirty ? 'Salve ou descarte as alterações antes de vincular' : !lookupDone ? previsionFrozenReason : undefined}
          >
            <Icon name="link" size={16} /> Vincular a um processo
          </button>
        </div>
      ) : null}

      {ptaxMessage ? (
        <div className={ptaxMessage.type === 'success' ? 'success-banner' : 'error-banner'} role={ptaxMessage.type === 'success' ? 'status' : 'alert'}>
          {ptaxMessage.text}
        </div>
      ) : null}

      {editor.savedMessage && !editor.editing ? (
        <div className="success-banner" role="status">
          {editor.savedMessage}
        </div>
      ) : null}

      {warnings.length > 0 || completeness.length > 0 ? (
        <div className="ctl-alert" role="alert">
          <div>
            {completeness.length > 0 ? <b>Controle com custo incompleto: o Net/kg ainda não é o final.</b> : null}
            <ul>
              {warnings.map((code) => (
                <li key={code}>{warningText(code)}</li>
              ))}
              {completeness.map((entry) => (
                <li key={entry.code}>{COMPLETENESS_TEXTS[entry.code](entry)}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      <div className="ctl-edit-tabsbar">
        <div className="ctl-tabs" role="tablist" aria-label="Seções do controle" onKeyDown={handleTabKeyDown}>
          {TABS.map(([key, label]) => {
            const locked = lockedTabs.includes(key)
            return (
              <button
                key={key}
                id={`ctl-tab-${key}`}
                type="button"
                role="tab"
                className={locked ? 'ctl-tab--locked' : undefined}
                aria-selected={tab === key}
                aria-controls="ctl-tabpanel"
                tabIndex={tab === key ? 0 : -1}
                disabled={locked}
                title={locked ? PREVISION_LOCKED_TITLE : undefined}
                onClick={() => selectTab(key)}
              >
                {locked ? <Icon name="lock" size={14} /> : null}
                {label}
              </button>
            )
          })}
        </div>
        {canEdit && tab !== 'draft' && tab !== 'hist' ? (
          editor.editing ? (
            <div className="ctl-pghead__actions">
              <button type="button" className="secondary-button" onClick={handleExit} disabled={editor.saving}>
                Sair da edição
              </button>
            </div>
          ) : tab !== 'itens' ? (
            // Na aba Itens a grade já abre editável (botão "Salvar itens"): "Editar valores" fica para custos, frete, seguro,
            // tarifas e ETD.
            <button type="button" className="secondary-button" onClick={editor.start} disabled={draftDirty || itemsGrid.dirty} title={editDisabledReason}>
              <Icon name="edit" size={14} /> Editar valores
            </button>
          ) : null
        ) : null}
      </div>

      <div role="tabpanel" id="ctl-tabpanel" aria-labelledby={`ctl-tab-${tab}`} className={editor.editing ? 'ctl-tabpanel ctl-edit-panel' : 'ctl-tabpanel'}>
        {tab === 'resumo' ? <ControlSummaryTab control={control} result={result} /> : null}
        {tab === 'itens' && gridActive && addError && addOrders.status === 'closed' ? (
          <div className="error-banner" role="alert">
            {addError}
          </div>
        ) : null}
        {tab === 'itens' ? (
          <ControlItemsTab
            control={control}
            result={result}
            grid={itemsGrid}
            readOnly={!canEdit}
            locked={editor.editing}
            extraActions={
              prevision ? (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={openAddOrders}
                  disabled={addOrders.status !== 'closed' || itemsGrid.saving || !canAddItem(itemsGrid.items)}
                  title={canAddItem(itemsGrid.items) ? undefined : `Máximo de ${CONTROL_MAX_ITEMS} itens por controle`}
                >
                  <Icon name="plus" size={14} /> Adicionar pedidos
                </button>
              ) : null
            }
          />
        ) : null}
        {draftVisited || tab === 'draft' ? (
          <div hidden={tab !== 'draft'}>
            <ControlDraftTab
              control={state.control}
              readOnly={historic || previsionFrozen}
              locked={editor.editing}
              profile={profile}
              onDirtyChange={setDraftDirty}
              onSaved={(updated) => setState({ status: 'ready', control: updated, error: '' })}
            />
          </div>
        ) : null}
        {tab === 'custos' ? <ControlCostsTab control={control} result={result} edit={edit} /> : null}
        {tab === 'prazos' ? <ControlDeadlinesTab control={state.control} /> : null}
        {tab === 'hist' ? <ControlHistoryTab control={state.control} /> : null}
      </div>

      {editor.editing ? (
        <div className="ctl-savebar ctl-edit-bar">
          <span className={`ctl-savebar__state${editor.dirty ? ' ctl-savebar__state--dirty' : ''}`} role="status" aria-live="polite">
            {editor.invalidCount > 0
              ? `Alterações não salvas · ${editor.invalidCount} ${editor.invalidCount === 1 ? 'campo com erro' : 'campos com erro'}`
              : editor.dirty
                ? 'Alterações não salvas'
                : 'Nenhuma alteração'}
          </span>
          {editor.conflict ? (
            <div className="error-banner" role="alert" style={{ flexBasis: '100%', margin: 0 }}>
              O controle mudou em outra sessão. Suas alterações continuam na tela; anote o que precisar e recarregue.
              <div className="ctl-error-actions">
                <button type="button" className="secondary-button" onClick={editor.reloadAndDiscard}>
                  Recarregar e descartar
                </button>
              </div>
            </div>
          ) : null}
          {editor.saveError ? (
            <div className="error-banner" role="alert" style={{ flexBasis: '100%', margin: 0 }}>
              {editor.saveError}
            </div>
          ) : null}
          <button type="button" className="secondary-button" onClick={handleExit} disabled={!editor.dirty || editor.saving}>
            Descartar alterações
          </button>
          <button type="button" className="primary-button" onClick={handleSave} disabled={!editor.dirty || editor.saving || editor.conflict}>
            {editor.saving ? 'Salvando…' : 'Salvar alterações'}
          </button>
        </div>
      ) : null}

      {linkOpen && state.control ? <LinkToProcessModal control={state.control} onClose={() => setLinkOpen(false)} /> : null}
      {addActive && addOrders.status === 'open' ? (
        <Modal open onClose={closeAddOrders} title="Adicionar pedidos" className="ctl-nc-wide">
          <div className="ctl-nc-root">
            <p className="ctl-nc-sub">Escolha os pedidos do DBCorp que entram nesta previsão. Os itens vão para o fim da lista.</p>
            {addError ? (
              <div className="error-banner" role="alert">
                {addError}
              </div>
            ) : null}
            <Suspense
              fallback={
                <div role="status" aria-label="Carregando">
                  <Skeleton variant="card" style={{ height: 160 }} />
                </div>
              }
            >
              <ConsolidationOrdersStep
                controls={addOrdersControls}
                todayKey={todayKey}
                selected={addSelected}
                onSelectedChange={(next) => {
                  setAddError('')
                  setAddSelected(next)
                }}
                onContinue={applyAddedOrders}
                continueLabel="Adicionar à previsão"
                allowOnlySamples
              />
            </Suspense>
          </div>
        </Modal>
      ) : null}
      <ConfirmDialog
        open={confirmExit}
        title="Descartar alterações?"
        message="As alterações de valores deste controle serão perdidas."
        confirmLabel="Descartar"
        cancelLabel="Continuar editando"
        tone="danger"
        onConfirm={() => {
          setConfirmExit(false)
          editor.discard()
        }}
        onCancel={() => setConfirmExit(false)}
      />
    </div>
  )
}
