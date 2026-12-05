import { randomUUID } from 'node:crypto'
import type { UpdateFilter } from 'mongodb'
import { col, COLLECTIONS, type Doc } from '../db/mongo.js'
import { logger } from '../lib/logger.js'
import { broadcast } from '../realtime/hub.js'

/**
 * Correcciones de datos que corren UNA sola vez por base (se anotan en settings/_id = "migrations").
 * Sirven para arreglar lo que ya estaba cargado (producción, localhost) sin tocar la consola.
 */
const MIGRATIONS: { id: string; run: () => Promise<void> }[] = [
  {
    // El sánguche sale $6.500; los fiambres clásicos (hasta el matambre) no suman y los premium
    // (desde el jamón cocido natural) suman $1.500. Y se sacan las aceitunas.
    id: '2026-12-precios-y-aceitunas',
    async run() {
      await col(COLLECTIONS.settings).updateOne({ _id: 'shop', basePrice: 0 }, { $set: { basePrice: 6500 } })
      const fiambre = await col(COLLECTIONS.groups).findOne({ name: 'Fiambre' })
      if (fiambre) {
        await col(COLLECTIONS.options).updateMany({ groupId: fiambre._id, price: 6500 }, { $set: { price: 0 } })
        await col(COLLECTIONS.options).updateMany({ groupId: fiambre._id, price: 8000 }, { $set: { price: 1500 } })
      }
      const aceitunas = await col(COLLECTIONS.options).find({ name: 'Aceitunas' }).toArray()
      for (const o of aceitunas) {
        await col(COLLECTIONS.options).deleteOne({ _id: o._id })
        await col(COLLECTIONS.presets).updateMany({}, { $pull: { optionIds: o._id } } as unknown as UpdateFilter<Doc>)
      }
    },
  },
  {
    // Los combos ahora son "cualquier sánguche de ese precio + bebida a elección".
    id: '2026-12-combos-a-eleccion',
    async run() {
      await col(COLLECTIONS.combos).updateOne(
        { name: 'Clásico + bebida', description: 'Jamón y queso con gaseosa' },
        { $set: { description: 'Cualquier sánguche clásico con gaseosa o agua' } },
      )
      await col(COLLECTIONS.combos).updateOne(
        { name: 'Premium + bebida', description: 'Crudo y queso con gaseosa' },
        { $set: { description: 'Cualquier sánguche premium con gaseosa o agua' } },
      )
    },
  },
  {
    // Menú nuevo: aderezos (sin cargo) y toppings nuevos (vuelven las aceitunas; sale el huevo).
    // Incluye 1 fiambre y 2 toppings: cada fiambre de más suma $1.500 y cada topping de más, $1.000.
    id: '2026-12-aderezos-y-extras',
    async run() {
      const groups = col(COLLECTIONS.groups)
      const options = col(COLLECTIONS.options)
      await groups.updateOne({ name: 'Fiambre' }, { $set: { maxSelect: 0, included: 1, extraPrice: 1500 } })
      await groups.updateOne({ name: 'Toppings' }, { $set: { maxSelect: 0, included: 2, extraPrice: 1000 } })
      const queso = await groups.findOne({ name: 'Queso' })
      let aderezos = await groups.findOne({ name: 'Aderezos' })
      if (!aderezos) {
        const at = ((queso?.position as number | undefined) ?? 2) + 1
        // Hace lugar después del queso (los toppings quedan al final).
        await groups.updateMany({ position: { $gte: at } }, { $inc: { position: 1 } })
        await groups.insertOne({ _id: randomUUID(), name: 'Aderezos', minSelect: 0, maxSelect: 0, position: at })
        aderezos = await groups.findOne({ name: 'Aderezos' })
      }
      const ensure = async (groupId: string, names: string[]) => {
        for (const [i, name] of names.entries()) {
          if (await options.findOne({ groupId, name })) continue
          await options.insertOne({ _id: randomUUID(), groupId, name, price: 0, available: true, position: i })
        }
      }
      await ensure(aderezos!._id as string, ['Manteca', 'Queso crema', 'Mayonesa', 'Mostaza', 'Ketchup'])
      const toppings = await groups.findOne({ name: 'Toppings' })
      if (toppings) {
        await ensure(toppings._id as string, ['Lechuga', 'Tomate', 'Rúcula', 'Palta', 'Queso en hebras', 'Aceitunas', 'Pickles'])
        for (const o of await options.find({ groupId: toppings._id, name: 'Huevo' }).toArray()) {
          await options.deleteOne({ _id: o._id })
          await col(COLLECTIONS.presets).updateMany({}, { $pull: { optionIds: o._id } } as unknown as UpdateFilter<Doc>)
        }
      }
    },
  },
  {
    // Los pedidos de grupo de la primera versión no tienen integrantes: se cierran para que
    // la cuenta, "Mis pedidos" y los avisos no los lean como grupos nuevos.
    id: '2026-12-grupos-v1-cerrados',
    run: async () => {
      const groups = col(COLLECTIONS.groupOrders)
      await groups.updateMany({ members: { $exists: false }, status: { $in: ['open', 'sending'] } }, { $set: { status: 'expired' } })
      await groups.updateMany({ members: { $exists: false } }, { $set: { members: [], v1: true } })
    },
  },
]

export async function runMigrations() {
  const doc = await col(COLLECTIONS.settings).findOne({ _id: 'migrations' })
  const done = new Set<string>((doc?.done as string[] | undefined) ?? [])
  let changed = false
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue
    await m.run()
    done.add(m.id)
    changed = true
    logger.info({ migration: m.id }, 'Corrección de datos aplicada')
  }
  if (!changed) return
  await col(COLLECTIONS.settings).updateOne({ _id: 'migrations' }, { $set: { done: [...done] } }, { upsert: true })
  broadcast('catalog')
}
