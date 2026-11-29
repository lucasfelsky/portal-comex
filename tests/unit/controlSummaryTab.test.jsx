// Aba "Resumo" extraída do detalhe (C5.0): o DOM é o mesmo de antes. Caso-base do motor (operacional 8806, Net/kg 4,403,
// tributos 5537,5). Dados sintéticos.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { computeControl } from '../../src/features/controle/controlEngine.js'
import ControlSummaryTab from '../../src/features/controle/ControlSummaryTab'
import { makeControl } from './controlSynthetic'

const renderSummary = (control = makeControl('proc-a')) => render(<ControlSummaryTab control={control} result={computeControl(control, control.tariffs)} />)
const kpi = (label) => screen.getByText(label, { selector: '.ctl-kpi__l' }).parentElement

describe('ControlSummaryTab', () => {
  it('5 KPIs: Net/kg, mercadoria, Adicional CFR, custo operacional e tributos', () => {
    renderSummary()
    expect(kpi('Net/kg operacional')).toHaveTextContent('R$ 4,40')
    expect(kpi('Net/kg operacional')).toHaveTextContent('US$ 0,881 por kg')
    expect(kpi('Mercadoria')).toHaveTextContent('US$ 5.000,00')
    expect(document.querySelectorAll('.ctl-kpis--5 .ctl-kpi')).toHaveLength(5)
    expect(kpi('Custo operacional')).toHaveTextContent('R$ 8.806,00')
    expect(kpi('Custo operacional')).toHaveTextContent('2.000 kg líquidos')
    expect(kpi('Tributos')).toHaveTextContent('R$ 5.537,50')
    expect(kpi('Tributos')).toHaveTextContent('II, IPI, PIS e COFINS')
  })

  it('Adicional CFR = frete marítimo total ÷ kg líquidos dos itens (S12 da planilha), com 4 casas e a conta embaixo', () => {
    renderSummary()
    expect(kpi('Adicional CFR')).toHaveTextContent('US$ 0,5000')
    expect(kpi('Adicional CFR')).toHaveTextContent('frete US$ 1.000,00 ÷ 2.000 kg líquidos')
  })

  it('Adicional CFR do cartão = totalUsd ÷ itemsKg do motor (a mesma conta do S12 da exportação)', () => {
    const control = makeControl('proc-a')
    const result = computeControl(control, control.tariffs)
    renderSummary(control)
    expect(result.freight.cfrAddPerKgUsd).toBeCloseTo(result.freight.totalUsd / result.quantities.itemsKg, 10)
    expect(kpi('Adicional CFR')).toHaveTextContent(`US$ ${result.freight.cfrAddPerKgUsd.toFixed(4).replace('.', ',')}`)
  })

  it('sem quantidade nos itens o cartão mostra "–" (sem divisão por zero)', () => {
    const base = makeControl('proc-a')
    const control = { ...base, items: base.items.map((item) => ({ ...item, qtyKg: 0 })) }
    renderSummary(control)
    expect(kpi('Adicional CFR')).toHaveTextContent('–')
    expect(kpi('Adicional CFR')).toHaveTextContent('sem quantidade nos itens')
  })

  it('card "De onde vem o custo por kg": barra com 4 partes, legenda com valor e percentual, fórmula do item', () => {
    const { container } = renderSummary()
    expect(screen.getByRole('heading', { name: /De onde vem o custo por kg/ })).toHaveTextContent('R$ 8.806,00 ÷ 2.000 kg')
    const bar = screen.getByRole('img', { name: 'Composição do custo operacional' })
    expect(bar.querySelectorAll('i')).toHaveLength(4)
    const legend = container.querySelector('.ctl-legend')
    for (const label of ['AFRMM + taxa do CE', 'Agente (inclui frete)', 'Armazenagem', 'Despachante']) expect(within(legend).getByText(label)).toBeInTheDocument()
    expect(within(legend).getByText('R$ 520,00 · 5,9%')).toBeInTheDocument()
    expect(within(legend).getByText('R$ 6.536,00 · 74,2%')).toBeInTheDocument()
    expect(container.querySelector('.ctl-formula')).toHaveTextContent('net/kg do item = preço × PTAX + 4,4030 + (II ÷ quantidade)')
  })

  it('card de tributos em R$ com PIS e COFINS pelos percentuais do snapshot', () => {
    renderSummary()
    const card = screen.getByRole('heading', { name: /^Tributos/ }).parentElement
    expect(within(card).getByText('PIS 2,00%')).toBeInTheDocument()
    expect(within(card).getByText('COFINS 10,00%')).toBeInTheDocument()
    expect(card).toHaveTextContent('II1.250,00IPI687,50PIS 2,00%600,00COFINS 10,00%3.000,00Total5.537,50')
    expect(card).toHaveTextContent('5.537,50')
  })

  it('sem tarifa não dá para compor o custo: mensagem no lugar da barra', () => {
    const control = makeControl('proc-a', { tariffs: { cambio: makeControl('x').tariffs.cambio } })
    renderSummary(control)
    expect(screen.getByText('Não foi possível compor o custo: há tarifas ausentes.')).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'Composição do custo operacional' })).toBeNull()
    expect(kpi('Net/kg operacional')).toHaveTextContent('–')
  })

  it('o módulo da aba não importa Firestore nem repositórios (só apresentação)', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/features/controle/ControlSummaryTab.jsx'), 'utf8')
    expect(source).not.toMatch(/firebase|services\//)
  })
})
