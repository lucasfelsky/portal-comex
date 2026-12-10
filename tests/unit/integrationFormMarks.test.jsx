// Aviso "Atualizações" no formulário "Editar processo" (fatia 7a): marcadores das integrações (verde "atualizou",
// âmbar "o Hub discorda", cinza "aplicado no rascunho"), banner no topo, "Marcar como visto", pares, foco e acesso.
// Firebase mockado ponta a ponta (getDoc/updateDoc): o repositório, o hook, o modelo e o formulário são os reais.
// Só dados sintéticos (repo público: nada de processo, navio ou DUIMP reais).
//
// @vitest-environment jsdom

import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const { mockDoc, mockGetDoc, mockUpdateDoc, state } = vi.hoisted(() => ({
  mockDoc: vi.fn((...args) => ({ kind: 'doc', args })),
  mockGetDoc: vi.fn(),
  mockUpdateDoc: vi.fn(),
  state: { configured: true },
}))

vi.mock('../../src/lib/firebase', () => ({
  get isFirebaseConfigured() {
    return state.configured
  },
  firestore: {},
}))

vi.mock('firebase/firestore/lite', () => ({
  collection: vi.fn(),
  doc: (...args) => mockDoc(...args),
  getDoc: (...args) => mockGetDoc(...args),
  getDocs: vi.fn(),
  query: vi.fn(),
  serverTimestamp: () => ({ __serverTimestamp: true }),
  updateDoc: (...args) => mockUpdateDoc(...args),
  where: vi.fn(),
}))

import ProcessForm from '../../src/features/processes/ProcessForm'

const STAMP = '2026-12-10 11:49:30'
const ACTOR = { uid: 'u-admin', name: 'Admin Teste', email: 'admin@teste.example' }

function row(overrides = {}) {
  return {
    field: 'eta',
    label: 'ETA',
    before: '2026-12-13',
    after: '2026-12-18',
    deltaDays: 5,
    cardKey: 'eta',
    status: 'aplicado',
    note: '',
    ...overrides,
  }
}

function group(rows, overrides = {}) {
  return { source: 'dbcorp-hub', at: STAMP, mode: 'aplicar', rows, ...overrides }
}

const GREEN_ETA = row()
const GREEN_DUIMP = row({
  field: 'duimpNumber',
  label: 'Nº da DUIMP',
  before: '',
  after: '26BR0000123456-7',
  deltaDays: null,
  cardKey: 'duimp',
})
const ASK_VESSEL = row({
  field: 'vesselName',
  label: 'Navio',
  before: 'NAVIO TESTE A',
  after: 'NAVIO TESTE B',
  deltaDays: null,
  cardKey: 'vessel',
  status: 'editado_a_mao',
  note: 'primeiro contato: valor do Portal mantido',
})
const ASK_VOYAGE = row({
  field: 'voyage',
  label: 'Viagem',
  before: '112W',
  after: '114E',
  deltaDays: null,
  cardKey: 'vessel',
  status: 'editado_a_mao',
  note: 'primeiro contato: valor do Portal mantido',
})
const ASK_ETD = row({
  field: 'etd',
  label: 'ETD',
  before: '2026-12-03',
  after: '2026-12-05',
  deltaDays: 2,
  cardKey: 'etd',
  status: 'editado_a_mao',
  note: 'não aplicado (editado à mão)',
})

// O cenário do mock aprovado: ETA e DUIMP atualizados (verde) + navio e viagem aguardando decisão (âmbar).
const MOCK_GROUPS = [group([GREEN_ETA, GREEN_DUIMP, ASK_VESSEL, ASK_VOYAGE])]

function serveGroups(groups, extra = {}) {
  const lastAt = groups.length > 0 ? groups[groups.length - 1].at : ''
  const data = { pending: true, lastAt, seenUpTo: '', groups, ...extra }
  mockGetDoc.mockResolvedValue({ id: 'p-1', exists: () => true, data: () => data })
}

