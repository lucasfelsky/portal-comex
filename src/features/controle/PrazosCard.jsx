import { forwardRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import ConfirmDialog from '../../components/ConfirmDialog'
import Icon from '../../components/Icon'
import { confirmDeadline, setDeadlineDone, setDeadlineNotApplicable, setDeadlineNotes } from './controlDeadlines'
import { formatDate, formatDayMonth, kindLabel, kindTone } from './controlView'
import { AUTO_EVENT_LABELS } from './prazosAutoEvents'
import { describePrazoDays } from './prazosBoard'
import './controle.css'
import './controle-prazos.css'

const STATE_BADGE = {
  late: ['danger', (card) => `${card.nLate} ${card.nLate === 1 ? 'vencido' : 'vencidos'}`],
  soon: ['warn', () => 'Vence logo'],
  ok: ['', () => 'Em dia'],
  done: ['ok', () => 'Tudo concluído'],
}
const SOURCE_TITLES = { processo: 'do processo', erp: 'do DBCorp', controle: 'do controle' }
const FUTURE_MESSAGE = 'A data não pode ser futura.'
const badge = (tone) => `ctl-badge${tone ? ` ctl-badge--${tone}` : ''}`

// Um dos 4 documentos do cartão (mock-up v9: .pzi). Pendente / concluído (data em que aconteceu) / não se aplica.
function DocCell({ item, processRef, todayKey, disabled, onDone, onDate, onUndo, onNotApplicable }) {
  const [dateTick, setDateTick] = useState(0)
  const [confirmUndo, setConfirmUndo] = useState(false)
  const head = (
    <>
      <b>{item.title}</b>
      <span className="ctl-pz-rule">{item.rule}</span>
    </>
  )

  if (item.notApplicable) {
    return (
      <div className="ctl-pz-doc ctl-pz-doc--na">
        {head}
        <span className="ctl-pz-dt">–</span>
        <span className="ctl-pz-dy">Não se aplica</span>
        <button type="button" className="ctl-pz-link" disabled={disabled} onClick={() => onNotApplicable(item.key, false)}>
          Desfazer
        </button>
      </div>
    )
  }

  if (item.doneAt) {
    return (
      <div className="ctl-pz-doc ctl-pz-doc--done">
        {head}
        <span className="ctl-pz-lb">Aconteceu em</span>
        <input
          key={`${item.doneAt}-${dateTick}`}
          className="ctl-pz-date"
          type="date"
          defaultValue={item.doneAt}
          max={todayKey}
          disabled={disabled}
          aria-label={`Data em que ${item.title} de ${processRef} aconteceu`}
          onChange={(event) => {
            const value = event.target.value
            // Só confirma data completa (AAAA-MM-DD, ano a partir de 2000): digitar o ano aos poucos não grava anos parciais.
            if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '2000-01-01' || value === item.doneAt) return
            if (!onDate(item.key, value)) setDateTick((tick) => tick + 1)
          }}
        />
        <span className={`ctl-pz-dy${item.doneLate ? ' ctl-pz-dy--atraso' : ''}`}>{`${item.delay} · prazo ${formatDayMonth(item.dueDate)}`}</span>
        {item.auto ? (
          <span className="ctl-pz-auto">
            <Icon name="sync" size={12} />
            {`Automático${item.dateFixed ? ' · data corrigida' : ''}: ${AUTO_EVENT_LABELS[item.auto.event] ?? ''}`}
          </span>
        ) : (
          <span className="ctl-pz-man">Registrado manualmente</span>
        )}
        <label className="ctl-pz-ck">
          <input
            type="checkbox"
            checked
            disabled={disabled}
            aria-label={`Concluído: ${item.title} de ${processRef}`}
            onChange={() => (item.auto ? setConfirmUndo(true) : onUndo(item.key))}
          />
          Concluído
        </label>
        <ConfirmDialog
          open={confirmUndo}
          title="Desfazer registro automático"
          message="Ele não volta sozinho para este documento."
          confirmLabel="Desfazer"
          cancelLabel="Manter"
          onConfirm={() => {
            setConfirmUndo(false)
            onUndo(item.key)
          }}
          onCancel={() => setConfirmUndo(false)}
        />
      </div>
    )
  }

  return (
    <div className={`ctl-pz-doc ctl-pz-doc--${item.state}`}>
      {head}
      <span className="ctl-pz-dt">{formatDate(item.dueDate)}</span>
      <span className="ctl-pz-dy">{describePrazoDays(item)}</span>
      <div className="ctl-pz-act">
        <label className="ctl-pz-ck">
          <input type="checkbox" checked={false} disabled={disabled} aria-label={`Concluir ${item.title} de ${processRef}`} onChange={() => onDone(item.key)} />
          Concluído
        </label>
        <button type="button" className="ctl-pz-link" disabled={disabled} onClick={() => onNotApplicable(item.key, true)}>
          Não se aplica
        </button>
      </div>
    </div>
  )
}

