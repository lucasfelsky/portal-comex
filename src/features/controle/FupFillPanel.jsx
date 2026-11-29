import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import Icon from '../../components/Icon'
import Skeleton from '../../components/Skeleton'
import { getControlFupPrices, listControlFupPrices } from '../../services/controlFupRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { formatDate } from './controlView'
import { formatPtBr } from './controlTariffs'
import { buildFupIndex, fillEmptyFromFup, matchFupLine, summarizeFup } from './fup/fupPrices'
import { plural } from './plural'
import './controle.css'
import './controle-import.css'

const FIELD_LABELS = { priceUsd: 'Preço US$', ncm: 'NCM', iiPct: 'II', ipiPct: 'IPI' }
const VALUE_FIELDS = ['priceUsd', 'priceSource', 'ncm', 'iiPct', 'ipiPct']

function show(field, value) {
  if (value === null || value === undefined || value === '') return '–'
  if (field === 'iiPct' || field === 'ipiPct') return `${formatPtBr(value)}%`
  if (field === 'ncm') return String(value)
  return formatPtBr(value)
}

// Pedidos (só dígitos) dos itens que contam para o preenchimento. Item sem pedido não dá para buscar por id: nesse caso a
// leitura é da coleção inteira (o casamento por SQ + PO ou por PO + nome precisa de todos os pedidos).
function pedidosOf(items) {
  const counted = items.filter((item) => item.excludedFromCost !== true)
  const pedidos = counted.map((item) => String(item.orderNumber ?? '').replace(/\D/g, '').replace(/^0+(?=\d)/, ''))
  return { pedidos: [...new Set(pedidos.filter(Boolean))], needsFullRead: pedidos.some((pedido) => pedido === '') }
}

