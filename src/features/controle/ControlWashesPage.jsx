import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import EmptyState from '../../components/EmptyState'
import Icon from '../../components/Icon'
import Skeleton from '../../components/Skeleton'
import useAuth from '../../hooks/useAuth'
import { listControls } from '../../services/controlsRepository'
import { CONTROL_WASH_REVISION_CONFLICT_CODE, listControlWashes, updateControlWash } from '../../services/controlWashesRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { buildProcessLinkState } from '../../utils/processNavigation'
import { CONTROL_WASH_STATUSES, displayWashNote, filterWashes, washKpis } from './controlWashes'
import { toDateKey } from './controlTariffs'
import { formatBrl, formatDate, formatNumber } from './controlView'
import './controle.css'
import './controle-washes.css'

// Os modais só carregam quando o admin os abre (o de importação ainda puxa o leitor de planilha).
const WashEditModal = lazy(() => import('./WashEditModal'))
const WashImportModal = lazy(() => import('./WashImportModal'))

const PAGE_SIZE = 15
const CONFLICT_MESSAGE = 'A lavação mudou em outra sessão. Recarregue.'

// Remove do objeto as chaves cujo valor virou vazio (null): o documento não guarda chave opcional vazia.
function mergePatch(wash, patch, revision) {
  const next = { ...wash, revision }
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined || value === '') delete next[key]
    else next[key] = value
  }
  return next
}

