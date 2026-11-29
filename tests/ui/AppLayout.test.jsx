// Tests do AppLayout focados no IntelliQuote admin-only (Sprint 15.8).
// Cobre:
//   - Admin: renderiza link IntelliQuote na sidebar + item no command palette (sobe Ctrl+K)
//   - User: NAO renderiza link IntelliQuote na sidebar + NAO renderiza item no command palette
//   - Logistica: NAO renderiza link IntelliQuote na sidebar
//   - Link do sidebar aponta para INTELLIQUOTE_WEB_URL (default), target=_blank, rel=noopener noreferrer
//   - Link do sidebar tem aria-label
//
// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import React from 'react'

const mockUseAuth = vi.fn()
vi.mock('../../src/hooks/useAuth', () => ({
  default: () => mockUseAuth(),
}))

vi.mock('../../src/services/notificationsRepository', () => ({
  NOTIFICATIONS_CHANGED_EVENT: 'notifications:changed',
  listNotifications: vi.fn(async () => []),
  markAllNotificationsAsRead: vi.fn(async () => {}),
  markNotificationAsRead: vi.fn(async () => {}),
}))

// Espia as flags que o AppLayout repassa a `useGlobalSearch` (o hook real continua rodando).
const mockUseGlobalSearchSpy = vi.fn()
vi.mock('../../src/hooks/useGlobalSearch', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    useGlobalSearch: (...args) => {
      mockUseGlobalSearchSpy(...args)
      return actual.useGlobalSearch(...args)
    },
  }
})

vi.mock('../../src/services/exchangeRatesRepository', () => ({
  getDailyPtaxRates: vi.fn(async () => null),
}))

// O gatilho "Suporte" do rodape abre o modal, que lista os chamados do usuario;
// sem o mock a lista bateria no Firestore real.
vi.mock('../../src/services/supportTicketsRepository', async (importOriginal) => ({
  ...(await importOriginal()),
  listMySupportTickets: vi.fn(async () => []),
}))

// S9-F: o contador da aba Conferência (badge do item "Menu") le a lista de processos e os relatórios; aqui é espiado
// (sem ler o Firestore real) e devolve o número que o teste escolher.
const mockConferenceCount = vi.fn(() => null)
vi.mock('../../src/features/processes/useCargoConferenceList', () => ({
  useCargoConferenceCount: (options) => mockConferenceCount(options),
}))

import AppLayout from '../../src/components/AppLayout.jsx'
// SupportButton (aba de suporte) usa useToast; no app real o ToastProvider
// mora no main.jsx, entao o wrapper do teste precisa dele tambem.
import { ToastProvider } from '../../src/components/Toast.jsx'
import { NotificationsProvider } from '../../src/contexts/NotificationsContext.jsx'
import NotificationsPage from '../../src/pages/NotificationsPage.jsx'
import { NOTIFICATIONS_CHANGED_EVENT, listNotifications, markAllNotificationsAsRead, markNotificationAsRead } from '../../src/services/notificationsRepository.js'
import { getDailyPtaxRates } from '../../src/services/exchangeRatesRepository.js'
import { setActiveProcess } from '../../src/utils/activeProcessContext.js'

function renderWithRole(role, { area } = {}) {
  mockUseAuth.mockReturnValue({
    profile: role
      ? { uid: `${role}-1`, name: `${role} User`, email: `${role}@sq.com`, role, area }
      : null,
    logout: vi.fn(),
    isEmailVerified: true,
  })

  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/']}>
        <NotificationsProvider>
          <Routes>
            <Route element={<AppLayout />}>
              <Route path="/" element={<div data-testid="home">Home</div>} />
            </Route>
          </Routes>
        </NotificationsProvider>
      </MemoryRouter>
    </ToastProvider>
  )
}

beforeEach(() => {
  mockUseAuth.mockReset()
  listNotifications.mockReset()
  listNotifications.mockResolvedValue([])
})

afterEach(() => {
  vi.clearAllMocks()
})

// Busca global: nome do processo (admin/logistica/tecnico/faturamento) x referencia/fornecedor
// das POs (so admin/logistica).
describe('AppLayout - flags da busca global por role', () => {
  it.each([
    ['admin', true, true],
    ['logistica', true, true],
    ['tecnico', true, false],
    ['faturamento', true, false],
    ['user', false, false],
    ['compras', false, false],
  ])('%s -> useGlobalSearch(canSeeName=%s, canSeePoDetails=%s)', (role, canSeeName, canSeePoDetails) => {
    mockUseGlobalSearchSpy.mockClear()
    renderWithRole(role)
    expect(mockUseGlobalSearchSpy).toHaveBeenCalled()
    for (const args of mockUseGlobalSearchSpy.mock.calls) {
      expect(args[0]).toBe(canSeeName)
      expect(args[1]).toBe(canSeePoDetails)
    }
  })
})

