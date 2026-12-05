// Vínculo entre um processo de Chegadas e o controle (C3). Módulo PURO: sem React, sem Firestore e sem relógio
// (`todayKey` e `createId` entram por parâmetro). Lê o objeto de processo JÁ carregado pela tela de Chegadas; não
// grava nada em `processes`. Do ERP só importa 2 funções puras (foldText e erpOrderKey) e só usa campos que o
// hint já carrega (nenhuma coluna financeira).
import { foldText } from '../erp/erpText'
import { erpOrderKey } from '../erp/reconcileErp'
import { normalizeComparableText } from '../processes/processStatus'
import { CONTROL_ITEM_MANUAL_FIELDS, CONTROL_KINDS, CONTROL_MAX_ITEMS, CONTROL_MAX_PACKING_LIST } from './controlModel'
import { controlReferenceDate, resolveStorageTable, selectControlTariffs } from './controlEngine'
import { isValidDateKey } from './controlTariffs'
import { formatDayMonth, formatNumber, podLabel } from './controlView'

const MAX_REF_LENGTH = 120
const MAX_POD_LENGTH = 60
const HISTORIC_PREFIX = /^hist-/
const IOF_LABEL = 'IOF (3,5%)'

function text(value) {
  return String(value ?? '').trim()
}

function dateKeyOf(value) {
  const raw = text(value).slice(0, 10)
  return isValidDateKey(raw) ? raw : ''
}

