/**
 * stateful API tests: the personal assistants read the platform through data-fair's MCP, as the person — their
 * own session, never another token. The back-office assistant reads the platform server (`/mcp`), the portal
 * assistant the datasets server beside it (`/datasets/mcp`), read-only both: a write the server lists is not offered.
 *
 * Each account's assistants are pointed at the dev stand-in (`/platform/` of the mcp process, and its
 * `/platform/datasets/`) through the test seam, so what they gather does not depend on the deployment's server.
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { axiosAuth, superAdmin, clean, directoryUrl, getAnonymousActionToken } from '../../support/axios.ts'
import { putMockSettings, mockModelRef } from '../../support/settings.ts'
import { apiLogs } from '../../support/api-logs.ts'
import { openAgentSession, type AgentSessionClient } from '../../../dev/agent-session-client.ts'
import { STAND_IN_PLATFORM_MCP_URL } from '../../support/platform-mcp.ts'
import { createSite, deleteSite, portalHost } from '../../support/sites.ts'
import { assertGlobalMcpConfig, assistantBuiltInServer, datasetsMcpUrl } from '../../../api/src/mcp-servers/operations.ts'

const admin = await superAdmin
const orgAdmin = await axiosAuth('test_agents_org1_admin', { org: 'test_agents_org1' })

const ORG = { type: 'organization', id: 'test_agents_org1' } as const
const VISITED = { type: 'user', id: 'test_agents_standalone' } as const
const PORTAL = portalHost('test1-assistant-portal')
const PAGE_TOOL = { name: 'select_row', description: 'selects a row', inputSchema: { type: 'object' } }

const cookieOf = async (ax: any) => await ax.cookieJar.getCookieString(directoryUrl)
const pointAssistantsAt = async (owner: { type: string, id: string }, platformMcpUrl: string) =>
  await admin.post('/api/test-env/personal-assistants', { owner, platformMcpUrl })

test.describe('The personal assistants\' built-in servers', () => {
  const sockets: AgentSessionClient[] = []
  test.afterEach(() => { for (const socket of sockets.splice(0)) socket.close() })

  /** One turn on a fresh thread: the frames up to `turn-end`, and the conversation it created. */
  const turn = async (socket: AgentSessionClient, hello: Record<string, unknown>, content: string) => {
    sockets.push(socket)
    socket.send({ type: 'hello', tools: [PAGE_TOOL], ...hello })
    assert.equal((await socket.next(10_000)).type, 'attached')
    socket.send({ type: 'prompt', content })
    const frames: any[] = []
    for (let i = 0; i < 1000; i++) {
      const frame = await socket.next(20_000)
      frames.push(frame)
      if (frame.type === 'error') assert.fail(`unexpected error frame: ${frame.message}`)
      if (frame.type === 'turn-end') return { frames, end: frame, conversationId: socket.conversationId()! }
    }
    assert.fail('the turn never ended')
  }
  const offered = async (conversationId: string) => {
    const runs = (await orgAdmin.get(`/api/conversations/organization/test_agents_org1/${conversationId}/runs`)).data.results as any[]
    return { run: runs[0], call: runs[0].calls.find((c: any) => c.modelRole === 'assistant') }
  }
  /** The settled part of a tool call, as the turn's last assistant message frame carries it. */
  const toolPart = (frames: any[], toolName: string) => frames
    .filter(f => f.type === 'message' && f.role === 'assistant')
    .flatMap(f => f.parts ?? [])
    .reverse()
    .find((p: any) => p.type === 'dynamic-tool' && p.toolName === toolName && p.state !== 'input-available' && p.state !== 'input-streaming')

  test.describe('back office', () => {
    test.beforeEach(async () => {
      await clean()
      await putMockSettings(admin, 'organization/test_agents_org1')
    })

    test('reads the platform server as the person, its reads only', async () => {
      await pointAssistantsAt(ORG, STAND_IN_PLATFORM_MCP_URL)
      const { frames, end, conversationId } = await turn(await openAgentSession(await cookieOf(orgAdmin)),
        { account: ORG, agentId: 'back-office-assistant' }, 'call tool platform_list_road_closures {"district":"city-center"}')
      assert.equal(end.stopReason, 'completed', JSON.stringify(end))
      const part = toolPart(frames, 'platform_list_road_closures')
      assert.equal(part?.state, 'output-available', JSON.stringify(part))
      assert.match(JSON.stringify(part.output), /Rue de la Paix/)

      const { call } = await offered(conversationId)
      const builtIn = Object.entries(call.toolSources).filter(([, source]: any) => source.server === 'data-fair').map(([name]) => name).sort()
      // the stand-in also lists platform_set_note, a write: never offered to the assistant
      assert.deepEqual(builtIn, ['platform_closure_stats', 'platform_export_closures', 'platform_export_my_profile', 'platform_list_road_closures'])
      assert.deepEqual(call.toolSources.platform_list_road_closures, { kind: 'platform', server: 'data-fair' })
      assert.deepEqual(call.toolSources.select_row, { kind: 'page' })
    })

    test('its server\'s guidance is cut to its reads: a section and a skill naming only a write are left out', async () => {
      await pointAssistantsAt(ORG, STAND_IN_PLATFORM_MCP_URL)
      const { conversationId } = await turn(await openAgentSession(await cookieOf(orgAdmin)),
        { account: ORG, agentId: 'back-office-assistant' }, 'hello')
      const { run } = await offered(conversationId)
      // the stand-in's instructions and skills about its reads stay
      assert.match(run.systemPrompt, /Road closures: always give the district/)
      assert.match(run.systemPrompt, /skill:\/\/platform\/closures\/SKILL\.md/)
      // its Notes section and notes skill name platform_set_note only, a write the assistant is not offered
      assert.doesNotMatch(run.systemPrompt, /## Notes|platform_set_note/)
      assert.doesNotMatch(run.systemPrompt, /skill:\/\/platform\/notes\//)
    })

    test('an unreachable built-in server is skipped: the turn answers with the page\'s tools', async () => {
      await pointAssistantsAt(ORG, 'http://localhost:1/platform/mcp')
      const warnings = () => apiLogs(2000).match(/could not reach its built-in MCP server "data-fair"/g)?.length ?? 0
      const before = warnings()
      const { end, conversationId } = await turn(await openAgentSession(await cookieOf(orgAdmin)),
        { account: ORG, agentId: 'back-office-assistant' }, 'hello')
      assert.equal(end.stopReason, 'completed', JSON.stringify(end))
      const { run, call } = await offered(conversationId)
      assert.equal(run.status, 'done')
      assert.deepEqual(call.toolSources.select_row, { kind: 'page' })
      assert.deepEqual(Object.values(call.toolSources).filter((source: any) => source.kind === 'platform'), [])
      // the skipped server, named to the operators
      assert.equal(warnings(), before + 1)
    })
  })

  test.describe('portal', () => {
    // the datasets server reads a portal's catalog: the assistant gets it on a portal (a site simple-directory
    // knows, not the main one), never on the back office or a page of the main site
    let siteId: string
    test.beforeAll(async () => { siteId = await createSite(PORTAL, { type: 'organization', id: 'test_agents_org1', name: 'Test 1' }) })
    test.afterAll(async () => { await deleteSite(siteId) })
    test.beforeEach(async () => {
      await clean()
      await putMockSettings(admin, 'user/test_agents_standalone', {
        models: [{ model: mockModelRef, usage: ['assistant'], inputPricePerMillion: 1, outputPricePerMillion: 1 }],
        quotas: { anonymous: { unlimited: false, monthlyLimit: 100_000 } }
      })
    })

    test('an anonymous visitor\'s assistant reads the datasets server, with no session', async () => {
      await pointAssistantsAt(VISITED, STAND_IN_PLATFORM_MCP_URL)
      const { frames, end } = await turn(await openAgentSession(undefined, PORTAL),
        { account: VISITED, agentId: 'portal-assistant', anonymousToken: await getAnonymousActionToken() }, 'call tool datasets_whoami {}')
      assert.equal(end.stopReason, 'completed', JSON.stringify(end))
      const part = toolPart(frames, 'datasets_whoami')
      assert.equal(part?.state, 'output-available', JSON.stringify(frames.filter(f => f.type === 'message')))
      // the call reached the stand-in on the visitor's site, carrying no session
      const seen = JSON.parse(String(part.output).match(/\{.*\}/s)![0])
      assert.equal(seen.userId, null)
      assert.equal(seen.forwardedHost, PORTAL)
    })

    test('the portal assistant is offered the datasets server\'s tools, recorded as data-fair-datasets', async () => {
      // a signed-in person's run, readable by them, says which server the tools came from
      const user = await axiosAuth('test_agents_standalone')
      await pointAssistantsAt(VISITED, STAND_IN_PLATFORM_MCP_URL)
      const { end, conversationId } = await turn(await openAgentSession(await cookieOf(user), PORTAL),
        { account: VISITED, agentId: 'portal-assistant' }, 'hello')
      assert.equal(end.stopReason, 'completed', JSON.stringify(end))
      const runs = (await user.get(`/api/conversations/user/test_agents_standalone/${conversationId}/runs`)).data.results as any[]
      const call = runs[0].calls.find((c: any) => c.modelRole === 'assistant')
      const builtIn = Object.entries(call.toolSources).filter(([, source]: any) => source.kind === 'platform')
      assert.deepEqual(builtIn.map(([name]) => name).sort(), ['datasets_closure_stats', 'datasets_list_road_closures', 'datasets_whoami', 'describe_dataset'])
      for (const [, source] of builtIn) assert.deepEqual(source, { kind: 'platform', server: 'data-fair-datasets' })
    })

    test('off a portal (a page of the main site), it has no datasets server: the page\'s tools are its data tools', async () => {
      const user = await axiosAuth('test_agents_standalone')
      await pointAssistantsAt(VISITED, STAND_IN_PLATFORM_MCP_URL)
      const pageTools = [PAGE_TOOL, { name: 'describe_dataset', description: 'the page\'s own dataset' }]
      const { end, conversationId } = await turn(await openAgentSession(await cookieOf(user)),
        { account: VISITED, agentId: 'portal-assistant', tools: pageTools }, 'hello')
      assert.equal(end.stopReason, 'completed', JSON.stringify(end))
      const runs = (await user.get(`/api/conversations/user/test_agents_standalone/${conversationId}/runs`)).data.results as any[]
      const call = runs[0].calls.find((c: any) => c.modelRole === 'assistant')
      assert.deepEqual(Object.entries(call.toolSources).filter(([, source]: any) => source.kind === 'platform'), [])
      assert.deepEqual(call.toolSources.select_row, { kind: 'page' })
      // nothing supersedes the page's own describe_dataset there
      assert.deepEqual(call.toolSources.describe_dataset, { kind: 'page' })
    })

    test('a page tool that duplicates an MCP read is dropped, the MCP one answers; another page tool still shadows', async () => {
      const user = await axiosAuth('test_agents_standalone')
      await pointAssistantsAt(VISITED, STAND_IN_PLATFORM_MCP_URL)
      const socket = await openAgentSession(await cookieOf(user), PORTAL)
      const pageTools = [{ name: 'describe_dataset', description: 'the page\'s copy' }, { name: 'datasets_whoami', description: 'the page\'s own' }]
      const { frames, end, conversationId } = await turn(socket, { account: VISITED, agentId: 'portal-assistant', tools: pageTools }, 'call tool describe_dataset {}')
      assert.equal(end.stopReason, 'completed', JSON.stringify(end))
      // answered by the datasets server: the page was never asked
      assert.equal(frames.some(f => f.type === 'tool-call'), false)
      const part = toolPart(frames, 'describe_dataset')
      assert.equal(part?.state, 'output-available', JSON.stringify(part))
      assert.match(JSON.stringify(part.output), /the datasets server describes the dataset/)
      const runs = (await user.get(`/api/conversations/user/test_agents_standalone/${conversationId}/runs`)).data.results as any[]
      const call = runs[0].calls.find((c: any) => c.modelRole === 'assistant')
      assert.deepEqual(call.toolSources.describe_dataset, { kind: 'platform', server: 'data-fair-datasets' })
      assert.deepEqual(call.toolSources.datasets_whoami, { kind: 'page' })
    })
  })

  test('the built-in servers, by assistant', () => {
    assert.equal(datasetsMcpUrl('http://h/mcp-server/mcp'), 'http://h/mcp-server/datasets/mcp')
    assert.equal(datasetsMcpUrl('http://localhost:5/platform/mcp'), 'http://localhost:5/platform/datasets/mcp')
    assert.deepEqual(assistantBuiltInServer('back-office-assistant', 'http://h/mcp', false), { id: 'data-fair', name: 'Data Fair', url: 'http://h/mcp', auth: 'nhi-session' })
    assert.deepEqual(assistantBuiltInServer('portal-assistant', 'http://h/mcp', true), { id: 'data-fair-datasets', name: 'Data Fair datasets', url: 'http://h/datasets/mcp', auth: 'nhi-session' })
    // off a portal the datasets server has no catalog to read
    assert.equal(assistantBuiltInServer('portal-assistant', 'http://h/mcp', false), undefined)
    assert.equal(assistantBuiltInServer('portal-assistant', undefined, true), undefined)
    assert.equal(assistantBuiltInServer('some-agent', 'http://h/mcp', true), undefined)
  })

  test('data-fair-datasets cannot be a catalog entry', () => {
    assert.throws(() => assertGlobalMcpConfig([{ id: 'data-fair-datasets', name: 'x', url: 'http://h/mcp', auth: 'none' }]), /built-in server/)
  })
})
