<template>
  <v-card
    :border="0"
    class="agent-chat d-flex flex-column"
  >
    <agent-chat-header
      :is-admin="isAdmin"
      :title="chatTitle"
      :elevated="headerElevated"
      :agents="agents"
      :agent-picker-enabled="multiAgent"
      :active-agent-id="chat.activeAgentId.value"
      :conversations="conversations"
      :active-conversation-id="chat.conversationId.value"
      :history-enabled="signedIn"
      @show-debug="showDebugDialog = true"
      @reset="handleReset"
      @select-agent="handleSelectAgent"
      @select-conversation="handleSelectConversation"
      @new-conversation="handleNewConversation"
    />

    <agent-memory-dialog
      v-if="audited && signedIn"
      v-model="memoryDialog"
      :agent="memoryAgent"
      :account-type="accountType"
      :account-id="accountId"
      :can-configure="false"
    />

    <agent-chat-messages
      v-if="messages.length"
      :messages="messages"
      :is-streaming="isStreaming"
      :activity="activity"
      :chat-error="chatError"
      :welcome-text="t('welcome')"
      :tool-title="toolTitle"
      :action-visible-prompt="actionVisiblePrompt"
      :agent-path="agentPath"
      data-testid="agent-chat-transcript"
      mermaid-enabled
      @navigate="url => sendDFrameMessage({ type: 'navigate', url })"
      @fix-mermaid="handleFixMermaid"
      @mermaid-error="handleMermaidError"
      @decide-approval="d => chat.decideApproval(d.approvalId, d.approved)"
      @update:scrolled="value => headerElevated = value"
    />

    <!-- The empty state: centered with the composer, by the spacer below it. -->
    <div
      v-else
      class="flex-grow-1 d-flex flex-column align-center justify-end"
      style="min-height: 0"
    >
      <v-alert
        v-if="chatError"
        :text="chatError"
        type="error"
        variant="tonal"
        density="comfortable"
        class="mx-4 mb-4 flex-0-0 align-self-stretch"
        data-testid="agent-chat-error"
      />
      <p
        v-if="showWelcome"
        class="text-body-medium text-medium-emphasis text-center mb-4"
      >
        {{ t('welcome') }}
      </p>
    </div>

    <v-card
      v-if="heldAction"
      data-testid="agent-chat-held-action"
      variant="tonal"
      color="primary"
      density="compact"
      class="mx-4 mb-2 flex-0-0"
    >
      <v-card-text class="pb-0 text-body-medium">
        {{ t('heldAction', { assistant: heldAssistantTitle, agent: heldAgentTitle }) }}
        <div class="mt-1 font-italic">
          {{ heldAction.visiblePrompt }}
        </div>
      </v-card-text>
      <v-card-actions class="justify-end flex-wrap px-4">
        <v-btn
          variant="text"
          size="small"
          data-testid="agent-chat-held-action-dismiss"
          @click="heldAction = null"
        >
          {{ t('heldActionDismiss') }}
        </v-btn>
        <v-btn
          variant="flat"
          color="primary"
          size="small"
          data-testid="agent-chat-held-action-confirm"
          @click="confirmHeldAction"
        >
          {{ t('heldActionConfirm', { assistant: heldAssistantTitle }) }}
        </v-btn>
      </v-card-actions>
    </v-card>

    <!-- Another tab opened this conversation: only one tab follows it (it runs on that page's tools).
         In place of the composer, which could send nothing anywhere from here. -->
    <v-card
      v-if="chatDisplaced"
      data-testid="agent-chat-displaced"
      variant="tonal"
      color="primary"
      density="compact"
      class="mx-4 mb-2 flex-0-0"
    >
      <v-card-text class="pb-0 text-body-medium">
        {{ t('displaced') }}
      </v-card-text>
      <v-card-actions class="justify-end flex-wrap px-4">
        <v-btn
          variant="flat"
          color="primary"
          size="small"
          data-testid="agent-chat-continue-here"
          @click="chat.continueHere()"
        >
          {{ t('continueHere') }}
        </v-btn>
      </v-card-actions>
    </v-card>

    <!-- ONE composer, outside the branches: the first message arriving (a restored conversation, the first
         answer) does not replace it, so nothing typed, focused or being filled in is lost. -->
    <agent-chat-input
      v-if="!chatBlocked && !chatDisplaced"
      :is-streaming="isStreaming"
      :waiting-for-user="isWaitingForUser"
      @send="handleSend"
      @abort="handleAbort"
    />
    <!-- Under the composer, where the message is written. Not dismissible: it states a standing fact about every message sent here (shared/agent-audit.ts).
         One line whatever the width, as chat products state such a fact; the explanation is a click away. -->
    <div
      v-if="audited"
      data-testid="agent-chat-audited-notice"
      class="d-flex align-center justify-center ga-1 px-3 pb-2 text-body-medium text-medium-emphasis text-no-wrap"
    >
      <v-icon
        :icon="mdiEyeOutline"
        size="small"
      />
      <span class="text-truncate">{{ t('auditedShort') }}</span>
      <v-menu
        location="top"
        transition="fade-transition"
        max-width="320"
      >
        <template #activator="{ props: menuProps }">
          <a
            href="#"
            data-testid="agent-chat-audited-details"
            v-bind="menuProps"
            @click.prevent
          >{{ t('details') }}</a>
        </template>
        <v-card class="pa-3 text-body-medium">
          {{ t('auditedNotice') }}
          <!-- What it remembers is what it may repeat: instructors read it, admins change it on the agent's page. -->
          <div
            v-if="signedIn"
            class="mt-2"
          >
            <a
              href="#"
              data-testid="agent-chat-memory"
              @click.prevent="memoryDialog = true"
            >{{ t('seeMemory') }}</a>
          </div>
        </v-card>
      </v-menu>
    </div>
    <div
      v-if="!messages.length"
      class="flex-grow-1"
    />

    <agent-chat-debug-dialog
      v-model="showDebugDialog"
      :page-tools="chat.tools.value"
      :conversation-id="chat.conversationId.value"
      :agent-id="chat.activeAgentId.value"
      :is-admin="isAdmin"
      :audited="audited"
      :account-type="accountType"
      :account-id="accountId"
      :conversation-cost="chat.conversationCost.value"
      :usage-version="chat.usageVersion.value"
      :fetch-self-usage="chat.fetchSelfUsage"
    />

    <review-consent-sheet :audited="audited" />
  </v-card>
</template>

<i18n lang="yaml">
en:
  auditedShort: Conversation not private
  details: Details
  auditedNotice: Conversations with this agent are not private. Administrators of the organization can review them, and the agent may remember what is said here and repeat it to the other people it talks with.
  seeMemory: See what it remembers
  defaultTitle: Assistant
  welcome: How can I help you?
  moderationRefusal: "This message was declined by content moderation — it appears to fall outside what this assistant is meant to help with. Try rephrasing if you think this is a mistake."
  fixMermaidVisible: "Please fix the diagram that failed to render."
  fixMermaidAuto: "The diagram failed to render, fixing it automatically…"
  quota_daily: "Your daily AI quota is used up. It resets on {date}."
  quota_weekly: "Your weekly AI quota is used up. It resets on {date}."
  quota_monthly: "Your monthly AI quota is used up. It resets on {date}."
  quotaShared: "The AI quota shared by visitors is used up. It resets on {date}."
  quotaAccount: "This account's AI budget is exhausted until {date}."
  heldAction: "This request from the page is for {assistant}. Your conversation with {agent} stays in the history."
  heldActionConfirm: "Ask {assistant}"
  heldActionDismiss: Dismiss
  displaced: This conversation continues in another tab.
  continueHere: Continue here
  thisAgent: this agent
fr:
  auditedShort: Conversation non privée
  details: Détails
  auditedNotice: Les conversations avec cet agent ne sont pas privées. Les administrateurs de l'organisation peuvent les consulter, et l'agent peut se souvenir de ce qui est dit ici et le répéter aux autres personnes avec qui il échange.
  seeMemory: Voir ce dont il se souvient
  defaultTitle: Assistant
  welcome: Comment puis-je vous aider ?
  moderationRefusal: "Ce message a été refusé par la modération de contenu — il semble sortir du cadre de ce que cet assistant peut faire. Reformulez votre demande si vous pensez qu'il s'agit d'une erreur."
  fixMermaidVisible: "Corrige le diagramme qui n'a pas pu s'afficher."
  fixMermaidAuto: "Le diagramme n'a pas pu s'afficher, correction automatique en cours…"
  quota_daily: "Votre quota IA du jour est épuisé. Il sera réinitialisé le {date}."
  quota_weekly: "Votre quota IA de la semaine est épuisé. Il sera réinitialisé le {date}."
  quota_monthly: "Votre quota IA du mois est épuisé. Il sera réinitialisé le {date}."
  quotaShared: "Le quota IA partagé par les visiteurs est épuisé. Il sera réinitialisé le {date}."
  quotaAccount: "Le budget IA de ce compte est épuisé jusqu'au {date}."
  heldAction: "Cette demande de la page s'adresse à {assistant}. Votre conversation avec {agent} restera dans l'historique."
  heldActionConfirm: "Demander à {assistant}"
  heldActionDismiss: Ignorer
  displaced: Cette conversation se poursuit dans un autre onglet.
  continueHere: Continuer ici
  thisAgent: cet agent
</i18n>

<script lang="ts" setup>
import { createToolTitleMemo } from '../composables/tool-titles'
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { mdiEyeOutline } from '@mdi/js'
import { useI18n } from 'vue-i18n'
import { useSession } from '@data-fair/lib-vue/session.js'
import { useVueRouterDFrameContent } from '@data-fair/frame/lib/vue-router/d-frame-content.js'
import { isAuditedAgentId, isPersonalAgentId, PORTAL_ASSISTANT_ID, BACK_OFFICE_ASSISTANT_ID } from '@agents/shared/agent-audit'
import { useSessionChat } from '~/composables/use-session-chat'
import type { ChatMessage } from '~/utils/chat-message'
import { formatMermaidFix, shouldAutoFixMermaid, MERMAID_AUTO_FIX_BUDGET } from '~/utils/mermaid-fix'
import type { MermaidFailure } from '~/utils/mermaid'
import { getTabChannelId, getAgentInitConfig } from '@data-fair/lib-vue-agents'
import type { AgentChatMessage } from '@data-fair/lib-vuetify-agents/types.js'
import AgentChatHeader from './agent-chat/AgentChatHeader.vue'
import AgentChatMessages from './agent-chat/AgentChatMessages.vue'
import AgentChatInput from './agent-chat/AgentChatInput.vue'
import AgentChatDebugDialog from './agent-chat/AgentChatDebugDialog.vue'
import ReviewConsentSheet from './agent-chat/ReviewConsentSheet.vue'
import AgentMemoryDialog from './AgentMemoryDialog.vue'
import { canSendNow } from '~/composables/chat-send'
import type { AgentOption, ConversationSummary } from '~/utils/chat-agents'
import { $apiPath, $fetch } from '~/context'

const props = defineProps<{
  isAdmin?: boolean
  title?: string
  /**
   * Which agent to talk to: a personal assistant (`portal-assistant`, `back-office-assistant`) or a
   * configured agent's id. Unset: the back-office assistant in back-office mode, the portal one otherwise.
   * The server resolves its persona and instructions.
   */
  agentId?: string
  narrowViewport?: boolean
  initialMessages?: ChatMessage[]
  accountType: string
  accountId: string
  /**
   * Back-office mode: offer the agent switcher and the person's conversation history.
   *
   * The host sets it (the embeddable components carry an `agents` prop that lands here as a query
   * parameter). Front-office embeds leave it off and stay exactly as they were: one agent, one thread.
   */
  multiAgent?: boolean
}>()

// Initial configuration written by the host page (drawer/menu) before this iframe
// loaded; read once on mount via the per-chat `initConfig` key in our own URL, so
// several chats in one tab don't clobber each other. Takes precedence over props.
const initConfigKey = new URLSearchParams(window.location.search).get('initConfig')
const initConfig = initConfigKey ? getAgentInitConfig(initConfigKey) : undefined

const { t, locale } = useI18n()
const session = useSession()

/**
 * The name of the agent this chat was opened on, read from the server.
 *
 * Without it a page pointed at an autonomous agent still says "Assistant": the header had only the
 * host's window title, and the back-office picker's titles come from a list only the multi-agent mode
 * loads. The title is not merely cosmetic — it is how a person confirms WHICH agent answered.
 *
 * Precedence stays host-first (`initConfig.title`, then `?title=`), because a host that named its
 * window meant it; only when nobody named it does the agent name the chat.
 */
const resolvedAgentTitle = ref<string | null>(null)
// `||`, not `??`: the page's search-param helper yields '' when the parameter is absent, so a nullish
// check would stop at an empty host title and never reach the agent's name.
const chatTitle = computed(() => {
  const named = initConfig?.title?.trim() || props.title?.trim()
  return named || resolvedAgentTitle.value || t('defaultTitle')
})

/**
 * Facts about this surface, in ENGLISH and not through i18n.
 *
 * They are addressed to the model, not to the person, and they used to be localized — which meant the
 * assistant's instructions themselves differed by UI language, so a French user and an English user
 * got measurably different behaviour from the same build. The person's language travels as its own
 * fact (`language` below) and the model answers in it; how it should format is one instruction for
 * everyone.
 */
const NARROW_SURFACE = 'a narrow chat widget: keep answers compact, with short paragraphs and simple bullet lists, and avoid tables, wide code blocks and verbose output'

const MERMAID_SUPPORT = [
  'this host renders Mermaid fenced code blocks (```mermaid), so diagrams and charts may be used in answers.',
  'Prefer simple XY charts (xychart-beta) for quantitative data such as trends and comparisons, and only use a diagram when it genuinely aids understanding — otherwise answer with prose or a table.',
  // The guardrail, carried over verbatim in substance: it is the part that stops a chart from
  // inventing its own data, which is the failure that makes a chart worse than no chart.
  "A chart's values must come from data actually queried with the tools — never invented, estimated, or placeholder numbers; without the values, do not draw the chart.",
  'XY charts follow this exact syntax:\n```mermaid\nxychart-beta\n  title "Revenue"\n  x-axis [jan, feb, mar]\n  y-axis "USD" 0 --> 100\n  bar [20, 50, 90]\n  line [20, 50, 90]\n```'
].join(' ')

/**
 * The context this chat's surroundings add, reported as HOST STATE rather than spliced into a prompt.
 *
 * It used to be concatenated onto a client-built system prompt. The prompt is the server's now, and
 * the server does not know any of this — the person's language, which organization they are in, that
 * the chat is a narrow strip rather than a page, whether this host renders diagrams. So it travels on
 * the channel that exists for exactly this: facts the page knows and the model needs.
 *
 * This is a better home than the prompt was, for a reason worth recording: these are OBSERVATIONS
 * about the situation, and they change while a conversation is open. Someone widening the drawer or
 * switching language used to need a conversation reset for the prompt to be uniform; as state, the
 * next turn simply sees the new value.
 *
 * The user's NAME stays out, as it did before: it has no bearing on the assistant's behaviour and it
 * is a privacy concern to hand to a provider.
 */
const hostContext = computed<Record<string, string | null>>(() => {
  const orgName = session.state.account?.name
  const depName = session.state.account?.departmentName
  return {
    language: session.state.lang || 'fr',
    organization: props.accountType === 'organization' && orgName
      ? (depName ? `${orgName}, department ${depName}` : orgName)
      : null,
    // Null WITHDRAWS the fact, which is the difference between "this chat is a wide page" and "nobody
    // said how wide it is" — only the first should make the assistant stop keeping its answers narrow.
    surface: props.narrowViewport ? NARROW_SURFACE : null,
    diagrams: MERMAID_SUPPORT
  }
})

const chat = useSessionChat({
  accountType: props.accountType,
  accountId: props.accountId,
  // The page's `?agentId=` first, then the embedding component's init config: the drawer, menu and
  // block write `agentId` there, and it used to be read for `title` only, so an embedded chat always
  // talked to the personal assistant whatever agent its host had named.
  // Unnamed (the page passes `''` without `?agentId=`), the office decides which personal assistant: the
  // host cannot, as the back office is a path on the main portal's domain.
  agentId: props.agentId || initConfig?.agentId || (props.multiAgent ? BACK_OFFICE_ASSISTANT_ID : PORTAL_ASSISTANT_ID),
  // In the back office, a reload reopens the last conversation even when it was with another agent.
  resumeAnyAgent: !!props.multiAgent && !props.agentId && !initConfig?.agentId,
  initialMessages: props.initialMessages,
  // The picker's own conversations are titled by the date; a host chat title would name every
  // thread of an agent identically, which is exactly what a history list cannot afford.
  ...(chatTitle.value && !props.multiAgent ? { title: chatTitle.value } : {}),
  anonymous: !session.state.user,
  // Main's #74 quota sentences, and the moderation refusal, in the chat's language. The server stores
  // the English text beside these fields, so anything this cannot phrase stays readable.
  formatRefusal: (refusal) => {
    if (refusal.kind === 'moderation') return t('moderationRefusal')
    // Without a reset date the sentences would read "resets on ."
    if (!refusal.resetsAt) return undefined
    const date = new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(refusal.resetsAt))
    if (refusal.scope === 'account') return t('quotaAccount', { date })
    if (refusal.scope === 'untrusted') return t('quotaShared', { date })
    return t(`quota_${refusal.period ?? 'monthly'}`, { date })
  }
})

