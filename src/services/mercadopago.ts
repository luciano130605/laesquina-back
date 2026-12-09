import { createHmac, timingSafeEqual } from 'node:crypto'
import { env, mpEnabled } from '../config/env.js'

/**
 * Mercado Pago (Checkout Pro). Con credenciales DE PRUEBA se paga con tarjetas de
 * prueba y no se cobra nada. Nunca confiamos en lo que dice el navegador: el estado
 * de un pago se consulta siempre a la API de Mercado Pago con nuestro Access Token.
 */
const API = 'https://api.mercadopago.com'

const isTestToken = () => env.MP_ACCESS_TOKEN.startsWith('TEST-')

async function mp<T>(method: 'GET' | 'POST', path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
  if (!mpEnabled()) throw new Error('Mercado Pago no está configurado')
  const r = await fetch(API + path, {
    method,
    headers: {
      authorization: `Bearer ${env.MP_ACCESS_TOKEN}`,
      'content-type': 'application/json',
      ...(idempotencyKey ? { 'x-idempotency-key': idempotencyKey } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10_000),
  })
  const data = (await r.json().catch(() => ({}))) as T & { message?: string }
  if (!r.ok) throw new Error(`Mercado Pago respondió ${r.status}: ${data.message ?? 'error'}`)
  return data
}

export type PreferenceInput = {
  orderId: string
  number: number
  title: string
  amount: number
  returnUrl: string
  notificationUrl: string
  /** Qué lleva el pedido ("Clásico x2, Coca 500"): Mercado Pago lo muestra en el resumen. */
  description?: string
  /** Imagen cuadrada (logo del local) que aparece al lado del pedido. */
  pictureUrl?: string
  /** Si el cliente tiene cuenta: Mercado Pago le completa el mail. */
  payer?: { email: string; name?: string }
}

/** Crea la "preferencia" de pago y devuelve el link al checkout. */
export async function createPreference(input: PreferenceInput) {
  const pref = await mp<{ id: string; init_point: string; sandbox_init_point?: string }>(
    'POST',
    '/checkout/preferences',
    {
      items: [{
        id: input.orderId, title: input.title, quantity: 1, unit_price: input.amount, currency_id: 'ARS',
        category_id: 'food',
        ...(input.description ? { description: input.description.slice(0, 250) } : {}),
        ...(input.pictureUrl ? { picture_url: input.pictureUrl } : {}),
      }],
      ...(input.payer ? { payer: { email: input.payer.email, ...(input.payer.name ? { name: input.payer.name } : {}) } } : {}),
      // Una pantalla más corta: sin Rapipago/Pago Fácil (el pedido vence en 15 min) y sin cuotas.
      payment_methods: { excluded_payment_types: [{ id: 'ticket' }, { id: 'atm' }], installments: 1 },
      // Aprobado o rechazado al toque, sin pagos "pendientes" que dejan el pedido en el aire.
      binary_mode: true,
      external_reference: input.orderId,
      back_urls: { success: input.returnUrl, failure: input.returnUrl, pending: input.returnUrl },
      auto_return: 'approved',
      // El webhook solo sirve con una URL pública (en localhost no llega; ahí confirma el comprobante al volver).
      ...(input.notificationUrl.startsWith('https://') ? { notification_url: input.notificationUrl } : {}),
      statement_descriptor: 'LA ESQUINA',
      // El pedido vence a los 15 minutos: el link de pago también.
      expires: true,
      expiration_date_to: new Date(Date.now() + 20 * 60_000).toISOString(),
    },
    `pref-${input.orderId}`,
  )
  return { preferenceId: pref.id, url: (isTestToken() && pref.sandbox_init_point) || pref.init_point }
}

export type MpPayment = {
  id: number
  status: string
  external_reference: string | null
  transaction_amount: number
  currency_id: string
}

export const getPayment = (id: string) => mp<MpPayment>('GET', `/v1/payments/${encodeURIComponent(id)}`)

/**
 * Verifica la firma del webhook (cabecera x-signature) con la clave secreta.
 * https://www.mercadopago.com.ar/developers/es/docs/your-integrations/notifications/webhooks
 * Si no configuraste MP_WEBHOOK_SECRET, se acepta igual (siempre consultamos el pago a MP).
 */
export function verifyWebhookSignature(headers: { signature?: string; requestId?: string }, dataId: string): boolean {
  if (!env.MP_WEBHOOK_SECRET) return true
  const parts = Object.fromEntries(
    (headers.signature ?? '').split(',').map((p) => p.split('=').map((x) => x.trim()) as [string, string]),
  )
  const ts = parts.ts, v1 = parts.v1
  if (!ts || !v1) return false
  const manifest = `id:${dataId.toLowerCase()};request-id:${headers.requestId ?? ''};ts:${ts};`
  const expected = createHmac('sha256', env.MP_WEBHOOK_SECRET).update(manifest).digest('hex')
  return expected.length === v1.length && timingSafeEqual(Buffer.from(expected), Buffer.from(v1))
}
