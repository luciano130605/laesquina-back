import { randomUUID } from 'node:crypto'
import { col, COLLECTIONS, type Doc } from '../db/mongo.js'
import { nowIso } from '../lib/dates.js'
import { badRequest, conflict, HttpError, notFound } from '../lib/errors.js'
import { isShopOpen } from '../shared/hours.js'
import { freezeLines } from '../shared/pricing.js'
import { GROUP_HOURS, GROUP_MAX_ITEMS, type CartLine, type GroupItem, type GroupOrder } from '../shared/types.js'
import { getCatalog } from './catalog.js'
import { placeOrder } from './orders.js'
import { getShop } from './shop.js'
import { mpAvailable } from '../config/env.js'

/**
 * Pedidos de grupo: cada uno suma lo suyo desde su celular y el organizador
 * los envía como un solo pedido. El `hostToken` (solo lo tiene el organizador)
 * permite enviarlo, cancelarlo o quitar cosas de otros.
 */

type GroupDoc = Omit<GroupOrder, 'id' | 'status'> & { _id: string; status: 'open' | 'sending' | 'sent' | 'cancelled'; hostToken: string; v: number }

async function groupDoc(id: string) {
  const g = (await col(COLLECTIONS.groupOrders).findOne({ _id: id })) as unknown as GroupDoc | null
  if (!g) throw notFound('No existe ese pedido de grupo')
  return g
}

function publicGroup(g: GroupDoc): GroupOrder {
  const expired = g.status === 'open' && g.expiresAt < nowIso()
  const status = expired ? 'expired' : g.status === 'sending' ? 'open' : g.status
  return { id: g._id, hostName: g.hostName, status, orderId: g.orderId, createdAt: g.createdAt, expiresAt: g.expiresAt, items: g.items }
}

function assertOpen(g: GroupDoc) {
  const s = publicGroup(g).status
  if (s === 'expired') throw conflict('Este pedido de grupo venció. Armen uno nuevo.')
  if (s === 'sent') throw conflict('Este pedido ya se envió.')
  if (s === 'cancelled') throw conflict('El organizador canceló este pedido de grupo.')
  if (g.status === 'sending') throw conflict('El pedido se está enviando.')
}

/** Cambia los ítems sin pisar lo que sumó otro al mismo tiempo (reintenta si cambió). */
async function updateItems(id: string, fn: (g: GroupDoc) => GroupItem[]) {
  for (let i = 0; i < 6; i++) {
    const g = await groupDoc(id)
    assertOpen(g)
    const items = fn(g)
    const r = await col(COLLECTIONS.groupOrders).updateOne({ _id: id, v: g.v, status: 'open' }, { $set: { items, v: g.v + 1 } })
    if (r.matchedCount) return
  }
  throw conflict('Hay mucho movimiento, probá de nuevo')
}

export async function createGroup(hostName: string) {
  // Con el local cerrado se puede armar igual si es para retirar más tarde (se paga con Mercado Pago).
  if (!isShopOpen(await getShop()) && !mpAvailable()) throw badRequest('El local está cerrado')
  const open = await col(COLLECTIONS.groupOrders).countDocuments({ status: 'open', expiresAt: { $gt: nowIso() } })
  if (open >= 30) throw new HttpError(429, 'Hay muchos pedidos de grupo abiertos. Probá en un rato.')
  const now = Date.now()
  const doc: GroupDoc = {
    _id: randomUUID(), hostName, status: 'open', orderId: null,
    createdAt: new Date(now).toISOString(), expiresAt: new Date(now + GROUP_HOURS * 3600_000).toISOString(),
    items: [], hostToken: randomUUID(), v: 0,
  }
  await col(COLLECTIONS.groupOrders).insertOne(doc as unknown as Doc)
  return { id: doc._id, hostToken: doc.hostToken }
}

export async function getGroup(id: string) {
  const g = (await col(COLLECTIONS.groupOrders).findOne({ _id: id })) as unknown as GroupDoc | null
  return g ? publicGroup(g) : null
}

export async function addToGroup(id: string, memberId: string, who: string, lines: CartLine[]) {
  assertOpen(await groupDoc(id))
  // Validamos contra el menú actual antes de sumarlo (que no explote al enviar).
  try {
    freezeLines(await getCatalog(), lines)
  } catch (e) {
    throw badRequest((e as Error).message)
  }
  const added = nowIso()
  await updateItems(id, (g) => {
    if (g.items.length + lines.length > GROUP_MAX_ITEMS) throw badRequest('El grupo ya tiene demasiadas cosas')
    return [...g.items, ...lines.map((line) => ({ id: randomUUID(), memberId, who, line: { ...line, who }, addedAt: added }))]
  })
}

export async function removeFromGroup(id: string, itemId: string, memberId: string, hostToken: string) {
  await updateItems(id, (g) => {
    const it = g.items.find((x) => x.id === itemId)
    if (!it) return g.items
    if (it.memberId !== memberId && g.hostToken !== hostToken) throw new HttpError(403, 'Solo podés quitar lo tuyo')
    return g.items.filter((x) => x.id !== itemId)
  })
}

/** El organizador lo envía (y lo paga todo). Con `pickupAt`, es para retirar más tarde. */
export async function sendGroup(id: string, hostToken: string, note: string, pickupAt: string | null = null) {
  const g = await groupDoc(id)
  if (g.hostToken !== hostToken) throw new HttpError(403, 'Solo el organizador puede enviar el pedido')
  if (g.status === 'sent' && g.orderId) return { orderId: g.orderId }
  assertOpen(g)
  if (!g.items.length) throw badRequest('Todavía nadie sumó nada')
  // "Lo reservamos" para que un doble toque no cree dos pedidos.
  const lock = await col(COLLECTIONS.groupOrders).updateOne({ _id: id, status: 'open', v: g.v }, { $set: { status: 'sending' } })
  if (!lock.matchedCount) throw conflict('Alguien cambió el pedido justo ahora. Revisalo y volvé a enviarlo.')
  try {
    const order = await placeOrder(g.hostName, note, g.items.map((i) => ({ ...i.line, who: i.who })), pickupAt)
    await col(COLLECTIONS.groupOrders).updateOne({ _id: id }, { $set: { status: 'sent', orderId: order.id } })
    return { orderId: order.id }
  } catch (e) {
    await col(COLLECTIONS.groupOrders).updateOne({ _id: id, status: 'sending' }, { $set: { status: 'open' } })
    throw e
  }
}

export async function cancelGroup(id: string, hostToken: string) {
  const g = await groupDoc(id)
  if (g.hostToken !== hostToken) throw new HttpError(403, 'Solo el organizador puede cancelarlo')
  if (g.status !== 'open') throw conflict('Este pedido de grupo ya no está abierto')
  await col(COLLECTIONS.groupOrders).updateOne({ _id: id, status: 'open' }, { $set: { status: 'cancelled' } })
}
