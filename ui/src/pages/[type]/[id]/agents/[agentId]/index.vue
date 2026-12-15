<template>
  <v-container
    class="agent-page"
    data-iframe-height
  >
    <v-alert
      v-if="agentFetch.error.value"
      :text="unavailable"
      type="warning"
      variant="outlined"
      data-testid="autonomous-agent-unavailable"
    />

    <template v-else-if="agent && !deleted">
      <!-- The chat stays mounted under the other views: its socket and its thread survive a look at the runs,
           and "New conversation" resets the thread it is on. The chat header names the agent: no page header. -->
      <div
        v-show="chatView"
        class="agent-page__chat"
      >
        <div
          v-if="continuedFrom"
          class="text-body-medium text-medium-emphasis mb-2"
          data-testid="agent-continued-from"
        >
          <router-link :to="{ query: { view: 'run', run: continuedFrom.runId } }">
            {{ continuedFrom.text }}
          </router-link>
        </div>
        <div class="agent-page__chat-body">
          <agent-chat
            :is-admin="isAdmin"
            :agent-id="agentId"
            :conversation-id="chatConversationId"
            :avatar-owner="agent.avatarOwner"
            :agent-state="isAdmin ? agent : undefined"
            :account-type="accountType"
            :account-id="accountId"
            hide-thread-controls
            hide-memory-link
            start-new
            on-page-background
            @conversation="onConversation"
          />
        </div>
      </div>

      <agent-conversations
        v-if="view === 'conversations'"
        :agent-id="agentId"
        :account-type="accountType"
        :account-id="accountId"
      />
      <agent-history
        v-else-if="view === 'history'"
        :agent-id="agentId"
        :account-type="accountType"
        :account-id="accountId"
      />
      <div
        v-else-if="view === 'history-conversation'"
        data-testid="agent-history-conversation"
      >
        <h1 class="text-title-large mb-2">
          {{ historyLabel || t('history') }}
        </h1>
        <conversation-review
          :key="String(route.query.conversation)"
          :owner="{ type: accountType, id: accountId }"
          :conversation-id="String(route.query.conversation)"
          @loaded="({ label }) => historyLabel = label"
        />
      </div>
      <agent-profile
        v-else-if="view === 'profile'"
        :agent="agent"
        :account-type="accountType"
        :account-id="accountId"
        :gated="isAdmin && !canConfigure"
      />
      <div
        v-else-if="view === 'memory'"
        data-testid="agent-memory-view"
      >
        <h1 class="text-title-large mb-2">
          {{ t('memory') }}
        </h1>
        <agent-memory-panel
          :agent="agent"
          :account-type="accountType"
          :account-id="accountId"
          :can-configure="canConfigure"
        />
      </div>
      <agent-tasks-tab
        v-else-if="view === 'tasks'"
        :agent="agent"
        :account-type="accountType"
        :account-id="accountId"
        :can-configure="canConfigure"
      />
      <agent-runs-tab
        v-else-if="view === 'runs'"
        :agent="agent"
        :account-type="accountType"
        :account-id="accountId"
      />
      <agent-run-view
        v-else-if="view === 'run'"
        :key="String(route.query.run)"
        :agent-id="agentId"
        :account-type="accountType"
        :account-id="accountId"
        :run-id="String(route.query.run)"
        @changed="followUpsFetch.refresh()"
        @label="label => runLabel = label"
      />

      <!-- Mounted once visited, then kept: unsaved edits survive a look at another view (a change of view
           is no route change, which the configuration's leave guard would catch). -->
      <div
        v-if="canConfigure && configureVisited"
        v-show="view === 'configure'"
      >
        <h1 class="text-title-large mb-2">
          {{ t('configure') }}
        </h1>
        <agent-configuration
          :agent="agent"
          :account-type="accountType"
          :account-id="accountId"
          :toggling="toggling"
          @changed="agentFetch.refresh()"
          @toggle-enabled="toggleEnabled"
          @delete="deleteDialog = true"
        />
      </div>

      <df-navigation-right>
        <agent-page-menu
          :view="view"
          :is-admin="isAdmin"
          :can-configure="canConfigure"
          :memory="viewer.memory"
          :follow-ups="followUps"
        />
      </df-navigation-right>

      <v-dialog
        v-model="deleteDialog"
        max-width="480"
      >
        <v-card :title="t('deleteTitle')">
          <v-card-text>{{ t('confirmDelete') }}</v-card-text>
          <v-card-actions>
            <v-spacer />
            <v-btn
              :disabled="deleting"
              :text="t('cancel')"
              variant="text"
              @click="deleteDialog = false"
            />
            <v-btn
              :loading="deleting"
              :text="t('delete')"
              color="warning"
              variant="flat"
              data-testid="autonomous-agent-delete-confirm"
              @click="remove()"
            />
          </v-card-actions>
        </v-card>
      </v-dialog>
    </template>
  </v-container>
</template>

<i18n lang="yaml">
en:
  agents: Agents
  conversations: Conversations
  history: Conversation history
  tasks: Planned tasks
  runs: Runs
  profile: Profile
  memory: Memory
  configure: Configuration
  enableFailed: The autonomous agent could not be switched on or off
  delete: Delete
  deleteTitle: Delete this autonomous agent?
  confirmDelete: Delete the autonomous agent, its conversations, its tasks and its identity?
  cancel: Cancel
  deleteFailed: The autonomous agent could not be deleted
  identityNotDeleted: "The identity of the autonomous agent could not be deleted from the directory: {reason}. Delete it there."
  notFound: This autonomous agent does not exist, or no longer does.
  notAllowed: You do not have access to this agent.
  loadFailed: This autonomous agent could not be loaded.
  continuedFrom: "Continued from the run of {task} on {date}"
  continuedFromHandled: "Continued from the run of {task} on {date}, now marked as handled."
  continuedFromRun: Continued from a task run
fr:
  agents: Agents
  conversations: Conversations
  history: Historique des conversations
  tasks: Tâches planifiées
  runs: Exécutions
  profile: Profil
  memory: Mémoire
  configure: Configuration
  enableFailed: L'agent autonome n'a pas pu être activé ou désactivé
  delete: Supprimer
  deleteTitle: Supprimer cet agent autonome ?
  confirmDelete: Supprimer l'agent, ses conversations, ses tâches et son identité ?
  cancel: Annuler
  deleteFailed: L'agent autonome n'a pas pu être supprimé
  identityNotDeleted: "L'identité de l'agent autonome n'a pas pu être supprimée de l'annuaire : {reason}. Supprimez-la depuis l'annuaire."
  notFound: Cet agent autonome n'existe pas, ou plus.
  notAllowed: Vous n'avez pas accès à cet agent.
  loadFailed: Cet agent autonome n'a pas pu être chargé.
  continuedFrom: "Suite de l'exécution de {task} du {date}"
  continuedFromHandled: "Suite de l'exécution de {task} du {date}, désormais marquée comme traitée."
  continuedFromRun: Suite d'une exécution de tâche
</i18n>

<script lang="ts" setup>
/**
 * One autonomous agent's page: a new conversation with it first, its other views in the main area by the
 * query's `view` (deep-linkable through the host's frame), and a right menu of the views this person has.
 * Whoever may instruct the agent reaches it (the agent's read is gated on that); an organization admin also
 * gets the organization's conversations with it, its planned tasks and runs, and its configuration.
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import DfNavigationRight from '@data-fair/lib-vuetify/navigation-right.vue'
import AgentMemoryPanel from '~/components/agent-memory-panel.vue'
import { useFetch } from '@data-fair/lib-vue/fetch.js'
import { getAccountRole, useSession } from '@data-fair/lib-vue/session.js'
import { useUiNotif } from '@data-fair/lib-vue/ui-notif.js'
import { useLocaleDayjs } from '@data-fair/lib-vue/locale-dayjs.js'
import AgentChat from '~/components/agent-chat.vue'
import ConversationReview from '~/components/conversation-review.vue'
import AgentConfiguration from '~/components/agent-page/agent-configuration.vue'
import AgentConversations from '~/components/agent-page/agent-conversations.vue'
import AgentHistory from '~/components/agent-page/agent-history.vue'
import AgentPageMenu from '~/components/agent-page/agent-page-menu.vue'
import AgentProfile from '~/components/agent-page/agent-profile.vue'
import AgentRunView from '~/components/agent-page/agent-run-view.vue'
import AgentTasksTab from '~/components/agent-page/agent-tasks-tab.vue'
import AgentRunsTab from '~/components/agent-page/agent-runs-tab.vue'
import { setBreadcrumbs } from '~/utils/breadcrumbs'
import { agentPageCrumbs } from '~/utils/agent-page-crumbs'
import { autonomousAgentEditDraft } from '~/utils/autonomous-agent-draft'
import { enrolmentErrorMessage } from '~/utils/autonomous-agent-enrolment-error'
import { apiErrorMessage } from '~/utils/api-error'
import { resolveView } from '~/utils/agent-page-view'
import { useAutonomousAgentEnrolment } from '~/composables/use-autonomous-agent-enrolment'
import { $apiPath, $fetch, $uiConfig } from '~/context'

const { t } = useI18n()
const { dayjs } = useLocaleDayjs()
const { sendUiNotif } = useUiNotif()
const route = useRoute('/[type]/[id]/agents/[agentId]/')
const router = useRouter()
const session = useSession()
const accountType = route.params.type as string
const accountId = route.params.id as string
const agentId = route.params.agentId as string

// An organization admin, as the API decides it (a superadmin in admin mode is one): the admin views.
const isAdmin = computed(() =>
  getAccountRole(session.state, { type: accountType as 'user' | 'organization', id: accountId }) === 'admin'
)

/**
 * Who may configure, as the write routes decide it: an org admin, and while the progressive rollout gate
 * is on, only a superadmin in admin mode. Offering a form whose every save the API refuses would be
 * pretending, so an admin blocked by the gate reads the profile, with the gate's notice.
 */
const canConfigure = computed(() =>
  isAdmin.value && (!$uiConfig.autonomousAgentsRequireAdminMode || !!session.state.user?.adminMode)
)

const agentUrl = `${$apiPath}/autonomous-agents/${accountType}/${accountId}/${agentId}`
// Readable by whoever may instruct the agent. The alert says what went wrong, so no notification on top of it.
const agentFetch = useFetch<any>(agentUrl, { notifError: false })
const agent = computed(() => agentFetch.data.value)
/**
 * A refusal reads as one: 403 for a person who may not instruct it, 400 when the page is opened on an account
 * that cannot own an agent at all (the host frames the page on the viewer's own account, so an outsider's
 * personal account lands here), 401 without a session.
 */
const unavailable = computed(() => {
  const status = (agentFetch.error.value as any)?.status
  if (status === 404) return t('notFound')
  if (status === 400 || status === 401 || status === 403) return t('notAllowed')
  return t('loadFailed')
})

const viewer = computed(() => ({ isAdmin: isAdmin.value, canConfigure: canConfigure.value, memory: !!agent.value?.memory?.enabled }))
const view = computed(() => resolveView(route.query, viewer.value))
const chatView = computed(() => view.value === 'chat' || view.value === 'conversation')
const configureVisited = ref(false)
watch(view, value => { if (value === 'configure') configureVisited.value = true }, { immediate: true })

// ---- the chat: its thread in the query while it is shown; the bare page is a new conversation ----

// The chat's thread, kept while another view is shown, so that going back to the chat does not reset it.
const lastConversation = ref<string>()
const queryConversation = computed(() => typeof route.query.conversation === 'string' ? route.query.conversation : undefined)
const chatConversationId = computed(() => chatView.value ? queryConversation.value : lastConversation.value)
const onConversation = (id: string | undefined) => {
  lastConversation.value = id
  if (!chatView.value || id === queryConversation.value) return
  router.replace({ query: id ? { view: 'conversation', conversation: id } : {} })
}

// The open thread's record: what continued it from a task run, and its title for the crumbs.
const threadsUrl = `${$apiPath}/conversations/${accountType}/${accountId}`
const threadsFetch = useFetch<{ results: any[] }>(() => view.value === 'conversation' ? threadsUrl : null, {
  query: { agentId },
  notifError: false
})
const conversation = computed(() => threadsFetch.data.value?.results.find(thread => thread.id === queryConversation.value))
// A thread started since the list was read (a run just continued, a first message): read it again.
watch(queryConversation, id => {
  if (id && threadsFetch.data.value && !conversation.value) threadsFetch.refresh()
})
const fromRunId = computed(() => chatView.value ? conversation.value?.fromRunId as string | undefined : undefined)
// Only an organization admin continues a run, and reads it.
const fromRunFetch = useFetch<any>(() => fromRunId.value && isAdmin.value ? `${agentUrl}/runs/${fromRunId.value}` : null, { notifError: false })
const continuedFrom = computed(() => {
  if (!fromRunId.value) return undefined
  const run = fromRunFetch.data.value?.id === fromRunId.value ? fromRunFetch.data.value : undefined
  if (!run) return { runId: fromRunId.value, text: t('continuedFromRun') }
  // Continuing an open follow-up closes it (markRunHandled 'continued'): said, not left to a vanishing badge.
  const key = run.handled?.how === 'continued' ? 'continuedFromHandled' : 'continuedFrom'
  return { runId: fromRunId.value, text: t(key, { task: run.taskTitle ?? conversation.value?.title, date: dayjs(run.startedAt).format('lll') }) }
})

// ---- the runs needing follow-up, the Runs item's badge ----

const followUpsFetch = useFetch<{ count: number }>(() => isAdmin.value ? `${agentUrl}/runs` : null, {
  query: { kind: 'task', followUp: 'open', size: 1 },
  notifError: false
})
const followUps = computed(() => followUpsFetch.data.value?.count ?? 0)

// ---- the on/off switch of the configuration's status block: saved at once, from the stored agent ----

const toggling = ref(false)
const toggleEnabled = async (enabled: boolean) => {
  toggling.value = true
  try {
    await $fetch(agentUrl, { method: 'PUT', body: { ...autonomousAgentEditDraft(agent.value), enabled }, credentials: 'include' })
  } catch (error) {
    sendUiNotif({ type: 'error', msg: apiErrorMessage(error) ?? t('enableFailed'), error: error as any })
  } finally {
    // re-read in both cases: on a failure the switch goes back to the stored state
    await agentFetch.refresh()
    toggling.value = false
  }
}

// ---- delete ----

const { removeIdentity } = useAutonomousAgentEnrolment(accountType, accountId)
const deleteDialog = ref(false)
const deleting = ref(false)
// Set once deleted: the page content (the configuration's leave guard with it) is gone before leaving.
const deleted = ref(false)
const remove = async () => {
  deleting.value = true
  try {
    // The agent first: if that fails, the agent keeps its working identity and nothing is half-done. Its
    // identity goes after, best effort: one whose subject names a deleted agent is inert (nothing signs
    // for it), so a directory that refuses only leaves the admin a clean-up to do there.
    const clientId = agent.value.nhi?.clientId
    await $fetch(agentUrl, { method: 'DELETE', credentials: 'include' })
    if (clientId) {
      try {
        await removeIdentity(clientId)
      } catch (error) {
        sendUiNotif({ type: 'warning', msg: t('identityNotDeleted', { reason: enrolmentErrorMessage(error) }) })
      }
    }
  } catch (error) {
    sendUiNotif({ type: 'error', msg: apiErrorMessage(error) ?? t('deleteFailed'), error: error as any })
    deleting.value = false
    return
  }
  deleted.value = true
  deleteDialog.value = false
  await nextTick()
  await router.push(`/${accountType}/${accountId}`)
}

// ---- the host's breadcrumbs, per view ----

// The open item of the views that show one, as each reads it.
const historyLabel = ref<string>()
const runLabel = ref<string>()
watch(() => route.query.conversation, () => { historyLabel.value = undefined })
watch(() => route.query.run, () => { runLabel.value = undefined })
const conversationLabel = computed(() => {
  const thread = conversation.value
  if (!thread) return undefined
  return thread.title || dayjs(thread.createdAt).format('lll')
})
const crumbItem = computed(() => {
  if (view.value === 'conversation') return conversationLabel.value
  if (view.value === 'history-conversation') return historyLabel.value
  if (view.value === 'run') return runLabel.value
  return undefined
})

watch([agent, isAdmin, view, crumbItem], ([value, admin, current, item]) => {
  if (!value) return
  setBreadcrumbs(agentPageCrumbs({
    view: current,
    agentId,
    agentTitle: value.title,
    isAdmin: admin,
    item,
    labels: {
      agents: t('agents'),
      conversations: t('conversations'),
      history: t('history'),
      tasks: t('tasks'),
      runs: t('runs'),
      profile: t('profile'),
      memory: t('memory'),
      configure: t('configure')
    }
  }))
}, { immediate: true })
</script>

<style scoped>
/* The host frames this page at a fixed height (data-fair's d-frame, resize="no"): the chat fills it. */
.agent-page__chat {
  display: flex;
  flex-direction: column;
  height: calc(100vh - 48px);
  min-height: 420px;
}
.agent-page__chat-body {
  flex: 1 1 0;
  min-height: 0;
}
</style>
