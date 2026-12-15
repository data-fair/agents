<template>
  <div data-testid="agent-profile">
    <h1 class="text-title-large mb-2">
      {{ t('title') }}
    </h1>
    <!-- An admin held back by the rollout gate reads the profile, and is told why there is no configuration. -->
    <v-alert
      v-if="gated"
      :text="t('gated')"
      color="primary"
      variant="outlined"
      density="compact"
      class="mb-4"
      data-testid="autonomous-agents-gated"
    />
    <div class="d-flex align-center ga-4 mb-4">
      <owner-avatar
        v-if="agent.avatarOwner"
        :owner="agent.avatarOwner"
        :size="64"
        :show-tooltip="false"
      />
      <h2 class="text-title-large">
        {{ agent.title }}
      </h2>
    </div>

    <h3 class="text-body-large font-weight-bold">
      {{ t('persona') }}
    </h3>
    <p
      class="text-body-medium mb-4"
      style="white-space: pre-wrap"
    >
      {{ agent.persona || t('noPersona') }}
    </p>

    <h3 class="text-body-large font-weight-bold">
      {{ t('reach') }}
    </h3>
    <v-list
      density="compact"
      class="mb-4"
    >
      <v-list-item
        v-for="server of agent.mcpServers ?? []"
        :key="'mcp-' + server.serverId"
        :prepend-icon="mdiServerNetwork"
        :title="agent.mcpServerTitles?.[server.serverId] ?? t('unnamedServer')"
        :subtitle="server.toolFilter?.length ? t('someTools', { n: server.toolFilter.length }, server.toolFilter.length) : t('allTools')"
        data-testid="agent-profile-server"
      />
      <v-list-item
        v-for="server of agent.externalMcpServers ?? []"
        :key="'external-' + server.url"
        :prepend-icon="mdiServerNetworkOutline"
        :title="server.url"
        :subtitle="t('external')"
      />
      <v-list-item
        :prepend-icon="mdiWeb"
        :title="agent.web?.enabled ? t('web') : t('noWeb')"
        :subtitle="agent.web?.enabled ? (agent.web.allowedUrls ?? []).join(', ') : undefined"
        data-testid="agent-profile-web"
      />
    </v-list>

    <h3 class="text-body-large font-weight-bold">
      {{ t('tasks') }}
    </h3>
    <p
      v-if="tasksFetch.data.value && !tasks.length"
      class="text-body-medium text-medium-emphasis"
    >
      {{ t('noTasks') }}
    </p>
    <v-list
      v-else
      density="compact"
    >
      <v-list-item
        v-for="task of tasks"
        :key="task.id"
        :prepend-icon="mdiCalendarClock"
        data-testid="agent-profile-task"
      >
        <v-list-item-title class="text-body-medium text-wrap">
          {{ task.title }}<span
            v-if="!task.enabled"
            class="text-medium-emphasis"
          > · {{ t('disabled') }}</span>
        </v-list-item-title>
        <v-list-item-subtitle class="text-body-small text-wrap">
          {{ describeScheduling(task.scheduling ?? [], lang) }}
        </v-list-item-subtitle>
      </v-list-item>
    </v-list>
  </div>
</template>

<i18n lang="yaml">
en:
  title: Profile
  gated: Autonomous agents are still being rolled out. A superadmin in admin mode configures them for now.
  persona: Persona
  noPersona: No persona.
  reach: What it can reach
  unnamedServer: A server of the platform
  allTools: every tool of this server
  someTools: "{n} tool of this server | {n} tools of this server"
  external: external server, used anonymously
  web: Reads web pages
  noWeb: No web access
  tasks: Planned tasks
  noTasks: No planned task.
  disabled: disabled
fr:
  title: Profil
  gated: Les agents autonomes sont en cours de déploiement progressif. Pour l'instant, un superadministrateur en mode administration les configure.
  persona: Persona
  noPersona: Aucune persona.
  reach: Ce à quoi il a accès
  unnamedServer: Un serveur de la plateforme
  allTools: tous les outils de ce serveur
  someTools: "{n} outil de ce serveur | {n} outils de ce serveur"
  external: serveur externe, utilisé de façon anonyme
  web: Lit des pages web
  noWeb: Pas d'accès au web
  tasks: Tâches planifiées
  noTasks: Aucune tâche planifiée.
  disabled: désactivée
</i18n>

<script lang="ts" setup>
/**
 * What an instructor needs to know of what the agent is for: its persona, what it can reach, its planned
 * tasks with their schedules in plain words. Read-only: the configuration is the admins' view.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { mdiCalendarClock, mdiServerNetwork, mdiServerNetworkOutline, mdiWeb } from '@mdi/js'
import { useFetch } from '@data-fair/lib-vue/fetch.js'
import { describeScheduling } from '@agents/shared/task-schedule'
import OwnerAvatar from '@data-fair/lib-vuetify/owner-avatar.vue'
import { $apiPath } from '~/context'

const props = defineProps<{
  agent: any
  accountType: string
  accountId: string
  /** An admin the rollout gate keeps from configuring: the gate's notice. */
  gated?: boolean
}>()

const { t, locale } = useI18n()
const lang = computed(() => locale.value === 'fr' ? 'fr' : 'en')

// Readable by whoever may instruct the agent, as the agent itself.
const tasksFetch = useFetch<{ results: any[] }>(() => `${$apiPath}/autonomous-agents/${props.accountType}/${props.accountId}/${props.agent.id}/tasks`)
const tasks = computed(() => tasksFetch.data.value?.results ?? [])
</script>
