import { mpAvailable, mpMode } from '../config/env.js'
import { col, COLLECTIONS } from '../db/mongo.js'
import { broadcast } from '../realtime/hub.js'
import { DEFAULT_SCHEDULE } from '../shared/hours.js'
import { DEFAULT_SCHEDULING, type Shop } from '../shared/types.js'

/** Los datos del local viven en un único documento: settings/_id = "shop". */
const SHOP_ID = 'shop'

export const DEFAULT_SHOP: Shop = {
  name: 'La Esquina',
  address: 'Av. Belgrano 1500',
  accent: '#e8b04b',
  basePrice: 0,
  isOpen: false,
  closedMessage: '',
  minutesPerSandwich: 4,
  schedule: DEFAULT_SCHEDULE,
  logoUrl: null,
  instagram: '',
  googleReviewUrl: '',
  muted: false,
  clientSound: true,
  clientVibrate: true,
  assignMode: 'auto',
  fixedCookId: null,
  scheduling: DEFAULT_SCHEDULING,
}

export async function getShop(): Promise<Shop> {
  const doc = await col(COLLECTIONS.settings).findOne({ _id: SHOP_ID })
  const { _id, ...saved } = doc ?? { _id: SHOP_ID }
  const shop = { ...DEFAULT_SHOP, ...saved } as Shop
  // La dirección siempre tiene algo: si quedó vacía, vuelve a la del local (el dueño la puede cambiar por otra).
  if (!shop.address?.trim()) shop.address = DEFAULT_SHOP.address
  // Todo fijo salvo la anticipación (30 min o 1 h), que elige el dueño.
  const lead = shop.scheduling?.leadMinutes === 60 ? 60 : 30
  return { ...shop, scheduling: { ...DEFAULT_SCHEDULING, leadMinutes: lead }, mercadoPago: mpAvailable(), mercadoPagoTest: mpMode() === 'simulado' }
}

export async function updateShop(patch: Partial<Shop>) {
  const { mercadoPago: _ignored, mercadoPagoTest: _t, ...rest } = patch
  await col(COLLECTIONS.settings).updateOne({ _id: SHOP_ID }, { $set: rest }, { upsert: true })
  broadcast('catalog')
}

/** Lo crea con los valores por defecto si no existe (lo usa el seed). */
export async function ensureShop() {
  const doc = await col(COLLECTIONS.settings).findOne({ _id: SHOP_ID })
  if (!doc) {
    const { mercadoPago: _m, mercadoPagoTest: _t, ...rest } = DEFAULT_SHOP
    await col(COLLECTIONS.settings).insertOne({ _id: SHOP_ID, ...rest })
  }
}
