import { col, COLLECTIONS, fromDocs } from '../db/mongo.js'
import { badRequest, conflict } from '../lib/errors.js'
import { hoursOn, scheduleOf } from '../shared/hours.js'
import { sandwichCount } from '../shared/pricing.js'
import { DEFAULT_SCHEDULING, EXPIRE_MINUTES, type Order, type Scheduling, type Shop, type SlotsAnswer } from '../shared/types.js'

/**
 * Horarios para retirar más tarde. Salen del horario del local (Panel → Local),
 * de a `slotMinutes`, desde `leadMinutes` desde ahora y hasta `daysAhead` días.
 * Cada horario tiene un cupo de sánguches (`maxPerSlot`) para que la cocina no se tape.
 */

const AR = 3 * 3600_000
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))

export const schedulingOf = (shop: Shop): Scheduling => ({ ...DEFAULT_SCHEDULING, ...(shop.scheduling ?? {}) })


/** "2026-12-02" (día de Argentina) de un instante. */
const dayOf = (ms: number) => new Date(ms - AR).toISOString().slice(0, 10)
/** "13:30" en Argentina. */
const timeOf = (ms: number) => new Date(ms - AR).toISOString().slice(11, 16)

/** Todos los horarios posibles (sin mirar el cupo). */
export function candidateSlots(shop: Shop, now = Date.now()): number[] {
  const sch = schedulingOf(shop)
  if (!sch.enabled) return []
  const week = scheduleOf(shop)
  const first = now + sch.leadMinutes * 60_000
  const out: number[] = []
  for (let d = 0; d <= sch.daysAhead; d++) {
    // Medianoche de ese día en Argentina, en UTC.
    const midnight = Date.parse(`${dayOf(now + d * 86400_000)}T03:00:00.000Z`)
    const h = hoursOn(week, dayOf(midnight))
    if (!h) continue
    const open = toMin(h.open)
    let close = toMin(h.close)
    if (close <= open) close += 24 * 60 // cierra pasada la medianoche
    // El primer horario: un ratito después de abrir (que la cocina tenga tiempo).
    for (let m = open + sch.slotMinutes; m <= close - 5; m += sch.slotMinutes) {
      const at = midnight + m * 60_000
      if (at >= first) out.push(at)
    }
  }
  return out
}

/** Sánguches ya comprometidos por horario (pagados, o sin pagar todavía vigentes). */
async function taken(): Promise<Map<string, number>> {
  const since = new Date(Date.now() - EXPIRE_MINUTES * 60_000).toISOString()
  const docs = await col(COLLECTIONS.orders).find({ pickupAt: { $gte: new Date(Date.now() - 86400_000).toISOString() } }).toArray()
  const m = new Map<string, number>()
  for (const o of fromDocs<Order>(docs)) {
    const counts = o.status === 'paid' || o.status === 'ready' || o.status === 'delivered' || (o.status === 'pending' && o.createdAt > since)
    if (counts && o.pickupAt) m.set(o.pickupAt, (m.get(o.pickupAt) ?? 0) + sandwichCount(o.lines))
  }
  return m
}

const DAY_SHORT = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado']

/** "Hoy", "Mañana", "Jueves 4/12". */
function dayLabel(day: string, now: number) {
  if (day === dayOf(now)) return 'Hoy'
  if (day === dayOf(now + 86400_000)) return 'Mañana'
  const d = new Date(`${day}T12:00:00Z`)
  return `${DAY_SHORT[d.getUTCDay()]} ${d.getUTCDate()}/${d.getUTCMonth() + 1}`
}

/**
 * Los días que tienen horarios y los horarios de uno de ellos (por defecto, el primero).
 * Así el celular no baja los horarios de dos meses de una.
 */
export async function availableSlots(shop: Shop, wanted?: string, now = Date.now()): Promise<SlotsAnswer> {
  const sch = schedulingOf(shop)
  const list = candidateSlots(shop, now)
  if (!list.length) return { days: [], day: null, slots: [] }
  // El primer horario sale cuando falta menos que la anticipación; como mucho, a los 15 minutos
  // (por si se libera el cupo de un pedido que no se pagó).
  const refreshAt = new Date(Math.min(list[0] - sch.leadMinutes * 60_000 + 1000, now + 15 * 60_000)).toISOString()
  const used = sch.maxPerSlot ? await taken() : new Map<string, number>()
  const all = list
    .map((at) => {
      const iso = new Date(at).toISOString()
      const left = sch.maxPerSlot ? sch.maxPerSlot - (used.get(iso) ?? 0) : null
      return { at: iso, day: dayOf(at), time: timeOf(at), left }
    })
    .filter((s) => s.left === null || s.left > 0)
  const days = [...new Set(all.map((s) => s.day))].map((day) => ({ day, label: dayLabel(day, now) }))
  const day = wanted && days.some((d) => d.day === wanted) ? wanted : days[0]?.day ?? null
  return { days, day, slots: all.filter((s) => s.day === day), refreshAt }
}

/** Valida el horario elegido al crear el pedido (que exista y tenga cupo para estos sánguches). */
export async function checkSlot(shop: Shop, pickupAt: string, sandwiches: number) {
  if (!schedulingOf(shop).enabled) throw badRequest('Por ahora no tomamos pedidos para más tarde.')
  const at = Date.parse(pickupAt)
  if (!candidateSlots(shop).includes(at)) throw badRequest('Ese horario ya no está disponible. Elegí otro.')
  const sch = schedulingOf(shop)
  if (sch.maxPerSlot) {
    const used = (await taken()).get(new Date(at).toISOString()) ?? 0
    if (used + sandwiches > sch.maxPerSlot) throw conflict('Ese horario se llenó. Elegí otro.')
  }
  return new Date(at).toISOString()
}

export { dayOf }
