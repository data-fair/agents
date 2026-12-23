<template>
  <div class="d-flex flex-wrap align-center ga-2 mb-4">
    <h1 class="text-title-large">
      {{ t('title') }}
    </h1>
    <v-spacer />
    <!-- Writes follow the write routes: an admin held back by the rollout gate reads the list. -->
    <v-btn
      v-if="canConfigure"
      :prepend-icon="mdiPlus"
      :text="t('newTask')"
      :to="{ query: { view: 'task' } }"
      :active="false"
      color="primary"
      variant="flat"
      data-testid="agent-task-new"
    />
  </div>

  <df-layout-fetch-error
    v-if="tasksFetch.error.value"
    :error="tasksFetch.error.value"
    :retry="tasksFetch.refresh"
  />

  <df-layout-empty-state
    v-else-if="tasksFetch.data.value && !tasks.length"
    :icon="mdiCalendarClock"
    :no-data-text="t('noTasks')"
    :can-create="canConfigure"
    :btn-text="t('newTask')"
    btn-to="?view=task"
    class="text-center"
  />

  <!-- One bordered row per task: what it does at a glance, its last run, its switch and Run now at hand, the
       rest in its menu. -->
  <v-list
    v-else-if="tasks.length"
    :lines="false"
    density="compact"
    bg-color="transparent"
    class="d-flex flex-column ga-2 py-0"
  >
    <v-list-item
      v-for="task of tasks"
      :key="task.id"
      class="bg-surface py-2"
      data-testid="agent-task"
      border
      rounded
    >
      <v-list-item-title class="text-title-medium text-wrap">
        {{ task.title }}<span
          v-if="!canConfigure && !task.enabled"
          class="text-medium-emphasis"
        > · {{ t('disabled') }}</span>
      </v-list-item-title>
      <v-list-item-subtitle class="text-body-small text-wrap">
        {{ describeScheduling(task.scheduling, lang) }}<span
          v-if="task.nextRunAt"
          data-testid="agent-task-next-run"
        > · {{ t('nextRun', { date: dayjs(task.nextRunAt).format('lll') }) }}</span>
      </v-list-item-subtitle>
      <!-- Its last run, and the way to all of them. -->
      <div
        class="d-flex flex-wrap align-center ga-2 mt-1 text-body-small"
        data-testid="agent-task-last-run"
      >
        <template v-if="lastRuns[task.id]">
          <span class="text-medium-emphasis">{{ t('lastRun', { date: dayjs(lastRuns[task.id].startedAt).format('lll') }) }}</span>
          <run-outcome-chip
            v-if="lastRuns[task.id].outcome"
            :run="lastRuns[task.id]"
          />
          <v-chip
            v-else
            :text="runStatusLabel(lastRuns[task.id].status, locale)"
            size="small"
            variant="outlined"
          />
          <router-link
            :to="{ query: { view: 'runs', task: task.id } }"
            data-testid="agent-task-runs"
          >
            {{ t('seeRuns') }}
          </router-link>
        </template>
        <span
          v-else-if="lastRuns[task.id] === null"
          class="text-medium-emphasis"
        >{{ t('neverRan') }}</span>
      </div>
      <!-- Paused by the server (the failure streak, or a schedule it could not compute) while still
           enabled: the admin is told why, and that the way out is to save it (updateTask resumes a
           paused task on any save that leaves it enabled). A task switched off reads as disabled: its
           pause is kept, but "saving resumes it" would not be true of it. -->
      <div
        v-if="task.pausedReason && task.enabled"
        class="d-flex flex-wrap align-center ga-2 mt-1 text-body-small"
      >
        <v-chip
          :text="t('paused')"
          size="small"
          color="warning"
          variant="outlined"
          data-testid="agent-task-paused"
        />
        <span>{{ task.pausedReason }}</span>
        <span
          v-if="canConfigure"
          class="text-medium-emphasis"
        >{{ t('resumeHint') }}</span>
      </div>
      <v-alert
        v-if="runErrors[task.id]"
        :text="runErrors[task.id]"
        type="warning"
        variant="outlined"
        density="compact"
        class="mt-1"
        data-testid="agent-task-run-error"
        closable
        @click:close="delete runErrors[task.id]"
      />
      <template #append>
        <template v-if="canConfigure">
          <v-switch
            :model-value="task.enabled"
            :label="$vuetify.display.xs ? undefined : t('enabled')"
            :aria-label="t('enabled')"
            :loading="busy[task.id] === 'enabled'"
            :disabled="!!busy[task.id]"
            color="primary"
            density="compact"
            class="flex-grow-0 me-2"
            @update:model-value="setEnabled(task, !!$event)"
          />
          <v-btn
            :icon="mdiPlay"
            :aria-label="t('runNow')"
            :title="t('runNow')"
            :loading="busy[task.id] === 'run'"
            :disabled="!!busy[task.id]"
            variant="text"
            size="small"
            data-testid="agent-task-run-now"
            @click="runNow(task)"
          />
        </template>
        <v-menu>
          <template #activator="{ props: activatorProps }">
            <v-btn
              v-bind="activatorProps"
              :id="`agent-task-actions-${task.id}`"
              :icon="mdiDotsVertical"
              :aria-label="t('actions')"
              :title="t('actions')"
              variant="text"
              size="small"
              data-testid="agent-task-actions"
            />
          </template>
          <v-list density="compact">
            <v-list-item
              v-if="canConfigure"
              :prepend-icon="mdiPencil"
              :title="t('edit')"
              :to="{ query: { view: 'task', task: task.id } }"
              :active="false"
              data-testid="agent-task-edit"
            />
            <!-- Who hears of a task's runs is who subscribed to its topics in the events service, as for
                 data-fair processings: the subscription page of the events service, embedded, for this
                 task's four topics. A subscription is the person's own: no write to the task. -->
            <v-list-item
              :prepend-icon="mdiBell"
              :title="t('notifications')"
              data-testid="agent-task-notifications"
              @click="openMenu('notifications', task)"
            />
            <template v-if="canConfigure">
              <v-list-item
                :prepend-icon="mdiWebhook"
                :title="t('triggerUrl')"
                data-testid="agent-task-trigger"
                @click="openTrigger(task)"
              />
              <v-list-item
                :prepend-icon="mdiDelete"
                :title="t('delete')"
                :disabled="!!busy[task.id]"
                base-color="warning"
                data-testid="agent-task-delete"
                @click="openMenu('delete', task)"
              />
            </template>
          </v-list>
        </v-menu>
      </template>
    </v-list-item>
  </v-list>

  <!-- Opened from a task's menu, on its button: that menu closes as they open. -->
  <v-menu
    v-model="notificationsMenu"
    :activator="actionsButton"
    :open-on-click="false"
    :close-on-content-click="false"
    location="bottom end"
    max-width="500"
  >
    <v-card
      v-if="menuTask"
      :title="t('notifications')"
      width="500"
      max-width="100%"
      data-iframe-height
    >
      <v-card-text class="pa-0">
        <d-frame :src="eventsSubscribeUrl(menuTask)" />
      </v-card-text>
    </v-card>
  </v-menu>
  <confirm-menu
    v-model="deleteMenu"
    :action="remove"
    :target="menuTask"
    :activator="actionsButton"
    :title="t('deleteTitle')"
    :text="t('confirmDelete', { title: menuTask?.title })"
    :yes-text="t('confirmDeletion')"
    location="bottom end"
  />

  <!-- The task's trigger URL (docs/architecture/planned-tasks.md, "Webhook triggers"): its key is fetched on
       demand from the key route, never part of the task read. -->
  <v-dialog
    v-model="triggerDialog"
    :activator="actionsButton"
    :open-on-click="false"
    :aria-label="t('triggerUrl')"
    :fullscreen="$vuetify.display.xs"
    max-width="720"
  >
    <v-card :title="t('triggerUrl')">
      <v-card-text>
        <p class="mb-2">
          {{ t('triggerHelp') }}
        </p>
        <div class="d-flex align-center ga-2">
          <code
            class="flex-grow-1 text-break"
            data-testid="task-trigger-url"
          >{{ triggerUrl }}</code>
          <v-btn
            :prepend-icon="mdiContentCopy"
            :text="t('copyUrl')"
            variant="text"
            size="small"
            @click="copy(triggerUrl)"
          />
        </div>
        <!-- The key travels in a header, never in the URL: a query string lands in every access log. -->
        <p class="mt-4 mb-2">
          {{ t('triggerKeyHelp') }} <code>x-webhook-key</code>
        </p>
        <div class="d-flex align-center ga-2">
          <code
            class="flex-grow-1 text-break"
            data-testid="task-trigger-key"
          >{{ triggerKey }}</code>
          <v-btn
            :prepend-icon="mdiContentCopy"
            :text="t('copyKey')"
            variant="text"
            size="small"
            @click="copy(triggerKey)"
          />
        </div>
      </v-card-text>
      <v-card-actions class="flex-wrap">
        <v-menu max-width="400">
          <template #activator="{ props: activatorProps }">
            <v-btn
              v-bind="activatorProps"
              :prepend-icon="mdiRefresh"
              :text="t('regenerate')"
              variant="text"
              color="warning"
            />
          </template>
          <v-card>
            <v-card-text>{{ t('confirmRegenerate') }}</v-card-text>
            <v-card-actions>
              <v-spacer />
              <v-btn :text="t('cancel')" />
              <v-btn
                :text="t('confirm')"
                color="warning"
                variant="flat"
                @click="regenerateKey()"
              />
            </v-card-actions>
          </v-card>
        </v-menu>
        <v-spacer />
        <v-btn
          :text="t('close')"
          variant="text"
          @click="triggerDialog = false"
        />
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<i18n lang="yaml">
en:
  title: Planned tasks
  disabled: disabled
  lastRun: "Last run: {date}"
  neverRan: Never ran yet
  seeRuns: See its runs
  newTask: New task
  noTasks: No planned task yet. A task runs an instruction on a schedule, without anyone in the conversation.
  nextRun: "Next run: {date}"
  paused: Paused
  resumeHint: Saving the task resumes it.
  enabled: Enabled
  runNow: Run now
  actions: Actions
  runStarted: The run has started. Its result will be in the task runs.
  edit: Edit
  delete: Delete
  confirmDelete: "Delete the task \"{title}\"? Its past runs stay in the task runs."
  confirmDeletion: Confirm deletion
  deleteTitle: Delete the task
  cancel: Cancel
  deleted: The task has been deleted
  failed: The task could not be saved
  deleteFailed: The task could not be deleted
  triggerUrl: Trigger URL
  triggerHelp: "A POST to this URL, with the secret key below, runs the task, with the request body given to the agent as data. Set them in an events webhook subscription on a dataset topic to run the task when the dataset changes. Triggers closer than the minimum interval are merged into one run."
  triggerKeyHelp: "The secret key, sent in the header"
  copyUrl: Copy the URL
  copyKey: Copy the key
  copied: Copied
  regenerate: Regenerate
  confirmRegenerate: The current key will stop working at once.
  confirm: Confirm
  close: Close
  notifications: Notifications
  notifDone: "The task \"{title}\" is done"
  notifNeedsAttention: "The task \"{title}\" needs attention"
  notifFailed: "The task \"{title}\" failed"
  notifPaused: "The task \"{title}\" was paused"
