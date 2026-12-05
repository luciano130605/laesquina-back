import request from 'supertest'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { col, COLLECTIONS, connectDb } from '../src/db/mongo.js'
import { seedIfEmpty } from '../src/scripts/seedData.js'
import { closeDueGroups } from '../src/services/groups.js'
import { updateShop } from '../src/services/shop.js'
import type { Catalog, GroupOrder, Order, PublicOrder, SlotsAnswer } from '../src/shared/types.js'
import type { OrderHistory } from '../src/shared/loyalty.js'

const ORIGIN = 'http://localhost:5173'
let app: ReturnType<typeof createApp>
let admin: string[] = []
let catalog: Catalog

const req = (cookie: string[] = []) => ({
  get: (url: string) => request(app).get(url).set('origin', ORIGIN).set('Cookie', cookie),
  post: (url: string, body: object = {}) => request(app).post(url).set('origin', ORIGIN).set('Cookie', cookie).send(body),
  del: (url: string) => request(app).delete(url).set('origin', ORIGIN).set('Cookie', cookie),
})
const clasico = (extra: object = {}) => ({ type: 'sandwich', presetId: null, optionIds: ['Pebete', 'Jamón cocido'].map((n) => catalog.options.find((o) => o.name === n)!.id), ...extra })
type Who = { memberId: string; key: string }

async function login(email: string) {
  await req().post('/cliente/code', { email })
  const v = await req().post('/cliente/verify', { email, code: '1234' })
  expect(v.status, JSON.stringify(v.body)).toBe(200)
  return v.headers['set-cookie'] as unknown as string[]
}

async function slot(i = 4) {
  const a: SlotsAnswer = (await req().get('/public/slots')).body
  return a.slots[i].at
}

async function create(payMode: 'each' | 'host', hostName = 'Jorge', cookie: string[] = []) {
  const r = await req(cookie).post('/public/groups', { hostName, pickupAt: await slot(), payMode })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body as { id: string } & Who
}
const join = async (id: string, name: string, cookie: string[] = []) => {
  const r = await req(cookie).post(`/public/groups/${id}/join`, { name })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body as Who
}
const add = (id: string, w: Who, lines: object[] = [clasico()]) => req().post(`/public/groups/${id}/items`, { ...w, lines })
const pay = async (id: string, w: Who) => {
  const s = await req().post(`/public/groups/${id}/pay`, w)
  expect(s.status, JSON.stringify(s.body)).toBe(200)
  expect(s.body.url).toContain(`/pago-prueba/grupo/${id}`)
  const r = await req().post(`/public/groups/${id}/pay/simulate`, { ...w, result: 'approved' })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
}
const group = async (id: string) => (await req().get(`/public/groups/${id}`)).body as GroupOrder

beforeAll(async () => {
  await connectDb()
  await seedIfEmpty({ demoAdmin: true })
  // Local CERRADO ahora, pero con horario todo el día: los grupos son para retirar más tarde.
  await updateShop({
    isOpen: false,
    schedule: { auto: false, days: Array(7).fill({ open: '00:00', close: '23:55' }) },
    scheduling: { enabled: true, slotMinutes: 15, leadMinutes: 30, daysAhead: 60, maxPerSlot: 0, prepMinutes: 15 },
  })
  app = createApp()
  catalog = (await req().get('/public/catalog')).body
  const r = await req().post('/auth/login', { email: 'admin@laesquina.local', password: 'laesquina123' })
  admin = r.headers['set-cookie'] as unknown as string[]
  await req(admin).post('/admin/promos', { title: 'Jueves', body: '', percent: 10, startsAt: new Date(Date.now() - 60_000).toISOString(), endsAt: null })
})

