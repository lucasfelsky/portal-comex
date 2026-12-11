import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import Icon from '../../components/Icon'
import {
  isPermissionDeniedError,
  loadIntegrationUpdate,
  markIntegrationUpdatesSeen,
} from '../../services/integrationUpdatesRepository'
import { INTEGRATION_SOURCES, getIntegrationSource, isSourceEligible } from './integrationSources'

// Aviso "Atualizações" no detalhe do processo, F4c desktop (variante A do mock aprovado). Só admin (quem monta
// decide). Botão compacto com contador ao lado de "Editar processo" e pop-up "antes -> agora" por grupo
// (fonte), faixa "Fontes deste processo" e rodapé "Última leitura" + "Marcar como visto". Sem pendência:
// "Em dia" desabilitado, com o `title` das fontes. Carrega 1 documento (sem listener) e recarrega depois de
// marcar como visto ou quando o servidor já gravou um aviso mais novo.
//
// Proposta da Next Shipping (`nextProposal`, só admin; vem de `normalizeNextShippingProposal`): a Next não aplica nada,
// então a proposta pendente entra no mesmo botão como um grupo "Next Shipping · proposta" (antes → proposto) com o
// atalho "Revisar e aplicar" (`onReviewNextProposal` leva ao card de Aplicar/Ignorar). Sem proposta o botão é
// exatamente o mesmo de antes.
//
// Interação (WCAG 1.4.13, mesmo modelo do `ErpHint`): abre por mouse (hover, 90 ms), por foco de teclado
// (90 ms) ou fixado por clique/toque (o 1o toque abre fixado, o 2o fecha; toque fora fecha); fecha 220 ms depois
// de o mouse/foco sair; Esc fecha de qualquer lugar e, se o foco estava dentro do pop-up, devolve o foco ao botão.
// Movimento reduzido: sem media query neste bloco de CSS (guardas do styles.css), a decisão é aqui, via
// `upd-wrap--still`.
const OPEN_DELAY_MS = 90
const CLOSE_DELAY_MS = 220
// Duração da saída do pop-up antes de o botão virar "Em dia" (igual ao mock).
const SETTLE_DELAY_MS = 260
const NO_KEYS = Object.freeze([])
const NO_CHANGES = Object.freeze([])
// A Next Shipping NAO é uma fonte do registro (`integrationSources.js`, espelho do servidor): ela não aplica nada,
// só propõe. A cor e o nome ficam aqui, só para o grupo "proposta" do pop-up.
const NEXT_SHIPPING_COLOR = '#7a3fc2'
const MINUS = '−'
const DASH = '—'

function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)')?.matches)
}

function buildActionErrorMessage(prefix, error) {
  const details = error?.code ?? error?.message
  return details ? `${prefix} (${details})` : prefix
}

// 'YYYY-MM-DD' | 'YYYY-MM-DDTHH:mm' | 'YYYY-MM-DD HH:mm' | 'YYYY-MM-DD HH:mm:ss' -> 'dd/mm/aaaa' [+ ' hh:mm'] (segundos não
// aparecem: o regex não é ancorado no fim); outro texto passa como está.
// Formatação manual do texto (sem objeto Date nem conversão para UTC): não muda de dia em BRT.
export function formatIntegrationValue(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text === '') return DASH
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}))?/.exec(text)
  if (!match) return text
  const date = `${match[3]}/${match[2]}/${match[1]}`
  return match[4] ? `${date} ${match[4]}` : date
}

export function formatDelta(deltaDays) {
  if (!Number.isInteger(deltaDays) || deltaDays === 0) return null
  const days = Math.abs(deltaDays)
  return `${deltaDays < 0 ? MINUS : '+'}${days} ${days === 1 ? 'dia' : 'dias'}`
}

const NO_GROUPS = Object.freeze([])

function plural(count, one, many) {
  return count === 1 ? one : many
}

