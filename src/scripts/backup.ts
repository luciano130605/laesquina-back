/**
 * Copia cifrada de toda la base: `npm run backup -- [archivo]`.
 * Usa MONGODB_URI y MONGODB_DB (por defecto "laesquina") y la frase BACKUP_PASSPHRASE.
 * Alcanza con un usuario de Atlas de solo lectura. La GitHub Action "Copia de la base" la corre todos los días.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { MongoClient } from 'mongodb'
import { dumpDb, encryptBackup } from '../lib/backup.js'

const uri = process.env.MONGODB_URI
const dbName = process.env.MONGODB_DB || 'laesquina'
if (!uri || uri === 'memory') {
  console.error('Falta MONGODB_URI con la base de Atlas.')
  process.exit(1)
}
const out = process.argv[2] ?? `backup/laesquina-${new Date().toISOString().slice(0, 10)}.lebk`

const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15_000 })
try {
  await client.connect()
  const backup = await dumpDb(client.db(dbName))
  const file = await encryptBackup(backup, process.env.BACKUP_PASSPHRASE)
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, file)
  const counts = Object.entries(backup.collections).map(([n, d]) => `${n}: ${d.length}`).join(', ')
  console.log(`Copia lista: ${out} (${(file.length / 1024).toFixed(0)} KB). ${counts}`)
} catch (err) {
  console.error('No se pudo hacer la copia:', err instanceof Error ? err.message : err)
  process.exitCode = 1
} finally {
  await client.close()
}
