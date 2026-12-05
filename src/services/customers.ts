import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import type { CookieOptions } from 'express'
import { env, isProd, mailEnabled } from '../config/env.js'
import { col, COLLECTIONS, fromDoc, fromDocs, isDuplicateKey, type Doc } from '../db/mongo.js'
import { nowIso } from '../lib/dates.js'
import { badRequest, HttpError, notFound } from '../lib/errors.js'
import { logger } from '../lib/logger.js'
import {
  stampBalance, stampsOf, WINBACK_DAYS, WINBACK_MIN_ORDERS,
  type CustomerMe, type CustomerRow, type MailLog, type Offer, type Promo, type StampMove, type WinbackAnswer,
} from '../shared/loyalty.js'
import type { Order, PushSubscriptionJSON } from '../shared/types.js'
import { sendMail } from './mail.js'
import { broadcast, notifyAllCustomers, notifyCustomer } from '../realtime/hub.js'

/** Cambió algo de un cliente: lo ve al instante en sus pantallas y el panel en "Clientes". */
function changed(customerId?: string | null) {
  notifyCustomer(customerId)
  broadcast('customers', { staffOnly: true })
}
import { sendPush } from './push.js'

/**
 * Cuentas de los clientes: se entra con un código que llega al mail (sin contraseña).
 * La sesión es aparte de la del panel (otra cookie) y dura un año: la próxima vez que
 * escanea el QR ya está adentro.
 */

type CustomerDoc = {
  id: string
  email: string
  name: string
  createdAt: string
  promos: boolean
  pushSubs?: PushSubscriptionJSON[]
  /** Sellos sumados, sacados o canjeados a mano desde el panel. */
  adjustments?: StampMove[]
  winbackToken?: string | null
  /** El último pedido por el que ya le preguntamos "¿por qué dejaste de venir?". */
  winbackOrderAt?: string | null
  lastLoginAt?: string | null
}

export const CUSTOMER_COOKIE = 'le_cliente'
const SESSION_DAYS = 365
const CODE_MINUTES = 10
const CODE_ATTEMPTS = 5
/** En localhost (sin Resend) este código entra siempre, para probar sin mails. Nunca en producción. */
export const TEST_CODE = '1234'
const testMode = () => !isProd && !mailEnabled()

const sha = (s: string) => createHash('sha256').update(s).digest('hex')

export function customerCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    path: '/',
    maxAge: SESSION_DAYS * 86400_000,
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
  }
}

export async function customerById(id: string) {
  return fromDoc<CustomerDoc>(await col(COLLECTIONS.customers).findOne({ _id: id }))
}

export async function customerFromToken(token: string | undefined): Promise<CustomerDoc | null> {
  if (!token || token.length > 100) return null
  const s = await col(COLLECTIONS.customerSessions).findOne({ _id: sha(token) })
  if (!s || new Date(s.expiresAt).getTime() < Date.now()) return null
  return customerById(s.customerId)
}

async function createCustomerSession(customerId: string) {
  const token = randomBytes(32).toString('base64url')
  await col(COLLECTIONS.customerSessions).insertOne({
    _id: sha(token), customerId, createdAt: nowIso(), expiresAt: new Date(Date.now() + SESSION_DAYS * 86400_000),
  })
  return token
}

export async function destroyCustomerSession(token: string | undefined) {
  if (token) await col(COLLECTIONS.customerSessions).deleteOne({ _id: sha(token) })
}

// ---------- Código por mail ----------

/** Manda el código de 6 números. En localhost sin Resend avisa que se puede entrar con 1234. */
export async function requestCode(email: string): Promise<{ test?: boolean }> {
  if (isProd && !mailEnabled()) throw new HttpError(503, 'Todavía no podemos mandar mails. Probá más tarde.')
  const prev = await col(COLLECTIONS.loginCodes).findOne({ _id: email })
  if (prev && Date.now() - Date.parse(prev.createdAt) < 30_000) throw new HttpError(429, 'Ya te mandamos un código. Esperá unos segundos para pedir otro.')
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  await col(COLLECTIONS.loginCodes).replaceOne(
    { _id: email },
    { _id: email, hash: sha(`${email}:${code}`), attempts: 0, createdAt: nowIso(), expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000) },
    { upsert: true },
  )
  await sendMail({
    to: email,
    subject: `${code} es tu código de La Esquina 🥪`,
    text: `Tu código para entrar es: ${code}\n\nVence en ${CODE_MINUTES} minutos. Si no lo pediste vos, ignorá este mail.`,
  })
  return testMode() ? { test: true } : {}
}