const audited = computed(() => isAuditedAgentId(chat.activeAgentId.value))
const memoryDialog = ref(false)
const memoryAgent = computed(() => {
  const id = chat.activeAgentId.value
  return id ? { id, title: agents.value.find(agent => agent.id === id)?.title ?? chatTitle.value } : null
})
// Where an approval card reads the task a planning call would change. The personal assistant has no tasks.
const agentPath = computed(() => isPersonalAgentId(chat.activeAgentId.value)
  ? undefined
  : `${$apiPath}/autonomous-agents/${props.accountType}/${props.accountId}/${chat.activeAgentId.value}`)

/**
 * The header's agent list and the person's conversation history.
 *
 * History is offered to every signed-in person, front office included: it costs nothing to a visitor
 * who never opens it, and "where was I with this agent" is the same question whatever the embed. The
 * PICKER stays back-office — portals keep the mono-agent shape.
 *
 * Both are conveniences over the chat itself: a failure to read either leaves the chat usable, so
 * neither is allowed to surface as the chat's error.
 */
const agents = ref<AgentOption[]>([])
const conversations = ref<ConversationSummary[]>([])

// History is for people, not visitors: an anonymous thread lives only as long as its socket, so
// there is never one to list. The agent list doubles as the history's label source.
const signedIn = computed(() => !!session.state.user)

