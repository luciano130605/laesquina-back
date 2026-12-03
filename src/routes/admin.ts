import { Router } from 'express'
import { col, COLLECTIONS } from '../db/mongo.js'
import { rangeAR } from '../lib/dates.js'
import { SESSION_COOKIE, sessionCookieOptions, verifyPassword } from '../lib/auth.js'
import { badRequest } from '../lib/errors.js'
import { requireAdmin } from '../middleware/auth.js'
import { deleteItem, getCatalog, saveItem, savePositions } from '../services/catalog.js'
import { archiveCook, createCook, listCooks, transferOrder, updateCook } from '../services/cooks.js'
import * as orders from '../services/orders.js'
import { resetForDelivery } from '../services/reset.js'
import { getShop, updateShop } from '../services/shop.js'
import { statsBetween } from '../services/stats.js'
import { DEFAULT_SCHEDULING } from '../shared/types.js'
import {
  assignSchema, catalogSchemas, cookCreateSchema, cookPatchSchema, id, logoSchema, positionsSchema, rangeQuery, resetSchema, shopPatchSchema, statusSchema, tableParam,
} from './schemas.js'

/** Panel, caja y cocina: todo requiere sesión. */
export const adminRouter = Router()
adminRouter.use(requireAdmin)

// ---------- Local ----------

/**
 * Vaciar para entregar: borra pedidos, opiniones y todas las cuentas (también la tuya) y deja
 * la cuenta temporal laesquina@admin.com. Pide tu contraseña y escribir VACIAR.
 */
adminRouter.post('/reset', async (req, res) => {
  const { password, team, menu } = resetSchema.parse(req.body)
  const me = await col(COLLECTIONS.users).findOne({ _id: req.user!.id })
  if (!me || !(await verifyPassword(password, me.passwordHash))) throw badRequest('La contraseña no es correcta')
  await resetForDelivery({ team, menu })
  const { maxAge: _m, ...opts } = sessionCookieOptions()
  res.clearCookie(SESSION_COOKIE, opts)
  res.json({ ok: true })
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

adminRouter.post('/shop/logo', async (req, res) => {
  const { dataUrl } = logoSchema.parse(req.body)
  const m = dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/)
  if (!m) throw badRequest('La imagen tiene que ser PNG, JPG o WebP')
  const data = Buffer.from(m[2], 'base64')
  if (data.length > 1_000_000) throw badRequest('La imagen es muy pesada (máximo 1 MB)')
  await col(COLLECTIONS.images).replaceOne({ _id: 'logo' }, { _id: 'logo', mime: m[1], data: m[2], updatedAt: new Date().toISOString() }, { upsert: true })
  // La versión en la URL hace que el navegador no use la imagen vieja.
  const logoUrl = `/public/logo?v=${Date.now().toString(36)}`
  await updateShop({ logoUrl })
  res.json({ logoUrl })
})

adminRouter.delete('/shop/logo', async (_req, res) => {
  await col(COLLECTIONS.images).deleteOne({ _id: 'logo' })
  await updateShop({ logoUrl: null })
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

