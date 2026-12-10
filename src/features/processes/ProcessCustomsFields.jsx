import SelectField from '../../components/SelectField'
import {
  CUSTOMS_INSPECTION_CHANNELS,
  CUSTOMS_REQUIREMENT_CHANNELS,
  hasCargoPresenceSignal,
  hasDuimpRegistrationSignal,
  hasParameterizationSignal,
  isLegacyDuimpRegisteredWithoutDate,
  isLegacyParameterizedWithoutDate,
} from './arrivalCustoms'
import { getFieldA11yProps, getFieldErrorId } from '../../utils/fieldErrors'
import { IntegrationFieldMark } from '../integrationUpdates/IntegrationFormMarks'
import { integrationInputClass } from '../integrationUpdates/integrationFormModel'
import PendingFieldHint from './PendingFieldHint'
import { usePendingAttrs } from './processFormContext'

// F17.3a (D-10 item 2): DUIMP + canal + "Desembaraço concluído em" - JSX
// movido de `ProcessForm.jsx` (renderFlowStep, duplicado maritimo/aereo)
// SEM mudanca de comportamento. Reescrito no F17.3b (D-11): DUIMP completa
// (numero + datas de registro/parametrizacao), conferencia aduaneira
// (Amarelo/Vermelho), exigencia/procedimento especial (Cinza) e
// pre-preenchimento do desembaraco no Verde (D-4). O select manual "DUIMP"
// sai - o status passa a ser derivado das datas (`arrivalCustoms.js`).
// UX-6b-1: grupo "Liberação (DUIMP)" com os pares Nº|Canal, Registro|
// Parametrização e Desembaraço|Exigência; conferência e as textareas ficam
// em linha cheia. As condicoes de exibicao de cada campo NAO mudam.
// `erpHints` (opcional, so' admin em edicao): avisos "ERP" do formulario
// (`buildErpFormHints`). Sem ele o DOM e' o de sempre.
// `integrationMarks` (opcional, so' admin em edicao; fatia 7a): marcadores "Atualizacoes" do numero e do registro da
// DUIMP no lugar do chip ERP desses campos (`useIntegrationFormMarks`).
export default function ProcessCustomsFields({
  draft,
  onDraftChange,
  channelOptions,
  errors = {},
  erpHints = null,
  integrationMarks = null,
}) {
  const erpActive = Boolean(erpHints)
  const pending = usePendingAttrs()
  const hasRegistrationSignal = hasDuimpRegistrationSignal(draft)
  const hasParameterization = hasParameterizationSignal(draft)
  const channel = draft.parameterizationChannel
  const isInspectionChannel = CUSTOMS_INSPECTION_CHANNELS.includes(channel)
  const isRequirementChannel = CUSTOMS_REQUIREMENT_CHANNELS.includes(channel)
  const isCinza = channel === 'Cinza'
  // DUIMP sob aguas (D-2): registro/parametrizacao/canal liberados antes da
  // atracacao; o desembaraco so' aparece com presenca de carga informada.
  const hasPresence = hasCargoPresenceSignal(draft)
  const showClearance = hasParameterization && channel && hasPresence
  const clearanceWaitsForPresence = hasParameterization && channel && !hasPresence

  return (
    <div className="form-group">
      <h4 className="form-group__title">Liberação (DUIMP)</h4>

      <div className="form-grid">
        <IntegrationFieldMark
          marks={integrationMarks}
          field="duimpNumber"
          erpActive={erpActive}
          erpHint={erpHints?.fields?.duimpNumber}
          onDraftChange={onDraftChange}
        >
          <label className="field" {...pending('duimpNumber')}>
            <span>Nº da DUIMP</span>
            <input
              className={`text-input text-input--mono${integrationInputClass(integrationMarks, 'duimpNumber')}`}
              type="text"
              value={draft.duimpNumber}
              onChange={(event) => onDraftChange('duimpNumber', event.target.value)}
            />
            <PendingFieldHint field="duimpNumber" />
          </label>
        </IntegrationFieldMark>

        {hasParameterization ? (
          <label className="field" {...pending('parameterizationChannel')}>
            <span>Canal da parametrização</span>
            <SelectField
              className="text-input"
              value={draft.parameterizationChannel}
              onChange={(event) => onDraftChange('parameterizationChannel', event.target.value)}
            >
              <option value="">Selecione o canal</option>
              {channelOptions.map((item) => (
                <option key={item} value={item}>{item}</option>
              ))}
            </SelectField>
            <PendingFieldHint field="parameterizationChannel" />
          </label>
        ) : null}
      </div>

      <div className="form-grid">
        <IntegrationFieldMark
          marks={integrationMarks}
          field="duimpRegisteredAt"
          erpActive={erpActive}
          erpHint={erpHints?.fields?.duimpRegisteredAt}
          onDraftChange={onDraftChange}
        >
          <label className="field" {...pending('duimpRegisteredAt')}>
            <span>Registro da DUIMP (data e hora)</span>
            <input
              className={`text-input${integrationInputClass(integrationMarks, 'duimpRegisteredAt')}`}
              type="datetime-local"
              value={draft.duimpRegisteredAt}
              onChange={(event) => onDraftChange('duimpRegisteredAt', event.target.value)}
              {...getFieldA11yProps('process-field-duimpRegisteredAt', errors.duimpRegisteredAt)}
            />
            {errors.duimpRegisteredAt ? (
              <small
                className="field-error"
                id={getFieldErrorId('process-field-duimpRegisteredAt')}
                aria-hidden="true"
              >
                {errors.duimpRegisteredAt}
              </small>
            ) : null}
            {isLegacyDuimpRegisteredWithoutDate(draft) ? (
              <small className="field-hint">
                DUIMP registrada sem data (registro antigo) — informe a data e hora.
              </small>
            ) : null}
            <PendingFieldHint field="duimpRegisteredAt" />
          </label>
        </IntegrationFieldMark>

        {hasRegistrationSignal ? (
          <label className="field" {...pending('parameterizedAt')}>
            <span>Parametrização (data e hora)</span>
            <input
              className="text-input"
              type="datetime-local"
              value={draft.parameterizedAt}
              onChange={(event) => onDraftChange('parameterizedAt', event.target.value)}
              {...getFieldA11yProps('process-field-parameterizedAt', errors.parameterizedAt)}
            />
            {errors.parameterizedAt ? (
              <small
                className="field-error"
                id={getFieldErrorId('process-field-parameterizedAt')}
                aria-hidden="true"
              >
                {errors.parameterizedAt}
              </small>
            ) : null}
            {isLegacyParameterizedWithoutDate(draft) ? (
              <small className="field-hint">
                DUIMP parametrizada sem data (registro antigo) — informe a data e hora.
              </small>
            ) : null}
            <PendingFieldHint field="parameterizedAt" />
          </label>
        ) : null}
      </div>

      {clearanceWaitsForPresence ? (
        <small className="field-hint">Desembaraço liberado após a presença de carga.</small>
      ) : null}

      {showClearance ? (
        <div className="form-grid">
          <label className="field" {...pending('clearanceCompletedAt')}>
            <span>Desembaraço concluído em</span>
            <input
              className="text-input"
              type="datetime-local"
              value={draft.clearanceCompletedAt}
              onChange={(event) => onDraftChange('clearanceCompletedAt', event.target.value)}
              {...getFieldA11yProps('process-field-clearanceCompletedAt', errors.clearanceCompletedAt)}
            />
            {errors.clearanceCompletedAt ? (
              <small
                className="field-error"
                id={getFieldErrorId('process-field-clearanceCompletedAt')}
                aria-hidden="true"
              >
                {errors.clearanceCompletedAt}
              </small>
            ) : null}
            <small className="field-hint">
              {channel === 'Verde'
                ? 'Preenchido com a parametrização. Ajuste se preciso.'
                : 'Obrigatório para liberar a coleta neste canal.'}
            </small>
            <PendingFieldHint field="clearanceCompletedAt" />
          </label>

          {isRequirementChannel ? (
            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={Boolean(draft.customsRequirement)}
                onChange={(event) => onDraftChange('customsRequirement', event.target.checked)}
              />
              <span>Exigência?</span>
            </label>
          ) : null}
        </div>
      ) : isRequirementChannel ? (
        <label className="checkbox-field">
          <input
            type="checkbox"
            checked={Boolean(draft.customsRequirement)}
            onChange={(event) => onDraftChange('customsRequirement', event.target.checked)}
          />
          <span>Exigência?</span>
        </label>
      ) : null}

      {isInspectionChannel ? (
        <label className="field" {...pending('customsInspectionScheduledAt')}>
          <span>Conferência agendada para</span>
          <input
            className="text-input"
            type="datetime-local"
            value={draft.customsInspectionScheduledAt}
            onChange={(event) => onDraftChange('customsInspectionScheduledAt', event.target.value)}
            {...getFieldA11yProps('process-field-customsInspectionScheduledAt', errors.customsInspectionScheduledAt)}
          />
          {errors.customsInspectionScheduledAt ? (
            <small
              className="field-error"
              id={getFieldErrorId('process-field-customsInspectionScheduledAt')}
              aria-hidden="true"
            >
              {errors.customsInspectionScheduledAt}
            </small>
          ) : null}
          <PendingFieldHint field="customsInspectionScheduledAt" />
        </label>
      ) : null}

      {isRequirementChannel && draft.customsRequirement && !isCinza ? (
        <label className="field" {...pending('customsRequirementNotes')}>
          <span>Descrição da exigência</span>
          <textarea
            className="text-input text-area"
            value={draft.customsRequirementNotes}
            onChange={(event) => onDraftChange('customsRequirementNotes', event.target.value)}
          />
          <PendingFieldHint field="customsRequirementNotes" />
        </label>
      ) : null}

      {isCinza ? (
        <label className="field" {...pending('customsRequirementNotes')}>
          <span>Procedimento especial (canal Cinza)</span>
          <textarea
            className="text-input text-area"
            value={draft.customsRequirementNotes}
            onChange={(event) => onDraftChange('customsRequirementNotes', event.target.value)}
          />
          <small className="field-hint">Descreva o procedimento especial e, se houver, a exigência.</small>
          <PendingFieldHint field="customsRequirementNotes" />
        </label>
      ) : null}
    </div>
  )
}
