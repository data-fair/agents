/**
 * stateless unit tests for what a new autonomous agent starts with
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { DEFAULT_APPROVAL_ROUTES } from '../../../shared/approval-policy.ts'
import { agentDefaults } from '../../../ui/src/utils/autonomous-agent-defaults.ts'

test.describe('autonomous agent defaults', () => {
  test('a minimal persona naming the agent, in each locale', () => {
    assert.ok(agentDefaults('fr', 'Mon agent').persona.startsWith('Tu es « Mon agent »'))
    assert.ok(agentDefaults('en', 'My agent').persona.startsWith('You are "My agent"'))
  })

  test('the default approval routes, as a copy', () => {
    const defaults = agentDefaults('en', 'T')
    assert.deepEqual(defaults.approvalRoutes, DEFAULT_APPROVAL_ROUTES)
    assert.notEqual(defaults.approvalRoutes, DEFAULT_APPROVAL_ROUTES)
  })

  test('no instructions: they are written once the agent exists', () => {
    assert.equal('instructions' in agentDefaults('fr', 'T'), false)
  })
})
