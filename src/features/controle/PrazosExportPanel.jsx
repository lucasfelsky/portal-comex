import { useMemo, useState } from 'react'
import Icon from '../../components/Icon'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { formatDate } from './controlView'
import { plural } from './plural'
import { PRAZOS_SHEET_HEADERS, buildPrazosSheetRows, countConfirmedDates, prazosFileName } from './prazosSheet'
import './controle.css'
import './controle-prazos.css'

const PREVIEW_ROWS = 6

// Painel "Exportar planilha de prazos" (mock-up v9: pzExportPanel): gera um arquivo igual à aba PRAZOS da planilha CONTROLE, com prévia
// das 6 primeiras linhas. Só entram datas confirmadas: pendente e "sem registro" saem em branco, "não se aplica" sai como "-".
export default function PrazosExportPanel({ controls, processesById, todayKey, onClose }) {
  const [scope, setScope] = useState('andamento')
  const [note, setNote] = useState({ tone: '', text: '' })
  const [busy, setBusy] = useState(false)
  const year = String(todayKey).slice(0, 4)

  const sheets = useMemo(
    () => ({
      andamento: buildPrazosSheetRows(controls, { processesById, todayKey, scope: 'andamento' }),
      todos: buildPrazosSheetRows(controls, { processesById, todayKey, scope: 'todos' }),
    }),
    [controls, processesById, todayKey]
  )
  const rows = sheets[scope]
  const preview = rows.slice(0, PREVIEW_ROWS)
  const fileName = prazosFileName(todayKey)

  async function download() {
    if (busy) return
    setBusy(true)
    setNote({ tone: '', text: '' })
    try {
      const { downloadPrazosWorkbook } = await import('./prazosExcel')
      await downloadPrazosWorkbook(rows, todayKey)
      setNote({ tone: 'ok', text: `${fileName} baixado.` })
    } catch (error) {
      setNote({ tone: 'error', text: buildActionErrorMessage('Não foi possível gerar a planilha', error) })
    } finally {
      setBusy(false)
    }
  }

  const cell = (value) => (value === '-' ? '-' : value ? formatDate(value) : <span className="ctl-muted">em branco</span>)

  return (
    <div className="ctl-card ctl-pz-export" id="pz-export">
      <h3>
        Exportar planilha de prazos
        <button type="button" className="secondary-button ctl-pz-sm" onClick={onClose}>
          Fechar
        </button>
      </h3>
      <p className="ctl-pz-export-p">
        Gera um arquivo igual à aba PRAZOS da planilha CONTROLE: um processo por linha, na ordem do ETD, com a data em que cada documento foi confirmado.
      </p>
      <div className="ctl-pz-export-opt">
        <label htmlFor="pz-scope">
          <b>Processos</b>
        </label>
        <select id="pz-scope" className="ctl-sel" value={scope} onChange={(event) => setScope(event.target.value)}>
          <option value="andamento">{`Em andamento (${sheets.andamento.length})`}</option>
          <option value="todos">{`Todos os controles de ${year} (${sheets.todos.length})`}</option>
        </select>
        <span className="ctl-pz-export-s">{`${plural(countConfirmedDates(rows), 'data confirmada', 'datas confirmadas')} em ${plural(rows.length, 'processo', 'processos')}`}</span>
      </div>
      <div className="ctl-tw">
        <table className="ctl-pz-export-t">
          <thead>
            <tr>
              {PRAZOS_SHEET_HEADERS.map((header) => {
                const [title, detail] = header.split('\n')
                return (
                  <th key={header}>
                    {title}
                    {detail ? <small>{detail}</small> : null}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {preview.map((row) => (
              <tr key={row.controlId}>
                <td>
                  <b className="ctl-mono">{row.processRef}</b>
                </td>
                <td className="ctl-num">{row.etd ? formatDate(row.etd) : ''}</td>
                <td className="ctl-num">{row.eta ? formatDate(row.eta) : ''}</td>
                {row.cells.map((value, index) => (
                  <td key={index} className="ctl-num">
                    {cell(value)}
                  </td>
                ))}
                <td className="ctl-pz-wrap">{row.notes}</td>
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr>
                <td colSpan={8} className="ctl-muted" style={{ textAlign: 'center' }}>
                  Nenhum processo neste escopo.
                </td>
              </tr>
            ) : null}
            {rows.length > preview.length ? (
              <tr>
                <td colSpan={8} className="ctl-muted" style={{ textAlign: 'center' }}>
                  {`e mais ${plural(rows.length - preview.length, 'processo', 'processos')} no arquivo`}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <p className="ctl-pz-export-p" style={{ marginTop: 10 }}>
        Só entram datas confirmadas. O que ainda está pendente sai em branco e o que não se aplica sai como &quot;-&quot;, como na planilha de hoje. As observações digitadas nos cartões vão na última coluna.
      </p>
      <div className="ctl-pz-export-act">
        <button type="button" className="primary-button" onClick={download} disabled={busy || rows.length === 0}>
          <Icon name="download" size={16} /> {busy ? 'Gerando…' : `Baixar ${fileName}`}
        </button>
        {note.text ? (
          <span className="ctl-pz-export-s" role={note.tone === 'error' ? 'alert' : 'status'}>
            {note.text}
          </span>
        ) : null}
      </div>
    </div>
  )
}