const loadConversations = async () => {
  if (!signedIn.value) return
  try {
    const res = await $fetch<{ results: ConversationSummary[] }>(
      `${$apiPath}/conversations/${props.accountType}/${props.accountId}`,
      { credentials: 'include' })
    conversations.value = res.results ?? []
  } catch { /* history is convenience, not a gate */ }
}

const loadAgents = async () => {
  if (!signedIn.value) return
  try {
    const res = await $fetch<{ results: AgentOption[] }>(
      `${$apiPath}/conversations/${props.accountType}/${props.accountId}/agents`,
      { credentials: 'include' })
    agents.value = res.results ?? []
    // The chat may have been opened naming an agent the caller can no longer use (a revoked grant, a
    // host link built by an admin). With no conversation open yet, land on one that is actually
    // offered rather than letting the first message fail on a creation the picker said was possible.
    // A conversation already resumed from the server names its own agent and must not be relabelled.
    const active = chat.activeAgentId.value
    if (props.multiAgent && !chat.conversationId.value && agents.value.length && !agents.value.some(agent => agent.id === active)) {
      chat.setActiveAgent(agents.value[0].id)
    }
  } catch { /* the single agent the chat was opened with stays the fallback */ }
}

/**
 * Who was this chat opened on?
 *
 * The picker's list carries titles too, but only for the agents it offers — a chat may have been
 * pointed at one disabled agent (the admin's Open link), which still has a name even though it must
 * not run, and the list drops it. The configured-agent route answers for both. The personal assistant
 * has no document there; its name is the built-in one the fallback title uses, so it is not asked.
 */
