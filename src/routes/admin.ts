import { Router } from 'express'
import { col, COLLECTIONS } from '../db/mongo.js'
import { rangeAR } from '../lib/dates.js'
import { env } from '../config/env.js'
import { SESSION_COOKIE, sessionCookieOptions, verifyPassword } from '../lib/auth.js'
import { badRequest } from '../lib/errors.js'
import { requireAdmin } from '../middleware/auth.js'
import { deleteItem, getCatalog, saveItem, savePositions } from '../services/catalog.js'
import { archiveCook, createCook, listCooks, transferOrder, updateCook } from '../services/cooks.js'
import * as orders from '../services/orders.js'
import { setPins } from '../services/pins.js'
import { resetForDelivery } from '../services/reset.js'
import { getShop, updateShop } from '../services/shop.js'
import { holidays } from '../services/holidays.js'
import { statsBetween } from '../services/stats.js'
import * as customers from '../services/customers.js'
import { DEFAULT_SCHEDULING } from '../shared/types.js'
import {
  promoSchema, promoSendSchema, stampActionSchema,
  assignSchema, catalogSchemas, cookCreateSchema, cookPatchSchema, id, pinsSchema, positionsSchema, rangeQuery, resetSchema, shopPatchSchema, statusSchema, tableParam,
} from './schemas.js'

/** Panel, caja y cocina: todo requiere sesión. */
export const adminRouter = Router()
adminRouter.use(requireAdmin)

// ---------- Local ----------

/** Feriados de un año (de ArgentinaDatos), para marcarlos en el horario. */
adminRouter.get('/holidays', async (req, res) => {
  const year = Number(req.query.year)
  if (!Number.isInteger(year) || year < 2020 || year > 2100) throw badRequest('Año inválido')
  res.json(await holidays(year))
})

/**
 * Vaciar para entregar: borra pedidos, opiniones y todas las cuentas (también la tuya) y deja
 * la cuenta de prueba (admin@laesquina.local). Pide tu contraseña y escribir VACIAR.
 */
adminRouter.post('/reset', async (req, res) => {
  const { password, team, menu } = resetSchema.parse(req.body)
  const me = await col(COLLECTIONS.users).findOne({ _id: req.user!.id })
  if (!me || !(await verifyPassword(password, me.passwordHash))) throw badRequest('La contraseña no es correcta')
  await resetForDelivery({ team, menu })
  const { maxAge: _m, ...opts } = sessionCookieOptions()
  res.clearCookie(SESSION_COOKIE, opts)
  // El front vuelve al login con este correo ya puesto.
  res.json({ email: env.FIRST_ADMIN_EMAIL })
})

adminRouter.get('/catalog', async (_req, res) => {
  res.json(await getCatalog())
})

adminRouter.patch('/shop', async (req, res) => {
  const patch = shopPatchSchema.parse(req.body)
  if (patch.fixedCookId) {
    const cook = await col(COLLECTIONS.cooks).findOne({ _id: patch.fixedCookId, archived: { $ne: true } })
    if (!cook) throw badRequest('Esa persona no existe')
  }
  const { scheduling, ...rest } = patch
  // Del horario para más tarde solo se guarda la anticipación; lo demás es fijo.
  await updateShop(scheduling ? { ...rest, scheduling: { ...DEFAULT_SCHEDULING, ...scheduling } } : rest)
  res.json(await getShop())
})

/** Cambiar el PIN del panel o de la caja (4 números). */
adminRouter.put('/pins', async (req, res) => {
  const pins = pinsSchema.parse(req.body)
  if (!pins.admin && !pins.caja) throw badRequest('Poné el PIN nuevo')
  await setPins(pins)
  res.json({ ok: true })
})

// ---------- Catálogo ----------

adminRouter.put('/catalog/:table/:id', async (req, res) => {
  const table = tableParam.parse(req.params.table)
  const data = catalogSchemas[table].parse(req.body)
  await saveItem(table, id.parse(req.params.id), data)
  res.json({ ok: true })
})

adminRouter.delete('/catalog/:table/:id', async (req, res) => {
  await deleteItem(tableParam.parse(req.params.table), id.parse(req.params.id))
  res.json({ ok: true })
})

