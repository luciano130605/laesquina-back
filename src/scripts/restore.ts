/**
 * Carga una copia en una base: `npm run restore -- archivo.lebk [--force]`.
 * Usa MONGODB_URI, MONGODB_DB y BACKUP_PASSPHRASE. Sin --force no pisa una base que ya tiene datos.
 * Recomendado: probarla primero en una base nueva (otro MONGODB_DB) y recién después en la real.
 */
import { readFileSync } from 'node:fs'
import { MongoClient } from 'mongodb'
import { decryptBackup, restoreDb } from '../lib/backup.js'

const [file, ...flags] = process.argv.slice(2)
const force = flags.includes('--force')
const uri = process.env.MONGODB_URI
const dbName = process.env.MONGODB_DB || 'laesquina'
if (!file || !uri || uri === 'memory') {
  console.error('Uso: MONGODB_URI=... BACKUP_PASSPHRASE=... npm run restore -- archivo.lebk [--force]')
  process.exit(1)
}

const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15_000 })
try {
  const backup = await decryptBackup(readFileSync(file), process.env.BACKUP_PASSPHRASE)
  await client.connect()
  console.log(`Cargando la copia del ${backup.createdAt} en la base "${dbName}"${force ? ' (pisando lo que haya)' : ''}…`)
  const counts = await restoreDb(client.db(dbName), backup, { force })
  console.log('Listo:', Object.entries(counts).map(([n, c]) => `${n}: ${c}`).join(', '))
} catch (err) {
  console.error('No se pudo cargar la copia:', err instanceof Error ? err.message : err)
  process.exitCode = 1
} finally {
  await client.close()
}