const resolveAgentTitle = async () => {
  const agentId = props.agentId ?? initConfig?.agentId
  if (!agentId || isPersonalAgentId(agentId) || !session.state.user) return
  try {
    const agent = await $fetch<{ title: string }>(
      `${$apiPath}/autonomous-agents/${props.accountType}/${props.accountId}/${agentId}`,
      { credentials: 'include' })
    resolvedAgentTitle.value = agent.title
  } catch { /* not a configured agent on this account, or not ours to read: the default stands */ }
}

const handleSelectAgent = async (agentId: string) => {
  await chat.switchAgent(agentId)
  await loadConversations()
}

const handleNewConversation = async () => {
  await chat.reset()
  await loadConversations()
}

const handleSelectConversation = (conversation: ConversationSummary) => {
  chat.openConversation(conversation.agentId, conversation.id)
}

// A thread becomes history once its first message is stored. The composed transcript arrives as
// frames, so the end of a turn is the moment the list can gain a row (a thread's first message) or
// change order — and it is the only moment either can happen.
watch(() => chat.status.value, status => { if (status === 'ready') loadConversations() })

// Reported on attach and whenever it changes. `immediate` matters: the first turn is the one most
// likely to ask "what is this?", and a report that only fired on CHANGE would leave that turn blind.
watch(hostContext, context => { chat.reportHostState(context) }, { immediate: true, deep: true })

