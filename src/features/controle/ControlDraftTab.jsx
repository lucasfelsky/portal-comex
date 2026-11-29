import { useEffect, useMemo, useRef, useState } from 'react'
import Icon from '../../components/Icon'
import {
  CONTROL_REVISION_CONFLICT_CODE,
  getControl,
  updateControl,
} from '../../services/controlsRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { computeControl } from './controlEngine'
import { CONTROL_MAX_PACKING_LIST } from './controlModel'
import { isValidDateKey, parsePtBrNumber, toDateKey } from './controlTariffs'
import { formatNumber } from './controlView'
import { runAutoDeadlinesForControl } from './prazosAutoSync'
import {
  DRAFT_CHECK_FIELDS,
  PACKING_COLUMNS,
  compactPackingLines,
  compareDraftField,
  createEmptyPackingLine,
  describePasteReport,
  formatPackingCell,
  packingTotals,
  parseClipboardTable,
  pastePackingCells,
  pushHistory,
  setPackingCell,
  summarizeDraftCheck,
} from './packingListGrid'
import './controle.css'
import './controle-draft.css'

const TOTAL_DECIMALS = [null, 0, 1, 0, 0, 2]
const NUMERIC_COLUMNS = PACKING_COLUMNS.length

function initialLines(control, createId) {
  const saved = Array.isArray(control?.packingList) ? control.packingList : []
  return saved.length > 0 ? saved.map((line) => ({ ...createEmptyPackingLine(line.id), ...line })) : [createEmptyPackingLine(createId())]
}

function draftTexts(control) {
  const texts = {}
  for (const [, draftKey] of DRAFT_CHECK_FIELDS) {
    const value = control?.draft?.[draftKey]
    texts[draftKey] = typeof value === 'number' ? value.toLocaleString('pt-BR', { maximumFractionDigits: 4 }) : ''
  }
  return texts
}

function draftNumbers(texts) {
  const numbers = {}
  for (const [, draftKey] of DRAFT_CHECK_FIELDS) {
    const parsed = parsePtBrNumber(texts[draftKey] ?? '')
    if (parsed !== null) numbers[draftKey] = parsed
  }
  return numbers
}

function signature(lines, texts) {
  return JSON.stringify([compactPackingLines(lines).map(({ po, netKg, grossKg, pkgs, plt, cbm }) => [po, netKg, grossKg, pkgs, plt, cbm]), draftNumbers(texts)])
}

