import { useState } from 'react'
import { IMPORT_FIELD_LABELS, IMPORT_REF_LABELS } from './controlImport'
import { formatPtBr } from './controlTariffs'
import { plural } from './plural'
import './controle.css'
import './controle-draft.css'
import './controle-import.css'

const PAGE = 10
const REF_PAGE = 20


function Kpi({ label, value, sub }) {
  return (
    <div className="ctl-kpi">
      <div className="ctl-kpi__l">{label}</div>
      <div className="ctl-kpi__v">{value}</div>
      <div className="ctl-kpi__s">{sub}</div>
    </div>
  )
}

function showValue(field, value) {
  if (value === null || value === undefined || value === '') return '–'
  if (field === 'ncm') return String(value)
  if (field === 'iiPct' || field === 'ipiPct') return `${formatPtBr(value)}%`
  return formatPtBr(value)
}

// Prévia da importação (passo 2): KPIs e cards de decisão. Controlado pela página: recebe a prévia, o resultado das
// decisões (`applied`) e os callbacks que gravam as decisões. Nada aqui grava no Firestore.
export default function ControlImportPreview({ preview, applied, decisions, fupInfo, onSheetDecision, onValue, onValues }) {
  const [refShown, setRefShown] = useState(REF_PAGE)
  const [priceShown, setPriceShown] = useState(PAGE)
  const [otherShown, setOtherShown] = useState(PAGE)
  const { kpis } = preview

  const resolvedBySheet = new Map(applied.rows.map((row) => [row.sheetName, row]))
  const creating = (sheetName) => ['vincular', 'historico'].includes(resolvedBySheet.get(sheetName)?.mode)
  // Aba já importada não pede decisão (nem de referência nem de tipo): o select não teria efeito.
  const pendingDecision = (sheetName) => resolvedBySheet.get(sheetName)?.mode !== 'ja-importado'
  const refRows = preview.rows.filter((row) => row.ref.status === 'ajuste' && pendingDecision(row.sheetName))
  const divergences = preview.rows.filter((row) => creating(row.sheetName)).flatMap((row) => row.divergences)
  const priceRows = divergences.filter((item) => item.field === 'priceUsd' || item.field === 'ambiguo')
  const otherRows = divergences.filter((item) => item.field !== 'priceUsd' && item.field !== 'ambiguo')
  const conflicts = preview.rows.filter((row) => row.process && row.kindConflict && pendingDecision(row.sheetName))
  const duplicated = applied.rows.filter((row) => row.mode === 'duplicada')
  const errorRows = [
    ...applied.rows.filter((row) => row.errors.length > 0).map((row) => ({ sheetName: row.sheetName, message: row.errors[0] })),
    ...preview.failures.map((failure) => ({ sheetName: failure.sheetName, message: failure.message })),
  ]
  const withoutPair = kpis.items - kpis.matchedFup
  const valueOf = (key) => decisions.values[key] ?? 'planilha'

  const setAllPrices = (value) => {
    const next = {}
    for (const item of priceRows) if (item.field === 'priceUsd') next[item.key] = value
    onValues(next)
  }

  return (
    <div>
      <div className="ctl-kpis" style={{ marginTop: 14 }}>
        <Kpi
          label="Controles"
          value={kpis.controls}
          sub={`${kpis.byKind.FCL} FCL · ${kpis.byKind.CONSOLIDADO} Consolidado · ${kpis.byKind.LCL} LCL · ${kpis.byKind.AEREO} Aéreo. Modelos FCL e LCL ignorados`}
        />
        <Kpi
          label="Itens"
          value={kpis.items}
          sub={preview.hasFup ? `${kpis.matchedFup} casam com o FUP do DBCorp` : 'Sem FUP: escolha o arquivo do DBCorp para comparar preços.'}
        />
        <Kpi
          label="Prazos"
          value={kpis.prazos}
          sub={`da aba PRAZOS${kpis.prazosSinceYear ? `, desde ${kpis.prazosSinceYear}` : ''} · entram com a tela de Prazos`}
        />
        <Kpi label="Lavagens" value={kpis.lavagens} sub="da aba LAVAÇÃO · entram com a tela de Lavações" />
      </div>

      <div className="ctl-import-stack">
        <div className="ctl-card ctl-card--flush">
          <h3 style={{ padding: '16px 20px 0' }}>
            Referência completa do processo <small className="ctl-muted">{refRows.length === 1 ? '1 aba precisa de ajuste' : `${refRows.length} abas precisam de ajuste`}</small>
          </h3>
          <p className="ctl-import-note">
            As abas são abreviadas para caber no Excel (ex.: TS001-26). No Portal a referência é sempre a completa, a mesma de Chegadas.
          </p>
          {refRows.length === 0 ? (
            <p className="ctl-import-note">Todas as abas têm a referência completa.</p>
          ) : (
            <div className="ctl-tw" style={{ border: 0, borderRadius: 0 }}>
              <table>
                <caption className="ctl-vis-hidden">Abas que pedem decisão sobre a referência</caption>
                <thead>
                  <tr>
                    <th>Aba (abreviada)</th>
                    <th>Nome na célula</th>
                    <th>Sugestão</th>
                    <th>Ação</th>
                  </tr>
                </thead>
                <tbody>
                  {refRows.slice(0, refShown).map((row) => {
                    const decision = decisions.sheets[row.sheetName] ?? {}
                    const action = decision.ref ?? row.ref.suggested
                    return (
                      <tr key={row.sheetName}>
                        <td className="ctl-mono">{row.sheetName}</td>
                        <td className="ctl-mono">{row.q17 || '(vazio)'}</td>
                        <td className="ctl-import-wrap">{row.ref.message}</td>
                        <td>
                          <select
                            className="ctl-import-select"
                            aria-label={`Ação ${row.sheetName}`}
                            value={action}
                            onChange={(event) => onSheetDecision(row.sheetName, { ref: event.target.value })}
                          >
                            {row.ref.options.map((option) => (
                              <option key={option} value={option}>
                                {IMPORT_REF_LABELS[option]}
                              </option>
                            ))}
                          </select>
                          {action === 'digitar' ? (
                            <input
                              className="ctl-import-typed"
                              aria-label={`Referência digitada ${row.sheetName}`}
                              maxLength={120}
                              value={decision.typed ?? ''}
                              placeholder="Referência completa"
                              onChange={(event) => onSheetDecision(row.sheetName, { typed: event.target.value })}
                            />
                          ) : null}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          {refRows.length > refShown ? (
            <div className="ctl-import-actions">
              <button type="button" className="secondary-button" onClick={() => setRefShown((count) => count + REF_PAGE)}>
                Mostrar mais
              </button>
            </div>
          ) : null}
        </div>

        <div className="ctl-card">
          <h3>Itens sem par no DBCorp</h3>
          <p className="ctl-import-note" style={{ padding: 0, marginBottom: 10 }}>
            {preview.hasFup
              ? `${withoutPair} ${withoutPair === 1 ? 'item não aparece' : 'itens não aparecem'} no FUP${fupInfo.dateKey ? ` de ${fupInfo.label}` : ' atual'}. Entram com os preços da planilha, marcados como Planilha, e viram histórico se não houver processo no Portal.`
              : 'Sem FUP: escolha o arquivo do DBCorp para comparar preços. Os itens entram com os preços da planilha, marcados como Planilha.'}
          </p>
          <div className="ctl-kv">
            <div>
              <span>Casados com processo no Portal</span>
              <b>{applied.counts.linked}</b>
            </div>
            <div>
              <span>Sem processo no Portal (histórico)</span>
              <b>{applied.counts.historic}</b>
            </div>
          </div>
        </div>

        <div className="ctl-card ctl-card--flush">
          <h3 style={{ padding: '16px 20px 0' }}>
            Preço diferente do DBCorp <small className="ctl-muted">{plural(priceRows.length, 'item', 'itens')}</small>
          </h3>
          {priceRows.length === 0 ? (
            <p className="ctl-import-note">Nenhum preço da planilha difere do FUP.</p>
          ) : (
            <>
              <div className="ctl-import-actions">
                <button type="button" className="secondary-button" onClick={() => setAllPrices('fup')}>
                  Usar o DBCorp em todos
                </button>
                <button type="button" className="secondary-button" onClick={() => setAllPrices('planilha')}>
                  Manter a planilha em todos
                </button>
              </div>
              <div className="ctl-tw" style={{ border: 0, borderRadius: 0 }}>
                <table>
                  <caption className="ctl-vis-hidden">Preços da planilha diferentes do FUP do DBCorp</caption>
                  <thead>
                    <tr>
                      <th>Aba</th>
                      <th>Item · PO</th>
                      <th className="r">DBCorp US$</th>
                      <th className="r">Planilha US$</th>
                      <th>Manter</th>
                    </tr>
                  </thead>
                  <tbody>
                    {priceRows.slice(0, priceShown).map((item) => (
                      <tr key={item.key}>
                        <td className="ctl-mono">{item.sheetName}</td>
                        <td>{item.label}</td>
                        {item.field === 'ambiguo' ? (
                          <td colSpan={3} className="ctl-muted">
                            mais de um preço no DBCorp
                          </td>
                        ) : (
                          <>
                            <td className="r ctl-num">{showValue('priceUsd', item.fup)}</td>
                            <td className="r ctl-num">{showValue('priceUsd', item.sheet)}</td>
                            <td>
                              <select
                                className="ctl-import-select"
                                aria-label={`Preço ${item.sheetName} ${item.label}`}
                                value={valueOf(item.key)}
                                onChange={(event) => onValue(item.key, event.target.value)}
                              >
                                <option value="planilha">Valor da planilha</option>
                                <option value="fup">Valor do DBCorp</option>
                              </select>
                            </td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {priceRows.length > priceShown ? (
                <div className="ctl-import-actions">
                  <button type="button" className="secondary-button" onClick={() => setPriceShown((count) => count + PAGE)}>
                    Mostrar mais
                  </button>
                </div>
              ) : null}
            </>
          )}
        </div>

        {otherRows.length > 0 ? (
          <div className="ctl-card ctl-card--flush">
            <h3 style={{ padding: '16px 20px 0' }}>
              NCM, II ou IPI diferente do DBCorp <small className="ctl-muted">{plural(otherRows.length, 'campo', 'campos')}</small>
            </h3>
            <div className="ctl-tw" style={{ border: 0, borderRadius: 0 }}>
              <table>
                <caption className="ctl-vis-hidden">NCM, II e IPI da planilha diferentes do FUP do DBCorp</caption>
                <thead>
                  <tr>
                    <th>Aba</th>
                    <th>Item · PO</th>
                    <th>Campo</th>
                    <th className="r">DBCorp</th>
                    <th className="r">Planilha</th>
                    <th>Manter</th>
                  </tr>
                </thead>
                <tbody>
                  {otherRows.slice(0, otherShown).map((item) => (
                    <tr key={item.key}>
                      <td className="ctl-mono">{item.sheetName}</td>
                      <td>{item.label}</td>
                      <td>{IMPORT_FIELD_LABELS[item.field]}</td>
                      <td className="r ctl-num">{showValue(item.field, item.fup)}</td>
                      <td className="r ctl-num">{showValue(item.field, item.sheet)}</td>
                      <td>
                        <select
                          className="ctl-import-select"
                          aria-label={`${IMPORT_FIELD_LABELS[item.field]} ${item.sheetName} ${item.label}`}
                          value={valueOf(item.key)}
                          onChange={(event) => onValue(item.key, event.target.value)}
                        >
                          <option value="planilha">Valor da planilha</option>
                          <option value="fup">Valor do DBCorp</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {otherRows.length > otherShown ? (
              <div className="ctl-import-actions">
                <button type="button" className="secondary-button" onClick={() => setOtherShown((count) => count + PAGE)}>
                  Mostrar mais
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {conflicts.length > 0 || duplicated.length > 0 || applied.counts.alreadyImported > 0 ? (
          <div className="ctl-card ctl-card--flush">
            <h3 style={{ padding: '16px 20px 0' }}>Vínculo com Chegadas</h3>
            {conflicts.length > 0 ? (
              <div className="ctl-tw" style={{ border: 0, borderRadius: 0 }}>
                <table>
                  <caption className="ctl-vis-hidden">Abas com tipo diferente do processo em Chegadas</caption>
                  <thead>
                    <tr>
                      <th>Aba</th>
                      <th>Processo em Chegadas</th>
                      <th>Ação</th>
                    </tr>
                  </thead>
                  <tbody>
                    {conflicts.map((row) => (
                      <tr key={row.sheetName}>
                        <td className="ctl-mono">{row.sheetName}</td>
                        <td className="ctl-import-wrap">{`${row.process.name}: o layout da aba é ${row.layout}, e o processo é ${row.process.category === 'AEREO' ? 'Aéreo' : row.process.category}.`}</td>
                        <td>
                          <select
                            className="ctl-import-select"
                            aria-label={`Conflito de tipo ${row.sheetName}`}
                            value={decisions.sheets[row.sheetName]?.conflict ?? ''}
                            onChange={(event) => onSheetDecision(row.sheetName, { conflict: event.target.value || undefined })}
                          >
                            <option value="">Escolha…</option>
                            <option value="historico">Importar como histórico</option>
                            <option value="ignorar">Ignorar a aba</option>
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            {duplicated.length > 0 ? (
              <p className="ctl-import-note" style={{ paddingTop: 10 }}>
                {`Mesmo controle em mais de uma aba: ${duplicated.map((row) => row.sheetName).join(', ')} (ficam de fora; vale a primeira).`}
              </p>
            ) : null}
            {applied.counts.alreadyImported > 0 ? (
              <p className="ctl-import-note" style={{ paddingTop: 10 }}>{`Já importado: ${applied.counts.alreadyImported}`}</p>
            ) : null}
          </div>
        ) : null}

        {errorRows.length > 0 ? (
          <div className="ctl-card ctl-card--flush">
            <h3 style={{ padding: '16px 20px 0' }}>
              Abas com erro <small className="ctl-muted">{plural(errorRows.length, 'aba', 'abas')}</small>
            </h3>
            <div className="ctl-tw" style={{ border: 0, borderRadius: 0 }}>
              <table>
                <caption className="ctl-vis-hidden">Abas que não podem ser importadas</caption>
                <thead>
                  <tr>
                    <th>Aba</th>
                    <th>Erro</th>
                    <th>Ação</th>
                  </tr>
                </thead>
                <tbody>
                  {errorRows.map((row) => (
                    <tr key={row.sheetName}>
                      <td className="ctl-mono">{row.sheetName}</td>
                      <td className="ctl-import-wrap">{row.message}</td>
                      <td>
                        <select
                          className="ctl-import-select"
                          aria-label={`Erro ${row.sheetName}`}
                          value={decisions.sheets[row.sheetName]?.ref ?? ''}
                          onChange={(event) => onSheetDecision(row.sheetName, { ref: event.target.value || undefined })}
                        >
                          <option value="">Escolha…</option>
                          <option value="ignorar">Ignorar a aba</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
