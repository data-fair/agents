<template>
  <!-- The agents of the active account in a card of a host (data-fair dashboard): the host holds the title,
       the iframe grows with its content. Links leave the frame (target _top) for the agent's page. -->
  <div data-iframe-height>
    <p
      v-if="agentsFetch.error.value"
      class="text-body-medium text-medium-emphasis"
    >
      {{ t('loadError') }}
    </p>
    <template v-else-if="agents">
      <v-list
        v-if="agents.length"
        density="compact"
        class="pa-0"
        data-testid="agents-compact-list"
      >
        <v-list-item
          v-for="agent of agents"
          :key="agent.id"
          :href="`${hostUrl}/agents/${agent.id}`"
          target="_top"
          :title="agent.title"
          data-testid="agents-compact-item"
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
          <template
            v-if="agent.followUps"
            #append
          >
            <v-chip
              :text="t('followUps', { count: agent.followUps })"
              color="warning"
              size="small"
              variant="tonal"
              data-testid="agents-compact-follow-ups"
            />
          </template>
        </v-list-item>
      </v-list>
      <a
        v-if="canCreate"
        :href="hostUrl"
        target="_top"
        class="d-inline-block text-body-medium my-2"
        data-testid="agents-compact-create"
      >{{ t('create') }}</a>
      <p
        v-if="empty"
        class="text-body-medium text-medium-emphasis"
        data-testid="agents-compact-empty"
      >
        {{ t('none') }}
      </p>
    </template>
    <!-- same height as a short list: the iframe announces a stable height from the first render -->
    <v-skeleton-loader
      v-else
      type="list-item@2"
    />
  </div>
</template>

<i18n lang="yaml">
en:
  none: No agent for the moment.
  loadError: The agents could not be loaded.
  create: Create an agent
  followUps: "{count} to follow up"
fr:
  none: Aucun agent pour le moment.
  loadError: Les agents n'ont pas pu être chargés.
  create: Créer un agent
  followUps: "{count} à traiter"
</i18n>

<script setup lang="ts">
import type { AvatarOwner } from '@agents/shared/autonomous-agent-identity'
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFetch } from '@data-fair/lib-vue/fetch.js'
import { useSession } from '@data-fair/lib-vue/session.js'
import { useVueRouterDFrameContent } from '@data-fair/frame/lib/vue-router/d-frame-content.js'
import OwnerAvatar from '@data-fair/lib-vuetify/owner-avatar.vue'
import { useCanCreateAgents } from '~/composables/use-can-create-agents'
import { $apiPath, $siteUrl } from '~/context'

const { t } = useI18n()
const session = useSession()
const dFrameContent = useVueRouterDFrameContent()

// The agents page of data-fair's dashboard, framing this service's pages.
const hostUrl = `${$siteUrl}/data-fair/agents-activity`

const account = computed(() => session.state.account)
const canCreate = useCanCreateAgents(account)

// Configured agents belong to organizations: a personal account lists none, and the API is not asked.
// The embed says it failed inline (loadError): no notification on top of it, in the frame or its host.
const agentsFetch = useFetch<{ results: Array<{ id: string, title: string, avatarOwner?: AvatarOwner, followUps?: number }> }>(
  () => account.value?.type === 'organization' ? `${$apiPath}/autonomous-agents/organization/${account.value.id}/mine` : null,
  { notifError: false }
)
const agents = computed(() => {
  if (account.value && account.value.type !== 'organization') return []
  return agentsFetch.data.value?.results
})

// Nothing to show and nothing to do: the host may hide its card.
const empty = computed(() => !!agents.value && !agents.value.length && !canCreate.value)

watch([agents, canCreate, () => agentsFetch.error.value], () => {
  if (agentsFetch.error.value) return
  if (!agents.value) return
  dFrameContent.sendMessage({ type: 'agents-compact', empty: empty.value })
}, { immediate: true })
</script>
