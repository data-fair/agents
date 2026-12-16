/**
 * stateless unit tests for reading a conversation id out of what a superadmin pastes: a bare id, or a link a
 * client sent (a review page, or a chat opened on the conversation).
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { conversationIdFromInput } from '../../../ui/src/review/conversation-id.ts'

test.describe('conversation id from a pasted input', () => {
  test('a bare id', () => {
    assert.equal(conversationIdFromInput('abc123'), 'abc123')
    assert.equal(conversationIdFromInput('  abc123 '), 'abc123')
  })

  test('a review link', () => {
    assert.equal(conversationIdFromInput('https://x/agents/admin/organization/o/review/abc123'), 'abc123')
    assert.equal(conversationIdFromInput('https://x/data-fair/agents-activity/review/abc123?a=1'), 'abc123')
  })

  test('a chat link naming the conversation', () => {
    assert.equal(conversationIdFromInput('https://x/agents/user/u/chat?conversationId=abc123'), 'abc123')
  })

  test('nothing usable', () => {
    assert.equal(conversationIdFromInput('  '), undefined)
    assert.equal(conversationIdFromInput('https://x/agents/user/u/chat'), undefined)
  })
})
