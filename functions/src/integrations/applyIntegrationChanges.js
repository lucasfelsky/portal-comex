// Aviso "Atualizacoes" - gravador GENERICO das integracoes no processo (ADMB Hub hoje; agentes de carga depois).
//
// Duas partes:
//   1. `diffProcessFields(process, values, { lastApplied })` - PURA: compara os valores da fonte com o valor ATUAL do
//      processo e devolve as linhas "antes -> agora" e o patch. Campo editado a mao depois da ultima aplicacao
//      (`process[campo] !== lastApplied[campo]`) NAO entra no patch: vira linha "nao aplicado (editado a mao)".
//      Campo sem registro em `lastApplied` (PRIMEIRO CONTATO, so' em 'aplicar'; ver `diffProcessFields`): Portal igual ao Hub
//      so' grava a base; Portal vazio recebe o valor; Portal com valor diferente e' MANTIDO (linha `editado_a_mao` com
//      FIRST_CONTACT_NOTE) e a base passa a ser o valor do Hub. Base gravada sem linha de log NAO toca o processo
//      (nem `updatedAt`/`updatedBy*`). Em 'sombra' nada disso vale: so' log, como antes.
//      Delta em dias por aritmetica de texto de data (sem `Date`, sem fuso).
//   2. `applyIntegrationChanges({ db, ... })` - transacional, `db` (Admin SDK) injetado. UMA transacao por processo:
//      le o processo e `integrationUpdates/{processId}`, calcula o diff e, no MESMO commit, grava so' o que mudou em
//      `processes/{id}` e atualiza o log. Modo 'sombra' grava SO' o log (nunca o processo); 'aplicar' grava os dois.
//
// Idempotente por construcao: rodar 2x com os mesmos valores nao acha diff na 2a (em 'aplicar' o processo ja esta igual;
// em 'sombra' e para "nao aplicado", o diff completo da rodada e' comparado com `diffSignatures` da rodada anterior e
// so' o que e' novo vira grupo; diff identico ao anterior nao grava nada, nem `pending`).
// `updatedById` = 'integracao:<sourceId>' (nunca um uid real): `createProcessUpdateNotifications` trata o prefixo como um
// ator Admin sintetico (sem consultar perfil) e avisa os FAVORITOS como se um Admin tivesse editado; o marco de
// `recordProcessMilestoneEvents` segue ignorando esse ator. Nao toca `collectionScheduledAt` nem `collectionWindows`.
// `etaOriginal` so' e' preenchido (com o ETA anterior) quando a ETA e' APLICADA e o processo ainda nao tem original;
// nunca sobrescreve.
// Nada aqui loga valor: quem chama so' recebe contagens e o codigo do resultado.
//
// Schema de `integrationUpdates/{processId}` (so' admin le; escrita so' Admin SDK, exceto o "visto"):
//   { processId, pending, lastAt: 'YYYY-MM-DD HH:mm:ss' (Brasilia, texto; docs antigos tem 'HH:mm'), seenUpTo, seenAt, seenById, seenByName,
//     sources: [sourceId], lastApplied: { <campo>: <valor> },
//     diffSignatures: { <sourceId>: [assinatura] } (todas as linhas pendentes nao aplicadas do ultimo diff da fonte),
//     groups: [{ source, at, mode, rows: [{ field, label, before, after, deltaDays|null, cardKey, status, note }] }] }
//   status da linha: 'aplicado' (modo aplicar) | 'sombra' (modo sombra, nada gravado no processo) | 'editado_a_mao'.
// Teto: 20 grupos x 20 linhas por grupo; acima disso corta os MAIS ANTIGOS.

import { FieldValue } from 'firebase-admin/firestore'
import { getIntegrationSource, isSourceEligible } from './sources.js'
import { cleanCell, isValidIsoDate, normalizeDocNumber, parseVessel, squashVessel } from './fupHubProcessValues.js'

export const INTEGRATION_UPDATES_COLLECTION = 'integrationUpdates'
export const INTEGRATION_ACTOR_PREFIX = 'integracao:'
export const INTEGRATION_APPLY_MODES = Object.freeze(['sombra', 'aplicar'])
export const INTEGRATION_MAX_GROUPS = 20
export const INTEGRATION_MAX_ROWS = 20
export const MANUAL_EDIT_NOTE = 'não aplicado (editado à mão)'
export const FIRST_CONTACT_NOTE = 'primeiro contato: valor do Portal mantido'
// Campos que andam juntos na regra do primeiro contato.
const FIELD_PAIRS = Object.freeze([
  ['vesselName', 'voyage'],
  ['duimpNumber', 'duimpRegisteredAt'],
])

