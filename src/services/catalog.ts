import type { UpdateFilter } from 'mongodb'
import { col, fromDocs, type Doc } from '../db/mongo.js'
import { badRequest } from '../lib/errors.js'
import { broadcast } from '../realtime/hub.js'
import type { Catalog, CatalogTable, Combo, Group, Option, Preset, Product, Shop } from '../shared/types.js'
import { getShop } from './shop.js'

export const TABLES: CatalogTable[] = ['groups', 'options', 'presets', 'products', 'combos']
const byPos = { sort: { position: 1 } } as const

export async function getCatalog(shop?: Shop): Promise<Catalog> {
  const [s, groups, options, presets, products, combos] = await Promise.all([
    shop ?? getShop(),
    ...TABLES.map((t) => col(t).find({}, byPos).toArray()),
  ])
  return {
    shop: s as Shop,
    groups: fromDocs<Group>(groups as Doc[]),
    options: fromDocs<Option>(options as Doc[]),
    presets: fromDocs<Preset>(presets as Doc[]),
    products: fromDocs<Product>(products as Doc[]),
    combos: fromDocs<Combo>(combos as Doc[]),
  }
}

/** $pull con tipos laxos (el driver no infiere bien los arrays de nuestros documentos). */
const pull = (field: string, value: unknown) => ({ $pull: { [field]: value } }) as unknown as UpdateFilter<Doc>

/** Las referencias (paso de un ingrediente, sánguche de un combo…) tienen que existir. */
async function checkRefs(table: CatalogTable, item: Record<string, unknown>) {
  const exist = async (c: CatalogTable, ids: string[]) =>
    ids.length === 0 || (await col(c).countDocuments({ _id: { $in: ids } })) === new Set(ids).size
  const ok =
    table === 'options' ? await exist('groups', [item.groupId as string])
    : table === 'presets' ? await exist('options', item.optionIds as string[])
    : table === 'combos' ? (await exist('presets', [item.presetId as string])) && (await exist('products', item.productIds as string[]))
    : true
  if (!ok) throw badRequest('Referencia inválida: algo de lo que elegiste ya no existe')
}

export async function saveItem(table: CatalogTable, id: string, data: Record<string, unknown>) {
  await checkRefs(table, data)
  await col(table).replaceOne({ _id: id }, { _id: id, ...data }, { upsert: true })
  broadcast('catalog')
}

/** Borra con cascada (igual que en la versión anterior). */
export async function deleteItem(table: CatalogTable, id: string) {
  if (!(await col(table).findOne({ _id: id }))) return
  if (table === 'groups') {
    const gone = (await col('options').find({ groupId: id }).toArray()).map((o) => o._id)
    await col('options').deleteMany({ groupId: id })
    if (gone.length) await col('presets').updateMany({}, pull('optionIds', { $in: gone }))
  }
  if (table === 'options') await col('presets').updateMany({}, pull('optionIds', id))
  if (table === 'presets') await col('combos').deleteMany({ presetId: id })
  if (table === 'products') await col('combos').updateMany({}, pull('productIds', id))
  await col(table).deleteOne({ _id: id })
  broadcast('catalog')
}

export async function savePositions(table: CatalogTable, rows: { id: string; position: number }[]) {
  await Promise.all(rows.map((r) => col(table).updateOne({ _id: r.id }, { $set: { position: r.position } })))
  broadcast('catalog')
}
