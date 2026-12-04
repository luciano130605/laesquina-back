import { Router } from 'express'
import { groupJoinLimiter, orderLimiter } from '../middleware/security.js'
import { getCatalog } from '../services/catalog.js'
import * as groups from '../services/groups.js'
import * as orders from '../services/orders.js'
import { publicVapidKey } from '../services/push.js'
import { availableSlots } from '../services/slots.js'
import { answerWinback, winbackByToken } from '../services/customers.js'
import { getShop } from '../services/shop.js'
import {
  addToGroupSchema, createGroupSchema, groupMemberSchema, groupPickerSchema, groupSimulateSchema, joinGroupSchema, winbackAnswerSchema, createOrderSchema, id, mpConfirmSchema, pushSchema, ratingSchema, simulateSchema,
} from './schemas.js'

/**
 * Rutas sin login: las usa el celular del cliente (QR) y la tele del llamador.
 * El id de un pedido es un UUID imposible de adivinar: quien lo tiene es quien lo hizo.
 */
export const publicRouter = Router()

publicRouter.get('/catalog', async (_req, res) => {
  res.json(await getCatalog())
})

publicRouter.get('/board', async (_req, res) => {
  res.json(await orders.board())
})

/** Horarios para retirar más tarde, con lugar. */
publicRouter.get('/slots', async (req, res) => {
  const day = typeof req.query.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.day) ? req.query.day : undefined
  res.json(await availableSlots(await getShop(), day))
})

publicRouter.get('/push/key', (_req, res) => {
  res.json({ publicKey: publicVapidKey() })
})

// ---------- Pedidos ----------

publicRouter.post('/orders', orderLimiter, async (req, res) => {
  const b = createOrderSchema.parse(req.body)
  const order = await orders.placeOrder(b.customerName, b.note, b.lines, b.pickupAt ?? null, { customerId: req.customer?.id ?? null, remote: b.remote })
  res.status(201).json({ id: order.id })
})

publicRouter.get('/orders/:id', async (req, res) => {
  res.json(await orders.publicOrder(id.parse(req.params.id)))
})

publicRouter.post('/orders/:id/cancel', async (req, res) => {
  await orders.cancelByCustomer(id.parse(req.params.id))
  res.json({ ok: true })
})

publicRouter.post('/orders/:id/pickup', async (req, res) => {
  await orders.confirmPickup(id.parse(req.params.id))
  res.json({ ok: true })
})

publicRouter.post('/orders/:id/rate', async (req, res) => {
  await orders.rateOrder(id.parse(req.params.id), ratingSchema.parse(req.body))
  res.json({ ok: true })
})

publicRouter.post('/orders/:id/push', async (req, res) => {
  await orders.savePushSubscription(id.parse(req.params.id), pushSchema.parse(req.body).subscription)
  res.json({ ok: true })
})

publicRouter.post('/orders/:id/mercadopago', async (req, res) => {
  res.json(await orders.startMpCheckout(id.parse(req.params.id)))
})

/** Solo en localhost sin token de Mercado Pago: el checkout de prueba aprueba o rechaza. */
publicRouter.post('/orders/:id/mercadopago/simulate', async (req, res) => {
  await orders.simulateMpPayment(id.parse(req.params.id), simulateSchema.parse(req.body).result)
  res.json({ ok: true })
})

publicRouter.post('/orders/:id/mercadopago/confirm', async (req, res) => {
  await orders.confirmMpReturn(id.parse(req.params.id), mpConfirmSchema.parse(req.body).paymentId)
  res.json({ ok: true })
})

// ---------- Pedidos de grupo ----------

publicRouter.post('/groups', orderLimiter, async (req, res) => {
  res.status(201).json(await groups.createGroup(createGroupSchema.parse(req.body), req.customer?.id ?? null))
})

publicRouter.get('/groups/:id', async (req, res) => {
  res.json(await groups.getGroup(id.parse(req.params.id)))
})

publicRouter.post('/groups/:id/join', groupJoinLimiter, async (req, res) => {
  res.json(await groups.joinGroup(id.parse(req.params.id), joinGroupSchema.parse(req.body), req.customer?.id ?? null))
})

publicRouter.post('/groups/:id/items', async (req, res) => {
  const b = addToGroupSchema.parse(req.body)
  await groups.addToGroup(id.parse(req.params.id), b.memberId, b.key, b.lines)
  res.json({ ok: true })
})

publicRouter.delete('/groups/:id/items/:itemId', async (req, res) => {
  const b = groupMemberSchema.parse({ memberId: req.query.member, key: req.query.key })
  await groups.removeFromGroup(id.parse(req.params.id), id.parse(req.params.itemId), b.memberId, b.key)
  res.json({ ok: true })
})

publicRouter.post('/groups/:id/picker', async (req, res) => {
  const b = groupPickerSchema.parse(req.body)
  await groups.setPicker(id.parse(req.params.id), b.memberId, b.key, b.pickerId, b.note, b.send)
  res.json({ ok: true })
})

publicRouter.post('/groups/:id/pay', async (req, res) => {
  const b = groupMemberSchema.parse(req.body)
  res.json(await groups.startGroupPay(id.parse(req.params.id), b.memberId, b.key))
})

/** Solo en localhost sin token de Mercado Pago: el checkout de prueba aprueba o rechaza. */
publicRouter.post('/groups/:id/pay/simulate', async (req, res) => {
  const b = groupSimulateSchema.parse(req.body)
  await groups.simulateGroupPay(id.parse(req.params.id), b.memberId, b.key, b.result)
  res.json({ ok: true })
})

publicRouter.post('/groups/:id/push', async (req, res) => {
  const b = groupMemberSchema.parse(req.body)
  await groups.saveGroupPush(id.parse(req.params.id), b.memberId, b.key, pushSchema.parse(req.body).subscription)
  res.json({ ok: true })
})

publicRouter.post('/groups/:id/cancel', async (req, res) => {
  const b = groupMemberSchema.parse(req.body)
  await groups.cancelGroup(id.parse(req.params.id), b.memberId, b.key)
  res.json({ ok: true })
})

// ---------- "¿Por qué dejaste de venir?" (el link del push o del mail) ----------

publicRouter.get('/volve/:token', async (req, res) => {
  const c = await winbackByToken(id.parse(req.params.token))
  res.json({ name: c.name.split(' ')[0] })
})

publicRouter.post('/volve/:token', async (req, res) => {
  const b = winbackAnswerSchema.parse(req.body)
  await answerWinback(id.parse(req.params.token), b.reason, b.comment)
  res.json({ ok: true })
})
