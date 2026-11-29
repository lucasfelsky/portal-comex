// Painel "Exportar planilha de prazos" (C5.5): escopos e contagens, prévia de 6 linhas + "e mais N", células (data, "-", em branco),
// "Baixar PRAZOS-AAAA-MM-DD.xlsx" com as linhas do escopo e erro de geração. O gerador do arquivo é mockado; dados sintéticos.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const mockDownload = vi.fn()
vi.mock('../../src/features/controle/prazosExcel', () => ({ downloadPrazosWorkbook: (...args) => mockDownload(...args) }))

import PrazosExportPanel from '../../src/features/controle/PrazosExportPanel'
import { makeControl } from './controlSynthetic'

const TODAY = '2026-11-25'
const ctl = (id, ref, etd, eta, extra = {}) => makeControl(id, { processRef: ref, draft: { containers: 1, etd, eta }, ...extra })

// 8 em andamento (ETD 01..08/12), 1 encerrado, 1 histórico de 2026, 1 histórico de 2024, 1 sem ETD (prévia).
function controls() {
  const andamento = Array.from({ length: 8 }, (_, index) =>
    ctl(`and-${index}`, `TESTE AND ${index + 1}`, `2026-12-0${index + 1}`, '2027-01-20', index === 0 ? { deadlines: { blApproval: { doneAt: '2026-11-20' }, insuranceDocs: { notApplicable: true }, notes: 'Obs sintética' } } : {})
  )
  return [
    ...andamento,
    ctl('enc', 'TESTE ENCERRADO', '2026-09-01', '2026-10-05', { deadlines: { cargoReport: { doneAt: '2026-09-20' } } }),
    makeControl('hist-a', { processId: null, status: 'historico', processRef: 'HIST 2026', draft: { containers: 1, etd: '2026-03-01', eta: '2026-04-10' } }),
    makeControl('hist-b', { processId: null, status: 'historico', processRef: 'HIST 2024', draft: { containers: 1, etd: '2024-03-01', eta: '2024-04-10' } }),
    ctl('previa', 'TESTE PREVIA', undefined, undefined),
  ]
}

const onClose = vi.fn()
const renderPanel = (list = controls()) => render(<PrazosExportPanel controls={list} processesById={new Map()} todayKey={TODAY} onClose={onClose} />)
const bodyRows = () => within(screen.getByRole('table').querySelector('tbody')).getAllByRole('row')

beforeEach(() => {
  vi.clearAllMocks()
  mockDownload.mockResolvedValue('PRAZOS-2026-11-25.xlsx')
})

