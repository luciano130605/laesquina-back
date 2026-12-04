import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { connectDb } from '../src/db/mongo.js'
import { seedIfEmpty } from '../src/scripts/seedData.js'
import { syncShifts } from '../src/services/cooks.js'
import { updateShop } from '../src/services/shop.js'
import type { Cook } from '../src/shared/types.js'

const ORIGIN = 'http://localhost:5173'
let app: ReturnType<typeof createApp>
let cookie: string[]
const send = (m: 'get' | 'patch', url: string, body?: object) => request(app)[m](url).set('origin', ORIGIN).set('Cookie', cookie ?? []).send(body)

beforeAll(async () => {
  await connectDb()
  await seedIfEmpty({ demoAdmin: true })
  // El local abre todos los días casi todo el día (salvo el test de días cerrados).
  await updateShop({ schedule: { auto: false, days: Array(7).fill({ open: '00:00', close: '23:59' }) } })
  app = createApp()
  const r = await request(app).post('/auth/login').set('origin', ORIGIN).send({ email: 'admin@laesquina.local', password: 'laesquina123' })
  cookie = r.headers['set-cookie'] as unknown as string[]
})

/** "HH:MM" en Argentina, desplazado `min` minutos desde ahora. */
const at = (min: number) => new Date(Date.now() - 3 * 3600_000 + min * 60_000).toISOString().slice(11, 16)
const week = (h: { open: string; close: string } | null) => Array(7).fill(h)

describe('turnos con horario', () => {
  let cook: Cook
  // Mediodía fijo: cerca de la medianoche "ahora ± 1 h" cruza de día y el turno no es válido.
  beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-02T15:00:00Z') }) })
  afterAll(() => { vi.useRealTimers() })

  it('con horario que incluye ahora, queda en turno solo', async () => {
    cook = (await send('get', '/admin/cooks')).body[0]
    await send('patch', `/admin/cooks/${cook.id}`, { active: false })
    const r = await send('patch', `/admin/cooks/${cook.id}`, { shifts: week({ open: at(-60), close: at(60) }) })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const c: Cook = (await send('get', '/admin/cooks')).body.find((x: Cook) => x.id === cook.id)
    expect(c.active).toBe(true)
    expect(c.shifts).toHaveLength(7)
  })

  it('a mano no se puede cambiar si tiene horario', async () => {
    const r = await send('patch', `/admin/cooks/${cook.id}`, { active: false })
    expect(r.status).toBe(400)
  })

  it('cuando termina su horario, sale del turno solo', async () => {
    await send('patch', `/admin/cooks/${cook.id}`, { shifts: week({ open: at(-60), close: at(60) }) })
    const changed = await syncShifts(Date.now() + 2 * 3600_000)
    expect(changed).toBeGreaterThan(0)
    const c: Cook = (await send('get', '/admin/cooks')).body.find((x: Cook) => x.id === cook.id)
    expect(c.active).toBe(false)
  })

  it('no deja cargar turno un día que el local cierra, ni fuera de su horario', async () => {
    await updateShop({ schedule: { auto: false, days: [null, ...Array(6).fill({ open: '10:00', close: '20:00' })] } })
    const sunday = await send('patch', `/admin/cooks/${cook.id}`, { shifts: [{ open: '10:00', close: '14:00' }, ...Array(6).fill(null)] })
    expect(sunday.status).toBe(400)
    expect(sunday.body.error).toMatch(/domingo/)
    const early = await send('patch', `/admin/cooks/${cook.id}`, { shifts: [null, { open: '09:00', close: '14:00' }, ...Array(5).fill(null)] })
    expect(early.status).toBe(400)
    const ok = await send('patch', `/admin/cooks/${cook.id}`, { shifts: [null, { open: '10:00', close: '20:00' }, ...Array(5).fill(null)] })
    expect(ok.status).toBe(200)
    await updateShop({ schedule: { auto: false, days: Array(7).fill({ open: '00:00', close: '23:59' }) } })
  })

  it('sin horario vuelve a ser a mano', async () => {
    await send('patch', `/admin/cooks/${cook.id}`, { shifts: null })
    expect((await send('patch', `/admin/cooks/${cook.id}`, { active: true })).status).toBe(200)
  })
})
