// Tests do AdminLayout (shell do centro administrativo).
// Cobre:
//   - Nav: 8 links (Usuarios, Comunicados, Barra do porto, Previsoes, Lead time, Suporte, Relatorio de Carga, Controle)
//   - Cada NavLink aponta para a rota correta
//   - Outlet renderiza children quando rota filha ativa
//   - NavLink com isActive=true tem classe tab-button--active
//
// Nota: o titulo "Centro Administrativo" vem do pageMeta do AppLayout,
// nao do AdminLayout (removido para evitar duplicidade).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import React from 'react'

const mockUseAuth = vi.fn()
vi.mock('../../src/hooks/useAuth', () => ({
  default: () => mockUseAuth(),
}))

import AdminLayout from '../../src/pages/AdminLayout'

function renderPage({ initialEntries = ['/admin/usuarios'] } = {}) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <Routes>
        <Route path="/admin" element={<AdminLayout />}>
          <Route path="usuarios" element={<div data-testid="usuarios-content">Usuarios page</div>} />
          <Route path="comunicados" element={<div data-testid="comunicados-content">Comunicados page</div>} />
          <Route path="barra" element={<div data-testid="barra-content">Barra page</div>} />
          <Route path="previsoes" element={<div data-testid="previsoes-content">Previsoes page</div>} />
          <Route path="lead-time" element={<div data-testid="lead-time-content">Lead time page</div>} />
          <Route path="relatorio-carga" element={<div data-testid="relatorio-carga-content">Relatorio de Carga page</div>} />
        </Route>
      </Routes>
    </MemoryRouter>
  )
}

beforeEach(() => {
  mockUseAuth.mockReset()
  mockUseAuth.mockReturnValue({ profile: { uid: 'admin-1', role: 'admin' } })
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('AdminLayout', () => {
  it('Nav: 8 links (Usuarios, Comunicados, Barra do porto, Previsoes, Lead time, Suporte, Relatorio de Carga, Controle)', () => {
    renderPage()
    const links = screen.getAllByRole('link')
    expect(links).toHaveLength(8)
    expect(links[0]).toHaveTextContent('Usuários')
    expect(links[1]).toHaveTextContent('Comunicados')
    expect(links[2]).toHaveTextContent('Barra do porto')
    expect(links[3]).toHaveTextContent('Previsões')
    expect(links[4]).toHaveTextContent('Lead time')
    expect(links[5]).toHaveTextContent('Suporte')
    expect(links[6]).toHaveTextContent('Relatório de Carga')
    expect(links[7]).toHaveTextContent('Controle')
  })

  it('cada NavLink aponta para a rota correta', () => {
    renderPage()
    const links = screen.getAllByRole('link')
    expect(links[0]).toHaveAttribute('href', '/admin/usuarios')
    expect(links[1]).toHaveAttribute('href', '/admin/comunicados')
    expect(links[2]).toHaveAttribute('href', '/admin/barra')
    expect(links[3]).toHaveAttribute('href', '/admin/previsoes')
    expect(links[4]).toHaveAttribute('href', '/admin/lead-time')
    expect(links[5]).toHaveAttribute('href', '/admin/suporte')
    expect(links[6]).toHaveAttribute('href', '/admin/relatorio-carga')
    expect(links[7]).toHaveAttribute('href', '/admin/controle-parametros')
  })

  it('Outlet renderiza children quando rota filha ativa', () => {
    renderPage({ initialEntries: ['/admin/usuarios'] })
    expect(screen.getByTestId('usuarios-content')).toBeInTheDocument()
  })

  it('Outlet renderiza a rota do Relatório de Carga', () => {
    renderPage({ initialEntries: ['/admin/relatorio-carga'] })
    expect(screen.getByTestId('relatorio-carga-content')).toBeInTheDocument()
  })

  it('Outlet renderiza outra rota filha quando navegada', () => {
    renderPage({ initialEntries: ['/admin/comunicados'] })
    expect(screen.getByTestId('comunicados-content')).toBeInTheDocument()
  })

  it('NavLink ativo tem classe tab-button--active', () => {
    renderPage({ initialEntries: ['/admin/barra'] })
    const links = screen.getAllByRole('link')
    // Terceiro link (Barra do porto) deve estar ativo
    expect(links[2].className).toMatch(/tab-button--active/)
    // Os outros nao
    expect(links[0].className).not.toMatch(/tab-button--active/)
  })

  // Refino F2 (AdminTabs.dc.html): cada aba = rotulo + ponto de ativo + descricao.
  it('cada aba tem rotulo, ponto e descricao (a do section.description)', () => {
    renderPage()
    const links = screen.getAllByRole('link')
    const expected = [
      ['Usuários', 'Cadastros, perfis e pendências'],
      ['Comunicados', 'Avisos internos da operação'],
      ['Barra do porto', 'Status operacional do canal'],
      ['Previsões', 'Regras de entrega e cutoff'],
      ['Lead time', 'Tempo real por modal e porto'],
      ['Suporte', 'Chamados abertos pelos usuários'],
      ['Relatório de Carga', 'Aviso por e-mail e tabela Item x Emb.'],
      ['Controle', 'Tarifas por vigência e PTAX'],
    ]
    links.forEach((link, index) => {
      expect(link.querySelector('.admin-tab__label')).toHaveTextContent(expected[index][0])
      expect(link.querySelector('.admin-tab__dot')).not.toBeNull()
      expect(link.querySelector('.admin-tab__desc')).toHaveTextContent(expected[index][1])
      expect(link).toHaveClass('tab-button', 'admin-tab')
    })
  })

  it('aba ativa: aria-current="page" so nela', () => {
    renderPage({ initialEntries: ['/admin/lead-time'] })
    const links = screen.getAllByRole('link')
    expect(links[4]).toHaveAttribute('aria-current', 'page')
    expect(links.filter((link) => link.getAttribute('aria-current') === 'page')).toHaveLength(1)
  })
})