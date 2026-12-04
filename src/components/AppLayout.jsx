import { useEffect, useMemo, useRef, useState, useContext } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import useAuth from '../hooks/useAuth'
import Icon from './Icon'
import Breadcrumb from './Breadcrumb'
import { ProductMark, SqQuimicaLogo } from './BrandMark'
import CommandPalette, { useCommandPalette } from './CommandPalette'
import PageFade from './PageFade'
import NotificationsList from './NotificationsList'
import { NotificationsContext } from '../contexts/NotificationsContext'
import SupportButton, { OPEN_SUPPORT_MODAL_EVENT } from './SupportButton'
import NotificationPreferencesModal from './NotificationPreferencesModal'
import { formatRemaining } from '../hooks/useDoNotDisturb'
import { useGlobalSearch } from '../hooks/useGlobalSearch'
import { canSeeProcessName, getProcessTitle } from '../features/processes/processLabels'
import { canSeePurchaseOrderDetailsForRole } from '../features/processes/purchaseOrders'
import { useCargoConferenceCount } from '../features/processes/useCargoConferenceList'
import { getActiveProcess, subscribeActiveProcess } from '../utils/activeProcessContext'
import { useTheme } from '../hooks/useTheme'
import { useFocusTrap } from '../hooks/useFocusTrap'
import useSidebarCollapsed from '../hooks/useSidebarCollapsed'
import useMediaQuery from '../hooks/useMediaQuery'
import { CONFERENCE_TABLET_QUERY } from '../features/processes/conferenceDevice'
import { useUnsavedChanges } from '../contexts/UnsavedChangesContext'
import { getDailyPtaxRates } from '../services/exchangeRatesRepository'
import sqQuimicaLogo from '../../assets/sqquimica.png'
import { INTELLIQUOTE_WEB_URL, INTELLIQUOTE_REQUESTS_URL, canRequestQuote } from '../lib/intelliquote'
import ChegadasNavGroup from '../features/controle/ChegadasNavGroup'

const NOTIFICATION_PANEL_ANIMATION_MS = 220

// Iniciais para o avatar da topbar (Sprint 11 / polish).
// Pega ate 2 letras do primeiro + ultimo nome. Fallback '?'.
function getInitials(value) {
  const cleaned = String(value ?? '').trim()
  if (!cleaned) return '?'
  const parts = cleaned.split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}

// Selo da barra de baixo (Conferência, Avisos e Menu): de 10 em diante mostra "9+" para o selo caber no canto do ícone. Só o
// texto visível muda: o nome acessível do link (aria-label) e o selo (aria-hidden) seguem com o número real.
function formatNavBadgeCount(count) {
  return count > 9 ? '9+' : String(count)
}

// Refino F2: ordem do mock (Dashboard, Chegadas, Notícias, Admin) — vale no
// tablet também (D3). Icones com os glifos exatos do Sidebar.dc.html SO no
// desktop (>=1041px); o drawer do tablet mantem os glifos anteriores
// (`legacyIcon`). A descricao fica no DOM mas some no desktop.
const navigation = [
  { to: '/', label: 'Dashboard', description: 'Visão geral do fluxo', icon: 'nav-dashboard', legacyIcon: 'dashboard' },
  { to: '/processos', label: 'Chegadas', description: 'Fila de chegadas', icon: 'nav-arrivals', legacyIcon: 'arrivals' },
  { to: '/news', label: 'Notícias', description: 'Postagens e atualizações', icon: 'nav-news', legacyIcon: 'news' },
  { to: '/admin', label: 'Admin', description: 'Governança e ajustes', icon: 'nav-admin', legacyIcon: 'admin', roles: ['admin'] },
]

// Icone com 2 glifos: o do tablet (`legacy`) e o do mock (`desk`); o CSS mostra
// um por breakpoint (.icon--tablet / .icon--desk em styles.css).
function ResponsiveIcon({ legacy, desk, size = 18, legacySize = size, strokeWidth = 1.9 }) {
  return (
    <>
      <Icon name={legacy} size={legacySize} className="icon--tablet" />
      <Icon name={desk} size={size} strokeWidth={strokeWidth} className="icon--desk" />
    </>
  )
}

// Papel legivel no botao de usuario da topbar (Topbar.dc.html).
const ROLE_LABELS = {
  admin: 'Admin',
  logistica: 'Logística',
  compras: 'Compras',
  viewer: 'Viewer',
  user: 'User',
}

// Item extra do menu lateral, só no tablet de toque e só para logística/admin (ver `isConferenceTablet`). Fica fora do
// array `navigation` de propósito: ele é o menu estático de todos os papéis (refinoVisual.test.js trava a lista).
const CONFERENCE_TABLET_NAV_ITEM = {
  to: '/conferencia',
  label: 'Conferência',
  description: 'Relatório de Carga no tablet',
  icon: 'clipboard-check',
  legacyIcon: 'clipboard-check',
}

// Categorias da gaveta de notificacoes (desktop). D18: o mock mostra 5
// pilulas, o app tem 10 categorias — todas, em rolagem horizontal.
const NOTIFICATION_FILTERS = [
  { value: 'all', label: 'Todas' },
  { value: 'process_question_created', label: 'Dúvidas' },
  { value: 'process_question_answered', label: 'Respostas' },
  { value: 'favorite_process_message', label: 'Favoritos' },
  { value: 'post_receipt_notes_updated', label: 'Pós-recebimento' },
  { value: 'collection_status_updated', label: 'Coleta' },
  { value: 'receipt_divergence_reported', label: 'Divergências' },
  { value: 'license_rejected', label: 'Anuências' },
  { value: 'process_daily_alerts', label: 'Alertas' },
  { value: 'process_document_uploaded', label: 'Documentos' },
]

function isMacPlatform() {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform)
}

const pageMeta = {
  '/': { title: 'Dashboard operacional', breadcrumb: [] },
  '/news': { title: 'Notícias', breadcrumb: [], hideTopbarTitle: true },
  '/processos': { title: 'Central de chegadas', breadcrumb: [] },
  '/notifications': { title: 'Central de Notificações', breadcrumb: [], hideTopbarTitle: true },
  '/menu': { title: 'Menu', breadcrumb: [] },
  '/conferencia': { title: 'Conferência', breadcrumb: [] },
  '/controle': { title: 'Controle', breadcrumb: [{ label: 'Chegadas', to: '/processos' }, { label: 'Controle' }] },
  '/prazos': {
    title: 'Prazos',
    breadcrumb: [{ label: 'Chegadas', to: '/processos' }, { label: 'Controle', to: '/controle' }, { label: 'Prazos' }],
  },
  '/analises': {
    title: 'Análises',
    breadcrumb: [{ label: 'Chegadas', to: '/processos' }, { label: 'Controle', to: '/controle' }, { label: 'Análises' }],
  },
  '/lavacoes': {
    title: 'Lavações',
    breadcrumb: [{ label: 'Chegadas', to: '/processos' }, { label: 'Controle', to: '/controle' }, { label: 'Lavações' }],
  },
  '/admin': { title: 'Centro Administrativo', breadcrumb: [{ label: 'Admin' }] },
  '/admin/usuarios': {
    title: 'Centro Administrativo',
    breadcrumb: [{ label: 'Admin', to: '/admin' }, { label: 'Usuários' }],
  },
  '/admin/comunicados': {
    title: 'Centro Administrativo',
    breadcrumb: [{ label: 'Admin', to: '/admin' }, { label: 'Comunicados' }],
  },
  '/admin/barra': {
    title: 'Centro Administrativo',
    breadcrumb: [{ label: 'Admin', to: '/admin' }, { label: 'Barra do porto' }],
  },
  '/admin/previsoes': {
    title: 'Centro Administrativo',
    breadcrumb: [{ label: 'Admin', to: '/admin' }, { label: 'Previsões' }],
  },
  '/admin/lead-time': {
    title: 'Centro Administrativo',
    breadcrumb: [{ label: 'Admin', to: '/admin' }, { label: 'Lead time' }],
  },
  '/admin/suporte': {
    title: 'Centro Administrativo',
    breadcrumb: [{ label: 'Admin', to: '/admin' }, { label: 'Suporte' }],
  },
  '/admin/relatorio-carga': {
    title: 'Centro Administrativo',
    breadcrumb: [{ label: 'Admin', to: '/admin' }, { label: 'Relatório de Carga' }],
  },
  '/admin/controle-parametros': {
    title: 'Centro Administrativo',
    breadcrumb: [{ label: 'Admin', to: '/admin' }, { label: 'Parâmetros do Controle' }],
  },
}

