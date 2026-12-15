<template>
  <div data-testid="task-run-view">
    <!-- Only when there is no run to show: a failed re-read of a running run keeps the run on screen. -->
    <v-alert
      v-if="runFetch.error.value && !run"
      :text="t('notFound')"
      type="warning"
      variant="outlined"
    />

    <!-- The review page's own component: the same bar, detail and transcript as a conversation. -->
    <conversation-review
      v-else-if="run && run.kind === 'task'"
      :owner="{ type: accountType, id: accountId }"
      :run="run"
      :agent-id="agentId"
    >
      <template #header>
        <div class="d-flex flex-wrap align-start ga-2 px-3 pb-2">
          <div class="flex-grow-1">
            <h1 class="text-title-large text-wrap">
              {{ taskTitle }}
            </h1>
            <run-summary :run="run" />
            <div
              v-if="run.handled"
              class="text-body-medium text-medium-emphasis mt-1"
              data-testid="agent-run-handled"
            >
              {{ handledLine }}
            </div>
            <!-- The viewer's own conversations continued from this run; others' are read through review. -->
            <div
              v-for="conversation of continuedIn"
              :key="conversation.id"
              class="text-body-medium mt-1"
            >
              <router-link
                :to="{ query: { view: 'conversation', conversation: conversation.id } }"
                data-testid="agent-run-conversation"
              >
                {{ t('myConversation', { date: dayjs(conversation.createdAt).format('lll') }) }}
              </router-link>
            </div>
          </div>
          <div class="d-flex flex-wrap ga-2">
            <!-- Any finished run can be continued, by every admin (each in a thread of their own). -->
            <v-btn
              v-if="run.status !== 'running'"
              :prepend-icon="mdiMessageReplyTextOutline"
              :loading="continuing"
              :disabled="dismissing"
              :text="t('continue')"
              color="primary"
              variant="flat"
              data-testid="agent-run-continue"
              @click="continueRun()"
            />
            <v-btn
              v-if="openFollowUp"
              :prepend-icon="mdiCheck"
              :loading="dismissing"
              :disabled="continuing"
              :text="t('dismiss')"
              variant="text"
              data-testid="agent-run-dismiss"
              @click="dismiss()"
            />
            <v-btn
              v-if="run.status === 'running'"
              :prepend-icon="mdiStop"
              :loading="aborting"
              :text="t('abort')"
              variant="text"
              color="warning"
              @click="abort()"
            />
          </div>
        </div>
      </template>
    </conversation-review>
  </div>
</template>

<i18n lang="yaml">
en:
  abort: Abort
  continue: Continue in a conversation
  dismiss: Mark as handled
  notFound: This run does not exist, or no longer does.
  abortFailed: The run could not be aborted
  continueFailed: The run could not be continued in a conversation
  dismissFailed: The run could not be marked as handled
  deletedTask: Deleted task
  handled:
    continued: "Handled by {name} on {date}: continued in a conversation"
    dismissed: "Marked as handled by {name} on {date}"
  handledAnonymous:
    continued: "Handled on {date}: continued in a conversation"
    dismissed: "Marked as handled on {date}"
  myConversation: "My conversation continued from this run, started on {date}"
fr:
  abort: Arrêter
  continue: Continuer dans une conversation
  dismiss: Marquer comme traitée
  notFound: Cette exécution n'existe pas, ou plus.
  abortFailed: L'exécution n'a pas pu être arrêtée
  continueFailed: L'exécution n'a pas pu être continuée dans une conversation
  dismissFailed: L'exécution n'a pas pu être marquée comme traitée
  deletedTask: Tâche supprimée
  handled:
    continued: "Traitée par {name} le {date} : continuée dans une conversation"
    dismissed: "Marquée comme traitée par {name} le {date}"
  handledAnonymous:
    continued: "Traitée le {date} : continuée dans une conversation"
    dismissed: "Marquée comme traitée le {date}"
  myConversation: "Ma conversation à la suite de cette exécution, commencée le {date}"
</i18n>

<script lang="ts" setup>
/**
 * One run of an autonomous agent, in the agent page's main area: a task run is read through the review
 * page's component; a conversation run is a turn of a conversation, so the reader is sent to that
 * conversation, in the page's history of conversations. Any finished task run can be continued by an admin in a
 * conversation of their own.
 * A task run that needs attention and was not handled yet is an open follow-up: continuing it, or
 * dismissing it, closes it for every admin.
 */
