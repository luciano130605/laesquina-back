/** Opciones de la tele del llamador (las elige el dueño en el panel). */
export type TvSettings = {
  /** Sonido cuando un pedido pasa a "listo". */
  sound: boolean
  /** Combos o sánguches de la casa cuando no hay pedidos. */
  carousel: boolean
  clock: boolean
  /** Segundos que dura el cartel grande de "¡Listo!". */
  spotSeconds: number
  /** "auto": según cómo esté la pantalla. */
  orientation: 'auto' | 'horizontal' | 'vertical'
}

export const DEFAULT_TV: TvSettings = { sound: true, carousel: true, clock: true, spotSeconds: 5, orientation: 'auto' }
export const SPOT_OPTIONS = [3, 5, 8, 12]

export const tvOf = (shop: { tv?: Partial<TvSettings> | null }): TvSettings => ({ ...DEFAULT_TV, ...(shop.tv ?? {}) })

/** Valida lo que llega del navegador. */
export function cleanTv(raw: unknown): TvSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const spot = Number(r.spotSeconds)
  return {
    sound: r.sound !== false,
    carousel: r.carousel !== false,
    clock: r.clock !== false,
    spotSeconds: SPOT_OPTIONS.includes(spot) ? spot : DEFAULT_TV.spotSeconds,
    orientation: r.orientation === 'horizontal' || r.orientation === 'vertical' ? r.orientation : 'auto',
  }
}
