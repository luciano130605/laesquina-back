import { z } from 'zod'

/**
 * Variables de entorno, validadas al arrancar. Si falta algo obligatorio,
 * el servidor no levanta y dice qué falta (mejor que fallar a mitad de un pedido).
 */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),

  /** `memory` = base en memoria para probar sin Atlas (se borra al reiniciar). */
  MONGODB_URI: z.string().min(1, 'Falta MONGODB_URI'),
  MONGODB_DB: z.string().default('laesquina'),
  /** Solo con MONGODB_URI=memory: archivo donde se guarda la base de prueba ("off" para no guardar). */
  MEMORY_DB_FILE: z.string().default('.data/dev-db.json'),

  /** De dónde se aceptan pedidos del navegador (el front). Varios, separados por coma. */
  FRONT_URL: z.string().url('FRONT_URL tiene que ser una URL (https://laesquina.lucianodelapena.com)'),
  EXTRA_ORIGINS: z.string().default(''),
  /** URL pública de esta API (para el webhook de Mercado Pago). */
  API_URL: z.string().url('API_URL tiene que ser una URL'),

  /**
   * Cuenta de prueba: si la base no tiene ninguna cuenta, se crea sola con estos datos. Con ella
   * se ve todo, pero para cambiar algo (y abrir el local, tener el QR) hay que crear la cuenta real.
   */
  FIRST_ADMIN_EMAIL: z.string().trim().toLowerCase().email().default('admin@laesquina.local'),
  FIRST_ADMIN_PASSWORD: z.string().min(6).default('admin123'),

  /** Dominio de la cookie de sesión (ej. `.lucianodelapena.com`). Vacío = solo el host de la API. */
  COOKIE_DOMAIN: z.string().default(''),

  MP_ACCESS_TOKEN: z.string().default(''),
  /** Clave secreta de la "firma" de los webhooks (Mercado Pago → Tus integraciones → Webhooks). */
  MP_WEBHOOK_SECRET: z.string().default(''),

  /**
   * Mails (código para entrar, promos, "¿por qué dejaste de venir?"). Dos formas:
   *  - Gmail (o cualquier SMTP): SMTP_USER = la cuenta de Gmail, SMTP_PASS = una "contraseña de aplicación".
   *  - Resend: RESEND_API_KEY (con el dominio verificado).
   * Sin ninguna, en localhost los mails se ven en el panel y se entra con el código 1234.
   */
  SMTP_HOST: z.string().default('smtp.gmail.com'),
  SMTP_PORT: z.coerce.number().int().positive().default(465),
  SMTP_USER: z.string().default(''),
  SMTP_PASS: z.string().default(''),
  RESEND_API_KEY: z.string().default(''),
  /** Quién manda los mails. Vacío: "La Esquina <la cuenta de SMTP_USER>" o laesquina@lucianodelapena.com con Resend. */
  MAIL_FROM: z.string().default(''),

  VAPID_PUBLIC_KEY: z.string().default(''),
  VAPID_PRIVATE_KEY: z.string().default(''),
  VAPID_SUBJECT: z.string().default('mailto:avisos@lucianodelapena.com'),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
})

export type Env = z.infer<typeof schema>

function load(): Env {
  const parsed = schema.safeParse(process.env)
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n')
    throw new Error(`Configuración inválida (revisá el .env o las variables de Railway):\n${lines}`)
  }
  return parsed.data
}

export const env = load()

export const isProd = env.NODE_ENV === 'production'

/** Orígenes permitidos (CORS y WebSocket). */
export const allowedOrigins = new Set(
  [env.FRONT_URL, ...env.EXTRA_ORIGINS.split(',')].map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean),
)

/**
 * En desarrollo también se aceptan los túneles (VS Code dev tunnels, ngrok, cloudflared),
 * localhost en cualquier puerto y la red local, para probar desde el celular.
 * En producción, solo FRONT_URL y EXTRA_ORIGINS.
 */
const DEV_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|[\w-]+\.(?:[\w-]+\.)?(?:devtunnels\.ms|ngrok-free\.app|ngrok\.app|trycloudflare\.com))(:\d+)?$/
export const isAllowedOrigin = (origin: string | undefined) =>
  !!origin && (allowedOrigins.has(origin) || (!isProd && DEV_ORIGIN.test(origin)))

/**
 * Mercado Pago:
 *  - real:     hay MP_ACCESS_TOKEN (de prueba o de producción).
 *  - simulado: sin token y fuera de producción → un checkout de prueba propio, para probar en localhost.
 *  - off:      producción sin token.
 */
export const mpMode = (): 'real' | 'simulado' | 'off' =>
  env.MP_ACCESS_TOKEN.trim() ? 'real' : env.NODE_ENV !== 'production' ? 'simulado' : 'off'
export const mpEnabled = () => mpMode() === 'real'
/** El cliente puede pagar desde el celular (real o simulado). */
export const mpAvailable = () => mpMode() !== 'off'
export const mailMode = (): 'smtp' | 'resend' | 'off' =>
  env.SMTP_USER.trim() && env.SMTP_PASS.trim() ? 'smtp' : env.RESEND_API_KEY.trim() ? 'resend' : 'off'
export const mailEnabled = () => mailMode() !== 'off'
export const mailFrom = () =>
  env.MAIL_FROM.trim() || (mailMode() === 'smtp' ? `La Esquina <${env.SMTP_USER.trim()}>` : 'La Esquina <laesquina@lucianodelapena.com>')