fr:
  title: Tâches planifiées
  disabled: désactivée
  lastRun: "Dernière exécution : {date}"
  neverRan: Jamais exécutée
  seeRuns: Voir ses exécutions
  newTask: Nouvelle tâche
  noTasks: Aucune tâche planifiée. Une tâche exécute une consigne selon une planification, sans personne dans la conversation.
  nextRun: "Prochaine exécution : {date}"
  paused: En pause
  resumeHint: Enregistrer la tâche la reprend.
  enabled: Activée
  runNow: Exécuter maintenant
  actions: Actions
  runStarted: L'exécution a démarré. Son résultat sera dans les exécutions de tâches.
  edit: Modifier
  delete: Supprimer
  confirmDelete: "Supprimer la tâche « {title} » ? Ses exécutions passées restent dans les exécutions de tâches."
  confirmDeletion: Confirmer la suppression
  deleteTitle: Supprimer la tâche
  cancel: Annuler
  deleted: La tâche a été supprimée
  failed: La tâche n'a pas pu être enregistrée
  deleteFailed: La tâche n'a pas pu être supprimée
  triggerUrl: URL de déclenchement
  triggerHelp: "Une requête POST sur cette URL, avec la clé secrète ci-dessous, exécute la tâche, et le corps de la requête est transmis à l'agent comme donnée. Renseignez-les dans un abonnement webhook du service d'événements sur un sujet de jeu de données pour exécuter la tâche quand le jeu de données change. Les déclenchements plus rapprochés que l'intervalle minimal sont regroupés en une seule exécution."
  triggerKeyHelp: "La clé secrète, envoyée dans l'en-tête"
  copyUrl: Copier l'URL
  copyKey: Copier la clé
  copied: Copié
  regenerate: Régénérer
  confirmRegenerate: La clé actuelle cessera immédiatement de fonctionner.
  confirm: Confirmer
  close: Fermer
  notifications: Notifications
  notifDone: "La tâche « {title} » est terminée"
  notifNeedsAttention: "La tâche « {title} » demande votre attention"
  notifFailed: "La tâche « {title} » a échoué"
  notifPaused: "La tâche « {title} » a été mise en pause"