describe('AppLayout (IntelliQuote admin-only)', () => {
  it('admin: renderiza link IntelliQuote na sidebar', () => {
    renderWithRole('admin')
    const link = screen.getByLabelText(/Abrir IntelliQuote em nova aba/i)
    expect(link).toBeInTheDocument()
    expect(link.tagName).toBe('A')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('admin: link IntelliQuote usa o VITE_INTELLIQUOTE_WEB_URL padrao', () => {
    renderWithRole('admin')
    const link = screen.getByLabelText(/Abrir IntelliQuote em nova aba/i)
    expect(link.getAttribute('href')).toBe('https://intelliquote.portal-comex.com')
  })

  it('user: NAO renderiza link IntelliQuote na sidebar', () => {
    renderWithRole('user')
    expect(screen.queryByLabelText(/Abrir IntelliQuote em nova aba/i)).toBeNull()
  })

  it('logistica: NAO renderiza link IntelliQuote na sidebar', () => {
    renderWithRole('logistica')
    expect(screen.queryByLabelText(/Abrir IntelliQuote em nova aba/i)).toBeNull()
  })

  it('compras: NAO renderiza link IntelliQuote na sidebar', () => {
    renderWithRole('compras')
    expect(screen.queryByLabelText(/Abrir IntelliQuote em nova aba/i)).toBeNull()
  })

  it('unauthenticated: NAO renderiza link IntelliQuote', () => {
    renderWithRole(null)
    expect(screen.queryByLabelText(/Abrir IntelliQuote em nova aba/i)).toBeNull()
  })

  it('admin: command palette inclui IntelliQuote', async () => {
    renderWithRole('admin')

    act(() => {
      fireKeyDown('k', { ctrlKey: true })
    })

    const items = await screen.findAllByText(/IntelliQuote/i)
    // Sidebar link (sempre visivel) + command palette item (sobe Ctrl+K) = 2
    expect(items.length).toBeGreaterThanOrEqual(2)
  })

  it('user: command palette NAO inclui IntelliQuote', async () => {
    renderWithRole('user')

    act(() => {
      fireKeyDown('k', { ctrlKey: true })
    })

    // Achar pelo menos um item "Dashboard" confirma que a palette abriu
    await screen.findAllByText(/Dashboard/i)
    // IntelliQuote nao deve aparecer (sidebar nem command palette)
    expect(screen.queryAllByText(/IntelliQuote/i)).toHaveLength(0)
  })

  describe('botao "Solicitar uma cotacao" (so user da area Comercial)', () => {
    it('user + Comercial: ve o card com href de solicitacoes e nao ve o card admin', () => {
      renderWithRole('user', { area: 'Comercial' })
      const link = screen.getByLabelText(/Solicitar uma cotação no IntelliQuote/i)
      expect(link.tagName).toBe('A')
      expect(link).toHaveAttribute('href', 'https://intelliquote.portal-comex.com/solicitacoes')
      expect(link).toHaveAttribute('target', '_blank')
      expect(link).toHaveAttribute('rel', 'noopener noreferrer')
      expect(screen.queryByLabelText(/Abrir IntelliQuote em nova aba/i)).toBeNull()
    })

    it('card sem logo: nome IntelliQuote em cima + titulo, sem <img>', () => {
      renderWithRole('user', { area: 'Comercial' })
      const link = screen.getByLabelText(/Solicitar uma cotação no IntelliQuote/i)
      expect(link.querySelector('img')).toBeNull()
      expect(within(link).getByText('IntelliQuote')).toBeInTheDocument()
      expect(within(link).getByText('Solicitar uma cotação')).toBeInTheDocument()
    })

    it('user + Importacao: NAO ve o card', () => {
      renderWithRole('user', { area: 'Importação' })
      expect(screen.queryByLabelText(/Solicitar uma cotação no IntelliQuote/i)).toBeNull()
    })

    it('logistica + Comercial: NAO ve o card', () => {
      renderWithRole('logistica', { area: 'Comercial' })
      expect(screen.queryByLabelText(/Solicitar uma cotação no IntelliQuote/i)).toBeNull()
    })

    it('admin: vê só o card IntelliQuote, sem "Solicitar uma cotação"', () => {
      renderWithRole('admin')
      expect(screen.getByLabelText(/Abrir IntelliQuote em nova aba/i)).toBeInTheDocument()
      expect(screen.queryByLabelText(/Solicitar uma cotação no IntelliQuote/i)).toBeNull()
    })

    it('admin + Comercial: continua só com o card IntelliQuote', () => {
      renderWithRole('admin', { area: 'Comercial' })
      expect(screen.getByLabelText(/Abrir IntelliQuote em nova aba/i)).toBeInTheDocument()
      expect(screen.queryByLabelText(/Solicitar uma cotação no IntelliQuote/i)).toBeNull()
    })

    it('paleta: admin tem "IntelliQuote" e não tem "Solicitar uma cotação"', async () => {
      renderWithRole('admin')
      act(() => {
        fireKeyDown('k', { ctrlKey: true })
      })
      expect(await screen.findByRole('option', { name: /IntelliQuote/i })).toBeInTheDocument()
      expect(screen.queryByRole('option', { name: /Solicitar uma cotação/i })).toBeNull()
    })

    it('paleta: user + Comercial tem "Solicitar uma cotação" e não tem "IntelliQuote (suite SQ)"', async () => {
      renderWithRole('user', { area: 'Comercial' })
      act(() => {
        fireKeyDown('k', { ctrlKey: true })
      })
      expect(await screen.findByRole('option', { name: /Solicitar uma cotação/i })).toBeInTheDocument()
      expect(screen.queryByRole('option', { name: /IntelliQuote \(suite SQ\)/i })).toBeNull()
    })

    it('paleta: user + Comercial abre a URL de solicitacoes em nova aba', async () => {
      const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
      try {
        renderWithRole('user', { area: 'Comercial' })
        act(() => {
          fireKeyDown('k', { ctrlKey: true })
        })
        const option = await screen.findByRole('option', { name: /Solicitar uma cotação/i })
        const user = userEvent.setup()
        await user.click(option)
        expect(openSpy).toHaveBeenCalledWith('https://intelliquote.portal-comex.com/solicitacoes', '_blank', 'noopener,noreferrer')
      } finally {
        openSpy.mockRestore()
      }
    })
  })

  describe('tab bar do redesign iOS (F16.2)', () => {
    function bottomNav(container) {
      return within(container.querySelector('.mobile-bottom-nav'))
    }

    it.each(['user', 'admin'])('%s: tem os 5 itens: Início, Chegadas, Notícias, Avisos e Menu', (role) => {
      const { container } = renderWithRole(role)
      const nav = bottomNav(container)

      expect(nav.getByRole('link', { name: 'Início' })).toHaveAttribute('href', '/')
      expect(nav.getByRole('link', { name: 'Chegadas' })).toHaveAttribute('href', '/processos')
      expect(nav.getByRole('link', { name: 'Notícias' })).toHaveAttribute('href', '/news')
      expect(nav.getByRole('link', { name: 'Avisos' })).toHaveAttribute('href', '/notifications')
      expect(nav.getByRole('link', { name: 'Menu' })).toHaveAttribute('href', '/menu')
      expect(nav.queryByRole('link', { name: /Conferência/ })).not.toBeInTheDocument()
    })

    // S11-H: pra logística a Conferência entra no lugar de Notícias (mesma posição, 3ª); Notícias vai pro Menu.
    it('logística: Início, Chegadas, Conferência, Avisos e Menu (sem Notícias na barra)', () => {
      const { container } = renderWithRole('logistica')
      const nav = bottomNav(container)

      expect(nav.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
        '/',
        '/processos',
        '/conferencia',
        '/notifications',
        '/menu',
      ])
      expect(nav.getByRole('link', { name: 'Início' })).toHaveAttribute('href', '/')
      expect(nav.getByRole('link', { name: 'Chegadas' })).toHaveAttribute('href', '/processos')
      expect(nav.getByRole('link', { name: 'Conferência' })).toHaveAttribute('href', '/conferencia')
      expect(nav.getByRole('link', { name: 'Avisos' })).toHaveAttribute('href', '/notifications')
      expect(nav.getByRole('link', { name: 'Menu' })).toHaveAttribute('href', '/menu')
      expect(nav.queryByRole('link', { name: 'Notícias' })).not.toBeInTheDocument()
    })

    it('não tem mais Suporte nem toggle de drawer (migraram pra tela Menu)', () => {
      const { container } = renderWithRole('user')
      const nav = bottomNav(container)

      expect(nav.queryByRole('button', { name: 'Abrir suporte' })).not.toBeInTheDocument()
      expect(nav.queryByRole('button', { name: 'Abrir menu' })).not.toBeInTheDocument()
    })
  })

  // Regressao (auditoria F14, 2026-07-16): ao abrir as notificacoes, o painel
  // (e o backdrop) deve renderizar UMA unica vez. O C-series mobile passou a
  // renderizar um painel standalone (bottom-sheet) alem do painel ancorado no
  // topbar, duplicando painel + backdrop no desktop. Fix: gate por
  // isMobileLayout (<=720px) — topbar no desktop, standalone no mobile.
  describe('painel de notificacoes: renderiza uma vez por viewport', () => {
    it('desktop (>720px): 1 painel + 1 backdrop', () => {
      const { container } = renderWithRole('admin')
      act(() => {
        screen.getAllByLabelText('Notificações')[0].click()
      })
      expect(container.querySelectorAll('.notifications__panel')).toHaveLength(1)
      expect(container.querySelectorAll('.notifications-backdrop')).toHaveLength(1)
    })

    it('mobile (<=720px): 1 painel + 1 backdrop', () => {
      const originalMatchMedia = window.matchMedia
      window.matchMedia = (query) => ({
        matches: /max-width:\s*720px/.test(query),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })
      try {
        const { container } = renderWithRole('admin')
        act(() => {
          screen.getAllByLabelText('Notificações')[0].click()
        })
        expect(container.querySelectorAll('.notifications__panel')).toHaveLength(1)
        expect(container.querySelectorAll('.notifications-backdrop')).toHaveLength(1)
      } finally {
        window.matchMedia = originalMatchMedia
      }
    })
  })

  // UX-2: drawer acessivel (role=dialog, foco, Esc) + estado de erro +
  // regressao do polling que resetava o foco a cada 10s.
  describe('UX-2: drawer e NotificationsPage', () => {
    it('painel tem role="dialog" com nome "Central de notificações"', () => {
      renderWithRole('admin')
      act(() => {
        screen.getAllByLabelText('Notificações')[0].click()
      })
      const dialog = screen.getByRole('dialog', { name: 'Central de notificações' })
      expect(dialog).toBeInTheDocument()
    })

    it('foco entra no painel ao abrir e Esc devolve o foco ao sino', async () => {
      renderWithRole('admin')
      const bell = screen.getAllByLabelText('Notificações')[0]
      const user = userEvent.setup()
      await user.click(bell)

      await waitFor(() => {
        const dialog = screen.getByRole('dialog', { name: 'Central de notificações' })
        expect(dialog.contains(document.activeElement)).toBe(true)
      })

      await user.keyboard('{Escape}')

      await waitFor(() => {
        expect(document.activeElement).toBe(bell)
      })
    })

    it('regressao do polling: evento de mudanca de notificacoes nao rouba o foco do filtro', async () => {
      renderWithRole('admin')
      const bell = screen.getAllByLabelText('Notificações')[0]
      const user = userEvent.setup()
      await user.click(bell)

      // Refino F2: o select virou a faixa de pilulas (role=tablist).
      const filterPill = await screen.findByRole('tab', { name: 'Coleta' })
      // Espera o auto-foco inicial do useFocusTrap (30ms) assentar antes de
      // mover o foco manualmente — senão o timeout pendente rouba o foco
      // de volta e o teste não isola a regressão do polling.
      await waitFor(() => {
        const dialog = screen.getByRole('dialog', { name: 'Central de notificações' })
        expect(dialog.contains(document.activeElement)).toBe(true)
      })
      filterPill.focus()
      expect(document.activeElement).toBe(filterPill)

      act(() => {
        window.dispatchEvent(
          new CustomEvent(NOTIFICATIONS_CHANGED_EVENT, { detail: { recipientUserIds: [] } })
        )
      })

      await new Promise((resolve) => setTimeout(resolve, 40))

      expect(document.activeElement).toBe(filterPill)
    })

    // F18b-1 (B4): filtro "Documentos" no drawer, depois de "Alertas". Refino
    // F2 (D18): pilulas em rolagem horizontal com as 10 categorias.
    it('drawer: pilulas de filtro com as 10 categorias, incluindo "Documentos" depois de "Alertas"', async () => {
      renderWithRole('admin')
      const bell = screen.getAllByLabelText('Notificações')[0]
      const user = userEvent.setup()
      await user.click(bell)

      const tablist = await screen.findByRole('tablist', { name: 'Filtrar notificações por categoria' })
      const labels = within(tablist)
        .getAllByRole('tab')
        .map((tab) => tab.textContent)
      expect(labels).toHaveLength(10)
      expect(labels[0]).toBe('Todas')
      expect(labels.indexOf('Documentos')).toBe(labels.indexOf('Alertas') + 1)
      expect(within(tablist).getByRole('tab', { name: 'Todas' })).toHaveAttribute('aria-selected', 'true')
      expect(within(tablist).getByRole('tab', { name: 'Documentos' })).toHaveAttribute('aria-selected', 'false')
    })

    it('erro no drawer: alerta "Não foi possível carregar as notificações" e retry limpa', async () => {
      listNotifications.mockRejectedValueOnce(new Error('x'))
      renderWithRole('admin')
      const bell = screen.getAllByLabelText('Notificações')[0]
      const user = userEvent.setup()
      await user.click(bell)

      expect(await screen.findByText(/Não foi possível carregar as notificações/i)).toBeInTheDocument()
      expect(screen.queryByText(/Nenhuma notificação/i)).not.toBeInTheDocument()

      listNotifications.mockResolvedValueOnce([])
      const retryButton = screen.getByRole('button', { name: /Tentar novamente/i })
      await user.click(retryButton)

      expect(await screen.findByText(/Nenhuma notificação/i)).toBeInTheDocument()
    })

    it('NotificationsPage: erro mostra alerta + retry recupera', async () => {
      listNotifications.mockRejectedValueOnce(new Error('x'))
      mockUseAuth.mockReturnValue({
        profile: { uid: 'admin-1', name: 'admin User', email: 'admin@sq.com', role: 'admin' },
        logout: vi.fn(),
        isEmailVerified: true,
      })

      render(
        <MemoryRouter>
          <NotificationsProvider>
            <NotificationsPage />
          </NotificationsProvider>
        </MemoryRouter>
      )

      expect(await screen.findByText(/Não foi possível carregar as notificações/i)).toBeInTheDocument()

      listNotifications.mockResolvedValueOnce([])
      const retryButton = screen.getByRole('button', { name: /Tentar novamente/i })
      const user = userEvent.setup()
      await user.click(retryButton)

      expect(await screen.findByText(/Nenhuma notificação/i)).toBeInTheDocument()
    })
  })
})

// Mobile: o large title das sub-abas do Admin e' o nome da secao e o eyebrow
// vira "Admin" (elementos mobile-only, escondidos no desktop via CSS).
describe('AppLayout (large title mobile no Admin)', () => {
  function renderAt(path) {
    mockUseAuth.mockReturnValue({
      profile: { uid: 'admin-1', name: 'admin User', email: 'admin@sq.com', role: 'admin' },
      logout: vi.fn(),
      isEmailVerified: true,
    })
    return render(
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <NotificationsProvider>
            <Routes>
              <Route element={<AppLayout />}>
                <Route path="*" element={<div data-testid="page">Pagina</div>} />
              </Route>
            </Routes>
          </NotificationsProvider>
        </MemoryRouter>
      </ToastProvider>
    )
  }

  it('/admin/previsoes: h1 "Previsões" com eyebrow "Admin"', () => {
    const { container } = renderAt('/admin/previsoes')
    expect(container.querySelector('.mobile-page-header__title').textContent).toBe('Previsões')
    expect(container.querySelector('.mobile-page-header__eyebrow').textContent).toBe('Admin')
  })

  it('/admin (raiz): continua "Admin" no large title', () => {
    const { container } = renderAt('/admin')
    expect(container.querySelector('.mobile-page-header__title').textContent).toBe('Admin')
  })

  // Remake mobile F6: o hero de Avisos/Noticias/Menu segue o mock (eyebrow + titulo).
  it.each([
    ['/notifications', 'Avisos', 'Central de notificações'],
    ['/news', 'Notícias', 'Comunicados da operação'],
    ['/menu', 'Menu', 'Conta e ajustes'],
  ])('%s: h1 "%s" com eyebrow "%s"', (route, title, eyebrow) => {
    const { container } = renderAt(route)
    expect(container.querySelector('h1.mobile-page-header__title').textContent).toBe(title)
    expect(container.querySelector('.mobile-page-header__eyebrow').textContent).toBe(eyebrow)
  })
})

// Remake mobile F5: com o detalhe de um processo aberto o hero e' o do detalhe.
// O eyebrow "Central de chegadas" (que valia para todo /processos) some e o
// titulo oculto da pagina deixa de ser h1 (o h1 do processo e' o do hero).
describe('AppLayout (header oculto com o detalhe do processo aberto)', () => {
  function renderProcessos() {
    mockUseAuth.mockReturnValue({
      profile: { uid: 'admin-1', name: 'admin User', email: 'admin@sq.com', role: 'admin' },
      logout: vi.fn(),
      isEmailVerified: true,
    })
    return render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/processos']}>
          <NotificationsProvider>
            <Routes>
              <Route element={<AppLayout />}>
                <Route path="*" element={<div data-testid="page">Pagina</div>} />
              </Route>
            </Routes>
          </NotificationsProvider>
        </MemoryRouter>
      </ToastProvider>
    )
  }

  afterEach(() => {
    act(() => setActiveProcess(null))
  })

  it('lista: eyebrow "Central de chegadas" e h1 "Chegadas"', () => {
    const { container } = renderProcessos()
    expect(container.querySelector('.mobile-page-header__eyebrow').textContent).toBe('Central de chegadas')
    expect(container.querySelector('h1.mobile-page-header__title').textContent).toBe('Chegadas')
  })

  it('detalhe aberto: sem eyebrow e o titulo da pagina vira texto simples (h1 so no hero do detalhe); volta com a lista', () => {
    const { container } = renderProcessos()
    act(() =>
      setActiveProcess({ id: 'p-1', name: 'Resina', category: 'FCL', processNumber: '1', viewMode: 'detail' })
    )
    expect(container.querySelector('.mobile-page-header__eyebrow')).toBeNull()
    expect(container.querySelector('h1.mobile-page-header__title')).toBeNull()
    expect(container.querySelector('p.mobile-page-header__title').textContent).toBe('Chegadas')
    // oculto por clip mas ainda lido por leitor de tela: aria-hidden evita repetir o h1 do hero
    expect(container.querySelector('p.mobile-page-header__title')).toHaveAttribute('aria-hidden', 'true')

    act(() => setActiveProcess({ id: 'p-1', name: 'Resina', category: 'FCL', processNumber: '1', viewMode: 'list' }))
    expect(container.querySelector('.mobile-page-header__eyebrow').textContent).toBe('Central de chegadas')
    expect(container.querySelector('h1.mobile-page-header__title')).not.toBeNull()
  })

  it('F7: com o detalhe aberto o hero (e o "Novo processo" portado nele) fica inert; volta ao normal com a lista', () => {
    const { container } = renderProcessos()
    const header = container.querySelector('.mobile-page-header')
    expect(header).not.toHaveAttribute('inert')
    act(() =>
      setActiveProcess({ id: 'p-1', name: 'Resina', category: 'FCL', processNumber: '1', viewMode: 'detail' })
    )
    expect(header).toHaveAttribute('inert')
    act(() => setActiveProcess({ id: 'p-1', name: 'Resina', category: 'FCL', processNumber: '1', viewMode: 'list' }))
    expect(header).not.toHaveAttribute('inert')
    // Edicao nao cobre o hero com camada: continua acessivel.
    act(() =>
      setActiveProcess({ id: 'p-1', name: 'Resina', category: 'FCL', processNumber: '1', viewMode: 'edit' })
    )
    expect(header).not.toHaveAttribute('inert')
  })

  it('edicao (formulario): sem eyebrow, mas o titulo continua h1 (so o detalhe cede o h1 ao hero)', () => {
    const { container } = renderProcessos()
    act(() =>
      setActiveProcess({ id: 'p-1', name: 'Resina', category: 'FCL', processNumber: '1', viewMode: 'edit' })
    )
    expect(container.querySelector('.mobile-page-header__eyebrow')).toBeNull()
    expect(container.querySelector('h1.mobile-page-header__title')).not.toBeNull()
  })
})

