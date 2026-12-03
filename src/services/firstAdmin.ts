import { randomUUID } from 'node:crypto'
import { env } from '../config/env.js'
import { col, COLLECTIONS } from '../db/mongo.js'
import { hashPassword } from '../lib/auth.js'
import { logger } from '../lib/logger.js'

/**
 * Si todavía no hay ninguna cuenta, crea la primera con los datos de prueba
 * (FIRST_ADMIN_EMAIL / FIRST_ADMIN_PASSWORD). Es temporal: al entrar por primera vez el dueño
 * elige su correo y contraseña desde el front, así nadie tiene que tocar la consola.
 */
export async function ensureFirstAdmin() {
  if ((await col(COLLECTIONS.users).countDocuments({})) > 0) return false
  await col(COLLECTIONS.users).insertOne({
    _id: randomUUID(),
    email: env.FIRST_ADMIN_EMAIL,
    name: 'Administrador',
    passwordHash: await hashPassword(env.FIRST_ADMIN_PASSWORD),
    mustChange: true,
    createdAt: new Date().toISOString(),
  })
  logger.info({ email: env.FIRST_ADMIN_EMAIL }, 'Se creó la cuenta inicial (temporal)')
  return true
}
