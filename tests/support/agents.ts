/**
 * An autonomous agent on organization test_agents_org1 with a REAL identity, as a spec needs one to run it.
 *
 * Every agent with an identity calls data-fair's built-in server as itself, so its identity must get a
 * token: the placeholder of `/api/test-env/enrol-autonomous-agent` cannot. A real one's subject names its
 * agent (`autonomous-agent:<id>`, tests/support/sd-fixtures.ts), so the id is not free: two slots, for
 * the two fixture identities of test_agents_org1. A test needing two agents at once takes both.
 */
import { superAdmin } from './axios.ts'
import { STAND_IN_PLATFORM_MCP_URL } from './platform-mcp.ts'

const SLOTS = {
  'test-fixture': 'test_agents_org1_agent_nhi',
  // its identity also holds the maximum scopes ["datasets:read"]
  'test-scoped-fixture': 'test_agents_org1_scoped_agent_nhi'
} as const
export type AgentSlot = keyof typeof SLOTS

/** `platformMcpUrl`: the built-in server, the dev stand-in by default (a spec's own fixture serves one too, at /platform/mcp). */
export const createEnrolledAgent = async (autonomousAgent: Record<string, unknown>, slot: AgentSlot = 'test-fixture', platformMcpUrl: string = STAND_IN_PLATFORM_MCP_URL): Promise<any> => {
  const admin = await superAdmin
  const home = `http://${process.env.DEV_HOST}:${process.env.NGINX_PORT}`
  return (await admin.post('/api/test-env/autonomous-agent', {
    id: slot,
    owner: { type: 'organization', id: 'test_agents_org1' },
    clientId: SLOTS[slot],
    siteUrl: home,
    issuer: `${home}/agents/api/nhi`,
    platformMcpUrl,
    autonomousAgent
  })).data
}