// Tablet (721-1040px): a sidebar e' um drawer (off-canvas via CSS em
// mobile-redesign.css). O JS do AppLayout ja' serve toda a faixa: botao do
// topbar, backdrop, Esc (focus trap) e fechar ao crescer acima de 1040px.
describe('AppLayout (drawer da sidebar no tablet)', () => {
  const originalMatchMedia = window.matchMedia
  let listeners

  // `reducedMotion` liga so' a media `prefers-reduced-motion: reduce`.
  function stubTablet({ reducedMotion = false } = {}) {
    listeners = []
    window.matchMedia = (query) => ({
      matches:
        /max-width:\s*1040px/.test(query) ||
        (reducedMotion && /prefers-reduced-motion:\s*reduce/.test(query)),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: (type, handler) => {
        if (type === 'change') listeners.push({ query, handler })
      },
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })
  }

  afterEach(() => {
    window.matchMedia = originalMatchMedia
  })

  function openMenu(container) {
    act(() => {
      container.querySelector('.topbar__menu-button').click()
    })
  }

  it('fechado: sem backdrop, sidebar sem a classe aberta e botao "Abrir menu" no topbar', () => {
    stubTablet()
    const { container } = renderWithRole('admin')
    const button = container.querySelector('.topbar__menu-button')
    expect(button).toHaveAttribute('aria-label', 'Abrir menu')
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(container.querySelector('.sidebar')).not.toHaveClass('sidebar--mobile-open')
    expect(container.querySelector('.sidebar-backdrop')).toBeNull()
    expect(container.querySelector('.main-content')).not.toHaveAttribute('inert')
  })

  it('botao abre (sidebar aberta + backdrop + conteudo inert) e fecha de novo', () => {
    stubTablet()
    const { container } = renderWithRole('admin')
    openMenu(container)
    expect(container.querySelector('.sidebar')).toHaveClass('sidebar--mobile-open')
    expect(container.querySelector('.sidebar-backdrop')).not.toBeNull()
    expect(container.querySelector('.main-content')).toHaveAttribute('inert')
    expect(container.querySelector('.topbar__menu-button')).toHaveAttribute('aria-label', 'Fechar menu')

    openMenu(container)
    expect(container.querySelector('.sidebar')).not.toHaveClass('sidebar--mobile-open')
  })

  it('toque no backdrop fecha o menu', () => {
    stubTablet()
    const { container } = renderWithRole('admin')
    openMenu(container)
    act(() => {
      container.querySelector('.sidebar-backdrop').click()
    })
    expect(container.querySelector('.sidebar')).not.toHaveClass('sidebar--mobile-open')
    expect(container.querySelector('.sidebar-backdrop')).toHaveClass('sidebar-backdrop--closing')
  })

  it('Esc fecha o menu', () => {
    stubTablet()
    const { container } = renderWithRole('admin')
    openMenu(container)
    expect(container.querySelector('.sidebar')).toHaveClass('sidebar--mobile-open')
    act(() => {
      fireKeyDown('Escape')
    })
    expect(container.querySelector('.sidebar')).not.toHaveClass('sidebar--mobile-open')
  })

  it('crescer acima de 1040px com o menu aberto fecha o menu (nada fica inert)', () => {
    stubTablet()
    const { container } = renderWithRole('admin')
    openMenu(container)
    expect(container.querySelector('.main-content')).toHaveAttribute('inert')
    act(() => {
      listeners
        .filter((entry) => /max-width:\s*1040px/.test(entry.query))
        .forEach((entry) => entry.handler({ matches: false }))
    })
    expect(container.querySelector('.sidebar')).not.toHaveClass('sidebar--mobile-open')
    expect(container.querySelector('.main-content')).not.toHaveAttribute('inert')
  })

  // Movimento reduzido: o CSS tira as animacoes, mas o fechamento sempre foi
  // por TIMER no JS (nada escuta animationend/transitionend). O jsdom nunca
  // dispara esses eventos, entao estes testes quebram se alguem amarrar o
  // fechamento a eles (backdrop preso / conteudo inert para sempre).
  it('reduced motion: fechar pelo backdrop conclui por timer, sem animationend (backdrop desmonta e nada fica inert)', async () => {
    stubTablet({ reducedMotion: true })
    const { container } = renderWithRole('admin')
    openMenu(container)
    expect(container.querySelector('.main-content')).toHaveAttribute('inert')

    act(() => {
      container.querySelector('.sidebar-backdrop').click()
    })
    expect(container.querySelector('.sidebar')).not.toHaveClass('sidebar--mobile-open')
    expect(container.querySelector('.main-content')).not.toHaveAttribute('inert')
    expect(container.querySelector('.sidebar-backdrop')).toHaveClass('sidebar-backdrop--closing')

    await waitFor(() => {
      expect(container.querySelector('.sidebar-backdrop')).toBeNull()
    })
    expect(container.querySelector('.main-content')).not.toHaveAttribute('inert')
  })

  it('reduced motion: central de notificacoes fecha por timer (painel e backdrop desmontam, nada fica inert)', async () => {
    stubTablet({ reducedMotion: true })
    const { container } = renderWithRole('admin')
    act(() => {
      screen.getAllByLabelText('Notificações')[0].click()
    })
    // O painel abre no requestAnimationFrame: so' entao o conteudo fica inert.
    await waitFor(() => {
      expect(container.querySelector('.main-content')).toHaveAttribute('inert')
    })
    expect(container.querySelector('.notifications__panel')).not.toBeNull()
    // O Escape e' escutado pelo useFocusTrap, registrado num useEffect passivo
    // (que tambem agenda o auto-foco de 30ms). O inert aparece no commit, ANTES
    // desse efeito: sem esperar o foco entrar no painel, o Escape pode ser
    // disparado sem listener e se perder.
    await waitFor(() => {
      expect(container.querySelector('.notifications__panel').contains(document.activeElement)).toBe(true)
    })

    act(() => {
      fireKeyDown('Escape')
    })
    await waitFor(() => {
      expect(container.querySelector('.main-content')).not.toHaveAttribute('inert')
    })
    await waitFor(() => {
      expect(container.querySelector('.notifications__panel')).toBeNull()
      expect(container.querySelector('.notifications-backdrop')).toBeNull()
    })
  })
})

function fireKeyDown(key, init = {}) {
  document.dispatchEvent(
    new KeyboardEvent('keydown', { key, ...init, bubbles: true, cancelable: true })
  )
}