function makeDraft(overrides = {}) {
  return {
    id: 'p-1',
    name: 'BETA SEA 904-26',
    category: 'FCL',
    destination: '',
    processNumber: '9036',
    etd: '',
    eta: '',
    warehouseDeliveryDateOverride: '',
    etaOriginal: '',
    processStatus: 'Aguardando Embarque',
    containerQuantity: 0,
    palletQuantity: 0,
    processNotes: '',
    carrierName: '',
    licenses: [],
    berthed: false,
    cargoPresenceInformed: false,
    arrived: false,
    duimpStatus: '',
    parameterizationChannel: '',
    duimpNumber: '',
    duimpRegisteredAt: '',
    parameterizedAt: '',
    customsInspectionScheduledAt: '',
    customsRequirement: false,
    customsRequirementNotes: '',
    collectionStatus: '',
    collectionWindows: [],
    dtaStatus: '',
    dtaLoadingScheduledAt: '',
    dtaArrivalAtItajai: '',
    items: [],
    supplierName: '',
    originLocation: '',
    incoterm: '',
    forwarderName: '',
    unNumber: '',
    imoClass: '',
    shippedAt: '',
    vesselName: '',
    voyage: '',
    vesselImo: '',
    flightNumber: '',
    masterBl: '',
    houseBl: '',
    mawb: '',
    hawb: '',
    transshipmentPort: '',
    transshipmentEtd: '',
    dangerousGoods: false,
    transshipment: false,
    grossWeightKg: 0,
    volumeM3: 0,
    chargeableWeightKg: 0,
    packagesQuantity: 0,
    containers: [],
    berthedAt: '',
    arrivedAt: '',
    cargoPresenceInformedAt: '',
    ceMercante: '',
    ceHouse: '',
    terminalName: '',
    freeTimeDays: '',
    demurrageDailyRateUsd: '',
    migratedApproxFields: [],
    purchaseOrders: [],
    ...overrides,
  }
}

// Rascunho do cenário do mock (navio e viagem do Portal diferentes do Hub; DUIMP do Hub já aplicada no processo).
const BASE_DRAFT = {
  etd: '2026-12-03',
  eta: '2026-12-18',
  shippedAt: '2026-12-03',
  vesselName: 'NAVIO TESTE A',
  voyage: '112W',
  duimpNumber: '26BR0000123456-7',
  duimpRegisteredAt: '2026-12-09T10:00',
}

function Harness({ initial, integrationUpdates, erpReference = null, spy, viewMode = 'edit' }) {
  const [draft, setDraft] = useState(initial)
  const onDraftChange = (field, value) => {
    spy?.(field, value)
    setDraft((current) => ({ ...current, [field]: value }))
  }
  return (
    <ProcessForm
      viewMode={viewMode}
      draft={draft}
      isSaving={false}
      isImportingItems={false}
      canShowMaritimeFlow
      canShowAirFlow={false}
      itemsFileInputRef={{ current: null }}
      channelOptions={['Verde', 'Amarelo', 'Vermelho']}
      collectionStatusOptions={['Coleta Pendente', 'Coleta Agendada']}
      dtaStatusOptions={['Registrada']}
      processCategoryOptions={['FCL', 'LCL', 'AEREO', 'CONSOLIDADO']}
      onDraftChange={onDraftChange}
      onSetViewModeList={vi.fn()}
      onSave={vi.fn()}
      onImportItemsFile={vi.fn()}
      onAddItem={vi.fn()}
      onItemChange={vi.fn()}
      onRemoveItem={vi.fn()}
      onClickCapture={vi.fn()}
      erpReference={erpReference}
      integrationUpdates={integrationUpdates}
    />
  )
}

const stepsRow = () => screen.getByLabelText('Etapas do cadastro')
const goToStep = (user, name) => user.click(within(stepsRow()).getByRole('button', { name }))

async function openForm({
  draft = {},
  groups = MOCK_GROUPS,
  extra,
  onSeen = vi.fn(),
  spy,
  integrationUpdates,
  erpReference,
} = {}) {
  const user = userEvent.setup()
  if (groups) serveGroups(groups, extra)
  const utils = render(
    <Harness
      initial={makeDraft({ ...BASE_DRAFT, ...draft })}
      integrationUpdates={integrationUpdates === undefined ? { actor: ACTOR, onSeen } : integrationUpdates}
      erpReference={erpReference}
      spy={spy}
    />
  )
  return { user, onSeen, ...utils }
}

const markIn = (container, kind) => container.querySelectorAll(`[data-integration-mark="${kind}"]`)
const bannerOf = (container) => container.querySelector('.upd-banner')

beforeEach(() => {
  state.configured = true
  mockGetDoc.mockReset()
  mockUpdateDoc.mockReset()
  mockUpdateDoc.mockResolvedValue(undefined)
  mockDoc.mockClear()
  window.matchMedia = undefined
})

afterEach(() => vi.restoreAllMocks())