async function checkCode(email: string, code: string) {
  const doc = await col(COLLECTIONS.loginCodes).findOne({ _id: email })
  if (!doc || new Date(doc.expiresAt).getTime() < Date.now()) throw badRequest('El código venció. Pedí otro.')
  if (doc.attempts >= CODE_ATTEMPTS) {
    await col(COLLECTIONS.loginCodes).deleteOne({ _id: email })
    throw badRequest('Demasiados intentos. Pedí otro código.')
  }
  if (testMode() && code === TEST_CODE) {
    await col(COLLECTIONS.loginCodes).deleteOne({ _id: email })
    return
  }
  const a = Buffer.from(sha(`${email}:${code}`)), b = Buffer.from(String(doc.hash))
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    await col(COLLECTIONS.loginCodes).updateOne({ _id: email }, { $inc: { attempts: 1 } })
    throw badRequest('El código no es correcto.')
  }
  await col(COLLECTIONS.loginCodes).deleteOne({ _id: email })
}

/**
 * Entra (o crea la cuenta) con el código. Si viene `orderId`, ese pedido pasa a la cuenta
 * y ya suma sus sellos (la primera compra, la que se hizo sin cuenta).
 */
export async function verifyCode(input: { email: string; code: string; name?: string; promos?: boolean; orderId?: string }) {
  await checkCode(input.email, input.code)
  let c = fromDoc<CustomerDoc>(await col(COLLECTIONS.customers).findOne({ email: input.email }))
  const order = input.orderId ? fromDoc<Order>(await col(COLLECTIONS.orders).findOne({ _id: input.orderId })) : null
  let created = false
  if (!c) {
    const name = (input.name?.trim() || order?.customerName || input.email.split('@')[0]).slice(0, 40)
    c = { id: randomUUID(), email: input.email, name, createdAt: nowIso(), promos: input.promos ?? true, pushSubs: [], adjustments: [] }
    try {
      const { id, ...rest } = c
      await col(COLLECTIONS.customers).insertOne({ _id: id, ...rest })
      created = true
    } catch (e) {
      if (!isDuplicateKey(e)) throw e
      c = fromDoc<CustomerDoc>(await col(COLLECTIONS.customers).findOne({ email: input.email }))!
    }
  }
  // Un pedido de grupo no pasa entero a una cuenta: cada uno suma lo suyo desde el grupo.
  if (order && !order.groupId) await linkOrder(c.id, order.id)
  await col(COLLECTIONS.customers).updateOne({ _id: c.id }, { $set: { lastLoginAt: nowIso() } })
  changed(c.id)
  return { token: await createCustomerSession(c.id), created, customerId: c.id }
}

/** Pasa un pedido hecho sin cuenta a la cuenta (si no es de otra y es de los últimos 7 días). */
export async function linkOrder(customerId: string, orderId: string) {
  const o = await col(COLLECTIONS.orders).findOne({ _id: orderId })
  if (!o) throw notFound('No existe el pedido')
  if (o.groupId) throw badRequest('Los sellos de un pedido de grupo se suman desde la página del grupo.')
  if (o.customerId === customerId) return
  if (o.customerId) throw badRequest('Ese pedido ya está en otra cuenta.')
  if (Date.now() - Date.parse(o.createdAt) > 7 * 86400_000) throw badRequest('Ese pedido es muy viejo para sumar sellos.')
  await col(COLLECTIONS.orders).updateOne({ _id: orderId, customerId: null }, { $set: { customerId } })
  changed(customerId)
}

// ---------- Sellos ----------

/** Pedidos cobrados de la cuenta. */
async function paidOrders(customerId: string) {
  const docs = await col(COLLECTIONS.orders).find({ customerId }, { sort: { createdAt: -1 }, limit: 2000 }).toArray()
  return fromDocs<Order>(docs).filter((o) => o.paidAt && o.status !== 'cancelled' && !o.groupId)
}

const movesOf = (orders: Order[], c: CustomerDoc): StampMove[] => [
  ...orders.map((o) => ({ at: o.paidAt!, earned: stampsOf(o.lines), redeemed: o.lines.some((l) => l.type !== 'product' && l.reward) ? 1 : 0 })),
  ...(c.adjustments ?? []),
]

