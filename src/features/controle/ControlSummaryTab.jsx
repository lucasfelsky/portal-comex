import { isPrevisionControl } from './controlModel'
import { formatBrl, formatNumber, formatUsd } from './controlView'
import './controle.css'

const BAR_COLORS = ['#2f6f7c', '#14dda7', '#e0a21a', '#7fb3c4']

// Aba "Resumo" de /controle/:controlId (C5.0): extraída literalmente de ControlDetailPage.jsx, sem mudar o DOM.
function Kpi({ label, value, sub }) {
  return (
    <div className="ctl-kpi">
      <div className="ctl-kpi__l">{label}</div>
      <div className="ctl-kpi__v">{value}</div>
      <div className="ctl-kpi__s">{sub}</div>
    </div>
  )
}

export default function ControlSummaryTab({ control, result }) {
  const { totals, taxes, merchandise, quantities, afrmm, operational, storage, broker, freight } = result
  const pisPct = control.tariffs?.tributos?.values?.pisPct
  const cofinsPct = control.tariffs?.tributos?.values?.cofinsPct
  const operationalBrl = totals.operationalBrl
  // Previsão sem frete informado: "–" (o 0,0000 só diria que o adicional é zero).
  const noPrevisionFreight = isPrevisionControl(control) && !(freight.totalUsd > 0)
  const parts =
    operationalBrl === null
      ? null
      : [
          ['AFRMM + taxa do CE', afrmm.brl],
          ['Agente (inclui frete)', operational.totalBrl],
          ['Armazenagem', storage.totalBrl],
          ['Despachante', broker.totalBrl],
        ]

  return (
    <>
      <div className="ctl-kpis">
        <Kpi
          label="Net/kg operacional"
          value={totals.netKgBrl === null ? '–' : `R$ ${formatNumber(totals.netKgBrl, 2)}`}
          sub={`US$ ${formatNumber(totals.netKgUsd, 3)} por kg`}
        />
        <Kpi label="Mercadoria" value={formatUsd(merchandise.fobUsd)} sub={`${formatBrl(merchandise.fobBrl)} no PTAX`} />
        <Kpi
          label="Adicional CFR"
          value={quantities.itemsKg > 0 && !noPrevisionFreight ? `US$ ${formatNumber(freight.cfrAddPerKgUsd, 4)}` : '–'}
          sub={
            noPrevisionFreight && quantities.itemsKg > 0
              ? 'frete ainda não informado'
              : quantities.itemsKg > 0
                ? `frete ${formatUsd(freight.totalUsd)} ÷ ${formatNumber(quantities.itemsKg, 0)} kg líquidos`
                : 'sem quantidade nos itens'
          }
        />
        <Kpi
          label="Custo operacional"
          value={formatBrl(operationalBrl)}
          sub={`${formatNumber(quantities.netKg, 0)} kg líquidos`}
        />
      </div>
      <div className="ctl-grid2">
        <div className="ctl-card">
          <h3>
            De onde vem o custo por kg{' '}
            <small className="ctl-muted">{`${formatBrl(operationalBrl)} ÷ ${formatNumber(quantities.netKg, 0)} kg`}</small>
          </h3>
          {parts ? (
            <>
              <div className="ctl-bar" role="img" aria-label="Composição do custo operacional">
                {parts.map(([label, value], index) => (
                  <i key={label} style={{ width: `${(value / operationalBrl) * 100}%`, background: BAR_COLORS[index] }} />
                ))}
              </div>
              <div className="ctl-legend">
                {parts.map(([label, value], index) => (
                  <div key={label}>
                    <i style={{ background: BAR_COLORS[index] }} />
                    <span>{label}</span>
                    <b className="ctl-num">{`${formatBrl(value)} · ${formatNumber((value / operationalBrl) * 100, 1)}%`}</b>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className="ctl-muted">Não foi possível compor o custo: há tarifas ausentes.</p>
          )}
          <div className="ctl-formula">
            {`net/kg do item = preço × PTAX + ${formatNumber(totals.netKgBrl, 4)} + (II ÷ quantidade)`}
          </div>
        </div>
        <div className="ctl-card">
          <h3>
            Tributos <small className="ctl-muted">R$</small>
          </h3>
          <div className="ctl-kv">
            <div>
              <span>II</span>
              <b>{formatNumber(taxes.ii)}</b>
            </div>
            <div>
              <span>IPI</span>
              <b>{formatNumber(taxes.ipi)}</b>
            </div>
            <div>
              <span>{`PIS ${formatNumber(pisPct, 2)}%`}</span>
              <b>{formatNumber(taxes.pis)}</b>
            </div>
            <div>
              <span>{`COFINS ${formatNumber(cofinsPct, 2)}%`}</span>
              <b>{formatNumber(taxes.cofins)}</b>
            </div>
            <div>
              <span>
                <b>Total</b>
              </span>
              <b>{formatNumber(taxes.total)}</b>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}
