import { z } from 'zod'
import { cleanSchedule } from '../shared/hours.js'
import { cleanGoogleReview, cleanInstagram } from '../shared/social.js'
import { cleanTv } from '../shared/tv.js'

/**
 * Validación de todo lo que llega del navegador. Nunca confiamos en el cliente:
 * cada campo tiene tipo, largo y rango, y lo que no está acá se descarta.
 */

export const id = z.string().regex(/^[\w-]{1,64}$/, 'Id inválido')
const name = (field: string, max = 60) => z.string({ error: `Falta ${field}` }).trim().min(1, `Falta ${field}`).max(max, `${field} es demasiado largo`)
const text = (field: string, max: number) => z.string().trim().max(max, `${field} es demasiado largo`).default('')
const price = z.number({ error: 'Precio inválido' }).min(0, 'Precio inválido').max(10_000_000, 'Precio inválido')
const position = z.number().int().min(0).max(10_000).default(0)
const ids = (max: number) => z.array(id).max(max)

// ---------- Sesión ----------

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Email inválido').max(120),
  password: z.string().min(1, 'Falta la contraseña').max(200),
})

export const MIN_PASSWORD = 10

const pin = z.string().regex(/^\d{4}$/, 'El PIN tiene que ser de 4 números')
export const pinCheckSchema = z.object({ area: z.enum(['admin', 'caja']), pin: z.string().max(10) })
export const pinsSchema = z.object({ admin: pin.optional(), caja: pin.optional() })

export const credentialsSchema = z.object({
  /** La de ahora. No hace falta si es la cuenta de prueba (se está creando la cuenta real). */
  currentPassword: z.string().max(200).optional(),
  email: z.string().trim().toLowerCase().email('Email inválido').max(120),
  password: z.string().min(MIN_PASSWORD, `La contraseña nueva tiene que tener al menos ${MIN_PASSWORD} caracteres`).max(200),
  /** Al crear la cuenta real (desde la de prueba): los PIN del panel y de la caja. */
  adminPin: pin.optional(),
  cajaPin: pin.optional(),
})

export const resetSchema = z.object({
  password: z.string().min(1, 'Falta tu contraseña').max(200),
  confirm: z.literal('VACIAR', { error: 'Escribí VACIAR para confirmar' }),
  team: z.boolean().default(false),
  menu: z.boolean().default(false),
})

// ---------- Pedidos ----------

const who = z.string().trim().max(40).optional()

export const cartLineSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('sandwich'), presetId: id.nullable().default(null), optionIds: ids(40).transform((x) => [...new Set(x)]), who, reward: z.boolean().optional() }),
  z.object({ type: z.literal('combo'), comboId: id, presetId: id.nullable().optional(), optionIds: ids(40).transform((x) => [...new Set(x)]).optional(), productIds: ids(10).optional(), who, reward: z.boolean().optional() }),
  z.object({ type: z.literal('product'), productId: id, qty: z.number().int().min(1).max(20), who }),
]).transform((l) => ({ ...l, key: '', ...(l.who ? { who: l.who } : { who: undefined }) }))

export const cartSchema = (max = 30) => z.array(cartLineSchema).min(1, 'El pedido está vacío').max(max, 'Demasiados productos')

export const createOrderSchema = z.object({
  customerName: name('tu nombre', 40),
  note: text('La aclaración', 200),
  lines: cartSchema(),
  /** Para retirar más tarde: el horario elegido (ISO). */
  pickupAt: z.string().datetime({ message: 'Horario inválido' }).nullable().optional(),
  /** Sin escanear el QR (desde casa, la oficina…): solo con cuenta y Mercado Pago. */
  remote: z.boolean().default(false),
})

export const simulateSchema = z.object({ result: z.enum(['approved', 'rejected']) })

export const statusSchema = z.object({
  status: z.enum(['pending', 'paid', 'ready', 'delivered', 'cancelled']),
  /** Al cobrar en la caja: con qué pagó. */
  method: z.enum(['efectivo', 'debito', 'credito', 'qr']).optional(),
})

export const assignSchema = z.object({ cookId: id.nullable() })

export const ratingSchema = z.object({
  rating: z.number().int().min(1, 'Calificación inválida').max(5, 'Calificación inválida'),
  tags: z.array(z.string().max(40)).max(6).default([]),
  comment: text('El comentario', 300),
})

export const pushSchema = z.object({
  subscription: z.object({
    endpoint: z.string().url().startsWith('https://').max(1000),
    keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
  }),
})

export const mpConfirmSchema = z.object({ paymentId: z.string().regex(/^\d{1,30}$/, 'Pago inválido') })

export const rangeQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida'),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida').optional(),
}).transform((q) => ({ from: q.from, to: q.to ?? q.from }))
  .refine((q) => q.to >= q.from, 'Fechas inválidas')

// ---------- Grupos ----------

const memberAuth = { memberId: id, key: z.string().min(10).max(64) }
export const createGroupSchema = z.object({
  hostName: name('tu nombre', 40),
  pickupAt: z.string({ error: 'Elegí a qué hora lo retiran' }).datetime({ message: 'Horario inválido' }),
  payMode: z.enum(['each', 'host']),
})
export const joinGroupSchema = z.object({ name: name('tu nombre', 40), memberId: id.optional(), key: z.string().max(64).optional() })
export const addToGroupSchema = z.object({ ...memberAuth, lines: cartSchema(20) })
export const groupMemberSchema = z.object(memberAuth)
export const groupPickerSchema = z.object({ ...memberAuth, pickerId: id, note: text('La aclaración', 200), send: z.boolean().default(false) })
export const groupSimulateSchema = z.object({ ...memberAuth, result: z.enum(['approved', 'rejected']) })

