import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { col, COLLECTIONS, connectDb } from '../src/db/mongo.js'
import { seedIfEmpty } from '../src/scripts/seedData.js'
import { updateShop } from '../src/services/shop.js'
import type { Catalog, Cook, Order, Stats } from '../src/shared/types.js'

const ORIGIN = 'http://localhost:5173'
let app: ReturnType<typeof createApp>
let cookie: string[]
let catalog: Catalog

/** Agente "del navegador": siempre manda el Origin del front. */
const api = () => ({
  get: (url: string) => request(app).get(url).set('origin', ORIGIN).set('Cookie', cookie ?? []),
  post: (url: string, body?: object) => request(app).post(url).set('origin', ORIGIN).set('Cookie', cookie ?? []).send(body ?? {}),
  patch: (url: string, body: object) => request(app).patch(url).set('origin', ORIGIN).set('Cookie', cookie ?? []).send(body),
  put: (url: string, body: object) => request(app).put(url).set('origin', ORIGIN).set('Cookie', cookie ?? []).send(body),
  del: (url: string) => request(app).delete(url).set('origin', ORIGIN).set('Cookie', cookie ?? []),
})

const sandwich = (names: string[]) => ({
  type: 'sandwich', presetId: null,
  optionIds: names.map((n) => catalog.options.find((o) => o.name === n)!.id),
})

async function newOrder(name: string, lines = [sandwich(['Pebete', 'Jamón cocido'])]) {
  const r = await api().post('/public/orders', { customerName: name, note: '', lines })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body.id as string
}
const getOrder = async (id: string) => (await api().get('/admin/orders/today')).body.find((o: Order) => o.id === id) as Order

beforeAll(async () => {
  await connectDb()
  await seedIfEmpty({ demoAdmin: true })
  await updateShop({ schedule: { auto: false, days: Array(7).fill(null) }, isOpen: true })
  app = createApp()
  catalog = (await request(app).get('/public/catalog')).body
})

