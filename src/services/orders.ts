import { randomUUID } from 'node:crypto'
import { randomInt } from 'node:crypto'
import { env, mpAvailable, mpMode } from '../config/env.js'
import { col, COLLECTIONS, fromDoc, fromDocs } from '../db/mongo.js'
import { dayKeyAR, nowIso } from '../lib/dates.js'
import { badRequest, conflict, HttpError, notFound } from '../lib/errors.js'
import { logger } from '../lib/logger.js'
import { broadcast, notifyCustomer } from '../realtime/hub.js'
import { isShopOpen } from '../shared/hours.js'
import { boardPromos, freezeLines, sandwichCount } from '../shared/pricing.js'
import { ALLOWED_FROM, BOARD_LEAD_MINUTES, cancelDeadline, cancelOpen, inKitchen, isForLater, statusConflict } from '../shared/types.js'
import type { Board, CartLine, KitchenInfo, Order, OrderLine, OrderStatus, PaidVia, PayMethod, PublicOrder, PushSubscriptionJSON, RatingInput, Shop } from '../shared/types.js'
import { getCatalog } from './catalog.js'
import { autoAssign } from './cooks.js'
import { createPreference, getPayment, type MpPayment } from './mercadopago.js'
import { sendPush } from './push.js'
import { bestPromo, canUseReward } from './customers.js'
import { discountsFor, stampsOf, type Discount } from '../shared/loyalty.js'
import { getShop } from './shop.js'
import { checkSlot, dayOf, schedulingOf } from './slots.js'

type OrderDoc = Order & { pushSubs?: PushSubscriptionJSON[]; mp?: { preferenceId?: string; url?: string; paymentId?: string; status?: string } }

export async function orderById(id: string): Promise<OrderDoc> {
  const o = fromDoc<OrderDoc>(await col(COLLECTIONS.orders).findOne({ _id: id }))
  if (!o) throw notFound('No existe el pedido')
  return o
}

/** Para la caja y la cocina: sin las suscripciones push ni datos de Mercado Pago. */
function staffOrder(o: OrderDoc): Order {
  const { pushSubs: _p, mp: _m, ...rest } = o
  return rest
}

// ---------- Crear ----------

/**
 * Crea el pedido: valida, calcula el precio con el catálogo actual y le da número.
 * Con `pickupAt` es para retirar más tarde: se puede pedir aunque el local esté cerrado
 * (si el horario elegido es válido) y se paga en el momento con Mercado Pago.
 */
