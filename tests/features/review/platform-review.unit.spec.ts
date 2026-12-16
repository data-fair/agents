/**
 * stateless unit tests for the superadmin's population: the conversations of every account, where the
 * person's consent is the only gate on the personal assistant's threads (the org setting is not read).
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { PERSONAL_AGENT_IDS } from '../../../shared/agent-audit.ts'
import { platformReviewFilter } from '../../../api/src/review/reviewable.ts'

const cutoff = '2026-01-01T00:00:00.000Z'
const agentBranch = { agentId: { $nin: PERSONAL_AGENT_IDS } }
const personalBranch = { agentId: { $in: PERSONAL_AGENT_IDS }, consentedToReview: true, lastMessageAt: { $gte: cutoff } }

test.describe('platform review filter', () => {
  test('every account: audited threads, and consented personal-assistant ones inside the window, never anonymous', () => {
    const filter = platformReviewFilter({ cutoff }) as any
    assert.equal('owner.type' in filter, false)
    assert.equal('owner.id' in filter, false)
    assert.deepEqual(filter.anonymous, { $ne: true })
    assert.deepEqual(filter.$or, [agentBranch, personalBranch])
  })

  test('narrowed to one account', () => {
    const filter = platformReviewFilter({ cutoff, owner: { type: 'organization', id: 'o1' } }) as any
    assert.equal(filter['owner.type'], 'organization')
    assert.equal(filter['owner.id'], 'o1')
  })

  test('narrowed to one kind of agent', () => {
    assert.deepEqual((platformReviewFilter({ cutoff, kind: 'agent' }) as any).$or, [agentBranch])
    assert.deepEqual((platformReviewFilter({ cutoff, kind: 'personal' }) as any).$or, [personalBranch])
  })

  test('narrowed to a user, by exact id or by a name with its regex characters escaped', () => {
    const filter = platformReviewFilter({ cutoff, user: 'a.b(' }) as any
    assert.deepEqual(filter.$and, [{ $or: [{ userId: 'a.b(' }, { userName: { $regex: 'a\\.b\\(', $options: 'i' } }] }])
    assert.equal('$and' in (platformReviewFilter({ cutoff, user: '  ' }) as any), false)
  })
})
