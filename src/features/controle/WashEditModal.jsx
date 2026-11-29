import { useEffect, useMemo, useState } from 'react'
import ConfirmDialog from '../../components/ConfirmDialog'
import Modal from '../../components/Modal'
import { createControlWashes, deleteControlWash, generateManualWashId, updateControlWash, CONTROL_WASH_REVISION_CONFLICT_CODE } from '../../services/controlWashesRepository'
import { listProcesses } from '../../services/processesRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { normalizeComparableText } from '../processes/processStatus'
import {
  CONTROL_WASH_MAX_AMOUNT,
  CONTROL_WASH_MAX_NOTES,
  CONTROL_WASH_MAX_PROCESS_REF,
  CONTROL_WASH_MAX_UNIT,
  CONTROL_WASH_SCHEMA_VERSION,
  CONTROL_WASH_STATUSES,
  parseWashAmount,
} from './controlWashes'
import { isValidDateKey } from './controlTariffs'
import './controle.css'
import './controle-washes.css'

const CONFLICT_MESSAGE = 'A lavação mudou em outra sessão. Recarregue.'
const MAX_PROCESS_OPTIONS = 40

const amountToText = (value) => (typeof value === 'number' ? value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '')
const processTitle = (process) => String(process?.name ?? '').trim() || String(process?.processNumber ?? '').trim() || String(process?.id ?? '')