async function lateGroupMoves(customerId: string): Promise<StampMove[]> {
  const groups = await col(COLLECTIONS.groupOrders).find({ status: 'sent' }).toArray()
  return groups.flatMap((g) => ((g.members ?? []) as { customerId: string | null; linkedAfterPayment?: boolean; paid: { at: string; lines: Order['lines'] } | null }[])
    .filter((m) => m.customerId === customerId && m.linkedAfterPayment && m.paid)
    .map((m) => ({ at: m.paid!.at, earned: stampsOf(m.paid!.lines), redeemed: 0 })))
}

export async function balanceOf(c: CustomerDoc) {
  const [orders, groupMoves] = await Promise.all([paidOrders(c.id), lateGroupMoves(c.id)])
  return stampBalance([...movesOf(orders, c), ...groupMoves])
}

/** Premios ya reservados en pedidos sin pagar (para no usar el mismo premio dos veces). */
async function pendingRewards(customerId: string) {
  const docs = await col(COLLECTIONS.orders).find({ customerId, status: 'pending' }).toArray()
  const fresh = Date.now() - 15 * 60_000
  const inOrders = fromDocs<Order>(docs).filter((o) => Date.parse(o.createdAt) > fresh && o.lines.some((l) => l.type !== 'product' && l.reward)).length
  // En pedidos de grupo abiertos: el premio queda reservado desde que paga su parte.
  const groups = (await col(COLLECTIONS.groupOrders).find({ status: { $in: ['open', 'closing'] } }).toArray()) as unknown as {
    members?: { customerId: string | null; paid: { reward: boolean } | null }[]
  }[]
  const inGroups = groups.reduce((n, g) => n + (g.members ?? []).filter((m) => m.customerId === customerId && m.paid?.reward).length, 0)
  return inOrders + inGroups
}

/** Lo que pagó en un pedido de grupo ya salió a la cocina: suma sus sellos (y usa su premio). */
export async function creditGroupStamps(customerId: string, earned: number, redeemed: number) {
  const c = await customerById(customerId)
  if (!c || (!earned && !redeemed)) return
  const move: StampMove = { at: nowIso(), earned, redeemed }
  await col(COLLECTIONS.customers).updateOne({ _id: customerId }, { $push: { adjustments: move } as never })
  changed(customerId)
}

/** ¿Puede usar un premio en un pedido nuevo? */
export async function canUseReward(customerId: string) {
  const c = await customerById(customerId)
  if (!c) return false
  const { rewards } = await balanceOf(c)
  return rewards - (await pendingRewards(customerId)) > 0
}

// ---------- Promos ----------

export async function activePromos(now = Date.now()): Promise<Promo[]> {
  const all = fromDocs<Promo>(await col(COLLECTIONS.promos).find({}, { sort: { createdAt: -1 } }).toArray())
  return all.filter((p) => Date.parse(p.startsAt) <= now && (!p.endsAt || Date.parse(p.endsAt) > now))
}

/** La promo con más descuento vigente (para aplicar al pedido). */
export async function bestPromo() {
  const ps = (await activePromos()).filter((p) => p.percent > 0)
  return ps.sort((a, b) => b.percent - a.percent)[0] ?? null
}

export const toOffer = (p: Promo): Offer => ({ id: p.id, title: p.title, body: p.body, percent: p.percent, endsAt: p.endsAt })

// ---------- Lo que ve el cliente ----------

export async function customerMe(c: CustomerDoc): Promise<CustomerMe> {
  const b = await balanceOf(c)
  const pending = await pendingRewards(c.id)
  return {
    id: c.id, email: c.email, name: c.name, promos: c.promos, push: !!c.pushSubs?.length,
    stamps: b.stamps, rewards: Math.max(0, b.rewards - pending), nextExpiry: b.nextExpiry,
    offers: (await activePromos()).map(toOffer),
  }
}

export async function updateCustomer(id: string, patch: { name?: string; promos?: boolean }) {
  const set: Record<string, unknown> = {}
  if (patch.name !== undefined) set.name = patch.name
  if (patch.promos !== undefined) set.promos = patch.promos
  if (Object.keys(set).length) await col(COLLECTIONS.customers).updateOne({ _id: id }, { $set: set })
  changed(id)
}

