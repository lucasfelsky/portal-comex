// Tela Admin > Parametros do Controle (/admin/controle-parametros), C1.
// Cobre: textos e valores literais do quadro 5 do mock-up, 12 parametros NVT, PTAX da previsao,
// salvar por card (payload, revisao), validacao, conflito, estado vazio (seed) e "Nova vigencia".
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const mockUseAuth = vi.fn()
const mockList = vi.fn()
const mockSave = vi.fn()
const mockSeed = vi.fn()
const mockResolvePtax = vi.fn()
const mockListControls = vi.fn()

vi.mock('../../src/hooks/useAuth', () => ({
  default: () => mockUseAuth(),
}))
vi.mock('../../src/lib/firebase', () => ({
  isFirebaseConfigured: false,
}))
// PTAX e controles vem de controlsRepository (resolvePtax = PTAX de COMPRA do BC; listControls = PTAX gravado).
vi.mock('../../src/services/controlsRepository', () => ({
  resolvePtax: (...args) => mockResolvePtax(...args),
  listControls: (...args) => mockListControls(...args),
}))
vi.mock('../../src/services/controlTariffsRepository', async (importOriginal) => ({
  ...(await importOriginal()),
  listControlTariffs: (...args) => mockList(...args),
  saveControlTariff: (...args) => mockSave(...args),
  seedControlTariffs: (...args) => mockSeed(...args),
}))

import AdminControlParametersPanel from '../../src/features/admin/AdminControlParametersPanel'
import { syntheticSeedEntries, syntheticValues } from './controlTariffsSynthetic'
import {
  CONTROL_TARIFF_REVISION_CONFLICT_CODE,
  CONTROL_TARIFF_SEED_NOT_EMPTY_CODE,
} from '../../src/services/controlTariffsRepository'

const PROFILE = { uid: 'admin-1', name: 'Admin', email: 'admin@sqquimica.com', role: 'admin' }

function tariff(table, validFrom, values, revision = 1) {
  return { id: `${table}_${validFrom}`, schemaVersion: 1, revision, table, validFrom, values, note: '', updatedAt: null }
}

// Estado apos a importacao do arquivo sintetico: Itapoa e DG em 2 versoes; as outras 5 tabelas numa so.
// Margem do PTAX = 10, e o NVT Poly difere do Barra do Rio em 2 campos.
function seededTariffs() {
  return syntheticSeedEntries().map((entry) => {
    let values = entry.values
    if (entry.table === 'cambio') values = { ptaxMarginPct: 10 }
    if (entry.table === 'nvtPoly') values = { ...values, minimumBrl: 201, storageInsuranceMinBrl: 210 }
    return tariff(entry.table, entry.validFrom, values)
  })
}

function card(title) {
  return screen.getByRole('article', { name: title })
}

