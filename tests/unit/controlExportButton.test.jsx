// Botão de exportação do Controle (C6.1/C6.2): "Exportar .xlsx" (1 controle) e "Exportar planilha" (a lista): baixa direto sem aviso, abre o
// ConfirmDialog com os avisos, nome do arquivo, progresso, desabilitado e erro. O gerador do arquivo é mockado; dados sintéticos.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const mockDownload = vi.fn()
const mockCollect = vi.fn()

vi.mock('../../src/features/controle/controlExcel', () => ({
  downloadControlsWorkbook: (...args) => mockDownload(...args),
  collectExportWarnings: (...args) => mockCollect(...args),
}))

import ControlExportButton from '../../src/features/controle/ControlExportButton'
import { makeControl } from './controlSynthetic'

const TODAY = '2026-11-28'
const control = (id, ref) => makeControl(id, { processRef: ref })

beforeEach(() => {
  vi.clearAllMocks()
  mockCollect.mockReturnValue([])
  mockDownload.mockResolvedValue('arquivo.xlsx')
})

describe('ControlExportButton - um controle', () => {
  it('sem aviso baixa direto, com o nome "Controle <referência> AAAA-MM-DD.xlsx" e a data/hora de hoje', async () => {
    const user = userEvent.setup()
    const c = control('c1', 'TESTE FCL 001-26')
    render(<ControlExportButton controls={[c]} todayKey={TODAY} />)
    await user.click(screen.getByRole('button', { name: /Exportar \.xlsx/ }))
    await waitFor(() => expect(mockDownload).toHaveBeenCalledTimes(1))
    const [controls, fileName, options] = mockDownload.mock.calls[0]
    expect(controls).toEqual([c])
    expect(fileName).toBe('Controle TESTE FCL 001-26 2026-11-28.xlsx')
    expect(options.exportedAtKey).toBe(TODAY)
    expect(options.exportedAtTime).toMatch(/^\d{2}:\d{2}$/)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('caracteres proibidos no nome do arquivo viram "-"', async () => {
    const user = userEvent.setup()
    render(<ControlExportButton controls={[control('c1', 'TESTE A/B: "1"')]} todayKey={TODAY} />)
    await user.click(screen.getByRole('button', { name: /Exportar \.xlsx/ }))
    await waitFor(() => expect(mockDownload).toHaveBeenCalled())
    expect(mockDownload.mock.calls[0][1]).toBe('Controle TESTE A-B- -1- 2026-11-28.xlsx')
  })

  it('com aviso abre o diálogo com os textos; "Baixar mesmo assim" baixa; "Cancelar" não', async () => {
    const user = userEvent.setup()
    mockCollect.mockReturnValue([{ controlId: 'c1', processRef: 'TESTE FCL 001-26', warnings: ['dg-lcl', 'sem-packing-list'] }])
    render(<ControlExportButton controls={[control('c1', 'TESTE FCL 001-26')]} todayKey={TODAY} />)
    await user.click(screen.getByRole('button', { name: /Exportar \.xlsx/ }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('Este arquivo tem avisos')
    expect(dialog).toHaveTextContent('Este controle não volta igual se for reimportado:')
    expect(dialog).toHaveTextContent('Carga perigosa no LCL')
    expect(dialog).toHaveTextContent('Custo incompleto: o controle não tem packing list.')
    expect(mockDownload).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(mockDownload).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: /Exportar \.xlsx/ }))
    await user.click(await screen.findByRole('button', { name: 'Baixar mesmo assim' }))
    await waitFor(() => expect(mockDownload).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('só custo incompleto: o diálogo diz "Confira antes de baixar:"', async () => {
    const user = userEvent.setup()
    mockCollect.mockReturnValue([{ controlId: 'c1', processRef: 'X', warnings: ['sem-tarifa:itapoa'] }])
    render(<ControlExportButton controls={[control('c1', 'X')]} todayKey={TODAY} />)
    await user.click(screen.getByRole('button', { name: /Exportar \.xlsx/ }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('Confira antes de baixar:')
    expect(dialog).toHaveTextContent('falta a tarifa itapoa')
  })

  it('desabilitado com edição não salva: title com o motivo e nada é gerado', async () => {
    const user = userEvent.setup()
    render(<ControlExportButton controls={[control('c1', 'X')]} disabled disabledReason="Salve ou descarte as alterações antes de exportar" todayKey={TODAY} />)
    const button = screen.getByRole('button', { name: /Exportar \.xlsx/ })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('title', 'Salve ou descarte as alterações antes de exportar')
    await user.click(button)
    expect(mockCollect).not.toHaveBeenCalled()
    expect(mockDownload).not.toHaveBeenCalled()
  })

  it('sem controle (carregando) fica desabilitado', () => {
    render(<ControlExportButton controls={[]} todayKey={TODAY} />)
    expect(screen.getByRole('button', { name: /Exportar \.xlsx/ })).toBeDisabled()
  })

  it('erro ao gerar: error-banner com a mensagem e o botão volta ao normal', async () => {
    const user = userEvent.setup()
    mockDownload.mockRejectedValueOnce(Object.assign(new Error('sem memória'), { code: 'internal' }))
    render(<ControlExportButton controls={[control('c1', 'X')]} todayKey={TODAY} />)
    await user.click(screen.getByRole('button', { name: /Exportar \.xlsx/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível exportar o controle')
    expect(screen.getByRole('button', { name: /Exportar \.xlsx/ })).toBeEnabled()
  })

  it('durante a geração o botão fica desabilitado ("Gerando…")', async () => {
    const user = userEvent.setup()
    let finish
    mockDownload.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve('ok.xlsx') }))
    render(<ControlExportButton controls={[control('c1', 'X')]} todayKey={TODAY} />)
    await user.click(screen.getByRole('button', { name: /Exportar \.xlsx/ }))
    const busy = await screen.findByRole('button', { name: /Gerando…/ })
    expect(busy).toBeDisabled()
    finish()
    await waitFor(() => expect(screen.getByRole('button', { name: /Exportar \.xlsx/ })).toBeEnabled())
  })
})

describe('ControlExportButton - a lista (scope "list")', () => {
  const many = () => Array.from({ length: 3 }, (_, i) => control(`c${i}`, `TESTE LOTE ${i}`))

  it('"Exportar planilha" baixa TODOS os controles recebidos (os filtrados) com o nome CONTROLES-AAAA-MM-DD.xlsx e mostra o progresso', async () => {
    const user = userEvent.setup()
    let release
    mockDownload.mockImplementationOnce(
      (controls, fileName, options) =>
        new Promise((resolve) => {
          options.onProgress(2, 3)
          release = () => resolve(fileName)
        })
    )
    const list = many()
    render(<ControlExportButton controls={list} scope="list" todayKey={TODAY} />)
    await user.click(screen.getByRole('button', { name: /Exportar planilha/ }))
    expect(await screen.findByRole('button', { name: /Gerando 2 de 3…/ })).toBeDisabled()
    release()
    await waitFor(() => expect(screen.getByRole('button', { name: /Exportar planilha/ })).toBeEnabled())
    const [controls, fileName] = mockDownload.mock.calls[0]
    expect(controls).toBe(list)
    expect(fileName).toBe('CONTROLES-2026-11-28.xlsx')
  })

  it('avisos agregados: "N controles têm avisos", cada aviso com a contagem e até 5 referências', async () => {
    const user = userEvent.setup()
    mockCollect.mockReturnValue([
      { controlId: 'c0', processRef: 'TESTE LOTE 0', warnings: ['outros-custos'] },
      { controlId: 'c1', processRef: 'TESTE LOTE 1', warnings: ['outros-custos', 'sem-ptax'] },
    ])
    render(<ControlExportButton controls={many()} scope="list" todayKey={TODAY} />)
    await user.click(screen.getByRole('button', { name: /Exportar planilha/ }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('2 controles têm avisos neste arquivo:')
    expect(dialog).toHaveTextContent('Há mais de 13 linhas de custo: as excedentes foram somadas em "Outros custos". (2)')
    expect(dialog).toHaveTextContent('Custo incompleto: o controle não tem PTAX. (1)')
    expect(dialog).toHaveTextContent('Controles: TESTE LOTE 0, TESTE LOTE 1.')
    await user.click(screen.getByRole('button', { name: 'Baixar mesmo assim' }))
    await waitFor(() => expect(mockDownload).toHaveBeenCalledTimes(1))
  })

  it('erro: "Não foi possível exportar a planilha"', async () => {
    const user = userEvent.setup()
    mockDownload.mockRejectedValueOnce(new Error('O arquivo aceita até 300 abas; o filtro tem 301.'))
    render(<ControlExportButton controls={many()} scope="list" todayKey={TODAY} />)
    await user.click(screen.getByRole('button', { name: /Exportar planilha/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível exportar a planilha')
  })
})
