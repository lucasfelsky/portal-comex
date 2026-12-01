import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import ConfirmDialog from '../../components/ConfirmDialog'
import Icon from '../../components/Icon'
import Modal from '../../components/Modal'
import Skeleton from '../../components/Skeleton'
import {
  CONTROL_ALREADY_EXISTS_CODE,
  CONTROL_REVISION_CONFLICT_CODE,
  createControlFromProcess,
  getControl,
  resolvePtax,
  updateControl,
} from '../../services/controlsRepository'
import { listControlTariffs } from '../../services/controlTariffsRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { controlCompleteness } from './controlEditing'
import { computeControl } from './controlEngine'
import { getControlTariffTable, toDateKey } from './controlTariffs'
import { deadlinesForControl, resolveDeadlineBase } from './controlDeadlines'
import { formatDate, formatNumber } from './controlView'
import { PRAZOS_PAGE_READY, PRAZOS_ROUTE, prazosLinkState } from './prazosRoute'
import { packingTotals, summarizeDraftCheck } from './packingListGrid'
import ProcessSyncPanel from './ProcessSyncPanel'
import {
  applyProcessChanges,
  buildControlFromProcess,
  describeChanges,
  describeSync,
  diffControlWithProcess,
  processToControl,
} from './processToControl'
import { plural } from './plural'
import './controle.css'
import './controle-draft.css'

function thousands(value) {
  return value === null || value === undefined ? '–' : `R$ ${formatNumber(value / 1000, 1)} mil`
}

// Hint do ERP do processo (só admin), ignorado quando velho (o snapshot vigente mudou depois dele).
function erpShipmentOf(erpReference) {
  const hint = erpReference?.hint
  if (!hint?.shipment) return null
  const stale = hint.snapshotId && erpReference?.snapshot?.snapshotId && hint.snapshotId !== erpReference.snapshot.snapshotId
  return stale ? null : hint.shipment
}

const BLOCK_MESSAGES = {
  'itens-demais': 'Máximo de 500 itens por controle.',
  'id-invalido': 'Este processo não pode ter controle vinculado.',
  'sem-categoria': 'Defina o tipo do processo antes de criar o controle.',
}

// Avisos do diálogo de criação (não bloqueiam).
function warningLines(warnings) {
  const lines = []
  const missing = warnings.filter((code) => code.startsWith('sem-tarifa:')).map((code) => code.slice('sem-tarifa:'.length))
  if (missing.length > 0) {
    lines.push(`Tarifas ausentes: ${missing.map((table) => getControlTariffTable(table)?.title ?? table).join(', ')}.`)
  }
  if (warnings.includes('vigencia-anterior')) lines.push('Data anterior à primeira vigência: usada a mais antiga.')
  if (warnings.includes('sem-ptax')) lines.push('PTAX indisponível agora: use Atualizar PTAX no controle.')
  return lines
}