// Aba "Draft" de /controle/:controlId (quadro 2 do mock-up v6): grade de packing list editável (colar do Excel) e
// conferência com o draft do BL. Salva por botão, numa escrita só (packingList + draft), com trava de revisão.
// `locked` (C3b): a edição de itens e custos está aberta na página; a grade fica somente leitura com uma nota.
// `onDirtyChange(dirty)`: avisa a página quando há packing list/draft não salvo (a página registra a guarda de saída).
export default function ControlDraftTab({ control, readOnly = false, locked = false, profile = null, todayKey: todayKeyProp, onSaved, onDirtyChange }) {
  const idCounter = useRef(0)
  const [idBase] = useState(() => `pl-${Math.random().toString(36).slice(2, 8)}`)
  const createId = () => {
    idCounter.current += 1
    return `${idBase}-${idCounter.current}`
  }

  const [lines, setLines] = useState(() => initialLines(control, () => `${idBase}-0`))
  const [draft, setDraft] = useState(() => draftTexts(control))
  const [baseline, setBaseline] = useState(() => signature(initialLines(control, () => 'x'), draftTexts(control)))
  const [history, setHistory] = useState([])
  const [editing, setEditing] = useState({})
  const [pasteMessage, setPasteMessage] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saved, setSaved] = useState(false)
  const pendingFocus = useRef(null)

  useEffect(() => {
    if (!pendingFocus.current) return
    const [row, column] = pendingFocus.current
    pendingFocus.current = null
    const element = document.getElementById(`ctl-cell-${row}-${column}`)
    if (element) {
      element.focus()
      element.select?.()
    }
  })

  const totals = useMemo(() => packingTotals(lines), [lines])
  const numbers = draftNumbers(draft)
  const check = summarizeDraftCheck(totals, numbers)
  const dirty = signature(lines, draft) !== baseline
  const frozen = readOnly || locked
  const dirtyCallback = useRef(onDirtyChange)
  useEffect(() => {
    dirtyCallback.current = onDirtyChange
  })
  useEffect(() => {
    dirtyCallback.current?.(dirty)
  }, [dirty])
  useEffect(() => () => dirtyCallback.current?.(false), [])
  const netKg = useMemo(
    () => computeControl({ ...control, packingList: compactPackingLines(lines), draft: { ...(control.draft ?? {}) } }, control.tariffs).totals.netKgBrl,
    [control, lines]
  )

  function changeLines(next, { remember = true, focus = null } = {}) {
    if (remember) setHistory((current) => pushHistory(current, lines))
    setLines(next)
    setSaved(false)
    setSaveError('')
    if (focus) pendingFocus.current = focus
  }

  function handlePaste(event, row, column) {
    if (frozen) return
    event.preventDefault()
    const text = event.clipboardData?.getData('text') ?? ''
    const table = parseClipboardTable(text)
    if (table.length === 0) return
    const { lines: next, report } = pastePackingCells(lines, { row, column, text, createId })
    const single = table.length === 1 && table[0].length === 1
    setPasteMessage(single ? '' : describePasteReport(report))
    setEditing({})
    changeLines(next, {
      focus: [Math.min(row + Math.max(report.rows, 1) - 1, next.length - 1), Math.min(column + Math.max(report.columns, 1) - 1, NUMERIC_COLUMNS - 1)],
    })
  }

  function handleCellChange(row, column, value) {
    setEditing((current) => ({ ...current, [`${row}-${column}`]: value }))
    changeLines(setPackingCell(lines, row, column, value), { remember: false })
  }

  function handleCellBlur(row, column) {
    setEditing((current) => {
      const copy = { ...current }
      delete copy[`${row}-${column}`]
      return copy
    })
  }

  function handleKeyDown(event, row, column) {
    const down = event.key === 'Enter' || event.key === 'ArrowDown'
    if (!down && event.key !== 'ArrowUp') return
    event.preventDefault()
    const target = down ? row + 1 : row - 1
    if (target < 0) return
    if (target >= lines.length) {
      if (event.key === 'Enter' && lines.length < CONTROL_MAX_PACKING_LIST) {
        changeLines([...lines, createEmptyPackingLine(createId())], { focus: [target, column] })
      }
      return
    }
    const element = document.getElementById(`ctl-cell-${target}-${column}`)
    element?.focus()
    element?.select?.()
  }

  function addLine() {
    if (lines.length >= CONTROL_MAX_PACKING_LIST) return
    changeLines([...lines, createEmptyPackingLine(createId())], { focus: [lines.length, 0] })
  }

  function removeLine(row) {
    const next = lines.filter((_, index) => index !== row)
    changeLines(next.length > 0 ? next : [createEmptyPackingLine(createId())])
    setEditing({})
  }

  function undo() {
    if (history.length === 0) return
    setLines(history[history.length - 1])
    setHistory(history.slice(0, -1))
    setEditing({})
    setPasteMessage('')
    setSaved(false)
  }

  function discard() {
    setLines(initialLines(control, createId))
    setDraft(draftTexts(control))
    setHistory([])
    setEditing({})
    setPasteMessage('')
    setSaved(false)
    setSaveError('')
  }

  async function save() {
    if (isSaving || frozen) return
    setIsSaving(true)
    setSaveError('')
    try {
      const nextDraft = { ...(control.draft ?? {}) }
      for (const [, draftKey] of DRAFT_CHECK_FIELDS) {
        if (draftKey in numbers) nextDraft[draftKey] = numbers[draftKey]
        else delete nextDraft[draftKey]
      }
      const compact = compactPackingLines(lines)
      // C7: dia em que a conferência do draft do BL passou a bater (4 valores preenchidos e iguais ao packing list). Já confirmado
      // antes: mantém a data original; deixou de bater: a data sai. É o evento "Draft do BL conferido" do registro automático.
      const today = todayKeyProp ?? toDateKey(new Date())
      const previous = control.draft?.blConfirmedAt
      if (check.confirmed && compact.length > 0) nextDraft.blConfirmedAt = isValidDateKey(previous) ? previous : today
      else delete nextDraft.blConfirmedAt
      await updateControl(control.id, { packingList: compact, draft: nextDraft }, { expectedRevision: control.revision }, profile)
      let updated = await getControl(control.id)
      // O prazo do BL entra na hora (só o BL: não depende de documentos nem do processo). Falha aqui não desfaz o salvamento.
      if (updated && nextDraft.blConfirmedAt) {
        try {
          const outcome = await runAutoDeadlinesForControl(updated, { process: null, actor: profile, todayKey: today })
          if (outcome.status === 'updated') updated = (await getControl(control.id)) ?? updated
        } catch {
          /* o registro automático tenta de novo ao abrir Prazos */
        }
      }
      const nextLines = compact.length > 0 ? compact : [createEmptyPackingLine(createId())]
      setLines(nextLines)
      setBaseline(signature(nextLines, draft))
      setHistory([])
      setEditing({})
      setSaved(true)
      if (updated) onSaved?.(updated)
    } catch (error) {
      setSaveError(
        error?.code === CONTROL_REVISION_CONFLICT_CODE
          ? 'O controle mudou em outra sessão. Recarregue.'
          : buildActionErrorMessage('Não foi possível salvar o packing list', error)
      )
    } finally {
      setIsSaving(false)
    }
  }

  const draftMessage =
    check.filled === 0
      ? null
      : check.divergent > 0
        ? { ok: false, text: `${check.divergent} ${check.divergent === 1 ? 'campo diverge' : 'campos divergem'} do draft. Peça a correção ao agente antes de aprovar o BL.` }
        : { ok: true, text: 'Draft confere com o controle nos campos preenchidos.' }

  return (
    <div className="ctl-grid2" style={{ gridTemplateColumns: 'minmax(0, 1.25fr) minmax(0, 1fr)' }}>
      <div className="ctl-card ctl-card--flush">
        <h3>
          Packing list por PO <small className="ctl-muted">digitado ou colado do Excel</small>
        </h3>
        {locked && !readOnly ? (
          <p className="ctl-muted" role="status" style={{ margin: 0, padding: '10px 20px' }}>
            Salve ou descarte a edição de itens e custos antes de mexer no packing list.
          </p>
        ) : null}
        {frozen ? null : (
          <div className="ctl-pastebar">
            <span>
              <Icon name="file" size={16} />
              Clique numa célula e cole (Ctrl+V). A tabela do Excel entra a partir dela, e as linhas que faltarem são criadas.
            </span>
            <button type="button" className="secondary-button" onClick={undo} disabled={history.length === 0}>
              Desfazer
            </button>
          </div>
        )}
        <div role="status" aria-live="polite">
          {pasteMessage ? (
            <div className="ctl-alert" style={{ margin: '12px 20px 0' }}>
              <Icon name="alert" size={16} />
              <span>{pasteMessage}</span>
            </div>
          ) : null}
        </div>
        <div className="ctl-tw" style={{ border: 0, borderRadius: 0 }}>
          <table>
            <caption className="ctl-vis-hidden">Packing list por PO</caption>
            <thead>
              <tr>
                {PACKING_COLUMNS.map((column, index) => (
                  <th key={column.key} className={index > 0 ? 'r' : undefined}>
                    {column.header}
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((line, row) => (
                <tr key={line.id}>
                  {PACKING_COLUMNS.map((column, columnIndex) => {
                    const editKey = `${row}-${columnIndex}`
                    const value = editKey in editing ? editing[editKey] : formatPackingCell(line[column.key], columnIndex)
                    return (
                      <td key={column.key} style={{ padding: '3px 6px' }}>
                        <input
                          id={`ctl-cell-${row}-${columnIndex}`}
                          className={`ctl-cell ${columnIndex === 0 ? 'ctl-cell--po' : 'ctl-cell--r'}`}
                          value={value}
                          inputMode={columnIndex === 0 ? 'text' : 'decimal'}
                          aria-label={`${column.name} da linha ${row + 1}`}
                          readOnly={frozen}
                          onFocus={(event) => event.target.select()}
                          onChange={(event) => handleCellChange(row, columnIndex, event.target.value)}
                          onBlur={() => handleCellBlur(row, columnIndex)}
                          onPaste={(event) => handlePaste(event, row, columnIndex)}
                          onKeyDown={(event) => handleKeyDown(event, row, columnIndex)}
                        />
                      </td>
                    )
                  })}
                  <td style={{ padding: '3px 6px' }}>
                    {frozen ? null : (
                      <button type="button" className="ctl-xbtn" aria-label={`Remover linha ${row + 1}`} onClick={() => removeLine(row)}>
                        ×
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>{`Total · ${totals.count} ${totals.count === 1 ? 'PO' : 'POs'}`}</td>
                {['netKg', 'grossKg', 'pkgs', 'plt', 'cbm'].map((key, index) => (
                  <td key={key} className="r ctl-num">
                    {formatNumber(totals[key], TOTAL_DECIMALS[index + 1])}
                  </td>
                ))}
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        {frozen ? null : (
          <div style={{ padding: '10px 20px 0' }}>
            <button type="button" className="secondary-button" onClick={addLine} disabled={lines.length >= CONTROL_MAX_PACKING_LIST}>
              <Icon name="plus" size={14} /> Adicionar linha
            </button>
          </div>
        )}
        <p className="ctl-footnote" style={{ padding: '10px 20px 0' }}>
          {`Net/kg operacional com este packing list: ${netKg === null ? '–' : `R$ ${formatNumber(netKg, 2)}`}`}
        </p>
        {frozen ? null : (
          <div className="ctl-savebar">
            <span className={`ctl-savebar__state${dirty ? ' ctl-savebar__state--dirty' : ''}`} role="status" aria-live="polite">
              {dirty ? 'Alterações não salvas' : saved ? 'Salvo' : ''}
            </span>
            <button type="button" className="secondary-button" onClick={discard} disabled={!dirty || isSaving}>
              Descartar alterações
            </button>
            <button type="button" className="primary-button" onClick={save} disabled={!dirty || isSaving}>
              {isSaving ? 'Salvando…' : 'Salvar packing list'}
            </button>
          </div>
        )}
        {saveError ? (
          <div className="error-banner" role="alert" style={{ margin: '0 20px 16px' }}>
            {saveError}
          </div>
        ) : null}
      </div>

      <div className="ctl-card">
        <h3>
          Conferir com o draft do BL <small className="ctl-muted">digite o que o draft mostra</small>
        </h3>
        {DRAFT_CHECK_FIELDS.map(([totalKey, draftKey, label, decimals]) => {
          const result = compareDraftField(numbers[draftKey], totals[totalKey], decimals)
          return (
            <div className="ctl-cmp" key={draftKey}>
              <div>
                <div style={{ fontWeight: 700 }}>{label}</div>
                <div className="ctl-muted" style={{ fontSize: 12.5 }}>
                  Controle: <span className="ctl-num">{formatNumber(totals[totalKey], decimals)}</span>
                </div>
              </div>
              <label className="ctl-field">
                Draft
                <input
                  inputMode="decimal"
                  placeholder="–"
                  aria-label={`Draft do BL: ${label}`}
                  value={draft[draftKey] ?? ''}
                  disabled={frozen}
                  onChange={(event) => {
                    setDraft((current) => ({ ...current, [draftKey]: event.target.value }))
                    setSaved(false)
                  }}
                />
              </label>
              <div className="ctl-field">
                Diferença
                <div className="ctl-cmp__calc">{result === null ? '–' : `${result.diff > 0 ? '+' : ''}${formatNumber(result.diff, decimals)}`}</div>
              </div>
              <span>
                {result === null ? null : <span className={`ctl-badge ${result.ok ? 'ctl-badge--ok' : 'ctl-badge--danger'}`}>{result.ok ? 'OK' : 'Divergente'}</span>}
              </span>
            </div>
          )
        })}
        <div role="status" aria-live="polite" style={{ marginTop: 12 }}>
          {draftMessage ? (
            <div className={draftMessage.ok ? 'ctl-alert ctl-alert--ok' : 'ctl-alert'}>
              <Icon name={draftMessage.ok ? 'check' : 'alert'} size={16} />
              <span>{draftMessage.text}</span>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
