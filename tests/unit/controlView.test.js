// Helpers puros das telas do Controle (C2): formatos pt-BR, grupo/status, pontos de prazo e rotulos.
import { describe, expect, it } from 'vitest'
import {
  addDays,
  controlGroup,
  controlStatus,
  deadlineDots,
  diffDays,
  distinctPoCount,
  formatBrl,
  formatDate,
  formatDayMonth,
  formatNumber,
  formatUsd,
  kindLabel,
  kindTone,
  operationalLineLabel,
  podLabel,
} from '../../src/features/controle/controlView.js'

const TODAY = '2026-11-25'

describe('formatos pt-BR', () => {
  it('numeros com casas fixas', () => {
    expect(formatNumber(1234.5)).toBe('1.234,50')
    expect(formatNumber(5.5, 4)).toBe('5,5000')
    expect(formatNumber(0.125, 3)).toBe('0,125')
    expect(formatNumber(1234567.891, 0)).toBe('1.234.568')
    expect(formatNumber(null)).toBe('–')
    expect(formatNumber(Number.NaN)).toBe('–')
  })

  it('moedas', () => {
    expect(formatBrl(5135.5)).toBe('R$ 5.135,50')
    expect(formatUsd(1234.56)).toBe('US$ 1.234,56')
    expect(formatBrl(undefined)).toBe('–')
  })

  it('datas montadas a mao, sem deslocar o dia', () => {
    expect(formatDayMonth('2030-03-11')).toBe('11/03')
    expect(formatDate('2027-01-01')).toBe('01/01/2027')
    expect(formatDate('2026-12-31')).toBe('31/12/2026')
    expect(formatDate(null)).toBe('–')
    expect(formatDayMonth('lixo')).toBe('–')
  })

  it('addDays e diffDays atravessam mes e ano', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(diffDays('2026-12-31', '2027-01-02')).toBe(2)
    expect(diffDays('x', '2027-01-02')).toBeNull()
  })
})

describe('tipo e porto', () => {
  it('rotulos e tons', () => {
    expect(kindLabel('CONSOLIDADO')).toBe('Consolidado')
    expect(kindLabel('AEREO')).toBe('Aéreo')
    expect(kindTone('AEREO')).toBe('warn')
    expect(kindTone('CONSOLIDADO')).toBe('ok')
    expect(kindTone('FCL')).toBe('info')
  })

  it('portos', () => {
    expect(podLabel('ITAPOA')).toBe('Itapoá')
    expect(podLabel('NVT')).toBe('Navegantes (NVT)')
    expect(podLabel('NAVEGANTES')).toBe('Navegantes (NVT)')
    expect(podLabel('navegantes')).toBe('Navegantes (NVT)')
    expect(podLabel('BARRA DO RIO')).toBe('Barra do Rio')
    expect(podLabel('barra do rio')).toBe('Barra do Rio')
    expect(podLabel('PORTO DE SANTOS')).toBe('Porto de Santos')
    expect(podLabel('')).toBe('–')
    expect(podLabel(null)).toBe('–')
  })
})

