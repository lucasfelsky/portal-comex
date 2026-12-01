// Vincular controle histórico a um processo de Chegadas (puro). 100% sintético.
import { describe, expect, it } from 'vitest'
import {
  buildLinkedFromHistoric,
  buildLinkedFromPrevision,
  findLinkedFor,
  hideSupersededHistoric,
  isHistoricControl,
  sameFamily,
  supersededHistoricIds,
  supersededPrevisionIds,
} from '../../src/features/controle/controlLink.js'
import { validateControlDraft } from '../../src/features/controle/controlModel.js'
import { diffControlWithProcess, processToControl } from '../../src/features/controle/processToControl.js'
import { makeProcess } from './controlImportSynthetic.js'
import { makeControl } from './controlSynthetic.js'
import { PREVISION_TARIFF_DOCS } from './previsionSynthetic.js'

const historic = (overrides = {}) =>
  makeControl('hist-alfa-sea-901-26', {
    processId: null,
    status: 'historico',
    source: 'planilha',
    sheetName: 'ALFA SEA 901-26',
    processRef: 'ALFA SEA 901-26',
    revision: 1,
    createdAt: 'x',
    createdById: 'u1',
    updatedAt: 'x',
    updatedById: 'u1',
    updatedByName: 'Fulano',
    deadlines: { blApproval: { doneAt: '2026-11-01' } },
    items: [
      { id: 'r2', order: 0, po: 'ALFA SEA 901-26', description: 'RESINA OMEGA', qtyKg: 1000, priceUsd: 2, ncm: '29000000', iiPct: 10, ipiPct: 5, source: 'planilha' },
      { id: 'r3', order: 1, po: 'ALFA SEA 901-26', description: 'SEM PAR', qtyKg: 500, priceUsd: 3, source: 'planilha' },
    ],
    ...overrides,
  })

describe('isHistoricControl / sameFamily', () => {
  it('histórico = sem processo; vinculado não', () => {
    expect(isHistoricControl(historic())).toBe(true)
    expect(isHistoricControl(makeControl('proc-1'))).toBe(false)
  })

  it('família: FCL e Consolidado juntos, LCL e Aéreo juntos, e nunca misturados', () => {
    expect(sameFamily('CONSOLIDADO', 'FCL')).toBe(true)
    expect(sameFamily('FCL', 'CONSOLIDADO')).toBe(true)
    expect(sameFamily('LCL', 'AEREO')).toBe(true)
    expect(sameFamily('FCL', 'LCL')).toBe(false)
    expect(sameFamily('XXX', 'FCL')).toBe(false)
  })
})

describe('buildLinkedFromHistoric', () => {
  const process = makeProcess()

  it('cria o controle do processo: id do processo, andamento, itens casados e valores da aba mantidos', () => {
    const result = buildLinkedFromHistoric(historic(), process)
    expect(result.ok).toBe(true)
    const { control, stats } = result
    expect(control).toMatchObject({ processId: 'proc-1', processRef: 'ALFA SEA 901-26', status: 'andamento', kind: 'FCL', source: 'planilha', sheetName: 'ALFA SEA 901-26' })
    expect(control.items[0]).toMatchObject({ source: 'chegadas', processItemId: 'pi-1', priceUsd: 2, ncm: '29000000', iiPct: 10, ipiPct: 5, qtyKg: 1000, order: 0 })
    expect(control.items[1]).toMatchObject({ source: 'planilha', order: 1, priceUsd: 3 })
    expect(stats).toEqual({ paired: 1, unpaired: 1, processWithoutPair: 0, total: 2 })
    expect(validateControlDraft(control).valid).toBe(true)
  })

  it('não leva campos de banco nem os prazos do histórico; mantém PTAX, tarifas, custos e packing', () => {
    const { control } = buildLinkedFromHistoric(historic(), process)
    for (const key of ['id', 'revision', 'createdAt', 'createdById', 'updatedAt', 'updatedById', 'updatedByName', 'deadlines']) expect(control).not.toHaveProperty(key)
    expect(control.ptax).toEqual(historic().ptax)
    expect(control.tariffs).toEqual(historic().tariffs)
    expect(control.operationalCosts).toEqual(historic().operationalCosts)
    expect(control.packingList).toEqual(historic().packingList)
  })

  it('recusa: não-histórico, sem processo, tipo diferente e referência longa', () => {
    expect(buildLinkedFromHistoric(makeControl('proc-1'), process)).toMatchObject({ ok: false, reason: 'nao-historico' })
    expect(buildLinkedFromHistoric(historic(), null)).toMatchObject({ ok: false, reason: 'sem-processo' })
    expect(buildLinkedFromHistoric(historic(), makeProcess({ category: 'LCL' }))).toMatchObject({ ok: false, reason: 'tipo-diferente' })
    expect(buildLinkedFromHistoric(historic(), makeProcess({ name: 'X'.repeat(121), processNumber: 'X'.repeat(121) }))).toMatchObject({ ok: false, reason: 'referencia-longa' })
  })

  it('consolidado histórico vincula a processo Consolidado e fica CONSOLIDADO', () => {
    const consolidated = historic({ kind: 'CONSOLIDADO' })
    const result = buildLinkedFromHistoric(consolidated, makeProcess({ category: 'CONSOLIDADO' }))
    expect(result.ok).toBe(true)
    expect(result.control.kind).toBe('CONSOLIDADO')
  })
})

