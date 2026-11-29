// Registro automático dos prazos (C7), parte com I/O. Mesmo padrão do washSync.js: NO NAVEGADOR (admin), sem Cloud Function.
// Roda ao abrir /prazos (todos os cartões), ao abrir o detalhe do controle e logo depois de salvar o packing list (BL).
// Idempotente: se nada muda, não grava (rodar 2 vezes = 1 gravação). Cada gravação usa `updateControlDeadlines` com a trava de
// revisão: conflito = pula (tenta de novo na próxima abertura), nada é sobrescrito. Controle histórico nunca é tocado.
import { CONTROL_REVISION_CONFLICT_CODE, updateControlDeadlines } from '../../services/controlsRepository'
import { listProcessDocuments } from '../../services/processDocumentsRepository'
import { listProcesses } from '../../services/processesRepository'
import { isHistoricControl } from './controlDeadlines'
import { AUTO_DEADLINE_EVENTS, hasOpenAutoDeadline, needsDocuments, planAutoDeadlines, readAutoEvents } from './prazosAutoEvents'

// Um controle. -> { status: 'updated' | 'unchanged' | 'skipped' | 'conflict' | 'error', changed: [chaves] }
// `process` = processo de Chegadas do controle (ou null: então só o evento do BL, que vem do próprio controle, pode valer).
export async function runAutoDeadlinesForControl(control, { process = null, actor = null, todayKey } = {}) {
  if (!control || typeof control.id !== 'string' || isHistoricControl(control)) return { status: 'skipped', changed: [] }
  let documents = []
  if (needsDocuments(control, process)) {
    try {
      documents = await listProcessDocuments(control.processId)
    } catch {
      documents = [] // sem ler os documentos, só o que não depende deles pode valer
    }
  }
  const { deadlines, changed } = planAutoDeadlines(control, readAutoEvents({ control, process, documents }), todayKey)
  if (changed.length === 0) return { status: 'unchanged', changed }
  try {
    // Histórico (C9): registro "Automático" com o evento (o 1º prazo preenchido), autor = quem estava na tela.
    const history = { auto: true, event: AUTO_DEADLINE_EVENTS[changed[0]] }
    await updateControlDeadlines(control.id, deadlines, { expectedRevision: control.revision, history }, actor)
    return { status: 'updated', changed }
  } catch (error) {
    if (error?.code === CONTROL_REVISION_CONFLICT_CODE) return { status: 'conflict', changed: [] }
    return { status: 'error', changed: [] }
  }
}

// Vários controles (os cartões de /prazos), `concurrency` por vez. `processesById`: Map ou objeto id -> processo.
// -> { updated: [{ id, changed }], skipped, conflicts, errors } (contagens; `updated` traz os ids para reler)
export async function runAutoDeadlinesReconcile(controls, { processesById = null, actor = null, todayKey, concurrency = 4 } = {}) {
  const list = Array.isArray(controls) ? controls : []
  const lookup = (id) => (processesById instanceof Map ? processesById.get(id) : processesById?.[id]) ?? null
  const result = { updated: [], skipped: 0, conflicts: 0, errors: 0 }
  let cursor = 0
  async function worker() {
    while (cursor < list.length) {
      const control = list[cursor]
      cursor += 1
      const outcome = await runAutoDeadlinesForControl(control, { process: lookup(control?.processId), actor, todayKey })
      if (outcome.status === 'updated') result.updated.push({ id: control.id, changed: outcome.changed })
      else if (outcome.status === 'conflict') result.conflicts += 1
      else if (outcome.status === 'error') result.errors += 1
      else result.skipped += 1
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, list.length)) }, worker))
  return result
}

// Ao abrir o detalhe do controle: só busca o processo se há prazo aberto com evento automático (senão não lê nada).
export async function runAutoDeadlinesOnOpen(control, { actor = null, todayKey } = {}) {
  if (!control || isHistoricControl(control) || !hasOpenAutoDeadline(control)) return { status: 'skipped', changed: [] }
  let process = null
  try {
    const list = await listProcesses()
    process = list.find((item) => item.id === control.processId) ?? null
  } catch {
    process = null
  }
  return runAutoDeadlinesForControl(control, { process, actor, todayKey })
}
