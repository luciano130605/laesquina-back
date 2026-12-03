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
    _id: randomUUID(), email: 'temp@admin.com', name: 'Temp', demo: true,
    passwordHash: await hashPassword('temp123'), createdAt: new Date().toISOString(),
  })
  app = createApp()
})

const pinCheck = (cookie: string[], area: string, pin: string) =>
  request(app).post('/auth/pin').set('origin', ORIGIN).set('Cookie', cookie).send({ area, pin })

describe('cuenta de prueba', () => {
  it('en modo prueba el PIN del panel y de la caja es 1234', async () => {
    const cookie = (await login('temp@admin.com', 'temp123')).headers['set-cookie'] as unknown as string[]
    expect((await pinCheck(cookie, 'admin', '1234')).status).toBe(200)
    expect((await pinCheck(cookie, 'caja', '1234')).status).toBe(200)
    expect((await pinCheck(cookie, 'caja', '0000')).status).toBe(400)
    expect((await request(app).post('/auth/pin').set('origin', ORIGIN).send({ area: 'admin', pin: '1234' })).status).toBe(401)
  })

  it('ve todo, pero cualquier cambio pide crear la cuenta', async () => {
    const r = await login('temp@admin.com', 'temp123')
    expect(r.status).toBe(200)
    expect(r.body.demo).toBe(true)
    const cookie = r.headers['set-cookie'] as unknown as string[]
    expect((await request(app).get('/admin/orders/today').set('origin', ORIGIN).set('Cookie', cookie)).status).toBe(200)
    expect((await request(app).get('/admin/catalog').set('origin', ORIGIN).set('Cookie', cookie)).status).toBe(200)
    const blocked = await request(app).patch('/admin/shop').set('origin', ORIGIN).set('Cookie', cookie).send({ isOpen: true })
    expect(blocked.status).toBe(403)
    expect(blocked.body.code).toBe('demo')
    const me = await request(app).get('/auth/me').set('origin', ORIGIN).set('Cookie', cookie)
    expect(me.body.demo).toBe(true)
  })

  it('mientras solo esté la cuenta de prueba, el local está cerrado y no toma pedidos', async () => {
    const cat = (await request(app).get('/public/catalog')).body
    expect(cat.shop.setupPending).toBe(true)
    const pan = cat.options.find((o: { name: string }) => o.name === 'Pebete').id
    const fiambre = cat.options.find((o: { name: string }) => o.name === 'Salame').id
    const r = await request(app).post('/public/orders').set('origin', ORIGIN)
      .send({ customerName: 'Cliente', note: '', lines: [{ type: 'sandwich', presetId: null, optionIds: [pan, fiambre] }] })
    expect(r.status).toBe(400)
  })

  it('para crear la cuenta valida el largo y que el correo sea otro', async () => {
    const cookie = (await login('temp@admin.com', 'temp123')).headers['set-cookie'] as unknown as string[]
    const send = (body: object) => request(app).post('/auth/credentials').set('origin', ORIGIN).set('Cookie', cookie).send(body)
    const pins = { adminPin: '4321', cajaPin: '9876' }
    expect((await send({ email: 'dueno@laesquina.com', password: 'corta', ...pins })).status).toBe(400)
    expect((await send({ email: 'temp@admin.com', password: 'unaClaveLarga1', ...pins })).status).toBe(400)
    // Los PIN son obligatorios y de 4 números.
    expect((await send({ email: 'dueno@laesquina.com', password: 'unaClaveLarga1' })).status).toBe(400)
    expect((await send({ email: 'dueno@laesquina.com', password: 'unaClaveLarga1', adminPin: '12', cajaPin: '9876' })).status).toBe(400)
  })

  it('después del cambio se cierra la sesión y entra con los datos nuevos', async () => {
    const r1 = await login('temp@admin.com', 'temp123')
    const cookie = r1.headers['set-cookie'] as unknown as string[]
    const other = (await login('temp@admin.com', 'temp123')).headers['set-cookie'] as unknown as string[]
    const r = await request(app).post('/auth/credentials').set('origin', ORIGIN).set('Cookie', cookie)
      .send({ email: 'Dueno@LaEsquina.com', password: 'unaClaveLarga1', adminPin: '4321', cajaPin: '9876' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toEqual({ email: 'dueno@laesquina.com' })
    // Se cerraron todas las sesiones, también la de este navegador.
    expect((await request(app).get('/admin/orders/today').set('origin', ORIGIN).set('Cookie', cookie)).status).toBe(401)
    expect((await request(app).get('/admin/orders/today').set('origin', ORIGIN).set('Cookie', other)).status).toBe(401)
    expect((await login('temp@admin.com', 'temp123')).status).toBe(401)
    const again = await login('dueno@laesquina.com', 'unaClaveLarga1')
    expect(again.status).toBe(200)
    expect(again.body.demo).toBe(false)
    // Con la cuenta real creada, el local ya se puede abrir.
    expect((await request(app).get('/public/catalog')).body.shop.setupPending).toBe(false)
    const fresh = again.headers['set-cookie'] as unknown as string[]
    expect((await request(app).get('/admin/orders/today').set('origin', ORIGIN).set('Cookie', fresh)).status).toBe(200)
    // Los PIN elegidos reemplazan al 1234.
    expect((await pinCheck(fresh, 'admin', '4321')).status).toBe(200)
    expect((await pinCheck(fresh, 'caja', '9876')).status).toBe(200)
    expect((await pinCheck(fresh, 'admin', '1234')).status).toBe(400)
    // Y se pueden cambiar desde el panel.
    expect((await request(app).put('/admin/pins').set('origin', ORIGIN).set('Cookie', fresh).send({ caja: '5555' })).status).toBe(200)
    expect((await pinCheck(fresh, 'caja', '5555')).status).toBe(200)
    expect((await pinCheck(fresh, 'admin', '4321')).status).toBe(200)
  })
})

describe('primera cuenta', () => {
  it('no crea nada si ya hay cuentas', async () => {
    const { ensureFirstAdmin } = await import('../src/services/firstAdmin.js')
    expect(await ensureFirstAdmin()).toBe(false)
  })

  it('con la base vacía crea la cuenta de prueba', async () => {
    const { ensureFirstAdmin } = await import('../src/services/firstAdmin.js')
    const users = await col(COLLECTIONS.users).find({}).toArray()
    await col(COLLECTIONS.users).deleteMany({})
    try {
      expect(await ensureFirstAdmin()).toBe(true)
      const r = await login('admin@laesquina.local', 'admin123')
      expect(r.status).toBe(200)
      expect(r.body.demo).toBe(true)
    } finally {
      await col(COLLECTIONS.users).deleteMany({})
      for (const u of users) await col(COLLECTIONS.users).insertOne(u)
    }
  })
})

describe('vaciar para entregar', () => {
  it('pide contraseña y VACIAR, borra pedidos y cuentas y deja la cuenta de prueba', async () => {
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
    expect(users.map((u) => [u.email, u.demo])).toEqual([['admin@laesquina.local', true]])
    expect((await request(app).get('/admin/orders/today').set('origin', ORIGIN).set('Cookie', cookie)).status).toBe(401)
    expect((await login('admin@laesquina.local', 'admin123')).body.demo).toBe(true)
    expect((await request(app).get('/public/catalog')).body.shop.setupPending).toBe(true)
  })
})

describe('cuenta de prueba vieja', () => {
  it('si solo hay una cuenta de prueba con otros datos, la deja como admin@laesquina.local', async () => {
    const { ensureFirstAdmin } = await import('../src/services/firstAdmin.js')
    const users = await col(COLLECTIONS.users).find({}).toArray()
    await col(COLLECTIONS.users).deleteMany({})
    try {
      await col(COLLECTIONS.users).insertOne({
        _id: randomUUID(), email: 'laesquina@admin.com', name: 'Vieja', mustChange: true,
        passwordHash: await hashPassword('otra123'), createdAt: new Date().toISOString(),
      })
      expect(await ensureFirstAdmin()).toBe(true)
      expect((await login('admin@laesquina.local', 'admin123')).body.demo).toBe(true)
      expect(await ensureFirstAdmin()).toBe(false)
    } finally {
      await col(COLLECTIONS.users).deleteMany({})
      for (const u of users) await col(COLLECTIONS.users).insertOne(u)
    }
  })
})
