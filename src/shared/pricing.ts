import type { CartLine, Catalog, Combo, FrozenOption, Group, Option, Order, OrderLine } from './types.js'
import { EXPIRE_MINUTES } from './types.js'

export function sandwichPrice(catalog: Catalog, optionIds: string[]) {
  const byId = new Map(catalog.options.map((o) => [o.id, o]))
  const base = optionIds.reduce((sum, id) => sum + (byId.get(id)?.price ?? 0), catalog.shop.basePrice)
  return base + catalog.groups.reduce((sum, g) => sum + extraCount(g, optionIds.filter((id) => byId.get(id)?.groupId === g.id).length) * (g.extraPrice ?? 0), 0)
}

/** Cuántos se cobran como extra en un paso: los que pasan de los que van sin cargo. */
export function extraCount(g: Group, chosen: number) {
  if (!g.extraPrice || !g.included) return 0
  return Math.max(0, chosen - g.included)
}


export function lineTotal(catalog: Catalog, line: CartLine) {
  if (line.type === 'sandwich') return sandwichPrice(catalog, line.optionIds)
  if (line.type === 'combo') return catalog.combos.find((c) => c.id === line.comboId)?.price ?? 0
  const p = catalog.products.find((p) => p.id === line.productId)
  return (p?.price ?? 0) * line.qty
}

export const cartTotal = (catalog: Catalog, lines: CartLine[]) =>
  lines.reduce((s, l) => s + lineTotal(catalog, l), 0)

/** Texto de la regla, para mostrarle al cliente: "Elegí 1", "Hasta 3", "Opcional". */
export function ruleLabel(g: Group) {
  if (g.minSelect === 1 && g.maxSelect === 1) return 'Elegí 1'
  if (g.minSelect > 0 && g.maxSelect > 0 && g.minSelect === g.maxSelect) return `Elegí ${g.minSelect}`
  if (g.minSelect > 0 && g.maxSelect > 0) return `Elegí de ${g.minSelect} a ${g.maxSelect}`
  if (g.minSelect > 0) return `Elegí al menos ${g.minSelect}`
  if (g.maxSelect > 0) return `Opcional · hasta ${g.maxSelect}`
  return 'Opcional'
}

/** "2 sin cargo · después $1.000 c/u", o null si el paso no cobra extras. */
export function extraLabel(g: Group) {
  if (!g.extraPrice || !g.included) return null
  return `${g.included} sin cargo · después ${money(g.extraPrice)} c/u`
}

/** Devuelve el primer error del armado, o null si está todo bien. */
export function validateSandwich(groups: Group[], options: Option[], optionIds: string[]): string | null {
  const chosen = options.filter((o) => optionIds.includes(o.id))
  if (chosen.length !== optionIds.length) return 'Algún ingrediente ya no existe'
  if (chosen.some((o) => !o.available)) return 'Algún ingrediente se agotó'
  for (const g of groups) {
    const n = chosen.filter((o) => o.groupId === g.id).length
    if (n < g.minSelect) return `Falta elegir: ${g.name}`
    if (g.maxSelect > 0 && n > g.maxSelect) return `Demasiadas opciones en ${g.name}`
  }
  return null
}

// ---------- Combos ----------

/** Lo que costaría el combo comprando todo por separado. */
export function comboRegularPrice(catalog: Catalog, combo: Combo) {
  const preset = catalog.presets.find((p) => p.id === combo.presetId)
  const sandwich = preset ? sandwichPrice(catalog, preset.optionIds) : 0
  return combo.productIds.reduce((s, id) => s + (catalog.products.find((p) => p.id === id)?.price ?? 0), sandwich)
}

/** Lo que vale el sánguche del combo (define a qué sánguches se les puede ofrecer). */
export function comboSandwichPrice(catalog: Catalog, combo: Combo) {
  const preset = catalog.presets.find((p) => p.id === combo.presetId)
  return preset ? sandwichPrice(catalog, preset.optionIds) : null
}

/**
 * El combo que se le puede ofrecer a un sánguche ya armado: el que tiene un sánguche del mismo
 * precio (ej. $6.500 → Clásico + bebida, $8.000 → Premium + bebida) y sale más barato que
 * comprar el acompañamiento aparte. null si no hay ninguno.
 */
export function comboForSandwich(catalog: Catalog, optionIds: string[]): Combo | null {
  const price = sandwichPrice(catalog, optionIds)
  return catalog.combos.find((c) =>
    !comboProblem(catalog, c) &&
    comboSandwichPrice(catalog, c) === price &&
    c.price < comboRegularPrice(catalog, c),
  ) ?? null
}

