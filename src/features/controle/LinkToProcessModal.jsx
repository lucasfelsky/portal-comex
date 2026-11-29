import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Modal from '../../components/Modal'
import Skeleton from '../../components/Skeleton'
import useAuth from '../../hooks/useAuth'
import { createImportedControls, listControls } from '../../services/controlsRepository'
import { listProcesses } from '../../services/processesRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { normalizeComparableText } from '../processes/processStatus'
import { buildLinkedFromHistoric, findLinkedFor, sameFamily } from './controlLink'
import { isValidDateKey } from './controlTariffs'
import { formatDayMonth, kindLabel, kindTone } from './controlView'
import { plural } from './plural'
import './controle.css'
import './controle-draft.css'

const REASON_MESSAGES = {
  'tipo-diferente': 'O tipo do processo (FCL/LCL) não combina com o desta aba.',
  'referencia-longa': 'O nome do processo é longo demais para o controle.',
  'sem-processo': 'Escolha um processo.',
  'nao-historico': 'Este controle já está vinculado a um processo.',
}

function processTitle(process) {
  return String(process?.name ?? '').trim() || String(process?.processNumber ?? '').trim() || process?.id
}

function searchableText(process) {
  const pos = Array.isArray(process?.purchaseOrders) ? process.purchaseOrders.map((order) => (typeof order === 'object' ? order?.po : order)) : []
  return normalizeComparableText([processTitle(process), process?.processNumber, ...pos].filter(Boolean).join(' '))
}

const compact = (value) => normalizeComparableText(String(value ?? '')).replace(/[^a-z0-9]/g, '')

