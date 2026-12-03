import { randomUUID } from 'node:crypto'
import { env } from '../config/env.js'
import { col, COLLECTIONS } from '../db/mongo.js'
import { hashPassword, verifyPassword } from '../lib/auth.js'
import { logger } from '../lib/logger.js'

/**
 * Cuenta de prueba (FIRST_ADMIN_EMAIL / FIRST_ADMIN_PASSWORD). Mientras no exista una cuenta real:
 * - si no hay ninguna cuenta, la crea;
 * - si ya hay una de prueba con otros datos (ej. una versión anterior), la deja con estos.
 * Con ella se puede ver todo; para cambiar algo, abrir el local o tener el QR hay que crear
 * la cuenta real desde el front. Devuelve true si creó o acomodó la cuenta.
 */
export async function ensureFirstAdmin() {
  const real = await col(COLLECTIONS.users).countDocuments({ demo: { $ne: true }, mustChange: { $ne: true } })
  if (real > 0) return false
  const existing = await col(COLLECTIONS.users).findOne({})
  if (!existing) {
    await col(COLLECTIONS.users).insertOne({
      _id: randomUUID(),
      email: env.FIRST_ADMIN_EMAIL,
      name: 'Prueba',
      passwordHash: await hashPassword(env.FIRST_ADMIN_PASSWORD),
      demo: true,
      createdAt: new Date().toISOString(),
    })
    logger.info({ email: env.FIRST_ADMIN_EMAIL }, 'Se creó la cuenta de prueba')
    return true
  }
  const sameData = existing.email === env.FIRST_ADMIN_EMAIL && existing.demo === true &&
    (await verifyPassword(env.FIRST_ADMIN_PASSWORD, existing.passwordHash))
  if (sameData) return false
  await col(COLLECTIONS.users).deleteMany({ _id: { $ne: existing._id } })
  await col(COLLECTIONS.users).updateOne(
    { _id: existing._id },
    { $set: { email: env.FIRST_ADMIN_EMAIL, passwordHash: await hashPassword(env.FIRST_ADMIN_PASSWORD), demo: true, mustChange: false } },
  )
  await col(COLLECTIONS.sessions).deleteMany({ userId: existing._id })
  logger.info({ email: env.FIRST_ADMIN_EMAIL }, 'Se actualizó la cuenta de prueba')
  return true
}
