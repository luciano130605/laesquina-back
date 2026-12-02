import { randomUUID } from 'node:crypto'
import { col, COLLECTIONS, fromDoc, fromDocs } from '../db/mongo.js'
import { dayKeyAR, nowIso } from '../lib/dates.js'
import { badRequest, notFound } from '../lib/errors.js'
import { broadcast } from '../realtime/hub.js'
import { sandwichCount } from '../shared/pricing.js'
import { inKitchen, onShift, type Cook, type Order } from '../shared/types.js'
import { DAY_NAMES, scheduleOf, shiftFits, type DayHours } from '../shared/hours.js'
import { getShop } from './shop.js'

/**
 * Equipo de cocina: cada persona es una "casilla" en la pantalla de la cocina.
 * Cuando un pedido se cobra, se le asigna a alguien según el modo del local:
 *  - auto:  a quien tenga menos sánguches pendientes (si empatan, al que hace más
 *           que no recibe uno).
 *  - fixed: siempre a la misma persona (si no está en turno, como en auto).
 * Cualquiera puede pasarle un pedido a otra persona desde la cocina.
 */

export async function listCooks({ includeArchived = false } = {}): Promise<Cook[]> {
  const docs = await col(COLLECTIONS.cooks).find(includeArchived ? {} : { archived: { $ne: true } }, { sort: { position: 1 } }).toArray()
  return fromDocs<Cook>(docs).map((c) => ({ ...c, archived: !!c.archived, shifts: c.shifts ?? null }))
}

async function cookById(id: string) {
  const c = fromDoc<Cook>(await col(COLLECTIONS.cooks).findOne({ _id: id }))
  if (!c) throw notFound('No existe esa persona')
  return c
}

export async function createCook(name: string): Promise<Cook> {
  const count = await col(COLLECTIONS.cooks).countDocuments({ archived: { $ne: true } })
  if (count >= 20) throw badRequest('Máximo 20 personas en la cocina')
  const cook: Cook = { id: randomUUID(), name, active: false, position: count, archived: false }
  const { id, ...rest } = cook
  await col(COLLECTIONS.cooks).insertOne({ _id: id, ...rest, createdAt: nowIso(), lastAssignedAt: null })
  broadcast('team', { staffOnly: true })
  return cook
}

export async function updateCook(id: string, input: { name?: string; active?: boolean; position?: number; shifts?: DayHours[] | null }, { auto = false } = {}) {
  const before = await cookById(id)
  if (before.archived) throw badRequest('Esa persona está dada de baja')
  const patch = { ...input }
  const shifts = 'shifts' in patch ? patch.shifts ?? null : before.shifts ?? null
  // Con horario de turno, "en turno" lo decide el horario (no se toca a mano).
  if (shifts && patch.active !== undefined && !auto && !('shifts' in input))
    throw badRequest(`${before.name} tiene horario de turno: entra y sale solo. Cambiá su horario en Panel → Equipo.`)
  if ('shifts' in input && shifts) {
    // Cada turno tiene que caer dentro del horario del local de ese día.
    const local = scheduleOf(await getShop()).days
    shifts.forEach((h, d) => {
      if (!h) return
      if (!local[d]) throw badRequest(`El ${DAY_NAMES[d].toLowerCase()} el local está cerrado: no se puede cargar turno.`)
      if (!shiftFits(h, local[d])) throw badRequest(`El ${DAY_NAMES[d].toLowerCase()} el local abre de ${local[d]!.open} a ${local[d]!.close}: el turno tiene que estar dentro de ese horario.`)
    })
  }
  if ('shifts' in patch && shifts) patch.active = onShift(shifts)
  await col(COLLECTIONS.cooks).updateOne({ _id: id }, { $set: patch })
  // Si alguien deja el turno, sus pedidos pasan a los que siguen. Si entra, toma los sin asignar.
  if (patch.active === false && before.active) await redistributeFrom(id)
  if (patch.active === true && !before.active) await assignUnassigned()
  broadcast('team', { staffOnly: true })
  broadcast('changed', { staffOnly: true })
}

/**
 * Cada minuto (ver index.ts): prende y apaga el turno de quienes tienen horario.
 * Si alguien sale, sus pedidos pasan a los que siguen; si entra, toma los sin asignar.
 */
export async function syncShifts(now = Date.now()) {
  const docs = await col(COLLECTIONS.cooks).find({ archived: { $ne: true } }).toArray()
  let changed = 0
  for (const c of fromDocs<Cook>(docs)) {
    if (!c.shifts) continue
    const should = onShift(c.shifts, now)
    if (should !== c.active) {
      await updateCook(c.id, { active: should }, { auto: true })
      changed++
    }
  }
  return changed
}

/** Dar de baja: no se borra, para no perder sus estadísticas. */
export async function archiveCook(id: string) {
  await cookById(id)
  await col(COLLECTIONS.cooks).updateOne({ _id: id }, { $set: { archived: true, active: false } })
  await redistributeFrom(id)
  const shop = await getShop()
  if (shop.fixedCookId === id) await col(COLLECTIONS.settings).updateOne({ _id: 'shop' }, { $set: { fixedCookId: null, assignMode: 'auto' } })
  broadcast('team', { staffOnly: true })
  broadcast('catalog')
}

