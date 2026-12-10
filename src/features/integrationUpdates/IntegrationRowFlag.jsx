import { useCallback, useEffect, useId, useRef, useState } from 'react'
import Icon from '../../components/Icon'
import { getIntegrationSource } from './integrationSources'

// Aviso "Atualizações" (variante A do mock aprovado): botão redondo de 38 px, verde-claro, com pontinho, no
// grupo de ações da linha (1º item, junto de favoritar/arquivar). Só admin vê (quem monta decide).
//
// Comportamento do mock: o clique no botão NÃO abre o processo (a linha abre pelo clique na própria linha;
// `.ibtn` é excluído do clique da linha) — aqui o clique só não propaga. `entry` vem de
// `getVisibleIntegrationUpdate` ({ rowCount, sourceIds, allApplied }). `isFresh`: o processo PASSOU a pendente
// entre duas leituras (gira + pulso); na primeira carga o botão aparece parado.
//
// Tooltip leve com as fontes e a contagem, aberto por JS (mesmo padrão do `ErpHint`, decisão 3 do Lucas: "toque
// abre e fecha"): mouse em cima OU foco de teclado OU fixado pelo clique/toque. O 1º toque fixa, o 2º fecha, o toque
// fora e o Esc fecham. O `pointerType` separa o toque do mouse: o hover e o foco de compatibilidade que o
// navegador dispara depois do toque não abrem "solto" (e o `:hover` pegajoso do celular não mantém o balão).
// Teclado: o foco (Tab) abre o balão; Enter/Espaço seguem o gesto da linha (abrem o processo), como no mock.
// `variant="card"`: ponto menor no canto do cartão do celular (alvo de 44 px pelo ::before) e balão ancorado à
// direita, para não sair do cartão.
function describeSources(sourceIds) {
  const labels = []
  const seen = new Set()
  for (const id of sourceIds) {
    const source = getIntegrationSource(id)
    const label = source?.short ?? 'Integração'
    if (seen.has(label)) continue
    seen.add(label)
    labels.push({ key: id || label, label, color: source?.color ?? 'currentColor' })
  }
  return labels
}

// Movimento reduzido: sem CSS de media query neste bloco (guardas do styles.css), a decisão é aqui.
function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)')?.matches)
}

// Espaço vazio com a largura do botão (38 px + 4 px de margem): as linhas sem aviso reservam o mesmo lugar
// quando outra linha da fila tem o botão, para as colunas de datas não se deslocarem entre linhas.
export function IntegrationRowSlot() {
  return <span className="upd-ibtn-slot" aria-hidden="true" />
}

export default function IntegrationRowFlag({ entry, isFresh = false, variant = 'row' }) {
  const tooltipId = useId()
  const buttonRef = useRef(null)
  const pointerInitiatedRef = useRef(false)
  const [pinned, setPinned] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [keyboardFocused, setKeyboardFocused] = useState(false)
  const count = entry?.rowCount ?? 0
  const open = count > 0 && (pinned || hovered || keyboardFocused)

  const closeAll = useCallback(() => {
    setPinned(false)
    setHovered(false)
    setKeyboardFocused(false)
  }, [])

  // Esc fecha com o foco em qualquer lugar; toque/clique fora também.
  useEffect(() => {
    if (!open) return undefined

    function handleKeyDown(event) {
      if (event.key === 'Escape') closeAll()
    }

    function handleOutside(event) {
      if (buttonRef.current && !buttonRef.current.contains(event.target)) closeAll()
    }

    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('mousedown', handleOutside)
    document.addEventListener('touchstart', handleOutside)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('mousedown', handleOutside)
      document.removeEventListener('touchstart', handleOutside)
    }
  }, [open, closeAll])

  if (count <= 0) return null

  const isStill = prefersReducedMotion()
  const plural = count > 1
  const ariaLabel = `${count} ${plural ? 'atualizações' : 'atualização'} de integrações`
  const countLabel = entry.allApplied
    ? `${count} ${plural ? 'atualizações aplicadas' : 'atualização aplicada'}`
    : `${count} ${plural ? 'atualizações' : 'atualização'}`

  function handleClick(event) {
    // O clique no botão nunca abre o processo.
    event.stopPropagation()
    pointerInitiatedRef.current = false
    if (open && pinned) {
      // 2º clique/toque fecha (e solta hover/foco, senão o balão não sairia com o mouse ainda em cima).
      closeAll()
    } else {
      setPinned(true)
    }
  }

  return (
    <button
      type="button"
      ref={buttonRef}
      className={`upd-ibtn${variant === 'card' ? ' upd-ibtn--card' : ''}${open ? ' upd-ibtn--open' : ''}${isFresh && !isStill ? ' upd-ibtn--fresh' : ''}${isStill ? ' upd-ibtn--still' : ''}`}
      aria-label={ariaLabel}
      aria-describedby={tooltipId}
      onPointerDown={() => {
        pointerInitiatedRef.current = true
      }}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') setHovered(true)
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') setHovered(false)
      }}
      onFocus={() => {
        if (!pointerInitiatedRef.current) setKeyboardFocused(true)
      }}
      onBlur={() => {
        pointerInitiatedRef.current = false
        setKeyboardFocused(false)
      }}
      onClick={handleClick}
    >
      <Icon name="refresh" size={18} strokeWidth={1.9} />
      <i className="upd-ibtn__dot" aria-hidden="true" />
      <span className="upd-mini" id={tooltipId} role="tooltip">
        {describeSources(entry.sourceIds).map((source) => (
          <span key={source.key}>
            <i className="upd-src-dot" style={{ '--c': source.color }} aria-hidden="true" />
            {source.label}
          </span>
        ))}
        <span className="upd-mini__count">{countLabel} · abra o processo</span>
      </span>
    </button>
  )
}
