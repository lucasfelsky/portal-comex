import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Icon from '../../components/Icon'
import Spinner from '../../components/Spinner'
import { useUnsavedChangesGuard } from '../../contexts/UnsavedChangesContext'
import useAuth from '../../hooks/useAuth'
import { createImportedControls, listControls } from '../../services/controlsRepository'
import { listControlFupPrices, saveControlFupImport } from '../../services/controlFupRepository'
import { listControlTariffs } from '../../services/controlTariffsRepository'
import { listProcesses } from '../../services/processesRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import ControlImportPreview from './ControlImportPreview'
import { applyImportDecisions, buildImportPreview, describeImportButton, describeImportResult, describePending } from './controlImport'
import { readControlWorkbook } from './controlWorkbook'
import { formatDate } from './controlView'
import { buildFupIndex, buildFupPriceDocs, summarizeFup } from './fup/fupPrices'
import { readFupWorkbook } from './fup/readFupWorkbook'
import { plural } from './plural'
import './controle.css'
import './controle-import.css'

const STEPS = ['1 · Arquivo', '2 · Prévia', '3 · Confirmar']
const EMPTY_DECISIONS = { sheets: {}, values: {} }

const seconds = (ms) => `${(ms / 1000).toFixed(1).replace('.', ',')} s`
const megabytes = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`

function FilePicker({ id, label, busy, onFile, hasFile }) {
  return (
    <label className="secondary-button ctl-file-btn" htmlFor={id}>
      <input
        id={id}
        type="file"
        accept=".xlsx"
        disabled={busy}
        aria-label={label}
        onChange={(event) => {
          const [file] = event.target.files ?? []
          event.target.value = ''
          if (file) onFile(file)
        }}
      />
      {hasFile ? 'Trocar arquivo' : 'Escolher arquivo'}
    </label>
  )
}

// Tela /controle/importar (quadro 4 do mock-up v6): lê a planilha de controles e/ou o FUP do DBCorp, mostra a prévia
// e só grava em "Confirmar" (FUP primeiro, depois os controles; idempotente: reimportar cria 0). Só admin (rota).
export default function ControlImportPage() {
  const navigate = useNavigate()
  const { profile } = useAuth()
  const [context, setContext] = useState({ status: 'loading', processes: [], existingIds: new Set(), tariffs: [], storedFup: [], error: '' })
  const [reloadToken, setReloadToken] = useState(0)
  const [control, setControl] = useState(null)
  const [fup, setFup] = useState(null)
  const [reading, setReading] = useState({ control: false, fup: false })
  const [fileError, setFileError] = useState('')
  const [decisions, setDecisions] = useState(EMPTY_DECISIONS)
  const [phase, setPhase] = useState('arquivo')
  const [progress, setProgress] = useState(null)
  const [saveError, setSaveError] = useState('')
  const [result, setResult] = useState(null)

  useEffect(() => {
    let isMounted = true

    async function load() {
      try {
        const [processes, controls, tariffs, storedFup] = await Promise.all([listProcesses(), listControls(), listControlTariffs(), listControlFupPrices()])
        if (isMounted) {
          setContext({ status: 'ready', processes, existingIds: new Set(controls.map((item) => item.id)), tariffs, storedFup, error: '' })
        }
      } catch (error) {
        if (isMounted) {
          setContext((current) => ({ ...current, status: 'error', error: buildActionErrorMessage('Não foi possível carregar os dados do Controle', error) }))
        }
      }
    }

    load()
    return () => {
      isMounted = false
    }
  }, [reloadToken])

  const fupSource = fup ? 'novo' : context.storedFup.length > 0 ? 'gravado' : 'nenhum'
  const fupIndex = useMemo(() => {
    if (fup) return buildFupIndex(fup.lines)
    return context.storedFup.length > 0 ? buildFupIndex(context.storedFup) : null
  }, [fup, context.storedFup])
  const fupInfo = useMemo(() => {
    if (fupSource === 'gravado') {
      const summary = summarizeFup(fupIndex)
      return { source: fupSource, dateKey: summary.latestImportedAtKey, label: formatDate(summary.latestImportedAtKey) }
    }
    return { source: fupSource, dateKey: '', label: '' }
  }, [fupSource, fupIndex])

  const preview = useMemo(
    () =>
      control && context.status === 'ready'
        ? buildImportPreview({
            sheets: control.sheets,
            processes: context.processes,
            existingIds: context.existingIds,
            fupIndex,
            tariffDocs: context.tariffs,
            extras: control.extras,
          })
        : null,
    [control, context, fupIndex]
  )
  const applied = useMemo(() => (preview ? applyImportDecisions(preview, decisions) : null), [preview, decisions])
  const fupBuild = useMemo(() => (fup ? buildFupPriceDocs(fup.lines, { importId: 'AAAAAAAAAAAAAAAAAAAA', fileName: fup.meta.fileName }) : { docs: [], skipped: [] }), [fup])

  const hasWork = Boolean(control || fup)
  const isDone = phase === 'concluido'
  useUnsavedChangesGuard(hasWork && !isDone)

  async function handleControlFile(file) {
    setReading((current) => ({ ...current, control: true }))
    setFileError('')
    try {
      const workbook = await readControlWorkbook(file)
      setControl(workbook)
      setDecisions(EMPTY_DECISIONS)
      setPhase('previa')
    } catch (error) {
      setFileError(error?.message || 'Não foi possível ler a planilha.')
    } finally {
      setReading((current) => ({ ...current, control: false }))
    }
  }

  async function handleFupFile(file) {
    setReading((current) => ({ ...current, fup: true }))
    setFileError('')
    try {
      setFup(await readFupWorkbook(file))
      setPhase('previa')
    } catch (error) {
      setFileError(error?.message || 'Não foi possível ler o FUP.')
    } finally {
      setReading((current) => ({ ...current, fup: false }))
    }
  }

  function reset() {
    setControl(null)
    setFup(null)
    setDecisions(EMPTY_DECISIONS)
    setPhase('arquivo')
    setProgress(null)
    setSaveError('')
    setResult(null)
    setFileError('')
    setReloadToken((token) => token + 1)
  }

  const setSheetDecision = (sheetName, patch) =>
    setDecisions((current) => ({ ...current, sheets: { ...current.sheets, [sheetName]: { ...current.sheets[sheetName], ...patch } } }))
  const setValue = (key, value) => setDecisions((current) => ({ ...current, values: { ...current.values, [key]: value } }))
  const setValues = (values) => setDecisions((current) => ({ ...current, values: { ...current.values, ...values } }))

  const pending = applied ? applied.pending : []
  const controlsToCreate = applied ? applied.controls.length : 0
  const fupToSave = fupBuild.docs.length
  const nothingToDo = controlsToCreate === 0 && fupToSave === 0
  const canConfirm = hasWork && context.status === 'ready' && pending.length === 0 && !nothingToDo && phase !== 'gravando' && !reading.control && !reading.fup

  async function confirm() {
    if (!canConfirm) return
    setPhase('gravando')
    setSaveError('')
    setProgress(null)
    try {
      let fupResult = null
      if (fupToSave > 0) {
        fupResult = await saveControlFupImport(fupBuild.docs, { fileName: fup.meta.fileName }, profile, {
          onProgress: (value) => setProgress({ what: 'FUP', ...value }),
        })
        if (fupResult.failedAt !== null) throw fupResult.error
      }
      let controlsResult = null
      if (controlsToCreate > 0) {
        controlsResult = await createImportedControls(applied.controls, profile, { onProgress: (value) => setProgress({ what: 'controles', ...value }) })
        if (controlsResult.failedAt !== null) throw controlsResult.error
      }
      setResult({
        controls: applied ? { created: controlsResult?.created ?? 0, skipped: (controlsResult?.skipped ?? 0) + applied.counts.alreadyImported } : null,
        ignored: (applied?.counts.ignored ?? 0) + (applied?.counts.duplicated ?? 0),
        fup: fupResult ? { written: fupResult.written, unchanged: fupResult.unchanged } : null,
      })
      setPhase('concluido')
    } catch (error) {
      setSaveError(buildActionErrorMessage('Não foi possível gravar a importação', error))
      setPhase('previa')
    }
  }

  function retryLoad() {
    setContext((current) => ({ ...current, status: 'loading', error: '' }))
    setReloadToken((token) => token + 1)
  }

  const stepIndex = isDone || phase === 'gravando' ? 2 : phase === 'previa' && hasWork ? 1 : 0

  if (context.status === 'error') {
    return (
      <div className="ctl-page">
        <div className="error-banner" role="alert">
          {context.error}
          <div className="ctl-error-actions">
            <button type="button" className="secondary-button" onClick={retryLoad}>
              Tentar de novo
            </button>
          </div>
        </div>
      </div>
    )
  }

  const isReading = reading.control || reading.fup
  const blockedByTariffs = preview?.blocked === 'sem-tarifas'

  return (
    <div className="ctl-page">
      <div className="ctl-pghead">
        <div>
          <div className="ctl-pghead__ey">Controle</div>
          <h2>Importar a planilha</h2>
          <p>{'Lê o arquivo, mostra o que vai entrar e o que precisa de decisão. Nada é gravado antes de "Confirmar".'}</p>
        </div>
      </div>

      <ol className="ctl-steps2" aria-label="Passos da importação">
        {STEPS.map((step, index) => (
          <li key={step} aria-current={index === stepIndex ? 'step' : undefined}>
            {step}
          </li>
        ))}
      </ol>

      {fileError ? (
        <div className="error-banner" role="alert" style={{ marginBottom: 12 }}>
          {fileError}
        </div>
      ) : null}

      <div className="ctl-drop">
        <Icon name="file" size={30} />
        <div>
          {control ? (
            <>
              <b className="ctl-drop__name">{control.meta.fileName || 'planilha.xlsx'}</b>
              <div className="ctl-drop__meta">{`${megabytes(control.meta.bytes)} · ${plural(control.meta.sheetCount, 'aba', 'abas')} · lido em ${seconds(control.meta.readMs)}`}</div>
            </>
          ) : (
            <>
              <b>Planilha de controles (.xlsx)</b>
              <div className="ctl-drop__meta">{reading.control ? 'Lendo a planilha…' : 'Nenhum arquivo escolhido'}</div>
            </>
          )}
        </div>
        <span className="ctl-drop__action">
          <FilePicker id="ctl-import-control-file" label="Planilha de controles (.xlsx)" busy={reading.control || phase === 'gravando'} hasFile={Boolean(control)} onFile={handleControlFile} />
        </span>
      </div>

      <div className="ctl-drop">
        <Icon name="file" size={30} />
        <div>
          {fup ? (
            <>
              <b className="ctl-drop__name">{fup.meta.fileName || 'fup.xlsx'}</b>
              <div className="ctl-drop__meta">{`${plural(fup.stats.rows, 'linha', 'linhas')} · ${plural(new Set(fup.lines.map((line) => line.pedido)).size, 'pedido', 'pedidos')} · lido em ${seconds(fup.meta.readMs)}`}</div>
            </>
          ) : (
            <>
              <b>FUP do DBCorp (.xlsx)</b>
              <div className="ctl-drop__meta">
                {reading.fup
                  ? 'Lendo o FUP…'
                  : fupSource === 'gravado'
                    ? `FUP gravado em ${fupInfo.label} · ${plural(summarizeFup(fupIndex).pedidos, 'pedido', 'pedidos')}`
                    : 'Sem FUP: escolha o arquivo do DBCorp para comparar preços.'}
              </div>
            </>
          )}
        </div>
        <span className="ctl-drop__action">
          <FilePicker id="ctl-import-fup-file" label="FUP do DBCorp (.xlsx)" busy={reading.fup || phase === 'gravando'} hasFile={Boolean(fup)} onFile={handleFupFile} />
        </span>
      </div>

      {isReading || context.status === 'loading' ? (
        <div role="status" aria-label="Lendo" style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 14 }}>
          <Spinner />
          <span>{context.status === 'loading' && !isReading ? 'Carregando os processos e as tarifas…' : 'Lendo o arquivo…'}</span>
        </div>
      ) : null}

      {fup && (fup.warnings.length > 0 || fupBuild.skipped.length > 0 || fup.stats.withoutPedido > 0) ? (
        <div className="ctl-alert" role="status" style={{ marginTop: 14 }}>
          <div>
            {fup.stats.withoutPedido > 0 ? <p style={{ margin: 0 }}>{`${plural(fup.stats.withoutPedido, 'linha do FUP sem pedido foi descartada', 'linhas do FUP sem pedido foram descartadas')}.`}</p> : null}
            {fup.warnings.length > 0 ? <p style={{ margin: 0 }}>{`${plural(fup.warnings.length, 'aviso', 'avisos')} na leitura do FUP (valores fora do padrão ficaram vazios).`}</p> : null}
            {fupBuild.skipped.length > 0 ? (
              <p style={{ margin: 0 }}>{`${plural(fupBuild.skipped.length, 'pedido não será gravado', 'pedidos não serão gravados')} (mais de 100 linhas ou número inválido).`}</p>
            ) : null}
          </div>
        </div>
      ) : null}

      {blockedByTariffs ? (
        <div className="error-banner" role="alert" style={{ marginTop: 14 }}>
          Cadastre as tarifas em Admin › Parâmetros do Controle antes de importar controles.
        </div>
      ) : null}

      {preview && applied ? (
        <ControlImportPreview preview={preview} applied={applied} decisions={decisions} fupInfo={fupInfo} onSheetDecision={setSheetDecision} onValue={setValue} onValues={setValues} />
      ) : null}

      {phase === 'gravando' ? (
        <p className="ctl-import-progress" role="status">
          {progress ? `Gravando ${progress.what}: ${progress.done} de ${progress.total}…` : 'Gravando…'}
        </p>
      ) : null}

      {saveError ? (
        <div className="error-banner" role="alert" style={{ marginTop: 14 }}>
          {saveError}
          <div className="ctl-error-actions">
            <button type="button" className="secondary-button" onClick={confirm} disabled={!canConfirm}>
              Tentar de novo
            </button>
          </div>
        </div>
      ) : null}

      {isDone && result ? (
        <div style={{ marginTop: 14 }}>
          <div className="success-banner" role="status">
            {describeImportResult(result)}
          </div>
          <div className="ctl-import-footer">
            <button type="button" className="secondary-button" onClick={reset}>
              Importar outro arquivo
            </button>
            <button type="button" className="primary-button" onClick={() => navigate('/controle')}>
              Ver controles
            </button>
          </div>
        </div>
      ) : hasWork ? (
        <div className="ctl-import-footer">
          <button type="button" className="secondary-button" onClick={reset} disabled={phase === 'gravando'}>
            Voltar
          </button>
          <button type="button" className="primary-button" onClick={confirm} disabled={!canConfirm}>
            {pending.length > 0
              ? describePending(pending)
              : nothingToDo
                ? 'Nada novo para importar'
                : describeImportButton({ controls: controlsToCreate, fupPedidos: fupToSave })}
          </button>
        </div>
      ) : null}
    </div>
  )
}
