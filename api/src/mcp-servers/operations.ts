/**
 * operations.ts contains pure stateless functions
 * should not reference #mongo, #config, store state in memory or import anything else than other operations.ts
 */

import { createHash } from 'node:crypto'
import { normalizeHttpUrl } from '../web/operations.ts'
import { forwardedSiteHeaders } from '../sites/operations.ts'
import { MCP_CODE_OUTPUT_SCHEMA } from '../files/operations.ts'
import { PORTAL_ASSISTANT_ID, BACK_OFFICE_ASSISTANT_ID } from '@agents/shared/agent-audit'

/**
 * How the MCP client authenticates to a server:
 * - nhi-session: the site's credential is injected: the autonomous agent's bearer token, the person's cookie (stack services)
 * - none:        no credential (public or network-trusted endpoints)
 * - apiKey:      a static ops-owned header (third-party servers with their own auth)
 */
export type McpServerAuth = 'nhi-session' | 'none' | 'apiKey'

/** A catalog entry as configured by ops in the MCP_SERVERS env var. */
export interface GlobalMcpServer {
  id: string
  name: string
  description?: string
  url: string
  auth: McpServerAuth
  /** only with auth: 'apiKey' */
  apiKeyHeader?: string
  /** only with auth: 'apiKey' — a deployment secret, never returned by the API */
  apiKey?: string
}

/** The same entry as exposed to org admins: identical minus the credential. */
export interface McpServerCatalogEntry {
  id: string
  name: string
  description?: string
  url: string
  auth: McpServerAuth
}

/**
 * Data-fair's MCP, built into every autonomous agent with an identity (`privateMcpUrl`): the stack's own API
 * surface for agents, as simple-directory and events are stack services, so not a catalog entry an agent
 * picks. What an agent may do there is its identity's scopes, and nothing else.
 */
export const PLATFORM_MCP_SERVER_ID = 'data-fair'

/** The built-in server as the call path takes it, or undefined when the deployment has none. */
export function platformMcpServer (url: string | undefined): GlobalMcpServer | undefined {
  return url ? { id: PLATFORM_MCP_SERVER_ID, name: 'Data Fair', url, auth: 'nhi-session' } : undefined
}

/**
 * Data-fair's datasets MCP, the portal assistant's built-in server: the site-scoped catalog of a portal, read
 * as the person (or anonymously, for a visitor). Beside the platform server, at `/datasets/mcp`.
 */
export const PLATFORM_DATASETS_MCP_SERVER_ID = 'data-fair-datasets'

/** The built-in servers' ids: none can be a catalog entry, and their tools are recorded as `platform`. */
export const isBuiltInServerId = (id: string | undefined): boolean => id === PLATFORM_MCP_SERVER_ID || id === PLATFORM_DATASETS_MCP_SERVER_ID

/** The datasets server's address beside the platform server's: the trailing `/mcp` becomes `/datasets/mcp`. */
export function datasetsMcpUrl (privateMcpUrl: string): string {
  const url = new URL(privateMcpUrl)
  url.pathname = url.pathname.replace(/\/mcp\/?$/, '') + '/datasets/mcp'
  return url.href
}

/**
 * A personal assistant's built-in server, read as the person through their own session (never another token):
 * the back-office assistant reads the platform server, the portal assistant the datasets server — on a portal
 * only (`onPortal`, sites/service.ts siteIsPortal): elsewhere (the back office, a page of the main site) that server
 * has no catalog to read, and the page's own tools are the assistant's data tools. Undefined without
 * `privateMcpUrl`, or for an id that is not a personal assistant's.
 */
export function assistantBuiltInServer (agentId: string, privateMcpUrl: string | undefined, onPortal: boolean): GlobalMcpServer | undefined {
  if (!privateMcpUrl) return undefined
  if (agentId === BACK_OFFICE_ASSISTANT_ID) return platformMcpServer(privateMcpUrl)
  if (agentId === PORTAL_ASSISTANT_ID && onPortal) return { id: PLATFORM_DATASETS_MCP_SERVER_ID, name: 'Data Fair datasets', url: datasetsMcpUrl(privateMcpUrl), auth: 'nhi-session' }
  return undefined
}

/**
 * Whether an agent gets the built-in server: the deployment has one and the agent an enrolled identity — never
 * without one, so never as the session of whoever instructs an unenrolled agent. The one rule its gathering
 * (executor, the tools route) and its credentials (nhi/service.ts agentSiteCredentials) both follow.
 */
export function getsPlatformServer (agent: { nhi?: { clientId?: string } }, privateMcpUrl: string | undefined): boolean {
  return !!privateMcpUrl && !!agent.nhi?.clientId
}

