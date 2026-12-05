// Vinculo processo de Chegadas -> controle (C3): leitura, criacao, diff e mescla do "Atualizar".
// 100% sintetico: "TESTE FCL 001-26", "PROD A", "SQ-0001", kg redondos.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { validateControlDraft } from '../../src/features/controle/controlModel.js'
import {
  applyProcessChanges,
  buildControlFromProcess,
  describeChanges,
  describeSync,
  diffControlWithProcess,
  matchErpItem,
  processToControl,
} from '../../src/features/controle/processToControl.js'

let counter = 0
const createId = () => `id-${(counter += 1)}`
const TODAY = '2026-11-25'

const TARIFF_DOCS = [
  { table: 'cambio', validFrom: '2020-01-01', values: { ptaxMarginPct: 10 } },
  { table: 'tributos', validFrom: '2020-01-01', values: { pisPct: 2, cofinsPct: 10, afrmmPct: 10, ceFeeBrl: 20, insurancePct: 0.1, iofPct: 2 } },
  { table: 'despachante', validFrom: '2020-01-01', values: { brokerFeeBrl: 1000, siscomexMinBrl: 100 } },
  { table: 'itapoa', validFrom: '2020-01-01', values: { storagePctCif: 1, minimumBrl: 500, containerPickupBrl: 100, weighingBrl: 50 } },
  { table: 'itapoa', validFrom: '2026-07-01', values: { storagePctCif: 2, minimumBrl: 600, containerPickupBrl: 110, weighingBrl: 60 } },
  { table: 'itapoaDg', validFrom: '2020-01-01', values: { storagePctCif: 2, minimumBrl: 900, containerPickupBrl: 200, weighingBrl: 80 } },
  { table: 'nvtBarraDoRio', validFrom: '2020-01-01', values: { storagePctCif: 1, minimumBrl: 800, storageInsurancePctCif: 0.5, storageInsuranceMinBrl: 200, primaryZoneBrl: 1000, adminFeePerHblBrl: 100, weighingInOutPerHblBrl: 10, lclLoadingPerHblBrl: 20, emptyReturnWashPerHblBrl: 30, pickingPerPalletBrl: 5, washingPerHblBrl: 40, imoFactor: 2.5 } },
]

const fclProcess = (overrides = {}) => ({
  id: 'p-fcl',
  name: 'TESTE FCL 001-26',
  category: 'FCL',
  processNumber: '1001',
  incoterm: 'FOB',
  destination: 'ITAPOA',
  etd: '2030-03-11',
  eta: '2030-04-20',
  containers: [{ id: 'c1' }, { id: 'c2' }],
  items: [
    { id: 'i1', commercialName: 'PROD A', quantity: 1000 },
    { id: 'i2', commercialName: 'PROD B', quantity: 2000 },
  ],
  ...overrides,
})

const conProcess = (overrides = {}) => ({
  id: 'p-con',
  name: 'TESTE CON 001-26',
  category: 'CONSOLIDADO',
  incoterm: 'FOB',
  destination: 'ITAPOA',
  etd: '2030-03-11',
  eta: '2030-04-20',
  containers: [{ id: 'c1' }, { id: 'c2' }],
  purchaseOrders: [{ po: 'PO-1' }, { po: 'PO-2' }, { po: 'PO-3', reference: 'REF 3' }],
  items: [
    { id: 'i1', commercialName: 'PROD A', quantity: 1000, poNumber: 'PO-1' },
    { id: 'i2', commercialName: 'PROD B', quantity: 500, poNumber: 'PO-1' },
    { id: 'i3', commercialName: 'PROD C', quantity: 700, poNumber: 'PO-2', dangerousGoods: true },
    { id: 'i4', commercialName: 'PROD D', quantity: 800, poNumber: 'PO-3' },
  ],
  ...overrides,
})

const ptax = { rate: 5, quotedAt: '2026-11-24', source: 'bcb' }

function build(process = fclProcess(), extra = {}) {
  return buildControlFromProcess({ process, tariffDocs: TARIFF_DOCS, ptax, todayKey: TODAY, createId, ...extra })
}

describe('processToControl', () => {
  it('FCL: referencia, tipo, incoterm, porto, datas, conteineres e itens', () => {
    const snapshot = processToControl(fclProcess())
    expect(snapshot).toMatchObject({
      processId: 'p-fcl',
      processRef: 'TESTE FCL 001-26',
      kind: 'FCL',
      dangerousGoods: false,
      incoterm: 'FOB',
      pod: 'ITAPOA',
      etd: '2030-03-11',
      eta: '2030-04-20',
      containers: 2,
      purchaseOrders: ['1001'],
      totals: { items: 2, qtyKg: 3000, purchaseOrders: 1 },
    })
    expect(snapshot.items[0]).toEqual({ processItemId: 'i1', po: '1001', description: 'PROD A', qtyKg: 1000 })
  })

  it('name vazio -> processNumber -> id; nome longo e cortado em 120', () => {
    expect(processToControl(fclProcess({ name: '' })).processRef).toBe('1001')
    expect(processToControl(fclProcess({ name: '', processNumber: '' })).processRef).toBe('p-fcl')
    expect(processToControl(fclProcess({ name: 'X'.repeat(200) })).processRef).toHaveLength(120)
  })

  it('incoterm vazio ou invalido omitido; data invalida omitida; contêineres so em FCL/CONSOLIDADO', () => {
    expect(processToControl(fclProcess({ incoterm: '' })).incoterm).toBe('')
    expect(processToControl(fclProcess({ incoterm: 'Livre' })).incoterm).toBe('')
    expect(processToControl(fclProcess({ eta: '2030-02-30', etd: 'amanha' }))).toMatchObject({ eta: '', etd: '' })
    expect(processToControl(fclProcess({ category: 'LCL' })).containers).toBeNull()
    expect(processToControl(fclProcess({ category: 'AEREO' })).containers).toBeNull()
    expect(processToControl(fclProcess({ containers: [] })).containers).toBeNull()
  })

  it('CONSOLIDADO: POs distintas, po por item e carga perigosa derivada dos itens', () => {
    const snapshot = processToControl(conProcess())
    expect(snapshot.purchaseOrders).toEqual(['PO-1', 'PO-2', 'PO-3'])
    expect(snapshot.items.map((item) => item.po)).toEqual(['PO-1', 'PO-1', 'PO-2', 'PO-3'])
    expect(snapshot.dangerousGoods).toBe(true)
    expect(snapshot.totals).toMatchObject({ items: 4, qtyKg: 3000, purchaseOrders: 3 })
  })

  it('processo sem itens nem datas nao quebra', () => {
    expect(processToControl({ id: 'x', category: 'LCL' })).toMatchObject({ items: [], etd: '', eta: '', purchaseOrders: [] })
    expect(() => processToControl(undefined)).not.toThrow()
  })
})

