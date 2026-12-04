import cors from 'cors'
import type { NextFunction, Request, Response } from 'express'
import { rateLimit } from 'express-rate-limit'
import helmet from 'helmet'
import { isAllowedOrigin } from '../config/env.js'
import { HttpError } from '../lib/errors.js'

/** Cabeceras de seguridad. La API solo devuelve JSON (y el logo), así que la CSP es mínima. */
export const securityHeaders = helmet({
  contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
  // El logo se muestra desde el front (otro subdominio).
  crossOriginResourcePolicy: { policy: 'same-site' },
})

/** CORS: solo el front puede llamar a la API con la cookie de sesión. */
export const corsMiddleware = cors({
  origin(origin, cb) {
    // Sin Origin: curl, el webhook de Mercado Pago, health checks. No llevan cookie de un navegador.
    if (!origin || isAllowedOrigin(origin)) return cb(null, true)
    cb(null, false)
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  allowedHeaders: ['content-type'],
  maxAge: 600,
})

/**
 * Defensa extra contra CSRF: los cambios (POST/PUT/PATCH/DELETE) que vienen de un
 * navegador tienen que venir del front. Los webhooks no mandan Origin.
 */
export function requireTrustedOrigin(req: Request, _res: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next()
  const origin = req.get('origin')
  if (origin && !isAllowedOrigin(origin)) return next(new HttpError(403, 'Origen no permitido'))
  next()
}

/** Solo JSON en el cuerpo de los cambios (los formularios HTML de otros sitios no pueden mandar JSON). */
export function requireJson(req: Request, _res: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS', 'DELETE'].includes(req.method)) return next()
  if (!req.is('application/json') && Number(req.get('content-length') ?? 0) > 0) return next(new HttpError(415, 'Se espera JSON'))
  next()
}

const message = (msg: string) => ({ error: msg })

/** Límite general por IP. */
export const generalLimiter = rateLimit({
  windowMs: 60_000,
  limit: 600,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: message('Demasiados pedidos seguidos. Esperá un momento.'),
})

/** PIN del panel y la caja: pocos intentos (son 4 números). */
export const pinLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: message('Demasiados intentos. Probá de nuevo en 15 minutos.'),
})

/** Login: pocos intentos (contra ataques de fuerza bruta). */
export const loginLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: message('Demasiados intentos. Probá de nuevo en 15 minutos.'),
})

/** Códigos por mail: pocos por IP (cada uno manda un mail). */
export const codeLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 8,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: message('Pediste muchos códigos. Probá de nuevo en 15 minutos.'),
})

/** Crear pedidos y grupos desde el celular (sin login). */
export const orderLimiter = rateLimit({
  windowMs: 10 * 60_000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: message('Hiciste muchos pedidos seguidos. Esperá unos minutos o pedí en la caja.'),
})

/** Sumarse a un grupo: en una oficina se suman todos desde la misma red (misma IP). */
export const groupJoinLimiter = rateLimit({
  windowMs: 10 * 60_000,
  limit: 60,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: message('Demasiados intentos seguidos. Esperá unos minutos.'),
})
