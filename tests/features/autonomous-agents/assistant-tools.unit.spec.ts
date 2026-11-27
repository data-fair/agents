/**
 * stateless unit tests for the tools the personal assistants are offered: MCP reads only.
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { tool, jsonSchema } from 'ai'
import { assistantReadOnlyTools, isFormEditorTool } from '../../../api/src/conversations/approval-policy.ts'

const t = () => tool({ description: 'x', inputSchema: jsonSchema({ type: 'object', properties: {} }), execute: async () => 'ok' })

test.describe('assistantReadOnlyTools', () => {
  const tools = {
    read: { tool: t(), server: 's', annotations: { readOnlyHint: true } },
    write: { tool: t(), server: 's', annotations: { readOnlyHint: false } },
    both: { tool: t(), server: 's', annotations: { readOnlyHint: true, destructiveHint: true } },
    plain: { tool: t(), server: 's' },
    form_getData: { tool: t(), server: 's', annotations: { readOnlyHint: true } }
  }

  test('keeps reads only, never adds an approval card', () => {
    const kept = assistantReadOnlyTools(tools)
    assert.deepEqual(Object.keys(kept), ['read'])
    assert.equal(kept.read.tool.needsApproval, undefined)
  })

  test('isFormEditorTool', () => {
    assert.equal(isFormEditorTool('form_getData'), true)
    assert.equal(isFormEditorTool('read'), false)
  })
})
