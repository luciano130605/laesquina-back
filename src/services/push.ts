import { sendNotification, type PushSubscription } from 'web-push'
import { env, pushEnabled } from '../config/env.js'
import { logger } from '../lib/logger.js'
import type { PushSubscriptionJSON } from '../shared/types.js'

/**
 * Notificaciones push (Web Push) para avisarle al cliente que su pedido está listo,
 * aunque tenga la pantalla apagada. Las claves VAPID van en variables de entorno
 * (se generan con `npm run vapid`). Sin claves, todo sigue andando sin push.
 */

export type PushPayload = { title: string; body: string; url: string; tag: string; vibrate?: boolean; silent?: boolean }

export const publicVapidKey = () => (pushEnabled() ? env.VAPID_PUBLIC_KEY : null)

/** Manda la notificación. Devuelve las suscripciones que ya no sirven, para borrarlas. Nunca tira error. */
export async function sendPush(subs: PushSubscriptionJSON[], payload: PushPayload): Promise<string[]> {
  if (!subs.length || !pushEnabled()) return []
  const gone: string[] = []
  const options = {
    vapidDetails: { subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY },
    TTL: 60 * 30,
    urgency: 'high' as const,
    timeout: 4000,
  }
  await Promise.allSettled(
    subs.map((s) =>
      sendNotification(s as PushSubscription, JSON.stringify(payload), options).catch((e: { statusCode?: number }) => {
        if (e?.statusCode === 404 || e?.statusCode === 410) gone.push(s.endpoint)
        else logger.warn({ status: e?.statusCode }, 'No se pudo mandar el push')
      }),
    ),
  )
  return gone
}
