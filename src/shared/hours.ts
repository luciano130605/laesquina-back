/** `setupPending`: modo prueba (todavía no se creó la cuenta real): siempre cerrado. */
type ShopHours = { isOpen: boolean; schedule?: Schedule | undefined; setupPending?: boolean }

/** Horario de un día. `null` = ese día no abre. */
export type DayHours = { open: string; close: string } | null

/**
 * Un día con horario distinto al de la semana (feriado, día no laborable, evento…).
 * `hours: null` = ese día no abre. `name`: "Navidad", "Inventario"…
 */
export type SpecialDay = { date: string; hours: DayHours; name?: string }

/** Las reglas generales para fechas especiales. */
export const RULES = ['feriados', 'noLaborables', 'nochebuena', 'finDeAnio'] as const
export type RuleKey = (typeof RULES)[number]
/**
 * Qué hace el local en esas fechas. Si la clave no está: horario normal (el de ese día de la
 * semana). `null`: cerrado. `{ open, close }`: otro horario.
 */
export type DayRules = Partial<Record<RuleKey, DayHours>>

/** Un feriado o día no laborable de Argentina (los trae el servidor de ArgentinaDatos). */
export type HolidayDate = { date: string; kind: 'feriado' | 'no laborable'; name: string }

/**
 * Horario semanal. `days[0]` es domingo, como `Date.getDay()`.
 * `rules`: feriados, no laborables, Nochebuena y Fin de año.
 * `special`: fechas cargadas a mano (mandan sobre todo lo demás).
 * `holidays`: los feriados del año (no se guardan acá: los suma `scheduleOf` desde el local).
 */
export type Schedule = { auto: boolean; days: DayHours[]; rules?: DayRules; special?: SpecialDay[]; holidays?: HolidayDate[] }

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