describe('marcadores no formulário (cenário do mock aprovado)', () => {
  it('verde: ETA mostra "<Fonte> atualizou · dd/mm HH:mm" (carimbo com segundos, sem segundos na tela) e "antes → depois (+N dias)"', async () => {
    const { user } = await openForm()
    await goToStep(user, 'Embarque')
    const pill = await screen.findByText('ADMB Hub atualizou · 10/12 11:49')
    const mark = pill.closest('.upd-mark')
    expect(mark).toHaveTextContent('antes: 13/12/2026 → 18/12/2026 (+5 dias)')
    expect(mark.closest('.erp-form-field')).toContainElement(screen.getByLabelText('ETA'))
    expect(mark.querySelector('s')).toHaveTextContent('13/12/2026')
  })

  it('o carimbo antigo (HH:mm) também funciona', async () => {
    const { user } = await openForm({ groups: [group([GREEN_ETA], { at: '2026-12-09 14:18' })] })
    await goToStep(user, 'Embarque')
    expect(await screen.findByText('ADMB Hub atualizou · 09/12 14:18')).toBeInTheDocument()
  })

  it('verde sem valor antes (DUIMP): "preencheu" e "antes: vazio"', async () => {
    const { user } = await openForm()
    await goToStep(user, 'Chegada e liberação')
    const pill = await screen.findByText('ADMB Hub preencheu · 10/12 11:49')
    expect(pill.closest('.upd-mark')).toHaveTextContent('antes: vazio')
  })

  it('âmbar: "Hub tem <valor>" em navio e em viagem, com Aplicar e Manter o meu e a nota só na primeira linha do par', async () => {
    const { user, container } = await openForm()
    await goToStep(user, 'Embarque')
    expect(await screen.findByText('Hub tem NAVIO TESTE B')).toBeInTheDocument()
    expect(screen.getByText('Hub tem 114E')).toBeInTheDocument()
    expect(markIn(container, 'ask')).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'Aplicar navio e viagem do Hub' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: /^Manter o meu/ })).toHaveLength(2)
    const notes = screen.getAllByText(/Primeiro contato: valor do Portal mantido/)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toHaveTextContent('Navio e viagem andam juntos.')
    expect(notes[0].closest('.erp-form-field')).toContainElement(screen.getByLabelText('Navio'))
  })

  it('banner no topo: "N campos atualizados pelo <fonte> · M aguardando a sua decisão (campos)" + Marcar como visto', async () => {
    const { user, container } = await openForm()
    await goToStep(user, 'Embarque')
    await screen.findByText('Hub tem 114E')
    const banner = bannerOf(container)
    expect(banner).toHaveTextContent('2 campos atualizados pelo ADMB Hub · 1 aguardando a sua decisão (navio e viagem).')
    expect(within(banner).getByRole('button', { name: 'Marcar como visto' })).toBeInTheDocument()
  })

  it('o banner aparece em qualquer passo (topo do formulário)', async () => {
    const { container } = await openForm()
    await waitFor(() => expect(bannerOf(container)).not.toBeNull())
    expect(screen.getByText(/Passo 1 de 6/)).toBeInTheDocument()
  })
})

