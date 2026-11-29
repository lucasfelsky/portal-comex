// Registro automático dos prazos (C7): data de cada evento (BL, Invoice/Packing List anexados, Relatório de Carga), plano que só
// preenche prazo SEM registro e pureza do módulo. 100% sintético (processo "TESTE FCL 001-26", PO 9001/9002).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  AUTO_DEADLINE_EVENTS,
  AUTO_EVENT_LABELS,
  hasOpenAutoDeadline,
  needsDocuments,
  planAutoDeadlines,
  readAutoEvents,
} from '../../src/features/controle/prazosAutoEvents.js'
import { buildPrazosSheetRows } from '../../src/features/controle/prazosSheet.js'
import { makeControl } from './controlSynthetic.js'

const TODAY = '2026-11-29'
const here = dirname(fileURLToPath(import.meta.url))

// Instante LOCAL (a data "do dia" pedida vale em qualquer fuso da máquina de teste).
const at = (year, month, day, hour = 12, minute = 0) => new Date(year, month - 1, day, hour, minute).toISOString()
const doc = (id, type, slotKey, uploadedAt, extra = {}) => ({ id, type, slotKey, uploadedAt, ...extra })

const fclProcess = (slots) => ({ id: 'sint-fcl-001', name: 'TESTE FCL 001-26', category: 'FCL', documentIndex: { processSlotKeys: slots } })
const consolidated = (slots) => ({
  id: 'sint-con-002',
  name: 'ALFA CON 902-26',
  category: 'CONSOLIDADO',
  purchaseOrders: [{ po: '9001' }, { po: '9002' }],
  documentIndex: { processSlotKeys: slots },
})
const control = (extra = {}) => makeControl('sint-fcl-001', { processRef: 'TESTE FCL 001-26', ...extra })

describe('BL: draft.blConfirmedAt', () => {
  it('data gravada vira o evento; sem a chave ou data inválida = null', () => {
    expect(readAutoEvents({ control: control({ draft: { etd: '2026-12-10', blConfirmedAt: '2026-11-20' } }) }).blApproval).toBe('2026-11-20')
    expect(readAutoEvents({ control: control() }).blApproval).toBeNull()
    expect(readAutoEvents({ control: control({ draft: { blConfirmedAt: '20/11/2026' } }) }).blApproval).toBeNull()
  })
})