async function renderLoaded() {
  const utils = render(<AdminControlParametersPanel />)
  await screen.findByRole('article', { name: 'Câmbio' })
  return utils
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 27, 10, 0, 0))
  mockUseAuth.mockReturnValue({ profile: PROFILE })
  mockList.mockResolvedValue(seededTariffs())
  mockSave.mockResolvedValue({ id: 'x', revision: 2 })
  mockSeed.mockResolvedValue({ created: 9 })
  mockResolvePtax.mockResolvedValue({ rate: 5, quotedAt: null, source: 'bcb' })
  mockListControls.mockResolvedValue([])
})

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('AdminControlParametersPanel: conteudo do quadro 5', () => {
  it('mostra cabecalho, texto e botao Nova vigencia literais', async () => {
    await renderLoaded()
    expect(screen.getByRole('heading', { name: 'Parâmetros do Controle' })).toBeInTheDocument()
    expect(screen.getByText('Admin')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Substituem as abas "Modelo FCL" e "Modelo LCL". Cada controle guarda a versão que usou, então mudar uma tarifa não altera controles antigos.'
      )
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Nova vigência/ })).toBeEnabled()
  })

  it('mostra os 6 cards de tarifas, com selo Vigente em Tributos, Itapoa e Itapoa DG', async () => {
    await renderLoaded()
    for (const title of [
      'Tributos e taxas',
      'Itapoá',
      'Itapoá, carga perigosa (DG)',
      'NVT · Barra do Rio (LCL)',
      'NVT · Poly (LCL)',
      'Despachante (Krueger)',
    ]) {
      expect(card(title)).toBeInTheDocument()
    }
    expect(screen.getAllByText('Vigente')).toHaveLength(3)
    expect(within(card('Itapoá')).getByText('Vigente')).toBeInTheDocument()
    expect(within(card('NVT · Poly (LCL)')).queryByText('Vigente')).toBeNull()
  })

  it('Tributos e Itapoa mostram os valores formatados como no mock-up', async () => {
    await renderLoaded()
    const tributos = within(card('Tributos e taxas'))
    expect(tributos.getByLabelText('PIS')).toHaveValue('1,50%')
    expect(tributos.getByLabelText('COFINS')).toHaveValue('1,50%')
    expect(tributos.getByLabelText('AFRMM (% do frete)')).toHaveValue('1,50%')
    expect(tributos.getByLabelText('Taxa de utilização do CE (R$)')).toHaveValue('103,00')
    expect(tributos.getByLabelText('Seguro internacional, estimativa (% do valor)')).toHaveValue('1,50%')
    expect(tributos.getByLabelText('IOF sobre custos em US$')).toHaveValue('1,50%')

    const itapoa = within(card('Itapoá'))
    expect(itapoa.getByLabelText('Armazenagem (% do CIF)')).toHaveValue('1,50%')
    expect(itapoa.getByLabelText('Mínimo (R$)')).toHaveValue('101,00')
    expect(itapoa.getByLabelText('Retirada de contêiner (R$)')).toHaveValue('102,00')
    expect(itapoa.getByLabelText('Pesagem (R$)')).toHaveValue('103,00')

    const dg = within(card('Itapoá, carga perigosa (DG)'))
    expect(dg.getByLabelText('Armazenagem (% do CIF)')).toHaveValue('1,50%')
    expect(dg.getByLabelText('Retirada de contêiner (R$)')).toHaveValue('102,00')
    expect(dg.getByLabelText('Pesagem (R$)')).toHaveValue('103,00')
  })

  it('notas dos cards Itapoa e Itapoa DG citam a versao anterior e o minimo aplicado', async () => {
    await renderLoaded()
    // Itapoa e Itapoa DG: mesma nota, derivada dos docs de versao anterior (nunca de constante).
    expect(
      screen.getAllByText(
        'Vigente nas atracações a partir de julho. Versão anterior: 0,5% · R$ 11 · R$ 12 · R$ 13. O mínimo é aplicado no cálculo.'
      )
    ).toHaveLength(2)
    expect(screen.getAllByText('Carga IMO: +150% sobre os serviços (fator 2,5).')).toHaveLength(2)
    expect(screen.getByText('Fixos em todas as 170 abas FCL e CON.')).toBeInTheDocument()
    // "Usada em N controles" fica para a C4 (ainda nao existem controles).
    expect(screen.queryByText(/Usada em/)).toBeNull()
  })

  it('os dois cards NVT mostram os 12 parametros, com fator IMO e minimos de seguro distintos', async () => {
    await renderLoaded()
    for (const title of ['NVT · Barra do Rio (LCL)', 'NVT · Poly (LCL)']) {
      expect(within(card(title)).getAllByRole('textbox')).toHaveLength(12)
      expect(within(card(title)).getByLabelText('Fator da carga IMO (×)')).toHaveValue('2,00')
      expect(within(card(title)).getByLabelText('Devolução e lavagem de vazio (R$)')).toHaveValue('107,00')
      expect(within(card(title)).getByLabelText('Picking por pallet (R$)')).toHaveValue('108,00')
      expect(within(card(title)).getByLabelText('Armazenagem (% do CIF)')).toHaveValue('1,50%')
      expect(within(card(title)).getByLabelText('Seguro de armazenagem (% CIF)')).toHaveValue('1,50%')
    }
    expect(within(card('NVT · Barra do Rio (LCL)')).getByLabelText('Mínimo (R$)')).toHaveValue('101,00')
    expect(within(card('NVT · Poly (LCL)')).getByLabelText('Mínimo (R$)')).toHaveValue('201,00')
    expect(
      within(card('NVT · Barra do Rio (LCL)')).getByLabelText('Seguro de armazenagem, mínimo (R$)')
    ).toHaveValue('110,00')
    expect(within(card('NVT · Poly (LCL)')).getByLabelText('Seguro de armazenagem, mínimo (R$)')).toHaveValue('210,00')
  })

  it('Despachante mostra honorario e Siscomex', async () => {
    await renderLoaded()
    const despachante = within(card('Despachante (Krueger)'))
    expect(despachante.getByLabelText('Honorário de importação (R$)')).toHaveValue('100,00')
    expect(despachante.getByLabelText('Siscomex, mínimo (R$)')).toHaveValue('101,00')
  })
})