// ---------- Reparto ----------

/** Sánguches pendientes (cobrados y sin terminar) de cada persona, hoy. */
async function loads(): Promise<Map<string, number>> {
  const docs = await col(COLLECTIONS.orders).find({ status: 'paid', day: dayKeyAR() }).toArray()
  const m = new Map<string, number>()
  for (const o of fromDocs<Order>(docs)) if (o.cookId && inKitchen(o)) m.set(o.cookId, (m.get(o.cookId) ?? 0) + sandwichCount(o.lines))
  return m
}

/** A quién le toca el próximo pedido. `exclude`: alguien que se está yendo. */
export async function pickCook(exclude?: string): Promise<Cook | null> {
  const shop = await getShop()
  const docs = await col(COLLECTIONS.cooks).find({ active: true, archived: { $ne: true } }, { sort: { position: 1 } }).toArray()
  const cooks = docs.filter((d) => d._id !== exclude)
  if (!cooks.length) return null
  if (shop.assignMode === 'fixed' && shop.fixedCookId) {
    const fixed = cooks.find((c) => c._id === shop.fixedCookId)
    if (fixed) return fromDoc<Cook>(fixed)
  }
  const load = await loads()
  cooks.sort(
    (a, b) =>
      (load.get(a._id) ?? 0) - (load.get(b._id) ?? 0) ||
      String(a.lastAssignedAt ?? '').localeCompare(String(b.lastAssignedAt ?? '')) ||
      a.position - b.position,
  )
  return fromDoc<Cook>(cooks[0])
}

/**
 * Le asigna el pedido a alguien (o lo deja sin asignar si no hay nadie en turno).
 * `manual`: lo pasó una persona desde la cocina (queda registrado como pase).
 */
export async function assignOrder(order: Order, to: Cook | null, { manual = false } = {}) {
  const now = nowIso()
  const set: Record<string, unknown> = { cookId: to?.id ?? null, cookName: to?.name ?? null, assignedAt: to ? now : null }
  const update: Record<string, Record<string, unknown>> = { $set: set }
  if (manual || order.cookId) update.$push = { transfers: { from: order.cookId, to: to?.id ?? null, at: now, ...(manual ? {} : { auto: true }) } }
  // Solo si nadie lo cambió mientras tanto.
  const r = await col(COLLECTIONS.orders).updateOne({ _id: order.id, cookId: order.cookId ?? null }, update)
  if (r.matchedCount && to) await col(COLLECTIONS.cooks).updateOne({ _id: to.id }, { $set: { lastAssignedAt: now } })
  return r.matchedCount > 0
}

/** Al cobrarse un pedido: se asigna automáticamente. */
export async function autoAssign(order: Order) {
  if (order.cookId) return
  await assignOrder(order, await pickCook())
}

async function redistributeFrom(cookId: string) {
  const docs = await col(COLLECTIONS.orders).find({ status: 'paid', cookId, day: dayKeyAR() }).toArray()
  for (const o of fromDocs<Order>(docs).filter(inKitchen)) await assignOrder(o, await pickCook(cookId))
}

/**
 * Los programados que se pagaron otro día para retirar hoy: se reparten solos.
 * (Los que alguien dejó "sin asignar" a propósito no se tocan.)
 */
export async function assignScheduledForToday() {
  const docs = await col(COLLECTIONS.orders).find({ status: 'paid', cookId: null, day: dayKeyAR() }, { sort: { pickupAt: 1 } }).toArray()
  const todo = fromDocs<Order>(docs).filter((o) => o.pickupAt && !(o.transfers ?? []).length)
  let n = 0
  for (const o of todo) {
    const to = await pickCook()
    if (!to) break
    if (await assignOrder(o, to)) n++
  }
  if (n) broadcast('changed', { staffOnly: true })
  return n
}

async function assignUnassigned() {
  const docs = await col(COLLECTIONS.orders).find({ status: 'paid', cookId: null, day: dayKeyAR() }, { sort: { paidAt: 1 } }).toArray()
  for (const o of fromDocs<Order>(docs).filter(inKitchen)) await assignOrder(o, await pickCook())
}

/** Pasar un pedido a otra persona (o dejarlo sin asignar con `null`). */
export async function transferOrder(order: Order, toId: string | null) {
  if (order.status !== 'paid') throw badRequest('Solo se pueden pasar pedidos que se están preparando')
  const to = toId ? await cookById(toId) : null
  if (to?.archived) throw badRequest('Esa persona está dada de baja')
  if ((to?.id ?? null) === (order.cookId ?? null)) return
  const ok = await assignOrder(order, to, { manual: true })
  if (!ok) throw badRequest('Alguien lo pasó justo recién. La pantalla se actualiza sola.')
  broadcast('changed', { staffOnly: true })
}