export async function placeOrder(
  customerName: string, note: string, lines: CartLine[], pickupAt: string | null = null,
  opts: { customerId?: string | null; remote?: boolean } = {},
): Promise<Order> {
  const catalog = await getCatalog()
  const customerId = opts.customerId ?? null
  if (catalog.shop.setupPending) throw badRequest('El local todavía no está abierto')
  // A distancia (sin escanear el QR): solo con cuenta y pagando con Mercado Pago. Sin envíos: se retira en el local.
  if (opts.remote && !customerId) throw new HttpError(401, 'Para pedir a distancia, entrá con tu cuenta.', 'cliente')
  if (opts.remote && !mpAvailable()) throw badRequest('Los pedidos a distancia se pagan con Mercado Pago, que no está disponible ahora.')
  // El premio (un clásico gratis): uno por pedido y solo si lo tiene.
  const rewardLines = lines.filter((l) => l.type !== 'product' && l.reward).length
  if (rewardLines > 1) throw badRequest('El premio se usa en un solo sánguche por pedido.')
  if (rewardLines && !customerId) throw new HttpError(401, 'Entrá con tu cuenta para usar tu premio.', 'cliente')
  if (rewardLines && !(await canUseReward(customerId!))) throw badRequest('Todavía no tenés un premio para usar.')
  if (pickupAt && !mpAvailable()) throw badRequest('Los pedidos para más tarde se pagan con Mercado Pago, que no está disponible ahora.')
  if (!pickupAt && !isShopOpen(catalog.shop)) throw badRequest('El local está cerrado')
  // Antispam: no más de 40 pedidos sin pagar en 15 minutos.
  const recent = await col(COLLECTIONS.orders).countDocuments({
    status: 'pending', createdAt: { $gt: new Date(Date.now() - 15 * 60_000).toISOString() },
  })
  if (recent >= 40) throw new HttpError(429, 'Hay muchos pedidos sin pagar. Probá en unos minutos o pedí en la caja.')

  // El precio lo calcula el servidor con el catálogo actual (valida reglas y stock).
  let frozen
  try {
    frozen = freezeLines(catalog, lines)
  } catch (e) {
    throw badRequest((e as Error).message)
  }

  if (pickupAt) pickupAt = await checkSlot(catalog.shop, pickupAt, sandwichCount(frozen.lines))

  // Premio y promo para clientes con cuenta. El total ya sale con los descuentos.
  const promo = customerId ? await bestPromo() : null
  const discounts = discountsFor(catalog, lines, frozen.total, { reward: rewardLines > 0, percent: promo?.percent ?? 0, promoTitle: promo?.title })
  const off = discounts.reduce((s, d) => s + d.amount, 0)

  // Número correlativo del día de servicio (el del retiro), atómico aunque entren dos a la vez.
  const day = pickupAt ? dayOf(Date.parse(pickupAt)) : dayKeyAR()
  const counter = await col(COLLECTIONS.counters).findOneAndUpdate(
    { _id: `orders:${day}` },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after' },
  )
  const order: Order = {
    id: randomUUID(), number: (counter?.seq as number) ?? 1, customerName, note,
    lines: frozen.lines, total: Math.max(0, frozen.total - off), status: 'pending', createdAt: nowIso(),
    paidAt: null, paidVia: null, payMethod: null, readyAt: null, pickupAt, queuedAt: null, day,
    cookId: null, cookName: null, assignedAt: null, transfers: [],
    rating: null, ratingTags: [], ratingComment: '', ratedAt: null,
    customerId, ...(opts.remote ? { remote: true } : {}), ...(discounts.length ? { subtotal: frozen.total, discounts } : {}),
  }
  const { id, ...rest } = order
  await col(COLLECTIONS.orders).insertOne({ _id: id, ...rest })
  broadcast('changed')
  // Si usó el premio, queda reservado: su cuenta lo muestra al instante.
  if (customerId) notifyCustomer(customerId)
  return order
}

/**
 * El pedido de un grupo al cerrarse: ya viene pagado (cada uno pagó lo suyo, o el que
 * organizó pagó todo), con los precios congelados de cuando pagaron. Va a nombre de quien
 * lo retira y sin los nombres de cada uno (para la cocina y la caja es un solo pedido).
 */
