import { lastDailyTime, lastOpening, scheduleOf } from './hours.js'
import type { PinLock, Shop } from './types.js'
import { DEFAULT_PIN_LOCK } from './types.js'

/**
 * ¿Hay que volver a pedir el PIN? `unlockedAt` es cuándo se puso bien por última vez en este
 * dispositivo (null = nunca).
 */
export function pinExpired(
  shop: Pick<Shop, 'pinLock' | 'schedule' | 'openedAt' | 'pinsChangedAt'>,
  unlockedAt: number | null,
  now = Date.now(),
): boolean {
  if (unlockedAt == null) return true
  // Si cambiaron los PIN después de ponerlo, se vuelve a pedir (con el PIN nuevo).
  if (shop.pinsChangedAt && unlockedAt < new Date(shop.pinsChangedAt).getTime()) return true
  const lock: PinLock = shop.pinLock ?? DEFAULT_PIN_LOCK
  switch (lock.mode) {
    case 'never':
      return false
    case 'minutes':
      return now - unlockedAt > lock.minutes * 60_000
    case 'daily':
      return unlockedAt < lastDailyTime(lock.time, now)
    case 'open': {
      const s = scheduleOf(shop)
      const opened = s.auto ? lastOpening(s, now) : shop.openedAt ? new Date(shop.openedAt).getTime() : null
      return opened != null && unlockedAt < opened
    }
  }
}

/** Texto para el panel: "Cada vez que abre el local", "Cada 30 minutos"… */
export function pinLockLabel(lock: PinLock): string {
  switch (lock.mode) {
    case 'never': return 'Nunca (solo la primera vez)'
    case 'minutes': return lock.minutes < 60 ? `Cada ${lock.minutes} minutos` : `Cada ${lock.minutes / 60} ${lock.minutes === 60 ? 'hora' : 'horas'}`
    case 'daily': return `Todos los días a las ${lock.time}`
    case 'open': return 'Cada vez que abre el local'
  }
}
