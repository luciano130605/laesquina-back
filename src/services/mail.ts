import { randomUUID } from 'node:crypto'
import { createTransport, type Transporter } from 'nodemailer'
import { env, isProd, mailFrom, mailMode } from '../config/env.js'
import { col, COLLECTIONS } from '../db/mongo.js'
import { nowIso } from '../lib/dates.js'
import { logger } from '../lib/logger.js'

/**
 * Mails por Gmail (SMTP con contraseña de aplicación) o por Resend. Sin ninguno (en localhost)
 * no se manda nada: el mail queda en la consola y en "Mails de prueba" del panel.
 */

let smtp: Transporter | null = null
const transport = () =>
  (smtp ??= createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    auth: { user: env.SMTP_USER.trim(), pass: env.SMTP_PASS.replace(/\s+/g, '') },
  }))

export type Mail = { to: string; subject: string; text: string; cta?: { label: string; url: string } }

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/** Mail simple con los colores del local: negro, amarillo y crema. */
function html(m: Mail) {
  const paras = m.text.split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px;font-size:16px;line-height:1.5;color:#2a2622">${esc(p).replace(/\n/g, '<br>')}</p>`).join('')
  const button = m.cta
    ? `<p style="margin:22px 0 6px"><a href="${esc(m.cta.url)}" style="display:inline-block;background:#e8b04b;color:#1a1611;font-weight:800;text-decoration:none;padding:14px 22px;border-radius:14px;font-size:16px">${esc(m.cta.label)}</a></p>`
    : ''
  return `<!doctype html><html><body style="margin:0;background:#f6f0e6;font-family:Helvetica,Arial,sans-serif">
<div style="max-width:520px;margin:0 auto;padding:28px 20px">
<div style="background:#0e0d0c;border-radius:18px 18px 0 0;padding:20px 22px"><span style="color:#f6f0e6;font-weight:900;font-size:22px;letter-spacing:.5px;text-transform:uppercase">La Esquina</span><br><span style="color:#e8b04b;font-size:11px;font-weight:700;letter-spacing:3px">FIAMBRERÍA</span></div>
<div style="background:#ffffff;border-radius:0 0 18px 18px;padding:24px 22px">${paras}${button}</div>
<p style="font-size:12px;color:#8a8178;text-align:center;margin-top:16px">Te llega porque tenés cuenta en La Esquina.</p>
</div></body></html>`
}

/** Manda el mail. Nunca tira error: devuelve si salió. */
export async function sendMail(m: Mail): Promise<boolean> {
  let sent = false
  const text = m.cta ? `${m.text}\n\n${m.cta.label}: ${m.cta.url}` : m.text
  const mode = mailMode()
  if (mode === 'smtp') {
    try {
      await transport().sendMail({ from: mailFrom(), to: m.to, subject: m.subject, html: html(m), text })
      sent = true
    } catch (e) {
      logger.warn({ err: e }, 'Gmail no mandó el mail')
    }
  } else if (mode === 'resend') {
    try {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from: mailFrom(), to: [m.to], subject: m.subject, html: html(m), text }),
        signal: AbortSignal.timeout(8000),
      })
      sent = r.ok
      if (!r.ok) logger.warn({ status: r.status }, 'Resend no aceptó el mail')
    } catch (e) {
      logger.warn({ err: e }, 'No se pudo mandar el mail')
    }
  } else {
    logger.info({ to: m.to, subject: m.subject }, `MAIL DE PRUEBA (no se manda):\n${m.text}${m.cta ? `\n${m.cta.label}: ${m.cta.url}` : ''}`)
  }
  // En localhost guardamos los últimos para verlos en el panel.
  if (!isProd) {
    await col(COLLECTIONS.mailLog).insertOne({ _id: randomUUID(), to: m.to, subject: m.subject, text, at: nowIso(), sent })
  }
  return sent
}
