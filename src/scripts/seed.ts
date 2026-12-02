/** Carga el local, el menú de ejemplo y el equipo inicial si la base está vacía: `npm run seed`. */
import { closeDb, connectDb } from '../db/mongo.js'
import { seedIfEmpty } from './seedData.js'

await connectDb()
await seedIfEmpty()
await closeDb()
console.log('Listo.')
