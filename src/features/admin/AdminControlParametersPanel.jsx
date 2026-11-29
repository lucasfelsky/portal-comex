import { plural } from '../controle/plural'
import { useEffect, useId, useRef, useState } from 'react'
import EmptyState from '../../components/EmptyState'
import Icon from '../../components/Icon'
import Modal from '../../components/Modal'
import Skeleton from '../../components/Skeleton'
import useAuth from '../../hooks/useAuth'
import { listControls, resolvePtax } from '../../services/controlsRepository'
import {
  CONTROL_TARIFF_REVISION_CONFLICT_CODE,
  CONTROL_TARIFF_SEED_NOT_EMPTY_CODE,
  listControlTariffs,
  saveControlTariff,
  seedControlTariffs,
} from '../../services/controlTariffsRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import {
  CONTROL_TARIFF_TABLES,
  describeValidFrom,
  formatPtBr,
  formatTariffField,
  formatTariffSummary,
  getControlTariffTable,
  isValidDateKey,
  parsePtBrNumber,
  pickActiveTariff,
  pickPreviousTariff,
  ptaxWithMargin,
  toDateKey,
  validateTariffValues,
} from '../controle/controlTariffs'
import { CONTROL_TARIFF_IMPORT_MAX_BYTES, parseTariffSeedFile } from '../controle/controlTariffsImport'
import '../controle/controle.css'

const MAX_LISTED_ERRORS = 8
const CAMBIO_TABLE = 'cambio'
const CARD_TABLES = CONTROL_TARIFF_TABLES.filter((entry) => entry.table !== CAMBIO_TABLE)
const PTAX_FRACTION_DIGITS = 4

// File.text() nao existe em todos os navegadores/ambientes; FileReader cobre o resto.
function readFileText(file) {
  if (typeof file.text === 'function') return file.text()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(file)
  })
}

function formatDateBr(dateKey) {
  if (!isValidDateKey(dateKey)) return ''
  const [year, month, day] = dateKey.split('-')
  return `${day}/${month}/${year}`
}

// A margem do PTAX aparece sem "%" (o rótulo já diz "(%)"); os demais percentuais levam "%".
function displayValue(table, field, value) {
  return table === CAMBIO_TABLE ? formatPtBr(value) : formatTariffField(field.unit, value)
}

function buildInitialDraft(table, values) {
  const draft = {}
  for (const field of getControlTariffTable(table)?.fields ?? []) {
    draft[field.key] = displayValue(table, field, values?.[field.key])
  }
  return draft
}

function omitKey(object, key) {
  const copy = { ...object }
  delete copy[key]
  return copy
}

// Rascunho (texto digitado) diferente dos valores gravados?
function isDraftDirty(table, values, draft) {
  if (!draft) return false
  return (getControlTariffTable(table)?.fields ?? []).some((field) => {
    const typed = draft[field.key]
    if (typed === undefined) return false
    return parsePtBrNumber(typed) !== values?.[field.key]
  })
}

function RateFields({ table, draft, errors, disabled, onChange, onBlur }) {
  const fields = getControlTariffTable(table)?.fields ?? []
  return fields.map((field) => (
    <label className="ctl-rate" key={field.key}>
      <span>{field.label}</span>
      <input
        value={draft?.[field.key] ?? ''}
        inputMode="decimal"
        autoComplete="off"
        aria-label={field.label}
        aria-invalid={errors?.[field.key] ? 'true' : undefined}
        disabled={disabled}
        onChange={(event) => onChange(field.key, event.target.value)}
        onBlur={() => onBlur(field)}
      />
    </label>
  ))
}

function formatPreviousVersion(table, previous) {
  const fields = getControlTariffTable(table)?.fields ?? []
  return fields.map((field) => formatTariffSummary(field.unit, previous.values?.[field.key])).join(' · ')
}

