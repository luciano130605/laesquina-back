/**
 * Cuenta del cliente: sellos, premio y descuentos de las promos.
 * IGUAL en el front y en el back (ver README → "Código compartido").
 */
import type { CartLine, Catalog, OrderLine, OrderStatus } from './types.js'
import { comboSandwichPrice, sandwichPrice } from './pricing.js'

/** Con 5 sellos, el 6° sánguche (un clásico) es gratis. */
export const STAMPS_FOR_REWARD = 5
/** Cada sello vence al año de ganarlo. */
export const STAMP_DAYS = 365
/** "Dejó de venir": compró al menos 3 veces y hace 20 días que no compra. */
export const WINBACK_MIN_ORDERS = 3
export const WINBACK_DAYS = 20

export const WINBACK_REASONS = ['Me queda lejos', 'Está caro', 'Me cansé del menú', 'Tardan mucho', 'Cambié de trabajo o de horario', 'Otro'] as const

/** Lo que ve el cliente de su cuenta. */
export type CustomerMe = {
  id: string
  email: string
  name: string
  /** Acepta promos por mail. */
  promos: boolean
  /** Tiene algún celular con avisos (push) activados. */
  push: boolean
  /** Sellos vigentes (sin contar los que ya se canjearon). */
  stamps: number
  /** Premios para usar ahora (cada 5 sellos, uno). */
  rewards: number
  /** Cuándo vence el sello más viejo (null si no tiene). */
  nextExpiry: string | null
  /** Promos vigentes solo para clientes con cuenta. */
  offers: Offer[]
}

/** Un pedido en "Mis pedidos". En los de grupo, solo la parte de esta persona. */
export type HistoryOrder = {
  id: string
  number: number
  createdAt: string
  status: OrderStatus
  /** Lo que pagó (en un grupo, su parte). */
  total: number
  lines: OrderLine[]
  /** Si fue de un grupo: de quién era el grupo. */
  group: { id: string; hostName: string } | null
  /** Ya lo calificó (los de grupo no se califican desde acá). */
  rated: boolean
  stamps: number
}

/** "Mis pedidos" de un mes, y los meses que tienen pedidos (para cambiar de mes). */
export type OrderHistory = { month: string; months: string[]; orders: HistoryOrder[] }

export type Offer = { id: string; title: string; body: string; percent: number; endsAt: string | null }

/** Una promo que arma el dueño. */
export type Promo = {
  id: string
  title: string
  body: string
  /** Descuento sobre el pedido (0 = solo un aviso). */
  percent: number
  startsAt: string
  endsAt: string | null
  createdAt: string
  /** Última vez que se mandó, por dónde y a cuántos. */
  sentAt: string | null
  sentVia: ('push' | 'mail')[]
  sentCount: number
}

export type CustomerRow = {
  id: string
  name: string
  email: string
  createdAt: string
  orders: number
  lastOrderAt: string | null
  stamps: number
  rewards: number
  push: boolean
  promos: boolean
  /** "¿Por qué dejaste de venir?": ya se le preguntó (por su última compra). */
  winbackAsked: boolean
  /** Cuándo se le pregunta solo (a los 20 días de la última compra, si compró 3 veces o más). */
  winbackAt: string | null
}

export type WinbackAnswer = { id: string; customerId: string; name: string; reason: string; comment: string; at: string }

export type MailLog = { id: string; to: string; subject: string; text: string; at: string; sent: boolean }

/** Movimientos de sellos: lo ganado (con fecha) y los canjes. */
export type StampMove = { at: string; earned: number; redeemed: number }

/**
 * Sellos vigentes. Se canjean de los más viejos a los más nuevos, y cada uno
 * vence al año de ganarlo.
 */
export function stampBalance(moves: StampMove[], now = Date.now()) {
  const life = STAMP_DAYS * 86400_000
  const sorted = [...moves].sort((a, b) => a.at.localeCompare(b.at))
  // Cola de sellos ganados (fecha de cada uno), los más viejos primero.
  const queue: number[] = []
  for (const m of sorted) {
    const t = Date.parse(m.at)
    // Al momento de este movimiento, los vencidos ya no cuentan.
    while (queue.length && queue[0] + life <= t) queue.shift()
    for (let i = 0; i < m.earned; i++) queue.push(t)
    // Sello sacado a mano desde el panel: se va el más viejo.
    if (m.earned < 0) queue.splice(0, -m.earned)
    queue.splice(0, Math.min(queue.length, m.redeemed * STAMPS_FOR_REWARD))
  }
  while (queue.length && queue[0] + life <= now) queue.shift()
  return {
    stamps: queue.length,
    rewards: Math.floor(queue.length / STAMPS_FOR_REWARD),
    nextExpiry: queue.length ? new Date(queue[0] + life).toISOString() : null,
  }
}

/** Cuánto vale el sánguche de una línea (para el premio: hasta un clásico). */
function sandwichValue(catalog: Catalog, l: CartLine) {
  if (l.type === 'sandwich') return sandwichPrice(catalog, l.optionIds)
  if (l.type === 'combo') {
    if (l.optionIds?.length) return sandwichPrice(catalog, l.optionIds)
    const c = catalog.combos.find((c) => c.id === l.comboId)
    return c ? comboSandwichPrice(catalog, c) ?? 0 : 0
  }
  return 0
}

/** El premio cubre un clásico: el precio base del sánguche. Si elige uno más caro, paga la diferencia. */
export const rewardValue = (catalog: Catalog, l: CartLine) => Math.min(sandwichValue(catalog, l), catalog.shop.basePrice)

/** La línea donde conviene usar el premio (la que más descuenta; ante empate, la primera). */
export function bestRewardLine(catalog: Catalog, lines: CartLine[]) {
  let best: CartLine | null = null
  for (const l of lines) if (l.type !== 'product' && (!best || rewardValue(catalog, l) > rewardValue(catalog, best))) best = l
  return best && rewardValue(catalog, best) > 0 ? best : null
}

export type Discount = { label: string; amount: number }

/**
 * Descuentos del pedido: el premio (un clásico gratis) y la mejor promo vigente.
 * La promo se aplica sobre lo que queda después del premio.
 */
export function discountsFor(catalog: Catalog, lines: CartLine[], subtotal: number, opts: { reward: boolean; percent: number; promoTitle?: string }): Discount[] {
  const out: Discount[] = []
  const rewardLine = opts.reward ? lines.find((l) => l.type !== 'product' && l.reward) ?? null : null
  const free = rewardLine ? rewardValue(catalog, rewardLine) : 0
  if (free > 0) out.push({ label: 'Premio: clásico gratis', amount: free })
  const pct = Math.max(0, Math.min(90, Math.round(opts.percent)))
  if (pct > 0) {
    const off = Math.round(((subtotal - free) * pct) / 100)
    if (off > 0) out.push({ label: `${opts.promoTitle || 'Promo'} (${pct}% off)`, amount: off })
  }
  return out
}

/** Sánguches que suman sello en un pedido: todos menos el del premio. */
export const stampsOf = (lines: OrderLine[]) =>
  lines.reduce((n, l) => n + (l.type === 'product' || l.reward ? 0 : l.qty), 0)