describe('matchErpItem (SQ e pedido so com casamento unico)', () => {
  const shipment = {
    items: [
      { commercialName: 'Prod A', pedido: '9001', sqCode: 'SQ-0001' },
      { commercialName: 'PROD B', pedido: '9001', sqCode: 'SQ-0002' },
      { commercialName: 'PROD B', pedido: '9002', sqCode: 'SQ-0003' },
    ],
    orders: [
      { pedido: '9001', poRef: 'PO-1', poBase: 'PO-1' },
      { pedido: '9002', poRef: 'PO-2', poBase: 'PO-2' },
    ],
  }

  it('casamento unico pelo nome dobrado (sem acento e caixa)', () => {
    expect(matchErpItem({ description: 'PROD A', po: '1001' }, shipment, { isConsolidated: false })).toEqual({ sqCode: 'SQ-0001', orderNumber: '9001' })
    expect(matchErpItem({ description: 'prod á', po: '1001' }, shipment, { isConsolidated: false })).toEqual({ sqCode: 'SQ-0001', orderNumber: '9001' })
  })

  it('ambiguo, ausente ou com nome diferente -> null', () => {
    expect(matchErpItem({ description: 'PROD B', po: '1001' }, shipment, { isConsolidated: false })).toBeNull()
    expect(matchErpItem({ description: 'PROD Z', po: '1001' }, shipment, { isConsolidated: false })).toBeNull()
    expect(matchErpItem({ description: 'PROD A' }, null, {})).toBeNull()
    expect(matchErpItem({ description: '' }, shipment, {})).toBeNull()
  })

  it('no CONSOLIDADO o pedido precisa casar a PO do item (desambigua)', () => {
    expect(matchErpItem({ description: 'PROD B', po: 'PO-2' }, shipment, { isConsolidated: true })).toEqual({ sqCode: 'SQ-0003', orderNumber: '9002' })
    expect(matchErpItem({ description: 'PROD B', po: 'PO-1' }, shipment, { isConsolidated: true })).toEqual({ sqCode: 'SQ-0002', orderNumber: '9001' })
    expect(matchErpItem({ description: 'PROD B', po: 'PO-9' }, shipment, { isConsolidated: true })).toBeNull()
  })

  it('o hint entra no retrato do processo', () => {
    const snapshot = processToControl(fclProcess({ items: [{ id: 'i1', commercialName: 'PROD A', quantity: 10 }] }), { erpShipment: shipment })
    expect(snapshot.items[0]).toMatchObject({ sqCode: 'SQ-0001', orderNumber: '9001' })
  })
})

describe('buildControlFromProcess', () => {
  it('controle novo valido, vinculado, com os valores iniciais do plano', () => {
    const { control, warnings, blocked } = build()
    expect(blocked).toBe(false)
    expect(warnings).toEqual([])
    expect(validateControlDraft(control)).toEqual({ valid: true, errors: [] })
    expect(control).toMatchObject({
      schemaVersion: 1,
      processId: 'p-fcl',
      processRef: 'TESTE FCL 001-26',
      status: 'andamento',
      source: 'portal',
      kind: 'FCL',
      incoterm: 'FOB',
      pod: 'ITAPOA',
      dangerousGoods: false,
      draft: { etd: '2030-03-11', eta: '2030-04-20', pod: 'ITAPOA', containers: 2 },
      insurance: { mode: 'auto' },
      operationalCosts: [{ key: 'iof', label: 'IOF (3,5%)', currency: 'USD', basis: 'shipment', value: null }],
      ptax: { rate: 5, quotedAt: '2026-11-24', source: 'bcb', marginPct: 10 },
    })
    expect(control.items[0]).toMatchObject({ id: 'c-i1', order: 0, processItemId: 'i1', po: '1001', description: 'PROD A', qtyKg: 1000, source: 'chegadas' })
    expect('priceUsd' in control.items[0]).toBe(false)
    expect('ncm' in control.items[0]).toBe(false)
  })

  it('packing: 1 linha vazia por PO distinta', () => {
    const { control } = build(conProcess())
    expect(control.packingList.map((line) => line.po)).toEqual(['PO-1', 'PO-2', 'PO-3'])
    expect(control.packingList.every((line) => line.netKg === null && line.cbm === null)).toBe(true)
    expect(new Set(control.packingList.map((line) => line.id)).size).toBe(3)
    expect(control.dangerousGoods).toBe(true)
    expect(control.tariffs.itapoaDg).toBeDefined()
  })

  it('vigencia pela ETA; sem ETA/ETD usa hoje; data antiga usa a mais antiga + aviso', () => {
    expect(build(fclProcess({ eta: '2026-07-15' })).control.tariffs.itapoa.tariffId).toBe('itapoa_2026-07-01')
    expect(build(fclProcess({ eta: '2026-06-30', etd: '' })).control.tariffs.itapoa.tariffId).toBe('itapoa_2020-01-01')
    expect(build(fclProcess({ eta: '', etd: '' })).control.tariffs.itapoa.tariffId).toBe('itapoa_2026-07-01')
    const old = build(fclProcess({ eta: '2019-01-01' }))
    expect(old.control.tariffs.itapoa.tariffId).toBe('itapoa_2020-01-01')
    expect(old.warnings).toContain('vigencia-anterior')
    expect(old.blocked).toBe(false)
  })

  it('colecao de tarifas vazia bloqueia; tabela faltando avisa sem bloquear', () => {
    const empty = build(fclProcess(), { tariffDocs: [] })
    expect(empty.blocked).toBe(true)
    expect(empty.warnings).toContain('sem-tarifas')
    const noCambio = build(fclProcess(), { tariffDocs: TARIFF_DOCS.filter((doc) => doc.table !== 'cambio') })
    expect(noCambio.blocked).toBe(false)
    expect(noCambio.warnings).toContain('sem-tarifa:cambio')
  })

  it('PTAX indisponivel: cria sem a chave ptax e avisa', () => {
    const result = build(fclProcess(), { ptax: null })
    expect(result.warnings).toContain('sem-ptax')
    expect('ptax' in result.control).toBe(false)
    expect(result.blocked).toBe(false)
    expect(validateControlDraft(result.control).valid).toBe(true)
  })

  it('501 itens, id historico e categoria invalida bloqueiam', () => {
    const many = Array.from({ length: 501 }, (_, index) => ({ id: `i${index}`, commercialName: `PROD ${index}`, quantity: 1 }))
    expect(build(fclProcess({ items: many })).warnings).toContain('itens-demais')
    expect(build(fclProcess({ items: many })).blocked).toBe(true)
    expect(build(fclProcess({ id: 'hist-x' })).warnings).toContain('id-invalido')
    expect(build(fclProcess({ id: 'hist-x' })).blocked).toBe(true)
    expect(build(fclProcess({ category: '' })).warnings).toContain('sem-categoria')
  })

  it('incoterm e porto vazios nao viram chave', () => {
    const { control } = build(fclProcess({ incoterm: '', destination: '' }))
    expect('incoterm' in control).toBe(false)
    expect('pod' in control).toBe(false)
    expect('pod' in control.draft).toBe(false)
  })
})

