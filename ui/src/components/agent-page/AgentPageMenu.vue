<template>
  <v-list-item
    :to="{ query: {} }"
    :active="view === 'chat'"
    exact
    :prepend-icon="mdiMessagePlusOutline"
    :title="t('new')"
    data-testid="agent-menu-new"
  />
  <v-list-item
    :to="{ query: { view: 'conversations' } }"
    :active="view === 'conversations' || view === 'conversation'"
    :prepend-icon="mdiForumOutline"
    :title="t('conversations')"
    data-testid="agent-menu-conversations"
  />
  <template v-if="isAdmin">
    <v-list-item
      :to="{ query: { view: 'tasks' } }"
      :active="view === 'tasks'"
      :prepend-icon="mdiCalendarClock"
      :title="t('tasks')"
      data-testid="agent-menu-tasks"
    />
    <v-list-item
      :to="{ query: { view: 'runs' } }"
      :active="view === 'runs' || view === 'run'"
      :prepend-icon="mdiHistory"
      :title="t('runs')"
      data-testid="agent-menu-runs"
    >
      <template
        v-if="followUps"
        #append
      >
        <!-- The runs needing follow-up, as the dashboard counts them. -->
        <v-badge
          :content="followUps"
          :title="t('followUps', { n: followUps })"
          color="warning"
          inline
          data-testid="agent-menu-runs-badge"
        />
      </template>
    </v-list-item>
  </template>
  <v-list-item
    :to="{ query: { view: 'profile' } }"
    :active="view === 'profile'"
    :prepend-icon="mdiCardAccountDetailsOutline"
    :title="t('profile')"
    data-testid="agent-menu-profile"
  />
  <template v-if="isAdmin">
    <v-list-item
      :to="{ query: { view: 'configure' } }"
      :active="view === 'configure'"
      :prepend-icon="mdiCog"
      :title="t('configure')"
      data-testid="agent-menu-configure"
    />
    <v-list-item
      v-if="canConfigure"
      :prepend-icon="mdiDelete"
      base-color="error"
      :title="t('delete')"
      data-testid="agent-menu-delete"
      @click="emit('delete')"
    />
  </template>
</template>

<i18n lang="yaml">
en:
  new: New conversation
  conversations: Conversations
  tasks: Planned tasks
  runs: Runs
  followUps: "{n} run needs follow-up | {n} runs need follow-up"
  profile: Profile
  configure: Configure
  delete: Delete
fr:
  new: Nouvelle conversation
  conversations: Conversations
  tasks: Tâches planifiées
  runs: Exécutions
  followUps: "{n} exécution à traiter | {n} exécutions à traiter"
  profile: Profil
  configure: Configurer
  delete: Supprimer
</i18n>

<script lang="ts" setup>
/**
 * The agent page's right menu: its views, by role. An instructor talks to the agent, reads their own
 * conversations and its profile; an organization admin also has its planned tasks, its runs, its
 * configuration, and deletes it (unless the rollout gate keeps writes to superadmins in admin mode).
 */
import { useI18n } from 'vue-i18n'
import { mdiCalendarClock, mdiCardAccountDetailsOutline, mdiCog, mdiDelete, mdiForumOutline, mdiHistory, mdiMessagePlusOutline } from '@mdi/js'

defineProps<{
  view: string
  isAdmin: boolean
  canConfigure: boolean
  /** The open follow-ups of the agent's runs. */
  followUps?: number
}>()
const emit = defineEmits<{ delete: [] }>()

const { t } = useI18n()
</script>
