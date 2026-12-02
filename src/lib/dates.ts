/** Fechas: el "día" del local es el de Argentina (UTC-3, sin horario de verano). */

const AR_OFFSET = 3 * 3600_000

/** Inicio del día de hoy en Argentina, en ISO (UTC). */
export function startOfTodayAR(now = Date.now()) {
  const ar = new Date(now - AR_OFFSET)
  return new Date(Date.UTC(ar.getUTCFullYear(), ar.getUTCMonth(), ar.getUTCDate(), 3, 0, 0)).toISOString()
}

/** "2026-12-02" en Argentina. */
export const dayKeyAR = (now = Date.now()) => new Date(now - AR_OFFSET).toISOString().slice(0, 10)

export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

/** Rango [desde, hasta) en ISO para dos días de Argentina (ambos incluidos). */
export function rangeAR(from: string, to: string) {
  const start = new Date(`${from}T03:00:00.000Z`)
  const end = new Date(new Date(`${to}T03:00:00.000Z`).getTime() + 86400_000)
  return { start: start.toISOString(), end: end.toISOString(), days: (end.getTime() - start.getTime()) / 86400_000 }
}

export const nowIso = () => new Date().toISOString()
