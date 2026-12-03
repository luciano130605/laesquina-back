import type { NextFunction, Request, Response } from 'express'
import { SESSION_COOKIE, userFromToken, type AuthUser } from '../lib/auth.js'
import { HttpError } from '../lib/errors.js'

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser
  }
}

/** Lee la sesión (si hay) y la deja en `req.user`. */
export async function loadUser(req: Request, _res: Response, next: NextFunction) {
  try {
    const u = await userFromToken(req.cookies?.[SESSION_COOKIE])
    if (u) req.user = u
    next()
  } catch (e) {
    next(e)
  }
}

/** Rutas del panel, la caja y la cocina. */
export function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, 'Tenés que iniciar sesión'))
  if (req.user.role !== 'admin') return next(new HttpError(403, 'No tenés permiso para esto'))
  if (req.user.mustChange) return next(new HttpError(403, 'Primero cambiá el correo y la contraseña'))
  next()
}
