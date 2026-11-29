import './controle.css'
import './controle-draft.css'

// Painel "Atualizar" da aba Controle do processo (C3): lista as diferenças entre Chegadas e o Controle, cada uma
// com caixa de seleção e "antes → depois". "Aceitar e recalcular" grava SÓ o que está marcado; "Agora não" fecha.
export default function ProcessSyncPanel({ changes, selected, onToggle, onAccept, onDismiss, busy = false, error = '' }) {
  return (
    <section className="ctl-sync-panel" role="region" aria-label="Diferenças entre Chegadas e o Controle">
      <ul>
        {changes.map((change) => {
          const checkboxId = `ctl-sync-${change.key}`
          return (
            <li key={change.key}>
              <input
                id={checkboxId}
                type="checkbox"
                checked={selected.has(change.key)}
                disabled={busy}
                onChange={() => onToggle(change.key)}
              />
              <label htmlFor={checkboxId}>
                <b>{change.label}</b>
                <div className="ctl-sync-panel__ba">{`${change.before} → ${change.after}`}</div>
                {change.note ? <div className="ctl-sync-panel__note">{change.note}</div> : null}
              </label>
            </li>
          )
        })}
      </ul>
      {error ? (
        <div className="error-banner" role="alert">
          {error}
        </div>
      ) : null}
      <div className="ctl-sync-panel__actions">
        <button type="button" className="primary-button" onClick={onAccept} disabled={busy || selected.size === 0}>
          {busy ? 'Gravando…' : 'Aceitar e recalcular'}
        </button>
        <button type="button" className="secondary-button" onClick={onDismiss} disabled={busy}>
          Agora não
        </button>
      </div>
    </section>
  )
}
