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
  // Cuenta de prueba: puede mirar todo, pero cualquier cambio pide crear la cuenta.
  if (req.user.demo && req.method !== 'GET') return next(new HttpError(403, 'Estás en modo prueba: creá tu cuenta para hacer cambios.', 'demo'))
  next()
}
