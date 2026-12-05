import { Suspense, lazy, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import EmptyState from '../../components/EmptyState'
import Icon from '../../components/Icon'
import Skeleton from '../../components/Skeleton'
import useAuth from '../../hooks/useAuth'
import { listControls } from '../../services/controlsRepository'
import { hideSupersededHistoric } from './controlLink'
import { listProcesses } from '../../services/processesRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { normalizeComparableText } from '../processes/processStatus'
import { deadlinesForControl, resolveDeadlineBase } from './controlDeadlines'
import ControlExportButton from './ControlExportButton'
import { plural } from './plural'
import { computeControl } from './controlEngine'
import { toDateKey } from './controlTariffs'
import {
  controlGroup,
  controlStatus,
  distinctPoCount,
  formatDayMonth,
  formatNumber,
  kindLabel,
  kindTone,
  podLabel,
} from './controlView'
import './controle.css'
import './controle-import.css'
import './controle-washes.css'

// Os modais só carregam quando o admin os abre (o de prazos ainda puxa o leitor de planilha).
const NewControlModal = lazy(() => import('./NewControlModal'))
const PrazosImportModal = lazy(() => import('./PrazosImportModal'))

const PAGE_SIZE = 12
const EXPORT_MAX_SHEETS = 300 // limite de abas do arquivo exportado (C6.2)
const WEEK_DAYS = 7
const FILTERS = [
  ['andamento', 'Em andamento'],
  ['previa', 'Prévia'],
  ['encerrados', 'Encerrados'],
  ['todos', 'Todos'],
]
// Chip da Previsão (Consolidada sem processo): vem depois de "Todos" e só aparece com pelo menos uma Previsão na lista.
const PREVISION_FILTER = ['previsao', 'Previsão']
const KINDS = ['FCL', 'LCL', 'CONSOLIDADO', 'AEREO']

// Tela /controle (quadro 1 do mock-up v6): KPIs, filtros e a tabela dos controles. Só admin (rota protegida).
// `todayKey` ('YYYY-MM-DD') pode ser injetado nos testes; por padrão é o dia local de hoje.
export default function ControlListPage({ todayKey: todayKeyProp }) {
  const navigate = useNavigate()
  const { profile } = useAuth()
  const [todayKey] = useState(() => todayKeyProp ?? toDateKey(new Date()))
  const [state, setState] = useState({ status: 'loading', controls: [], processes: [], error: '' })
  const [reloadToken, setReloadToken] = useState(0)
  const [filter, setFilter] = useState('andamento')
  const [kind, setKind] = useState('all')
  const [pod, setPod] = useState('all')
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [createOpen, setCreateOpen] = useState(false)
  const [prazosOpen, setPrazosOpen] = useState(false)

  useEffect(() => {
    let isMounted = true

    async function load() {
      try {
        // Lista SEM DBCorp (P-C5-12): só os processos de Chegadas; se a leitura falhar, vale a data do controle.
        const [controls, processes] = await Promise.all([listControls(), listProcesses().catch(() => null)])
        if (isMounted) setState({ status: 'ready', controls: hideSupersededHistoric(controls), processes, error: '' })
      } catch (error) {
        if (isMounted) {
          setState({ status: 'error', controls: [], processes: [], error: buildActionErrorMessage('Não foi possível carregar os controles', error) })
        }
      }
    }

    load()
    return () => {
      isMounted = false
    }
  }, [reloadToken])

  const rows = useMemo(() => {
    const processById = new Map((state.processes ?? []).map((process) => [process.id, process]))
    return state.controls.map((control) => {
      const result = computeControl(control, control.tariffs)
      // Data-base resolvida (sobrescrita > processo > controle): os pontos e o ETD → ETA seguem o processo.
      const base = resolveDeadlineBase(control, { process: processById.get(control.processId) ?? null })
      const group = controlGroup(control, todayKey)
      return {
        control,
        result,
        base,
        group,
        status: controlStatus(control, todayKey),
        // A Previsão ainda não tem processo: sem prazos (BL, INV/PCK, seguro e relatório começam com o processo).
        dots: group === 'previsao' ? [] : deadlinesForControl(control, base, todayKey),
      }
    })
  }, [state.controls, state.processes, todayKey])

  const pods = useMemo(
    // Uma opção por rótulo (NVT e NAVEGANTES são o mesmo porto).
    () => [...new Set(state.controls.map((control) => control.pod ?? control.draft?.pod).filter(Boolean).map(podLabel))],
    [state.controls]
  )

  const base = rows.filter(({ control }) => {
    const rowPod = control.pod ?? control.draft?.pod
    if (kind !== 'all' && control.kind !== kind) return false
    if (pod !== 'all' && podLabel(rowPod) !== pod) return false
    if (query.trim() !== '') {
      const haystack = normalizeComparableText(`${control.processRef ?? ''} ${control.sheetName ?? ''}`)
      if (!haystack.includes(normalizeComparableText(query.trim()))) return false
    }
    return true
  })
  const countOf = (group) => base.filter((row) => row.group === group).length
  const visible = base
    .filter((row) => filter === 'todos' || row.group === filter)
    .sort((a, b) => {
      const etdA = a.base.etd.date ?? ''
      const etdB = b.base.etd.date ?? ''
      if (filter === 'encerrados') return etdB.localeCompare(etdA)
      return (etdA || '9999').localeCompare(etdB || '9999')
    })
  const shown = visible.slice(0, limit)
  const hasPrevision = rows.some((row) => row.group === 'previsao')
  const filters = hasPrevision ? [...FILTERS, PREVISION_FILTER] : FILTERS

  // KPIs: sempre sobre TODOS os controles em andamento (como no mock-up), sem os filtros da barra.
  // A Previsão fica fora (P10): ainda não é processo, então não soma kg nem mercadoria.
  const running = rows.filter((row) => row.group === 'andamento')
  const totalKg = running.reduce((sum, row) => sum + row.result.quantities.netKg, 0)
  const merchandiseBrl = running.reduce((sum, row) => sum + row.result.merchandise.fobBrl, 0)
  const weighted = running.reduce((sum, row) => sum + (row.result.totals.netKgBrl ?? 0) * row.result.quantities.netKg, 0)
  const averageNet = totalKg > 0 ? weighted / totalKg : 0
  let dueThisWeek = 0
  for (const row of running) {
    for (const dot of row.dots) {
      if (dot.state !== 'done' && dot.state !== 'na' && dot.daysLeft !== null && dot.daysLeft >= 0 && dot.daysLeft <= WEEK_DAYS) dueThisWeek += 1
    }
  }

  function openControl(controlId) {
    navigate(`/controle/${encodeURIComponent(controlId)}`)
  }

  let body
  if (state.status === 'loading') {
    body = (
      <div role="status" aria-label="Carregando controles">
        <Skeleton variant="card" style={{ height: 90 }} />
        <Skeleton variant="card" style={{ height: 360 }} />
      </div>
    )
  } else if (state.status === 'error') {
    body = (
      <div className="error-banner" role="alert">
        {state.error}
        <div className="ctl-error-actions">
          <button type="button" className="secondary-button" onClick={() => { setState({ status: 'loading', controls: [], processes: [], error: '' }); setReloadToken((token) => token + 1) }}>
            Tentar de novo
          </button>
        </div>
      </div>
    )
  } else if (state.controls.length === 0) {
    body = (
      <EmptyState
        illustration="inbox"
        title="Nenhum controle ainda"
        message="Os controles entram pela importação da planilha ou a partir de um processo de Chegadas."
        action={
          <button type="button" className="secondary-button" onClick={() => navigate('/controle/importar')}>
            <Icon name="upload" size={16} /> Importar planilha
          </button>
        }
      />
    )
  } else {
    body = (
      <>
        <div className="ctl-kpis">
          <div className="ctl-kpi">
            <div className="ctl-kpi__l">Em andamento</div>
            <div className="ctl-kpi__v">{running.length}</div>
            <div className="ctl-kpi__s">{`de ${plural(rows.filter((row) => row.group !== 'previsao').length, 'controle', 'controles')}`}</div>
          </div>
          <div className="ctl-kpi">
            <div className="ctl-kpi__l">Kg líquidos previstos</div>
            <div className="ctl-kpi__v">{formatNumber(totalKg, 0)}</div>
            <div className="ctl-kpi__s">nos controles em andamento</div>
          </div>
          <div className="ctl-kpi">
            <div className="ctl-kpi__l">Mercadoria prevista</div>
            <div className="ctl-kpi__v">{`R$ ${formatNumber(merchandiseBrl / 1e6, 2)} mi`}</div>
            <div className="ctl-kpi__s">{`Net/kg médio R$ ${formatNumber(averageNet, 2)} (custo operacional)`}</div>
          </div>
          <div className="ctl-kpi">
            <div className="ctl-kpi__l">Prazos na semana</div>
            <div className="ctl-kpi__v">{dueThisWeek}</div>
            <div className="ctl-kpi__s">BL, INV/PCK, seguro e relatório</div>
          </div>
        </div>

        <div className="ctl-toolbar">
          <label className="ctl-search">
            <Icon name="search" size={16} />
            <input
              type="search"
              placeholder="Buscar controle ou aba"
              aria-label="Buscar controle"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setLimit(PAGE_SIZE)
              }}
            />
          </label>
          {filters.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className="ctl-fchip"
              aria-pressed={filter === key}
              onClick={() => {
                setFilter(key)
                setLimit(PAGE_SIZE)
              }}
            >
              {label}
              <span className="ctl-fchip__n">{key === 'todos' ? base.length : countOf(key)}</span>
            </button>
          ))}
          <select
            className="ctl-sel"
            aria-label="Tipo"
            value={kind}
            onChange={(event) => {
              setKind(event.target.value)
              setLimit(PAGE_SIZE)
            }}
          >
            <option value="all">Todos os tipos</option>
            {KINDS.map((item) => (
              <option key={item} value={item}>
                {kindLabel(item)}
              </option>
            ))}
          </select>
          <select
            className="ctl-sel"
            aria-label="Porto de destino"
            value={pod}
            onChange={(event) => {
              setPod(event.target.value)
              setLimit(PAGE_SIZE)
            }}
          >
            <option value="all">Todos os portos</option>
            {pods.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </div>

        <div className="ctl-tw">
          <table className="ctl-list-table">
            <thead>
              <tr>
                <th>Controle</th>
                <th>Tipo</th>
                <th className="r">POs / itens</th>
                <th>Porto</th>
                <th>ETD → ETA</th>
                <th className="r">Kg líquidos</th>
                <th className="r">Custo op. R$</th>
                <th className="r">Adicional CFR US$</th>
                <th>Prazos</th>
                <th>Chegadas</th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 ? (
                <tr>
                  <td colSpan={10} style={{ padding: 30, textAlign: 'center' }} className="ctl-muted">
                    Nenhum controle com esses filtros.
                  </td>
                </tr>
              ) : (
                shown.map(({ control, result, status, dots, base, group }) => (
                  <tr
                    key={control.id}
                    className="ctl-row"
                    onClick={(event) => {
                      if (!event.target.closest('a')) openControl(control.id)
                    }}
                  >
                    <td>
                      <Link className="ctl-row__link ctl-mono" to={`/controle/${encodeURIComponent(control.id)}`}>
                        <b>{control.processRef}</b>
                      </Link>
                    </td>
                    <td>
                      <span className={`ctl-badge ctl-badge--${kindTone(control.kind)}`}>{kindLabel(control.kind)}</span>{' '}
                      {control.dangerousGoods ? <span className="ctl-badge ctl-badge--danger">Carga perigosa</span> : null}{' '}
                      <span className="ctl-badge">{control.incoterm || '–'}</span>
                    </td>
                    <td className="r ctl-num">{`${distinctPoCount(control.items)} / ${control.items.length}`}</td>
                    <td>{podLabel(control.pod ?? control.draft?.pod)}</td>
                    <td className="ctl-num">
                      {group === 'previsao' && formatDayMonth(base.etd.date) !== '–' ? (
                        <>
                          {formatDayMonth(base.etd.date)} <small className="ctl-muted">previsto</small> {`→ ${formatDayMonth(base.eta.date)}`}
                        </>
                      ) : (
                        `${formatDayMonth(base.etd.date)} → ${formatDayMonth(base.eta.date)}`
                      )}
                    </td>
                    <td className="r ctl-num">{formatNumber(result.quantities.netKg, 0)}</td>
                    <td className="r ctl-num">
                      {result.totals.operationalBrl === null ? '–' : formatNumber(result.totals.operationalBrl, 0)}
                    </td>
                    <td className="r ctl-num">
                      {result.quantities.itemsKg > 0 && !(group === 'previsao' && !(result.freight.totalUsd > 0)) ? (
                        <b>{formatNumber(result.freight.cfrAddPerKgUsd, 4)}</b>
                      ) : (
                        '–'
                      )}
                    </td>
                    <td>
                      {dots.length > 0 ? (
                        <span className="ctl-dots" title={dots.map((dot) => `${dot.short}: ${formatDayMonth(dot.dueDate)}${dot.state === 'norecord' ? ' (sem registro)' : ''}`).join(' · ')}>
                          {dots.map((dot) => (
                            <i key={dot.key} className={dot.state} />
                          ))}
                        </span>
                      ) : (
                        <span className="ctl-muted">–</span>
                      )}
                    </td>
                    <td>
                      <span className={`ctl-badge${status.tone ? ` ctl-badge--${status.tone}` : ''}`}>{status.text}</span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          {visible.length > limit ? (
            <div className="ctl-more">
              <button type="button" className="secondary-button" onClick={() => setLimit((current) => current + PAGE_SIZE)}>
                {`Mostrar mais ${Math.min(PAGE_SIZE, visible.length - limit)} de ${visible.length - limit}`}
              </button>
            </div>
          ) : null}
        </div>
        <p className="ctl-footnote">
          Pontos dos prazos: cinza = no prazo, amarelo = vence em até 3 dias, vermelho = vencido, verde = concluído (só com registro), cinza
          claro = sem registro. Ordem: BL, INV/PCK, seguro, relatório.
        </p>
      </>
    )
  }

  return (
    <div className="ctl-page">
      <div className="ctl-pghead">
        <div>
          <div className="ctl-pghead__ey">Chegadas</div>
          <h2>Controle</h2>
        </div>
        <div className="ctl-pghead__actions">
          <ControlExportButton
            scope="list"
            todayKey={todayKey}
            controls={state.status === 'ready' ? visible.map((row) => row.control) : []}
            disabled={visible.length > EXPORT_MAX_SHEETS}
            disabledReason={`O arquivo aceita até ${EXPORT_MAX_SHEETS} abas e o filtro tem ${plural(visible.length, 'controle', 'controles')}: refine o filtro`}
          />
          <button type="button" className="secondary-button" onClick={() => setPrazosOpen(true)} disabled={state.status !== 'ready'}>
            <Icon name="upload" size={16} /> Importar prazos
          </button>
          <button type="button" className="secondary-button" onClick={() => navigate('/controle/importar')}>
            <Icon name="upload" size={16} /> Importar planilha
          </button>
          <button type="button" className="primary-button" onClick={() => setCreateOpen(true)} disabled={state.status !== 'ready'}>
            <Icon name="plus" size={16} /> Novo controle
          </button>
        </div>
      </div>
      {body}
      {prazosOpen ? (
        <Suspense fallback={null}>
          <PrazosImportModal
            controls={state.controls}
            processes={state.processes}
            profile={profile}
            onClose={() => setPrazosOpen(false)}
            onDone={(result) => {
              if (result.changed > 0) setReloadToken((token) => token + 1)
            }}
          />
        </Suspense>
      ) : null}
      {createOpen ? (
        <Suspense fallback={null}>
          <NewControlModal onClose={() => setCreateOpen(false)} controls={state.controls} todayKey={todayKey} profile={profile} />
        </Suspense>
      ) : null}
    </div>
  )
}