describe('Invoice e Packing List anexados', () => {
  const slots = ['invoice', 'packingList']

  it('FCL com os dois: a data é a do mais tardio dos 2 primeiros envios', () => {
    const documents = [doc('d1', 'invoice', 'invoice', at(2026, 11, 10)), doc('d2', 'packingList', 'packingList', at(2026, 11, 12))]
    expect(readAutoEvents({ control: control(), process: fclProcess(slots), documents }).invPck).toBe('2026-11-12')
    const swapped = [doc('d1', 'invoice', 'invoice', at(2026, 11, 14)), doc('d2', 'packingList', 'packingList', at(2026, 11, 12))]
    expect(readAutoEvents({ control: control(), process: fclProcess(slots), documents: swapped }).invPck).toBe('2026-11-14')
  })

  it('usa o PRIMEIRO envio de cada espaço (versão nova da Invoice depois não adia a data)', () => {
    const documents = [
      doc('d1', 'invoice', 'invoice', at(2026, 11, 5)),
      doc('d3', 'invoice', 'invoice', at(2026, 11, 20)),
      doc('d2', 'packingList', 'packingList', at(2026, 11, 10)),
    ]
    expect(readAutoEvents({ control: control(), process: fclProcess(slots), documents }).invPck).toBe('2026-11-10')
  })

  it('Invoice que contém o Packing List cobre o espaço do Packing List', () => {
    const documents = [doc('d1', 'invoice', 'invoice', at(2026, 11, 10), { alsoPackingList: true })]
    expect(readAutoEvents({ control: control(), process: fclProcess(slots), documents }).invPck).toBe('2026-11-10')
  })

  it('Consolidado: 2 POs com Invoice e Packing List de cada; falta a Invoice de uma = null', () => {
    const all = ['invoice:9001', 'packingList:9001', 'invoice:9002', 'packingList:9002']
    const documents = [
      doc('a', 'invoice', 'invoice:9001', at(2026, 11, 3)),
      doc('b', 'packingList', 'packingList:9001', at(2026, 11, 4)),
      doc('c', 'invoice', 'invoice:9002', at(2026, 11, 9)),
      doc('d', 'packingList', 'packingList:9002', at(2026, 11, 6)),
    ]
    expect(readAutoEvents({ control: control(), process: consolidated(all), documents }).invPck).toBe('2026-11-09')
    const missing = all.filter((slot) => slot !== 'invoice:9002')
    expect(readAutoEvents({ control: control(), process: consolidated(missing), documents: documents.filter((item) => item.id !== 'c') }).invPck).toBeNull()
  })

  it('índice legado (objeto sem a lista) = desconhecido: null; sem índice = nada anexado: null', () => {
    const documents = [doc('d1', 'invoice', 'invoice', at(2026, 11, 10)), doc('d2', 'packingList', 'packingList', at(2026, 11, 12))]
    expect(readAutoEvents({ control: control(), process: { ...fclProcess(slots), documentIndex: {} }, documents }).invPck).toBeNull()
    expect(readAutoEvents({ control: control(), process: { ...fclProcess(slots), documentIndex: undefined }, documents }).invPck).toBeNull()
  })

  it('evento sem dado: o índice diz que está tudo, mas os documentos não vieram = null', () => {
    expect(readAutoEvents({ control: control(), process: fclProcess(slots), documents: [] }).invPck).toBeNull()
  })

  it('sem processo = null; Consolidado sem PO cadastrada = null', () => {
    const documents = [doc('d1', 'invoice', 'invoice', at(2026, 11, 10)), doc('d2', 'packingList', 'packingList', at(2026, 11, 12))]
    expect(readAutoEvents({ control: control(), process: null, documents }).invPck).toBeNull()
    expect(readAutoEvents({ control: control(), process: { ...consolidated([]), purchaseOrders: [] }, documents }).invPck).toBeNull()
  })
})

describe('Relatório de Carga enviado', () => {
  it('documento cargoReport mais antigo ainda presente', () => {
    const documents = [doc('r2', 'cargoReport', 'cargoReport', at(2026, 11, 25)), doc('r1', 'cargoReport', 'cargoReport', at(2026, 11, 22)), doc('x', 'bl', 'bl', at(2026, 11, 1))]
    expect(readAutoEvents({ control: control(), process: fclProcess(['cargoReport']), documents }).cargoReport).toBe('2026-11-22')
  })

  it('a data é a LOCAL (23:30 não vira o dia seguinte; 00:30 não vira o dia anterior)', () => {
    expect(readAutoEvents({ control: control(), documents: [doc('r', 'cargoReport', 'cargoReport', at(2026, 11, 28, 23, 30))] }).cargoReport).toBe('2026-11-28')
    expect(readAutoEvents({ control: control(), documents: [doc('r', 'cargoReport', 'cargoReport', at(2026, 11, 29, 0, 30))] }).cargoReport).toBe('2026-11-29')
  })

  // Independe do fuso da máquina (o CI roda em UTC): o instante é um objeto que diz 27/11 nos getters LOCAIS e 28/11 em tudo que é UTC.
  it('data LOCAL em qualquer fuso: toDate() com getters locais 27/11 e UTC 28/11 -> 2026-11-27', () => {
    const utcDay = '2026-11-28T02:30:00.000Z'
    const split = {
      getTime: () => 1,
      getFullYear: () => 2026,
      getMonth: () => 10,
      getDate: () => 27,
      getUTCFullYear: () => 2026,
      getUTCMonth: () => 10,
      getUTCDate: () => 28,
      toISOString: () => utcDay,
      toJSON: () => utcDay,
      toString: () => utcDay,
    }
    const documents = [{ id: 'r', type: 'cargoReport', slotKey: 'cargoReport', uploadedAt: { toDate: () => split } }]
    expect(readAutoEvents({ control: control(), documents }).cargoReport).toBe('2026-11-27')
    // E o inverso (getters locais já no dia seguinte do UTC): fuso à frente de UTC.
    const ahead = { ...split, getDate: () => 29, getUTCDate: () => 28 }
    expect(readAutoEvents({ control: control(), documents: [{ ...documents[0], uploadedAt: { toDate: () => ahead } }] }).cargoReport).toBe('2026-11-29')
  })

  it('sem relatório ou data ilegível = null', () => {
    expect(readAutoEvents({ control: control(), documents: [doc('x', 'bl', 'bl', at(2026, 11, 1))] }).cargoReport).toBeNull()
    expect(readAutoEvents({ control: control(), documents: [doc('r', 'cargoReport', 'cargoReport', 'lixo')] }).cargoReport).toBeNull()
  })
})

