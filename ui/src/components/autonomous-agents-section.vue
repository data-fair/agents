<template>
  <df-section-tabs
    :id="id"
    v-model="tab"
    :title="t('autonomousAgents')"
    :tabs="tabs"
    data-testid="autonomous-agents-section"
  >
    <template #windows>
      <v-tabs-window-item value="list">
        <v-card variant="flat">
          <v-card-text>
            <v-alert
              v-if="!canConfigure"
              :text="t('gated')"
              type="info"
              variant="tonal"
              density="comfortable"
              data-testid="autonomous-agents-gated"
            />
            <v-alert
              v-else-if="agentsFetch.error.value"
              :text="getErrorMsg(agentsFetch.error.value)"
              color="error"
              variant="outlined"
            />
            <v-alert
              v-else-if="agentsFetch.data.value && !agents.length"
              :text="t('none')"
              type="info"
              variant="tonal"
              density="comfortable"
            />

            <v-list
              v-if="agents.length"
              data-testid="autonomous-agent-list"
              density="comfortable"
            >
              <!-- A link to the agent's page, the one place an agent is edited. The state chips stay:
                   a stopped agent or one without an identity must be visible at a glance here. -->
              <v-list-item
                v-for="agent of agents"
                :key="agent.id"
                :title="agent.title"
                :subtitle="subtitle(agent)"
                :to="`/${accountType}/${accountId}/agents/${agent.id}`"
              >
                <template #prepend>
                  <df-owner-avatar
                    v-if="agent.avatarOwner"
                    :owner="agent.avatarOwner"
                    :size="32"
                    :show-tooltip="false"
                    :class="{ 'opacity-50': !agent.enabled }"
                    class="mr-4"
                  />
                  <!-- no identity yet: a placeholder keeps the rows aligned -->
                  <v-avatar
                    v-else
                    :size="32"
                    :class="{ 'opacity-50': !agent.enabled }"
                    class="mr-4"
                    data-testid="agent-avatar-placeholder"
                  >
                    <v-icon
                      :icon="mdiRobotOutline"
                      class="text-secondary"
                    />
                  </v-avatar>
                </template>
                <template #append>
                  <v-chip
                    v-if="followUpCount(agent.id)"
                    :text="t('followUps', { count: followUpCount(agent.id) })"
                    color="warning"
                    size="small"
                    variant="tonal"
                    class="mr-2"
                    data-testid="autonomous-agent-follow-ups"
                  />
                  <autonomous-agent-state-chips :agent="agent" />
                </template>
              </v-list-item>
            </v-list>

            <v-btn
              v-if="canConfigure"
              :text="t('add')"
              color="primary"
              variant="flat"
              class="mt-2"
              data-testid="autonomous-agents-add"
              @click="startCreate()"
            />
          </v-card-text>
        </v-card>
      </v-tabs-window-item>
    </template>
  </df-section-tabs>

  <autonomous-agent-create-dialog
    v-model="dialog"
    :account-type="accountType"
    :account-id="accountId"
  />
</template>

<i18n lang="yaml">
en:
  autonomousAgents: Autonomous agents
  list: Autonomous agents
  add: Create an autonomous agent
  none: No autonomous agent yet.
  gated: Autonomous agents are still being rolled out. A superadmin in admin mode configures them for now.
  servers: "{count} MCP server(s)"
  followUps: "{count} to follow up"
fr:
  autonomousAgents: Agents autonomes
  list: Agents autonomes
  add: Créer un agent autonome
  none: Aucun agent autonome pour le moment.
  gated: Les agents autonomes sont en cours de déploiement progressif. Pour l'instant, un superadministrateur en mode administration les configure.
  servers: "{count} serveur(s) MCP"
  followUps: "{count} à traiter"
</i18n>

<script lang="ts" setup>
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { mdiRobotOutline } from '@mdi/js'
import { useFetch } from '@data-fair/lib-vue/fetch.js'
import { getErrorMsg } from '@data-fair/lib-vue/ui-notif.js'
import AutonomousAgentCreateDialog from '~/components/autonomous-agent-create-dialog.vue'
import AutonomousAgentStateChips from '~/components/autonomous-agent-state-chips.vue'
import { useCanCreateAgents } from '~/composables/use-can-create-agents'
import { $apiPath } from '~/context'

const props = defineProps<{
  id: string
  accountType: string
  accountId: string
}>()

const { t } = useI18n()

const tab = ref('list')
const tabs = computed(() => [{ key: 'list', title: t('list'), icon: mdiRobotOutline }])

// The rollout gate and the admin role, one rule shared with the compact embed (see the composable).
const canConfigure = useCanCreateAgents(() => ({ type: props.accountType, id: props.accountId }))

const apiBase = computed(() => `${$apiPath}/autonomous-agents/${props.accountType}/${props.accountId}`)
const agentsFetch = useFetch<{ results: any[] }>(apiBase, { notifError: false })
const agents = computed(() => agentsFetch.data.value?.results ?? [])

// The open follow-ups of each agent, in one request: the admin list does not carry them.
const followUpsFetch = useFetch<{ results: Array<{ agentId: string, count: number }> }>(
  () => `${apiBase.value}/follow-ups?size=100`, { notifError: false }
)
const followUpCount = (agentId: string) => followUpsFetch.data.value?.results.find(row => row.agentId === agentId)?.count ?? 0

const subtitle = (agent: any) => t('servers', { count: agent.mcpServers?.length ?? 0 })

const dialog = ref(false)
const startCreate = () => { dialog.value = true }
</script>
