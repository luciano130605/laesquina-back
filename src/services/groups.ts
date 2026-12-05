import { randomBytes, randomUUID } from 'node:crypto'
import { mpAvailable, mpMode } from '../config/env.js'
import { col, COLLECTIONS, type Doc } from '../db/mongo.js'
import { nowIso } from '../lib/dates.js'
import { badRequest, conflict, HttpError, notFound } from '../lib/errors.js'
import { logger } from '../lib/logger.js'
import { broadcast, notifyCustomer } from '../realtime/hub.js'
import { discountsFor, stampsOf, type Discount, type Promo } from '../shared/loyalty.js'
import { freezeLines } from '../shared/pricing.js'
import {
  GROUP_CLOSE_MINUTES, GROUP_MAX_ITEMS, GROUP_MAX_MEMBERS, cancelOpen,
  type CartLine, type Catalog, type GroupItem, type GroupMember, type GroupOrder, type GroupPayMode, type OrderLine, type OrderStatus,
  type PushSubscriptionJSON,
} from '../shared/types.js'
import { getCatalog } from './catalog.js'
import { bestPromo, canUseReward, creditGroupStamps } from './customers.js'
import { placeGroupOrder } from './orders.js'
import { sendPush } from './push.js'
import { getShop } from './shop.js'
import { checkSlot, dayOf, schedulingOf } from './slots.js'

/**
 * Pedidos de grupo.
 *
 * El que organiza elige la hora de retiro (hoy o mañana) y cómo pagan: cada uno lo suyo,
 * o él todo. Pasa el link; cada uno se suma con su nombre (y su cuenta, si tiene: suma
 * sellos y usa sus promos) y elige lo suyo. Cada persona solo puede tocar lo suyo, con
 * una clave que guarda su celular.
 *
 * `GROUP_CLOSE_MINUTES` antes de la hora de retiro se cierra solo: lo que no se pagó sale,
 * y el resto va a la cocina como UN pedido a nombre de quien lo retira. Por ahora el pago
 * de grupos es solo el de prueba (sin token de Mercado Pago).
 */

/** Lo que pagó cada uno, congelado al pagar (si después cambian los precios, no cambia). */
type Paid = { at: string; lines: OrderLine[]; subtotal: number; discounts: Discount[]; total: number; stamps: number; reward: boolean; refundedAt?: string | null }

type MemberDoc = {
  id: string
  key: string
  name: string
  customerId: string | null
  linkedAfterPayment?: boolean
  joinedAt: string
  paid: Paid | null
  pushSubs: PushSubscriptionJSON[]
}

type GroupDoc = {
  _id: string
  hostId: string
  status: 'open' | 'closing' | 'sent' | 'cancelled' | 'expired'
  payMode: GroupPayMode
  pickupAt: string
  closesAt: string
  pickerId: string | null
  note: string
  orderId: string | null
  createdAt: string
  members: MemberDoc[]
  items: GroupItem[]
  v: number
}

const MAX_OPEN = 30

const newKey = () => randomBytes(18).toString('base64url')

async function findGroup(id: string) {
  const g = await col(COLLECTIONS.groupOrders).findOne({ _id: id })
  // Los grupos de la primera versión (sin integrantes) ya no se pueden abrir.
  if (!g || g.v1 || !Array.isArray(g.members)) return null
  return g as unknown as GroupDoc
}

async function groupDoc(id: string) {
  const g = await findGroup(id)
  if (!g) throw notFound('No existe ese pedido de grupo')
  return g
}

const hostOf = (g: GroupDoc) => g.members.find((m) => m.id === g.hostId)!

function memberOf(g: GroupDoc, memberId: string, key: string) {
  const m = g.members.find((x) => x.id === memberId)
  if (!m || m.key !== key) throw new HttpError(403, 'No sos parte de este grupo')
  return m
}

function assertHost(g: GroupDoc, memberId: string, key: string) {
  memberOf(g, memberId, key)
  if (memberId !== g.hostId) throw new HttpError(403, 'Solo puede hacerlo quien organiza el grupo')
}

function assertOpen(g: GroupDoc) {
  if (g.status === 'sent') throw conflict('El pedido ya salió para la cocina.')
  if (g.status === 'cancelled') throw conflict('El que organizó canceló este pedido de grupo.')
  if (g.status === 'expired') throw conflict('Este pedido de grupo se cerró sin pagos.')
  if (g.status === 'closing' || Date.parse(g.closesAt) <= Date.now()) throw conflict('El grupo ya cerró: está saliendo para la cocina.')
}

