import { useId } from 'react'
import Icon from '../../components/Icon'
import { getIntegrationSource } from './integrationSources'

// Aviso "Atualizações" (variante A do mock aprovado): botão redondo de 38 px, verde-claro, com pontinho, no
// grupo de ações da linha (1º item, junto de favoritar/arquivar). Só admin vê (quem monta decide).
//
// Comportamento do mock: o clique no botão NÃO abre o processo (a linha abre pelo clique na própria linha;
// `.ibtn` é excluído do clique da linha) — aqui o clique só não propaga. Passar o mouse ou focar com Tab
// mostra o tooltip leve com as fontes e a contagem. `entry` vem de `getVisibleIntegrationUpdate`
// ({ rowCount, sourceIds, allApplied }). `isFresh`: o processo PASSOU a pendente entre duas leituras
// (gira + pulso); na primeira carga o botão aparece parado.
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

export default function IntegrationRowFlag({ entry, isFresh = false }) {
  const tooltipId = useId()
  const count = entry?.rowCount ?? 0
  if (count <= 0) return null

  const isStill = prefersReducedMotion()
  const plural = count > 1
  const ariaLabel = `${count} ${plural ? 'atualizações' : 'atualização'} de integrações`
  const countLabel = entry.allApplied
    ? `${count} ${plural ? 'atualizações aplicadas' : 'atualização aplicada'}`
    : `${count} ${plural ? 'atualizações' : 'atualização'}`

  return (
    <button
      type="button"
      className={`upd-ibtn${isFresh && !isStill ? ' upd-ibtn--fresh' : ''}${isStill ? ' upd-ibtn--still' : ''}`}
      aria-label={ariaLabel}
      aria-describedby={tooltipId}
      onClick={(event) => event.stopPropagation()}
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
