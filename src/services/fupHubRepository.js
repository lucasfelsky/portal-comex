// Leitura da FUP pelo ADMB Hub - servico do cliente (SO' admin: as 4 colecoes `erpFup*` sao legiveis so' por
// admin e ninguem grava pelo cliente; quem grava sao as Cloud Functions).
//
// - `storeFupPlanilhaRows`: manda as linhas LIDAS da planilha do DBCorp para a callable `storeFupPlanilhaRows`,
//   que guarda a ultima planilha por item (traz o STATUS manual, que o Hub nao tem). So' as chaves canonicas
//   saem daqui; qualquer coluna financeira ou desconhecida nem chega ao servidor.
// Sem Firebase configurado nada e' enviado (sem seed local: o dado so' existe no servidor).

import { getCallable, isFirebaseConfigured } from '../lib/firebase'
import { FUP_CANONICAL_KEYS } from '../features/erp/fupSourcePrecedence'

export const FUP_PLANILHA_CALLABLE_TIMEOUT_MS = 130000

const pad2 = (value) => String(value).padStart(2, '0')

// Hora LOCAL (Brasilia para o COMEX) como texto 'YYYY-MM-DD HH:mm:ss': getters locais, nunca toISOString().
export function formatLocalAsOf(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
}

function newImportId() {
  const uuid = globalThis.crypto?.randomUUID?.()
  if (typeof uuid === 'string' && uuid !== '') return uuid
  return `imp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

// Linhas da planilha -> so' as chaves canonicas (sem `rowNumber`, sem financeiro) e so' valores simples.
export function pickFupPlanilhaRows(rows) {
  const picked = []
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue
    const next = {}
    for (const key of FUP_CANONICAL_KEYS) {
      const value = row[key]
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') next[key] = value
    }
    picked.push(next)
  }
  return picked
}

// -> { stored, inactivated, discardedInvalid, duplicates } | null (sem Firebase ou sem linhas).
// Lanca o erro da callable; quem chama decide (a gravacao da referencia nao depende disto).
export async function storeFupPlanilhaRows(rows, { now = new Date() } = {}) {
  if (!isFirebaseConfigured) return null
  const picked = pickFupPlanilhaRows(rows)
  if (picked.length === 0) return null
  const callable = await getCallable('storeFupPlanilhaRows', { timeout: FUP_PLANILHA_CALLABLE_TIMEOUT_MS })
  if (!callable) return null
  const response = await callable({ importId: newImportId(), asOf: formatLocalAsOf(now), rows: picked })
  return response?.data ?? null
}
