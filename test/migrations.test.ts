import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { col, COLLECTIONS, connectDb } from '../src/db/mongo.js'
import { runMigrations } from '../src/services/migrations.js'

describe('corrección de precios y aceitunas (una sola vez)', () => {
  it('deja base $6.500, clásicos +$0, premium +$1.500 y saca las aceitunas', async () => {
    await connectDb()
    const fiambre = randomUUID(), toppings = randomUUID(), aceitunas = randomUUID(), crudo = randomUUID()
    await col(COLLECTIONS.settings).updateOne({ _id: 'shop' }, { $set: { basePrice: 0 } }, { upsert: true })
    await col(COLLECTIONS.groups).insertMany([
      { _id: fiambre, name: 'Fiambre', minSelect: 1, maxSelect: 1, position: 1 },
      { _id: toppings, name: 'Toppings', minSelect: 0, maxSelect: 2, position: 3 },
    ])
    await col(COLLECTIONS.options).insertMany([
      { _id: randomUUID(), groupId: fiambre, name: 'Matambre', price: 6500, available: true, position: 4 },
      { _id: crudo, groupId: fiambre, name: 'Jamón crudo', price: 8000, available: true, position: 6 },
      { _id: aceitunas, groupId: toppings, name: 'Aceitunas', price: 0, available: true, position: 4 },
    ])
    await col(COLLECTIONS.presets).insertOne({ _id: randomUUID(), name: 'Con aceitunas', description: '', optionIds: [crudo, aceitunas], available: true, position: 0 })

    await runMigrations()
    expect((await col(COLLECTIONS.settings).findOne({ _id: 'shop' }))?.basePrice).toBe(6500)
    expect((await col(COLLECTIONS.options).findOne({ name: 'Matambre' }))?.price).toBe(0)
    expect((await col(COLLECTIONS.options).findOne({ name: 'Jamón crudo' }))?.price).toBe(1500)
    expect(await col(COLLECTIONS.options).findOne({ name: 'Aceitunas' })).toBeNull()
    expect((await col(COLLECTIONS.presets).findOne({ name: 'Con aceitunas' }))?.optionIds).toEqual([crudo])

    // Si el dueño después cambia un precio, no se vuelve a pisar.
    await col(COLLECTIONS.options).updateOne({ name: 'Matambre' }, { $set: { price: 6500 } })
    await runMigrations()
    expect((await col(COLLECTIONS.options).findOne({ name: 'Matambre' }))?.price).toBe(6500)
  })
})