/**
 * Cambia el grupo sin pisar a otro que lo cambió al mismo tiempo (reintenta si cambió).
 * `fn` devuelve lo que hay que guardar; puede tirar error para cortar.
 */
async function mutate(id: string, fn: (g: GroupDoc) => Partial<GroupDoc>) {
  for (let i = 0; i < 6; i++) {
    const g = await groupDoc(id)
    const set = fn(g)
    const r = await col(COLLECTIONS.groupOrders).updateOne({ _id: id, v: g.v }, { $set: { ...set, v: g.v + 1 } })
    if (r.matchedCount) {
      broadcast('grupo')
      return { ...g, ...set, v: g.v + 1 } as GroupDoc
    }
  }
  throw conflict('Hay mucho movimiento, probá de nuevo')
}

// ---------- Precios de cada uno ----------

type Priced = Omit<Paid, 'at'>

const EMPTY: Priced = { lines: [], subtotal: 0, discounts: [], total: 0, stamps: 0, reward: false }

/** Lo que le toca pagar a una persona: sus cosas con SUS descuentos (si entró con su cuenta). */
function priceOf(catalog: Catalog, promo: Promo | null, m: MemberDoc, items: GroupItem[]): Priced {
  const linked = !!m.customerId
  const lines: CartLine[] = items
    .filter((i) => i.memberId === m.id)
    // El premio es de la cuenta: sin cuenta, no corre.
    .map((i) => (!linked && i.line.type !== 'product' && i.line.reward ? { ...i.line, reward: false } : i.line))
  if (!lines.length) return EMPTY
  const frozen = freezeLines(catalog, lines)
  const reward = linked && lines.some((l) => l.type !== 'product' && l.reward)
  const discounts = discountsFor(catalog, lines, frozen.total, { reward, percent: linked ? promo?.percent ?? 0 : 0, promoTitle: promo?.title })
  const off = discounts.reduce((s, d) => s + d.amount, 0)
  return { lines: frozen.lines, subtotal: frozen.total, discounts, total: Math.max(0, frozen.total - off), stamps: stampsOf(frozen.lines), reward }
}

function publicGroup(g: GroupDoc, catalog: Catalog, promo: Promo | null, order: { number: number; status: OrderStatus } | null): GroupOrder {
  const members: GroupMember[] = g.members.map((m) => {
    let p: Priced = m.paid ?? EMPTY
    if (!m.paid) {
      try { p = priceOf(catalog, promo, m, g.items) } catch { p = EMPTY }
    }
    return {
      id: m.id, name: m.name, host: m.id === g.hostId, linked: !!m.customerId, paid: !!m.paid,
      subtotal: p.subtotal, discounts: p.discounts, total: p.total, stamps: m.paid ? stampsOf(m.paid.lines) : p.stamps,
    }
  })
  return {
    id: g._id, hostName: hostOf(g).name, status: g.status === 'closing' ? 'open' : g.status, payMode: g.payMode,
    pickupAt: g.pickupAt, closesAt: g.closesAt, pickerId: g.pickerId, orderId: g.orderId, order,
    createdAt: g.createdAt, members, items: g.items, total: members.reduce((s, m) => s + m.total, 0),
  }
}

// ---------- Armar, sumarse y elegir ----------

export async function createGroup(input: { hostName: string; pickupAt: string; payMode: GroupPayMode }, customerId: string | null) {
  if (!mpAvailable()) throw badRequest('Los pedidos de grupo se pagan con Mercado Pago, que no está disponible ahora.')
  const shop = await getShop()
  if (shop.setupPending) throw badRequest('El local todavía no está abierto')
  const pickupAt = await checkSlot(shop, input.pickupAt, 0)
  const at = Date.parse(pickupAt)
  if (dayOf(at) > dayOf(Date.now() + 86400_000)) throw badRequest('Los pedidos de grupo son para hoy o mañana.')
  const closesAt = at - GROUP_CLOSE_MINUTES * 60_000
  if (closesAt <= Date.now() + 5 * 60_000) throw badRequest('Ese horario está muy cerca: elegí uno un poco más tarde.')
  const open = await col(COLLECTIONS.groupOrders).countDocuments({ status: 'open' })
  if (open >= MAX_OPEN) throw new HttpError(429, 'Hay muchos pedidos de grupo abiertos. Probá en un rato.')
  const host: MemberDoc = { id: randomUUID(), key: newKey(), name: input.hostName, customerId, joinedAt: nowIso(), paid: null, pushSubs: [] }
  const doc: GroupDoc = {
    _id: randomUUID(), hostId: host.id, status: 'open', payMode: input.payMode, pickupAt, closesAt: new Date(closesAt).toISOString(),
    pickerId: host.id, note: '', orderId: null, createdAt: nowIso(), members: [host], items: [], v: 0,
  }
  await col(COLLECTIONS.groupOrders).insertOne(doc as unknown as Doc)
  return { id: doc._id, memberId: host.id, key: host.key }
}

