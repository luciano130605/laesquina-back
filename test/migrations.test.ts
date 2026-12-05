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
    // Las aceitunas viejas salieron del sánguche de la casa (y después vuelven como topping nuevo).
    expect(await col(COLLECTIONS.options).findOne({ _id: aceitunas })).toBeNull()
    expect((await col(COLLECTIONS.presets).findOne({ name: 'Con aceitunas' }))?.optionIds).toEqual([crudo])

    // Si el dueño después cambia un precio, no se vuelve a pisar.
    await col(COLLECTIONS.options).updateOne({ name: 'Matambre' }, { $set: { price: 6500 } })
    await runMigrations()
    expect((await col(COLLECTIONS.options).findOne({ name: 'Matambre' }))?.price).toBe(6500)
  })
})

describe('aderezos y extras (una sola vez)', () => {
  it('suma los aderezos, los toppings nuevos y los extras ($1.500 fiambre, $1.000 topping); saca el huevo', async () => {
    await connectDb()
    await runMigrations()
    const g = (name: string) => col(COLLECTIONS.groups).findOne({ name })
    const names = async (name: string) => (await col(COLLECTIONS.options).find({ groupId: (await g(name))!._id }).toArray()).map((o) => o.name).sort()
    expect(await g('Fiambre')).toMatchObject({ included: 1, extraPrice: 1500, maxSelect: 0 })
    expect(await g('Toppings')).toMatchObject({ included: 2, extraPrice: 1000, maxSelect: 0 })
    expect(await names('Aderezos')).toEqual(['Ketchup', 'Manteca', 'Mayonesa', 'Mostaza', 'Queso crema'])
    expect(await names('Toppings')).toEqual(['Aceitunas', 'Lechuga', 'Palta', 'Pickles', 'Queso en hebras', 'Rúcula', 'Tomate'])
  })
})
