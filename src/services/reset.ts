import { col, COLLECTIONS } from '../db/mongo.js'
import { logger } from '../lib/logger.js'
import { broadcast } from '../realtime/hub.js'
import { seedIfEmpty } from '../scripts/seedData.js'
import { ensureFirstAdmin } from './firstAdmin.js'
import { resetPins } from './pins.js'

export type ResetOptions = {
  /** Borra los cocineros y deja los dos de ejemplo. */
  team: boolean
  /** Borra el menú, el logo y los datos del local, y vuelve a cargar el menú de ejemplo. */
  menu: boolean
}

/**
 * Deja la base lista para entregar: borra pedidos, opiniones, pagos, numeración y TODAS las
 * cuentas, y vuelve a crear la cuenta de prueba (admin@laesquina.local): el local queda
 * cerrado hasta que el dueño cree su cuenta. El menú y el equipo se conservan salvo que se pida lo contrario.
 */
export async function resetForDelivery({ team, menu }: ResetOptions) {
  const wipe = [
    COLLECTIONS.orders, COLLECTIONS.groupOrders, COLLECTIONS.counters, COLLECTIONS.mpPayments,
    COLLECTIONS.sessions, COLLECTIONS.users,
    // Clientes con cuenta, sus sesiones, códigos, promos y respuestas.
    COLLECTIONS.customers, COLLECTIONS.customerSessions, COLLECTIONS.loginCodes, COLLECTIONS.promos, COLLECTIONS.winback, COLLECTIONS.mailLog,
    ...(team ? [COLLECTIONS.cooks] : []),
    ...(menu ? [COLLECTIONS.groups, COLLECTIONS.options, COLLECTIONS.presets, COLLECTIONS.products, COLLECTIONS.combos, COLLECTIONS.images, COLLECTIONS.settings] : []),
  ]
  for (const name of wipe) await col(name).deleteMany({})
  // Los PIN vuelven a 1234.
  await resetPins()
  // Lo que se borró del menú, el local o el equipo vuelve con los valores de ejemplo.
  await seedIfEmpty()
  await ensureFirstAdmin()
  logger.warn({ team, menu }, 'Base vaciada para entregar')
  for (const ev of ['catalog', 'changed', 'team'] as const) broadcast(ev)
}