export async function getGroup(id: string): Promise<GroupOrder | null> {
  let g = await findGroup(id)
  if (!g) return null
  if (g.status === 'open' && Date.parse(g.closesAt) <= Date.now()) {
    await closeGroup(id).catch((e) => logger.warn({ err: e }, 'No se pudo cerrar el grupo'))
    g = (await findGroup(id))!
  }
  const [catalog, promo] = await Promise.all([getCatalog(), bestPromo()])
  let order: { number: number; status: OrderStatus } | null = null
  if (g.orderId) {
    const o = await col(COLLECTIONS.orders).findOne({ _id: g.orderId })
    if (o) order = { number: o.number as number, status: o.status as OrderStatus }
  }
  return publicGroup(g, catalog, promo, order)
}

/**
 * Sumarse al grupo (o actualizar su nombre o su cuenta, si ya estaba: con su clave).
 * Con cuenta, lo suyo suma sellos y usa sus promos.
 */
export async function joinGroup(id: string, input: { name: string; memberId?: string; key?: string }, customerId: string | null) {
  let out = { memberId: '', key: '' }
  await mutate(id, (g) => {
    assertOpen(g)
    const prev = input.memberId && input.key ? g.members.find((m) => m.id === input.memberId && m.key === input.key) : null
    if (prev) {
      out = { memberId: prev.id, key: prev.key }
      // Una vez que pagó, su cuenta queda como estaba (ya se calcularon sus descuentos).
      const linkTo = prev.paid ? prev.customerId : customerId ?? prev.customerId
      return { members: g.members.map((m) => (m.id === prev.id ? { ...m, name: input.name, customerId: linkTo } : m)) }
    }
    if (customerId && g.members.some((m) => m.customerId === customerId)) {
      // Ya estaba con esta cuenta (desde otro celular): entra como esa persona.
      const m = g.members.find((x) => x.customerId === customerId)!
      out = { memberId: m.id, key: m.key }
      return {}
    }
    if (g.members.length >= GROUP_MAX_MEMBERS) throw conflict(`El grupo ya tiene ${GROUP_MAX_MEMBERS} personas.`)
    const m: MemberDoc = { id: randomUUID(), key: newKey(), name: input.name, customerId, joinedAt: nowIso(), paid: null, pushSubs: [] }
    out = { memberId: m.id, key: m.key }
    return { members: [...g.members, m] }
  })
  return out
}

/** Vincula solo la parte de una persona que pagó sin cuenta. */
export async function linkPaidGroupMember(id: string, memberId: string, key: string, customerId: string) {
  await mutate(id, (g) => {
    const m = memberOf(g, memberId, key)
    if (g.status !== 'sent' || !m.paid) throw conflict('Todavía no se puede sumar esta parte a tu cuenta.')
    if (Date.now() - Date.parse(m.paid.at) > 7 * 86400_000) throw badRequest('Este pedido es muy viejo para sumar sellos.')
    if (m.customerId && m.customerId !== customerId) throw badRequest('Esta parte ya está en otra cuenta.')
    if (g.members.some((x) => x.id !== m.id && x.customerId === customerId)) throw badRequest('Esta cuenta ya está vinculada a otra persona del grupo.')
    if (m.customerId) return {}
    return { members: g.members.map((x) => x.id === m.id ? { ...x, customerId, linkedAfterPayment: true } : x) }
  })
  notifyCustomer(customerId)
  broadcast('customers', { staffOnly: true })
}

/** ¿Puede tocar lo suyo? Si ya pagó, no (en "Pago yo todo", hasta que el que organiza paga). */
function assertEditable(g: GroupDoc, m: MemberDoc) {
  assertOpen(g)
  if (m.paid) throw conflict('Ya pagaste lo tuyo: no se puede cambiar.')
}

