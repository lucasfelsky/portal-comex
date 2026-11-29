// Modal "Importar prazos da planilha" (C5.4b): as 4 colunas são DATAS DE CONFIRMAÇÃO (doneAt, P-C5-13), "-" vira "não se aplica",
// data futura fica de fora, OBSERVAÇÕES vai para deadlines.notes; prévia com contagens, só controles vinculados, ETD/ETA diferentes
// do processo só CONTADOS (nunca gravados, P-C5-15: vale Chegadas), gravação só do que está vazio e reimportação que altera 0. Leitor de planilha e repositório mockados; dados sintéticos.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const mockReadWorkbook = vi.fn()
const mockUpdate = vi.fn()

vi.mock('../../src/lib/firebase', () => ({ isFirebaseConfigured: false }))
vi.mock('../../src/features/controle/controlWorkbook', () => ({ readControlWorkbook: (...args) => mockReadWorkbook(...args) }))
vi.mock('../../src/services/controlsRepository', () => ({ updateControlDeadlines: (...args) => mockUpdate(...args) }))

import PrazosImportModal from '../../src/features/controle/PrazosImportModal'
import { makeControl } from './controlSynthetic'

const PROFILE = { role: 'admin', name: 'Admin Teste' }
const HEADER = ['PROCESSO', 'ETD', 'ETA', 'Aprov. BL\nAntes do ETD', 'Aprov. INV e PCK\nAté 1 Sem. após emb.', 'Docs p/ seguro\nAté 1 Sem. após emb.', 'Prep. Relat. De Carga\nAté 2 Sem. após emb.', 'OBSERVAÇÕES']
const MATRIX = [
  ['PRAZOS'],
  HEADER,
  ['TESTE FCL 001-26', '2026-12-01', '2027-01-10', '2026-11-20', '2026-11-21', '-', '', 'Obs sintética'], // ETD/ETA iguais; BL e INV confirmados; seguro "-"
  ['ALFA SEA 901-26', '2026-12-15', '', '2026-11-22', '', '', '', ''], // ETD diferente do processo; BL confirmado
  ['GAMA HIST 003-24', '2024-03-01', '', '', '', '', '', ''], // histórico
  ['NAO EXISTE 009-26', '2026-12-01', '', '', '', '', '', ''], // sem controle
  ['', '2026-12-01', '', '', '', '', '', ''], // sem processo
]
const linked = (id, ref, overrides = {}) => makeControl(id, { processRef: ref, draft: { containers: 1 }, ...overrides })
const controls = () => [
  linked('proc-1', 'TESTE FCL 001-26'),
  linked('proc-2', 'ALFA SEA 901-26'),
  makeControl('hist-x', { processId: null, status: 'historico', processRef: 'GAMA HIST 003-24' }),
]
const processes = () => [
  { id: 'proc-1', name: 'TESTE FCL 001-26', etd: '2026-12-01', eta: '2027-01-10' },
  { id: 'proc-2', name: 'ALFA SEA 901-26', etd: '2026-12-10', eta: '2027-01-20' },
]
const workbook = (prazos = MATRIX) => ({
  sheets: [],
  extras: { prazos: { rows: 5, sinceYear: 2024 }, lavacao: { rows: 0 }, models: 0 },
  meta: { fileName: 'controles-sinteticos.xlsx', bytes: 1024, sheetCount: 3, controlCount: 0, readMs: 5 },
  matrices: { prazos, lavacao: null, dateFromSerial: () => null },
})

const onDone = vi.fn()
const onClose = vi.fn()

function renderModal(props = {}) {
  return render(<PrazosImportModal controls={controls()} processes={processes()} profile={PROFILE} onClose={onClose} onDone={onDone} {...props} />)
}
async function chooseFile(user) {
  await user.upload(screen.getByLabelText('Planilha de controles (.xlsx)'), new File(['x'], 'controles-sinteticos.xlsx'))
}
const sum = (label) => screen.getByText(label).previousSibling

beforeEach(() => {
  vi.clearAllMocks()
  mockReadWorkbook.mockResolvedValue(workbook())
  mockUpdate.mockImplementation(async (_id, _deadlines, { expectedRevision }) => ({ revision: expectedRevision + 1 }))
})