function summarize(entry) {
  let held = 0
  let applied = 0
  for (const group of entry.groups) {
    for (const row of group.rows) {
      if (row.status === 'editado_a_mao') held += 1
      else applied += 1
    }
  }
  const total = applied + held
  if (held === 0) {
    return {
      title: `${total} ${plural(total, 'atualização automática', 'atualizações automáticas')}`,
      subtitle: `Já ${plural(total, 'aplicada', 'aplicadas')} ao processo pelas integrações. Antes → agora.`,
    }
  }
  const heldText = `${held} ${plural(held, 'não aplicada (editada', 'não aplicadas (editadas')} à mão)`
  return {
    title: `${total} ${plural(total, 'atualização', 'atualizações')}`,
    subtitle:
      applied === 0
        ? `Nada foi aplicado: ${plural(held, 'o valor foi editado', 'os valores foram editados')} à mão no Portal.`
        : `${applied} ${plural(applied, 'aplicada', 'aplicadas')} ao processo; ${heldText}. Antes → agora.`,
  }
}

// Fontes do processo (registro): ADMB Hub sempre + agentes de carga do processo. A importação manual da FUP
// não é fonte de integração e não aparece.
function getProcessSources(process) {
  return INTEGRATION_SOURCES.filter((source) => isSourceEligible(source, process))
}

// Carrega o aviso do processo (1 leitura, sem listener) e expõe recarregar/marcar como visto.
function useIntegrationUpdate({ processId, actor, onSeen }) {
  const [state, setState] = useState({ processId: '', entry: null, loaded: false, failed: false })
  const [isMarking, setIsMarking] = useState(false)
  const [message, setMessage] = useState({ kind: '', text: '' })
  const isMountedRef = useRef(true)
  const requestRef = useRef(0)
  // A leitura mais nova vence: se duas voltam fora de ordem, a antiga é descartada.
  const read = useCallback(async () => {
    const requestId = (requestRef.current += 1)
    const entry = await loadIntegrationUpdate(processId)
    if (!isMountedRef.current || requestId !== requestRef.current) return undefined
    setState({ processId, entry, loaded: true, failed: false })
    return entry
  }, [processId])

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!processId) return undefined
    // Efeito assíncrono: a leitura só chama setState depois do await (a rejeição vira "falhou", sem derrubar o detalhe).
    read().catch((error) => {
      console.warn(buildActionErrorMessage('Não foi possível carregar as atualizações das integrações.', error))
      if (isMountedRef.current) setState({ processId, entry: null, loaded: true, failed: true })
    })
    return () => {
      requestRef.current += 1
    }
  }, [processId, read])

  const isCurrent = state.processId === processId
  const entry = isCurrent ? state.entry : null

  // -> 'ok' (gravou) | 'stale' (aviso mais novo apareceu) | 'error'
  const markSeen = useCallback(async () => {
    if (!entry || isMarking) return 'error'
    setIsMarking(true)
    setMessage({ kind: '', text: '' })
    try {
      await markIntegrationUpdatesSeen(processId, entry.lastAt, { actor })
    } catch (error) {
      let result = 'error'
      let next = { kind: 'error', text: buildActionErrorMessage('Não foi possível marcar como visto.', error) }
      if (isPermissionDeniedError(error)) {
        // Trava otimista das rules: o servidor gravou um aviso mais novo (ou o doc já foi visto) depois da leitura.
        try {
          const fresh = await read()
          if (fresh === undefined) return 'error'
          if (fresh && fresh.lastAt !== entry.lastAt) {
            result = 'stale'
            next = { kind: 'stale', text: 'Chegou uma atualização nova enquanto você olhava. Revise e marque como visto de novo.' }
          } else if (!fresh) {
            // Outro admin já marcou, ou não há mais nada a mostrar: o botão vira "Em dia".
            next = { kind: '', text: '' }
          } else {
            next = { kind: 'error', text: 'Sem permissão para marcar como visto.' }
          }
        } catch (reloadError) {
          next = { kind: 'error', text: buildActionErrorMessage('Não foi possível atualizar o aviso.', reloadError) }
        }
      }
      if (isMountedRef.current) setMessage(next)
      return result
    } finally {
      if (isMountedRef.current) setIsMarking(false)
    }
    onSeen?.(processId)
    return 'ok'
  }, [actor, entry, isMarking, onSeen, processId, read])

  // Depois da saída do pop-up: confirma lendo o doc de novo (`pending` já é false -> `null` -> "Em dia").
  const settleSeen = useCallback(async () => {
    if (isMountedRef.current) setState({ processId, entry: null, loaded: true, failed: false })
    try {
      await read()
    } catch (error) {
      console.warn(buildActionErrorMessage('Não foi possível recarregar as atualizações das integrações.', error))
    }
  }, [processId, read])

  return { entry, loaded: isCurrent && state.loaded, failed: isCurrent && state.failed, isMarking, message, markSeen, settleSeen }
}

