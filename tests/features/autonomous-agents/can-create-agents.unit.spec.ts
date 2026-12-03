import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { canCreateAgents } from '../../../ui/src/utils/can-create-agents.ts'

const base = { accountType: 'organization', isAdmin: true, adminMode: false, requireAdminMode: false }

test.describe('canCreateAgents', () => {
  test('an organization admin may create once the rollout gate is off', () => {
    assert.equal(canCreateAgents(base), true)
  })
  test('the rollout gate asks for admin mode', () => {
    assert.equal(canCreateAgents({ ...base, requireAdminMode: true }), false)
    assert.equal(canCreateAgents({ ...base, requireAdminMode: true, adminMode: true }), true)
  })
  test('a non-admin never may', () => {
    assert.equal(canCreateAgents({ ...base, isAdmin: false, adminMode: true }), false)
  })
  test('a personal account never offers creation', () => {
    assert.equal(canCreateAgents({ ...base, accountType: 'user', adminMode: true }), false)
    assert.equal(canCreateAgents({ ...base, accountType: undefined }), false)
  })
})
