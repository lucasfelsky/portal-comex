import { useState } from 'react'
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import EmptyState from '../components/EmptyState'
import Skeleton from '../components/Skeleton'
import CargoConferenceListView from '../features/processes/CargoConferenceListView'
import CargoConferenceScreen from '../features/processes/CargoConferenceScreen'
import { canOpenCargoReport } from '../features/processes/cargoReportFormModel'
import { canSeeProcessName } from '../features/processes/processNameAccess'
import { useCargoConferenceList } from '../features/processes/useCargoConferenceList'
import useAuth from '../hooks/useAuth'
import { useUnsavedChanges } from '../contexts/UnsavedChangesContext'
import useConferenceDevice from '../features/processes/useConferenceDevice'
import useConferenceKeyboardFocus from '../features/processes/useConferenceKeyboardFocus'

// S9-F do Relatório de Carga: aba Conferência (celular e tablet de toque), rota `/conferencia`. Só logística e admin (os
// demais papéis caem no início e nunca leem relatório); no computador com mouse aparece um aviso com "Ir para Chegadas".
// O aparelho (celular <= 720 px, tablet de toque 721-1366 px) é travado na entrada: girar no meio da conferência não
// desmonta a tela nem perde o que foi digitado. Sem `?processo=` mostra a lista; com `?processo=<id>` a conferência do
// processo (o "voltar" do aparelho volta à lista). O filtro e a busca da lista ficam aqui e sobrevivem a abrir e voltar.
// Tablet: estrutura FIXA de dois painéis (lista | detalhe); retrato/paisagem só trocam classes de CSS (o detalhe não
// muda de posição na árvore, então não remonta). Na paisagem larga (>= 1041 px) os dois painéis aparecem lado a lado.

