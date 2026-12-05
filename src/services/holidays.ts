import { HttpError } from '../lib/errors.js'
import { logger } from '../lib/logger.js'
import { col, COLLECTIONS } from '../db/mongo.js'
import { broadcast } from '../realtime/hub.js'
import { todayAR, type HolidayDate } from '../shared/hours.js'
import { getShop, SHOP_ID } from './shop.js'

/**
 * Feriados de Argentina, de ArgentinaDatos (https://argentinadatos.com).
 * `type`: inamovible, trasladable o puente (día no laborable con fines turísticos).
 * Se guardan un día en memoria: cambian muy de vez en cuando.
 */
export type Holiday = { date: string; name: string; type: string }

const API = 'https://api.argentinadatos.com/v1/feriados'
const DAY = 86_400_000
const cache = new Map<number, { at: number; list: Holiday[] }>()

export async function holidays(year: number, now = Date.now()): Promise<Holiday[]> {
  const hit = cache.get(year)
  if (hit && now - hit.at < DAY) return hit.list
  try {
    const res = await fetch(`${API}/${year}`, { signal: AbortSignal.timeout(6000), headers: { accept: 'application/json' } })
    // Un año que todavía no cargaron: lista vacía (no es un error).
    if (res.status === 404) return remember(year, [], now)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const raw = (await res.json()) as { fecha?: unknown; nombre?: unknown; tipo?: unknown }[]
    const list = (Array.isArray(raw) ? raw : [])
      .filter((x) => typeof x.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.fecha) && typeof x.nombre === 'string')
      .map((x) => ({ date: x.fecha as string, name: (x.nombre as string).slice(0, 80), type: typeof x.tipo === 'string' ? x.tipo : 'feriado' }))
      .sort((a, b) => a.date.localeCompare(b.date))
    return remember(year, list, now)
  } catch (e) {
    logger.warn({ err: (e as Error).message, year }, 'No se pudieron traer los feriados')
    // Si ya los tenía (aunque viejos), mejor eso que nada.
    if (hit) return hit.list
    throw new HttpError(502, 'No pude traer los feriados. Probá en un rato o cargá el día a mano.')
  }
}

function remember(year: number, list: Holiday[], now: number) {
  cache.set(year, { at: now, list })
  return list
}

/** inamovible y trasladable son feriados; los "puente" son días no laborables. */
export const toHolidayDate = (h: Holiday): HolidayDate => ({ date: h.date, kind: h.type === 'puente' ? 'no laborable' : 'feriado', name: h.name })

/**
 * Guarda en el local los feriados de este año y el que viene, para que el horario los use
 * aunque nadie abra el panel. Si ArgentinaDatos no responde, quedan los que ya estaban.
 */
export async function syncHolidays(now = Date.now()) {
  const year = Number(todayAR(now).slice(0, 4))
  const current = await holidays(year, now)
  const next = await holidays(year + 1, now).catch(() => [] as Holiday[])
  const list = [...current, ...next].map(toHolidayDate)
  const shop = await getShop()
  if (JSON.stringify(shop.holidays ?? []) === JSON.stringify(list)) return list
  await col(COLLECTIONS.settings).updateOne({ _id: SHOP_ID }, { $set: { holidays: list } }, { upsert: true })
  broadcast('catalog')
  return list
}

/** Solo para los tests. */
export const clearHolidayCache = () => cache.clear()