describe('seguridad', () => {
  it('el panel pide sesión', async () => {
    const r = await request(app).get('/admin/orders/today')
    expect(r.status).toBe(401)
  })

  it('rechaza cambios desde otro sitio (CSRF)', async () => {
    const r = await request(app).post('/auth/login').set('origin', 'https://malo.com').send({ email: 'a@b.com', password: 'x' })
    expect(r.status).toBe(403)
  })

  it('login incorrecto da el mismo error exista o no el email', async () => {
    const a = await api().post('/auth/login', { email: 'admin@laesquina.local', password: 'mal' })
    const b = await api().post('/auth/login', { email: 'nadie@laesquina.local', password: 'mal' })
    expect(a.status).toBe(401)
    expect(b.body.error).toBe(a.body.error)
  })

  it('login correcto pone una cookie httpOnly', async () => {
    const r = await api().post('/auth/login', { email: 'admin@laesquina.local', password: 'laesquina123' })
    expect(r.status).toBe(200)
    cookie = r.headers['set-cookie'] as unknown as string[]
    expect(cookie.join(';')).toMatch(/HttpOnly/i)
    expect((await api().get('/auth/me')).body.email).toBe('admin@laesquina.local')
  })

  it('la tele muestra los combos con sánguche y bebida a elección', async () => {
    const board = (await api().get('/public/board')).body
    const clasico = board.promos.find((p: { name: string }) => p.name === 'Clásico + bebida')
    expect(clasico.items).toEqual(['Cualquier sánguche de $ 6.500', 'Gaseosa 500 ml o Agua 500 ml'])
    expect(clasico.description).toBe('Cualquier sánguche clásico con gaseosa o agua')
    expect(board.promos.find((p: { name: string }) => p.name === 'Premium + bebida').items[0]).toBe('Cualquier sánguche de $ 8.000')
  })

  it('un sánguche armado se puede pasar al combo de su mismo precio', async () => {
    const combo = (n: string) => catalog.combos.find((c) => c.name === n)!.id
    const own = sandwich(['Ciabatta rústica', 'Salame', 'Queso cheddar'])
    const id = await newOrder('Combero', [{ type: 'combo', comboId: combo('Clásico + bebida'), presetId: null, optionIds: own.optionIds }] as never)
    const o = await getOrder(id)
    expect(o.total).toBe(8500)
    const line = o.lines[0] as Extract<Order['lines'][number], { type: 'combo' }>
    expect(line.preset).toBe('Sánguche armado')
    expect(line.options.map((x) => x.name)).toEqual(['Ciabatta rústica', 'Salame', 'Queso cheddar'])
    expect(line.products).toEqual(['Gaseosa 500 ml'])
    // Se puede elegir otra bebida que no cueste más (agua), pero no una que no existe en el combo.
    const agua = catalog.products.find((p) => p.name === 'Agua 500 ml')!.id
    const conAgua = await newOrder('Con agua', [{ type: 'combo', comboId: combo('Clásico + bebida'), optionIds: own.optionIds, productIds: [agua] }] as never)
    const ca = (await getOrder(conAgua)).lines[0] as Extract<Order['lines'][number], { type: 'combo' }>
    expect(ca.products).toEqual(['Agua 500 ml'])
    expect((await getOrder(conAgua)).total).toBe(8500)
    const preset = catalog.presets[0].id
    const raro = await api().post('/public/orders', { customerName: 'Raro', note: '', lines: [{ type: 'combo', comboId: combo('Clásico + bebida'), productIds: [preset] }] })
    expect(raro.status).toBe(400)
    // Un premium ($8.000) no entra en el combo clásico.
    const premium = sandwich(['Pebete', 'Jamón crudo'])
    const bad = await api().post('/public/orders', { customerName: 'Vivo', note: '', lines: [{ type: 'combo', comboId: combo('Clásico + bebida'), optionIds: premium.optionIds }] })
    expect(bad.status).toBe(400)
  })

  it('el precio lo calcula el servidor (ignora lo que mande el navegador)', async () => {
    const id = await newOrder('Tramposo', [{ ...sandwich(['Pebete', 'Jamón crudo']), price: 1, total: 1 } as never])
    const o = await getOrder(id)
    // $6.500 de base + $1.500 por ser fiambre premium.
    expect(o.total).toBe(catalog.shop.basePrice + 1500)
    expect(o.total).toBe(8000)
  })

  it('valida el armado (pan obligatorio)', async () => {
    const r = await api().post('/public/orders', { customerName: 'X', note: '', lines: [sandwich(['Jamón cocido'])] })
    expect(r.status).toBe(400)
  })

  it('el cliente no ve quién lo arma ni datos internos', async () => {
    const id = await newOrder('Curioso')
    const r = await request(app).get(`/public/orders/${id}`)
    expect(r.body.cookId).toBeUndefined()
    expect(r.body.transfers).toBeUndefined()
    expect(r.body.pushSubs).toBeUndefined()
  })
})

