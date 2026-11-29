// Aba "Custos operacionais" (C3b): leitura idêntica à C2/C3; edição de linhas, frete, seguro, IOF e tarifas do controle.
// Dados sintéticos (caso-base do motor: Agente 6536, armazenagem 650, AFRMM 520, despachante 1100).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const mockListTariffs = vi.fn()

vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/services/controlsRepository', () => ({
  CONTROL_REVISION_CONFLICT_CODE: 'control/revision-conflict',
  getControl: vi.fn(),
  updateControlEdits: vi.fn(),
}))
vi.mock('../../src/services/controlTariffsRepository', () => ({ listControlTariffs: (...args) => mockListTariffs(...args) }))

import ControlCostsTab from '../../src/features/controle/ControlCostsTab'
import useControlEditor from '../../src/features/controle/useControlEditor'
import { computeControl } from '../../src/features/controle/controlEngine'
import { SYNTHETIC_TARIFFS, makeControl } from './controlSynthetic'

const PROFILE = { uid: 'admin-1', name: 'Admin', role: 'admin' }
const DOCS = [
  ...Object.entries(SYNTHETIC_TARIFFS).map(([table, entry]) => ({ id: entry.tariffId, table, validFrom: '2020-01-01', values: entry.values })),
  { id: 'itapoa_2026-07-01', table: 'itapoa', validFrom: '2026-07-01', values: { ...SYNTHETIC_TARIFFS.itapoa.values, minimumBrl: 600 } },
  { id: 'nvtPoly_2020-01-01', table: 'nvtPoly', validFrom: '2020-01-01', values: { ...SYNTHETIC_TARIFFS.nvtBarraDoRio.values, minimumBrl: 1000, storageInsuranceMinBrl: 250 } },
]

function Harness({ control }) {
  const editor = useControlEditor({ control, profile: PROFILE, onSaved: () => {} })
  return (
    <>
      {editor.editing ? null : (
        <button type="button" onClick={editor.start}>
          iniciar
        </button>
      )}
      <output data-testid="patch">{JSON.stringify(editor.patch)}</output>
      <ControlCostsTab control={editor.control} result={editor.result} edit={editor.editing ? editor : null} />
    </>
  )
}

function CostsRead({ control }) {
  return <ControlCostsTab control={control} result={computeControl(control, control.tariffs)} />
}

const linked = (overrides = {}) => makeControl('proc-a', { operationalCosts: makeControl('proc-a').operationalCosts, ...overrides })
const lcl = () => {
  const { itapoa: _itapoa, itapoaDg: _itapoaDg, ...rest } = SYNTHETIC_TARIFFS
  return linked({ kind: 'LCL', tariffs: rest })
}
const box = (name) => (/^Rótulo da linha/.test(name) ? screen.getByRole('combobox', { name }) : screen.getByRole('textbox', { name }))
const patch = () => JSON.parse(screen.getByTestId('patch').textContent)
const start = async (user, control = linked()) => {
  render(<Harness control={control} />)
  await user.click(screen.getByRole('button', { name: 'iniciar' }))
}

beforeEach(() => {
  vi.clearAllMocks()
  mockListTariffs.mockResolvedValue(DOCS)
})

describe('leitura', () => {
  it('idêntica à da C2/C3: só linhas com R$ ≠ 0, parágrafo "N linhas sem valor" e cards de armazenagem e AFRMM', () => {
    render(<CostsRead control={linked()} />)
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(screen.getByText('ISPS (destino)')).toBeInTheDocument()
    expect(screen.queryByText('Desova', { selector: 'td' })).toBeNull()
    expect(screen.getByText(/1 linha sem valor neste processo: Desova\./)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /Armazenagem Itapoá/ })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'AFRMM e despachante' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Adicionar linha' })).toBeNull()
  })
})

