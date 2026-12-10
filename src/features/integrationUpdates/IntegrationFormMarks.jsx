import { useLayoutEffect, useRef } from 'react'
import Icon from '../../components/Icon'
import ErpFormFieldHint from '../processes/ErpFormFieldHint'
import { focusField } from '../../utils/fieldErrors'
import { isIntegrationFormField } from './integrationFormModel'

// Aviso "Atualizações" no formulário "Editar processo" (fatia 7a, visual aprovado no mock `mock-atualizacoes-integracoes`):
// marcador logo abaixo de cada campo coberto pela integração + faixa no topo do formulário. Os dados e as decisões vêm de
// `useIntegrationFormMarks` (o `marks` que o ProcessForm repassa); aqui só há apresentação.

const FIELD_SELECTOR = 'input:not([type=checkbox]):not([type=file]), select, textarea'

function Pill({ icon, source, children }) {
  return (
    <span className="upd-mark__pill">
      {icon ? <Icon name={icon} size={13} strokeWidth={1.9} /> : null}
      {source ? (
        <i className="upd-src-dot" style={source.color ? { '--c': source.color } : undefined} aria-hidden="true" />
      ) : null}
      {children}
    </span>
  )
}

function MarkBody({ mark, onAction }) {
  const subject = mark.label
  switch (mark.kind) {
    case 'updated':
      return (
        <span className="upd-mark" data-integration-mark="updated">
          <Pill icon="refresh" source={mark.source}>
            {mark.source.short} {mark.filled ? 'preencheu' : 'atualizou'} · {mark.stamp}
          </Pill>
          <span className="upd-mark__was">
            {mark.filled ? (
              'antes: vazio'
            ) : (
              <>
                antes: <s>{mark.before}</s> → <b>{mark.after}</b>
                {mark.delta ? ` (${mark.delta})` : null}
              </>
            )}
          </span>
        </span>
      )
    case 'ask':
      return (
        <span className="upd-mark upd-mark--ask" data-integration-mark="ask">
          <Pill icon="refresh" source={mark.source}>
            Hub tem {mark.hub}
          </Pill>
          <button
            type="button"
            className="upd-mark__btn"
            aria-label={`Aplicar ${subject} do Hub`}
            onClick={() => onAction('apply')}
          >
            Aplicar
          </button>
          <button
            type="button"
            className="upd-mark__btn"
            aria-label={`Manter o meu valor de ${subject}`}
            onClick={() => onAction('keep')}
          >
            Manter o meu
          </button>
          {mark.support ? <span className="upd-mark__why">{mark.support}</span> : null}
        </span>
      )
    case 'kept':
      return (
        <span className="upd-mark upd-mark--done" data-integration-mark="kept">
          <Pill>Mantido o valor do Portal</Pill>
          <button
            type="button"
            className="upd-mark__btn"
            aria-label={`Rever a decisão sobre ${subject}`}
            onClick={() => onAction('review')}
          >
            Rever
          </button>
        </span>
      )
    case 'draft':
      return (
        <span className="upd-mark upd-mark--done" data-integration-mark="draft">
          <Pill icon="check">Valor do Hub no rascunho</Pill>
          <span className="upd-mark__was">salve para gravar</span>
          <button
            type="button"
            className="upd-mark__btn"
            aria-label={`Desfazer a aplicação de ${subject}`}
            onClick={() => onAction('undo')}
          >
            Desfazer
          </button>
        </span>
      )
    default:
      return null
  }
}

// Envolve UM campo do formulário. Campo coberto pela integração (`etd`, `eta`, navio, viagem, DUIMP) e formulário com o aviso
// ligado: o marcador SUBSTITUI o chip "ERP" daquele campo. Demais campos (ou aviso desligado): `ErpFormFieldHint` como sempre.
// Ligado, o wrapper `.erp-form-field` existe SEMPRE (com ou sem marcador), como no chip ERP: trocar a árvore quando o
// marcador aparece/some remontaria o input e tiraria o foco no meio da digitação. Depois de uma ação o botão clicado
// some/troca: o foco vai para o primeiro botão do novo estado (ou para o campo, se não houver), nunca cai no body.
export function IntegrationFieldMark({ marks = null, field, erpActive = false, erpHint = null, onDraftChange, children }) {
  if (!marks?.enabled || !isIntegrationFormField(field)) {
    return (
      <ErpFormFieldHint active={erpActive} hint={erpHint} onDraftChange={onDraftChange}>
        {children}
      </ErpFormFieldHint>
    )
  }
  return (
    <IntegrationFieldMarkView marks={marks} field={field}>
      {children}
    </IntegrationFieldMarkView>
  )
}