describe('cocina: reparto, pases y estadísticas', () => {
  let cooks: Cook[]

  it('reparte al que está más libre', async () => {
    cooks = (await api().get('/admin/cooks')).body
    expect(cooks.length).toBe(2)
    const a = await newOrder('Ana')
    const b = await newOrder('Beto')
    await api().post(`/admin/orders/${a}/status`, { status: 'paid' })
    await api().post(`/admin/orders/${b}/status`, { status: 'paid' })
    const [oa, ob] = [await getOrder(a), await getOrder(b)]
    expect(oa.cookId).toBeTruthy()
    expect(ob.cookId).toBeTruthy()
    expect(oa.cookId).not.toBe(ob.cookId)
    expect(oa.paidVia).toBe('caja')
  })

  it('modo fijo: todo a la misma persona', async () => {
    await api().patch('/admin/shop', { assignMode: 'fixed', fixedCookId: cooks[1].id })
    const c = await newOrder('Caro')
    await api().post(`/admin/orders/${c}/status`, { status: 'paid' })
    expect((await getOrder(c)).cookId).toBe(cooks[1].id)
    await api().patch('/admin/shop', { assignMode: 'auto', fixedCookId: null })
  })

  it('se puede pasar un pedido a otra persona', async () => {
    const d = await newOrder('Dani')
    await api().post(`/admin/orders/${d}/status`, { status: 'paid' })
    const before = await getOrder(d)
    const other = cooks.find((c) => c.id !== before.cookId)!
    const r = await api().post(`/admin/orders/${d}/assign`, { cookId: other.id })
    expect(r.status).toBe(200)
    const after = await getOrder(d)
    expect(after.cookId).toBe(other.id)
    expect(after.cookName).toBe(other.name)
    expect(after.transfers).toHaveLength(1)
  })

  it('si alguien deja el turno, sus pedidos pasan al otro', async () => {
    await api().patch(`/admin/cooks/${cooks[0].id}`, { active: false })
    const today: Order[] = (await api().get('/admin/orders/today')).body
    expect(today.filter((o) => o.status === 'paid').every((o) => o.cookId === cooks[1].id)).toBe(true)
    await api().patch(`/admin/cooks/${cooks[0].id}`, { active: true, name: 'Mica' })
  })

  it('listo → calificación → cuenta para el local y la persona', async () => {
    const today: Order[] = (await api().get('/admin/orders/today')).body
    for (const o of today.filter((x) => x.status === 'paid')) await api().post(`/admin/orders/${o.id}/status`, { status: 'ready' })
    const rated = today.find((o) => o.customerName === 'Dani')!
    const r = await request(app).post(`/public/orders/${rated.id}/rate`).set('origin', ORIGIN).send({ rating: 5, tags: ['Rápido'], comment: '¡Buenísimo!' })
    expect(r.status).toBe(200)
    const again = await request(app).post(`/public/orders/${rated.id}/rate`).set('origin', ORIGIN).send({ rating: 1 })
    expect(again.status).toBe(409)

    const day = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10)
    const s: Stats = (await api().get(`/admin/stats?from=${day}`)).body
    expect(s.shop.ratingAvg).toBe(5)
    const who = s.cooks.find((c) => c.cookId === (rated.cookId))!
    expect(who.ratingAvg).toBe(5)
    expect(s.cooks.reduce((n, c) => n + c.sandwiches, 0)).toBe(4)
    const passer = s.cooks.find((c) => c.passed > 0)
    expect(passer).toBeTruthy()
  })

  it('la caja no puede cobrar un pedido cancelado por el cliente', async () => {
    const e = await newOrder('Eli')
    await request(app).post(`/public/orders/${e}/cancel`).set('origin', ORIGIN).send({})
    const r = await api().post(`/admin/orders/${e}/status`, { status: 'paid' })
    expect(r.status).toBe(409)
    expect(r.body.error).toMatch(/canceló/)
  })

  it('dar de baja a alguien no borra sus estadísticas', async () => {
    await api().del(`/admin/cooks/${cooks[0].id}`)
    expect((await api().get('/admin/cooks')).body).toHaveLength(1)
    expect(await col(COLLECTIONS.cooks).countDocuments({})).toBe(2)
  })
})

describe('caja: con qué se cobró', () => {
  it('guarda el medio de pago y rechaza uno inventado', async () => {
    const id = await newOrder('Carla')
    expect((await api().post(`/admin/orders/${id}/status`, { status: 'paid', method: 'bitcoin' })).status).toBe(400)
    expect((await api().post(`/admin/orders/${id}/status`, { status: 'paid', method: 'debito' })).status).toBe(200)
    const o = await getOrder(id)
    expect(o.paidVia).toBe('caja')
    expect(o.payMethod).toBe('debito')
  })
})

describe('local', () => {
  it('valida lo que se puede cambiar', async () => {
    expect((await api().patch('/admin/shop', { minutesPerSandwich: -3 })).status).toBe(400)
  })

  it('nombre, dirección, logo y color son fijos: el panel no los puede cambiar', async () => {
    const r = await api().patch('/admin/shop', { name: 'Otro', address: 'Av. Belgrano 1502', logoUrl: '/x.png', accent: '#ff0000' })
    expect(r.body).toMatchObject({ name: 'La Esquina', address: 'Av. Belgrano 1500', logoUrl: null, accent: '#e8b04b' })
    expect((await api().post('/admin/shop/logo', { dataUrl: 'data:image/png;base64,AAAA' })).status).toBe(404)
  })

  it('cambiar otra cosa no borra la dirección', async () => {
    const r = await api().patch('/admin/shop', { isOpen: true })
    expect(r.body.address).toBe('Av. Belgrano 1500')
    expect(r.body.closedMessage).toBe('')
  })

  it('cerrar sesión invalida la cookie', async () => {
    await api().post('/auth/logout')
    expect((await api().get('/admin/orders/today')).status).toBe(401)
  })
})