export async function saveCustomerPush(id: string, sub: PushSubscriptionJSON) {
  const c = await customerById(id)
  if (!c) throw notFound('No existe la cuenta')
  // Hasta 5 celulares por cuenta.
  const subs = (c.pushSubs ?? []).filter((x) => x.endpoint !== sub.endpoint).slice(-4)
  await col(COLLECTIONS.customers).updateOne({ _id: id }, { $set: { pushSubs: [...subs, sub] } })
  changed(id)
}

export async function removeCustomerPush(id: string, endpoint: string) {
  const c = await customerById(id)
  if (!c) return
  await col(COLLECTIONS.customers).updateOne({ _id: id }, { $set: { pushSubs: (c.pushSubs ?? []).filter((x) => x.endpoint !== endpoint) } })
  changed(id)
}

/** Borrar la cuenta: los pedidos quedan (son del local) pero sin la cuenta. */
export async function deleteCustomer(id: string) {
  // Primero el aviso (sus otras pantallas recargan y quedan sin cuenta).
  setTimeout(() => changed(id), 200)
  await col(COLLECTIONS.orders).updateMany({ customerId: id }, { $set: { customerId: null } })
  await col(COLLECTIONS.customerSessions).deleteMany({ customerId: id })
  await col(COLLECTIONS.winback).deleteMany({ customerId: id })
  // Su mail sale también del registro de mails enviados y de los códigos para entrar.
  const c = await customerById(id)
  if (c) {
    await col(COLLECTIONS.mailLog).deleteMany({ to: c.email })
    await col(COLLECTIONS.loginCodes).deleteOne({ _id: c.email })
  }
  // Y de los pedidos de grupo: su parte queda sin cuenta.
  const groups = (await col(COLLECTIONS.groupOrders).find({}).toArray()) as unknown as { _id: string; members: { customerId: string | null }[] }[]
  for (const g of groups.filter((x) => x.members?.some((m) => m.customerId === id))) {
    await col(COLLECTIONS.groupOrders).updateOne({ _id: g._id }, { $set: { members: g.members.map((m) => (m.customerId === id ? { ...m, customerId: null } : m)) } })
  }
  await col(COLLECTIONS.customers).deleteOne({ _id: id })
}

// ---------- Avisos (push, y si no tiene, mail) ----------

/** Le manda un push a todos sus celulares. Devuelve si llegó a alguno. */
async function pushCustomer(c: CustomerDoc, payload: { title: string; body: string; url: string; tag: string }) {
  const subs = c.pushSubs ?? []
  if (!subs.length) return false
  const gone = await sendPush(subs, payload)
  if (gone.length) await col(COLLECTIONS.customers).updateOne({ _id: c.id }, { $set: { pushSubs: subs.filter((s) => !gone.includes(s.endpoint)) } })
  return subs.length > gone.length
}

const front = (path: string) => `${env.FRONT_URL.replace(/\/+$/, '')}${path}`

/** "¿Por qué dejaste de venir?": por aviso si tiene avisos; si no, por mail. Nunca las dos cosas. */
export async function sendWinback(customerId: string, lastOrderAt?: string | null) {
  const c = await customerById(customerId)
  if (!c) throw notFound('No existe la cuenta')
  // A mano desde el panel: cuenta como preguntado por su última compra (así a los 20 días no se le pregunta otra vez).
  if (lastOrderAt === undefined) lastOrderAt = (await paidOrders(c.id)).map((o) => o.paidAt!).sort().at(-1) ?? null
  const token = randomBytes(18).toString('base64url')
  await col(COLLECTIONS.customers).updateOne({ _id: c.id }, { $set: { winbackToken: token, winbackOrderAt: lastOrderAt } })
  broadcast('customers', { staffOnly: true })
  const url = `/volve/${token}`
  const first = c.name.split(' ')[0]
  // Si tiene avisos en el celular, va por aviso (solo eso). Si no tiene (iPhone, navegador sin avisos), por mail.
  // El link lleva a elegir el motivo con un toque.
  const pushed = await pushCustomer(c, {
    title: `${first}, te extrañamos`,
    body: 'Hace unas semanas que no venís. ¿Por qué? Tocá y elegí el motivo: nos ayuda a mejorar.',
    url, tag: 'volve',
  })
  if (pushed) return 'push' as const
  await sendMail({
    to: c.email,
    subject: `${first}, te extrañamos`,
    text: `Hola ${first}:\n\nHace unas semanas que no pasás por La Esquina y queremos saber por qué. Nos ayuda a mejorar.`,
    cta: { label: 'Elegir el motivo', url: front(url) },
  })
  return 'mail' as const
}

