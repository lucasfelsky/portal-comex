// Aba Conferência no tablet de toque (721-1366 px, pointer: coarse): abre a lista, estrutura fixa de dois painéis (lista |
// detalhe), girar retrato <-> paisagem só troca classes (não desmonta nem perde o digitado), master-detail na paisagem larga
// com a guarda de "alterações não salvas" ao trocar de processo. Mesmos mocks de conferencePage.test.jsx.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

const mockUseAuth = vi.fn()
const mockListProcesses = vi.fn()
const mockGetCargoReport = vi.fn()

vi.mock('../../src/hooks/useAuth', () => ({ default: () => mockUseAuth() }))
vi.mock('../../src/services/processesRepository', () => ({
  listProcesses: (...args) => mockListProcesses(...args),
}))
vi.mock('../../src/services/cargoReportRepository', () => ({
  getCargoReport: (...args) => mockGetCargoReport(...args),
  saveCargoReportConference: vi.fn(),
  closeCargoReportConference: vi.fn(),
  retryCloseConferenceWrite: vi.fn(),
  reopenCargoReportConference: vi.fn(),
}))
vi.mock('../../src/features/processes/cargoReportExcel', () => ({
  generateCargoReportFile: vi.fn().mockResolvedValue(new File(['x'], 'FR.CMX.001.xlsx')),
}))
vi.mock('../../src/services/itemPackagingCatalogRepository', () => ({
  getItemPackagingCatalog: vi.fn().mockResolvedValue({ exists: false, version: 0, itemCount: 0, items: [] }),
}))
vi.mock('../../src/services/supplierPackagingCatalogRepository', () => ({
  getSupplierPackagingCatalog: vi.fn().mockResolvedValue({ exists: false, version: 0, entries: [], entryCount: 0, aliases: [] }),
  upsertSupplierPackagingEntry: vi.fn(),
}))

import { ToastProvider } from '../../src/components/Toast'
import { UnsavedChangesProvider } from '../../src/contexts/UnsavedChangesContext'
import { resetCargoConferenceCache } from '../../src/features/processes/useCargoConferenceList'
import ConferencePage from '../../src/pages/ConferencePage'

const originalMatchMedia = window.matchMedia
const LOGISTICA = { uid: 'log-1', name: 'Operador Logística', email: 'op@sq.com', role: 'logistica' }

const GOOYER = {
  id: 'p1',
  name: 'GOOYER SEA 001-26',
  category: 'FCL',
  supplierName: 'GOOYER CHEMICALS LTD',
  archived: false,
  collectionWindows: [{ id: 'w', scheduledAt: new Date(2026, 10, 26, 10, 0).toISOString() }],
}
const NOVA = {
  id: 'p3',
  name: 'NOVA SEA 034-26',
  category: 'LCL',
  supplierName: 'NOVA POLYMERS',
  archived: false,
  collectionStatus: 'Veículo no CD para descarga',
  cargoReceivedAt: new Date(2026, 10, 24, 15, 0).toISOString(),
}
const REPORT = {
  current: {
    status: 'concluido',
    revision: 4,
    cargoType: 'FCL',
    titleSuffix: 'GOOYER SEA 001-26',
    rows: [
      { id: 'r-1', dbcorpCode: 'AD5240', sqDescription: 'POLIOL PE-3000', supplierLot: 'L1', quantityKg: 100 },
      { id: 'r-2', dbcorpCode: 'AD5241', sqDescription: 'CATALISADOR ZN-12', supplierLot: 'L2', quantityKg: 200 },
    ],
  },
  conference: {
    revision: 2,
    status: 'aberta',
    okByRowId: {},
    countOkByRowId: {},
    labelsByRowId: {},
    receiptStatus: '',
    nfNumber: '',
    notes: '',
    unloadStartAt: '',
    unloadEndAt: '',
    labelingOk: false,
  },
}

// matchMedia controlável: min-width, max-width e pointer (padrão `fine`); `rotate` avisa quem ouve (girar o aparelho).
function stubDevice(initialWidth, { pointer: initialPointer = 'fine' } = {}) {
  let width = initialWidth
  const pointer = initialPointer
  const subscribers = new Set()
  const matchesFor = (query) => {
    const min = /min-width:\s*(\d+)px/.exec(query)
    const max = /max-width:\s*(\d+)px/.exec(query)
    const pointerMatch = /pointer:\s*(\w+)/.exec(query)
    if (min && width < Number(min[1])) return false
    if (max && width > Number(max[1])) return false
    if (pointerMatch && pointer !== pointerMatch[1]) return false
    return Boolean(min || max || pointerMatch)
  }
  window.matchMedia = (query) => ({
    get matches() {
      return matchesFor(query)
    },
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: (type, handler) => {
      if (type === 'change') subscribers.add({ query, handler })
    },
    removeEventListener: (type, handler) => {
      for (const item of [...subscribers]) if (item.handler === handler) subscribers.delete(item)
    },
    dispatchEvent: () => false,
  })
  return {
    rotate(next) {
      width = next
      act(() => {
        subscribers.forEach(({ query, handler }) => handler({ matches: matchesFor(query), media: query }))
      })
    },
  }
}

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>
}