import { computed, onScopeDispose, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { mdiCheck, mdiMessageReplyTextOutline, mdiStop } from '@mdi/js'
import { useFetch } from '@data-fair/lib-vue/fetch.js'
import { useUiNotif } from '@data-fair/lib-vue/ui-notif.js'
import { useLocaleDayjs } from '@data-fair/lib-vue/locale-dayjs.js'
import ConversationReview from '~/components/conversation-review.vue'
import RunSummary from '~/components/agent-page/run-summary.vue'
import { apiErrorMessage } from '~/utils/api-error'
import { isOpenFollowUp } from '~/utils/follow-ups'
import { $apiPath, $fetch } from '~/context'

const props = defineProps<{
  agentId: string
  accountType: string
  accountId: string
  runId: string
}>()
/** The run's follow-up state changed: the page re-reads its count. */
const emit = defineEmits<{ changed: [], label: [label: string] }>()

const { t } = useI18n()
const { dayjs } = useLocaleDayjs()
const { sendUiNotif } = useUiNotif()
const router = useRouter()

const agentUrl = computed(() => `${$apiPath}/autonomous-agents/${props.accountType}/${props.accountId}/${props.agentId}`)
const runUrl = computed(() => `${agentUrl.value}/runs/${props.runId}`)
// The alert says what went wrong, so no notification on top of it.
const runFetch = useFetch<any>(runUrl, { notifError: false })
const run = computed(() => runFetch.data.value)

watch(run, (value) => {
  if (value?.kind === 'conversation' && value.conversationId) {
    // the organization's conversation it belongs to, read in this page
    router.replace({ query: { view: 'history', conversation: value.conversationId } })
  }
}, { immediate: true })

// A run records its task's title when it starts; an older one only its id, and may outlive its task.
const taskFetch = useFetch<any>(() => run.value?.taskId && !run.value.taskTitle ? `${agentUrl.value}/tasks/${run.value.taskId}` : null, { notifError: false })
const taskTitle = computed(() => run.value?.taskTitle ?? taskFetch.data.value?.title ?? (taskFetch.error.value ? t('deletedTask') : ''))

const openFollowUp = computed(() => isOpenFollowUp(run.value))
const handledLine = computed(() => {
  const handled = run.value?.handled
  if (!handled) return ''
  const date = dayjs(handled.at).format('lll')
  // Each part that is there, read as a sentence: no placeholder for a missing name.
  return handled.by?.name
    ? t(`handled.${handled.how}`, { name: handled.by.name, date })
    : t(`handledAnonymous.${handled.how}`, { date })
})

// What the host's crumbs name this run by: its task and when it started.
watch([taskTitle, () => run.value?.startedAt], ([title, startedAt]) => {
  if (title && startedAt) emit('label', `${title}, ${dayjs(startedAt).format('lll')}`)
}, { immediate: true })

const threadsFetch = useFetch<{ results: any[] }>(() => `${$apiPath}/conversations/${props.accountType}/${props.accountId}`, {
  query: computed(() => ({ agentId: props.agentId })),
  notifError: false
})
const continuedIn = computed(() => (threadsFetch.data.value?.results ?? []).filter(conversation => conversation.fromRunId === props.runId))

// A running run has no socket to push its end: read it again until it ends. An interval, not a read
// chained on the last one: a failed read changes nothing on the record, and must not stop the polling.
let poll: ReturnType<typeof setInterval> | undefined
watch(() => run.value?.status === 'running', (running) => {
  clearInterval(poll)
  poll = running ? setInterval(() => runFetch.refresh(), 2000) : undefined
}, { immediate: true })
onScopeDispose(() => clearInterval(poll))

const aborting = ref(false)
const abort = async () => {
  aborting.value = true
  try {
    await $fetch(`${runUrl.value}/abort`, { method: 'POST', credentials: 'include' })
    await runFetch.refresh()
  } catch (error) {
    sendUiNotif({ type: 'error', msg: apiErrorMessage(error) ?? t('abortFailed'), error: error as any })
  } finally {
    aborting.value = false
  }
}

// The person's own conversation, seeded with the run (an existing one when they already continued it).
const continuing = ref(false)
const continueRun = async () => {
  continuing.value = true
  try {
    const conversation = await $fetch<any>(`${$apiPath}/conversations/${props.accountType}/${props.accountId}/from-run/${props.runId}`, { method: 'POST', credentials: 'include' })
    emit('changed')
    await router.push({ query: { view: 'conversation', conversation: conversation.id } })
  } catch (error) {
    sendUiNotif({ type: 'error', msg: apiErrorMessage(error) ?? t('continueFailed'), error: error as any })
  } finally {
    continuing.value = false
  }
}

const dismissing = ref(false)
const dismiss = async () => {
  dismissing.value = true
  try {
    await $fetch(`${runUrl.value}/dismiss`, { method: 'POST', credentials: 'include' })
    emit('changed')
  } catch (error) {
    sendUiNotif({ type: 'error', msg: apiErrorMessage(error) ?? t('dismissFailed'), error: error as any })
  } finally {
    // re-read in both cases: a 400 means another admin handled it meanwhile
    await runFetch.refresh()
    dismissing.value = false
  }
}
</script>
