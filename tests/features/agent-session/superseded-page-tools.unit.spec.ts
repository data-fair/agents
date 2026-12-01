/**
 * stateless unit tests: the page tools and skills that duplicate a read of data-fair's MCP are dropped from what a
 * page declares, so each read the personal assistants make has one implementation (the MCP one).
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { withoutSuperseded, SUPERSEDED_PAGE_TOOLS, SUPERSEDED_PAGE_SKILLS } from '../../../api/src/agent-session/superseded-page-tools.ts'
import { createAgentSession } from '../../../api/src/agent-session/session.ts'

const tool = (name: string) => ({ name, description: `the ${name} tool` })
const skill = (name: string) => ({ name, description: 'd', uri: `skill://${name}/SKILL.md`, body: 'b' })

test.describe('Superseded page tools', () => {
  test('withoutSuperseded drops the MCP reads and keeps the page itself', () => {
    const { tools } = withoutSuperseded(['list_datasets', 'geocode_address', 'list_catalog_items', 'navigate', 'read_dataset_changes', 'list_news'].map(tool), [])
    assert.deepEqual(tools.map(t => t.name), ['navigate', 'read_dataset_changes', 'list_news'])
  })

  test('the dataset query skill goes with its tools, the page\'s own skills stay', () => {
    const { skills } = withoutSuperseded([], [skill('query-dataset-data'), skill('write-dataset-summary')])
    assert.deepEqual(skills.map(s => s.name), ['write-dataset-summary'])
    assert.ok(SUPERSEDED_PAGE_SKILLS.has('query-dataset-data'))
  })

  test('the reads of the page\'s unsaved state, and the portal\'s own content, are not superseded', () => {
    for (const name of ['read_dataset_info', 'read_dataset_metadata', 'get_sample_data', 'read_column_values', 'get_application_config_draft', 'list_applications', 'list_news', 'list_pages', 'browse_remote_resources']) {
      assert.equal(SUPERSEDED_PAGE_TOOLS.has(name), false, name)
    }
  })

  test('a session reports the page\'s tools without the superseded ones, at every declaration', () => {
    const session = createAgentSession({ send: () => {} })
    session.handle({ type: 'hello', tools: [tool('search_data'), tool('select_row')], skills: [skill('query-dataset-data')] })
    assert.deepEqual(session.tools().map(t => t.name), ['select_row'])
    assert.deepEqual(session.skills(), [])
    session.handle({ type: 'tools-changed', tools: [tool('describe_dataset'), tool('navigate')] })
    assert.deepEqual(session.tools().map(t => t.name), ['navigate'])
    // a later declaration of the same name is filtered too
    session.handle({ type: 'tools-changed', tools: [tool('navigate'), tool('describe_dataset')], skills: [skill('query-dataset-data'), skill('fill-form')] })
    assert.deepEqual(session.tools().map(t => t.name), ['navigate'])
    assert.deepEqual(session.skills().map(s => s.name), ['fill-form'])
  })

  test('a superseded tool is not callable on the page', async () => {
    const session = createAgentSession({ send: () => {} })
    session.handle({ type: 'hello', tools: [tool('describe_dataset')] })
    await assert.rejects(session.callBrowserTool('describe_dataset', {}), /does not offer a tool named describe_dataset/)
  })

  test('a turn reading no built-in server keeps the page\'s reads, and the next one drops them again', () => {
    const session = createAgentSession({ send: () => {} })
    session.handle({ type: 'hello', tools: [tool('describe_dataset'), tool('navigate')], skills: [skill('query-dataset-data')] })
    session.keepPageReads(true)
    assert.deepEqual(session.tools().map(t => t.name), ['describe_dataset', 'navigate'])
    assert.deepEqual(session.skills().map(s => s.name), ['query-dataset-data'])
    session.keepPageReads(false)
    assert.deepEqual(session.tools().map(t => t.name), ['navigate'])
  })
})
