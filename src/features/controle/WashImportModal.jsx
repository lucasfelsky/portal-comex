import { useEffect, useMemo, useState } from 'react'
import Modal from '../../components/Modal'
import Spinner from '../../components/Spinner'
import { createControlWashes } from '../../services/controlWashesRepository'
import { listProcesses } from '../../services/processesRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { CONTROL_WASH_STATUSES, matchWashProcess, parseWashSheet } from './controlWashes'
import { readControlWorkbook } from './controlWorkbook'
import { plural } from './plural'
import './controle.css'
import './controle-import.css'
import './controle-washes.css'

const WARNING_LABELS = {
  valor_em_texto: 'valor escrito como texto (ficou vazio)',
  valor_fora_do_limite: 'valor negativo ou acima de R$ 1.000.000 (ficou vazio)',
  data_devolucao_invalida: 'data de devolução inválida (ficou vazia)',
  data_pagamento_invalida: 'data de pagamento inválida (ficou vazia)',
  status_desconhecido: 'status desconhecido (entrou como "Termo e comprovante enviados")',
}


// Modal "Importar aba LAVAÇÃO" (C5.2): escolhe a planilha de controles, lê só a aba LAVAÇÃO, mostra a prévia (linhas,
// já importadas, status, avisos) e só cria em "Importar". Idempotente: o id da linha (`hist-<unidade>-<data>`) é
// determinístico e `createControlWashes` pula o que existe. Linha com processo que casa com UM processo de Chegadas
// ganha `processId` (referência informativa). `existingIds`: ids das lavações já gravadas.
export default function WashImportModal({ existingIds, profile, onClose, onDone }) {
  const [processes, setProcesses] = useState({ status: 'loading', list: [] })
  const [phase, setPhase] = useState('arquivo') // arquivo | lendo | previa | gravando | concluido
  const [parsed, setParsed] = useState(null) // { fileName, washes, warnings, stats }
  const [fileError, setFileError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [progress, setProgress] = useState(null)
  const [result, setResult] = useState(null)

  useEffect(() => {
    let isMounted = true

    async function load() {
      try {
        const list = await listProcesses()
        if (isMounted) setProcesses({ status: 'ready', list })
      } catch {
        // Sem a lista de processos as lavações entram sem vínculo (aviso na prévia).
        if (isMounted) setProcesses({ status: 'error', list: [] })
      }
    }

    load()
    return () => {
      isMounted = false
    }
  }, [])

  async function handleFile(file) {
    setPhase('lendo')
    setFileError('')
    setSaveError('')
    try {
      const workbook = await readControlWorkbook(file, { matrices: true })
      const matrix = workbook.matrices.lavacao
      if (!matrix) throw new Error('A planilha não tem a aba LAVAÇÃO.')
      const { washes, warnings, stats } = parseWashSheet(matrix, { dateFromSerial: workbook.matrices.dateFromSerial })
      setParsed({ fileName: workbook.meta.fileName, washes, warnings, stats })
      setPhase('previa')
    } catch (error) {
      setParsed(null)
      setFileError(error?.message || 'Não foi possível ler a planilha.')
      setPhase('arquivo')
    }
  }

  // Vincula ao processo de Chegadas (único) pelo nome; recalcula quando a lista de processos chega.
  const entries = useMemo(
    () =>
      parsed
        ? parsed.washes.map((wash) => {
            const process = processes.status === 'ready' ? matchWashProcess(wash.processRef, processes.list) : null
            return process ? { ...wash, processId: process.id } : wash
          })
        : [],
    [parsed, processes]
  )
  const fresh = entries.filter((entry) => !existingIds.has(entry.id))
  const already = entries.length - fresh.length
  const linked = fresh.filter((entry) => entry.processId).length
  const warningCounts = useMemo(() => {
    const counts = {}
    for (const warning of parsed?.warnings ?? []) counts[warning.code] = (counts[warning.code] ?? 0) + 1
    return counts
  }, [parsed])

  // Enquanto a lista de processos carrega, "Importar" fica bloqueado (senão as lavações entrariam sem `processId`).
  const loadingProcesses = processes.status === 'loading'

  async function confirm() {
    if (fresh.length === 0 || phase === 'gravando' || loadingProcesses) return
    setPhase('gravando')
    setSaveError('')
    setProgress(null)
    try {
      const outcome = await createControlWashes(fresh, profile, { onProgress: setProgress })
      if (outcome.failedAt !== null) throw outcome.error
      const summary = { created: outcome.created, existing: already + outcome.skipped }
      setResult(summary)
      setPhase('concluido')
      onDone(summary)
    } catch (error) {
      setSaveError(buildActionErrorMessage('Não foi possível gravar a importação', error))
      setPhase('previa')
    }
  }

  const reading = phase === 'lendo'
  const writing = phase === 'gravando'

  return (
    <Modal open onClose={writing ? () => {} : onClose} title="Importar aba LAVAÇÃO" wide>
      <div className="ctl-tab-grid">
        <p className="ctl-muted" style={{ margin: 0 }}>
          Escolha a planilha de controles (.xlsx). Só a aba LAVAÇÃO é lida; nada é gravado antes de &quot;Importar&quot;.
        </p>

        <div>
          <label className="secondary-button ctl-file-btn" htmlFor="ctl-wash-import-file">
            <input
              id="ctl-wash-import-file"
              type="file"
              accept=".xlsx"
              disabled={reading || writing}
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

        {parsed && phase !== 'arquivo' ? (
          <>
            <div className="ctl-wash-sum" aria-label="Resumo da leitura">
              <div>
                <b>{parsed.stats.rows}</b>
                <span>linhas lidas</span>
              </div>
              <div>
                <b>{fresh.length}</b>
                <span>a criar</span>
              </div>
              <div>
                <b>{already}</b>
                <span>já importadas</span>
              </div>
              <div>
                <b>{linked}</b>
                <span>ligadas a um processo</span>
              </div>
            </div>
            <p style={{ margin: 0 }}>
              {CONTROL_WASH_STATUSES.filter((status) => parsed.stats.byStatus[status.key]).map((status) => `${status.label}: ${parsed.stats.byStatus[status.key]}`).join(' · ')}
            </p>
            {parsed.stats.withoutUnit > 0 || parsed.stats.withoutReturnDate > 0 || parsed.warnings.length > 0 ? (
              <ul className="ctl-wash-list" aria-label="Avisos da leitura">
                {parsed.stats.withoutUnit > 0 ? <li>{`${plural(parsed.stats.withoutUnit, 'linha sem unidade foi descartada', 'linhas sem unidade foram descartadas')}.`}</li> : null}
                {parsed.stats.withoutReturnDate > 0 ? <li>{`${plural(parsed.stats.withoutReturnDate, 'linha', 'linhas')} sem data de devolução.`}</li> : null}
                {Object.entries(warningCounts).map(([code, count]) => (
                  <li key={code}>{`${plural(count, 'linha', 'linhas')}: ${WARNING_LABELS[code] ?? code}.`}</li>
                ))}
              </ul>
            ) : null}
            {processes.status === 'error' ? (
              <p className="ctl-muted" role="status" style={{ margin: 0 }}>
                Não foi possível ler os processos agora: as lavações entram sem vínculo com o processo.
              </p>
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
            {`${plural(result.created, 'lavação criada', 'lavações criadas')}; ${plural(result.existing, 'já existia', 'já existiam')}.`}
          </div>
        ) : null}
      </div>

      <div className="ctl-wash-actions">
        <button type="button" className="secondary-button" onClick={onClose} disabled={writing}>
          {phase === 'concluido' ? 'Fechar' : 'Cancelar'}
        </button>
        {phase === 'previa' || writing ? (
          <button type="button" className="primary-button" onClick={confirm} disabled={fresh.length === 0 || writing || loadingProcesses}>
            {loadingProcesses ? 'Carregando os processos…' : fresh.length === 0 ? 'Nada novo para importar' : `Importar ${plural(fresh.length, 'lavação', 'lavações')}`}
          </button>
        ) : null}
      </div>
    </Modal>
  )
}
