// Dica em pop-up do Controle (PTAX com margem, "calculados pelo ETD"): o texto de apoio não ocupa espaço na tela e abre
// ao passar o mouse, focar pelo teclado ou tocar (toque abre e fecha; Esc e toque fora fecham). O texto fica sempre no
// DOM (`role="tooltip"` ligado por `aria-describedby`): o leitor de tela lê a mesma informação.

import { useEffect, useId, useRef, useState } from 'react'

export default function ControlHint({ children, tip, className = '', ariaLabel }) {
  const tipId = useId()
  const rootRef = useRef(null)
  const [pinned, setPinned] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const open = !dismissed && (pinned || hovered || focused)

  useEffect(() => {
    if (!open) return undefined
    function handleKeyDown(event) {
      if (event.key !== 'Escape') return
      setPinned(false)
      setDismissed(true)
    }
    function handlePointerDown(event) {
      if (rootRef.current?.contains(event.target)) return
      setPinned(false)
      setFocused(false)
    }
    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('pointerdown', handlePointerDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('pointerdown', handlePointerDown)
    }
  }, [open])

  return (
    <span className="ctl-hint" ref={rootRef}>
      <button
        type="button"
        className={`ctl-hint__btn ${className}`.trim()}
        aria-label={ariaLabel}
        aria-describedby={tipId}
        onClick={() => {
          setDismissed(false)
          setPinned((current) => !current)
        }}
        onPointerEnter={(event) => {
          if (event.pointerType && event.pointerType !== 'mouse') return
          setDismissed(false)
          setHovered(true)
        }}
        onPointerLeave={() => setHovered(false)}
        onFocus={(event) => {
          let keyboard = true
          try {
            keyboard = event.currentTarget.matches(':focus-visible')
          } catch {
            keyboard = true
          }
          if (!keyboard) return
          setDismissed(false)
          setFocused(true)
        }}
        onBlur={() => setFocused(false)}
      >
        {children}
      </button>
      <span id={tipId} role="tooltip" className={`ctl-hint__tip${open ? ' ctl-hint__tip--open' : ''}`}>
        {tip}
      </span>
    </span>
  )
}