describe('needsDocuments (não ler documentos à toa)', () => {
  it('precisa só quando o índice diz que o evento já pode ter acontecido e o prazo está aberto', () => {
    expect(needsDocuments(control(), fclProcess(['invoice', 'packingList']))).toBe(true)
    expect(needsDocuments(control(), fclProcess(['cargoReport']))).toBe(true)
    expect(needsDocuments(control(), fclProcess(['invoice']))).toBe(false) // falta o Packing List
    expect(needsDocuments(control(), fclProcess([]))).toBe(false)
    expect(needsDocuments(control(), { ...fclProcess([]), documentIndex: {} })).toBe(false) // legado
  })

  it('não precisa se os prazos já têm registro, "não se aplica" ou "desfeito"', () => {
    const process = fclProcess(['invoice', 'packingList', 'cargoReport'])
    const settled = control({ deadlines: { invPck: { doneAt: '2026-11-10' }, cargoReport: { notApplicable: true } } })
    expect(needsDocuments(settled, process)).toBe(false)
    const dismissed = control({ deadlines: { invPck: { autoDismissed: true }, cargoReport: { autoDismissed: true } } })
    expect(needsDocuments(dismissed, process)).toBe(false)
  })

  it('sem processo ou controle histórico: não lê', () => {
    expect(needsDocuments(control(), null)).toBe(false)
    expect(needsDocuments(control({ status: 'historico', processId: null }), fclProcess(['cargoReport']))).toBe(false)
  })

  it('hasOpenAutoDeadline: algum dos 3 prazos automáticos aberto', () => {
    expect(hasOpenAutoDeadline(control())).toBe(true)
    const all = { blApproval: { doneAt: '2026-11-01' }, invPck: { notApplicable: true }, cargoReport: { autoDismissed: true } }
    expect(hasOpenAutoDeadline(control({ deadlines: all }))).toBe(false)
  })
})

