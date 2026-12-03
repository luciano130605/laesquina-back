import { MongoClient, type Collection, type Db } from 'mongodb'
import { env } from '../config/env.js'
import { logger } from '../lib/logger.js'
import { createMemoryDb } from './memoryDb.js'

/**
 * Conexión única a MongoDB, compartida por todo el servidor.
 * Usamos ids de texto (UUID) en `_id`, no ObjectId.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Doc = { _id: string; [key: string]: any }

export const COLLECTIONS = {
  settings: 'settings',
  users: 'users',
  sessions: 'sessions',
  groups: 'groups',
  options: 'options',
  presets: 'presets',
  products: 'products',
  combos: 'combos',
  cooks: 'cooks',
  orders: 'orders',
  counters: 'counters',
  groupOrders: 'groupOrders',
  images: 'images',
  mpPayments: 'mpPayments',
  customers: 'customers',
  customerSessions: 'customerSessions',
  loginCodes: 'loginCodes',
  promos: 'promos',
  winback: 'winback',
  mailLog: 'mailLog',
} as const

let client: MongoClient | null = null
let db: Db | null = null
let memory: ReturnType<typeof createMemoryDb> | null = null

export async function connectDb(): Promise<Db> {
  if (db) return db
  if (env.MONGODB_URI === 'memory') {
    // En producción nunca: los pedidos y la plata tienen que quedar en Atlas.
    if (env.NODE_ENV === 'production') throw new Error('MONGODB_URI=memory no se puede usar en producción: poné la URL de Atlas.')
    // En los tests nunca se guarda a disco: cada corrida arranca de cero.
    const file = process.env.VITEST || env.MEMORY_DB_FILE === 'off' ? undefined : env.MEMORY_DB_FILE
    memory = createMemoryDb(file)
    db = memory as unknown as Db
    logger.warn(file ? { file } : {}, file
      ? 'Base de PRUEBA guardada en archivo (borralo para empezar de cero). No usar en producción.'
      : 'Base EN MEMORIA: los datos se borran al reiniciar. No usar en producción.')
  } else {
    client = new MongoClient(env.MONGODB_URI, { maxPoolSize: 20, serverSelectionTimeoutMS: 10_000 })
    await client.connect()
    db = client.db(env.MONGODB_DB)
    logger.info({ db: env.MONGODB_DB }, 'Conectado a MongoDB')
  }
  await ensureIndexes(db)
  return db
}

export async function closeDb() {
  memory?.flush()
  memory = null
  await client?.close()
  client = null
  db = null
}

export function getDb(): Db {
  if (!db) throw new Error('La base todavía no está conectada')
  return db
}

export const col = (name: (typeof COLLECTIONS)[keyof typeof COLLECTIONS]): Collection<Doc> => getDb().collection<Doc>(name)

async function ensureIndexes(d: Db) {
  const c = (n: string) => d.collection(n)
  await Promise.all([
    c(COLLECTIONS.users).createIndex({ email: 1 }, { unique: true }),
    // Las sesiones se borran solas cuando vencen.
    c(COLLECTIONS.sessions).createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    ...(['groups', 'options', 'presets', 'products', 'combos', 'cooks'] as const).map((n) => c(n).createIndex({ position: 1 })),
    c(COLLECTIONS.orders).createIndex({ createdAt: -1 }),
    c(COLLECTIONS.orders).createIndex({ status: 1, createdAt: -1 }),
    c(COLLECTIONS.orders).createIndex({ cookId: 1, createdAt: -1 }),
    c(COLLECTIONS.groupOrders).createIndex({ status: 1, expiresAt: 1 }),
    c(COLLECTIONS.orders).createIndex({ customerId: 1, createdAt: -1 }),
    c(COLLECTIONS.customers).createIndex({ email: 1 }, { unique: true }),
    c(COLLECTIONS.customerSessions).createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    c(COLLECTIONS.loginCodes).createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
  ])
}

/** Mongo guarda `_id`; la app usa `id`. */
export function fromDoc<T>(doc: Doc | null | undefined): T | null {
  if (!doc) return null
  const { _id, ...rest } = doc
  return { id: _id, ...rest } as T
}

export const fromDocs = <T>(docs: Doc[]) => docs.map((d) => fromDoc<T>(d)!)

export function toDoc<T extends { id: string }>(item: T): Doc {
  const { id, ...rest } = item
  return { _id: id, ...rest }
}

export const isDuplicateKey = (e: unknown) => (e as { code?: number })?.code === 11000