export async function placeGroupOrder(g: {
  groupId: string; customerName: string; note: string; lines: OrderLine[]; subtotal: number; discounts: Discount[]; total: number; pickupAt: string
}): Promise<Order> {
  const day = dayOf(Date.parse(g.pickupAt))
  const counter = await col(COLLECTIONS.counters).findOneAndUpdate({ _id: `orders:${day}` }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' })
  const order: Order = {
    id: randomUUID(), number: (counter?.seq as number) ?? 1, customerName: g.customerName, note: g.note,
    lines: g.lines.map(({ who: _w, ...l }) => l as OrderLine), total: g.total, status: 'pending', createdAt: nowIso(),
    paidAt: null, paidVia: null, payMethod: null, readyAt: null, pickupAt: g.pickupAt, queuedAt: null, day,
    cookId: null, cookName: null, assignedAt: null, transfers: [],
    rating: null, ratingTags: [], ratingComment: '', ratedAt: null,
    customerId: null, groupId: g.groupId, ...(g.discounts.length ? { subtotal: g.subtotal, discounts: g.discounts } : {}),
  }
  const { id, ...rest } = order
  await col(COLLECTIONS.orders).insertOne({ _id: id, ...rest })
  await moveOrder(await orderById(id), 'paid', { paidVia: 'mp' satisfies PaidVia, payMethod: 'mp' satisfies PayMethod })
  return { ...order, status: 'paid' }
}

const isToday = (o: Pick<Order, 'day'>) => !o.day || o.day <= dayKeyAR()

// ---------- Cambiar de estado ----------

/** Cambia el estado solo si el pedido sigue como lo leímos (evita pisarse con otro dispositivo). */
export async function moveOrder(order: OrderDoc, status: OrderStatus, extra: Record<string, unknown> = {}) {
  if (!ALLOWED_FROM[status].includes(order.status)) throw conflict(statusConflict(order.status))
  const stamp: Record<string, unknown> = {}
  const now = nowIso()
  if (status === 'paid' && order.status === 'pending') {
    stamp.paidAt = now // el "Deshacer" de la cocina no reinicia el reloj
    stamp.queuedAt = now // a la cocina va ya (los programados también, con su horario a la vista)
  }
  if (status === 'ready') stamp.readyAt = now
  if (status === 'delivered') stamp.deliveredAt = now
  if (status === 'cancelled') stamp.cancelledAt = now
  const r = await col(COLLECTIONS.orders).updateOne({ _id: order.id, status: order.status }, { $set: { status, ...stamp, ...extra } })
  if (r.matchedCount === 0) throw conflict(statusConflict((await orderById(order.id)).status))
  // Se asigna ya, salvo que sea para otro día (ese día lo toma el reparto automático).
  if (status === 'paid' && !order.cookId && isToday(order)) await autoAssign({ ...order, status })
  broadcast('changed')
  // Cliente con cuenta: al cobrarse (o cancelarse) cambian sus sellos y su premio.
  if (order.customerId) {
    notifyCustomer(order.customerId)
    broadcast('customers', { staffOnly: true })
  }
  if (status === 'ready') void pushReady(order)
}

/** Antes de pagar se puede cancelar hasta la anticipación para pedidos con horario (30 o 60 min antes). */
async function assertCanCancel(o: Order) {
  if (o.status !== 'pending') return
  const lead = schedulingOf(await getShop()).leadMinutes
  if (!cancelOpen(o.pickupAt, lead)) throw conflict(`Ya no se puede cancelar: falta menos de ${lead === 60 ? '1 hora' : `${lead} minutos`} para la entrega.`)
}

export async function staffSetStatus(id: string, status: OrderStatus, method?: PayMethod) {
  const o = await orderById(id)
  if (status === 'cancelled') await assertCanCancel(o)
  await moveOrder(o, status, status === 'paid' && o.status === 'pending' ? { paidVia: 'caja' satisfies PaidVia, payMethod: method ?? null } : {})
}

export async function cancelByCustomer(id: string) {
  const o = await orderById(id)
  if (o.status === 'cancelled') return
  if (o.status !== 'pending') throw conflict('Ya está pagado: un pedido pago no se puede cancelar.')
  await assertCanCancel(o)
  await moveOrder(o, 'cancelled')
}

export async function confirmPickup(id: string) {
  const o = await orderById(id)
  if (o.status === 'delivered') return
  if (o.status !== 'ready') throw conflict('Todavía no está listo.')
  await moveOrder(o, 'delivered')
}

export async function rateOrder(id: string, input: RatingInput) {
  const o = await orderById(id)
  if (!['ready', 'delivered'].includes(o.status)) throw badRequest('Podés calificar cuando el pedido esté listo')
  const r = await col(COLLECTIONS.orders).updateOne(
    { _id: o.id, rating: null },
    { $set: { rating: input.rating, ratingTags: input.tags, ratingComment: input.comment, ratedAt: nowIso() } },
  )
  if (r.matchedCount === 0) throw conflict('Este pedido ya fue calificado')
  broadcast('changed', { staffOnly: true })
}

// ---------- Push ----------

async function pushReady(order: OrderDoc) {
  if (order.groupId) return pushGroupReady(order)
  try {
    const fresh = await orderById(order.id)
    const subs = fresh.pushSubs ?? []
    if (!subs.length) return
    const shop = await getShop()
    const gone = await sendPush(subs, {
      title: `¡Tu pedido #${order.number} está listo!`,
      body: `Retiralo en el mostrador de ${shop.name}, ${order.customerName}.`,
      url: `/pedido/${order.id}`,
      tag: `pedido-${order.id}`,
      vibrate: shop.clientVibrate !== false,
      silent: shop.clientSound === false && shop.clientVibrate === false,
    })
    if (gone.length) await col(COLLECTIONS.orders).updateOne({ _id: order.id }, { $set: { pushSubs: subs.filter((s) => !gone.includes(s.endpoint)) } })
  } catch (e) {
    logger.warn({ err: e }, 'pushReady')
  }
}

type GroupPushMember = { id: string; name: string; pushSubs?: PushSubscriptionJSON[] }

/** Pedido de grupo listo: a quien lo retira "Pasá a retirar el 27"; a los demás "Lo trae Martín". */
async function pushGroupReady(order: OrderDoc) {
  try {
    const g = (await col(COLLECTIONS.groupOrders).findOne({ _id: order.groupId! })) as unknown as { members: GroupPushMember[]; pickerId: string | null } | null
    if (!g?.members) return
    const picker = g.members.find((m) => m.id === g.pickerId)
    const shop = await getShop()
    await Promise.all(g.members.map((m) => {
      if (!m.pushSubs?.length) return null
      const mine = m.id === g.pickerId
      return sendPush(m.pushSubs, {
        title: '¡Listo!',
        body: mine ? `Pasá a retirar el ${order.number} por ${shop.name}.` : `Lo trae ${picker?.name ?? order.customerName} (pedido ${order.number}).`,
        url: `/grupo/${order.groupId}`,
        tag: `pedido-${order.id}`,
        vibrate: shop.clientVibrate !== false,
        silent: shop.clientSound === false && shop.clientVibrate === false,
      })
    }))
  } catch (e) {
    logger.warn({ err: e }, 'pushGroupReady')
  }
}

export async function savePushSubscription(id: string, sub: PushSubscriptionJSON) {
  const o = await orderById(id)
  if (['delivered', 'cancelled'].includes(o.status)) throw badRequest('Este pedido ya terminó')
  // Como mucho 3 dispositivos por pedido; si ya estaba, se reemplaza.
  const subs = (o.pushSubs ?? []).filter((x) => x.endpoint !== sub.endpoint).slice(-2)
  await col(COLLECTIONS.orders).updateOne({ _id: o.id }, { $set: { pushSubs: [...subs, sub] } })
  if (o.status === 'ready') void pushReady(o)
}

// ---------- Lecturas ----------

async function kitchenInfo(shop: Shop): Promise<KitchenInfo> {
  const prep = schedulingOf(shop).prepMinutes
  const day = dayKeyAR()
  const [paid, done] = await Promise.all([
    col(COLLECTIONS.orders).find({ day, status: 'paid' }).toArray(),
    col(COLLECTIONS.orders).find({ day, status: { $in: ['ready', 'delivered'] } }, { sort: { readyAt: -1 }, limit: 10 }).toArray(),
  ])
  return {
    minutesPerSandwich: shop.minutesPerSandwich,
    // Los programados para más tarde no demoran a los que piden ahora.
    paid: fromDocs<Order>(paid).filter((o) => o.paidAt && inKitchen(o) && !isForLater(o, prep)).map((o) => ({ id: o.id, paidAt: o.paidAt!, sandwiches: sandwichCount(o.lines) })),
    done: fromDocs<Order>(done).filter((o) => o.paidAt && o.readyAt).map((o) => ({ paidAt: o.paidAt!, readyAt: o.readyAt!, sandwiches: sandwichCount(o.lines) })),
  }
}

/** Lo que ve el cliente: sin quién lo arma internamente, pases ni datos de pago. */
export async function publicOrder(id: string): Promise<PublicOrder | null> {
  const doc = await col(COLLECTIONS.orders).findOne({ _id: id })
  if (!doc) return null
  const o = fromDoc<OrderDoc>(doc)!
  const { pushSubs, mp: _mp, cookId: _c, transfers: _t, customerId, ...rest } = o
  const s = await getShop()
  let lines = o.lines
  if (o.groupId) {
    const group = await col(COLLECTIONS.groupOrders).findOne({ _id: o.groupId })
    const members = (group?.members ?? []) as { name: string; paid: { lines: OrderLine[] } | null }[]
    const named = members.flatMap((m) => (m.paid?.lines ?? []).map((line) => ({ ...line, who: m.name })))
    if (named.length === o.lines.length) lines = named
  }
  return {
    ...rest,
    lines,
    pushCount: pushSubs?.length ?? 0,
    linked: !o.groupId && !!customerId,
    stamps: o.groupId ? 0 : stampsOf(o.lines),
    cancelUntil: o.status === 'pending' && o.pickupAt ? new Date(cancelDeadline(o.pickupAt, schedulingOf(s).leadMinutes)!).toISOString() : null,
    shop: {
      name: s.name, accent: s.accent, logoUrl: s.logoUrl ?? null, instagram: s.instagram ?? '', googleReviewUrl: s.googleReviewUrl ?? '',
      clientSound: s.clientSound !== false, clientVibrate: s.clientVibrate !== false, mercadoPago: mpAvailable(), mercadoPagoTest: mpMode() === 'simulado', address: s.address,
    },
    kitchen: await kitchenInfo(s),
  }
}

export async function board(): Promise<Board> {
  const catalog = await getCatalog()
  const s = catalog.shop
  const today = fromDocs<Order>(await col(COLLECTIONS.orders).find({ day: dayKeyAR(), status: { $in: ['paid', 'ready'] } }).toArray())
  const pick = (o: Order) => ({ number: o.number, customerName: o.customerName })
  return {
    shop: { name: s.name, accent: s.accent, logoUrl: s.logoUrl ?? null, tv: s.tv, isOpen: s.isOpen, schedule: s.schedule, muted: !!s.muted, mercadoPago: !!s.mercadoPago },
    promos: boardPromos(catalog),
    // En la tele, los programados aparecen "en preparación" 10 minutos antes de su horario.
    preparing: today.filter((o) => inKitchen(o) && !isForLater(o, BOARD_LEAD_MINUTES)).sort((a, b) => a.number - b.number).map(pick),
    ready: today.filter((o) => o.status === 'ready').sort((a, b) => (b.readyAt ?? '').localeCompare(a.readyAt ?? '')).map(pick),
  }
}

export async function todayOrders(): Promise<Order[]> {
  // Los de hoy, más los programados para los próximos días (para que la caja los vea).
  const [today, later] = await Promise.all([
    col(COLLECTIONS.orders).find({ day: dayKeyAR() }, { sort: { number: 1 } }).toArray(),
    col(COLLECTIONS.orders).find({ day: { $gt: dayKeyAR() }, status: { $in: ['pending', 'paid'] } }, { sort: { pickupAt: 1 }, limit: 200 }).toArray(),
  ])
  return fromDocs<OrderDoc>([...today, ...later]).map(staffOrder)
}

export async function ordersBetween(startIso: string, endIso: string): Promise<Order[]> {
  const docs = await col(COLLECTIONS.orders)
    .find({ createdAt: { $gte: startIso, $lt: endIso } }, { sort: { createdAt: 1 }, limit: 5000, projection: { pushSubs: 0, mp: 0 } })
    .toArray()
  return fromDocs<OrderDoc>(docs).map(staffOrder)
}

export async function ratings(): Promise<Order[]> {
  const docs = await col(COLLECTIONS.orders).find({ rating: { $ne: null } }, { sort: { ratedAt: -1 }, limit: 300 }).toArray()
  return fromDocs<OrderDoc>(docs).map(staffOrder)
}

// ---------- Mercado Pago ----------

/** "Clásico x2, Sánguche armado, Coca 500" para el resumen de Mercado Pago. */
function linesSummary(lines: OrderLine[]) {
  return lines.map((l) => {
    const name = l.type === 'sandwich' ? l.preset ?? 'Sánguche armado' : l.name
    return l.qty > 1 ? `${name} x${l.qty}` : name
  }).join(', ')
}

/** El cliente quiere pagar desde el celular: creamos (o reusamos) el link de pago. */
export async function startMpCheckout(id: string): Promise<{ url: string }> {
  if (!mpAvailable()) throw new HttpError(503, 'El pago con Mercado Pago no está disponible. Pagá en la caja.')
  const o = await orderById(id)
  if (o.status !== 'pending') throw conflict(o.status === 'cancelled' ? 'Este pedido está cancelado.' : 'Este pedido ya está pagado.')
  // Sin token (solo en localhost): checkout de prueba propio, no se cobra nada.
  // Ruta relativa: funciona igual en localhost, en la red local o por un túnel.
  if (mpMode() === 'simulado') return { url: `/pago-prueba/${o.id}` }
  if (o.mp?.url) return { url: o.mp.url }
  const shop = await getShop()
  let pref
  try {
    const customer = o.customerId ? await col(COLLECTIONS.customers).findOne({ _id: o.customerId }) : null
    pref = await createPreference({
      orderId: o.id,
      number: o.number,
      title: `${shop.name} · Pedido #${o.number}`,
      description: linesSummary(o.lines),
      pictureUrl: shop.logoUrl?.startsWith('https://') ? shop.logoUrl : `${env.FRONT_URL}/icon-512.png`,
      payer: customer ? { email: customer.email as string, name: customer.name as string } : undefined,
      amount: o.total,
      returnUrl: `${env.FRONT_URL}/pedido/${o.id}?mp=1`,
      notificationUrl: `${env.API_URL}/webhooks/mercadopago`,
    })
  } catch (e) {
    logger.error({ err: e }, 'No se pudo crear la preferencia de MP')
    throw new HttpError(502, 'No pudimos conectar con Mercado Pago. Probá de nuevo o pagá en la caja.')
  }
  await col(COLLECTIONS.orders).updateOne({ _id: o.id }, { $set: { mp: { preferenceId: pref.preferenceId, url: pref.url } } })
  return { url: pref.url }
}

/**
 * Aplica lo que dice Mercado Pago sobre un pago. Es idempotente: el webhook y la vuelta
 * del cliente pueden llegar los dos, y en cualquier orden.
 */
export async function applyMpPayment(p: MpPayment) {
  const orderId = p.external_reference
  if (!orderId) return
  const o = await orderById(orderId).catch(() => null)
  if (!o) return
  // Registro de cada pago que vimos (auditoría).
  await col(COLLECTIONS.mpPayments).updateOne(
    { _id: String(p.id) },
    { $set: { orderId, status: p.status, amount: p.transaction_amount, currency: p.currency_id, seenAt: nowIso() } },
    { upsert: true },
  )
  await col(COLLECTIONS.orders).updateOne({ _id: o.id }, { $set: { mp: { ...o.mp, paymentId: String(p.id), status: p.status } } })
  if (p.status !== 'approved') return
  // El monto y la moneda tienen que coincidir con el pedido.
  if (p.currency_id !== 'ARS' || Math.abs(p.transaction_amount - o.total) > 0.5) {
    logger.error({ orderId, amount: p.transaction_amount, total: o.total }, 'MP: el monto no coincide, no se marca como pagado')
    return
  }
  if (o.status === 'pending') {
    await moveOrder(o, 'paid', { paidVia: 'mp' satisfies PaidVia, payMethod: 'mp' satisfies PayMethod }).catch((e) => logger.warn({ err: e }, 'MP: no se pudo marcar pagado'))
  } else if (o.status === 'cancelled') {
    // Pagó después de cancelar o de que venciera: lo reactivamos, ya está pago.
    const r = await col(COLLECTIONS.orders).updateOne(
      { _id: o.id, status: 'cancelled' },
      { $set: { status: 'paid', paidAt: nowIso(), paidVia: 'mp', payMethod: 'mp', cancelledAt: null, queuedAt: nowIso() } },
    )
    if (r.matchedCount) {
      if (isToday(o)) await autoAssign({ ...o, status: 'paid' })
      broadcast('changed')
      logger.warn({ orderId }, 'MP: pedido cancelado que se pagó; se reactivó')
    }
  }
}

/** Pago simulado (solo sin token y fuera de producción): aprueba o rechaza como lo haría Mercado Pago. */
export async function simulateMpPayment(id: string, result: 'approved' | 'rejected') {
  if (mpMode() !== 'simulado') throw new HttpError(404, 'No existe esa ruta')
  const o = await orderById(id)
  await applyMpPayment({ id: randomInt(1e9, 9e9), status: result, external_reference: o.id, transaction_amount: o.total, currency_id: 'ARS' })
}

/** Al volver del checkout: consultamos el pago a Mercado Pago (no al navegador). */
export async function confirmMpReturn(id: string, paymentId: string) {
  const o = await orderById(id)
  if (mpMode() !== 'real' || o.status !== 'pending') return
  const p = await getPayment(paymentId).catch(() => null)
  if (p && p.external_reference === o.id) await applyMpPayment(p)
}

// ---------- Llamador: los programados que entran a "en preparación" ----------

/** Los que ya se avisaron (para no mandar el aviso cada vez). */
const shownOnBoard = new Set<string>()

/**
 * Lo llama el servidor cada 30 segundos: si a un pedido para más tarde le llegó su hora de
 * aparecer en el llamador (10 min antes), avisa para que la tele se actualice sola.
 * Devuelve cuántos entraron.
 */
export async function announceScheduledOnBoard(now = Date.now()) {
  const docs = fromDocs<Order>(await col(COLLECTIONS.orders).find({ day: dayKeyAR(), status: 'paid' }).toArray())
  const due = docs.filter((o) => o.pickupAt && !shownOnBoard.has(o.id) && !isForLater(o, BOARD_LEAD_MINUTES, now))
  for (const o of due) shownOnBoard.add(o.id)
  if (due.length) broadcast('changed')
  return due.length
}
