import Icon from '../../components/Icon'
import ControlTariffsCard from './ControlTariffsCard'
import { EditCell, TextCell } from './ControlEditCell'
import {
  OPERATIONAL_TEMPLATES,
  addCostLine,
  canAddCostLine,
  cellKeys,
  includeTemplateLines,
  missingTemplateLines,
  moveCostLine,
  removeCostLine,
  setInsuranceMode,
  setIofFreightInBase,
  setIofMode,
  updateCostLine,
} from './controlEditing'
import { getControlTariffFields } from './controlTariffs'
import { formatNumber, formatPct, formatUsd, operationalLineLabel } from './controlView'
import { plural } from './plural'
import './controle.css'
import './controle-edit.css'

// Mapa chave da linha de armazenagem NVT -> chave do campo da tarifa (rótulo da C1).
const NVT_LINE_FIELDS = {
  storage: 'storagePctCif',
  storageInsurance: 'storageInsurancePctCif',
  primaryZoneBrl: 'primaryZoneBrl',
  adminFeePerHblBrl: 'adminFeePerHblBrl',
  weighingInOutPerHblBrl: 'weighingInOutPerHblBrl',
  lclLoadingPerHblBrl: 'lclLoadingPerHblBrl',
  emptyReturnWashPerHblBrl: 'emptyReturnWashPerHblBrl',
  pickingPerPallet: 'pickingPerPalletBrl',
  washingPerHblBrl: 'washingPerHblBrl',
}
const NVT_LINE_ORDER = [
  'storage',
  'storageInsurance',
  'primaryZoneBrl',
  'adminFeePerHblBrl',
  'weighingInOutPerHblBrl',
  'lclLoadingPerHblBrl',
  'emptyReturnWashPerHblBrl',
  'pickingPerPallet',
  'washingPerHblBrl',
]

const CURRENCY_LABELS = { USD: 'US$', BRL: 'R$' }
const BASE_LABELS = { container: 'por contêiner', shipment: 'por embarque', cbm: 'por CBM' }
const LABEL_SUGGESTIONS = [...new Set([...OPERATIONAL_TEMPLATES.FCL, ...OPERATIONAL_TEMPLATES.LCL].map((line) => line.label))]

function StorageCard({ control, result }) {
  const { storage, quantities } = result
  const isItapoa = storage.table === 'itapoa' || storage.table === 'itapoaDg'
  const storageValues = control.tariffs?.[storage.table]?.values
  const storageTitle = {
    itapoa: 'Armazenagem Itapoá',
    itapoaDg: 'Armazenagem Itapoá, carga perigosa',
    nvtBarraDoRio: 'Armazenagem NVT · Barra do Rio',
    nvtPoly: 'Armazenagem NVT · Poly',
  }[storage.table]
  const fieldLabel = (key) => getControlTariffFields(storage.table).find((field) => field.key === key)?.label ?? key

  return (
    <div className="ctl-card">
      <h3>
        {storageTitle} <small className="ctl-muted">{isItapoa ? '1º período, 5 dias' : '1º período, 10 dias'}</small>
      </h3>
      {storage.totalBrl === null || !storageValues ? (
        <p className="ctl-muted">Tarifa de armazenagem ausente.</p>
      ) : isItapoa ? (
        <div className="ctl-kv">
          <div>
            <span>{`Armazenagem (% do CIF) · ${formatPct(storageValues.storagePctCif)}% do CIF${storage.minimumApplied ? ' · mínimo aplicado' : ''}`}</span>
            <b>{formatNumber(storage.lines[0].brl)}</b>
          </div>
          <div>
            <span>{`Retirada de contêiner · ${plural(quantities.containers, 'contêiner', 'contêineres')} × ${formatNumber(storageValues.containerPickupBrl)}`}</span>
            <b>{formatNumber(storage.lines[1].brl)}</b>
          </div>
          <div>
            <span>{`Pesagem · ${plural(quantities.containers, 'contêiner', 'contêineres')} × ${formatNumber(storageValues.weighingBrl)}`}</span>
            <b>{formatNumber(storage.lines[2].brl)}</b>
          </div>
          <div>
            <span>
              <b>Total</b>
            </span>
            <b>{formatNumber(storage.totalBrl)}</b>
          </div>
        </div>
      ) : (
        <div className="ctl-kv">
          {NVT_LINE_ORDER.map((key) => {
            const line = storage.lines.find((entry) => entry.key === key)
            if (!line) return null
            return (
              <div key={key}>
                <span>{fieldLabel(NVT_LINE_FIELDS[key])}</span>
                <b>{formatNumber(line.brl)}</b>
              </div>
            )
          })}
          {storage.imoApplied ? (
            <div>
              <span>{`Carga IMO · × fator ${formatPct(storage.imoFactor)}`}</span>
              <b>{formatNumber(storage.totalBrl - storage.subtotalBrl)}</b>
            </div>
          ) : null}
          <div>
            <span>
              <b>Total</b>
            </span>
            <b>{formatNumber(storage.totalBrl)}</b>
          </div>
        </div>
      )}
    </div>
  )
}