/** Lo que cuestan aparte los acompañamientos del combo (la bebida). */
export const comboExtrasPrice = (catalog: Catalog, combo: Combo) =>
  combo.productIds.reduce((s, id) => s + (catalog.products.find((p) => p.id === id)?.price ?? 0), 0)

/**
 * Por qué bebida se puede cambiar un acompañamiento del combo: cualquier producto disponible
 * que no cueste más que el original (ej. gaseosa → agua o gaseosa). Incluye el original.
 */
export function comboChoices(catalog: Catalog, originalId: string) {
  const original = catalog.products.find((p) => p.id === originalId)
  if (!original) return []
  return catalog.products.filter((p) => p.id === originalId || (p.available && p.price <= original.price))
}

/**
 * Los acompañamientos que lleva una línea de combo: los elegidos, o los del combo
 * (si la del combo se agotó, la primera que pueda ir en su lugar).
 */
export function comboProductIds(catalog: Catalog, combo: Combo, chosen?: string[]) {
  return combo.productIds.map((id, i) => {
    if (chosen?.[i]) return chosen[i]
    if (catalog.products.find((p) => p.id === id)?.available) return id
    return comboChoices(catalog, id).find((p) => p.available)?.id ?? id
  })
}

/** null si se puede pedir; si no, el motivo. */
export function comboProblem(catalog: Catalog, combo: Combo): string | null {
  if (!combo.available) return 'No disponible'
  const preset = catalog.presets.find((p) => p.id === combo.presetId)
  if (!preset) return 'Falta el sánguche'
  const err = validateSandwich(catalog.groups, catalog.options, preset.optionIds)
  if (err) return err
  for (const id of combo.productIds) {
    const p = catalog.products.find((x) => x.id === id)
    // Si no hay la bebida del combo pero sí otra que puede ir en su lugar, el combo sigue.
    if (!p || !comboChoices(catalog, id).some((x) => x.available)) return `Hoy no hay ${p?.name ?? 'un acompañamiento'}`
  }
  return null
}

const money = (n: number) => `$ ${n.toLocaleString('es-AR')}`

/**
 * Lo que ofrece el combo, para el menú y la tele: el sánguche se elige (cualquiera de su precio)
 * y la bebida también. Ej.: ["Cualquier sánguche de $ 6.500", "Gaseosa 500 ml o Agua 500 ml"].
 */
export function comboOffer(catalog: Catalog, combo: Combo): string[] {
  const tier = comboSandwichPrice(catalog, combo)
  const sandwich = tier != null ? `Cualquier sánguche de ${money(tier)}` : comboContents(catalog, combo)[0]
  const extras = combo.productIds.map((id) => {
    const choices = comboChoices(catalog, id).filter((p) => p.available)
    return choices.length > 1 ? choices.map((p) => p.name).join(' o ') : catalog.products.find((p) => p.id === id)?.name ?? '¿?'
  })
  return [sandwich, ...extras]
}

export function comboContents(catalog: Catalog, combo: Combo) {
  const preset = catalog.presets.find((p) => p.id === combo.presetId)
  return [preset?.name ?? '¿?', ...combo.productIds.map((id) => catalog.products.find((p) => p.id === id)?.name ?? '¿?')]
}

// ---------- Promos para el llamador ----------

export type Promo = { name: string; description: string; items: string[]; price: number; regular: number | null }

/** Lo que pasa en la tele cuando no hay pedidos: los combos, o si no hay, los sánguches de la casa. */
export function boardPromos(catalog: Catalog): Promo[] {
  const combos = catalog.combos
    .filter((c) => !comboProblem(catalog, c))
    .map((c) => {
      const regular = comboRegularPrice(catalog, c)
      return { name: c.name, description: c.description, items: comboOffer(catalog, c), price: c.price, regular: regular > c.price ? regular : null }
    })
  if (combos.length) return combos.slice(0, 8)
  const names = new Map(catalog.options.map((o) => [o.id, o.name]))
  return catalog.presets
    .filter((p) => p.available && !validateSandwich(catalog.groups, catalog.options, p.optionIds))
    .slice(0, 8)
    .map((p) => ({
      name: p.name, description: p.description, items: p.optionIds.map((id) => names.get(id) ?? '').filter(Boolean),
      price: sandwichPrice(catalog, p.optionIds), regular: null,
    }))
}

