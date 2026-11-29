import { cellDisplay } from './controlEditing'
import './controle-draft.css'
import './controle-edit.css'

function errorIdOf(cellKey) {
  return `ctl-err-${String(cellKey).replace(/[^a-z0-9]/gi, '-')}`
}

// Enter e ↓ descem na mesma coluna, ↑ sobe (padrão da grade do packing list). A coluna é `data-col`.
function moveWithinColumn(event, column) {
  const down = event.key === 'Enter' || event.key === 'ArrowDown'
  if (!down && event.key !== 'ArrowUp') return
  event.preventDefault()
  const table = event.currentTarget.closest('table')
  const cells = Array.from(table?.querySelectorAll(`input[data-col="${column}"]`) ?? [])
  const target = cells[cells.indexOf(event.currentTarget) + (down ? 1 : -1)]
  target?.focus()
}

// Célula numérica da edição (C3b): mesma aparência da leitura (classe ctl-cell), sem borda até o hover/foco. O texto
// digitado fica na sessão; texto inválido recebe aria-invalid e a mensagem em aria-describedby (não vira zero).
export function EditCell({ edit, cellKey, field, value, label, column, align = 'r', mono = false, inputMode = 'decimal' }) {
  const error = edit.errors[cellKey]
  const errorId = errorIdOf(cellKey)
  const classes = ['ctl-cell', align === 'r' ? 'ctl-cell--r' : '', mono ? 'ctl-cell--mono' : '', error ? 'ctl-edit-invalid' : '']
  return (
    <>
      <input
        className={classes.filter(Boolean).join(' ')}
        data-cell={cellKey}
        data-col={column}
        value={cellDisplay(edit.session, cellKey, field, value)}
        inputMode={inputMode}
        aria-label={label}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={error ? errorId : undefined}
        autoComplete="off"
        onFocus={(event) => event.target.select()}
        onChange={(event) => edit.setText(cellKey, event.target.value)}
        onBlur={() => edit.commit(cellKey)}
        onKeyDown={(event) => moveWithinColumn(event, column)}
      />
      {error ? (
        <span id={errorId} className="ctl-edit-msg">
          {error}
        </span>
      ) : null}
    </>
  )
}

// Célula de texto livre (PO, SQ, descrição, rótulo da linha): o valor vai direto para a sessão.
export function TextCell({ edit, cellKey, value, label, column, onChange, mono = false, maxLength, list }) {
  const error = cellKey ? edit.errors[cellKey] : null
  const errorId = errorIdOf(cellKey ?? label)
  return (
    <>
      <input
        className={['ctl-cell', mono ? 'ctl-cell--mono' : '', error ? 'ctl-edit-invalid' : ''].filter(Boolean).join(' ')}
        data-cell={cellKey}
        data-col={column}
        value={value ?? ''}
        title={value || undefined}
        aria-label={label}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={error ? errorId : undefined}
        maxLength={maxLength}
        list={list}
        autoComplete="off"
        onFocus={(event) => event.target.select()}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => moveWithinColumn(event, column)}
      />
      {error ? (
        <span id={errorId} className="ctl-edit-msg">
          {error}
        </span>
      ) : null}
    </>
  )
}
