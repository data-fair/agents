<template>
  <div data-testid="agent-runs">
    <h1 class="text-title-large mb-2">
      {{ t('title') }}
    </h1>
    <!-- Filters only over runs to filter: an agent that never ran says so, alone. -->
    <div
      v-if="hasRuns"
      class="d-flex flex-wrap align-center ga-2 mb-2"
    >
      <!-- In the query, so a link can open the agent's open follow-ups, or one task's runs, directly. -->
      <v-checkbox
        v-model="followUpsOnly"
        :label="t('followUpsOnly')"
        density="compact"
        class="flex-grow-0"
        data-testid="agent-runs-follow-up-filter"
        hide-details
      />
      <v-spacer />
      <v-select
        v-model="taskId"
        :items="taskItems"
        :label="t('task')"
        density="compact"
        variant="outlined"
        style="max-width: 260px; min-width: 160px"
        data-testid="agent-runs-task-filter"
        hide-details
        clearable
      />
      <v-select
        v-model="status"
        :items="statusItems"
        :label="t('status')"
        density="compact"
        variant="outlined"
        style="max-width: 220px; min-width: 160px"
        hide-details
        clearable
      />
    </div>

    <p
      v-if="runsFetch.data.value && !runs.length"
      class="text-body-small text-medium-emphasis"
      data-testid="agent-runs-empty"
    >
      {{ hasRuns ? t('noMatch') : t('noRuns') }}
    </p>

    <!-- The same list as the conversations tab's: a run opens on its own page, read like a conversation. -->
    <v-list
      v-else
      density="compact"
    >
      <v-list-item
        v-for="run of runs"
        :key="run.id"
        :to="{ query: { view: 'run', run: run.id } }"
        data-testid="agent-run"
      >
        <template #prepend>
          <owner-avatar
            v-if="agent.avatarOwner"
            :owner="agent.avatarOwner"
            :size="28"
            :show-tooltip="false"
            class="mr-3"
          />
        </template>
        <v-list-item-title class="text-body-medium">
          <v-icon
            v-if="isOpenFollowUp(run)"
            :icon="mdiFlagOutline"
            :title="t('followUp')"
            color="warning"
            size="small"
            class="mr-1"
            data-testid="agent-run-follow-up"
          />
          {{ run.taskTitle ?? taskTitle(run.taskId) }}
        </v-list-item-title>
        <run-summary
          :run="run"
          clip
          dense
        />
      </v-list-item>
    </v-list>

    <v-pagination
      v-if="pageCount > 1"
      v-model="page"
      :length="pageCount"
      density="compact"
    />
  </div>
</template>

<i18n lang="yaml">
en:
  title: Runs
  status: Status
  task: Task
  followUpsOnly: To follow up only
  followUp: To follow up
  noRuns: No task run yet.
  noMatch: No run matches these filters.
  deletedTask: Deleted task
fr:
  title: Exécutions
  status: Statut
  task: Tâche
  followUpsOnly: À traiter uniquement
  followUp: À traiter
  noRuns: Aucune exécution de tâche pour l'instant.
  noMatch: Aucune exécution ne correspond à ces filtres.
  deletedTask: Tâche supprimée
</i18n>

<script lang="ts" setup>
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { mdiFlagOutline } from '@mdi/js'
import { useFetch } from '@data-fair/lib-vue/fetch.js'
import OwnerAvatar from '@data-fair/lib-vuetify/owner-avatar.vue'
import RunSummary from '~/components/agent-page/run-summary.vue'
import { runStatuses, runStatusLabel } from '~/utils/run-statuses'
import { isOpenFollowUp } from '~/utils/follow-ups'
import { $apiPath } from '~/context'

// The agent's task runs, the open follow-ups marked. Its conversations are in the Conversations view, one
// row per conversation rather than one per turn.
const props = defineProps<{
  agent: any
  accountType: string
  accountId: string
}>()

const { t, locale } = useI18n()
const route = useRoute()
const router = useRouter()

const agentUrl = computed(() => `${$apiPath}/autonomous-agents/${props.accountType}/${props.accountId}/${props.agent.id}`)

const size = 20
const status = ref<string | null>(null)
const page = ref(1)
const followUpsOnly = computed({
  get: () => route.query.followUp === 'open',
  set: (value) => { router.replace({ query: { ...route.query, followUp: value ? 'open' : undefined } }) }
})
const taskId = computed({
  get: () => typeof route.query.task === 'string' ? route.query.task : null,
  set: (value) => { router.replace({ query: { ...route.query, task: value || undefined } }) }
})
watch([status, followUpsOnly, taskId], () => { page.value = 1 })

const runsFetch = useFetch<{ results: any[], count: number }>(() => `${agentUrl.value}/runs`, {
  query: computed(() => ({
    kind: 'task',
    page: page.value,
    size,
    ...(status.value ? { status: status.value } : {}),
    ...(followUpsOnly.value ? { followUp: 'open' } : {}),
    ...(taskId.value ? { taskId: taskId.value } : {})
  }))
})
const runs = computed(() => runsFetch.data.value?.results ?? [])
const pageCount = computed(() => Math.ceil((runsFetch.data.value?.count ?? 0) / size))

// Whether the agent ran at all, whatever the filters.
const anyRunFetch = useFetch<{ count: number }>(() => `${agentUrl.value}/runs`, { query: { kind: 'task', size: 1 } })
const hasRuns = computed(() => (anyRunFetch.data.value?.count ?? 0) > 0)

// A run records its task's id, not its title: titles come from the agent's tasks, and a run outliving
// its task says so (once the tasks are known — not while they load).
const tasksFetch = useFetch<{ results: any[] }>(() => `${agentUrl.value}/tasks`)
const taskTitle = (id?: string) => {
  if (!tasksFetch.data.value) return ''
  return tasksFetch.data.value.results.find(task => task.id === id)?.title ?? t('deletedTask')
}
const taskItems = computed(() => {
  const items = (tasksFetch.data.value?.results ?? []).map(task => ({ value: task.id, title: task.title }))
  // a link to the runs of a task since deleted still names what it filters on
  if (taskId.value && tasksFetch.data.value && !items.some(item => item.value === taskId.value)) {
    items.push({ value: taskId.value, title: t('deletedTask') })
  }
  return items
})

// In the same words as each run's summary.
const statusItems = computed(() => runStatuses.map(value => ({ value, title: runStatusLabel(value, locale.value) })))
</script>
