import { useMemo, useState } from 'react'
import Modal from '../../components/Modal'
import Spinner from '../../components/Spinner'
import { updateControlDeadlines } from '../../services/controlsRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { toDateKey } from './controlTariffs'
import { matchPrazosToControls, mergeImportedDeadlines, parsePrazosSheet, resolveDeadlineBase } from './controlDeadlines'
import { readControlWorkbook } from './controlWorkbook'
import { plural } from './plural'
import './controle.css'
import './controle-import.css'
import './controle-washes.css'


// Modal "Importar prazos da planilha" (C5.4/C5.4b, lista /controle): lê a aba PRAZOS e só mexe em controle VINCULADO a um processo.
// As 4 colunas são as DATAS DE CONFIRMAÇÃO de cada documento (P-C5-13): entram como doneAt; "-" vira "Não se aplica"; data futura
// fica de fora (aviso); OBSERVAÇÕES vai para deadlines.notes. ETD e ETA da planilha NÃO são gravados: quando diferem do processo
// a prévia só conta ("vale Chegadas", P-C5-15). Só preenche o que está vazio (nunca troca confirmação já registrada, "não se
// aplica" ou observação) e é idempotente: reimportar altera 0. processes = lista de Chegadas (null = a leitura falhou: sem ela
// não dá para contar as diferenças e a importação fica bloqueada).
export default function PrazosImportModal({ controls, processes, profile, onClose, onDone }) {
  const [phase, setPhase] = useState('arquivo') // arquivo | lendo | previa | gravando | concluido
  const [parsed, setParsed] = useState(null)
  const [fileError, setFileError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [progress, setProgress] = useState(null)
  const [result, setResult] = useState(null)

  async function handleFile(file) {
    setPhase('lendo')
    setFileError('')
    setSaveError('')
    try {
      const workbook = await readControlWorkbook(file, { matrices: true })
      const matrix = workbook.matrices.prazos
      if (!matrix) throw new Error('A planilha não tem a aba PRAZOS.')
      const { rows, warnings, stats } = parsePrazosSheet(matrix, { dateFromSerial: workbook.matrices.dateFromSerial })
      setParsed({ fileName: workbook.meta.fileName, rows, warnings, stats })
      setPhase('previa')
    } catch (error) {
      setParsed(null)
      setFileError(error?.message || 'Não foi possível ler a planilha.')
      setPhase('arquivo')
    }
  }

  const todayKey = useMemo(() => toDateKey(new Date()), [])
  const plan = useMemo(() => {
    if (!parsed || !Array.isArray(processes)) return null
    const processById = new Map(processes.map((process) => [process.id, process]))
    const match = matchPrazosToControls(parsed.rows, controls)
    const items = match.matched.map(({ row, control }) => {
      const base = resolveDeadlineBase(control, { process: processById.get(control.processId) ?? null })
      return { control, merged: mergeImportedDeadlines(control.deadlines, row, base, { todayKey }) }
    })
    const differs = items.filter((item) => item.merged.datesDiffer).length
    const sum = (field) => items.reduce((total, item) => total + item.merged[field], 0)
    const changing = items.filter((item) => item.merged.changed)
    return {
      match,
      differs,
      changing,
      unchanged: items.length - changing.length,
      doneWrites: sum('doneChanged'),
      naWrites: sum('naChanged'),
      notesWrites: sum('notesChanged'),
      future: items.reduce((total, item) => total + item.merged.warnings.length, 0),
    }
  }, [parsed, processes, controls, todayKey])

  async function confirm() {
    if (!plan || plan.changing.length === 0 || phase === 'gravando') return
    setPhase('gravando')
    setSaveError('')
    let changed = 0
    let failed = 0
    let firstError = null
    for (const [index, item] of plan.changing.entries()) {
      try {
        await updateControlDeadlines(item.control.id, item.merged.deadlines, { expectedRevision: item.control.revision, history: { auto: true, event: 'prazosImport' } }, profile)
        changed += 1
      } catch (error) {
        failed += 1
        firstError = firstError ?? error
      }
      setProgress({ done: index + 1, total: plan.changing.length })
    }
    const summary = { changed, failed, unchanged: plan.unchanged }
    setResult(summary)
    if (failed > 0) setSaveError(buildActionErrorMessage(`${plural(failed, 'controle não foi gravado', 'controles não foram gravados')}`, firstError))
    setPhase('concluido')
    onDone(summary)
  }

  const reading = phase === 'lendo'
  const writing = phase === 'gravando'
  const blockedByProcesses = !Array.isArray(processes)

  return (
    <Modal open onClose={writing ? () => {} : onClose} title="Importar prazos da planilha" wide>
      <div className="ctl-tab-grid">
        <p className="ctl-muted" style={{ margin: 0 }}>
          Escolha a planilha de controles (.xlsx). Só a aba PRAZOS é lida: as colunas dos 4 documentos são tratadas como datas de confirmação, e só entram controles ligados a um processo de Chegadas. Nada é gravado antes de &quot;Importar&quot;.
        </p>
        {blockedByProcesses ? (
          <div className="error-banner" role="alert">
            Não foi possível ler os processos agora: sem eles não dá para comparar as datas. Feche e tente de novo.
          </div>
        ) : null}

        <div>
          <label className="secondary-button ctl-file-btn" htmlFor="ctl-prazos-import-file">
            <input
              id="ctl-prazos-import-file"
              type="file"
              accept=".xlsx"
              disabled={reading || writing || blockedByProcesses}
              aria-label="Planilha de controles (.xlsx)"
              onChange={(event) => {
                const [file] = event.target.files ?? []
                event.target.value = ''
                if (file) handleFile(file)
              }}
            />
            {parsed ? 'Trocar arquivo' : 'Escolher arquivo'}
          </label>
          {parsed?.fileName ? <b className="ctl-mono" style={{ marginLeft: 10 }}>{parsed.fileName}</b> : null}
        </div>

        {reading ? (
          <div role="status" aria-label="Lendo" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Spinner />
            <span>Lendo a planilha…</span>
          </div>
        ) : null}
        {fileError ? (
          <div className="error-banner" role="alert">
            {fileError}
          </div>
        ) : null}

        {plan && phase !== 'arquivo' ? (
          <>
            <div className="ctl-wash-sum" aria-label="Resumo da leitura">
              <div>
                <b>{parsed.stats.rows}</b>
                <span>linhas lidas</span>
              </div>
              <div>
                <b>{plan.match.matched.length}</b>
                <span>controles vinculados</span>
              </div>
              <div>
                <b>{plan.match.historic}</b>
                <span>históricos (ignorados)</span>
              </div>
              <div>
                <b>{plan.match.noControl + plan.match.ambiguous}</b>
                <span>sem controle (ou ambíguos)</span>
              </div>
              <div>
                <b>{plan.differs}</b>
                <span>com ETD/ETA diferente do processo</span>
              </div>
              <div>
                <b>{plan.changing.length}</b>
                <span>controles a alterar</span>
              </div>
            </div>
            <p style={{ margin: 0 }} role="status">
              {`${plural(plan.doneWrites, 'documento confirmado', 'documentos confirmados')}, ${plan.naWrites} não se aplica e ${plural(plan.notesWrites, 'observação', 'observações')} a gravar em ${plural(plan.changing.length, 'controle', 'controles')}; ${plural(plan.unchanged, 'controle já está', 'controles já estão')} em dia.`}
            </p>
            {plan.differs > 0 ? (
              <p className="ctl-muted" style={{ margin: 0 }}>
                {`${plural(plan.differs, 'processo com ETD/ETA diferente', 'processos com ETD/ETA diferente')} de Chegadas: vale Chegadas (a planilha não muda as datas).`}
              </p>
            ) : null}
            {parsed.warnings.length > 0 || parsed.stats.withoutProcess > 0 || plan.future > 0 ? (
              <ul className="ctl-wash-list" aria-label="Avisos da leitura">
                {parsed.stats.withoutProcess > 0 ? <li>{`${plural(parsed.stats.withoutProcess, 'linha sem processo foi descartada', 'linhas sem processo foram descartadas')}.`}</li> : null}
                {plan.future > 0 ? <li>{`${plural(plan.future, 'data futura ficou', 'datas futuras ficaram')} de fora.`}</li> : null}
                {parsed.warnings.length > 0 ? <li>{`${plural(parsed.warnings.length, 'data ilegível ficou', 'datas ilegíveis ficaram')} vazia${parsed.warnings.length === 1 ? '' : 's'}.`}</li> : null}
              </ul>
            ) : null}
          </>
        ) : null}

        {writing ? (
          <p className="ctl-import-progress" role="status" style={{ margin: 0 }}>
            {progress ? `Gravando: ${progress.done} de ${progress.total}…` : 'Gravando…'}
          </p>
        ) : null}
        {saveError ? (
          <div className="error-banner" role="alert">
            {saveError}
          </div>
        ) : null}
        {phase === 'concluido' && result ? (
          <div className="success-banner" role="status">
            {`${plural(result.changed, 'controle alterado', 'controles alterados')}; ${plural(result.unchanged, 'já estava em dia', 'já estavam em dia')}.`}
          </div>
        ) : null}
      </div>

      <div className="ctl-wash-actions">
        <button type="button" className="secondary-button" onClick={onClose} disabled={writing}>
          {phase === 'concluido' ? 'Fechar' : 'Cancelar'}
        </button>
        {(phase === 'previa' || writing) && plan ? (
          <button type="button" className="primary-button" onClick={confirm} disabled={plan.changing.length === 0 || writing}>
            {plan.changing.length === 0 ? 'Nada a alterar' : `Importar ${plural(plan.changing.length, 'controle', 'controles')}`}
          </button>
        ) : null}
      </div>
    </Modal>
  )
}