// 'YYYY-MM-DD HH:mm:ss' (o que `fupHubSync` grava desde a correcao da corrida do "visto"); 'HH:mm' (documentos e chamadas
// antigas) continua aceito. Os dois formatos sao texto ordenavel entre si ('09:30' < '09:30:15').
const AT_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/

// Campos do processo que a integracao pode tocar (whitelist P3 do plano), na ordem das linhas do log.
const FIELD_SPECS = Object.freeze([
  { field: 'etd', label: 'ETD', cardKey: 'etd' },
  { field: 'eta', label: 'ETA', cardKey: 'eta' },
  { field: 'vesselName', label: 'Navio', cardKey: 'vessel' },
  { field: 'voyage', label: 'Viagem', cardKey: 'vessel' },
  { field: 'duimpNumber', label: 'Nº da DUIMP', cardKey: 'duimp' },
  { field: 'duimpRegisteredAt', label: 'Registro da DUIMP', cardKey: 'duimp' },
])

export const INTEGRATION_FIELDS = Object.freeze(FIELD_SPECS.map((spec) => spec.field))

// ---- Aritmetica de datas em texto (dias civis, sem `Date`).
function daysFromCivil(year, month, day) {
  const y = month <= 2 ? year - 1 : year
  const era = Math.floor(y / 400)
  const yearOfEra = y - era * 400
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear
  return era * 146097 + dayOfEra - 719468
}

function civilDays(text) {
  const date = cleanCell(text).slice(0, 10)
  if (!isValidIsoDate(date)) return null
  return daysFromCivil(Number(date.slice(0, 4)), Number(date.slice(5, 7)), Number(date.slice(8, 10)))
}

// Dias de `from` ate `to` (positivo = `to` e' depois). Aceita 'YYYY-MM-DD' ou 'YYYY-MM-DDTHH:mm'. null se invalido.
export function dayDeltaBetween(from, to) {
  const a = civilDays(from)
  const b = civilDays(to)
  return a === null || b === null ? null : b - a
}

const DELTA_FIELDS = new Set(['etd', 'eta', 'duimpRegisteredAt'])

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// O navio do processo pode ter a viagem dentro do nome (`voyage` vazio): separa como `reconcileErp.js`.
function splitPortalVessel(process) {
  const name = cleanCell(process.vesselName)
  const voyage = cleanCell(process.voyage)
  return voyage === '' ? parseVessel(name) : { name, voyage }
}

// Mesmo navio/viagem, ignorando caixa, acento, pontuacao e onde a viagem foi separada. Sem viagem na fonte, compara so'
// o nome (a viagem nunca e' apagada).
// Espelha `classifyPartialVoyage` de `src/features/erp/reconcileErp.js`: com o mesmo nome, a viagem do Hub que e' um
// trecho do `split('/')` da viagem do Portal, ou o comeco dela, NAO diverge (nao sobrescreve a viagem completa).
function isSameVessel(process, values) {
  const hubName = cleanCell(values.vesselName)
  if (hubName === '') return false
  const portal = splitPortalVessel(process)
  if (squashVessel(portal.name) !== squashVessel(hubName)) return false
  const hubVoyage = squashVessel('', values.voyage)
  if (hubVoyage === '') return true
  const portalVoyage = squashVessel('', portal.voyage)
  if (portalVoyage === '') return false
  if (portalVoyage === hubVoyage) return true
  const segments = cleanCell(portal.voyage).split('/').map((segment) => squashVessel('', segment))
  return segments.includes(hubVoyage) || portalVoyage.startsWith(hubVoyage)
}

function resolveAfter(field, before, hubValue) {
  if (field === 'duimpRegisteredAt') {
    // Preserva a hora ja informada no Portal; o Hub so' sabe o dia.
    const hour = /T(\d{2}:\d{2})/.exec(before)
    return hour ? `${hubValue.slice(0, 10)}T${hour[1]}` : hubValue
  }
  return hubValue
}

function isUnchanged(field, before, hubValue, sameVessel) {
  switch (field) {
    case 'etd':
    case 'eta':
      return before === hubValue
    case 'vesselName':
      return sameVessel || squashVessel(before) === squashVessel(hubValue)
    case 'voyage':
      return sameVessel || squashVessel('', before) === squashVessel('', hubValue)
    case 'duimpNumber':
      return normalizeDocNumber(before) === normalizeDocNumber(hubValue)
    case 'duimpRegisteredAt':
      return before.slice(0, 10) === hubValue.slice(0, 10)
    default:
      return before === hubValue
  }
}

