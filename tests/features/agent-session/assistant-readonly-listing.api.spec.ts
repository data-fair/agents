/**
 * The read-only listing, against the deployment's real MCP server: every tool the back-office assistant is
 * offered by data-fair's platform server must be a read. A GET/HEAD operation of the platform document is one by
 * construction (openapi-mcp derives `readOnlyHint` from the method); any other tool reaching the assistant does
 * so because a service declared it read-only (`x-agent.annotations`) — a person reviews each such override
 * here, so a write marked read-only by mistake fails the build rather than reaching an assistant.
 *
 * Needs the deployment's mcp (PRIVATE_MCP_URL, not the dev stand-in) and the demo accounts of that stack
 * (test_demo_dev, whose organization owns data on every service): skipped otherwise, with the reason.
 */
import { test } from 'playwright/test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { axiosAuth as _axiosAuth } from '@data-fair/lib-node/axios-auth.js'
import { privateHttpAgent, privateHttpsAgent } from '@data-fair/lib-node/http-agents.js'
import { baseURL, proxyHeaders } from '../../support/axios.ts'
import { STAND_IN_PLATFORM_MCP_URL } from '../../support/platform-mcp.ts'
import { assistantReadOnlyTools } from '../../../api/src/conversations/approval-policy.ts'
import { assistantBuiltInServer, callHeaders } from '../../../api/src/mcp-servers/operations.ts'

/**
 * The tools a service declared read-only although their operation is not a GET/HEAD, or that no operation of the
 * platform document describes, each reviewed: lists, describes, a remote catalog's browse, the two preview
 * renders (POSTs that render and screenshot), and the geocoder.
 */
const REVIEWED_READONLY_OVERRIDES = new Set([
  // data-fair
  'datafair_list_publication_sites',
  'datafair_preview_application',
  // portals
  'portals_preview_portal_page',
  // catalogs
  'catalogs_list_catalogs',
  'catalogs_describe_catalog',
  'catalogs_browse_remote_resources',
  'catalogs_describe_catalog_plugin',
  'catalogs_list_imports',
  'catalogs_describe_import',
  'catalogs_list_publications',
  'catalogs_describe_publication',
  // processings
  'processings_list_processings',
  'processings_describe_processing',
  'processings_list_runs',
  'processings_describe_run',
  // registry
  'registry_search_artefacts',
  'registry_get_artefact',
  // data-fair's geocoder, no operation of the platform document
  'geocode_address'
])

const site = `http://${process.env.DEV_HOST}:${process.env.NGINX_PORT}`
const deploymentMcp = process.env.PRIVATE_MCP_URL

/** The tool names of the platform document's GET/HEAD operations (`x-agent.name`, of each tool when it lists several). */
const readOperations = async (): Promise<Set<string>> => {
  const doc = await (await fetch(`${site}/data-fair/api/v1/platform/api-docs.json`)).json() as any
  const names = new Set<string>()
  for (const operations of Object.values(doc.paths ?? {}) as any[]) {
    for (const [method, operation] of Object.entries(operations ?? {}) as [string, any][]) {
      if (method !== 'get' && method !== 'head') continue
      // one tool, or several (`x-agent` as an array: one operation, several purposes)
      for (const agent of [operation?.['x-agent'] ?? []].flat()) if (agent?.name) names.add(agent.name)
    }
  }
  return names
}

test.describe('The back-office assistant\'s read-only listing', () => {
  test('every tool of data-fair\'s server it is offered is a GET/HEAD operation or a reviewed override', async () => {
    test.skip(!deploymentMcp || deploymentMcp === STAND_IN_PLATFORM_MCP_URL, 'needs the deployment\'s mcp: PRIVATE_MCP_URL is unset or the dev stand-in')
    const reads = await readOperations().catch(() => undefined)
    test.skip(!reads?.size, 'needs data-fair\'s platform document on the site')
    const person = await _axiosAuth({
      email: 'test_demo_dev@example.org',
      password: 'passwd',
      axiosOpts: { baseURL, headers: proxyHeaders, httpAgent: privateHttpAgent, httpsAgent: privateHttpsAgent },
      directoryUrl: `${site}/simple-directory`,
      globalCookies: true
    }).catch(() => undefined)
    test.skip(!person, 'needs the demo accounts: load the demo world')
    const cookie = await (person as any).cookieJar.getCookieString(`${site}/simple-directory`)

    // the assistant's own server, called as its turn calls it: on the person's site, with their session
    const server = assistantBuiltInServer('back-office-assistant', deploymentMcp)!
    const transport = new StreamableHTTPClientTransport(new URL(server.url), {
      fetch: async (url, init) => {
        const headers = new Headers(init?.headers)
        for (const [name, value] of Object.entries(callHeaders(server, site, { cookie }))) headers.set(name, value)
        return await fetch(url, { ...init, headers })
      }
    })
    const client = new Client({ name: 'agents-readonly-listing-spec', version: '1.0.0' })
    await client.connect(transport)
    let listed
    try {
      listed = (await client.listTools()).tools
    } finally {
      await client.close()
    }
    assert.ok(listed.length > 0, 'the platform server listed no tool')
    const offered = Object.keys(assistantReadOnlyTools(Object.fromEntries(listed.map(t => [t.name, { annotations: t.annotations } as any]))))
    assert.ok(offered.length > 0, 'no read-only tool offered')

    const unreviewed = offered.filter(name => !reads!.has(name) && !REVIEWED_READONLY_OVERRIDES.has(name)).sort()
    assert.deepEqual(unreviewed, [], `new read-only override: review it, then add it here (${unreviewed.join(', ')})`)
  })
})
