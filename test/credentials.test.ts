import { randomUUID } from 'node:crypto'
import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { col, COLLECTIONS, connectDb } from '../src/db/mongo.js'
import { hashPassword } from '../src/lib/auth.js'
import { seedIfEmpty } from '../src/scripts/seedData.js'

const ORIGIN = 'http://localhost:5173'
let app: ReturnType<typeof createApp>

const login = (email: string, password: string) =>
  request(app).post('/auth/login').set('origin', ORIGIN).send({ email, password })

beforeAll(async () => {
  await connectDb()
  await seedIfEmpty()
  await col(COLLECTIONS.users).insertOne({
    _id: randomUUID(), email: 'temp@admin.com', name: 'Temp', mustChange: true,
    passwordHash: await hashPassword('temp123'), createdAt: new Date().toISOString(),
  })
  app = createApp()
})

describe('cuenta temporal', () => {
  it('al entrar pide cambiar correo y contraseña y no deja usar el panel', async () => {
    const r = await login('temp@admin.com', 'temp123')
    expect(r.status).toBe(200)
    expect(r.body.mustChange).toBe(true)
    const cookie = r.headers['set-cookie'] as unknown as string[]
    const blocked = await request(app).get('/admin/orders/today').set('origin', ORIGIN).set('Cookie', cookie)
    expect(blocked.status).toBe(403)
    const me = await request(app).get('/auth/me').set('origin', ORIGIN).set('Cookie', cookie)
    expect(me.body.mustChange).toBe(true)
  })

  it('valida la contraseña actual, el largo y que el correo sea otro', async () => {
    const cookie = (await login('temp@admin.com', 'temp123')).headers['set-cookie'] as unknown as string[]
    const send = (body: object) => request(app).post('/auth/credentials').set('origin', ORIGIN).set('Cookie', cookie).send(body)
    expect((await send({ currentPassword: 'mal', email: 'dueno@laesquina.com', password: 'unaClaveLarga1' })).status).toBe(400)
    expect((await send({ currentPassword: 'temp123', email: 'dueno@laesquina.com', password: 'corta' })).status).toBe(400)
    expect((await send({ currentPassword: 'temp123', email: 'temp@admin.com', password: 'unaClaveLarga1' })).status).toBe(400)
  })

  it('después del cambio se cierra la sesión y entra con los datos nuevos', async () => {
    const r1 = await login('temp@admin.com', 'temp123')
    const cookie = r1.headers['set-cookie'] as unknown as string[]
    const other = (await login('temp@admin.com', 'temp123')).headers['set-cookie'] as unknown as string[]
    const r = await request(app).post('/auth/credentials').set('origin', ORIGIN).set('Cookie', cookie)
      .send({ currentPassword: 'temp123', email: 'Dueno@LaEsquina.com', password: 'unaClaveLarga1' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toEqual({ email: 'dueno@laesquina.com' })
    // Se cerraron todas las sesiones, también la de este navegador.
    expect((await request(app).get('/admin/orders/today').set('origin', ORIGIN).set('Cookie', cookie)).status).toBe(401)
    expect((await request(app).get('/admin/orders/today').set('origin', ORIGIN).set('Cookie', other)).status).toBe(401)
    expect((await login('temp@admin.com', 'temp123')).status).toBe(401)
    const again = await login('dueno@laesquina.com', 'unaClaveLarga1')
    expect(again.status).toBe(200)
    expect(again.body.mustChange).toBe(false)
    const fresh = again.headers['set-cookie'] as unknown as string[]
    expect((await request(app).get('/admin/orders/today').set('origin', ORIGIN).set('Cookie', fresh)).status).toBe(200)
  })
})

describe('primera cuenta', () => {
  it('no crea nada si ya hay cuentas', async () => {
    const { ensureFirstAdmin } = await import('../src/services/firstAdmin.js')
    expect(await ensureFirstAdmin()).toBe(false)
  })

  it('con la base vacía crea la cuenta de prueba temporal', async () => {
    const { ensureFirstAdmin } = await import('../src/services/firstAdmin.js')
    const users = await col(COLLECTIONS.users).find({}).toArray()
    await col(COLLECTIONS.users).deleteMany({})
    try {
      expect(await ensureFirstAdmin()).toBe(true)
      const r = await login('laesquina@admin.com', 'admin123')
      expect(r.status).toBe(200)
      expect(r.body.mustChange).toBe(true)
    } finally {
      await col(COLLECTIONS.users).deleteMany({})
      for (const u of users) await col(COLLECTIONS.users).insertOne(u)
    }
  })
})

describe('vaciar para entregar', () => {
  it('pide contraseña y VACIAR, borra pedidos y cuentas y deja la cuenta temporal', async () => {
    await col(COLLECTIONS.users).insertOne({
      _id: randomUUID(), email: 'luciano@prueba.com', name: 'Luciano',
      passwordHash: await hashPassword('claveDeLuciano1'), createdAt: new Date().toISOString(),
    })
    await col(COLLECTIONS.orders).insertOne({ _id: randomUUID(), customerName: 'Prueba', status: 'pending', createdAt: new Date().toISOString() })
    const groupsBefore = await col(COLLECTIONS.groups).countDocuments({})
    const cookie = (await login('luciano@prueba.com', 'claveDeLuciano1')).headers['set-cookie'] as unknown as string[]
    const send = (body: object) => request(app).post('/admin/reset').set('origin', ORIGIN).set('Cookie', cookie).send(body)

    expect((await send({ password: 'mal', confirm: 'VACIAR' })).status).toBe(400)
    expect((await send({ password: 'claveDeLuciano1', confirm: 'vaciar' })).status).toBe(400)
    expect(await col(COLLECTIONS.orders).countDocuments({})).toBe(1)

    const r = await send({ password: 'claveDeLuciano1', confirm: 'VACIAR' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(await col(COLLECTIONS.orders).countDocuments({})).toBe(0)
    expect(await col(COLLECTIONS.groups).countDocuments({})).toBe(groupsBefore)
    const users = await col(COLLECTIONS.users).find({}).toArray()
    expect(users.map((u) => [u.email, u.mustChange])).toEqual([['laesquina@admin.com', true]])
    expect((await request(app).get('/admin/orders/today').set('origin', ORIGIN).set('Cookie', cookie)).status).toBe(401)
    expect((await login('laesquina@admin.com', 'admin123')).body.mustChange).toBe(true)
  })
})