describe('diffControlWithProcess', () => {
  const baseControl = () => build(conProcess()).control
  const diffOf = (control, process, extra = {}) => diffControlWithProcess(control, processToControl(process), { tariffDocs: TARIFF_DOCS, todayKey: TODAY, ...extra })
  const keys = (diff) => diff.changes.map((change) => change.key)

  it('mesmo processo -> sincronizado', () => {
    const diff = diffOf(baseControl(), conProcess())
    expect(diff).toEqual({ inSync: true, changes: [] })
  })

  it('cada campo do processo vira uma linha "antes -> depois"', () => {
    const control = baseControl()
    const process = conProcess({
      name: 'TESTE CON 002-26',
      category: 'LCL',
      incoterm: 'CFR',
      destination: 'NVT',
      etd: '2030-03-12',
      eta: '2030-04-22',
      containers: [{ id: 'c1' }],
    })
    // LCL nao tem contêineres: so os campos que mudaram aparecem
    const diff = diffOf(control, process)
    expect(keys(diff)).toEqual(expect.arrayContaining(['field:processRef', 'field:kind', 'field:incoterm', 'field:pod', 'field:etd', 'field:eta']))
    expect(keys(diff)).not.toContain('field:containers')
    // NVT x NAVEGANTES é o mesmo porto: não gera aviso de mudança de porto.
    const sameNvt = diffOf({ ...control, pod: 'NVT', draft: { ...control.draft, pod: 'NVT' } }, { ...process, destination: 'NAVEGANTES' })
    expect(keys(sameNvt)).not.toContain('field:pod')
    const lowerNvt = diffOf({ ...control, pod: 'nvt', draft: { ...control.draft, pod: 'nvt' } }, { ...process, destination: 'NAVEGANTES' })
    expect(keys(lowerNvt)).not.toContain('field:pod')
    // Porto vazio no controle e preenchido no processo continua avisando.
    const emptyVsNvt = diffOf({ ...control, pod: '', draft: { ...control.draft, pod: '' } }, { ...process, destination: 'NVT' })
    expect(keys(emptyVsNvt)).toContain('field:pod')
    const kind = diff.changes.find((change) => change.key === 'field:kind')
    expect(kind).toMatchObject({ before: 'Consolidado', after: 'LCL', defaultSelected: true })
    expect(kind.note).toMatch(/tabela de armazenagem/)
    expect(diff.changes.find((change) => change.key === 'field:eta')).toMatchObject({ before: '20/04', after: '22/04' })
  })

  it('contêineres e carga perigosa', () => {
    const diff = diffOf(baseControl(), conProcess({ containers: [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }], items: conProcess().items.map((item) => ({ ...item, dangerousGoods: false })) }))
    expect(diff.changes.find((change) => change.key === 'field:containers')).toMatchObject({ before: '2', after: '3' })
    expect(diff.changes.find((change) => change.key === 'field:dangerousGoods')).toMatchObject({ before: 'Sim', after: 'Não' })
  })

  it('item alterado, novo e removido; removido com valores digitados vem desmarcado', () => {
    const control = baseControl()
    control.items[0] = { ...control.items[0], priceUsd: 2.5, ncm: '29000000' }
    const process = conProcess({
      items: [
        { id: 'i2', commercialName: 'PROD B', quantity: 450, poNumber: 'PO-1' },
        { id: 'i3', commercialName: 'PROD C', quantity: 700, poNumber: 'PO-2', dangerousGoods: true },
        { id: 'i4', commercialName: 'PROD D', quantity: 800, poNumber: 'PO-3' },
        { id: 'i5', commercialName: 'PROD E', quantity: 100, poNumber: 'PO-3' },
      ],
    })
    const diff = diffOf(control, process)
    const changed = diff.changes.find((change) => change.type === 'item-changed')
    expect(changed).toMatchObject({ key: 'item-changed:c-i2', before: 'Quantidade 500 kg', after: '450 kg', defaultSelected: true })
    expect(changed.sentence).toBe('A quantidade de PROD B passou de 500 para 450 kg')
    expect(diff.changes.find((change) => change.type === 'item-added')).toMatchObject({ key: 'item-added:i5', defaultSelected: true })
    const removed = diff.changes.find((change) => change.type === 'item-removed')
    expect(removed).toMatchObject({ key: 'item-removed:c-i1', defaultSelected: false })
    expect(removed.note).toBe('Tem valores digitados no Controle.')
  })

  it('item removido sem valores digitados vem marcado', () => {
    const diff = diffOf(baseControl(), conProcess({ items: conProcess().items.slice(1) }))
    expect(diff.changes.find((change) => change.type === 'item-removed').defaultSelected).toBe(true)
  })

  it('item sem id no processo casa por (PO, nome) mesmo com o id mudando a cada leitura', () => {
    const control = build(fclProcess({ items: [{ id: 'ITEM-antigo-1', commercialName: 'PROD A', quantity: 1000 }] })).control
    const reread = fclProcess({ items: [{ id: 'ITEM-novo-9', commercialName: 'prod á', quantity: 1000 }] })
    expect(diffOf(control, reread)).toEqual({ inSync: true, changes: [] })
  })

  it('dois candidatos pelo nome = sem par (nunca adivinha)', () => {
    const control = build(fclProcess({ items: [{ id: 'a', commercialName: 'PROD A', quantity: 1 }, { id: 'b', commercialName: 'PROD A', quantity: 2 }] })).control
    const diff = diffOf(control, fclProcess({ items: [{ id: 'x', commercialName: 'PROD A', quantity: 9 }] }))
    expect(diff.changes.map((change) => change.type).sort()).toEqual(['item-added', 'item-removed', 'item-removed'])
  })

  it('PO nova so acrescenta linha no packing list', () => {
    const control = baseControl()
    const diff = diffOf(control, conProcess({ purchaseOrders: [{ po: 'PO-1' }, { po: 'PO-2' }, { po: 'PO-3' }, { po: 'PO-4' }] }))
    expect(diff.changes.find((change) => change.type === 'packing-po')).toMatchObject({ key: 'packing-po:PO-4', after: 'PO-4' })
  })

  it('vigencia so aparece com a data mudando, e vem desmarcada', () => {
    const control = build(fclProcess({ eta: '2026-06-30' })).control
    expect(keys(diffOf(control, fclProcess({ eta: '2026-06-30' })))).not.toContain('tariffs')
    const diff = diffOf(control, fclProcess({ eta: '2026-08-01' }))
    expect(diff.changes.find((change) => change.key === 'tariffs')).toMatchObject({ defaultSelected: false })
    expect(keys(diffControlWithProcess(control, processToControl(fclProcess({ eta: '2026-08-01' })), { tariffDocs: null, todayKey: TODAY }))).not.toContain('tariffs')
  })

  it('hint ausente nunca gera divergencia e nao apaga SQ/pedido ja gravados', () => {
    const control = build(fclProcess(), { erpShipment: { items: [{ commercialName: 'PROD A', pedido: '9001', sqCode: 'SQ-0001' }], orders: [] } }).control
    expect(control.items[0]).toMatchObject({ sqCode: 'SQ-0001', orderNumber: '9001' })
    expect(diffOf(control, fclProcess())).toEqual({ inSync: true, changes: [] })
  })
})

