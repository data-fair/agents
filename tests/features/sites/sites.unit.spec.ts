/**
 * stateless unit tests for site origins: what makes "the site a call acts on" comparable
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { siteOrigin, forwardedSiteHeaders, accountSites, isSecondarySite } from '../../../api/src/sites/operations.ts'
import { createSiteKindReader } from '../../../api/src/sites/site-kind.ts'

test.describe('siteOrigin', () => {
  test('drops the path, the default port and the case', () => {
    assert.equal(siteOrigin('https://Portal.Example.org:443/data-fair/x?y'), 'https://portal.example.org')
    assert.equal(siteOrigin('http://localhost:5600/agents'), 'http://localhost:5600')
  })
})

test.describe('forwardedSiteHeaders', () => {
  test('names the host with its port, and the protocol', () => {
    assert.deepEqual(forwardedSiteHeaders('http://localhost:5600'), { 'x-forwarded-host': 'localhost:5600', 'x-forwarded-proto': 'http' })
    assert.deepEqual(forwardedSiteHeaders('https://portal.example.org/whatever'), { 'x-forwarded-host': 'portal.example.org', 'x-forwarded-proto': 'https' })
  })
})

test.describe('accountSites', () => {
  test('the enrolment site first, then the listed hosts, on its protocol, once each', () => {
    assert.deepEqual(
      accountSites('https://admin.example.org/', [{ host: 'portal.example.org' }, { host: 'ADMIN.example.org' }, { host: 'other.example.org:8443' }]).reachable,
      ['https://admin.example.org', 'https://portal.example.org', 'https://other.example.org:8443']
    )
  })

  test('skips a malformed listed host instead of throwing', () => {
    assert.deepEqual(
      accountSites('https://admin.example.org/', [{ host: 'bad host' }, { host: 'portal.example.org' }, { host: '' }]),
      { reachable: ['https://admin.example.org', 'https://portal.example.org'], unreachable: [] }
    )
  })

  test('onlyBackOffice portals share the platform realm of a platform enrolment', () => {
    assert.deepEqual(accountSites('http://main.test', [{ host: 'p.test' }, { host: 'q.test', authMode: 'onlyBackOffice' }]),
      { reachable: ['http://main.test', 'http://p.test', 'http://q.test'], unreachable: [] })
  })

  test('a portal that is its own realm is unreachable from the platform issuer', () => {
    assert.deepEqual(accountSites('http://main.test', [{ host: 'sso.test', authMode: 'ssoBackOffice' }]),
      { reachable: ['http://main.test'], unreachable: ['http://sso.test'] })
  })

  test('enrolled on the account main site, its onlyOtherSite portals are reachable and the platform-realm ones are not', () => {
    const listed = [{ host: 'acc.test', authMode: 'onlyLocal' }, { host: 'p.test', authMode: 'onlyOtherSite', authOnlyOtherSite: 'acc.test' }, { host: 'q.test' }]
    assert.deepEqual(accountSites('http://acc.test', listed), { reachable: ['http://acc.test', 'http://p.test'], unreachable: ['http://q.test'] })
  })

  test('an onlyOtherSite portal backed by a platform-realm site is in the platform realm', () => {
    const listed = [{ host: 'p.test', authMode: 'onlyOtherSite', authOnlyOtherSite: 'q.test' }, { host: 'q.test', authMode: 'onlyBackOffice' }]
    assert.deepEqual(accountSites('http://main.test', listed).reachable, ['http://main.test', 'http://p.test', 'http://q.test'])
  })

  test('a broken realm chain leaves the site unreachable, never throws', () => {
    const listed = [{ host: 'a.test', authMode: 'onlyOtherSite', authOnlyOtherSite: 'b.test' }, { host: 'b.test', authMode: 'onlyOtherSite', authOnlyOtherSite: 'a.test' }, { host: 'c.test', authMode: 'onlyOtherSite', authOnlyOtherSite: 'unlisted.test' }]
    assert.deepEqual(accountSites('http://main.test', listed).unreachable, ['http://a.test', 'http://b.test', 'http://c.test'])
  })
})

test.describe('isSecondarySite', () => {
  test('a site simple-directory knows by its own host, not the main one, is secondary', () => {
    assert.equal(isSecondarySite({ host: 'portal.example.org' }, 'https://Portal.example.org'), true)
  })
  test('the main site is not', () => {
    assert.equal(isSecondarySite({ main: true, host: 'admin.example.org' }, 'https://admin.example.org'), false)
  })
  test('an unknown host, answered with the main site, is not', () => {
    assert.equal(isSecondarySite({ main: true, host: 'admin.example.org' }, 'https://unknown.example.org'), false)
    // a simple-directory without the main flag still answers with the main site's host
    assert.equal(isSecondarySite({ host: 'admin.example.org' }, 'https://unknown.example.org'), false)
  })
  test('no answer is not', () => {
    assert.equal(isSecondarySite(undefined, 'https://portal.example.org'), false)
  })
})

test.describe('siteIsPortal', () => {
  const portal = 'https://portal.example.org'
  test('a portal simple-directory knows is one, asked once per site', async () => {
    let calls = 0
    const read = createSiteKindReader({ directoryUrl: 'http://sd', get: async () => { calls++; return { data: { host: 'portal.example.org' } } } })
    assert.equal(await read(portal), true)
    assert.equal(await read(`${portal}/data-fair/`), true)
    assert.equal(calls, 1)
    assert.equal(await read(undefined), false)
  })
  test('a failed or late answer is not a portal, is reported, and is asked again next time', async () => {
    const failures: string[] = []
    let calls = 0
    let timeout: number | undefined
    const read = createSiteKindReader({
      directoryUrl: 'http://sd',
      timeoutMs: 50,
      get: async (_url, opts) => { calls++; timeout = opts.timeout; throw new Error('timeout of 50ms exceeded') },
      onFailure: (siteUrl) => failures.push(siteUrl)
    })
    assert.equal(await read(portal), false)
    // memoizee forgets a rejection on the next tick
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(await read(portal), false)
    assert.equal(calls, 2)
    assert.equal(timeout, 50)
    assert.deepEqual(failures, [portal, portal])
  })
})
