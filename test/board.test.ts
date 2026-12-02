import { describe, expect, it } from 'vitest'
import { BOARD_LEAD_MINUTES, isForLater } from '../src/shared/types.js'

describe('llamador: pedidos para más tarde', () => {
  it('pasan a "en preparación" 10 minutos antes de su horario', () => {
    const now = Date.parse('2026-12-02T15:00:00Z')
    const at = (min: number) => ({ pickupAt: new Date(now + min * 60_000).toISOString() })
    expect(BOARD_LEAD_MINUTES).toBe(10)
    expect(isForLater(at(11), BOARD_LEAD_MINUTES, now)).toBe(true)
    expect(isForLater(at(10), BOARD_LEAD_MINUTES, now)).toBe(false)
    expect(isForLater(at(3), BOARD_LEAD_MINUTES, now)).toBe(false)
    // Los que son para ahora, siempre.
    expect(isForLater({ pickupAt: null }, BOARD_LEAD_MINUTES, now)).toBe(false)
  })
})
