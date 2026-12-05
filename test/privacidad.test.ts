import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { col, COLLECTIONS, connectDb } from '../src/db/mongo.js'
import { seedIfEmpty } from '../src/scripts/seedData.js'
import { updateShop } from '../src/services/shop.js'

const ORIGIN = 'http://localhost:5173'
let app: ReturnType<typeof createApp>
const post = (url: string, body: object = {}, cookie: string[] = []) => request(app).post(url).set('origin', ORIGIN).set('Cookie', cookie).send(body)

beforeAll(async () => {
  await connectDb()
  await seedIfEmpty({ demoAdmin: true })
  await updateShop({
    isOpen: false,
    schedule: { auto: false, days: Array(7).fill({ open: '00:00', close: '23:55' }) },
    scheduling: { enabled: true, slotMinutes: 15, leadMinutes: 30, daysAhead: 60, maxPerSlot: 0, prepMinutes: 15 },
  })
  app = createApp()
})

describe('borrar mi cuenta', () => {
  it('borra la cuenta, su mail de los registros y la saca de los pedidos de grupo', async () => {
    const email = 'se-va@mail.com'
    await post('/cliente/code', { email })
    const v = await post('/cliente/verify', { email, code: '1234' })
    expect(v.status).toBe(200)
    const cookie = v.headers['set-cookie'] as unknown as string[]
    const slot = (await request(app).get('/public/slots').set('origin', ORIGIN)).body.slots[4].at
    const g = (await post('/public/groups', { hostName: 'Se va', pickupAt: slot, payMode: 'each' }, cookie)).body
    const linked = async () => (await request(app).get(`/public/groups/${g.id}`).set('origin', ORIGIN)).body.members[0].linked
    expect(await linked()).toBe(true)

    expect((await request(app).delete('/cliente/me').set('origin', ORIGIN).set('Cookie', cookie)).status).toBe(200)
    expect(await linked()).toBe(false)
    expect(await col(COLLECTIONS.customers).findOne({ email })).toBeNull()
    expect(await col(COLLECTIONS.mailLog).findOne({ to: email })).toBeNull()
    expect(await col(COLLECTIONS.loginCodes).findOne({ _id: email })).toBeNull()
  })
})