// ---------------------------------------------------------------------------
// Refino visual F2 (shell): sidebar, topbar, gaveta, paleta. Valores de CSS
// ficam em tests/unit/refinoVisual.test.js; aqui o markup e o comportamento.
// ---------------------------------------------------------------------------
describe('AppLayout shell F2 (refino visual)', () => {
  const originalMatchMedia = window.matchMedia

  // Estado limpo por teste: mocks do repositorio e localStorage (DND, PTAX, tema).
  beforeEach(() => {
    window.localStorage.clear()
    markAllNotificationsAsRead.mockClear()
    markNotificationAsRead.mockReset()
    markNotificationAsRead.mockResolvedValue(undefined)
    getDailyPtaxRates.mockReset()
    getDailyPtaxRates.mockResolvedValue(null)
  })

  afterEach(() => {
    window.matchMedia = originalMatchMedia
    setActiveProcess(null)
  })

  function LocationProbe() {
    const location = useLocation()
    return <div data-testid="probe">{`${location.pathname}|${JSON.stringify(location.state)}`}</div>
  }

  function renderAt(path, { role = 'admin', name = `${role} User`, area } = {}) {
    const logout = vi.fn()
    mockUseAuth.mockReturnValue({
      profile: { uid: `${role}-1`, name, email: `${role}@sq.com`, role, area },
      logout,
      isEmailVerified: true,
    })
    const utils = render(
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <NotificationsProvider>
            <Routes>
              <Route element={<AppLayout />}>
                <Route path="*" element={<LocationProbe />} />
              </Route>
            </Routes>
          </NotificationsProvider>
        </MemoryRouter>
      </ToastProvider>
    )
    return { ...utils, logout }
  }

  function stubTablet() {
    window.matchMedia = (query) => ({
      matches: /max-width:\s*1040px/.test(query),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })
  }

  const notification = (overrides) => ({
    id: 'n-1',
    type: 'process_question_created',
    title: 'Nova dúvida',
    body: 'Alguém perguntou sobre o ETA.',
    processId: 'p-1',
    isRead: false,
    createdAt: new Date(Date.now() - 8 * 60000).toISOString(),
    ...overrides,
  })

  describe('sidebar', () => {
    it('ordem Dashboard, Chegadas, Notícias, Admin (admin) e sem item de Notificações', () => {
      const { container } = renderAt('/')
      const links = within(container.querySelector('#primary-navigation')).getAllByRole('link')
      expect(links.map((link) => link.querySelector('strong').textContent)).toEqual([
        'Dashboard',
        'Chegadas',
        'Notícias',
        'Admin',
      ])
      expect(links.map((link) => link.getAttribute('href'))).toEqual(['/', '/processos', '/news', '/admin'])
      expect(within(container.querySelector('#primary-navigation')).queryByText(/Notificações/)).toBeNull()
    })

    it('user: sem o item Admin', () => {
      const { container } = renderAt('/', { role: 'user' })
      const labels = within(container.querySelector('#primary-navigation'))
        .getAllByRole('link')
        .map((link) => link.querySelector('strong').textContent)
      expect(labels).toEqual(['Dashboard', 'Chegadas', 'Notícias'])
    })

    it('cabeçalho: marca de produto COMEX (tom dark, 40px) + h1 "Portal COMEX"', () => {
      const { container } = renderAt('/')
      const mark = container.querySelector('.sidebar .brand .brand-mark')
      expect(mark).toHaveClass('brand-mark--comex', 'brand-mark--dark')
      expect(mark).toHaveAttribute('width', '40')
      expect(mark).toHaveAttribute('aria-hidden', 'true')
      expect(screen.getByRole('heading', { level: 1, name: 'Portal COMEX' })).toBeInTheDocument()
    })

    it('nav ativa: dois glifos por item (tablet + mock) e descrição no DOM', () => {
      const { container } = renderAt('/processos')
      const active = container.querySelector('.nav__link--active')
      expect(active).toHaveAttribute('href', '/processos')
      expect(active.querySelector('.icon--tablet')).not.toBeNull()
      expect(active.querySelector('.icon--desk')).not.toBeNull()
      expect(active.querySelector('p')).toHaveTextContent('Fila de chegadas')
    })

    it('admin: card IntelliQuote com marca IQ (dark, 36px), "Abrir cotações" e aria-label preservado', () => {
      renderAt('/')
      const link = screen.getByLabelText(/Abrir IntelliQuote em nova aba/i)
      const mark = link.querySelector('.brand-mark')
      expect(mark).toHaveClass('brand-mark--iq', 'brand-mark--dark')
      expect(mark).toHaveAttribute('width', '36')
      expect(within(link).getByText('IntelliQuote')).toBeInTheDocument()
      expect(within(link).getByText('Abrir cotações')).toBeInTheDocument()
    })

    it('user Comercial: card "Solicitar uma cotação" continua sem marca (D4)', () => {
      renderAt('/', { role: 'user', area: 'Comercial' })
      const link = screen.getByLabelText(/Solicitar uma cotação no IntelliQuote/i)
      expect(link.querySelector('.brand-mark')).toBeNull()
      expect(link.querySelector('img')).toBeNull()
    })

    it('rodapé desktop: Tema + Suporte, SEM Sair (Sair fica no menu do usuário e no Ctrl K)', () => {
      const { container } = renderAt('/')
      const foot = within(container.querySelector('.sidebar__foot'))
      expect(foot.getByRole('button', { name: /Tema: automático/ })).toBeInTheDocument()
      expect(foot.getByRole('button', { name: 'Abrir suporte' })).toHaveClass('sidebar-support-button')
      expect(foot.getByRole('button', { name: 'Abrir suporte' })).toHaveTextContent('Suporte')
      expect(foot.queryByRole('button', { name: 'Sair' })).toBeNull()
      expect(container.querySelector('.sidebar-logout-button')).toBeNull()
    })

    it('rodapé desktop: "Abrir suporte" abre o formulário e o FAB flutuante não existe', async () => {
      const { container } = renderAt('/')
      const user = userEvent.setup()
      expect(container.querySelector('.support-fab')).toBeNull()
      await user.click(within(container.querySelector('.sidebar__foot')).getByRole('button', { name: 'Abrir suporte' }))
      const dialog = await screen.findByRole('dialog')
      expect(within(dialog).getByLabelText('O que aconteceu?')).toBeInTheDocument()
    })

    it('tablet: o rodapé mantém "Sair" (encerra a sessão) e não tem "Abrir suporte"', async () => {
      stubTablet()
      const { container, logout } = renderAt('/')
      const user = userEvent.setup()
      const foot = within(container.querySelector('.sidebar__foot'))
      expect(foot.queryByRole('button', { name: 'Abrir suporte' })).toBeNull()
      await user.click(foot.getByRole('button', { name: 'Sair' }))
      expect(logout).toHaveBeenCalledTimes(1)
    })

    describe('assinatura SQ Química no fim da sidebar', () => {
      const isAfter = (reference, node) =>
        Boolean(reference.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)

      it('desktop: logo (tom dark, 32px) logo abaixo de "Suporte", como último item do rodapé', () => {
        const { container } = renderAt('/')
        const foot = container.querySelector('.sidebar__foot')
        const support = within(foot).getByRole('button', { name: 'Abrir suporte' })
        const logo = within(foot).getByRole('img', { name: 'SQ Química' })
        expect(logo).toHaveClass('sq-logo', 'sq-logo--minusc', 'sq-logo--dark', 'sidebar-signature')
        expect(logo.querySelector('svg')).toHaveAttribute('width', '32')
        expect(logo.style.getPropertyValue('--sq-logo-font')).toBe('13px')
        expect(logo.style.getPropertyValue('--sq-logo-gap')).toBe('6px')
        expect(logo.style.getPropertyValue('--sq-logo-word-gap')).toBe('4px')
        expect(isAfter(support, logo)).toBe(true)
        expect(foot.lastElementChild).toBe(logo)
        expect(logo).toHaveTextContent(/sqs*química/)
      })

      it('decorativa: sem link, sem botão e sem tab stop (nada focável dentro nem tabindex)', () => {
        const { container } = renderAt('/')
        const logo = within(container.querySelector('.sidebar__foot')).getByRole('img', { name: 'SQ Química' })
        expect(logo.closest('a, button')).toBeNull()
        expect(logo.querySelector('a, button, input, select, textarea, [tabindex]')).toBeNull()
        expect(logo).not.toHaveAttribute('tabindex')
        expect(logo.querySelector('svg')).toHaveAttribute('focusable', 'false')
        expect(logo.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
      })

      it('não adiciona tab stop ao rodapé: só IntelliQuote, Tema e Suporte (admin)', () => {
        const { container } = renderAt('/')
        const stops = container.querySelectorAll(
          '.sidebar__foot a[href], .sidebar__foot button, .sidebar__foot [tabindex]'
        )
        expect(stops).toHaveLength(3)
      })

      it('tablet/mobile (<=1040px): logo abaixo de "Sair", tom light (drawer claro), mesmo componente', () => {
        stubTablet()
        const { container } = renderAt('/')
        const foot = container.querySelector('.sidebar__foot')
        const logout = within(foot).getByRole('button', { name: 'Sair' })
        const logo = within(foot).getByRole('img', { name: 'SQ Química' })
        expect(logo).toHaveClass('sq-logo', 'sq-logo--minusc', 'sq-logo--light', 'sidebar-signature')
        expect(logo).not.toHaveClass('sq-logo--dark')
        expect(isAfter(logout, logo)).toBe(true)
        expect(foot.lastElementChild).toBe(logo)
      })

      it('aparece também para o usuário comum (não depende de papel)', () => {
        const { container } = renderAt('/', { role: 'user' })
        expect(within(container.querySelector('.sidebar__foot')).getByRole('img', { name: 'SQ Química' })).toBeInTheDocument()
      })
    })
  })

  describe('topbar', () => {
    it('título + breadcrumb ACIMA do título no Admin (os dois visíveis)', () => {
      const { container } = renderAt('/admin/usuarios')
      const wrap = container.querySelector('.topbar__title-wrap')
      expect(wrap).toHaveClass('topbar__title-wrap--crumb')
      const crumb = within(wrap).getByRole('navigation', { name: 'Breadcrumb' })
      expect(crumb).toHaveTextContent('Admin')
      expect(crumb).toHaveTextContent('Usuários')
      expect(within(wrap).getByRole('heading', { level: 2, name: 'Centro Administrativo' })).toBeInTheDocument()
      // crumb vem antes do titulo no DOM
      expect(crumb.compareDocumentPosition(wrap.querySelector('.topbar__title'))).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING
      )
    })

    it('breadcrumb de Previsões usa o rótulo do mock ("Previsões")', () => {
      const { container } = renderAt('/admin/previsoes')
      expect(container.querySelector('.topbar .breadcrumb__current')).toHaveTextContent('Previsões')
    })

    it('A2: /news e /notifications não repetem o título na topbar do desktop', () => {
      for (const path of ['/news', '/notifications']) {
        const { container, unmount } = renderAt(path)
        expect(container.querySelector('.topbar__title')).toBeNull()
        expect(container.querySelector('.topbar__title-wrap')).toBeNull()
        unmount()
      }
    })

    it('A2: no tablet /news e /notifications mantêm o título; "/" e Admin seguem com título no desktop', () => {
      stubTablet()
      const tablet = renderAt('/news')
      expect(tablet.container.querySelector('.topbar__title')).toHaveTextContent('Notícias')
      tablet.unmount()
      const tabletNotif = renderAt('/notifications')
      expect(tabletNotif.container.querySelector('.topbar__title')).toHaveTextContent('Central de Notificações')
      tabletNotif.unmount()
      window.matchMedia = originalMatchMedia
      const home = renderAt('/')
      expect(home.container.querySelector('.topbar__title')).toHaveTextContent('Dashboard operacional')
      home.unmount()
      const admin = renderAt('/admin/usuarios')
      expect(admin.container.querySelector('.topbar__title')).toHaveTextContent('Centro Administrativo')
      expect(admin.container.querySelector('.topbar .breadcrumb')).not.toBeNull()
    })

    it('sem crumb nas páginas simples (só o título)', () => {
      const { container } = renderAt('/')
      expect(container.querySelector('.topbar .breadcrumb')).toBeNull()
      expect(container.querySelector('.topbar__title')).toHaveTextContent('Dashboard operacional')
    })

    it('detalhe do processo: crumb "Chegadas › <nome>" (admin vê o nome)', () => {
      const { container } = renderAt('/processos')
      expect(container.querySelector('.topbar .breadcrumb')).toBeNull()
      act(() => {
        setActiveProcess({
          id: 'p-1',
          name: 'Resina epóxi líquida',
          processNumber: '4500127710',
          category: 'FCL',
          viewMode: 'detail',
        })
      })
      const crumb = container.querySelector('.topbar .breadcrumb')
      expect(crumb).toHaveTextContent('Chegadas')
      expect(crumb).toHaveTextContent('Resina epóxi líquida')
      expect(container.querySelector('.topbar__title-wrap')).toHaveClass('topbar__title-wrap--process-crumb')
      // volta para a lista: o crumb some
      act(() => {
        setActiveProcess({ id: 'p-1', name: 'Resina epóxi líquida', category: 'FCL', viewMode: 'list' })
      })
      expect(container.querySelector('.topbar .breadcrumb')).toBeNull()
    })

    it('detalhe do processo: máscara de nome preservada (user vê "PO: …" em categoria restrita)', () => {
      const { container } = renderAt('/processos', { role: 'user' })
      act(() => {
        setActiveProcess({
          id: 'p-2',
          name: 'Nome que o user não pode ver',
          processNumber: '4500127710',
          category: 'FCL',
          viewMode: 'detail',
        })
      })
      const crumb = container.querySelector('.topbar .breadcrumb')
      expect(crumb).toHaveTextContent('PO: 4500127710')
      expect(crumb).not.toHaveTextContent('Nome que o user não pode ver')
    })

    it('busca: botão "Buscar (Ctrl K)" com atalho e abre a paleta', async () => {
      const { container } = renderAt('/')
      const button = screen.getByRole('button', { name: 'Buscar (Ctrl K)' })
      expect(button).toHaveClass('topbar__search')
      expect(within(button).getByText('Buscar páginas, ações ou processos')).toBeInTheDocument()
      expect(container.querySelector('.topbar__search-kbd')).toHaveTextContent('Ctrl K')
      const user = userEvent.setup()
      await user.click(button)
      expect(await screen.findByRole('dialog', { name: 'Paleta de comandos' })).toBeInTheDocument()
    })

    it('PTAX: USD | EUR com 4 casas e SEM "R$" (D6)', async () => {
      getDailyPtaxRates.mockResolvedValue({ usd: { sell: 5.4127 }, eur: { sell: 6.1234 } })
      const { container } = renderAt('/')
      // O chip e SEMPRE renderizado (com "--" sem dado): esperar so' o elemento
      // resolveria antes da promise do mock. Espera o VALOR de cada moeda.
      await waitFor(() => {
        expect(container.querySelector('.topbar__ptax')).toHaveTextContent('5,4127')
        expect(container.querySelector('.topbar__ptax')).toHaveTextContent('6,1234')
      })
      const ptax = container.querySelector('.topbar__ptax')
      expect(ptax).toHaveTextContent('USD')
      expect(ptax).toHaveTextContent('5,4127')
      expect(ptax).toHaveTextContent('EUR')
      expect(ptax).toHaveTextContent('6,1234')
      expect(ptax.textContent).not.toContain('R$')
      expect(ptax.querySelector('.topbar__ptax-sep')).not.toBeNull()
      getDailyPtaxRates.mockResolvedValue(null)
    })

    it('PTAX: o chip é SEMPRE renderizado; sem dado mostra "--" em USD e EUR (D6)', async () => {
      getDailyPtaxRates.mockResolvedValue(null)
      const { container } = renderAt('/')
      const ptax = container.querySelector('.topbar__ptax')
      expect(ptax).not.toBeNull()
      expect(ptax).toHaveTextContent('USD')
      expect(ptax).toHaveTextContent('EUR')
      expect(ptax.querySelectorAll('.topbar__ptax-value')).toHaveLength(2)
      ptax.querySelectorAll('.topbar__ptax-value').forEach((node) => expect(node).toHaveTextContent('--'))
      expect(ptax.querySelector('.topbar__ptax-sep')).not.toBeNull()
    })

    it('sino: badge numérico com as não lidas e aria-label preservado', async () => {
      listNotifications.mockResolvedValue([notification({ id: 'a' }), notification({ id: 'b' }), notification({ id: 'c', isRead: true })])
      const { container } = renderAt('/')
      await waitFor(() => {
        expect(container.querySelector('.notifications__count')).toHaveTextContent('2')
      })
      // O sino da topbar e o link da tab bar mobile (F6) usam o mesmo padrao de nome.
      expect(
        within(container.querySelector('.topbar')).getByLabelText('Notificações, 2 não lidas')
      ).toHaveClass('notifications__trigger')
    })

    it('usuário: nome + papel legível (Logística) e SEM e-mail nem "Sair" na topbar', () => {
      const { container } = renderAt('/', { role: 'logistica', name: 'Maria Souza' })
      const trigger = container.querySelector('.topbar__user')
      expect(trigger.tagName).toBe('BUTTON')
      expect(trigger).toHaveTextContent('Maria Souza')
      expect(trigger.querySelector('.topbar__role-badge')).toHaveTextContent('Logística')
      expect(trigger.querySelector('.topbar__avatar')).toHaveTextContent('MS')
      expect(container.querySelector('.topbar')).not.toHaveTextContent('logistica@sq.com')
      expect(within(container.querySelector('.topbar')).queryByRole('button', { name: 'Sair' })).toBeNull()
    })

    it.each([
      ['admin', 'Admin'],
      ['compras', 'Compras'],
      ['viewer', 'Viewer'],
      ['user', 'User'],
    ])('papel %s aparece como "%s"', (role, label) => {
      const { container } = renderAt('/', { role })
      expect(container.querySelector('.topbar__role-badge')).toHaveTextContent(label)
    })

    it('menu do usuário (D5): Preferências de notificação e Sair; Esc fecha e devolve o foco', async () => {
      const { container, logout } = renderAt('/')
      const user = userEvent.setup()
      const trigger = container.querySelector('.topbar__user')
      expect(trigger).toHaveAttribute('aria-expanded', 'false')
      await user.click(trigger)
      expect(trigger).toHaveAttribute('aria-expanded', 'true')
      const menu = screen.getByRole('menu', { name: 'Menu do usuário' })
      expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
        'Preferências de notificação',
        'Sair',
      ])

      await user.keyboard('{Escape}')
      expect(screen.queryByRole('menu')).toBeNull()
      expect(document.activeElement).toBe(trigger)

      await user.click(trigger)
      await user.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Sair' }))
      expect(logout).toHaveBeenCalledTimes(1)
      expect(screen.queryByRole('menu')).toBeNull()
    })

    it('menu do usuário: "Preferências de notificação" abre o modal de preferências', async () => {
      const { container } = renderAt('/')
      const user = userEvent.setup()
      await user.click(container.querySelector('.topbar__user'))
      await user.click(screen.getByRole('menuitem', { name: 'Preferências de notificação' }))
      expect(screen.queryByRole('menu')).toBeNull()
      expect(await screen.findByRole('dialog', { name: /Preferências de notificação/i })).toBeInTheDocument()
    })

    it('tablet (<=1040px): só o avatar, sem botão nem menu (comportamento anterior)', () => {
      stubTablet()
      const { container } = renderAt('/')
      const user = container.querySelector('.topbar__user')
      expect(user.tagName).toBe('DIV')
      expect(user.querySelector('.topbar__avatar')).not.toBeNull()
      expect(container.querySelector('.topbar__user-info')).toBeNull()
      expect(container.querySelector('.topbar__user-wrap')).toBeNull()
    })
  })

  describe('gaveta de notificações (desktop)', () => {
    async function openDrawer(user) {
      await user.click(screen.getAllByLabelText(/^Notificações/)[0])
      return screen.findByRole('dialog', { name: 'Central de notificações' })
    }

    it('cabeçalho "Notificações" + "N pendentes", fechar 44px e rodapé com "Ver todas"', async () => {
      listNotifications.mockResolvedValue([notification({ id: 'a' }), notification({ id: 'b', isRead: true })])
      renderAt('/')
      const user = userEvent.setup()
      const dialog = await openDrawer(user)
      expect(dialog).toHaveClass('notifications__panel--drawer')
      expect(within(dialog).getByText('Notificações')).toBeInTheDocument()
      await waitFor(() => expect(within(dialog).getByText('1 pendente')).toBeInTheDocument())
      expect(within(dialog).getByRole('button', { name: 'Fechar' })).toBeInTheDocument()
      expect(within(dialog).getByRole('link', { name: 'Ver todas' })).toHaveAttribute('href', '/notifications')
      expect(within(dialog).getByRole('button', { name: 'Marcar todas como lidas' })).toBeEnabled()
    })

    it('lista plana (sem grupos): ladrilho por tom, não lida com ponto, tempo "há N min • dd/mm"', async () => {
      listNotifications.mockResolvedValue([
        notification({ id: 'a', type: 'process_question_created', title: 'Nova resposta' }),
        notification({ id: 'b', type: 'process_daily_alerts', title: 'Alerta DUIMP', isRead: true }),
        notification({ id: 'c', type: 'receipt_divergence_reported', title: 'Divergência' }),
      ])
      renderAt('/')
      const user = userEvent.setup()
      const dialog = await openDrawer(user)
      await within(dialog).findByText('Nova resposta')
      const rows = [...dialog.querySelectorAll('.notif-row')]
      expect(rows).toHaveLength(3)
      expect(dialog.querySelector('.notifications__group')).toBeNull()
      const byTitle = (title) => rows.find((row) => row.textContent.includes(title))
      expect(byTitle('Nova resposta').querySelector('.notif-row__icon--info')).not.toBeNull()
      expect(byTitle('Alerta DUIMP').querySelector('.notif-row__icon--warn')).not.toBeNull()
      expect(byTitle('Divergência').querySelector('.notif-row__icon--danger')).not.toBeNull()
      expect(byTitle('Nova resposta')).toHaveClass('notif-row--unread')
      expect(byTitle('Alerta DUIMP')).not.toHaveClass('notif-row--unread')
      expect(byTitle('Nova resposta').querySelector('.notif-row__time').textContent).toMatch(/^há \d+ min • \d{2}\/\d{2}$/)
    })

    it('pilulas filtram por categoria e a ativa tem aria-selected', async () => {
      listNotifications.mockResolvedValue([
        notification({ id: 'a', type: 'process_question_created', title: 'Dúvida X' }),
        notification({ id: 'b', type: 'collection_status_updated', title: 'Coleta Y' }),
      ])
      renderAt('/')
      const user = userEvent.setup()
      const dialog = await openDrawer(user)
      await within(dialog).findByText('Dúvida X')
      expect(within(dialog).getByText('Coleta Y')).toBeInTheDocument()

      await user.click(within(dialog).getByRole('tab', { name: 'Coleta' }))
      expect(within(dialog).getByRole('tab', { name: 'Coleta' })).toHaveAttribute('aria-selected', 'true')
      expect(within(dialog).getByRole('tab', { name: 'Todas' })).toHaveAttribute('aria-selected', 'false')
      expect(within(dialog).queryByText('Dúvida X')).toBeNull()
      expect(within(dialog).getByText('Coleta Y')).toBeInTheDocument()
    })

    it('"Marcar todas como lidas" chama o repositório; sem pendentes fica desabilitado', async () => {
      listNotifications.mockResolvedValue([notification({ id: 'a' })])
      renderAt('/')
      const user = userEvent.setup()
      const dialog = await openDrawer(user)
      await within(dialog).findByText('Nova dúvida')
      await user.click(within(dialog).getByRole('button', { name: 'Marcar todas como lidas' }))
      expect(markAllNotificationsAsRead).toHaveBeenCalledWith('admin-1')
      await waitFor(() =>
        expect(within(dialog).getByRole('button', { name: 'Marcar todas como lidas' })).toBeDisabled()
      )
    })

    it('"Não perturbe": botão-ícone no cabeçalho, ao lado do fechar, com aria-pressed e rótulos do painel legado', async () => {
      renderAt('/')
      const user = userEvent.setup()
      const dialog = await openDrawer(user)
      const dnd = within(dialog).getByRole('button', { name: 'Ativar modo não perturbe por 1 hora' })
      expect(dnd).toHaveAttribute('aria-pressed', 'false')
      expect(dnd).toHaveAttribute('title', 'Silenciar por 1 hora')
      expect(dnd.parentElement).toBe(within(dialog).getByRole('button', { name: 'Fechar' }).parentElement)

      await user.click(dnd)
      const active = await within(dialog).findByRole('button', { name: /Desativar modo não perturbe \(restam/ })
      expect(active).toHaveAttribute('aria-pressed', 'true')
      expect(active).toHaveClass('notif-drawer__dnd--active')
      expect(within(dialog).getByText(/Silenciado/)).toBeInTheDocument()

      await user.click(active)
      expect(
        await within(dialog).findByRole('button', { name: 'Ativar modo não perturbe por 1 hora' })
      ).toHaveAttribute('aria-pressed', 'false')
    })

    it('preferências saem da gaveta (ficam no menu do usuário e na página)', async () => {
      renderAt('/')
      const user = userEvent.setup()
      const dialog = await openDrawer(user)
      expect(within(dialog).queryByRole('button', { name: /Preferências de notificação/i })).toBeNull()
    })

    it('"Marcar como lida" por item: só nas não lidas, alcançável por teclado, não abre a notificação', async () => {
      listNotifications.mockResolvedValue([
        notification({ id: 'a', title: 'Dúvida nova' }),
        notification({ id: 'b', title: 'Já lida', isRead: true }),
      ])
      renderAt('/')
      const user = userEvent.setup()
      const dialog = await openDrawer(user)
      await within(dialog).findByText('Dúvida nova')

      expect(within(dialog).queryByRole('button', { name: 'Marcar como lida: Já lida' })).toBeNull()
      const mark = within(dialog).getByRole('button', { name: 'Marcar como lida: Dúvida nova' })
      expect(mark).toHaveClass('notif-row__mark')
      expect(mark.closest('.notif-row')).toBeNull() // irmão do botão da linha, nunca aninhado

      // CAUSA-RAIZ do flake: o useFocusTrap move o foco para o 1o focavel da gaveta
      // num setTimeout de 30ms apos abrir. Se mark.focus() vier antes, o timer
      // rouba o foco e o Enter cai em outro botao. Espera o auto-foco assentar.
      await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
      mark.focus()
      expect(document.activeElement).toBe(mark)
      await user.keyboard('{Enter}')
      expect(markNotificationAsRead).toHaveBeenCalledWith('a')
      await waitFor(() =>
        expect(within(dialog).queryByRole('button', { name: 'Marcar como lida: Dúvida nova' })).toBeNull()
      )
      // marcou como lida sem navegar nem fechar a gaveta
      expect(screen.getByTestId('probe')).toHaveTextContent('/|')
      expect(screen.getByRole('dialog', { name: 'Central de notificações' })).toBeInTheDocument()
    })

    it('botão fechar e Esc fecham a gaveta', async () => {
      const { container } = renderAt('/')
      const user = userEvent.setup()
      const dialog = await openDrawer(user)
      await user.click(within(dialog).getByRole('button', { name: 'Fechar' }))
      await waitFor(() => expect(container.querySelector('.notifications__panel')).toBeNull())
    })

    it('tablet (<=1040px): mantém o markup anterior (select de categorias)', async () => {
      stubTablet()
      const { container } = renderAt('/')
      const user = userEvent.setup()
      await user.click(screen.getAllByLabelText(/^Notificações/)[0])
      expect(await screen.findByLabelText('Filtrar notificações por categoria')).toBeInstanceOf(HTMLSelectElement)
      expect(container.querySelector('.notifications__panel--drawer')).toBeNull()
    })
  })

  describe('paleta de comandos', () => {
    it('admin: "Novo processo" na paleta navega para /processos com openCreate (D7)', async () => {
      renderAt('/')
      act(() => {
        fireKeyDown('k', { ctrlKey: true })
      })
      const option = await screen.findByRole('option', { name: /Novo processo/ })
      const user = userEvent.setup()
      await user.click(option)
      await waitFor(() => expect(screen.getByTestId('probe')).toHaveTextContent('/processos|{"openCreate":true}'))
    })

    it('user: sem "Novo processo"', async () => {
      renderAt('/', { role: 'user' })
      act(() => {
        fireKeyDown('k', { ctrlKey: true })
      })
      await screen.findByRole('option', { name: /Ir para Dashboard/ })
      expect(screen.queryByRole('option', { name: /Novo processo/ })).toBeNull()
    })

    it('páginas e ações num grupo só, com "Ir para Notícias"', async () => {
      renderAt('/')
      act(() => {
        fireKeyDown('k', { ctrlKey: true })
      })
      expect(await screen.findByText('Páginas e ações')).toBeInTheDocument()
      expect(screen.getByRole('option', { name: /Ir para Notícias/ })).toBeInTheDocument()
    })
  })
})