describe('histórico substituído some da lista', () => {
  const linked = makeControl('proc-1', { sheetName: 'ALFA SEA 901-26' })

  it('esconde o hist-* quando há vinculado com a mesma aba e mantém os demais', () => {
    const other = historic({ id: 'hist-beta-sea-902-26', sheetName: 'BETA SEA 902-26' })
    const list = [historic(), other, linked, makeControl('proc-2')]
    expect([...supersededHistoricIds(list)]).toEqual(['hist-alfa-sea-901-26'])
    expect(hideSupersededHistoric(list).map((control) => control.id)).toEqual(['hist-beta-sea-902-26', 'proc-1', 'proc-2'])
  })

  it('findLinkedFor acha o vinculado da aba e devolve null sem par', () => {
    expect(findLinkedFor(historic(), [historic(), linked])?.id).toBe('proc-1')
    expect(findLinkedFor(historic(), [historic()])).toBeNull()
    expect(findLinkedFor(historic({ sheetName: null }), [linked])).toBeNull()
  })
})

describe('Previsão substituída some da lista e é achada pelo vinculado', () => {
  const prevision = (overrides = {}) =>
    makeControl('prev-con-cn-901-26', { processId: null, status: 'previsao', kind: 'CONSOLIDADO', sheetName: 'CON CN 901-26', processRef: 'CON CN 901-26', ...overrides })
  const linked = makeControl('proc-9', { sheetName: 'CON CN 901-26', processRef: 'CON CN 901-26', kind: 'CONSOLIDADO' })

  it('supersededPrevisionIds lista o prev-<slug> de cada controle vinculado com nome', () => {
    expect([...supersededPrevisionIds([prevision(), linked, makeControl('proc-2')])]).toEqual(['prev-con-cn-901-26'])
    expect(supersededPrevisionIds(undefined).size).toBe(0)
  })

  it('esconde só a Previsão com vinculado de mesmo nome; as outras e os históricos seguem', () => {
    const other = prevision({ id: 'prev-con-cn-902-26', sheetName: 'CON CN 902-26', processRef: 'CON CN 902-26' })
    const list = [prevision(), other, linked, historic(), makeControl('proc-2')]
    expect(hideSupersededHistoric(list).map((control) => control.id)).toEqual(['prev-con-cn-902-26', 'proc-9', 'hist-alfa-sea-901-26', 'proc-2'])
  })

  it('não esconde Previsão por um controle sem processo (histórico homônimo não substitui)', () => {
    const hist = historic({ id: 'hist-con-cn-901-26', sheetName: 'CON CN 901-26' })
    expect(hideSupersededHistoric([prevision(), hist]).map((control) => control.id)).toEqual(['prev-con-cn-901-26', 'hist-con-cn-901-26'])
  })

  it('findLinkedFor acha o vinculado da Previsão pelo nome e devolve null sem par', () => {
    expect(findLinkedFor(prevision(), [prevision(), linked])?.id).toBe('proc-9')
    expect(findLinkedFor(prevision(), [prevision()])).toBeNull()
    expect(findLinkedFor(prevision({ sheetName: null }), [linked])).toBeNull()
    expect(findLinkedFor(prevision({ id: 'prev-con-cn-902-26', sheetName: 'CON CN 902-26' }), [linked])).toBeNull()
  })
})