const actionVisiblePrompt = ref<string | null>(null)

// Replenished on every genuine user turn (typed send or action session) so each turn gets
// its own automatic-fix budget; a model that keeps emitting broken diagrams within one turn
// can't loop (see shouldAutoFixMermaid), it falls back to the manual "fix this diagram"
// button. Declared here — before the synchronous pending-action block below can call
// startActionSession during setup — so it is never read in its temporal dead zone.
const mermaidAutoFixBudget = ref(MERMAID_AUTO_FIX_BUDGET)

const messages = computed(() => chat.messages.value)
const isStreaming = computed(() => chat.status.value === 'streaming')
const activity = computed(() => chat.activity.value)
const isWaitingForUser = computed(() => chat.isWaitingForUser.value)
const chatError = computed(() => chat.error.value)
// A conversation that could not be opened: no composer nor welcome, which would invite a message that cannot go anywhere.
const chatBlocked = computed(() => chat.blocked.value)
const chatDisplaced = computed(() => chat.displaced.value)

const showDebugDialog = ref(false)

// Raised header shadow, toggled by the messages transcript's scroll position.
const headerElevated = ref(false)

// Emit status messages to parent d-frame
const inIframe = window.parent !== window
const dFrameContent = useVueRouterDFrameContent()

function sendDFrameMessage (msg: AgentChatMessage) {
  if (inIframe) dFrameContent.sendMessage(msg)
}

