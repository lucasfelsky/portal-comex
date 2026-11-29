import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import EmptyState from '../../components/EmptyState'
import Icon from '../../components/Icon'
import Skeleton from '../../components/Skeleton'
import { useUnsavedChangesGuard } from '../../contexts/UnsavedChangesContext'
import useAuth from '../../hooks/useAuth'
import { CONTROL_REVISION_CONFLICT_CODE, getControl, listControls, updateControlDeadlines } from '../../services/controlsRepository'
import { listProcesses } from '../../services/processesRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import PrazosCard from './PrazosCard'
import { toDateKey } from './controlTariffs'
import { formatDate } from './controlView'
import { runAutoDeadlinesReconcile } from './prazosAutoSync'
import { PRAZOS_CHIPS, buildPrazosBoard, countPrazosChips, filterPrazosCards, prazosKpis } from './prazosBoard'
import { plural } from './plural'
import './controle.css'
import './controle-prazos.css'

const PrazosExportPanel = lazy(() => import('./PrazosExportPanel'))

const PAGE_SIZE = 8

// Tela /prazos (Chegadas › Prazos, quadro "7 · Prazos" do mock-up v9): onde se REGISTRA cada documento (data em que aconteceu,
// "não se aplica", observação). Só admin (rota protegida). Datas e vencimentos vêm sempre do processo, sem sobrescrita.
// `todayKey` ('YYYY-MM-DD') pode ser injetado nos testes; por padrão é o dia local de hoje.
export default function ControlPrazosPage({ todayKey: todayKeyProp }) {
  const { profile } = useAuth()
  const location = useLocation()
  const [todayKey] = useState(() => todayKeyProp ?? toDateKey(new Date()))
  const [state, setState] = useState({ status: 'loading', controls: [], processes: null, error: '' })
  const [reloadToken, setReloadToken] = useState(0)
  const [chip, setChip] = useState('abertos')
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [exportOpen, setExportOpen] = useState(false)
  const [saving, setSaving] = useState('') // id do controle que está gravando
  const [conflicts, setConflicts] = useState(() => new Set())
  const [noteDrafts, setNoteDrafts] = useState({}) // controlId -> texto digitado e ainda não gravado
  const [notice, setNotice] = useState('')
  const [info, setInfo] = useState('')
  const [autoNotice, setAutoNotice] = useState('')
  const autoRanFor = useRef(-1)
  const mounted = useRef(true)
  const profileRef = useRef(profile)
  profileRef.current = profile
  const cardRefs = useRef(new Map())
  const focusedRef = useRef(false)
  const focusControlId = typeof location.state?.focusControlId === 'string' ? location.state.focusControlId : ''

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
        // Só controles e processos de Chegadas (sem DBCorp, como a lista): se os processos falharem, vale a data do controle.
        const [controls, processes] = await Promise.all([listControls(), listProcesses().catch(() => null)])
        if (isMounted) setState({ status: 'ready', controls, processes, error: '' })
      } catch (error) {
        if (isMounted) setState({ status: 'error', controls: [], processes: null, error: buildActionErrorMessage('Não foi possível carregar os prazos', error) })
      }
    }

    load()
    return () => {
      isMounted = false
    }
  }, [reloadToken])

  const processesById = useMemo(() => new Map((state.processes ?? []).map((process) => [process.id, process])), [state.processes])
  const cards = useMemo(() => buildPrazosBoard(state.controls, { processesById, todayKey }), [state.controls, processesById, todayKey])
  const kpis = useMemo(() => prazosKpis(cards), [cards])
  const counts = useMemo(() => countPrazosChips(cards, query), [cards, query])
  const filtered = useMemo(() => filterPrazosCards(cards, { query, chip }), [cards, query, chip])
  const shown = filtered.slice(0, limit)

  // Registro automático (C7): depois de carregar, preenche em segundo plano os prazos SEM registro cujo evento já aconteceu (draft do
  // BL conferido, Invoice e Packing List anexados, Relatório de Carga enviado). Uma vez por carga; os cartões alterados são relidos.
  useEffect(() => {
    if (state.status !== 'ready' || autoRanFor.current === reloadToken) return
    autoRanFor.current = reloadToken
    const run = async () => {
      const outcome = await runAutoDeadlinesReconcile(cards.map((card) => card.control), { processesById, actor: profileRef.current, todayKey })
      if (!mounted.current || outcome.updated.length === 0) return
      const fresh = await Promise.all(outcome.updated.map((entry) => getControl(entry.id).catch(() => null)))
      if (!mounted.current) return
      setState((current) => ({ ...current, controls: current.controls.map((item) => fresh.find((next) => next?.id === item.id) ?? item) }))
      const total = outcome.updated.reduce((sum, entry) => sum + entry.changed.length, 0)
      setAutoNotice(`${plural(total, 'prazo registrado automaticamente', 'prazos registrados automaticamente')}.`)
    }
    run()
  }, [state.status, reloadToken, cards, processesById, todayKey])

  // Observação alterada e ainda não gravada: o app avisa antes de sair da tela.
  const dirty = useMemo(
    () =>
      Object.entries(noteDrafts).some(([id, text]) => {
        const control = state.controls.find((item) => item.id === id)
        return control && text.trim() !== (control.deadlines?.notes ?? '')
      }),
    [noteDrafts, state.controls]
  )
  useUnsavedChangesGuard(dirty)

  // Vindo de "Abrir Prazos" (aba do controle ou do processo): abre o cartão do controle e leva o foco até ele.
  useEffect(() => {
    if (focusedRef.current || state.status !== 'ready' || !focusControlId) return
    focusedRef.current = true
    const index = cards.findIndex((card) => card.control.id === focusControlId)
    if (index < 0) {
      setInfo('Este controle não tem prazos em aberto.')
      return
    }
    setChip('todos')
    setQuery('')
    setLimit((current) => Math.max(current, index + 1))
  }, [state.status, cards, focusControlId])

  useEffect(() => {
    if (!focusControlId || state.status !== 'ready') return
    const node = cardRefs.current.get(focusControlId)
    if (node && focusedRef.current) {
      node.scrollIntoView?.({ block: 'center' })
      node.focus({ preventScroll: true })
    }
  }, [state.status, chip, limit, focusControlId, cards.length])

  const replaceControl = useCallback((fresh) => {
    setState((current) => ({ ...current, controls: current.controls.map((item) => (item.id === fresh.id ? fresh : item)) }))
    setNoteDrafts((current) => {
      const next = { ...current }
      delete next[fresh.id]
      return next
    })
    setConflicts((current) => {
      const next = new Set(current)
      next.delete(fresh.id)
      return next
    })
  }, [])

  // Grava os prazos do controle (revisão lida na hora do clique) e relê o controle: o cartão fica com a revisão nova.
  const saveDeadlines = useCallback(
    async (control, deadlines) => {
      if (saving) return false
      setSaving(control.id)
      setNotice('')
      try {
        await updateControlDeadlines(control.id, deadlines, { expectedRevision: control.revision }, profileRef.current)
        const fresh = await getControl(control.id)
        if (!mounted.current) return true
        if (fresh) replaceControl(fresh)
        else setReloadToken((token) => token + 1)
        return true
      } catch (error) {
        if (!mounted.current) return false
        if (error?.code === CONTROL_REVISION_CONFLICT_CODE) setConflicts((current) => new Set(current).add(control.id))
        else setNotice(buildActionErrorMessage('Não foi possível salvar o prazo', error))
        return false
      } finally {
        if (mounted.current) setSaving('')
      }
    },
    [saving, replaceControl]
  )

  const reloadCard = useCallback(
    async (controlId) => {
      setNotice('')
      try {
        const fresh = await getControl(controlId)
        if (!mounted.current) return
        if (fresh) replaceControl(fresh)
        else setReloadToken((token) => token + 1)
      } catch (error) {
        if (mounted.current) setNotice(buildActionErrorMessage('Não foi possível recarregar o cartão', error))
      }
    },
    [replaceControl]
  )

  let body
  if (state.status === 'loading') {
    body = (
      <div role="status" aria-label="Carregando prazos">
        <Skeleton variant="card" style={{ height: 90 }} />
        <Skeleton variant="card" style={{ height: 360 }} />
      </div>
    )
  } else if (state.status === 'error') {
    body = (
      <div className="error-banner" role="alert">
        {state.error}
        <div className="ctl-error-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              setState({ status: 'loading', controls: [], processes: null, error: '' })
              setReloadToken((token) => token + 1)
            }}
          >
            Tentar de novo
          </button>
        </div>
      </div>
    )
  } else if (cards.length === 0) {
    body = (
      <EmptyState
        illustration="inbox"
        title="Nenhum processo com prazos"
        message="Os prazos aparecem para os controles ligados a um processo de Chegadas com ETD, em andamento ou encerrados há pouco com prazo sem registro."
      />
    )
  } else {
    body = (
      <>
        <div className="ctl-kpis">
          <div className="ctl-kpi">
            <div className="ctl-kpi__l">Vencidos</div>
            <div className="ctl-kpi__v">{kpis.late}</div>
            <div className="ctl-kpi__s">{kpis.late ? `em ${plural(kpis.lateProcesses, 'processo', 'processos')}` : 'nenhum atrasado'}</div>
          </div>
          <div className="ctl-kpi">
            <div className="ctl-kpi__l">Vencem em até 3 dias</div>
            <div className="ctl-kpi__v">{kpis.soon}</div>
            <div className="ctl-kpi__s">pedem ação esta semana</div>
          </div>
          <div className="ctl-kpi">
            <div className="ctl-kpi__l">Próximos 7 dias</div>
            <div className="ctl-kpi__v">{kpis.week}</div>
            <div className="ctl-kpi__s">BL, INV/PCK, seguro e relatório</div>
          </div>
          <div className="ctl-kpi">
            <div className="ctl-kpi__l">Concluídos</div>
            <div className="ctl-kpi__v">{kpis.done}</div>
            <div className="ctl-kpi__s">{`de ${kpis.total} prazos em ${plural(kpis.processes, 'processo', 'processos')}`}</div>
          </div>
        </div>

        {kpis.late > 0 ? (
          <div className="ctl-alert ctl-pz-strip">
            <Icon name="alert" size={16} />
            <span>{`${plural(kpis.late, 'prazo vencido', 'prazos vencidos')} em ${plural(kpis.lateProcesses, 'processo', 'processos')}. O mais antigo é de ${formatDate(kpis.oldestLate)}.`}</span>
            <button
              type="button"
              className="secondary-button ctl-pz-sm"
              onClick={() => {
                setChip('late')
                setLimit(PAGE_SIZE)
              }}
            >
              Ver processos
            </button>
          </div>
        ) : null}

        <details className="ctl-card ctl-pz-autobox">
          <summary>
            Registro automático <small>3 eventos do Portal marcam o prazo sozinhos</small>
          </summary>
          <div className="ctl-tw">
            <table>
              <thead>
                <tr>
                  <th>Quando acontece no Portal</th>
                  <th>Prazo marcado</th>
                  <th>Data registrada</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Conferência do draft do BL (Controle › Draft): os 4 valores batem com o packing list ao salvar</td>
                  <td>
                    <b>BL (draft)</b>
                  </td>
                  <td>Dia em que passou a bater</td>
                </tr>
                <tr>
                  <td>Invoice e Packing List anexados (Chegadas › Documentos)</td>
                  <td>
                    <b>Invoice e Packing List</b>
                  </td>
                  <td>Dia do último anexo exigido</td>
                </tr>
                <tr>
                  <td>Relatório de Carga gerado e enviado</td>
                  <td>
                    <b>Relatório de Carga</b>
                  </td>
                  <td>Dia do envio</td>
                </tr>
                <tr>
                  <td>Documentos do seguro</td>
                  <td colSpan={2} className="ctl-muted">
                    Sem evento no Portal: continua manual
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p>
            O Portal só preenche prazo ainda sem registro. Você pode corrigir a data ou desfazer. Se desfizer, o automático não volta sozinho para o mesmo documento. O selo &quot;Automático&quot; mostra o evento de origem. O selo não vai para a planilha exportada; a data vai normalmente.
          </p>
        </details>

        <div className="ctl-toolbar">
          <label className="ctl-search">
            <Icon name="search" size={16} />
            <input
              type="search"
              placeholder="Buscar processo ou aba"
              aria-label="Buscar processo"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setLimit(PAGE_SIZE)
              }}
            />
          </label>
          {PRAZOS_CHIPS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className="ctl-fchip"
              aria-pressed={chip === key}
              onClick={() => {
                setChip(key)
                setLimit(PAGE_SIZE)
              }}
            >
              {label}
              <span className="ctl-fchip__n">{counts[key]}</span>
            </button>
          ))}
        </div>

        <div className="ctl-pz-list">
          {shown.length === 0 ? (
            <div className="ctl-card ctl-muted" style={{ textAlign: 'center' }}>
              Nenhum processo com esses filtros.
            </div>
          ) : (
            shown.map((card) => (
              <PrazosCard
                key={card.control.id}
                ref={(node) => {
                  if (node) cardRefs.current.set(card.control.id, node)
                  else cardRefs.current.delete(card.control.id)
                }}
                card={card}
                todayKey={todayKey}
                busy={saving === card.control.id}
                conflict={conflicts.has(card.control.id)}
                noteValue={noteDrafts[card.control.id]}
                onNoteChange={(id, text) => setNoteDrafts((current) => ({ ...current, [id]: text }))}
                onSave={saveDeadlines}
                onReload={reloadCard}
              />
            ))
          )}
        </div>
        {filtered.length > limit ? (
          <div className="ctl-more">
            <button type="button" className="secondary-button" onClick={() => setLimit((current) => current + PAGE_SIZE)}>
              {`Mostrar mais ${Math.min(PAGE_SIZE, filtered.length - limit)} de ${filtered.length - limit}`}
            </button>
          </div>
        ) : null}
        <p className="ctl-pz-foot">
          Regra: BL antes do ETD; Invoice, Packing List e documentos do seguro até 1 semana após o embarque; Relatório de Carga até 2 semanas. O prazo acompanha o ETD do processo em Chegadas. Ao marcar &quot;Concluído&quot; o Portal guarda a data de hoje, que pode ser corrigida. As datas e os prazos vêm sempre do processo em Chegadas. Processo encerrado continua aqui por 30 dias depois de um prazo vencido sem registro; depois disso o prazo fica como &quot;sem registro&quot;, sem data presumida.
        </p>
        <p className="ctl-pz-foot" style={{ marginTop: 6 }}>
          Fora desta fatia: aviso automático na aba Notificações 3 dias antes do vencimento (exige uma função agendada no servidor).
        </p>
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
        <span>Prazos</span>
      </div>
      <div className="ctl-pghead">
        <div>
          <div className="ctl-pghead__ey">Controle</div>
          <h2>Prazos das documentações</h2>
          <p>Aqui se registra cada documento aprovado, com a data em que aconteceu. O processo em Chegadas só mostra essas datas. Os mais urgentes ficam no topo.</p>
        </div>
        <div className="ctl-pghead__actions">
          <button
            type="button"
            className="primary-button"
            aria-expanded={exportOpen}
            aria-controls="pz-export"
            disabled={state.status !== 'ready'}
            onClick={() => setExportOpen((open) => !open)}
          >
            <Icon name="download" size={16} /> Exportar planilha
          </button>
        </div>
      </div>
      {state.status === 'ready' && state.processes === null ? (
        <div className="ctl-alert" role="status">
          <span>Não foi possível ler os processos agora: usando as datas dos controles.</span>
        </div>
      ) : null}
      {info ? (
        <div className="ctl-alert" role="status">
          <span>{info}</span>
        </div>
      ) : null}
      {autoNotice ? (
        <div className="ctl-alert" role="status">
          <Icon name="sync" size={16} />
          <span>{autoNotice}</span>
        </div>
      ) : null}
      {notice ? (
        <div className="error-banner" role="alert">
          {notice}
        </div>
      ) : null}
      {exportOpen && state.status === 'ready' ? (
        <Suspense fallback={null}>
          <PrazosExportPanel controls={state.controls} processesById={processesById} todayKey={todayKey} onClose={() => setExportOpen(false)} />
        </Suspense>
      ) : null}
      {body}
    </div>
  )
}
