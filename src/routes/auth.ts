import { Router } from 'express'
import { createSession, destroyAllSessions, destroySession, hashPassword, SESSION_COOKIE, sessionCookieOptions, verifyAgainstDummy, verifyPassword } from '../lib/auth.js'
import { col, COLLECTIONS } from '../db/mongo.js'
import { HttpError } from '../lib/errors.js'
import { loginLimiter } from '../middleware/security.js'
import { credentialsSchema, loginSchema } from './schemas.js'

/**
 * Sesión del panel. No hay registro: las cuentas se crean con `npm run create-admin`.
 */
export const authRouter = Router()

authRouter.get('/me', (req, res) => {
  res.json(req.user ? { email: req.user.email, name: req.user.name, mustChange: req.user.mustChange } : null)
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
  res.json({ email: u.email, name: u.name ?? '', mustChange: !!u.mustChange })
})

/**
 * Cambia correo y contraseña de la cuenta logueada. Obligatorio la primera vez para las
 * cuentas temporales (`mustChange`). Cierra todas las sesiones de la cuenta (también esta):
 * el front vuelve al login para entrar con los datos nuevos.
 */
authRouter.post('/credentials', loginLimiter, async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Tenés que iniciar sesión')
  const { currentPassword, email, password } = credentialsSchema.parse(req.body)
  const u = await col(COLLECTIONS.users).findOne({ _id: req.user.id })
  if (!u || !(await verifyPassword(currentPassword, u.passwordHash))) throw new HttpError(400, 'La contraseña actual no es correcta')
  if (password === currentPassword) throw new HttpError(400, 'La contraseña nueva tiene que ser distinta a la actual')
  if (u.mustChange && email === u.email) throw new HttpError(400, 'Elegí un correo propio, distinto al temporal')
  const taken = await col(COLLECTIONS.users).findOne({ email, _id: { $ne: u._id } })
  if (taken) throw new HttpError(409, 'Ese correo ya está en uso')
  await col(COLLECTIONS.users).updateOne(
    { _id: u._id },
    { $set: { email, passwordHash: await hashPassword(password), mustChange: false, credentialsChangedAt: new Date().toISOString() } },
  )
  await destroyAllSessions(u._id)
  const { maxAge: _m, ...opts } = sessionCookieOptions()
  res.clearCookie(SESSION_COOKIE, opts)
  res.json({ email })
})

authRouter.post('/logout', async (req, res) => {
  await destroySession(req.cookies?.[SESSION_COOKIE])
  const { maxAge: _m, ...opts } = sessionCookieOptions()
  res.clearCookie(SESSION_COOKIE, opts)
  res.json({ ok: true })
})
