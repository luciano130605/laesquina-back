/**
 * Crea (o actualiza la contraseña de) una cuenta del panel.
 *
 *   npm run create-admin -- dueño@laesquina.com "Nombre"
 *   npm run create-admin -- --demo admin@laesquina.local "Prueba"
 *
 * Con `--demo` es una cuenta de prueba: ve todo pero para cambiar algo tiene que crear su
 * cuenta desde el front (y se permite una contraseña corta).
 *
 * La contraseña se pide por la terminal (no queda en el historial).
 */
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { closeDb, col, COLLECTIONS, connectDb } from '../db/mongo.js'
import { hashPassword } from '../lib/auth.js'
import { MIN_PASSWORD } from '../routes/schemas.js'

async function ask(q: string) {
  const rl = createInterface({ input: stdin, output: stdout })
  const a = await rl.question(q)
  rl.close()
  return a
}

const args = process.argv.slice(2)
const demo = args.includes('--demo')
const [emailArg, nameArg] = args.filter((a) => a !== '--demo')
const email = (emailArg ?? (await ask('Email: '))).trim().toLowerCase()
const name = (nameArg ?? (await ask('Nombre: '))).trim()
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Email inválido')
const min = demo ? 6 : MIN_PASSWORD
const password = process.env.ADMIN_PASSWORD ?? (await ask(`Contraseña (mínimo ${min} caracteres): `))
if (password.length < min) throw new Error(`La contraseña tiene que tener al menos ${min} caracteres`)

await connectDb()
const passwordHash = await hashPassword(password)
const existing = await col(COLLECTIONS.users).findOne({ email })
if (existing) {
  await col(COLLECTIONS.users).updateOne({ _id: existing._id }, { $set: { passwordHash, name: name || existing.name, demo, mustChange: false } })
  // Al cambiar la contraseña se cierran todas sus sesiones.
  await col(COLLECTIONS.sessions).deleteMany({ userId: existing._id })
  console.log(`Listo: se actualizó la contraseña de ${email} y se cerraron sus sesiones.`)
} else {
  await col(COLLECTIONS.users).insertOne({ _id: randomUUID(), email, name, passwordHash, demo, createdAt: new Date().toISOString() })
  console.log(`Listo: se creó la cuenta ${email}${demo ? ' (de prueba)' : ''}.`)
}
await closeDb()
