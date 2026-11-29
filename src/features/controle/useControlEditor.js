import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CONTROL_REVISION_CONFLICT_CODE, getControl, updateControlEdits } from '../../services/controlsRepository'
import { listControlTariffs } from '../../services/controlTariffsRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { applyEditSession, applyItemValues, buildEditPatch, commitCellText, createEditSession, setCellText, validateEditSession } from './controlEditing'
import { computeControl } from './controlEngine'

const NO_ERRORS = { valid: true, errors: [] }

// Sessão de edição de valores da página /controle/:controlId (C3b). Vive no nível da página (não na aba): trocar de
// aba não perde o que foi digitado. Devolve a prévia (controle + resultado do motor), o estado sujo, a validação e as
// ações (iniciar, digitar, salvar, descartar). Uma gravação = uma revisão: `updateControlEdits` com trava de revisão.
export default function useControlEditor({ control, profile, onSaved }) {
  const [session, setSession] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [savedMessage, setSavedMessage] = useState('')
  const [tariffState, setTariffState] = useState({ status: 'idle', docs: [], error: '' })
  const [tariffToken, setTariffToken] = useState(0)
  const idCounter = useRef(0)
  const [idBase] = useState(() => `e${Math.random().toString(36).slice(2, 8)}`)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const editing = session !== null

  // Vigências (`controlTariffs`): lidas só ao entrar na edição.
  useEffect(() => {
    if (!editing) return undefined
    let isMounted = true

    async function load() {
      setTariffState({ status: 'loading', docs: [], error: '' })
      try {
        const docs = await listControlTariffs()
        if (isMounted) setTariffState({ status: 'ready', docs, error: '' })
      } catch (error) {
        if (isMounted) {
          setTariffState({ status: 'error', docs: [], error: buildActionErrorMessage('Não foi possível carregar as vigências das tarifas', error) })
        }
      }
    }

    load()
    return () => {
      isMounted = false
    }
  }, [editing, tariffToken])

  const preview = useMemo(() => (control && session ? applyEditSession(control, session) : control), [control, session])
  const result = useMemo(() => (preview ? computeControl(preview, preview.tariffs) : null), [preview])
  const patch = useMemo(() => (control && session ? buildEditPatch(control, session) : {}), [control, session])
  const validation = useMemo(() => (session ? validateEditSession(session) : NO_ERRORS), [session])
  const errors = useMemo(() => Object.fromEntries(validation.errors.filter((entry) => entry.cellKey).map((entry) => [entry.cellKey, entry.message])), [validation])
  const invalidCount = validation.errors.length
  const dirty = editing && (Object.keys(patch).length > 0 || invalidCount > 0)

  const createId = useCallback(() => {
    idCounter.current += 1
    return `${idBase}${idCounter.current}`
  }, [idBase])

  const start = useCallback(() => {
    if (!control) return
    setSession(createEditSession(control))
    setSaveError('')
    setConflict(false)
    setSavedMessage('')
  }, [control])

  const discard = useCallback(() => {
    setSession(null)
    setSaveError('')
    setConflict(false)
  }, [])

  const update = useCallback((change) => setSession((current) => (current ? change(current) : current)), [])
  const setText = useCallback((cellKey, text) => setSession((current) => (current ? setCellText(current, cellKey, text) : current)), [])
  // "Preencher com o DBCorp" (C4.3): valores de fora entram na sessão (quem grava é o "Salvar alterações").
  const applyValues = useCallback((changes) => setSession((current) => (current ? applyItemValues(current, changes) : current)), [])
  const commit = useCallback((cellKey) => setSession((current) => (current ? commitCellText(current, cellKey) : current)), [])

  // -> { ok, firstCellKey? }. Com erro de validação não grava e devolve a 1ª célula com erro (a tela foca nela).
  async function save() {
    if (!session || saving) return { ok: false }
    if (!validation.valid) return { ok: false, firstCellKey: validation.errors.find((entry) => entry.cellKey)?.cellKey ?? null }
    if (Object.keys(patch).length === 0) {
      setSession(null)
      return { ok: true }
    }
    setSaving(true)
    setSaveError('')
    try {
      await updateControlEdits(control.id, patch, { expectedRevision: control.revision }, profile)
      const updated = await getControl(control.id)
      if (!mounted.current) return { ok: true }
      setSession(null)
      setSavedMessage('Alterações salvas.')
      onSaved?.(updated)
      return { ok: true }
    } catch (error) {
      if (mounted.current) {
        if (error?.code === CONTROL_REVISION_CONFLICT_CODE) setConflict(true)
        else setSaveError(buildActionErrorMessage('Não foi possível salvar as alterações', error))
      }
      return { ok: false }
    } finally {
      if (mounted.current) setSaving(false)
    }
  }

  // Conflito de revisão: recarrega o controle gravado por outra sessão e descarta a edição local.
  async function reloadAndDiscard() {
    try {
      const fresh = await getControl(control.id)
      if (!mounted.current) return
      setSession(null)
      setConflict(false)
      setSaveError('')
      onSaved?.(fresh)
    } catch (error) {
      if (mounted.current) setSaveError(buildActionErrorMessage('Não foi possível recarregar o controle', error))
    }
  }

  return {
    editing,
    session,
    control: preview,
    result,
    patch,
    dirty,
    saving,
    saveError,
    conflict,
    savedMessage,
    errors,
    invalidCount,
    createId,
    start,
    discard,
    update,
    setText,
    commit,
    applyValues,
    save,
    reloadAndDiscard,
    dismissSaved: () => setSavedMessage(''),
    tariffs: { ...tariffState, reload: () => setTariffToken((token) => token + 1) },
  }
}
