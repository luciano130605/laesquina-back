import { Router } from 'express'
import { createSession, isDemoUser, destroyAllSessions, destroySession, hashPassword, SESSION_COOKIE, sessionCookieOptions, verifyAgainstDummy, verifyPassword } from '../lib/auth.js'
import { col, COLLECTIONS } from '../db/mongo.js'
import { HttpError } from '../lib/errors.js'
import { loginLimiter, pinLimiter } from '../middleware/security.js'
import { checkPin, setPins } from '../services/pins.js'
import { credentialsSchema, loginSchema, pinCheckSchema } from './schemas.js'

/**
 * Sesión del panel. No hay registro: las cuentas se crean con `npm run create-admin`.
 */
export const authRouter = Router()

authRouter.get('/me', (req, res) => {
  res.json(req.user ? { email: req.user.email, name: req.user.name, demo: req.user.demo } : null)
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
  res.json({ email: u.email, name: u.name ?? '', demo: isDemoUser(u) })
})

/**
 * Cambia correo y contraseña de la cuenta logueada. Obligatorio la primera vez para las
 * cuentas de prueba (`demo`): así se crea la cuenta real. Cierra todas las sesiones de la cuenta (también esta):
 * el front vuelve al login para entrar con los datos nuevos.
 */
authRouter.post('/credentials', loginLimiter, async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Tenés que iniciar sesión')
  const { currentPassword, email, password, adminPin, cajaPin } = credentialsSchema.parse(req.body)
  const u = await col(COLLECTIONS.users).findOne({ _id: req.user.id })
  if (!u) throw new HttpError(401, 'Tenés que iniciar sesión')
  // La cuenta de prueba crea su cuenta real sin poner la contraseña de prueba; las demás, sí.
  if (!isDemoUser(u)) {
    if (!currentPassword || !(await verifyPassword(currentPassword, u.passwordHash))) throw new HttpError(400, 'La contraseña actual no es correcta')
    if (password === currentPassword) throw new HttpError(400, 'La contraseña nueva tiene que ser distinta a la actual')
  }
  if (isDemoUser(u) && email === u.email) throw new HttpError(400, 'Elegí tu correo, distinto al de la cuenta de prueba')
  if (isDemoUser(u) && (!adminPin || !cajaPin)) throw new HttpError(400, 'Elegí el PIN del panel y el de la caja')
  const taken = await col(COLLECTIONS.users).findOne({ email, _id: { $ne: u._id } })
  if (taken) throw new HttpError(409, 'Ese correo ya está en uso')
  await col(COLLECTIONS.users).updateOne(
    { _id: u._id },
    { $set: { email, passwordHash: await hashPassword(password), demo: false, mustChange: false, credentialsChangedAt: new Date().toISOString() } },
  )
  if (adminPin || cajaPin) await setPins({ admin: adminPin, caja: cajaPin })
  await destroyAllSessions(u._id)
  const { maxAge: _m, ...opts } = sessionCookieOptions()
  res.clearCookie(SESSION_COOKIE, opts)
  res.json({ email })
})

/** PIN para entrar al panel o a la caja (en el dispositivo ya logueado). */
authRouter.post('/pin', pinLimiter, async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Tenés que iniciar sesión')
  const { area, pin } = pinCheckSchema.parse(req.body)
  if (!(await checkPin(area, pin))) throw new HttpError(400, 'PIN incorrecto')
  res.json({ ok: true })
})

authRouter.post('/logout', async (req, res) => {
  await destroySession(req.cookies?.[SESSION_COOKIE])
  const { maxAge: _m, ...opts } = sessionCookieOptions()
  res.clearCookie(SESSION_COOKIE, opts)
  res.json({ ok: true })
})