describe('Aplicar, Desfazer, Manter o meu e Rever (decisão do par, só no rascunho)', () => {
  it('Aplicar grava navio E viagem no rascunho (onDraftChange), destaca os inputs e vira cinza com Desfazer; nada vai ao Firestore', async () => {
    const spy = vi.fn()
    const { user, container } = await openForm({ spy })
    await goToStep(user, 'Embarque')
    await user.click((await screen.findAllByRole('button', { name: 'Aplicar navio e viagem do Hub' }))[0])

    expect(spy).toHaveBeenCalledWith('vesselName', 'NAVIO TESTE B')
    expect(spy).toHaveBeenCalledWith('voyage', '114E')
    expect(screen.getByLabelText('Navio')).toHaveValue('NAVIO TESTE B')
    expect(screen.getByLabelText('Viagem')).toHaveValue('114E')
    expect(screen.getByLabelText('Navio')).toHaveClass('text-input', 'upd-in-draft')
    expect(screen.getByLabelText('Viagem')).toHaveClass('upd-in-draft')
    expect(markIn(container, 'ask')).toHaveLength(0)
    expect(markIn(container, 'draft')).toHaveLength(2)
    expect(screen.getAllByText('Valor do Hub no rascunho')).toHaveLength(2)
    expect(screen.getAllByText('salve para gravar')).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'Desfazer a aplicação de navio e viagem' })).toHaveLength(2)
    expect(bannerOf(container)).toHaveTextContent('2 campos atualizados pelo ADMB Hub.')
    expect(bannerOf(container)).not.toHaveTextContent('aguardando')
    expect(mockUpdateDoc).not.toHaveBeenCalled()
  })

  it('Aplicar a partir da Viagem também aplica o par; Desfazer devolve os dois valores anteriores do rascunho', async () => {
    const spy = vi.fn()
    const { user, container } = await openForm({ spy })
    await goToStep(user, 'Embarque')
    const viagemWrapper = (await screen.findByLabelText('Viagem')).closest('.erp-form-field')
    await user.click(within(viagemWrapper).getByRole('button', { name: 'Aplicar navio e viagem do Hub' }))
    expect(screen.getByLabelText('Navio')).toHaveValue('NAVIO TESTE B')

    spy.mockClear()
    await user.click(screen.getAllByRole('button', { name: 'Desfazer a aplicação de navio e viagem' })[0])
    expect(spy).toHaveBeenCalledWith('vesselName', 'NAVIO TESTE A')
    expect(spy).toHaveBeenCalledWith('voyage', '112W')
    expect(screen.getByLabelText('Navio')).toHaveValue('NAVIO TESTE A')
    expect(screen.getByLabelText('Navio')).not.toHaveClass('upd-in-draft')
    expect(markIn(container, 'draft')).toHaveLength(0)
    expect(markIn(container, 'ask')).toHaveLength(2)
    expect(bannerOf(container)).toHaveTextContent('1 aguardando a sua decisão (navio e viagem)')
  })

  it('Desfazer restaura o que estava no rascunho (inclusive uma digitação do Admin antes do Aplicar)', async () => {
    const { user } = await openForm()
    await goToStep(user, 'Embarque')
    const navio = await screen.findByLabelText('Navio')
    await user.clear(navio)
    await user.type(navio, 'NAVIO DIGITADO')
    await user.click(screen.getAllByRole('button', { name: 'Aplicar navio e viagem do Hub' })[0])
    expect(navio).toHaveValue('NAVIO TESTE B')
    await user.click(screen.getAllByRole('button', { name: /^Desfazer/ })[0])
    expect(navio).toHaveValue('NAVIO DIGITADO')
  })

  it('Manter o meu mantém o par (pílula cinza "Mantido o valor do Portal" + Rever), sem tocar o rascunho', async () => {
    const spy = vi.fn()
    const { user, container } = await openForm({ spy })
    await goToStep(user, 'Embarque')
    await user.click((await screen.findAllByRole('button', { name: /^Manter o meu/ }))[1])
    expect(spy).not.toHaveBeenCalled()
    expect(screen.getAllByText('Mantido o valor do Portal')).toHaveLength(2)
    expect(markIn(container, 'kept')).toHaveLength(2)
    expect(screen.getByLabelText('Navio')).toHaveValue('NAVIO TESTE A')
    expect(bannerOf(container)).toHaveTextContent('2 campos atualizados pelo ADMB Hub.')
    expect(bannerOf(container)).not.toHaveTextContent('aguardando')

    await user.click(screen.getAllByRole('button', { name: /^Rever/ })[0])
    expect(markIn(container, 'kept')).toHaveLength(0)
    expect(screen.getByText('Hub tem NAVIO TESTE B')).toBeInTheDocument()
    expect(bannerOf(container)).toHaveTextContent('1 aguardando a sua decisão (navio e viagem)')
  })

  it('Aplicar a partir do estado "mantido" (Rever, depois Aplicar) funciona', async () => {
    const { user } = await openForm()
    await goToStep(user, 'Embarque')
    await user.click((await screen.findAllByRole('button', { name: /^Manter o meu/ }))[0])
    await user.click(screen.getAllByRole('button', { name: /^Rever/ })[0])
    await user.click(screen.getAllByRole('button', { name: 'Aplicar navio e viagem do Hub' })[0])
    expect(screen.getByLabelText('Navio')).toHaveValue('NAVIO TESTE B')
  })

  it('o Hub concorda (rascunho já igual ao valor do Hub, sem diferença de caixa ou pontuação): nada de âmbar', async () => {
    const { user, container } = await openForm({ draft: { vesselName: 'navio teste b', voyage: '114-e' } })
    await goToStep(user, 'Embarque')
    await screen.findByText('ADMB Hub atualizou · 10/12 11:49')
    expect(markIn(container, 'ask')).toHaveLength(0)
    expect(bannerOf(container)).not.toHaveTextContent('aguardando')
  })

  it('ETD âmbar (campo sozinho): Aplicar grava só o ETD', async () => {
    const spy = vi.fn()
    const { user } = await openForm({ groups: [group([ASK_ETD])], spy })
    await goToStep(user, 'Embarque')
    expect(await screen.findByText('Hub tem 05/12/2026')).toBeInTheDocument()
    expect(screen.getByText('Não aplicado (editado à mão).')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Aplicar ETD do Hub' }))
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith('etd', '2026-12-05')
    expect(screen.getByLabelText('ETD')).toHaveClass('upd-in-draft')
  })

  it('DUIMP (par número + registro): Aplicar grava os dois; o dia sem hora vira T00:00 no campo de data e hora', async () => {
    const spy = vi.fn()
    const askNumber = row({
      field: 'duimpNumber',
      label: 'Nº da DUIMP',
      before: '26BR0000000001-1',
      after: '26BR0000123456-7',
      deltaDays: null,
      cardKey: 'duimp',
      status: 'editado_a_mao',
      note: 'não aplicado (editado à mão)',
    })
    const askDate = row({
      field: 'duimpRegisteredAt',
      label: 'Registro da DUIMP',
      before: '2026-12-09T10:00',
      after: '2026-12-11',
      deltaDays: 2,
      cardKey: 'duimp',
      status: 'editado_a_mao',
      note: 'não aplicado (editado à mão)',
    })
    const { user } = await openForm({
      draft: { duimpNumber: '26BR0000000001-1' },
      groups: [group([askNumber, askDate])],
      spy,
    })
    await goToStep(user, 'Chegada e liberação')
    expect(await screen.findByText('Hub tem 26BR0000123456-7')).toBeInTheDocument()
    expect(screen.getByText('Hub tem 11/12/2026')).toBeInTheDocument()
    await user.click(screen.getAllByRole('button', { name: 'Aplicar número e data da DUIMP do Hub' })[0])
    expect(spy).toHaveBeenCalledWith('duimpNumber', '26BR0000123456-7')
    expect(spy).toHaveBeenCalledWith('duimpRegisteredAt', '2026-12-11T00:00')
  })
})