describe('AdminControlParametersPanel: Cambio e PTAX', () => {
  it('margem 10,00, PTAX gravado "—" e PTAX da previsao = PTAX de COMPRA do BC x (1 + margem)', async () => {
    await renderLoaded()
    expect(screen.getByLabelText('Margem sobre o PTAX (%)')).toHaveValue('10,00')
    expect(screen.getByText('PTAX gravado nos controles')).toHaveTextContent('—')
    await waitFor(() => expect(screen.getByTestId('ctl-forecast-ptax')).toHaveTextContent('5,5000'))
  })

  it('a previsao acompanha a margem digitada', async () => {
    const user = userEvent.setup({ advanceTimers: () => {} })
    await renderLoaded()
    await waitFor(() => expect(screen.getByTestId('ctl-forecast-ptax')).toHaveTextContent('5,5000'))

    const margin = screen.getByLabelText('Margem sobre o PTAX (%)')
    await user.clear(margin)
    await user.type(margin, '20')

    expect(screen.getByTestId('ctl-forecast-ptax')).toHaveTextContent('6,0000')
  })

  it('PTAX gravado nos controles = PTAX do controle atualizado por ultimo, em 4 casas e com dd/mm', async () => {
    mockListControls.mockResolvedValue([
      { id: 'a', ptax: { rate: 5.1234 }, updatedAt: new Date(2026, 10, 20), createdAt: new Date(2026, 0, 1) },
      { id: 'b', ptax: { rate: 5.2 }, updatedAt: new Date(2026, 10, 26), createdAt: new Date(2026, 0, 1) },
      { id: 'c', ptax: null, updatedAt: new Date(2026, 11, 1) },
    ])
    await renderLoaded()
    await waitFor(() => expect(screen.getByTestId('ctl-recorded-ptax')).toHaveTextContent('5,2000 (26/11)'))
  })

  it('sem controles (ou sem acesso) o PTAX gravado mostra "—"', async () => {
    await renderLoaded()
    expect(screen.getByTestId('ctl-recorded-ptax')).toHaveTextContent('—')
  })

  it('listControls negado: PTAX gravado continua "—" e a tela segue', async () => {
    mockListControls.mockRejectedValue(Object.assign(new Error('x'), { code: 'permission-denied' }))
    await renderLoaded()
    expect(screen.getByTestId('ctl-recorded-ptax')).toHaveTextContent('—')
    expect(screen.getByTestId('ctl-forecast-ptax')).toBeInTheDocument()
  })

  it('sem PTAX disponivel a previsao mostra "—" e as tarifas continuam editaveis', async () => {
    mockResolvePtax.mockRejectedValue(new Error('offline'))
    await renderLoaded()
    expect(screen.getByTestId('ctl-forecast-ptax')).toHaveTextContent('—')
    expect(within(card('Itapoá')).getByLabelText('Mínimo (R$)')).toBeEnabled()
  })
})