describe('pedidos de grupo', () => {
  it('se arman para hoy o mañana, con una hora del local', async () => {
    const far: SlotsAnswer = (await req().get('/public/slots')).body
    const lejos = (await req().get(`/public/slots?day=${far.days[5].day}`)).body.slots[0].at
    expect((await req().post('/public/groups', { hostName: 'J', pickupAt: lejos, payMode: 'each' })).status).toBe(400)
    expect((await req().post('/public/groups', { hostName: 'J', pickupAt: '2026-01-01T03:07:00.000Z', payMode: 'each' })).status).toBe(400)
    const g = await create('each')
    const v = await group(g.id)
    expect(v.status).toBe('open')
    expect(Date.parse(v.pickupAt) - Date.parse(v.closesAt)).toBe(15 * 60_000)
    expect(v.members).toHaveLength(1)
    expect(v.pickerId).toBe(g.memberId)
  })

  it('cada uno paga lo suyo; con cuenta, con su promo y suma sellos; lo no pagado sale; va a nombre de quien retira', async () => {
    const valen = await login('valen@mail.com')
    const g = await create('each')
    const martin = await join(g.id, 'Martín')
    const v = await join(g.id, 'Valen', valen)
    const sofi = await join(g.id, 'Sofi')
    expect((await add(g.id, g)).status).toBe(200)
    expect((await add(g.id, martin, [clasico(), clasico()])).status).toBe(200)
    expect((await add(g.id, v)).status).toBe(200)
    expect((await add(g.id, sofi)).status).toBe(200)

    // Nadie toca lo de otro (ni el que organiza).
    const before = await group(g.id)
    const deMartin = before.items.find((i) => i.memberId === martin.memberId)!
    expect((await req().del(`/public/groups/${g.id}/items/${deMartin.id}?member=${g.memberId}&key=${g.key}`)).status).toBe(403)
    expect((await add(g.id, { memberId: martin.memberId, key: 'x'.repeat(24) })).status).toBe(403)

    // Valen tiene cuenta: su parte sale con el 10%.
    const mv = before.members.find((m) => m.id === v.memberId)!
    const mj = before.members.find((m) => m.id === g.memberId)!
    expect(mv.linked).toBe(true)
    expect(mv.total).toBe(Math.round(mj.total * 0.9))
    expect(mv.stamps).toBe(1)

    await pay(g.id, g)
    await pay(g.id, martin)
    await pay(g.id, v)
    // Ya pagó: no puede cambiar lo suyo.
    expect((await add(g.id, v)).status).toBe(409)

    // Retira Martín (solo alguien del grupo).
    expect((await req().post(`/public/groups/${g.id}/picker`, { ...g, pickerId: 'nadie' })).status).toBe(400)
    expect((await req().post(`/public/groups/${g.id}/picker`, { ...martin, pickerId: martin.memberId })).status).toBe(403)
    expect((await req().post(`/public/groups/${g.id}/picker`, { ...g, pickerId: martin.memberId })).status).toBe(200)

    // Llega la hora de cierre: Sofi no pagó, sale.
    await closeDueGroups(Date.parse(before.closesAt) + 1000)
    const after = await group(g.id)
    expect(after.status).toBe('sent')
    expect(after.items.some((i) => i.memberId === sofi.memberId)).toBe(false)
    const o: PublicOrder = (await req().get(`/public/orders/${after.orderId}`)).body
    expect(o.status).toBe('paid')
    expect(o.customerName).toBe('Martín')
    expect(o.lines).toHaveLength(4)
    expect(o.lines.map((l) => l.who)).toEqual(['Jorge', 'Martín', 'Martín', 'Valen'])
    expect(o.stamps).toBe(0)
    expect(o.total).toBe(after.members.filter((m) => m.paid).reduce((s, m) => s + m.total, 0))
    expect(after.order?.number).toBe(o.number)
    // Para la caja y la cocina, un solo pedido sin nombres de cada uno.
    const staff = ((await req(admin).get('/admin/orders/today')).body as Order[]).find((x) => x.id === o.id)
    if (staff) expect(staff.lines.every((l) => !l.who)).toBe(true)

    // Valen sumó su sello.
    expect((await req(valen).get('/cliente/me')).body.stamps).toBe(1)
    // No se puede cerrar dos veces.
    await closeDueGroups(Date.parse(before.closesAt) + 60_000)
    expect(await col(COLLECTIONS.orders).countDocuments({ groupId: g.id })).toBe(1)
  })

  it('"Pago yo todo": el que organiza paga y sale para la cocina', async () => {
    const g = await create('host', 'Ana')
    const beto = await join(g.id, 'Beto')
    await add(g.id, g)
    await add(g.id, beto, [clasico(), clasico()])
    // Beto no puede pagar: paga Ana.
    expect((await req().post(`/public/groups/${g.id}/pay`, beto)).status).toBe(400)
    await pay(g.id, g)
    const v = await group(g.id)
    expect(v.status).toBe('sent')
    const o: PublicOrder = (await req().get(`/public/orders/${v.orderId}`)).body
    expect(o.lines).toHaveLength(3)
    expect(o.customerName).toBe('Ana')
    expect(o.status).toBe('paid')
  })

  it('cada integrante suma solo lo suyo, también si crea su cuenta después', async () => {
    const luciano = await login('luciano-sellos@mail.com')
    const g = await create('host', 'Luciano', luciano)
    const valen = await join(g.id, 'Valen')
    await add(g.id, g, [clasico(), clasico()])
    await add(g.id, valen)
    await pay(g.id, g)
    const sent = await group(g.id)
    expect(sent.members.find((m) => m.id === valen.memberId)?.stamps).toBe(1)
    expect((await req(luciano).get('/cliente/me')).body.stamps).toBe(2)

    const valenAccount = await login('valen-sellos-nueva@mail.com')
    expect((await req(valenAccount).post(`/cliente/orders/${sent.orderId}/link`)).status).toBe(400)
    expect((await req(valenAccount).post(`/cliente/groups/${g.id}/link`, { ...valen, key: 'x'.repeat(24) })).status).toBe(403)
    expect((await req(valenAccount).post(`/cliente/groups/${g.id}/link`, valen)).status).toBe(200)
    expect((await req(valenAccount).post(`/cliente/groups/${g.id}/link`, valen)).status).toBe(200)
    expect((await req(valenAccount).get('/cliente/me')).body.stamps).toBe(1)
    expect((await req(luciano).get('/cliente/me')).body.stamps).toBe(2)
    const another = await login('otra-sellos@mail.com')
    expect((await req(another).post(`/cliente/groups/${g.id}/link`, valen)).status).toBe(400)
  })

  it('Valen organiza, paga todo y retira: Luciano (2 sánguches) suma 2 sellos y Valen (1) suma 1', async () => {
    const valenCookie = await login('valen-paga-todo@mail.com')
    const lucianoCookie = await login('luciano-pide-dos@mail.com')
    const g = await create('host', 'Valen', valenCookie)
    const luciano = await join(g.id, 'Luciano', lucianoCookie)
    await add(g.id, luciano, [clasico(), clasico()])
    await add(g.id, g)
    // Retira Valen (la que organiza) y paga todo ella.
    await pay(g.id, g)
    const v = await group(g.id)
    expect(v.status).toBe('sent')
    const o: PublicOrder = (await req().get(`/public/orders/${v.orderId}`)).body
    expect(o.customerName).toBe('Valen')
    expect(o.stamps).toBe(0)
    expect((await req(lucianoCookie).get('/cliente/me')).body.stamps).toBe(2)
    expect((await req(valenCookie).get('/cliente/me')).body.stamps).toBe(1)
  })

  it('"Mis pedidos": de un pedido de grupo solo aparece la parte de cada uno', async () => {
    const vale = await login('vale-historial@mail.com')
    const lu = await login('lu-historial@mail.com')
    const g = await create('host', 'Vale', vale)
    const luciano = await join(g.id, 'Luciano', lu)
    await add(g.id, luciano, [clasico(), clasico()])
    await add(g.id, g)
    await pay(g.id, g)
    const v = await group(g.id)
    const h = (await req(lu).get('/cliente/orders')).body as OrderHistory
    const mine = h.orders.find((o) => o.id === v.orderId)!
    expect(mine.group).toEqual({ id: g.id, hostName: 'Vale' })
    expect(mine.lines).toHaveLength(2)
    expect(mine.stamps).toBe(2)
    expect(mine.total).toBe(v.members.find((m) => m.id === luciano.memberId)!.total)
    expect(h.months).toContain(h.month)
    const hv = (await req(vale).get('/cliente/orders')).body as OrderHistory
    expect(hv.orders.find((o) => o.id === v.orderId)!.lines).toHaveLength(1)
    // Otro mes sin pedidos: vacío.
    expect(((await req(lu).get('/cliente/orders?month=2020-01')).body as OrderHistory).orders).toEqual([])
    expect((await request(app).get('/cliente/orders').set('origin', ORIGIN)).status).toBe(401)
  })

  it('si nadie paga, se cierra sin pedido', async () => {
    const g = await create('each')
    await add(g.id, g)
    const v = await group(g.id)
    await closeDueGroups(Date.parse(v.closesAt) + 1000)
    const after = await group(g.id)
    expect(after.status).toBe('expired')
    expect(after.orderId).toBeNull()
  })

  it('máximo 15 personas', async () => {
    const g = await create('each')
    for (let i = 0; i < 14; i++) await join(g.id, `P${i}`)
    expect((await req().post(`/public/groups/${g.id}/join`, { name: 'Una más' })).status).toBe(409)
  })

  it('el que organiza lo cancela (solo él) mientras nadie pagó', async () => {
    const g = await create('each')
    const m = await join(g.id, 'Martín')
    await add(g.id, m)
    expect((await req().post(`/public/groups/${g.id}/cancel`, m)).status).toBe(403)
    expect((await req().post(`/public/groups/${g.id}/cancel`, g)).status).toBe(200)
    expect((await group(g.id)).status).toBe('cancelled')
    expect((await add(g.id, g)).status).toBe(409)
  })

  it('si alguien ya pagó, el pedido de grupo no se cancela', async () => {
    const g = await create('each')
    const m = await join(g.id, 'Martín')
    await add(g.id, m)
    await pay(g.id, m)
    const r = await req().post(`/public/groups/${g.id}/cancel`, g)
    expect(r.status).toBe(409)
    expect(r.body.error).toMatch(/pagó/)
    expect((await group(g.id)).status).toBe('open')
  })

  it('no se cancela si falta menos que la anticipación (30 min) para retirarlo', async () => {
    const g = await create('each')
    const v = await group(g.id)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(v.pickupAt) - 25 * 60_000 })
    try {
      const r = await req().post(`/public/groups/${g.id}/cancel`, g)
      expect(r.status).toBe(409)
      expect(r.body.error).toMatch(/30 minutos/)
    } finally {
      vi.useRealTimers()
    }
  })
})
