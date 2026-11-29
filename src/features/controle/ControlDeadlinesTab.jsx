import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import ControlHint from './ControlHint'
import Icon from '../../components/Icon'
import { loadErpProcessReference } from '../../services/erpReferenceRepository'
import { listProcesses } from '../../services/processesRepository'
import { listControlWashesByProcess } from '../../services/controlWashesRepository'
import { deadlinesForControl, describeDelay, isHistoricControl, resolveDeadlineBase } from './controlDeadlines'
import { washStatusLabel } from './controlWashes'
import { isValidDateKey, toDateKey } from './controlTariffs'
import { formatDate, formatNumber } from './controlView'
import { AUTO_EVENT_LABELS } from './prazosAutoEvents'
import { PRAZOS_PAGE_READY, PRAZOS_ROUTE, prazosLinkState } from './prazosRoute'
import './controle.css'
import './controle-prazos.css'
import './controle-washes.css'

const SOURCE_LABELS = { processo: 'do processo', erp: 'do DBCorp', controle: 'do controle' }
const sourceLabel = (source, historic) => (source === 'controle' && historic ? 'da planilha' : (SOURCE_LABELS[source] ?? ''))

// Selo de cada prazo (somente leitura): "Concluído em dd/mm/aaaa", "Vencido há N dias", "Vence logo", "Pendente", "Não se aplica" ou
// "Sem registro" (controle encerrado antigo, nunca conclusão presumida).
function stateBadge(item) {
  if (item.state === 'na') return ['Não se aplica', '']
  if (item.doneAt) return [`Concluído em ${formatDate(item.doneAt)}`, 'ok']
  if (item.state === 'norecord') return ['Sem registro', '']
  if (item.state === 'late') return [`Vencido há ${-item.daysLeft} ${item.daysLeft === -1 ? 'dia' : 'dias'}`, 'danger']
  if (item.state === 'soon') return ['Vence logo', 'warn']
  return ['Pendente', '']
}

