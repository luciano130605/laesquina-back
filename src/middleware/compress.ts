import { brotliCompressSync, gzipSync, constants } from 'node:zlib'
import type { RequestHandler } from 'express'

/** Debajo de esto no vale la pena: el encabezado pesa más que lo que se ahorra. */
const MIN_BYTES = 1024

/**
 * Comprime las respuestas JSON de la API (brotli si el navegador lo acepta, si no gzip).
 * Todas las respuestas pasan por `res.json`, así que alcanza con envolverlo; el ETag y el
 * 304 los sigue resolviendo Express sobre el cuerpo ya comprimido.
 */
export const compressJson: RequestHandler = (req, res, next) => {
  const accepts = String(req.headers['accept-encoding'] ?? '')
  const encoding = /\bbr\b/.test(accepts) ? 'br' : /\bgzip\b/.test(accepts) ? 'gzip' : null
  res.vary('Accept-Encoding')
  if (!encoding) return next()

  const json = res.json.bind(res)
  res.json = (body?: unknown) => {
    const raw = Buffer.from(JSON.stringify(body) ?? 'null')
    if (raw.length < MIN_BYTES || res.getHeader('Content-Encoding')) return json(body)
    const packed = encoding === 'br'
      ? brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } })
      : gzipSync(raw, { level: 6 })
    if (!res.getHeader('Content-Type')) res.type('application/json; charset=utf-8')
    res.setHeader('Content-Encoding', encoding)
    return res.send(packed)
  }
  next()
}
