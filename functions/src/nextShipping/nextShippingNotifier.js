// Aviso aos admins quando a Next Shipping propoe atualizacao de processo. UM aviso por admin por rodada (digest):
// 1 processo -> aviso do processo (abre o processo); 2 ou mais -> resumo "N processos" (sem processo; abre a fila).
// Separado do `index.js` para que o arquivo de entrada exporte so' funcoes do Firebase.

import { buildProcessLabel, createNotifications, listActiveAdminUsers } from '../core/shared.js'
import { describeChanges } from './nextShippingMapping.js'

export const NEXT_SHIPPING_NOTIFICATION_TYPE = 'next_shipping_update'
export const NEXT_SHIPPING_DIGEST_MAX_LABELS = 5

// Avisa todos os admins ativos. Sem destinatario nao e' falha (devolve 0).
export function createNextShippingNotifier({
  listAdmins = listActiveAdminUsers,
  notify = createNotifications,
  labelFor = buildProcessLabel,
} = {}) {
  function buildContent(items) {
    if (items.length === 1) {
      const [{ processId, candidate, changes }] = items
      return {
        processId,
        title: `Next Shipping: atualização em ${labelFor(candidate)}`,
        body: describeChanges(changes).join('; '),
      }
    }
    const labels = items.slice(0, NEXT_SHIPPING_DIGEST_MAX_LABELS).map(({ candidate }) => labelFor(candidate))
    const rest = items.length - labels.length
    return {
      processId: '',
      title: `Next Shipping: ${items.length} processos com atualização`,
      body: `${labels.join('; ')}${rest > 0 ? ` e mais ${rest}` : ''}. Abra cada processo para aplicar ou ignorar.`,
    }
  }

  return {
    // `items` = [{ processId, candidate, changes }]. Devolve quantos avisos foram criados (1 por admin ativo).
    async notifyDigest({ items }) {
      if (!Array.isArray(items) || items.length === 0) return 0
      const admins = await listAdmins()
      const content = buildContent(items)
      const entries = admins.map((admin) => ({
        recipientUserId: admin.id,
        actorUserId: '',
        actorName: 'Next Shipping',
        type: NEXT_SHIPPING_NOTIFICATION_TYPE,
        processId: content.processId,
        title: content.title,
        body: content.body,
        targetTab: 'general',
      }))
      if (entries.length > 0) await notify(entries)
      return entries.length
    },
  }
}
