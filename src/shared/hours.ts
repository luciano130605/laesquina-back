/** `setupPending`: modo prueba (todavía no se creó la cuenta real): siempre cerrado. */
type ShopHours = { isOpen: boolean; schedule?: Schedule | undefined; setupPending?: boolean }

/** Horario de un día. `null` = ese día no abre. */
export type DayHours = { open: string; close: string } | null

/** Horario semanal. `days[0]` es domingo, como `Date.getDay()`. */
export type Schedule = { auto: boolean; days: DayHours[] }

export const DAY_NAMES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado']
/** Orden para mostrar: de lunes a domingo. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]

export const DEFAULT_SCHEDULE: Schedule = {
  auto: true,
  days: Array.from({ length: 7 }, () => ({ open: '09:00', close: '21:00' })),
}

export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
/** Cierra pasada la medianoche (ej. 20:00 a 02:00). */
const overnight = (h: { open: string; close: string }) => toMin(h.close) <= toMin(h.open)

/** Día de la semana y minutos del día en Argentina (UTC-3, sin horario de verano). */
function arNow(now: number) {
  const d = new Date(now - 3 * 3600_000)
  return { day: d.getUTCDay(), min: d.getUTCHours() * 60 + d.getUTCMinutes() }
}

/** El horario del local (o el de por defecto si todavía no se cargó). */
export const scheduleOf = (shop: { schedule?: Schedule | undefined }): Schedule => shop.schedule ?? DEFAULT_SCHEDULE

/** ¿El horario dice que está abierto ahora? */
export function openBySchedule(s: Schedule, now = Date.now()): boolean {
  const { day, min } = arNow(now)
  const today = s.days[day]
  if (today) {
    const o = toMin(today.open), c = toMin(today.close)
    if (overnight(today) ? min >= o : min >= o && min < c) return true
  }
  // Lo que quedó abierto de anoche (ej. ayer de 20:00 a 02:00).
  const y = s.days[(day + 6) % 7]
  return !!y && overnight(y) && min < toMin(y.close)
}

/** Si el local está tomando pedidos: según el horario o el botón manual. */
export function isShopOpen(shop: ShopHours, now = Date.now()): boolean {
  if (shop.setupPending) return false
  const s = scheduleOf(shop)
  return s.auto ? openBySchedule(s, now) : shop.isOpen
}

/** "16:00" si está abierto por horario: a qué hora cierra. */
export function closingTime(s: Schedule, now = Date.now()): string | null {
  if (!openBySchedule(s, now)) return null
  const { day, min } = arNow(now)
  const y = s.days[(day + 6) % 7]
  if (y && overnight(y) && min < toMin(y.close)) return y.close
  return s.days[day]?.close ?? null
}

/** "hoy a las 19:00", "mañana a las 11:00", "el jueves a las 11:00". */
export function nextOpening(s: Schedule, now = Date.now()): string | null {
  const { day, min } = arNow(now)
  for (let offset = 0; offset <= 7; offset++) {
    const d = (day + offset) % 7
    const h = s.days[d]
    if (!h || (offset === 0 && toMin(h.open) <= min)) continue
    const when = offset === 0 ? 'hoy' : offset === 1 ? 'mañana' : `el ${DAY_NAMES[d].toLowerCase()}`
    return `${when} a las ${h.open}`
  }
  return null
}

/** Valida lo que llega del navegador. Tira un Error con el motivo. */
export function cleanSchedule(raw: unknown): Schedule {
  const r = raw as { auto?: unknown; days?: unknown } | null
  if (!r || typeof r !== 'object' || !Array.isArray(r.days) || r.days.length !== 7) throw new Error('Horario inválido')
  const days = r.days.map((d, i): DayHours => {
    if (d === null) return null
    const h = d as { open?: unknown; close?: unknown }
    if (typeof h.open !== 'string' || typeof h.close !== 'string' || !TIME_RE.test(h.open) || !TIME_RE.test(h.close))
      throw new Error(`Revisá el horario del ${DAY_NAMES[i].toLowerCase()}`)
    if (h.open === h.close) throw new Error(`El ${DAY_NAMES[i].toLowerCase()} abre y cierra a la misma hora`)
    return { open: h.open, close: h.close }
  })
  return { auto: r.auto === true, days }
}

// ---------- Turnos dentro del horario del local ----------

/** Minutos desde que abre el local ese día (sirve aunque cierre pasada la medianoche). */
const sinceOpen = (t: string, day: { open: string; close: string }) => (toMin(t) - toMin(day.open) + 1440) % 1440
/** Cuántos minutos está abierto ese día. */
const openLength = (day: { open: string; close: string }) => (toMin(day.close) - toMin(day.open) + 1440) % 1440 || 1440

/** ¿El turno entra y sale dentro del horario del local de ese día? */
export function shiftFits(shift: { open: string; close: string }, day: DayHours): boolean {
  if (!day) return false
  const start = sinceOpen(shift.open, day)
  const end = sinceOpen(shift.close, day) || 1440
  return start < openLength(day) && end <= openLength(day) && end > start
}

/** Horas para elegir ese día: del horario de apertura al de cierre, cada `step` minutos. */
export function dayTimes(day: DayHours, step = 30): string[] {
  if (!day) return []
  const o = toMin(day.open)
  const len = openLength(day)
  const fmt = (m: number) => `${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
  const out: string[] = []
  // Arranca en la apertura y sigue en horas "redondas" (cada `step`).
  for (let m = o; m < o + len; m = m === o ? Math.ceil((o + 1) / step) * step : m + step) out.push(fmt(m))
  out.push(fmt(o + len))
  return [...new Set(out)]
}

/** Cuándo abrió el local por última vez según el horario (timestamp), o null si no abre nunca. */
export function lastOpening(s: Schedule, now = Date.now()): number | null {
  const { day, min } = arNow(now)
  const midnight = now - min * 60_000 - (now % 60_000)
  for (let back = 0; back <= 7; back++) {
    const h = s.days[(day - back + 7 * 2) % 7]
    if (!h) continue
    const at = midnight - back * 86_400_000 + toMin(h.open) * 60_000
    if (at <= now) return at
  }
  return null
}

/** La última vez que fue "HH:MM" en Argentina (hoy o ayer). */
export function lastDailyTime(time: string, now = Date.now()): number {
  const { min } = arNow(now)
  const midnight = now - min * 60_000 - (now % 60_000)
  const at = midnight + toMin(time) * 60_000
  return at <= now ? at : at - 86_400_000
}
