import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { Db } from 'mongodb'
import { col, COLLECTIONS, connectDb } from '../src/db/mongo.js'
import { decryptBackup, dumpDb, encryptBackup, restoreDb } from '../src/lib/backup.js'

const PASS = 'una-frase-de-prueba-larga'

describe('copia de la base', () => {
  it('guarda, cifra y vuelve a cargar todo igual (fechas e imágenes incluidas)', async () => {
    const db = (await connectDb()) as Db
    const orderId = randomUUID(), imageId = randomUUID()
    const createdAt = new Date('2026-12-03T15:30:00Z')
    await col(COLLECTIONS.orders).insertOne({ _id: orderId, number: 27, total: 16650, createdAt })
    await col(COLLECTIONS.images).insertOne({ _id: imageId, data: Buffer.from([1, 2, 3, 250]), type: 'image/png' })
    await col(COLLECTIONS.loginCodes).insertOne({ _id: randomUUID(), code: 'x', expiresAt: new Date() })

    const backup = await dumpDb(db)
    expect(backup.collections.loginCodes).toBeUndefined()
    const file = await encryptBackup(backup, PASS)
    expect(file.includes(Buffer.from(orderId))).toBe(false) // no se lee sin la frase

    const back = await decryptBackup(file, PASS)
    await expect(restoreDb(db, back)).rejects.toThrow(/--force/) // la base ya tiene datos: no pisa sin --force
    await col(COLLECTIONS.orders).updateOne({ _id: orderId }, { $set: { total: 1 } }) // "se rompió" algo
    await col(COLLECTIONS.images).deleteMany({})
    await restoreDb(db, back, { force: true })

    const order = await col(COLLECTIONS.orders).findOne({ _id: orderId })
    expect(order?.total).toBe(16650)
    expect(new Date(order?.createdAt).toISOString()).toBe(createdAt.toISOString())
    const image = await col(COLLECTIONS.images).findOne({ _id: imageId })
    expect([...Buffer.from(image?.data.buffer ?? image?.data)]).toEqual([1, 2, 3, 250])
  })

  it('no abre con otra frase ni acepta frases cortas', async () => {
    const file = await encryptBackup({ version: 1, createdAt: new Date().toISOString(), collections: {} }, PASS)
    await expect(decryptBackup(file, 'otra-frase-distinta-123')).rejects.toThrow(/frase/)
    await expect(encryptBackup({ version: 1, createdAt: '', collections: {} }, 'corta')).rejects.toThrow(/BACKUP_PASSPHRASE/)
    await expect(decryptBackup(Buffer.from('cualquier cosa'), PASS)).rejects.toThrow(/no es una copia/)
  })
})
