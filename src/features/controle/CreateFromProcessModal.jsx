import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Modal from '../../components/Modal'
import Skeleton from '../../components/Skeleton'
import { listProcesses } from '../../services/processesRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { buildProcessLinkState } from '../../utils/processNavigation'
import { normalizeComparableText } from '../processes/processStatus'
import { isValidDateKey } from './controlTariffs'
import { formatDayMonth, kindLabel, kindTone } from './controlView'
import './controle.css'
import './controle-draft.css'

function processTitle(process) {
  return String(process?.name ?? '').trim() || String(process?.processNumber ?? '').trim() || process?.id
}

function searchableText(process) {
  const pos = Array.isArray(process?.purchaseOrders) ? process.purchaseOrders.map((order) => (typeof order === 'object' ? order?.po : order)) : []
  return normalizeComparableText([processTitle(process), process?.processNumber, ...pos].filter(Boolean).join(' '))
}

// Modal "Criar controle a partir de um processo" (C3, lista /controle): mostra os processos ativos que ainda não
// têm controle. Escolher um leva à aba "Controle" do processo, onde a criação acontece (um único caminho).
// `listProcesses()` só roda ao abrir (o componente só é montado aberto).
export default function CreateFromProcessModal({ onClose, existingIds }) {
  const navigate = useNavigate()
  const [state, setState] = useState({ status: 'loading', processes: [], error: '' })
  const [reloadToken, setReloadToken] = useState(0)
  const [query, setQuery] = useState('')

  useEffect(() => {
    let isMounted = true

    async function load() {
      try {
        const processes = await listProcesses()
        if (isMounted) setState({ status: 'ready', processes, error: '' })
      } catch (error) {
        if (isMounted) {
          setState({ status: 'error', processes: [], error: buildActionErrorMessage('Não foi possível carregar os processos', error) })
        }
      }
    }

    load()
    return () => {
      isMounted = false
    }
  }, [reloadToken])

  const available = useMemo(
    () => state.processes.filter((process) => !process.archived && !existingIds.has(process.id)),
    [state.processes, existingIds]
  )
  const visible = useMemo(() => {
    const term = normalizeComparableText(query.trim())
    return term === '' ? available : available.filter((process) => searchableText(process).includes(term))
  }, [available, query])

  function choose(process) {
    onClose()
    navigate('/processos', { state: buildProcessLinkState(process.id, 'controle', '/controle') })
  }

  let body
  if (state.status === 'loading') {
    body = (
      <div role="status" aria-label="Carregando processos">
        <Skeleton variant="card" style={{ height: 160 }} />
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
              setState({ status: 'loading', processes: [], error: '' })
              setReloadToken((token) => token + 1)
            }}
          >
            Tentar de novo
          </button>
        </div>
      </div>
    )
  } else if (available.length === 0) {
    body = <p className="ctl-muted">Todos os processos ativos já têm controle.</p>
  } else {
    body = (
      <>
        <label className="ctl-search" style={{ maxWidth: 'none' }}>
          <input type="search" placeholder="Buscar processo" aria-label="Buscar processo" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        {visible.length === 0 ? (
          <p className="ctl-muted">Nenhum processo com essa busca.</p>
        ) : (
          <ul className="ctl-steps" style={{ maxHeight: 360, overflowY: 'auto', marginTop: 10 }}>
            {visible.map((process) => (
              <li key={process.id}>
                <button
                  type="button"
                  className="ctl-pick"
                  style={{ textAlign: 'left', display: 'grid', gap: 4, width: '100%' }}
                  onClick={() => choose(process)}
                  aria-label={`Criar controle de ${processTitle(process)}`}
                >
                  <b className="ctl-mono">{processTitle(process)}</b>
                  <small className="ctl-muted">
                    {`ETD ${isValidDateKey(String(process.etd ?? '').slice(0, 10)) ? formatDayMonth(String(process.etd).slice(0, 10)) : '–'} · ${(process.items?.length ?? 0)} ${(process.items?.length ?? 0) === 1 ? 'item' : 'itens'}`}
                  </small>
                </button>
                <span className={`ctl-badge ctl-badge--${kindTone(process.category)}`}>{kindLabel(process.category)}</span>
              </li>
            ))}
          </ul>
        )}
      </>
    )
  }

  return (
    <Modal open onClose={onClose} title="Criar controle a partir de um processo" wide>
      <div className="ctl-tab-grid">{body}</div>
    </Modal>
  )
}