describe('applyProcessChanges', () => {
  const diffOf = (control, snapshot) => diffControlWithProcess(control, snapshot, { tariffDocs: TARIFF_DOCS, todayKey: TODAY })

  function typedControl() {
    const control = build(conProcess()).control
    control.items[0] = { ...control.items[0], priceUsd: 2.5, ncm: '29000000', ipiPct: 5, iiPct: 10, excludedFromCost: false }
    control.packingList[0] = { ...control.packingList[0], netKg: 1500, grossKg: 1600, pkgs: 10, plt: 2, cbm: 3.5 }
    control.draft = { ...control.draft, oceanFreightPerCntrUsd: 1000, thcPerCntrBrl: 400, grossWeightKg: 3200, ddl: '2030-03-01', blGrossKg: 3200, blNetKg: 3000, blPkgs: 10, blCbm: 3.5 }
    control.operationalCosts = [...control.operationalCosts, { key: 'x', label: 'Linha', currency: 'USD', basis: 'container', value: 10 }]
    control.insurance = { mode: 'manual', valueUsd: 40 }
    control.notes = 'observacao'
    control.deadlines = { blApproval: { dueDate: '2030-03-10', overridden: true, doneAt: null } }
    return control
  }

  const changedProcess = () =>
    conProcess({
      name: 'TESTE CON 002-26',
      etd: '2030-03-13',
      eta: '2030-04-22',
      containers: [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }],
      purchaseOrders: [{ po: 'PO-1' }, { po: 'PO-2' }, { po: 'PO-3' }, { po: 'PO-4' }],
      items: [
        { id: 'i2', commercialName: 'PROD B', quantity: 450, poNumber: 'PO-1' },
        { id: 'i3', commercialName: 'PROD C', quantity: 700, poNumber: 'PO-2', dangerousGoods: true },
        { id: 'i4', commercialName: 'PROD D', quantity: 800, poNumber: 'PO-3' },
        { id: 'i5', commercialName: 'PROD E', quantity: 100, poNumber: 'PO-4' },
      ],
    })

  function merge(control, snapshot, selectedKeys) {
    const patch = applyProcessChanges(control, snapshot, selectedKeys, { tariffDocs: TARIFF_DOCS, createId, todayKey: TODAY })
    return { ...control, ...patch }
  }

  it('nada selecionado -> patch vazio', () => {
    const control = typedControl()
    expect(applyProcessChanges(control, processToControl(changedProcess()), [], { tariffDocs: TARIFF_DOCS, createId })).toEqual({})
  })

  it('nunca altera preco, NCM, II, IPI, packing, frete, draft.bl*, custos, seguro, PTAX, notas e prazos', () => {
    const control = typedControl()
    const snapshot = processToControl(changedProcess())
    const all = diffOf(control, snapshot).changes.map((change) => change.key)
    const merged = merge(control, snapshot, all)

    // item removido (i1, com valores digitados) saiu porque a caixa foi marcada; os demais mantem os valores
    const survivors = control.items.filter((item) => merged.items.some((next) => next.id === item.id))
    for (const item of survivors) {
      const next = merged.items.find((entry) => entry.id === item.id)
      for (const key of ['priceUsd', 'ncm', 'ipiPct', 'iiPct', 'excludedFromCost']) expect(next[key]).toEqual(item[key])
    }
    expect(merged.packingList.slice(0, 3)).toEqual(control.packingList)
    expect(merged.packingList).toHaveLength(4)
    for (const key of ['oceanFreightPerCntrUsd', 'thcPerCntrBrl', 'grossWeightKg', 'ddl', 'blGrossKg', 'blNetKg', 'blPkgs', 'blCbm']) {
      expect(merged.draft[key]).toEqual(control.draft[key])
    }
    expect(merged.operationalCosts).toEqual(control.operationalCosts)
    expect(merged.insurance).toEqual(control.insurance)
    expect(merged.ptax).toEqual(control.ptax)
    expect(merged.notes).toBe(control.notes)
    expect(merged.deadlines).toEqual(control.deadlines)
    expect(merged.status).toBe(control.status)
    expect(merged.processId).toBe(control.processId)
    expect(merged.source).toBe(control.source)
  })

  it('so aplica as chaves marcadas', () => {
    const control = typedControl()
    const snapshot = processToControl(changedProcess())
    const patch = applyProcessChanges(control, snapshot, ['field:eta', 'item-added:i5'], { tariffDocs: TARIFF_DOCS, createId, todayKey: TODAY })
    expect(Object.keys(patch).sort()).toEqual(['draft', 'items'])
    expect(patch.draft.eta).toBe('2030-04-22')
    expect(patch.draft.etd).toBe('2030-03-11')
    expect(patch.items).toHaveLength(control.items.length + 1)
    expect(patch.items[patch.items.length - 1]).toMatchObject({ processItemId: 'i5', source: 'chegadas', order: control.items.length })
    expect(patch.processRef).toBeUndefined()
  })

  it('aplicar tudo e refazer o diff -> sincronizado (exceto o que o plano deixa de fora)', () => {
    const control = typedControl()
    const snapshot = processToControl(changedProcess())
    const all = diffOf(control, snapshot).changes.map((change) => change.key)
    const merged = merge(control, snapshot, all)
    expect(diffOf(merged, snapshot)).toEqual({ inSync: true, changes: [] })
  })

  it('vigencia so muda com a caixa marcada', () => {
    const control = build(fclProcess({ eta: '2026-06-30' })).control
    const snapshot = processToControl(fclProcess({ eta: '2026-08-01' }))
    const without = applyProcessChanges(control, snapshot, ['field:eta'], { tariffDocs: TARIFF_DOCS, createId, todayKey: TODAY })
    expect(without.tariffs).toBeUndefined()
    const withTariffs = applyProcessChanges(control, snapshot, ['field:eta', 'tariffs'], { tariffDocs: TARIFF_DOCS, createId, todayKey: TODAY })
    expect(withTariffs.tariffs.itapoa.tariffId).toBe('itapoa_2026-07-01')
  })

  it('incoterm e porto vazios no processo viram valor vazio no patch (o repositorio omite a chave)', () => {
    const control = build(fclProcess()).control
    const snapshot = processToControl(fclProcess({ incoterm: '', destination: '' }))
    const patch = applyProcessChanges(control, snapshot, ['field:incoterm', 'field:pod'], { tariffDocs: null, createId })
    expect(patch.incoterm).toBe('')
    expect(patch.pod).toBe('')
    expect('pod' in patch.draft).toBe(false)
  })

  it('nao muta a entrada', () => {
    const control = typedControl()
    const snapshot = processToControl(changedProcess())
    const before = structuredClone({ control, snapshot })
    merge(control, snapshot, diffOf(control, snapshot).changes.map((change) => change.key))
    expect({ control, snapshot }).toEqual(before)
  })
})

