import { useEffect, useRef, useState } from 'react'
import ConfirmDialog from '../../components/ConfirmDialog'
import Icon from '../../components/Icon'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { toDateKey } from './controlTariffs'
import './controle.css'

const pad = (number) => String(number).padStart(2, '0')
const clock = (date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`

// Botão "Exportar .xlsx" do detalhe (scope 'single', 1 controle) e "Exportar planilha" da lista (scope 'list', um arquivo com uma aba por
// controle). O gerador (controlExcel: OOXML + fflate) só carrega no clique. Antes de baixar, confere os avisos (limites do parser, custo
// incompleto): com aviso abre o ConfirmDialog ("Baixar mesmo assim"). O arquivo é sempre o do controle SALVO (`controls` já carregados).
export default function ControlExportButton({ controls, scope = 'single', disabled = false, disabledReason = '', todayKey: todayKeyProp, className = 'secondary-button' }) {
  const [status, setStatus] = useState('idle') // idle | checking | generating
  const [progress, setProgress] = useState(null)
  const [pending, setPending] = useState(null) // avisos à espera da confirmação
  const [error, setError] = useState('')
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const list = scope === 'list'
  const label = list ? 'Exportar planilha' : 'Exportar .xlsx'
  const busy = status !== 'idle'

  async function generate(excel, layout) {
    const now = new Date()
    const todayKey = todayKeyProp ?? toDateKey(now)
    const fileName = layout.exportFileName(list ? null : controls[0], todayKey)
    setStatus('generating')
    setProgress(list ? { done: 0, total: controls.length } : null)
    await excel.downloadControlsWorkbook(controls, fileName, {
      exportedAtKey: todayKey,
      exportedAtTime: clock(now),
      onProgress: (done, total) => {
        if (mounted.current && list) setProgress({ done, total })
      },
    })
  }

  async function start() {
    if (busy || disabled || controls.length === 0) return
    setError('')
    setStatus('checking')
    try {
      const [excel, layout, sheet] = await Promise.all([import('./controlExcel'), import('./controlExcelLayout'), import('./controlExcelSheet')])
      const withWarnings = excel.collectExportWarnings(controls)
      if (withWarnings.length > 0) {
        if (mounted.current) setPending({ items: withWarnings, describe: sheet.describeExportWarnings, excel, layout })
        if (mounted.current) setStatus('idle')
        return
      }
      await generate(excel, layout)
    } catch (caught) {
      if (mounted.current) setError(buildActionErrorMessage(list ? 'Não foi possível exportar a planilha' : 'Não foi possível exportar o controle', caught))
    } finally {
      if (mounted.current) {
        setStatus('idle')
        setProgress(null)
      }
    }
  }

  async function confirmAnyway() {
    const current = pending
    setPending(null)
    setError('')
    try {
      await generate(current.excel, current.layout)
    } catch (caught) {
      if (mounted.current) setError(buildActionErrorMessage(list ? 'Não foi possível exportar a planilha' : 'Não foi possível exportar o controle', caught))
    } finally {
      if (mounted.current) {
        setStatus('idle')
        setProgress(null)
      }
    }
  }

  // O ConfirmDialog põe a mensagem dentro de um <p>: só elementos inline (span e br).
  let message = null
  if (pending) {
    if (list) {
      const kinds = new Map()
      for (const item of pending.items) for (const warning of pending.describe(item.warnings)) kinds.set(warning.text, (kinds.get(warning.text) ?? 0) + 1)
      const names = pending.items.slice(0, 5).map((item) => item.processRef).join(', ')
      message = (
        <>
          {`${pending.items.length} ${pending.items.length === 1 ? 'controle tem aviso' : 'controles têm avisos'} neste arquivo:`}
          <br />
          {[...kinds].map(([text, count]) => (
            <span key={text}>
              {`• ${text} (${count})`}
              <br />
            </span>
          ))}
          {`Controles: ${names}${pending.items.length > 5 ? ` e mais ${pending.items.length - 5}` : ''}.`}
        </>
      )
    } else {
      const described = pending.describe(pending.items[0].warnings)
      const reimport = described.some((item) => item.kind === 'reimport')
      message = (
        <>
          {reimport ? 'Este controle não volta igual se for reimportado:' : 'Confira antes de baixar:'}
          <br />
          {described.map((item) => (
            <span key={item.code}>
              {`• ${item.text}`}
              <br />
            </span>
          ))}
        </>
      )
    }
  }

  return (
    <>
      <button type="button" className={className} onClick={start} disabled={disabled || busy || controls.length === 0} title={disabled ? disabledReason || undefined : undefined}>
        <Icon name="download" size={16} />{' '}
        {status === 'generating' && progress ? `Gerando ${progress.done} de ${progress.total}…` : busy ? 'Gerando…' : label}
      </button>
      {error ? (
        <div className="error-banner" role="alert">
          {error}
        </div>
      ) : null}
      <ConfirmDialog
        open={pending !== null}
        title="Este arquivo tem avisos"
        message={message}
        confirmLabel="Baixar mesmo assim"
        cancelLabel="Cancelar"
        onConfirm={confirmAnyway}
        onCancel={() => setPending(null)}
      />
    </>
  )
}
