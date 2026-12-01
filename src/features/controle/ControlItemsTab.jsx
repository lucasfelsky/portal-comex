import { Fragment, Suspense, lazy, useEffect, useRef, useState } from 'react'
import { plural } from './plural'
import ConfirmDialog from '../../components/ConfirmDialog'
import Icon from '../../components/Icon'
import { canAddItem, cellKeys } from './controlEditing'
import { ITEM_GRID_COLUMNS, findGridCell, itemRowLinkWarning } from './controlItemsGrid'
import { isPrevisionControl } from './controlModel'
import { nextCellTarget } from './spreadsheetGrid'
import { formatNumber } from './controlView'
import './controle.css'
import './controle-draft.css'
import './controle-edit.css'
import './controle-import.css'

// "Preencher com o DBCorp" (C4.3) só é baixado quando o admin abre o painel.
const FupFillPanel = lazy(() => import('./FupFillPanel'))

const COLUMN_COUNT = ITEM_GRID_COLUMNS.length
// Ganchos de CSS (larguras em controle-edit.css) por coluna da grade.
const COLUMN_HOOKS = { po: 'po', sqCode: 'sq', description: 'desc', ncm: 'ncm', ipiPct: 'ipi', iiPct: 'ii', qtyKg: 'qty', priceUsd: 'price' }
const TYPED_TITLES = {
  chegadas: 'Digitado no Controle (difere de Chegadas)',
  dbcorp: 'Digitado no Controle (difere do DBCorp)',
}

const cellId = (row, column) => `ctl-icell-${row}-${column}`

// Onde está o cursor dentro do texto da célula: 'all' (tudo selecionado ou célula vazia), 'start', 'end' ou 'middle'.
function caretOf(input) {
  const { selectionStart: start, selectionEnd: end, value } = input
  if (typeof start !== 'number' || typeof end !== 'number') return 'all'
  if (start === 0 && end === value.length) return 'all'
  if (start !== end) return 'middle'
  if (start === 0) return 'start'
  return start === value.length ? 'end' : 'middle'
}

function focusCell(row, column) {
  const element = document.getElementById(cellId(row, column))
  if (!element) return false
  element.focus()
  element.select?.()
  element.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  return true
}

function savebarText(grid) {
  if (grid.invalidCount > 0) return `Alterações não salvas · ${grid.invalidCount} ${grid.invalidCount === 1 ? 'campo com erro' : 'campos com erro'}`
  if (grid.dirty) return 'Alterações não salvas'
  return grid.savedMessage
}