describe('AdminControlParametersPanel: salvar', () => {
  it('Salvar so habilita com alteracao e grava a vigencia ativa com expectedRevision', async () => {
    const user = userEvent.setup({ advanceTimers: () => {} })
    await renderLoaded()
    const itapoa = within(card('Itapoá'))
    expect(itapoa.getByRole('button', { name: 'Salvar Itapoá' })).toBeDisabled()

    const minimum = itapoa.getByLabelText('Mínimo (R$)')
    await user.clear(minimum)
    await user.type(minimum, '1.234,50')
    await user.click(itapoa.getByRole('button', { name: 'Salvar Itapoá' }))

    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1))
    expect(mockSave).toHaveBeenCalledWith(
      {
        table: 'itapoa',
        validFrom: '2026-07-01',
        values: { storagePctCif: 1.5, minimumBrl: 1234.5, containerPickupBrl: 102, weighingBrl: 103 },
        note: '',
      },
      { expectedRevision: 1 },
      PROFILE
    )
    expect(await screen.findByText('Tarifas de "Itapoá" salvas.')).toBeInTheDocument()
    expect(mockList).toHaveBeenCalledTimes(2)
  })

  it('margem do PTAX salva na tabela cambio', async () => {
    const user = userEvent.setup({ advanceTimers: () => {} })
    await renderLoaded()
    const margin = screen.getByLabelText('Margem sobre o PTAX (%)')
    await user.clear(margin)
    await user.type(margin, '12,5')
    await user.click(screen.getByRole('button', { name: 'Salvar Câmbio' }))

    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1))
    expect(mockSave.mock.calls[0][0]).toMatchObject({
      table: 'cambio',
      validFrom: '2020-01-01',
      values: { ptaxMarginPct: 12.5 },
    })
    expect(mockSave.mock.calls[0][1]).toEqual({ expectedRevision: 1 })
  })

  it('valor invalido bloqueia o salvamento e destaca o campo', async () => {
    const user = userEvent.setup({ advanceTimers: () => {} })
    await renderLoaded()
    const itapoa = within(card('Itapoá'))
    const minimum = itapoa.getByLabelText('Mínimo (R$)')
    await user.clear(minimum)
    await user.type(minimum, 'abc')
    await user.click(itapoa.getByRole('button', { name: 'Salvar Itapoá' }))

    expect(mockSave).not.toHaveBeenCalled()
    expect(minimum).toHaveAttribute('aria-invalid', 'true')
    expect(itapoa.getByRole('alert')).toHaveTextContent('Corrija os campos destacados para salvar.')
  })

  it('conflito de revisao avisa, descarta o rascunho e recarrega', async () => {
    mockSave.mockRejectedValue(Object.assign(new Error('x'), { code: CONTROL_TARIFF_REVISION_CONFLICT_CODE }))
    const user = userEvent.setup({ advanceTimers: () => {} })
    await renderLoaded()
    const itapoa = within(card('Itapoá'))
    const minimum = itapoa.getByLabelText('Mínimo (R$)')
    await user.clear(minimum)
    await user.type(minimum, '999')
    await user.click(itapoa.getByRole('button', { name: 'Salvar Itapoá' }))

    expect(await itapoa.findByRole('alert')).toHaveTextContent('Outra pessoa alterou esta tarifa')
    await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2))
    expect(itapoa.getByLabelText('Mínimo (R$)')).toHaveValue('101,00')
  })

  it('erro de permissao vira mensagem amigavel no card', async () => {
    mockSave.mockRejectedValue(Object.assign(new Error('denied'), { code: 'permission-denied' }))
    const user = userEvent.setup({ advanceTimers: () => {} })
    await renderLoaded()
    const despachante = within(card('Despachante (Krueger)'))
    const fee = despachante.getByLabelText('Honorário de importação (R$)')
    await user.clear(fee)
    await user.type(fee, '150')
    await user.click(despachante.getByRole('button', { name: 'Salvar Despachante (Krueger)' }))

    expect(await despachante.findByRole('alert')).toHaveTextContent('Você não tem permissão para esta ação.')
  })

  it('ao sair do campo o numero volta formatado em pt-BR', async () => {
    const user = userEvent.setup({ advanceTimers: () => {} })
    await renderLoaded()
    const pis = within(card('Tributos e taxas')).getByLabelText('PIS')
    await user.clear(pis)
    await user.type(pis, '1,7')
    await user.tab()
    expect(pis).toHaveValue('1,70%')
  })
})

