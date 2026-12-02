/** Instagram: acepta "@usuario", "usuario" o el link del perfil. Devuelve el usuario solo. */
export function cleanInstagram(raw: string): string | null {
  const v = raw.trim()
  if (!v) return ''
  const m = v.match(/^(?:https?:\/\/)?(?:www\.)?instagram\.com\/([A-Za-z0-9._]{1,30})\/?(?:\?.*)?$/) ?? v.match(/^@?([A-Za-z0-9._]{1,30})$/)
  return m ? m[1] : null
}

/** Link de reseña de Google: solo links de Google (g.page, maps, search). */
export function cleanGoogleReview(raw: string): string | null {
  const v = raw.trim()
  if (!v) return ''
  let u: URL
  try {
    u = new URL(v)
  } catch {
    return null
  }
  if (u.protocol !== 'https:') return null
  const ok = /(^|\.)google\.[a-z.]+$/.test(u.hostname) || ['g.page', 'maps.app.goo.gl', 'goo.gl', 'g.co'].includes(u.hostname)
  return ok && v.length <= 500 ? u.toString() : null
}

export const instagramUrl = (user: string) => `https://instagram.com/${user}`