// Campo "vazio" no Portal para a regra do primeiro contato. A viagem pode estar dentro do nome do navio (`voyage` vazio).
function isPortalFieldEmpty(field, process, before) {
  if (field === 'voyage') return cleanCell(splitPortalVessel(process).voyage) === ''
  return before === ''
}

// PURA. -> { rows, patch, baseline }
//   rows      linhas do log ({ field, label, before, after, deltaDays, cardKey, status: 'aplicar'|'editado_a_mao', note });
//   patch     { campo: valor novo } so' das linhas 'aplicar' (o que vai para `processes/{id}`);
//   baseline  { campo: valor } a gravar em `lastApplied` SEM linha de log (so' com `protectFirstContact`; senao {}).
// Valor vazio/ausente na fonte nunca apaga nada no processo.
//
// `protectFirstContact` (so' o modo 'aplicar' liga): campo da fonte SEM entrada em `lastApplied` nao tem base para saber se
// o valor do Portal foi digitado a mao. Entao, para cada campo que a fonte envia:
//   - Portal ja igual ao Hub (comparacao normalizada): so' grava a base (`baseline[campo]` = valor atual do Portal);
//   - Portal VAZIO no campo: aplica (nao ha o que perder) e vira `aplicado`;
//   - Portal com valor DIFERENTE: NAO sobrescreve; linha `editado_a_mao` com FIRST_CONTACT_NOTE (before = Portal, after =
//     Hub) e `baseline[campo]` = valor do Hub. Na rodada seguinte vale a regra normal (processo !== lastApplied = a mao).
// Pares navio/viagem e DUIMP numero/data andam juntos (so' com `protectFirstContact`, isto e', em 'aplicar'):
//   - primeiro contato: se um e' mantido, o outro sem base tambem (nada de navio novo com viagem velha, nem data de uma
//     DUIMP com o numero de outra);
//   - SEMPRE: se QUALQUER metade esta editada a mao (campo com base e processo !== base), nenhuma das duas e' aplicada; as
//     linhas do par saem `editado_a_mao` (MANUAL_EDIT_NOTE), sem escrita e com `lastApplied` intacto. Vale tambem para par
//     INCOMPLETO (fonte so' envia uma metade): a enviada nao aplica se a outra esta travada; se a outra nao foi enviada e nao
//     esta editada (ou nao tem base), a enviada aplica normalmente. A trava dura enquanto a edicao manual existir (ate' o
//     humano desfazer ou a base ser realinhada, ex.: rebaseline da proposta aplicada).
export function diffProcessFields(process, values, { lastApplied, protectFirstContact = false } = {}) {
  const current = isRecord(process) ? process : {}
  const incoming = isRecord(values) ? values : {}
  const baseline = isRecord(lastApplied) ? lastApplied : {}
  const sameVessel = isSameVessel(current, incoming)
  const rows = []
  const patch = {}
  const baselineAdds = {}

  for (const { field, label, cardKey } of FIELD_SPECS) {
    const hubValue = cleanCell(incoming[field])
    if (hubValue === '') continue
    const before = cleanCell(current[field])
    const hasBaseline = Object.prototype.hasOwnProperty.call(baseline, field)
    if (isUnchanged(field, before, hubValue, sameVessel)) {
      if (protectFirstContact && !hasBaseline) baselineAdds[field] = current[field] ?? ''
      continue
    }

    const after = resolveAfter(field, before, hubValue)
    const editedByHand = hasBaseline && (current[field] ?? '') !== (baseline[field] ?? '')
    const firstContactKept = protectFirstContact && !hasBaseline && !isPortalFieldEmpty(field, current, before)
    const kept = editedByHand || firstContactKept
    const row = {
      field,
      label,
      before,
      after,
      deltaDays: DELTA_FIELDS.has(field) ? dayDeltaBetween(before, after) : null,
      cardKey,
      status: kept ? 'editado_a_mao' : 'aplicar',
      note: editedByHand ? MANUAL_EDIT_NOTE : firstContactKept ? FIRST_CONTACT_NOTE : '',
    }
    rows.push(row)
    if (!kept) patch[field] = after
  }

  if (protectFirstContact) {
    // Par atomico SEMPRE (nao so' no primeiro contato): se QUALQUER metade esta "editada a mao" (campo com base e processo
    // !== base), a outra metade nao e' aplicada tambem, nem que a fonte so' tenha enviado uma delas. Vale ate' a edicao
    // manual ser desfeita ou a base ser realinhada. Metade sem base e sem linha de primeiro contato NAO conta como editada.
    for (const pair of FIELD_PAIRS) {
      const manuallyLocked = pair.some(
        (field) => Object.prototype.hasOwnProperty.call(baseline, field) && (current[field] ?? '') !== (baseline[field] ?? '')
      )
      if (!manuallyLocked) continue
      for (const row of rows) {
        if (!pair.includes(row.field) || row.status !== 'aplicar') continue
        row.status = 'editado_a_mao'
        row.note = MANUAL_EDIT_NOTE
        delete patch[row.field]
      }
    }
    for (const pair of FIELD_PAIRS) {
      const pairRows = rows.filter((row) => pair.includes(row.field))
      if (!pairRows.some((row) => row.note === FIRST_CONTACT_NOTE)) continue
      for (const row of pairRows) {
        if (row.status !== 'aplicar' || Object.prototype.hasOwnProperty.call(baseline, row.field)) continue
        row.status = 'editado_a_mao'
        row.note = FIRST_CONTACT_NOTE
        delete patch[row.field]
      }
    }
    for (const row of rows) if (row.note === FIRST_CONTACT_NOTE) baselineAdds[row.field] = row.after
  }

  return { rows, patch, baseline: baselineAdds }
}

