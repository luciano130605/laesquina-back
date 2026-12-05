import request from 'supertest'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.js'
import { connectDb } from '../src/db/mongo.js'
import { seedIfEmpty } from '../src/scripts/seedData.js'
import { candidateSlots } from '../src/services/slots.js'
import { clearHolidayCache, syncHolidays } from '../src/services/holidays.js'
import { getShop, updateShop } from '../src/services/shop.js'
import { cleanSchedule, closingTime, dayInfo, hoursOn, isShopOpen, nextOpening, openBySchedule, scheduleOf, type Schedule } from '../src/shared/hours.js'

const ORIGIN = 'http://localhost:5173'
/** Hora de Argentina → instante. */
const ar = (iso: string) => Date.parse(`${iso}-03:00`)
const week: Schedule = { auto: true, days: Array(7).fill({ open: '09:00', close: '22:30' }) }

describe('días especiales en el horario', () => {
  const s: Schedule = {
    ...week,
    special: [
      { date: '2026-12-24', hours: { open: '09:00', close: '14:00' }, name: 'Nochebuena' },
      { date: '2026-12-25', hours: null, name: 'Navidad' },
      { date: '2026-12-31', hours: { open: '20:00', close: '03:00' }, name: 'Fin de año' },
    ],
  }
  it('un feriado cerrado manda sobre el horario de la semana', () => {
    expect(openBySchedule(week, ar('2026-12-25T12:00'))).toBe(true)
    expect(openBySchedule(s, ar('2026-12-25T12:00'))).toBe(false)
    expect(nextOpening(s, ar('2026-12-25T12:00'))).toBe('mañana a las 09:00')
  })
  it('un horario especial cambia apertura y cierre', () => {
    expect(openBySchedule(s, ar('2026-12-24T13:00'))).toBe(true)
    expect(closingTime(s, ar('2026-12-24T13:00'))).toBe('14:00')
    expect(openBySchedule(s, ar('2026-12-24T15:00'))).toBe(false)
    // Fin de año: abre a la noche y sigue pasada la medianoche (ya es 1 de enero).
    expect(openBySchedule(s, ar('2026-12-31T12:00'))).toBe(false)
    expect(openBySchedule(s, ar('2027-01-01T02:00'))).toBe(true)
    expect(closingTime(s, ar('2027-01-01T02:00'))).toBe('03:00')
  })
  it('varios días cerrados seguidos: avisa con fecha cuándo vuelve', () => {
    const vac: Schedule = { ...week, special: Array.from({ length: 10 }, (_, i) => ({ date: `2027-01-${String(i + 1).padStart(2, '0')}`, hours: null, name: 'Vacaciones' })) }
    expect(nextOpening(vac, ar('2027-01-01T10:00'))).toBe('el lunes 11/1 a las 09:00')
  })
  it('valida, ordena, saca repetidos y los que ya pasaron', () => {
    const c = cleanSchedule({ ...week, special: [
      { date: '2099-03-02', hours: null },
      { date: '2099-03-01', hours: { open: '10:00', close: '13:00' }, name: '  Inventario  ' },
      { date: '2099-03-02', hours: { open: '11:00', close: '12:00' } },
      { date: '2000-01-01', hours: null },
    ] })
    expect(c.special).toEqual([
      { date: '2099-03-01', hours: { open: '10:00', close: '13:00' }, name: 'Inventario' },
      { date: '2099-03-02', hours: { open: '11:00', close: '12:00' } },
    ])
    expect(() => cleanSchedule({ ...week, special: [{ date: '25/12', hours: null }] })).toThrow(/fecha/)
    expect(() => cleanSchedule({ ...week, special: [{ date: '2099-12-25', hours: { open: '10:00', close: '10:00' } }] })).toThrow(/misma hora/)
  })
  it('los horarios para retirar más tarde respetan el feriado', async () => {
    await connectDb()
    await seedIfEmpty({ demoAdmin: true })
    await updateShop({
      schedule: { ...week, special: [{ date: '2099-06-20', hours: null, name: 'Día de la Bandera' }, { date: '2099-06-21', hours: { open: '18:00', close: '20:00' } }] },
      scheduling: { enabled: true, slotMinutes: 30, leadMinutes: 30, daysAhead: 3, maxPerSlot: 0, prepMinutes: 15 },
    })
    const shop = await getShop()
    const slots = candidateSlots(shop, ar('2099-06-19T23:00')).map((t) => new Date(t - 3 * 3600_000).toISOString().slice(0, 16))
    expect(slots.some((x) => x.startsWith('2099-06-20'))).toBe(false)
    const on21 = slots.filter((x) => x.startsWith('2099-06-21')).map((x) => x.slice(11))
    expect(on21.length).toBeGreaterThan(0)
    expect(on21.every((t) => t > '18:00' && t < '20:00')).toBe(true)
    expect(slots.some((x) => x.startsWith('2099-06-22T09:30'))).toBe(true)
  })
})