// Tela /admin/controle-parametros (quadro 5 do mock-up da aba Controle): tarifas por vigência e margem do
// PTAX. Só admin (rota + rules). Cada controle guarda um snapshot da vigência que usou (C2), então
// mudar uma tarifa aqui não altera controles antigos.
export default function AdminControlParametersPanel() {
  const { profile } = useAuth()
  const mountedRef = useRef(true)
  const marginId = useId()
  const [todayKey] = useState(() => toDateKey(new Date()))
  const [isLoading, setIsLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [tariffs, setTariffs] = useState([])
  // PTAX de COMPRA do Banco Central (decisão do Lucas), usado em "PTAX da previsão".
  const [ptaxBuy, setPtaxBuy] = useState(null)
  // PTAX gravado no controle com atualização mais recente (D-2): { rate, day } ou null.
  const [recordedPtax, setRecordedPtax] = useState(null)
  const [drafts, setDrafts] = useState({})
  const [fieldErrors, setFieldErrors] = useState({})
  const [savingTable, setSavingTable] = useState('')
  const [cardErrors, setCardErrors] = useState({})
  const [notice, setNotice] = useState(null)
  const [seedOpen, setSeedOpen] = useState(false)
  const [newOpen, setNewOpen] = useState(false)

  useEffect(() => {
    let isMounted = true
    mountedRef.current = true

    async function loadTariffs() {
      try {
        const loaded = await listControlTariffs()
        if (isMounted) setTariffs(loaded)
      } catch (error) {
        if (isMounted) setLoadError(buildActionErrorMessage('Não foi possível carregar as tarifas do Controle.', error))
      } finally {
        if (isMounted) setIsLoading(false)
      }
    }

    async function loadPtax() {
      try {
        // PTAX de COMPRA do Banco Central (usd.buy), pela mesma origem do detalhe do controle.
        const fresh = await resolvePtax()
        if (isMounted) setPtaxBuy(fresh.rate)
      } catch {
        // Sem PTAX a tela mostra "—" na previsão; as tarifas continuam editáveis.
      }
    }

    async function loadRecordedPtax() {
      try {
        const controls = await listControls()
        const latest = controls
          .filter((control) => typeof control.ptax?.rate === 'number')
          .sort((a, b) => (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0))[0]
        if (isMounted && latest) setRecordedPtax({ rate: latest.ptax.rate, date: latest.updatedAt ?? latest.createdAt })
      } catch {
        // Sem acesso aos controles a tela mostra "—".
      }
    }

    loadTariffs()
    loadPtax()
    loadRecordedPtax()

    return () => {
      isMounted = false
      mountedRef.current = false
    }
  }, [])

  async function reloadTariffs() {
    try {
      const loaded = await listControlTariffs()
      if (mountedRef.current) {
        setTariffs(loaded)
        setLoadError('')
      }
    } catch (error) {
      if (mountedRef.current) {
        setLoadError(buildActionErrorMessage('Não foi possível recarregar as tarifas do Controle.', error))
      }
    }
  }

  const activeByTable = {}
  const previousByTable = {}
  const upcomingByTable = {}
  for (const entry of CONTROL_TARIFF_TABLES) {
    activeByTable[entry.table] = pickActiveTariff(tariffs, entry.table, todayKey)
    previousByTable[entry.table] = pickPreviousTariff(tariffs, entry.table, todayKey)
    upcomingByTable[entry.table] =
      tariffs
        .filter((tariff) => tariff.table === entry.table && tariff.validFrom > todayKey)
        .sort((a, b) => (a.validFrom < b.validFrom ? -1 : 1))[0] ?? null
  }

  function draftFor(table) {
    const active = activeByTable[table]
    return drafts[table] ?? buildInitialDraft(table, active?.values)
  }

  function handleFieldChange(table, key, text) {
    setDrafts((current) => ({
      ...current,
      [table]: { ...(current[table] ?? buildInitialDraft(table, activeByTable[table]?.values)), [key]: text },
    }))
    setFieldErrors((current) => ({ ...current, [table]: { ...current[table], [key]: undefined } }))
    setCardErrors((current) => ({ ...current, [table]: '' }))
    setNotice(null)
  }

  // Ao sair do campo, um número válido volta formatado no padrão pt-BR (1,5 -> 1,50%).
  function handleFieldBlur(table, field) {
    const typed = drafts[table]?.[field.key]
    if (typed === undefined) return
    const parsed = parsePtBrNumber(typed)
    if (parsed === null) return
    setDrafts((current) => ({
      ...current,
      [table]: { ...current[table], [field.key]: displayValue(table, field, parsed) },
    }))
  }

  async function handleSaveTable(table) {
    const active = activeByTable[table]
    if (!active || savingTable) return

    const checked = validateTariffValues(table, draftFor(table))
    if (!checked.valid) {
      setFieldErrors((current) => ({ ...current, [table]: checked.errors }))
      setCardErrors((current) => ({ ...current, [table]: 'Corrija os campos destacados para salvar.' }))
      return
    }

    setSavingTable(table)
    setCardErrors((current) => ({ ...current, [table]: '' }))
    setNotice(null)

    try {
      await saveControlTariff(
        { table, validFrom: active.validFrom, values: checked.values, note: active.note },
        { expectedRevision: active.revision },
        profile
      )
      if (!mountedRef.current) return

      setDrafts((current) => omitKey(current, table))
      setNotice({ type: 'success', text: `Tarifas de "${getControlTariffTable(table)?.title}" salvas.` })
      await reloadTariffs()
    } catch (error) {
      if (!mountedRef.current) return

      if (error?.code === CONTROL_TARIFF_REVISION_CONFLICT_CODE) {
        setDrafts((current) => omitKey(current, table))
        setCardErrors((current) => ({
          ...current,
          [table]: 'Outra pessoa alterou esta tarifa enquanto você editava. Recarregamos os valores; confira e salve de novo.',
        }))
        await reloadTariffs()
      } else {
        setCardErrors((current) => ({
          ...current,
          [table]: buildActionErrorMessage('Não foi possível salvar as tarifas.', error),
        }))
      }
    } finally {
      if (mountedRef.current) setSavingTable('')
    }
  }

  function renderCard(entry) {
    const { table, title, badge, note, versioned } = entry
    const active = activeByTable[table]
    const previous = previousByTable[table]
    const upcoming = upcomingByTable[table]
    const draft = draftFor(table)
    const isSaving = savingTable === table
    const dirty = isDraftDirty(table, active?.values, drafts[table])

    return (
      <article className="list-card ctl-card" key={table} aria-label={title}>
        <div className="card-heading card-heading--tight">
          <h3>{title}</h3>
          {badge && active ? <span className="inline-badge inline-badge--ok">Vigente</span> : null}
        </div>

        {active ? (
          <>
            <RateFields
              table={table}
              draft={draft}
              errors={fieldErrors[table]}
              disabled={isSaving}
              onChange={(key, text) => handleFieldChange(table, key, text)}
              onBlur={(field) => handleFieldBlur(table, field)}
            />
            {versioned ? (
              <p className="ctl-note">
                {`Vigente nas atracações a partir de ${describeValidFrom(active.validFrom, todayKey)}.`}
                {previous ? ` Versão anterior: ${formatPreviousVersion(table, previous)}.` : ''}
                {' O mínimo é aplicado no cálculo.'}
              </p>
            ) : null}
            {note ? <p className="ctl-note">{note}</p> : null}
            {upcoming ? (
              <p className="ctl-note">{`Próxima vigência a partir de ${formatDateBr(upcoming.validFrom)}.`}</p>
            ) : null}
            {cardErrors[table] ? (
              <p className="ctl-error" role="alert">
                {cardErrors[table]}
              </p>
            ) : null}
            <div className="ctl-card-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={!dirty || isSaving}
                onClick={() => handleSaveTable(table)}
                aria-label={`Salvar ${title}`}
              >
                {isSaving ? 'Salvando…' : 'Salvar'}
              </button>
            </div>
          </>
        ) : (
          <p className="ctl-note">
            Nenhuma vigência cadastrada para esta tabela. Use &quot;Nova vigência&quot; para criar.
          </p>
        )}
      </article>
    )
  }

  const cambioActive = activeByTable[CAMBIO_TABLE]
  const cambioDraft = draftFor(CAMBIO_TABLE)
  const cambioMargin = parsePtBrNumber(cambioDraft.ptaxMarginPct)
  const forecastPtax = ptaxWithMargin(ptaxBuy, cambioMargin)
  const cambioDirty = isDraftDirty(CAMBIO_TABLE, cambioActive?.values, drafts[CAMBIO_TABLE])
  const cambioSaving = savingTable === CAMBIO_TABLE

  let body
  if (isLoading) {
    body = (
      <div role="status" aria-label="Carregando tarifas do Controle">
        <Skeleton variant="card" style={{ height: 120 }} />
        <Skeleton variant="card" style={{ height: 320 }} />
      </div>
    )
  } else if (loadError && tariffs.length === 0) {
    body = (
      <div className="error-banner" role="alert">
        {loadError}
      </div>
    )
  } else if (tariffs.length === 0) {
    body = (
      <EmptyState
        illustration="inbox"
        title="Nenhuma tarifa cadastrada"
        message="As tarifas por vigência ainda não existem. Importe as vigências de um arquivo JSON guardado no seu computador."
        action={
          <button type="button" className="primary-button" onClick={() => setSeedOpen(true)}>
            Importar vigências de arquivo
          </button>
        }
      />
    )
  } else {
    body = (
      <>
        <article className="list-card ctl-card" aria-label="Câmbio">
          <div className="card-heading card-heading--tight">
            <h3 className="ctl-title">
              Câmbio <small>PTAX de compra do Banco Central</small>
            </h3>
          </div>
          <div className="ctl-fx">
            <label className="field" htmlFor={marginId}>
              Margem sobre o PTAX (%)
              <input
                id={marginId}
                className="text-input"
                value={cambioDraft.ptaxMarginPct ?? ''}
                inputMode="decimal"
                autoComplete="off"
                disabled={!cambioActive || cambioSaving}
                aria-invalid={fieldErrors[CAMBIO_TABLE]?.ptaxMarginPct ? 'true' : undefined}
                onChange={(event) => handleFieldChange(CAMBIO_TABLE, 'ptaxMarginPct', event.target.value)}
                onBlur={() => handleFieldBlur(CAMBIO_TABLE, getControlTariffTable(CAMBIO_TABLE).fields[0])}
              />
            </label>
            <div className="field">
              PTAX gravado nos controles
              <div className="ctl-fx__calc" data-testid="ctl-recorded-ptax">
                {recordedPtax
                  ? `${recordedPtax.rate.toLocaleString('pt-BR', { minimumFractionDigits: PTAX_FRACTION_DIGITS, maximumFractionDigits: PTAX_FRACTION_DIGITS })}${recordedPtax.date ? ` (${String(recordedPtax.date.getDate()).padStart(2, '0')}/${String(recordedPtax.date.getMonth() + 1).padStart(2, '0')})` : ''}`
                  : '—'}
              </div>
            </div>
            <div className="field">
              PTAX da previsão
              <div className="ctl-fx__calc" data-testid="ctl-forecast-ptax">
                {forecastPtax === null
                  ? '—'
                  : forecastPtax.toLocaleString('pt-BR', {
                      minimumFractionDigits: PTAX_FRACTION_DIGITS,
                      maximumFractionDigits: PTAX_FRACTION_DIGITS,
                    })}
              </div>
            </div>
          </div>
          {cardErrors[CAMBIO_TABLE] ? (
            <p className="ctl-error" role="alert">
              {cardErrors[CAMBIO_TABLE]}
            </p>
          ) : null}
          <div className="ctl-card-actions">
            <button
              type="button"
              className="secondary-button"
              disabled={!cambioDirty || cambioSaving}
              onClick={() => handleSaveTable(CAMBIO_TABLE)}
              aria-label="Salvar Câmbio"
            >
              {cambioSaving ? 'Salvando…' : 'Salvar'}
            </button>
          </div>
        </article>

        <div className="ctl-rates">{CARD_TABLES.map(renderCard)}</div>
      </>
    )
  }

  return (
    <div className="admin-panel admin-panel--control-parameters">
      <div className="admin-panel-stack">
        <header className="ctl-head">
          <div>
            <div className="ctl-head__eyebrow">Admin</div>
            <h2>Parâmetros do Controle</h2>
            <p>
              Substituem as abas &quot;Modelo FCL&quot; e &quot;Modelo LCL&quot;. Cada controle guarda a versão que usou, então
              mudar uma tarifa não altera controles antigos.
            </p>
          </div>
          <button
            type="button"
            className="primary-button ctl-head__action"
            onClick={() => setNewOpen(true)}
            disabled={isLoading || tariffs.length === 0}
          >
            <Icon name="plus" size={16} aria-hidden="true" />
            Nova vigência
          </button>
        </header>

        {notice ? (
          <div className={notice.type === 'success' ? 'success-banner' : 'error-banner'} role={notice.type === 'success' ? 'status' : 'alert'}>
            {notice.text}
          </div>
        ) : null}

        {body}
      </div>

      {seedOpen ? (
        <ImportModal
          open
          onClose={() => setSeedOpen(false)}
          profile={profile}
          onDone={async (count) => {
            setSeedOpen(false)
            setNotice({ type: 'success', text: `${plural(count, 'vigência importada', 'vigências importadas')}.` })
            await reloadTariffs()
          }}
          onNotEmpty={async () => {
            setSeedOpen(false)
            await reloadTariffs()
          }}
        />
      ) : null}
      {newOpen ? (
        <NewVigenciaModal
          open
          onClose={() => setNewOpen(false)}
          profile={profile}
          todayKey={todayKey}
          tariffs={tariffs}
          onDone={async (message) => {
            setNewOpen(false)
            setNotice({ type: 'success', text: message })
            await reloadTariffs()
          }}
        />
      ) : null}
    </div>
  )
}

function ImportModal({ open, onClose, profile, onDone, onNotEmpty }) {
  const fileId = useId()
  const [fileName, setFileName] = useState('')
  const [result, setResult] = useState(null)
  const [isReading, setIsReading] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')

  async function handleFileChosen(event) {
    const file = event.target.files?.[0]
    setResult(null)
    setError('')
    setFileName(file?.name ?? '')
    if (!file) return

    if (file.size > CONTROL_TARIFF_IMPORT_MAX_BYTES) {
      setResult({ valid: false, errors: ['O arquivo é grande demais para ser um arquivo de tarifas.'], entries: [], summary: [] })
      return
    }

    setIsReading(true)
    try {
      setResult(parseTariffSeedFile(await readFileText(file)))
    } catch {
      setResult({ valid: false, errors: ['Não foi possível ler o arquivo.'], entries: [], summary: [] })
    } finally {
      setIsReading(false)
    }
  }

  async function handleConfirm() {
    if (!result?.valid || isSaving) return

    setIsSaving(true)
    setError('')
    try {
      await seedControlTariffs(result.entries, profile)
      await onDone(result.entries.length)
    } catch (caught) {
      if (caught?.code === CONTROL_TARIFF_SEED_NOT_EMPTY_CODE) {
        await onNotEmpty()
      } else {
        setError(buildActionErrorMessage('Não foi possível importar as vigências.', caught))
      }
    } finally {
      setIsSaving(false)
    }
  }

  const visibleErrors = result && !result.valid ? result.errors.slice(0, MAX_LISTED_ERRORS) : []
  const hiddenErrors = result && !result.valid ? result.errors.length - visibleErrors.length : 0

  return (
    <Modal open={open} onClose={onClose} title="Importar vigências de arquivo">
      <div className="ctl-modal-form">
        <p className="field-hint">
          Escolha o arquivo JSON de tarifas guardado no seu computador. Nada é gravado antes da confirmação, e a importação só
          é aceita enquanto não houver nenhuma tarifa cadastrada. A vigência vale pela data de atracação (ETA) do controle.
        </p>
        <label className="field" htmlFor={fileId}>
          Arquivo de tarifas (.json)
          <input
            id={fileId}
            type="file"
            accept=".json,application/json"
            className="text-input"
            disabled={isSaving}
            onChange={handleFileChosen}
          />
        </label>
        {isReading ? <p className="field-hint">Lendo o arquivo…</p> : null}

        {visibleErrors.length > 0 ? (
          <div className="error-banner" role="alert">
            <strong>{`Não foi possível usar ${fileName || 'o arquivo'}:`}</strong>
            <ul className="ctl-import-list">
              {visibleErrors.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
            {hiddenErrors > 0 ? <span>{`E mais ${plural(hiddenErrors, 'problema')}.`}</span> : null}
          </div>
        ) : null}

        {result?.valid ? (
          <div className="success-banner" role="status">
            <strong>{`Prévia: ${plural(result.entries.length, 'vigência', 'vigências')} em ${fileName}`}</strong>
            <ul className="ctl-import-list">
              {result.summary.map((item) => (
                <li key={item.table}>{`${item.title}: ${plural(item.count, 'vigência', 'vigências')}`}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {error ? (
          <div className="error-banner" role="alert">
            {error}
          </div>
        ) : null}
        <div className="ctl-modal-actions">
          <button type="button" className="secondary-button" onClick={onClose} disabled={isSaving}>
            Cancelar
          </button>
          <button type="button" className="primary-button" onClick={handleConfirm} disabled={!result?.valid || isSaving}>
            {isSaving ? 'Importando…' : 'Importar vigências'}
          </button>
        </div>
      </div>
    </Modal>
  )
}

function NewVigenciaModal({ open, onClose, profile, todayKey, tariffs, onDone }) {
  const tableId = useId()
  const dateId = useId()
  const [table, setTable] = useState(CARD_TABLES[0].table)
  const [validFrom, setValidFrom] = useState('')
  const [draft, setDraft] = useState(() =>
    buildInitialDraft(CARD_TABLES[0].table, pickActiveTariff(tariffs, CARD_TABLES[0].table, todayKey)?.values)
  )
  const [errors, setErrors] = useState({})
  const [formError, setFormError] = useState('')
  const [isSaving, setIsSaving] = useState(false)

  // Valores pré-preenchidos com os da vigência ativa da tabela escolhida.
  function handleTableChange(nextTable) {
    setTable(nextTable)
    setDraft(buildInitialDraft(nextTable, pickActiveTariff(tariffs, nextTable, todayKey)?.values))
    setErrors({})
    setFormError('')
  }

  function handleBlur(field) {
    const parsed = parsePtBrNumber(draft[field.key])
    if (parsed === null) return
    setDraft((current) => ({ ...current, [field.key]: displayValue(table, field, parsed) }))
  }

  async function handleConfirm() {
    if (!isValidDateKey(validFrom)) {
      setFormError('Informe a data de início da vigência.')
      return
    }
    const checked = validateTariffValues(table, draft)
    if (!checked.valid) {
      setErrors(checked.errors)
      setFormError('Corrija os campos destacados para salvar.')
      return
    }

    setIsSaving(true)
    setFormError('')
    try {
      await saveControlTariff({ table, validFrom, values: checked.values }, { expectedRevision: 0 }, profile)
      await onDone(
        `Vigência de "${getControlTariffTable(table)?.title}" criada: vale para atracações a partir de ${formatDateBr(validFrom)}.`
      )
    } catch (caught) {
      if (caught?.code === CONTROL_TARIFF_REVISION_CONFLICT_CODE) {
        setFormError('Já existe uma vigência desta tabela nesta data. Edite a vigência existente no card.')
      } else {
        setFormError(buildActionErrorMessage('Não foi possível criar a vigência.', caught))
      }
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Nova vigência" wide>
      <div className="ctl-modal-form">
        <label className="field" htmlFor={tableId}>
          Tabela
          <select
            id={tableId}
            className="text-input"
            value={table}
            onChange={(event) => handleTableChange(event.target.value)}
          >
            {CONTROL_TARIFF_TABLES.map((entry) => (
              <option key={entry.table} value={entry.table}>
                {entry.title}
              </option>
            ))}
          </select>
        </label>
        <label className="field" htmlFor={dateId}>
          Vale para atracações a partir de
          <input
            id={dateId}
            type="date"
            className="text-input"
            value={validFrom}
            onChange={(event) => setValidFrom(event.target.value)}
          />
        </label>
        <div className="ctl-rates">
          <RateFields
            table={table}
            draft={draft}
            errors={errors}
            disabled={isSaving}
            onChange={(key, text) => {
              setDraft((current) => ({ ...current, [key]: text }))
              setErrors((current) => ({ ...current, [key]: undefined }))
              setFormError('')
            }}
            onBlur={handleBlur}
          />
        </div>
        {formError ? (
          <div className="error-banner" role="alert">
            {formError}
          </div>
        ) : null}
        <div className="ctl-modal-actions">
          <button type="button" className="secondary-button" onClick={onClose} disabled={isSaving}>
            Cancelar
          </button>
          <button type="button" className="primary-button" onClick={handleConfirm} disabled={isSaving}>
            {isSaving ? 'Salvando…' : 'Criar vigência'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
