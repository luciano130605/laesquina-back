import { randomUUID } from 'node:crypto'
import { col, COLLECTIONS, toDoc } from '../db/mongo.js'
import { hashPassword } from '../lib/auth.js'
import { logger } from '../lib/logger.js'
import { ensureShop } from '../services/shop.js'
import type { Combo, Group, Option, Preset, Product } from '../shared/types.js'

/**
 * Menú inicial de La Esquina, sacado de la carta del local (el dueño lo edita
 * desde el panel → Ingredientes y precios). Solo se carga si la base está vacía.
 * El sánguche sale $6.500 (precio base del local); los fiambres clásicos (hasta el matambre)
 * no suman nada y los premium (desde el jamón cocido natural) suman $1.500.
 * Incluye 1 fiambre y 2 toppings: cada fiambre de más suma $1.500 y cada topping de más, $1.000.
 * Los aderezos, sin cargo. Todo esto se edita desde el panel → Ingredientes y precios.
 */
export function buildMenu(uid: () => string = randomUUID) {
  const CLASICO = 0
  const PREMIUM = 1500
  const EXTRA_FIAMBRE = 1500
  const EXTRA_TOPPING = 1000
  // [paso, mínimo, máximo (0 = sin límite), opciones, sin cargo, extra c/u]
  const data: [string, number, number, [string, number][], number?, number?][] = [
    ['Pan', 1, 1, [['Baguetin rústico', 0], ['Baguetin con queso gratinado', 0], ['Ciabatta rústica', 0], ['Pebete', 0]]],
    ['Fiambre', 1, 0, [
      ['Jamón cocido', CLASICO], ['Salame', CLASICO], ['Mortadela', CLASICO], ['Salchichón', CLASICO], ['Matambre', CLASICO],
      ['Jamón cocido natural', PREMIUM], ['Jamón crudo', PREMIUM], ['Lomo con hierbas', PREMIUM], ['Mortadela con pistacho', PREMIUM],
    ], 1, EXTRA_FIAMBRE],
    ['Queso', 0, 1, [['Queso dambo', 0], ['Queso tybo', 0], ['Queso cheddar', 0]]],
    ['Aderezos', 0, 0, [['Manteca', 0], ['Queso crema', 0], ['Mayonesa', 0], ['Mostaza', 0], ['Ketchup', 0]]],
    ['Toppings', 0, 0, [
      ['Lechuga', 0], ['Tomate', 0], ['Rúcula', 0], ['Palta', 0], ['Queso en hebras', 0], ['Aceitunas', 0], ['Pickles', 0],
    ], 2, EXTRA_TOPPING],
  ]
  const groups: Group[] = []
  const options: Option[] = []
  data.forEach(([name, min, max, opts, included, extraPrice], gi) => {
    const g: Group = { id: uid(), name, minSelect: min, maxSelect: max, position: gi, ...(extraPrice ? { included, extraPrice } : {}) }
    groups.push(g)
    opts.forEach(([n, price], oi) => options.push({ id: uid(), groupId: g.id, name: n, price, available: true, position: oi }))
  })
  const ids = (...names: string[]) => names.map((n) => options.find((o) => o.name === n)!.id)
  const presetData: [string, string, string[]][] = [
    ['Jamón y queso', 'Jamón cocido y tybo en pebete.', ids('Pebete', 'Jamón cocido', 'Queso tybo')],
    ['Salame y queso', 'Salame y dambo en baguetin rústico.', ids('Baguetin rústico', 'Salame', 'Queso dambo')],
    ['Crudo y queso', 'Jamón crudo y dambo en ciabatta rústica, con rúcula.', ids('Ciabatta rústica', 'Jamón crudo', 'Queso dambo', 'Rúcula')],
    ['Mortadela con pistacho', 'En baguetin con queso gratinado.', ids('Baguetin con queso gratinado', 'Mortadela con pistacho')],
  ]
  const presets: Preset[] = presetData.map(([name, description, optionIds], i) => ({ id: uid(), name, description, optionIds, available: true, position: i }))
  const products: Product[] = ([['Gaseosa 500 ml', 2500], ['Agua 500 ml', 2000]] as [string, number][])
    .map(([name, price], i) => ({ id: uid(), name, price, available: true, position: i }))
  const pid = (n: string) => products.find((p) => p.name === n)!.id
  const preset = (n: string) => presets.find((p) => p.name === n)!.id
  const combos: Combo[] = ([
    ['Clásico + bebida', 'Cualquier sánguche clásico con gaseosa o agua', 'Jamón y queso', ['Gaseosa 500 ml'], 8500],
    ['Premium + bebida', 'Cualquier sánguche premium con gaseosa o agua', 'Crudo y queso', ['Gaseosa 500 ml'], 10000],
  ] as [string, string, string, string[], number][]).map(([name, description, p, prods, price], i) => ({
    id: uid(), name, description, presetId: preset(p), productIds: prods.map(pid), price, available: true, position: i,
  }))
  return { groups, options, presets, products, combos }
}

/** Carga el menú y el local si la base está vacía. `demoAdmin`: crea un usuario de prueba (solo para localhost). */
export async function seedIfEmpty({ demoAdmin = false } = {}) {
  await ensureShop()
  if ((await col(COLLECTIONS.groups).countDocuments({})) === 0) {
    const menu = buildMenu()
    for (const [table, items] of Object.entries(menu)) {
      if (items.length) await col(table as keyof typeof menu).insertMany(items.map((i) => toDoc(i)))
    }
    logger.info('Menú de ejemplo cargado')
  }
  if ((await col(COLLECTIONS.cooks).countDocuments({})) === 0) {
    const names = ['Cocinero 1', 'Cocinero 2']
    await col(COLLECTIONS.cooks).insertMany(
      names.map((name, i) => ({ _id: randomUUID(), name, active: true, position: i, archived: false, createdAt: new Date().toISOString(), lastAssignedAt: null })),
    )
  }
  if (demoAdmin && (await col(COLLECTIONS.users).countDocuments({})) === 0) {
    await col(COLLECTIONS.users).insertOne({
      _id: randomUUID(), email: 'admin@laesquina.local', name: 'Admin de prueba',
      passwordHash: await hashPassword('laesquina123'), createdAt: new Date().toISOString(),
    })
    logger.warn('Usuario de prueba: admin@laesquina.local / laesquina123 (solo en la base en memoria)')
  }
}