describe('linhas de custo', () => {
  it('na edição as linhas zeradas aparecem para preencher', async () => {
    await start(userEvent.setup())
    expect(box('Rótulo da linha Desova')).toBeInTheDocument()
    expect(box('Valor da linha Desova')).toHaveValue('0,00')
  })

  it('adicionar linha: entra antes do IOF, com foco no total ao vivo (BRL/embarque 300 -> Agente 6836)', async () => {
    const user = userEvent.setup()
    await start(user)
    await user.click(screen.getByRole('button', { name: 'Adicionar linha' }))
    const label = screen.getByRole('combobox', { name: /^Rótulo da linha 4/ })
    await user.type(label, 'Taxa X')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Moeda da linha Taxa X' }), 'BRL')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Base da linha Taxa X' }), 'shipment')
    await user.type(box('Valor da linha Taxa X'), '300')
    expect(screen.getByText('Total (Agente)').closest('tr')).toHaveTextContent('6.836,00')
    expect(patch().operationalCosts.map((cost) => cost.key).pop()).toBe('iof')
  })

  it('a linha nova recebe o foco no campo do rótulo', async () => {
    const user = userEvent.setup()
    await start(user)
    await user.click(screen.getByRole('button', { name: 'Adicionar linha' }))
    const label = screen.getByRole('combobox', { name: /^Rótulo da linha 4/ })
    await waitFor(() => expect(label).toHaveFocus())
    await user.keyboard('Taxa Y')
    expect(label).toHaveValue('Taxa Y')
  })

  it('rótulo vazio na linha nova bloqueia com a mensagem; valor negativo (desconto) é aceito', async () => {
    const user = userEvent.setup()
    await start(user)
    await user.click(screen.getByRole('button', { name: 'Adicionar linha' }))
    expect(screen.getByText('Informe o rótulo da linha.')).toBeInTheDocument()
    await user.type(box('Valor da linha Desova'), '-200')
    expect(box('Valor da linha Desova')).not.toHaveAttribute('aria-invalid')
  })

  it('remover linha e reordenar com ↑/↓ (a linha do IOF não se move)', async () => {
    const user = userEvent.setup()
    await start(user)
    await user.click(screen.getByRole('button', { name: 'Remover linha Desova' }))
    expect(screen.queryByRole('combobox', { name: 'Rótulo da linha Desova' })).toBeNull()
    const labels = () => screen.getAllByRole('combobox', { name: /^Rótulo da linha/ }).map((input) => input.value)
    expect(labels()).toEqual(['ISPS (DESTINO)', 'LIBERAÇÃO BL (DESTINO)'])
    expect(screen.getByRole('button', { name: 'Subir linha ISPS (DESTINO)' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Descer linha LIBERAÇÃO BL (DESTINO)' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Descer linha ISPS (DESTINO)' }))
    expect(labels()).toEqual(['LIBERAÇÃO BL (DESTINO)', 'ISPS (DESTINO)'])
    await user.click(screen.getByRole('button', { name: 'Subir linha ISPS (DESTINO)' }))
    expect(labels()).toEqual(['ISPS (DESTINO)', 'LIBERAÇÃO BL (DESTINO)'])
  })

  it('trocar a moeda recalcula (USD/contêiner 100 -> BRL: R$ 100 em vez de R$ 550)', async () => {
    const user = userEvent.setup()
    await start(user)
    await user.selectOptions(screen.getByRole('combobox', { name: 'Moeda da linha ISPS (DESTINO)' }), 'BRL')
    // Agente: 6536 - 550 + 100 - IOF da linha (100 x 0,02 x 5,5 = 11) = 6075
    expect(screen.getByText('Total (Agente)').closest('tr')).toHaveTextContent('6.075,00')
  })

  it('caixa "entra na base do IOF": linha em BRL marcada soma na base (R$ 11 de IOF por US$ 100)', async () => {
    const user = userEvent.setup()
    await start(user)
    const box200 = screen.getByRole('checkbox', { name: 'Entra na base do IOF: LIBERAÇÃO BL (DESTINO)' })
    expect(box200).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Entra na base do IOF: ISPS (DESTINO)' })).toBeChecked()
    await user.click(box200)
    expect(box200).toBeChecked()
    // base: 1000 + 100 + 200 = 1300 x 0,02 = 26 -> 143 (antes 121): Agente 6558
    expect(screen.getByText('Total (Agente)').closest('tr')).toHaveTextContent('6.558,00')
    await user.click(box200)
    expect(patch()).toEqual({})
  })

  it('"Incluir linhas do Modelo FCL" acrescenta só as que faltam e some quando não falta nenhuma', async () => {
    const user = userEvent.setup()
    await start(user)
    await user.click(screen.getByRole('button', { name: 'Incluir linhas do Modelo FCL' }))
    // o controle sintético já tinha 2 linhas fora do modelo e a Desova (que não é do FCL): +13 do modelo
    expect(screen.getAllByRole('combobox', { name: /^Rótulo da linha/ })).toHaveLength(3 + 13)
    expect(screen.queryByRole('button', { name: /Incluir linhas do Modelo/ })).toBeNull()
    expect(box('Rótulo da linha THC destino (capatazia)')).toBeInTheDocument()
  })

  it('controle LCL oferece o Modelo LCL', async () => {
    await start(userEvent.setup(), lcl())
    expect(screen.getByRole('button', { name: 'Incluir linhas do Modelo LCL' })).toBeInTheDocument()
  })
})