// `placement`: 'header' (padrão, cabeçalho F4c do desktop: pop-up ancorado à direita do botão) | 'stacked'
// (detalhe empilhado, tablet e celular: o botão mora numa linha própria acima das abas e o pop-up se ancora à
// linha inteira, com no máximo a largura dela, então nunca passa da tela; ver `.upd-wrap--stacked`).
export default function IntegrationUpdatesButton({
  processId,
  process,
  actor = null,
  onSeen,
  onHighlightChange,
  placement = 'header',
  nextProposal = null,
  onReviewNextProposal,
}) {
  const popId = useId()
  const wrapRef = useRef(null)
  const triggerRef = useRef(null)
  const timersRef = useRef({})
  const settleTimerRef = useRef(null)
  const pointerInitiatedRef = useRef(false)
  const skipFocusOpenRef = useRef(false)
  const [flags, setFlags] = useState({ pinned: false, hovered: false, focused: false })
  const { entry, loaded, failed, isMarking, message, markSeen, settleSeen } = useIntegrationUpdate({
    processId,
    actor,
    onSeen,
  })
  const nextChanges = Array.isArray(nextProposal?.changes) && nextProposal.changes.length > 0 ? nextProposal.changes : NO_CHANGES
  const hasNext = nextChanges.length > 0
  const open = (Boolean(entry) || hasNext) && (flags.pinned || flags.hovered || flags.focused)
  const isStill = prefersReducedMotion()

  const setFlagLater = useCallback((name, value, delay) => {
    window.clearTimeout(timersRef.current[name])
    timersRef.current[name] = window.setTimeout(() => {
      setFlags((current) => (current[name] === value ? current : { ...current, [name]: value }))
    }, delay)
  }, [])

  const closeAll = useCallback(() => {
    Object.values(timersRef.current).forEach((timer) => window.clearTimeout(timer))
    timersRef.current = {}
    setFlags({ pinned: false, hovered: false, focused: false })
  }, [])

  useEffect(
    () => () => {
      Object.values(timersRef.current).forEach((timer) => window.clearTimeout(timer))
      window.clearTimeout(settleTimerRef.current)
    },
    []
  )

  // Esc fecha com o foco em qualquer lugar; toque/clique fora também.
  useEffect(() => {
    if (!open) return undefined

    function handleKeyDown(event) {
      if (event.key !== 'Escape') return
      closeAll()
      const active = document.activeElement
      if (active && wrapRef.current?.contains(active) && active !== triggerRef.current) {
        // O foco estava dentro do pop-up: volta ao botão sem reabrir pelo foco.
        skipFocusOpenRef.current = true
        triggerRef.current?.focus()
      }
    }

    function handleOutside(event) {
      if (wrapRef.current && !wrapRef.current.contains(event.target)) closeAll()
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

  // Cartões do resumo do detalhe: contorno verde enquanto o pop-up está aberto (`cardKey` das linhas).
  const cardKeys = useMemo(() => {
    if (!entry) return NO_KEYS
    const keys = new Set()
    for (const group of entry.groups) {
      for (const row of group.rows) if (row.cardKey) keys.add(row.cardKey)
    }
    return keys.size > 0 ? Array.from(keys) : NO_KEYS
  }, [entry])

  useEffect(() => {
    if (!onHighlightChange) return undefined
    onHighlightChange(open ? cardKeys : NO_KEYS)
    return () => onHighlightChange(NO_KEYS)
  }, [open, cardKeys, onHighlightChange])

  const sources = useMemo(() => getProcessSources(process), [process])
  const sourcesLabel = sources.map((source) => source.short).join(', ')

  // Sem proposta da Next: igual a antes (leitura pendente ou falha, nada a mostrar). Com proposta, o botão aparece mesmo
  // que a leitura do Hub ainda não tenha voltado ou tenha falhado.
  if (!hasNext && (!loaded || failed)) return null

  const stackedClass = placement === 'stacked' ? ' upd-wrap--stacked' : ''

  if (!entry && !hasNext) {
    return (
      <div className={`upd-wrap${stackedClass}`}>
        <button
          type="button"
          className="upd-btn upd-btn--empty"
          disabled
          title={`Fontes deste processo: ${sourcesLabel || 'nenhuma'}. Nenhuma atualização automática nova.`}
        >
          <Icon name="check" size={18} strokeWidth={1.9} />
          Em dia
        </button>
      </div>
    )
  }

  const hubGroups = entry ? entry.groups : NO_GROUPS
  const count = (entry ? entry.rowCount : 0) + nextChanges.length
  const nextN = nextChanges.length
  const nextWord = plural(nextN, 'alteração', 'alterações')
  let title
  let subtitle
  if (entry) {
    const hubSummary = summarize(entry)
    title = hubSummary.title
    subtitle = hasNext
      ? `${hubSummary.subtitle} A Next Shipping também propôs ${nextN} ${nextWord} (ainda não aplicada${nextN === 1 ? '' : 's'}).`
      : hubSummary.subtitle
  } else {
    title = `${nextN} ${plural(nextN, 'alteração proposta', 'alterações propostas')} pela Next Shipping`
    subtitle = 'Nada foi aplicado ao processo. Revise e aplique ou ignore.'
  }
  const footIndex = hubGroups.length + (hasNext ? 1 : 0)

  function handleReviewNext() {
    closeAll()
    onReviewNextProposal?.()
  }

  function handleClick() {
    pointerInitiatedRef.current = false
    window.clearTimeout(timersRef.current.hovered)
    window.clearTimeout(timersRef.current.focused)
    if (open && flags.pinned) {
      // 2o clique/toque fecha (e solta hover/foco, senão o pop-up não sairia com o mouse ainda em cima).
      setFlags({ pinned: false, hovered: false, focused: false })
    } else {
      setFlags((current) => ({ ...current, pinned: true }))
    }
  }

  function handleMarkSeen() {
    markSeen().then((result) => {
      if (result !== 'ok') return
      closeAll()
      // O pop-up sai com a animação e só então o botão vira "Em dia"; com movimento reduzido, na hora.
      settleTimerRef.current = window.setTimeout(settleSeen, isStill ? 0 : SETTLE_DELAY_MS)
    })
  }

  return (
    <div
      className={`upd-wrap${stackedClass}${open ? ' upd-wrap--open' : ''}${isStill ? ' upd-wrap--still' : ''}`}
      ref={wrapRef}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') setFlagLater('hovered', true, OPEN_DELAY_MS)
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') setFlagLater('hovered', false, CLOSE_DELAY_MS)
      }}
      onPointerDown={() => {
        pointerInitiatedRef.current = true
      }}
      onFocus={() => {
        if (skipFocusOpenRef.current) {
          skipFocusOpenRef.current = false
          return
        }
        if (!pointerInitiatedRef.current) setFlagLater('focused', true, OPEN_DELAY_MS)
      }}
      onBlur={(event) => {
        if (wrapRef.current?.contains(event.relatedTarget)) return
        pointerInitiatedRef.current = false
        setFlagLater('focused', false, CLOSE_DELAY_MS)
      }}
    >
      <button
        type="button"
        ref={triggerRef}
        className="upd-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={popId}
        onClick={handleClick}
      >
        <Icon name="refresh" size={18} strokeWidth={1.9} className="upd-btn__spin" />
        Atualizações
        <span className="upd-btn__n">{count}</span>
      </button>
      <div
        id={popId}
        className="upd-pop"
        role="dialog"
        aria-label="Atualizações das integrações"
        aria-hidden={!open}
      >
        <div className="upd-pop__in">
          <div className="upd-pop__head" style={{ '--i': 0 }}>
            <div className="upd-pop__hd">
              <h3>{title}</h3>
              <p>{subtitle}</p>
            </div>
            <ul className="upd-srcpills" aria-label="Fontes deste processo">
              {sources.map((source) => (
                <li
                  className="upd-src-chip upd-src-chip--pill"
                  style={{ '--c': source.color }}
                  key={source.id}
                  title={`${source.name}${source.kind === 'agent' ? ' · agente de carga' : ''}`}
                >
                  <i className="upd-src-dot" aria-hidden="true" />
                  {source.short}
                </li>
              ))}
              {hasNext ? (
                <li
                  className="upd-src-chip upd-src-chip--pill"
                  style={{ '--c': NEXT_SHIPPING_COLOR }}
                  key="next-shipping"
                  title="Next Shipping · agente de carga · só propõe"
                >
                  <i className="upd-src-dot" aria-hidden="true" />
                  Next
                </li>
              ) : null}
            </ul>
          </div>
          <div className="upd-pop__body">
            {hubGroups.map((group, groupIndex) => {
              const source = getIntegrationSource(group.source)
              return (
                <div className="upd-grp" style={{ '--i': groupIndex + 1 }} key={`${group.source}-${group.at}-${groupIndex}`}>
                  <div className="upd-grp__h">
                    <i className="upd-src-dot" style={{ '--c': source?.color ?? 'currentColor' }} aria-hidden="true" />
                    {source?.name ?? 'Integração'}
                    <time>{formatIntegrationValue(group.at)}</time>
                  </div>
                  {group.rows.map((row, rowIndex) => {
                    const held = row.status === 'editado_a_mao'
                    const delta = held ? null : formatDelta(row.deltaDays)
                    return (
                      <div className={`upd-prow${held ? ' upd-prow--held' : ''}`} key={`${row.field}-${rowIndex}`}>
                        <div className="upd-prow__f">{row.label}</div>
                        <div className="upd-prow__v">
                          {held ? (
                            <>
                              <span className="upd-kept">{formatIntegrationValue(row.before)}</span>
                              <span className="upd-prow__sent">
                                {source?.short ?? 'Integração'} enviou {formatIntegrationValue(row.after)}
                              </span>
                              <span className="upd-delta upd-delta--held">não aplicado (editado à mão)</span>
                              {row.note && row.note !== 'não aplicado (editado à mão)' ? (
                                <span className="upd-prow__note">{row.note}</span>
                              ) : null}
                            </>
                          ) : (
                            <>
                              <span className="upd-old">{formatIntegrationValue(row.before)}</span>
                              <span className="upd-arrow">
                                <Icon name="arrow" size={15} strokeWidth={1.9} />
                              </span>
                              <span className="upd-new">{formatIntegrationValue(row.after)}</span>
                              {delta ? (
                                <span className={`upd-delta${row.deltaDays < 0 ? ' upd-delta--good' : ''}`}>{delta}</span>
                              ) : null}
                            </>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )
            })}
            {hasNext ? (
              <div className="upd-grp upd-grp--next" style={{ '--i': hubGroups.length + 1 }}>
                <div className="upd-grp__h">
                  <i className="upd-src-dot" style={{ '--c': NEXT_SHIPPING_COLOR }} aria-hidden="true" />
                  Next Shipping
                  <time>proposta</time>
                </div>
                {nextChanges.map((change, changeIndex) => (
                  <div className="upd-prow" key={`${change.field ?? change.label}-${changeIndex}`}>
                    <div className="upd-prow__f">{change.label}</div>
                    <div className="upd-prow__v">
                      <span className="upd-old">{change.from}</span>
                      <span className="upd-arrow">
                        <Icon name="arrow" size={15} strokeWidth={1.9} />
                      </span>
                      <span className="upd-new">{change.to}</span>
                    </div>
                  </div>
                ))}
                {typeof onReviewNextProposal === 'function' ? (
                  <div className="upd-next-review">
                    <button type="button" className="upd-seen-btn" onClick={handleReviewNext}>
                      <Icon name="arrow" size={14} strokeWidth={1.9} />
                      Revisar e aplicar
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
          {message.text ? (
            <p className={`upd-pop__msg upd-pop__msg--${message.kind || 'info'}`} role="alert">
              {message.text}
            </p>
          ) : null}
          {entry ? (
            <div className="upd-pop__foot" style={{ '--i': footIndex + 1 }}>
              <span>Última leitura: {formatIntegrationValue(entry.lastAt)}</span>
              <button type="button" className="upd-seen-btn" disabled={isMarking} aria-busy={isMarking} onClick={handleMarkSeen}>
                <Icon name="check" size={14} strokeWidth={1.9} />
                {isMarking ? 'Marcando…' : 'Marcar como visto'}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
