/**
 * the upgrade script that closes the follow-ups notifications already reported, run against a scratch
 * database (not the dev one: no stateful state is touched).
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { MongoClient } from 'mongodb'
import script from '../../../upgrade/1.0.2/handle-old-follow-ups.js'
import { devMongoUrl } from '../../support/mongo-url.ts'

test('an 8-day-old open follow-up is migrated, a 2-day-old one is left open, and a second run changes nothing', async () => {
  const client = await MongoClient.connect(devMongoUrl)
  const db = client.db(`agents-upgrade-test-${Date.now()}`)
  try {
    const day = 86400_000
    const run = (id: string, ageDays: number, over: any = {}) => ({
      id, kind: 'task', outcome: { status: 'needs-attention', summary: 's' }, startedAt: new Date(Date.now() - ageDays * day).toISOString(), ...over
    })
    await db.collection('runs').insertMany([
      run('old', 8), run('recent', 2), run('old-done', 8, { outcome: { status: 'done', summary: 's' } }),
      run('old-handled', 8, { handled: { at: '2026-01-01T00:00:00.000Z', how: 'dismissed' } })
    ])
    await script.exec(db, (() => {}) as any)
    const migratedAt = (await db.collection('runs').findOne({ id: 'old' }))?.handled.at
    await script.exec(db, (() => {}) as any)
    const get = async (id: string) => await db.collection('runs').findOne({ id })
    assert.equal((await get('old'))?.handled.how, 'migrated')
    assert.equal((await get('old'))?.handled.at, migratedAt)
    assert.equal((await get('recent'))?.handled, undefined)
    assert.equal((await get('old-done'))?.handled, undefined)
    assert.equal((await get('old-handled'))?.handled.how, 'dismissed')
  } finally {
    await db.dropDatabase()
    await client.close()
  }
})