describe('PrazosImportModal - prévia', () => {
  it('lê com { matrices: true } e mostra as contagens: vinculados, históricos, sem controle, diferentes do processo e a alterar', async () => {
    const user = userEvent.setup()
    renderModal()
    await chooseFile(user)
    expect(await screen.findByLabelText('Resumo da leitura')).toBeInTheDocument()
    expect(mockReadWorkbook).toHaveBeenCalledWith(expect.any(File), { matrices: true })
    expect(sum('linhas lidas')).toHaveTextContent('5')
    expect(sum('controles vinculados')).toHaveTextContent('2')
    expect(sum('históricos (ignorados)')).toHaveTextContent('1')
    expect(sum('sem controle (ou ambíguos)')).toHaveTextContent('1')
    expect(sum('com ETD/ETA diferente do processo')).toHaveTextContent('1')
    expect(sum('controles a alterar')).toHaveTextContent('2')
    expect(screen.getByText(/3 documentos confirmados, 1 não se aplica e 1 observação a gravar em 2 controles; 0 controles já estão em dia\./)).toBeInTheDocument()
    expect(screen.getByText('1 processo com ETD/ETA diferente de Chegadas: vale Chegadas (a planilha não muda as datas).')).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Avisos da leitura' })).toHaveTextContent('1 linha sem processo foi descartada')
    expect(screen.getByText(/as colunas dos 4 documentos são tratadas como datas de confirmação/)).toBeInTheDocument()
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('não existe caixa de sobrescrita: ETD/ETA diferente do processo não é gravado, só as confirmações entram', async () => {
    const user = userEvent.setup()
    renderModal()
    await chooseFile(user)
    await screen.findByLabelText('Resumo da leitura')
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    expect(screen.queryByText(/sobrescrita|data-base|datas-base/i)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Importar 2 controles' }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2))
    const second = mockUpdate.mock.calls.find((call) => call[0] === 'proc-2')[1]
    expect(second).toEqual({ blApproval: { doneAt: '2026-11-22' } })
  })

  it('data futura na planilha fica de fora e o aviso aparece na prévia', async () => {
    const user = userEvent.setup()
    mockReadWorkbook.mockResolvedValue(workbook([MATRIX[0], HEADER, ['TESTE FCL 001-26', '2026-12-01', '2027-01-10', '2099-01-01', '2026-11-21', '', '', '']]))
    renderModal()
    await chooseFile(user)
    await screen.findByLabelText('Resumo da leitura')
    expect(screen.getByRole('list', { name: 'Avisos da leitura' })).toHaveTextContent('1 data futura ficou de fora.')
    await user.click(screen.getByRole('button', { name: 'Importar 1 controle' }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1))
    expect(mockUpdate.mock.calls[0][1]).toEqual({ invPck: { doneAt: '2026-11-21' } })
  })

  it('planilha sem a aba PRAZOS, cabeçalho ilegível e erro de leitura mostram o alerta e não deixam importar', async () => {
    const user = userEvent.setup()
    renderModal()
    mockReadWorkbook.mockResolvedValueOnce(workbook(null))
    await chooseFile(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('A planilha não tem a aba PRAZOS.')
    mockReadWorkbook.mockResolvedValueOnce(workbook([['A', 'B'], ['1', '2']]))
    await chooseFile(user)
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Não achei o cabeçalho da aba PRAZOS'))
    mockReadWorkbook.mockRejectedValueOnce(new Error('O arquivo passa de 10 MB.'))
    await chooseFile(user)
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('O arquivo passa de 10 MB.'))
    expect(screen.queryByRole('button', { name: /Importar \d|Nada a alterar/ })).toBeNull()
  })

  it('sem a lista de processos (leitura falhou) a importação fica bloqueada', async () => {
    renderModal({ processes: null })
    expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível ler os processos agora')
    expect(screen.getByLabelText('Planilha de controles (.xlsx)')).toBeDisabled()
  })
})

describe('PrazosImportModal - gravação', () => {
  it('grava as 4 colunas como CONFIRMAÇÃO (doneAt), "-" como não se aplica e as observações; nunca vencimento; só controles vinculados com a revisão lida', async () => {
    const user = userEvent.setup()
    renderModal()
    await chooseFile(user)
    await user.click(await screen.findByRole('button', { name: 'Importar 2 controles' }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2))
    const byId = Object.fromEntries(mockUpdate.mock.calls.map((call) => [call[0], call]))
    expect(Object.keys(byId).sort()).toEqual(['proc-1', 'proc-2'])
    expect(byId['proc-1'][1]).toEqual({
      blApproval: { doneAt: '2026-11-20' },
      invPck: { doneAt: '2026-11-21' },
      insuranceDocs: { notApplicable: true },
      notes: 'Obs sintética',
    })
    // a planilha diz ETD 15/12 e o processo 10/12: o ETD NÃO é gravado
    expect(byId['proc-2'][1]).toEqual({ blApproval: { doneAt: '2026-11-22' } })
    for (const call of mockUpdate.mock.calls) expect(JSON.stringify(call[1])).not.toMatch(/dueDate|overridden|base|source|etd|eta/i)
    expect(byId['proc-1'][2]).toEqual({ expectedRevision: 3, history: { auto: true, event: 'prazosImport' } })
    expect(byId['proc-1'][3]).toBe(PROFILE)
    expect(await screen.findByText('2 controles alterados; 0 já estavam em dia.')).toBeInTheDocument()
    expect(onDone).toHaveBeenCalledWith({ changed: 2, failed: 0, unchanged: 0 })
  })

  it('só preenche vazio: confirmação, "não se aplica" e observação existentes não são trocados', async () => {
    const user = userEvent.setup()
    const existing = { invPck: { doneAt: '2026-12-05' }, insuranceDocs: { notApplicable: true }, notes: 'Registrada no Portal' }
    const custom = [linked('proc-1', 'TESTE FCL 001-26', { deadlines: existing }), linked('proc-2', 'ALFA SEA 901-26')]
    renderModal({ controls: custom })
    await chooseFile(user)
    await screen.findByLabelText('Resumo da leitura')
    expect(sum('controles a alterar')).toHaveTextContent('2')
    await user.click(screen.getByRole('button', { name: 'Importar 2 controles' }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2))
    // proc-1: o que já existia fica igual; só o BL (vazio) entra
    expect(mockUpdate.mock.calls.find((call) => call[0] === 'proc-1')[1]).toEqual({ ...existing, blApproval: { doneAt: '2026-11-20' } })
  })

  it('reimportar: controles já com o resultado mostram "0 a alterar" e "Nada a alterar" desabilitado, sem gravar', async () => {
    const user = userEvent.setup()
    const done = [
      linked('proc-1', 'TESTE FCL 001-26', { deadlines: { blApproval: { doneAt: '2026-11-20' }, invPck: { doneAt: '2026-11-21' }, insuranceDocs: { notApplicable: true }, notes: 'Obs sintética' } }),
      linked('proc-2', 'ALFA SEA 901-26', { deadlines: { blApproval: { doneAt: '2026-11-22' } } }),
    ]
    renderModal({ controls: done })
    await chooseFile(user)
    await screen.findByLabelText('Resumo da leitura')
    expect(sum('controles a alterar')).toHaveTextContent('0')
    expect(screen.getByText(/0 documentos confirmados, 0 não se aplica e 0 observações a gravar em 0 controles; 2 controles já estão em dia\./)).toBeInTheDocument()
    const button = screen.getByRole('button', { name: 'Nada a alterar' })
    expect(button).toBeDisabled()
    await user.click(button)
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('falha em um controle (conflito) é contada e avisada; os demais são gravados', async () => {
    const user = userEvent.setup()
    mockUpdate.mockImplementation(async (id, _deadlines, { expectedRevision }) => {
      if (id === 'proc-1') throw Object.assign(new Error('revision-conflict'), { code: 'control/revision-conflict' })
      return { revision: expectedRevision + 1 }
    })
    renderModal()
    await chooseFile(user)
    await user.click(await screen.findByRole('button', { name: 'Importar 2 controles' }))
    expect(await screen.findByText('1 controle alterado; 0 já estavam em dia.')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('1 controle não foi gravado')
    expect(onDone).toHaveBeenCalledWith({ changed: 1, failed: 1, unchanged: 0 })
  })

  it('processo que não está na lista: as datas da planilha continuam sem ser gravadas (só contadas) e não quebra', async () => {
    const user = userEvent.setup()
    renderModal({ processes: [] })
    await chooseFile(user)
    await screen.findByLabelText('Resumo da leitura')
    expect(sum('com ETD/ETA diferente do processo')).toHaveTextContent('2')
    await user.click(screen.getByRole('button', { name: 'Importar 2 controles' }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2))
    expect(mockUpdate.mock.calls.find((call) => call[0] === 'proc-1')[1].base).toBeUndefined()
    expect(mockUpdate.mock.calls.find((call) => call[0] === 'proc-1')[1].blApproval).toEqual({ doneAt: '2026-11-20' })
  })

  it('Cancelar fecha sem gravar; "Fechar" depois de concluir', async () => {
    const user = userEvent.setup()
    renderModal()
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(mockUpdate).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog', { name: 'Importar prazos da planilha' })
    expect(within(dialog).getByText(/Só a aba PRAZOS é lida/)).toBeInTheDocument()
  })
})