adminRouter.post('/catalog/positions', async (req, res) => {
  const b = positionsSchema.parse(req.body)
  await savePositions(b.table, b.rows)
  res.json({ ok: true })
})

// ---------- Pedidos (caja y cocina) ----------

adminRouter.get('/orders/today', async (_req, res) => {
  res.json(await orders.todayOrders())
})

adminRouter.get('/orders', async (req, res) => {
  const q = rangeQuery.parse(req.query)
  const { start, end, days } = rangeAR(q.from, q.to)
  if (days > 93) throw badRequest('Elegí hasta 3 meses')
  res.json(await orders.ordersBetween(start, end))
})

adminRouter.post('/orders/:id/status', async (req, res) => {
  const { status, method } = statusSchema.parse(req.body)
  await orders.staffSetStatus(id.parse(req.params.id), status, method)
  res.json({ ok: true })
})

/** Pasar un pedido a otra persona de la cocina (o dejarlo sin asignar). */
adminRouter.post('/orders/:id/assign', async (req, res) => {
  const o = await orders.orderById(id.parse(req.params.id))
  await transferOrder(o, assignSchema.parse(req.body).cookId)
  res.json({ ok: true })
})

adminRouter.get('/ratings', async (_req, res) => {
  res.json(await orders.ratings())
})

// ---------- Equipo de cocina ----------

adminRouter.get('/cooks', async (_req, res) => {
  res.json(await listCooks())
})

adminRouter.post('/cooks', async (req, res) => {
  res.status(201).json(await createCook(cookCreateSchema.parse(req.body).name))
})

adminRouter.patch('/cooks/:id', async (req, res) => {
  await updateCook(id.parse(req.params.id), cookPatchSchema.parse(req.body))
  res.json({ ok: true })
})

adminRouter.delete('/cooks/:id', async (req, res) => {
  await archiveCook(id.parse(req.params.id))
  res.json({ ok: true })
})

adminRouter.get('/stats', async (req, res) => {
  const q = rangeQuery.parse(req.query)
  if (rangeAR(q.from, q.to).days > 370) throw badRequest('Elegí hasta un año')
  res.json(await statsBetween(q.from, q.to))
})


// ---------- Clientes con cuenta ----------

adminRouter.get('/customers', async (_req, res) => {
  res.json(await customers.listCustomers())
})

/** Sumar o sacar un sello, o canjear el premio en la caja (por si algo falló). */
adminRouter.post('/customers/:id/stamps', async (req, res) => {
  await customers.adjustStamps(id.parse(req.params.id), stampActionSchema.parse(req.body).action)
  res.json({ ok: true })
})

/** Preguntarle ya "¿por qué dejaste de venir?" (push, o mail si no tiene avisos). */
adminRouter.post('/customers/:id/winback', async (req, res) => {
  res.json({ via: await customers.sendWinback(id.parse(req.params.id)) })
})

adminRouter.get('/winback', async (_req, res) => {
  res.json(await customers.listWinback())
})

/** Mails de prueba (solo en localhost, sin Resend): para ver cómo quedan. */
adminRouter.get('/mails', async (_req, res) => {
  res.json(env.NODE_ENV === 'production' ? [] : await customers.listMails())
})

// ---------- Promos para clientes con cuenta ----------

adminRouter.get('/promos', async (_req, res) => {
  res.json(await customers.listPromos())
})

adminRouter.post('/promos', async (req, res) => {
  res.status(201).json({ id: await customers.savePromo(null, promoSchema.parse(req.body)) })
})

adminRouter.put('/promos/:id', async (req, res) => {
  await customers.savePromo(id.parse(req.params.id), promoSchema.parse(req.body))
  res.json({ ok: true })
})

adminRouter.delete('/promos/:id', async (req, res) => {
  await customers.deletePromo(id.parse(req.params.id))
  res.json({ ok: true })
})

adminRouter.post('/promos/:id/send', async (req, res) => {
  res.json({ count: await customers.sendPromo(id.parse(req.params.id), promoSendSchema.parse(req.body)) })
})
