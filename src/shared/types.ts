/**
 * Tipos compartidos entre el front (laesquina-front) y el back (laesquina-back).
 * La carpeta `src/shared` es IGUAL en los dos repos: si cambiás algo acá,
 * copialo al otro (ver README → "Código compartido").
 */
import { openBySchedule, type DayHours, type HolidayDate, type Schedule } from './hours.js'
import type { TvSettings } from './tv.js'
import type { Promo } from './pricing.js'

// ---------- Local (uno solo: La Esquina) ----------

/** Cómo se reparten los pedidos en la cocina. */
export type AssignMode = 'auto' | 'fixed'

/** Pedidos para retirar más tarde (se pagan al hacerlos, con Mercado Pago). */
export type Scheduling = {
  enabled: boolean
  /** Cada cuántos minutos hay un horario para elegir (15 → 12:00, 12:15…). */
  slotMinutes: number
  /** Anticipación mínima: no se puede elegir un horario a menos de estos minutos. */
  leadMinutes: number
  /** Cuántos días para adelante (0 = solo hoy). */
  daysAhead: number
  /** Máximo de sánguches por horario (0 = sin límite). */
  maxPerSlot: number
  /** Cuántos minutos antes del horario hay que empezar a prepararlo (para ordenar la cocina y el llamador). */
  prepMinutes: number
}

/**
 * Fijo: horarios cada 15 min, cualquier día (hasta 60 días), sin cupo, y la cocina lo
 * empieza 15 min antes. Lo único que elige el dueño es la anticipación (30 min o 1 h).
 */
export const DEFAULT_SCHEDULING: Scheduling = { enabled: true, slotMinutes: 15, leadMinutes: 30, daysAhead: 60, maxPerSlot: 0, prepMinutes: 15 }
export const LEAD_OPTIONS = [30, 60] as const

// ---------- PIN del panel y la caja ----------

/** Dónde se pide PIN: el panel o la caja (la cocina no pide). */
export type PinArea = 'admin' | 'caja'
/** PIN de los dos mientras no se cree la cuenta real (modo prueba). */
export const DEFAULT_PIN = '1234'
export const PIN_RE = /^\d{4}$/
/**
 * Cuándo se vuelve a pedir el PIN en cada dispositivo:
 * nunca, cada X minutos, todos los días a una hora, o cada vez que abre el local.
 */
export type PinLock =
  | { mode: 'never' }
  | { mode: 'minutes'; minutes: number }
  | { mode: 'daily'; time: string }
  | { mode: 'open' }
export const DEFAULT_PIN_LOCK: PinLock = { mode: 'open' }
export const PIN_MINUTES = [15, 30, 60, 120, 240, 480] as const

/** Un horario para retirar, con cuánto lugar le queda (null = sin límite). */
export type Slot = { at: string; day: string; time: string; left: number | null }
/** Un día con horarios disponibles: "2026-12-04" → "Jueves 4/12". */
export type SlotDay = { day: string; label: string }
export type SlotsAnswer = {
  days: SlotDay[]
  day: string | null
  slots: Slot[]
  /**
   * Hasta cuándo sirve esta lista: el primer horario deja de estar disponible (o se libera
   * el cupo de un pedido sin pagar). La app la vuelve a pedir justo ahí, sin consultar cada tanto.
   */
  refreshAt?: string
}

