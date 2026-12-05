import cookieParser from 'cookie-parser'
import express from 'express'
import { pinoHttp } from 'pino-http'
import { isProd } from './config/env.js'
import { getDb } from './db/mongo.js'
import { logger } from './lib/logger.js'
import { loadCustomer, loadUser } from './middleware/auth.js'
import { errorHandler, notFoundHandler } from './middleware/errors.js'
import { corsMiddleware, generalLimiter, requireJson, requireTrustedOrigin, securityHeaders } from './middleware/security.js'
import { liveCount } from './realtime/hub.js'
import { adminRouter } from './routes/admin.js'
import { authRouter } from './routes/auth.js'
import { clienteRouter } from './routes/cliente.js'
import { publicRouter } from './routes/public.js'
import { webhooksRouter } from './routes/webhooks.js'
import { compressJson } from './middleware/compress.js'

export function createApp() {
  const app = express()

  // Railway (y cualquier proxy delante) manda la IP real en X-Forwarded-For.
  app.set('trust proxy', 1)
  app.disable('x-powered-by')

  app.use(securityHeaders)
  app.use(corsMiddleware)
  app.use(compressJson)
  if (process.env.NODE_ENV !== 'test') app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === '/health' } }))

  // Salud (para Railway): no pasa por límites ni sesión.
  app.get('/health', async (_req, res) => {
    let db = 'ok'
    try {
      await getDb().command?.({ ping: 1 })
    } catch {
      db = 'error'
    }
    res.status(db === 'ok' ? 200 : 503).json({ ok: db === 'ok', db, sockets: liveCount() })
  })

  app.use(generalLimiter)
  app.use(express.json({ limit: '2mb' }))
  app.use(cookieParser())
  app.use(requireTrustedOrigin)
  app.use(requireJson)
  app.use(loadUser)
  app.use(loadCustomer)

  app.use('/auth', authRouter)
  app.use('/public', publicRouter)
  app.use('/cliente', clienteRouter)
  app.use('/admin', adminRouter)
  app.use('/webhooks', webhooksRouter)

  app.use(notFoundHandler)
  app.use(errorHandler)

  if (!isProd) logger.debug('App en modo desarrollo')
  return app
}
