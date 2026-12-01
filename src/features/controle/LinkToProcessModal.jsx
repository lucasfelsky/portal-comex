import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Modal from '../../components/Modal'
import Skeleton from '../../components/Skeleton'
import useAuth from '../../hooks/useAuth'
import {
  CONTROL_ALREADY_EXISTS_CODE,
  CONTROL_REVISION_CONFLICT_CODE,
  createImportedControls,
  linkPrevisionToProcess,
  listControls,
} from '../../services/controlsRepository'
import { listControlTariffs } from '../../services/controlTariffsRepository'
import { listProcesses } from '../../services/processesRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { normalizeComparableText } from '../processes/processStatus'
import { buildLinkedFromHistoric, buildLinkedFromPrevision, findLinkedFor, sameFamily } from './controlLink'
import { isPrevisionControl } from './controlModel'
import { isValidDateKey, toDateKey } from './controlTariffs'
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

// Mesmos motivos, ditos para a Previsão (que só vincula a processo Consolidado, o CON de Chegadas).
const PREVISION_REASON_MESSAGES = {
  ...REASON_MESSAGES,
  'tipo-diferente': 'A previsão só vincula a um processo Consolidado (CON) de Chegadas.',
  'nao-previsao': 'Este controle não é uma previsão.',
}

function processTitle(process) {
  return String(process?.name ?? '').trim() || String(process?.processNumber ?? '').trim() || process?.id
}

function searchableText(process) {
  const pos = Array.isArray(process?.purchaseOrders) ? process.purchaseOrders.map((order) => (typeof order === 'object' ? order?.po : order)) : []
  return normalizeComparableText([processTitle(process), process?.processNumber, ...pos].filter(Boolean).join(' '))
}

const compact = (value) => normalizeComparableText(String(value ?? '')).replace(/[^a-z0-9]/g, '')