// Teto do log: 20 grupos (ordem cronologica; corta os mais antigos) x 20 linhas por grupo (idem).
export function capGroups(groups) {
  return groups.slice(-INTEGRATION_MAX_GROUPS).map((group) => ({
    ...group,
    rows: (Array.isArray(group?.rows) ? group.rows : []).slice(-INTEGRATION_MAX_ROWS),
  }))
}

function rowSignature(row) {
  return [row.field, row.before, row.after, row.status].join('\u0001')
}

// Transacional. `values` = saida de `fupHubProcessValues` para este processo; `at` = 'YYYY-MM-DD HH:mm:ss' (Brasilia; 'HH:mm'
// continua aceito). `lastAt` ganha segundos para a trava do "visto" (`seenUpTo == lastAt` nas rules) separar gravacoes do mesmo
// minuto. Limite residual: duas gravacoes no MESMO segundo ainda colidem.
// -> { outcome, changes, notApplied }
//   outcome  'aplicado' | 'sombra' | 'sem_mudanca' | 'processo_inexistente' | 'fonte_inelegivel'
//   changes  linhas do grupo gravadas como aplicadas (modo aplicar) ou previstas (modo sombra);
//   notApplied  linhas "editado a mao" gravadas no log.
export async function applyIntegrationChanges({
  db,
  sourceId,
  processId,
  values,
  at,
  mode = 'sombra',
  protectFirstContact = true,
  serverTimestamp = () => FieldValue.serverTimestamp(),
} = {}) {
  if (!db || typeof db.runTransaction !== 'function') throw new Error('db_invalido')
  if (!INTEGRATION_APPLY_MODES.includes(mode)) throw new Error('modo_invalido')
  const source = getIntegrationSource(sourceId)
  if (!source) throw new Error('fonte_desconhecida')
  if (typeof processId !== 'string' || processId === '') throw new Error('processo_invalido')
  if (typeof at !== 'string' || !AT_PATTERN.test(at) || !isValidIsoDate(at.slice(0, 10))) throw new Error('data_invalida')

  const processRef = db.collection('processes').doc(processId)
  const updateRef = db.collection(INTEGRATION_UPDATES_COLLECTION).doc(processId)

  return db.runTransaction(async (transaction) => {
    const processSnapshot = await transaction.get(processRef)
    if (!processSnapshot.exists) return { outcome: 'processo_inexistente', changes: 0, notApplied: 0 }
    const process = processSnapshot.data() ?? {}
    if (!isSourceEligible(source, process)) return { outcome: 'fonte_inelegivel', changes: 0, notApplied: 0 }

    const updateSnapshot = await transaction.get(updateRef)
    const existing = updateSnapshot.exists ? updateSnapshot.data() ?? {} : {}
    const groups = Array.isArray(existing.groups) ? existing.groups : []
    const lastApplied = isRecord(existing.lastApplied) ? existing.lastApplied : {}

    const applying = mode === 'aplicar'
    // Primeiro contato (campo sem base em `lastApplied`) so' protege em 'aplicar'; a sombra segue identica (so' log).
    const { rows: diffRows, baseline } = diffProcessFields(process, values, {
      lastApplied,
      protectFirstContact: applying && protectFirstContact,
    })
    const baselineAdded = Object.keys(baseline).length > 0
    const statused = diffRows.map((row) => ({
      ...row,
      status: row.status === 'editado_a_mao' ? 'editado_a_mao' : applying ? 'aplicado' : 'sombra',
    }))

    // Em 'sombra' (nada e' gravado no processo) e nas linhas "editado a mao" o diff nao some sozinho. Por isso o doc
    // guarda `diffSignatures[source]` = assinaturas de TODAS as linhas pendentes (nao aplicadas) do diff da rodada
    // anterior: so' vira linha de log o que NAO estava la'. Rodada de diff identico ao anterior (ou vazio) nao grava
    // grupo nem mexe em `pending`. Linhas 'aplicado' nunca se repetem (o processo muda).
    const previousSignatures = new Set(
      Array.isArray(existing.diffSignatures?.[source.id]) ? existing.diffSignatures[source.id] : []
    )
    const pendingSignatures = statused.filter((row) => row.status !== 'aplicado').map(rowSignature).sort()
    const newRows = statused.filter((row) => row.status === 'aplicado' || !previousSignatures.has(rowSignature(row)))

    if (newRows.length === 0) {
      // Sem linha nova: se o conjunto pendente encolheu, so' atualiza a base de comparacao (sem grupo, sem pending).
      const unchanged =
        pendingSignatures.length === previousSignatures.size && pendingSignatures.every((sig) => previousSignatures.has(sig))
      if (baselineAdded) {
        // So' a base (`lastApplied`) e as assinaturas: nao toca `processes` (nem updatedAt/updatedBy*), nao cria grupo e nao
        // mexe em `pending`/`lastAt`. Doc inexistente nasce "em dia" (sem aviso).
        transaction.set(updateRef, {
          processId,
          pending: false,
          lastAt: '',
          seenUpTo: '',
          seenAt: null,
          seenById: '',
          seenByName: '',
          sources: [],
          groups: [],
          ...existing,
          lastApplied: { ...lastApplied, ...baseline },
          diffSignatures: { ...(isRecord(existing.diffSignatures) ? existing.diffSignatures : {}), [source.id]: pendingSignatures },
        })
      } else if (!unchanged) {
        transaction.set(updateRef, {
          ...existing,
          diffSignatures: { ...(isRecord(existing.diffSignatures) ? existing.diffSignatures : {}), [source.id]: pendingSignatures },
        })
      }
      return { outcome: 'sem_mudanca', changes: 0, notApplied: 0 }
    }

    const appliedRows = newRows.filter((row) => row.status === 'aplicado')
    const changes = newRows.filter((row) => row.status !== 'editado_a_mao').length
    const notApplied = newRows.length - changes
    const group = { source: source.id, at, mode, rows: newRows }
    const nextLastApplied = { ...lastApplied, ...baseline }
    for (const row of appliedRows) nextLastApplied[row.field] = row.after

    // Mesma convencao do save humano (`ProcessesPage`): o Portal le `etaOriginal ?? eta`; se a ETA muda e o processo ainda
    // nao guardou o original, guarda o ETA anterior. So' quando a ETA foi de fato APLICADA (nunca em sombra, nem no
    // primeiro contato mantido) e nunca sobrescreve um `etaOriginal` ja preenchido. Nao entra em `lastApplied`.
    const etaRow = appliedRows.find((row) => row.field === 'eta')
    const fillEtaOriginal =
      etaRow !== undefined && cleanCell(process.etaOriginal) === '' && etaRow.before !== '' && etaRow.before !== etaRow.after

    if (appliedRows.length > 0) {
      transaction.update(processRef, {
        ...Object.fromEntries(appliedRows.map((row) => [row.field, row.after])),
        ...(fillEtaOriginal ? { etaOriginal: etaRow.before } : {}),
        updatedById: `${INTEGRATION_ACTOR_PREFIX}${source.id}`,
        updatedByName: source.short,
        updatedAt: serverTimestamp(),
      })
    }

    const sources = Array.isArray(existing.sources) ? existing.sources.filter((id) => id !== source.id) : []
    transaction.set(updateRef, {
      ...existing,
      processId,
      pending: true,
      lastAt: at,
      seenUpTo: existing.seenUpTo ?? '',
      seenAt: existing.seenAt ?? null,
      seenById: existing.seenById ?? '',
      seenByName: existing.seenByName ?? '',
      sources: [...sources, source.id],
      groups: capGroups([...groups, group]),
      lastApplied: nextLastApplied,
      diffSignatures: { ...(isRecord(existing.diffSignatures) ? existing.diffSignatures : {}), [source.id]: pendingSignatures },
    })

    return { outcome: applying ? 'aplicado' : 'sombra', changes, notApplied }
  })
}