// Modal "Vincular a um processo" (controle histórico em andamento): lista os processos de Chegadas sem controle e da mesma
// família (FCL/Consolidado ou LCL/Aéreo), com os de nome parecido primeiro. Escolher um mostra o que vai acontecer (itens
// casados) e pede a confirmação; confirmar cria o controle editável do processo e abre ele.
export default function LinkToProcessModal({ historic, onClose }) {
  const navigate = useNavigate()
  const { profile } = useAuth()
  const [state, setState] = useState({ status: 'loading', processes: [], controlIds: new Set(), linked: null, error: '' })
  const [reloadToken, setReloadToken] = useState(0)
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let isMounted = true
    async function load() {
      try {
        const [processes, controls] = await Promise.all([listProcesses(), listControls()])
        if (isMounted) setState({ status: 'ready', processes, controlIds: new Set(controls.map((control) => control.id)), linked: findLinkedFor(historic, controls), error: '' })
      } catch (caught) {
        if (isMounted) {
          setState({ status: 'error', processes: [], controlIds: new Set(), linked: null, error: buildActionErrorMessage('Não foi possível carregar os processos', caught) })
        }
      }
    }
    load()
    return () => {
      isMounted = false
    }
  }, [reloadToken, historic])

  const available = useMemo(() => {
    const ref = compact(historic?.processRef)
    const rank = (process) => {
      const name = compact(processTitle(process))
      return ref !== '' && name !== '' && (name.includes(ref) || ref.includes(name)) ? 0 : 1
    }
    return state.processes
      .filter((process) => !process.archived && !state.controlIds.has(process.id) && sameFamily(historic?.kind, process.category))
      .sort((a, b) => rank(a) - rank(b))
  }, [state.processes, state.controlIds, historic])

  const visible = useMemo(() => {
    const term = normalizeComparableText(query.trim())
    return term === '' ? available : available.filter((process) => searchableText(process).includes(term))
  }, [available, query])

  const preview = useMemo(() => (picked ? buildLinkedFromHistoric(historic, picked) : null), [historic, picked])

  async function confirmLink() {
    if (!preview?.ok || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await createImportedControls([preview.control], profile)
      if (result.failedAt !== null) throw result.error ?? new Error('falha')
      if (result.skipped > 0 && result.created === 0) {
        setError('Esse processo já tem um controle. Atualize a lista e abra o controle dele.')
        setBusy(false)
        return
      }
      onClose()
      navigate(`/controle/${encodeURIComponent(picked.id)}`)
    } catch (caught) {
      setError(buildActionErrorMessage('Não foi possível vincular', caught))
      setBusy(false)
    }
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
              setState({ status: 'loading', processes: [], controlIds: new Set(), linked: null, error: '' })
              setReloadToken((token) => token + 1)
            }}
          >
            Tentar de novo
          </button>
        </div>
      </div>
    )
  } else if (state.linked) {
    body = (
      <div className="ctl-link-confirm">
        <p>
          {'Esta aba já foi vinculada ao processo '}
          <b className="ctl-mono">{state.linked.processRef}</b>
          {'. Abra o controle dele para editar.'}
        </p>
        <div className="ctl-error-actions">
          <button
            type="button"
            className="primary-button"
            onClick={() => {
              onClose()
              navigate(`/controle/${encodeURIComponent(state.linked.id)}`)
            }}
          >
            Abrir controle vinculado
          </button>
        </div>
      </div>
    )
  } else if (picked) {
    body = (
      <div className="ctl-link-confirm">
        <p>
          {'Vincular '}
          <b className="ctl-mono">{historic.processRef}</b>
          {' ao processo '}
          <b className="ctl-mono">{processTitle(picked)}</b>
          {'?'}
        </p>
        {preview?.ok ? (
          <>
            <ul className="ctl-link-confirm__list">
              <li>{`${plural(preview.stats.paired, 'item casado', 'itens casados')} com o processo de ${preview.stats.total} da aba.`}</li>
              <li>O controle passa a ser editável e acompanha as datas e os documentos do processo.</li>
              <li>Os valores da aba (preços, custos, câmbio) são mantidos. O histórico antigo some da lista.</li>
              <li>Não dá para desfazer pelo Portal.</li>
            </ul>
            {preview.stats.unpaired > 0 ? (
              <p className="ctl-muted" role="status">{`${plural(preview.stats.unpaired, 'item da aba não casa', 'itens da aba não casam')} com os do processo e ficam como "Planilha".`}</p>
            ) : null}
          </>
        ) : (
          <div className="error-banner" role="alert">
            {REASON_MESSAGES[preview?.reason] ?? `Não foi possível montar o controle: ${preview?.errors?.[0] ?? 'dados inválidos'}.`}
          </div>
        )}
        {error ? (
          <div className="error-banner" role="alert">
            {error}
          </div>
        ) : null}
        <div className="ctl-error-actions">
          <button type="button" className="secondary-button" disabled={busy} onClick={() => setPicked(null)}>
            Escolher outro
          </button>
          <button type="button" className="primary-button" disabled={busy || !preview?.ok} onClick={confirmLink}>
            {busy ? 'Vinculando…' : 'Vincular e abrir'}
          </button>
        </div>
      </div>
    )
  } else if (available.length === 0) {
    body = <p className="ctl-muted">Não há processo de Chegadas sem controle e do mesmo tipo desta aba. Crie ou confira o processo em Chegadas.</p>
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
                  onClick={() => {
                    setError('')
                    setPicked(process)
                  }}
                  aria-label={`Vincular a ${processTitle(process)}`}
                >
                  <b className="ctl-mono">{processTitle(process)}</b>
                  <small className="ctl-muted">
                    {`ETD ${isValidDateKey(String(process.etd ?? '').slice(0, 10)) ? formatDayMonth(String(process.etd).slice(0, 10)) : '–'} · ${plural(process.items?.length ?? 0, 'item', 'itens')}`}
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
    <Modal open onClose={busy ? () => {} : onClose} title="Vincular a um processo de Chegadas" wide>
      <div className="ctl-tab-grid">{body}</div>
    </Modal>
  )
}