describe('describeSync / describeChanges', () => {
  it('sincronizado: partes presentes, plural certo e porto', () => {
    const control = build(fclProcess()).control
    expect(describeSync(control, processToControl(fclProcess()))).toBe(
      'Sincronizado com o processo: 2 itens, 3.000 kg, ETD 11/03, ETA 20/04, 2 contêineres e porto Itapoá conferem.'
    )
  })

  it('LCL e Aereo ficam sem conteineres; partes ausentes somem; singular', () => {
    const lcl = fclProcess({ category: 'LCL', destination: 'NVT', items: [{ id: 'i1', commercialName: 'PROD A', quantity: 1000 }] })
    expect(describeSync(build(lcl).control, processToControl(lcl))).toBe(
      'Sincronizado com o processo: 1 item, 1.000 kg, ETD 11/03, ETA 20/04 e porto Navegantes (NVT) conferem.'
    )
    const bare = { id: 'p', category: 'LCL', items: [{ id: 'a', commercialName: 'PROD A', quantity: 5 }] }
    expect(describeSync(build(bare).control, processToControl(bare))).toBe('Sincronizado com o processo: 1 item e 5 kg conferem.')
  })

  it('describeChanges: 1 mudanca = frase; varias = "N alteracoes"', () => {
    const control = build(fclProcess()).control
    const one = diffControlWithProcess(control, processToControl(fclProcess({ eta: '2030-04-22' })), { todayKey: TODAY })
    expect(describeChanges(one.changes)).toBe('O ETA passou de 20/04 para 22/04')
    const many = diffControlWithProcess(control, processToControl(fclProcess({ eta: '2030-04-22', etd: '2030-03-12', incoterm: 'CFR', destination: 'NVT' })), { todayKey: TODAY })
    expect(describeChanges(many.changes)).toMatch(/^4 alterações: /)
    expect(describeChanges(many.changes)).toContain('O incoterm passou de FOB para CFR')
    expect(describeChanges(many.changes)).toMatch(/; e mais 1$/)
    expect(describeChanges([])).toBe('')
  })
})

