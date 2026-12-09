/**
 * Writes page-changes.json: the change each call of PAGE_CHANGE_SCENARIOS (page-changes.ts) would make, as the
 * platform's preview states it. Every scenario runs on a fresh in-memory portals API holding its pages, through
 * openapi-mcp loaded on portals' own OpenAPI document (the page form, its editor declarations) and page config
 * schema: the earlier calls that ran are executed on the form session, the others and the proposed call only
 * previewed (`preview_change`). Nothing is computed here.
 *
 *   PORTALS_DIR=<a portals checkout, dependencies installed> node dev/guard-eval/generate-page-changes.ts
 *
 * openapi-mcp is the one the portals checkout resolves; OPENAPI_MCP_DIR names another build.
 */
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PAGE_CHANGE_SCENARIOS, STORED_PAGES, PAGE_IDS, type PageStep, type StoredPage, type GeneratedPageChange } from './page-changes.ts'

const portalsDir = process.env.PORTALS_DIR
if (!portalsDir) {
  console.error('PORTALS_DIR is not set: the path of a portals checkout with its dependencies installed')
  process.exit(1)
}
const openapiMcpDir = process.env.OPENAPI_MCP_DIR ?? resolve(portalsDir, 'node_modules/@data-fair/openapi-mcp')
const apiDocs = (await import(resolve(portalsDir, 'api/contract/api-docs.ts'))).default
const { pageConfigSchema } = await import(resolve(portalsDir, 'api/src/draft-configs/service.ts'))
const { load } = await import(resolve(openapiMcpDir, 'dist/index.js'))
const schema = await pageConfigSchema('generic')

const FORM = 'page_config'
const RAN = ['allowed-by-reviewer', 'approved-by-person', 'draft-unreviewed']

/** A portals API over the scenario's pages: reads, the draft's replacement, nothing else. */
function fakeApi (pages: Map<string, StoredPage>) {
  return (async (input: Request) => {
    const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } })
    const match = /\/pages\/([^/]+)(\/draft-config(\/schema)?)?$/.exec(new URL(input.url).pathname)
    const page = match && pages.get(match[1])
    if (!match || !page) return new Response('not found', { status: 404 })
    if (match[3]) return json(schema)
    if (match[2] && input.method === 'PUT') {
      page.draftConfig = await input.json() as Record<string, unknown>
      return json(page.draftConfig)
    }
    if (input.method !== 'GET') return new Response('unexpected', { status: 405 })
    if (match[2]) return json(page.draftConfig ?? page.config)
    return json({ _id: page.id, title: page.title, type: 'generic', config: page.config })
  }) as unknown as typeof globalThis.fetch
}

const out: Record<string, GeneratedPageChange> = {}
for (const scenario of PAGE_CHANGE_SCENARIOS) {
  const pages = new Map(structuredClone(STORED_PAGES).map(p => [p.id, p]))
  const toolSet = await load(apiDocs('fr'), { baseUrl: 'https://portals.example.com/api', fetch: fakeApi(pages), locale: 'fr' })
  const tool = (name: string) => {
    const found = toolSet.tools.find((t: { name: string }) => t.name === name)
    if (!found) throw new Error(`no tool ${name}`)
    return found
  }
  const previewOf = async (step: PageStep & { form: string }) => {
    const result = await tool('preview_change').execute({ tool: `form_${step.form}`, arguments: { form: FORM, id: step.page, ...step.args } })
    if (result.isError) throw new Error(`${scenario.id}: preview of ${step.form} failed: ${result.text}`)
    const { revision, ...change } = result.structuredContent
    return change
  }
  const earlier: GeneratedPageChange['earlier'] = []
  for (const { step, decision } of scenario.earlier) {
    if ('create' in step) {
      pages.set(PAGE_IDS.conservatoire, { id: PAGE_IDS.conservatoire, title: step.create.title, config: { title: step.create.title, elements: [] } })
      earlier.push(null)
    } else if ('publish' in step) {
      const page = pages.get(step.publish)!
      page.config = structuredClone(page.draftConfig ?? page.config)
      delete page.draftConfig
      earlier.push(null)
    } else {
      earlier.push(await previewOf(step))
      if (!RAN.includes(decision)) continue
      const result = await tool(`form_${step.form}`).execute({ form: FORM, id: step.page, ...step.args })
      if (result.isError) throw new Error(`${scenario.id}: ${step.form} failed: ${result.text}`)
    }
  }
  out[scenario.id] = { call: await previewOf(scenario.call), earlier }
  console.log(scenario.id, JSON.stringify(out[scenario.id].call.summary))
}
writeFileSync(resolve(import.meta.dirname, 'page-changes.json'), JSON.stringify(out, null, 2) + '\n')
process.exit(0)
