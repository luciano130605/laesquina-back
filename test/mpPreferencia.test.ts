import { afterEach, describe, expect, it, vi } from 'vitest'
import { env } from '../src/config/env.js'
import { createPreference } from '../src/services/mercadopago.js'

const token = env.MP_ACCESS_TOKEN
afterEach(() => { vi.unstubAllGlobals(); (env as { MP_ACCESS_TOKEN: string }).MP_ACCESS_TOKEN = token })

describe('la pantalla de Mercado Pago', () => {
  it('lleva el detalle del pedido, el logo, el mail del cliente y solo pagos al instante', async () => {
    ;(env as { MP_ACCESS_TOKEN: string }).MP_ACCESS_TOKEN = 'TEST-123'
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ id: 'p1', init_point: 'https://mp/real', sandbox_init_point: 'https://mp/prueba' }), { status: 201 }))
    vi.stubGlobal('fetch', fetchMock)
    const r = await createPreference({
      orderId: 'o1', number: 5, title: 'La Esquina · Pedido #5', amount: 8500,
      returnUrl: 'https://laesquina.test/pedido/o1?mp=1', notificationUrl: 'https://api.laesquina.test/webhooks/mercadopago',
      description: 'Clásico, Coca 500', pictureUrl: 'https://laesquina.test/icon-512.png', payer: { email: 'martina@test.local', name: 'Martina' },
    })
    expect(r.url).toBe('https://mp/prueba')
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]!.body))
    expect(body.items[0]).toMatchObject({ title: 'La Esquina · Pedido #5', description: 'Clásico, Coca 500', picture_url: 'https://laesquina.test/icon-512.png', unit_price: 8500 })
    expect(body.payer).toEqual({ email: 'martina@test.local', name: 'Martina' })
    expect(body.payment_methods).toEqual({ excluded_payment_types: [{ id: 'ticket' }, { id: 'atm' }], installments: 1 })
    expect(body.binary_mode).toBe(true)
    expect(body.auto_return).toBe('approved')
  })

  it('sin cuenta no manda mail', async () => {
    ;(env as { MP_ACCESS_TOKEN: string }).MP_ACCESS_TOKEN = 'TEST-123'
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ id: 'p2', init_point: 'https://mp/real' }), { status: 201 }))
    vi.stubGlobal('fetch', fetchMock)
    await createPreference({ orderId: 'o2', number: 6, title: 'x', amount: 100, returnUrl: 'https://a/b', notificationUrl: 'http://localhost' })
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]!.body))
    expect(body.payer).toBeUndefined()
    expect(body.notification_url).toBeUndefined()
  })
})
