import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import type { CookieOptions } from 'express'
import { env, isProd } from '../config/env.js'
import { col, COLLECTIONS } from '../db/mongo.js'

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>

// ---------- Contraseñas: scrypt con sal ----------

export async function hashPassword(password: string) {
  const salt = randomBytes(16)
  const hash = await scrypt(password, salt, 64)
  return `scrypt:${salt.toString('base64')}:${hash.toString('base64')}`
}

export async function verifyPassword(password: string, stored: string) {
  const [kind, saltB64, hashB64] = stored.split(':')
  if (kind !== 'scrypt' || !saltB64 || !hashB64) return false
  const expected = Buffer.from(hashB64, 'base64')
  const got = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length)
  return timingSafeEqual(got, expected)
}

/** Para no revelar si un email existe: si no existe, igual tardamos lo mismo. */
const DUMMY_HASH = 'scrypt:AAAAAAAAAAAAAAAAAAAAAA==:' + Buffer.alloc(64).toString('base64')
export const verifyAgainstDummy = (password: string) => verifyPassword(password, DUMMY_HASH)

// ---------- Sesiones: guardadas en la base (se pueden cerrar desde el servidor) ----------

export const SESSION_COOKIE = 'le_session'
/** 30 días: la tablet de la cocina y la compu de la caja quedan logueadas. */
const SESSION_DAYS = 30

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

/** Crea una sesión. En la base queda solo el hash del token (si roban la base, no sirve). */
export async function createSession(userId: string, meta: { ip?: string; userAgent?: string }) {
  const token = randomBytes(32).toString('base64url')
  const now = Date.now()
  await col(COLLECTIONS.sessions).insertOne({
    _id: hashToken(token),
    userId,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + SESSION_DAYS * 86400_000),
    ip: meta.ip?.slice(0, 64) ?? null,
    userAgent: meta.userAgent?.slice(0, 200) ?? null,
  })
  return token
}

/** `demo`: cuenta de prueba; ve todo pero no puede cambiar nada hasta crear su cuenta. */
export type AuthUser = { id: string; email: string; name: string; role: 'admin'; demo: boolean }

/** Cuenta de prueba (`mustChange` es el nombre viejo del mismo campo). */
export const isDemoUser = (u: { [key: string]: unknown }) => !!(u.demo || u.mustChange)

export async function userFromToken(token: string | undefined): Promise<AuthUser | null> {
  if (!token || token.length > 100) return null
  const s = await col(COLLECTIONS.sessions).findOne({ _id: hashToken(token) })
  if (!s || new Date(s.expiresAt).getTime() < Date.now()) return null
  const u = await col(COLLECTIONS.users).findOne({ _id: s.userId })
  if (!u || u.disabled) return null
  return { id: u._id, email: u.email, name: u.name ?? '', role: 'admin', demo: isDemoUser(u) }
}

export async function destroySession(token: string | undefined) {
  if (token) await col(COLLECTIONS.sessions).deleteOne({ _id: hashToken(token) })
}

/** Cierra todas las sesiones del usuario (en todos los dispositivos). */
export async function destroyAllSessions(userId: string) {
  await col(COLLECTIONS.sessions).deleteMany({ userId })
}

export function sessionCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    // En producción front y API están en subdominios del mismo dominio: SameSite=Lax alcanza
    // y además frena CSRF desde otros sitios.
    sameSite: 'lax',
    secure: isProd,
    path: '/',
    maxAge: SESSION_DAYS * 86400_000,
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
  }
}