export type Shop = {
  name: string
  address: string
  accent: string
  /** Precio del sánguche sin nada; cada ingrediente suma su propio precio. */
  basePrice: number
  isOpen: boolean
  closedMessage: string
  /** Minutos que tarda un sánguche; se usa hasta que haya tiempos reales del día. */
  minutesPerSandwich: number
  /** Horario semanal. Con `auto`, abre y cierra solo (y `isOpen` no se usa). */
  schedule?: Schedule
  /** Feriados y no laborables de este año y el que viene (los actualiza el servidor solo). */
  holidays?: HolidayDate[]
  logoUrl?: string | null
  /** Usuario de Instagram, sin @. */
  instagram?: string
  /** Link para dejar reseña en Google. */
  googleReviewUrl?: string
  tv?: TvSettings
  /** Silencia las pantallas del local (llamador, caja, cocina). */
  muted?: boolean
  clientSound?: boolean
  clientVibrate?: boolean
  /** Reparto de pedidos en la cocina: al que esté más libre, o siempre a uno fijo. */
  assignMode: AssignMode
  fixedCookId: string | null
  scheduling?: Scheduling
  /** Calculado por el servidor: si se puede pagar con Mercado Pago. */
  mercadoPago?: boolean
  /** Calculado por el servidor: Mercado Pago simulado (solo para probar en localhost). */
  mercadoPagoTest?: boolean
  /** Modo prueba: todavía no se creó la cuenta real. El local figura cerrado y no hay QR. */
  setupPending?: boolean
  /** Cuándo se vuelve a pedir el PIN del panel y la caja. */
  pinLock?: PinLock
  /** Última vez que se abrió el local a mano (para "pedir el PIN cada vez que abre"). */
  openedAt?: string | null
  /** Cuándo se cambiaron los PIN: todos los dispositivos los vuelven a pedir. */
  pinsChangedAt?: string | null
}

// ---------- Catálogo (lo configura el dueño) ----------

/** Un paso del armado: Pan, Fiambre, Salsas… */
export type Group = {
  id: string
  name: string
  /** 0 = opcional */
  minSelect: number
  /** 0 = sin límite */
  maxSelect: number
  /** Cuántos van sin cargo extra (0 = todos). Pasado eso, cada uno suma `extraPrice`. */
  included?: number
  /** Lo que suma cada uno pasado `included` (ej. 2 toppings sin cargo, después $1.000 c/u). */
  extraPrice?: number
  position: number
}

export type Option = {
  id: string
  groupId: string
  name: string
  price: number
  available: boolean
  position: number
}

/** Sánguche "de la casa": un armado predefinido que el cliente puede tocar. */
export type Preset = {
  id: string
  name: string
  description: string
  optionIds: string[]
  available: boolean
  position: number
}

/** Bebidas, papas, postres: se piden por cantidad. */
export type Product = {
  id: string
  name: string
  price: number
  available: boolean
  position: number
}

/** Combo fijo: un "de la casa" + acompañamientos, a precio cerrado. */
export type Combo = {
  id: string
  name: string
  description: string
  presetId: string
  productIds: string[]
  price: number
  available: boolean
  position: number
}

export type Catalog = {
  shop: Shop
  groups: Group[]
  options: Option[]
  presets: Preset[]
  products: Product[]
  combos: Combo[]
}

export type CatalogTable = 'groups' | 'options' | 'presets' | 'products' | 'combos'

// ---------- Equipo de cocina ----------

/** Una "casilla" de la cocina: una persona que arma sánguches. */
export type Cook = {
  id: string
  name: string
  /** En turno: le pueden caer pedidos. */
  active: boolean
  position: number
  /** Dado de baja: no aparece en la cocina, pero queda en las estadísticas. */
  archived: boolean
  /**
   * Horario de turno por día (domingo = 0, como el horario del local). Con horario,
   * "en turno" se prende y se apaga solo. null = se maneja a mano.
   */
  shifts?: DayHours[] | null
}

/** ¿Según su horario, esta persona está en turno ahora? */
export const onShift = (shifts: DayHours[], now = Date.now()) => openBySchedule({ auto: true, days: shifts }, now)

// ---------- Pedidos ----------

/** En un pedido de grupo: para quién es cada cosa. */
type ForWho = { who?: string }
/** Esta línea usa el premio de la cuenta (un clásico gratis). */
type Reward = { reward?: boolean }