/** Día de la semana, minutos del día y fecha ("2026-12-25") en Argentina (UTC-3, sin horario de verano). */
function arNow(now: number) {
  const d = new Date(now - 3 * 3600_000)
  return { day: d.getUTCDay(), min: d.getUTCHours() * 60 + d.getUTCMinutes(), date: d.toISOString().slice(0, 10) }
}

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
/** La fecha `offset` días después de `date` ("2026-12-31" + 1 → "2027-01-01"). */
export const addDays = (date: string, offset: number) => new Date(Date.parse(`${date}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10)
/** Día de la semana de una fecha (0 = domingo). */
export const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay()
/** "2026-12-25" de hoy en Argentina. */
export const todayAR = (now = Date.now()) => arNow(now).date

/** El día especial de esa fecha, si hay. */
export const specialOn = (s: Schedule, date: string) => s.special?.find((x) => x.date === date)

/** Qué regla le toca a una fecha (si alguna), aunque esté en "horario normal". */
export function ruleOf(s: Pick<Schedule, 'holidays'>, date: string): { key: RuleKey; name: string } | null {
  const md = date.slice(5)
  if (md === '12-24') return { key: 'nochebuena', name: 'Nochebuena' }
  if (md === '12-31') return { key: 'finDeAnio', name: 'Fin de año' }
  const h = s.holidays?.find((x) => x.date === date)
  if (!h) return null
  return { key: h.kind === 'no laborable' ? 'noLaborables' : 'feriados', name: h.name }
}

/**
 * El horario de una fecha: primero lo cargado a mano; después la regla (feriado, no laborable,
 * Nochebuena, Fin de año) si no está en "horario normal"; si no, el de ese día de la semana.
 */
export function hoursOn(s: Schedule, date: string): DayHours {
  const sp = specialOn(s, date)
  if (sp) return sp.hours
  const rule = ruleOf(s, date)
  if (rule && s.rules && rule.key in s.rules) return s.rules[rule.key] ?? null
  return s.days[weekdayOf(date)] ?? null
}

/** Qué pasa ese día y por qué: para mostrar "Navidad: cerrado". */
export function dayInfo(s: Schedule, date: string): { hours: DayHours; reason: string | null } {
  const sp = specialOn(s, date)
  if (sp) return { hours: sp.hours, reason: sp.name || 'Día especial' }
  const rule = ruleOf(s, date)
  if (rule && s.rules && rule.key in s.rules) return { hours: s.rules[rule.key] ?? null, reason: rule.name }
  return { hours: s.days[weekdayOf(date)] ?? null, reason: null }
}

/** El horario del local (o el de por defecto si todavía no se cargó), con los feriados del año. */
export const scheduleOf = (shop: { schedule?: Schedule | undefined; holidays?: HolidayDate[] | undefined }): Schedule => {
  const s = shop.schedule ?? DEFAULT_SCHEDULE
  return shop.holidays?.length ? { ...s, holidays: shop.holidays } : s
}

/** ¿El horario dice que está abierto ahora? */
export function openBySchedule(s: Schedule, now = Date.now()): boolean {
  const { min, date } = arNow(now)
  const today = hoursOn(s, date)
  if (today) {
    const o = toMin(today.open), c = toMin(today.close)
    if (overnight(today) ? min >= o : min >= o && min < c) return true
  }
  // Lo que quedó abierto de anoche (ej. ayer de 20:00 a 02:00).
  const y = hoursOn(s, addDays(date, -1))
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
  const { min, date } = arNow(now)
  const y = hoursOn(s, addDays(date, -1))
  if (y && overnight(y) && min < toMin(y.close)) return y.close
  return hoursOn(s, date)?.close ?? null
}

/** "hoy a las 19:00", "mañana a las 11:00", "el jueves a las 11:00", "el lunes 5/1 a las 11:00". */
export function nextOpening(s: Schedule, now = Date.now()): string | null {
  const { min, date } = arNow(now)
  // Hasta 3 semanas: con días especiales puede haber varios días seguidos cerrados.
  for (let offset = 0; offset <= 21; offset++) {
    const d = addDays(date, offset)
    const h = hoursOn(s, d)
    if (!h || (offset === 0 && toMin(h.open) <= min)) continue
    const wd = DAY_NAMES[weekdayOf(d)].toLowerCase()
    const when = offset === 0 ? 'hoy' : offset === 1 ? 'mañana' : offset < 7 ? `el ${wd}` : `el ${wd} ${Number(d.slice(8))}/${Number(d.slice(5, 7))}`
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
  const special = cleanSpecial((r as { special?: unknown }).special)
  const rules = cleanRules((r as { rules?: unknown }).rules)
  return { auto: r.auto === true, days, ...(Object.keys(rules).length ? { rules } : {}), ...(special.length ? { special } : {}) }
}

const RULE_NAMES: Record<RuleKey, string> = { feriados: 'los feriados', noLaborables: 'los días no laborables', nochebuena: 'Nochebuena', finDeAnio: 'Fin de año' }

/** Reglas: solo las conocidas; cada una cerrada (null) u otro horario válido. */
function cleanRules(raw: unknown): DayRules {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Reglas inválidas')
  const out: DayRules = {}
  for (const key of RULES) {
    if (!(key in raw)) continue
    const h = (raw as Record<string, unknown>)[key] as { open?: unknown; close?: unknown } | null
    if (h === null) { out[key] = null; continue }
    if (!h || typeof h.open !== 'string' || typeof h.close !== 'string' || !TIME_RE.test(h.open) || !TIME_RE.test(h.close))
      throw new Error(`Revisá el horario de ${RULE_NAMES[key]}`)
    if (h.open === h.close) throw new Error(`En ${RULE_NAMES[key]} abre y cierra a la misma hora`)
    out[key] = { open: h.open, close: h.close }
  }
  return out
}

/** Días especiales: válidos, sin repetir, en orden y sin los que ya pasaron hace más de una semana. */
function cleanSpecial(raw: unknown, now = Date.now()): SpecialDay[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > 400) throw new Error('Días especiales inválidos')
  const oldest = addDays(todayAR(now), -7)
  const byDate = new Map<string, SpecialDay>()
  for (const x of raw as { date?: unknown; hours?: unknown; name?: unknown }[]) {
    if (!x || typeof x.date !== 'string' || !DATE_RE.test(x.date) || Number.isNaN(Date.parse(`${x.date}T12:00:00Z`))) throw new Error('Revisá la fecha de un día especial')
    const label = `el ${Number(x.date.slice(8))}/${Number(x.date.slice(5, 7))}`
    let hours: DayHours = null
    if (x.hours !== null) {
      const h = x.hours as { open?: unknown; close?: unknown }
      if (!h || typeof h.open !== 'string' || typeof h.close !== 'string' || !TIME_RE.test(h.open) || !TIME_RE.test(h.close))
        throw new Error(`Revisá el horario de ${label}`)
      if (h.open === h.close) throw new Error(`${label[0].toUpperCase()}${label.slice(1)} abre y cierra a la misma hora`)
      hours = { open: h.open, close: h.close }
    }
    const name = typeof x.name === 'string' ? x.name.trim().slice(0, 60) : ''
    if (x.date < oldest) continue
    byDate.set(x.date, { date: x.date, hours, ...(name ? { name } : {}) })
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))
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
  const { min, date } = arNow(now)
  const midnight = now - min * 60_000 - (now % 60_000)
  for (let back = 0; back <= 21; back++) {
    const h = hoursOn(s, addDays(date, -back))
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