// Aba "Controle" no detalhe do processo (só admin, só desktop; quadro 3 do mock-up v6). Lê o controle
// `controls/{process.id}` e as tarifas; nunca grava em `processes`. `process` e `erpReference` vêm da tela de
// Chegadas, que já os carregou.
export default function ProcessControlTab({ process, erpReference = null, profile = null, todayKey: todayKeyProp }) {
  const [todayKey] = useState(() => todayKeyProp ?? toDateKey(new Date()))
  const [state, setState] = useState({ status: 'loading', control: null, tariffDocs: null, error: '' })
  const [reloadToken, setReloadToken] = useState(0)
  const [banner, setBanner] = useState(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const [selected, setSelected] = useState(() => new Set())
  const [syncBusy, setSyncBusy] = useState(false)
  const [syncError, setSyncError] = useState('')
  const [dialog, setDialog] = useState(null)
  const idCounter = useRef(0)
  const [idBase] = useState(() => `pl-${Math.random().toString(36).slice(2, 8)}`)
  const createId = () => {
    idCounter.current += 1
    return `${idBase}-${idCounter.current}`
  }

  const processId = process?.id
  const erpShipment = useMemo(() => erpShipmentOf(erpReference), [erpReference])
  const snapshot = useMemo(() => processToControl(process, { erpShipment }), [process, erpShipment])

  useEffect(() => {
    let isMounted = true

    async function load() {
      try {
        const [control, tariffDocs] = await Promise.all([getControl(processId), listControlTariffs().catch(() => null)])
        if (isMounted) setState({ status: 'ready', control, tariffDocs, error: '' })
      } catch (error) {
        if (isMounted) {
          setState({ status: 'error', control: null, tariffDocs: null, error: buildActionErrorMessage('Não foi possível carregar o controle', error) })
        }
      }
    }

    load()
    return () => {
      isMounted = false
    }
  }, [processId, reloadToken])

  const { control, tariffDocs } = state
  const diff = useMemo(
    () => (control && control.status !== 'historico' ? diffControlWithProcess(control, snapshot, { tariffDocs, todayKey }) : { inSync: true, changes: [] }),
    [control, snapshot, tariffDocs, todayKey]
  )
  const manualCount = diff.changes.filter((change) => change.type === 'item-manual').length
  const result = useMemo(() => (control ? computeControl(control, control.tariffs) : null), [control])

  function reload() {
    setState({ status: 'loading', control: null, tariffDocs: null, error: '' })
    setPanelOpen(false)
    setReloadToken((token) => token + 1)
  }

  async function openCreateDialog() {
    if (Array.isArray(state.tariffDocs) && state.tariffDocs.length === 0) {
      setDialog({ kind: 'no-tariffs' })
      return
    }
    if (state.tariffDocs === null) {
      setDialog({ kind: 'error', message: 'Não foi possível carregar as tarifas do Controle. Tente de novo.' })
      return
    }
    setDialog({ kind: 'create', loading: true })
    let ptax = null
    try {
      ptax = await resolvePtax()
    } catch {
      ptax = null
    }
    const built = buildControlFromProcess({ process, erpShipment, tariffDocs: state.tariffDocs, ptax, todayKey, createId })
    setDialog({ kind: 'create', loading: false, built, busy: false, error: '' })
  }

  async function confirmCreate() {
    if (!dialog?.built || dialog.built.blocked || dialog.busy) return
    setDialog((current) => ({ ...current, busy: true, error: '' }))
    try {
      await createControlFromProcess(dialog.built.control, profile)
      setDialog(null)
      setBanner({ type: 'success', text: 'Controle criado.' })
      reload()
    } catch (error) {
      if (error?.code === CONTROL_ALREADY_EXISTS_CODE) {
        setDialog(null)
        setBanner({ type: 'error', text: 'Este processo já tem controle.' })
        reload()
        return
      }
      setDialog((current) => ({ ...current, busy: false, error: buildActionErrorMessage('Não foi possível criar o controle', error) }))
    }
  }

  function openPanel() {
    setSelected(new Set(diff.changes.filter((change) => change.defaultSelected).map((change) => change.key)))
    setSyncError('')
    setPanelOpen(true)
  }

  function toggle(key) {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  async function acceptChanges() {
    if (syncBusy || selected.size === 0) return
    setSyncBusy(true)
    setSyncError('')
    try {
      const patch = applyProcessChanges(control, snapshot, [...selected], { tariffDocs, createId, todayKey })
      if (Object.keys(patch).length === 0) {
        setSyncError('Nada selecionado para atualizar.')
        return
      }
      await updateControl(control.id, patch, { expectedRevision: control.revision, history: { kind: 'vinculo', auto: true } }, profile)
      setBanner({ type: 'success', text: 'Controle atualizado e recalculado.' })
      reload()
    } catch (error) {
      setSyncError(
        error?.code === CONTROL_REVISION_CONFLICT_CODE
          ? 'O controle mudou em outra sessão. Recarregue.'
          : buildActionErrorMessage('Não foi possível atualizar o controle', error)
      )
    } finally {
      setSyncBusy(false)
    }
  }

  if (state.status === 'loading') {
    return (
      <div role="status" aria-label="Carregando controle">
        <Skeleton variant="card" style={{ height: 120 }} />
      </div>
    )
  }

  if (state.status === 'error') {
    return (
      <div className="error-banner" role="alert">
        {state.error}
        <div className="ctl-error-actions">
          <button type="button" className="secondary-button" onClick={reload}>
            Tentar de novo
          </button>
        </div>
      </div>
    )
  }

  const bannerNode = banner ? (
    <div className={banner.type === 'success' ? 'success-banner' : 'error-banner'} role={banner.type === 'success' ? 'status' : 'alert'}>
      {banner.text}
    </div>
  ) : null

  if (!control) {
    const { totals } = snapshot
    const built = dialog?.kind === 'create' ? dialog.built : null
    const blockCode = built?.warnings.find((code) => BLOCK_MESSAGES[code])
    return (
      <div className="ctl-tab-grid">
        {bannerNode}
        <div className="ctl-card ctl-empty-card">
          <div className="ctl-empty-card__icon">
            <Icon name="ledger" size={26} />
          </div>
          <h3>Este processo ainda não tem controle</h3>
          <p>
            {`Ao criar, o Controle copia ${plural(totals.purchaseOrders, 'PO', 'POs')}, ${plural(totals.items, 'item', 'itens')} e ${formatNumber(totals.qtyKg, 0)} kg, ETD, ETA, porto, incoterm e contêineres. Preço, NCM, II e IPI vêm do DBCorp na próxima importação do FUP.`}
          </p>
          <button type="button" className="primary-button" onClick={openCreateDialog}>
            <Icon name="plus" size={16} /> Criar controle a partir do processo
          </button>
        </div>

        {dialog?.kind === 'no-tariffs' ? (
          <Modal open onClose={() => setDialog(null)} title="Criar controle">
            <p>Cadastre as tarifas em Admin › Parâmetros do Controle antes de criar controles.</p>
            <div className="ctl-sync-panel__actions" style={{ marginTop: 12 }}>
              <Link className="primary-button" to="/admin/controle-parametros">
                Abrir Parâmetros do Controle
              </Link>
              <button type="button" className="secondary-button" onClick={() => setDialog(null)}>
                Fechar
              </button>
            </div>
          </Modal>
        ) : null}
        {dialog?.kind === 'error' ? (
          <Modal open onClose={() => setDialog(null)} title="Criar controle">
            <p>{dialog.message}</p>
            <div className="ctl-sync-panel__actions" style={{ marginTop: 12 }}>
              <button type="button" className="secondary-button" onClick={() => setDialog(null)}>
                Fechar
              </button>
            </div>
          </Modal>
        ) : null}
        {dialog?.kind === 'create' ? (
          <ConfirmDialog
            open
            title="Criar controle"
            message={
              dialog.loading ? (
                'Consultando o PTAX de compra do Banco Central…'
              ) : blockCode ? (
                BLOCK_MESSAGES[blockCode]
              ) : (
                <>
                  {`Serão copiados ${plural(totals.purchaseOrders, 'PO', 'POs')}, ${plural(totals.items, 'item', 'itens')} e ${formatNumber(totals.qtyKg, 0)} kg, ETD, ETA, porto, incoterm e contêineres.`}
                  {warningLines(built.warnings).map((line) => (
                    <span key={line} style={{ display: 'block', marginTop: 6 }}>
                      {line}
                    </span>
                  ))}
                </>
              )
            }
            confirmLabel="Criar controle"
            busy={Boolean(dialog.busy) || Boolean(dialog.loading)}
            busyLabel={dialog.loading ? 'Aguarde…' : 'Criando…'}
            error={dialog.error ?? ''}
            onConfirm={blockCode ? () => setDialog(null) : confirmCreate}
            onCancel={() => setDialog(null)}
          />
        ) : null}
      </div>
    )
  }

  const historic = control.status === 'historico'
  // Prazos sobre a data-base resolvida com o processo e o DBCorp que a tela já tem em memória (nenhuma leitura nova);
  // concluídos, "não se aplica" e "sem registro" saem de "Próximos prazos".
  const allDots = deadlinesForControl(control, resolveDeadlineBase(control, { process, erpShipment }), todayKey)
  const dots = allDots.filter((dot) => dot.state !== 'done' && dot.state !== 'na' && dot.state !== 'norecord').slice(0, 2)
  const draftConfirmed = summarizeDraftCheck(packingTotals(control.packingList), control.draft).confirmed

  return (
    <div className="ctl-tab-grid">
      {bannerNode}
      {diff.inSync ? (
        <div className="ctl-alert ctl-alert--ok" role="status">
          <Icon name="check" size={16} />
          <span>{describeSync(control, snapshot)}</span>
        </div>
      ) : (
        <div className="ctl-alert" role="alert">
          <Icon name="sync" size={16} />
          <span>
            <b>Chegadas mudou.</b> {describeChanges(diff.changes)}. O Controle recalcula frete por kg, Net/kg e armazenagem. Confira antes de aceitar.
          </span>
          <button type="button" className="secondary-button ctl-alert__action" onClick={openPanel} aria-expanded={panelOpen}>
            Atualizar
          </button>
        </div>
      )}
      {manualCount > 0 ? (
        <div className="ctl-footnote" role="status">
          <span>{`${plural(manualCount, 'item', 'itens')} com valor digitado diferente de Chegadas.`}</span>{' '}
          <button type="button" className="secondary-button" onClick={openPanel} aria-expanded={panelOpen}>
            Revisar
          </button>
        </div>
      ) : null}
      {diff.changes.length > 0 && panelOpen ? (
        <ProcessSyncPanel
          changes={diff.changes}
          selected={selected}
          onToggle={toggle}
          onAccept={acceptChanges}
          onDismiss={() => setPanelOpen(false)}
          busy={syncBusy}
          error={syncError}
        />
      ) : null}

      <div className="ctl-grid2">
        <div className="ctl-card">
          <h3>
            Controle financeiro{' '}
            <span className="ctl-badge ctl-badge--warn">
              <Icon name="lock" size={12} />
              Restrito
            </span>
            {!historic && controlCompleteness(control).length > 0 ? <span className="ctl-badge ctl-badge--warn">Custo incompleto</span> : null}
          </h3>
          <div className="ctl-fin-kpis">
            <div className="ctl-kpi">
              <div className="ctl-kpi__l">Net/kg op.</div>
              <div className="ctl-kpi__v">{result.totals.netKgBrl === null ? '–' : `R$ ${formatNumber(result.totals.netKgBrl, 2)}`}</div>
            </div>
            <div className="ctl-kpi">
              <div className="ctl-kpi__l">Adicional CFR</div>
              <div className="ctl-kpi__v">{result.quantities.itemsKg > 0 ? `US$ ${formatNumber(result.freight.cfrAddPerKgUsd, 4)}` : '–'}</div>
            </div>
            <div className="ctl-kpi">
              <div className="ctl-kpi__l">Custo op.</div>
              <div className="ctl-kpi__v">{thousands(result.totals.operationalBrl)}</div>
            </div>
            <div className="ctl-kpi">
              <div className="ctl-kpi__l">Tributos</div>
              <div className="ctl-kpi__v">{thousands(result.taxes.total)}</div>
            </div>
          </div>
          <div className="ctl-fin-actions">
            <Link className="primary-button" to={`/controle/${encodeURIComponent(control.id)}`}>
              <Icon name="external" size={14} /> Abrir no Controle
            </Link>
            {draftConfirmed ? (
              <span className="ctl-badge ctl-badge--ok">
                <Icon name="check" size={12} />
                Draft conferido
              </span>
            ) : (
              <span className="ctl-badge">Draft ainda não conferido</span>
            )}
            {historic ? <span className="ctl-badge">Histórico · somente leitura</span> : null}
          </div>
        </div>
        <div className="ctl-card">
          <h3>Próximos prazos</h3>
          {dots.length === 0 ? (
            <p className="ctl-muted">{allDots.length === 0 ? 'Os prazos aparecem quando o processo tiver ETD.' : 'Nenhum prazo em aberto.'}</p>
          ) : (
            <ul className="ctl-steps">
              {dots.map((dot) => (
                <li key={dot.key}>
                  <div>
                    <b>{dot.label.split(' até ')[0]}</b>
                    <small>{formatDate(dot.dueDate)}</small>
                  </div>
                  <span className="ctl-badge">
                    {dot.daysLeft === null ? '–' : dot.daysLeft >= 0 ? plural(dot.daysLeft, 'dia', 'dias') : `${plural(-dot.daysLeft, 'dia', 'dias')} de atraso`}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {PRAZOS_PAGE_READY && !historic ? (
            <Link className="secondary-button" style={{ marginTop: 10 }} to={PRAZOS_ROUTE} state={prazosLinkState(control.id)}>
              Abrir Prazos
            </Link>
          ) : null}
        </div>
      </div>
    </div>
  )
}
