import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { CONTROL_ALREADY_EXISTS_CODE, createPrevisionControl, resolvePtax } from '../../services/controlsRepository'
import { listControlTariffs } from '../../services/controlTariffsRepository'
import { buildActionErrorMessage } from '../../utils/errorMessages'
import { formatKgBr, summarizeSelection } from './consolidationOrders'
import { plural } from './plural'
import { CON_PREFIXES, buildConName, buildPrevisionFromOrders, findNameConflict, suggestNextConNumber } from './previsionControl'
import './controle.css'
import './controle-previsao.css'

const BLOCK_MESSAGES = {
  'sem-tarifas': 'Não há tarifas do Controle cadastradas. Cadastre as tarifas no Admin antes de criar a previsão.',
  'itens-demais': 'Máximo de 500 itens por controle. Escolha menos pedidos.',
  'nome-invalido': 'Nome inválido para o controle.',
  'sem-pedidos': 'Escolha ao menos um pedido.',
}
const BLOCK_ORDER = ['sem-tarifas', 'itens-demais', 'nome-invalido', 'sem-pedidos']
const NO_ORDER_HINT = 'Escolha ao menos um pedido que não seja amostra para criar o controle.'
const PROCESSES_UNCHECKED_MESSAGE =
  'Não foi possível conferir os processos de Chegadas: o nome só foi conferido entre os controles.'

function blockMessage(warnings) {
  const code = BLOCK_ORDER.find((candidate) => warnings.includes(candidate))
  return BLOCK_MESSAGES[code] ?? 'Não foi possível montar a previsão.'
}

function conflictMessage(conflict) {
  if (conflict.kind === 'processo') {
    return `Já existe um processo em Chegadas com esse nome (${conflict.ref}). Esse CON já tem processo: crie o controle pela aba Controle do processo.`
  }
  return `Já existe um controle com esse nome (${conflict.ref}). Escolha outro número.`
}

