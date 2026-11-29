// Lavagem automática (C5.3): quando o admin registra a devolução do vazio de um contêiner em Chegadas
// (`containers[].returnedAt`), a lavação nasce na coleção de lavações (status "Devolução pendente"). Mecanismo decidido pelo
// Lucas (P-C5-1): NO NAVEGADOR, logo depois do `saveProcess` (admin), mais uma RECONCILIAÇÃO ao abrir /lavacoes. Sem Cloud Function.
//
// Regras (planejamento PURO: `planWashSync` e `reconcileWashes` não leem relógio nem Firestore; `todayKey` vem de fora):
//  - data de devolução <= hoje e sem lavação -> CRIA `processId__containerId` (origin 'auto', status 'devolucao-pendente',
//    returnedAt, unit = nº do contêiner, processRef = nome do processo). Data futura = "devolução prevista": só nasce no dia;
//  - lavação `auto` existente: acompanha a data, a unidade e o nome do processo; nunca mexe em status, valor, pagamento
//    nem observação;
//  - data apagada ou contêiner removido do processo: marca `returnRemoved: true`. NUNCA apaga a lavação;
//  - data que volta: `returnedAt` novo e `returnRemoved` sai do documento;
//  - não cria se já existe lavação (qualquer origem) com a mesma unidade e a mesma data de devolução OU o mesmo processo (a aba
//    LAVAÇÃO importada pela planilha tem o mesmo evento com outro id e, às vezes, sem data ou com outro dia): evita duplicar.
// Tudo idempotente: rodar de novo sobre o estado já sincronizado não gera operação.
import { listProcesses } from '../../services/processesRepository'
import { createControlWashes, listControlWashes, updateControlWash } from '../../services/controlWashesRepository'
import {
  CONTROL_WASH_MAX_PROCESS_REF,
  CONTROL_WASH_MAX_UNIT,
  CONTROL_WASH_SCHEMA_VERSION,
  buildAutoWashId,
} from './controlWashes'
import { isValidDateKey, toDateKey } from './controlTariffs'

const text = (value) => String(value ?? '').trim()
const dateOf = (value) => {
  const key = typeof value === 'string' ? value.slice(0, 10) : ''
  return isValidDateKey(key) ? key : ''
}
const unitKey = (value) => text(value).replace(/\s+/g, '').toUpperCase()
const refKey = (value) => text(value).replace(/\s+/g, ' ').toUpperCase()

function processContainers(process) {
  return Array.isArray(process?.containers) ? process.containers.filter((container) => container && typeof container === 'object') : []
}

// Containers com id/numero utilizaveis e o que a lavação deles deve dizer.
function desiredFor(process, container) {
  const id = buildAutoWashId(process?.id, container?.id)
  if (id === null) return null
  const unit = (text(container.number) || text(container.id)).slice(0, CONTROL_WASH_MAX_UNIT)
  if (unit === '') return null
  return { id, unit, processRef: text(process.name).slice(0, CONTROL_WASH_MAX_PROCESS_REF), returnedAt: dateOf(container.returnedAt) }
}

// Operações de UM processo contra as lavações existentes.
// -> { creates: [{ id, ...campos }], updates: [{ id, revision, patch }] }
function planProcess(process, washes, todayKey) {
  const creates = []
  const updates = []
  if (!process || typeof process.id !== 'string' || process.id === '') return { creates, updates }
  const byId = new Map(washes.map((wash) => [wash.id, wash]))
  const seen = new Set()

  for (const container of processContainers(process)) {
    const desired = desiredFor(process, container)
    if (desired === null || seen.has(desired.id)) continue
    seen.add(desired.id)
    const existing = byId.get(desired.id)

    if (!existing) {
      if (desired.returnedAt === '' || desired.returnedAt > todayKey) continue
      // Mesma unidade e (mesma data de devolução OU mesmo processo): é o mesmo evento. A aba LAVAÇÃO importada nem sempre tem
      // a data de Chegadas (vem vazia ou com outro dia), então só a data deixava passar a duplicata.
      const sameEvent = washes.some(
        (wash) =>
          unitKey(wash.unit) === unitKey(desired.unit) &&
          (wash.returnedAt === desired.returnedAt || (refKey(wash.processRef) !== '' && refKey(wash.processRef) === refKey(desired.processRef)))
      )
      if (sameEvent) continue
      creates.push({
        id: desired.id,
        schemaVersion: CONTROL_WASH_SCHEMA_VERSION,
        origin: 'auto',
        processId: process.id,
        containerId: text(container.id),
        processRef: desired.processRef,
        unit: desired.unit,
        status: 'devolucao-pendente',
        returnedAt: desired.returnedAt,
      })
      continue
    }
    if (existing.origin !== 'auto') continue

    const patch = {}
    if (desired.returnedAt === '') {
      if (existing.returnRemoved !== true) patch.returnRemoved = true
    } else {
      if (existing.returnedAt !== desired.returnedAt) patch.returnedAt = desired.returnedAt
      if (existing.returnRemoved === true) patch.returnRemoved = null
    }
    if (existing.unit !== desired.unit) patch.unit = desired.unit
    if ((existing.processRef ?? '') !== desired.processRef) patch.processRef = desired.processRef
    if (Object.keys(patch).length > 0) updates.push({ id: existing.id, revision: existing.revision, patch })
  }

  // Lavação automática de um contêiner que saiu do processo: marca, nunca apaga.
  for (const wash of washes) {
    if (wash.origin !== 'auto' || wash.processId !== process.id || seen.has(wash.id) || wash.returnRemoved === true) continue
    updates.push({ id: wash.id, revision: wash.revision, patch: { returnRemoved: true } })
  }
  return { creates, updates }
}

