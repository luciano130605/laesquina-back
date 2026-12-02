import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createMemoryDb } from '../src/db/memoryDb.js'

describe('base de prueba en archivo', () => {
  it('guarda y vuelve a cargar', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'le-')), 'db.json')
    const a = createMemoryDb(file)
    await a.collection('x').insertOne({ _id: '1', name: 'Pebete' })
    await a.collection('x').updateOne({ _id: '1' }, { $set: { name: 'Ciabatta' } })
    a.flush()
    expect(JSON.parse(readFileSync(file, 'utf8')).x[0].name).toBe('Ciabatta')
    const b = createMemoryDb(file)
    expect(await b.collection('x').findOne({ _id: '1' })).toEqual({ _id: '1', name: 'Ciabatta' })
  })
})