// ---------- Catálogo ----------

export const catalogSchemas = {
  groups: z.object({
    name: name('el nombre'), position,
    minSelect: z.number().int().min(0).max(20), maxSelect: z.number().int().min(0).max(20),
    included: z.number().int().min(0).max(20).default(0), extraPrice: price.default(0),
  }),
  options: z.object({ name: name('el nombre'), position, groupId: id, price, available: z.boolean().default(true) }),
  presets: z.object({
    name: name('el nombre'), position, description: text('La descripción', 200),
    optionIds: ids(40), available: z.boolean().default(true),
  }),
  products: z.object({ name: name('el nombre'), position, price, available: z.boolean().default(true) }),
  combos: z.object({
    name: name('el nombre'), position, description: text('La descripción', 200),
    presetId: id, productIds: ids(10), price, available: z.boolean().default(true),
  }),
} as const

export const tableParam = z.enum(['groups', 'options', 'presets', 'products', 'combos'])

export const positionsSchema = z.object({
  table: tableParam,
  rows: z.array(z.object({ id, position: z.number().int().min(0).max(10_000) })).max(300),
})

// ---------- Local ----------

/** Convierte un "limpiador" que tira Error en un campo de zod con mensaje. */
const via = <T>(clean: (v: unknown) => T, msg?: string) =>
  z.unknown().transform((v, ctx) => {
    try {
      return clean(v)
    } catch (e) {
      ctx.addIssue({ code: 'custom', message: msg ?? (e as Error).message })
      return z.NEVER
    }
  })

// Nombre, dirección, logo, color y mensaje de cerrado son fijos: no se pueden cambiar desde el panel.
export const shopPatchSchema = z.object({
  basePrice: price,
  isOpen: z.boolean(),
  minutesPerSandwich: z.number().int().min(1).max(60),
  instagram: via((v) => {
    const ig = cleanInstagram(String(v ?? '').slice(0, 120))
    if (ig === null) throw new Error('El usuario de Instagram no es válido')
    return ig
  }),
  googleReviewUrl: via((v) => {
    const g = cleanGoogleReview(String(v ?? '').slice(0, 500))
    if (g === null) throw new Error('El link de reseñas tiene que ser un link de Google (https://g.page/…)')
    return g
  }),
  tv: via(cleanTv),
  muted: z.boolean(),
  clientSound: z.boolean(),
  clientVibrate: z.boolean(),
  schedule: via(cleanSchedule),
  assignMode: z.enum(['auto', 'fixed']),
  // Lo único configurable: la anticipación mínima (30 min o 1 h).
  scheduling: z.object({ leadMinutes: z.union([z.literal(30), z.literal(60)]) }),
  fixedCookId: id.nullable(),
  pinLock: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('never') }),
    z.object({ mode: z.literal('minutes'), minutes: z.number().int().min(5).max(24 * 60) }),
    z.object({ mode: z.literal('daily'), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora inválida') }),
    z.object({ mode: z.literal('open') }),
  ]),
}).partial()

// ---------- Equipo ----------

export const cookCreateSchema = z.object({ name: name('el nombre', 30) })
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora inválida')
const shiftDay = z.object({ open: hhmm, close: hhmm }).refine((h) => h.open !== h.close, 'El turno entra y sale a la misma hora').nullable()

export const cookPatchSchema = z.object({
  name: name('el nombre', 30),
  active: z.boolean(),
  position: z.number().int().min(0).max(100),
  /** 7 días (domingo primero); null = sin horario (a mano). */
  shifts: z.array(shiftDay).length(7, 'Horario inválido').nullable(),
}).partial()

// ---------- Cuenta del cliente ----------

const email = z.string().trim().toLowerCase().email('Revisá el mail').max(120)

export const codeRequestSchema = z.object({ email })
export const codeVerifySchema = z.object({
  email,
  // 6 números (en localhost también vale 1234, el de prueba).
  code: z.string().trim().regex(/^(\d{6}|\d{4})$/, 'El código tiene 6 números'),
  name: z.string().trim().max(40).optional(),
  promos: z.boolean().optional(),
  orderId: id.optional(),
})
export const customerPatchSchema = z.object({ name: name('tu nombre', 40).optional(), promos: z.boolean().optional() })
export const winbackAnswerSchema = z.object({ reason: z.string().trim().min(1, 'Elegí una opción').max(60), comment: text('El comentario', 300) })

export const stampActionSchema = z.object({ action: z.enum(['add', 'remove', 'redeem']) })
export const promoSchema = z.object({
  title: name('el título', 60),
  body: text('El texto', 240),
  percent: z.number().int().min(0, 'Descuento inválido').max(50, 'Hasta 50% de descuento'),
  startsAt: z.string().datetime({ message: 'Fecha inválida' }),
  endsAt: z.string().datetime({ message: 'Fecha inválida' }).nullable(),
})
export const promoSendSchema = z.object({ push: z.boolean(), mail: z.boolean() })