function IntegrationFieldMarkView({ marks, field, children }) {
  const wrapperRef = useRef(null)
  const pendingFocusRef = useRef(false)
  const mark = marks.fields[field] ?? null

  useLayoutEffect(() => {
    if (!pendingFocusRef.current) return
    pendingFocusRef.current = false
    const root = wrapperRef.current
    if (!root) return
    const button = root.querySelector('.upd-mark__btn')
    if (button) {
      button.focus()
      return
    }
    const target = root.querySelector(FIELD_SELECTOR)
    if (!target) return
    if (target.id) focusField(target.id)
    else target.focus()
  })

  function handleAction(action) {
    pendingFocusRef.current = true
    marks[action](field)
  }

  return (
    <div className={`erp-form-field upd-field${marks.touch ? ' upd-field--touch' : ''}`} ref={wrapperRef}>
      {children}
      {mark ? <MarkBody mark={mark} onAction={handleAction} /> : null}
    </div>
  )
}

function plural(count, one, many) {
  return count === 1 ? one : many
}

// Faixa no topo do formulário: "N campos atualizados pelo <fonte> · M aguardando a sua decisão (campos)" + "Marcar como
// visto"; "Em dia" quando o processo tem aviso mas nada pendente; nada quando não há aviso para o processo.
export function IntegrationFormBanner({ marks = null }) {
  const rootRef = useRef(null)
  const lastNonceRef = useRef(marks?.seenNonce ?? 0)

  // Depois de "Marcar como visto" o link some: o foco vai para a faixa (que passa a "Em dia"), nunca cai no body.
  useLayoutEffect(() => {
    const nonce = marks?.seenNonce ?? 0
    if (nonce === lastNonceRef.current) return
    lastNonceRef.current = nonce
    rootRef.current?.focus()
  })

  if (!marks?.enabled || !marks.loaded || !marks.banner.hasEntry) return null
  const { updated, decisions, sourceNames, decisionLabels } = marks.banner
  const isUpToDate = updated === 0 && decisions === 0

  return (
    <div
      className={`upd-banner${isUpToDate ? ' upd-banner--ok' : ''}${marks.touch ? ' upd-banner--touch' : ''}`}
      ref={rootRef}
      tabIndex={-1}
    >
      <Icon name={isUpToDate ? 'check' : 'refresh'} size={16} strokeWidth={1.9} />
      <span className="upd-banner__text" role="status">
        {isUpToDate ? (
          'Em dia: nenhuma atualização automática pendente neste processo.'
        ) : (
          <>
            {updated > 0 ? (
              <>
                <b>
                  {updated} {plural(updated, 'campo atualizado', 'campos atualizados')}
                </b>{' '}
                pelo {sourceNames}
              </>
            ) : (
              'Nenhum campo novo atualizado'
            )}
            {decisions > 0 ? (
              <>
                {' · '}
                <b>{decisions} aguardando a sua decisão</b> ({decisionLabels})
              </>
            ) : null}
            .
          </>
        )}
      </span>
      {updated > 0 ? (
        <button
          type="button"
          className="upd-banner__link"
          disabled={marks.isMarking}
          aria-busy={marks.isMarking}
          onClick={() => marks.markSeen()}
        >
          {marks.isMarking ? 'Marcando…' : 'Marcar como visto'}
        </button>
      ) : null}
      {marks.message ? (
        <p className="upd-banner__msg" role="alert">
          {marks.message}
        </p>
      ) : null}
    </div>
  )
}

// Legenda no fim do formulário (mock aprovado, `.ef-legend`): o que cada marca significa. Aparece junto com a faixa do topo,
// só quando o processo tem aviso das integrações.
export function IntegrationFormLegend({ marks = null }) {
  if (!marks?.enabled || !marks.loaded || !marks.banner.hasEntry) return null
  return (
    <div className="upd-legend">
      <span>
        <Icon name="refresh" size={14} strokeWidth={1.9} />
        atualizado pela integração
      </span>
      <span className="upd-legend__ask">
        <Icon name="refresh" size={14} strokeWidth={1.9} />
        Hub discorda, aguarda decisão
      </span>
      <span>
        <Icon name="check" size={14} strokeWidth={1.9} />
        aplicado no rascunho
      </span>
    </div>
  )
}