/**
 * Lo corre el servidor cada tanto: a quien compró 3 veces o más y hace 20 días que no compra,
 * le pregunta una sola vez (hasta que vuelva a comprar).
 */
export async function runWinback(now = Date.now()) {
  const customers = fromDocs<CustomerDoc>(await col(COLLECTIONS.customers).find({}).toArray())
  let sent = 0
  for (const c of customers) {
    const orders = await paidOrders(c.id)
    if (orders.length < WINBACK_MIN_ORDERS) continue
    const last = orders.map((o) => o.paidAt!).sort().at(-1)!
    if (now - Date.parse(last) < WINBACK_DAYS * 86400_000) continue
    if (c.winbackOrderAt === last) continue
    try {
      await sendWinback(c.id, last)
      sent++
    } catch (e) {
      logger.warn({ err: e }, 'No se pudo mandar el "¿por qué dejaste de venir?"')
    }
  }
  return sent
}

export async function winbackByToken(token: string) {
  const c = fromDoc<CustomerDoc>(await col(COLLECTIONS.customers).findOne({ winbackToken: token }))
  if (!c) throw notFound('Este link ya no sirve')
  return c
}

export async function answerWinback(token: string, reason: string, comment: string) {
  const c = await winbackByToken(token)
  await col(COLLECTIONS.winback).insertOne({ _id: randomUUID(), customerId: c.id, name: c.name, reason, comment, at: nowIso() })
  await col(COLLECTIONS.customers).updateOne({ _id: c.id }, { $set: { winbackToken: null } })
  broadcast('customers', { staffOnly: true })
}

// ---------- Panel ----------

export async function listCustomers(): Promise<CustomerRow[]> {
  const customers = fromDocs<CustomerDoc>(await col(COLLECTIONS.customers).find({}, { sort: { createdAt: -1 }, limit: 2000 }).toArray())
  return Promise.all(customers.map(async (c) => {
    const orders = await paidOrders(c.id)
    const b = stampBalance([...movesOf(orders, c), ...(await lateGroupMoves(c.id))])
    const last = orders.map((o) => o.paidAt!).sort().at(-1) ?? null
    const winbackAsked = !!last && c.winbackOrderAt === last
    return {
      id: c.id, name: c.name, email: c.email, createdAt: c.createdAt, orders: orders.length,
      lastOrderAt: last,
      stamps: b.stamps, rewards: b.rewards, push: !!c.pushSubs?.length, promos: c.promos,
      winbackAsked,
      winbackAt: last && orders.length >= WINBACK_MIN_ORDERS && !winbackAsked ? new Date(Date.parse(last) + WINBACK_DAYS * 86400_000).toISOString() : null,
    }
  }))
}

/** Arreglos a mano desde el panel: sumar o sacar un sello, o canjear un premio en la caja. */
export async function adjustStamps(id: string, action: 'add' | 'remove' | 'redeem') {
  const c = await customerById(id)
  if (!c) throw notFound('No existe la cuenta')
  const b = await balanceOf(c)
  if (action === 'remove' && b.stamps < 1) throw badRequest('No tiene sellos para sacar.')
  if (action === 'redeem' && b.rewards < 1) throw badRequest('Todavía no tiene un premio.')
  const move: StampMove = { at: nowIso(), earned: action === 'add' ? 1 : action === 'remove' ? -1 : 0, redeemed: action === 'redeem' ? 1 : 0 }
  await col(COLLECTIONS.customers).updateOne({ _id: id }, { $set: { adjustments: [...(c.adjustments ?? []), move] } })
  changed(id)
}

export async function listPromos() {
  return fromDocs<Promo>(await col(COLLECTIONS.promos).find({}, { sort: { createdAt: -1 }, limit: 200 }).toArray())
}

export async function savePromo(id: string | null, input: { title: string; body: string; percent: number; startsAt: string; endsAt: string | null }) {
  if (input.endsAt && Date.parse(input.endsAt) <= Date.parse(input.startsAt)) throw badRequest('La promo tiene que terminar después de empezar.')
  if (id) {
    const r = await col(COLLECTIONS.promos).updateOne({ _id: id }, { $set: input })
    if (!r.matchedCount) throw notFound('No existe la promo')
    promosChanged()
    return id
  }
  const newId = randomUUID()
  await col(COLLECTIONS.promos).insertOne({ _id: newId, ...input, createdAt: nowIso(), sentAt: null, sentVia: [], sentCount: 0 })
  promosChanged()
  return newId
}