/** A reference to a catalog entry, from an autonomous agent or a personal assistant. */
export type McpServerRef = { serverId: string, toolFilter?: string[] }

/**
 * Fail-fast boot validation, mirroring assertGlobalAiConfig: a malformed catalog
 * crashes the process at startup rather than failing on the first autonomous agent
 * that references it.
 */
export function assertGlobalMcpConfig (servers: GlobalMcpServer[]): void {
  const ids = new Set<string>()
  for (const server of servers) {
    if (ids.has(server.id)) throw new Error(`invalid global MCP config: duplicate server id "${server.id}"`)
    if (isBuiltInServerId(server.id)) throw new Error(`invalid global MCP config: server id "${server.id}" is a data-fair built-in server, configured by privateMcpUrl`)
    ids.add(server.id)

    let url: URL
    try {
      url = new URL(server.url)
    } catch {
      throw new Error(`invalid global MCP config: server "${server.id}" has an invalid url "${server.url}"`)
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error(`invalid global MCP config: server "${server.id}" url must be http(s), got "${url.protocol}"`)
    }

    if (server.auth === 'apiKey') {
      if (!server.apiKeyHeader) throw new Error(`invalid global MCP config: server "${server.id}" with auth "apiKey" requires apiKeyHeader`)
      if (!server.apiKey) throw new Error(`invalid global MCP config: server "${server.id}" with auth "apiKey" requires apiKey`)
    } else if (server.apiKey || server.apiKeyHeader) {
      // A credential on a server that will never send one is a configuration mistake
      // worth naming at boot: the operator believes the endpoint is authenticated.
      throw new Error(`invalid global MCP config: server "${server.id}" with auth "${server.auth}" must not carry apiKey/apiKeyHeader`)
    }
  }
}

/**
 * Fail-fast boot validation of `personalAssistants`: an assistant naming a server the catalog does not
 * have is a typo that would otherwise surface as a 400 on someone's first message.
 */
export function assertPersonalAssistantsConfig (
  assistants: Record<string, { mcpServers?: McpServerRef[] } | undefined>,
  servers: Array<Pick<GlobalMcpServer, 'id'>>
): void {
  for (const [name, assistant] of Object.entries(assistants)) {
    for (const ref of assistant?.mcpServers ?? []) {
      if (!servers.some(server => server.id === ref.serverId)) {
        throw new Error(`invalid personalAssistants config: personal assistant "${name}" references unknown MCP server "${ref.serverId}"`)
      }
    }
  }
}

/** Strip the credential. The only shape the API is allowed to return. */
export function listMcpServerCatalog (servers: GlobalMcpServer[]): McpServerCatalogEntry[] {
  return servers.map(server => ({
    id: server.id,
    name: server.name,
    url: server.url,
    auth: server.auth,
    ...(server.description ? { description: server.description } : {})
  }))
}

/** The referenced server ids that have no catalog entry, for write-time validation. */
export function unknownMcpServerIds (servers: GlobalMcpServer[], refs: { serverId: string }[]): string[] {
  const known = new Set(servers.map(s => s.id))
  return refs.map(ref => ref.serverId).filter(id => !known.has(id))
}

/** What a call carries on a site: the person's cookie (a personal assistant), or the agent's bearer token. */
export type SiteCredential = { cookie: string } | { bearer: string }

/** The one place a credential becomes headers. */
export function credentialHeaders (credential: SiteCredential | undefined): { cookie: string } | { authorization: string } | Record<string, never> {
  if (!credential) return {}
  return 'cookie' in credential ? { cookie: credential.cookie } : { authorization: `Bearer ${credential.bearer}` }
}

/**
 * Where a turn's calls act, and with which credential (see SiteCredentials users in ./client.ts).
 * A configured agent's comes from its account sites (nhi/service.ts), the personal assistant's from
 * personSiteCredentials.
 */
export interface SiteCredentials {
  /** The site a call acts on when it names no portal; undefined: no site (calls carry no x-forwarded-host and no cookie). */
  homeSite?: string
  /** The IP of the person a chat turn acts for, forwarded to site-bound servers; undefined on a task run (nobody's address). */
  clientIp?: string
  /**
   * How the turn acts on its home site: as itself (`account`, one of its account's sites), anonymously
   * because that site is outside its account (`anonymous`), or anonymously because its account's sites
   * could not be listed (`unconfirmed`: the site is not known to be foreign). The system prompt says so.
   */
  home: 'account' | 'anonymous' | 'unconfirmed'
  /** The credential to send to a site, or undefined to call it anonymously. Rejects when an account site's token request fails. */
  credentialFor: (siteUrl: string) => Promise<SiteCredential | undefined>
  /**
   * Who asks, for the tool-listing cache: what a site-bound server lists may depend on it. Stable for as
   * long as the identity is (an agent's id; a hash of the person's session), never the credential itself.
   */
  listingIdentity: string
}

