import { useEffect, useId, useMemo, useRef, useState } from 'react'
import Icon from '../../components/Icon'
import { normalizeComparableText } from '../processes/processStatus'
import { formatKgBr, listConsolidationOrders, summarizeSelection } from './consolidationOrders'
import { getCachedConsolidationSheet, readConsolidationSheet } from './consolidationSheet'
import { plural } from './plural'
import './controle.css'
import './controle-import.css'
import './controle-previsao.css'

const REF_LABEL = 'LCL - FOB SHANGHAI'
const READ_ERROR_PREFIX = 'Não foi possível ler a planilha.'
const CONTINUE_HINT = 'Escolha ao menos um pedido que não seja amostra'

function searchableText(order) {
  return normalizeComparableText(
    [order.poRef, ...order.pedidos, order.exporter, ...order.items.map((item) => item.commercialName)].filter(Boolean).join(' ')
  )
}

function productsOf(order) {
  return order.items.map((item) => item.commercialName).filter(Boolean).join(' · ')
}

function formatRowCount(count) {
  return `${Number(count).toLocaleString('pt-BR')} ${count === 1 ? 'linha' : 'linhas'}`
}

// Seletor do .xlsx: o input real fica oculto por clip (padrão `ctl-file-btn`), nunca `display: none`.
function SheetPicker({ label, disabled, small = false, onFile }) {
  return (
    <label className={`secondary-button ctl-file-btn${small ? ' ctl-nc-sm' : ''}`}>
      <input
        type="file"
        accept=".xlsx"
        disabled={disabled}
        aria-label={label}
        onChange={(event) => {
          const [file] = event.target.files ?? []
          event.target.value = ''
          if (file) onFile(file)
        }}
      />
      {label}
    </label>
  )
}