describe('frete, seguro e IOF', () => {
  it('frete: US$ por contêiner, total ao vivo e o recálculo do caso 2 (frete 2000 -> Σ 14943,5)', async () => {
    const user = userEvent.setup()
    await start(user)
    expect(box('Frete US$ por contêiner')).toHaveValue('1.000,00')
    expect(screen.getByText('Total US$ 1.000,00 (1 × 1.000,00)')).toBeInTheDocument()
    await user.clear(box('Frete US$ por contêiner'))
    await user.type(box('Frete US$ por contêiner'), '2000')
    expect(screen.getByText('Total US$ 2.000,00 (1 × 2.000,00)')).toBeInTheDocument()
    expect(screen.getByText('Total (Agente)').closest('tr')).toHaveTextContent('12.173,50')
    expect(patch().draft.oceanFreightPerCntrUsd).toBe(2000)
  })

  it('LCL: frete "por embarque"; CFR mostra a nota do frete', async () => {
    const user = userEvent.setup()
    await start(user, linked({ kind: 'LCL', incoterm: 'CFR', tariffs: lcl().tariffs }))
    expect(screen.getByText('US$ por embarque')).toBeInTheDocument()
    expect(screen.getByText('No CFR o frete não entra no Agente; entra no CIF e no AFRMM.')).toBeInTheDocument()
  })

  it('seguro Estimado <-> Negociado: Negociado mostra ✎ e o campo; voltar a Estimado grava { mode: auto } sem valueUsd', async () => {
    const user = userEvent.setup()
    await start(user)
    expect(screen.queryByRole('textbox', { name: 'Valor do seguro negociado em US$' })).toBeNull()
    expect(screen.getByText('Estimado', { selector: '.ctl-badge' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^Negociado/ }))
    expect(box('Valor do seguro negociado em US$')).toBeInTheDocument()
    expect(screen.getByText('Negociado', { selector: '.ctl-badge' })).toBeInTheDocument()
    expect(screen.getByText('30,00 ✎')).toBeInTheDocument()
    expect(patch().insurance).toEqual({ mode: 'manual', valueUsd: 30 })
    await user.click(screen.getByRole('button', { name: /^Estimado/ }))
    expect(screen.queryByRole('textbox', { name: 'Valor do seguro negociado em US$' })).toBeNull()
    expect(patch()).toEqual({})
  })

  it('IOF: digitado US$ 10 (Agente 6470), sem IOF (6415) e volta ao automático', async () => {
    const user = userEvent.setup()
    await start(user)
    await user.click(screen.getByRole('button', { name: 'Digitado' }))
    await user.clear(box('Valor do IOF em US$'))
    await user.type(box('Valor do IOF em US$'), '10')
    expect(screen.getByText('Total (Agente)').closest('tr')).toHaveTextContent('6.470,00')
    await user.click(screen.getByRole('button', { name: 'Sem IOF' }))
    expect(screen.getByText('Total (Agente)').closest('tr')).toHaveTextContent('6.415,00')
    await user.click(screen.getByRole('button', { name: /^Auto 3,5%/ }))
    expect(screen.getByText('Total (Agente)').closest('tr')).toHaveTextContent('6.536,00')
    expect(patch()).toEqual({})
  })

  it('"Frete entra na base" desligado tira o frete da base do IOF', async () => {
    const user = userEvent.setup()
    await start(user)
    await user.click(screen.getByRole('checkbox', { name: 'Frete entra na base do IOF' }))
    // base só com a linha USD: 100 x 0,02 = 2 -> R$ 11 em vez de R$ 121: Agente 6426
    expect(screen.getByText('Total (Agente)').closest('tr')).toHaveTextContent('6.426,00')
  })
})