// Passo "nome e confirmar" da Consolidada (quadro 4 do mock): prefixo, número e ETD previsto; ao criar, monta a Previsão com
// `buildPrevisionFromOrders` (sem preço) e grava com `createPrevisionControl`. `orders` = pedidos escolhidos (amostras
// incluídas). `processes` pode ser `null` enquanto carrega ou se a leitura falhou (`processesStatus`).
// `draft` = { prefix, typedNumber (null enquanto não digitou), etd }: mora em quem usa o passo, para sobreviver ao "← Pedidos".
export default function ConsolidationConfirmStep({ orders, controls, processes, processesStatus, todayKey, profile, draft, onDraftChange, onBack, onCreated }) {
  const nameLabelId = useId()
  const { prefix, typedNumber, etd } = draft
  const setPrefix = (value) => onDraftChange({ ...draft, prefix: value })
  const setTypedNumber = (value) => onDraftChange({ ...draft, typedNumber: value })
  const setEtd = (value) => onDraftChange({ ...draft, etd: value })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const mountedRef = useRef(true)
  const prefixRef = useRef(null)
  const idCounter = useRef(0)
  const [idBase] = useState(() => `pl-${Math.random().toString(36).slice(2, 8)}`)

  useEffect(() => {
    mountedRef.current = true
    // O passo entra num Suspense lazy: o foco do modal não o alcança. O 1º controle do passo é o prefixo.
    prefixRef.current?.focus()
    return () => {
      mountedRef.current = false
    }
  }, [])

  const suggestion = useMemo(
    () => suggestNextConNumber(prefix, { controls, processes: processes ?? [], todayKey }),
    [prefix, controls, processes, todayKey]
  )
  // Enquanto o admin não digita, o número acompanha a sugestão do prefixo escolhido.
  const number = typedNumber ?? suggestion
  const yearSuffix = String(todayKey ?? '').slice(2, 4)
  const name = buildConName(prefix, number, todayKey)
  const conflict = useMemo(() => (name === '' ? null : findNameConflict(name, { controls, processes: processes ?? [] })), [name, controls, processes])
  const totals = useMemo(() => summarizeSelection(orders), [orders])
  const checking = processesStatus === 'loading'
  // Amostra não conta como pedido: a Previsão precisa de ao menos 1 pedido que não seja amostra.
  const hasOrder = totals.orderCount > 0
  const canCreate = name !== '' && conflict === null && hasOrder && !busy && !checking

  function createId() {
    idCounter.current += 1
    return `${idBase}-${idCounter.current}`
  }

  async function handleCreate() {
    if (!canCreate) return
    setBusy(true)
    setError('')
    try {
      let tariffDocs
      try {
        tariffDocs = await listControlTariffs()
      } catch (tariffError) {
        if (mountedRef.current) setError(buildActionErrorMessage('Não foi possível carregar as tarifas do Controle', tariffError))
        return
      }
      let ptax = null
      try {
        ptax = await resolvePtax()
      } catch {
        ptax = null // sem PTAX a previsão nasce assim mesmo; o detalhe tem "Atualizar PTAX"
      }
      const built = buildPrevisionFromOrders({ name, etdKey: etd, orders, tariffDocs, ptax, todayKey, createId })
      if (built.blocked) {
        if (mountedRef.current) setError(blockMessage(built.warnings))
        return
      }
      const created = await createPrevisionControl(built.control, profile)
      // Modal fechado durante a gravação: o controle foi criado (aparece na lista); não navega por cima do que o admin está vendo.
      if (mountedRef.current) onCreated(created.id)
    } catch (createError) {
      if (!mountedRef.current) return
      if (createError?.code === CONTROL_ALREADY_EXISTS_CODE) {
        setError('Já existe um controle com esse nome. Escolha outro número ou abra o controle existente na lista.')
      } else {
        setError(buildActionErrorMessage('Não foi possível criar o controle', createError))
      }
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  return (
    <div className="ctl-nc-step">
      <div className="ctl-nc-crumbs">
        <button type="button" className="ctl-nc-link" onClick={onBack} disabled={busy}>
          ← Pedidos
        </button>
      </div>

      <div className="ctl-nc-form">
        <div className="ctl-nc-field" role="group" aria-labelledby={nameLabelId}>
          <span id={nameLabelId}>Nome do consolidado</span>
          <div className="ctl-nc-nm">
            <select ref={prefixRef} className="ctl-nc-inp" aria-label="Prefixo" value={prefix} onChange={(event) => setPrefix(event.target.value)}>
              {CON_PREFIXES.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
            <input
              className="ctl-nc-inp"
              aria-label="Número"
              inputMode="numeric"
              value={number}
              onChange={(event) => setTypedNumber(event.target.value.replace(/\D/g, '').slice(0, 3))}
            />
            <span>{`-${yearSuffix}`}</span>
          </div>
        </div>
        <label className="ctl-nc-field">
          <span>ETD previsto (opcional)</span>
          <input type="date" className="ctl-nc-inp" value={etd} onChange={(event) => setEtd(event.target.value)} />
        </label>
        <label className="ctl-nc-field">
          <span>Origem</span>
          <input className="ctl-nc-inp" value="SHANGHAI" disabled readOnly />
        </label>
      </div>
      <p className="ctl-nc-note ctl-nc-note--tight">{`Use o nome que o processo vai ter em Chegadas: o vínculo depois acha o CON pelo nome. Próximo número livre de ${prefix}: ${suggestion}.`}</p>
      {name === '' ? (
        <p className="ctl-nc-warn" role="status">
          Informe o número do consolidado (de 1 a 999).
        </p>
      ) : null}
      {!hasOrder ? (
        <p className="ctl-nc-warn" role="status">
          {NO_ORDER_HINT}
        </p>
      ) : null}
      {conflict ? (
        <p className="ctl-nc-warn" role="alert">
          {conflictMessage(conflict)}
        </p>
      ) : null}
      {processesStatus === 'error' ? (
        <p className="ctl-nc-note ctl-nc-note--tight" role="status">
          {PROCESSES_UNCHECKED_MESSAGE}
        </p>
      ) : null}

      <div className="ctl-tw ctl-nc-tw ctl-nc-tw--short">
        <table>
          <thead>
            <tr>
              <th>Pedido</th>
              <th>Fornecedor</th>
              <th>Produto</th>
              <th className="r">kg</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((order) => (
              <tr key={order.key}>
                <td className="ctl-mono">
                  <b>{order.poRef}</b>
                  {order.isSample ? (
                    <>
                      {' '}
                      <span className="ctl-badge">Amostra</span>
                    </>
                  ) : null}
                </td>
                <td>{order.exporter || '–'}</td>
                <td className="ctl-nc-wrap">{order.items.map((item) => item.commercialName).filter(Boolean).join(' · ') || '–'}</td>
                <td className="r ctl-num">{formatKgBr(order.totalKg)}</td>
              </tr>
            ))}
            <tr className="ctl-nc-subtot">
              <td colSpan={3}>{`${plural(totals.orderCount, 'pedido', 'pedidos')} · ${plural(totals.supplierCount, 'fornecedor', 'fornecedores')}`}</td>
              <td className="r ctl-num">{formatKgBr(totals.kg)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <ul className="ctl-nc-after">
        <li>
          <b>Nasce como Previsão</b>, sem processo de Chegadas, editável (frete, custos operacionais, packing list).
        </li>
        <li>
          <b>Itens do DBCorp:</b> pedido, produto e kg. Os preços entram pelo &quot;Preencher com o DBCorp&quot; da aba Itens e custos.
        </li>
        <li>
          <b>Datas e documentos</b> passam a vir do processo quando você vincular o controle ao CON de Chegadas (mesmo botão dos históricos). O ETD do processo substitui o previsto.
        </li>
      </ul>

      {error ? (
        <div className="error-banner" role="alert">
          {error}
        </div>
      ) : null}

      <div className="ctl-nc-foot">
        <span className="ctl-nc-note">Nada é enviado nem alterado no DBCorp.</span>
        <div className="ctl-nc-foot__actions">
          <button type="button" className="secondary-button" onClick={onBack} disabled={busy}>
            Voltar
          </button>
          <button type="button" className="primary-button" disabled={!canCreate} title={hasOrder ? undefined : NO_ORDER_HINT} onClick={handleCreate}>
            {busy ? 'Criando…' : name ? `Criar controle ${name}` : 'Criar controle'}
          </button>
        </div>
      </div>
    </div>
  )
}