export async function addToGroup(id: string, memberId: string, key: string, lines: CartLine[]) {
  // Validamos contra el menú actual antes de sumarlo (que no explote al pagar).
  const catalog = await getCatalog()
  try {
    freezeLines(catalog, lines)
  } catch (e) {
    throw badRequest((e as Error).message)
  }
  const added = nowIso()
  await mutate(id, (g) => {
    const m = memberOf(g, memberId, key)
    assertEditable(g, m)
    if (g.items.length + lines.length > GROUP_MAX_ITEMS) throw badRequest('El grupo ya tiene demasiadas cosas')
    const rewards = [...g.items.filter((i) => i.memberId === m.id).map((i) => i.line), ...lines].filter((l) => l.type !== 'product' && l.reward).length
    if (rewards > 1) throw badRequest('El premio se usa en un solo sánguche.')
    return { items: [...g.items, ...lines.map((line) => ({ id: randomUUID(), memberId: m.id, who: m.name, line: { ...line, who: m.name }, addedAt: added }))] }
  })
}

export async function removeFromGroup(id: string, itemId: string, memberId: string, key: string) {
  await mutate(id, (g) => {
    const m = memberOf(g, memberId, key)
    const it = g.items.find((x) => x.id === itemId)
    if (!it) return {}
    if (it.memberId !== m.id) throw new HttpError(403, 'Solo podés quitar lo tuyo')
    assertEditable(g, m)
    return { items: g.items.filter((x) => x.id !== itemId) }
  })
}

/** El que organiza elige quién lo retira. Con `send`, si ya pagaron todos, sale ya para la cocina. */
export async function setPicker(id: string, memberId: string, key: string, pickerId: string, note: string, send: boolean) {
  const g = await mutate(id, (g) => {
    assertHost(g, memberId, key)
    assertOpen(g)
    if (!g.members.some((m) => m.id === pickerId)) throw badRequest('Esa persona no está en el grupo')
    return { pickerId, note }
  })
  if (send && g.payMode === 'each') {
    const withItems = g.members.filter((m) => g.items.some((i) => i.memberId === m.id))
    if (withItems.length && withItems.every((m) => m.paid)) await closeGroup(id)
  }
}

// ---------- Pagar ----------

/**
 * Empieza el pago: cada uno lo suyo, o (en "Pago yo todo") el que organiza, todo.
 * Por ahora solo el checkout de prueba; con el token de Mercado Pago todavía no.
 */
export async function startGroupPay(id: string, memberId: string, key: string): Promise<{ url: string }> {
  const g = await groupDoc(id)
  const m = memberOf(g, memberId, key)
  assertEditable(g, m)
  if (g.payMode === 'host' && m.id !== g.hostId) throw badRequest(`En este grupo paga todo ${hostOf(g).name}.`)
  const items = g.payMode === 'host' ? g.items : g.items.filter((i) => i.memberId === m.id)
  if (!items.length) throw badRequest(g.payMode === 'host' ? 'Todavía nadie sumó nada' : 'Primero elegí lo tuyo')
  if (mpMode() !== 'simulado') throw new HttpError(503, 'El pago de los pedidos de grupo todavía no está disponible.')
  return { url: `/pago-prueba/grupo/${g._id}?m=${m.id}` }
}

/** Pago de prueba (solo sin token y fuera de producción): aprueba o rechaza. */
export async function simulateGroupPay(id: string, memberId: string, key: string, result: 'approved' | 'rejected') {
  if (mpMode() !== 'simulado') throw new HttpError(404, 'No existe esa ruta')
  if (result !== 'approved') return
  await markPaid(id, memberId, key)
}

async function markPaid(id: string, memberId: string, key: string) {
  const [catalog, promo] = await Promise.all([getCatalog(), bestPromo()])
  const at = nowIso()
  const payers = new Set<string>()
  // Premios: que lo tenga de verdad (puede haberlo usado en otro pedido mientras tanto).
  const pre = await groupDoc(id)
  for (const x of pre.members) {
    const usesReward = x.customerId && pre.items.some((i) => i.memberId === x.id && i.line.type !== 'product' && i.line.reward)
    if (usesReward && !x.paid && (pre.payMode === 'host' || x.id === memberId) && !(await canUseReward(x.customerId!))) {
      throw badRequest(`${x.name} ya no tiene el premio para usar. Que lo saque de lo suyo.`)
    }
  }
  const g = await mutate(id, (g) => {
    const m = memberOf(g, memberId, key)
    assertEditable(g, m)
    const who = g.payMode === 'host' ? g.members : [m]
    let members: MemberDoc[]
    try {
      members = g.members.map((x) => {
        if (!who.includes(x) || x.paid || !g.items.some((i) => i.memberId === x.id)) return x
        payers.add(x.id)
        return { ...x, paid: { at, ...priceOf(catalog, promo, x, g.items) } }
      })
    } catch (e) {
      throw badRequest((e as Error).message)
    }
    return { members }
  })
  // "Pago yo todo": ya está, sale para la cocina.
  if (g.payMode === 'host') await closeGroup(id)
}