// Mobile: nas sub-abas do Admin o large title e' o nome da secao e o eyebrow
// vira "Admin" (mesmos rotulos do AdminLayout.jsx). So' alimenta os elementos
// mobile-only (.mobile-page-header / .mobile-nav-compact).
const adminSectionTitles = {
  '/admin/usuarios': 'Usuários',
  '/admin/comunicados': 'Comunicados',
  '/admin/barra': 'Barra do porto',
  '/admin/previsoes': 'Previsões',
  '/admin/lead-time': 'Lead time',
  '/admin/suporte': 'Suporte',
  '/admin/relatorio-carga': 'Relatório de Carga',
  '/admin/controle-parametros': 'Controle',
}

export default function AppLayout() {
  const navigate = useNavigate()
  const location = useLocation()
  const { profile, logout, isEmailVerified } = useAuth()
  const { requestLeave } = useUnsavedChanges()
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false)
  const [shouldRenderMobileMenu, setShouldRenderMobileMenu] = useState(false)
  const [isMobileMenuClosing, setIsMobileMenuClosing] = useState(false)

  useEffect(() => {
    if (isMobileMenuOpen) {
      setShouldRenderMobileMenu(true)
      setIsMobileMenuClosing(false)
    } else if (shouldRenderMobileMenu) {
      setIsMobileMenuClosing(true)
      const timer = setTimeout(() => {
        setShouldRenderMobileMenu(false)
      }, 240)
      return () => clearTimeout(timer)
    }
  }, [isMobileMenuOpen, shouldRenderMobileMenu])
  
  const {
    unreadNotifications,
    groupedNotifications,
    notificationFilter,
    setNotificationFilter,
    markAllAsRead,
    markOneAsRead,
    handleOpenNotification,
    formatRelativeNotificationTime,
    formatNotificationDate,
    dnd,
    fcm,
    isPrefsModalOpen,
    setIsPrefsModalOpen,
    isLoadingNotifications,
    notificationsLoadError,
    reloadNotifications,
  } = useContext(NotificationsContext)

  const [isNotificationPanelOpen, setIsNotificationPanelOpen] = useState(false)
  const [isNotificationPanelMounted, setIsNotificationPanelMounted] = useState(false)
  const [ptaxRates, setPtaxRates] = useState(null)
  // Refino F2: processo aberto em Chegadas (breadcrumb da topbar) e menu do
  // botao de usuario (D5).
  const [activeProcess, setActiveProcessState] = useState(() => getActiveProcess())
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false)
  const userMenuRef = useRef(null)
  const userMenuTriggerRef = useRef(null)
  const notificationPanelRef = useRef(null)
  const sidebarRef = useRef(null)
  const notificationPanelCloseTimeoutRef = useRef(null)

  useFocusTrap(isNotificationPanelOpen, () => handleCloseNotificationPanel(), notificationPanelRef)
  useFocusTrap(isMobileMenuOpen, () => setIsMobileMenuOpen(false), sidebarRef)

  // C15: swipe gesture no drawer (so mobile). matchMedia evita ativar
  // em desktop (onde nao tem touch e poderia interferir com trackpad).
  const [isMobileViewport, setIsMobileViewport] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1040px)')
    setIsMobileViewport(mq.matches)
    const handler = (event) => setIsMobileViewport(event.matches)
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [])

  // Tab bar (mobile): o "pulo" do icone ativo (m-bump) so toca quando o usuario TROCA
  // de aba, nunca no primeiro paint. A classe --bump entra depois da 1a mudanca de
  // rota; antes disso o item ativo ja nasce parado.
  const [hasNavigated, setHasNavigated] = useState(false)
  const lastPathRef = useRef(location.pathname)
  useEffect(() => {
    // Compara com a rota anterior (e nao com um "primeiro render"): o StrictMode
    // roda o efeito duas vezes no mount.
    if (lastPathRef.current === location.pathname) return
    lastPathRef.current = location.pathname
    setHasNavigated(true)
  }, [location.pathname])
  const navItemClass = ({ isActive }) =>
    `mobile-bottom-nav__item${isActive ? ' mobile-bottom-nav__item--active' : ''}${
      isActive && hasNavigated ? ' mobile-bottom-nav__item--bump' : ''
    }`

  // Drawer da sidebar (<=1040px): se a janela cresce alem disso com o menu
  // aberto, fecha. Senao o `.main-content` ficaria `inert` sem sidebar
  // off-canvas nem backdrop. Roda so' quando o breakpoint muda.
  useEffect(() => {
    if (!isMobileViewport) setIsMobileMenuOpen(false)
  }, [isMobileViewport])

  // Sidebar recolhivel (so desktop, >= 1041px): trilho de icones de 72px.
  // A preferencia persiste (hook); no tablet/mobile a classe nunca e aplicada.
  const { collapsed: sidebarCollapsedPref, toggle: toggleSidebar } = useSidebarCollapsed()
  const isSidebarCollapsed = sidebarCollapsedPref && !isMobileViewport
  const sidebarToggleLabel = isSidebarCollapsed ? 'Expandir menu lateral' : 'Recolher menu lateral'

  // Dica ao lado do icone (hover/foco) so com a sidebar recolhida. Fica na raiz
  // do .shell, com position: fixed, para a rolagem da sidebar nao cortar.
  const [sidebarTip, setSidebarTip] = useState(null)
  const hideSidebarTip = () => setSidebarTip(null)
  const showSidebarTip = (text, element) => {
    if (!isSidebarCollapsed) return
    const rect = element.getBoundingClientRect()
    setSidebarTip({ text, top: rect.top + rect.height / 2, left: rect.right + 12 })
  }
  const sidebarTipProps = (text) => ({
    onMouseEnter: (event) => showSidebarTip(text, event.currentTarget),
    onMouseLeave: hideSidebarTip,
    onFocus: (event) => showSidebarTip(text, event.currentTarget),
    onBlur: hideSidebarTip,
    onKeyDown: (event) => {
      if (event.key === 'Escape') hideSidebarTip()
    },
  })

  useEffect(() => {
    if (!isSidebarCollapsed) setSidebarTip(null)
  }, [isSidebarCollapsed])

  const hasSidebarTip = sidebarTip !== null
  useEffect(() => {
    if (!hasSidebarTip) return undefined
    const handler = () => setSidebarTip(null)
    window.addEventListener('resize', handler)
    return () => window.removeEventListener('resize', handler)
  }, [hasSidebarTip])

  // F16.2: o drawer aposentou no mobile (a tela /menu assumiu na tab bar) —
  // o swipe lateral que o abria (C15) saiu junto. O swipe-back de conteúdo
  // (detalhe→lista) vive nas páginas, não aqui.

  // Layout mobile (<=720px): topbar some e a bottom-nav aparece (ver
  // styles.css). O painel de notificacao precisa renderizar SO uma vez por
  // viewport: ancorado ao sino do topbar no desktop, ou como bottom-sheet
  // standalone no mobile (onde o topbar — e o painel dentro dele — some).
  // Renderizar nos dois lugares duplicava painel + backdrop no desktop.
  const [isMobileLayout, setIsMobileLayout] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 720px)')
    setIsMobileLayout(mq.matches)
    const handler = (event) => setIsMobileLayout(event.matches)
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [])
  // S9-F/S11-H: contador da aba Conferência: só celular e só logística/admin; sem número enquanto carrega.
  // Logística: aba "Conferência" da barra de baixo (no lugar de Notícias). Admin: badge do item "Menu".
  const conferenceCount = useCargoConferenceCount({
    enabled: isMobileLayout && ['logistica', 'admin'].includes(profile?.role),
  })
  // Tablet de toque (721-1366 px): não há barra de baixo nem tela /menu, então a Conferência entra no menu lateral.
  const isConferenceTablet = useMediaQuery(CONFERENCE_TABLET_QUERY)
  const isLogisticsTabBar = profile?.role === 'logistica'
  const menuConferenceCount = profile?.role === 'admin' ? conferenceCount : null

  // Command palette (Ctrl+K / Cmd+K)
  const commandPalette = useCommandPalette()
  const globalSearch = useGlobalSearch(
    canSeeProcessName(profile?.role),
    canSeePurchaseOrderDetailsForRole(profile?.role)
  )
  const processSearcherForPalette = globalSearch.searcher
  // C17 (toggle): tema claro/escuro/automatico, persistido em localStorage.
  const theme = useTheme()
  const themeLabel = { auto: 'Tema: automático', dark: 'Tema: escuro', light: 'Tema: claro' }[theme.preference]
  const themeIcon = { auto: 'theme-auto', dark: 'moon', light: 'sun' }[theme.preference]
  // O botao da sidebar (so desktop) usa o glifo do mock (meio circulo a esquerda).
  const sidebarThemeIcon = { auto: 'theme-half', dark: 'moon', light: 'sun' }[theme.preference]
  const commandItems = useMemo(
    () => [
      // Refino F2 (D7): "Novo processo" so para admin; navega com
      // state.openCreate e o ProcessesPage abre o modo de criacao.
      ...(profile?.role === 'admin'
        ? [
            {
              id: 'action-new-process',
              label: 'Novo processo',
              group: 'Ações',
              icon: 'plus',
              keywords: ['criar', 'adicionar', 'nova chegada'],
              action: () => navigate('/processos', { state: { openCreate: true } }),
            },
          ]
        : []),
      { id: 'go-dashboard', label: 'Ir para Dashboard', group: 'Páginas', to: '/', icon: 'nav-dashboard', keywords: ['home', 'inicio'] },
      { id: 'go-processes', label: 'Ir para Chegadas', group: 'Páginas', to: '/processos', icon: 'nav-arrivals' },
      { id: 'go-news', label: 'Ir para Notícias', group: 'Páginas', to: '/news', icon: 'nav-news' },
      ...(profile?.role === 'admin'
        ? [
            { id: 'go-controle', label: 'Ir para Controle', group: 'Páginas', to: '/controle', icon: 'ledger', keywords: ['controle', 'custo', 'net/kg', 'planilha'] },
            { id: 'go-prazos', label: 'Ir para Prazos', group: 'Páginas', to: '/prazos', icon: 'clock', keywords: ['prazo', 'documentação', 'bl', 'invoice', 'packing', 'seguro', 'relatório de carga', 'vencido'] },
            { id: 'go-analises', label: 'Ir para Análises', group: 'Páginas', to: '/analises', icon: 'chart', keywords: ['análise', 'custo', 'net/kg', 'gráfico', 'ranking', 'porto', 'mês'] },
            { id: 'go-lavacoes', label: 'Ir para Lavações', group: 'Páginas', to: '/lavacoes', icon: 'drop', keywords: ['lavação', 'lavagem', 'contêiner', 'devolução', 'vazio'] },
          ]
        : []),
      ...(profile?.role === 'admin'
        ? [
            { id: 'go-admin', label: 'Painel administrativo', group: 'Admin', to: '/admin', icon: 'nav-admin' },
            { id: 'go-admin-users', label: 'Usuários', group: 'Admin', to: '/admin/usuarios', icon: 'nav-admin' },
            { id: 'go-admin-announcements', label: 'Comunicados', group: 'Admin', to: '/admin/comunicados', icon: 'nav-news' },
            { id: 'go-admin-bar', label: 'Barra do porto', group: 'Admin', to: '/admin/barra', icon: 'inbox' },
            { id: 'go-admin-forecast', label: 'Regras de previsão', group: 'Admin', to: '/admin/previsoes', icon: 'sparkle' },
            { id: 'go-admin-lead-time', label: 'Lead time', group: 'Admin', to: '/admin/lead-time', icon: 'sparkle' },
            { id: 'go-admin-support', label: 'Suporte', group: 'Admin', to: '/admin/suporte', icon: 'help', keywords: ['chamado', 'bug', 'ticket'] },
            { id: 'go-admin-cargo-report', label: 'Destinatários do Relatório de Carga', group: 'Admin', to: '/admin/relatorio-carga', icon: 'mail', keywords: ['relatório de carga', 'técnico', 'faturamento', 'e-mail', 'coa', 'item x emb', 'embalagem', 'peso líquido'] },
            { id: 'go-admin-control-params', label: 'Parâmetros do Controle', group: 'Admin', to: '/admin/controle-parametros', icon: 'sliders', keywords: ['controle', 'tarifas', 'vigência', 'ptax', 'câmbio', 'margem', 'itapoá', 'nvt', 'despachante'] },
            { id: 'go-intelliquote', label: 'IntelliQuote (suite SQ)', group: 'Externo', action: () => window.open(INTELLIQUOTE_WEB_URL, '_blank', 'noopener,noreferrer'), icon: 'external', keywords: ['quote', 'cotacao'] },
          ]
        : []),
      ...(canRequestQuote(profile)
        ? [
            {
              id: 'go-quote-request',
              label: 'Solicitar uma cotação',
              group: 'Externo',
              icon: 'external',
              keywords: ['cotação', 'cotacao', 'solicitação', 'solicitacao', 'pedido', 'intelliquote', 'quote'],
              action: () => window.open(INTELLIQUOTE_REQUESTS_URL, '_blank', 'noopener,noreferrer'),
            },
          ]
        : []),
      { id: 'action-logout', label: 'Sair', group: 'Conta', icon: 'logout', action: () => requestLeave(logout) },
    ],
    [profile?.role, profile?.area, requestLeave, logout, navigate]
  )

  const meta =
    pageMeta[location.pathname] ??
    pageMeta[
      location.pathname.startsWith('/admin') ? '/admin' : location.pathname.startsWith('/controle/') ? '/controle' : '/'
    ]

  // Refino F2: o breadcrumb fica ACIMA do titulo (os dois visiveis). No detalhe
  // de um processo o crumb e "Chegadas › <processo>", com a mascara de nome
  // (getProcessTitle + canSeeProcessName) — categorias restritas mostram o PO.
  const canSeeName = canSeeProcessName(profile?.role)
  const isProcessDetailOpen =
    location.pathname === '/processos' &&
    Boolean(activeProcess) &&
    (activeProcess.viewMode === 'detail' || activeProcess.viewMode === 'edit')
  const routeCrumb = meta.breadcrumb && meta.breadcrumb.length > 0 ? meta.breadcrumb : null
  const processCrumb = isProcessDetailOpen
    ? [{ label: 'Chegadas' }, { label: getProcessTitle(activeProcess, canSeeName) || 'Processo' }]
    : null
  const topbarCrumb = processCrumb ?? routeCrumb
  // A2: /news e /notifications ja tem o proprio h2 na pagina; no desktop a
  // topbar nao repete o titulo (tablet/phone mantem, <= 1040 inalterado).
  const showTopbarTitle = !(meta.hideTopbarTitle && !isMobileViewport)
  const topbarTitleWrapClass = [
    'topbar__title-wrap',
    processCrumb ? 'topbar__title-wrap--process-crumb' : routeCrumb ? 'topbar__title-wrap--crumb' : '',
  ]
    .filter(Boolean)
    .join(' ')
  const userRoleLabel = ROLE_LABELS[profile?.role] ?? profile?.role ?? ''
  const searchShortcut = isMacPlatform() ? '⌘ K' : 'Ctrl K'

  // F16.2: large title por página no mobile (substitui o brand header fixo
  // "Portal COMEX") + nav compacta com blur que aparece ao rolar, como o
  // UINavigationBar do iOS. Título curto próprio; admin usa o meta.title.
  const mobileTitle =
    {
      '/': 'Visão geral',
      '/news': 'Notícias',
      '/processos': 'Chegadas',
      '/notifications': 'Avisos',
      '/menu': 'Menu',
      '/conferencia': 'Conferência',
      '/controle': 'Controle',
      '/prazos': 'Prazos',
      '/analises': 'Análises',
      '/lavacoes': 'Lavações',
    }[location.pathname] ??
    adminSectionTitles[location.pathname] ??
    (location.pathname.startsWith('/admin') ? 'Admin' : meta.title)
  const mobileEyebrow = useMemo(() => {
    // Remake F6: Avisos, Noticias e Menu levam o eyebrow da central (mock).
    if (location.pathname === '/menu') return 'Conta e ajustes'
    if (location.pathname === '/conferencia') return 'Relatório de Carga'
    if (location.pathname === '/news') return 'Comunicados da operação'
    if (location.pathname === '/notifications') return 'Central de notificações'
    if (adminSectionTitles[location.pathname]) return 'Admin'
    // Chegadas (remake F4): o eyebrow do hero e' o nome da central, nao a data.
    // Com o detalhe aberto o hero e' o do detalhe (sem o eyebrow da central).
    if (location.pathname === '/processos') return isProcessDetailOpen ? null : 'Central de chegadas'
    const text = new Date().toLocaleDateString('pt-BR', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    })
    return text.charAt(0).toUpperCase() + text.slice(1)
  }, [location.pathname, isProcessDetailOpen])
  const [isPageScrolled, setIsPageScrolled] = useState(false)
  const mobileHeroRef = useRef(null)
  useEffect(() => {
    // Barra compacta aparece depois de 70px; o hero recebe `--m-sy` (0..160)
    // para o parallax do CSS (so a camada mobile le essa variavel).
    let frame = 0
    const syncHero = () => {
      frame = 0
      const scrollY = Math.min(Math.max(window.scrollY, 0), 160)
      mobileHeroRef.current?.style.setProperty('--m-sy', String(scrollY))
    }
    const onScroll = () => {
      setIsPageScrolled(window.scrollY > 70)
      if (!frame) frame = window.requestAnimationFrame(syncHero)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    onScroll()
    return () => {
      window.removeEventListener('scroll', onScroll)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [])
  // Badge da tab bar: guarda o ultimo numero > 0 para a animacao de saida nao
  // mostrar "0" (ajuste de estado durante o render, sem efeito extra).
  const [mobileBadgeCount, setMobileBadgeCount] = useState(0)
  if (unreadNotifications.length > 0 && unreadNotifications.length !== mobileBadgeCount) {
    setMobileBadgeCount(unreadNotifications.length)
  }
  const mobileInitials = getInitials(profile?.name ?? profile?.email ?? '?')
  const visibleNavigation = navigation.filter(
    (item) => !item.roles || item.roles.includes(profile?.role)
  )
  if (isConferenceTablet && !isMobileLayout && ['logistica', 'admin'].includes(profile?.role)) {
    const arrivalsIndex = visibleNavigation.findIndex((item) => item.to === '/processos')
    visibleNavigation.splice(arrivalsIndex + 1, 0, CONFERENCE_TABLET_NAV_ITEM)
  }

  useEffect(() => {
    setIsMobileMenuOpen(false)
    setIsUserMenuOpen(false)
    handleCloseNotificationPanel(true)
  }, [location.key])

  // Refino F2: breadcrumb "Chegadas › <processo>" — o ProcessesPage publica o
  // processo aberto em activeProcessContext e a topbar assina.
  useEffect(() => {
    setActiveProcessState(getActiveProcess())
    return subscribeActiveProcess(setActiveProcessState)
  }, [])

  // Menu do botao de usuario (D5): fecha com clique fora ou Esc (devolvendo o
  // foco ao botao).
  useEffect(() => {
    if (!isUserMenuOpen) return undefined

    function handlePointerDown(event) {
      if (userMenuRef.current?.contains(event.target)) return
      setIsUserMenuOpen(false)
    }

    function handleKeyDown(event) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setIsUserMenuOpen(false)
      userMenuTriggerRef.current?.focus()
    }

    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isUserMenuOpen])

  useEffect(() => {
    return () => {
      if (notificationPanelCloseTimeoutRef.current) {
        window.clearTimeout(notificationPanelCloseTimeoutRef.current)
      }
    }
  }, [])

  useEffect(() => {
    let isMounted = true

    async function loadPtaxRates() {
      try {
        const rates = await getDailyPtaxRates()
        if (isMounted) {
          setPtaxRates(rates)
        }
      } catch (error) {
        console.error('Falha ao carregar a PTAX.', error)
      }
    }

    loadPtaxRates()
    const intervalId = window.setInterval(loadPtaxRates, 30 * 60 * 1000)

    return () => {
      isMounted = false
      window.clearInterval(intervalId)
    }
  }, [])

  useEffect(() => {
    if (!isNotificationPanelOpen) {
      return undefined
    }

    function handlePointerDown(event) {
      if (notificationPanelRef.current?.contains(event.target)) {
        return
      }

      handleCloseNotificationPanel()
    }

    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('touchstart', handlePointerDown)

    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('touchstart', handlePointerDown)
    }
  }, [isNotificationPanelOpen])

  function handleOpenNotificationPanel() {
    if (notificationPanelCloseTimeoutRef.current) {
      window.clearTimeout(notificationPanelCloseTimeoutRef.current)
      notificationPanelCloseTimeoutRef.current = null
    }

    setIsNotificationPanelMounted(true)
    window.requestAnimationFrame(() => {
      setIsNotificationPanelOpen(true)
    })
  }

  function handleCloseNotificationPanel(skipAnimation = false) {
    if (notificationPanelCloseTimeoutRef.current) {
      window.clearTimeout(notificationPanelCloseTimeoutRef.current)
      notificationPanelCloseTimeoutRef.current = null
    }

    setIsNotificationPanelOpen(false)

    if (skipAnimation) {
      setIsNotificationPanelMounted(false)
      return
    }

    notificationPanelCloseTimeoutRef.current = window.setTimeout(() => {
      setIsNotificationPanelMounted(false)
      notificationPanelCloseTimeoutRef.current = null
    }, NOTIFICATION_PANEL_ANIMATION_MS)
  }

  function handleToggleNotificationPanel() {
    if (isNotificationPanelOpen || isNotificationPanelMounted) {
      handleCloseNotificationPanel()
      return
    }

    handleOpenNotificationPanel()
  }

  function formatCurrencyRate(value) {
    if (!Number.isFinite(value) || value <= 0) return '--'

    // D6: o mock mostra so o numero ("[0,0000]"), sem "R$".
    return new Intl.NumberFormat('pt-BR', {
      minimumFractionDigits: 4,
      maximumFractionDigits: 4,
    }).format(value)
  }

  function formatPtaxTimestamp(value) {
    if (!value) return ''

    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return ''

    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date)
  }

  // Refino F2: a gaveta nova (mock Flutuantes.dc.html) so existe no desktop
  // (>=1041px). Tablet (721-1040px) e mobile (bottom sheet) mantem o markup
  // anterior intacto.
  function renderNotificationsPanel() {
    if (!isNotificationPanelMounted) return null
    return isMobileLayout || isMobileViewport
      ? renderLegacyNotificationsPanel()
      : renderDesktopNotificationsPanel()
  }

  function renderDesktopNotificationsPanel() {
    const unreadCount = unreadNotifications.length

    return (
      <>
        <button
          type="button"
          className={`notifications-backdrop${isNotificationPanelOpen ? '' : ' notifications-backdrop--closing'}`}
          aria-label="Fechar notificações"
          onClick={() => handleCloseNotificationPanel()}
        />
        <div
          ref={notificationPanelRef}
          className={`notifications__panel notifications__panel--drawer${isNotificationPanelOpen ? '' : ' notifications__panel--closing'}`}
          onMouseDown={(event) => event.stopPropagation()}
          onTouchStart={(event) => event.stopPropagation()}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label="Central de notificações"
        >
          <div className="notif-drawer__head">
            <div className="notif-drawer__titles">
              <strong className="notif-drawer__title">Notificações</strong>
              <span className="notif-drawer__sub">
                {unreadCount} {unreadCount === 1 ? 'pendente' : 'pendentes'}
                {dnd.isActive ? ` · Silenciado (${formatRemaining(dnd.remainingMs)})` : ''}
              </span>
            </div>
            <div className="notif-drawer__head-actions">
              <button
                type="button"
                className={`notif-drawer__dnd${dnd.isActive ? ' notif-drawer__dnd--active' : ''}`}
                onClick={() => {
                  if (dnd.isActive) {
                    dnd.disable()
                  } else {
                    dnd.enableFor(60 * 60 * 1000) // 1h
                  }
                }}
                aria-pressed={dnd.isActive}
                aria-label={
                  dnd.isActive
                    ? `Desativar modo não perturbe (restam ${formatRemaining(dnd.remainingMs)})`
                    : 'Ativar modo não perturbe por 1 hora'
                }
                title={dnd.isActive ? `Silenciado por mais ${formatRemaining(dnd.remainingMs)}` : 'Silenciar por 1 hora'}
              >
                <Icon name="bell-off" size={16} strokeWidth={1.9} />
              </button>
              <button
                type="button"
                className="notif-drawer__close"
                aria-label="Fechar"
                onClick={() => handleCloseNotificationPanel()}
              >
                <Icon name="close" size={16} strokeWidth={2} />
              </button>
            </div>
          </div>

          <div
            className="notif-drawer__filters"
            role="tablist"
            aria-label="Filtrar notificações por categoria"
          >
            {NOTIFICATION_FILTERS.map((filter) => (
              <button
                key={filter.value}
                type="button"
                role="tab"
                aria-selected={notificationFilter === filter.value}
                className={`notif-drawer__pill${notificationFilter === filter.value ? ' notif-drawer__pill--active' : ''}`}
                onClick={() => setNotificationFilter(filter.value)}
              >
                {filter.label}
              </button>
            ))}
          </div>

          <div className="notifications__list notif-drawer__list">
            <NotificationsList
              variant="drawer"
              grouped={groupedNotifications}
              onOpenNotification={(notification) => handleOpenNotification(notification, () => handleCloseNotificationPanel())}
              onMarkAsRead={markOneAsRead}
              formatRelative={formatRelativeNotificationTime}
              formatDate={formatNotificationDate}
              isLoading={isLoadingNotifications}
              loadError={notificationsLoadError}
              onRetry={reloadNotifications}
            />
          </div>

          <div className="notif-drawer__foot">
            <button
              type="button"
              className="notif-drawer__mark-all"
              onClick={markAllAsRead}
              disabled={unreadCount === 0}
            >
              Marcar todas como lidas
            </button>
            <Link
              to="/notifications"
              className="primary-button notif-drawer__view-all"
              onClick={() => handleCloseNotificationPanel(true)}
            >
              Ver todas
            </Link>
          </div>
        </div>
      </>
    )
  }

  function renderLegacyNotificationsPanel() {
    return (
      <>
        <button
          type="button"
          className={`notifications-backdrop${isNotificationPanelOpen ? '' : ' notifications-backdrop--closing'}`}
          aria-label="Fechar notificações"
          onClick={() => handleCloseNotificationPanel()}
        />
        <div
          ref={notificationPanelRef}
          className={`notifications__panel${isNotificationPanelOpen ? '' : ' notifications__panel--closing'}`}
          onMouseDown={(event) => event.stopPropagation()}
          onTouchStart={(event) => event.stopPropagation()}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby="notifications-panel-title"
        >
          <div className="card-heading">
            <div>
              <strong id="notifications-panel-title">Central de notificações</strong>
              <p>
                {unreadNotifications.length} pendentes
                {dnd.isActive ? ` · Silenciado (${formatRemaining(dnd.remainingMs)})` : ''}
              </p>
            </div>
            {/* Ícones na linha do título: sino (não perturbe) à esquerda,
                engrenagem (preferências) à direita. F9: o toggle de FCM saiu
                daqui (sino duplicado) — push agora é canal dentro das prefs. */}
            <div className="notifications__icon-actions">
              <button
                type="button"
                className={`ghost-button notifications__dnd${dnd.isActive ? ' notifications__dnd--active' : ''}`}
                onClick={() => {
                  if (dnd.isActive) {
                    dnd.disable()
                  } else {
                    dnd.enableFor(60 * 60 * 1000) // 1h
                  }
                }}
                aria-pressed={dnd.isActive}
                aria-label={
                  dnd.isActive
                    ? `Desativar modo não perturbe (restam ${formatRemaining(dnd.remainingMs)})`
                    : 'Ativar modo não perturbe por 1 hora'
                }
                title={dnd.isActive ? `Silenciado por mais ${formatRemaining(dnd.remainingMs)}` : 'Silenciar por 1 hora'}
              >
                <Icon name="bell" size={16} />
              </button>
              <button
                type="button"
                className="ghost-button notifications__prefs"
                onClick={() => setIsPrefsModalOpen(true)}
                aria-label="Preferências de notificação"
                title="Preferências de notificação"
              >
                <Icon name="settings" size={16} />
              </button>
            </div>
          </div>

          {/* Filtro de categoria (select nativo estilizado — antes eram 5 abas
              que quebravam em 2 linhas em 420px) à esquerda e "Marcar todas
              como lidas" à direita, na mesma linha. Só desktop — no mobile a
              NotificationsPage mantém a tab-row com scroll horizontal. */}
          <div className="notifications__filter-row">
            <select
              className="notifications__filter-select"
              value={notificationFilter}
              onChange={(event) => setNotificationFilter(event.target.value)}
              aria-label="Filtrar notificações por categoria"
            >
              <option value="all">Todas</option>
              <option value="process_question_created">Dúvidas</option>
              <option value="process_question_answered">Respostas</option>
              <option value="favorite_process_message">Favoritos</option>
              <option value="post_receipt_notes_updated">Pós-recebimento</option>
              <option value="collection_status_updated">Coleta</option>
              <option value="receipt_divergence_reported">Divergências</option>
              <option value="license_rejected">Anuências</option>
              <option value="process_daily_alerts">Alertas</option>
              <option value="process_document_uploaded">Documentos</option>
            </select>
            <button
              type="button"
              className="ghost-button notifications__mark-all"
              onClick={markAllAsRead}
              disabled={unreadNotifications.length === 0}
            >
              Marcar todas como lidas
            </button>
          </div>

          <div className="notifications__list">
            <NotificationsList
              grouped={groupedNotifications}
              onOpenNotification={(notification) => handleOpenNotification(notification, () => handleCloseNotificationPanel())}
              onMarkAsRead={markOneAsRead}
              formatRelative={formatRelativeNotificationTime}
              formatDate={formatNotificationDate}
              isLoading={isLoadingNotifications}
              loadError={notificationsLoadError}
              onRetry={reloadNotifications}
            />
          </div>
        </div>
      </>
    )
  }

  function renderNotificationsControl(triggerClassName = 'ghost-button notifications__trigger') {
    return (
      <div className="notifications">
        <button
          type="button"
          className={`${triggerClassName}${isNotificationPanelOpen ? ' notifications__trigger--active' : ''}`}
          aria-label={
            unreadNotifications.length > 0
              ? `Notificações, ${unreadNotifications.length} ${unreadNotifications.length === 1 ? 'não lida' : 'não lidas'}`
              : 'Notificações'
          }
          aria-expanded={isNotificationPanelOpen}
          aria-haspopup="dialog"
          onClick={handleToggleNotificationPanel}
        >
          <ResponsiveIcon legacy="bell" desk="bell-ring" size={18} legacySize={19} />
          <span className="notifications__label">Notificações</span>
          {unreadNotifications.length > 0 ? (
            <span className="notifications__count">{unreadNotifications.length}</span>
          ) : null}
        </button>
        {/* O painel/backdrop do desktop NÃO ficam aqui: são renderizados na
            raiz do .shell (ver abaixo). Dentro da topbar (stacking context
            z-index:25) o backdrop não conseguia cobrir a sidebar (z-index:30);
            na raiz do shell o z-index dele (68) passa a valer globalmente. */}
      </div>
    )
  }

  return (
    <div className={`shell${isSidebarCollapsed ? ' shell--sidebar-colapsada' : ''}`}>
      {shouldRenderMobileMenu ? (
        <button
          type="button"
          className={`sidebar-backdrop${isMobileMenuClosing ? ' sidebar-backdrop--closing' : ''}`}
          aria-label="Fechar menu"
          onClick={() => setIsMobileMenuOpen(false)}
        />
      ) : null}

      {/* Central de notificações do desktop na raiz do .shell (fora da topbar):
          assim o backdrop (z-index:68) cobre a sidebar (30) e a topbar (25), e o
          painel (72) fica por cima de tudo. Clicar no backdrop — inclusive sobre
          a sidebar — fecha a central (comportamento de overlay). */}
      {!isMobileLayout && isNotificationPanelMounted ? renderNotificationsPanel() : null}

      {sidebarTip ? (
        <div
          key={`${sidebarTip.text}-${sidebarTip.top}`}
          className="sidebar-tip"
          role="presentation"
          aria-hidden="true"
          style={{ top: sidebarTip.top, left: sidebarTip.left }}
        >
          {sidebarTip.text}
        </div>
      ) : null}

      <div className="shell__frame">
        <aside
          ref={sidebarRef}
          className={`sidebar${isMobileMenuOpen ? ' sidebar--mobile-open' : ''}`}
          tabIndex={-1}
          onScroll={() => setSidebarTip(null)}
        >
          {/* Refino F2: no desktop a marca de produto "Rota e chegada" + "Portal
              COMEX" substitui o PNG da SQ + eyebrow. O chip do PNG e o eyebrow
              ficam no DOM so para o drawer do tablet (<=1040px, D3). */}
          <div className="brand">
            <ProductMark product="comex" tone="dark" size={40} className="sidebar__mark" />
            <span className="sidebar__logo" aria-hidden="true">
              <img src={sqQuimicaLogo} alt="" />
            </span>
            <div className="brand__text">
              <span className="brand__eyebrow">SQ Química</span>
              <h1>Portal COMEX</h1>
            </div>
            {!isMobileViewport ? (
              <button
                type="button"
                className="sidebar__toggle"
                aria-controls="primary-navigation"
                aria-expanded={!isSidebarCollapsed}
                aria-label={sidebarToggleLabel}
                title={sidebarToggleLabel}
                onClick={() => {
                  setSidebarTip(null)
                  toggleSidebar()
                }}
              >
                <Icon name="chevron-right" size={16} strokeWidth={1.9} />
              </button>
            ) : null}
          </div>

          <nav id="primary-navigation" className="nav" aria-label="Principal">
            {visibleNavigation.map((item, index) => {
              const linkContent = (
                <>
                  {item.icon ? (
                    <span className="nav__link-icon" aria-hidden="true">
                      <ResponsiveIcon legacy={item.legacyIcon} desk={item.icon} />
                    </span>
                  ) : null}
                  <span className="nav__link-text">
                    <strong>{item.label}</strong>
                    <p>{item.description}</p>
                  </span>
                </>
              )

              // Admin: Chegadas ganha o submenu "Controle" (C2). Os demais perfis seguem com o item comum.
              if (item.to === '/processos' && profile?.role === 'admin') {
                return (
                  <ChegadasNavGroup
                    key={item.to}
                    to={item.to}
                    index={index}
                    pathname={location.pathname}
                    tipProps={sidebarTipProps(item.label)}
                  >
                    {linkContent}
                  </ChegadasNavGroup>
                )
              }

              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.to === '/'}
                  className={({ isActive }) => `nav__link${isActive ? ' nav__link--active' : ''}`}
                  style={{ '--k': index }}
                  {...sidebarTipProps(item.label)}
                >
                  {linkContent}
                </NavLink>
              )
            })}
          </nav>

          <div className="sidebar__foot" style={{ '--k': visibleNavigation.length }}>
            {canRequestQuote(profile) ? (
              <a
                className="sidebar-intelliquote-link sidebar-intelliquote-link--quote"
                href={INTELLIQUOTE_REQUESTS_URL}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Solicitar uma cotação no IntelliQuote (abre em nova aba)"
                {...sidebarTipProps('Solicitar uma cotação · IntelliQuote')}
              >
                <span className="sidebar-intelliquote-link__tile" aria-hidden="true">
                  <Icon name="file-plus" size={18} strokeWidth={1.9} />
                </span>
                <span className="sidebar-intelliquote-link__body">
                  <span className="sidebar-intelliquote-link__eyebrow">IntelliQuote</span>
                  <strong className="sidebar-intelliquote-link__title">Solicitar uma cotação</strong>
                </span>
                <span className="sidebar-intelliquote-link__arrow" aria-hidden="true">
                  <ResponsiveIcon legacy="external" desk="arrow-up-right" size={16} />
                </span>
              </a>
            ) : null}

            {profile?.role === 'admin' ? (
              <a
                className="sidebar-intelliquote-link sidebar-intelliquote-link--admin"
                href={INTELLIQUOTE_WEB_URL}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Abrir IntelliQuote em nova aba"
                {...sidebarTipProps('IntelliQuote · Abrir cotações')}
              >
                <ProductMark product="iq" tone="dark" size={36} className="sidebar-intelliquote-link__mark" />
                <span className="sidebar-intelliquote-link__body">
                  <span className="sidebar-intelliquote-link__eyebrow sidebar-intelliquote-link__eyebrow--tablet">Suite SQ</span>
                  <strong className="sidebar-intelliquote-link__title">IntelliQuote</strong>
                  <span className="sidebar-intelliquote-link__eyebrow sidebar-intelliquote-link__eyebrow--desk">Abrir cotações</span>
                </span>
                <span className="sidebar-intelliquote-link__arrow" aria-hidden="true">
                  <ResponsiveIcon legacy="external" desk="arrow-up-right" size={16} />
                </span>
              </a>
            ) : null}

            <button
              type="button"
              className="ghost-button sidebar-theme-button"
              onClick={theme.cyclePreference}
              aria-label={`${themeLabel} — alternar tema`}
              title={isSidebarCollapsed ? undefined : 'Alternar tema (automático / escuro / claro)'}
              {...sidebarTipProps(themeLabel)}
            >
              <Icon name={sidebarThemeIcon} size={16} strokeWidth={1.9} aria-hidden="true" />
              <span>{themeLabel}</span>
            </button>

            {isMobileViewport ? (
              <button
                type="button"
                className="ghost-button sidebar-logout-button"
                onClick={() => requestLeave(logout)}
              >
                <Icon name="logout-door" size={16} strokeWidth={1.9} aria-hidden="true" />
                <span>Sair</span>
              </button>
            ) : (
              <button
                type="button"
                className="ghost-button sidebar-support-button"
                aria-label="Abrir suporte"
                aria-haspopup="dialog"
                title={isSidebarCollapsed ? undefined : 'Relatar um problema'}
                {...sidebarTipProps('Suporte')}
                onClick={() =>
                  window.dispatchEvent(new CustomEvent(OPEN_SUPPORT_MODAL_EVENT, { detail: { view: 'form' } }))
                }
              >
                <Icon name="message" size={16} strokeWidth={1.9} aria-hidden="true" />
                <span>Suporte</span>
              </button>
            )}

            {/* Assinatura da SQ Quimica no fim da sidebar: decorativa (sem link,
                sem foco). Desktop (>= 1041px) e navy => tom dark; o drawer
                (<= 1040px) e' claro/glass => tom light (tokens seguem o tema). */}
            <SqQuimicaLogo
              variant="minusc"
              tone={isMobileViewport ? 'light' : 'dark'}
              size={32}
              label="SQ Química"
              className="sidebar-signature"
            />
          </div>
        </aside>

        <div className="main-content" inert={isMobileMenuOpen || isNotificationPanelOpen ? '' : undefined}>
          <div
            className={`mobile-nav-compact${isPageScrolled ? ' mobile-nav-compact--visible' : ''}`}
            aria-hidden="true"
            title={mobileTitle}
          >
            {mobileTitle}
          </div>
          {/* Hero navy do remake mobile. Marca/avatar so no Inicio; arte e navio
              sao decorativos (aria-hidden) e o CSS os esconde acima de 720px.
              #mobile-hero-extra recebe o que as telas portam (MobileHeroSlot). */}
          {/* F7: com o detalhe aberto a camada cobre o hero; `inert` tira "Novo
              processo" e o resto do alcance do Tab e do leitor de tela. */}
          <div
            className="mobile-page-header"
            ref={mobileHeroRef}
            inert={isProcessDetailOpen && activeProcess.viewMode === 'detail' ? '' : undefined}
          >
            <div className="mobile-page-header__inner">
              {location.pathname === '/' ? (
                <div className="mobile-page-header__brand" aria-hidden="true">
                  <ProductMark product="comex" tone="dark" size={30} />
                  <span className="mobile-page-header__wordmark">
                    <small>SQ QUÍMICA</small>
                    Portal COMEX
                  </span>
                  <span className="mobile-page-header__avatar">{mobileInitials}</span>
                </div>
              ) : null}
              {mobileEyebrow ? (
                <span className="mobile-page-header__eyebrow">{mobileEyebrow}</span>
              ) : null}
              {/* Com o detalhe do processo aberto o h1 e' o do hero do detalhe
                  (unico por pagina): o titulo da pagina vira texto simples. */}
              {isProcessDetailOpen && activeProcess.viewMode === 'detail' ? (
                <p className="mobile-page-header__title" title={mobileTitle} aria-hidden="true">{mobileTitle}</p>
              ) : (
                <h1 className="mobile-page-header__title" title={mobileTitle}>{mobileTitle}</h1>
              )}
              <div className="mobile-page-header__extra" id="mobile-hero-extra" />
            </div>
            <svg
              className="mobile-page-header__art"
              viewBox="0 0 390 230"
              preserveAspectRatio="xMaxYMax slice"
              aria-hidden="true"
              focusable="false"
            >
              <path d="M-10 196 C 120 188, 250 146, 410 58" />
              <path d="M-10 214 C 140 208, 270 170, 410 96" />
            </svg>
            <span className="mobile-page-header__ship" aria-hidden="true">
              <Icon name="ship" size={22} />
            </span>
          </div>

          <header className="topbar">
            <div className="topbar__heading">
              <button
                type="button"
                className="topbar__menu-button"
                aria-label={isMobileMenuOpen ? 'Fechar menu' : 'Abrir menu'}
                aria-expanded={isMobileMenuOpen}
                aria-controls="primary-navigation"
                onClick={() => setIsMobileMenuOpen((current) => !current)}
              >
                <span className="topbar__menu-icon" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
              </button>
              {topbarCrumb || showTopbarTitle ? (
                <div className={topbarTitleWrapClass}>
                  {topbarCrumb ? <Breadcrumb items={topbarCrumb} /> : null}
                  {showTopbarTitle ? <h2 className="topbar__title" title={meta.title}>{meta.title}</h2> : null}
                </div>
              ) : null}
            </div>
            <div className="topbar__actions">
              <button
                type="button"
                className="topbar__search"
                aria-label={`Buscar (${searchShortcut})`}
                aria-haspopup="dialog"
                onClick={() => commandPalette.setOpen(true)}
              >
                <Icon name="search-field" size={16} strokeWidth={1.9} aria-hidden="true" />
                <span className="topbar__search-text">Buscar páginas, ações ou processos</span>
                <kbd className="topbar__search-kbd">{searchShortcut}</kbd>
              </button>
              {/* Refino F2 (D6): o chip PTAX e sempre presente; sem dado cai em "--". */}
              {(
                <div className="topbar__ptax" aria-label="Cotação PTAX do dia">
                  <span className="topbar__ptax-pair">
                    <span className="topbar__ptax-label">USD</span>
                    <span className="topbar__ptax-value">{formatCurrencyRate(ptaxRates?.usd?.sell)}</span>
                  </span>
                  <span className="topbar__ptax-sep" aria-hidden="true" />
                  <span className="topbar__ptax-pair">
                    <span className="topbar__ptax-label">EUR</span>
                    <span className="topbar__ptax-value">{formatCurrencyRate(ptaxRates?.eur?.sell)}</span>
                  </span>
                </div>
              )}
              <button
                type="button"
                className="ghost-button topbar-theme-button"
                onClick={theme.cyclePreference}
                aria-label={`${themeLabel} — alternar tema`}
                title={themeLabel}
              >
                <Icon name={themeIcon} size={17} aria-hidden="true" />
              </button>
              {renderNotificationsControl()}
              {isMobileViewport ? (
                // Tablet (<=1040px): so o avatar, sem menu (comportamento anterior).
                <div className="topbar__user">
                  <div className="topbar__avatar" aria-hidden="true">
                    {getInitials(profile?.name ?? profile?.email ?? '?')}
                  </div>
                </div>
              ) : (
                <div className="topbar__user-wrap" ref={userMenuRef}>
                  <button
                    ref={userMenuTriggerRef}
                    type="button"
                    className="topbar__user"
                    aria-haspopup="menu"
                    aria-expanded={isUserMenuOpen}
                    onClick={() => setIsUserMenuOpen((current) => !current)}
                  >
                    <span className="topbar__avatar" aria-hidden="true">
                      {getInitials(profile?.name ?? profile?.email ?? '?')}
                    </span>
                    <span className="topbar__user-info">
                      <strong title={profile?.name}>{profile?.name ?? 'Usuário'}</strong>
                      {userRoleLabel ? (
                        <span className={`topbar__role-badge topbar__role-badge--${profile.role}`}>
                          {userRoleLabel}
                        </span>
                      ) : null}
                    </span>
                    <Icon name="chevron-down" size={14} strokeWidth={2} className="topbar__user-chevron" aria-hidden="true" />
                  </button>
                  {isUserMenuOpen ? (
                    <div className="topbar__user-menu" role="menu" aria-label="Menu do usuário">
                      <button
                        type="button"
                        role="menuitem"
                        className="topbar__user-menu-item"
                        onClick={() => {
                          setIsUserMenuOpen(false)
                          setIsPrefsModalOpen(true)
                        }}
                      >
                        <Icon name="settings" size={16} strokeWidth={1.9} aria-hidden="true" />
                        Preferências de notificação
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="topbar__user-menu-item"
                        onClick={() => {
                          setIsUserMenuOpen(false)
                          requestLeave(logout)
                        }}
                      >
                        <Icon name="logout-door" size={16} strokeWidth={1.9} aria-hidden="true" />
                        Sair
                      </button>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          </header>

          {!isEmailVerified ? (
            <div style={{ padding: '0 24px 16px' }}>
              <div className="detail-card detail-card--warning">
                <span className="detail-label">Confirmação pendente</span>
                <p>
                  Seu email corporativo ainda nao foi confirmado. O acesso foi mantido para nao
                  interromper a operacao, mas a conta precisa ser regularizada.
                </p>
                <div className="action-row">
                  <button
                    type="button"
                    className="ghost-button ghost-button--secondary"
                    onClick={() => requestLeave(() => navigate('/verificar-email'))}
                  >
                    Abrir confirmacao
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          <PageFade>
            <Outlet />
          </PageFade>

          <SupportButton showTrigger={false} />

          <NotificationPreferencesModal
            open={isPrefsModalOpen}
            onClose={() => setIsPrefsModalOpen(false)}
            profile={profile}
            fcm={fcm}
          />

          {isMobileLayout && isNotificationPanelMounted ? renderNotificationsPanel() : null}

          {/* F16.2 (redesign iOS): tab bar nova — Início/Chegadas/Notícias/
              Avisos/Menu. Suporte migrou pra tela Menu; o drawer não é mais
              alcançável no mobile. S11-H: pra logística o 3º item é
              Conferência (com o contador) e Notícias mora na tela Menu. */}
          <nav className="mobile-bottom-nav" aria-label="Navegação móvel">
            <NavLink
              to="/"
              end
              className={navItemClass}
              aria-label="Início"
            >
              <Icon name="house" size={22} aria-hidden="true" />
              <span className="mobile-bottom-nav__label">Início</span>
            </NavLink>

            <NavLink
              to="/processos"
              className={navItemClass}
              aria-label="Chegadas"
            >
              <Icon name="ship" size={22} aria-hidden="true" />
              <span className="mobile-bottom-nav__label">Chegadas</span>
            </NavLink>

            {isLogisticsTabBar ? (
              <NavLink
                to="/conferencia"
                className={navItemClass}
                aria-label={conferenceCount > 0 ? `Conferência, ${conferenceCount} para conferir` : 'Conferência'}
              >
                <Icon name="clipboard-check" size={22} aria-hidden="true" />
                <span className="mobile-bottom-nav__label">Conferência</span>
                {conferenceCount > 0 ? (
                  <span className="mobile-bottom-nav__badge" aria-hidden="true">
                    {formatNavBadgeCount(conferenceCount)}
                  </span>
                ) : null}
              </NavLink>
            ) : (
              <NavLink
                to="/news"
                className={navItemClass}
                aria-label="Notícias"
              >
                <Icon name="news" size={22} aria-hidden="true" />
                <span className="mobile-bottom-nav__label">Notícias</span>
              </NavLink>
            )}

            <NavLink
              to="/notifications"
              className={navItemClass}
              aria-label={
                unreadNotifications.length > 0
                  ? `Avisos, ${unreadNotifications.length} ${unreadNotifications.length === 1 ? 'não lida' : 'não lidas'}`
                  : 'Avisos'
              }
            >
              <Icon name="bell" size={22} aria-hidden="true" />
              <span className="mobile-bottom-nav__label">Avisos</span>
              {/* Fica montado depois da 1a nao lida: com 0 o CSS anima a saida
                  (escala 0) e o span guarda o ultimo numero ate la. A contagem
                  vai no nome acessivel do link (igual ao sino do topbar); o
                  badge e sempre aria-hidden para nao anunciar duas vezes. */}
              {mobileBadgeCount > 0 ? (
                <span
                  className={`mobile-bottom-nav__badge${
                    unreadNotifications.length === 0 ? ' mobile-bottom-nav__badge--gone' : ''
                  }`}
                  aria-hidden="true"
                >
                  {formatNavBadgeCount(mobileBadgeCount)}
                </span>
              ) : null}
            </NavLink>

            <NavLink
              to="/menu"
              className={navItemClass}
              aria-label={
                menuConferenceCount > 0
                  ? `Menu, ${menuConferenceCount} ${menuConferenceCount === 1 ? 'conferência' : 'conferências'} para conferir`
                  : 'Menu'
              }
            >
              <Icon name="person" size={22} aria-hidden="true" />
              <span className="mobile-bottom-nav__label">Menu</span>
              {menuConferenceCount > 0 ? (
                <span className="mobile-bottom-nav__badge" aria-hidden="true">
                  {formatNavBadgeCount(menuConferenceCount)}
                </span>
              ) : null}
            </NavLink>
          </nav>
        </div>
      </div>

      <CommandPalette
        open={commandPalette.open}
        onClose={() => commandPalette.setOpen(false)}
        commands={commandItems}
        searcher={processSearcherForPalette}
        placeholder="Buscar páginas, ações ou processos..."
      />
    </div>
  )
}
