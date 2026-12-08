import TaskSchema from '#types/autonomous-agent-task/schema.js'

/** @param {'title' | 'prompt' | 'scheduling' | 'enabled'} key */
const pick = (key) => JSON.parse(JSON.stringify(TaskSchema.properties[key]))

export default {
  $id: 'https://github.com/data-fair/agents/autonomous-agent-task/write-req',
  title: 'Planned task',
  'x-i18n-title': { en: 'Planned task', fr: 'Tâche planifiée' },
  'x-exports': ['validate', 'types', 'vjsf'],
  'x-vjsf': { xI18n: true, pluginsImports: ['@koumoul/vjsf-markdown'] },
  'x-vjsf-locales': ['en', 'fr'],
  type: 'object',
  additionalProperties: false,
  required: ['title', 'prompt', 'scheduling'],
  // The dialog that holds the form names it ("New task", "Edit task"): the form does not repeat it.
  layout: { title: null },
  $defs: JSON.parse(JSON.stringify(TaskSchema.$defs)),
  properties: {
    title: pick('title'),
    prompt: pick('prompt'),
    scheduling: {
      ...pick('scheduling'),
      layout: { messages: { addItem: 'Add a schedule', 'x-i18n-addItem': { en: 'Add a schedule', fr: 'Ajouter un horaire' } } }
    },
    enabled: pick('enabled')
  }
}