// Remake mobile F2: hero (marca + avatar so no Inicio) e tab bar flutuante.
// jsdom nao avalia CSS: o que depende de :has()/@media e' conferido no TEXTO
// dos arquivos de estilo (mesma estrategia de tests/unit/mobileRedesignScope).
describe('AppLayout (remake mobile F2: hero e tab bar flutuante)', () => {
  const originalMatchMedia = window.matchMedia
  const mobileCss = readFileSync(resolve(process.cwd(), 'src/mobile-redesign.css'), 'utf8')
  const baseCss = readFileSync(resolve(process.cwd(), 'src/styles.css'), 'utf8')

  function stubViewport(viewportWidthPx) {
    // matches = true para toda media query "(max-width: Npx)" com N >= largura.
    window.matchMedia = (query) => {
      const match = /max-width:\s*(\d+)px/.exec(query)
      return {
        matches: match ? Number(match[1]) >= viewportWidthPx : false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }
    }
  }

  beforeEach(() => {
    window.localStorage.clear()
  })

  afterEach(() => {
    window.matchMedia = originalMatchMedia
  })

  function renderAt(route) {
    mockUseAuth.mockReturnValue({
      profile: { uid: 'user-1', name: 'Ana Souza', email: 'ana@sq.com', role: 'user' },
      logout: vi.fn(),
      isEmailVerified: true,
    })
    return render(
      <ToastProvider>
        <MemoryRouter initialEntries={[route]}>
          <NotificationsProvider>
            <Routes>
              <Route element={<AppLayout />}>
                <Route path="*" element={<div data-testid="page">Pagina</div>} />
              </Route>
            </Routes>
          </NotificationsProvider>
        </MemoryRouter>
      </ToastProvider>
    )
  }

  const unread = (id) => ({
    id,
    type: 'process_question_created',
    title: 'Nova dúvida',
    body: 'Alguém perguntou sobre o ETA.',
    processId: `p-${id}`,
    isRead: false,
    createdAt: new Date(Date.now() - 60000).toISOString(),
  })

  describe('hero (marca + avatar)', () => {
    it('mobile: em "/" mostra marca e avatar com as iniciais; em "/news" nao mostra', () => {
      stubViewport(720)
      const home = renderAt('/')
      const brand = home.container.querySelector('.mobile-page-header__brand')
      expect(brand).not.toBeNull()
      expect(brand).toHaveAttribute('aria-hidden', 'true')
      expect(brand).toHaveTextContent('Portal COMEX')
      expect(brand.querySelector('.mobile-page-header__avatar')).toHaveTextContent('AS')
      // Marca oficial do Portal COMEX (ProductMark), decorativa; nao o glifo improvisado do mock.
      const mark = brand.querySelector('svg.brand-mark.brand-mark--comex')
      expect(mark).not.toBeNull()
      expect(mark).toHaveClass('brand-mark--dark')
      expect(mark).toHaveAttribute('aria-hidden', 'true')
      expect(mark.querySelector('.brand-mark__dot')).not.toBeNull()
      expect(brand.querySelector('.mobile-page-header__mark, .mobile-page-header__mark-dot')).toBeNull()
      expect(brand.querySelector('.mobile-page-header__wordmark small')).toHaveTextContent('SQ QUÍMICA')
      home.unmount()

      const news = renderAt('/news')
      expect(news.container.querySelector('.mobile-page-header__brand')).toBeNull()
      expect(news.container.querySelector('.mobile-page-header__avatar')).toBeNull()
      expect(news.container.querySelector('.mobile-page-header svg.brand-mark')).toBeNull()
      // O h1 continua presente com o titulo da rota.
      expect(news.container.querySelector('.mobile-page-header__title')).toBeInTheDocument()
    })

    it('desktop: o hero (marca, avatar, arte e navio) e so DOM inerte, escondido pelo CSS base', () => {
      stubViewport(2000)
      const { container } = renderAt('/')
      // Elementos decorativos fora da arvore de acessibilidade.
      for (const selector of ['.mobile-page-header__brand', '.mobile-page-header__art', '.mobile-page-header__ship']) {
        expect(container.querySelector(selector), selector).toHaveAttribute('aria-hidden', 'true')
      }
      // O hero nao tem controle focavel.
      expect(
        container.querySelector('.mobile-page-header button, .mobile-page-header a, .mobile-page-header [tabindex]')
      ).toBeNull()
      // CSS base: hero e tab bar sao display:none fora do mobile.
      expect(baseCss).toMatch(/\.mobile-bottom-nav\s*\{\s*display:\s*none;?\s*\}/)
      expect(baseCss).toMatch(
        /\.mobile-brand-header,\s*\.mobile-page-header,\s*\.mobile-nav-compact\s*\{\s*display:\s*none;?\s*\}/
      )
      expect(baseCss).toMatch(
        /\.mobile-page-header__art,\s*\.mobile-page-header__ship,\s*\.mobile-page-header__brand\s*\{\s*display:\s*none;?\s*\}/
      )
    })
  })

  describe('tab bar flutuante', () => {
    const TABS = [
      ['/', 'Início', 0],
      ['/processos', 'Chegadas', 1],
      ['/news', 'Notícias', 2],
      ['/notifications', 'Avisos', 3],
      ['/menu', 'Menu', 4],
    ]

    it.each(TABS)('%s: aria-current na aba "%s" e o indice %i alimenta o indicador (--m-tab-i)', (route, name, index) => {
      stubViewport(720)
      const { container } = renderAt(route)
      const nav = container.querySelector('nav.mobile-bottom-nav')
      expect(nav).toHaveAttribute('aria-label', 'Navegação móvel')
      const items = [...nav.children]
      expect(items).toHaveLength(5)

      const active = items.filter((item) => item.classList.contains('mobile-bottom-nav__item--active'))
      expect(active).toHaveLength(1)
      expect(items.indexOf(active[0])).toBe(index)
      expect(active[0]).toHaveAttribute('aria-current', 'page')
      expect(active[0]).toHaveAttribute('aria-label', name)
      items
        .filter((item) => item !== active[0])
        .forEach((item) => expect(item).not.toHaveAttribute('aria-current'))

      // O CSS traduz a posicao do item ativo em --m-tab-i = posicao - 1.
      const rule = new RegExp(
        `\\.mobile-bottom-nav:has\\(> \\.mobile-bottom-nav__item--active:nth-child\\(${index + 1}\\)\\)\\s*\\{\\s*--m-tab-i:\\s*${index};`
      )
      expect(mobileCss).toMatch(rule)
    })

    it('rota sem aba (/admin): nenhum item ativo e o indicador fica transparente', () => {
      stubViewport(720)
      const { container } = renderAt('/admin')
      expect(container.querySelector('.mobile-bottom-nav__item--active')).toBeNull()
      expect(container.querySelector('.mobile-bottom-nav [aria-current]')).toBeNull()
      // opacity 0 por padrao; so com item ativo (:has) o indicador aparece.
      expect(mobileCss).toMatch(/\.mobile-bottom-nav::before\s*\{[^}]*opacity:\s*0;/)
      expect(mobileCss).toMatch(
        /\.mobile-bottom-nav:has\(> \.mobile-bottom-nav__item--active\)::before\s*\{\s*opacity:\s*1;/
      )
    })

    it('F7: o "pulo" do icone (--bump) nao roda no primeiro paint e so entra ao trocar de aba', async () => {
      stubViewport(720)
      const user = userEvent.setup()
      const { container } = renderAt('/')
      const nav = container.querySelector('nav.mobile-bottom-nav')
      expect(nav.querySelector('.mobile-bottom-nav__item--active')).not.toBeNull()
      expect(nav.querySelector('.mobile-bottom-nav__item--bump')).toBeNull()

      await user.click(within(nav).getByRole('link', { name: 'Notícias' }))
      const active = nav.querySelector('.mobile-bottom-nav__item--active')
      expect(active).toHaveAttribute('aria-label', 'Notícias')
      expect(active).toHaveClass('mobile-bottom-nav__item--bump')
      // So o item ativo recebe: o anterior perde as duas classes.
      expect(nav.querySelectorAll('.mobile-bottom-nav__item--bump')).toHaveLength(1)
      // O CSS so anima com --bump (o item ativo parado nao tem animation).
      expect(mobileCss).toMatch(
        /\.mobile-bottom-nav \.mobile-bottom-nav__item--active\.mobile-bottom-nav__item--bump > svg\s*\{\s*animation:\s*m-bump/
      )
      expect(mobileCss).not.toMatch(/__item--active > svg\s*\{[^}]*animation:\s*m-bump/)
    })

    it('badge: sem nao lidas na sessao nao existe nenhum badge', async () => {
      stubViewport(720)
      const { container } = renderAt('/')
      await waitFor(() => expect(listNotifications).toHaveBeenCalled())
      expect(container.querySelector('.mobile-bottom-nav__badge')).toBeNull()
    })

    it('badge: de 10 nao lidas em diante mostra "9+" e o nome do link mantem o numero real', async () => {
      stubViewport(720)
      listNotifications.mockResolvedValue(Array.from({ length: 12 }, (_, index) => unread(`n${index}`)))
      const { container } = renderAt('/')
      await waitFor(() => {
        expect(container.querySelector('.mobile-bottom-nav__badge')).toHaveTextContent('9+')
      })
      expect(container.querySelector('.mobile-bottom-nav__badge')).toHaveAttribute('aria-hidden', 'true')
      expect(
        within(container.querySelector('.mobile-bottom-nav')).getByRole('link', { name: 'Avisos, 12 não lidas' })
      ).toHaveAttribute('href', '/notifications')
    })

    it('badge: mostra a contagem e some (--gone + aria-hidden, com o ultimo numero) ao zerar', async () => {
      stubViewport(720)
      listNotifications.mockResolvedValue([unread('a'), unread('b')])
      const { container } = renderAt('/')

      await waitFor(() => {
        expect(container.querySelector('.mobile-bottom-nav__badge')).toHaveTextContent('2')
      })
      const badge = container.querySelector('.mobile-bottom-nav__badge')
      expect(badge).not.toHaveClass('mobile-bottom-nav__badge--gone')
      // O numero do badge e so visual: a contagem vai no nome do link (sem anuncio duplicado).
      expect(badge).toHaveAttribute('aria-hidden', 'true')
      expect(
        within(container.querySelector('.mobile-bottom-nav')).getByRole('link', { name: 'Avisos, 2 não lidas' })
      ).toHaveAttribute('href', '/notifications')

      listNotifications.mockResolvedValue([])
      act(() => {
        window.dispatchEvent(new CustomEvent(NOTIFICATIONS_CHANGED_EVENT, { detail: { recipientUserIds: [] } }))
      })

      await waitFor(() => {
        expect(container.querySelector('.mobile-bottom-nav__badge')).toHaveClass('mobile-bottom-nav__badge--gone')
      })
      const gone = container.querySelector('.mobile-bottom-nav__badge')
      expect(gone).toHaveAttribute('aria-hidden', 'true')
      // Mantem o ultimo numero durante a animacao de saida (nunca "0").
      expect(gone).toHaveTextContent('2')
      // Com 0 nao lidas o nome acessivel volta a ser so "Avisos".
      expect(
        within(container.querySelector('.mobile-bottom-nav')).getByRole('link', { name: 'Avisos' })
      ).toHaveAttribute('href', '/notifications')

      // Chegou outra nao lida: o mesmo span volta a ficar visivel.
      listNotifications.mockResolvedValue([unread('c')])
      act(() => {
        window.dispatchEvent(new CustomEvent(NOTIFICATIONS_CHANGED_EVENT, { detail: { recipientUserIds: [] } }))
      })
      await waitFor(() => {
        const again = container.querySelector('.mobile-bottom-nav__badge')
        expect(again).not.toHaveClass('mobile-bottom-nav__badge--gone')
        expect(again).toHaveTextContent('1')
        // Singular: "1 não lida" (o badge segue aria-hidden).
        expect(again).toHaveAttribute('aria-hidden', 'true')
        expect(
          within(container.querySelector('.mobile-bottom-nav')).getByRole('link', { name: 'Avisos, 1 não lida' })
        ).toHaveAttribute('href', '/notifications')
      })
    })
  })
})

// S9-F: aba Conferência (Relatório de Carga) no celular: título "Conferência" e contador no item "Menu" da barra de baixo.
describe('AppLayout (aba Conferência no celular)', () => {
  const originalMatchMedia = window.matchMedia

  function stubViewport(widthPx) {
    window.matchMedia = (query) => {
      const max = /max-width:\s*(\d+)px/.exec(query)
      return {
        matches: Boolean(max) && Number(max[1]) >= widthPx,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }
    }
  }

  function renderAt(path, role) {
    mockUseAuth.mockReturnValue({
      profile: { uid: `${role}-1`, name: `${role} User`, email: `${role}@sq.com`, role },
      logout: vi.fn(),
      isEmailVerified: true,
    })
    return render(
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <NotificationsProvider>
            <Routes>
              <Route element={<AppLayout />}>
                <Route path="*" element={<div data-testid="page">Pagina</div>} />
              </Route>
            </Routes>
          </NotificationsProvider>
        </MemoryRouter>
      </ToastProvider>
    )
  }

  afterEach(() => {
    window.matchMedia = originalMatchMedia
    mockConferenceCount.mockImplementation(() => null)
  })

  it('/conferencia: h1 "Conferência" com eyebrow "Relatório de Carga"', () => {
    stubViewport(720)
    const { container } = renderAt('/conferencia', 'logistica')
    expect(container.querySelector('h1.mobile-page-header__title').textContent).toBe('Conferência')
    expect(container.querySelector('.mobile-page-header__eyebrow').textContent).toBe('Relatório de Carga')
  })

  it('admin no celular: o contador liga e o "Menu" mostra o número no badge (Notícias segue na barra)', () => {
    stubViewport(720)
    mockConferenceCount.mockImplementation(() => 3)
    const { container } = renderAt('/', 'admin')
    expect(mockConferenceCount).toHaveBeenCalledWith({ enabled: true })
    const nav = container.querySelector('.mobile-bottom-nav')
    const link = within(nav).getByRole('link', { name: 'Menu, 3 conferências para conferir' })
    expect(link).toHaveAttribute('href', '/menu')
    const badge = link.querySelector('.mobile-bottom-nav__badge')
    expect(badge).toHaveTextContent('3')
    expect(badge).toHaveAttribute('aria-hidden', 'true')
    expect(within(nav).getByRole('link', { name: 'Notícias' })).toHaveAttribute('href', '/news')
    expect(within(nav).queryByRole('link', { name: /^Conferência/ })).not.toBeInTheDocument()
  })

  it('logística no celular: o contador liga e a aba "Conferência" mostra o número; o "Menu" fica sem badge', () => {
    stubViewport(720)
    mockConferenceCount.mockImplementation(() => 3)
    const { container } = renderAt('/', 'logistica')
    expect(mockConferenceCount).toHaveBeenCalledWith({ enabled: true })
    const nav = container.querySelector('.mobile-bottom-nav')
    const tab = within(nav).getByRole('link', { name: 'Conferência, 3 para conferir' })
    expect(tab).toHaveAttribute('href', '/conferencia')
    const badge = tab.querySelector('.mobile-bottom-nav__badge')
    expect(badge).toHaveTextContent('3')
    expect(badge).toHaveAttribute('aria-hidden', 'true')
    const menu = within(nav).getByRole('link', { name: 'Menu' })
    expect(menu.querySelector('.mobile-bottom-nav__badge')).toBeNull()
  })

  it('1 conferência (admin): nome acessível do "Menu" no singular', () => {
    stubViewport(720)
    mockConferenceCount.mockImplementation(() => 1)
    const { container } = renderAt('/', 'admin')
    expect(
      within(container.querySelector('.mobile-bottom-nav')).getByRole('link', {
        name: 'Menu, 1 conferência para conferir',
      })
    ).toBeInTheDocument()
  })

  it.each([0, null])('sem número (%s: carregando, erro ou zero): "Menu" sem badge e sem contagem no nome', (value) => {
    stubViewport(720)
    mockConferenceCount.mockImplementation(() => value)
    for (const role of ['admin', 'logistica']) {
      const { container, unmount } = renderAt('/', role)
      const nav = container.querySelector('.mobile-bottom-nav')
      const link = within(nav).getByRole('link', { name: 'Menu' })
      expect(link.querySelector('.mobile-bottom-nav__badge')).toBeNull()
      expect(nav.querySelector('.mobile-bottom-nav__badge')).toBeNull()
      unmount()
    }
  })

  it.each(['user', 'tecnico', 'faturamento', 'compras', 'viewer'])('%s: o contador não liga', (role) => {
    stubViewport(720)
    renderAt('/', role)
    expect(mockConferenceCount).toHaveBeenCalledWith({ enabled: false })
    expect(mockConferenceCount).not.toHaveBeenCalledWith({ enabled: true })
  })

  it('computador (largura > 720): o contador não liga nem para a logística', () => {
    stubViewport(1440)
    renderAt('/', 'logistica')
    expect(mockConferenceCount).toHaveBeenCalledWith({ enabled: false })
    expect(mockConferenceCount).not.toHaveBeenCalledWith({ enabled: true })
  })
})

// C2 do Controle: submenu "Controle" sob "Chegadas" (so admin). Os testes da sidebar acima nao mudam.
describe('AppLayout (submenu Controle sob Chegadas)', () => {
  // A página de teste expõe a rota atual (`data-path`), para provar o destino dos itens da paleta.
  function PathProbe() {
    return <div data-testid="page" data-path={useLocation().pathname}>Pagina</div>
  }

  function renderControlAt(path, role = 'admin') {
    mockUseAuth.mockReturnValue({
      profile: { uid: `${role}-1`, name: `${role} User`, email: `${role}@sq.com`, role },
      logout: vi.fn(),
      isEmailVerified: true,
    })
    return render(
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <NotificationsProvider>
            <Routes>
              <Route element={<AppLayout />}>
                <Route path="*" element={<PathProbe />} />
              </Route>
            </Routes>
          </NotificationsProvider>
        </MemoryRouter>
      </ToastProvider>
    )
  }

  const parentOf = (container) => container.querySelector('#primary-navigation a[href="/processos"]')
  const submenuOf = (container) => container.querySelector('#sub-chegadas')

  it('admin em /processos: submenu aberto e pai com aria-expanded true', () => {
    const { container } = renderControlAt('/processos')
    expect(parentOf(container)).toHaveAttribute('aria-expanded', 'true')
    expect(parentOf(container)).toHaveAttribute('aria-controls', 'sub-chegadas')
    expect(parentOf(container)).toHaveClass('nav__link--active')
    const submenu = submenuOf(container)
    expect(submenu).toHaveClass('ctl-nav-sub--open')
    expect(submenu).not.toHaveAttribute('aria-hidden')
    expect(submenu).not.toHaveAttribute('inert')
    const link = within(submenu).getByRole('link', { name: /Controle/ })
    expect(link).toHaveAttribute('href', '/controle')
    expect(link).toHaveClass('ctl-nav__sublink')
    expect(link).not.toHaveClass('nav__link')
    expect(link).toHaveTextContent('Novo')
  })

  it('admin em /controle: sublink ativo, pai como ancestral e sem nav__link--active', () => {
    const { container } = renderControlAt('/controle')
    const link = within(submenuOf(container)).getByRole('link', { name: /Controle/ })
    expect(link).toHaveAttribute('aria-current', 'page')
    expect(link).toHaveClass('ctl-nav__sublink--active')
    expect(parentOf(container)).toHaveClass('ctl-nav__ancestor')
    expect(parentOf(container)).not.toHaveClass('nav__link--active')
    expect(parentOf(container)).toHaveAttribute('aria-expanded', 'true')
  })

  it('admin em /controle/<id>: continua aberto e o sublink segue ativo', () => {
    const { container } = renderControlAt('/controle/proc-1')
    expect(submenuOf(container)).toHaveClass('ctl-nav-sub--open')
    expect(within(submenuOf(container)).getByRole('link', { name: /Controle/ })).toHaveAttribute('aria-current', 'page')
    expect(parentOf(container)).toHaveClass('ctl-nav__ancestor')
  })

  it('admin em /: submenu fechado com aria-hidden e inert, e os 4 links de sempre', () => {
    const { container } = renderControlAt('/')
    const submenu = submenuOf(container)
    expect(submenu).not.toHaveClass('ctl-nav-sub--open')
    expect(submenu).toHaveAttribute('aria-hidden', 'true')
    expect(submenu).toHaveAttribute('inert')
    expect(parentOf(container)).toHaveAttribute('aria-expanded', 'false')
    expect(parentOf(container)).not.toHaveClass('ctl-nav__ancestor')
    const links = within(container.querySelector('#primary-navigation')).getAllByRole('link')
    expect(links.map((item) => item.getAttribute('href'))).toEqual(['/', '/processos', '/news', '/admin'])
  })

  it('user em /processos: nenhum "Controle" e nenhum chevron/submenu no DOM', () => {
    const { container } = renderControlAt('/processos', 'user')
    expect(submenuOf(container)).toBeNull()
    expect(container.querySelector('.ctl-nav__chev')).toBeNull()
    expect(parentOf(container)).not.toHaveAttribute('aria-expanded')
    expect(screen.queryByText('Controle')).toBeNull()
  })

  it('o submenu nao conta como .nav__link (a sidebar so tem os 4 itens)', () => {
    const { container } = renderControlAt('/controle')
    expect(container.querySelectorAll('.sidebar .nav__link')).toHaveLength(4)
  })

  it('paleta: admin tem "Ir para Controle"; user nao tem', async () => {
    const admin = renderControlAt('/')
    act(() => {
      fireKeyDown('k', { ctrlKey: true })
    })
    expect(await screen.findByText('Ir para Controle')).toBeInTheDocument()
    admin.unmount()

    renderControlAt('/', 'user')
    act(() => {
      fireKeyDown('k', { ctrlKey: true })
    })
    await screen.findAllByText(/Dashboard/i)
    expect(screen.queryByText('Ir para Controle')).toBeNull()
  })

  it('topbar em /controle: trilha Chegadas > Controle e titulo "Controle"', () => {
    const { container } = renderControlAt('/controle')
    expect(container.querySelector('.topbar')).toHaveTextContent('Chegadas')
    expect(container.querySelector('.topbar')).toHaveTextContent('Controle')
    expect(container.querySelector('.mobile-page-header__title').textContent).toBe('Controle')
  })

  it('topbar em /controle/<id> usa o mesmo meta de /controle', () => {
    const { container } = renderControlAt('/controle/proc-1')
    expect(container.querySelector('.topbar')).toHaveTextContent('Controle')
  })

  // C5.2: 2º sub-item "Lavações" (/lavacoes), só admin.
  it('admin em /processos: o submenu tem Controle, Prazos, Análises e Lavações, nessa ordem, todas com a classe própria', () => {
    const { container } = renderControlAt('/processos')
    const links = within(submenuOf(container)).getAllByRole('link')
    expect(links.map((item) => item.getAttribute('href'))).toEqual(['/controle', '/prazos', '/analises', '/lavacoes'])
    expect(links[3]).toHaveTextContent('Lavações')
    expect(links[3]).toHaveClass('ctl-nav__sublink')
    expect(links[3]).not.toHaveClass('nav__link')
    expect(links[3].querySelector('svg')).not.toBeNull()
    expect(links[2]).toHaveTextContent('Análises')
    expect(links[2]).toHaveClass('ctl-nav__sublink')
    expect(links[2]).not.toHaveClass('nav__link')
    expect(links[2].querySelector('svg')).not.toBeNull()
    expect(links[1]).toHaveTextContent('Prazos')
    expect(links[1]).toHaveClass('ctl-nav__sublink')
    expect(links[1]).not.toHaveClass('nav__link')
    expect(links[1].querySelector('svg')).not.toBeNull()
  })

  // C5.5: 2º sub-item "Prazos" (/prazos), entre Controle e Lavações, só admin.
  it('admin em /prazos: Prazos ativo com aria-current, Controle e Lavações não, pai como ancestral e submenu aberto', () => {
    const { container } = renderControlAt('/prazos')
    const submenu = submenuOf(container)
    expect(submenu).toHaveClass('ctl-nav-sub--open')
    const prazos = within(submenu).getByRole('link', { name: /Prazos/ })
    expect(prazos).toHaveAttribute('aria-current', 'page')
    expect(prazos).toHaveClass('ctl-nav__sublink--active')
    for (const name of [/Controle/, /Lavações/]) {
      const other = within(submenu).getByRole('link', { name })
      expect(other).not.toHaveAttribute('aria-current')
      expect(other).not.toHaveClass('ctl-nav__sublink--active')
    }
    expect(parentOf(container)).toHaveClass('ctl-nav__ancestor')
    expect(parentOf(container)).not.toHaveClass('nav__link--active')
    expect(parentOf(container)).toHaveAttribute('aria-expanded', 'true')
    expect(container.querySelectorAll('.sidebar .nav__link')).toHaveLength(4)
  })

  it('admin em /: o sub-item Prazos fica fora do foco (submenu fechado, tabIndex -1)', () => {
    const { container } = renderControlAt('/')
    expect(submenuOf(container).querySelector('a[href="/prazos"]')).toHaveAttribute('tabindex', '-1')
  })

  it('user: nenhum "Prazos" nem link /prazos no DOM', () => {
    const user = renderControlAt('/processos', 'user')
    expect(user.container.querySelector('a[href="/prazos"]')).toBeNull()
    expect(screen.queryByText('Prazos')).toBeNull()
  })

  it('paleta: admin tem "Ir para Prazos" e escolher navega para /prazos; user não tem', async () => {
    const user = userEvent.setup()
    const admin = renderControlAt('/')
    act(() => {
      fireKeyDown('k', { ctrlKey: true })
    })
    await user.click(await screen.findByText('Ir para Prazos'))
    await waitFor(() => expect(screen.getByTestId('page')).toHaveAttribute('data-path', '/prazos'))
    admin.unmount()

    renderControlAt('/', 'user')
    act(() => {
      fireKeyDown('k', { ctrlKey: true })
    })
    await screen.findAllByText(/Dashboard/i)
    expect(screen.queryByText('Ir para Prazos')).toBeNull()
  })

  it('topbar em /prazos: trilha Chegadas > Controle > Prazos e título curto "Prazos" no mobile', () => {
    const { container } = renderControlAt('/prazos')
    const topbar = container.querySelector('.topbar')
    expect(topbar).toHaveTextContent('Chegadas')
    expect(topbar).toHaveTextContent('Controle')
    expect(topbar).toHaveTextContent('Prazos')
    expect(within(topbar).getByRole('link', { name: 'Controle' })).toHaveAttribute('href', '/controle')
    expect(container.querySelector('.mobile-page-header__title').textContent).toBe('Prazos')
  })

  it('admin em /lavacoes: Lavações ativo com aria-current, Controle não, pai como ancestral e submenu aberto', () => {
    const { container } = renderControlAt('/lavacoes')
    const submenu = submenuOf(container)
    expect(submenu).toHaveClass('ctl-nav-sub--open')
    const lavacoes = within(submenu).getByRole('link', { name: /Lavações/ })
    expect(lavacoes).toHaveAttribute('aria-current', 'page')
    expect(lavacoes).toHaveClass('ctl-nav__sublink--active')
    const controle = within(submenu).getByRole('link', { name: /Controle/ })
    expect(controle).not.toHaveAttribute('aria-current')
    expect(controle).not.toHaveClass('ctl-nav__sublink--active')
    expect(parentOf(container)).toHaveClass('ctl-nav__ancestor')
    expect(parentOf(container)).not.toHaveClass('nav__link--active')
    expect(parentOf(container)).toHaveAttribute('aria-expanded', 'true')
  })

  it('admin em /: o sub-item Lavações fica fora do foco (submenu fechado, tabIndex -1)', () => {
    const { container } = renderControlAt('/')
    const link = submenuOf(container).querySelector('a[href="/lavacoes"]')
    expect(link).toHaveAttribute('tabindex', '-1')
    expect(submenuOf(container)).toHaveAttribute('inert')
  })

  it('user em /processos: nenhum "Lavações" no DOM; a sidebar segue com 4 .nav__link com o submenu aberto em /lavacoes', () => {
    const user = renderControlAt('/processos', 'user')
    expect(screen.queryByText('Lavações')).toBeNull()
    expect(user.container.querySelector('a[href="/lavacoes"]')).toBeNull()
    user.unmount()
    const admin = renderControlAt('/lavacoes')
    expect(admin.container.querySelectorAll('.sidebar .nav__link')).toHaveLength(4)
  })

  it('paleta: admin tem "Ir para Lavações"; user não tem', async () => {
    const admin = renderControlAt('/')
    act(() => {
      fireKeyDown('k', { ctrlKey: true })
    })
    expect(await screen.findByText('Ir para Lavações')).toBeInTheDocument()
    admin.unmount()

    renderControlAt('/', 'user')
    act(() => {
      fireKeyDown('k', { ctrlKey: true })
    })
    await screen.findAllByText(/Dashboard/i)
    expect(screen.queryByText('Ir para Lavações')).toBeNull()
  })

  it('paleta: escolher "Ir para Lavações" navega para /lavacoes (e "Ir para Controle" para /controle)', async () => {
    const user = userEvent.setup()
    renderControlAt('/')
    act(() => {
      fireKeyDown('k', { ctrlKey: true })
    })
    await user.click(await screen.findByText('Ir para Lavações'))
    await waitFor(() => expect(screen.getByTestId('page')).toHaveAttribute('data-path', '/lavacoes'))
    act(() => {
      fireKeyDown('k', { ctrlKey: true })
    })
    await user.click(await screen.findByText('Ir para Controle'))
    await waitFor(() => expect(screen.getByTestId('page')).toHaveAttribute('data-path', '/controle'))
  })

  it('topbar em /lavacoes: trilha Chegadas > Controle > Lavações e título curto "Lavações" no mobile', () => {
    const { container } = renderControlAt('/lavacoes')
    const topbar = container.querySelector('.topbar')
    expect(topbar).toHaveTextContent('Chegadas')
    expect(topbar).toHaveTextContent('Controle')
    expect(topbar).toHaveTextContent('Lavações')
    expect(within(topbar).getByRole('link', { name: 'Controle' })).toHaveAttribute('href', '/controle')
    expect(container.querySelector('.mobile-page-header__title').textContent).toBe('Lavações')
  })

  // C8: sub-item "Análises" (/analises), entre Prazos e Lavações, só admin.
  it('admin em /analises: Análises ativo com aria-current, os outros não, pai como ancestral e submenu aberto', () => {
    const { container } = renderControlAt('/analises')
    const submenu = submenuOf(container)
    expect(submenu).toHaveClass('ctl-nav-sub--open')
    const analises = within(submenu).getByRole('link', { name: /Análises/ })
    expect(analises).toHaveAttribute('aria-current', 'page')
    expect(analises).toHaveClass('ctl-nav__sublink--active')
    for (const name of [/Controle/, /Prazos/, /Lavações/]) {
      const other = within(submenu).getByRole('link', { name })
      expect(other).not.toHaveAttribute('aria-current')
      expect(other).not.toHaveClass('ctl-nav__sublink--active')
    }
    expect(parentOf(container)).toHaveClass('ctl-nav__ancestor')
  })

  it('admin em /: o sub-item Análises fica fora do foco (submenu fechado, tabIndex -1)', () => {
    const { container } = renderControlAt('/')
    expect(submenuOf(container).querySelector('a[href="/analises"]')).toHaveAttribute('tabindex', '-1')
  })

  it('user: nenhum "Análises" nem link /analises no DOM; a sidebar segue com 4 .nav__link', () => {
    const user = renderControlAt('/processos', 'user')
    expect(user.container.querySelector('a[href="/analises"]')).toBeNull()
    expect(screen.queryByText('Análises')).toBeNull()
    user.unmount()
    const admin = renderControlAt('/analises')
    expect(admin.container.querySelectorAll('.sidebar .nav__link')).toHaveLength(4)
  })

  it('paleta: admin tem "Ir para Análises" e escolher navega para /analises; user não tem', async () => {
    const user = userEvent.setup()
    const admin = renderControlAt('/')
    act(() => {
      fireKeyDown('k', { ctrlKey: true })
    })
    await user.click(await screen.findByText('Ir para Análises'))
    await waitFor(() => expect(screen.getByTestId('page')).toHaveAttribute('data-path', '/analises'))
    admin.unmount()

    renderControlAt('/', 'user')
    act(() => {
      fireKeyDown('k', { ctrlKey: true })
    })
    await screen.findAllByText(/Dashboard/i)
    expect(screen.queryByText('Ir para Análises')).toBeNull()
  })

  it('topbar em /analises: trilha Chegadas > Controle > Análises e título curto "Análises" no mobile', () => {
    const { container } = renderControlAt('/analises')
    const topbar = container.querySelector('.topbar')
    expect(topbar).toHaveTextContent('Chegadas')
    expect(topbar).toHaveTextContent('Controle')
    expect(topbar).toHaveTextContent('Análises')
    expect(within(topbar).getByRole('link', { name: 'Controle' })).toHaveAttribute('href', '/controle')
    expect(container.querySelector('.mobile-page-header__title').textContent).toBe('Análises')
  })
})
