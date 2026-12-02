import { rangeAR } from '../lib/dates.js'
import { sandwichCount } from '../shared/pricing.js'
import type { CookStats, Order, Stats } from '../shared/types.js'
import { listCooks } from './cooks.js'
import { ordersBetween } from './orders.js'

const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null)

/**
 * Estadísticas del local y de cada persona de la cocina entre dos días (incluidos).
 * El crédito de un pedido es de quien lo tenía cuando se marcó listo.
 * La calificación cuenta para el local y para esa persona.
 */
export async function statsBetween(from: string, to: string): Promise<Stats> {
  const { start, end } = rangeAR(from, to)
  const [orders, cooks] = await Promise.all([ordersBetween(start, end), listCooks({ includeArchived: true })])
  const done = orders.filter((o) => o.readyAt && ['ready', 'delivered'].includes(o.status))
  const paid = orders.filter((o) => o.paidAt && o.status !== 'cancelled')

  const rows = new Map<string, { orders: Order[]; passed: number }>()
  const key = (id: string | null) => id ?? '—'
  for (const c of cooks) rows.set(c.id, { orders: [], passed: 0 })
  for (const o of done) {
    const k = key(o.cookId)
    if (!rows.has(k)) rows.set(k, { orders: [], passed: 0 })
    rows.get(k)!.orders.push(o)
  }
  for (const o of orders)
    for (const t of o.transfers ?? [])
      if (!t.auto && t.from && rows.has(t.from)) rows.get(t.from)!.passed++

  const byId = new Map(cooks.map((c) => [c.id, c]))
  const out: CookStats[] = [...rows].map(([k, r]) => {
    const c = byId.get(k)
    const rated = r.orders.filter((o) => o.rating)
    return {
      cookId: c?.id ?? null,
      name: c?.name ?? (k === '—' ? 'Sin asignar' : r.orders[0]?.cookName ?? 'Sin nombre'),
      archived: !!c?.archived,
      active: !!c?.active,
      orders: r.orders.length,
      sandwiches: r.orders.reduce((n, o) => n + sandwichCount(o.lines), 0),
      avgMinutes: avg(r.orders.map((o) => (new Date(o.readyAt!).getTime() - new Date(o.paidAt!).getTime()) / 60_000)),
      ratingAvg: avg(rated.map((o) => o.rating!)),
      ratingCount: rated.length,
      passed: r.passed,
    }
  })
  // Los dados de baja sin actividad no se muestran; "Sin asignar" solo si tiene algo.
  const visible = out
    .filter((s) => (s.cookId ? !s.archived || s.orders > 0 : s.orders > 0))
    .sort((a, b) => b.sandwiches - a.sandwiches || a.name.localeCompare(b.name))

  const rated = done.filter((o) => o.rating)
  return {
    from, to,
    shop: {
      orders: paid.length,
      sandwiches: paid.reduce((n, o) => n + sandwichCount(o.lines), 0),
      revenue: paid.reduce((n, o) => n + o.total, 0),
      ratingAvg: avg(rated.map((o) => o.rating!)),
      ratingCount: rated.length,
      viaMp: paid.filter((o) => o.paidVia === 'mp').length,
    },
    cooks: visible,
  }
}