// Painel "Preencher com o DBCorp" (C4.3), dentro da edição de valores (aba "Itens e custos", controle vinculado).
// Lê o FUP já gravado (nunca o arquivo), preenche SÓ o que está vazio (preço, NCM, II, IPI), mostra o que diverge
// (padrão "Manter") e aplica NA SESSÃO DE EDIÇÃO: quem grava é o "Salvar alterações", com a trava de revisão.
export default function FupFillPanel({ control, editor, onClose, onApplied }) {
  const [state, setState] = useState({ status: 'loading', docs: [], error: '' })
  const [reloadToken, setReloadToken] = useState(0)
  const [decisions, setDecisions] = useState({})
  const [{ pedidos, needsFullRead }] = useState(() => pedidosOf(control.items))

  useEffect(() => {
    let isMounted = true

    async function load() {
      try {
        const docs = needsFullRead ? await listControlFupPrices() : await getControlFupPrices(pedidos)
        if (isMounted) setState({ status: 'ready', docs, error: '' })
      } catch (error) {
        if (isMounted) setState({ status: 'error', docs: [], error: buildActionErrorMessage('Não foi possível carregar o FUP gravado', error) })
      }
    }

    load()
    return () => {
      isMounted = false
    }
  }, [reloadToken, needsFullRead, pedidos])

  const items = control.items
  const computed = useMemo(() => {
    if (state.status !== 'ready' || state.docs.length === 0) return null
    const index = buildFupIndex(state.docs)
    const fill = fillEmptyFromFup(items, index, { allowNameMatch: true })
    const labelOf = new Map(items.map((item) => [item.id, [item.description || 'item sem nome', item.po].filter(Boolean).join(' · ')]))
    const changed = []
    fill.items.forEach((item, position) => {
      if (item === items[position]) return
      const values = {}
      for (const field of VALUE_FIELDS) if (item[field] !== items[position][field]) values[field] = item[field]
      changed.push({ itemId: item.id, values })
    })
    // PTAX da DI dos pedidos casados (P-C4-8: só aparece aqui, nunca no cálculo).
    const ptaxes = new Set()
    for (const item of items) {
      if (item.excludedFromCost === true) continue
      const match = matchFupLine(item, index, { allowNameMatch: true })
      if (match.line && typeof match.line.ptaxDi === 'number') ptaxes.add(match.line.ptaxDi)
    }
    return {
      summary: summarizeFup(index),
      fill,
      changed,
      labelOf,
      ptax: ptaxes.size === 1 ? [...ptaxes][0] : ptaxes.size > 1 ? 'varia' : null,
      differences: fill.divergences.filter((entry) => entry.field !== 'ambiguo'),
      ambiguous: fill.divergences.filter((entry) => entry.field === 'ambiguo'),
      brl: fill.warnings.filter((entry) => entry.code === 'preco-em-reais').length,
    }
  }, [state, items])

  const keyOf = (entry) => `${entry.itemId}|${entry.field}`

  function apply() {
    if (!computed) return
    const byItem = new Map(computed.changed.map((change) => [change.itemId, { itemId: change.itemId, values: { ...change.values } }]))
    for (const entry of computed.differences) {
      if (decisions[keyOf(entry)] !== 'fup') continue
      const change = byItem.get(entry.itemId) ?? { itemId: entry.itemId, values: {} }
      change.values[entry.field] = entry.fup
      if (entry.field === 'priceUsd') change.values.priceSource = 'fup'
      byItem.set(entry.itemId, change)
    }
    const changes = [...byItem.values()]
    editor.applyValues(changes)
    onApplied?.(changes.length)
    onClose()
  }

  let body
  if (state.status === 'loading') {
    body = (
      <div role="status" aria-label="Carregando o FUP gravado">
        <Skeleton variant="card" style={{ height: 80 }} />
      </div>
    )
  } else if (state.status === 'error') {
    body = (
      <div className="error-banner" role="alert">
        {state.error}
        <div className="ctl-error-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              setState({ status: 'loading', docs: [], error: '' })
              setReloadToken((token) => token + 1)
            }}
          >
            Tentar de novo
          </button>
        </div>
      </div>
    )
  } else if (!computed) {
    body = (
      <p style={{ margin: 0 }}>
        Nenhum FUP gravado. Importe o FUP em <Link to="/controle/importar">Controle › Importar planilha</Link>.
      </p>
    )
  } else {
    const { fill, changed, differences, ambiguous, summary, ptax, brl } = computed
    body = (
      <>
        <p className="ctl-muted" style={{ margin: '0 0 8px' }}>
          {`FUP de ${formatDate(summary.latestImportedAtKey)}`}
          {ptax === 'varia' ? ' · PTAX da DI varia por pedido' : ptax !== null ? ` · PTAX da DI ${formatPtBr(ptax)}` : ''}
        </p>
        <p style={{ margin: '0 0 8px', fontWeight: 700 }}>{`Vai preencher: ${plural(changed.length, 'item', 'itens')}`}</p>
        {differences.length > 0 ? (
          <div className="ctl-tw" style={{ marginBottom: 10 }}>
            <table>
              <caption className="ctl-vis-hidden">Valores do controle diferentes do FUP do DBCorp</caption>
              <thead>
                <tr>
                  <th>Diferente do DBCorp</th>
                  <th>Campo</th>
                  <th className="r">DBCorp</th>
                  <th className="r">Controle</th>
                  <th>Manter</th>
                </tr>
              </thead>
              <tbody>
                {differences.map((entry) => (
                  <tr key={keyOf(entry)}>
                    <td className="ctl-import-wrap">{computed.labelOf.get(entry.itemId)}</td>
                    <td>{FIELD_LABELS[entry.field]}</td>
                    <td className="r ctl-num">{show(entry.field, entry.fup)}</td>
                    <td className="r ctl-num">{show(entry.field, entry.sheet)}</td>
                    <td>
                      <select
                        className="ctl-import-select"
                        aria-label={`${FIELD_LABELS[entry.field]} de ${computed.labelOf.get(entry.itemId)}`}
                        value={decisions[keyOf(entry)] ?? 'manter'}
                        onChange={(event) => setDecisions((current) => ({ ...current, [keyOf(entry)]: event.target.value }))}
                      >
                        <option value="manter">Manter</option>
                        <option value="fup">Usar DBCorp</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <ul className="ctl-muted" style={{ margin: '0 0 10px', paddingLeft: 18 }}>
          {fill.stats.withoutMatch > 0 ? <li>{`${plural(fill.stats.withoutMatch, 'item sem par', 'itens sem par')} no FUP: ficam como estão.`}</li> : null}
          {ambiguous.length > 0 ? <li>{`${plural(ambiguous.length, 'item com mais de um preço', 'itens com mais de um preço')} no DBCorp: não preenche.`}</li> : null}
          {brl > 0 ? <li>{`${plural(brl, 'item com preço em R$', 'itens com preço em R$')} no FUP: o preço não é preenchido.`}</li> : null}
          {fill.stats.skippedExcluded > 0 ? <li>{`${plural(fill.stats.skippedExcluded, 'item sem valor comercial', 'itens sem valor comercial')}: não é tocado.`}</li> : null}
        </ul>
      </>
    )
  }

  const canApply = Boolean(computed) && (computed.changed.length > 0 || computed.differences.some((entry) => decisions[keyOf(entry)] === 'fup'))

  return (
    <section className="ctl-card ctl-fup-panel" role="region" aria-label="Preencher com o DBCorp" style={{ marginBottom: 14 }}>
      <h3>
        Preencher com o DBCorp <small className="ctl-muted">{'só o que está vazio; nada é gravado até "Salvar alterações"'}</small>
      </h3>
      {body}
      <div className="ctl-import-actions" style={{ padding: '4px 0 0' }}>
        <button type="button" className="primary-button" onClick={apply} disabled={!canApply}>
          <Icon name="sync" size={14} /> Aplicar na edição
        </button>
        <button type="button" className="secondary-button" onClick={onClose}>
          Fechar
        </button>
      </div>
    </section>
  )
}