// Aba "Itens e custos". Leitura = a tabela da C2/C3 (13 colunas, selos verde/vermelho, rodapé): histórico, Previsão já vinculada ou
// ainda em verificação e a edição de valores aberta (`locked`, com a nota). Controle vinculado em andamento e Previsão editável abrem
// SEMPRE como grade de planilha (`grid` = `useControlItemsGrid`): as 8 colunas digitáveis, teclado do Excel, célula inválida em
// vermelho, Salvar próprio. As colunas calculadas seguem a prévia ao vivo (`result` vem do controle com os itens da grade).
// `extraActions`: botões extras da barra da grade (a Previsão põe "Adicionar pedidos" aqui).
export default function ControlItemsTab({ control, result, grid = null, readOnly = false, locked = false, extraActions = null }) {
  const items = control.items
  const gridMode = Boolean(grid) && !readOnly && !locked
  const nets = result.items.map((item) => item.netKgBrl).filter((value) => typeof value === 'number')
  const min = nets.length > 0 ? Math.min(...nets) : null
  const max = nets.length > 0 ? Math.max(...nets) : null
  const sum = (key) => result.items.reduce((total, item) => total + (item[key] ?? 0), 0)
  const fromSheet = items.some((item) => item.source === 'planilha')
  const fromProcess = items.some((item) => item.source === 'chegadas')
  const fromDbcorp = items.some((item) => item.source === 'dbcorp')
  // Total de kg do rodapé: na Previsão o item sem valor comercial (amostra) fica de fora, como no kg do cabeçalho.
  const footerKg = isPrevisionControl(control)
    ? items.reduce((total, item) => total + (item.excludedFromCost === true ? 0 : Number.isFinite(item.qtyKg) ? item.qtyKg : 0), 0)
    : result.quantities.itemsKg
  const fromFup = items.some((item) => item.priceSource === 'fup')
  const typedFields = items.some((item) => Array.isArray(item.manualFields) && item.manualFields.length > 0)
  const typed =
    typedFields ||
    items.some(
      (item) =>
        item.source === 'manual' ||
        (item.source === 'chegadas' && (item.priceUsd != null || Boolean(item.ncm) || item.iiPct != null || item.ipiPct != null))
    )

  const [removing, setRemoving] = useState(null)
  const [fillOpen, setFillOpen] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  // Foco pedido por uma ação (Enter na última linha, "Adicionar item"): aplicado depois da renderização, quando a célula existe.
  const pendingFocus = useRef(null)
  const alertRef = useRef(null)
  const hasAlert = gridMode && Boolean(grid.conflict || grid.saveError)
  useEffect(() => {
    if (!hasAlert) return
    alertRef.current?.scrollIntoView?.({ block: 'nearest' })
    alertRef.current?.focus()
    // `alertSeq` conta cada erro/conflito novo: dois saves seguidos com a mesma mensagem devolvem o foco ao aviso.
  }, [hasAlert, grid?.alertSeq])
  useEffect(() => {
    if (!pendingFocus.current) return
    const [row, column] = pendingFocus.current
    pendingFocus.current = null
    focusCell(row, column)
  })

  // Item digitado e ainda em branco sai direto; qualquer outro pede confirmação (o de Chegadas pode voltar no Atualizar).
  const requestRemove = (index, item, name) => {
    const blankManual = item.source === 'manual' && !item.description && !item.po && item.priceUsd == null && !item.qtyKg
    if (blankManual) grid.removeItem(index)
    else setRemoving({ index, name, fromProcess: item.source === 'chegadas' })
  }

  // Colou um bloco do Excel (como no Draft): o hook cola e a célula atingida por último ganha o foco depois da renderização.
  function handlePaste(event, row, column) {
    const outcome = grid.paste(event, row, column)
    if (outcome) pendingFocus.current = outcome.focus
  }

  function handleKeyDown(event, row, column) {
    // Ctrl+Z (Cmd+Z) desfaz a última alteração da GRADE, não o texto da célula; sem nada a desfazer, o atalho não faz nada.
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      if (grid.history.length > 0 && !grid.saving) grid.undo()
      return
    }
    // Tab fica com o navegador: a ordem natural do DOM leva o foco pelas células e pelos botões s/v e × de cada linha.
    if (event.key === 'Tab' || event.ctrlKey || event.altKey || event.metaKey || event.nativeEvent?.isComposing) return
    const target = nextCellTarget({ key: event.key, row, column, rowCount: items.length, columnCount: COLUMN_COUNT, caret: caretOf(event.currentTarget) })
    if (!target) return
    event.preventDefault()
    if (target.append) {
      if (!canAddItem(items)) return
      pendingFocus.current = [row + 1, column]
      grid.addItem()
      return
    }
    focusCell(target.row, target.column)
  }

  async function handleSave() {
    const outcome = await grid.save()
    if (outcome.ok || !outcome.firstCellKey) return
    const position = findGridCell(grid.grid, outcome.firstCellKey)
    if (position) focusCell(position.row, position.column)
  }

  function addItem() {
    if (!canAddItem(items)) return
    pendingFocus.current = [items.length, 0]
    grid.addItem()
  }

  // Célula da grade: texto digitado/formatado vem do hook; erro e marca "Digitado" por célula.
  function renderInput(item, index, columnKey, label, { right = false, mono = false, extraDescribedBy = '' } = {}) {
    const columnIndex = ITEM_GRID_COLUMNS.findIndex((column) => column.key === columnKey)
    const column = ITEM_GRID_COLUMNS[columnIndex]
    const cellKey = cellKeys.item(item.id, columnKey)
    const error = grid.errors[cellKey]
    const errorId = `ctl-icell-err-${index}-${columnIndex}`
    const isTyped = Array.isArray(item.manualFields) && item.manualFields.includes(columnKey)
    const value = grid.cellText(index, columnKey)
    const describedBy = [error ? errorId : '', extraDescribedBy].filter(Boolean).join(' ')
    const title = isTyped ? (TYPED_TITLES[item.source] ?? TYPED_TITLES.chegadas) : column.kind === 'text' ? value || undefined : undefined
    const classes = ['ctl-cell', right ? 'ctl-cell--r' : '', mono ? 'ctl-cell--mono' : '', isTyped ? 'ctl-cell--typed' : '', error ? 'ctl-edit-invalid' : '']
    return (
      <>
        <input
          id={cellId(index, columnIndex)}
          className={classes.filter(Boolean).join(' ')}
          data-cell={cellKey}
          data-col={COLUMN_HOOKS[columnKey]}
          value={value}
          title={title}
          inputMode={column.inputMode ?? 'text'}
          maxLength={column.kind === 'text' ? column.maxLength : undefined}
          aria-label={label}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy || undefined}
          autoComplete="off"
          readOnly={grid.saving}
          onFocus={(event) => event.target.select()}
          onChange={(event) => grid.setCell(index, columnKey, event.target.value)}
          onPaste={(event) => handlePaste(event, index, columnIndex)}
          onBlur={() => grid.commitCell(cellKey)}
          onKeyDown={(event) => handleKeyDown(event, index, columnIndex)}
        />
        {error ? (
          <span id={errorId} className="ctl-edit-msg">
            {error}
          </span>
        ) : null}
      </>
    )
  }

  return (
    <>
      {gridMode && fillOpen ? (
        <Suspense fallback={null}>
          <FupFillPanel
            control={control}
            editor={{ applyValues: grid.applyValues }}
            onClose={() => setFillOpen(false)}
            onApplied={(count) => grid.setNotice(`${count} ${count === 1 ? 'item preenchido' : 'itens preenchidos'} com o DBCorp. Salve os itens para gravar.`)}
          />
        </Suspense>
      ) : null}
      {gridMode && grid.notice ? (
        <div className="success-banner" role="status">
          {grid.notice}
        </div>
      ) : null}
      <div className={['ctl-card ctl-card--flush', gridMode ? 'ctl-items-card' : ''].filter(Boolean).join(' ')}>
        <h3>
          Itens do controle{' '}
          <small className={`ctl-muted${typedFields ? ' ctl-edit-legend' : ''}`}>
            {fromProcess ? <span className="ctl-src ctl-src--c">Chegadas</span> : null}
            {fromProcess ? ' PO, SQ, descrição, kg  ' : null}
            {fromDbcorp ? <span className="ctl-src ctl-src--d">DBCorp</span> : null}
            {fromDbcorp ? ' PO, pedido, descrição, kg  ' : null}
            {typed ? <span className="ctl-src">Digitado</span> : null}
            {typed ? ' preço, NCM, IPI e II' : null}
            {typedFields ? ' · amarelo = alterado à mão' : null}
            {typed ? '  ' : null}
            {fromFup ? <span className="ctl-src ctl-src--d">DBCorp</span> : null}
            {fromFup ? ' preço  ' : null}
            {fromSheet ? <span className="ctl-src">Planilha</span> : null}
            {fromSheet ? ' PO, SQ, descrição, kg, preço, NCM, IPI e II  ' : null}
            <span className="ctl-src ctl-src--k">Calculado</span> totais e Net/kg
          </small>
        </h3>
        {locked && !readOnly ? (
          <p className="ctl-muted" role="status" style={{ margin: 0, padding: '10px 20px' }}>
            Salve ou descarte a edição de valores antes de mexer nos itens.
          </p>
        ) : null}
        {gridMode ? (
          <>
            <div className="ctl-pastebar">
              <span>
                <Icon name="file" size={16} />
                Clique numa célula e cole (Ctrl+V). A tabela do Excel entra a partir dela, e as linhas que faltarem viram itens novos.
              </span>
              <button type="button" className="secondary-button" onClick={grid.undo} disabled={grid.history.length === 0 || grid.saving}>
                Desfazer
              </button>
            </div>
            <div role="status" aria-live="polite">
              {grid.pasteMessage ? (
                <div className="ctl-alert ctl-edit-pastereport">
                  <Icon name="alert" size={16} />
                  <span>{grid.pasteMessage}</span>
                </div>
              ) : null}
            </div>
          </>
        ) : null}
        {gridMode && (grid.conflict || grid.saveError) ? (
          // Acima da tabela, perto do Salvar: o aviso não pode ficar fora da tela. Ganha foco quando surge.
          <div ref={alertRef} tabIndex={-1} role="alert" className="error-banner ctl-edit-alert">
            {grid.conflict
              ? 'O controle mudou em outra sessão. Suas alterações continuam na tela; anote o que precisar e recarregue.'
              : grid.saveError}
            {grid.conflict ? (
              <div className="ctl-error-actions">
                <button type="button" className="secondary-button" onClick={grid.reloadAndDiscard}>
                  Recarregar e descartar
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
        <div className={['ctl-tw ctl-stk', gridMode ? 'ctl-items-wrap' : ''].filter(Boolean).join(' ')} style={{ border: 0, borderRadius: 0 }}>
          <table className={[gridMode ? 'ctl-edit-items' : '', fromDbcorp ? 'ctl-items-dbcorp' : ''].filter(Boolean).join(' ') || undefined}>
            {gridMode ? <caption className="ctl-vis-hidden">Itens do controle</caption> : null}
            <thead>
              <tr>
                <th>PO · pedido</th>
                <th>SQ</th>
                <th>Descrição</th>
                <th>NCM</th>
                <th className="r">IPI</th>
                <th className="r">II</th>
                <th className="r">Qtd kg</th>
                <th className="r">Preço US$</th>
                <th className="r">T.FOB US$</th>
                <th className="r">T.CFR US$</th>
                <th className="r">II R$</th>
                <th className="r">IPI R$</th>
                <th className="r">Net/kg R$</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr>
                  <td colSpan={13} className="ctl-muted">
                    Nenhum item neste controle.
                  </td>
                </tr>
              ) : null}
              {items.map((item, index) => {
                const calc = result.items[index]
                const excluded = item.excludedFromCost === true
                const noPrice = item.priceUsd == null
                const name = item.description || 'item sem nome'
                const dash = excluded ? (
                  <span title="Sem valor comercial na planilha">–</span>
                ) : noPrice ? (
                  <span title="Preço ainda não informado">–</span>
                ) : null
                const blank = excluded || noPrice
                const badgeTone = calc.netKgBrl === null ? '' : calc.netKgBrl === max && max !== min ? ' ctl-badge--danger' : calc.netKgBrl === min && max !== min ? ' ctl-badge--ok' : ''

                if (gridMode) {
                  const warning = itemRowLinkWarning(control, grid.grid, index)
                  const warningId = `ctl-icell-warn-${index}`
                  const describedByWarning = warning ? warningId : ''
                  return (
                    <Fragment key={item.id}>
                    {/* ctl-edit-lastrow: o balão de erro da última linha de ITEM abre para cima, mesmo com a linha do aviso depois dela. */}
                    <tr className={index === items.length - 1 ? 'ctl-edit-lastrow' : undefined}>
                      <td>
                        {renderInput(item, index, 'po', `PO de ${name}`, { mono: true, extraDescribedBy: describedByWarning })}
                        {item.orderNumber ? <div className="ctl-sub-note">{`pedido ${item.orderNumber}`}</div> : null}
                        {item.supplier ? <div className="ctl-sub-note ctl-sub-note--supplier">{item.supplier}</div> : null}
                      </td>
                      <td>{renderInput(item, index, 'sqCode', `SQ de ${name}`, { mono: true })}</td>
                      <td className="ctl-desc">{renderInput(item, index, 'description', `Descrição do item ${index + 1}`, { extraDescribedBy: describedByWarning })}</td>
                      <td>{renderInput(item, index, 'ncm', `NCM de ${name}`, { mono: true })}</td>
                      <td className="r">{renderInput(item, index, 'ipiPct', `IPI % de ${name}`, { right: true })}</td>
                      <td className="r">{renderInput(item, index, 'iiPct', `II % de ${name}`, { right: true })}</td>
                      <td className="r ctl-num">{renderInput(item, index, 'qtyKg', `Quantidade kg de ${name}`, { right: true })}</td>
                      <td className="r">{renderInput(item, index, 'priceUsd', `Preço US$ de ${name}`, { right: true })}</td>
                      <td className="r ctl-num">{blank ? dash : formatNumber(calc.fobUsd)}</td>
                      <td className="r ctl-num">{blank ? dash : formatNumber(calc.cfrUsd)}</td>
                      <td className="r ctl-num">{blank ? dash : formatNumber(calc.iiBrl)}</td>
                      <td className="r ctl-num">{blank ? dash : formatNumber(calc.ipiBrl)}</td>
                      <td className="r ctl-num">
                        {noPrice ? dash : <span className={`ctl-badge${badgeTone}`}>{formatNumber(calc.netKgBrl)}</span>}
                        {/* s/v e × na última coluna (a da PO fica só com o número): o Tab segue a ordem do DOM e alcança os dois. */}
                        <span className="ctl-edit-rowtools">
                          <button
                            type="button"
                            className={`ctl-edit-toggle${excluded ? ' ctl-edit-toggle--on' : ''}`}
                            aria-pressed={excluded}
                            disabled={grid.saving}
                            aria-label={`Sem valor comercial: ${name}`}
                            title="Sem valor comercial: o item não entra no custo"
                            onClick={() => grid.toggleExcluded(index)}
                          >
                            s/v
                          </button>
                          <button type="button" className="ctl-xbtn" disabled={grid.saving} aria-label={`Remover item ${name}`} onClick={() => requestRemove(index, item, name)}>
                            ×
                          </button>
                        </span>
                      </td>
                    </tr>
                    {warning ? (
                      <tr className="ctl-edit-linkwarn-row">
                        <td colSpan={13}>
                          <div id={warningId} className="ctl-edit-linkwarn" role="note">
                            <Icon name="alert" size={12} />
                            <span>{warning}</span>
                          </div>
                        </td>
                      </tr>
                    ) : null}
                    </Fragment>
                  )
                }

                return (
                  <tr key={item.id}>
                    <td>
                      <span className="ctl-mono">{item.po}</span>
                      {excluded ? (
                        <span className="ctl-badge ctl-badge--warn ctl-prev-sv" title="Sem valor comercial: o item não entra no custo">
                          s/v
                        </span>
                      ) : null}
                      {item.orderNumber ? <div className="ctl-sub-note">{`pedido ${item.orderNumber}`}</div> : null}
                      {item.supplier ? <div className="ctl-sub-note ctl-sub-note--supplier">{item.supplier}</div> : null}
                    </td>
                    <td className="ctl-mono">{item.sqCode}</td>
                    <td className="ctl-desc" title={item.description}>
                      {item.description}
                    </td>
                    <td className="ctl-mono">{item.ncm}</td>
                    <td className="r ctl-num">{item.ipiPct == null ? '–' : `${formatNumber(item.ipiPct, 2)}%`}</td>
                    <td className="r ctl-num">{item.iiPct == null ? '–' : `${formatNumber(item.iiPct, 2)}%`}</td>
                    <td className="r ctl-num">{formatNumber(item.qtyKg, 0)}</td>
                    <td className="r ctl-num">{noPrice ? dash : formatNumber(item.priceUsd, 2)}</td>
                    <td className="r ctl-num">{blank ? dash : formatNumber(calc.fobUsd)}</td>
                    <td className="r ctl-num">{blank ? dash : formatNumber(calc.cfrUsd)}</td>
                    <td className="r ctl-num">{blank ? dash : formatNumber(calc.iiBrl)}</td>
                    <td className="r ctl-num">{blank ? dash : formatNumber(calc.ipiBrl)}</td>
                    <td className="r ctl-num">
                      {noPrice ? dash : <span className={`ctl-badge${badgeTone}`}>{formatNumber(calc.netKgBrl)}</span>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={6}>{`Total · ${plural(items.length, 'item', 'itens')}`}</td>
                <td className="r ctl-num">{formatNumber(footerKg, 0)}</td>
                <td />
                <td className="r ctl-num">{formatNumber(sum('fobUsd'))}</td>
                <td className="r ctl-num">{formatNumber(sum('cfrUsd'))}</td>
                <td className="r ctl-num">{formatNumber(sum('iiBrl'))}</td>
                <td className="r ctl-num">{formatNumber(sum('ipiBrl'))}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        {gridMode ? (
          <>
            <div className="ctl-edit-actions">
              <button type="button" className="secondary-button" disabled={!canAddItem(items) || grid.saving} onClick={addItem}>
                <Icon name="plus" size={14} /> Adicionar item
              </button>
              {extraActions}
              <button type="button" className="secondary-button" onClick={() => setFillOpen((open) => !open)} aria-expanded={fillOpen}>
                <Icon name="sync" size={14} /> Preencher com o DBCorp
              </button>
            </div>
            <div className="ctl-savebar">
              <span className={`ctl-savebar__state${grid.dirty ? ' ctl-savebar__state--dirty' : ''}`} role="status" aria-live="polite">
                {savebarText(grid)}
              </span>
              <button type="button" className="secondary-button" onClick={() => setConfirmDiscard(true)} disabled={!grid.dirty || grid.saving}>
                Descartar alterações
              </button>
              <button type="button" id="ctl-items-save" className="primary-button" onClick={handleSave} disabled={!grid.dirty || grid.saving || grid.conflict}>
                {grid.saving ? 'Salvando…' : 'Salvar itens'}
              </button>
            </div>
          </>
        ) : null}
      </div>
      {gridMode ? (
        <>
          <ConfirmDialog
            open={removing !== null}
            title="Remover item?"
            message={
              removing?.fromProcess
                ? `"${removing.name}" vem de Chegadas: ele sai só deste controle e pode voltar se você usar Atualizar pelo processo. A remoção só vale depois de Salvar itens.`
                : `"${removing?.name ?? ''}" será removido deste controle. A remoção só vale depois de Salvar itens.`
            }
            confirmLabel="Remover"
            cancelLabel="Cancelar"
            tone="danger"
            onConfirm={() => {
              const index = removing?.index
              setRemoving(null)
              if (typeof index === 'number') grid.removeItem(index)
            }}
            onCancel={() => setRemoving(null)}
          />
          <ConfirmDialog
            open={confirmDiscard}
            title="Descartar alterações dos itens?"
            message="As alterações na grade de itens serão perdidas."
            confirmLabel="Descartar"
            cancelLabel="Continuar editando"
            tone="danger"
            onConfirm={() => {
              setConfirmDiscard(false)
              setFillOpen(false)
              grid.discard()
            }}
            onCancel={() => setConfirmDiscard(false)}
          />
        </>
      ) : null}
      <p className="ctl-footnote">
        Selo verde = menor Net/kg, vermelho = maior. Colunas de preço e imposto só aparecem para quem tem acesso ao Controle.
      </p>
    </>
  )
}