describe('AdminControlParametersPanel: carga, erro e estado vazio', () => {
  it('erro de carga mostra banner e nao mostra cards', async () => {
    mockList.mockRejectedValue(Object.assign(new Error('x'), { code: 'permission-denied' }))
    render(<AdminControlParametersPanel />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível carregar as tarifas do Controle.')
    expect(screen.queryByRole('article', { name: 'Câmbio' })).toBeNull()
  })

  const seedFile = (entries) =>
    new File([JSON.stringify(entries)], 'tarifas-sinteticas.json', { type: 'application/json' })

  async function openImport(user) {
    await user.click(await screen.findByRole('button', { name: 'Importar vigências de arquivo' }))
    return screen.getByRole('dialog', { name: 'Importar vigências de arquivo' })
  }

  it('colecao vazia oferece "Importar vigências de arquivo", mostra a previa e grava as entradas do arquivo', async () => {
    const user = userEvent.setup({ advanceTimers: () => {} })
    mockList.mockResolvedValueOnce([]).mockResolvedValue(seededTariffs())
    render(<AdminControlParametersPanel />)

    expect(await screen.findByText('Nenhuma tarifa cadastrada')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Nova vigência/ })).toBeDisabled()

    const dialog = await openImport(user)
    expect(within(dialog).getByRole('button', { name: 'Importar vigências' })).toBeDisabled()

    await user.upload(within(dialog).getByLabelText('Arquivo de tarifas (.json)'), seedFile(syntheticSeedEntries()))

    expect(await within(dialog).findByText('Prévia: 9 vigências em tarifas-sinteticas.json')).toBeInTheDocument()
    expect(within(dialog).getByText('Itapoá: 2 vigências')).toBeInTheDocument()
    expect(within(dialog).getByText('Câmbio: 1 vigência')).toBeInTheDocument()
    expect(mockSeed).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Importar vigências' }))

    await waitFor(() => expect(mockSeed).toHaveBeenCalledTimes(1))
    expect(mockSeed).toHaveBeenCalledWith(syntheticSeedEntries(), PROFILE)
    expect(await screen.findByText('9 vigências importadas.')).toBeInTheDocument()
    expect(await screen.findByRole('article', { name: 'Câmbio' })).toBeInTheDocument()
  })

  it('"E mais N problema(s)": 1 problema no singular e 2 no plural', async () => {
    const user = userEvent.setup({ advanceTimers: () => {} })
    mockList.mockResolvedValue([])
    render(<AdminControlParametersPanel />)
    const dialog = await openImport(user)
    const input = within(dialog).getByLabelText('Arquivo de tarifas (.json)')
    await user.upload(input, new File([JSON.stringify(Array.from({ length: 9 }, () => 'x'))], 'ruim.json', { type: 'application/json' }))
    expect(await within(dialog).findByText('E mais 1 problema.')).toBeInTheDocument()
    await user.upload(input, new File([JSON.stringify(Array.from({ length: 10 }, () => 'x'))], 'ruim2.json', { type: 'application/json' }))
    expect(await within(dialog).findByText('E mais 2 problemas.')).toBeInTheDocument()
  })

  it('arquivo invalido mostra os problemas, nao mostra previa e nao habilita a importacao', async () => {
    const user = userEvent.setup({ advanceTimers: () => {} })
    mockList.mockResolvedValue([])
    render(<AdminControlParametersPanel />)

    const dialog = await openImport(user)
    const entries = syntheticSeedEntries()
    delete entries[1].values.cofinsPct
    entries[0].validFrom = '2026-02-30'
    await user.upload(within(dialog).getByLabelText('Arquivo de tarifas (.json)'), seedFile(entries))

    const alert = await within(dialog).findByRole('alert')
    expect(alert).toHaveTextContent('Não foi possível usar tarifas-sinteticas.json')
    expect(alert).toHaveTextContent('data de vigência inválida')
    expect(alert).toHaveTextContent('falta a chave "cofinsPct"')
    expect(within(dialog).queryByText(/Prévia:/)).toBeNull()
    expect(within(dialog).getByRole('button', { name: 'Importar vigências' })).toBeDisabled()
    expect(mockSeed).not.toHaveBeenCalled()
  })

  it('JSON quebrado mostra erro claro', async () => {
    const user = userEvent.setup({ advanceTimers: () => {} })
    mockList.mockResolvedValue([])
    render(<AdminControlParametersPanel />)

    const dialog = await openImport(user)
    await user.upload(
      within(dialog).getByLabelText('Arquivo de tarifas (.json)'),
      new File(['{quebrado'], 'ruim.json', { type: 'application/json' })
    )
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('O arquivo não é um JSON válido.')
  })

  it('importacao recusada por colecao nao vazia fecha o modal e recarrega', async () => {
    const user = userEvent.setup({ advanceTimers: () => {} })
    mockSeed.mockRejectedValue(Object.assign(new Error('x'), { code: CONTROL_TARIFF_SEED_NOT_EMPTY_CODE }))
    mockList.mockResolvedValueOnce([]).mockResolvedValue(seededTariffs())
    render(<AdminControlParametersPanel />)

    const dialog = await openImport(user)
    await user.upload(within(dialog).getByLabelText('Arquivo de tarifas (.json)'), seedFile(syntheticSeedEntries()))
    await user.click(await within(dialog).findByRole('button', { name: 'Importar vigências' }))

    expect(await screen.findByRole('article', { name: 'Câmbio' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('AdminControlParametersPanel: Nova vigencia', () => {
  it('abre com a tabela e os valores da vigencia ativa e cria com expectedRevision 0', async () => {
    const user = userEvent.setup({ advanceTimers: () => {} })
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: /Nova vigência/ }))

    const dialog = screen.getByRole('dialog', { name: 'Nova vigência' })
    expect(within(dialog).getByLabelText('Tabela')).toHaveValue('tributos')
    expect(within(within(dialog).getByLabelText('Tabela')).getAllByRole('option')).toHaveLength(7)
    expect(within(dialog).getByLabelText('PIS')).toHaveValue('1,50%')

    await user.selectOptions(within(dialog).getByLabelText('Tabela'), 'itapoa')
    expect(within(dialog).getByLabelText('Mínimo (R$)')).toHaveValue('101,00')

    // Sem data, nao grava.
    await user.click(within(dialog).getByRole('button', { name: 'Criar vigência' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Informe a data de início da vigência.')
    expect(mockSave).not.toHaveBeenCalled()

    const minimum = within(dialog).getByLabelText('Mínimo (R$)')
    await user.clear(minimum)
    await user.type(minimum, '300')
    fireEvent.change(within(dialog).getByLabelText('Vale para atracações a partir de'), { target: { value: '2027-01-01' } })
    await user.click(within(dialog).getByRole('button', { name: 'Criar vigência' }))

    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1))
    expect(mockSave).toHaveBeenCalledWith(
      {
        table: 'itapoa',
        validFrom: '2027-01-01',
        values: { storagePctCif: 1.5, minimumBrl: 300, containerPickupBrl: 102, weighingBrl: 103 },
      },
      { expectedRevision: 0 },
      PROFILE
    )
    expect(await screen.findByText(/Vigência de "Itapoá" criada: vale para atracações a partir de 01\/01\/2027\./)).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('vigencia ja existente nessa data mostra mensagem clara', async () => {
    const user = userEvent.setup({ advanceTimers: () => {} })
    mockSave.mockRejectedValue(Object.assign(new Error('x'), { code: CONTROL_TARIFF_REVISION_CONFLICT_CODE }))
    await renderLoaded()
    await user.click(screen.getByRole('button', { name: /Nova vigência/ }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Vale para atracações a partir de'), { target: { value: '2026-07-01' } })
    await user.click(within(dialog).getByRole('button', { name: 'Criar vigência' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Já existe uma vigência desta tabela nesta data.')
  })

  it('tabela sem vigencia: card avisa e o modal abre com campos vazios (nunca zero)', async () => {
    const user = userEvent.setup({ advanceTimers: () => {} })
    mockList.mockResolvedValue(seededTariffs().filter((entry) => entry.table !== 'itapoa'))
    await renderLoaded()
    expect(within(card('Itapoá')).getByText(/Nenhuma vigência cadastrada para esta tabela/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Nova vigência/ }))
    const dialog = screen.getByRole('dialog', { name: 'Nova vigência' })
    await user.selectOptions(within(dialog).getByLabelText('Tabela'), 'itapoa')
    for (const input of within(dialog).getAllByRole('textbox')) expect(input).toHaveValue('')
  })

  it('uma vigencia futura aparece como "Próxima vigência" no card', async () => {
    mockList.mockResolvedValue([...seededTariffs(), tariff('itapoa', '2027-01-01', syntheticValues('itapoa'))])
    await renderLoaded()
    expect(within(card('Itapoá')).getByText('Próxima vigência a partir de 01/01/2027.')).toBeInTheDocument()
  })
})
