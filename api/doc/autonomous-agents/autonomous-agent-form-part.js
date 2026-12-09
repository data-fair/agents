import AutonomousAgentSchema from '#types/autonomous-agent/schema.js'

/**
 * The autonomous agent page shows its configuration in tabs, one vjsf form per slice. Each slice is
 * a part of the autonomous agent schema, as ../settings/org-form-part.js does for the org config, so
 * the tabs cannot drift from it. The page composes the slices back into the whole write body (with the
 * fields no tab shows, nhi and enabled) before saving; the write-req schema validates that body.
 *
 * A tab may hold several slices, in sections the page titles itself (the security tab: role, instructors,
 * approval): `pageTitled` names the properties whose title and description the page shows, read from this
 * same schema, so the form leaves them out rather than showing them twice.
 *
 * @param {string} name
 * @param {('title' | 'persona' | 'instructions' | 'mcpServers' | 'externalMcpServers' | 'activatedSkills' | 'web' | 'approvalRoutes' | 'instructors' | 'role' | 'memory')[]} keys
 * @param {{ pageTitled?: string[] }} [options]
 */
export const autonomousAgentFormPart = (name, keys, { pageTitled = [] } = {}) => {
  /** @type {Record<string, any>} */
  const properties = {}
  for (const key of keys) properties[key] = JSON.parse(JSON.stringify(AutonomousAgentSchema.properties[key]))
  for (const key of pageTitled) {
    for (const annotation of ['title', 'x-i18n-title', 'description', 'x-i18n-description']) delete properties[key][annotation]
    // without a title vjsf labels the field with its key; an empty one is no label (null does not survive the compile)
    const layout = properties[key].layout
    properties[key].layout = { ...(typeof layout === 'string' ? { comp: layout } : layout), title: '' }
  }
  return {
    $id: `https://github.com/data-fair/agents/autonomous-agent/form-${name}`,
    'x-exports': ['vjsf'],
    'x-vjsf': { xI18n: true, pluginsImports: ['@koumoul/vjsf-markdown'] },
    'x-vjsf-locales': ['en', 'fr'],
    type: 'object',
    additionalProperties: false,
    required: AutonomousAgentSchema.required.filter(key => /** @type {string[]} */(keys).includes(key)),
    layout: { title: null },
    properties
  }
}