describe('pureza', () => {
  it('o modulo nao importa firebase/react nem usa relogio', () => {
    const source = readFileSync(new URL('../../src/features/controle/processToControl.js', import.meta.url), 'utf8')
    expect(source).not.toMatch(/from\s+['"](firebase|react)/)
    expect(source).not.toMatch(/Date\.now|new Date\(/)
  })
})

// Correções da revisão da C3 (achados 1 e 2): o snapshot leva só as tabelas do tipo e o "Atualizar" não o troca inteiro.
describe('tarifas do snapshot (C3b: achados 1 e 2 da revisão da C3)', () => {
  const POLY_DOC = {
    table: 'nvtPoly',
    validFrom: '2020-01-01',
    values: { storagePctCif: 1, minimumBrl: 1000, storageInsurancePctCif: 0.5, storageInsuranceMinBrl: 250, primaryZoneBrl: 1000, adminFeePerHblBrl: 100, weighingInOutPerHblBrl: 10, lclLoadingPerHblBrl: 20, emptyReturnWashPerHblBrl: 30, pickingPerPalletBrl: 5, washingPerHblBrl: 40, imoFactor: 2.5 },
  }
  // 2ª vigência do câmbio (2026-07-01): faz a ETA 2026-06-30 -> 2026-08-01 mudar o tariffId em todo tipo.
  const DOCS = [...TARIFF_DOCS, POLY_DOC, { table: 'cambio', validFrom: '2026-07-01', values: { ptaxMarginPct: 12 } }]
  const lclProcess = (overrides = {}) => fclProcess({ id: 'p-lcl', name: 'TESTE LCL 001-26', category: 'LCL', containers: [], ...overrides })
  const tablesOf = (control) => Object.keys(control.tariffs).sort()
  const buildWith = (process) => buildControlFromProcess({ process, tariffDocs: DOCS, ptax, todayKey: TODAY, createId }).control

  it('LCL e Aéreo nascem só com o Barra do Rio (sem nvtPoly) e as tabelas comuns', () => {
    expect(tablesOf(buildWith(lclProcess()))).toEqual(['cambio', 'despachante', 'nvtBarraDoRio', 'tributos'])
    expect(tablesOf(buildWith(lclProcess({ id: 'p-air', category: 'AEREO' })))).toEqual(['cambio', 'despachante', 'nvtBarraDoRio', 'tributos'])
  })

  it('FCL e Consolidado levam só Itapoá (ou Itapoá DG) e as comuns', () => {
    expect(tablesOf(buildWith(fclProcess()))).toEqual(['cambio', 'despachante', 'itapoa', 'tributos'])
    expect(tablesOf(buildWith(fclProcess({ dangerousGoods: true })))).toEqual(['cambio', 'despachante', 'itapoaDg', 'tributos'])
    // O consolidado de teste tem um item com carga perigosa, então usa o Itapoá DG.
    expect(tablesOf(buildWith(conProcess()))).toEqual(['cambio', 'despachante', 'itapoaDg', 'tributos'])
  })

  it('o motor escolhe Barra do Rio no controle LCL recém-criado (não o Poly)', () => {
    const control = buildWith(lclProcess())
    expect(control.tariffs.nvtPoly).toBeUndefined()
    expect(validateControlDraft(control).valid).toBe(true)
  })

  it('o aviso de vigência anterior só olha as tabelas do tipo', () => {
    const lateOnly = [...TARIFF_DOCS.filter((doc) => doc.table !== 'nvtBarraDoRio'), { ...POLY_DOC, validFrom: '2040-01-01' }]
    const built = buildControlFromProcess({ process: fclProcess(), tariffDocs: lateOnly, ptax, todayKey: TODAY, createId })
    expect(built.warnings).not.toContain('vigencia-anterior')
    expect(built.blocked).toBe(false)
  })

  it('o diff de vigência ignora tabela escolhida à mão (pinned) e tabela que o controle não tem', () => {
    const control = buildWith(fclProcess({ eta: '2026-06-30' }))
    const snapshot = processToControl(fclProcess({ eta: '2026-08-01' }))
    const diffOf = (value) => diffControlWithProcess(value, snapshot, { tariffDocs: TARIFF_DOCS, todayKey: TODAY }).changes.map((change) => change.key)
    expect(diffOf(control)).toContain('tariffs')
    const pinned = { ...control, tariffs: { ...control.tariffs, itapoa: { ...control.tariffs.itapoa, pinned: true } } }
    expect(diffOf(pinned)).not.toContain('tariffs')
    const withoutItapoa = { ...control, tariffs: Object.fromEntries(Object.entries(control.tariffs).filter(([table]) => table !== 'itapoa')) }
    expect(diffOf(withoutItapoa)).not.toContain('tariffs')
  })

  it('"Atualizar" com a vigência marcada troca só as tabelas que o controle já tem, sem acrescentar nvtPoly', () => {
    const control = buildWith(lclProcess({ eta: '2026-06-30' }))
    const snapshot = processToControl(lclProcess({ eta: '2026-08-01' }))
    const patch = applyProcessChanges(control, snapshot, ['field:eta', 'tariffs'], { tariffDocs: DOCS, createId, todayKey: TODAY })
    expect(Object.keys(patch.tariffs).sort()).toEqual(['cambio', 'despachante', 'nvtBarraDoRio', 'tributos'])
    expect(patch.tariffs.nvtPoly).toBeUndefined()
  })

  it('preserva o terminal Poly escolhido (sem acrescentar o Barra do Rio) e a vigência escolhida à mão', () => {
    const base = buildWith(fclProcess({ eta: '2026-06-30' }))
    const pinnedItapoa = { ...base.tariffs.itapoa, tariffId: 'itapoa_2020-01-01', pinned: true }
    const fcl = { ...base, tariffs: { ...base.tariffs, itapoa: pinnedItapoa } }
    const fclPatch = applyProcessChanges(fcl, processToControl(fclProcess({ eta: '2026-08-01' })), ['field:eta', 'tariffs'], { tariffDocs: DOCS, createId, todayKey: TODAY })
    expect(fclPatch.tariffs.itapoa).toEqual(pinnedItapoa)
    expect(fclPatch.tariffs.cambio.tariffId).toBe('cambio_2026-07-01')

    const lcl = buildWith(lclProcess({ eta: '2026-06-30' }))
    const { nvtBarraDoRio: _barra, ...rest } = lcl.tariffs
    const poly = { ...lcl, tariffs: { ...rest, nvtPoly: { tariffId: 'nvtPoly_2020-01-01', values: POLY_DOC.values } } }
    const patch = applyProcessChanges(poly, processToControl(lclProcess({ eta: '2026-08-01' })), ['field:eta', 'tariffs'], { tariffDocs: DOCS, createId, todayKey: TODAY })
    expect(Object.keys(patch.tariffs).sort()).toEqual(['cambio', 'despachante', 'nvtPoly', 'tributos'])
  })

  it('carga perigosa que muda no processo troca Itapoá por Itapoá DG no snapshot', () => {
    const control = buildWith(fclProcess())
    const snapshot = processToControl(fclProcess({ dangerousGoods: true }))
    const patch = applyProcessChanges(control, snapshot, ['field:dangerousGoods'], { tariffDocs: DOCS, createId, todayKey: TODAY })
    expect(patch.dangerousGoods).toBe(true)
    expect(Object.keys(patch.tariffs).sort()).toEqual(['cambio', 'despachante', 'itapoaDg', 'tributos'])
  })

  it('item manual nunca aparece como alterado nem removido e a vigência só muda com a caixa marcada', () => {
    const control = buildWith(fclProcess())
    const withManual = { ...control, items: [...control.items, { id: 'm-1', order: control.items.length, source: 'manual', description: 'PROD M', qtyKg: 500, priceUsd: 4 }] }
    const diff = diffControlWithProcess(withManual, processToControl(fclProcess()), { tariffDocs: DOCS, todayKey: TODAY })
    expect(diff).toEqual({ inSync: true, changes: [] })
    const changed = diffControlWithProcess(withManual, processToControl(fclProcess({ items: [{ id: 'i1', commercialName: 'PROD A', quantity: 1000 }] })), { tariffDocs: DOCS, todayKey: TODAY })
    expect(changed.changes.map((change) => change.key)).toEqual(['item-removed:' + control.items[1].id])
    const patch = applyProcessChanges(withManual, processToControl(fclProcess({ items: [{ id: 'i1', commercialName: 'PROD A', quantity: 1000 }] })), changed.changes.map((change) => change.key), { tariffDocs: DOCS, createId, todayKey: TODAY })
    expect(patch.items.find((item) => item.id === 'm-1')).toMatchObject({ source: 'manual', priceUsd: 4 })
  })
})

// G2: valor digitado no Controle (manualFields) é preservado e o "Atualizar" só troca com a caixa marcada.
describe('valor digitado no Controle (manualFields)', () => {
  const diffOf = (control, process) => diffControlWithProcess(control, processToControl(process), { tariffDocs: TARIFF_DOCS, todayKey: TODAY })
  const typedKg = () => {
    const control = build(conProcess()).control
    control.items[1] = { ...control.items[1], qtyKg: 600, manualFields: ['qtyKg'] }
    return control
  }
  const keysOf = (diff) => diff.changes.map((change) => change.key)
  const apply = (control, process, keys) => ({
    ...control,
    ...applyProcessChanges(control, processToControl(process), keys, { tariffDocs: TARIFF_DOCS, createId, todayKey: TODAY }),
  })

  it('kg digitado diferente de Chegadas: sem item novo, com "item-manual" desmarcado, e o controle segue sincronizado', () => {
    const diff = diffOf(typedKg(), conProcess())
    expect(diff.changes.map((change) => change.type)).toEqual(['item-manual'])
    expect(diff.changes[0]).toMatchObject({
      key: 'item-manual:c-i2',
      label: 'Item com valor digitado: PROD B',
      before: 'Quantidade 600 kg',
      after: '500 kg',
      defaultSelected: false,
      note: 'Digitado no Controle. Marque para trocar pelo valor de Chegadas.',
    })
    expect(diff.inSync).toBe(true)
    expect(describeChanges(diff.changes)).toBe('')
  })

  it('o casamento por processItemId não muda: descrição digitada também não vira item novo nem removido', () => {
    const control = build(conProcess()).control
    control.items[0] = { ...control.items[0], description: 'Nome do Controle', manualFields: ['description'] }
    const diff = diffOf(control, conProcess())
    expect(diff.changes.map((change) => change.type)).toEqual(['item-manual'])
    expect(diff.changes[0]).toMatchObject({ key: 'item-manual:c-i1', before: 'Descrição Nome do Controle', after: 'PROD A' })
  })

  it('a seleção padrão mantém o kg digitado e o patch não duplica o kg', () => {
    const control = typedKg()
    const process = conProcess({ eta: '2030-04-22' })
    const defaults = diffOf(control, process).changes.filter((change) => change.defaultSelected).map((change) => change.key)
    expect(defaults).toEqual(['field:eta'])
    const patch = applyProcessChanges(control, processToControl(process), defaults, { tariffDocs: TARIFF_DOCS, createId, todayKey: TODAY })
    expect(patch.items).toBeUndefined()
    // sem item novo: o total de kg do controle (1.000 + 600 + 700 + 800) não dobra
    const merged = { ...control, ...patch }
    expect(merged.items.reduce((sum, item) => sum + item.qtyKg, 0)).toBe(3100)
    expect(merged.items).toHaveLength(4)
  })

  it('marcar o "item-manual" grava o kg do processo e tira a marca (a chave sai, nunca fica [])', () => {
    const control = typedKg()
    const merged = apply(control, conProcess(), ['item-manual:c-i2'])
    expect(merged.items[1].qtyKg).toBe(500)
    expect(merged.items[1]).not.toHaveProperty('manualFields')
    expect(merged.items).toHaveLength(control.items.length)
    expect(diffOf(merged, conProcess())).toEqual({ inSync: true, changes: [] })
  })

  it('só os campos divergentes saem da marca; os outros campos digitados continuam marcados', () => {
    const control = build(conProcess()).control
    // kg e SQ marcados; só o kg diverge do processo (SQ do processo é vazio: nunca diverge)
    control.items[1] = { ...control.items[1], qtyKg: 600, sqCode: 'SQ-9', manualFields: ['sqCode', 'qtyKg'] }
    const merged = apply(control, conProcess(), ['item-manual:c-i2'])
    expect(merged.items[1]).toMatchObject({ qtyKg: 500, sqCode: 'SQ-9', manualFields: ['sqCode'] })
  })

  it('PO mudou no processo e só o kg está marcado: "item-changed" marcado troca só a PO', () => {
    const control = typedKg()
    const process = conProcess({
      purchaseOrders: [{ po: 'PO-1' }, { po: 'PO-2' }, { po: 'PO-3' }],
      items: conProcess().items.map((item) => (item.id === 'i2' ? { ...item, poNumber: 'PO-2' } : item)),
    })
    const diff = diffOf(control, process)
    expect(keysOf(diff)).toEqual(expect.arrayContaining(['item-changed:c-i2', 'item-manual:c-i2']))
    expect(diff.changes.find((change) => change.key === 'item-changed:c-i2')).toMatchObject({ before: 'PO PO-1', after: 'PO-2', defaultSelected: true })
    expect(diff.inSync).toBe(false)
    const merged = apply(control, process, ['item-changed:c-i2'])
    expect(merged.items[1]).toMatchObject({ po: 'PO-2', qtyKg: 600, manualFields: ['qtyKg'] })
  })

  it('"item-changed" nunca escreve campo marcado, mesmo com a caixa do kg desmarcada e outros campos mudando', () => {
    const control = typedKg()
    const process = conProcess({ items: conProcess().items.map((item) => (item.id === 'i2' ? { ...item, commercialName: 'PROD B2' } : item)) })
    const merged = apply(control, process, ['item-changed:c-i2'])
    expect(merged.items[1]).toMatchObject({ description: 'PROD B2', qtyKg: 600, manualFields: ['qtyKg'], processItemId: 'i2', source: 'chegadas' })
  })

  describe('"item-changed" preserva PO, descrição e SQ digitados quando outro campo (a quantidade) muda', () => {
    const changedQty = (overrides = {}) =>
      conProcess({ items: conProcess().items.map((item) => (item.id === 'i2' ? { ...item, quantity: 450, ...overrides } : item)) })

    function applyItemChanged(control, snapshot) {
      const diff = diffControlWithProcess(control, snapshot, { tariffDocs: TARIFF_DOCS, todayKey: TODAY })
      expect(diff.changes.find((change) => change.key === 'item-changed:c-i2')).toMatchObject({ before: 'Quantidade 500 kg', after: '450 kg', defaultSelected: true })
      const patch = applyProcessChanges(control, snapshot, ['item-changed:c-i2'], { tariffDocs: TARIFF_DOCS, createId, todayKey: TODAY })
      return patch.items[1]
    }

    it('PO digitada', () => {
      const control = build(conProcess()).control
      control.items[1] = { ...control.items[1], po: 'PO-DIG', manualFields: ['po'] }
      const item = applyItemChanged(control, processToControl(changedQty()))
      expect(item).toMatchObject({ po: 'PO-DIG', qtyKg: 450, manualFields: ['po'] })
    })

    it('descrição digitada', () => {
      const control = build(conProcess()).control
      control.items[1] = { ...control.items[1], description: 'Nome digitado', manualFields: ['description'] }
      const item = applyItemChanged(control, processToControl(changedQty()))
      expect(item).toMatchObject({ description: 'Nome digitado', qtyKg: 450, manualFields: ['description'] })
    })

    it('SQ digitado (o SQ vem do ERP, não de process.items)', () => {
      const control = build(conProcess()).control
      control.items[1] = { ...control.items[1], sqCode: 'SQ-DIG', manualFields: ['sqCode'] }
      const snapshot = processToControl(changedQty())
      snapshot.items[1] = { ...snapshot.items[1], sqCode: 'SQ-ERP' }
      const item = applyItemChanged(control, snapshot)
      expect(item).toMatchObject({ sqCode: 'SQ-DIG', qtyKg: 450, manualFields: ['sqCode'] })
    })
  })

  it('item removido no processo com valor digitado vem desmarcado, com a nota', () => {
    const diff = diffOf(typedKg(), conProcess({ items: conProcess().items.filter((item) => item.id !== 'i2') }))
    const removed = diff.changes.find((change) => change.type === 'item-removed')
    expect(removed).toMatchObject({ key: 'item-removed:c-i2', defaultSelected: false, note: 'Tem valores digitados no Controle.' })
  })

  it('aplicar tudo e refazer o diff -> sincronizado, sem marca sobrando nos campos trocados', () => {
    const control = typedKg()
    const process = conProcess({ eta: '2030-04-22' })
    const merged = apply(control, process, keysOf(diffOf(control, process)))
    expect(diffOf(merged, process)).toEqual({ inSync: true, changes: [] })
    expect(merged.items[1].qtyKg).toBe(500)
  })

  it('item sem manualFields (ou []) se comporta como antes: "item-changed" marcado e fora da sincronia', () => {
    for (const manualFields of [undefined, []]) {
      const control = build(conProcess()).control
      control.items[1] = { ...control.items[1], qtyKg: 600, ...(manualFields ? { manualFields } : {}) }
      const diff = diffOf(control, conProcess())
      expect(diff.changes.map((change) => change.type)).toEqual(['item-changed'])
      expect(diff.inSync).toBe(false)
    }
  })

  it('não muta a entrada', () => {
    const control = typedKg()
    const process = conProcess({ eta: '2030-04-22' })
    const before = structuredClone(control)
    apply(control, process, keysOf(diffOf(control, process)))
    expect(control).toEqual(before)
  })

  it('describeChanges ignora o "item-manual" e conta só as demais mudanças', () => {
    const diff = diffOf(typedKg(), conProcess({ eta: '2030-04-22' }))
    expect(diff.changes).toHaveLength(2)
    expect(describeChanges(diff.changes)).toBe('O ETA passou de 20/04 para 22/04')
  })
})