/** Lo que manda el cliente: solo ids. El precio lo calcula el servidor. */
export type CartLine =
  | ({ type: 'sandwich'; key: string; presetId: string | null; optionIds: string[] } & ForWho & Reward)
  | ({ type: 'product'; key: string; productId: string; qty: number } & ForWho)
  /**
   * Combo. Si trae `optionIds`, es el sánguche que armó el cliente pasado a combo
   * (tiene que costar lo mismo que el del combo); si no, va el sánguche del combo.
   */
  | ({
      type: 'combo'; key: string; comboId: string; presetId?: string | null; optionIds?: string[]
      /** Bebida elegida para cada acompañamiento del combo (si no viene, la del combo). */
      productIds?: string[]
    } & ForWho & Reward)

/** Lo que queda guardado: nombres y precios congelados al momento del pedido. */
export type FrozenOption = { group: string; name: string; price: number }

export type OrderLine =
  | ({
      type: 'sandwich'
      preset: string | null
      options: FrozenOption[]
      qty: number
      price: number
    } & ForWho & Reward)
  | ({ type: 'product'; name: string; qty: number; price: number } & ForWho)
  | ({
      type: 'combo'
      name: string
      preset: string
      options: FrozenOption[]
      products: string[]
      qty: number
      price: number
    } & ForWho & Reward)

export type OrderStatus = 'pending' | 'paid' | 'ready' | 'delivered' | 'cancelled'

/**
 * Desde qué estados se puede pasar a cada uno. Evita carreras: por ejemplo,
 * que la caja cobre un pedido que el cliente acaba de cancelar.
 */
export const ALLOWED_FROM: Record<OrderStatus, OrderStatus[]> = {
  pending: [],
  paid: ['pending', 'ready'], // 'ready' → 'paid' es el "Deshacer" de la cocina
  ready: ['paid'],
  delivered: ['ready'],
  cancelled: ['pending'],
}

/** Mensaje cuando el cambio de estado ya no corresponde. */
export function statusConflict(current: OrderStatus) {
  if (current === 'cancelled') return 'El cliente canceló este pedido.'
  if (current === 'paid') return 'Este pedido ya está cobrado.'
  return 'Este pedido cambió de estado. La pantalla se actualiza sola.'
}

/** Cómo se pagó: en la caja o con Mercado Pago desde el celular. */
export type PaidVia = 'caja' | 'mp'

/** Con qué se pagó. Los cuatro primeros los elige la caja al cobrar; 'mp' es Mercado Pago desde el celular. */
export type PayMethod = 'efectivo' | 'debito' | 'credito' | 'qr' | 'mp'
export const CAJA_METHODS = ['efectivo', 'debito', 'credito', 'qr'] as const
export type CajaMethod = (typeof CAJA_METHODS)[number]
export const PAY_METHOD_LABEL: Record<PayMethod, string> = {
  efectivo: 'Efectivo', debito: 'Débito', credito: 'Crédito', qr: 'QR', mp: 'Mercado Pago',
}
/** El medio de un pedido cobrado. Los cobrados antes de que existiera esto quedan como "Caja". */
export const payMethodLabel = (o: { paidVia: PaidVia | null; payMethod?: PayMethod | null }) =>
  o.payMethod ? PAY_METHOD_LABEL[o.payMethod] : o.paidVia === 'mp' ? PAY_METHOD_LABEL.mp : o.paidVia === 'caja' ? 'Caja' : ''

/** Cada vez que un pedido pasa de una persona a otra en la cocina. `auto`: lo movió el sistema (alguien dejó el turno). */
export type Transfer = { from: string | null; to: string | null; at: string; auto?: boolean }