describe('Marcar como visto', () => {
  it('chama markIntegrationUpdatesSeen com o lastAt exatamente como veio (com segundos), some o verde e o âmbar fica', async () => {
    const onSeen = vi.fn()
    const { user, container } = await openForm({ onSeen })
    await goToStep(user, 'Embarque')
    await screen.findByText('ADMB Hub atualizou · 10/12 11:49')

    await user.click(within(bannerOf(container)).getByRole('button', { name: 'Marcar como visto' }))
    await waitFor(() => expect(mockUpdateDoc).toHaveBeenCalledTimes(1))
    const [ref, payload] = mockUpdateDoc.mock.calls[0]
    expect(ref).toEqual({ kind: 'doc', args: [{}, 'integrationUpdates', 'p-1'] })
    expect(payload).toMatchObject({
      pending: false,
      seenUpTo: STAMP,
      seenById: 'u-admin',
      seenByName: 'Admin Teste',
    })
    expect(Object.keys(payload).sort()).toEqual(['pending', 'seenAt', 'seenById', 'seenByName', 'seenUpTo'])
    expect(onSeen).toHaveBeenCalledWith('p-1')

    await waitFor(() => expect(screen.queryByText('ADMB Hub atualizou · 10/12 11:49')).not.toBeInTheDocument())
    expect(markIn(container, 'updated')).toHaveLength(0)
    expect(markIn(container, 'ask')).toHaveLength(2)
    expect(bannerOf(container)).toHaveTextContent(
      'Nenhum campo novo atualizado · 1 aguardando a sua decisão (navio e viagem).'
    )
    expect(within(bannerOf(container)).queryByRole('button', { name: 'Marcar como visto' })).not.toBeInTheDocument()
    expect(bannerOf(container)).toHaveFocus()
  })

  it('sem nada pendente depois do visto: faixa "Em dia"', async () => {
    const { container } = await openForm({ groups: [group([GREEN_ETA])] })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Marcar como visto' }))
    await waitFor(() =>
      expect(bannerOf(container)).toHaveTextContent('Em dia: nenhuma atualização automática pendente neste processo.')
    )
    expect(bannerOf(container)).toHaveClass('upd-banner--ok')
  })

  it('o âmbar sobrevive à reabertura do formulário (documento já visto) enquanto o Hub discordar; o verde não volta', async () => {
    const { user, container } = await openForm({ extra: { pending: false, seenUpTo: STAMP } })
    await goToStep(user, 'Embarque')
    expect(await screen.findByText('Hub tem NAVIO TESTE B')).toBeInTheDocument()
    expect(markIn(container, 'updated')).toHaveLength(0)
    expect(bannerOf(container)).toHaveTextContent(
      'Nenhum campo novo atualizado · 1 aguardando a sua decisão (navio e viagem).'
    )
  })

  it('visto com carimbo antigo (HH:mm) e grupo novo com segundos: só o grupo novo é não visto (comparação de texto)', async () => {
    const older = group([GREEN_ETA], { at: '2026-12-10 11:49' })
    const newer = group(
      [row({ field: 'etd', label: 'ETD', before: '2026-12-01', after: '2026-12-03', deltaDays: 2 })],
      { at: '2026-12-10 11:49:30' }
    )
    const { user } = await openForm({
      groups: [older, newer],
      extra: { pending: false, seenUpTo: '2026-12-10 11:49' },
    })
    await goToStep(user, 'Embarque')
    expect(await screen.findByText('ADMB Hub atualizou · 10/12 11:49')).toBeInTheDocument()
    expect(screen.getAllByText(/atualizou ·/)).toHaveLength(1)
    expect(screen.getByLabelText('ETD').closest('.erp-form-field')).toHaveTextContent(
      'antes: 01/12/2026 → 03/12/2026 (+2 dias)'
    )
  })

  it('permission-denied (chegou aviso mais novo): recarrega e avisa, sem derrubar o formulário', async () => {
    mockUpdateDoc.mockRejectedValue(Object.assign(new Error('negado'), { code: 'permission-denied' }))
    const { user, container } = await openForm({ groups: [group([GREEN_ETA])] })
    const button = await screen.findByRole('button', { name: 'Marcar como visto' })
    serveGroups([
      group([GREEN_ETA]),
      group([row({ field: 'etd', label: 'ETD', before: '2026-12-01', after: '2026-12-03' })], {
        at: '2026-12-10 12:30:00',
      }),
    ])
    await user.click(button)
    expect(await screen.findByRole('alert')).toHaveTextContent('Chegou uma atualização nova enquanto você olhava.')
    expect(bannerOf(container)).toHaveTextContent('2 campos atualizados')
  })

  it('outro erro de escrita: mensagem com o código, formulário segue', async () => {
    mockUpdateDoc.mockRejectedValue(Object.assign(new Error('boom'), { code: 'unavailable' }))
    const { user } = await openForm({ groups: [group([GREEN_ETA])] })
    await user.click(await screen.findByRole('button', { name: 'Marcar como visto' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível marcar como visto. (unavailable)')
  })
})

describe('contagens do banner (singular e plural)', () => {
  it('1 campo atualizado + 1 decisão (campo sozinho)', async () => {
    const { container } = await openForm({ groups: [group([GREEN_ETA, { ...ASK_ETD }])] })
    await waitFor(() => expect(bannerOf(container)).not.toBeNull())
    expect(bannerOf(container)).toHaveTextContent(
      '1 campo atualizado pelo ADMB Hub · 1 aguardando a sua decisão (ETD).'
    )
  })

  it('2 decisões: "2 aguardando a sua decisão (ETD e navio e viagem)"', async () => {
    const { container } = await openForm({ groups: [group([ASK_ETD, ASK_VESSEL, ASK_VOYAGE])] })
    await waitFor(() => expect(bannerOf(container)).not.toBeNull())
    expect(bannerOf(container)).toHaveTextContent(
      'Nenhum campo novo atualizado · 2 aguardando a sua decisão (ETD e navio e viagem).'
    )
  })
})

describe('sem aviso, sem permissão e não-admin', () => {
  it('sem documento: nenhum marcador nem banner e o formulário funciona', async () => {
    mockGetDoc.mockResolvedValue({ id: 'p-1', exists: () => false, data: () => undefined })
    const { user, container } = await openForm({ groups: null })
    await goToStep(user, 'Embarque')
    await waitFor(() => expect(mockGetDoc).toHaveBeenCalled())
    expect(container.querySelector('.upd-mark')).toBeNull()
    expect(container.querySelector('.upd-banner')).toBeNull()
    await user.clear(screen.getByLabelText('ETA'))
    expect(screen.getByLabelText('ETA')).toHaveValue('')
  })

  it('só linhas de sombra: nada aparece (o front só mostra aplicado/editado à mão)', async () => {
    const { user, container } = await openForm({
      groups: [group([row({ status: 'sombra' })], { mode: 'sombra' })],
    })
    await goToStep(user, 'Embarque')
    await waitFor(() => expect(mockGetDoc).toHaveBeenCalled())
    expect(container.querySelector('.upd-mark')).toBeNull()
    expect(container.querySelector('.upd-banner')).toBeNull()
  })

  it('permission-denied na leitura: silencioso (sem aviso no console), formulário sem marcadores', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockGetDoc.mockRejectedValue(Object.assign(new Error('negado'), { code: 'permission-denied' }))
    const { user, container } = await openForm({ groups: null })
    await goToStep(user, 'Embarque')
    await waitFor(() => expect(mockGetDoc).toHaveBeenCalled())
    expect(screen.getByLabelText('ETA')).toBeInTheDocument()
    expect(container.querySelector('.upd-mark')).toBeNull()
    expect(container.querySelector('.upd-banner')).toBeNull()
    expect(warn).not.toHaveBeenCalled()
  })

  it('outro erro de leitura: console.warn com o código e formulário sem marcadores', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockGetDoc.mockRejectedValue(Object.assign(new Error('rede'), { code: 'unavailable' }))
    const { container } = await openForm({ groups: null })
    await waitFor(() =>
      expect(warn).toHaveBeenCalledWith('Não foi possível carregar as atualizações das integrações. (unavailable)')
    )
    expect(container.querySelector('.upd-banner')).toBeNull()
  })

  it('não-admin (sem a prop): não lê o documento, não mostra nada e o DOM do formulário é o de sempre', async () => {
    const { user, container } = await openForm({ integrationUpdates: null })
    await goToStep(user, 'Embarque')
    expect(mockGetDoc).not.toHaveBeenCalled()
    expect(container.querySelector('.upd-mark')).toBeNull()
    expect(container.querySelector('.upd-banner')).toBeNull()
    expect(container.querySelector('.erp-form-field')).toBeNull()
  })

  it('criação de processo (viewMode create): não lê nem mostra', async () => {
    serveGroups(MOCK_GROUPS)
    render(
      <Harness
        initial={makeDraft(BASE_DRAFT)}
        viewMode="create"
        integrationUpdates={{ actor: ACTOR, onSeen: vi.fn() }}
      />
    )
    expect(mockGetDoc).not.toHaveBeenCalled()
  })

  it('Firebase não configurado: nada aparece', async () => {
    state.configured = false
    const { container } = await openForm({ groups: null })
    expect(mockGetDoc).not.toHaveBeenCalled()
    expect(container.querySelector('.upd-banner')).toBeNull()
  })
})

describe('campos fora da integração seguem com o chip ERP', () => {
  const SNAPSHOT_ID = 'AAAAAAAAAAAAAAAAAAAA'
  const reference = {
    snapshot: { snapshotId: SNAPSHOT_ID, updatedAtMs: new Date(2026, 9, 2, 14, 30).getTime() },
    hint: {
      snapshotId: SNAPSHOT_ID,
      matchRule: 'pedido',
      shipment: {
        kind: 'FCL',
        portalCategory: 'FCL',
        key: 'BETA SEA 904-26',
        incoterm: '',
        originHint: '',
        stage: 1,
        statuses: ['EMBARCOU'],
        statusNf: [],
        orders: [{ pedido: '9036', poRef: 'BETA SEA 904-26', poBase: '', exporter: '' }],
        items: [],
        transport: {
          etd: '',
          eta: '2026-11-14',
          vessel: { name: '', raw: '', voyage: '' },
          blAwb: '',
          origin: 'HAMBURG',
          destination: '',
          diNumber: '',
          diDate: '',
        },
        conflicts: [],
      },
    },
  }

  it('Origem mantém o chip ERP; o ETA (coberto pela integração) perde o chip e fica só com o marcador', async () => {
    const { user } = await openForm({ erpReference: reference, draft: { eta: '2026-10-20', originLocation: '' } })
    await goToStep(user, 'Identificação')
    expect(await screen.findByRole('button', { name: /Origem no ERP/i })).toBeInTheDocument()
    await goToStep(user, 'Embarque')
    expect(screen.queryByRole('button', { name: /ETA no ERP/i })).not.toBeInTheDocument()
    expect(await screen.findByText('ADMB Hub atualizou · 10/12 11:49')).toBeInTheDocument()
  })

  it('sem o aviso ligado, o chip ERP do ETA continua como sempre', async () => {
    const { user } = await openForm({
      erpReference: reference,
      draft: { eta: '2026-10-20' },
      integrationUpdates: null,
    })
    await goToStep(user, 'Embarque')
    expect(screen.getByRole('button', { name: 'ETA no ERP: 14/11/2026 (usar este valor)' })).toBeInTheDocument()
  })
})

describe('foco e acessibilidade', () => {
  it('o marcador aparece sem remontar o input: o mesmo nó, e o foco de quem está digitando não se perde', async () => {
    let resolveDoc
    mockGetDoc.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDoc = () =>
            resolve({
              id: 'p-1',
              exists: () => true,
              data: () => ({ pending: true, lastAt: STAMP, seenUpTo: '', groups: MOCK_GROUPS }),
            })
        })
    )
    const user = userEvent.setup()
    render(<Harness initial={makeDraft(BASE_DRAFT)} integrationUpdates={{ actor: ACTOR, onSeen: vi.fn() }} />)
    await goToStep(user, 'Embarque')
    const navio = screen.getByLabelText('Navio')
    await user.click(navio)
    expect(navio).toHaveFocus()
    expect(navio.closest('.erp-form-field')).not.toBeNull()
    expect(document.querySelector('.upd-mark')).toBeNull()

    resolveDoc()
    expect(await screen.findByText('Hub tem NAVIO TESTE B')).toBeInTheDocument()
    expect(screen.getByLabelText('Navio')).toBe(navio)
    expect(navio).toHaveFocus()
  })

  it('o marcador some (visto) sem remontar o input do ETA', async () => {
    const { user, container } = await openForm()
    await goToStep(user, 'Embarque')
    const eta = screen.getByLabelText('ETA')
    await screen.findByText('ADMB Hub atualizou · 10/12 11:49')
    await user.click(within(bannerOf(container)).getByRole('button', { name: 'Marcar como visto' }))
    await waitFor(() => expect(screen.queryByText('ADMB Hub atualizou · 10/12 11:49')).not.toBeInTheDocument())
    expect(screen.getByLabelText('ETA')).toBe(eta)
  })

  it('teclado: Tab chega ao Aplicar, Enter aplica e o foco vai para o Desfazer do mesmo campo; Espaço no Desfazer volta ao Aplicar', async () => {
    const { user } = await openForm()
    await goToStep(user, 'Embarque')
    const navio = await screen.findByLabelText('Navio')
    await screen.findByText('Hub tem NAVIO TESTE B')
    navio.focus()
    await user.tab()
    const apply = screen.getAllByRole('button', { name: 'Aplicar navio e viagem do Hub' })[0]
    expect(apply).toHaveFocus()
    await user.keyboard('{Enter}')
    const undo = screen.getAllByRole('button', { name: 'Desfazer a aplicação de navio e viagem' })[0]
    expect(undo).toHaveFocus()
    await user.keyboard(' ')
    expect(screen.getAllByRole('button', { name: 'Aplicar navio e viagem do Hub' })[0]).toHaveFocus()
  })

  it('o input segue com o nome acessível do rótulo (o marcador fica fora do <label>)', async () => {
    const { user } = await openForm()
    await goToStep(user, 'Embarque')
    await screen.findByText('Hub tem NAVIO TESTE B')
    expect(screen.getByRole('textbox', { name: 'Navio' })).toBeInTheDocument()
    expect(screen.getByLabelText('Viagem')).toBeInTheDocument()
  })

  it('ponteiro grosso (touch): wrapper e banner ganham a classe de alvo de 44 px', async () => {
    window.matchMedia = vi.fn().mockImplementation((query) => ({
      matches: query.includes('pointer: coarse'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }))
    const { user, container } = await openForm()
    await goToStep(user, 'Embarque')
    await screen.findByText('Hub tem NAVIO TESTE B')
    expect(screen.getByLabelText('Navio').closest('.erp-form-field')).toHaveClass('upd-field--touch')
    expect(bannerOf(container)).toHaveClass('upd-banner--touch')
  })

  it('o texto do marcador não tem emoji', async () => {
    const { user, container } = await openForm()
    await goToStep(user, 'Embarque')
    await screen.findByText('Hub tem NAVIO TESTE B')
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u)
  })
})

