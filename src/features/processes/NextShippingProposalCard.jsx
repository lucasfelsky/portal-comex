import { useEffect, useRef, useState } from 'react'

// Sugestao da Next Shipping para o processo (so' admin): lista o que mudaria e deixa o admin APLICAR ou IGNORAR.
// A Next nao altera o processo sozinha. `proposal` = { signature, changes:[{label, from, to}] } (ver
// `normalizeNextShippingProposal`); `onApply()` / `onDismiss()` falham com erro -> a mensagem aparece aqui.
// Componente de apresentacao: importa so' modulos puros (os testes de tela mockam modulos com lista fechada).
export default function NextShippingProposalCard({ proposal, onApply, onDismiss }) {
  const [busyAction, setBusyAction] = useState('')
  const [errorMessage, setErrorMessage] = useState('')
  const isMountedRef = useRef(true)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  if (!proposal || !Array.isArray(proposal.changes) || proposal.changes.length === 0) return null

  async function run(action, handler, failurePrefix) {
    if (typeof handler !== 'function') return
    setBusyAction(action)
    setErrorMessage('')
    try {
      await handler()
    } catch (error) {
      if (!isMountedRef.current) return
      // A callable devolve mensagem pt-BR pronta (ex.: "O processo foi alterado depois da sugestão...").
      const details = error?.message ?? error?.code
      setErrorMessage(`${failurePrefix}${details ? ` (${details})` : ''}.`)
    } finally {
      if (isMountedRef.current) setBusyAction('')
    }
  }

  const isBusy = busyAction !== ''

  return (
    <section className="next-shipping-proposal" aria-label="Atualização da Next Shipping">
      <p className="next-shipping-proposal__title">A Next Shipping trouxe uma atualização para este processo.</p>
      <ul className="next-shipping-proposal__changes">
        {proposal.changes.map((change) => (
          <li key={change.field ?? change.label}>
            <strong>{change.label}:</strong> {change.from} → {change.to}
          </li>
        ))}
      </ul>
      <div className="process-transit__actions">
        <button
          type="button"
          className="primary-button"
          disabled={isBusy}
          onClick={() => run('apply', onApply, 'Não foi possível aplicar a atualização')}
        >
          {busyAction === 'apply' ? 'Aplicando…' : 'Aplicar atualização'}
        </button>
        <button
          type="button"
          className="ghost-button ghost-button--secondary"
          disabled={isBusy}
          onClick={() => run('dismiss', onDismiss, 'Não foi possível ignorar a atualização')}
        >
          {busyAction === 'dismiss' ? 'Ignorando…' : 'Ignorar'}
        </button>
      </div>
      {errorMessage ? (
        <p role="alert" className="form-error">
          {errorMessage}
        </p>
      ) : null}
    </section>
  )
}