describe('controlGroup / controlStatus', () => {
  const control = (etd, eta) => ({ draft: { etd, eta } })

  it('sem ETD -> previa', () => {
    expect(controlGroup(control(null, null), TODAY)).toBe('previa')
    expect(controlStatus(control(undefined, '2026-12-01'), TODAY)).toEqual({ text: 'Prévia, sem ETD', tone: '' })
  })

  it('ETA anterior a hoje -> encerrados; ETA hoje ou depois -> em andamento', () => {
    expect(controlGroup(control('2026-10-01', '2026-11-24'), TODAY)).toBe('encerrados')
    expect(controlGroup(control('2026-10-01', '2026-11-25'), TODAY)).toBe('andamento')
    expect(controlGroup(control('2030-03-11', '2030-04-20'), TODAY)).toBe('andamento')
    expect(controlGroup(control('2026-10-01', null), TODAY)).toBe('andamento')
  })

  it('Previsão (sem processo) -> grupo "previsao" e selo "Previsão" verde, antes da regra do ETD', () => {
    const prevision = (etd, eta) => ({ status: 'previsao', processId: null, draft: { etd, eta } })
    expect(controlGroup(prevision('2030-03-11', '2030-04-20'), TODAY)).toBe('previsao')
    expect(controlGroup(prevision(undefined, undefined), TODAY)).toBe('previsao')
    expect(controlGroup(prevision('2026-10-01', '2026-11-01'), TODAY)).toBe('previsao')
    expect(controlStatus(prevision('2030-03-11', '2030-04-20'), TODAY)).toEqual({ text: 'Previsão', tone: 'ok' })
    expect(controlStatus(prevision(undefined, undefined), TODAY)).toEqual({ text: 'Previsão', tone: 'ok' })
  })

  it('só é Previsão com status previsao E sem processo; o resto segue as regras de antes', () => {
    expect(controlGroup({ status: 'previsao', processId: 'proc-a', draft: { etd: '2030-03-11' } }, TODAY)).toBe('andamento')
    expect(controlGroup({ status: 'andamento', processId: null, draft: {} }, TODAY)).toBe('previa')
    expect(controlStatus({ status: 'historico', processId: null, draft: { etd: '2030-03-11', eta: '2030-04-20' } }, TODAY).text).toBe('Aguardando embarque')
  })

  it('kindTone do produto segue (Consolidado verde, Aéreo amarelo): P2', () => {
    expect(kindTone('CONSOLIDADO')).toBe('ok')
    expect(kindTone('AEREO')).toBe('warn')
  })

  it('selo: aguardando embarque, em transito e encerrado', () => {
    expect(controlStatus(control('2030-03-11', '2030-04-20'), TODAY)).toEqual({ text: 'Aguardando embarque', tone: 'info' })
    expect(controlStatus(control('2026-11-20', '2026-12-30'), TODAY)).toEqual({ text: 'Em trânsito', tone: 'info' })
    expect(controlStatus(control('2026-10-01', '2026-11-01'), TODAY)).toEqual({ text: 'Encerrado', tone: 'ok' })
  })
})

