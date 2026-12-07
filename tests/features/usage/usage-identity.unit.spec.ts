/**
 * stateless unit tests for who a turn is BILLED as.
 *
 * This is the rule that decides whether a per-role quota applies at all, so it is worth pinning
 * directly rather than inferring from an end-to-end quota test.
 *
 * It exists because of a defect the swap introduced and nothing caught: one `usageIdentityFor` served
 * every agent, so a person chatting with the personal assistant was billed as
 * `autonomous-agent:portal-assistant` at role 'admin'. Role 'admin' means "no per-profile quota applies", so
 * the `user`/`external` quotas were silently unenforced for the chat — bounded only by the account
 * credit cap — and every person's spend landed on one histogram row, which is the figure an org admin
 * reads to see who spent what.
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { usageIdentityFor, speakerIdentityFor } from '../../../api/src/conversations/operations.ts'
import { UNTRUSTED_POOL_ID } from '../../../api/src/usage/operations.ts'

const standard = { id: 'portal-assistant', title: 'Assistant' }
const configured = { id: 'support-triage', title: 'Support triage' }
const org = { type: 'organization' as const, id: 'test_agents_org1' }
const personal = { type: 'user' as const, id: 'test_agents_standalone' }

test.describe('usageIdentityFor — the personal assistant bills the PERSON', () => {
  test("carries the person's own role, so their quota applies", () => {
    const identity = usageIdentityFor(standard, {
      owner: org,
      triggeredBy: { userId: 'u1', userName: 'Una' },
      triggeredByRole: 'user'
    })
    assert.equal(identity.role, 'user')
    // The whole point: 'admin' here would mean no per-profile quota applies.
    assert.notEqual(identity.role, 'admin')
  })

  test('attributes spend to the person, not to the agent', () => {
    const identity = usageIdentityFor(standard, {
      owner: org,
      triggeredBy: { userId: 'u1', userName: 'Una' },
      triggeredByRole: 'contrib'
    })
    assert.equal(identity.trackPerUser, true)
    assert.equal(identity.usageUserId, 'u1')
    assert.equal(identity.usageUserName, 'Una')
    // The regression, stated as the assertion that would have caught it.
    assert.notEqual(identity.usageUserId, 'autonomous-agent:portal-assistant')
  })

  test('an untrusted role joins the shared pool', () => {
    // Otherwise external traffic could consume the whole account budget, which is exactly what the
    // pool cap exists to prevent.
    const identity = usageIdentityFor(standard, { owner: org, triggeredBy: { userId: 'u2' }, triggeredByRole: 'external' })
    assert.equal(identity.isUntrusted, true)
    assert.equal(identity.poolId, UNTRUSTED_POOL_ID)
  })

  test('a trusted role joins no pool', () => {
    const identity = usageIdentityFor(standard, { owner: org, triggeredBy: { userId: 'u1' }, triggeredByRole: 'admin' })
    assert.equal(identity.isUntrusted, false)
    assert.equal(identity.poolId, undefined)
  })

  test("a personal account's owner is not tracked per user", () => {
    // The account's own totals already say what they spent.
    const identity = usageIdentityFor(standard, { owner: personal, triggeredBy: { userId: 'test_agents_standalone' }, triggeredByRole: 'admin' })
    assert.equal(identity.trackPerUser, false)
    assert.equal(identity.usageUserId, undefined)
  })

  test('anyone else on a personal account is tracked per user, so their own quota applies', () => {
    // As on a request (authenticatedUsageIdentity). Untracked, an external person's quota was checked
    // against the ACCOUNT's spend, and nothing they spent was attributed to them.
    const identity = usageIdentityFor(standard, { owner: personal, triggeredBy: { userId: 'someone-else', userName: 'Someone' }, triggeredByRole: 'external' })
    assert.equal(identity.trackPerUser, true)
    assert.equal(identity.usageUserId, 'someone-else')
    assert.equal(identity.usageUserName, 'Someone')
  })

  test('a missing role falls back to the LEAST privileged of the normal roles, not to admin', () => {
    // A run created before this field existed, or by a path that forgot it, must not thereby escape
    // its quota. Defaulting to 'admin' would turn an omission into unlimited spend.
    const identity = usageIdentityFor(standard, { owner: org, triggeredBy: { userId: 'u1' } })
    assert.notEqual(identity.role, 'admin')
    assert.equal(identity.role, 'user')
  })
})

test.describe('usageIdentityFor — a configured agent bills the AGENT', () => {
  test('is keyed per agent and held to the autonomous agent quota', () => {
    // A configured agent is an org-owned service identity with its own NHI, not a person: keying per
    // agent is what makes the histogram read as spend per agent, and its own line of the quotas bounds
    // each agent (it was billed as an admin, so unlimited by default).
    const identity = usageIdentityFor(configured, {
      owner: org,
      triggeredBy: { userId: 'u1', userName: 'Una' },
      triggeredByRole: 'user'
    })
    assert.equal(identity.role, 'autonomousAgent')
    assert.equal(identity.usageUserId, 'autonomous-agent:support-triage')
    assert.equal(identity.usageUserName, 'Support triage')
    assert.equal(identity.isUntrusted, false)
  })

  test("the instructing person's role does NOT change it", () => {
    // An agent's permissions come from its own identity; whoever asked does not change what it may
    // spend. This is the asymmetry with the personal assistant above, and the reason the two branches
    // cannot be collapsed back into one.
    const asUser = usageIdentityFor(configured, { owner: org, triggeredBy: { userId: 'u1' }, triggeredByRole: 'external' })
    assert.equal(asUser.role, 'autonomousAgent')
    const asAdmin = usageIdentityFor(configured, { owner: org, triggeredBy: { userId: 'u1' }, triggeredByRole: 'admin' })
    assert.equal(asAdmin.role, 'autonomousAgent')
    assert.equal(asUser.isUntrusted, false)
  })

  test('is tracked per user even on a personal account, because the key is the agent', () => {
    const identity = usageIdentityFor(configured, { owner: personal, triggeredByRole: 'admin' })
    assert.equal(identity.trackPerUser, true)
    assert.equal(identity.usageUserId, 'autonomous-agent:support-triage')
  })
})

test.describe('speakerIdentityFor — moderation judges the person who wrote', () => {
  const run = { owner: org, triggeredBy: { userId: 'out1', userName: 'Outsider' }, triggeredByRole: 'external' as const }

  test('a configured agent bills as itself, but its instructor is the speaker, with their own role', () => {
    const speaker = speakerIdentityFor(configured, run, usageIdentityFor(configured, run))
    assert.equal(speaker.role, 'external')
    assert.equal(speaker.usageUserId, 'out1')
    assert.equal(speaker.isUntrusted, true, 'an outsider can be struck')
  })

  test('the personal assistant already bills as the person, who is the speaker', () => {
    const billing = usageIdentityFor(standard, run)
    assert.equal(speakerIdentityFor(standard, run, billing), billing)
  })
})