export async function saveGroupPush(id: string, memberId: string, key: string, sub: PushSubscriptionJSON) {
  await mutate(id, (g) => {
    const m = memberOf(g, memberId, key)
    const subs = [...m.pushSubs.filter((s) => s.endpoint !== sub.endpoint).slice(-2), sub]
    return { members: g.members.map((x) => (x.id === m.id ? { ...x, pushSubs: subs } : x)) }
  })
}

// ---------- Cerrar y cancelar ----------

/**
 * Cierra el grupo: lo pagado va a la cocina como un solo pedido a nombre de quien lo
 * retira; lo que no se pagó sale. Si nadie pagó, el grupo queda "cerrado sin pagos".
 */
export async function closeGroup(id: string) {
  const g = await findGroup(id)
  if (!g || g.status !== 'open') return
  // "Lo reservamos" para que dos cierres a la vez no creen dos pedidos.
  const lock = await col(COLLECTIONS.groupOrders).updateOne({ _id: id, status: 'open', v: g.v }, { $set: { status: 'closing', v: g.v + 1 } })
  if (!lock.matchedCount) return
  const paid = g.members.filter((m) => m.paid)
  const items = g.items.filter((i) => paid.some((m) => m.id === i.memberId))
  if (!paid.length) {
    await col(COLLECTIONS.groupOrders).updateOne({ _id: id }, { $set: { status: 'expired', items: [] } })
    broadcast('grupo')
    return
  }
  // Si el que iba a retirar no pagó (y salió del pedido), lo retira el que organiza.
  const picker = paid.find((m) => m.id === g.pickerId) ?? g.members.find((m) => m.id === g.pickerId) ?? hostOf(g)
  const merged = new Map<string, number>()
  for (const d of paid.flatMap((m) => m.paid!.discounts)) merged.set(d.label, (merged.get(d.label) ?? 0) + d.amount)
  try {
    const order = await placeGroupOrder({
      groupId: id,
      customerName: picker.name,
      note: g.note,
      lines: paid.flatMap((m) => m.paid!.lines),
      subtotal: paid.reduce((s, m) => s + m.paid!.subtotal, 0),
      discounts: [...merged].map(([label, amount]) => ({ label, amount })),
      total: paid.reduce((s, m) => s + m.paid!.total, 0),
      pickupAt: g.pickupAt,
    })
    await col(COLLECTIONS.groupOrders).updateOne({ _id: id }, { $set: { status: 'sent', orderId: order.id, items, pickerId: picker.id } })
    for (const m of paid) if (m.customerId) await creditGroupStamps(m.customerId, m.paid!.stamps, m.paid!.reward ? 1 : 0)
  } catch (e) {
    await col(COLLECTIONS.groupOrders).updateOne({ _id: id, status: 'closing' }, { $set: { status: 'open' } })
    throw e
  }
  broadcast('grupo')
}

/**
 * El que organiza lo cancela: solo mientras nadie pagó y hasta la anticipación para pedidos
 * con horario (30 o 60 min antes de retirar). A todos les llega el aviso.
 */
export async function cancelGroup(id: string, memberId: string, key: string) {
  const lead = schedulingOf(await getShop()).leadMinutes
  const g = await mutate(id, (g) => {
    assertHost(g, memberId, key)
    assertOpen(g)
    if (g.members.some((m) => m.paid)) throw conflict('Ya pagó alguien: el pedido de grupo no se puede cancelar.')
    if (!cancelOpen(g.pickupAt, lead)) throw conflict(`Ya no se puede cancelar: falta menos de ${lead === 60 ? '1 hora' : `${lead} minutos`} para retirarlo.`)
    return { status: 'cancelled' }
  })
  const host = hostOf(g)
  await Promise.all(g.members.filter((m) => m.id !== host.id && m.pushSubs.length).map((m) => sendPush(m.pushSubs, {
    title: 'Se canceló el pedido de grupo',
    body: `${host.name} lo canceló.`,
    url: `/grupo/${id}`,
    tag: `grupo-${id}`,
  }).catch(() => [])))
}

/** Lo llama el servidor cada 30 segundos: cierra los grupos a los que les llegó la hora. */
export async function closeDueGroups(now = Date.now()) {
  const due = (await col(COLLECTIONS.groupOrders).find({ status: 'open', closesAt: { $lte: new Date(now).toISOString() } }).toArray()) as unknown as GroupDoc[]
  for (const g of due) await closeGroup(g._id).catch((e) => logger.error({ err: e, groupId: g._id }, 'No se pudo cerrar el grupo'))
  return due.length
}