</i18n>

<script lang="ts" setup>
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useLocaleDayjs } from '@data-fair/lib-vue/locale-dayjs.js'
import { mdiBell, mdiCalendarClock, mdiContentCopy, mdiDelete, mdiDotsVertical, mdiPencil, mdiPlay, mdiPlus, mdiRefresh, mdiWebhook } from '@mdi/js'
import { useAsyncAction } from '@data-fair/lib-vue/async-action.js'
import { useFetch } from '@data-fair/lib-vue/fetch.js'
import { useUiNotif } from '@data-fair/lib-vue/ui-notif.js'
import { describeScheduling } from '@agents/shared/task-schedule'
import ConfirmMenu from '~/components/confirm-menu.vue'
import RunOutcomeChip from '~/components/agent-page/run-outcome-chip.vue'
import { apiErrorMessage } from '~/utils/api-error'
import { runStatusLabel } from '~/utils/run-statuses'
import { $apiPath, $fetch, $sitePath } from '~/context'
import '@data-fair/frame/lib/d-frame.js'

const props = defineProps<{
  agent: any
  accountType: string
  accountId: string
  /** As the write routes decide it (the rollout gate): without it, the list is read-only. */
  canConfigure: boolean
}>()

const { t, locale } = useI18n()
const { dayjs } = useLocaleDayjs()
const { sendUiNotif } = useUiNotif()
const lang = computed(() => locale.value === 'fr' ? 'fr' : 'en')

