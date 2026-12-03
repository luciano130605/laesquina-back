import { col, COLLECTIONS } from '../db/mongo.js'
import { hashPassword, verifyPassword } from '../lib/auth.js'
import { DEFAULT_PIN, type PinArea } from '../shared/types.js'

/** Los PIN viven hasheados en settings/_id = "pins". Si no hay, los dos son 1234 (modo prueba). */
const PINS_ID = 'pins'

export async function checkPin(area: PinArea, pin: string) {
  const doc = await col(COLLECTIONS.settings).findOne({ _id: PINS_ID })
  const hash = doc?.[area] as string | undefined
  return hash ? verifyPassword(pin, hash) : pin === DEFAULT_PIN
}

export async function setPins(pins: Partial<Record<PinArea, string>>) {
  const $set: Record<string, string> = {}
  for (const [area, pin] of Object.entries(pins)) if (pin) $set[area] = await hashPassword(pin)
  if (!Object.keys($set).length) return
  await col(COLLECTIONS.settings).updateOne({ _id: PINS_ID }, { $set }, { upsert: true })
  // Todos los dispositivos lo vuelven a pedir.
  await col(COLLECTIONS.settings).updateOne({ _id: 'shop' }, { $set: { pinsChangedAt: new Date().toISOString() } }, { upsert: true })
}

/** Vuelven a 1234 (al vaciar la base). */
export async function resetPins() {
  await col(COLLECTIONS.settings).deleteOne({ _id: PINS_ID })
  await col(COLLECTIONS.settings).updateOne({ _id: 'shop' }, { $set: { pinsChangedAt: new Date().toISOString() } }, { upsert: true })
}
