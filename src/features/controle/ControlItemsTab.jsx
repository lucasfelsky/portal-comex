import { useState } from 'react'
import { plural } from './plural'
import ConfirmDialog from '../../components/ConfirmDialog'
import Icon from '../../components/Icon'
import { EditCell, TextCell } from './ControlEditCell'
import { canAddItem, cellKeys, createManualItem, removeItem, setItemField } from './controlEditing'
import { isPrevisionControl } from './controlModel'
import { formatNumber } from './controlView'
import './controle.css'
import './controle-edit.css'
import './controle-import.css'

const FROM_PROCESS_HINT = 'Vem de Chegadas: altere no processo e use Atualizar'
const FROM_DBCORP_HINT = 'Vem do DBCorp'

// Aba "Itens e custos". Leitura = a tabela da C2/C3 (13 colunas, selos verde/vermelho, rodapé). Com `edit` (sessão de
// edição da C3b) as células de preço, NCM, IPI e II viram inputs com a mesma aparência; PO, SQ, descrição e quantidade
// só se editam no item manual (o de Chegadas vem do processo). As colunas calculadas seguem a prévia ao vivo.
export default function ControlItemsTab({ control, result, edit = null }) {
  const items = control.items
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
  const typed = items.some(
    (item) =>
      item.source === 'manual' ||
      (item.source === 'chegadas' && (item.priceUsd != null || Boolean(item.ncm) || item.iiPct != null || item.ipiPct != null))
  )

  const [removing, setRemoving] = useState(null)
  const update = (changes) => edit.update((session) => ({ ...session, items: changes(session.items) }))
  // Item digitado e ainda em branco sai direto; qualquer outro pede confirmação (o de Chegadas pode voltar no Atualizar).
  const requestRemove = (index, item, name) => {
    const blankManual = item.source === 'manual' && !item.description && !item.po && item.priceUsd == null && !item.qtyKg
    if (blankManual) update((list) => removeItem(list, index))
    else setRemoving({ index, name, fromProcess: item.source === 'chegadas' })
  }
  const setField = (index, field, value) => update((list) => setItemField(list, index, field, value))

  return (
    <>
      <div className="ctl-card ctl-card--flush">
        <h3>
          Itens do controle{' '}
          <small className="ctl-muted">
            {fromProcess ? <span className="ctl-src ctl-src--c">Chegadas</span> : null}
            {fromProcess ? ' PO, SQ, descrição, kg  ' : null}
            {fromDbcorp ? <span className="ctl-src ctl-src--d">DBCorp</span> : null}
            {fromDbcorp ? ' PO, pedido, descrição, kg  ' : null}
            {typed ? <span className="ctl-src">Digitado</span> : null}
            {typed ? ' preço, NCM, IPI e II  ' : null}
            {fromFup ? <span className="ctl-src ctl-src--d">DBCorp</span> : null}
            {fromFup ? ' preço  ' : null}
            {fromSheet ? <span className="ctl-src">Planilha</span> : null}
            {fromSheet ? ' PO, SQ, descrição, kg, preço, NCM, IPI e II  ' : null}
            <span className="ctl-src ctl-src--k">Calculado</span> totais e Net/kg
          </small>
        </h3>
        <div className="ctl-tw ctl-stk" style={{ border: 0, borderRadius: 0 }}>
          <table className={[edit ? 'ctl-edit-items' : '', fromDbcorp ? 'ctl-items-dbcorp' : ''].filter(Boolean).join(' ') || undefined}>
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
                const manual = item.source === 'manual'
                const lockHint = item.source === 'dbcorp' ? FROM_DBCORP_HINT : FROM_PROCESS_HINT
                const name = item.description || 'item sem nome'
                const dash = excluded ? (
                  <span title="Sem valor comercial na planilha">–</span>
                ) : noPrice ? (
                  <span title="Preço ainda não informado">–</span>
                ) : null
                const blank = excluded || noPrice
                const badgeTone = calc.netKgBrl === null ? '' : calc.netKgBrl === max && max !== min ? ' ctl-badge--danger' : calc.netKgBrl === min && max !== min ? ' ctl-badge--ok' : ''
                const field = (name2) => cellKeys.item(item.id, name2)

                if (edit) {
                  return (
                    <tr key={item.id}>
                      <td>
                        <div className="ctl-edit-po">
                          {manual ? (
                            <TextCell edit={edit} cellKey={field('po')} column="po" mono maxLength={60} value={item.po} label={`PO de ${name}`} onChange={(value) => setField(index, 'po', value)} />
                          ) : (
                            <span className="ctl-mono" title={lockHint}>
                              {item.po}
                            </span>
                          )}
                          <button
                            type="button"
                            className={`ctl-edit-toggle${excluded ? ' ctl-edit-toggle--on' : ''}`}
                            aria-pressed={excluded}
                            aria-label={`Sem valor comercial: ${name}`}
                            title="Sem valor comercial: o item não entra no custo"
                            onClick={() => setField(index, 'excludedFromCost', !excluded)}
                          >
                            s/v
                          </button>
                        </div>
                        {item.orderNumber ? <div className="ctl-sub-note">{`pedido ${item.orderNumber}`}</div> : null}
                        {item.supplier ? <div className="ctl-sub-note ctl-sub-note--supplier">{item.supplier}</div> : null}
                      </td>
                      <td className="ctl-mono" title={manual ? undefined : lockHint}>
                        {manual ? (
                          <TextCell edit={edit} cellKey={field('sqCode')} column="sq" mono maxLength={60} value={item.sqCode} label={`SQ de ${name}`} onChange={(value) => setField(index, 'sqCode', value)} />
                        ) : (
                          item.sqCode
                        )}
                      </td>
                      <td className="ctl-desc" title={manual ? undefined : lockHint}>
                        {manual ? (
                          <TextCell edit={edit} cellKey={field('description')} column="desc" maxLength={300} value={item.description} label={`Descrição do item ${index + 1}`} onChange={(value) => setField(index, 'description', value)} />
                        ) : (
                          item.description
                        )}
                      </td>
                      <td>
                        <EditCell edit={edit} cellKey={field('ncm')} field="ncm" column="ncm" align="l" mono inputMode="numeric" value={item.ncm} label={`NCM de ${name}`} />
                      </td>
                      <td className="r">
                        <EditCell edit={edit} cellKey={field('ipiPct')} field="ipiPct" column="ipi" value={item.ipiPct} label={`IPI % de ${name}`} />
                      </td>
                      <td className="r">
                        <EditCell edit={edit} cellKey={field('iiPct')} field="iiPct" column="ii" value={item.iiPct} label={`II % de ${name}`} />
                      </td>
                      <td className="r ctl-num" title={manual ? undefined : lockHint}>
                        {manual ? (
                          <EditCell edit={edit} cellKey={field('qtyKg')} field="qtyKg" column="qty" value={item.qtyKg} label={`Quantidade kg de ${name}`} />
                        ) : (
                          formatNumber(item.qtyKg, 0)
                        )}
                      </td>
                      <td className="r">
                        <EditCell edit={edit} cellKey={field('priceUsd')} field="priceUsd" column="price" value={item.priceUsd} label={`Preço US$ de ${name}`} />
                      </td>
                      <td className="r ctl-num">{blank ? dash : formatNumber(calc.fobUsd)}</td>
                      <td className="r ctl-num">{blank ? dash : formatNumber(calc.cfrUsd)}</td>
                      <td className="r ctl-num">{blank ? dash : formatNumber(calc.iiBrl)}</td>
                      <td className="r ctl-num">{blank ? dash : formatNumber(calc.ipiBrl)}</td>
                      <td className="r ctl-num">
                        {noPrice ? dash : <span className={`ctl-badge${badgeTone}`}>{formatNumber(calc.netKgBrl)}</span>}
                        {edit ? (
                          <button type="button" className="ctl-xbtn" aria-label={`Remover item ${name}`} onClick={() => requestRemove(index, item, name)}>
                            ×
                          </button>
                        ) : null}
                      </td>
                    </tr>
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
        {edit ? (
          <div style={{ padding: '10px 20px 14px' }}>
            <button
              type="button"
              className="secondary-button"
              disabled={!canAddItem(items)}
              onClick={() => update((list) => [...list, createManualItem(edit.createId, list.length)])}
            >
              <Icon name="plus" size={14} /> Adicionar item
            </button>
          </div>
        ) : null}
      </div>
      <ConfirmDialog
        open={removing !== null}
        title="Remover item?"
        message={
          removing?.fromProcess
            ? `"${removing.name}" vem de Chegadas: ele sai só deste controle e pode voltar se você usar Atualizar pelo processo. A remoção só vale depois de Salvar.`
            : `"${removing?.name ?? ''}" será removido deste controle. A remoção só vale depois de Salvar.`
        }
        confirmLabel="Remover"
        cancelLabel="Cancelar"
        tone="danger"
        onConfirm={() => {
          const index = removing?.index
          setRemoving(null)
          if (typeof index === 'number') update((list) => removeItem(list, index))
        }}
        onCancel={() => setRemoving(null)}
      />
      <p className="ctl-footnote">
        Selo verde = menor Net/kg, vermelho = maior. Colunas de preço e imposto só aparecem para quem tem acesso ao Controle.
      </p>
    </>
  )
}