// ---------- Congelar el pedido ----------

function freezeOptions(catalog: Catalog, optionIds: string[]): FrozenOption[] {
  const groupById = new Map(catalog.groups.map((g) => [g.id, g]))
  return catalog.options
    .filter((o) => optionIds.includes(o.id))
    .sort((a, b) => groupById.get(a.groupId)!.position - groupById.get(b.groupId)!.position || a.position - b.position)
    .map((o) => ({ group: groupById.get(o.groupId)!.name, name: o.name, price: o.price }))
}

/**
 * Convierte el carrito en líneas con nombres y precios congelados.
 * La usa el servidor (server/api.ts) al crear el pedido, con el catálogo actual,
 * y el modo demo. Nunca se confía en el precio que manda el navegador.
 */
export function freezeLines(catalog: Catalog, lines: CartLine[]): { lines: OrderLine[]; total: number } {
  const out: OrderLine[] = []
  for (const l of lines) {
    const who = { ...(l.who ? { who: l.who } : {}), ...(l.type !== 'product' && l.reward ? { reward: true } : {}) }
    if (l.type === 'sandwich') {
      const err = validateSandwich(catalog.groups, catalog.options, l.optionIds)
      if (err) throw new Error(err)
      const preset = l.presetId ? catalog.presets.find((p) => p.id === l.presetId)?.name ?? null : null
      out.push({
        type: 'sandwich',
        preset,
        options: freezeOptions(catalog, l.optionIds),
        qty: 1,
        price: sandwichPrice(catalog, l.optionIds),
        ...who,
      })
    } else if (l.type === 'combo') {
      const c = catalog.combos.find((c) => c.id === l.comboId)
      if (!c) throw new Error('Ese combo ya no existe')
      const problem = comboProblem(catalog, c)
      if (problem) throw new Error(`${c.name}: ${problem}`)
      const preset = catalog.presets.find((p) => p.id === c.presetId)!
      // El sánguche del cliente pasado a combo: tiene que valer lo mismo que el del combo.
      const own = l.optionIds?.length ? l.optionIds : null
      if (own) {
        const err = validateSandwich(catalog.groups, catalog.options, own)
        if (err) throw new Error(err)
        if (sandwichPrice(catalog, own) !== comboSandwichPrice(catalog, c)) throw new Error(`Ese sánguche no entra en el ${c.name}`)
      }
      const ownName = own ? (l.presetId && catalog.presets.find((p) => p.id === l.presetId)?.name) || 'Sánguche armado' : null
      out.push({
        type: 'combo',
        name: c.name,
        preset: ownName ?? preset.name,
        options: freezeOptions(catalog, own ?? preset.optionIds),
        products: comboProductIds(catalog, c, l.productIds).map((id, i) => {
          if (!comboChoices(catalog, c.productIds[i]).some((p) => p.id === id)) throw new Error(`Esa bebida no va en el ${c.name}`)
          const p = catalog.products.find((p) => p.id === id)!
          if (!p.available) throw new Error(`Hoy no hay ${p.name}`)
          return p.name
        }),
        qty: 1,
        price: c.price,
        ...who,
      })
    } else {
      const p = catalog.products.find((p) => p.id === l.productId)
      if (!p || !p.available) throw new Error('Un producto ya no está disponible')
      if (l.qty < 1 || l.qty > 20) throw new Error('Cantidad inválida')
      out.push({ type: 'product', name: p.name, qty: l.qty, price: p.price * l.qty, ...who })
    }
  }
  return { lines: out, total: out.reduce((s, l) => s + l.price, 0) }
}

/** ¿El preset fue modificado por el cliente? */
export function isModified(presetOptionIds: string[], optionIds: string[]) {
  if (presetOptionIds.length !== optionIds.length) return true
  const s = new Set(presetOptionIds)
  return optionIds.some((id) => !s.has(id))
}

/** Cuántos sánguches hay que preparar en un pedido (cada combo trae uno). */
export const sandwichCount = (lines: OrderLine[]) =>
  lines.reduce((n, l) => n + (l.type === 'product' ? 0 : l.qty), 0)

export const isExpired = (o: Pick<Order, 'status' | 'createdAt'>, now = Date.now()) =>
  o.status === 'pending' && now - new Date(o.createdAt).getTime() > EXPIRE_MINUTES * 60_000

export const minutesSince = (iso: string | null, now = Date.now()) =>
  iso ? Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000)) : 0