// Passo "pedidos" da Consolidada (quadro 3 do mock): lê a planilha do DBCorp ANEXADA aqui (a mesma do "Importar do
// DBCorp"), lista os pedidos "LCL - FOB SHANGHAI" ainda sem embarque e deixa escolher. Não lê preço e não grava nada.
// `selected` é um Set de `order.key`, mantido por quem usa o passo (a seleção sobrevive ao "← Pedidos").
// Usado também por "Adicionar pedidos" (edição da Previsão): `continueLabel` troca o texto do botão e `allowOnlySamples`
// deixa continuar só com amostra (a Previsão já tem pedido; na criação ela exige ao menos 1 que não seja amostra).
export default function ConsolidationOrdersStep({
  controls,
  todayKey,
  selected,
  onSelectedChange,
  onContinue,
  continueLabel = 'Continuar',
  allowOnlySamples = false,
}) {
  const [sheet, setSheet] = useState(() => getCachedConsolidationSheet())
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [showSamples, setShowSamples] = useState(true)
  const mountedRef = useRef(true)
  const hintId = useId()

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  async function handleFile(file) {
    if (reading) return
    setReading(true)
    setError('')
    try {
      const next = await readConsolidationSheet(file)
      if (!mountedRef.current) return
      setSheet(next)
      onSelectedChange(new Set())
    } catch (readError) {
      if (mountedRef.current) {
        const message = String(readError?.message ?? '').trim()
        setError(message ? `${READ_ERROR_PREFIX} ${message}` : READ_ERROR_PREFIX)
      }
    } finally {
      if (mountedRef.current) setReading(false)
    }
  }

  const listing = useMemo(
    () => (sheet ? listConsolidationOrders(sheet.rows, { controls, todayKey }) : null),
    [sheet, controls, todayKey]
  )
  const orders = useMemo(() => listing?.orders ?? [], [listing])
  const visible = useMemo(() => {
    const term = normalizeComparableText(query.trim())
    return orders.filter((order) => (showSamples || !order.isSample) && (term === '' || searchableText(order).includes(term)))
  }, [orders, showSamples, query])
  const chosen = useMemo(() => orders.filter((order) => selected.has(order.key) && (showSamples || !order.isSample)), [orders, selected, showSamples])
  const totals = useMemo(() => summarizeSelection(chosen), [chosen])

  function toggle(key) {
    const next = new Set(selected)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    onSelectedChange(next)
  }

  function changeShowSamples(checked) {
    setShowSamples(checked)
    // Amostra escondida não pode ficar escolhida às escuras: sai da seleção junto.
    if (!checked) {
      const next = new Set(selected)
      for (const order of orders) if (order.isSample) next.delete(order.key)
      onSelectedChange(next)
    }
  }

  const errorBanner = error ? (
    <div className="error-banner" role="alert">
      {error}
    </div>
  ) : null

  if (reading) {
    return (
      <div className="ctl-nc-step">
        <div className="ctl-drop ctl-nc-reading" role="status">
          <Icon name="file" size={30} />
          <div>
            <b>Lendo a planilha…</b>
            <div className="ctl-drop__meta">Ela é lida aqui no navegador; nada é guardado no Portal.</div>
          </div>
        </div>
      </div>
    )
  }

  if (!sheet) {
    return (
      <div className="ctl-nc-step">
        {errorBanner}
        <div className="ctl-drop">
          <Icon name="file" size={30} />
          <div>
            <b>Anexe a planilha do DBCorp</b>
            <div className="ctl-drop__meta">
              Use o .xlsx exportado do DBCorp (a mesma planilha que você importa em Chegadas, no botão Importar do DBCorp). Ele é lido agora no navegador e nada é guardado no Portal.
            </div>
          </div>
          <span className="ctl-drop__action">
            <SheetPicker label="Escolher planilha" onFile={handleFile} />
          </span>
        </div>
      </div>
    )
  }

  // Só amostra escolhida não basta: a Previsão precisa de ao menos 1 pedido que não seja amostra.
  const canContinue = allowOnlySamples ? chosen.length > 0 : totals.orderCount > 0
  const onlySamples = chosen.length > 0 && totals.orderCount === 0 && !allowOnlySamples
  const noOrders = orders.length === 0
  const hiddenText =
    listing.hiddenCount > 0 && listing.hiddenExampleRef ? ` (ex.: os do ${listing.hiddenExampleRef}).` : '.'

  return (
    <div className="ctl-nc-step">
      {errorBanner}
      <div className="ctl-nc-srcbar">
        <div className="ctl-nc-srcbar__file">
          <Icon name="file" size={20} />
          <div>
            <b>{`Planilha do DBCorp: ${sheet.fileName || 'sem nome'}`}</b>
            <small>{`Lida agora no navegador · ${formatRowCount(sheet.rowCount)} · nada é guardado no Portal`}</small>
          </div>
        </div>
        <SheetPicker label="Trocar planilha" small onFile={handleFile} />
      </div>

      {noOrders ? (
        <p className="ctl-muted ctl-nc-none" role="status">
          {listing.hiddenCount > 0
            ? `Nenhum pedido disponível: os ${listing.hiddenCount} da REF ${REF_LABEL} sem embarque já estão em outros controles.`
            : `Nenhum pedido da REF ${REF_LABEL} sem embarque nesta planilha.`}
        </p>
      ) : (
        <>
          <div className="ctl-toolbar ctl-nc-toolbar">
            <label className="ctl-search">
              <Icon name="search" size={16} />
              <input
                type="search"
                placeholder="Buscar pedido, fornecedor ou produto"
                aria-label="Buscar pedido"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <span className="ctl-badge ctl-badge--info">{`REF. EMBARQUE = ${REF_LABEL}`}</span>
            <label className="ctl-nc-smp">
              <input type="checkbox" className="ctl-nc-chk" checked={showSamples} onChange={(event) => changeShowSamples(event.target.checked)} />
              Mostrar amostras
            </label>
          </div>
          <div className="ctl-tw ctl-nc-tw">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 36 }} aria-label="Incluir" />
                  <th>Pedido</th>
                  <th>Fornecedor</th>
                  <th>Produto</th>
                  <th>Prontidão</th>
                  <th className="r">kg</th>
                </tr>
              </thead>
              <tbody>
                {visible.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="ctl-muted">
                      Nenhum pedido com essa busca.
                    </td>
                  </tr>
                ) : (
                  visible.map((order) => {
                    const on = selected.has(order.key)
                    return (
                      <tr
                        key={order.key}
                        className={`ctl-nc-row${on ? ' ctl-nc-row--on' : ''}${order.isSample ? ' ctl-nc-row--smp' : ''}`}
                        onClick={() => toggle(order.key)}
                      >
                        <td>
                          <input
                            type="checkbox"
                            className="ctl-nc-chk"
                            checked={on}
                            aria-label={`Incluir ${order.poRef}`}
                            onClick={(event) => event.stopPropagation()}
                            onChange={() => toggle(order.key)}
                          />
                        </td>
                        <td className="ctl-mono">
                          <b>{order.poRef}</b>
                          {order.isSample ? (
                            <>
                              {' '}
                              <span className="ctl-badge">Amostra</span>
                            </>
                          ) : null}
                        </td>
                        <td>{order.exporter || '–'}</td>
                        <td className="ctl-nc-wrap">{productsOf(order) || '–'}</td>
                        <td>{order.readiness.label}</td>
                        <td className="r ctl-num">{formatKgBr(order.totalKg)}</td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
      <p className="ctl-nc-note">{`Pedidos que já estão em outro controle consolidado não aparecem${hiddenText}`}</p>

      <div className="ctl-nc-foot">
        <div className="ctl-nc-tot">
          <b>{plural(totals.orderCount, 'pedido', 'pedidos')}</b>
          {` · ${formatKgBr(totals.kg)} kg · ${plural(totals.supplierCount, 'fornecedor', 'fornecedores')}`}
          {onlySamples ? (
            <small className="ctl-nc-hint" id={hintId}>
              Amostra não conta como pedido: escolha ao menos um pedido que não seja amostra.
            </small>
          ) : null}
        </div>
        <div className="ctl-nc-foot__actions">
          <button type="button" className="secondary-button" onClick={() => onSelectedChange(new Set())}>
            Limpar
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={!canContinue}
            title={onlySamples ? CONTINUE_HINT : undefined}
            aria-describedby={onlySamples ? hintId : undefined}
            onClick={() => onContinue(chosen)}
          >
            {continueLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
