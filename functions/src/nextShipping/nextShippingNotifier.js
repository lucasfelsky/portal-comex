// Aviso aos admins quando a Next Shipping propoe uma atualizacao de processo. Separado do `index.js` para que o
// arquivo de entrada exporte so' funcoes do Firebase.

import { buildProcessLabel, createNotifications, listActiveAdminUsers } from '../core/shared.js'
import { describeChanges } from './nextShippingMapping.js'

export const NEXT_SHIPPING_NOTIFICATION_TYPE = 'next_shipping_update'

// Avisa todos os admins ativos. Sem destinatario nao e' falha (devolve 0).
export function createNextShippingNotifier({
  listAdmins = listActiveAdminUsers,
  notify = createNotifications,
  labelFor = buildProcessLabel,
} = {}) {
  return {
    async notifyProposal({ processId, candidate, changes }) {
      const admins = await listAdmins()
      const entries = admins.map((admin) => ({
        recipientUserId: admin.id,
        actorUserId: '',
        actorName: 'Next Shipping',
        type: NEXT_SHIPPING_NOTIFICATION_TYPE,
        processId,
        title: `Next Shipping: atualização em ${labelFor(candidate)}`,
        body: describeChanges(changes).join('; '),
        targetTab: 'general',
      }))
      if (entries.length > 0) await notify(entries)
      return entries.length
    },
  }
}
