import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import Icon from '../../components/Icon'
import Skeleton from '../../components/Skeleton'
import { listControls } from '../../services/controlsRepository'
import { listProcesses } from '../../services/processesRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { HorizontalBars, MonthChart, RankTable } from './AnalisesCharts'
import { aggregate, analisesYear, byKind, byMonth, byPod, costOverFobView, filterAnalisesRows, formatCostCompact, ranking, rowPod } from './analisesBoard'
import { resolveDeadlineBase } from './controlDeadlines'
import { computeControl } from './controlEngine'
import { isPrevisionControl } from './controlModel'
import { toDateKey } from './controlTariffs'
import { formatNumber, kindLabel } from './controlView'
import { plural } from './plural'
import './controle.css'
import './controle-analises.css'

const KINDS = ['FCL', 'LCL', 'CONSOLIDADO', 'AEREO']

// Tela /analises (Chegadas › Controle › Análises, quadro "8 · Análises" do mock-up v11). Só leitura e só admin (rota protegida).
// O custo vem do motor, exatamente como na lista (`computeControl(control, control.tariffs)`); analisesBoard só filtra e soma.
// `todayKey` ('YYYY-MM-DD') pode ser injetado nos testes; por padrão é o dia local de hoje.
export default function ControlAnalisesPage({ todayKey: todayKeyProp }) {
  const navigate = useNavigate()
  const [todayKey] = useState(() => todayKeyProp ?? toDateKey(new Date()))
  const [state, setState] = useState({ status: 'loading', controls: [], processes: null, error: '' })
  const [reloadToken, setReloadToken] = useState(0)
  const [period, setPeriod] = useState('ano')
  const [kind, setKind] = useState('all')
  const [pod, setPod] = useState('all')

  useEffect(() => {
    let isMounted = true

    async function load() {
      try {
        // Só controles e processos de Chegadas (sem DBCorp, como a lista): se os processos falharem, vale a data do controle.
        const [controls, processes] = await Promise.all([listControls(), listProcesses().catch(() => null)])
        if (isMounted) setState({ status: 'ready', controls, processes, error: '' })
      } catch (error) {
        if (isMounted) setState({ status: 'error', controls: [], processes: null, error: buildActionErrorMessage('Não foi possível carregar as análises', error) })
      }
    }

    load()
    return () => {
      isMounted = false
    }
  }, [reloadToken])

  // Uma linha por controle: resultado do motor e a data de embarque (ETD) que a lista usa (processo, senão o próprio controle).
  const rows = useMemo(() => {
    const processesById = new Map((state.processes ?? []).map((process) => [process.id, process]))
    // A Previsão fica fora (P10): ainda não é processo, então não entra nas análises nem nas contagens de excluídos.
    return state.controls
      .filter((control) => !isPrevisionControl(control))
      .map((control) => ({
        control,
        result: computeControl(control, control.tariffs),
        etd: resolveDeadlineBase(control, { process: processesById.get(control.processId) ?? null }).etd.date,
      }))
  }, [state.controls, state.processes])

  const pods = useMemo(() => [...new Set(rows.map(rowPod).filter((label) => label !== '–'))].sort((a, b) => a.localeCompare(b, 'pt-BR')), [rows])
  const { rows: shown, excluded } = useMemo(() => filterAnalisesRows(rows, { period, kind, pod, todayKey }), [rows, period, kind, pod, todayKey])
  const totals = useMemo(() => aggregate(shown), [shown])
  const overFob = costOverFobView(totals)
  const months = useMemo(() => byMonth(shown), [shown])
  const podItems = useMemo(() => byPod(shown), [shown])
  const kindItems = useMemo(() => byKind(shown), [shown])
  const rank = useMemo(() => ranking(shown), [shown])

  const openControl = (controlId) => navigate(`/controle/${encodeURIComponent(controlId)}`)

  let body
  if (state.status === 'loading') {
    body = (
      <div role="status" aria-label="Carregando análises">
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
  } else {
    body = (
      <>
        <div className="ctl-toolbar ctl-an-toolbar">
          <div className="ctl-an-field">
            <label className="ctl-an-lbl" htmlFor="an-period">
              Período
            </label>
            <select id="an-period" className="ctl-sel" value={period} onChange={(event) => setPeriod(event.target.value)}>
              <option value="ano">{`Embarques de ${analisesYear(todayKey)}`}</option>
              <option value="12m">Últimos 12 meses</option>
              <option value="tudo">Tudo</option>
            </select>
          </div>
          <div className="ctl-an-field">
            <label className="ctl-an-lbl" htmlFor="an-kind">
              Tipo
            </label>
            <select id="an-kind" className="ctl-sel" value={kind} onChange={(event) => setKind(event.target.value)}>
              <option value="all">Todos os tipos</option>
              {KINDS.map((item) => (
                <option key={item} value={item}>
                  {kindLabel(item)}
                </option>
              ))}
            </select>
          </div>
          <div className="ctl-an-field">
            <label className="ctl-an-lbl" htmlFor="an-pod">
              Porto
            </label>
            <select id="an-pod" className="ctl-sel" value={pod} onChange={(event) => setPod(event.target.value)}>
              <option value="all">Todos os portos</option>
              {pods.map((label) => (
                <option key={label} value={label}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="ctl-kpis">
          <div className="ctl-kpi">
            <div className="ctl-kpi__l">Controles</div>
            <div className="ctl-kpi__v">{totals.n}</div>
            <div className="ctl-kpi__s">{`${formatNumber(totals.kg, 0)} kg líquidos`}</div>
          </div>
          <div className="ctl-kpi">
            <div className="ctl-kpi__l">Net/kg médio</div>
            <div className="ctl-kpi__v">{totals.net === null ? '–' : `R$ ${formatNumber(totals.net, 2)}`}</div>
            <div className="ctl-kpi__s">ponderado pelo peso</div>
          </div>
          <div className="ctl-kpi">
            <div className="ctl-kpi__l">Custo operacional</div>
            <div className="ctl-kpi__v">{formatCostCompact(totals.cost)}</div>
            <div className="ctl-kpi__s">soma do previsto</div>
          </div>
          <div className="ctl-kpi">
            <div className="ctl-kpi__l">Custo sobre a mercadoria</div>
            <div className="ctl-kpi__v" title={overFob.title || undefined}>
              {overFob.text}
            </div>
            <div className="ctl-kpi__s">custo operacional ÷ mercadoria</div>
          </div>
        </div>

        {excluded.semCusto > 0 ? (
          <div className="ctl-alert" role="status">
            <Icon name="alert" size={16} />
            <span>{`${plural(excluded.semCusto, 'controle', 'controles')} sem custo calculável não ${excluded.semCusto === 1 ? 'entra' : 'entram'} nas análises (falta tarifa ou PTAX).`}</span>
          </div>
        ) : null}

        {totals.n === 0 ? (
          <div className="ctl-card ctl-muted" style={{ textAlign: 'center' }}>
            Nenhum controle com esses filtros.
          </div>
        ) : (
          <>
            <div className="ctl-card ctl-an-card">
              <h3>
                Net/kg médio por mês de embarque <small>R$ por kg líquido, ponderado pelo peso</small>
              </h3>
              <MonthChart months={months} />
            </div>
            <div className="ctl-an-grid2">
              <div className="ctl-card ctl-an-card">
                <h3>
                  Por porto <small>Net/kg médio</small>
                </h3>
                <HorizontalBars items={podItems} label={(key) => key} ariaLabel="Net/kg médio por porto" />
              </div>
              <div className="ctl-card ctl-an-card">
                <h3>
                  Por tipo de carga <small>Net/kg médio</small>
                </h3>
                <HorizontalBars items={kindItems} label={kindLabel} ariaLabel="Net/kg médio por tipo de carga" />
              </div>
            </div>
            <div className="ctl-an-grid2">
              <RankTable title="Mais caros" rows={rank.top} onOpen={openControl} />
              <RankTable title="Mais baratos" rows={rank.bottom} onOpen={openControl} />
            </div>
          </>
        )}
        <p className="ctl-an-note">
          Valores previstos dos controles (custo operacional ÷ kg líquidos). Clique em um controle do ranking para abri-lo. Hoje não há corte por agente de carga nem por categoria de custo: isso exige o nome do agente e as linhas de custo em cada controle.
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
        <span>Análises</span>
      </div>
      <div className="ctl-pghead">
        <div>
          <div className="ctl-pghead__ey">Controle</div>
          <h2>Análises de custo</h2>
          <p>Como o Net/kg e o custo operacional variam por mês, porto e tipo de carga. Lê os controles já no Portal, sem digitar nada.</p>
        </div>
      </div>
      {body}
    </div>
  )
}
