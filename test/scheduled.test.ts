import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { connectDb } from '../src/db/mongo.js'
import { seedIfEmpty } from '../src/scripts/seedData.js'
import { dayKeyAR } from '../src/lib/dates.js'
import { updateShop } from '../src/services/shop.js'
import type { Catalog, Order, PublicOrder, Slot, SlotsAnswer } from '../src/shared/types.js'

const ORIGIN = 'http://localhost:5173'
let app: ReturnType<typeof createApp>
let cookie: string[]
let catalog: Catalog

const post = (url: string, body: object = {}) => request(app).post(url).set('origin', ORIGIN).set('Cookie', cookie ?? []).send(body)
const get = (url: string) => request(app).get(url).set('origin', ORIGIN).set('Cookie', cookie ?? [])
const line = () => ({ type: 'sandwich', presetId: null, optionIds: ['Pebete', 'Jamón cocido'].map((n) => catalog.options.find((o) => o.name === n)!.id) })

beforeAll(async () => {
  await connectDb()
  await seedIfEmpty({ demoAdmin: true })
  // Abre todo el día, todos los días; el local está CERRADO ahora (igual se puede programar).
  await updateShop({
    isOpen: false,
    schedule: { auto: false, days: Array(7).fill({ open: '00:00', close: '23:55' }) },
    scheduling: { enabled: true, slotMinutes: 15, leadMinutes: 30, daysAhead: 60, maxPerSlot: 0, prepMinutes: 15 },
  })
  app = createApp()
  catalog = (await request(app).get('/public/catalog')).body
  const r = await post('/auth/login', { email: 'admin@laesquina.local', password: 'laesquina123' })
  cookie = r.headers['set-cookie'] as unknown as string[]
})

describe('pedidos para retirar más tarde', () => {
  let slot: Slot
  let id: string

  it('lista días (hasta dos meses) y los horarios de cada uno, desde 30 minutos después', async () => {
    const a: SlotsAnswer = (await get('/public/slots')).body
    expect(a.days.length).toBeGreaterThan(50)
    expect(Date.parse(a.slots[0].at) - Date.now()).toBeGreaterThanOrEqual(30 * 60_000)
    slot = a.slots[a.slots.length - 1]
    const later: SlotsAnswer = (await get(`/public/slots?day=${a.days[10].day}`)).body
    expect(later.day).toBe(a.days[10].day)
    expect(later.slots.every((s) => s.day === a.days[10].day)).toBe(true)
  })

  it('la anticipación se puede pasar a 1 hora (y nada más)', async () => {
    expect((await request(app).patch('/admin/shop').set('origin', ORIGIN).set('Cookie', cookie).send({ scheduling: { leadMinutes: 45 } })).status).toBe(400)
    const r = await request(app).patch('/admin/shop').set('origin', ORIGIN).set('Cookie', cookie).send({ scheduling: { leadMinutes: 60 } })
    expect(r.body.scheduling).toMatchObject({ leadMinutes: 60, maxPerSlot: 0, prepMinutes: 15 })
    const a: SlotsAnswer = (await get('/public/slots')).body
    expect(Date.parse(a.slots[0].at) - Date.now()).toBeGreaterThanOrEqual(60 * 60_000)
    await request(app).patch('/admin/shop').set('origin', ORIGIN).set('Cookie', cookie).send({ scheduling: { leadMinutes: 30 } })
  })

  it('rechaza un horario que no existe', async () => {
    const r = await post('/public/orders', { customerName: 'Ana', note: '', lines: [line()], pickupAt: new Date(Date.now() + 5 * 60_000).toISOString() })
    expect(r.status).toBe(400)
  })

  it('se puede pedir con el local cerrado y paga con Mercado Pago (simulado)', async () => {
    const r = await post('/public/orders', { customerName: 'Ana', note: '', lines: [line()], pickupAt: slot.at })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    id = r.body.id
    const pay = await post(`/public/orders/${id}/mercadopago`)
    expect(pay.body.url).toMatch(/^\/pago-prueba\//)
    expect((await post(`/public/orders/${id}/mercadopago/simulate`, { result: 'approved' })).status).toBe(200)
    const o: PublicOrder = (await get(`/public/orders/${id}`)).body
    expect(o.status).toBe('paid')
    expect(o.paidVia).toBe('mp')
    expect(o.pickupAt).toBe(slot.at)
  })

  it('al pagarse llega a la cocina al toque, asignado y con su horario', async () => {
    const o: Order = (await get('/admin/orders/today')).body.find((x: Order) => x.id === id)
    expect(o.queuedAt).toBeTruthy()
    expect(o.pickupAt).toBe(slot.at)
    // Si es para hoy se asigna ya; si es para otro día, ese día lo reparte el servidor.
    if (slot.day === dayKeyAR()) expect(o.cookId).toBeTruthy()
    else expect(o.cookId).toBeNull()
  })

  it('el llamador no lo muestra hasta que se acerca la hora', async () => {
    expect((await get('/public/board')).body.preparing).toHaveLength(0)
  })

  it('pedido de grupo para más tarde: el organizador elige el horario y lo paga todo', async () => {
    const g = (await post('/public/groups', { hostName: 'Oficina' })).body
    await post(`/public/groups/${g.id}/items`, { memberId: 'm1', who: 'Ana', lines: [line()] })
    await post(`/public/groups/${g.id}/items`, { memberId: 'm2', who: 'Beto', lines: [line(), line()] })
    const a: SlotsAnswer = (await get('/public/slots')).body
    const sent = await post(`/public/groups/${g.id}/send`, { hostToken: g.hostToken, note: '', pickupAt: a.slots[2].at })
    expect(sent.status, JSON.stringify(sent.body)).toBe(200)
    const o: PublicOrder = (await get(`/public/orders/${sent.body.orderId}`)).body
    expect(o.pickupAt).toBe(a.slots[2].at)
    expect(o.lines).toHaveLength(3)
    expect(o.customerName).toBe('Oficina')
  })

  it('el pago rechazado no lo marca pagado', async () => {
    const a: SlotsAnswer = (await get('/public/slots')).body
    const r = await post('/public/orders', { customerName: 'Caro', note: '', lines: [line()], pickupAt: a.slots[0].at })
    await post(`/public/orders/${r.body.id}/mercadopago/simulate`, { result: 'rejected' })
    expect((await get(`/public/orders/${r.body.id}`)).body.status).toBe('pending')
  })
})
