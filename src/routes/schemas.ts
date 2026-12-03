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

export const credentialsSchema = z.object({
  currentPassword: z.string().min(1, 'Falta la contraseña actual').max(200),
  email: z.string().trim().toLowerCase().email('Email inválido').max(120),
  password: z.string().min(MIN_PASSWORD, `La contraseña nueva tiene que tener al menos ${MIN_PASSWORD} caracteres`).max(200),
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
  z.object({ type: z.literal('sandwich'), presetId: id.nullable().default(null), optionIds: ids(40).transform((x) => [...new Set(x)]), who }),
  z.object({ type: z.literal('combo'), comboId: id, who }),
  z.object({ type: z.literal('product'), productId: id, qty: z.number().int().min(1).max(20), who }),
]).transform((l) => ({ ...l, key: '', ...(l.who ? { who: l.who } : { who: undefined }) }))

export const cartSchema = (max = 30) => z.array(cartLineSchema).min(1, 'El pedido está vacío').max(max, 'Demasiados productos')

export const createOrderSchema = z.object({
  customerName: name('tu nombre', 40),
  note: text('La aclaración', 200),
  lines: cartSchema(),
  /** Para retirar más tarde: el horario elegido (ISO). */
  pickupAt: z.string().datetime({ message: 'Horario inválido' }).nullable().optional(),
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

export const createGroupSchema = z.object({ hostName: name('tu nombre', 40) })
export const addToGroupSchema = z.object({ memberId: id, who: name('tu nombre', 40), lines: cartSchema(20) })
export const hostTokenSchema = z.object({
  hostToken: z.string().max(64).default(''),
  note: text('La aclaración', 200),
  pickupAt: z.string().datetime({ message: 'Horario inválido' }).nullable().optional(),
})

// ---------- Catálogo ----------

export const catalogSchemas = {
  groups: z.object({
    name: name('el nombre'), position,
    minSelect: z.number().int().min(0).max(20), maxSelect: z.number().int().min(0).max(20),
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

// Ojo: en un PATCH lo que no viene no se toca. Sin `.default('')`: si no, cambiar
// otra cosa (abrir/cerrar, el equipo) borraba la dirección y el mensaje de cerrado.
const patchText = (field: string, max: number) => z.string().trim().max(max, `${field} es demasiado largo`)

export const shopPatchSchema = z.object({
  name: name('el nombre', 80),
  address: patchText('La dirección', 160),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Color inválido'),
  basePrice: price,
  isOpen: z.boolean(),
  closedMessage: patchText('El mensaje', 200),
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
}).partial()

export const logoSchema = z.object({ dataUrl: z.string().max(2_000_000) })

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
