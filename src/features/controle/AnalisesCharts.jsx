import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { chartScale } from './analisesBoard'
import { formatNumber, kindLabel, kindTone } from './controlView'
import { plural } from './plural'
import './controle.css'
import './controle-analises.css'

// Gráficos das Análises (C8), portados do mock-up v11 (anMonthChart / anBars) com SVG próprio, sem biblioteca.
const MONTHS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']
const VALUE_LABEL_MAX_BARS = 14 // acima disso os números das barras se sobrepõem: só o maior fica escrito (o resto está no <title> e na tabela)

const COMPACT_QUERY = '(max-width: 560px)'

// Celular: o gráfico muda de proporção (viewBox mais estreito) em vez de só encolher, para os textos ficarem em ~10 px.
function useCompactChart() {
  const read = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(COMPACT_QUERY).matches
  const [compact, setCompact] = useState(read)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined
    const query = window.matchMedia(COMPACT_QUERY)
    const update = () => setCompact(query.matches)
    update()
    query.addEventListener?.('change', update)
    return () => query.removeEventListener?.('change', update)
  }, [])
  return compact
}

const monthName = (key) => MONTHS[Number(key.slice(5, 7)) - 1] ?? key.slice(5, 7)
const monthFull = (key) => `${monthName(key)}/${key.slice(0, 4)}`

// Barras do Net/kg médio por mês de EMBARQUE. `months` = byMonth(...). Junto vai a tabela alternativa (leitor de tela).
export function MonthChart({ months }) {
  const compact = useCompactChart()
  const multiYear = new Set(months.map((month) => month.key.slice(0, 4))).size > 1
  const W = compact ? 360 : 720
  const H = (compact ? 200 : 230) + (multiYear ? 22 : 0)
  const L0 = compact ? 30 : 44
  const R0 = compact ? 8 : 12
  const T0 = 18
  const B0 = multiYear ? 56 : 34
  const cw = W - L0 - R0
  const ch = H - T0 - B0
  const nets = months.map((month) => month.net ?? 0)
  const { top, ticks } = chartScale(Math.max(...nets, 0))
  const barWidth = Math.min(40, (cw / months.length) * 0.62)
  const peak = nets.indexOf(Math.max(...nets))
  // Muitos meses (período longo): o nome do mês só aparece a cada `labelStep` barras, para as legendas não se tocarem.
  const labelStep = months.length <= VALUE_LABEL_MAX_BARS ? 1 : Math.ceil(months.length / 12)

  return (
    <div className="ctl-an-chart">
      <svg className={`ctl-an-svg${compact ? ' ctl-an-svg--compact' : ''}`} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Net/kg médio por mês de embarque">
        {ticks.map((tick) => {
          const y = T0 + ch - (tick / top) * ch
          return (
            <g key={tick}>
              <line x1={L0} x2={W - R0} y1={y} y2={y} className="ctl-an-gridline" />
              <text x={L0 - 8} y={y + 4} textAnchor="end" className="ctl-an-tick">
                {formatNumber(tick, 0)}
              </text>
            </g>
          )
        })}
        {months.map((month, index) => {
          const cx = L0 + (cw / months.length) * (index + 0.5)
          const net = month.net ?? 0
          const height = (net / top) * ch
          const y = T0 + ch - height
          const showValue = compact ? months.length <= 6 || index % 2 === 0 || index === peak : months.length <= VALUE_LABEL_MAX_BARS || index === peak
          const showYear = multiYear && (index === 0 || month.key.slice(0, 4) !== months[index - 1].key.slice(0, 4))
          return (
            <g key={month.key}>
              <rect x={cx - barWidth / 2} y={y} width={barWidth} height={height} rx="4" className="ctl-an-bar" />
              {showValue ? (
                <text x={cx} y={y - 6} textAnchor="middle" className="ctl-an-val">
                  {formatNumber(net, 2)}
                </text>
              ) : null}
              {index % labelStep === 0 ? (
                <text x={cx} y={T0 + ch + 18} textAnchor="middle" className="ctl-an-tick">
                  {monthName(month.key)}
                </text>
              ) : null}
              {showYear ? (
                <text x={cx} y={T0 + ch + 36} textAnchor="middle" className="ctl-an-tick">
                  {month.key.slice(0, 4)}
                </text>
              ) : null}
              <title>{`${monthFull(month.key)}: ${plural(month.n, 'controle', 'controles')}, Net/kg R$ ${formatNumber(net, 2)}`}</title>
            </g>
          )
        })}
      </svg>
      <div className="ctl-an-sr">
        <table>
          <caption>Net/kg médio por mês</caption>
          <thead>
            <tr>
              <th scope="col">Mês de embarque</th>
              <th scope="col">Controles</th>
              <th scope="col">Kg líquidos</th>
              <th scope="col">Net/kg médio (R$)</th>
            </tr>
          </thead>
          <tbody>
            {months.map((month) => (
              <tr key={month.key}>
                <th scope="row">{monthFull(month.key)}</th>
                <td>{month.n}</td>
                <td>{formatNumber(month.kg, 0)}</td>
                <td>{formatNumber(month.net, 2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// Barras horizontais (por porto ou por tipo). `items` = byPod/byKind; o valor fica escrito ao lado da barra.
export function HorizontalBars({ items, label, ariaLabel }) {
  const max = Math.max(...items.map((item) => item.net ?? 0), 1)
  return (
    <ul className="ctl-an-hb" aria-label={ariaLabel}>
      {items.map((item) => (
        <li key={item.key} className="ctl-an-row">
          <div className="ctl-an-l">
            <b>{label(item.key)}</b>
            <small>{`${plural(item.n, 'controle', 'controles')} · ${formatNumber(item.kg, 0)} kg`}</small>
          </div>
          <div className="ctl-an-track" aria-hidden="true">
            <i style={{ width: `${(((item.net ?? 0) / max) * 100).toFixed(1)}%` }} />
          </div>
          <div className="ctl-an-v">{formatNumber(item.net, 2)}</div>
        </li>
      ))}
    </ul>
  )
}

// Ranking: a linha inteira abre o controle ao clicar; pelo teclado, o número do processo é um link (Tab + Enter).
export function RankTable({ title, rows, onOpen }) {
  return (
    <div className="ctl-card ctl-card--flush ctl-an-card ctl-an-rank">
      <h3>
        {title} <small>Net/kg, a partir de 1.000 kg</small>
      </h3>
      <div className="ctl-tw">
        <table aria-label={`${title}: Net/kg, a partir de 1.000 kg`}>
          <thead>
            <tr>
              <th className="n">#</th>
              <th>Controle</th>
              <th>Tipo</th>
              <th className="r">Kg</th>
              <th className="r">Net/kg</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr
                key={row.control.id}
                className="ctl-row"
                onClick={(event) => {
                  if (!event.target.closest('a')) onOpen(row.control.id)
                }}
              >
                <td className="n ctl-num">{index + 1}</td>
                <td>
                  <Link className="ctl-row__link ctl-mono" to={`/controle/${encodeURIComponent(row.control.id)}`}>
                    <b>{row.control.processRef}</b>
                  </Link>
                </td>
                <td>
                  <span className={`ctl-badge ctl-badge--${kindTone(row.control.kind)}`}>{kindLabel(row.control.kind)}</span>
                </td>
                <td className="r ctl-num">{formatNumber(row.kg, 0)}</td>
                <td className="r ctl-num">
                  <b>{formatNumber(row.net, 2)}</b>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
