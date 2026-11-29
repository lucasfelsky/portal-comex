import { useState } from 'react'
import Skeleton from '../../components/Skeleton'
import { pinTariff, refreshTariffsByDate, setStorageTerminal, storageTerminalOf, tariffVersions } from './controlEditing'
import { controlReferenceDate, selectControlTariffs } from './controlEngine'
import { getControlTariffTable, isValidDateKey, toDateKey } from './controlTariffs'
import { formatDate } from './controlView'
import './controle.css'
import './controle-edit.css'

function validFromOf(tariffId) {
  const key = String(tariffId ?? '').split('_')[1]
  return isValidDateKey(key) ? key : ''
}

// Card "Tarifas deste controle" (só na edição, aba Custos): vigência de cada tabela do snapshot, com escolha à mão
// (`pinned`), "Recalcular vigências pela ETA" e, em LCL/Aéreo, o terminal NVT (Barra do Rio × Poly). As vigências vêm
// de `controlTariffs` (lidas só ao entrar na edição); sem elas o resto da edição continua.
export default function ControlTariffsCard({ control, edit }) {
  const [todayKey] = useState(() => toDateKey(new Date()))
  const { status, docs, error, reload } = edit.tariffs
  const tariffs = edit.session.tariffs
  const referenceKey = controlReferenceDate(control, todayKey)
  const terminal = storageTerminalOf(control)
  const tables = Object.keys(tariffs)
  const setTariffs = (change) => edit.update((session) => ({ ...session, tariffs: change(session.tariffs) }))

  function chooseVersion(table, tariffId) {
    const doc = tariffVersions(docs, table).find((entry) => (entry.id ?? `${entry.table}_${entry.validFrom}`) === tariffId)
    if (!doc) return
    const natural = selectControlTariffs(docs, referenceKey).tariffs[table]
    setTariffs((current) =>
      natural && natural.tariffId === tariffId
        ? { ...current, [table]: { tariffId: natural.tariffId, values: natural.values } }
        : pinTariff(current, table, doc)
    )
  }

  let body
  if (status === 'loading' || status === 'idle') {
    body = (
      <div role="status" aria-label="Carregando vigências">
        <Skeleton variant="card" style={{ height: 90 }} />
      </div>
    )
  } else if (status === 'error') {
    body = (
      <div className="error-banner" role="alert">
        {error}
        <div className="ctl-error-actions">
          <button type="button" className="secondary-button" onClick={reload}>
            Tentar de novo
          </button>
        </div>
      </div>
    )
  } else {
    body = (
      <>
        <ul className="ctl-edit-tariffs">
          {tables.map((table) => {
            const entry = tariffs[table]
            const versions = tariffVersions(docs, table)
            const title = getControlTariffTable(table)?.title ?? table
            const since = validFromOf(entry.tariffId)
            return (
              <li key={table}>
                <div>
                  <b>{title}</b>
                  {entry.pinned ? <span className="ctl-badge ctl-badge--warn">Escolhida à mão</span> : null}
                </div>
                <select
                  className="ctl-edit-select"
                  aria-label={`Vigência de ${title}`}
                  value={entry.tariffId}
                  disabled={versions.length === 0}
                  onChange={(event) => chooseVersion(table, event.target.value)}
                >
                  {versions.every((doc) => (doc.id ?? `${doc.table}_${doc.validFrom}`) !== entry.tariffId) ? <option value={entry.tariffId}>{since ? `desde ${formatDate(since)}` : entry.tariffId}</option> : null}
                  {versions.map((doc) => {
                    const id = doc.id ?? `${doc.table}_${doc.validFrom}`
                    return (
                      <option key={id} value={id}>
                        {`desde ${formatDate(doc.validFrom)}`}
                      </option>
                    )
                  })}
                </select>
              </li>
            )
          })}
        </ul>
        <div className="ctl-edit-actions" style={{ padding: '10px 0 0' }}>
          <button type="button" className="secondary-button" onClick={() => setTariffs((current) => refreshTariffsByDate(current, docs, referenceKey))}>
            Recalcular vigências pela ETA
          </button>
        </div>
      </>
    )
  }

  return (
    <div className="ctl-card">
      <h3>
        Tarifas deste controle <small className="ctl-muted">{referenceKey ? `data de referência ${formatDate(referenceKey)}` : ''}</small>
      </h3>
      {terminal ? (
        <fieldset className="ctl-edit-terminal">
          <legend>Terminal NVT</legend>
          {[
            ['nvtBarraDoRio', 'NVT · Barra do Rio'],
            ['nvtPoly', 'NVT · Poly'],
          ].map(([value, label]) => (
            <label key={value}>
              <input
                type="radio"
                name="ctl-terminal"
                checked={terminal === value}
                disabled={status !== 'ready' && terminal !== value}
                onChange={() => setTariffs((current) => setStorageTerminal(current, value, docs, referenceKey))}
              />
              {label}
            </label>
          ))}
        </fieldset>
      ) : (
        <p className="ctl-muted" style={{ margin: '0 0 8px', fontSize: 13 }}>
          {`Armazenagem: ${control.dangerousGoods === true ? 'Itapoá, carga perigosa' : 'Itapoá'} (segue a carga perigosa do processo em Chegadas).`}
        </p>
      )}
      {body}
    </div>
  )
}
