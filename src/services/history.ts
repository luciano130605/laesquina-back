import { col, COLLECTIONS, fromDocs } from '../db/mongo.js'
import { dayKeyAR } from '../lib/dates.js'
import { stampsOf, type HistoryOrder, type OrderHistory } from '../shared/loyalty.js'
import type { Order, OrderLine, OrderStatus } from '../shared/types.js'

const monthOf = (iso: string) => dayKeyAR(Date.parse(iso)).slice(0, 7)

type GroupMemberDoc = { name: string; customerId: string | null; paid: { at: string; lines: OrderLine[]; total: number; refundedAt?: string | null } | null }
type GroupDoc = { _id: string; hostId: string; orderId: string | null; members: (GroupMemberDoc & { id: string })[] }

/**
 * "Mis pedidos": los pedidos de la cuenta y, de los pedidos de grupo, solo su parte.
 * Por mes (por defecto, el último que tiene pedidos).
 */
export async function orderHistory(customerId: string, month?: string): Promise<OrderHistory> {
  const own = fromDocs<Order>(await col(COLLECTIONS.orders).find({ customerId }, { sort: { createdAt: -1 }, limit: 2000 }).toArray())
    .filter((o) => o.paidAt && !o.groupId)
    .map<HistoryOrder>((o) => ({
      id: o.id, number: o.number, createdAt: o.createdAt, status: o.status, total: o.total, lines: o.lines,
      group: null, rated: !!o.rating, stamps: o.status === 'cancelled' ? 0 : stampsOf(o.lines),
    }))

  const groups = (await col(COLLECTIONS.groupOrders).find({ status: 'sent' }).toArray()) as unknown as GroupDoc[]
  const mine = groups.flatMap((g) => (g.members ?? [])
    .filter((m) => m.customerId === customerId && m.paid && !m.paid.refundedAt && g.orderId)
    .map((m) => ({ g, m })))
  const orders = new Map(
    fromDocs<Order>(await col(COLLECTIONS.orders).find({ _id: { $in: mine.map(({ g }) => g.orderId!) } }).toArray()).map((o) => [o.id, o]),
  )
  const parts = mine.flatMap<HistoryOrder>(({ g, m }) => {
    const o = orders.get(g.orderId!)
    if (!o) return []
    const host = (g.members ?? []).find((x) => x.id === g.hostId)
    return [{
      id: o.id, number: o.number, createdAt: o.createdAt, status: o.status as OrderStatus,
      total: m.paid!.total, lines: m.paid!.lines.map(({ who: _w, ...l }) => l as OrderLine),
      group: { id: g._id, hostName: host?.name ?? 'el grupo' }, rated: true,
      stamps: o.status === 'cancelled' ? 0 : stampsOf(m.paid!.lines),
    }]
  })

  const all = [...own, ...parts].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const months = [...new Set(all.map((o) => monthOf(o.createdAt)))]
  const current = month && /^\d{4}-\d{2}$/.test(month) ? month : months[0] ?? dayKeyAR().slice(0, 7)
  return { month: current, months, orders: all.filter((o) => monthOf(o.createdAt) === current) }
}