export async function deletePromo(id: string) {
  await col(COLLECTIONS.promos).deleteOne({ _id: id })
  promosChanged()
}

/** Las promos cambiaron: el menú, Mi cuenta y el panel se actualizan solos. */
let lastActive = ''
function promosChanged() {
  lastActive = ''
  broadcast('promos')
  notifyAllCustomers()
}

/**
 * Lo corre el servidor cada minuto: si una promo empezó o terminó por la hora
 * (sin que nadie toque nada), avisa igual para que desaparezca o aparezca sola.
 */
export async function watchPromos(now = Date.now()) {
  const ids = (await activePromos(now)).map((p) => p.id).sort().join(',')
  if (lastActive && ids !== lastActive) { broadcast('promos'); notifyAllCustomers() }
  lastActive = ids
}

/** "hasta hoy a las 23:59", "hasta mañana a las 20:00" o "hasta el viernes 5/12 a las 23:59" (hora de Argentina). */
export function untilText(iso: string, now = Date.now()) {
  const tz = 'America/Argentina/Buenos_Aires'
  const day = (t: number) => new Date(t).toLocaleDateString('en-CA', { timeZone: tz })
  const t = Date.parse(iso)
  const time = new Date(t).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz })
  if (day(t) === day(now)) return `hasta hoy a las ${time}`
  if (day(t) === day(now + 86400_000)) return `hasta mañana a las ${time}`
  const weekday = new Date(t).toLocaleDateString('es-AR', { weekday: 'long', timeZone: tz })
  const [, m, d] = day(t).split('-').map(Number)
  return `hasta el ${weekday} ${d}/${m} a las ${time}`
}

/** El dueño elige cuándo y por dónde: push, mail o los dos. Devuelve a cuántos les llegó. */
export async function sendPromo(id: string, via: { push: boolean; mail: boolean }) {
  const p = fromDoc<Promo>(await col(COLLECTIONS.promos).findOne({ _id: id }))
  if (!p) throw notFound('No existe la promo')
  if (!via.push && !via.mail) throw badRequest('Elegí por dónde mandarla.')
  const customers = fromDocs<CustomerDoc>(await col(COLLECTIONS.customers).find({}).toArray())
  const until = p.endsAt ? ` Vale ${untilText(p.endsAt)}.` : ''
  const off = p.percent > 0 ? ` ${p.percent}% off pidiendo con tu cuenta.` : ''
  let count = 0
  for (const c of customers) {
    let reached = false
    // En el aviso: título con emoji, y hasta cuándo vale.
    if (via.push) reached = await pushCustomer(c, { title: ` ${p.title}`, body: `${p.body}${off}${until}`.trim(), url: '/', tag: `promo-${p.id} 🥪` })
    // Por mail, a quien aceptó promos: siempre que se eligió "Mail", y también si se eligió solo
    // "Aviso" pero ese cliente no tiene avisos (iPhone, navegador sin avisos).
    if (c.promos && (via.mail || !reached)) {
      reached = (await sendMail({
        to: c.email,
        subject: `${p.title} 🥪`,
        text: `Hola ${c.name.split(' ')[0]}:\n\n${p.body}${off}${until}`.trim(),
        cta: { label: 'Pedir ahora', url: front('/') },
      }) || !mailEnabled()) || reached
    }
    if (reached) count++
  }

  const sentVia = [...(via.push ? ['push'] : []), ...(via.mail ? ['mail'] : [])]
  await col(COLLECTIONS.promos).updateOne({ _id: id }, { $set: { sentAt: nowIso(), sentVia, sentCount: count } })
  broadcast('promos', { staffOnly: true })
  return count
}

export async function listWinback(): Promise<WinbackAnswer[]> {
  return fromDocs<WinbackAnswer>(await col(COLLECTIONS.winback).find({}, { sort: { at: -1 }, limit: 300 }).toArray())
}

export async function listMails(): Promise<MailLog[]> {
  return fromDocs<MailLog>(await col(COLLECTIONS.mailLog).find({}, { sort: { at: -1 }, limit: 30 }).toArray())
}

export type { CustomerDoc, Doc }