function AfrmmCard({ control, result }) {
  const { afrmm } = result
  return (
    <div className="ctl-card">
      <h3>AFRMM e despachante</h3>
      <div className="ctl-kv">
        <div>
          <span>{`AFRMM ${formatPct(control.tariffs?.tributos?.values?.afrmmPct)}% do frete`}</span>
          <b>{formatNumber(afrmm.afrmmBrl)}</b>
        </div>
        <div>
          <span>Taxa de utilização do CE</span>
          <b>{formatNumber(afrmm.ceFeeBrl)}</b>
        </div>
        <div>
          <span>Honorário de importação</span>
          <b>{formatNumber(result.broker.feeBrl)}</b>
        </div>
        <div>
          <span>Siscomex (mínimo)</span>
          <b>{formatNumber(result.broker.siscomexBrl)}</b>
        </div>
      </div>
    </div>
  )
}

// Edição das linhas de custo, do frete, do seguro e do IOF (C3b). Mostra TODAS as linhas, inclusive as zeradas.
function EditableCostsCard({ control, result, edit }) {
  const { operational, rates } = result
  const costs = control.operationalCosts
  const insurancePct = control.tariffs?.tributos?.values?.insurancePct
  const iofIndex = costs.findIndex((cost) => cost.key === 'iof')
  const iofLine = iofIndex >= 0 ? costs[iofIndex] : null
  const iofMode = iofLine ? (iofLine.value === null || iofLine.value === undefined ? 'auto' : 'manual') : 'none'
  const insuranceMode = control.insurance?.mode === 'manual' ? 'manual' : 'auto'
  const missing = missingTemplateLines(control.kind, costs)
  const modelName = control.kind === 'LCL' || control.kind === 'AEREO' ? 'LCL' : 'FCL'
  const setCosts = (change) => edit.update((session) => ({ ...session, operationalCosts: change(session.operationalCosts) }))
  const labelOf = (cost, index) => String(cost.label ?? '').trim() || `${index + 1}`
  const round2 = (value) => (Number.isFinite(value) ? Math.round(value * 100) / 100 : 0)

  function chooseInsurance(mode) {
    if (mode === insuranceMode) return
    edit.update((session) => {
      const suggestion = mode === 'manual' ? round2(rates.ptaxWithMargin > 0 ? operational.insurance.brl / rates.ptaxWithMargin : 0) : undefined
      return { ...session, insurance: setInsuranceMode(session.insurance, mode, suggestion) }
    })
    if (mode === 'manual') requestAnimationFrame(() => document.querySelector('[data-cell="insurance"]')?.focus())
  }

  function chooseIof(mode) {
    if (mode === iofMode) return
    setCosts((list) => setIofMode(list, mode, mode === 'manual' ? round2(operational.iof?.usd ?? 0) : undefined))
    if (mode === 'manual') requestAnimationFrame(() => document.querySelector('[data-cell="iof"]')?.focus())
  }

  // Linha nova antes do IOF, com o foco no campo do rótulo (a chave é conhecida antes de criar a linha).
  function addLine() {
    const id = edit.createId()
    setCosts((list) => addCostLine(list, () => id))
    requestAnimationFrame(() => document.querySelector(`[data-cell="label:m-${id}"]`)?.focus())
  }

  function toggleIofBase(index, checked) {
    const cost = costs[index]
    const byDefault = cost.currency === 'USD'
    setCosts((list) => updateCostLine(list, index, { iofBase: checked === byDefault ? undefined : checked }))
  }

  return (
    <div className="ctl-card ctl-card--flush">
      <h3>
        Custos operacionais{' '}
        <small className="ctl-muted">{`US$ × PTAX+${formatPct(rates.marginPct)}% (${formatNumber(rates.ptaxWithMargin, 4)})`}</small>
      </h3>
      <div className="ctl-tw" style={{ border: 0, borderRadius: 0 }}>
        <table className="ctl-edit-costs">
          <caption className="ctl-vis-hidden">Custos operacionais do agente</caption>
          <thead>
            <tr>
              <th aria-label="Ordem" />
              <th>Linha</th>
              <th>Moeda</th>
              <th>Base</th>
              <th className="r">Valor</th>
              <th title="Entra na base do IOF">IOF</th>
              <th className="r">US$</th>
              <th className="r">R$</th>
              <th aria-label="Remover" />
            </tr>
          </thead>
          <tbody>
            <tr>
              <td />
              <td>Frete marítimo</td>
              <td colSpan={3} className="ctl-muted">
                pelo frete internacional
              </td>
              <td />
              <td className="r ctl-num">{formatNumber(operational.freight.usd)}</td>
              <td className="r ctl-num">{formatNumber(operational.freight.brl)}</td>
              <td />
            </tr>
            {costs.map((cost, index) => {
              if (cost.key === 'iof') return null
              const calc = operational.lines.find((line) => line.key === cost.key)
              const name = labelOf(cost, index)
              const iofChecked = cost.iofBase === true || (cost.iofBase === undefined && cost.currency === 'USD')
              return (
                <tr key={cost.key}>
                  <td className="ctl-edit-order">
                    <button type="button" className="ctl-xbtn" aria-label={`Subir linha ${name}`} disabled={moveCostLine(costs, index, -1) === costs} onClick={() => setCosts((list) => moveCostLine(list, index, -1))}>
                      <Icon name="arrow-up" size={14} />
                    </button>
                    <button type="button" className="ctl-xbtn" aria-label={`Descer linha ${name}`} disabled={moveCostLine(costs, index, 1) === costs} onClick={() => setCosts((list) => moveCostLine(list, index, 1))}>
                      <Icon name="arrow-down" size={14} />
                    </button>
                  </td>
                  <td>
                    <TextCell
                      edit={edit}
                      cellKey={`label:${cost.key}`}
                      column="label"
                      maxLength={80}
                      list="ctl-cost-labels"
                      value={cost.label}
                      label={`Rótulo da linha ${name}`}
                      onChange={(value) => setCosts((list) => updateCostLine(list, index, { label: value }))}
                    />
                  </td>
                  <td>
                    <select className="ctl-edit-select" aria-label={`Moeda da linha ${name}`} value={cost.currency} onChange={(event) => setCosts((list) => updateCostLine(list, index, { currency: event.target.value }))}>
                      {Object.entries(CURRENCY_LABELS).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <select className="ctl-edit-select" aria-label={`Base da linha ${name}`} value={cost.basis ?? 'shipment'} onChange={(event) => setCosts((list) => updateCostLine(list, index, { basis: event.target.value }))}>
                      {Object.entries(BASE_LABELS).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="r">
                    <EditCell edit={edit} cellKey={cellKeys.cost(cost.key)} field="costValue" column="value" value={cost.value} label={`Valor da linha ${name}`} />
                  </td>
                  <td>
                    <input type="checkbox" aria-label={`Entra na base do IOF: ${name}`} checked={iofChecked} onChange={(event) => toggleIofBase(index, event.target.checked)} />
                  </td>
                  <td className="r ctl-num">{calc?.usd == null ? '–' : formatNumber(calc.usd)}</td>
                  <td className="r ctl-num">{formatNumber(calc?.brl ?? 0)}</td>
                  <td>
                    <button type="button" className="ctl-xbtn" aria-label={`Remover linha ${name}`} onClick={() => setCosts((list) => removeCostLine(list, index))}>
                      ×
                    </button>
                  </td>
                </tr>
              )
            })}
            <tr>
              <td />
              <td>
                Seguro internacional
                {insuranceMode === 'manual' ? <span className="ctl-badge ctl-badge--ok" style={{ marginLeft: 8 }}>Negociado</span> : <span className="ctl-badge" style={{ marginLeft: 8 }}>Estimado</span>}
              </td>
              <td colSpan={3}>
                <div className="ctl-edit-segrow">
                  <div className="ctl-edit-seg" role="group" aria-label="Modo do seguro">
                    <button type="button" aria-pressed={insuranceMode === 'auto'} onClick={() => chooseInsurance('auto')}>
                      Estimado
                    </button>
                    <button type="button" aria-pressed={insuranceMode === 'manual'} onClick={() => chooseInsurance('manual')}>
                      Negociado ✎
                    </button>
                  </div>
                  {insuranceMode === 'manual' ? (
                    <EditCell edit={edit} cellKey={cellKeys.insurance} field="insurance" column="insurance" value={control.insurance?.valueUsd} label="Valor do seguro negociado em US$" />
                  ) : (
                    <span className="ctl-muted">{`${formatNumber(insurancePct, 2)}% do valor`}</span>
                  )}
                </div>
              </td>
              <td />
              <td className="r ctl-num">{insuranceMode === 'manual' ? `${formatNumber(operational.insurance.usd)} ✎` : '–'}</td>
              <td className="r ctl-num">{formatNumber(operational.insurance.brl)}</td>
              <td />
            </tr>
            <tr>
              <td />
              <td>
                {iofLine ? operationalLineLabel('iof', iofLine.label ?? 'IOF') : 'IOF'}
                {iofLine ? (
                  <label className="ctl-edit-check" title="O frete entra na base do IOF automático">
                    <input type="checkbox" aria-label="Frete entra na base do IOF" checked={iofLine.iofBase !== false} onChange={(event) => setCosts((list) => setIofFreightInBase(list, event.target.checked))} />
                    frete entra na base
                  </label>
                ) : null}
              </td>
              <td colSpan={3}>
                <div className="ctl-edit-segrow">
                  <div className="ctl-edit-seg" role="group" aria-label="Modo do IOF">
                    <button type="button" aria-pressed={iofMode === 'auto'} onClick={() => chooseIof('auto')}>
                      Auto 3,5%
                    </button>
                    <button type="button" aria-pressed={iofMode === 'manual'} onClick={() => chooseIof('manual')}>
                      Digitado
                    </button>
                    <button type="button" aria-pressed={iofMode === 'none'} onClick={() => chooseIof('none')}>
                      Sem IOF
                    </button>
                  </div>
                  {iofMode === 'manual' ? <EditCell edit={edit} cellKey={cellKeys.iof} field="iof" column="iof" value={iofLine?.value} label="Valor do IOF em US$" /> : null}
                </div>
              </td>
              <td />
              <td className="r ctl-num">{operational.iof?.usd == null ? '–' : formatNumber(operational.iof.usd)}</td>
              <td className="r ctl-num">{operational.iof ? formatNumber(operational.iof.brl) : '–'}</td>
              <td />
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <td />
              <td>Total (Agente)</td>
              <td colSpan={4} />
              <td />
              <td className="r ctl-num">{formatNumber(operational.totalBrl)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      <datalist id="ctl-cost-labels">
        {LABEL_SUGGESTIONS.map((label) => (
          <option key={label} value={label} />
        ))}
      </datalist>
      <div className="ctl-edit-actions">
        <button type="button" className="secondary-button" disabled={!canAddCostLine(costs)} onClick={addLine}>
          <Icon name="plus" size={14} /> Adicionar linha
        </button>
        {missing.length > 0 ? (
          <button type="button" className="secondary-button" disabled={!canAddCostLine(costs)} onClick={() => setCosts((list) => includeTemplateLines(control.kind, list))}>
            {`Incluir linhas do Modelo ${modelName}`}
          </button>
        ) : null}
      </div>
    </div>
  )
}

function FreightCard({ control, result, edit }) {
  const perShipment = control.kind === 'LCL' || control.kind === 'AEREO'
  const freight = control.draft?.oceanFreightPerCntrUsd
  const containers = result.quantities.containers
  return (
    <div className="ctl-card">
      <h3>Frete internacional</h3>
      <label className="ctl-field ctl-edit-freight">
        {perShipment ? 'US$ por embarque' : 'US$ por contêiner'}
        <EditCell edit={edit} cellKey={cellKeys.freight} field="freight" column="freight" value={freight} label={perShipment ? 'Frete US$ por embarque' : 'Frete US$ por contêiner'} />
      </label>
      <p className="ctl-muted" style={{ margin: '8px 0 0', fontSize: 13 }}>
        {`Total ${formatUsd(result.freight.totalUsd)}${typeof freight === 'number' ? ` (${containers} × ${formatNumber(freight)})` : ''}`}
      </p>
      {perShipment ? (
        <p className="ctl-muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>
          O motor multiplica pelos contêineres calculados pelo CBM do packing list (normalmente 1).
        </p>
      ) : null}
      {control.incoterm === 'CFR' ? (
        <p className="ctl-muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>
          No CFR o frete não entra no Agente; entra no CIF e no AFRMM.
        </p>
      ) : null}
    </div>
  )
}

// Aba "Custos operacionais". Leitura = a da C2/C3 (só as linhas com R$ ≠ 0 e o parágrafo "N linhas sem valor").
// Com `edit` aparecem o frete, a tabela com todas as linhas, o seguro, o IOF e as tarifas do controle.
export default function ControlCostsTab({ control, result, edit = null }) {
  const { operational, rates } = result
  const insurancePct = control.tariffs?.tributos?.values?.insurancePct

  if (edit) {
    return (
      <div className="ctl-grid2" style={{ gridTemplateColumns: 'minmax(0, 2.3fr) minmax(0, 1fr)' }}>
        <EditableCostsCard control={control} result={result} edit={edit} />
        <div className="ctl-stack">
          <FreightCard control={control} result={result} edit={edit} />
          <StorageCard control={control} result={result} />
          <AfrmmCard control={control} result={result} />
          <ControlTariffsCard control={control} edit={edit} />
        </div>
      </div>
    )
  }

  const rows = []
  if (operational.freight.brl !== 0) {
    rows.push({ key: 'freight', label: operationalLineLabel('freight', 'Frete marítimo'), usd: formatNumber(operational.freight.usd), brl: operational.freight.brl })
  }
  for (const line of operational.lines) {
    if (line.brl !== 0) {
      rows.push({ key: line.key, label: operationalLineLabel(line.key, line.label), usd: line.usd === null ? '–' : formatNumber(line.usd), brl: line.brl })
    }
  }
  if (operational.insurance.brl !== 0) {
    const manual = operational.insurance.mode === 'manual'
    rows.push({
      key: 'insurance',
      label: operationalLineLabel('seguro', 'Seguro internacional'),
      usd: manual ? `${formatNumber(operational.insurance.usd)} ✎` : `${formatNumber(insurancePct, 2)}%`,
      badge: manual ? 'Negociado' : 'Estimado',
      brl: operational.insurance.brl,
    })
  }
  const iofLabel = operational.iof ? operationalLineLabel('iof', control.operationalCosts.find((cost) => cost.key === 'iof')?.label ?? 'IOF') : ''
  if (operational.iof && operational.iof.brl !== 0) {
    rows.push({ key: 'iof', label: iofLabel, usd: formatNumber(operational.iof.usd), brl: operational.iof.brl })
  }
  const zeroLabels = operational.lines.filter((line) => line.brl === 0).map((line) => operationalLineLabel(line.key, line.label))
  if (operational.iof && operational.iof.brl === 0) zeroLabels.push(iofLabel)

  return (
    <div className="ctl-grid2">
      <div className="ctl-card ctl-card--flush">
        <h3>
          Custos operacionais{' '}
          <small className="ctl-muted">{`US$ × PTAX+${formatPct(rates.marginPct)}% (${formatNumber(rates.ptaxWithMargin, 4)})`}</small>
        </h3>
        <div className="ctl-tw" style={{ border: 0, borderRadius: 0 }}>
          <table>
            <thead>
              <tr>
                <th>Linha</th>
                <th className="r">US$</th>
                <th className="r">R$</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  <td>
                    {row.label}
                    {row.badge ? <span className={`ctl-badge${row.badge === 'Estimado' ? '' : ' ctl-badge--ok'}`} style={{ marginLeft: 8 }}>{row.badge}</span> : null}
                  </td>
                  <td className="r ctl-num">{row.usd}</td>
                  <td className="r ctl-num">{formatNumber(row.brl)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td>
                <td />
                <td className="r ctl-num">{formatNumber(operational.totalBrl)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="ctl-muted" style={{ margin: 0, padding: '12px 20px 16px', fontSize: 13 }}>
          {zeroLabels.length === 0
            ? 'Nenhuma linha sem valor neste processo.'
            : `${zeroLabels.length} ${zeroLabels.length === 1 ? 'linha sem valor' : 'linhas sem valor'} neste processo: ${zeroLabels.join(', ')}.`}
        </p>
      </div>
      <div className="ctl-stack">
        <StorageCard control={control} result={result} />
        <AfrmmCard control={control} result={result} />
      </div>
    </div>
  )
}
