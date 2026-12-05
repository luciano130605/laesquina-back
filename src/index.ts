import { createServer } from 'node:http'
import { allowedOrigins, env, mailMode, mpMode } from './config/env.js'
import { initPush, pushReady } from './services/push.js'
import { closeDb, connectDb } from './db/mongo.js'
import { logger } from './lib/logger.js'
import { attachRealtime, closeRealtime } from './realtime/hub.js'
import { createApp } from './app.js'
import { seedIfEmpty } from './scripts/seedData.js'
import { assignScheduledForToday, syncShifts } from './services/cooks.js'
import { announceScheduledOnBoard } from './services/orders.js'
import { closeDueGroups } from './services/groups.js'
import { syncHolidays } from './services/holidays.js'
import { ensureFirstAdmin } from './services/firstAdmin.js'
import { runMigrations } from './services/migrations.js'
import { runWinback, watchPromos } from './services/customers.js'

async function main() {
  await connectDb()
  // Con la base en memoria arrancamos con el menú de ejemplo.
  if (env.MONGODB_URI === 'memory') await seedIfEmpty()
  // Base nueva (local o Atlas): la primera cuenta se crea sola y se configura desde el front.
  await ensureFirstAdmin()
  // Correcciones de datos que corren una sola vez por base.
  await runMigrations()
  // Claves de los avisos (push): del entorno o guardadas en la base.
  await initPush()

  const server = createServer(createApp())
  attachRealtime(server)
  // Que una conexión lenta no quede colgada para siempre.
  server.requestTimeout = 30_000
  server.headersTimeout = 35_000

  // Cada minuto: los pedidos de hoy sin nadie asignado (por ejemplo, los que se pagaron ayer
  // para retirar hoy) se reparten entre los que están en turno.
  setInterval(() => {
    // Turnos con horario: entran y salen solos.
    syncShifts().catch((e) => logger.error({ err: e }, 'No se pudieron actualizar los turnos'))
    assignScheduledForToday().catch((e) => logger.error({ err: e }, 'No se pudieron repartir los pedidos sin asignar'))
  }, 60_000).unref()

  // Cada 30 segundos: los pedidos para más tarde que ya entran en el llamador (10 min antes).
  setInterval(() => {
    announceScheduledOnBoard().catch((e) => logger.error({ err: e }, 'No se pudo actualizar el llamador'))
    // Los pedidos de grupo se cierran solos antes de la hora de retiro.
    closeDueGroups().catch((e) => logger.error({ err: e }, 'No se pudieron cerrar los pedidos de grupo'))
  }, 30_000).unref()

  // Cada hora: "¿por qué dejaste de venir?" a quien compraba seguido y dejó de venir.
  setInterval(() => {
    runWinback().catch((e) => logger.error({ err: e }, 'No se pudo revisar quién dejó de venir'))
  }, 60 * 60_000).unref()

  // Cada minuto: si una promo empezó o terminó por la hora, las pantallas se enteran solas.
  setInterval(() => {
    watchPromos().catch((e) => logger.error({ err: e }, 'No se pudieron revisar las promos'))
  }, 60_000).unref()
  watchPromos().catch(() => {})

  syncShifts().catch(() => {})

  // Feriados de ArgentinaDatos: al arrancar y dos veces por día (por si agregan uno nuevo).
  syncHolidays().catch(() => {})
  setInterval(() => {
    syncHolidays().catch((e) => logger.error({ err: e }, 'No se pudieron actualizar los feriados'))
  }, 12 * 60 * 60_000).unref()

  server.listen(env.PORT, () => {
    logger.info(
      { port: env.PORT, origins: [...allowedOrigins], mercadoPago: mpMode(), push: pushReady(), mail: mailMode() },
      `La Esquina API escuchando en http://localhost:${env.PORT}`,
    )
  })

  // Railway manda SIGTERM al redeployar: cerramos prolijo.
  const shutdown = (signal: string) => {
    logger.info({ signal }, 'Cerrando…')
    closeRealtime()
    server.close(() => {
      closeDb().finally(() => process.exit(0))
    })
    setTimeout(() => process.exit(1), 10_000).unref()
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}

main().catch((e) => {
  logger.fatal({ err: e }, 'No se pudo arrancar el servidor')
  process.exit(1)
})