/**
 * The personal assistant acts as the person, through the cookie of their socket — which is valid on
 * the site they opened it on, and nowhere else: sessions are host-only.
 */
export function personSiteCredentials (socketSite: string | undefined, cookie: string | undefined, clientIp?: string): SiteCredentials {
  return {
    homeSite: socketSite,
    clientIp,
    home: 'account',
    credentialFor: async site => site === socketSite && cookie ? { cookie } : undefined,
    listingIdentity: cookie ? `person:${createHash('sha256').update(cookie).digest('hex')}` : 'anonymous'
  }
}

/**
 * The headers of one call. A site-bound entry (`nhi-session`: a stack service) is told which site it
 * acts on, and carries the credential of THAT site when there is one — absent, it is called anonymously,
 * which is what acting outside the account means. A credential never travels without its site.
 */
export function callHeaders (server: GlobalMcpServer, siteUrl: string | undefined, credential: SiteCredential | undefined, clientIp?: string): Record<string, string> {
  if (server.auth === 'nhi-session') {
    if (!siteUrl) return {}
    return {
      ...forwardedSiteHeaders(siteUrl),
      ...credentialHeaders(credential),
      // whoever the call is for, so the stack limits that person as if they called it directly
      ...(clientIp ? { 'x-forwarded-for': clientIp } : {})
    }
  }
  if (server.auth === 'apiKey') {
    if (!server.apiKeyHeader || !server.apiKey) throw new Error(`MCP server "${server.id}" is missing its apiKey configuration`)
    return { [server.apiKeyHeader]: server.apiKey }
  }
  return {}
}

/**
 * Who asks, with the scopes of the session it lists with: a scope-filtered server lists by them, so an
 * identity whose scopes changed lists afresh instead of reusing the old tool set. Undefined: unrestricted.
 */
export function scopedListingIdentity (listingIdentity: string, scopes: string[] | undefined): string {
  return `${listingIdentity}\0${scopes ? [...scopes].sort().join(' ') : '*'}`
}

/** A cached tool listing's key. What a site-bound server lists may depend on the site and on who asks, so both are in it. */
export function listingKey (server: GlobalMcpServer, siteUrl: string | undefined, listingIdentity: string): string {
  if (server.auth !== 'nhi-session') return `${server.id}\0${server.url}`
  return `${server.id}\0${server.url}\0${siteUrl ?? ''}\0${listingIdentity}`
}

/** One open connection of a turn per server, and per site for a site-bound one: the site is fixed at connect (its session is not). */
export function connectionKey (server: GlobalMcpServer, siteUrl: string | undefined): string {
  return server.auth === 'nhi-session' ? `${server.id}\0${server.url}\0${siteUrl ?? ''}` : `${server.id}\0${server.url}`
}

/**
 * The external MCP servers of an agent, as the client connects to them: https assumed, host lowercased,
 * no IP address, no credentials, once each. Its admin's list; anonymous only (see ./external.ts).
 */
export function normalizeExternalMcpServers (servers: { url: string }[]): { url: string }[] {
  const urls = [...new Set(servers.map(s => normalizeHttpUrl(s.url)))]
  return urls.map(url => ({ url }))
}

/** The prefix of an external server's tools: its host, as a tool name may spell it. */
export function externalToolPrefix (url: string): string {
  return new URL(url).host.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30)
}

/**
 * An external tool's name for the model: prefixed, so it can collide neither with a catalog tool nor
 * with another server's, and within the 64 characters providers accept.
 */
export function externalToolName (url: string, toolName: string): string {
  return `${externalToolPrefix(url)}__${toolName.replace(/[^a-zA-Z0-9_-]+/g, '_')}`.slice(0, 64)
}

export const REQUEST_MCP_ACCESS_TOOL_NAME = 'request_mcp_access'
/** Provenance of the request tool, like web access's `agent-web`. */
export const EXTERNAL_MCP_SERVER_ID = 'agent-external-mcp'

/** The most external MCP servers an agent may list; the agent schema's `maxItems` is the same number. */
export const EXTERNAL_MCP_SERVERS_MAX = 50

/** Whether a server-declared schema is a JSON schema object (anything else is ignored rather than trusted). */
export const isSchemaObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** A script's return type for an MCP tool (SourcedTool.codeOutputSchema): its declared output schema, else every shape the call path can return. */
export const codeOutputSchemaFor = (outputSchema: unknown): Record<string, unknown> => isSchemaObject(outputSchema) ? outputSchema : MCP_CODE_OUTPUT_SCHEMA