// Modal "Editar lavação" (valor, datas e observação de uma lavação existente) e "Nova lavação" (`wash` nulo: processo
// opcional, unidade, datas, valor, status e observação; grava com `origin: 'manual'`). Só grava em "Salvar".
// onSaved(patch, revision): edição (o patch tem só o que mudou; valor vazio remove a chave) | onSaved(): criação.
export default function WashEditModal({ wash, profile, onClose, onSaved, onDeleted }) {
  const isCreate = wash === null
  const [form, setForm] = useState(() => ({
    unit: wash?.unit ?? '',
    status: wash?.status ?? 'devolucao-pendente',
    amount: amountToText(wash?.amountBrl),
    returnedAt: wash?.returnedAt ?? '',
    paidAt: wash?.paidAt ?? '',
    notes: wash?.notes ?? '',
  }))
  const [processId, setProcessId] = useState('')
  const [processQuery, setProcessQuery] = useState('')
  const [processes, setProcesses] = useState({ status: isCreate ? 'loading' : 'idle', list: [], error: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)

  useEffect(() => {
    if (!isCreate) return undefined
    let isMounted = true

    async function load() {
      try {
        const list = await listProcesses()
        if (isMounted) setProcesses({ status: 'ready', list: list.filter((process) => !process.archived), error: '' })
      } catch (loadError) {
        if (isMounted) setProcesses({ status: 'error', list: [], error: buildActionErrorMessage('Não foi possível carregar os processos', loadError) })
      }
    }

    load()
    return () => {
      isMounted = false
    }
  }, [isCreate])

  const processOptions = useMemo(() => {
    const term = normalizeComparableText(processQuery.trim())
    const list = term === '' ? processes.list : processes.list.filter((process) => normalizeComparableText(processTitle(process)).includes(term))
    return list.slice(0, MAX_PROCESS_OPTIONS)
  }, [processes.list, processQuery])

  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }))

  async function save(event) {
    event.preventDefault()
    if (busy) return
    setError('')

    const unit = form.unit.trim()
    if (isCreate && (unit === '' || unit.length > CONTROL_WASH_MAX_UNIT)) return setError(`Informe a unidade (até ${CONTROL_WASH_MAX_UNIT} caracteres).`)
    const amount = parseWashAmount(form.amount)
    if (!amount.valid) return setError(`Informe o valor como 1.500,00 (de 0 a ${CONTROL_WASH_MAX_AMOUNT.toLocaleString('pt-BR')}).`)
    for (const [key, label] of [['returnedAt', 'devolução'], ['paidAt', 'pagamento']]) {
      if (form[key] !== '' && !isValidDateKey(form[key])) return setError(`A data de ${label} é inválida.`)
    }
    const notes = form.notes.trim()
    if (notes.length > CONTROL_WASH_MAX_NOTES) return setError(`A observação passa de ${CONTROL_WASH_MAX_NOTES} caracteres.`)

    setBusy(true)
    try {
      if (isCreate) {
        const process = processes.list.find((item) => item.id === processId)
        const entry = {
          id: generateManualWashId(),
          schemaVersion: CONTROL_WASH_SCHEMA_VERSION,
          origin: 'manual',
          processRef: process ? processTitle(process).slice(0, CONTROL_WASH_MAX_PROCESS_REF) : '',
          unit,
          status: form.status,
          ...(process ? { processId: process.id } : {}),
          ...(form.returnedAt ? { returnedAt: form.returnedAt } : {}),
          ...(form.paidAt ? { paidAt: form.paidAt } : {}),
          ...(amount.value !== null ? { amountBrl: amount.value } : {}),
          ...(notes ? { notes } : {}),
        }
        const result = await createControlWashes([entry], profile)
        if (result.failedAt !== null) throw result.error
        onSaved()
        onClose()
        return
      }

      const patch = {}
      const next = { amountBrl: amount.value, returnedAt: form.returnedAt || null, paidAt: form.paidAt || null, notes: notes || null }
      for (const [key, value] of Object.entries(next)) {
        if ((wash[key] ?? null) !== value) patch[key] = value
      }
      if (Object.keys(patch).length === 0) {
        onClose()
        return
      }
      const { revision } = await updateControlWash(wash.id, patch, { expectedRevision: wash.revision }, profile)
      onSaved(patch, revision)
      onClose()
    } catch (saveError) {
      setError(
        saveError?.code === CONTROL_WASH_REVISION_CONFLICT_CODE
          ? CONFLICT_MESSAGE
          : buildActionErrorMessage(isCreate ? 'Não foi possível criar a lavação' : 'Não foi possível salvar a lavação', saveError)
      )
      setBusy(false)
    }
  }

  async function remove() {
    if (busy || isCreate) return
    setBusy(true)
    setError('')
    try {
      await deleteControlWash(wash.id, { expectedRevision: wash.revision }, profile)
      setConfirmDelete(false)
      onDeleted?.(wash)
      onClose()
    } catch (deleteError) {
      setConfirmDelete(false)
      setError(
        deleteError?.code === CONTROL_WASH_REVISION_CONFLICT_CODE
          ? CONFLICT_MESSAGE
          : buildActionErrorMessage('Não foi possível excluir a lavação', deleteError)
      )
      setBusy(false)
    }
  }

  return (
    <Modal open onClose={busy ? () => {} : onClose} title={isCreate ? 'Nova lavação' : `Editar lavação · ${wash.unit}`} wide>
      <form onSubmit={save} noValidate>
        <div className="ctl-wash-form">
          {isCreate ? (
            <>
              <label className="ctl-wash-field ctl-wash-field--wide">
                Processo (opcional)
                <input type="search" placeholder="Buscar processo" aria-label="Buscar processo" value={processQuery} onChange={(event) => setProcessQuery(event.target.value)} />
                <select aria-label="Processo" value={processId} onChange={(event) => setProcessId(event.target.value)}>
                  <option value="">Sem processo</option>
                  {processId && !processOptions.some((process) => process.id === processId) ? (
                    <option value={processId}>{processTitle(processes.list.find((process) => process.id === processId))}</option>
                  ) : null}
                  {processOptions.map((process) => (
                    <option key={process.id} value={process.id}>
                      {processTitle(process)}
                    </option>
                  ))}
                </select>
                {processes.status === 'loading' ? <small>Carregando os processos…</small> : null}
                {processes.status === 'error' ? <small role="alert">{processes.error}</small> : null}
              </label>
              <label className="ctl-wash-field">
                Unidade
                <input type="text" value={form.unit} maxLength={CONTROL_WASH_MAX_UNIT} onChange={set('unit')} aria-label="Unidade" />
              </label>
              <label className="ctl-wash-field">
                Status
                <select value={form.status} onChange={set('status')} aria-label="Status">
                  {CONTROL_WASH_STATUSES.map((status) => (
                    <option key={status.key} value={status.key}>
                      {status.label}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : null}
          <label className="ctl-wash-field">
            Valor (R$)
            <input type="text" inputMode="decimal" placeholder="1.500,00" value={form.amount} onChange={set('amount')} aria-label="Valor" />
          </label>
          <label className="ctl-wash-field">
            Data de devolução
            <input type="date" value={form.returnedAt} onChange={set('returnedAt')} aria-label="Data de devolução" />
          </label>
          <label className="ctl-wash-field">
            Data de pagamento
            <input type="date" value={form.paidAt} onChange={set('paidAt')} aria-label="Data de pagamento" />
          </label>
          <label className="ctl-wash-field ctl-wash-field--wide">
            Observação
            <textarea value={form.notes} maxLength={CONTROL_WASH_MAX_NOTES} onChange={set('notes')} aria-label="Observação" />
          </label>
        </div>
        {error ? (
          <div className="error-banner" role="alert" style={{ marginTop: 12 }}>
            {error}
          </div>
        ) : null}
        <div className="ctl-wash-actions">
          {!isCreate ? (
            <button type="button" className="secondary-button ctl-wash-delete" onClick={() => setConfirmDelete(true)} disabled={busy}>
              Excluir lavação
            </button>
          ) : null}
          <button type="button" className="secondary-button" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button type="submit" className="primary-button" disabled={busy}>
            {busy ? 'Salvando…' : isCreate ? 'Criar lavação' : 'Salvar'}
          </button>
        </div>
      </form>
      {!isCreate ? (
        <ConfirmDialog
          open={confirmDelete}
          title="Excluir lavação?"
          message={`A lavação de ${wash.unit} será apagada e não dá para desfazer. Se o contêiner ainda constar em Chegadas com data de devolução e não houver outra lavação da mesma unidade neste processo, ela volta como "Devolução pendente".`}
          confirmLabel="Excluir"
          cancelLabel="Cancelar"
          tone="danger"
          busy={busy}
          busyLabel="Excluindo…"
          onConfirm={remove}
          onCancel={() => setConfirmDelete(false)}
        />
      ) : null}
    </Modal>
  )
}
