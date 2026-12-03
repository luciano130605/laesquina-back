import { describe, expect, it } from 'vitest'
import { pinExpired } from '../src/shared/pin.js'
import { DEFAULT_SCHEDULE } from '../src/shared/hours.js'

// Jueves 3/12/2026 15:00 en Argentina (18:00 UTC).
const NOW = Date.UTC(2026, 11, 3, 18, 0)
const AR = (h: number, m = 0, dayOffset = 0) => Date.UTC(2026, 11, 3 + dayOffset, h + 3, m)
const shop = (pinLock: Parameters<typeof pinExpired>[0]['pinLock'], extra = {}) => ({ pinLock, schedule: DEFAULT_SCHEDULE, openedAt: null, ...extra })

describe('cuándo se vuelve a pedir el PIN', () => {
  it('si nunca se puso, siempre lo pide', () => {
    expect(pinExpired(shop({ mode: 'never' }), null, NOW)).toBe(true)
  })

  it('nunca: una vez puesto, no lo vuelve a pedir', () => {
    expect(pinExpired(shop({ mode: 'never' }), AR(9, 0, -30), NOW)).toBe(false)
  })

  it('si cambiaron los PIN, se vuelve a pedir aunque sea "nunca"', () => {
    const changed = { pinsChangedAt: new Date(AR(10)).toISOString() }
    expect(pinExpired(shop({ mode: 'never' }, changed), AR(9), NOW)).toBe(true)
    expect(pinExpired(shop({ mode: 'never' }, changed), AR(11), NOW)).toBe(false)
  })

  it('cada X minutos', () => {
    expect(pinExpired(shop({ mode: 'minutes', minutes: 30 }), AR(14, 40), NOW)).toBe(false)
    expect(pinExpired(shop({ mode: 'minutes', minutes: 30 }), AR(14, 20), NOW)).toBe(true)
  })

  it('todos los días a una hora', () => {
    expect(pinExpired(shop({ mode: 'daily', time: '14:00' }), AR(14, 30), NOW)).toBe(false)
    expect(pinExpired(shop({ mode: 'daily', time: '14:00' }), AR(13, 59), NOW)).toBe(true)
    // Las 16:00 de hoy todavía no llegaron: vale lo de ayer después de las 16.
    expect(pinExpired(shop({ mode: 'daily', time: '16:00' }), AR(17, 0, -1), NOW)).toBe(false)
    expect(pinExpired(shop({ mode: 'daily', time: '16:00' }), AR(15, 0, -1), NOW)).toBe(true)
  })

  it('cada vez que abre el local (horario automático: abre a las 9)', () => {
    expect(pinExpired(shop({ mode: 'open' }), AR(9, 5), NOW)).toBe(false)
    expect(pinExpired(shop({ mode: 'open' }), AR(20, 0, -1), NOW)).toBe(true)
  })

  it('cada vez que abre el local (a mano)', () => {
    const manual = { schedule: { ...DEFAULT_SCHEDULE, auto: false }, openedAt: new Date(AR(12)).toISOString() }
    expect(pinExpired(shop({ mode: 'open' }, manual), AR(12, 30), NOW)).toBe(false)
    expect(pinExpired(shop({ mode: 'open' }, manual), AR(11, 0), NOW)).toBe(true)
  })
})