describe('reglas generales: feriados, no laborables, Nochebuena y Fin de año', () => {
  const holidays = [
    { date: '2026-12-08', kind: 'feriado' as const, name: 'Inmaculada Concepción de María' },
    { date: '2026-12-25', kind: 'feriado' as const, name: 'Navidad' },
    { date: '2027-03-23', kind: 'no laborable' as const, name: 'Puente turístico no laborable' },
  ]
  const s: Schedule = {
    ...week,
    holidays,
    rules: { feriados: null, noLaborables: { open: '10:00', close: '16:00' }, nochebuena: { open: '09:00', close: '15:00' }, finDeAnio: null },
  }
  it('cada fecha toma su regla', () => {
    expect(hoursOn(s, '2026-12-08')).toBeNull()
    expect(hoursOn(s, '2026-12-25')).toBeNull()
    expect(hoursOn(s, '2027-03-23')).toEqual({ open: '10:00', close: '16:00' })
    expect(hoursOn(s, '2026-12-24')).toEqual({ open: '09:00', close: '15:00' })
    expect(hoursOn(s, '2027-12-24')).toEqual({ open: '09:00', close: '15:00' })
    expect(hoursOn(s, '2026-12-31')).toBeNull()
    expect(hoursOn(s, '2026-12-09')).toEqual({ open: '09:00', close: '22:30' })
    expect(dayInfo(s, '2026-12-25')).toEqual({ hours: null, reason: 'Navidad' })
  })
  it('sin regla (horario normal), el feriado abre como cualquier día', () => {
    const n: Schedule = { ...s, rules: { nochebuena: null } }
    expect(hoursOn(n, '2026-12-25')).toEqual({ open: '09:00', close: '22:30' })
    expect(dayInfo(n, '2026-12-25').reason).toBeNull()
    expect(hoursOn(n, '2026-12-24')).toBeNull()
  })
  it('una fecha cargada a mano manda sobre la regla', () => {
    const m: Schedule = { ...s, special: [{ date: '2026-12-08', hours: { open: '12:00', close: '18:00' }, name: 'Abrimos igual' }] }
    expect(hoursOn(m, '2026-12-08')).toEqual({ open: '12:00', close: '18:00' })
  })
  it('el local abre y cierra solo según la regla, con los feriados guardados en el local', () => {
    const shop = { isOpen: true, schedule: { ...week, rules: { feriados: null } }, holidays }
    expect(isShopOpen(shop, ar('2026-12-08T12:00'))).toBe(false)
    expect(isShopOpen(shop, ar('2026-12-09T12:00'))).toBe(true)
    expect(nextOpening(scheduleOf(shop), ar('2026-12-08T12:00'))).toBe('mañana a las 09:00')
  })
  it('valida las reglas y no guarda los feriados dentro del horario', () => {
    const c = cleanSchedule({ ...week, holidays, rules: { feriados: null, nochebuena: { open: '09:00', close: '15:00' }, cualquiera: null } })
    expect(c.rules).toEqual({ feriados: null, nochebuena: { open: '09:00', close: '15:00' } })
    expect(c.holidays).toBeUndefined()
    expect(() => cleanSchedule({ ...week, rules: { finDeAnio: { open: '20:00', close: 'x' } } })).toThrow(/Fin de año/)
  })
})

describe('feriados de ArgentinaDatos', () => {
  let app: ReturnType<typeof createApp>
  let cookie: string[]
  beforeAll(async () => {
    await connectDb()
    await seedIfEmpty({ demoAdmin: true })
    app = createApp()
    const r = await request(app).post('/auth/login').set('origin', ORIGIN).send({ email: 'admin@laesquina.local', password: 'laesquina123' })
    cookie = r.headers['set-cookie'] as unknown as string[]
  })
  afterEach(() => { vi.unstubAllGlobals(); clearHolidayCache() })
  const get = (url: string) => request(app).get(url).set('origin', ORIGIN).set('Cookie', cookie)

  it('los trae, los ordena y los guarda un día', async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify([
      { fecha: '2026-12-25', tipo: 'inamovible', nombre: 'Navidad' },
      { fecha: '2026-12-08', tipo: 'inamovible', nombre: 'Inmaculada Concepción de María' },
      { fecha: 'mal', tipo: 'x', nombre: 'roto' },
    ]), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const r = await get('/admin/holidays?year=2026')
    expect(r.status).toBe(200)
    expect(r.body).toEqual([
      { date: '2026-12-08', name: 'Inmaculada Concepción de María', type: 'inamovible' },
      { date: '2026-12-25', name: 'Navidad', type: 'inamovible' },
    ])
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.argentinadatos.com/v1/feriados/2026')
    await get('/admin/holidays?year=2026')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it('si la API falla, avisa con un error claro', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('sin red') }))
    const r = await get('/admin/holidays?year=2026')
    expect(r.status).toBe(502)
    expect(r.body.error).toMatch(/feriados/)
  })
  it('un año sin cargar todavía da lista vacía; un año raro, error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 404 })))
    expect((await get('/admin/holidays?year=2031')).body).toEqual([])
    expect((await get('/admin/holidays?year=abc')).status).toBe(400)
  })
  it('el servidor guarda los feriados en el local (puente = no laborable)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(String(url).endsWith('2026')
      ? [{ fecha: '2026-12-25', tipo: 'inamovible', nombre: 'Navidad' }]
      : [{ fecha: '2027-03-23', tipo: 'puente', nombre: 'Puente turístico no laborable' }]), { status: 200 })))
    await syncHolidays(ar('2026-12-04T12:00'))
    expect((await getShop()).holidays).toEqual([
      { date: '2026-12-25', kind: 'feriado', name: 'Navidad' },
      { date: '2027-03-23', kind: 'no laborable', name: 'Puente turístico no laborable' },
    ])
    const pub = await request(app).get('/public/catalog').set('origin', ORIGIN)
    expect(pub.body.shop.holidays).toHaveLength(2)
  })
  it('sin sesión no se puede', async () => {
    expect((await request(app).get('/admin/holidays?year=2026').set('origin', ORIGIN)).status).toBe(401)
  })
})
