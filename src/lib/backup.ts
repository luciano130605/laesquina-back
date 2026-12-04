import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCb } from 'node:crypto'
import { promisify } from 'node:util'
import { gunzipSync, gzipSync } from 'node:zlib'
import { BSON, type Db } from 'mongodb'
import { COLLECTIONS, type Doc } from '../db/mongo.js'

/**
 * Copia de seguridad de toda la base, cifrada.
 *
 * El archivo es: "LEBK1" + sal (16) + iv (12) + tag (16) + datos.
 * Los datos son la base en EJSON (guarda fechas e imágenes tal cual), comprimida con gzip
 * y cifrada con AES-256-GCM. La clave sale de BACKUP_PASSPHRASE con scrypt.
 * Sin la frase no se puede leer: por eso se puede guardar en un repo público.
 */

const scrypt = promisify(scryptCb) as (pass: string, salt: Buffer, len: number) => Promise<Buffer>
const MAGIC = Buffer.from('LEBK1')

/** Los códigos de entrada duran minutos: no tiene sentido copiarlos. */
const SKIP = new Set<string>([COLLECTIONS.loginCodes])
export const BACKUP_COLLECTIONS = Object.values(COLLECTIONS).filter((n) => !SKIP.has(n))

export type Backup = { version: 1; createdAt: string; collections: Record<string, Doc[]> }

export async function dumpDb(db: Db): Promise<Backup> {
  const collections: Record<string, Doc[]> = {}
  for (const name of BACKUP_COLLECTIONS) {
    collections[name] = (await db.collection(name).find({}).toArray()) as unknown as Doc[]
  }
  return { version: 1, createdAt: new Date().toISOString(), collections }
}

/** Carga una copia. Si la base ya tiene datos, solo pisa con force (para no borrar nada sin querer). */
export async function restoreDb(db: Db, backup: Backup, { force = false } = {}) {
  const counts: Record<string, number> = {}
  if (!force) {
    for (const name of Object.keys(backup.collections)) {
      if ((await db.collection(name).countDocuments({})) > 0) {
        throw new Error(`La base ya tiene datos en "${name}". Para pisarla usá --force.`)
      }
    }
  }
  for (const [name, docs] of Object.entries(backup.collections)) {
    const c = db.collection(name)
    if (force) await c.deleteMany({})
    if (docs.length) await c.insertMany(docs as never[])
    counts[name] = docs.length
  }
  return counts
}

function checkPassphrase(passphrase: string | undefined): string {
  if (!passphrase || passphrase.length < 16) throw new Error('Falta BACKUP_PASSPHRASE (al menos 16 caracteres).')
  return passphrase
}

export async function encryptBackup(backup: Backup, passphrase: string | undefined): Promise<Buffer> {
  const pass = checkPassphrase(passphrase)
  const salt = randomBytes(16), iv = randomBytes(12)
  const key = await scrypt(pass, salt, 32)
  const plain = gzipSync(Buffer.from(BSON.EJSON.stringify(backup, { relaxed: false })))
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([cipher.update(plain), cipher.final()])
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), data])
}

export async function decryptBackup(file: Buffer, passphrase: string | undefined): Promise<Backup> {
  const pass = checkPassphrase(passphrase)
  if (!file.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Este archivo no es una copia de La Esquina.')
  let p = MAGIC.length
  const salt = file.subarray(p, (p += 16)), iv = file.subarray(p, (p += 12)), tag = file.subarray(p, (p += 16))
  const key = await scrypt(pass, salt, 32)
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  let plain: Buffer
  try {
    plain = Buffer.concat([decipher.update(file.subarray(p)), decipher.final()])
  } catch {
    throw new Error('No se pudo abrir la copia: la frase no es la correcta o el archivo está dañado.')
  }
  const backup = BSON.EJSON.parse(gunzipSync(plain).toString(), { relaxed: true }) as Backup
  if (backup.version !== 1) throw new Error('Versión de copia desconocida.')
  return backup
}