describe('planAutoDeadlines', () => {
  const events = { blApproval: '2026-11-20', invPck: '2026-11-12', cargoReport: '2026-11-25', insuranceDocs: '2026-11-10' }

  it('preenche doneAt + auto só nos 3 prazos com evento; o seguro nunca', () => {
    const { deadlines, changed } = planAutoDeadlines(control(), events, TODAY)
    expect(changed).toEqual(['blApproval', 'invPck', 'cargoReport'])
    expect(deadlines).toEqual({
      blApproval: { doneAt: '2026-11-20', auto: { event: 'draftConfirmed', eventDate: '2026-11-20' } },
      invPck: { doneAt: '2026-11-12', auto: { event: 'invPckAttached', eventDate: '2026-11-12' } },
      cargoReport: { doneAt: '2026-11-25', auto: { event: 'cargoReportSent', eventDate: '2026-11-25' } },
    })
    expect(deadlines.insuranceDocs).toBeUndefined()
  })

  it('prazo com doneAt (manual) fica intocado, com a data dele', () => {
    const own = control({ deadlines: { invPck: { doneAt: '2026-11-18' } } })
    const { deadlines, changed } = planAutoDeadlines(own, { invPck: '2026-11-12' }, TODAY)
    expect(changed).toEqual([])
    expect(deadlines).toBe(own.deadlines)
    expect(deadlines.invPck).toEqual({ doneAt: '2026-11-18' })
  })

  it('"não se aplica" fica intocado', () => {
    const own = control({ deadlines: { cargoReport: { notApplicable: true } } })
    expect(planAutoDeadlines(own, { cargoReport: '2026-11-25' }, TODAY).changed).toEqual([])
  })

  it('"desfeito" não volta', () => {
    const own = control({ deadlines: { blApproval: { autoDismissed: true } } })
    const plan = planAutoDeadlines(own, { blApproval: '2026-11-20' }, TODAY)
    expect(plan.changed).toEqual([])
    expect(plan.deadlines.blApproval).toEqual({ autoDismissed: true })
  })

  it('evento no futuro não grava; hoje grava', () => {
    expect(planAutoDeadlines(control(), { blApproval: '2026-11-30' }, TODAY).changed).toEqual([])
    expect(planAutoDeadlines(control(), { blApproval: TODAY }, TODAY).changed).toEqual(['blApproval'])
  })

  it('evento sem dado (null) não gera registro', () => {
    expect(planAutoDeadlines(control(), { blApproval: null, invPck: null, cargoReport: null }, TODAY).changed).toEqual([])
    expect(planAutoDeadlines(control(), {}, TODAY).changed).toEqual([])
  })

  it('preserva a observação e os outros prazos; idempotente (2ª rodada não muda)', () => {
    const own = control({ deadlines: { notes: 'obs', insuranceDocs: { doneAt: '2026-11-02' } } })
    const first = planAutoDeadlines(own, events, TODAY)
    expect(first.deadlines.notes).toBe('obs')
    expect(first.deadlines.insuranceDocs).toEqual({ doneAt: '2026-11-02' })
    const second = planAutoDeadlines({ ...own, deadlines: first.deadlines }, events, TODAY)
    expect(second.changed).toEqual([])
    expect(second.deadlines).toBe(first.deadlines)
  })

  it('hoje inválido não grava nada', () => {
    expect(planAutoDeadlines(control(), events, '').changed).toEqual([])
  })
})

describe('constantes e selo fora da planilha', () => {
  it('cada prazo com evento tem o seu; seguro não tem; rótulos dos 3 eventos', () => {
    expect(AUTO_DEADLINE_EVENTS).toEqual({ blApproval: 'draftConfirmed', invPck: 'invPckAttached', cargoReport: 'cargoReportSent' })
    expect(AUTO_EVENT_LABELS).toEqual({
      draftConfirmed: 'Draft do BL conferido',
      invPckAttached: 'Invoice e Packing List anexados',
      cargoReportSent: 'Relatório de Carga enviado',
    })
  })

  it('a planilha de PRAZOS tem a data normalmente e nada do selo (igual a um registro manual)', () => {
    const base = { draft: { containers: 1, etd: '2026-12-10', eta: '2027-01-20' } }
    const auto = control({ ...base, deadlines: { blApproval: { doneAt: '2026-11-20', auto: { event: 'draftConfirmed', eventDate: '2026-11-20' }, dateFixed: false } } })
    const manual = control({ ...base, deadlines: { blApproval: { doneAt: '2026-11-20' } } })
    const rowsOf = (item) => buildPrazosSheetRows([item], { processesById: new Map(), todayKey: TODAY, scope: 'todos' })
    expect(JSON.stringify(rowsOf(auto))).toBe(JSON.stringify(rowsOf(manual)))
    expect(JSON.stringify(rowsOf(auto))).not.toMatch(/Autom|draftConfirmed/)
  })
})

describe('pureza do módulo', () => {
  const source = readFileSync(join(here, '../../src/features/controle/prazosAutoEvents.js'), 'utf8')

  it('sem React, Firestore, serviços, relógio nem UTC', () => {
    expect(source).not.toMatch(/from 'react|firebase|\/services\//)
    expect(source).not.toMatch(/new Date\(\)|Date\.now|toISOString|Math\.random/)
  })

  it('não muta o controle nem os documentos', () => {
    const own = control({ deadlines: { notes: 'x' } })
    const documents = [doc('r', 'cargoReport', 'cargoReport', at(2026, 11, 25))]
    const copyControl = structuredClone(own)
    const copyDocs = structuredClone(documents)
    planAutoDeadlines(own, readAutoEvents({ control: own, documents }), TODAY)
    expect(own).toEqual(copyControl)
    expect(documents).toEqual(copyDocs)
  })
})
