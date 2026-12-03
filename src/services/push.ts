import { generateVAPIDKeys, sendNotification, type PushSubscription } from 'web-push'
import { env } from '../config/env.js'
import { col, COLLECTIONS } from '../db/mongo.js'
import { logger } from '../lib/logger.js'
import type { PushSubscriptionJSON } from '../shared/types.js'

/**
 * Notificaciones push (Web Push) para avisarle al cliente que su pedido está listo,
 * aunque tenga la pantalla apagada. Las claves VAPID van en variables de entorno
 * (se generan con `npm run vapid`). Sin claves, todo sigue andando sin push.
 */

export type PushPayload = { title: string; body: string; url: string; tag: string; vibrate?: boolean; silent?: boolean }

let keys: { publicKey: string; privateKey: string } | null = null

/**
 * Claves VAPID: las de las variables de entorno, o si no hay, unas que se generan una sola vez
 * y quedan guardadas en la base. Así los avisos andan sin configurar nada (también en localhost).
 */
export async function initPush() {
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) {
    keys = { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY }
    return
  }
  const saved = await col(COLLECTIONS.settings).findOne({ _id: 'vapid' })
  if (saved?.publicKey && saved?.privateKey) {
    keys = { publicKey: saved.publicKey, privateKey: saved.privateKey }
    return
  }
  const k = generateVAPIDKeys()
  await col(COLLECTIONS.settings).updateOne({ _id: 'vapid' }, { $set: { publicKey: k.publicKey, privateKey: k.privateKey } }, { upsert: true })
  keys = k
}

export const pushReady = () => !!keys
export const publicVapidKey = () => keys?.publicKey ?? null

/** Manda la notificación. Devuelve las suscripciones que ya no sirven, para borrarlas. Nunca tira error. */
export async function sendPush(subs: PushSubscriptionJSON[], payload: PushPayload): Promise<string[]> {
  if (!subs.length || !keys) return []
  const gone: string[] = []
  const options = {
    vapidDetails: { subject: env.VAPID_SUBJECT, publicKey: keys.publicKey, privateKey: keys.privateKey },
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
