/**
 * stateless unit tests for the server's own facts beside the page's state. How the state is told to the
 * model is 1.host-increments and 1.host-placement.
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { HostEventStore, withServerFacts, personRoleFact, siteFact, PERSON_ROLE_KEY, SITE_KEY } from '../../../api/src/agent-session/host-events.ts'

test('the server\'s facts join the page\'s state, replace a page fact of the same key, and stand alone with no page', () => {
  const store = new HostEventStore()
  store.push({ name: 'language', key: 'language', detail: 'fr', at: 1 })
  store.push({ name: PERSON_ROLE_KEY, key: PERSON_ROLE_KEY, detail: 'administrator of the organization', at: 2 })
  const withRole = withServerFacts(store, [personRoleFact('contrib')])!
  const state = withRole.snapshot().state
  assert.deepEqual(state.map(e => e.key), ['language', PERSON_ROLE_KEY])
  assert.match(state[1].detail!, /^contributor/)
  assert.equal(withServerFacts(store, []), store)
  const alone = withServerFacts(null, [personRoleFact('anonymous')])!
  assert.deepEqual(alone.snapshot().state.map(e => e.key), [PERSON_ROLE_KEY])
  assert.match(alone.snapshot().state[0].detail!, /^not signed in/)
})

test('the role fact names the organization role, never what it forbids, and leaves the decision to the tool', () => {
  for (const role of ['contrib', 'user', 'external'] as const) {
    const detail = personRoleFact(role).detail!
    assert.doesNotMatch(detail, /read access only|cannot|not allowed/)
    assert.match(detail, /permissions granted on a dataset or an application can allow more/)
    assert.match(detail, /the tool's answer says whether it is allowed/)
  }
  assert.equal(personRoleFact('admin').detail, 'administrator of the organization')
})

test('the site fact gives the conversation\'s site address, without a trailing slash', () => {
  const fact = siteFact('https://portal.example.org/')
  assert.equal(fact.key, SITE_KEY)
  assert.match(fact.detail!, /^https:\/\/portal\.example\.org \(/)
})
