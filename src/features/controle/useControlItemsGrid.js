import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CONTROL_REVISION_CONFLICT_CODE, getControl, updateControlEdits } from '../../services/controlsRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { applyItemValues, cellKeys } from './controlEditing'
import {
  addGridItem,
  buildItemsGridPatch,
  commitGridCell,
  createItemsGrid,
  describeItemsPasteReport,
  gridCellText,
  isItemsGridDirty,
  pasteItemsGrid,
  removeGridItem,
  setGridCell,
  toggleGridExcluded,
  validateItemsGrid,
} from './controlItemsGrid'
import { parseClipboardTable, pushSnapshot } from './spreadsheetGrid'

// Estado da grade ligado ao controle de onde ela veio: `source` = a lista de itens do controle usada na última sincronização
// (uma lista nova = o controle foi relido), `origin` = o controle de onde a grade saiu (a sujeira se mede contra ELE, não contra o
// controle novo) e `pristine` = a lista de itens da grade recém-criada (diferente dela = a grade foi mexida).
function freshState(control) {
  const grid = createItemsGrid(control)
  return { id: control?.id ?? null, source: control?.items ?? null, origin: control ?? null, pristine: grid.items, grid, history: [] }
}

// Grade da aba "Itens e custos" no NÍVEL DA PÁGINA (como `useControlEditor`): trocar de aba não perde o digitado e o Resumo, o
// cabeçalho e o aviso de custo incompleto continuam atualizando ao vivo. Grava com botão próprio: `updateControlEdits(id, { items },
// { expectedRevision })`, uma escrita, histórico `valores` na mesma transação.
// Ressincroniza com o controle quando muda o `id` ou, sem alteração pendente, a lista de itens (o Draft salvou, o PTAX mudou...).
export default function useControlItemsGrid({ control, profile, onSaved }) {
  const [state, setState] = useState(() => freshState(control))
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [savedMessage, setSavedMessage] = useState('')
  const [notice, setNotice] = useState('')
  const [pasteMessage, setPasteMessage] = useState('')
  // Conta as ocorrências de erro/conflito: a tela devolve o foco ao aviso a cada uma, mesmo com a mesma mensagem.
  const [alertSeq, setAlertSeq] = useState(0)
  const idCounter = useRef(0)
  const [idBase] = useState(() => `g${Math.random().toString(36).slice(2, 8)}`)
  const typingCell = useRef(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const { grid, history } = state
  // Sujeira contra o controle de ORIGEM: uma grade limpa que recebe um controle com itens diferentes ressincroniza.
  const dirty = useMemo(() => Boolean(state.origin) && isItemsGridDirty(state.origin, grid), [state.origin, grid])
  const validation = useMemo(() => validateItemsGrid(grid), [grid])
  const errors = useMemo(() => {
    const byCell = {}
    for (const entry of validation.errors) if (entry.cellKey && !(entry.cellKey in byCell)) byCell[entry.cellKey] = entry.message
    return byCell
  }, [validation])

  // Ajuste de estado durante a renderização (padrão do React para derivar estado de uma prop).
  if (control && (state.id !== control.id || (state.source !== control.items && !dirty))) {
    setState(freshState(control))
    setSaveError('')
    setConflict(false)
    setNotice('')
    setPasteMessage('')
  }

  const createId = useCallback(() => {
    idCounter.current += 1
    return `${idBase}${idCounter.current}`
  }, [idBase])

  // Troca a grade. `remember`: guarda a grade de antes na pilha do Desfazer.
  const change = useCallback((transform, { remember = true } = {}) => {
    setState((current) => {
      const next = transform(current.grid)
      if (next === current.grid) return current
      return { ...current, grid: next, history: remember ? pushSnapshot(current.history, current.grid) : current.history }
    })
    setSavedMessage('')
    setSaveError('')
  }, [])

  const cellText = useCallback((row, columnKey) => gridCellText(grid, row, columnKey), [grid])

  // Digitou na célula: o Desfazer guarda a grade na 1ª alteração de cada célula focada (não uma por tecla).
  const setCell = useCallback(
    (row, columnKey, text) => {
      const item = grid.items[row]
      if (!item) return
      const cellKey = cellKeys.item(item.id, columnKey)
      const first = typingCell.current !== cellKey
      typingCell.current = cellKey
      change((current) => setGridCell(current, row, columnKey, text), { remember: first })
    },
    [grid, change]
  )

  const commitCell = useCallback(
    (cellKey) => {
      typingCell.current = null
      change((current) => commitGridCell(current, cellKey), { remember: false })
    },
    [change]
  )

  const addItem = useCallback(() => change((current) => addGridItem(current, createId)), [change, createId])
  const removeItem = useCallback((index) => change((current) => removeGridItem(current, index)), [change])
  const toggleExcluded = useCallback((index) => change((current) => toggleGridExcluded(current, index)), [change])
  // "Preencher com o DBCorp": valores de fora entram na grade (quem grava é o "Salvar itens").
  const applyValues = useCallback((changes) => change((current) => applyItemValues(current, changes)), [change])
  // "Adicionar pedidos" (Previsão): a lista inteira de itens já com os novos no fim. O valor de origem dos novos vira a base da
  // marca "Digitado" (só o que o admin mudar depois é digitado).
  const replaceItems = useCallback(
    (items) =>
      change((current) => {
        const originals = { ...current.originals }
        for (const item of items) {
          if (item.id in originals) continue
          originals[item.id] = { po: item.po, sqCode: item.sqCode, description: item.description, qtyKg: item.qtyKg, priceUsd: item.priceUsd ?? null, priceSource: item.priceSource }
        }
        return { ...current, items, originals }
      }),
    [change]
  )

  // Colar um bloco do Excel a partir da célula (row, column), como no Draft: o bloco entra na grade (itens novos além do fim, até o
  // limite), a mensagem resume o que aconteceu (só para bloco maior que 1x1) e o Desfazer guarda a grade de antes.
  // -> { focus: [linha, coluna] } com a última célula atingida; null quando nada foi colado ou a grade está gravando.
  const paste = useCallback(
    (event, row, column) => {
      event.preventDefault()
      if (saving) return null
      const text = event.clipboardData?.getData('text') ?? ''
      const table = parseClipboardTable(text)
      if (table.length === 0) return null
      const { grid: next, report } = pasteItemsGrid(grid, { row, column, text, createId })
      if (report.rows === 0) return null
      typingCell.current = null
      change(() => next)
      const single = table.length === 1 && table[0].length === 1
      setPasteMessage(single ? '' : describeItemsPasteReport(report))
      return { focus: [row + report.rows - 1, column + report.columns - 1] }
    },
    [grid, saving, createId, change]
  )

  const undo = useCallback(() => {
    if (saving) return
    typingCell.current = null
    setPasteMessage('')
    setSaveError('') // um save falho + Desfazer não deixa o banner de erro preso (o conflito segue até recarregar)
    setState((current) => {
      if (current.history.length === 0) return current
      return { ...current, grid: current.history[current.history.length - 1], history: current.history.slice(0, -1) }
    })
    setSavedMessage('')
  }, [saving])

  const discard = useCallback(() => {
    typingCell.current = null
    setPasteMessage('')
    setState(freshState(control))
    setSaveError('')
    setConflict(false)
    setNotice('')
    setSavedMessage('')
  }, [control])

  // -> { ok, firstCellKey? }. Com erro de validação não grava e devolve a 1ª célula com erro (a tela foca nela).
  async function save() {
    if (!control || saving) return { ok: false }
    if (!validation.valid) return { ok: false, firstCellKey: validation.errors.find((entry) => entry.cellKey)?.cellKey ?? null }
    const patch = buildItemsGridPatch(control, grid)
    if (Object.keys(patch).length === 0) {
      setState(freshState(control))
      setNotice('')
      return { ok: true }
    }
    // O erro da tentativa anterior fica na tela até o resultado desta (o aviso não pisca): um 2º erro igual é uma NOVA ocorrência
    // (`alertSeq`) e a tela devolve o foco ao banner.
    setSaving(true)
    try {
      await updateControlEdits(control.id, patch, { expectedRevision: control.revision }, profile)
      const updated = await getControl(control.id)
      if (!mounted.current) return { ok: true }
      setState(freshState(updated))
      setSaveError('')
      setNotice('')
      setPasteMessage('')
      setSavedMessage('Itens salvos.')
      onSaved?.(updated)
      return { ok: true }
    } catch (error) {
      if (mounted.current) {
        if (error?.code === CONTROL_REVISION_CONFLICT_CODE) setConflict(true)
        else setSaveError(buildActionErrorMessage('Não foi possível salvar os itens', error))
        setAlertSeq((count) => count + 1)
      }
      return { ok: false }
    } finally {
      if (mounted.current) setSaving(false)
    }
  }

  // Conflito de revisão: recarrega o controle gravado por outra sessão e descarta a grade local.
  async function reloadAndDiscard() {
    try {
      const fresh = await getControl(control.id)
      if (!mounted.current) return
      setState(freshState(fresh))
      setConflict(false)
      setSaveError('')
      setNotice('')
      setPasteMessage('')
      onSaved?.(fresh)
    } catch (error) {
      if (mounted.current) {
        setSaveError(buildActionErrorMessage('Não foi possível recarregar o controle', error))
        setAlertSeq((count) => count + 1)
      }
    }
  }

  return {
    grid,
    items: grid.items,
    touched: grid.items !== state.pristine,
    dirty,
    errors,
    invalidCount: validation.errors.length,
    saving,
    saveError,
    conflict,
    savedMessage,
    notice,
    setNotice,
    pasteMessage,
    alertSeq,
    history,
    createId,
    cellText,
    setCell,
    commitCell,
    addItem,
    removeItem,
    toggleExcluded,
    applyValues,
    replaceItems,
    paste,
    undo,
    discard,
    save,
    reloadAndDiscard,
    dismissSaved: () => setSavedMessage(''),
  }
}
