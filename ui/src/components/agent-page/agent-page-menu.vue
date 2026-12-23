<template>
  <v-list-item
    :to="{ query: {} }"
    :active="view === 'chat'"
    :prepend-icon="mdiMessagePlusOutline"
    :title="t('new')"
    class="agent-page-menu__item"
    data-testid="agent-menu-new"
    exact
  />
  <v-list-item
    :to="{ query: { view: 'conversations' } }"
    :active="view === 'conversations' || view === 'conversation'"
    :prepend-icon="mdiForumOutline"
    :title="t('conversations')"
    class="agent-page-menu__item"
    data-testid="agent-menu-conversations"
  />
  <v-list-item
    v-if="memory"
    :to="{ query: { view: 'memory' } }"
    :active="view === 'memory'"
    :prepend-icon="mdiBrain"
    :title="t('memory')"
    class="agent-page-menu__item"
    data-testid="agent-menu-memory"
  />
  <!-- One place seen two ways: the configuration for whoever can configure, the profile for anyone else. -->
  <v-list-item
    v-if="!canConfigure"
    :to="{ query: { view: 'profile' } }"
    :active="view === 'profile'"
    :prepend-icon="mdiCardAccountDetailsOutline"
    :title="t('profile')"
    class="agent-page-menu__item"
    data-testid="agent-menu-profile"
  />
  <template v-if="isAdmin">
    <v-list-subheader data-testid="agent-menu-admin">
      {{ t('administration') }}
    </v-list-subheader>
    <v-list-item
      :to="{ query: { view: 'tasks' } }"
      :active="view === 'tasks' || view === 'task'"
      :prepend-icon="mdiCalendarClock"
      :title="t('tasks')"
      class="agent-page-menu__item"
      data-testid="agent-menu-tasks"
    />
    <v-list-item
      :to="{ query: { view: 'runs' } }"
      :active="view === 'runs' || view === 'run'"
      :prepend-icon="mdiHistory"
      :title="t('runs')"
      class="agent-page-menu__item"
      data-testid="agent-menu-runs"
    >
      <template
        v-if="followUps"
        #append
      >
        <!-- The runs to follow up, as the dashboard counts them. -->
        <v-badge
          :content="followUps"
          :title="t('followUps', { n: followUps })"
          color="warning"
          data-testid="agent-menu-runs-badge"
          inline
        />
      </template>
    </v-list-item>
    <v-list-item
      :to="{ query: { view: 'history' } }"
      :active="view === 'history' || view === 'history-conversation'"
      :prepend-icon="mdiArchiveEyeOutline"
      :title="t('history')"
      class="agent-page-menu__item"
      data-testid="agent-menu-history"
    />
    <v-list-item
      v-if="canConfigure"
      :to="{ query: { view: 'configure' } }"
      :active="view === 'configure'"
      :prepend-icon="mdiCog"
      :title="t('configure')"
      class="agent-page-menu__item"
      data-testid="agent-menu-configure"
    />
  </template>
</template>

<i18n lang="yaml">
en:
  new: New conversation
  conversations: Conversations
  memory: Memory
  profile: Profile
  administration: Administration
  tasks: Planned tasks
  runs: Runs
  followUps: "{n} run to follow up | {n} runs to follow up"
  history: Conversation history
  configure: Configuration
fr:
  new: Nouvelle conversation
  conversations: Conversations
  memory: Mémoire
  profile: Profil
  administration: Administration
  tasks: Tâches planifiées
  runs: Exécutions
  followUps: "{n} exécution à traiter | {n} exécutions à traiter"
  history: Historique des conversations
  configure: Configuration
</i18n>

<script lang="ts" setup>
/**
 * The agent page's right menu: its views, by role. Everyone who reaches the page talks to the agent and reads
 * their own conversations and its memory; whoever cannot configure it reads its profile. An organization admin also has,
 * under Administration, its planned tasks, its runs, the organization's conversations with it, and its
 * configuration (unless the rollout gate keeps writes to superadmins in admin mode).
 */
import { useI18n } from 'vue-i18n'
import { mdiArchiveEyeOutline, mdiBrain, mdiCalendarClock, mdiCardAccountDetailsOutline, mdiCog, mdiForumOutline, mdiHistory, mdiMessagePlusOutline } from '@mdi/js'

defineProps<{
  view: string
  isAdmin: boolean
  canConfigure: boolean
  /** The agent's memory is on: its Memory view. */
  memory: boolean
  /** The open follow-ups of the agent's runs. */
  followUps?: number
}>()

const { t } = useI18n()
</script>

<style scoped>
/* The drawer is narrow: a long title wraps rather than being cut ("Nouvelle conversati…"). */
.agent-page-menu__item :deep(.v-list-item-title) {
  white-space: normal;
  overflow: visible;
  text-overflow: clip;
  hyphens: auto;
}
</style>