describe('legenda no fim do formulário (mock aprovado)', () => {
  const legendOf = (container) => container.querySelector('.upd-legend')

  function matchDesktop() {
    window.matchMedia = vi.fn().mockImplementation((query) => ({
      matches: query.includes('min-width: 1041px'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }))
  }

  it('com aviso: mostra os três itens com o texto do mock, depois do conteúdo do passo', async () => {
    const { container } = await openForm()
    await waitFor(() => expect(legendOf(container)).not.toBeNull())
    const legend = legendOf(container)
    const items = [...legend.querySelectorAll('span')].map((item) => item.textContent)
    expect(items).toEqual(['atualizado pela integração', 'Hub discorda, aguarda decisão', 'aplicado no rascunho'])
    expect(legend.querySelectorAll('svg')).toHaveLength(3)
    expect(legend.querySelector('.upd-legend__ask')).toHaveTextContent('Hub discorda, aguarda decisão')
    expect(bannerOf(container).compareDocumentPosition(legend) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('aparece também no modal do desktop', async () => {
    matchDesktop()
    await openForm()
    // o modal vai para um portal (fora do container do render)
    await waitFor(() => expect(legendOf(document)).not.toBeNull())
    expect(legendOf(document)).toHaveTextContent('atualizado pela integração')
    expect(bannerOf(document).compareDocumentPosition(legendOf(document)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('sem documento: não aparece', async () => {
    mockGetDoc.mockResolvedValue({ id: 'p-1', exists: () => false, data: () => undefined })
    const { container } = await openForm({ groups: null })
    await waitFor(() => expect(mockGetDoc).toHaveBeenCalled())
    expect(legendOf(container)).toBeNull()
  })

  it('não-admin e criação: não aparece e não lê o documento', async () => {
    const { container } = await openForm({ integrationUpdates: null })
    expect(mockGetDoc).not.toHaveBeenCalled()
    expect(legendOf(container)).toBeNull()

    serveGroups(MOCK_GROUPS)
    const created = render(
      <Harness
        initial={makeDraft(BASE_DRAFT)}
        viewMode="create"
        integrationUpdates={{ actor: ACTOR, onSeen: vi.fn() }}
      />
    )
    expect(mockGetDoc).not.toHaveBeenCalled()
    expect(legendOf(created.container)).toBeNull()
  })

  it('permission-denied: não aparece', async () => {
    mockGetDoc.mockRejectedValue(Object.assign(new Error('negado'), { code: 'permission-denied' }))
    const { container } = await openForm({ groups: null })
    await waitFor(() => expect(mockGetDoc).toHaveBeenCalled())
    expect(legendOf(container)).toBeNull()
  })
})