describe('tarifas do controle', () => {
  it('FCL: armazenagem Itapoá somente leitura, sem rádio de terminal', async () => {
    await start(userEvent.setup())
    expect(await screen.findByText(/Armazenagem: Itapoá \(segue a carga perigosa/)).toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: /NVT/ })).toBeNull()
  })

  it('FCL com carga perigosa mostra "Itapoá, carga perigosa"', async () => {
    await start(userEvent.setup(), linked({ dangerousGoods: true }))
    expect(await screen.findByText(/Armazenagem: Itapoá, carga perigosa/)).toBeInTheDocument()
  })

  it('o select de vigência marca "Escolhida à mão" e grava pinned; "Recalcular vigências pela ETA" limpa', async () => {
    const user = userEvent.setup()
    await start(user)
    const select = await screen.findByRole('combobox', { name: 'Vigência de Itapoá' })
    // ETA 2030-04-20: a vigência natural é a de 2026-07-01 (o controle foi criado com a de 2020)
    expect(select).toHaveValue('itapoa_2020-01-01')
    await user.selectOptions(select, 'itapoa_2026-07-01')
    expect(screen.queryByText('Escolhida à mão')).toBeNull()
    expect(patch().tariffs.itapoa).toEqual({ tariffId: 'itapoa_2026-07-01', values: { ...SYNTHETIC_TARIFFS.itapoa.values, minimumBrl: 600 } })
    await user.selectOptions(select, 'itapoa_2020-01-01')
    expect(screen.getByText('Escolhida à mão')).toBeInTheDocument()
    expect(patch().tariffs.itapoa.pinned).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Recalcular vigências pela ETA' }))
    expect(screen.queryByText('Escolhida à mão')).toBeNull()
    expect(patch().tariffs.itapoa.tariffId).toBe('itapoa_2026-07-01')
    expect(patch().tariffs.itapoa.pinned).toBeUndefined()
    expect(patch().tariffs.nvtPoly).toBeUndefined()
  })

  it('LCL: rádio do terminal NVT; Poly troca a tabela (sem o Barra do Rio) e voltar remove o nvtPoly', async () => {
    const user = userEvent.setup()
    await start(user, lcl())
    const barra = await screen.findByRole('radio', { name: 'NVT · Barra do Rio' })
    expect(barra).toBeChecked()
    await user.click(screen.getByRole('radio', { name: 'NVT · Poly' }))
    await waitFor(() => expect(screen.getByRole('radio', { name: 'NVT · Poly' })).toBeChecked())
    expect(Object.keys(patch().tariffs)).toContain('nvtPoly')
    expect(Object.keys(patch().tariffs)).not.toContain('nvtBarraDoRio')
    expect(screen.getByRole('heading', { name: /Armazenagem NVT · Poly/ })).toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: 'NVT · Barra do Rio' }))
    expect(patch()).toEqual({})
  })

  it('erro ao carregar as vigências não bloqueia o resto da edição e "Tentar de novo" recarrega', async () => {
    const user = userEvent.setup()
    mockListTariffs.mockRejectedValueOnce(new Error('sem rede'))
    await start(user)
    expect(await screen.findByText(/Não foi possível carregar as vigências das tarifas/)).toBeInTheDocument()
    await user.type(box('Valor da linha Desova'), '5')
    expect(screen.getByText('Total (Agente)')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(await screen.findByRole('combobox', { name: 'Vigência de Itapoá' })).toBeInTheDocument()
    expect(within(screen.getByText('Tarifas deste controle').closest('.ctl-card')).queryByRole('alert')).toBeNull()
  })
})
