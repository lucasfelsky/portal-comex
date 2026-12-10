import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import useMediaQuery from '../../hooks/useMediaQuery'
import {
  isPermissionDeniedError,
  loadIntegrationUpdateForForm,
  markIntegrationUpdatesSeen,
} from '../../services/integrationUpdatesRepository'
import { applyOperationsFor, buildIntegrationFormMarks, decisionKeyOf } from './integrationFormModel'

// Aviso "Atualizações" no formulário "Editar processo" (fatia 7a). Só Admin/COMEX (quem monta decide por `enabled`).
// Lê `integrationUpdates/{processId}` UMA vez (sem listener) e entrega ao formulário os marcadores por campo e o
// banner. Leitura negada pelas rules ou falha de rede: o formulário segue sem marcadores (nunca quebra).
//
// Decisões do Admin ficam SÓ no estado deste hook (nada vai para o documento além do "visto"):
//   - "Aplicar": grava o valor do Hub NO RASCUNHO via `onDraftChange` (o mesmo callback do chip ERP); só persiste no
//     "Salvar alterações" do formulário;
//   - "Desfazer": devolve ao rascunho o valor que o campo tinha antes do "Aplicar";
//   - "Manter o meu" / "Rever": só escondem/mostram o pedido de decisão nesta abertura do formulário.
// "Marcar como visto" usa `markIntegrationUpdatesSeen` com o `lastAt` exatamente como veio do documento.
const COARSE_POINTER_QUERY = '(pointer: coarse)'
const NO_ENTRY_STATE = Object.freeze({ processId: '', entry: null, loaded: false })

function buildActionErrorMessage(prefix, error) {
  const details = error?.code ?? error?.message
  return details ? `${prefix} (${details})` : prefix
}

export default function useIntegrationFormMarks({
  enabled = false,
  processId = '',
  draft = null,
  onDraftChange,
  actor = null,
  onSeen,
} = {}) {
  const [state, setState] = useState(NO_ENTRY_STATE)
  const [kept, setKept] = useState({})
  const [applied, setApplied] = useState({})
  const [isMarking, setIsMarking] = useState(false)
  const [message, setMessage] = useState('')
  const [seenNonce, setSeenNonce] = useState(0)
  const isMountedRef = useRef(true)
  const requestRef = useRef(0)
  const touch = useMediaQuery(COARSE_POINTER_QUERY)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  const read = useCallback(async () => {
    const requestId = (requestRef.current += 1)
    const entry = await loadIntegrationUpdateForForm(processId)
    if (!isMountedRef.current || requestId !== requestRef.current) return undefined
    setState({ processId, entry, loaded: true })
    return entry
  }, [processId])

  useEffect(() => {
    if (!enabled || !processId) return undefined
    let isMounted = true
    read().catch((error) => {
      if (!isMounted) return
      // Sem permissão (não-admin no limite das rules) é esperado e silencioso; o resto vai para o console.
      if (!isPermissionDeniedError(error)) {
        console.warn(buildActionErrorMessage('Não foi possível carregar as atualizações das integrações.', error))
      }
      setState({ processId, entry: null, loaded: true })
    })
    return () => {
      isMounted = false
      requestRef.current += 1
    }
  }, [enabled, processId, read])

  const entry = enabled && state.processId === processId ? state.entry : null

  const model = useMemo(() => buildIntegrationFormMarks({ entry, draft, kept, applied }), [entry, draft, kept, applied])

  const apply = useCallback(
    (field) => {
      const operations = applyOperationsFor({ entry, draft, field })
      if (operations.length === 0) return
      const key = decisionKeyOf(field)
      setApplied((current) => ({
        ...current,
        [key]: Object.fromEntries(operations.map((operation) => [operation.field, operation.previous])),
      }))
      setKept((current) => ({ ...current, [key]: false }))
      for (const operation of operations) onDraftChange?.(operation.field, operation.value)
    },
    [draft, entry, onDraftChange]
  )

  const undo = useCallback(
    (field) => {
      const key = decisionKeyOf(field)
      const previous = applied[key]
      if (!previous) return
      for (const [member, value] of Object.entries(previous)) onDraftChange?.(member, value)
      setApplied((current) => {
        const next = { ...current }
        delete next[key]
        return next
      })
    },
    [applied, onDraftChange]
  )

  const keep = useCallback((field) => setKept((current) => ({ ...current, [decisionKeyOf(field)]: true })), [])
  const review = useCallback((field) => setKept((current) => ({ ...current, [decisionKeyOf(field)]: false })), [])

  // -> 'ok' | 'stale' | 'error'
  const markSeen = useCallback(async () => {
    if (!entry || isMarking) return 'error'
    setIsMarking(true)
    setMessage('')
    try {
      await markIntegrationUpdatesSeen(processId, entry.lastAt, { actor })
    } catch (error) {
      let result = 'error'
      let next = buildActionErrorMessage('Não foi possível marcar como visto.', error)
      if (isPermissionDeniedError(error)) {
        // Trava otimista das rules (`seenUpTo == lastAt`): chegou aviso mais novo depois da leitura, ou o doc já foi visto.
        try {
          const fresh = await read()
          if (fresh === undefined) return 'error'
          if (fresh && fresh.lastAt !== entry.lastAt) {
            result = 'stale'
            next = 'Chegou uma atualização nova enquanto você olhava. Revise e marque como visto de novo.'
          } else {
            next = 'Sem permissão para marcar como visto.'
          }
        } catch (reloadError) {
          next = buildActionErrorMessage('Não foi possível atualizar o aviso.', reloadError)
        }
      }
      if (isMountedRef.current) setMessage(next)
      return result
    } finally {
      if (isMountedRef.current) setIsMarking(false)
    }
    if (isMountedRef.current) {
      // O que a leitura tinha como novo passa a visto: some o verde; o âmbar depende só de o Hub discordar.
      setState((current) =>
        current.processId === processId && current.entry
          ? { ...current, entry: { ...current.entry, seenUpTo: entry.lastAt } }
          : current
      )
      setSeenNonce((current) => current + 1)
    }
    onSeen?.(processId)
    return 'ok'
  }, [actor, entry, isMarking, onSeen, processId, read])

  return {
    enabled: Boolean(enabled),
    loaded: state.processId === processId && state.loaded,
    touch,
    fields: model.fields,
    banner: model.banner,
    isMarking,
    message,
    seenNonce,
    apply,
    undo,
    keep,
    review,
    markSeen,
  }
}