const tasksUrl = computed(() => `${$apiPath}/autonomous-agents/${props.accountType}/${props.accountId}/${props.agent.id}/tasks`)
const tasksFetch = useFetch<{ results: any[] }>(tasksUrl, { notifError: false })
const tasks = computed(() => tasksFetch.data.value?.results ?? [])

/**
 * Each task's last run (null: it never ran), read once per task as its runs filtered on it: an agent has a few
 * tasks (a per-agent cap), and the run list is the one read that knows them.
 */
const lastRuns = ref<Record<string, any>>({})
const readLastRuns = async () => {
  const runsUrl = `${$apiPath}/autonomous-agents/${props.accountType}/${props.accountId}/${props.agent.id}/runs`
  const entries = await Promise.all(tasks.value.map(async task => {
    try {
      const { results } = await $fetch<{ results: any[] }>(runsUrl, { query: { kind: 'task', taskId: task.id, size: 1 }, credentials: 'include' })
      return [task.id, results[0] ?? null]
    } catch {
      return [task.id, undefined]
    }
  }))
  lastRuns.value = Object.fromEntries(entries)
}
watch(tasks, readLastRuns)

/**
 * The body every write sends: the PUT replaces the whole writable task, so the switch sends the task
 * as it is with only `enabled` changed.
 */
const writable = (task: any) => ({ title: task.title, prompt: task.prompt, scheduling: task.scheduling, enabled: task.enabled })

