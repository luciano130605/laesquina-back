import request from 'supertest'
import { beforeAll, describe, expect, it, vi } from 'vitest'

// Capturamos lo que se mandaría a cada celular.
const sent: { endpoint: string; title: string; body: string }[] = []
vi.mock('../src/services/push.js', async (orig) => ({
  ...(await orig<typeof import('../src/services/push.js')>()),
  sendPush: vi.fn(async (subs: { endpoint: string }[], p: { title: string; body: string }) => {
    for (const s of subs) sent.push({ endpoint: s.endpoint, title: p.title, body: p.body })
    return []
  }),
}))

const { createApp } = await import('../src/app.js')
const { connectDb } = await import('../src/db/mongo.js')
const { seedIfEmpty } = await import('../src/scripts/seedData.js')
const { updateShop } = await import('../src/services/shop.js')

const ORIGIN = 'http://localhost:5173'
let app: ReturnType<typeof createApp>
let admin: string[] = []
const post = (url: string, body: object = {}, cookie: string[] = []) => request(app).post(url).set('origin', ORIGIN).set('Cookie', cookie).send(body)
const get = (url: string) => request(app).get(url).set('origin', ORIGIN)
const sub = (n: string) => ({ subscription: { endpoint: `https://push.example/${n}`, keys: { p256dh: 'x'.repeat(20), auth: 'y'.repeat(10) } } })

beforeAll(async () => {
  await connectDb()
  await seedIfEmpty({ demoAdmin: true })
  await updateShop({
    isOpen: true,
    schedule: { auto: false, days: Array(7).fill({ open: '00:00', close: '23:55' }) },
    scheduling: { enabled: true, slotMinutes: 15, leadMinutes: 30, daysAhead: 60, maxPerSlot: 0, prepMinutes: 15 },
  })
  app = createApp()
  admin = (await post('/auth/login', { email: 'admin@laesquina.local', password: 'laesquina123' })).headers['set-cookie'] as unknown as string[]
})

describe('avisos del pedido de grupo', () => {
  it('al que retira "Pasá a retirar el N"; a los demás "Lo trae X"; y al cancelar, a todos', async () => {
    const catalog = (await get('/public/catalog')).body
    const line = { type: 'sandwich', presetId: null, optionIds: ['Pebete', 'Jamón cocido'].map((n: string) => catalog.options.find((o: { name: string }) => o.name === n).id) }
    const slot = (await get('/public/slots')).body.slots[4].at
    const g = (await post('/public/groups', { hostName: 'Jorge', pickupAt: slot, payMode: 'each' })).body
    const m = (await post(`/public/groups/${g.id}/join`, { name: 'Martín' })).body
    for (const [w, n] of [[g, 'jorge'], [m, 'martin']] as const) {
      expect((await post(`/public/groups/${g.id}/push`, { memberId: w.memberId, key: w.key, ...sub(n) })).status).toBe(200)
      await post(`/public/groups/${g.id}/items`, { memberId: w.memberId, key: w.key, lines: [line] })
      await post(`/public/groups/${g.id}/pay/simulate`, { memberId: w.memberId, key: w.key, result: 'approved' })
    }
    await post(`/public/groups/${g.id}/picker`, { memberId: g.memberId, key: g.key, pickerId: m.memberId, send: true })
    const v = (await get(`/public/groups/${g.id}`)).body
    expect(v.status).toBe('sent')
    expect(sent).toHaveLength(0) // nada hasta que esté listo
    await post(`/admin/orders/${v.orderId}/status`, { status: 'ready' }, admin)
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    const martin = sent.find((s) => s.endpoint.endsWith('martin'))!
    const jorge = sent.find((s) => s.endpoint.endsWith('jorge'))!
    expect(martin.title).toBe('¡Listo!')
    expect(martin.body).toContain(`Pasá a retirar el ${v.order.number}`)
    expect(jorge.body).toContain('Lo trae Martín')

    // Cancelar: les llega a todos menos al que lo cancela.
    sent.length = 0
    const g2 = (await post('/public/groups', { hostName: 'Ana', pickupAt: slot, payMode: 'each' })).body
    const b = (await post(`/public/groups/${g2.id}/join`, { name: 'Beto' })).body
    await post(`/public/groups/${g2.id}/push`, { memberId: b.memberId, key: b.key, ...sub('beto') })
    await post(`/public/groups/${g2.id}/cancel`, { memberId: g2.memberId, key: g2.key })
    expect(sent).toEqual([{ endpoint: 'https://push.example/beto', title: 'Se canceló el pedido de grupo', body: 'Ana lo canceló.' }])
  })
})
