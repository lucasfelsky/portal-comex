import { useEffect, useRef, useState } from 'react'
import { describeNextShippingResult } from './nextShippingMessages'

// Botao "Atualizar pela Next Shipping" do bloco "Embarque e transito" (so' admin: quem monta a tela so' passa
// `onRefresh` para admin). `onRefresh()` devolve { outcome, counts }; o texto do resultado fica ao lado do botao.
// Mesmo padrao dos demais componentes assincronos: guarda `isMounted` para nao atualizar estado depois de desmontar.
export default function NextShippingRefreshButton({ onRefresh }) {
  const [isLoading, setIsLoading] = useState(false)
  const [message, setMessage] = useState('')
  const [isError, setIsError] = useState(false)
  const isMountedRef = useRef(true)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  if (typeof onRefresh !== 'function') return null

  async function handleClick() {
    setIsLoading(true)
    setMessage('')
    setIsError(false)
    try {
      const result = await onRefresh()
      if (!isMountedRef.current) return
      const text = describeNextShippingResult(result)
      setMessage(text)
      setIsError(String(result?.outcome ?? '').startsWith('abortado:'))
    } catch (error) {
      if (!isMountedRef.current) return
      const details = error?.code ?? error?.message
      setMessage(`Não foi possível atualizar pela Next Shipping${details ? ` (${details})` : ''}.`)
      setIsError(true)
    } finally {
      if (isMountedRef.current) setIsLoading(false)
    }
  }

  return (
    <>
      <button type="button" className="ghost-button ghost-button--secondary" onClick={handleClick} disabled={isLoading}>
        {isLoading ? 'Atualizando…' : 'Atualizar pela Next Shipping'}
      </button>
      {message ? (
        <span role={isError ? 'alert' : 'status'} className={isError ? 'form-error' : 'muted'}>
          {message}
        </span>
      ) : null}
    </>
  )
}
