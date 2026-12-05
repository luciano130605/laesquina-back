import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { col, COLLECTIONS, connectDb } from '../src/db/mongo.js'
import { seedIfEmpty } from '../src/scripts/seedData.js'
import { runMigrations } from '../src/services/migrations.js'

const ORIGIN = 'http://localhost:5173'
let app: ReturnType<typeof createApp>

/** Un pedido de grupo como los guardaba la primera versión: sin integrantes. */
const v1 = (id: string, status: string) => ({
  _id: id, hostName: 'Viejo', status, orderId: null, createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 3600_000).toISOString(), items: [], hostToken: 'x', v: 1,
})

beforeAll(async () => {
  await connectDb()
  await seedIfEmpty({ demoAdmin: true })
  await col(COLLECTIONS.groupOrders).insertMany([v1('viejo-abierto', 'open'), v1('viejo-enviado', 'sent')] as never)
  app = createApp()
})

describe('pedidos de grupo de la primera versión en la base', () => {
  it('se puede entrar a la cuenta igual (antes daba 500)', async () => {
    const agent = request.agent(app)
    await agent.post('/cliente/code').set('origin', ORIGIN).send({ email: 'viejos@test.local' })
    const r = await agent.post('/cliente/verify').set('origin', ORIGIN).send({ email: 'viejos@test.local', code: '1234', name: 'Vale' })
    expect(r.status).toBe(200)
    expect(r.body.me.name).toBe('Vale')
    expect((await agent.get('/cliente/me').set('origin', ORIGIN)).status).toBe(200)
    expect((await agent.get('/cliente/orders').set('origin', ORIGIN)).status).toBe(200)
  })

  it('un link a un grupo viejo dice que no existe, sin romperse', async () => {
    const r = await request(app).get('/public/groups/viejo-abierto').set('origin', ORIGIN)
    expect(r.status).toBe(200)
    expect(r.body).toBeNull()
    expect((await request(app).post('/public/groups/viejo-abierto/join').set('origin', ORIGIN).send({ name: 'Ana' })).status).toBe(404)
  })

  it('la migración los cierra', async () => {
    await runMigrations()
    const g = await col(COLLECTIONS.groupOrders).findOne({ _id: 'viejo-abierto' })
    expect(g?.status).toBe('expired')
    expect(g?.members).toEqual([])
    expect((await col(COLLECTIONS.groupOrders).findOne({ _id: 'viejo-enviado' }))?.status).toBe('sent')
  })
})
