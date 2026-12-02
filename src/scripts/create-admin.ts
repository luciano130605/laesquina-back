/**
 * Crea (o actualiza la contraseña de) una cuenta del panel.
 *
 *   npm run create-admin -- dueño@laesquina.com "Nombre"
 *
 * La contraseña se pide por la terminal (no queda en el historial).
 */
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { closeDb, col, COLLECTIONS, connectDb } from '../db/mongo.js'
import { hashPassword } from '../lib/auth.js'

async function ask(q: string) {
  const rl = createInterface({ input: stdin, output: stdout })
  const a = await rl.question(q)
  rl.close()
  return a
}

const [emailArg, nameArg] = process.argv.slice(2)
const email = (emailArg ?? (await ask('Email: '))).trim().toLowerCase()
const name = (nameArg ?? (await ask('Nombre: '))).trim()
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Email inválido')
const password = process.env.ADMIN_PASSWORD ?? (await ask('Contraseña (mínimo 10 caracteres): '))
if (password.length < 10) throw new Error('La contraseña tiene que tener al menos 10 caracteres')

await connectDb()
const passwordHash = await hashPassword(password)
const existing = await col(COLLECTIONS.users).findOne({ email })
if (existing) {
  await col(COLLECTIONS.users).updateOne({ _id: existing._id }, { $set: { passwordHash, name: name || existing.name } })
  // Al cambiar la contraseña se cierran todas sus sesiones.
  await col(COLLECTIONS.sessions).deleteMany({ userId: existing._id })
  console.log(`Listo: se actualizó la contraseña de ${email} y se cerraron sus sesiones.`)
} else {
  await col(COLLECTIONS.users).insertOne({ _id: randomUUID(), email, name, passwordHash, createdAt: new Date().toISOString() })
  console.log(`Listo: se creó la cuenta ${email}.`)
}
await closeDb()
