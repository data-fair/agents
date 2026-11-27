/**
 * The page tools and skills that duplicate a read of data-fair's MCP, which the personal assistants now read as
 * the person (the back office through `/mcp`, the portal through `/datasets/mcp`): dropped from what a page
 * declares, so each read has one implementation, the MCP one. The page interactions (navigation, forms,
 * filters, selections) and the reads of the page's own unsaved state stay.
 *
 * Each name was checked against the live listing of both servers, and the links its MCP counterpart returns
 * (absolute `page`, Table/Map links: the back office's on the back office, the portal's on a portal). A page
 * tool whose read no read-only MCP tool serves is not listed here. Names are dropped whatever page declares
 * them, so a name a page uses for something else (the portal's own `list_applications`) is not listed either.
 *
 * Transitional: the front-ends stop declaring these in their cleanup releases (data-fair, catalogs, portals,
 * and the trimmed `@data-fair/agent-tools-data-fair`). Once those releases are deployed everywhere, both lists
 * and this filter can go.
 */
import type { BrowserToolDescriptor, PageSkillDescriptor } from '@agents/shared/agent-session-protocol'

export const SUPERSEDED_PAGE_TOOLS: ReadonlySet<string> = new Set([
  // datasets (data-fair UI and portal, @data-fair/agent-tools-data-fair): datafair_* on /mcp, the same names on /datasets/mcp
  'list_datasets',
  'describe_dataset',
  // describe_dataset returns the schema on both servers
  'get_dataset_schema',
  'search_data',
  'aggregate_data',
  'calculate_metric',
  'get_field_values',
  // geocode_address on /mcp
  'geocode_address',
  // applications (data-fair UI): datafair_describe_application
  'describe_application',
  // catalogs, from data-fair's UI: catalogs_list_catalogs, catalogs_describe_catalog
  'list_catalogs',
  'describe_catalog',
  // catalogs UI: catalogs_list_imports / catalogs_list_publications, catalogs_browse_remote_resources
  'list_catalog_items',
  'search_remote_catalog'
])

export const SUPERSEDED_PAGE_SKILLS: ReadonlySet<string> = new Set([
  // the query skill of @data-fair/agent-tools-data-fair: datafair-workflow on the MCP side
  'query-dataset-data',
  // data-fair UI: a method over the query tools only, all superseded
  'check-data-quality'
])

export function withoutSuperseded (tools: BrowserToolDescriptor[], skills: PageSkillDescriptor[]): { tools: BrowserToolDescriptor[], skills: PageSkillDescriptor[] } {
  return {
    tools: tools.filter(tool => !SUPERSEDED_PAGE_TOOLS.has(tool.name)),
    skills: skills.filter(skill => !SUPERSEDED_PAGE_SKILLS.has(skill.name))
  }
}
