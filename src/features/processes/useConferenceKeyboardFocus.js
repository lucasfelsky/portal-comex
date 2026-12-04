import { useEffect } from 'react'
import { CONFERENCE_BODY_KEYBOARD_CLASS } from './conferenceDevice'

// Tablet da Conferência: o teclado virtual não pode cobrir o campo em edição. Escuta `window.visualViewport` (a área
// realmente visível encolhe quando o teclado abre): abaixo de 75% da altura da janela liga `ccf-kbd-open` no <body> (o CSS
// esconde a barra de ações) e centraliza o campo focado (input/textarea/select dentro de `.ccf-page` ou `.ccf-psheet`).
// Sem `visualViewport` não faz nada. `ccf-kbd-open` é diferente de `ccf-kbd` (busca do celular, removida no blur) de propósito.
const KEYBOARD_RATIO = 0.75
const FIELD_SELECTOR = 'input, textarea, select'
const SCOPE_SELECTOR = '.ccf-page, .ccf-psheet'

function focusedFieldInScope() {
  const active = document.activeElement
  if (!active || typeof active.matches !== 'function') return null
  if (!active.matches(FIELD_SELECTOR)) return null
  return active.closest(SCOPE_SELECTOR) ? active : null
}

export default function useConferenceKeyboardFocus(enabled) {
  useEffect(() => {
    if (!enabled) return undefined
    const viewport = typeof window !== 'undefined' ? window.visualViewport : null
    if (!viewport) return undefined

    let isMounted = true
    const body = document.body

    function handleResize() {
      if (!isMounted) return
      const open = viewport.height < window.innerHeight * KEYBOARD_RATIO
      body.classList.toggle(CONFERENCE_BODY_KEYBOARD_CLASS, open)
      if (!open) return
      const field = focusedFieldInScope()
      field?.scrollIntoView?.({ block: 'center' })
    }

    viewport.addEventListener('resize', handleResize)
    return () => {
      isMounted = false
      viewport.removeEventListener('resize', handleResize)
      body.classList.remove(CONFERENCE_BODY_KEYBOARD_CLASS)
    }
  }, [enabled])
}