function renderPage({ path = '/conferencia' } = {}) {
  mockUseAuth.mockReturnValue({ profile: LOGISTICA, logout: vi.fn() })
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={[path]}>
        <UnsavedChangesProvider>
          <Routes>
            <Route path="/processos" element={<div>Tela de Chegadas</div>} />
            <Route path="/conferencia" element={<ConferencePage />} />
          </Routes>
          <LocationProbe />
        </UnsavedChangesProvider>
      </MemoryRouter>
    </ToastProvider>
  )
}

const page = () => document.querySelector('.ccf-page')

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 25, 10, 0))
  resetCargoConferenceCache()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  mockListProcesses.mockResolvedValue([GOOYER, NOVA])
  mockGetCargoReport.mockImplementation(async () => structuredClone(REPORT))
})

afterEach(() => {
  vi.useRealTimers()
  window.matchMedia = originalMatchMedia
  document.body.className = ''
  console.error.mockRestore?.()
})

describe('tablet de toque: abre a conferência', () => {
  it('800 px com toque: mostra a lista (sem o aviso do computador) em .ccf-page--tablet', async () => {
    stubDevice(800, { pointer: 'coarse' })
    renderPage()
    expect(await screen.findByRole('button', { name: /GOOYER SEA 001-26/ })).toBeInTheDocument()
    expect(screen.queryByText(/para celular e tablet/)).not.toBeInTheDocument()
    expect(page()).toHaveClass('ccf-page--tablet')
    expect(page()).not.toHaveClass('ccf-page--wide')
    expect(page()).not.toHaveClass('ccf-page--has-detail')
    expect(document.body).toHaveClass('ccf-tablet')
    expect(page().querySelector('.ccf-split__list')).not.toBeNull()
    // Sem processo aberto o painel de detalhe mostra o estado vazio.
    expect(page().querySelector('.ccf-split__detail')).toHaveTextContent('Escolha um processo na lista')
  })

  it('abrir um processo liga .ccf-page--has-detail e a lista segue no DOM', async () => {
    stubDevice(800, { pointer: 'coarse' })
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: /GOOYER SEA 001-26/ }))
    expect(await screen.findByRole('tablist')).toBeInTheDocument()
    expect(page()).toHaveClass('ccf-page--has-detail')
    expect(screen.getByTestId('location')).toHaveTextContent('/conferencia?processo=p1')
    expect(page().querySelector('.ccf-split__list')).toHaveTextContent('GOOYER SEA 001-26')
    expect(page().querySelector('.ccf-split__detail .ccf-screen')).not.toBeNull()
    expect(page().querySelector('.ccf-entry[aria-current="true"]')).toHaveTextContent('GOOYER SEA 001-26')
  })

  it('o aviso do computador segue a 1280 px com mouse', () => {
    stubDevice(1280, { pointer: 'fine' })
    renderPage()
    expect(screen.getByText(/A aba Conferência é para celular e tablet\./)).toBeInTheDocument()
    expect(document.body).not.toHaveClass('ccf-tablet')
    expect(mockListProcesses).not.toHaveBeenCalled()
  })
})

describe('tablet de toque: girar não desmonta nem perde o digitado', () => {
  it('marca um lote a 800, gira para 1280 e volta: mesma tela (mesmo nó) e a marcação continua', async () => {
    const device = stubDevice(800, { pointer: 'coarse' })
    const user = userEvent.setup()
    renderPage({ path: '/conferencia?processo=p1' })
    await screen.findByRole('tablist')
    await user.click(screen.getByRole('button', { name: 'Abrir POLIOL PE-3000' }))
    await user.click(screen.getByRole('button', { name: 'OK? do Lote L1' }))
    expect(screen.getByRole('button', { name: 'OK? do Lote L1' })).toHaveAttribute('aria-pressed', 'true')
    const screenNode = document.querySelector('.ccf-screen')
    expect(screenNode).not.toBeNull()

    device.rotate(1280)
    expect(page()).toHaveClass('ccf-page--wide')
    expect(document.body).toHaveClass('ccf-tablet-wide')
    expect(document.querySelector('.ccf-screen')).toBe(screenNode)
    expect(screen.getByRole('button', { name: 'OK? do Lote L1' })).toHaveAttribute('aria-pressed', 'true')

    device.rotate(800)
    expect(page()).not.toHaveClass('ccf-page--wide')
    expect(document.body).not.toHaveClass('ccf-tablet-wide')
    expect(document.querySelector('.ccf-screen')).toBe(screenNode)
    expect(screen.getByRole('button', { name: 'OK? do Lote L1' })).toHaveAttribute('aria-pressed', 'true')
  })
})