// Modal "Vincular a um processo" (controle histórico ou Previsão): lista os processos de Chegadas sem controle, com os de nome
// parecido primeiro. Histórico: da mesma família (FCL/Consolidado ou LCL/Aéreo). Previsão: só os Consolidados (CON). Escolher um
// mostra o que vai acontecer (itens casados) e pede a confirmação; confirmar cria o controle editável do processo e abre ele
// (o histórico por `createImportedControls`; a Previsão por `linkPrevisionToProcess`, uma transação que também regrava a Previsão).
export default function LinkToProcessModal({ control, onClose }) {
  const navigate = useNavigate()
  const { profile } = useAuth()
  const prevision = isPrevisionControl(control)
  const [state, setState] = useState({ status: 'loading', processes: [], controlIds: new Set(), linked: null, tariffDocs: [], error: '' })
  const [reloadToken, setReloadToken] = useState(0)
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [todayKey] = useState(() => toDateKey(new Date()))

  useEffect(() => {
    let isMounted = true
    async function load() {
      try {
        // As vigências só são lidas para a Previsão (o vínculo troca as tarifas não fixadas pela vigência da data do processo).
        const [processes, controls, tariffDocs] = await Promise.all([listProcesses(), listControls(), prevision ? listControlTariffs() : Promise.resolve([])])
        if (isMounted) {
          setState({ status: 'ready', processes, controlIds: new Set(controls.map((item) => item.id)), linked: findLinkedFor(control, controls), tariffDocs, error: '' })
        }
      } catch (caught) {
        if (isMounted) {
          setState({ status: 'error', processes: [], controlIds: new Set(), linked: null, tariffDocs: [], error: buildActionErrorMessage('Não foi possível carregar os processos', caught) })
        }
      }
    }
    load()
    return () => {
      isMounted = false
    }
  }, [reloadToken, control, prevision])

  const available = useMemo(() => {
    const ref = compact(control?.processRef)
    const rank = (process) => {
      const name = compact(processTitle(process))
      return ref !== '' && name !== '' && (name.includes(ref) || ref.includes(name)) ? 0 : 1
    }
    return state.processes
      .filter(
        (process) =>
          !process.archived && !state.controlIds.has(process.id) && (prevision ? process.category === 'CONSOLIDADO' : sameFamily(control?.kind, process.category))
      )
      .sort((a, b) => rank(a) - rank(b))
  }, [state.processes, state.controlIds, control, prevision])

  const visible = useMemo(() => {
    const term = normalizeComparableText(query.trim())
    return term === '' ? available : available.filter((process) => searchableText(process).includes(term))
  }, [available, query])

  const preview = useMemo(() => {
    if (!picked) return null
    return prevision ? buildLinkedFromPrevision(control, picked, { tariffDocs: state.tariffDocs, todayKey }) : buildLinkedFromHistoric(control, picked)
  }, [control, picked, prevision, state.tariffDocs, todayKey])

  async function confirmLink() {
    if (!preview?.ok || busy) return
    setBusy(true)
    setError('')
    try {
      if (prevision) {
        // A transação relê a Previsão e remonta o controle com o dado mais novo (a tela pode estar defasada).
        await linkPrevisionToProcess(
          {
            previsionId: control.id,
            expectedRevision: control.revision,
            process: picked,
            buildLinked: (fresh) => buildLinkedFromPrevision(fresh, picked, { tariffDocs: state.tariffDocs, todayKey }),
          },
          profile
        )
      } else {
        const result = await createImportedControls([preview.control], profile)
        if (result.failedAt !== null) throw result.error ?? new Error('falha')
        if (result.skipped > 0 && result.created === 0) {
          setError('Esse processo já tem um controle. Atualize a lista e abra o controle dele.')
          setBusy(false)
          return
        }
      }
      onClose()
      navigate(`/controle/${encodeURIComponent(picked.id)}`)
    } catch (caught) {
      if (caught?.code === CONTROL_ALREADY_EXISTS_CODE) setError('Esse processo já tem um controle. Atualize a lista e abra o controle dele.')
      else if (caught?.code === CONTROL_REVISION_CONFLICT_CODE) setError('A previsão mudou em outra sessão. Feche esta janela, recarregue a tela e vincule de novo.')
      // Perdedor de corrida real: o commit exige `revision == resource.revision + 1` e as rules respondem `permission-denied`.
      else if (prevision && caught?.code === 'permission-denied') setError('Outra sessão pode ter alterado a previsão ou o processo. Recarregue a página e tente de novo.')
      else setError(buildActionErrorMessage('Não foi possível vincular', caught))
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
              setState({ status: 'loading', processes: [], controlIds: new Set(), linked: null, tariffDocs: [], error: '' })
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
          {prevision ? 'Esta previsão já foi vinculada ao processo ' : 'Esta aba já foi vinculada ao processo '}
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
          <b className="ctl-mono">{control.processRef}</b>
          {' ao processo '}
          <b className="ctl-mono">{processTitle(picked)}</b>
          {'?'}
        </p>
        {preview?.ok && prevision ? (
          <>
            <ul className="ctl-link-confirm__list">
              <li>{`${plural(preview.stats.paired, 'item casado', 'itens casados')} com o processo de ${preview.stats.total} da previsão.`}</li>
              <li>O ETD do processo substitui o previsto; as datas e os documentos passam a vir do processo.</li>
              <li>Os valores digitados (preços, custos, frete, câmbio) ficam. As tarifas não fixadas passam para a vigência da data do processo.</li>
              <li>O controle passa a ser editável como o de qualquer processo, e a previsão some da lista.</li>
              <li>Não dá para desfazer pelo Portal.</li>
            </ul>
            {preview.stats.unpaired > 0 ? (
              <p className="ctl-muted" role="status">{`${plural(preview.stats.unpaired, 'item da previsão não casa', 'itens da previsão não casam')} com os do processo e continuam como "DBCorp".`}</p>
            ) : null}
            {preview.stats.processWithoutPair > 0 ? (
              <p className="ctl-muted" role="status">
                {`${plural(preview.stats.processWithoutPair, 'item do processo não entrou', 'itens do processo não entraram')}: o "Atualizar" pode acrescentá-${preview.stats.processWithoutPair === 1 ? 'lo' : 'los'} depois. Se já estiverem na previsão, remova o excedente para o kg não dobrar.`}
              </p>
            ) : null}
          </>
        ) : preview?.ok ? (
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
            {(prevision ? PREVISION_REASON_MESSAGES : REASON_MESSAGES)[preview?.reason] ?? `Não foi possível montar o controle: ${preview?.errors?.[0] ?? 'dados inválidos'}.`}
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
    body = prevision ? (
      <p className="ctl-muted">Não há processo Consolidado (CON) de Chegadas sem controle. Cadastre o CON em Chegadas e volte aqui.</p>
    ) : (
      <p className="ctl-muted">Não há processo de Chegadas sem controle e do mesmo tipo desta aba. Crie ou confira o processo em Chegadas.</p>
    )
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
