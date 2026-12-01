import { useEffect, useMemo, useState } from 'react'
import Icon from '../../components/Icon'
import Skeleton from '../../components/Skeleton'
import { listControlHistory } from '../../services/controlsRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { HISTORY_FILTERS, HISTORY_KIND_LABELS } from './controlHistory'
import { plural } from './plural'
import './controle.css'
import './controle-historico.css'

const PAGE_SIZE = 20
const INLINE_CHANGES = 3
const EMPTY_TEXT = 'O histórico começa a ser registrado a partir da ativação desta aba. Controles importados da planilha não têm alterações anteriores.'
const HISTORIC_TEXT = 'Controle histórico (somente leitura): sem alterações registradas.'

// "25/11/2026 14:32" (data local montada à mão; nunca toISOString).
function formatWhen(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '–'
  const pad = (number) => String(number).padStart(2, '0')
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

// Em linha única o rótulo só aparece se o resumo ainda não o diz (como no mock-up: "Preço do item X alterado" + "US$ 3,05 → US$ 3,12").
function Diff({ change, showLabel = true }) {
  const isMore = change.before === '' && change.after === ''
  if (isMore) return <div className="ctl-hd-diff ctl-hd-more">{change.label}</div>
  return (
    <div className="ctl-hd-diff">
      {showLabel ? <span className="ctl-hd-label">{change.label}</span> : null}
      <span className="ctl-hd-old">{change.before}</span>
      <span className="ctl-hd-arrow" aria-label="para">
        <Icon name="arrow" size={14} />
      </span>
      <span className="ctl-hd-new">{change.after}</span>
    </div>
  )
}

// Aba "Histórico" do controle (C9, quadro 2 do mock-up v11): quem, quando, tipo, resumo e "antes → depois" de cada gravação. Só leitura e
// só admin (a página do controle é só admin; as rules também). Os registros só são acrescentados: ninguém edita nem apaga.
export default function ControlHistoryTab({ control }) {
  // Só o histórico importado da planilha não tem registros; a Previsão (sem processo) lê os dela.
  const historic = control?.status === 'historico'
  const [state, setState] = useState({ status: historic ? 'ready' : 'loading', entries: [], error: '' })
  const [reloadToken, setReloadToken] = useState(0)
  const [filter, setFilter] = useState('todos')
  const [limit, setLimit] = useState(PAGE_SIZE)
  const controlId = control?.id
  const revision = control?.revision

  useEffect(() => {
    if (historic) return undefined
    let isMounted = true

    async function load() {
      try {
        const entries = await listControlHistory(controlId)
        if (isMounted) setState({ status: 'ready', entries, error: '' })
      } catch (error) {
        if (isMounted) setState({ status: 'error', entries: [], error: buildActionErrorMessage('Não foi possível ler o histórico', error) })
      }
    }

    load()
    return () => {
      isMounted = false
    }
  }, [controlId, revision, reloadToken, historic])

  const counts = useMemo(() => {
    const result = { todos: state.entries.length }
    for (const [key] of HISTORY_FILTERS) if (key !== 'todos') result[key] = state.entries.filter((entry) => entry.kind === key).length
    return result
  }, [state.entries])
  const filtered = useMemo(() => (filter === 'todos' ? state.entries : state.entries.filter((entry) => entry.kind === filter)), [state.entries, filter])
  const shown = filtered.slice(0, limit)

  if (historic) {
    return (
      <div className="ctl-card ctl-muted" role="status">
        {HISTORIC_TEXT}
      </div>
    )
  }
  if (state.status === 'loading') {
    return (
      <div role="status" aria-label="Carregando histórico">
        <Skeleton variant="card" style={{ height: 70 }} />
        <Skeleton variant="card" style={{ height: 240 }} />
      </div>
    )
  }
  if (state.status === 'error') {
    return (
      <div className="error-banner" role="alert">
        {state.error}
        <div className="ctl-error-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              setState({ status: 'loading', entries: [], error: '' })
              setReloadToken((token) => token + 1)
            }}
          >
            Tentar de novo
          </button>
        </div>
      </div>
    )
  }
  if (state.entries.length === 0) {
    return (
      <div className="ctl-card ctl-muted" role="status">
        {EMPTY_TEXT}
      </div>
    )
  }

  return (
    <div className="ctl-hd">
      <div className="ctl-toolbar">
        {HISTORY_FILTERS.map(([key, label]) => (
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
            <span className="ctl-fchip__n">{counts[key]}</span>
          </button>
        ))}
      </div>

      <div className="ctl-tw">
        <table aria-label="Histórico de alterações do controle">
          <thead>
            <tr>
              <th>Quando</th>
              <th>Quem</th>
              <th>O que mudou</th>
              <th>Tipo</th>
              <th className="r">Revisão</th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 ? (
              <tr>
                <td colSpan={5} className="ctl-muted ctl-hd-empty">
                  Nenhuma alteração desse tipo.
                </td>
              </tr>
            ) : (
              shown.map((entry) => (
                <tr key={entry.id}>
                  <td className="ctl-num">{formatWhen(entry.at)}</td>
                  <td>
                    {entry.auto ? (
                      <span className="ctl-hd-who">
                        <span className="ctl-badge ctl-badge--info">
                          <Icon name="sync" size={12} />
                          Automático
                        </span>
                        {entry.actorName ? <small className="ctl-muted">{`por ${entry.actorName}`}</small> : null}
                      </span>
                    ) : (
                      entry.actorName || '–'
                    )}
                  </td>
                  <td className="ctl-hd-what">
                    <div>{entry.summary}</div>
                    {entry.changes.length <= INLINE_CHANGES ? (
                      entry.changes.map((change, index) => <Diff key={`${change.field}-${index}`} change={change} showLabel={entry.changes.length > 1 || !entry.summary.includes(change.label)} />)
                    ) : (
                      <details className="ctl-hd-details">
                        <summary>{`Ver ${plural(entry.changes.length, 'linha', 'linhas')} de detalhe`}</summary>
                        {entry.changes.map((change, index) => (
                          <Diff key={`${change.field}-${index}`} change={change} />
                        ))}
                      </details>
                    )}
                  </td>
                  <td>
                    <span className="ctl-badge">{HISTORY_KIND_LABELS[entry.kind] ?? entry.kind}</span>
                  </td>
                  <td className="r ctl-num">{`r${entry.revision}`}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        {filtered.length > limit ? (
          <div className="ctl-more">
            <button type="button" className="secondary-button" onClick={() => setLimit((current) => current + PAGE_SIZE)}>
              {`Mostrar mais ${Math.min(PAGE_SIZE, filtered.length - limit)} de ${filtered.length - limit}`}
            </button>
          </div>
        ) : null}
      </div>
      <p className="ctl-footnote">Os registros só são acrescentados: ninguém edita nem apaga uma linha do histórico. Só administradores veem esta aba.</p>
    </div>
  )
}