// Welcome message gating: delay in iframe to allow start-session to suppress it
const welcomeDelayDone = ref(!inIframe)
const sessionStarted = ref(false)
let welcomeTimeout: ReturnType<typeof setTimeout> | null = null

onMounted(() => {
  if (inIframe) {
    welcomeTimeout = setTimeout(() => {
      welcomeDelayDone.value = true
    }, 200)
  }
  if (signedIn.value) {
    loadAgents()
    loadConversations()
    resolveAgentTitle()
  }
})

const showWelcome = computed(() => {
  if (sessionStarted.value || chatBlocked.value) return false
  return welcomeDelayDone.value
})

// Action buttons address the page's assistant (see sendActionPrompt). A chat opened on a configured
// agent — an autonomous one, working through MCP with its own identity — never takes them, and leaves a
// pending one in place for the assistant's chat of the same tab.
const pinnedAgentId = props.agentId || initConfig?.agentId
const takesActions = !pinnedAgentId || isPersonalAgentId(pinnedAgentId)

// Listen for action messages via BroadcastChannel
const actionChannelId = getTabChannelId()
const actionChannel = new BroadcastChannel(actionChannelId)
actionChannel.onmessage = (event: MessageEvent) => {
  const data = event.data
  if (!data || data.channel !== actionChannelId) return

  if (data.type === 'agent-start-session' && takesActions) {
    sessionStarted.value = true
    if (welcomeTimeout) {
      clearTimeout(welcomeTimeout)
      welcomeTimeout = null
    }
    startActionSession(data.visiblePrompt, data.hiddenContext)
  } else if (data.type === 'agent-session-cleared') {
    handleSessionCleared()
  }
}