export type Order = {
  id: string
  number: number
  customerName: string
  note: string
  lines: OrderLine[]
  total: number
  status: OrderStatus
  createdAt: string
  paidAt: string | null
  paidVia: PaidVia | null
  /** Con qué se pagó (efectivo, débito, crédito, QR o Mercado Pago). */
  payMethod?: PayMethod | null
  readyAt: string | null
  /** Para retirar más tarde: a qué hora (ISO). null = lo antes posible. */
  pickupAt?: string | null
  /** Cuándo entró a la cola de la cocina (al cobrarse; los programados también, con su horario). */
  queuedAt?: string | null
  /** Día de servicio en Argentina ("2026-12-02"): el del retiro, o el del pedido. */
  day?: string
  deliveredAt?: string | null
  cancelledAt?: string | null
  /** Quién lo arma en la cocina (y su nombre congelado, por si después lo cambian). */
  cookId: string | null
  cookName: string | null
  assignedAt: string | null
  transfers: Transfer[]
  /** Calificación del cliente, 1 a 5. Cuenta para el local y para quien lo armó. */
  rating: number | null
  ratingTags: string[]
  ratingComment: string
  ratedAt: string | null
  /** Cliente con cuenta (suma sellos). */
  customerId?: string | null
  /** Pedido hecho a distancia (sin escanear el QR): se paga sí o sí con Mercado Pago. */
  remote?: boolean
  /** Salió de un pedido de grupo (cada uno ya pagó lo suyo). */
  groupId?: string
  /** Lo que sumaban los productos antes de los descuentos (solo si hubo descuentos). */
  subtotal?: number
  /** Premio y promos aplicados. `total` ya los tiene descontados. */
  discounts?: { label: string; amount: number }[]
}

export type RatingInput = { rating: number; tags: string[]; comment: string }

export const RATING_TAGS = {
  good: ['Riquísimo', 'Rápido', 'Bien armado', 'Buena atención', 'Buen precio'],
  bad: ['Tardó mucho', 'Faltó algo', 'Mal armado', 'Caro'],
} as const

/** Lo mínimo de la cocina para estimar el tiempo (sin nombres de otros clientes). */
export type KitchenInfo = {
  minutesPerSandwich: number
  /** Pedidos cobrados que todavía se están preparando. */
  paid: { id: string; paidAt: string; sandwiches: number }[]
  /** Últimos pedidos terminados hoy, para medir el tiempo real. */
  done: { paidAt: string; readyAt: string; sandwiches: number }[]
}

/** Lo que ve el cliente de su pedido. No incluye datos internos (quién lo arma, pagos). */
export type PublicOrder = Omit<Order, 'cookId' | 'transfers' | 'customerId'> & {
  /** El pedido ya está en una cuenta (suma sellos). */
  linked?: boolean
  /** Sellos que suma este pedido. */
  stamps?: number
  /** Si tiene horario y no está pago: hasta cuándo se puede cancelar. */
  cancelUntil?: string | null
  shop: Pick<Shop, 'name' | 'accent' | 'logoUrl' | 'instagram' | 'googleReviewUrl' | 'clientSound' | 'clientVibrate' | 'mercadoPago' | 'mercadoPagoTest' | 'address'>
  kitchen?: KitchenInfo
  /** Cuántos dispositivos pidieron la notificación de "listo". */
  pushCount?: number
}

/** Lo que guarda el navegador al aceptar notificaciones (Web Push). */
export type PushSubscriptionJSON = { endpoint: string; keys: { p256dh: string; auth: string } }

export type Board = {
  shop: Pick<Shop, 'name' | 'accent' | 'logoUrl' | 'tv' | 'isOpen' | 'schedule' | 'muted' | 'mercadoPago'>
  preparing: { number: number; customerName: string }[]
  ready: { number: number; customerName: string }[]
  /** Combos (o sánguches de la casa) para mostrar cuando no hay pedidos. */
  promos?: Promo[]
}

// ---------- Pedidos de grupo ----------

/** Cómo se paga un pedido de grupo: cada uno lo suyo, o el que organiza paga todo. */
export type GroupPayMode = 'each' | 'host'

/** Lo que sumó cada persona al grupo. */
export type GroupItem = { id: string; memberId: string; who: string; line: CartLine; addedAt: string }

/** Una persona del grupo, con lo que le toca pagar (con sus descuentos si tiene cuenta). */
export type GroupMember = {
  id: string
  name: string
  host: boolean
  /** Entró con su cuenta: suma sellos y usa sus promos. */
  linked: boolean
  paid: boolean
  subtotal: number
  discounts: { label: string; amount: number }[]
  total: number
  /** Sellos que suma lo suyo. */
  stamps: number
}

