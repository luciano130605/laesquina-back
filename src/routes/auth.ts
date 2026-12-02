import { Router } from 'express'
import { createSession, destroySession, SESSION_COOKIE, sessionCookieOptions, verifyAgainstDummy, verifyPassword } from '../lib/auth.js'
import { col, COLLECTIONS } from '../db/mongo.js'
import { HttpError } from '../lib/errors.js'
import { loginLimiter } from '../middleware/security.js'
import { loginSchema } from './schemas.js'

/**
 * Sesión del panel. No hay registro: las cuentas se crean con `npm run create-admin`.
 */
export const authRouter = Router()

authRouter.get('/me', (req, res) => {
  res.json(req.user ? { email: req.user.email, name: req.user.name } : null)
})

authRouter.post('/login', loginLimiter, async (req, res) => {
  const { email, password } = loginSchema.parse(req.body)
  const u = await col(COLLECTIONS.users).findOne({ email })
  // Mismo tiempo de respuesta exista o no el email.
  const ok = u && !u.disabled ? await verifyPassword(password, u.passwordHash) : await verifyAgainstDummy(password).then(() => false)
  if (!ok || !u) throw new HttpError(401, 'Email o contraseña incorrectos')
  // Si ya había una sesión en este navegador, la cerramos (evita fijación de sesión).
  await destroySession(req.cookies?.[SESSION_COOKIE])
  const token = await createSession(u._id, { ip: req.ip, userAgent: req.get('user-agent') })
  await col(COLLECTIONS.users).updateOne({ _id: u._id }, { $set: { lastLoginAt: new Date().toISOString() } })
  res.cookie(SESSION_COOKIE, token, sessionCookieOptions())
  res.json({ email: u.email, name: u.name ?? '' })
})

authRouter.post('/logout', async (req, res) => {
  await destroySession(req.cookies?.[SESSION_COOKIE])
  const { maxAge: _m, ...opts } = sessionCookieOptions()
  res.clearCookie(SESSION_COOKIE, opts)
  res.json({ ok: true })
})
