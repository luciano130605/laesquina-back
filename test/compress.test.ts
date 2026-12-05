import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { createApp } from '../src/app.js'
import { connectDb } from '../src/db/mongo.js'
import { seedIfEmpty } from '../src/scripts/seedData.js'

let server: http.Server
let port = 0
beforeAll(async () => {
  await connectDb()
  await seedIfEmpty({ demoAdmin: true })
  server = createApp().listen(0)
  port = (server.address() as AddressInfo).port
})
afterAll(() => server.close())

/** Pedido crudo (sin que el cliente descomprima solo). */
function get(path: string, headers: Record<string, string>) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    http.get({ port, path, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }))
    }).on('error', reject)
  })
}

describe('compresión de la API', () => {
  it('manda el menú en brotli, mucho más liviano, y se lee igual', async () => {
    const plain = await get('/public/catalog', { 'accept-encoding': 'identity' })
    const br = await get('/public/catalog', { 'accept-encoding': 'gzip, deflate, br' })
    expect(plain.headers['content-encoding']).toBeUndefined()
    expect(br.headers['content-encoding']).toBe('br')
    expect(br.headers.vary).toMatch(/Accept-Encoding/)
    expect(br.body.length).toBeLessThan(plain.body.length / 3)
    expect(JSON.parse(brotliDecompressSync(br.body).toString())).toEqual(JSON.parse(plain.body.toString()))
  })
  it('usa gzip si no hay brotli, y no comprime respuestas chicas', async () => {
    const gz = await get('/public/catalog', { 'accept-encoding': 'gzip' })
    expect(gz.headers['content-encoding']).toBe('gzip')
    expect(JSON.parse(gunzipSync(gz.body).toString()).groups.length).toBeGreaterThan(0)
    const small = await get('/cliente/me', { 'accept-encoding': 'br' })
    expect(small.headers['content-encoding']).toBeUndefined()
  })
  it('el 304 con ETag sigue andando', async () => {
    const a = await get('/public/catalog', { 'accept-encoding': 'br' })
    const b = await get('/public/catalog', { 'accept-encoding': 'br', 'if-none-match': String(a.headers.etag) })
    expect(b.status).toBe(304)
  })
})
