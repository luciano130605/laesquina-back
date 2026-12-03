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
