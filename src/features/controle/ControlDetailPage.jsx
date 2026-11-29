import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import EmptyState from '../../components/EmptyState'
import Icon from '../../components/Icon'
import Skeleton from '../../components/Skeleton'
import useAuth from '../../hooks/useAuth'
import {
  CONTROL_REVISION_CONFLICT_CODE,
  getControl,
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
import ControlCostsTab from './ControlCostsTab'
import ControlDeadlinesTab from './ControlDeadlinesTab'
import ControlHint from './ControlHint'
import ControlDraftTab from './ControlDraftTab'
import ControlExportButton from './ControlExportButton'
import ControlHistoryTab from './ControlHistoryTab'
import ControlItemsTab from './ControlItemsTab'
import LinkToProcessModal from './LinkToProcessModal'
import ControlSummaryTab from './ControlSummaryTab'
import { controlCompleteness } from './controlEditing'
import useControlEditor from './useControlEditor'
import { plural } from './plural'
import { runAutoDeadlinesOnOpen } from './prazosAutoSync'
import './controle.css'
import './controle-draft.css'
import './controle-edit.css'
import './controle-import.css'

// "Preencher com o DBCorp" (C4.3) só é baixado quando o admin abre o painel.
const FupFillPanel = lazy(() => import('./FupFillPanel'))

const TABS = [
  ['resumo', 'Resumo'],
  ['itens', 'Itens e custos'],
  ['draft', 'Draft'],
  ['custos', 'Custos operacionais'],
  ['prazos', 'Prazos e lavagem'],
  ['hist', 'Histórico'],
]
const TAB_KEYS = TABS.map(([key]) => key)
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
  const [fillOpen, setFillOpen] = useState(false)
  const [fillMessage, setFillMessage] = useState('')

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

  const editor = useControlEditor({
    control: state.control,
    profile,
    onSaved: (updated) => setState(updated ? { status: 'ready', control: updated, error: '' } : { status: 'notfound', control: null, error: '' }),
  })
  // Uma guarda só para a página: edição de valores ou packing list sujo (link interno, paleta e fechar o navegador).
  useUnsavedChangesGuard(editor.dirty || draftDirty)

  const control = editor.control
  const result = editor.result
  const requestedTab = searchParams.get('aba')
  const tab = TAB_KEYS.includes(requestedTab) ? requestedTab : 'resumo'
  const edit = editor.editing ? editor : null

  function selectTab(key) {
    if (key === 'draft') setDraftVisited(true)
    setSearchParams(key === 'resumo' ? {} : { aba: key }, { replace: true })
  }

  // Setas esquerda/direita (e Home/End) movem entre as abas, com foco e seleção (padrão WAI-ARIA de abas).
  function handleTabKeyDown(event) {
    const offsets = { ArrowRight: 1, ArrowLeft: -1 }
    let nextIndex = null
    if (event.key in offsets) nextIndex = (TAB_KEYS.indexOf(tab) + offsets[event.key] + TAB_KEYS.length) % TAB_KEYS.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = TAB_KEYS.length - 1
    if (nextIndex === null) return
    event.preventDefault()
    selectTab(TAB_KEYS[nextIndex])
    document.getElementById(`ctl-tab-${TAB_KEYS[nextIndex]}`)?.focus()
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
    if (outcome.ok) setFillMessage('')
    if (!outcome.ok && outcome.firstCellKey) {
      document.querySelector(`[data-cell="${outcome.firstCellKey}"]`)?.focus()
    }
  }

  function handleExit() {
    if (editor.dirty) setConfirmExit(true)
    else {
      setFillMessage('')
      setFillOpen(false)
      editor.discard()
    }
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

  const historic = control.status === 'historico'
  const canEdit = !historic && Boolean(control.processId)
  const ptax = control.ptax
  const { rates, quantities, draftCheck, warnings } = result
  const completeness = historic ? [] : controlCompleteness(control)
  const lastChange = describeLastChange(control)
  const editDisabledReason = draftDirty ? 'Salve o packing list antes' : undefined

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
            </h2>
            <div className="ctl-metas">
              <span className="ctl-badge" title={canEdit ? 'Vem de Chegadas' : undefined}>
                {control.incoterm || '–'}
              </span>
              <span className="ctl-badge">{podLabel(control.pod ?? control.draft?.pod)}</span>
              <span className="ctl-badge">{`${plural(distinctPoCount(control.items), 'PO', 'POs')} · ${plural(control.items.length, 'item', 'itens')}`}</span>
              <span className="ctl-badge">{plural(quantities.containers, 'contêiner', 'contêineres')}</span>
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
              disabled={editor.dirty || draftDirty}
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
            <div className="ctl-fact__v">{formatDate(control.draft?.etd)}</div>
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
                  disabled={ptaxBusy || editor.editing}
                  title={editor.editing ? 'Salve ou descarte a edição antes de atualizar o PTAX' : undefined}
                >
                  {ptaxBusy ? 'Atualizando…' : 'Atualizar PTAX'}
                </button>
              ) : null}
            </div>
            {editor.editing && editor.dirty ? <span className="ctl-edit-preview">Prévia: alterações não salvas</span> : null}
          </div>
        </div>
      </div>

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
          {TABS.map(([key, label]) => (
            <button
              key={key}
              id={`ctl-tab-${key}`}
              type="button"
              role="tab"
              aria-selected={tab === key}
              aria-controls="ctl-tabpanel"
              tabIndex={tab === key ? 0 : -1}
              onClick={() => selectTab(key)}
            >
              {label}
            </button>
          ))}
        </div>
        {canEdit && tab !== 'draft' && tab !== 'hist' ? (
          editor.editing ? (
            <div className="ctl-pghead__actions">
              {tab === 'itens' ? (
                <button type="button" className="secondary-button" onClick={() => setFillOpen((open) => !open)} aria-expanded={fillOpen && tab === 'itens'}>
                  <Icon name="sync" size={14} /> Preencher com o DBCorp
                </button>
              ) : null}
              <button type="button" className="secondary-button" onClick={handleExit} disabled={editor.saving}>
                Sair da edição
              </button>
            </div>
          ) : (
            <button type="button" className="secondary-button" onClick={() => {
                setFillMessage('')
                editor.start()
              }} disabled={draftDirty} title={editDisabledReason}>
              <Icon name="edit" size={14} /> Editar valores
            </button>
          )
        ) : null}
      </div>

      <div role="tabpanel" id="ctl-tabpanel" aria-labelledby={`ctl-tab-${tab}`} className={editor.editing ? 'ctl-tabpanel ctl-edit-panel' : 'ctl-tabpanel'}>
        {tab === 'resumo' ? <ControlSummaryTab control={control} result={result} /> : null}
        {tab === 'itens' && edit && fillOpen ? (
          <Suspense fallback={null}>
            <FupFillPanel control={control} editor={editor} onClose={() => setFillOpen(false)} onApplied={(count) => setFillMessage(`${count} ${count === 1 ? 'item preenchido' : 'itens preenchidos'} com o DBCorp. Salve as alterações para gravar.`)} />
          </Suspense>
        ) : null}
        {tab === 'itens' && edit && fillMessage ? (
          <div className="success-banner" role="status">
            {fillMessage}
          </div>
        ) : null}
        {tab === 'itens' ? <ControlItemsTab control={control} result={result} edit={edit} /> : null}
        {draftVisited || tab === 'draft' ? (
          <div hidden={tab !== 'draft'}>
            <ControlDraftTab
              control={state.control}
              readOnly={historic}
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

      {linkOpen && state.control ? <LinkToProcessModal historic={state.control} onClose={() => setLinkOpen(false)} /> : null}
      <ConfirmDialog
        open={confirmExit}
        title="Descartar alterações?"
        message="As alterações de itens e custos deste controle serão perdidas."
        confirmLabel="Descartar"
        cancelLabel="Continuar editando"
        tone="danger"
        onConfirm={() => {
          setConfirmExit(false)
          setFillMessage('')
          setFillOpen(false)
          editor.discard()
        }}
        onCancel={() => setConfirmExit(false)}
      />
    </div>
  )
}