// Depois de salvar UM processo: `existingWashes` = todas as lavações (a checagem de "mesmo evento" olha todas).
// -> { creates, updates }
export function planWashSync({ after, existingWashes = [], todayKey }) {
  const washes = Array.isArray(existingWashes) ? existingWashes : []
  return planProcess(after, washes, todayKey)
}

// Varredura: todos os processos contra todas as lavações. Cria só o que falta (também as devoluções de data futura que
// já viraram passado). -> { creates, updates }
export function reconcileWashes({ processes = [], washes = [], todayKey }) {
  const list = Array.isArray(washes) ? washes : []
  const creates = []
  const updates = []
  const planned = new Set()
  for (const process of Array.isArray(processes) ? processes : []) {
    // As criações do mesmo lote também contam para "mesmo evento" (dois processos com a mesma unidade e data).
    const plan = planProcess(process, [...list, ...creates], todayKey)
    for (const entry of plan.creates) {
      if (planned.has(entry.id)) continue
      planned.add(entry.id)
      creates.push(entry)
    }
    updates.push(...plan.updates)
  }
  return { creates, updates }
}

const hasReturnDate = (process) => processContainers(process).some((container) => dateOf(container.returnedAt) !== '')

// Aplica o plano: cria em lotes (o repositório pula o que já existe) e atualiza uma a uma (conflito de revisão vira falha
// contada: a reconciliação refaz). -> { created, updated, failed, error }
async function applyPlan(plan, actor) {
  let created = 0
  let updated = 0
  let failed = 0
  let firstError = null
  if (plan.creates.length > 0) {
    const result = await createControlWashes(plan.creates, actor)
    created = result.created
    if (result.failedAt !== null) {
      failed += plan.creates.length - result.failedAt
      firstError = result.error
    }
  }
  for (const update of plan.updates) {
    try {
      await updateControlWash(update.id, update.patch, { expectedRevision: update.revision }, actor)
      updated += 1
    } catch (error) {
      failed += 1
      firstError = firstError ?? error
    }
  }
  return { created, updated, failed, error: firstError }
}

// Chamado pela tela de Chegadas logo depois do `saveProcess` (só admin). Sem devolução no antes nem no depois não lê nada.
// Falha (parcial ou total) LANÇA: a tela avisa e a reconciliação refaz ao abrir Lavações. -> { created, updated }
export async function runWashSyncAfterProcessSave({ before, after, actor, todayKey = toDateKey(new Date()) }) {
  if (!hasReturnDate(before) && !hasReturnDate(after)) {
    return { created: 0, updated: 0 }
  }
  const existing = await listControlWashes()
  const result = await applyPlan(planWashSync({ after, existingWashes: existing, todayKey }), actor)
  if (result.failed > 0) throw result.error ?? new Error('Falha ao registrar a lavação.')
  return { created: result.created, updated: result.updated }
}

// Ao abrir /lavacoes: lê processos e lavações, aplica o mesmo planejamento e grava o que falta. -> { created, updated }
export async function runWashReconcile(actor, { todayKey = toDateKey(new Date()) } = {}) {
  const [processes, washes] = await Promise.all([listProcesses(), listControlWashes()])
  const result = await applyPlan(reconcileWashes({ processes, washes, todayKey }), actor)
  if (result.failed > 0) throw result.error ?? new Error('Falha ao conferir as devoluções.')
  return { created: result.created, updated: result.updated }
}