// Cartão de um processo (mock-up v9: .pzc). `onSave(control, deadlines)` grava (updateControlDeadlines + releitura) e devolve uma
// promessa de boolean; o cartão só monta o `deadlines` novo com as funções puras de controlDeadlines.js. Nada de sobrescrita de datas.
const PrazosCard = forwardRef(function PrazosCard({ card, todayKey, busy, conflict, noteValue, onNoteChange, onSave, onReload }, ref) {
  const navigate = useNavigate()
  const [futureNotice, setFutureNotice] = useState('')
  const { control, base, items } = card
  const processRef = control.processRef ?? control.id
  const deadlines = control.deadlines ?? {}
  const savedNote = typeof deadlines.notes === 'string' ? deadlines.notes : ''
  const [tone, label] = STATE_BADGE[card.state]
  const sourceTitle = `ETD ${SOURCE_TITLES[base.etd.source] ?? ''}${base.eta.source ? ` · ETA ${SOURCE_TITLES[base.eta.source] ?? ''}` : ''}`

  const run = (build) => {
    setFutureNotice('')
    try {
      return onSave(control, build())
    } catch (error) {
      setFutureNotice(error?.message || 'Não foi possível montar o registro.')
      return Promise.resolve(false)
    }
  }
  const confirmToday = (key) => run(() => confirmDeadline(deadlines, key, todayKey, todayKey))
  const undo = (key) => run(() => setDeadlineDone(deadlines, key, null))
  const markNotApplicable = (key, value) => run(() => setDeadlineNotApplicable(deadlines, key, value))
  const changeDate = (key, value) => {
    if (value > todayKey) {
      setFutureNotice(FUTURE_MESSAGE)
      return false
    }
    run(() => confirmDeadline(deadlines, key, value, todayKey))
    return true
  }
  const commitNote = () => {
    if (noteValue === undefined || noteValue.trim() === savedNote) return
    run(() => setDeadlineNotes(deadlines, noteValue))
  }

  return (
    <section ref={ref} tabIndex={-1} className={`ctl-pz-card${card.state === 'done' ? ' ctl-pz-card--done' : ''}${busy ? ' ctl-pz-card--busy' : ''}`} aria-label={`Prazos de ${processRef}`} aria-busy={busy || undefined}>
      <div className="ctl-pz-head">
        <div className="ctl-pz-who">
          <span className="ctl-pz-name">{processRef}</span>
          <span className={badge(kindTone(control.kind))}>{kindLabel(control.kind)}</span>
          {control.dangerousGoods ? <span className={badge('danger')}>Carga perigosa</span> : null}
          {card.closed ? <span className={badge('')}>Encerrado</span> : null}
          <span className={badge(tone)}>{label(card)}</span>
        </div>
        <div className="ctl-pz-side">
          <span className="ctl-pz-meta" title={sourceTitle}>{`ETD ${formatDayMonth(base.etd.date)} → ETA ${formatDayMonth(base.eta.date)}`}</span>
          <span className="ctl-pz-seg" title={`${card.nResolved} de ${items.length} resolvidos`}>
            {items.map((item) => (
              <i key={item.key} className={item.state} />
            ))}
          </span>
          <span className="ctl-pz-meta">{`${card.nResolved} de ${items.length}`}</span>
          <button type="button" className="secondary-button ctl-pz-sm" onClick={() => navigate(`/controle/${encodeURIComponent(control.id)}`)}>
            <Icon name="external" size={14} /> Abrir controle
          </button>
        </div>
      </div>

      {conflict ? (
        <div className="ctl-pz-conflict" role="alert">
          <span>O controle mudou em outra sessão. Recarregue o cartão.</span>
          <button type="button" className="secondary-button ctl-pz-sm" onClick={() => onReload(control.id)}>
            Recarregar
          </button>
        </div>
      ) : null}
      {futureNotice ? (
        <div className="ctl-pz-conflict" role="alert">
          <span>{futureNotice}</span>
        </div>
      ) : null}

      <div className="ctl-pz-docs">
        {items.map((item) => (
          <DocCell
            key={item.key}
            item={item}
            processRef={processRef}
            todayKey={todayKey}
            disabled={busy || conflict}
            onDone={confirmToday}
            onDate={changeDate}
            onUndo={undo}
            onNotApplicable={markNotApplicable}
          />
        ))}
      </div>

      <div className="ctl-pz-obs">
        <label htmlFor={`obs-${control.id}`}>Observações</label>
        <input
          id={`obs-${control.id}`}
          type="text"
          maxLength={500}
          placeholder="Opcional. Vai para a última coluna da planilha"
          disabled={busy || conflict}
          value={noteValue ?? savedNote}
          onChange={(event) => onNoteChange(control.id, event.target.value)}
          onBlur={commitNote}
        />
      </div>
    </section>
  )
})

export default PrazosCard
