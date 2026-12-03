import type { IncomingMessage, Server } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'
import { isAllowedOrigin } from '../config/env.js'
import { SESSION_COOKIE, userFromToken } from '../lib/auth.js'
import { CUSTOMER_COOKIE, customerFromToken } from '../services/customers.js'
import { logger } from '../lib/logger.js'

/**
 * Tiempo real por WebSocket (ruta /ws).
 *
 * El servidor manda avisos SIN datos: {"type":"changed"} (pedidos), {"type":"catalog"}
 * (menú, precios, datos del local), {"type":"team"} (equipo de cocina), {"type":"promos"}
 * (promos para clientes), {"type":"customers"} (clientes, solo el panel) o {"type":"cuenta"}
 * (la cuenta de ESE cliente: sus sellos, premio, avisos; solo le llega a él). Cada pantalla,
 * al recibirlo, vuelve a pedir lo suyo a la API, que es la que controla los permisos.
 * Así nadie puede enterarse de pedidos ajenos escuchando el socket.
 */
export type LiveEvent = 'changed' | 'catalog' | 'team' | 'promos' | 'customers' | 'cuenta'

type Client = WebSocket & { alive: boolean; staff: boolean; ip: string; customerId: string | null }

const MAX_PER_IP = 40
const HEARTBEAT_MS = 25_000

let wss: WebSocketServer | null = null
const perIp = new Map<string, number>()

function ipOf(req: IncomingMessage) {
  // Railway pone la IP real en X-Forwarded-For.
  const fwd = req.headers['x-forwarded-for']
  return (typeof fwd === 'string' ? fwd.split(',')[0] : req.socket.remoteAddress ?? '').trim()
}

function cookie(req: IncomingMessage, name: string) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim())
  }
  return undefined
}

export function attachRealtime(server: Server) {
  wss = new WebSocketServer({ noServer: true, maxPayload: 1024 })

  server.on('upgrade', (req, socket, head) => {
    const reject = (code: number, msg: string) => {
      socket.write(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\n\r\n`)
      socket.destroy()
    }
    const url = new URL(req.url ?? '/', 'http://x')
    // /ws directo, o /api/ws cuando pasa por el proxy del front (dev tunnels).
    if (url.pathname !== '/ws' && url.pathname !== '/api/ws') return reject(404, 'Not Found')
    // Solo pantallas del front (el navegador siempre manda Origin en un WebSocket).
    const origin = req.headers.origin
    if (!isAllowedOrigin(origin)) return reject(403, 'Forbidden')
    const ip = ipOf(req)
    if ((perIp.get(ip) ?? 0) >= MAX_PER_IP) return reject(429, 'Too Many Requests')

    Promise.all([
      userFromToken(cookie(req, SESSION_COOKIE)).catch(() => null),
      customerFromToken(cookie(req, CUSTOMER_COOKIE)).catch(() => null),
    ])
      .then(([user, customer]) => {
        wss!.handleUpgrade(req, socket, head, (ws) => {
          const c = ws as Client
          c.alive = true
          c.staff = !!user
          // El cliente con cuenta (para avisarle solo a él cuando cambian sus sellos).
          c.customerId = customer?.id ?? null
          c.ip = ip
          perIp.set(ip, (perIp.get(ip) ?? 0) + 1)
          c.on('pong', () => { c.alive = true })
          // Las pantallas no mandan nada; si mandan algo, se ignora.
          c.on('message', () => {})
          c.on('close', () => {
            const n = (perIp.get(ip) ?? 1) - 1
            if (n <= 0) perIp.delete(ip)
            else perIp.set(ip, n)
          })
          c.send(JSON.stringify({ type: 'hello' }))
        })
      })
  })

  // Corta las conexiones muertas (celular que se quedó sin señal, tele apagada).
  const timer = setInterval(() => {
    for (const ws of wss?.clients ?? []) {
      const c = ws as Client
      if (!c.alive) { c.terminate(); continue }
      c.alive = false
      c.ping()
    }
  }, HEARTBEAT_MS)
  wss.on('close', () => clearInterval(timer))
  logger.info('WebSocket listo en /ws')
}

/** Avisa a todas las pantallas. `staffOnly`: solo caja, cocina y panel. */
export function broadcast(type: LiveEvent, { staffOnly = false } = {}) {
  if (!wss) return
  const msg = JSON.stringify({ type })
  for (const ws of wss.clients) {
    const c = ws as Client
    if (c.readyState === c.OPEN && (!staffOnly || c.staff)) c.send(msg)
  }
}

/** Avisa solo a las pantallas de un cliente (su cuenta cambió: sellos, premio, avisos). */
export function notifyCustomer(customerId: string | null | undefined) {
  if (!wss || !customerId) return
  const msg = JSON.stringify({ type: 'cuenta' })
  for (const ws of wss.clients) {
    const c = ws as Client
    if (c.readyState === c.OPEN && c.customerId === customerId) c.send(msg)
  }
}

export function closeRealtime() {
  for (const ws of wss?.clients ?? []) ws.terminate()
  wss?.close()
  wss = null
}

export const liveCount = () => wss?.clients.size ?? 0