// On mount, check for a pending action stored in sessionStorage
// (handles case where the BroadcastChannel message was sent before this iframe loaded)
const pendingAction = takesActions ? sessionStorage.getItem('df-agent-pending-action') : null
if (pendingAction) {
  try {
    const data = JSON.parse(pendingAction)
    if (data.type === 'agent-start-session' && data.visiblePrompt) {
      sessionStarted.value = true
      if (welcomeTimeout) {
        clearTimeout(welcomeTimeout)
        welcomeTimeout = null
      }
      startActionSession(data.visiblePrompt, data.hiddenContext)
    }
  } catch { /* ignore malformed data */ }
}

onUnmounted(() => {
  actionChannel.close()
})

/**
 * A button's request that would leave the conversation on screen, held until the person says so.
 *
 * A button asks the assistant (sendActionPrompt). When the chat already shows a conversation with
 * another agent, moving to the assistant without a word replaced what the person was reading — and
 * stopped that agent's turn — for a click elsewhere on the page. So the chat asks, in place. A
 * conversation the chat only resumed by itself is left without asking (actionLeavesConversation).
 */
const heldAction = ref<{ visiblePrompt: string, hiddenContext: string } | null>(null)
const agentTitle = (id: string | undefined) => agents.value.find(agent => agent.id === id)?.title
const heldAssistantTitle = computed(() => agentTitle(chat.assistantId) ?? t('defaultTitle'))
const heldAgentTitle = computed(() => agentTitle(chat.activeAgentId.value) ?? t('thisAgent'))
// Any other move of the chat (the picker, the history, a reset) answers the question by itself.
watch([() => chat.activeAgentId.value, () => chat.conversationId.value], () => { heldAction.value = null })

async function startActionSession (visiblePrompt: string, hiddenContext: string) {
  sessionStorage.removeItem('df-agent-pending-action')
  if (await chat.actionLeavesConversation()) {
    heldAction.value = { visiblePrompt, hiddenContext }
    return
  }
  runAction(visiblePrompt, hiddenContext)
}

function confirmHeldAction () {
  const held = heldAction.value
  heldAction.value = null
  if (held) runAction(held.visiblePrompt, held.hiddenContext)
}

function runAction (visiblePrompt: string, hiddenContext: string) {
  // Abort any in-flight response so sendMessage won't be silently dropped
  chat.abort()

  actionVisiblePrompt.value = visiblePrompt
  mermaidAutoFixBudget.value = MERMAID_AUTO_FIX_BUDGET

  // The hidden context rides inside this user turn instead of mutating the session
  // system prompt, so it stays scoped to the turn and surfaces in the trace reviewer.
  chat.sendActionPrompt(visiblePrompt, hiddenContext)
}

function handleReset () {
  chat.abort()
  chat.reset()
  actionVisiblePrompt.value = null
  sessionStarted.value = false
  // The transcript is gone; drop the scroll-driven header shadow until it scrolls again.
  headerElevated.value = false
}

function handleSessionCleared () {
  // The action that started this context is gone, but the conversation continues.
  // Hidden context now lives in the user turn (not the system prompt), so there is
  // nothing to restore — just clear the action-specific banner state.
  actionVisiblePrompt.value = null
}

