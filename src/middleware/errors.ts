import type { NextFunction, Request, Response } from 'express'
import { ZodError } from 'zod'
import { HttpError } from '../lib/errors.js'
import { logger } from '../lib/logger.js'

export function notFoundHandler(_req: Request, res: Response) {
  res.status(404).json({ error: 'No existe esa ruta' })
}

/** Todos los errores terminan acá: al usuario le llega un mensaje claro, nunca detalles internos. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ZodError) {
    const first = err.issues[0]
    return res.status(400).json({ error: first?.message || 'Datos inválidos' })
  }
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) })
  // JSON mal formado o cuerpo demasiado grande (de express.json()).
  const status = (err as { status?: number; type?: string })?.status
  if (status === 413) return res.status(413).json({ error: 'El contenido es demasiado grande' })
  if (status === 400) return res.status(400).json({ error: 'Pedido mal formado' })
  logger.error({ err, method: req.method, url: req.originalUrl }, 'Error no controlado')
  res.status(500).json({ error: 'Algo salió mal en el servidor. Probá de nuevo.' })
}