export default function ConferencePage() {
  const { profile } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const { requestLeave } = useUnsavedChanges()
  const { deviceAtEntry, isPhoneNow, isWide } = useConferenceDevice()
  const [filter, setFilter] = useState('pendentes')
  const [query, setQuery] = useState('')
  const [pinned, setPinned] = useState(null)
  const role = profile?.role
  const allowed = canOpenCargoReport(role)
  const processId = searchParams.get('processo')
  const list = useCargoConferenceList({ enabled: allowed && deviceAtEntry !== null })
  const isTablet = deviceAtEntry === 'tablet'
  useConferenceKeyboardFocus(isTablet)

  if (!allowed) return <Navigate to="/" replace />

  if (deviceAtEntry === null) {
    return (
      <div className="ccf-page">
        <EmptyState
          illustration="inbox"
          title="Conferência"
          message="A aba Conferência é para celular e tablet. No computador, confira em Chegadas › processo › Documentos › Relatório de Carga."
          action={
            <button type="button" className="secondary-button" onClick={() => navigate('/processos')}>
              Ir para Chegadas
            </button>
          }
        />
      </div>
    )
  }

  const canSeeName = canSeeProcessName(role)

  function openProcess(id) {
    const url = `/conferencia?processo=${encodeURIComponent(id)}`
    if (!isTablet) {
      navigate(url, { state: { fromList: true } })
      return
    }
    // Tablet (D5): trocar de processo pela lista pede confirmação se há alteração não salva. Abrir o 1º processo faz push
    // (o "voltar" cai na lista); trocar com um já aberto faz replace mantendo o estado, para o "voltar" seguir caindo na lista.
    if (id === processId) return
    requestLeave(() =>
      navigate(url, processId ? { replace: true, state: location.state } : { state: { fromList: true } })
    )
  }

  // Voltar do app: se veio da lista, volta no histórico (o voltar do aparelho fica coerente); senão troca a URL.
  function backToList() {
    if (location.state?.fromList) navigate(-1)
    else navigate('/conferencia', { replace: true })
  }

  if (isTablet) {
    const found = processId ? (list.entries.find((entry) => entry.processId === processId)?.process ?? null) : null
    if (found && pinned?.id !== found.id) setPinned(found)
    const openedProcess = processId ? (pinned?.id === processId ? pinned : found) : null

    let detail
    if (!processId) {
      detail = (
        <EmptyState illustration="inbox" title="Conferência" message="Escolha um processo na lista" />
      )
    } else if (openedProcess) {
      detail = (
        <CargoConferenceScreen
          key={openedProcess.id}
          process={openedProcess}
          profile={profile}
          canSeeName={canSeeName}
          onBack={backToList}
        />
      )
    } else if (list.status === 'error') {
      detail = (
        <div className="error-banner error-banner--retry" role="alert">
          <span>Não foi possível carregar os processos.</span>
          <button type="button" className="secondary-button" onClick={list.refresh}>
            Tentar novamente
          </button>
        </div>
      )
    } else if (list.status === 'loading' || list.status === 'idle') {
      detail = (
        <div className="ccf-skeletons" role="status" aria-label="Carregando conferência">
          <Skeleton variant="card" />
          <Skeleton variant="card" />
        </div>
      )
    } else {
      detail = (
        <EmptyState
          illustration="search"
          title="Conferência"
          message="Este processo não está na lista de conferência."
          action={
            <button type="button" className="secondary-button" onClick={() => navigate('/conferencia', { replace: true })}>
              Voltar à lista
            </button>
          }
        />
      )
    }

    return (
      <div className={`ccf-page ccf-page--tablet${isWide ? ' ccf-page--wide' : ''}${processId ? ' ccf-page--has-detail' : ''}`}>
        <div className="ccf-split__list">
          <CargoConferenceListView
            entries={list.entries}
            status={list.status}
            isAdmin={role === 'admin'}
            canSeeName={canSeeName}
            filter={filter}
            query={query}
            selectedId={processId}
            onFilterChange={setFilter}
            onQueryChange={setQuery}
            onRefresh={list.refresh}
            onRetryEntry={list.retryEntry}
            onOpen={openProcess}
          />
        </div>
        <div className="ccf-split__detail">{detail}</div>
      </div>
    )
  }

  if (!processId) {
    return (
      <div className="ccf-page">
        <CargoConferenceListView
          entries={list.entries}
          status={list.status}
          isAdmin={role === 'admin'}
          canSeeName={canSeeName}
          filter={filter}
          query={query}
          onFilterChange={setFilter}
          onQueryChange={setQuery}
          onRefresh={list.refresh}
          onRetryEntry={list.retryEntry}
          onOpen={openProcess}
        />
      </div>
    )
  }

  // Detalhe: o processo vem da lista carregada (cache) e fica fixo enquanto a tela está aberta.
  const found = list.entries.find((entry) => entry.processId === processId)?.process ?? null
  if (found && pinned?.id !== found.id) setPinned(found)
  const process = pinned?.id === processId ? pinned : found

  if (!process) {
    if (list.status === 'error') {
      return (
        <div className="ccf-page">
          <div className="error-banner error-banner--retry" role="alert">
            <span>Não foi possível carregar os processos.</span>
            <button type="button" className="secondary-button" onClick={list.refresh}>
              Tentar novamente
            </button>
          </div>
        </div>
      )
    }
    if (list.status === 'loading' || list.status === 'idle') {
      return (
        <div className="ccf-page">
          <div className="ccf-skeletons" role="status" aria-label="Carregando conferência">
            <Skeleton variant="card" />
            <Skeleton variant="card" />
          </div>
        </div>
      )
    }
    return (
      <div className="ccf-page">
        <EmptyState
          illustration="search"
          title="Conferência"
          message="Este processo não está na lista de conferência."
          action={
            <button type="button" className="secondary-button" onClick={() => navigate('/conferencia', { replace: true })}>
              Voltar à lista
            </button>
          }
        />
      </div>
    )
  }

  return (
    <div className={`ccf-page ccf-page--detail${isPhoneNow ?' ccf-page--nav' : ''}`}>
      <CargoConferenceScreen
        key={process.id}
        process={process}
        profile={profile}
        canSeeName={canSeeName}
        onBack={backToList}
      />
    </div>
  )
}
