import { test } from '@playwright/test'
import assert from 'node:assert/strict'
import { axios, superAdmin, proxyHeaders } from '../../support/axios.ts'

test.describe('health', () => {
  test('ping answers ok without cache', async () => {
    const res = await axios({ headers: proxyHeaders }).get('/api/ping')
    assert.equal(res.status, 200)
    assert.equal(res.data, 'ok')
    assert.match(String(res.headers['cache-control']), /no-store/)
  })

  test('admin status lists the own dependencies of the service', async () => {
    await assert.rejects(axios({ headers: proxyHeaders }).get('/api/admin/status'), (err: any) => err.status === 401)
    const res = await (await superAdmin).get('/api/admin/status')
    assert.equal(res.data.status, 'ok')
    assert.deepEqual(res.data.details.map((d: any) => d.name), ['mongodb'])
  })
})