/**
 * Un pedido de grupo: cada uno suma lo suyo desde su celular. Se cierra solo
 * `GROUP_CLOSE_MINUTES` antes de la hora de retiro y va a la cocina como un solo pedido,
 * a nombre de quien lo retira.
 */
export type GroupOrder = {
  id: string
  hostName: string
  status: 'open' | 'sent' | 'cancelled' | 'expired'
  payMode: GroupPayMode
  pickupAt: string
  closesAt: string
  /** Quién lo retira (lo elige el que organiza). */
  pickerId: string | null
  orderId: string | null
  /** El pedido que salió a la cocina: número y estado. */
  order: { number: number; status: OrderStatus } | null
  createdAt: string
  members: GroupMember[]
  items: GroupItem[]
  total: number
}

/** Hasta cuántas personas, y cuánto antes de la hora de retiro se cierra. */
export const GROUP_MAX_MEMBERS = 15
export const GROUP_CLOSE_MINUTES = 15
export const GROUP_MAX_ITEMS = 60

// ---------- Panel ----------

/** `demo`: cuenta de prueba. Puede ver todo, pero para cambiar algo tiene que crear su cuenta. */
export type Session = { email: string; name: string; demo?: boolean }

/** Estadísticas de un período (para la pestaña "Equipo"). */
export type CookStats = {
  cookId: string | null
  name: string
  archived: boolean
  active: boolean
  orders: number
  sandwiches: number
  /** Minutos promedio desde que se cobró hasta que estuvo listo. */
  avgMinutes: number | null
  ratingAvg: number | null
  ratingCount: number
  /** Pedidos que pasó a otra persona. */
  passed: number
}

export type Stats = {
  from: string
  to: string
  shop: { orders: number; sandwiches: number; revenue: number; ratingAvg: number | null; ratingCount: number; viaMp: number }
  cooks: CookStats[]
}

/** Un pedido sin pagar vence a los 15 minutos y nunca llega a cocina. */
export const EXPIRE_MINUTES = 15

/** En la cocina: cobrado y sin terminar (los programados llegan apenas se pagan, con su horario). */
export const inKitchen = (o: Pick<Order, 'status'>) => o.status === 'paid'

/** En el llamador, los pedidos para más tarde aparecen "en preparación" esta cantidad de minutos antes de su horario. */
export const BOARD_LEAD_MINUTES = 10

/** Para más tarde y todavía no es hora de empezarlo (no cuenta para el llamador ni para el tiempo estimado). */
/**
 * Hasta cuándo se puede cancelar un pedido sin pagar: la anticipación para pedidos con
 * horario (30 o 60 min) antes de la entrega. Sin horario: mientras no esté pago.
 * Una vez pago, no se cancela (eso lo decide ALLOWED_FROM).
 */
export const cancelDeadline = (pickupAt: string | null | undefined, leadMinutes: number): number | null =>
  pickupAt ? Date.parse(pickupAt) - leadMinutes * 60_000 : null

/** ¿Todavía se puede cancelar (por horario)? */
export const cancelOpen = (pickupAt: string | null | undefined, leadMinutes: number, now = Date.now()) => {
  const d = cancelDeadline(pickupAt, leadMinutes)
  return d === null || now < d
}

export const isForLater = (o: Pick<Order, 'pickupAt'>, prepMinutes = 20, now = Date.now()) =>
  !!o.pickupAt && Date.parse(o.pickupAt) - prepMinutes * 60_000 > now

/**
 * Para ordenar la cocina: cuándo hay que empezar cada pedido.
 * Los de ahora, cuando se cobraron; los programados, `prepMinutes` antes de su horario.
 */
export const startBy = (o: Pick<Order, 'pickupAt' | 'paidAt' | 'createdAt'>, prepMinutes = 20) =>
  o.pickupAt ? new Date(Date.parse(o.pickupAt) - prepMinutes * 60_000).toISOString() : o.paidAt ?? o.createdAt
