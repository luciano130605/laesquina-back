import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import request from 'supertest'
import WebSocket from 'ws'
import { attachRealtime, closeRealtime } from '../src/realtime/hub.js'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { connectDb } from '../src/db/mongo.js'
import { seedIfEmpty } from '../src/scripts/seedData.js'
import { runWinback } from '../src/services/customers.js'
import { updateShop } from '../src/services/shop.js'
import { stampBalance } from '../src/shared/loyalty.js'
import type { Catalog, Order } from '../src/shared/types.js'

const ORIGIN = 'http://localhost:5173'
let app: ReturnType<typeof createApp>
let catalog: Catalog
let admin: string[] = []
let client: string[] = []

const req = (cookie: string[]) => ({
  get: (url: string) => request(app).get(url).set('origin', ORIGIN).set('Cookie', cookie),
  post: (url: string, body?: object) => request(app).post(url).set('origin', ORIGIN).set('Cookie', cookie).send(body ?? {}),
  put: (url: string, body: object) => request(app).put(url).set('origin', ORIGIN).set('Cookie', cookie).send(body),
  del: (url: string) => request(app).delete(url).set('origin', ORIGIN).set('Cookie', cookie),
})

const sandwich = (names: string[], extra: object = {}) => ({
  type: 'sandwich', presetId: null, optionIds: names.map((n) => catalog.options.find((o) => o.name === n)!.id), ...extra,
})
const clasico = () => sandwich(['Pebete', 'Jamón cocido'])

async function order(cookie: string[], lines: object[] = [clasico()], extra: object = {}) {
  const r = await req(cookie).post('/public/orders', { customerName: 'Ana', note: '', lines, ...extra })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body.id as string
}
const pay = async (id: string) => {
  const r = await req(admin).post(`/admin/orders/${id}/status`, { status: 'paid', method: 'efectivo' })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
}
const me = async () => (await req(client).get('/cliente/me')).body
const staffOrder = async (id: string) => ((await req(admin).get('/admin/orders/today')).body as Order[]).find((o) => o.id === id)!

async function login(email: string, orderId?: string) {
  const c = await req([]).post('/cliente/code', { email })
  expect(c.status, JSON.stringify(c.body)).toBe(200)
  // Sin Resend (localhost y tests) se entra con el código de prueba 1234.
  expect(c.body.test).toBe(true)
  const v = await req([]).post('/cliente/verify', { email, code: '1234', ...(orderId ? { orderId } : {}) })
  expect(v.status, JSON.stringify(v.body)).toBe(200)
  return v.headers['set-cookie'] as unknown as string[]
}

beforeAll(async () => {
  await connectDb()
  await seedIfEmpty({ demoAdmin: true })
  await updateShop({ schedule: { auto: false, days: Array(7).fill(null) }, isOpen: true })
  app = createApp()
  catalog = (await request(app).get('/public/catalog')).body
  const r = await req([]).post('/auth/login', { email: 'admin@laesquina.local', password: 'laesquina123' })
  admin = r.headers['set-cookie'] as unknown as string[]
})

describe('sellos (cálculo)', () => {
  const day = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 86400_000).toISOString()
  it('cada 5 sellos, un premio; se canjean los más viejos', () => {
    const b = stampBalance([{ at: day(0), earned: 3, redeemed: 0 }, { at: day(10), earned: 3, redeemed: 0 }], Date.parse(day(20)))
    expect(b).toMatchObject({ stamps: 6, rewards: 1 })
    const after = stampBalance([{ at: day(0), earned: 3, redeemed: 0 }, { at: day(10), earned: 3, redeemed: 0 }, { at: day(15), earned: 0, redeemed: 1 }], Date.parse(day(20)))
    expect(after.stamps).toBe(1)
    // El que quedó es de día 10: vence al año de ese día.
    expect(after.nextExpiry).toBe(new Date(Date.parse(day(10)) + 365 * 86400_000).toISOString())
  })
  it('vencen al año', () => {
    const b = stampBalance([{ at: day(0), earned: 4, redeemed: 0 }, { at: day(200), earned: 1, redeemed: 0 }], Date.parse(day(370)))
    expect(b).toMatchObject({ stamps: 1, rewards: 0 })
  })
})