// One action at a time per task, by kind, so its button spins and the others wait.
const busy = reactive<Record<string, 'enabled' | 'run' | undefined>>({})
// Shown in place, next to the task: "run now" is refused rather than queued (a disabled agent, a run
// still going), and an admin pressing it must see that it did not run.
const runErrors = reactive<Record<string, string>>({})

const setEnabled = async (task: any, enabled: boolean) => {
  busy[task.id] = 'enabled'
  try {
    await $fetch(`${tasksUrl.value}/${task.id}`, { method: 'PUT', body: { ...writable(task), enabled }, credentials: 'include' })
    await tasksFetch.refresh()
  } catch (error) {
    sendUiNotif({ type: 'error', msg: apiErrorMessage(error) ?? t('failed'), error: error as any })
  } finally {
    busy[task.id] = undefined
  }
}

const runNow = async (task: any) => {
  busy[task.id] = 'run'
  delete runErrors[task.id]
  try {
    await $fetch(`${tasksUrl.value}/${task.id}/run`, { method: 'POST', credentials: 'include' })
    sendUiNotif({ type: 'success', msg: t('runStarted') })
  } catch (error) {
    runErrors[task.id] = apiErrorMessage(error) ?? t('failed')
  } finally {
    busy[task.id] = undefined
  }
}

// ---- the menus opened from a task's own menu, on the same button ----
const menuTask = ref<any>(null)
const actionsButton = computed(() => menuTask.value ? `#agent-task-actions-${menuTask.value.id}` : undefined)
const notificationsMenu = ref(false)
const deleteMenu = ref(false)
const openMenu = (kind: 'notifications' | 'delete', task: any) => {
  menuTask.value = task
  if (kind === 'delete') deleteMenu.value = true
  else notificationsMenu.value = true
}

const remove = useAsyncAction(async (task: any) => {
  await $fetch(`${tasksUrl.value}/${task.id}`, { method: 'DELETE', credentials: 'include' })
  await tasksFetch.refresh()
}, { success: t('deleted'), error: t('deleteFailed') })

// ---- notifications ----
// The topics are the ones taskEvent pushes (api/src/tasks/operations.ts), the subscribe page and its parameters
// those of data-fair processings' notifications menu.
const NOTIFICATION_KINDS = { done: 'notifDone', 'needs-attention': 'notifNeedsAttention', failed: 'notifFailed', paused: 'notifPaused' } as const
const eventsSubscribeUrl = (task: any) => {
  const sender = `${props.accountType}:${props.accountId}`
  // The subscribe page splits its lists on commas: a comma in a task title would shift every later title.
  const topics = Object.entries(NOTIFICATION_KINDS).map(([kind, title]) => ({ key: `agents:task-${kind}:${task.id}`, title: t(title, { title: task.title }).replace(/,/g, ' ') }))
  const params = new URLSearchParams({
    key: topics.map(topic => topic.key).join(','),
    title: topics.map(topic => topic.title).join(','),
    'url-template': window.location.href,
    register: 'false',
    sender: topics.map(() => sender).join(',')
  })
  return `${$sitePath}/events/embed/subscribe?${params}`
}

// ---- the trigger URL ----
const triggerDialog = ref(false)
const triggerKey = ref('')
const keyUrl = (task: any) => `${tasksUrl.value}/${task.id}/webhook-key`
const triggerUrl = computed(() => menuTask.value
  ? new URL(`${tasksUrl.value}/${menuTask.value.id}/_trigger`, window.location.origin).href
  : '')

const openTrigger = async (task: any) => {
  try {
    triggerKey.value = await $fetch<string>(keyUrl(task), { credentials: 'include' })
    menuTask.value = task
    triggerDialog.value = true
  } catch (error) {
    sendUiNotif({ type: 'error', msg: apiErrorMessage(error) ?? t('failed'), error: error as any })
  }
}
const regenerateKey = async () => {
  try {
    triggerKey.value = await $fetch<string>(keyUrl(menuTask.value), { method: 'DELETE', credentials: 'include' })
  } catch (error) {
    sendUiNotif({ type: 'error', msg: apiErrorMessage(error) ?? t('failed'), error: error as any })
  }
}
const copy = async (text: string) => {
  await navigator.clipboard.writeText(text)
  sendUiNotif({ type: 'success', msg: t('copied') })
}
</script>
