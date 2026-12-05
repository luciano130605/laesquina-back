import { mpAvailable, mpMode } from '../config/env.js'
import { col, COLLECTIONS } from '../db/mongo.js'
import { broadcast } from '../realtime/hub.js'
import { DEFAULT_SCHEDULE } from '../shared/hours.js'
import { DEFAULT_SCHEDULING, type Shop, DEFAULT_PIN_LOCK } from '../shared/types.js'

/** Los datos del local viven en un único documento: settings/_id = "shop". */
export const SHOP_ID = 'shop'

export const DEFAULT_SHOP: Shop = {
  name: 'La Esquina',
  address: 'Av. Belgrano 1500',
  accent: '#e8b04b',
  basePrice: 6500,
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
  pinLock: DEFAULT_PIN_LOCK,
  openedAt: null,
}

export async function getShop(): Promise<Shop> {
  const doc = await col(COLLECTIONS.settings).findOne({ _id: SHOP_ID })
  const { _id, ...saved } = doc ?? { _id: SHOP_ID }
  const shop = { ...DEFAULT_SHOP, ...saved } as Shop
  // Nombre, dirección, logo y color son fijos del local: no se pueden cambiar desde el panel.
  shop.name = DEFAULT_SHOP.name
  shop.accent = DEFAULT_SHOP.accent
  shop.address = DEFAULT_SHOP.address
  shop.logoUrl = null
  // Ya no hay mensaje de cerrado personalizado: el cliente ve el texto automático.
  shop.closedMessage = ''
  // Modo prueba: mientras solo exista la cuenta de prueba, el local figura cerrado.
  shop.setupPending = (await col(COLLECTIONS.users).countDocuments({ demo: { $ne: true }, mustChange: { $ne: true } })) === 0
  // Todo fijo salvo la anticipación (30 min o 1 h), que elige el dueño.
  const lead = shop.scheduling?.leadMinutes === 60 ? 60 : 30
  return { ...shop, scheduling: { ...DEFAULT_SCHEDULING, leadMinutes: lead }, mercadoPago: mpAvailable(), mercadoPagoTest: mpMode() === 'simulado' }
}

export async function updateShop(patch: Partial<Shop>) {
  // Abrir a mano marca la hora (para "pedir el PIN cada vez que abre el local").
  if (patch.isOpen === true) {
    const before = await col(COLLECTIONS.settings).findOne({ _id: SHOP_ID })
    if (!before?.isOpen) patch = { ...patch, openedAt: new Date().toISOString() }
  }
  // Nombre, dirección, logo y color son fijos: aunque lleguen, no se guardan.
  const { mercadoPago: _ignored, mercadoPagoTest: _t, name: _n, address: _a, logoUrl: _l, accent: _c, ...rest } = patch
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