// Aba "Prazos e lavagem" do controle (C5.4b, quadro 2 do mock-up v9): os 4 prazos SOMENTE LEITURA sobre a data-base (ETD do
// processo, com a origem sempre à vista) e a lavagem dos contêineres do processo. Os prazos são registrados em Chegadas › Prazos
// (C5.5); aqui só aparece o que já foi registrado. Só lê o processo e o DBCorp ao abrir a aba.
export default function ControlDeadlinesTab({ control, todayKey: todayKeyProp }) {
  const navigate = useNavigate()
  const [todayKey] = useState(() => todayKeyProp ?? toDateKey(new Date()))
  const historic = isHistoricControl(control)
  const [source, setSource] = useState({ status: historic ? 'ready' : 'loading', process: null, erpShipment: null, processFailed: false, erpFailed: false })
  const [washes, setWashes] = useState({ status: control.processId ? 'loading' : 'ready', list: [] })

  useEffect(() => {
    if (historic) return undefined
    let isMounted = true

    async function load() {
      let process = null
      let processFailed = false
      let erpFailed = false
      let erpShipment = null
      try {
        const list = await listProcesses()
        process = list.find((item) => item.id === control.processId) ?? null
      } catch {
        processFailed = true
      }
      // DBCorp só como reserva: só lê quando o processo não tem ETD ou ETA.
      if (processFailed || !isValidDateKey(String(process?.etd ?? '').slice(0, 10)) || !isValidDateKey(String(process?.eta ?? '').slice(0, 10))) {
        try {
          const reference = await loadErpProcessReference(control.processId)
          erpShipment = reference?.hint?.shipment ?? null
        } catch {
          erpFailed = true
        }
      }
      if (isMounted) setSource({ status: 'ready', process, erpShipment, processFailed, erpFailed })
    }

    load()
    return () => {
      isMounted = false
    }
  }, [control.processId, historic])

  useEffect(() => {
    if (!control.processId) return undefined
    let isMounted = true

    async function load() {
      try {
        const list = await listControlWashesByProcess(control.processId)
        if (isMounted) setWashes({ status: 'ready', list })
      } catch {
        if (isMounted) setWashes({ status: 'error', list: [] })
      }
    }

    load()
    return () => {
      isMounted = false
    }
  }, [control.processId])

  const base = resolveDeadlineBase(control, { process: source.process, erpShipment: source.erpShipment })
  // Nada é presumido concluído: só vale o que foi registrado (`doneAt`); o vencimento é sempre a regra sobre o ETD do processo.
  const items = deadlinesForControl(control, base, todayKey)
  const etdSource = base.etd.source ? sourceLabel(base.etd.source, historic) : ''
  const failedNotice = source.processFailed
    ? `Não foi possível ler o processo agora: usando ${etdSource || 'o controle'}.`
    : source.erpFailed
      ? 'Não foi possível ler o DBCorp agora: usando as datas que já temos.'
      : ''

  const baseLine = (field, label) => {
    const value = base[field]
    return (
      <span className="ctl-wash-base">
        <b>{label}</b> {value.date ? formatDate(value.date) : '—'}
        {value.source ? <span className="ctl-badge">{sourceLabel(value.source, historic)}</span> : null}
      </span>
    )
  }

  return (
    <div className="ctl-tab-grid ctl-tab-grid--pair">
      {failedNotice ? (
        <div className="ctl-alert ctl-tab-grid__full" role="status">
          <span>{failedNotice}</span>
        </div>
      ) : null}

      <div className="ctl-card">
        <h3>
          <span className="ctl-hint-title">
            Prazos
            {base.etd.date ? (
              <ControlHint
                className="ctl-hint__btn--info"
                ariaLabel="Como os prazos são calculados"
                tip={`Calculados pelo ETD ${formatDate(base.etd.date)} · ${etdSource}`}
              >
                <Icon name="help" size={16} />
              </ControlHint>
            ) : null}
          </span>
        </h3>
        <div className="ctl-wash-bases" aria-label="Datas-base">
          {baseLine('etd', 'ETD')}
          {baseLine('eta', 'ETA')}
        </div>
        {items.length === 0 ? (
          <p className="ctl-muted" role="status">
            {source.status === 'loading'
              ? 'Lendo as datas do processo…'
              : historic
                ? 'Este controle histórico não tem ETD, então não há prazos.'
                : 'Sem ETD no processo: informe em Chegadas.'}
          </p>
        ) : (
          <ul className="ctl-steps">
            {items.map((item) => {
              const [stateText, stateTone] = stateBadge(item)
              const delay = item.doneAt ? describeDelay(item.doneAt, item.dueDate) : ''
              return (
                <li key={item.key}>
                  <div>
                    <span className="ctl-wash-check">
                      <Icon name={item.doneAt ? 'check' : 'clock'} size={16} />
                      <b>{item.label.split(' até ')[0]}</b>
                    </span>
                    <small className="ctl-wash-due">
                      {`Prazo ${formatDate(item.dueDate)}`}
                      {delay ? ` · ${delay}` : ''}
                    </small>
                    {item.doneAt ? (
                      item.auto ? (
                        <span className="ctl-pz-auto">
                          <Icon name="sync" size={12} />
                          {`Automático${item.dateFixed ? ' · data corrigida' : ''}: ${AUTO_EVENT_LABELS[item.auto.event] ?? ''}`}
                        </span>
                      ) : (
                        <span className="ctl-pz-man">Registrado manualmente</span>
                      )
                    ) : null}
                  </div>
                  <span className={`ctl-badge${stateTone ? ` ctl-badge--${stateTone}` : ''}`}>{stateText}</span>
                </li>
              )
            })}
          </ul>
        )}
        <p className="ctl-footnote">
          {'Aqui aparece só a data em que cada documento aconteceu. Para registrar, corrigir ou marcar "não se aplica", use Chegadas › Prazos.'}
        </p>
        {PRAZOS_PAGE_READY && !historic ? (
          <button type="button" className="secondary-button" onClick={() => navigate(PRAZOS_ROUTE, { state: prazosLinkState(control.id) })}>
            Abrir Prazos
          </button>
        ) : null}
      </div>

      <div className="ctl-card">
        <h3>
          Lavagem de contêineres <small className="ctl-muted">deste processo</small>
        </h3>
        {washes.status === 'error' ? (
          <p className="ctl-muted" role="status">
            Não foi possível ler as lavações agora.
          </p>
        ) : washes.status === 'ready' && washes.list.length === 0 ? (
          <p className="ctl-muted">Os contêineres entram aqui quando a devolução do vazio é registrada no processo.</p>
        ) : washes.status === 'ready' ? (
          <div className="ctl-tw">
            <table>
              <thead>
                <tr>
                  <th>Unidade</th>
                  <th>Processo</th>
                  <th className="r">Valor</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {washes.list.map((wash) => (
                  <tr key={wash.id}>
                    <td className="ctl-mono">{wash.unit}</td>
                    <td>{wash.processRef || '–'}</td>
                    <td className="r ctl-num">{typeof wash.amountBrl === 'number' ? formatNumber(wash.amountBrl, 2) : '–'}</td>
                    <td>{washStatusLabel(wash.status)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <button type="button" className="secondary-button" style={{ marginTop: 10 }} onClick={() => navigate('/lavacoes')}>
          Ver todas as lavações
        </button>
      </div>
    </div>
  )
}