describe('PrazosExportPanel', () => {
  it('título, texto literal, escopos com contagens (ano de hoje) e "N datas confirmadas em M processos"', () => {
    renderPanel()
    expect(screen.getByRole('heading', { name: /Exportar planilha de prazos/ })).toBeInTheDocument()
    expect(screen.getByText('Gera um arquivo igual à aba PRAZOS da planilha CONTROLE: um processo por linha, na ordem do ETD, com a data em que cada documento foi confirmado.')).toBeInTheDocument()
    const select = screen.getByLabelText('Processos')
    expect(within(select).getByRole('option', { name: 'Em andamento (8)' })).toBeInTheDocument()
    expect(within(select).getByRole('option', { name: 'Todos os controles de 2026 (10)' })).toBeInTheDocument() // 8 + encerrado + histórico 2026
    expect(select).toHaveValue('andamento')
    expect(screen.getByText('1 data confirmada em 8 processos')).toBeInTheDocument()
  })

  it('prévia de 6 linhas + "e mais N processos no arquivo"; cabeçalhos das 8 colunas', () => {
    renderPanel()
    const headers = within(screen.getByRole('table')).getAllByRole('columnheader').map((cell) => cell.textContent)
    expect(headers).toEqual(['PROCESSO', 'ETD', 'ETA', 'Aprov. BLAntes do ETD', 'Aprov. INV e PCKAté 1 Sem. após emb.', 'Docs p/ seguroAté 1 Sem. após emb.', 'Prep. Relat. De CargaAté 2 Sem. após emb.', 'OBSERVAÇÕES'])
    const rows = bodyRows()
    expect(rows).toHaveLength(7)
    expect(rows[0]).toHaveTextContent('TESTE AND 1')
    expect(rows[5]).toHaveTextContent('TESTE AND 6')
    expect(rows[6]).toHaveTextContent('e mais 2 processos no arquivo')
  })

  it('células: data dd/mm/aaaa, "-" para não se aplica, "em branco" para pendente (nunca a data do prazo), observação na última coluna', () => {
    renderPanel()
    const first = bodyRows()[0].querySelectorAll('td')
    expect(first[0]).toHaveTextContent('TESTE AND 1')
    expect(first[1]).toHaveTextContent('01/12/2026')
    expect(first[2]).toHaveTextContent('20/01/2027')
    expect(first[3]).toHaveTextContent('20/11/2026') // BL confirmado
    expect(first[4]).toHaveTextContent('em branco') // INV pendente (o prazo seria 08/12): NÃO aparece
    expect(first[5]).toHaveTextContent('-')
    expect(first[5]).not.toHaveTextContent('em branco')
    expect(first[6]).toHaveTextContent('em branco')
    expect(first[7]).toHaveTextContent('Obs sintética')
    expect(bodyRows()[0]).not.toHaveTextContent('08/12/2026')
  })

  it('escopo "Todos os controles de 2026": entram encerrado e histórico do ano, na ordem do ETD; fora o histórico de 2024 e a prévia', async () => {
    const user = userEvent.setup()
    renderPanel()
    await user.selectOptions(screen.getByLabelText('Processos'), 'todos')
    expect(screen.getByText('2 datas confirmadas em 10 processos')).toBeInTheDocument()
    const rows = bodyRows()
    expect(rows[0]).toHaveTextContent('HIST 2026')
    expect(rows[1]).toHaveTextContent('TESTE ENCERRADO')
    expect(rows[1].querySelectorAll('td')[6]).toHaveTextContent('20/09/2026')
    expect(rows[1].querySelectorAll('td')[3]).toHaveTextContent('em branco') // "sem registro" sai em branco
    expect(rows[rows.length - 1]).toHaveTextContent('e mais 4 processos no arquivo')
    expect(screen.queryByText('HIST 2024')).toBeNull()
    expect(screen.queryByText('TESTE PREVIA')).toBeNull()
  })

  it('"Baixar PRAZOS-2026-11-25.xlsx" chama o gerador com as linhas do escopo e o nome; depois mostra "baixado"', async () => {
    const user = userEvent.setup()
    renderPanel()
    await user.click(screen.getByRole('button', { name: 'Baixar PRAZOS-2026-11-25.xlsx' }))
    await waitFor(() => expect(mockDownload).toHaveBeenCalledTimes(1))
    const [rows, todayKey] = mockDownload.mock.calls[0]
    expect(todayKey).toBe(TODAY)
    expect(rows).toHaveLength(8)
    expect(rows[0]).toMatchObject({ processRef: 'TESTE AND 1', etd: '2026-12-01', eta: '2027-01-20', cells: ['2026-11-20', '', '-', ''], notes: 'Obs sintética' })
    expect(await screen.findByText('PRAZOS-2026-11-25.xlsx baixado.')).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('Processos'), 'todos')
    await user.click(screen.getByRole('button', { name: 'Baixar PRAZOS-2026-11-25.xlsx' }))
    await waitFor(() => expect(mockDownload).toHaveBeenCalledTimes(2))
    expect(mockDownload.mock.calls[1][0]).toHaveLength(10)
    expect(mockDownload.mock.calls[1][0][0].processRef).toBe('HIST 2026')
  })

  it('falha ao gerar: mostra o erro e deixa baixar de novo', async () => {
    const user = userEvent.setup()
    mockDownload.mockRejectedValueOnce(Object.assign(new Error('sem memória'), { code: 'internal' }))
    renderPanel()
    await user.click(screen.getByRole('button', { name: 'Baixar PRAZOS-2026-11-25.xlsx' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível gerar a planilha')
    expect(screen.getByRole('button', { name: 'Baixar PRAZOS-2026-11-25.xlsx' })).toBeEnabled()
  })

  it('sem processos no escopo: aviso e "Baixar" desabilitado; "Fechar" chama onClose', async () => {
    const user = userEvent.setup()
    renderPanel([])
    expect(screen.getByText('Nenhum processo neste escopo.')).toBeInTheDocument()
    expect(screen.getByText('0 datas confirmadas em 0 processos')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Baixar PRAZOS-2026-11-25.xlsx' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Fechar' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('nota literal do fim do painel', () => {
    renderPanel()
    expect(screen.getByText(/Só entram datas confirmadas\. O que ainda está pendente sai em branco e o que não se aplica sai como "-", como na planilha de hoje\. As observações digitadas nos cartões vão na última coluna\./)).toBeInTheDocument()
  })
})
