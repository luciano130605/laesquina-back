import request from 'supertest'
import { beforeAll, describe, expect, it, vi } from 'vitest'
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

  it('el pago rechazado no lo marca pagado', async () => {
    const a: SlotsAnswer = (await get('/public/slots')).body
    const r = await post('/public/orders', { customerName: 'Caro', note: '', lines: [line()], pickupAt: a.slots[0].at })
    await post(`/public/orders/${r.body.id}/mercadopago/simulate`, { result: 'rejected' })
    expect((await get(`/public/orders/${r.body.id}`)).body.status).toBe('pending')
  })

  it('antes de pagar se cancela hasta la anticipación; después, no', async () => {
    const a: SlotsAnswer = (await get('/public/slots')).body
    const at = a.slots[a.slots.length - 1].at
    const lead = (await get('/public/catalog')).body.shop.scheduling.leadMinutes as number
    const uno = (await post('/public/orders', { customerName: 'Dani', note: '', lines: [line()], pickupAt: at })).body.id
    expect((await post(`/public/orders/${uno}/cancel`)).status).toBe(200)

    const dos = (await post('/public/orders', { customerName: 'Dani', note: '', lines: [line()], pickupAt: at })).body.id
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(at) - (lead - 5) * 60_000 })
    try {
      const r = await post(`/public/orders/${dos}/cancel`)
      expect(r.status).toBe(409)
      expect(r.body.error).toMatch(/Ya no se puede cancelar/)
      // La caja tampoco.
      const c = await request(app).post(`/admin/orders/${dos}/status`).set('origin', ORIGIN).set('Cookie', cookie).send({ status: 'cancelled' })
      expect(c.status).toBe(409)
    } finally {
      vi.useRealTimers()
    }
  })

  it('un pedido pago no se cancela', async () => {
    const a: SlotsAnswer = (await get('/public/slots')).body
    const id = (await post('/public/orders', { customerName: 'Eli', note: '', lines: [line()], pickupAt: a.slots[a.slots.length - 1].at })).body.id
    await post(`/public/orders/${id}/mercadopago/simulate`, { result: 'approved' })
    const r = await post(`/public/orders/${id}/cancel`)
    expect(r.status).toBe(409)
    expect(r.body.error).toMatch(/pago no se puede cancelar/)
  })
})