// Tela /lavacoes (quadro 6 do mock-up v6): todas as devoluções de vazio, KPIs, filtros e o status editável na linha.
// Só admin (rota protegida). `todayKey` ('YYYY-MM-DD') pode ser injetado nos testes.
export default function ControlWashesPage({ todayKey: todayKeyProp }) {
  const navigate = useNavigate()
  const { profile } = useAuth()
  const [todayKey] = useState(() => todayKeyProp ?? toDateKey(new Date()))
  const [state, setState] = useState({ status: 'loading', washes: [], controlIds: new Set(), error: '' })
  const [reloadToken, setReloadToken] = useState(0)
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [savingId, setSavingId] = useState('')
  const [notice, setNotice] = useState(null)
  const [modal, setModal] = useState(null) // { type: 'edit', wash } | { type: 'create' } | { type: 'import' }
  const [registered, setRegistered] = useState(0) // lavações criadas pela reconciliação ao abrir a tela
  const mounted = useRef(true)
  const reconciled = useRef(false) // a reconciliação roda uma vez por abertura da tela
  const profileRef = useRef(profile)
  profileRef.current = profile

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    let isMounted = true

    async function load() {
      try {
        // A lista de controles só serve para o link "Processo"; se falhar, o link cai em Chegadas.
        const [washes, controls] = await Promise.all([listControlWashes(), listControls().catch(() => [])])
        if (isMounted) setState({ status: 'ready', washes, controlIds: new Set(controls.map((item) => item.id)), error: '' })
      } catch (error) {
        if (isMounted) {
          setState({ status: 'error', washes: [], controlIds: new Set(), error: buildActionErrorMessage('Não foi possível carregar as lavações', error) })
        }
        return
      }
      if (!isMounted || reconciled.current) return
      reconciled.current = true
      // Reconciliação (C5.3): cria o que falta das devoluções registradas em Chegadas (inclusive as de data futura que já
      // chegaram) e põe em dia as lavações automáticas. Idempotente; falha não bloqueia a tela.
      try {
        const { runWashReconcile } = await import('./washSync')
        const result = await runWashReconcile(profileRef.current)
        if (!isMounted || (result.created === 0 && result.updated === 0)) return
        const fresh = await listControlWashes()
        if (!isMounted) return
        setState((current) => ({ ...current, washes: fresh }))
        if (result.created > 0) setRegistered(result.created)
      } catch {
        if (isMounted) setNotice({ text: 'Não foi possível conferir as devoluções de Chegadas agora. As lavações já registradas aparecem abaixo.' })
      }
    }

    load()
    return () => {
      isMounted = false
    }
  }, [reloadToken])

  const reload = useCallback(() => {
    setNotice(null)
    setState((current) => ({ ...current, status: 'loading' }))
    setReloadToken((token) => token + 1)
  }, [])

  const { washes, controlIds } = state
  const kpis = useMemo(() => washKpis(washes, todayKey), [washes, todayKey])
  const existingIds = useMemo(() => new Set(washes.map((wash) => wash.id)), [washes])

  // Contagem dos chips: sobre a busca, sem o filtro de status (como no mock-up).
  const base = useMemo(() => filterWashes(washes, { query }), [washes, query])
  const countOf = (key) => base.filter((wash) => wash.status === key).length
  const rows = useMemo(
    () =>
      filterWashes(base, { status: filter }).sort((a, b) => (b.returnedAt ?? '').localeCompare(a.returnedAt ?? '') || String(a.unit).localeCompare(String(b.unit))),
    [base, filter]
  )
  const shown = rows.slice(0, limit)

  async function changeStatus(wash, status) {
    if (status === wash.status || savingId) return
    setSavingId(wash.id)
    setNotice(null)
    try {
      const { revision } = await updateControlWash(wash.id, { status }, { expectedRevision: wash.revision }, profile)
      if (!mounted.current) return
      setState((current) => ({ ...current, washes: current.washes.map((item) => (item.id === wash.id ? mergePatch(item, { status }, revision) : item)) }))
    } catch (error) {
      if (!mounted.current) return
      setNotice(
        error?.code === CONTROL_WASH_REVISION_CONFLICT_CODE
          ? { text: CONFLICT_MESSAGE, reload: true }
          : { text: buildActionErrorMessage('Não foi possível salvar o status', error) }
      )
    } finally {
      if (mounted.current) setSavingId('')
    }
  }

  function applyEdit(wash, patch, revision) {
    setState((current) => ({ ...current, washes: current.washes.map((item) => (item.id === wash.id ? mergePatch(item, patch, revision) : item)) }))
  }

  function openProcess(wash) {
    if (controlIds.has(wash.processId)) navigate(`/controle/${encodeURIComponent(wash.processId)}`)
    else navigate('/processos', { state: buildProcessLinkState(wash.processId, 'general', '/lavacoes') })
  }

  const headerActions = (
    <div className="ctl-pghead__actions">
      <button type="button" className="secondary-button" onClick={() => setModal({ type: 'import' })}>
        <Icon name="upload" size={16} /> Importar aba LAVAÇÃO
      </button>
      <button type="button" className="primary-button" onClick={() => setModal({ type: 'create' })}>
        <Icon name="plus" size={16} /> Nova lavação
      </button>
    </div>
  )

  let body
  if (state.status === 'loading') {
    body = (
      <div role="status" aria-label="Carregando lavações">
        <Skeleton variant="card" style={{ height: 90 }} />
        <Skeleton variant="card" style={{ height: 360 }} />
      </div>
    )
  } else if (state.status === 'error') {
    body = (
      <div className="error-banner" role="alert">
        {state.error}
        <div className="ctl-error-actions">
          <button type="button" className="secondary-button" onClick={reload}>
            Tentar de novo
          </button>
        </div>
      </div>
    )
  } else if (washes.length === 0) {
    body = (
      <EmptyState
        illustration="inbox"
        title="Nenhuma lavação ainda"
        message="Os contêineres entram quando a devolução do vazio é registrada no processo, ou pela importação da aba LAVAÇÃO."
        action={
          <div className="ctl-pghead__actions">
            <button type="button" className="secondary-button" onClick={() => setModal({ type: 'import' })}>
              <Icon name="upload" size={16} /> Importar aba LAVAÇÃO
            </button>
            <button type="button" className="primary-button" onClick={() => setModal({ type: 'create' })}>
              <Icon name="plus" size={16} /> Nova lavação
            </button>
          </div>
        }
      />
    )
  } else {
    body = (
      <>
        <div className="ctl-kpis">
          <div className="ctl-kpi">
            <div className="ctl-kpi__l">Contêineres</div>
            <div className="ctl-kpi__v">{kpis.containers}</div>
            <div className="ctl-kpi__s">
              {kpis.sinceYear === null ? 'sem data de devolução' : `desde ${kpis.sinceYear}, ${kpis.inCurrentYear} em ${kpis.currentYear}`}
            </div>
          </div>
          <div className="ctl-kpi">
            <div className="ctl-kpi__l">Valor cobrado</div>
            <div className="ctl-kpi__v">{formatBrl(kpis.totalBrl)}</div>
            <div className="ctl-kpi__s">soma dos valores</div>
          </div>
          <div className="ctl-kpi">
            <div className="ctl-kpi__l">Isentos</div>
            <div className="ctl-kpi__v">{kpis.exempt}</div>
            <div className="ctl-kpi__s">sem cobrança de lavagem</div>
          </div>
          <div className="ctl-kpi">
            <div className="ctl-kpi__l">Pagamento registrado</div>
            <div className="ctl-kpi__v">{kpis.withPayment}</div>
            <div className="ctl-kpi__s">{`de ${kpis.containers} · ${kpis.withoutReturnDate} sem data de devolução`}</div>
          </div>
        </div>

        <div className="ctl-toolbar">
          <label className="ctl-search ctl-wash-search">
            <Icon name="search" size={16} />
            <input
              type="search"
              placeholder="Buscar unidade, processo ou observação"
              aria-label="Buscar lavação"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setLimit(PAGE_SIZE)
              }}
            />
          </label>
          <button
            type="button"
            className="ctl-fchip"
            aria-pressed={filter === 'all'}
            onClick={() => {
              setFilter('all')
              setLimit(PAGE_SIZE)
            }}
          >
            Todas
            <span className="ctl-fchip__n">{base.length}</span>
          </button>
          {CONTROL_WASH_STATUSES.filter((status) => countOf(status.key) > 0 || filter === status.key).map((status) => (
            <button
              key={status.key}
              type="button"
              className="ctl-fchip"
              aria-pressed={filter === status.key}
              onClick={() => {
                setFilter(status.key)
                setLimit(PAGE_SIZE)
              }}
            >
              {status.label}
              <span className="ctl-fchip__n">{countOf(status.key)}</span>
            </button>
          ))}
        </div>

        <div className="ctl-tw ctl-wash-tw">
          <table>
            <thead>
              <tr>
                <th>Devolução</th>
                <th>Unidade</th>
                <th>Processo</th>
                <th className="r">Valor R$</th>
                <th>Pagamento</th>
                <th>Status</th>
                <th>Observação</th>
                <th>
                  <span className="ctl-sr">Ações</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ padding: 30, textAlign: 'center' }} className="ctl-muted">
                    Nenhuma lavação com esses filtros.
                  </td>
                </tr>
              ) : (
                shown.map((wash) => (
                  <tr key={wash.id}>
                    <td className="ctl-num">
                      {wash.returnedAt ? formatDate(wash.returnedAt) : <span className="ctl-muted">sem data</span>}
                      {wash.returnRemoved ? <span className="ctl-badge ctl-badge--warn ctl-wash-flag">Devolução removida no processo</span> : null}
                    </td>
                    <td className="ctl-mono">{wash.unit}</td>
                    <td>
                      {wash.processId ? (
                        <button type="button" className="ctl-badge ctl-wash-proc" onClick={() => openProcess(wash)} title="Abrir o processo">
                          {wash.processRef || wash.processId}
                        </button>
                      ) : wash.processRef ? (
                        <span className="ctl-badge ctl-mono">{wash.processRef}</span>
                      ) : (
                        <span className="ctl-muted">–</span>
                      )}
                    </td>
                    <td className="r ctl-num">{typeof wash.amountBrl === 'number' ? formatNumber(wash.amountBrl, 2) : '–'}</td>
                    <td className="ctl-num">{wash.paidAt ? formatDate(wash.paidAt) : '–'}</td>
                    <td>
                      <select
                        className="ctl-wash-sel"
                        aria-label={`Status de ${wash.unit}`}
                        value={wash.status}
                        disabled={savingId === wash.id}
                        onChange={(event) => changeStatus(wash, event.target.value)}
                      >
                        {CONTROL_WASH_STATUSES.map((status) => (
                          <option key={status.key} value={status.key}>
                            {status.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="ctl-wash-note">{displayWashNote(wash.notes)}</td>
                    <td>
                      <button type="button" className="secondary-button ctl-wash-edit" aria-label={`Editar lavação de ${wash.unit}`} onClick={() => setModal({ type: 'edit', wash })}>
                        Editar
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          {rows.length > limit ? (
            <div className="ctl-more">
              <button type="button" className="secondary-button" onClick={() => setLimit((current) => current + PAGE_SIZE)}>
                {`Mostrar mais ${Math.min(PAGE_SIZE, rows.length - limit)} de ${rows.length - limit}`}
              </button>
            </div>
          ) : null}
        </div>
        <p className="ctl-footnote">Mudar o status aqui muda no controle do processo, e o contrário.</p>
      </>
    )
  }

  return (
    <div className="ctl-page">
      <div className="ctl-crumb">
        <Link to="/processos">Chegadas</Link>
        <span>›</span>
        <Link to="/controle">Controle</Link>
        <span>›</span>
        <span>Lavações</span>
      </div>
      <div className="ctl-pghead">
        <div>
          <div className="ctl-pghead__ey">Controle</div>
          <h2>Lavações de contêiner</h2>
          <p>Todas as devoluções de vazio em um lugar só. Os contêineres entram sozinhos quando a devolução é registrada no processo em Chegadas.</p>
        </div>
        {headerActions}
      </div>

      {registered > 0 ? (
        <div className="success-banner" role="status" style={{ marginBottom: 12 }}>
          {`${registered} ${registered === 1 ? 'lavação registrada' : 'lavações registradas'} a partir das devoluções em Chegadas.`}
        </div>
      ) : null}
      {notice ? (
        <div className="error-banner ctl-wash-notice" role="alert">
          {notice.text}
          {notice.reload ? (
            <button type="button" className="secondary-button" onClick={reload}>
              Recarregar
            </button>
          ) : null}
        </div>
      ) : null}
      {body}

      {modal ? (
        <Suspense fallback={null}>
          {modal.type === 'import' ? (
            <WashImportModal
              existingIds={existingIds}
              profile={profile}
              onClose={() => setModal(null)}
              onDone={(result) => {
                if (result.created > 0) reload()
              }}
            />
          ) : (
            <WashEditModal
              wash={modal.type === 'edit' ? modal.wash : null}
              profile={profile}
              onClose={() => setModal(null)}
              onSaved={(patch, revision) => {
                if (modal.type === 'edit') applyEdit(modal.wash, patch, revision)
                else reload()
              }}
              onDeleted={(removed) => setState((current) => ({ ...current, washes: current.washes.filter((item) => item.id !== removed.id) }))}
            />
          )}
        </Suspense>
      ) : null}
    </div>
  )
}
