import { Router } from 'express'
import { linkPaidGroupMember } from '../services/groups.js'
import { orderHistory } from '../services/history.js'
import { HttpError } from '../lib/errors.js'
import { codeLimiter, loginLimiter } from '../middleware/security.js'
import { requireCustomer } from '../middleware/auth.js'
import {
  CUSTOMER_COOKIE, customerById, customerCookieOptions, customerMe, deleteCustomer, destroyCustomerSession, linkOrder,
  removeCustomerPush, requestCode, saveCustomerPush, updateCustomer, verifyCode,
} from '../services/customers.js'
import { codeRequestSchema, codeVerifySchema, customerPatchSchema, groupMemberSchema, id, pushSchema } from './schemas.js'

/**
 * Cuenta del cliente: entrar con un código al mail, sellos, premio, promos y avisos.
 */
export const clienteRouter = Router()

clienteRouter.get('/me', async (req, res) => {
  res.json(req.customer ? await customerMe(req.customer) : null)
})

clienteRouter.post('/code', codeLimiter, async (req, res) => {
  const { email } = codeRequestSchema.parse(req.body)
  res.json({ ok: true, ...(await requestCode(email)) })
})

clienteRouter.post('/verify', loginLimiter, async (req, res) => {
  const b = codeVerifySchema.parse(req.body)
  // Si ya había una sesión de cliente en este celular, se reemplaza.
  await destroyCustomerSession(req.cookies?.[CUSTOMER_COOKIE])
  const r = await verifyCode(b)
  res.cookie(CUSTOMER_COOKIE, r.token, customerCookieOptions())
  const c = await customerById(r.customerId)
  res.json({ created: r.created, me: await customerMe(c!) })
})

clienteRouter.patch('/me', requireCustomer, async (req, res) => {
  await updateCustomer(req.customer!.id, customerPatchSchema.parse(req.body))
  res.json(await customerMe((await customerById(req.customer!.id))!))
})

/** Suma a la cuenta un pedido hecho sin cuenta (el de "¡Buen provecho!"). */
clienteRouter.post('/orders/:id/link', requireCustomer, async (req, res) => {
  await linkOrder(req.customer!.id, id.parse(req.params.id))
  res.json({ ok: true })
})

clienteRouter.post('/groups/:id/link', requireCustomer, async (req, res) => {
  const { memberId, key } = groupMemberSchema.parse(req.body)
  await linkPaidGroupMember(id.parse(req.params.id), memberId, key, req.customer!.id)
  res.json({ ok: true })
})

/** "Mis pedidos" por mes (?month=2026-12). */
clienteRouter.get('/orders', requireCustomer, async (req, res) => {
  res.json(await orderHistory(req.customer!.id, typeof req.query.month === 'string' ? req.query.month : undefined))
})

clienteRouter.post('/push', requireCustomer, async (req, res) => {
  await saveCustomerPush(req.customer!.id, pushSchema.parse(req.body).subscription)
  res.json({ ok: true })
})

clienteRouter.delete('/push', requireCustomer, async (req, res) => {
  const endpoint = typeof req.query.endpoint === 'string' ? req.query.endpoint.slice(0, 1000) : ''
  if (!endpoint) throw new HttpError(400, 'Falta el celular')
  await removeCustomerPush(req.customer!.id, endpoint)
  res.json({ ok: true })
})

clienteRouter.post('/logout', async (req, res) => {
  await destroyCustomerSession(req.cookies?.[CUSTOMER_COOKIE])
  const { maxAge: _m, ...opts } = customerCookieOptions()
  res.clearCookie(CUSTOMER_COOKIE, opts)
  res.json({ ok: true })
})

/** Borrar mi cuenta (y todos mis datos). */
clienteRouter.delete('/me', requireCustomer, async (req, res) => {
  await deleteCustomer(req.customer!.id)
  const { maxAge: _m, ...opts } = customerCookieOptions()
  res.clearCookie(CUSTOMER_COOKIE, opts)
  res.json({ ok: true })
})