describe('buildLinkedFromPrevision', () => {
  const NAME = 'CON CN 901-26'
  const prevision = (overrides = {}) =>
    makeControl('prev-con-cn-901-26', {
      processId: null,
      status: 'previsao',
      kind: 'CONSOLIDADO',
      source: 'portal',
      sheetName: NAME,
      processRef: NAME,
      incoterm: 'FOB',
      revision: 2,
      createdAt: 'x',
      createdById: 'u1',
      updatedAt: 'x',
      updatedById: 'u1',
      updatedByName: 'Fulano',
      notes: 'frete combinado por e-mail',
      draft: { etd: '2026-11-30', eta: '2026-12-30', ddl: '2026-11-20', pod: 'NAVEGANTES', oceanFreightPerCntrUsd: 1000, containers: 1 },
      items: [
        { id: 'd-1', order: 0, po: 'ALFA SEA 901-26', orderNumber: '9101', sqCode: 'SQ-0001', description: 'RESINA OMEGA', qtyKg: 1000, priceUsd: 2.5, ncm: '29000000', source: 'dbcorp', supplier: 'ALFA CHEM' },
        { id: 'd-2', order: 1, po: 'ALFA SEA 901-26', orderNumber: '9101', description: 'SOLVENTE PI', qtyKg: 500.5, source: 'dbcorp', supplier: 'ALFA CHEM' },
        { id: 'd-3', order: 2, po: 'BETA SEA 902-26', orderNumber: '9102', description: 'ACIDO PSI', qtyKg: 2000, source: 'dbcorp', supplier: 'BETA TRADING' },
        { id: 'd-4', order: 3, po: 'TETA SEA 908-26', orderNumber: '9108', description: 'GLICOL UPSILON', qtyKg: 800, source: 'dbcorp', supplier: 'TETA TRADING' },
      ],
      ...overrides,
    })
  const conProcess = (overrides = {}) =>
    makeProcess({
      id: 'proc-con',
      name: NAME,
      processNumber: NAME,
      category: 'CONSOLIDADO',
      etd: '2026-12-20',
      eta: '2027-01-30',
      items: [
        { id: 'pi-1', commercialName: 'RESINA OMEGA', quantity: 1000, poNumber: 'ALFA SEA 901-26' },
        { id: 'pi-2', commercialName: 'ACIDO PSI GRADE B', quantity: 1900, poNumber: 'BETA SEA 902-26' },
        { id: 'pi-3', commercialName: 'SOLVENTE OUTRO NOME', quantity: 500, poNumber: 'ALFA SEA 901-26' },
        { id: 'pi-4', commercialName: 'GLICOL A', quantity: 400, poNumber: 'TETA SEA 908-26' },
        { id: 'pi-5', commercialName: 'GLICOL B', quantity: 400, poNumber: 'TETA SEA 908-26' },
      ],
      ...overrides,
    })
  const link = (previsao = prevision(), process = conProcess(), options = { tariffDocs: PREVISION_TARIFF_DOCS, todayKey: '2026-11-25' }) =>
    buildLinkedFromPrevision(previsao, process, options)

  it('cria o controle do processo: id e nome do processo, andamento, CONSOLIDADO, origem portal, nome da Previsão mantido em sheetName', () => {
    const result = link()
    expect(result.ok).toBe(true)
    expect(result.control).toMatchObject({ processId: 'proc-con', processRef: NAME, status: 'andamento', kind: 'CONSOLIDADO', source: 'portal', sheetName: NAME, incoterm: 'FOB' })
    expect(validateControlDraft(result.control).valid).toBe(true)
  })

  it('o ETD e o ETA do processo substituem os previstos; o DDL previsto sai; frete, contêineres e pod digitados ficam', () => {
    const { control } = link()
    expect(control.draft).toEqual({ etd: '2026-12-20', eta: '2027-01-30', pod: 'NAVEGANTES', oceanFreightPerCntrUsd: 1000, containers: 1 })
    expect(control.draft).not.toHaveProperty('ddl')
  })

  it('processo sem datas válidas: nenhuma data prevista sobra (nem ETD, nem ETA, nem DDL)', () => {
    const { control } = link(prevision(), conProcess({ etd: '', eta: null }))
    expect(control.draft).toEqual({ pod: 'NAVEGANTES', oceanFreightPerCntrUsd: 1000, containers: 1 })
  })

  it('os valores digitados ficam; os campos de banco, o status e os prazos não vão', () => {
    const source = prevision({ deadlines: { blApproval: { doneAt: '2026-11-01' } } })
    const { control } = link(source)
    expect(control.ptax).toEqual(source.ptax)
    expect(control.operationalCosts).toEqual(source.operationalCosts)
    expect(control.insurance).toEqual(source.insurance)
    expect(control.packingList).toEqual(source.packingList)
    expect(control.notes).toBe('frete combinado por e-mail')
    for (const key of ['id', 'revision', 'createdAt', 'createdById', 'updatedAt', 'updatedById', 'updatedByName', 'deadlines']) expect(control).not.toHaveProperty(key)
  })

  it('tarifas: a não fixada troca pela vigência da data do processo (ETA 30/01/2027 → 01/12/2026); a fixada (pinned) fica', () => {
    const free = link().control
    expect(free.tariffs.itapoa).toMatchObject({ tariffId: 'itapoa_2026-12-01' })
    expect(free.tariffs.itapoa.values.minimumBrl).toBe(600)

    const pinnedTariffs = { ...prevision().tariffs, itapoa: { ...prevision().tariffs.itapoa, pinned: true } }
    const pinned = link(prevision({ tariffs: pinnedTariffs })).control
    expect(pinned.tariffs.itapoa).toEqual(pinnedTariffs.itapoa)
    expect(pinned.tariffs.itapoa.values.minimumBrl).toBe(500)
  })

  it('a vigência vem da data do processo, não da prevista; sem data no processo vale a data de hoje', () => {
    const { control } = link(prevision({ draft: { etd: '2026-11-30', pod: 'NAVEGANTES' } }), conProcess({ eta: '', etd: '2026-12-20' }))
    expect(control.tariffs.itapoa.values.minimumBrl).toBe(600)
    // ETD previsto em dezembro, mas o processo sem datas: vale hoje (25/11) e a vigência de 01/12 não entra
    const noDates = link(prevision({ draft: { etd: '2026-12-10' } }), conProcess({ eta: '', etd: '' })).control
    expect(noDates.tariffs.itapoa.values.minimumBrl).toBe(500)
  })

  it('sem vigências carregadas, as tarifas da Previsão ficam como estão', () => {
    const source = prevision()
    expect(link(source, conProcess(), { tariffDocs: [], todayKey: '2026-11-25' }).control.tariffs).toEqual(source.tariffs)
    expect(link(source, conProcess(), {}).control.tariffs).toEqual(source.tariffs)
  })

  it('só troca tabelas que a Previsão já tem (não acrescenta nenhuma)', () => {
    const { control } = link(prevision({ tariffs: { itapoa: prevision().tariffs.itapoa } }))
    expect(Object.keys(control.tariffs)).toEqual(['itapoa'])
  })

  it('itens: 1ª passada por (PO, descrição), 2ª por PO com 1 de cada lado; sem par continua DBCorp; valores e kg mantidos', () => {
    const { control, stats } = link()
    const byId = Object.fromEntries(control.items.map((item) => [item.id, item]))
    // (PO, descrição) iguais
    expect(byId['d-1']).toMatchObject({ source: 'chegadas', processItemId: 'pi-1', priceUsd: 2.5, ncm: '29000000', qtyKg: 1000, supplier: 'ALFA CHEM' })
    // 2ª passada: BETA 902 tem 1 item da Previsão e 1 do processo (a descrição difere)
    expect(byId['d-3']).toMatchObject({ source: 'chegadas', processItemId: 'pi-2', qtyKg: 2000, description: 'ACIDO PSI' })
    // 2ª passada: ALFA 901 sobrou 1 de cada lado depois da 1ª
    expect(byId['d-2']).toMatchObject({ source: 'chegadas', processItemId: 'pi-3', qtyKg: 500.5 })
    // TETA 908: 1 da Previsão e 2 do processo → ambíguo, sem par, continua DBCorp
    expect(byId['d-4']).toMatchObject({ source: 'dbcorp', qtyKg: 800 })
    expect(byId['d-4']).not.toHaveProperty('processItemId')
    expect(stats).toEqual({ paired: 3, unpaired: 1, processWithoutPair: 2, total: 4 })
    // nenhum item do processo é acrescentado: o kg não dobra
    expect(control.items).toHaveLength(4)
    expect(control.items.reduce((sum, item) => sum + item.qtyKg, 0)).toBe(4300.5)
    expect(control.items.map((item) => item.order)).toEqual([0, 1, 2, 3])
  })

  it('valor digitado na Previsão (manualFields) passa para o controle do processo: marca e valores preservados, kg não dobra', () => {
    const source = prevision({
      items: [
        { id: 'd-1', order: 0, po: 'ALFA SEA 901-26', description: 'RESINA OMEGA', qtyKg: 1200, source: 'dbcorp', manualFields: ['qtyKg'] },
        { id: 'd-3', order: 1, po: 'BETA SEA 902-26', description: 'Nome digitado', qtyKg: 1800, source: 'dbcorp', manualFields: ['description', 'qtyKg'] },
        { id: 'd-4', order: 2, po: 'ALFA SEA 901-26', description: 'SEM MARCA', qtyKg: 300, source: 'dbcorp' },
      ],
    })
    const process = conProcess({ items: conProcess().items.slice(0, 3) })
    const { control } = link(source, process)
    const byId = Object.fromEntries(control.items.map((item) => [item.id, item]))
    // 1ª passada (PO + descrição): vira chegadas, mantém o kg digitado e a marca
    expect(byId['d-1']).toMatchObject({ source: 'chegadas', processItemId: 'pi-1', qtyKg: 1200, manualFields: ['qtyKg'] })
    // 2ª passada (só a PO): descrição e kg digitados ficam com a marca
    expect(byId['d-3']).toMatchObject({ source: 'chegadas', processItemId: 'pi-2', description: 'Nome digitado', qtyKg: 1800, manualFields: ['description', 'qtyKg'] })
    // sem marca continua sem a chave
    expect(byId['d-4']).not.toHaveProperty('manualFields')
    expect(control.items).toHaveLength(3)
    expect(control.items.reduce((sum, item) => sum + item.qtyKg, 0)).toBe(3300)
    expect(validateControlDraft(control).valid).toBe(true)

    // e o "Atualizar" do controle do processo respeita a marca: divergência digitada, nenhum item novo, sincronizado
    const diff = diffControlWithProcess(control, processToControl(process), { todayKey: '2026-11-25' })
    expect(diff.changes.filter((change) => change.type === 'item-manual').map((change) => change.key)).toEqual(['item-manual:d-1', 'item-manual:d-3'])
    expect(diff.changes.filter((change) => change.type === 'item-manual').every((change) => change.defaultSelected === false)).toBe(true)
    expect(diff.changes.some((change) => change.type === 'item-added')).toBe(false)
  })

  it('PO digitada em item DBCorp que deixa de casar: o item segue DBCorp com a marca e o kg digitado (risco conhecido, nada some)', () => {
    const source = prevision({
      items: [{ id: 'd-1', order: 0, po: 'PO DIGITADA', description: 'RESINA OMEGA', qtyKg: 1000, source: 'dbcorp', manualFields: ['po'] }],
    })
    const { control, stats } = link(source)
    expect(control.items).toHaveLength(1)
    expect(control.items[0]).toMatchObject({ source: 'dbcorp', po: 'PO DIGITADA', manualFields: ['po'] })
    expect(control.items[0]).not.toHaveProperty('processItemId')
    expect(stats).toMatchObject({ paired: 0, unpaired: 1 })
  })

  it('a 2ª passada não casa PO com 2 itens da Previsão sem par, nem item sem PO', () => {
    const source = prevision({
      items: [
        { id: 'x-1', order: 0, po: 'BETA SEA 902-26', description: 'ACIDO PSI', qtyKg: 1000, source: 'dbcorp' },
        { id: 'x-2', order: 1, po: 'BETA SEA 902-26', description: 'ACIDO RHO', qtyKg: 1000, source: 'dbcorp' },
        { id: 'x-3', order: 2, po: '', description: 'ITEM SEM PO', qtyKg: 5, source: 'manual' },
      ],
    })
    const { control, stats } = link(source)
    expect(control.items.map((item) => item.source)).toEqual(['dbcorp', 'dbcorp', 'manual'])
    expect(stats).toMatchObject({ paired: 0, unpaired: 3 })
  })

  it('a 2ª passada não reaproveita item do processo já usado pela 1ª', () => {
    const source = prevision({
      items: [
        { id: 'y-1', order: 0, po: 'ALFA SEA 901-26', description: 'RESINA OMEGA', qtyKg: 1000, source: 'dbcorp' },
        { id: 'y-2', order: 1, po: 'ALFA SEA 901-26', description: 'OUTRA COISA', qtyKg: 10, source: 'dbcorp' },
      ],
    })
    // o processo tem só pi-1 (RESINA OMEGA) na PO: y-1 casa na 1ª; y-2 fica sem par (não há item livre)
    const { control } = link(source, conProcess({ items: [{ id: 'pi-1', commercialName: 'RESINA OMEGA', quantity: 1000, poNumber: 'ALFA SEA 901-26' }] }))
    expect(control.items.map((item) => [item.id, item.source, item.processItemId ?? null])).toEqual([['y-1', 'chegadas', 'pi-1'], ['y-2', 'dbcorp', null]])
  })

  it('recusa: não-previsão (histórico e vinculado), sem processo, tipo diferente e referência longa', () => {
    expect(link(historic())).toMatchObject({ ok: false, reason: 'nao-previsao' })
    expect(link(makeControl('proc-1'))).toMatchObject({ ok: false, reason: 'nao-previsao' })
    expect(link(null)).toMatchObject({ ok: false, reason: 'nao-previsao' })
    expect(link(prevision(), null)).toMatchObject({ ok: false, reason: 'sem-processo' })
    expect(link(prevision(), conProcess({ id: '' }))).toMatchObject({ ok: false, reason: 'sem-processo' })
    for (const category of ['FCL', 'LCL', 'AEREO']) expect(link(prevision(), conProcess({ category }))).toMatchObject({ ok: false, reason: 'tipo-diferente' })
    expect(link(prevision(), conProcess({ name: 'X'.repeat(121), processNumber: 'X'.repeat(121) }))).toMatchObject({ ok: false, reason: 'referencia-longa' })
  })

  it('previsão que deixaria o controle inválido devolve "invalido" com os erros (sem lançar)', () => {
    const result = link(prevision({ items: [{ id: 'z', order: 0, po: 'ALFA SEA 901-26', description: 'X', qtyKg: -1, source: 'dbcorp' }] }))
    expect(result).toMatchObject({ ok: false, reason: 'invalido' })
    expect(result.errors.length).toBeGreaterThan(0)
  })

  it('não muta a Previsão de entrada', () => {
    const source = prevision()
    const snapshot = JSON.stringify(source)
    link(source)
    expect(JSON.stringify(source)).toBe(snapshot)
  })

  it('o controle vinculado esconde a Previsão da lista (mesmo nome) e findLinkedFor o acha', () => {
    const { control } = link()
    const list = [prevision(), { ...control, id: control.processId }]
    expect(hideSupersededHistoric(list).map((item) => item.id)).toEqual(['proc-con'])
    expect(findLinkedFor(prevision(), list)?.id).toBe('proc-con')
  })
})