describe('cuenta del cliente', () => {
  it('la primera compra es sin cuenta y suma al crear la cuenta', async () => {
    const first = await order([], [clasico(), sandwich(['Pebete', 'Salame'])])
    await pay(first)
    client = await login('ana@mail.com', first)
    expect(client.join(';')).toMatch(/le_cliente=.*HttpOnly/i)
    const m = await me()
    expect(m).toMatchObject({ email: 'ana@mail.com', name: 'Ana', stamps: 2, rewards: 0 })
    expect((await req([]).get(`/public/orders/${first}`)).body).toMatchObject({ linked: true, stamps: 2 })
  })

  it('el código equivocado no entra, y a los 5 intentos hay que pedir otro', async () => {
    await req([]).post('/cliente/code', { email: 'otro@mail.com' })
    for (let i = 0; i < 5; i++) expect((await req([]).post('/cliente/verify', { email: 'otro@mail.com', code: '000000' })).status).toBe(400)
    // Ya se pasó de intentos: ni el de prueba entra, hay que pedir otro.
    expect((await req([]).post('/cliente/verify', { email: 'otro@mail.com', code: '1234' })).status).toBe(400)
  })

  it('con 5 sellos el 6° clásico es gratis (y un premium paga la diferencia)', async () => {
    // Ya tiene 2; con un combo (1) y dos sánguches más llega a 5.
    const combo = catalog.combos.find((c) => c.name === 'Clásico + bebida')!
    await pay(await order(client, [{ type: 'combo', comboId: combo.id }]))
    await pay(await order(client, [clasico(), clasico()]))
    expect(await me()).toMatchObject({ stamps: 5, rewards: 1 })

    // Sin cuenta no se puede usar un premio.
    expect((await req([]).post('/public/orders', { customerName: 'X', note: '', lines: [clasico().optionIds && { ...clasico(), reward: true }] })).status).toBe(401)

    const premium = sandwich(['Pebete', 'Jamón crudo'], { reward: true })
    const id = await order(client, [premium, clasico()])
    const o = await staffOrder(id)
    expect(o.subtotal).toBe(8000 + 6500)
    expect(o.discounts).toEqual([{ label: 'Premio: clásico gratis', amount: 6500 }])
    expect(o.total).toBe(8000)
    // El premio queda reservado: no se puede usar en otro pedido mientras este no se pague o venza.
    expect((await me()).rewards).toBe(0)
    expect((await req(client).post('/public/orders', { customerName: 'Ana', note: '', lines: [{ ...clasico(), reward: true }] })).status).toBe(400)
    await pay(id)
    // Se canjearon 5; el sánguche gratis no suma sello, el otro sí.
    expect(await me()).toMatchObject({ stamps: 1, rewards: 0 })
  })

  it('a distancia solo con cuenta', async () => {
    expect((await req([]).post('/public/orders', { customerName: 'X', note: '', lines: [clasico()], remote: true })).status).toBe(401)
    const id = await order(client, [clasico()], { remote: true })
    expect((await staffOrder(id)).remote).toBe(true)
  })

  it('las promos descuentan solo a los que tienen cuenta', async () => {
    const r = await req(admin).post('/admin/promos', { title: 'Jueves de clientes', body: 'Solo hoy', percent: 10, startsAt: new Date(Date.now() - 60_000).toISOString(), endsAt: null })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect((await me()).offers).toHaveLength(1)
    // Sin cuenta no se ve: las promos son solo para clientes con cuenta.
    expect((await req([]).get('/public/promos')).status).toBe(404)
    expect(await req([]).get('/cliente/me').then((r) => r.body)).toBeNull()
    const withAccount = await staffOrder(await order(client))
    expect(withAccount.total).toBe(6500 - 650)
    expect((await staffOrder(await order([]))).total).toBe(6500)
    const sent = await req(admin).post(`/admin/promos/${r.body.id}/send`, { push: true, mail: true })
    expect(sent.body.count).toBe(1)
    expect((await req(admin).get('/admin/mails')).body[0].subject).toBe('Jueves de clientes')
    // Solo "aviso al celular", pero no tiene avisos (iPhone): le llega por mail igual.
    const before = (await req(admin).get('/admin/mails')).body.length
    expect((await req(admin).post(`/admin/promos/${r.body.id}/send`, { push: true, mail: false })).body.count).toBe(1)
    expect((await req(admin).get('/admin/mails')).body.length).toBe(before + 1)
  })

  it('"¿por qué dejaste de venir?": a los 20 días, una sola vez', async () => {
    expect(await runWinback()).toBe(0)
    const later = Date.now() + 21 * 86400_000
    expect(await runWinback(later)).toBe(1)
    expect(await runWinback(later)).toBe(0)
    const mail = (await req(admin).get('/admin/mails')).body[0]
    expect(mail.subject).toMatch(/por qué dejaste de venir/)
    const token = mail.text.match(/\/volve\/([\w-]+)/)[1]
    expect((await req([]).get(`/public/volve/${token}`)).body.name).toBe('Ana')
    expect((await req([]).post(`/public/volve/${token}`, { reason: 'Está caro', comment: '' })).status).toBe(200)
    expect((await req(admin).get('/admin/winback')).body[0]).toMatchObject({ name: 'Ana', reason: 'Está caro' })
    // El link sirve una sola vez.
    expect((await req([]).get(`/public/volve/${token}`)).status).toBe(404)
  })

  it('el panel ve los clientes y puede canjear a mano', async () => {
    const list = (await req(admin).get('/admin/customers')).body
    expect(list[0]).toMatchObject({ email: 'ana@mail.com', stamps: expect.any(Number), winbackAsked: true, winbackAt: null })
    const before = list[0].stamps
    await req(admin).post(`/admin/customers/${list[0].id}/stamps`, { action: 'add' })
    expect((await me()).stamps).toBe(before + 1)
  })

  it('todo en vivo por WebSocket: promos para todos, la cuenta solo a su dueño, clientes solo al panel', async () => {
    const server: Server = createServer(app)
    attachRealtime(server)
    await new Promise<void>((r) => server.listen(0, r))
    const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`
    const open = (cookies: string[]) => new Promise<{ got: string[]; ws: WebSocket }>((resolve) => {
      const ws = new WebSocket(url, { headers: { origin: ORIGIN, cookie: cookies.map((c) => c.split(';')[0]).join('; ') } })
      const got: string[] = []
      ws.on('message', (d) => {
        const { type } = JSON.parse(String(d))
        if (type === 'hello') resolve({ got, ws })
        else got.push(type)
      })
    })
    const [ana, anon, panel] = await Promise.all([open(client), open([]), open(admin)])
    const wait = () => new Promise((r) => setTimeout(r, 150))

    const customerId = (await req(admin).get('/admin/customers')).body[0].id
    await req(admin).post(`/admin/customers/${customerId}/stamps`, { action: 'add' })
    await wait()
    expect(ana.got).toContain('cuenta')
    expect(anon.got).not.toContain('cuenta')
    expect(panel.got).toContain('customers')
    expect(anon.got).not.toContain('customers')

    await req(admin).post('/admin/promos', { title: 'Viernes', body: '', percent: 5, startsAt: new Date().toISOString(), endsAt: null })
    await wait()
    expect(anon.got).toContain('promos')
    expect(ana.got).toContain('promos')

    for (const c of [ana, anon, panel]) c.ws.close()
    closeRealtime()
    await new Promise((r) => server.close(r))
  })

  it('borrar la cuenta', async () => {
    expect((await req(client).del('/cliente/me')).status).toBe(200)
    expect((await req(client).get('/cliente/me')).body).toBeNull()
    expect((await req(admin).get('/admin/customers')).body).toHaveLength(0)
  })
})

describe('aviso de la promo', () => {
  it('dice hasta cuándo vale', async () => {
    const { untilText } = await import('../src/services/customers.js')
    // 3/12/2026 15:00 en Argentina (18:00 UTC).
    const now = Date.parse('2026-12-03T18:00:00Z')
    expect(untilText('2026-12-04T02:59:00Z', now)).toBe('hasta hoy a las 23:59')
    expect(untilText('2026-12-04T23:00:00Z', now)).toBe('hasta mañana a las 20:00')
    expect(untilText('2026-12-06T02:59:00Z', now)).toBe('hasta el sábado 5/12 a las 23:59')
  })
})
