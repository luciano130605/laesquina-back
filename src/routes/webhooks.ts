import { Router } from 'express'
import { mpEnabled } from '../config/env.js'
import { logger } from '../lib/logger.js'
import { getPayment, verifyWebhookSignature } from '../services/mercadopago.js'
import { applyMpPayment } from '../services/orders.js'

/**
 * Avisos de Mercado Pago. Respondemos 200 rápido y siempre consultamos el pago
 * a Mercado Pago con nuestro token: el contenido del aviso no se usa como verdad.
 */
export const webhooksRouter = Router()

webhooksRouter.post('/mercadopago', async (req, res) => {
  const body = (req.body ?? {}) as { type?: string; topic?: string; data?: { id?: string | number } }
  const q = req.query as Record<string, string | undefined>
  const dataId = String(body.data?.id ?? q['data.id'] ?? q.id ?? '')
  const type = body.type ?? body.topic ?? q.type ?? q.topic

  if (type !== 'payment' || !/^\d{1,30}$/.test(dataId) || !mpEnabled()) return res.json({ ok: true })

  const valid = verifyWebhookSignature({ signature: req.get('x-signature'), requestId: req.get('x-request-id') }, dataId)
  if (!valid) {
    logger.warn({ dataId }, 'Webhook de MP con firma inválida')
    return res.status(401).json({ error: 'Firma inválida' })
  }

  try {
    await applyMpPayment(await getPayment(dataId))
  } catch (e) {
    // Con 500 Mercado Pago reintenta más tarde.
    logger.error({ err: e, dataId }, 'No se pudo procesar el webhook de MP')
    return res.status(500).json({ error: 'Reintentar' })
  }
  res.json({ ok: true })
})
