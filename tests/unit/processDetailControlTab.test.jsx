// Visibilidade da aba "Controle" no detalhe do processo (C3): so admin e so no desktop. A aba em si e mockada.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const mockRendered = vi.fn()

vi.mock('../../src/services/processEventsRepository', () => ({ listProcessEvents: vi.fn().mockResolvedValue([]) }))
vi.mock('../../src/services/processDocumentsRepository', () => ({
  listProcessDocuments: vi.fn().mockResolvedValue([]),
  uploadProcessDocument: vi.fn(),
  deleteProcessDocument: vi.fn(),
  downloadProcessDocumentBlob: vi.fn(),
  saveBlobAsFile: vi.fn(),
  setInvoicePackingListLink: vi.fn(),
  renameAdditionalDocument: vi.fn(),
}))
vi.mock('../../src/features/controle/ProcessControlTab', () => ({
  default: (props) => {
    mockRendered(props)
    return <div data-testid="process-control-tab">{`controle de ${props.process.id}`}</div>
  },
}))

import ProcessDetailView from '../../src/features/processes/ProcessDetailView'

function installMatchMedia({ desktop }) {
  window.matchMedia = vi.fn((query) => ({
    matches: query.includes('1041') ? desktop : false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }))
}

const ORIGINAL_MATCH_MEDIA = window.matchMedia

function buildProps(overrides = {}) {
  return {
    selectedProcess: {
      id: 'p-1',
      name: 'TESTE FCL 001-26',
      category: 'FCL',
      processNumber: '1001',
      destination: 'Itajaí',
      processStatus: 'Aguardando registro da DUIMP',
      etd: '2030-03-11',
      eta: '2030-04-20',
      containers: [],
      items: [],
      licenses: [],
      collectionWindows: [],
      postReceiptImages: [],
    },
    detailTab: 'general',
    isAdmin: true,
    canSeeName: true,
    isSaving: false,
    favoriteProcessIds: [],
    canEditPostReceiptNotes: false,
    canEditSelectedCollectionStatus: false,
    itemSearchTerm: '',
    selectedItemName: '',
    processMessages: [],
    isLoadingMessages: false,
    messageDraft: '',
    deletingMessageId: '',
    isSendingMessage: false,
    messageLimitReached: false,
    remainingMessages: 8,
    hasUnlimitedMessages: false,
    visibleProcessItems: [],
    relatedActiveProcesses: [],
    selectedProcessPostReceiptImages: [],
    profile: { name: 'Admin', role: 'admin' },
    itemsSectionRef: { current: null },
    onDetailTabChange: vi.fn(),
    onSetItemSearchTerm: vi.fn(),
    onMessageDraftChange: vi.fn(),
    onOpenRelatedItemTab: vi.fn(),
    onOpenProcessDetail: vi.fn(),
    onToggleFavorite: vi.fn(),
    onSetViewModeList: vi.fn(),
    onEditMode: vi.fn(),
    onPostReceiptEditMode: vi.fn(),
    onCollectionStatusEditMode: vi.fn(),
    onOpenPostReceiptGallery: vi.fn(),
    onDeleteProcess: vi.fn(),
    onSendMessage: vi.fn(),
    onDeleteMessage: vi.fn(),
    ...overrides,
  }
}

function renderDetail(overrides = {}) {
  const props = buildProps(overrides)
  return { ...render(<ProcessDetailView {...props} />), props }
}

beforeEach(() => {
  installMatchMedia({ desktop: true })
})

afterEach(() => {
  window.matchMedia = ORIGINAL_MATCH_MEDIA
  vi.clearAllMocks()
})

describe('aba Controle no detalhe do processo', () => {
  it('admin no desktop ve a aba "Controle" por ultimo, com cadeado', () => {
    renderDetail()
    const tabs = within(screen.getByRole('tablist', { name: 'Seções do processo' })).getAllByRole('tab')
    expect(tabs[tabs.length - 1]).toHaveAccessibleName('Controle')
    expect(tabs[tabs.length - 1].querySelector('svg')).not.toBeNull()
    expect(screen.queryByTestId('process-control-tab')).toBeNull()
  })

  it('clicar na aba chama onDetailTabChange("controle")', async () => {
    const user = userEvent.setup()
    const { props } = renderDetail()
    await user.click(screen.getByRole('tab', { name: 'Controle' }))
    expect(props.onDetailTabChange).toHaveBeenLastCalledWith('controle')
  })

  it('com detailTab "controle" o admin ve o conteudo do processo aberto (chunk carregado sob demanda)', async () => {
    renderDetail({ detailTab: 'controle' })
    expect(await screen.findByTestId('process-control-tab')).toHaveTextContent('controle de p-1')
    expect(mockRendered.mock.calls[0][0]).toMatchObject({ profile: { role: 'admin' } })
    expect(screen.getByRole('tab', { name: 'Controle' })).toHaveAttribute('aria-selected', 'true')
  })

  it.each([
    ['user', 'user'],
    ['logistica', 'logistica'],
    ['tecnico', 'tecnico'],
    ['faturamento', 'faturamento'],
  ])('perfil %s nao ve a aba e o deep link cai em Detalhes gerais, sem renderizar o Controle', (_label, role) => {
    renderDetail({ isAdmin: false, profile: { name: 'Fulano', role }, detailTab: 'controle' })
    expect(screen.queryByRole('tab', { name: 'Controle' })).toBeNull()
    expect(screen.getByRole('tab', { name: 'Detalhes gerais' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByTestId('process-control-tab')).toBeNull()
    expect(mockRendered).not.toHaveBeenCalled()
  })

  it('isAdmin verdadeiro com perfil que nao e admin tambem nao ve a aba', () => {
    renderDetail({ isAdmin: true, profile: { name: 'Fulano', role: 'logistica' } })
    expect(screen.queryByRole('tab', { name: 'Controle' })).toBeNull()
  })

  it('admin no tablet/celular (fora do desktop) nao tem a aba e o deep link nao renderiza o Controle', () => {
    installMatchMedia({ desktop: false })
    renderDetail({ detailTab: 'controle' })
    expect(screen.queryByRole('tab', { name: 'Controle' })).toBeNull()
    // a aba ativa volta para Detalhes gerais (o seletor nativo do tablet/celular não fica sem seção)
    const select = screen.getByRole('combobox', { name: 'Seção do processo' })
    expect(select).toHaveValue('general')
    expect(within(select).queryByRole('option', { name: 'Controle' })).toBeNull()
    expect(screen.queryByTestId('process-control-tab')).toBeNull()
    expect(mockRendered).not.toHaveBeenCalled()
  })
})
