import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Icon from '../../components/Icon'
import Modal from '../../components/Modal'
import Skeleton from '../../components/Skeleton'
import { listProcesses } from '../../services/processesRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { buildProcessLinkState } from '../../utils/processNavigation'
import { normalizeComparableText } from '../processes/processStatus'
import { listConsolidationOrders } from './consolidationOrders'
import { getCachedConsolidationSheet } from './consolidationSheet'
import { isValidDateKey } from './controlTariffs'
import { formatDayMonth, kindLabel, kindTone } from './controlView'
import { plural, pluralWord } from './plural'
import { CON_PREFIXES } from './previsionControl'
import './controle.css'
import './controle-draft.css'
import './controle-previsao.css'

// Os passos da Consolidada puxam o leitor de planilha e o repositório de tarifas: só carregam quando o admin chega neles.
const ConsolidationOrdersStep = lazy(() => import('./ConsolidationOrdersStep'))
const ConsolidationConfirmStep = lazy(() => import('./ConsolidationConfirmStep'))

const CONSOLIDATED = 'CONSOLIDADA'
const MODALITIES = [
  { id: 'FCL', label: 'FCL', icon: 'box', description: 'Contêiner fechado de um fornecedor.' },
  { id: 'LCL', label: 'LCL', icon: 'cargoLcl', description: 'Carga fracionada, um processo por fornecedor.' },
  { id: 'AEREO', label: 'Aéreo', icon: 'plane', description: 'Carga aérea (usa o modelo de custos de LCL).' },
  {
    id: CONSOLIDATED,
    label: 'Consolidada',
    icon: 'layers',
    description: 'Vários pedidos LCL num só embarque, antes de o processo existir.',
    isNew: true,
  },
]
const SUBTITLES = {
  mod: 'Qual a modalidade do embarque?',
  proc: 'Escolha o processo de Chegadas. O controle nasce na aba Controle do processo, como hoje.',
  ped: 'Escolha os pedidos que vão no consolidado. Cada pedido vira itens do controle.',
  conf: 'Dê o nome do consolidado e confira os pedidos.',
}

// Estado do passo "nome": vive aqui para sobreviver ao "← Pedidos" enquanto o modal estiver aberto.
const INITIAL_NAME_DRAFT = { prefix: CON_PREFIXES[0], typedNumber: null, etd: '' }

function sameSelection(a, b) {
  return a.size === b.size && [...a].every((key) => b.has(key))
}

function processTitle(process) {
  return String(process?.name ?? '').trim() || String(process?.processNumber ?? '').trim() || process?.id
}

function searchableText(process) {
  const pos = Array.isArray(process?.purchaseOrders) ? process.purchaseOrders.map((order) => (typeof order === 'object' ? order?.po : order)) : []
  return normalizeComparableText([processTitle(process), process?.processNumber, ...pos].filter(Boolean).join(' '))
}

function StepFallback() {
  return (
    <div role="status" aria-label="Carregando">
      <Skeleton variant="card" style={{ height: 160 }} />
    </div>
  )
}

