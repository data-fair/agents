/**
 * stateful API tests, validate API endpoints using axios HTTP clients
 */

import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { anonymousAx, axiosAuth, clean } from '../../support/axios.ts'

// matches api/config/development.js secretKeys.limits
const SECRET = 'secretlimits'

const test1Admin = await axiosAuth('test_agents_org1_admin') // admin of organization/test_agents_org1
const orgAdmin = await axiosAuth('test_agents_org1_admin', { org: 'test_agents_org1' }) // in the organization: its usage card
const otherOrgUser = await axiosAuth('test_agents_org2_user') // member of organization/test_agents_org2, not test_agents_org1

test.describe('limits API', () => {
  test.beforeEach(async () => {
    await clean()
  })

  test('push with the shared key creates/updates the doc', async () => {
    const res = await anonymousAx.post(`/api/v1/limits/organization/test_agents_org1?key=${SECRET}`, {
      name: 'Test 1', lastUpdate: new Date().toISOString(), ai_credits: { limit: 100, consumption: 0 }
    })
    assert.equal(res.status, 200)
    assert.equal(res.data.ai_credits.limit, 100)

    const read = await anonymousAx.get(`/api/v1/limits/organization/test_agents_org1?key=${SECRET}`)
    assert.equal(read.status, 200)
    assert.equal(read.data.ai_credits.limit, 100)
    assert.equal(read.data.type, 'organization')
    assert.equal(read.data.id, 'test_agents_org1')
  })

  // The usage card links "subscription" to the host's subscription page only when there is one:
  // a record the customers service pushed, not the defaults one created on first read.
  test('the usage endpoint says whether the credits come from a subscription', async () => {
    const before = await orgAdmin.get('/api/usage/organization/test_agents_org1')
    assert.equal(before.data.credits.subscribed, false)

    await anonymousAx.post(`/api/v1/limits/organization/test_agents_org1?key=${SECRET}`, {
      name: 'Test 1', lastUpdate: new Date().toISOString(), ai_credits: { limit: 100, consumption: 0 }
    })
    const after = await orgAdmin.get('/api/usage/organization/test_agents_org1')
    assert.equal(after.data.credits.subscribed, true)
    assert.equal(after.data.credits.limit, 100)
  })

  test('push without the key is rejected', async () => {
    await assert.rejects(
      anonymousAx.post('/api/v1/limits/organization/test_agents_org1', {
        name: 'Test 1', lastUpdate: new Date().toISOString(), ai_credits: { limit: 100, consumption: 0 }
      }),
      { status: 401 }
    )
  })

  test('push without consumption preserves locally tracked consumption', async () => {
    await anonymousAx.post(`/api/v1/limits/organization/test_agents_org1?key=${SECRET}`, {
      name: 'Test 1', lastUpdate: new Date().toISOString(), ai_credits: { limit: 100, consumption: 40 }
    })

    const res = await anonymousAx.post(`/api/v1/limits/organization/test_agents_org1?key=${SECRET}`, {
      name: 'Test 1', lastUpdate: new Date().toISOString(), ai_credits: { limit: 200 }
    })
    assert.equal(res.status, 200)
    assert.equal(res.data.ai_credits.limit, 200)
    assert.equal(res.data.ai_credits.consumption, 40)

    const read = await anonymousAx.get(`/api/v1/limits/organization/test_agents_org1?key=${SECRET}`)
    assert.equal(read.data.ai_credits.limit, 200)
    assert.equal(read.data.ai_credits.consumption, 40)
  })

  test('push that omits ai_credits entirely preserves the existing limit and consumption', async () => {
    await anonymousAx.post(`/api/v1/limits/organization/test_agents_org1?key=${SECRET}`, {
      name: 'Test 1', lastUpdate: new Date().toISOString(), ai_credits: { limit: 100, consumption: 40 }
    })

    // a push that never mentions ai_credits at all (e.g. a display-name-only
    // update from customers) must not wipe the tracked sub-document
    const res = await anonymousAx.post(`/api/v1/limits/organization/test_agents_org1?key=${SECRET}`, {
      name: 'Test 1 renamed', lastUpdate: new Date().toISOString()
    })
    assert.equal(res.status, 200)
    assert.equal(res.data.ai_credits.limit, 100)
    assert.equal(res.data.ai_credits.consumption, 40)

    const read = await anonymousAx.get(`/api/v1/limits/organization/test_agents_org1?key=${SECRET}`)
    assert.equal(read.data.name, 'Test 1 renamed')
    assert.equal(read.data.ai_credits.limit, 100)
    assert.equal(read.data.ai_credits.consumption, 40)
  })

  test('account member can read its own limits, non-member cannot', async () => {
    await anonymousAx.post(`/api/v1/limits/organization/test_agents_org1?key=${SECRET}`, {
      name: 'Test 1', lastUpdate: new Date().toISOString(), ai_credits: { limit: 100, consumption: 0 }
    })

    const res = await test1Admin.get('/api/v1/limits/organization/test_agents_org1')
    assert.equal(res.status, 200)
    assert.equal(res.data.ai_credits.limit, 100)

    await assert.rejects(
      otherOrgUser.get('/api/v1/limits/organization/test_agents_org1'),
      { status: 403 }
    )
  })

  test('defaults doc is lazily created with the configured default limit', async () => {
    const res = await test1Admin.get('/api/v1/limits/organization/test_agents_org1')
    assert.equal(res.status, 200)
    assert.equal(res.data.defaults, true)
    assert.equal(res.data.ai_credits.limit, -1) // dev default (config.defaultLimits.credits)
    assert.equal(res.data.ai_credits.consumption, 0)
  })
})
