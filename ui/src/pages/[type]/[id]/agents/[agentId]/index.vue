<template>
  <v-container
    class="agent-page"
    data-iframe-height
  >
    <v-alert
      v-if="agentFetch.error.value"
      type="warning"
      variant="tonal"
      data-testid="autonomous-agent-unavailable"
      :text="unavailable"
    />

    <template v-else-if="agent && !deleted">
      <div
        class="d-flex flex-wrap align-center ga-3 mb-4"
        data-testid="agent-page-header"
      >
        <agent-avatar
          :avatar-url="agent.avatarUrl"
          :size="40"
        />
        <h1 class="text-h5">
          {{ agent.title }}
        </h1>
        <!-- Its identity is withheld from an instructor, whose chips would read "not enrolled". -->
        <autonomous-agent-state-chips
          v-if="isAdmin"
          :agent="agent"
        />
        <v-spacer />
        <!-- The agent's on/off state, not a field of the configuration: it saves at once, on its own. -->
        <v-switch
          v-if="canConfigure"
          :model-value="agent.enabled"
          :label="t('enabled')"
          :loading="toggling"
          :disabled="toggling"
          color="primary"
          density="compact"
          hide-details
          inline
          class="flex-grow-0"
          data-testid="autonomous-agent-enabled"
          @update:model-value="(value: boolean | null) => toggleEnabled(!!value)"
        />
      </div>

      <!-- The chat stays mounted under the other views: its socket and its thread survive a look at the runs,
           and "New conversation" resets the thread it is on. -->
      <div
        v-show="chatView"
        class="agent-page__chat"
      >
        <div
          v-if="continuedFrom"
          class="text-body-2 text-medium-emphasis mb-2"
          data-testid="agent-continued-from"
        >
          <router-link :to="{ query: { view: 'run', run: continuedFrom.runId } }">
            {{ continuedFrom.text }}
          </router-link>
        </div>
        <div class="agent-page__chat-body">
          <agent-chat
            v-if="chatReady"
            :is-admin="isAdmin"
            :agent-id="agentId"
            :conversation-id="chatConversationId"
            :avatar-url="agent.avatarUrl"
            :account-type="accountType"
            :account-id="accountId"
            @conversation="onConversation"
          />
        </div>
      </div>

      <agent-conversations
        v-if="view === 'conversations'"
        :agent-id="agentId"
        :account-type="accountType"
        :account-id="accountId"
        :is-admin="isAdmin"
      />
      <agent-profile
        v-else-if="view === 'profile'"
        :agent="agent"
        :account-type="accountType"
        :account-id="accountId"
      />
      <agent-tasks-tab
        v-else-if="view === 'tasks'"
        :agent="agent"
        :account-type="accountType"
        :account-id="accountId"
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
      />

      <v-alert
        v-if="view === 'configure' && !canConfigure"
        type="info"
        variant="tonal"
        data-testid="autonomous-agents-gated"
        :text="t('gated')"
      />
      <!-- Mounted once visited, then kept: unsaved edits survive a look at another view (a change of view
           is no route change, which the configuration's leave guard would catch). -->
      <agent-configuration
        v-if="canConfigure && configureVisited"
        v-show="view === 'configure'"
        :agent="agent"
        :account-type="accountType"
        :account-id="accountId"
        @changed="agentFetch.refresh()"
      />

      <df-navigation-right>
        <agent-page-menu
          :view="view"
          :is-admin="isAdmin"
          :can-configure="canConfigure"
          :follow-ups="followUps"
          @delete="deleteDialog = true"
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
              variant="text"
              :disabled="deleting"
              :text="t('cancel')"
              @click="deleteDialog = false"
            />
            <v-btn
              color="error"
              variant="flat"
              data-testid="autonomous-agent-delete-confirm"
              :loading="deleting"
              :text="t('delete')"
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
  enabled: Enabled
  enableFailed: The autonomous agent could not be switched on or off
  delete: Delete
  deleteTitle: Delete this autonomous agent?
  confirmDelete: Delete the autonomous agent, its conversations, its tasks and its identity?
  cancel: Cancel
  deleteFailed: The autonomous agent could not be deleted
  identityNotDeleted: "The identity of the autonomous agent could not be deleted from the directory: {reason}. Delete it there."
  gated: Autonomous agents are still being rolled out. A superadmin in admin mode configures them for now.
  notFound: This autonomous agent does not exist, or no longer does.
  notAllowed: You are not allowed to see this autonomous agent.
  loadFailed: This autonomous agent could not be loaded.
  continuedFrom: "Continued from the run of {task} on {date}"
  continuedFromRun: Continued from a task run
fr:
  agents: Agents
  enabled: Activé
  enableFailed: L'agent autonome n'a pas pu être activé ou désactivé
  delete: Supprimer
  deleteTitle: Supprimer cet agent autonome ?
  confirmDelete: Supprimer l'agent, ses conversations, ses tâches et son identité ?
  cancel: Annuler
  deleteFailed: L'agent autonome n'a pas pu être supprimé
  identityNotDeleted: "L'identité de l'agent autonome n'a pas pu être supprimée de l'annuaire : {reason}. Supprimez-la depuis l'annuaire."
  gated: Les agents autonomes sont en cours de déploiement progressif. Pour l'instant, un superadministrateur en mode administration les configure.
  notFound: Cet agent autonome n'existe pas, ou plus.
  notAllowed: Vous n'êtes pas autorisé à voir cet agent autonome.
  loadFailed: Cet agent autonome n'a pas pu être chargé.
  continuedFrom: "Suite de l'exécution de {task} du {date}"
  continuedFromRun: Suite d'une exécution de tâche
</i18n>

<script lang="ts" setup>
/**
 * One autonomous agent's page: the chat with it first, its other views in the main area by the query's
 * `view` (deep-linkable through the host's frame), and a right menu of the views this person has. Whoever
 * may instruct the agent reaches it (the agent's read is gated on that); an organization admin also gets
 * its planned tasks, runs, configuration and deletion.
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import DfNavigationRight from '@data-fair/lib-vuetify/navigation-right.vue'
import { useFetch } from '@data-fair/lib-vue/fetch.js'
import { getAccountRole, useSession } from '@data-fair/lib-vue/session.js'
import { useUiNotif } from '@data-fair/lib-vue/ui-notif.js'
import { useLocaleDayjs } from '@data-fair/lib-vue/locale-dayjs.js'
import AgentChat from '~/components/AgentChat.vue'
import AgentAvatar from '~/components/AgentAvatar.vue'
import AgentConfiguration from '~/components/agent-page/AgentConfiguration.vue'
import AgentConversations from '~/components/agent-page/AgentConversations.vue'
import AgentPageMenu from '~/components/agent-page/AgentPageMenu.vue'
import AgentProfile from '~/components/agent-page/AgentProfile.vue'
import AgentRunView from '~/components/agent-page/AgentRunView.vue'
import AgentTasksTab from '~/components/agent-page/AgentTasksTab.vue'
import AgentRunsTab from '~/components/agent-page/AgentRunsTab.vue'
import AutonomousAgentStateChips from '~/components/AutonomousAgentStateChips.vue'
import { setBreadcrumbs } from '~/utils/breadcrumbs'
import { autonomousAgentEditDraft } from '~/utils/autonomous-agent-draft'
import { enrolmentErrorMessage } from '~/utils/autonomous-agent-enrolment-error'
import { apiErrorMessage } from '~/utils/api-error'
import { legacyQuery, resolveView } from '~/utils/agent-page-view'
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

// Links of earlier versions (the former tabs, notification urls among them): on to the view they meant.
const legacy = legacyQuery(route.query)
if (legacy) router.replace({ query: legacy as Record<string, string> })

// An organization admin, as the API decides it (a superadmin in admin mode is one): the admin views.
const isAdmin = computed(() =>
  getAccountRole(session.state, { type: accountType as 'user' | 'organization', id: accountId }) === 'admin'
)

/**
 * Who may configure, as the routes decide it: an org admin, and while the progressive rollout gate
 * is on, only a superadmin in admin mode. Offering a form whose every save the API refuses would be
 * pretending, so an admin blocked by the gate is told why instead.
 */
const canConfigure = computed(() =>
  isAdmin.value && (!$uiConfig.autonomousAgentsRequireAdminMode || !!session.state.user?.adminMode)
)

const agentUrl = `${$apiPath}/autonomous-agents/${accountType}/${accountId}/${agentId}`
// Readable by whoever may instruct the agent: anyone else gets the 403 notice. The alert says what went
// wrong, so no notification on top of it.
const agentFetch = useFetch<any>(agentUrl, { notifError: false })
const agent = computed(() => agentFetch.data.value)
const unavailable = computed(() => {
  const status = (agentFetch.error.value as any)?.status
  return status === 404 ? t('notFound') : status === 403 ? t('notAllowed') : t('loadFailed')
})

const view = computed(() => resolveView(route.query, isAdmin.value))
const chatView = computed(() => view.value === 'chat' || view.value === 'conversation')
const configureVisited = ref(false)
watch(view, value => { if (value === 'configure') configureVisited.value = true }, { immediate: true })

// ---- the chat: its thread in the query while it is shown ----

// The chat's thread, kept while another view is shown, so that going back to the chat does not reset it.
const lastConversation = ref<string>()
const queryConversation = computed(() => typeof route.query.conversation === 'string' ? route.query.conversation : undefined)
const chatConversationId = computed(() => chatView.value ? queryConversation.value : lastConversation.value)
const onConversation = (id: string | undefined) => {
  lastConversation.value = id
  if (!chatView.value || id === queryConversation.value) return
  router.replace({ query: id ? { view: 'conversation', conversation: id } : {} })
}

/**
 * A page opened on the bare chat (a fresh tab, a dashboard link) opens the person's most recent thread with
 * the agent, else a new one. This applies once, at the opening: a later bare chat is "New conversation"
 * from the menu, which must stay new. The chat waits for this, or it would resume the tab's own thread first.
 */
const chatReady = ref(true)
if (!legacy && view.value === 'chat' && !queryConversation.value) {
  chatReady.value = false
  // A few, not one: the list keeps threads whose first message never came, which are not history.
  $fetch<{ results: any[] }>(`${$apiPath}/conversations/${accountType}/${accountId}`, { query: { agentId, size: 10 }, credentials: 'include' })
    .then(async ({ results }) => {
      const latest = results.find(thread => (thread.messageSeq ?? 0) > 0)
      // unless the person moved on meanwhile
      if (latest && view.value === 'chat' && !queryConversation.value) {
        await router.replace({ query: { view: 'conversation', conversation: latest.id } })
      }
    })
    // a refusal is the agent's read's to report (the 403 notice); the chat then opens as before
    .catch(() => {})
    .finally(() => { chatReady.value = true })
}

// A thread continued from a task run says so, and links to the run.
const threadsUrl = `${$apiPath}/conversations/${accountType}/${accountId}`
const threadsFetch = useFetch<{ results: any[] }>(() => queryConversation.value ? threadsUrl : null, {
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
  const text = run
    ? t('continuedFrom', { task: run.taskTitle ?? conversation.value?.title, date: dayjs(run.startedAt).format('lll') })
    : t('continuedFromRun')
  return { runId: fromRunId.value, text }
})

// ---- the runs needing follow-up, the Runs item's badge ----

const followUpsFetch = useFetch<{ count: number }>(() => isAdmin.value ? `${agentUrl}/runs` : null, {
  query: { kind: 'task', followUp: 'open', size: 1 },
  notifError: false
})
const followUps = computed(() => followUpsFetch.data.value?.count ?? 0)

// ---- the on/off switch: saved at once, from the stored agent, never from the configuration's draft ----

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

watch([agent, isAdmin], ([value, admin]) => {
  if (!value) return
  // Host routes: data-fair frames the account page at /agents-activity, named Agents there. That page is
  // for admins: anyone else gets the crumb without a link.
  setBreadcrumbs([
    admin ? { text: t('agents'), to: '/agents-activity' } : { text: t('agents') },
    { text: value.title }
  ])
}, { immediate: true })
</script>

<style scoped>
/* The host frames this page at a fixed height (data-fair's d-frame, resize="no"): the chat fills it. */
.agent-page__chat {
  display: flex;
  flex-direction: column;
  height: calc(100vh - 120px);
  min-height: 420px;
}
.agent-page__chat-body {
  flex: 1 1 0;
  min-height: 0;
}
</style>