describe('tablet de toque, paisagem larga: master-detail e guarda de alteração não salva', () => {
  it('com alteração não salva, clicar em outro processo pede confirmação e NÃO troca; "Continuar editando" mantém', async () => {
    stubDevice(1280, { pointer: 'coarse' })
    const user = userEvent.setup()
    renderPage({ path: '/conferencia?processo=p1' })
    await screen.findByRole('tablist')
    await user.click(screen.getByRole('button', { name: 'Abrir POLIOL PE-3000' }))
    await user.click(screen.getByRole('button', { name: 'OK? do Lote L1' }))

    await user.click(screen.getByRole('button', { name: /NOVA SEA 034-26/ }))
    expect(await screen.findByText('Descartar alterações?')).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent('/conferencia?processo=p1')

    await user.click(screen.getByRole('button', { name: 'Continuar editando' }))
    expect(screen.getByTestId('location')).toHaveTextContent('/conferencia?processo=p1')
    expect(screen.getByRole('button', { name: 'OK? do Lote L1' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('"Descartar alterações" troca de processo', async () => {
    stubDevice(1280, { pointer: 'coarse' })
    const user = userEvent.setup()
    renderPage({ path: '/conferencia?processo=p1' })
    await screen.findByRole('tablist')
    await user.click(screen.getByRole('button', { name: 'Abrir POLIOL PE-3000' }))
    await user.click(screen.getByRole('button', { name: 'OK? do Lote L1' }))
    await user.click(screen.getByRole('button', { name: /NOVA SEA 034-26/ }))
    await user.click(await screen.findByRole('button', { name: 'Descartar alterações' }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/conferencia?processo=p3'))
  })

  it('sem alteração, troca na hora e o cartão novo fica com aria-current="true"', async () => {
    stubDevice(1280, { pointer: 'coarse' })
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: /GOOYER SEA 001-26/ }))
    await screen.findByRole('tablist')
    expect(page()).toHaveClass('ccf-page--wide', 'ccf-page--has-detail')
    // Lado a lado: a lista e o detalhe existem ao mesmo tempo.
    expect(page().querySelector('.ccf-split__list')).not.toBeNull()
    expect(page().querySelector('.ccf-split__detail .ccf-screen')).not.toBeNull()

    await user.click(screen.getByRole('button', { name: /NOVA SEA 034-26/ }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/conferencia?processo=p3'))
    expect(screen.queryByText('Descartar alterações?')).not.toBeInTheDocument()
    await waitFor(() =>
      expect(page().querySelector('.ccf-entry[aria-current="true"]')).toHaveTextContent('NOVA SEA 034-26')
    )
    expect(page().querySelectorAll('.ccf-entry[aria-current="true"]')).toHaveLength(1)
  })

  it('clicar no processo que já está aberto não pede confirmação nem navega', async () => {
    stubDevice(1280, { pointer: 'coarse' })
    const user = userEvent.setup()
    renderPage({ path: '/conferencia?processo=p1' })
    await screen.findByRole('tablist')
    await user.click(screen.getByRole('button', { name: 'Abrir POLIOL PE-3000' }))
    await user.click(screen.getByRole('button', { name: 'OK? do Lote L1' }))
    await user.click(page().querySelector('.ccf-entry[aria-current="true"]'))
    expect(screen.queryByText('Descartar alterações?')).not.toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent('/conferencia?processo=p1')
  })
})

describe('celular (regressão)', () => {
  it('375 px com toque: sem .ccf-page--tablet e com o comportamento antigo (lista OU detalhe)', async () => {
    stubDevice(375, { pointer: 'coarse' })
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: /GOOYER SEA 001-26/ }))
    await screen.findByRole('tablist')
    expect(document.querySelector('.ccf-page--tablet')).toBeNull()
    expect(document.querySelector('.ccf-split__list')).toBeNull()
    expect(page()).toHaveClass('ccf-page--detail', 'ccf-page--nav')
    expect(document.body).not.toHaveClass('ccf-tablet')
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
  })
})