describe('deadlineDots', () => {
  it('sem ETD -> sem pontos', () => {
    expect(deadlineDots(null, TODAY, undefined)).toEqual([])
    expect(deadlineDots('lixo', TODAY, undefined)).toEqual([])
  })

  it('datas: ETD-1, ETD+7, ETD+7 e ETD+14', () => {
    const dots = deadlineDots('2030-03-11', TODAY, undefined)
    expect(dots.map((dot) => dot.dueDate)).toEqual(['2030-03-10', '2030-03-18', '2030-03-18', '2030-03-25'])
    expect(dots.map((dot) => dot.short)).toEqual(['BL', 'INV', 'SEG', 'REL'])
  })

  it('estados: vencido, vence em ate 3 dias e no prazo', () => {
    // hoje 2026-11-25; ETD 2026-11-24 -> BL venceu (23/11), INV em 01/12 (6 dias), REL em 08/12
    const late = deadlineDots('2026-11-24', TODAY, undefined)
    expect(late[0].state).toBe('late')
    expect(late[1].state).toBe('')
    // ETD 2026-11-27 -> BL em 26/11 (1 dia) = soon
    expect(deadlineDots('2026-11-27', TODAY, undefined)[0].state).toBe('soon')
    // exatamente 3 dias = soon; 4 dias = no prazo
    expect(deadlineDots('2026-11-29', TODAY, undefined)[0]).toMatchObject({ daysLeft: 3, state: 'soon' })
    expect(deadlineDots('2026-11-30', TODAY, undefined)[0]).toMatchObject({ daysLeft: 4, state: '' })
  })

  it('sem conclusão presumida (P-C5-14): ETD há mais de 21 dias, até 400 dias, sem deadlines NUNCA vira concluído', () => {
    for (const etd of ['2026-10-01', '2026-11-04', '2026-10-16', '2025-10-01']) {
      const dots = deadlineDots(etd, TODAY, undefined)
      expect(dots.some((dot) => dot.state === 'done'), etd).toBe(false)
      expect(deadlineDots(etd, TODAY, {}).some((dot) => dot.state === 'done'), etd).toBe(false)
    }
    // vencido sem registro continua "late" (nada é inventado)
    expect(deadlineDots('2026-10-01', TODAY, undefined).every((dot) => dot.state === 'late')).toBe(true)
  })

  it('só doneAt conclui (e notApplicable); o vencimento é sempre a regra: dueDate e overridden gravados são ignorados', () => {
    const dots = deadlineDots('2026-10-01', TODAY, {
      blApproval: { doneAt: '2026-09-30' },
      invPck: { dueDate: '2026-11-26', overridden: true },
      insuranceDocs: { notApplicable: true },
    })
    expect(dots[0].state).toBe('done')
    expect(dots[1]).toMatchObject({ dueDate: '2026-10-08', state: 'late' })
    expect(dots[2].state).toBe('na')
    expect(dots[3].state).toBe('late')
  })

  it('"norecord" só com closed: prazo sem registro vencido há mais de 30 dias; exatamente 30 dias ainda é late; concluído e NA não viram norecord', () => {
    // ETD 2026-10-01: BL venceu 30/09 (56 dias), INV/SEG 08/10 (48), REL 15/10 (41)
    const closed = deadlineDots('2026-10-01', TODAY, { insuranceDocs: { doneAt: '2026-10-09' }, cargoReport: { notApplicable: true } }, { closed: true })
    expect(closed.map((dot) => dot.state)).toEqual(['norecord', 'norecord', 'done', 'na'])
    expect(deadlineDots('2026-10-01', TODAY, undefined).map((dot) => dot.state)).toEqual(['late', 'late', 'late', 'late'])
    // BL venceu há exatamente 30 dias: ainda "late"; há 31 dias: norecord
    expect(deadlineDots('2026-10-27', TODAY, undefined, { closed: true })[0]).toMatchObject({ daysLeft: -30, state: 'late' })
    expect(deadlineDots('2026-10-26', TODAY, undefined, { closed: true })[0]).toMatchObject({ daysLeft: -31, state: 'norecord' })
    // vencimento recente em controle encerrado continua late/soon
    expect(deadlineDots('2026-11-20', TODAY, undefined, { closed: true })[0].state).toBe('late')
  })
})

describe('operationalLineLabel', () => {
  it('rotulos com acento, a partir do texto cru da planilha', () => {
    expect(operationalLineLabel('x', 'FRETE MARITIMO')).toBe('Frete marítimo')
    expect(operationalLineLabel('x', 'THC DESTINO (CAPATAZIA)')).toBe('THC destino (capatazia)')
    expect(operationalLineLabel('x', 'LIBERAÇÃO BL (DESTINO)')).toBe('Liberação do BL (destino)')
    expect(operationalLineLabel('x', 'DESCONSOLIDAÇÃO')).toBe('Desconsolidação')
    expect(operationalLineLabel('x', 'SER E PSI')).toBe('SER e PSI')
    expect(operationalLineLabel('x', 'DROP OFF')).toBe('Drop off')
    expect(operationalLineLabel('x', 'Equipament Management Fee')).toBe('Equipment management fee')
    expect(operationalLineLabel('x', 'Telex Release')).toBe('Telex release')
    expect(operationalLineLabel('x', 'IOF (3,5%)')).toBe('IOF (3,5%)')
  })

  it('fora do catalogo aparece como esta gravado; sem rotulo usa a chave', () => {
    expect(operationalLineLabel('k', 'Taxa Qualquer')).toBe('Taxa Qualquer')
    expect(operationalLineLabel('chave-x', '')).toBe('chave-x')
  })
})

describe('distinctPoCount', () => {
  it('conta POs distintas e ignora vazias', () => {
    expect(distinctPoCount([{ po: 'A' }, { po: 'A' }, { po: 'B' }, { po: '' }, {}])).toBe(2)
    expect(distinctPoCount(undefined)).toBe(0)
  })
})