// Modal "Novo controle" (lista /controle): primeiro a modalidade (FCL, LCL, Aéreo ou Consolidada), depois a origem.
// FCL/LCL/Aéreo listam os processos de Chegadas da modalidade que ainda não têm controle; escolher um leva à aba "Controle"
// do processo, onde a criação acontece (como sempre foi). A Consolidada nasce dos pedidos do DBCorp (planilha anexada aqui,
// lida no navegador) como uma Previsão sem processo. `controls` = controles já carregados pela lista; `listProcesses()` só
// roda ao abrir (o componente só é montado aberto).
export default function NewControlModal({ onClose, controls = [], todayKey, profile = null }) {
  const navigate = useNavigate()
  const [step, setStep] = useState('mod')
  const [modality, setModality] = useState('')
  const [processState, setProcessState] = useState({ status: 'loading', processes: [], error: '' })
  const [reloadToken, setReloadToken] = useState(0)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(() => new Set())
  const [chosenOrders, setChosenOrders] = useState([])
  const [nameDraft, setNameDraft] = useState(INITIAL_NAME_DRAFT)
  const rootRef = useRef(null)
  const firstStepRender = useRef(true)

  useEffect(() => {
    let isMounted = true

    async function load() {
      try {
        const processes = await listProcesses()
        if (isMounted) setProcessState({ status: 'ready', processes, error: '' })
      } catch (error) {
        if (isMounted) {
          setProcessState({ status: 'error', processes: [], error: buildActionErrorMessage('Não foi possível carregar os processos', error) })
        }
      }
    }

    load()
    return () => {
      isMounted = false
    }
  }, [reloadToken])

  // Trocar de passo remove do DOM o botão que estava com o foco: leva o foco para o 1º controle do passo novo.
  useEffect(() => {
    if (firstStepRender.current) {
      firstStepRender.current = false
      return
    }
    // O passo "nome" é lazy: ele mesmo leva o foco ao Prefixo ao montar (aqui só existiria o fallback, ou o botão "← Pedidos").
    if (step === 'conf') return
    const target = rootRef.current?.querySelector('button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled])')
    target?.focus()
  }, [step])

  const existingIds = useMemo(() => new Set(controls.map((item) => item.id)), [controls])
  const available = useMemo(
    () => processState.processes.filter((process) => !process.archived && !existingIds.has(process.id)),
    [processState.processes, existingIds]
  )
  const countByCategory = useMemo(() => {
    const counts = {}
    for (const process of available) counts[process.category] = (counts[process.category] ?? 0) + 1
    return counts
  }, [available])
  const ofModality = useMemo(() => available.filter((process) => process.category === modality), [available, modality])
  const visible = useMemo(() => {
    const term = normalizeComparableText(query.trim())
    return term === '' ? ofModality : ofModality.filter((process) => searchableText(process).includes(term))
  }, [ofModality, query])

  // Lida na sessão (módulo): o cartão mostra "N disponíveis" sem pedir a planilha de novo.
  const cachedSheet = step === 'mod' ? getCachedConsolidationSheet() : null
  const cachedOrderCount = useMemo(
    () => (cachedSheet ? listConsolidationOrders(cachedSheet.rows, { controls, todayKey }).orders.length : null),
    [cachedSheet, controls, todayKey]
  )

  // Mudou a seleção (ou a planilha, que zera a seleção): o nome digitado deixa de valer.
  function changeSelected(next) {
    if (!sameSelection(selected, next)) setNameDraft(INITIAL_NAME_DRAFT)
    setSelected(next)
  }

  function pickModality(id) {
    setQuery('')
    setModality(id)
    setStep(id === CONSOLIDATED ? 'ped' : 'proc')
  }

  function chooseProcess(process) {
    onClose()
    navigate('/processos', { state: buildProcessLinkState(process.id, 'controle', '/controle') })
  }

  function handleCreated(controlId) {
    onClose()
    navigate(`/controle/${encodeURIComponent(controlId)}`)
  }

  function chegadasLegend(id) {
    if (processState.status === 'loading') return 'Processo de Chegadas · carregando…'
    if (processState.status === 'error') return 'Processo de Chegadas'
    return `Processo de Chegadas · ${plural(countByCategory[id] ?? 0, 'processo', 'processos')} sem controle`
  }

  function dbcorpLegend() {
    if (cachedOrderCount === null) return 'Pedidos do DBCorp · anexe a planilha'
    return `Pedidos do DBCorp · ${cachedOrderCount} ${pluralWord(cachedOrderCount, 'disponível', 'disponíveis')}`
  }

  const current = MODALITIES.find((item) => item.id === modality)
  const title = step === 'mod' ? 'Novo controle' : `Novo controle · ${current?.label ?? ''}`
  const wideStep = step === 'ped' || step === 'conf'

  let body
  if (step === 'mod') {
    body = (
      <>
        {processState.status === 'error' ? (
          <div className="error-banner" role="alert">
            {processState.error}
            <div className="ctl-error-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  setProcessState({ status: 'loading', processes: [], error: '' })
                  setReloadToken((token) => token + 1)
                }}
              >
                Tentar de novo
              </button>
            </div>
          </div>
        ) : null}
        <div className="ctl-nc-mods">
          {MODALITIES.map((item) => (
            <button key={item.id} type="button" className={`ctl-nc-mod${item.isNew ? ' ctl-nc-mod--new' : ''}`} onClick={() => pickModality(item.id)}>
              <span className="ctl-nc-mod__ico">
                <Icon name={item.icon} size={23} />
              </span>
              <b className="ctl-nc-mod__name">
                {item.label}
                {item.isNew ? <span className="ctl-badge ctl-badge--ok">Novo</span> : null}
              </b>
              <span className="ctl-nc-mod__desc">{item.description}</span>
              <span className="ctl-nc-mod__src">{item.isNew ? dbcorpLegend() : chegadasLegend(item.id)}</span>
            </button>
          ))}
        </div>
      </>
    )
  } else if (step === 'proc') {
    let list
    if (processState.status === 'loading') {
      list = (
        <div role="status" aria-label="Carregando processos">
          <Skeleton variant="card" style={{ height: 160 }} />
        </div>
      )
    } else if (processState.status === 'error') {
      list = (
        <div className="error-banner" role="alert">
          {processState.error}
          <div className="ctl-error-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setProcessState({ status: 'loading', processes: [], error: '' })
                setReloadToken((token) => token + 1)
              }}
            >
              Tentar de novo
            </button>
          </div>
        </div>
      )
    } else if (ofModality.length === 0) {
      list = <p className="ctl-muted ctl-nc-small">{`Nenhum processo ativo de ${current?.label ?? ''} sem controle.`}</p>
    } else {
      list = (
        <>
          <label className="ctl-search" style={{ maxWidth: 'none' }}>
            <Icon name="search" size={16} />
            <input type="search" placeholder="Buscar processo" aria-label="Buscar processo" value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
          {visible.length === 0 ? (
            <p className="ctl-muted ctl-nc-small">Nenhum processo com essa busca.</p>
          ) : (
            <ul className="ctl-nc-plist">
              {visible.map((process) => {
                const itemCount = process.items?.length ?? 0
                const etdKey = String(process.etd ?? '').slice(0, 10)
                return (
                  <li key={process.id}>
                    <button type="button" className="ctl-nc-pick" onClick={() => chooseProcess(process)} aria-label={`Criar controle de ${processTitle(process)}`}>
                      <b className="ctl-mono">{processTitle(process)}</b>
                      <small className="ctl-muted">{`ETD ${isValidDateKey(etdKey) ? formatDayMonth(etdKey) : '–'} · ${itemCount} ${itemCount === 1 ? 'item' : 'itens'}`}</small>
                    </button>
                    <span className={`ctl-badge ctl-badge--${kindTone(process.category)}`}>{kindLabel(process.category)}</span>
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )
    }
    body = (
      <>
        <div className="ctl-nc-crumbs">
          <button type="button" className="ctl-nc-link" onClick={() => setStep('mod')}>
            ← Modalidades
          </button>
          <span className={`ctl-badge ctl-badge--${kindTone(modality)}`}>{current?.label}</span>
        </div>
        {list}
        <p className="ctl-nc-note">Só aparecem processos ativos da modalidade que ainda não têm controle.</p>
      </>
    )
  } else if (step === 'ped') {
    body = (
      <>
        <div className="ctl-nc-crumbs">
          <button type="button" className="ctl-nc-link" onClick={() => setStep('mod')}>
            ← Modalidades
          </button>
          <span className={`ctl-badge ctl-badge--${kindTone('CONSOLIDADO')}`}>Consolidada</span>
        </div>
        <Suspense fallback={<StepFallback />}>
          <ConsolidationOrdersStep
            controls={controls}
            todayKey={todayKey}
            selected={selected}
            onSelectedChange={changeSelected}
            onContinue={(orders) => {
              setChosenOrders(orders)
              setStep('conf')
            }}
          />
        </Suspense>
      </>
    )
  } else {
    body = (
      <Suspense fallback={<StepFallback />}>
        <ConsolidationConfirmStep
          orders={chosenOrders}
          controls={controls}
          processes={processState.status === 'ready' ? processState.processes : null}
          processesStatus={processState.status}
          todayKey={todayKey}
          profile={profile}
          draft={nameDraft}
          onDraftChange={setNameDraft}
          onBack={() => setStep('ped')}
          onCreated={handleCreated}
        />
      </Suspense>
    )
  }

  return (
    <Modal open onClose={onClose} title={title} className={wideStep ? 'ctl-nc-wide' : 'ctl-nc'}>
      <div ref={rootRef} className="ctl-nc-root">
        <p className="ctl-nc-sub">{SUBTITLES[step]}</p>
        {body}
      </div>
    </Modal>
  )
}