watch(() => chat.status.value, (status) => {
  if (status === 'streaming') {
    sendDFrameMessage({ type: 'agent-status', status: 'working' })
  } else if (status === 'error') {
    sendDFrameMessage({ type: 'agent-status', status: 'error' })
  } else if (status === 'ready') {
    const msgs = chat.messages.value
    const lastMsg = msgs[msgs.length - 1]
    if (lastMsg && lastMsg.role === 'assistant') {
      sendDFrameMessage({ type: 'agent-status', status: 'waiting-user' })
    } else {
      sendDFrameMessage({ type: 'agent-status', status: 'idle' })
    }
  }
})

watch(() => chat.toolsVersion.value, () => {
  sendDFrameMessage({ type: 'tools-changed' })
})

// Unread once the reply has something to read, not when its turn opens: the server announces an
// empty pending message at the start of every run, which arrives while the person who just sent is
// still looking — and the parent ignores an unread raised while it is open.
watch(() => {
  const msgs = chat.messages.value
  const lastMsg = msgs[msgs.length - 1]
  const readable = lastMsg?.role === 'assistant' && !!(lastMsg.content || lastMsg.toolInvocations?.length)
  return readable ? msgs.length : 0
}, (readableAt) => {
  if (readableAt) sendDFrameMessage({ type: 'unread', unread: true })
})

// Memoised: a page's tools are unregistered when it unmounts, and without this
// a chip already in the scrollback would turn back into its raw snake_case name,
// rewriting what the person read minutes ago.
const toolTitle = createToolTitleMemo((toolName: string) => (chat.tools.value[toolName] as any)?.title)

// What someone typed while the turn was busy, waiting for it to stop being busy.
// Dropping it is what this replaces: a judged simulation lost six of its nine
// turns to messages that went nowhere and said nothing. The composer offers Send
// during a turn only once it hands over, so a person rarely meets the guard — but
// the handover's label can arrive before its turn has ended, and a message sent in
// that gap is queued rather than dropped.
const queuedUserMessage = ref<string | null>(null)

const deliver = (userMessage: string) => {
  mermaidAutoFixBudget.value = MERMAID_AUTO_FIX_BUDGET
  chat.sendMessage(userMessage)
}

const handleSend = (userMessage: string) => {
  // A turn paused on a declared wait is interruptible: sendMessage settles the
  // wait and takes the turn back. Any other streaming turn is genuinely working,
  // so the message waits its turn rather than being lost.
  if (!canSendNow(isStreaming.value, isWaitingForUser.value)) {
    queuedUserMessage.value = userMessage
    return
  }
  deliver(userMessage)
}

watch([isStreaming, isWaitingForUser], () => {
  const queued = queuedUserMessage.value
  if (!queued) return
  if (!canSendNow(isStreaming.value, isWaitingForUser.value)) return
  queuedUserMessage.value = null
  deliver(queued)
})

function handleFixMermaid ({ source, error }: { source: string, error: string }) {
  if (isStreaming.value) return
  chat.sendMessage(t('fixMermaidVisible'), { hiddenContext: formatMermaidFix(error, source) })
}

// Bounded automatic counterpart to the manual fix: when the latest reply contains a
// diagram that failed to render, silently ask the model to correct it once — without the
// user having to click. The budget caps retries so a persistently broken diagram settles
// on the manual button instead of looping.
function handleMermaidError ({ index, failures }: { index: number, failures: MermaidFailure[] }) {
  const isLatestMessage = index === messages.value.length - 1
  if (!shouldAutoFixMermaid({ budget: mermaidAutoFixBudget.value, isStreaming: isStreaming.value, isLatestMessage })) return
  mermaidAutoFixBudget.value--
  const { source, error } = failures[0]
  chat.sendMessage(t('fixMermaidAuto'), { hiddenContext: formatMermaidFix(error, source) })
}

const handleAbort = () => {
  chat.abort()
}
</script>

<style scoped>
.agent-chat {
  height: 100%;
  overflow: hidden;
}
</style>
