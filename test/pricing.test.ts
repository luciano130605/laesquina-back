import { describe, expect, it } from 'vitest'
import { buildMenu } from '../src/scripts/seedData.js'
import { extraLabel, sandwichPrice, validateSandwich } from '../src/shared/pricing.js'
import type { Catalog } from '../src/shared/types.js'

let n = 0
const menu = buildMenu(() => `id${n++}`)
const catalog = { ...menu, shop: { basePrice: 6500 } } as unknown as Catalog
const id = (name: string) => menu.options.find((o) => o.name === name)!.id
const price = (...names: string[]) => sandwichPrice(catalog, ['Pebete', ...names].map(id))

describe('precio del sánguche con extras', () => {
  it('incluye 1 fiambre y 2 toppings; fiambre extra $1.500, topping extra $1.000; los aderezos no suman', () => {
    expect(price('Jamón cocido')).toBe(6500)
    expect(price('Jamón cocido', 'Salame')).toBe(8000)
    expect(price('Jamón cocido', 'Salame', 'Mortadela')).toBe(9500)
    // Un premium suma su $1.500 además del extra.
    expect(price('Jamón cocido', 'Jamón crudo')).toBe(9500)
    expect(price('Jamón cocido', 'Lechuga', 'Tomate')).toBe(6500)
    expect(price('Jamón cocido', 'Lechuga', 'Tomate', 'Palta')).toBe(7500)
    expect(price('Jamón cocido', 'Lechuga', 'Tomate', 'Palta', 'Aceitunas', 'Pickles')).toBe(9500)
    expect(price('Jamón cocido', 'Manteca', 'Mayonesa', 'Mostaza', 'Ketchup', 'Queso crema')).toBe(6500)
  })

  it('se puede elegir más de un fiambre y todos los toppings; el fiambre sigue siendo obligatorio', () => {
    const all = ['Pebete', 'Jamón cocido', 'Salame', 'Lechuga', 'Tomate', 'Rúcula', 'Palta', 'Queso en hebras', 'Aceitunas', 'Pickles'].map(id)
    expect(validateSandwich(menu.groups, menu.options, all)).toBeNull()
    expect(validateSandwich(menu.groups, menu.options, [id('Pebete')])).toBe('Falta elegir: Fiambre')
  })

  it('el cartel del paso', () => {
    const g = (name: string) => menu.groups.find((x) => x.name === name)!
    expect(extraLabel(g('Toppings'))).toBe('2 sin cargo · después $ 1.000 c/u')
    expect(extraLabel(g('Fiambre'))).toBe('1 sin cargo · después $ 1.500 c/u')
    expect(extraLabel(g('Aderezos'))).toBeNull()
  })
})