function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`
}

// Retrato do processo na linguagem do controle. `erpShipment` = `hint.shipment` (só admin) ou null.
// -> { processId, processRef, kind, dangerousGoods, incoterm, pod, etd, eta, containers,
//      purchaseOrders: string[], items: [{ processItemId, po, description, qtyKg, orderNumber?, sqCode? }],
//      totals: { items, qtyKg, purchaseOrders } }
export function processToControl(process, { erpShipment = null } = {}) {
  const processId = text(process?.id)
  const category = text(process?.category)
  const isConsolidated = category === 'CONSOLIDADO'
  const rawItems = Array.isArray(process?.items) ? process.items : []

  const processNumber = text(process?.processNumber)
  const consolidatedPos = isConsolidated
    ? (Array.isArray(process?.purchaseOrders) ? process.purchaseOrders : [])
        .map((order) => text(typeof order === 'object' && order !== null ? order.po : order))
        .filter(Boolean)
    : []
  const purchaseOrders = isConsolidated ? [...new Set(consolidatedPos)] : processNumber ? [processNumber] : []

  const items = rawItems.map((item, index) => {
    const po = isConsolidated ? text(item?.poNumber) : processNumber
    const base = {
      processItemId: text(item?.id) || `idx-${index}`,
      po,
      description: text(item?.commercialName ?? item?.name),
      qtyKg: Number.isFinite(Number(item?.quantity)) ? Number(item.quantity) : 0,
    }
    const matched = matchErpItem({ ...base, poNumber: po }, erpShipment, { isConsolidated })
    return matched ? { ...base, ...matched } : base
  })

  const incoterm = text(process?.incoterm).toUpperCase()
  const containerCount = Array.isArray(process?.containers) ? process.containers.length : 0
  const hasContainers = (category === 'FCL' || isConsolidated) && containerCount > 0

  return {
    processId,
    processRef: (text(process?.name) || processNumber || processId).slice(0, MAX_REF_LENGTH),
    kind: category,
    dangerousGoods: process?.dangerousGoods === true || rawItems.some((item) => item?.dangerousGoods === true),
    incoterm: /^[A-Z]{3}$/.test(incoterm) ? incoterm : '',
    pod: text(process?.destination).slice(0, MAX_POD_LENGTH),
    etd: dateKeyOf(process?.etd),
    eta: dateKeyOf(process?.eta),
    containers: hasContainers ? containerCount : null,
    purchaseOrders,
    items,
    totals: {
      items: items.length,
      qtyKg: items.reduce((sum, item) => sum + item.qtyKg, 0),
      purchaseOrders: purchaseOrders.length,
    },
  }
}

// SQ e pedido do hint SÓ com casamento único: mesmo nome (foldText) e, no CONSOLIDADO, pedido cuja poRef/poBase
// casa a PO do item (erpOrderKey). 0 ou 2+ candidatos -> null. -> { sqCode?, orderNumber? } | null
export function matchErpItem(processItem, erpShipment, { isConsolidated = false } = {}) {
  const erpItems = Array.isArray(erpShipment?.items) ? erpShipment.items : []
  if (erpItems.length === 0) return null
  const name = foldText(processItem?.description ?? processItem?.commercialName)
  if (name === '') return null

  let candidates = erpItems.filter((entry) => foldText(entry?.commercialName) === name)
  if (isConsolidated) {
    const poKey = erpOrderKey(processItem?.po ?? processItem?.poNumber)
    const orders = Array.isArray(erpShipment?.orders) ? erpShipment.orders : []
    candidates = candidates.filter((entry) => {
      const order = orders.find((candidate) => erpOrderKey(candidate?.pedido) === erpOrderKey(entry?.pedido))
      return poKey !== '' && order !== undefined && [order.poRef, order.poBase].some((value) => erpOrderKey(value) === poKey)
    })
  }
  if (candidates.length !== 1) return null

  const [entry] = candidates
  const match = {}
  if (text(entry.sqCode)) match.sqCode = text(entry.sqCode).slice(0, 60)
  if (text(entry.pedido)) match.orderNumber = text(entry.pedido).slice(0, 20)
  return Object.keys(match).length > 0 ? match : null
}

function controlItemFrom(snapshotItem, order) {
  const item = {
    id: `c-${snapshotItem.processItemId}`.slice(0, 128),
    order,
    processItemId: snapshotItem.processItemId,
    po: snapshotItem.po,
    description: snapshotItem.description,
    qtyKg: snapshotItem.qtyKg,
    source: 'chegadas',
  }
  if (snapshotItem.sqCode) item.sqCode = snapshotItem.sqCode
  if (snapshotItem.orderNumber) item.orderNumber = snapshotItem.orderNumber
  return item
}

// Tabela de armazenagem que o controle vai precisar (pelo tipo; ver resolveStorageTable do motor).
export function requiredTariffTables(kind, dangerousGoods) {
  const storage = kind === 'LCL' || kind === 'AEREO' ? 'nvtBarraDoRio' : dangerousGoods ? 'itapoaDg' : 'itapoa'
  return ['cambio', 'tributos', 'despachante', storage]
}

// Só as tabelas que o tipo usa (achado 1 da revisão da C3): um NVT por controle (Barra do Rio por padrão; o Poly só
// entra quando o admin o escolhe na edição) e as comuns. Antes o snapshot levava as 7 e o motor usava o Poly.
export function selectTariffsForKind(tariffDocs, kind, dangerousGoods, referenceDateKey) {
  const required = requiredTariffTables(kind, dangerousGoods)
  const docs = Array.isArray(tariffDocs) ? tariffDocs.filter((doc) => required.includes(doc?.table)) : []
  return selectControlTariffs(docs, referenceDateKey)
}

// Controle novo (sem autoria), que passa em validateControlDraft.
// warnings: 'sem-tarifas' (bloqueia), 'sem-tarifa:<t>', 'vigencia-anterior', 'sem-ptax', 'itens-demais' (bloqueia),
// 'id-invalido' (bloqueia), 'sem-categoria' (bloqueia). -> { control, warnings, blocked }
export function buildControlFromProcess({ process, erpShipment = null, tariffDocs = [], ptax = null, todayKey, createId }) {
  const snapshot = processToControl(process, { erpShipment })
  const warnings = []
  const block = (code) => {
    if (!warnings.includes(code)) warnings.push(code)
  }

  if (snapshot.processId === '' || HISTORIC_PREFIX.test(snapshot.processId)) block('id-invalido')
  if (!CONTROL_KINDS.includes(snapshot.kind)) block('sem-categoria')
  if (snapshot.items.length > CONTROL_MAX_ITEMS) block('itens-demais')
  if (!Array.isArray(tariffDocs) || tariffDocs.length === 0) block('sem-tarifas')

  const draft = {}
  if (snapshot.etd) draft.etd = snapshot.etd
  if (snapshot.eta) draft.eta = snapshot.eta
  if (snapshot.pod) draft.pod = snapshot.pod
  if (snapshot.containers !== null) draft.containers = snapshot.containers

  const selection = selectTariffsForKind(tariffDocs, snapshot.kind, snapshot.dangerousGoods, controlReferenceDate({ draft }, todayKey))
  for (const warning of selection.warnings) block(warning)
  if (!warnings.includes('sem-tarifas')) {
    for (const table of requiredTariffTables(snapshot.kind, snapshot.dangerousGoods)) {
      if (!selection.tariffs[table]) block(`sem-tarifa:${table}`)
    }
  }

  const control = {
    schemaVersion: 1,
    processId: snapshot.processId,
    processRef: snapshot.processRef,
    status: 'andamento',
    kind: snapshot.kind,
    dangerousGoods: snapshot.dangerousGoods,
    items: snapshot.items.map((item, index) => controlItemFrom(item, index)),
    draft,
    tariffs: selection.tariffs,
    packingList: snapshot.purchaseOrders.slice(0, CONTROL_MAX_PACKING_LIST).map((po) => ({
      id: createId(),
      po,
      netKg: null,
      grossKg: null,
      pkgs: null,
      plt: null,
      cbm: null,
    })),
    operationalCosts: [{ key: 'iof', label: IOF_LABEL, currency: 'USD', basis: 'shipment', value: null }],
    insurance: { mode: 'auto' },
    source: 'portal',
  }
  if (snapshot.incoterm) control.incoterm = snapshot.incoterm
  if (snapshot.pod) control.pod = snapshot.pod

  if (ptax && typeof ptax.rate === 'number' && ptax.rate > 0) {
    control.ptax = {
      rate: ptax.rate,
      quotedAt: ptax.quotedAt ?? null,
      source: ptax.source ?? 'bcb',
      marginPct: selection.tariffs.cambio?.values?.ptaxMarginPct ?? 0,
    }
  } else {
    block('sem-ptax')
  }

  const blockedCodes = ['sem-tarifas', 'itens-demais', 'id-invalido', 'sem-categoria']
  return { control, warnings, blocked: warnings.some((code) => blockedCodes.includes(code)) }
}

// --- diff -------------------------------------------------------------------------------------------------

function pairKey(po, description) {
  return `${normalizeComparableText(po).trim()}|${normalizeComparableText(description).trim()}`
}

function hasTypedValues(item) {
  return (
    item.priceUsd != null ||
    Boolean(text(item.ncm)) ||
    item.ipiPct != null ||
    item.iiPct != null ||
    item.excludedFromCost === true ||
    manualFieldsOf(item).length > 0
  )
}

// Campos de origem (PO, SQ, descrição, kg) que o admin digitou à mão na grade de itens (G1); só lista os conhecidos.
function manualFieldsOf(item) {
  return Array.isArray(item?.manualFields) ? item.manualFields.filter((field) => CONTROL_ITEM_MANUAL_FIELDS.includes(field)) : []
}

function show(value) {
  return value === '' || value === null || value === undefined ? '—' : String(value)
}

const KIND_LABELS = { FCL: 'FCL', LCL: 'LCL', AEREO: 'Aéreo', CONSOLIDADO: 'Consolidado' }

// Pares (item do processo, item do controle): 1º por processItemId; depois por (PO, nome) só com candidato único.
function pairItems(controlItems, snapshotItems) {
  const eligible = controlItems.filter((item) => item.source === 'chegadas')
  const usedControl = new Set()
  const pairs = []
  const unmatchedSnapshot = []

  for (const snapshotItem of snapshotItems) {
    const byId = eligible.find((item) => item.processItemId === snapshotItem.processItemId && !usedControl.has(item.id))
    if (byId) {
      usedControl.add(byId.id)
      pairs.push({ snapshotItem, controlItem: byId })
    } else {
      unmatchedSnapshot.push(snapshotItem)
    }
  }

  const stillAdded = []
  for (const snapshotItem of unmatchedSnapshot) {
    const key = pairKey(snapshotItem.po, snapshotItem.description)
    const candidates = eligible.filter((item) => !usedControl.has(item.id) && pairKey(item.po, item.description) === key)
    const sameKeyInProcess = unmatchedSnapshot.filter((other) => pairKey(other.po, other.description) === key).length
    if (candidates.length === 1 && sameKeyInProcess === 1) {
      usedControl.add(candidates[0].id)
      pairs.push({ snapshotItem, controlItem: candidates[0] })
    } else {
      stillAdded.push(snapshotItem)
    }
  }

  const removed = eligible.filter((item) => !usedControl.has(item.id))
  return { pairs, added: stillAdded, removed }
}

function itemName(item) {
  return item.sqCode ? `${item.description} (${item.sqCode})` : item.description || 'item sem nome'
}

// Diferenças entre um item do controle e o do processo, uma por campo. `field` é o campo do item do controle;
// `manual` = o admin digitou esse campo no Controle (manualFields). -> [{ field, name, before, after, value, manual }]
function itemDifferences(controlItem, snapshotItem) {
  const manual = manualFieldsOf(controlItem)
  const parts = []
  const push = (field, name, before, after, value) => parts.push({ field, name, before, after, value, manual: manual.includes(field) })
  // PO e descrição comparam sem caixa e sem acento (o casamento por nome também ignora): só mudança real conta.
  if (pairKey(controlItem.po, '') !== pairKey(snapshotItem.po, '')) push('po', 'PO', show(controlItem.po), show(snapshotItem.po), snapshotItem.po)
  if (pairKey('', controlItem.description) !== pairKey('', snapshotItem.description)) {
    push('description', 'Descrição', show(controlItem.description), show(snapshotItem.description), snapshotItem.description)
  }
  if (Number(controlItem.qtyKg) !== snapshotItem.qtyKg) {
    push('qtyKg', 'Quantidade', `${formatNumber(Number(controlItem.qtyKg ?? 0), 0)} kg`, `${formatNumber(snapshotItem.qtyKg, 0)} kg`, snapshotItem.qtyKg)
  }
  if (snapshotItem.sqCode && text(controlItem.sqCode) !== snapshotItem.sqCode) push('sqCode', 'SQ', show(controlItem.sqCode), snapshotItem.sqCode, snapshotItem.sqCode)
  if (snapshotItem.orderNumber && text(controlItem.orderNumber) !== snapshotItem.orderNumber) {
    push('orderNumber', 'Pedido', show(controlItem.orderNumber), snapshotItem.orderNumber, snapshotItem.orderNumber)
  }
  return parts
}

function describeParts(parts) {
  return {
    before: parts.map(({ name, before }) => `${name} ${before}`).join(' · '),
    after: parts.length === 1 ? parts[0].after : parts.map(({ name, after }) => `${name} ${after}`).join(' · '),
  }
}

// -> { inSync, changes: [{ key, type, label, before, after, sentence, defaultSelected, note? }] }
export function diffControlWithProcess(control, snapshot, { tariffDocs = null, todayKey } = {}) {
  const changes = []
  const add = (change) => changes.push({ defaultSelected: true, ...change })

  const controlPod = text(control?.pod ?? control?.draft?.pod)
  const fieldChange = (key, label, before, after, extra = {}) => {
    if (before === after) return
    add({
      key: `field:${key}`,
      type: 'field',
      label,
      before: show(before),
      after: show(after),
      sentence: `${label} passou de ${show(before)} para ${show(after)}`,
      ...extra,
    })
  }

  fieldChange('processRef', 'A referência', text(control?.processRef), snapshot.processRef)
  if (text(control?.kind) !== snapshot.kind && snapshot.kind !== '') {
    add({
      key: 'field:kind',
      type: 'field',
      label: 'O tipo',
      before: KIND_LABELS[control?.kind] ?? show(control?.kind),
      after: KIND_LABELS[snapshot.kind] ?? snapshot.kind,
      sentence: `O tipo passou de ${KIND_LABELS[control?.kind] ?? show(control?.kind)} para ${KIND_LABELS[snapshot.kind] ?? snapshot.kind}`,
      note: 'Muda a tabela de armazenagem.',
    })
  }
  if ((control?.dangerousGoods === true) !== snapshot.dangerousGoods) {
    add({
      key: 'field:dangerousGoods',
      type: 'field',
      label: 'Carga perigosa',
      before: control?.dangerousGoods === true ? 'Sim' : 'Não',
      after: snapshot.dangerousGoods ? 'Sim' : 'Não',
      sentence: snapshot.dangerousGoods ? 'O processo passou a ter carga perigosa' : 'O processo deixou de ter carga perigosa',
    })
  }
  fieldChange('incoterm', 'O incoterm', text(control?.incoterm), snapshot.incoterm)
  // NVT e NAVEGANTES são o mesmo porto (rótulo único): só avisa quando o porto é de fato outro.
  if (podLabel(controlPod) !== podLabel(snapshot.pod)) fieldChange('pod', 'O porto', controlPod, snapshot.pod)

  const fmtDate = (value) => (value ? formatDayMonth(value) : '—')
  for (const [key, label, name] of [['etd', 'ETD', 'O ETD'], ['eta', 'ETA', 'O ETA']]) {
    const before = text(control?.draft?.[key])
    if (before !== snapshot[key]) {
      add({
        key: `field:${key}`,
        type: 'field',
        label,
        before: fmtDate(before),
        after: fmtDate(snapshot[key]),
        sentence: `${name} passou de ${fmtDate(before)} para ${fmtDate(snapshot[key])}`,
      })
    }
  }
  if (snapshot.containers !== null && control?.draft?.containers !== snapshot.containers) {
    add({
      key: 'field:containers',
      type: 'field',
      label: 'Contêineres',
      before: show(control?.draft?.containers),
      after: String(snapshot.containers),
      sentence: `Os contêineres passaram de ${show(control?.draft?.containers)} para ${snapshot.containers}`,
    })
  }

  const { pairs, added, removed } = pairItems(Array.isArray(control?.items) ? control.items : [], snapshot.items)
  for (const { snapshotItem, controlItem } of pairs) {
    // Campo digitado à mão no Controle (manualFields) sai do "alterado" e vira "valor digitado", desmarcado por padrão.
    const differences = itemDifferences(controlItem, snapshotItem)
    const parts = differences.filter((part) => !part.manual)
    const manualParts = differences.filter((part) => part.manual)
    if (parts.length > 0) {
      const onlyQty = parts.length === 1 && parts[0].field === 'qtyKg'
      add({
        key: `item-changed:${controlItem.id}`,
        type: 'item-changed',
        label: `Item alterado: ${itemName(controlItem)}`,
        ...describeParts(parts),
        sentence: onlyQty
          ? `A quantidade de ${itemName(controlItem)} passou de ${formatNumber(Number(controlItem.qtyKg ?? 0), 0)} para ${formatNumber(snapshotItem.qtyKg, 0)} kg`
          : `O item ${itemName(controlItem)} mudou (${parts.map(({ name }) => name.toLowerCase()).join(', ')})`,
      })
    }
    if (manualParts.length > 0) {
      add({
        key: `item-manual:${controlItem.id}`,
        type: 'item-manual',
        label: `Item com valor digitado: ${itemName(controlItem)}`,
        ...describeParts(manualParts),
        sentence: `O item ${itemName(controlItem)} tem valor digitado diferente de Chegadas (${manualParts.map(({ name }) => name.toLowerCase()).join(', ')})`,
        defaultSelected: false,
        note: 'Digitado no Controle. Marque para trocar pelo valor de Chegadas.',
      })
    }
  }
  for (const item of added) {
    add({
      key: `item-added:${item.processItemId}`,
      type: 'item-added',
      label: `Item novo: ${itemName(item)}`,
      before: '—',
      after: `${formatNumber(item.qtyKg, 0)} kg`,
      sentence: `Entrou o item ${itemName(item)}`,
      note: 'Entra com preço, NCM, II e IPI vazios.',
    })
  }
  for (const item of removed) {
    const typed = hasTypedValues(item)
    add({
      key: `item-removed:${item.id}`,
      type: 'item-removed',
      label: `Item removido: ${itemName(item)}`,
      before: `${formatNumber(Number(item.qtyKg ?? 0), 0)} kg`,
      after: '—',
      sentence: `Saiu o item ${itemName(item)}`,
      defaultSelected: !typed,
      ...(typed ? { note: 'Tem valores digitados no Controle.' } : {}),
    })
  }

  const knownPos = new Set((Array.isArray(control?.packingList) ? control.packingList : []).map((line) => normalizeComparableText(line.po).trim()))
  for (const po of snapshot.purchaseOrders) {
    if (knownPos.has(normalizeComparableText(po).trim())) continue
    add({
      key: `packing-po:${po}`,
      type: 'packing-po',
      label: `PO nova no packing list: ${po}`,
      before: '—',
      after: po,
      sentence: `Entrou a PO ${po}`,
      note: 'Só acrescenta uma linha vazia.',
    })
  }

  const datesChanged = text(control?.draft?.eta) !== snapshot.eta || text(control?.draft?.etd) !== snapshot.etd
  if (datesChanged && Array.isArray(tariffDocs) && tariffDocs.length > 0) {
    const selection = selectControlTariffs(tariffDocs, controlReferenceDate({ draft: { eta: snapshot.eta, etd: snapshot.etd } }, todayKey))
    const differs = Object.keys(control?.tariffs ?? {}).some(
      (table) =>
        control.tariffs[table]?.pinned !== true &&
        selection.tariffs[table] &&
        selection.tariffs[table].tariffId !== control.tariffs[table].tariffId
    )
    if (differs) {
      add({
        key: 'tariffs',
        type: 'tariffs',
        label: 'Vigência das tarifas',
        before: 'versão atual do controle',
        after: 'versão da nova data',
        sentence: 'A vigência das tarifas mudou com a nova data',
        defaultSelected: false,
        note: 'O controle guarda as tarifas que usou; troque só se quiser a versão da nova data. Só as tabelas que o controle já usa mudam: o terminal NVT escolhido e as vigências escolhidas à mão ficam como estão.',
      })
    }
  }

  // Valor digitado no Controle diferente de Chegadas é escolha do admin, não "Chegadas mudou": não tira o controle da sincronia.
  return { inSync: changes.every((change) => change.type === 'item-manual'), changes }
}

// Troca a vigência só das tabelas que o controle JÁ tem, sem acrescentar nenhuma (achado 2 da revisão da C3):
// o terminal NVT escolhido (a presença de nvtPoly) e as vigências escolhidas à mão (pinned) ficam como estão.
export function refreshExistingTariffs(currentTariffs, tariffDocs, referenceDateKey) {
  const selection = selectControlTariffs(tariffDocs, referenceDateKey)
  const next = {}
  for (const [table, entry] of Object.entries(currentTariffs ?? {})) {
    next[table] = entry?.pinned === true || !selection.tariffs[table] ? entry : selection.tariffs[table]
  }
  return next
}

// Garante a tabela de armazenagem do tipo e tira a do outro tipo (FCL x LCL/Aéreo, Itapoá x Itapoá DG).
function alignStorageTable(tariffs, kind, dangerousGoods, tariffDocs, referenceDateKey) {
  const next = { ...tariffs }
  const needed = resolveStorageTable({ kind, dangerousGoods, tariffs: next })
  const isNvt = kind === 'LCL' || kind === 'AEREO'
  for (const table of Object.keys(next)) {
    const isItapoa = table === 'itapoa' || table === 'itapoaDg'
    const isNvtTable = table === 'nvtBarraDoRio' || table === 'nvtPoly'
    if (isNvt ? isItapoa : isNvtTable || (isItapoa && table !== needed)) delete next[table]
  }
  if (!next[needed]) {
    const picked = selectControlTariffs(tariffDocs.filter((doc) => doc?.table === needed), referenceDateKey).tariffs[needed]
    if (picked) next[needed] = picked
  }
  return next
}

// Patch para updateControl só com as mudanças SELECIONADAS. Nunca toca preço, NCM, II, IPI, excludedFromCost,
// valores do packing list, frete, THC, peso bruto, DDL, draft.bl*, custos, seguro, PTAX, notas e prazos.
// -> patch ({} quando nada foi selecionado)
export function applyProcessChanges(control, snapshot, selectedKeys, { tariffDocs = null, createId, todayKey } = {}) {
  const selected = new Set(selectedKeys)
  const { changes } = diffControlWithProcess(control, snapshot, { tariffDocs, todayKey })
  const chosen = changes.filter((change) => selected.has(change.key))
  if (chosen.length === 0) return {}

  const patch = {}
  const draft = { ...(control?.draft ?? {}) }
  let draftTouched = false
  let items = (Array.isArray(control?.items) ? control.items : []).map((item) => ({ ...item }))
  let itemsTouched = false
  let packingList = (Array.isArray(control?.packingList) ? control.packingList : []).map((line) => ({ ...line }))
  let packingTouched = false

  const snapshotByProcessId = new Map(snapshot.items.map((item) => [item.processItemId, item]))
  const { pairs } = pairItems(items, snapshot.items)
  const snapshotForControl = new Map(pairs.map(({ snapshotItem, controlItem }) => [controlItem.id, snapshotItem]))

  for (const change of chosen) {
    if (change.type === 'field') {
      const key = change.key.slice('field:'.length)
      if (key === 'processRef') patch.processRef = snapshot.processRef
      else if (key === 'kind') patch.kind = snapshot.kind
      else if (key === 'dangerousGoods') patch.dangerousGoods = snapshot.dangerousGoods
      else if (key === 'incoterm') patch.incoterm = snapshot.incoterm
      else if (key === 'pod') {
        patch.pod = snapshot.pod
        if (snapshot.pod) draft.pod = snapshot.pod
        else delete draft.pod
        draftTouched = true
      } else if (key === 'etd' || key === 'eta') {
        if (snapshot[key]) draft[key] = snapshot[key]
        else delete draft[key]
        draftTouched = true
      } else if (key === 'containers') {
        draft.containers = snapshot.containers
        draftTouched = true
      }
    } else if (change.type === 'item-changed') {
      const controlId = change.key.slice('item-changed:'.length)
      const target = snapshotForControl.get(controlId)
      const index = items.findIndex((item) => item.id === controlId)
      if (target && index >= 0) {
        // Campo digitado no Controle (manualFields) não é escrito aqui: só o `item-manual` marcado troca.
        const current = items[index]
        const typed = manualFieldsOf(current)
        const next = { ...current }
        if (!typed.includes('po')) next.po = target.po
        if (!typed.includes('description')) next.description = target.description
        if (!typed.includes('qtyKg')) next.qtyKg = target.qtyKg
        if (target.sqCode && !typed.includes('sqCode')) next.sqCode = target.sqCode
        if (target.orderNumber) next.orderNumber = target.orderNumber
        items[index] = next
        itemsTouched = true
      }
    } else if (change.type === 'item-manual') {
      const controlId = change.key.slice('item-manual:'.length)
      const target = snapshotForControl.get(controlId)
      const index = items.findIndex((item) => item.id === controlId)
      if (target && index >= 0) {
        const next = { ...items[index] }
        const applied = []
        for (const part of itemDifferences(items[index], target)) {
          if (!part.manual) continue
          next[part.field] = part.value
          applied.push(part.field)
        }
        const remaining = manualFieldsOf(next).filter((field) => !applied.includes(field))
        if (remaining.length > 0) next.manualFields = remaining
        else delete next.manualFields
        items[index] = next
        itemsTouched = true
      }
    } else if (change.type === 'item-added') {
      const target = snapshotByProcessId.get(change.key.slice('item-added:'.length))
      if (target) {
        items.push(controlItemFrom(target, items.length))
        itemsTouched = true
      }
    } else if (change.type === 'item-removed') {
      const id = change.key.slice('item-removed:'.length)
      items = items.filter((item) => item.id !== id)
      itemsTouched = true
    } else if (change.type === 'packing-po') {
      packingList.push({ id: createId(), po: change.after, netKg: null, grossKg: null, pkgs: null, plt: null, cbm: null })
      packingTouched = true
    } else if (change.type === 'tariffs' && Array.isArray(tariffDocs)) {
      patch.tariffs = refreshExistingTariffs(control?.tariffs, tariffDocs, controlReferenceDate({ draft: { eta: snapshot.eta, etd: snapshot.etd } }, todayKey))
    }
  }

  // Tipo ou carga perigosa mudou: a tabela de armazenagem do snapshot tem que ser a do novo tipo.
  const kindChanged = Object.prototype.hasOwnProperty.call(patch, 'kind') || Object.prototype.hasOwnProperty.call(patch, 'dangerousGoods')
  if ((patch.tariffs || kindChanged) && Array.isArray(tariffDocs) && tariffDocs.length > 0) {
    patch.tariffs = alignStorageTable(
      patch.tariffs ?? control?.tariffs ?? {},
      patch.kind ?? control?.kind,
      patch.dangerousGoods ?? control?.dangerousGoods === true,
      tariffDocs,
      controlReferenceDate({ draft: { eta: snapshot.eta, etd: snapshot.etd } }, todayKey)
    )
  }

  if (draftTouched) patch.draft = draft
  if (itemsTouched) patch.items = items.map((item, index) => ({ ...item, order: index }))
  if (packingTouched) patch.packingList = packingList
  return patch
}

// "Sincronizado com o processo: 3 itens, 12.345 kg, ETD 02/12, ETA 29/12, 2 contêineres e porto Itapoá conferem."
export function describeSync(control, snapshot) {
  const parts = [plural(snapshot.totals.items, 'item', 'itens'), `${formatNumber(snapshot.totals.qtyKg, 0)} kg`]
  if (snapshot.etd) parts.push(`ETD ${formatDayMonth(snapshot.etd)}`)
  if (snapshot.eta) parts.push(`ETA ${formatDayMonth(snapshot.eta)}`)
  const containers = control?.draft?.containers
  if (snapshot.containers !== null && Number.isInteger(containers)) parts.push(plural(containers, 'contêiner', 'contêineres'))
  if (snapshot.pod) parts.push(`porto ${podLabel(snapshot.pod)}`)
  const joined = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} e ${parts[parts.length - 1]}` : parts[0]
  return `Sincronizado com o processo: ${joined} ${parts.length > 1 ? 'conferem' : 'confere'}.`
}

// Resumo da divergência: 1 mudança = a frase; várias = "N alterações: a; b; c".
// Valor digitado no Controle (`item-manual`) não entra: tem a própria linha na aba ("N itens com valor digitado...").
export function describeChanges(allChanges) {
  const changes = allChanges.filter((change) => change.type !== 'item-manual')
  if (changes.length === 0) return ''
  if (changes.length === 1) return changes[0].sentence
  const shown = changes.slice(0, 3).map((change) => change.sentence)
  const extra = changes.length - shown.length
  return `${changes.length} alterações: ${shown.join('; ')}${extra > 0 ? `; e mais ${extra}` : ''}`
}
