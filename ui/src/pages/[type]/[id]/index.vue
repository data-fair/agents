<template>
  <v-container
    v-if="isAdmin"
    data-iframe-height
  >
    <org-config-section
      id="configuration"
      :account-type="accountType"
      :account-id="accountId"
    />

    <!-- Organizations only: an autonomous agent's identity model rests on an NHI, which
         simple-directory binds to exactly one organization, so the API 400s on a personal account.
         Every user is admin of their own account, so without this guard every admin visiting
         /user/<id> got an error toast and a TOC entry for a feature that cannot exist there. -->
    <autonomous-agents-section
      v-if="accountType === 'organization'"
      id="autonomous-agents"
      :account-type="accountType"
      :account-id="accountId"
    />

    <df-section-tabs
      id="activity"
      v-model="activityTab"
      :title="t('activity')"
      :tabs="activityTabs"
    >
      <template #windows>
        <v-tabs-window-item value="usage">
          <usage-card
            :account-type="accountType"
            :account-id="accountId"
            subscription-link
          />
          <monitoring-global-section
            :account-type="accountType"
            :account-id="accountId"
          />
        </v-tabs-window-item>
        <v-tabs-window-item value="usageIndividual">
          <monitoring-individual-section
            :account-type="accountType"
            :account-id="accountId"
          />
        </v-tabs-window-item>
        <v-tabs-window-item value="moderation">
          <moderation-section
            :account-type="accountType"
            :account-id="accountId"
          />
        </v-tabs-window-item>
        <v-tabs-window-item value="traces">
          <review-list
            :account-type="accountType"
            :account-id="accountId"
            :base="`/${accountType}/${accountId}`"
          />
        </v-tabs-window-item>
      </template>
    </df-section-tabs>

    <df-navigation-right>
      <df-toc :sections="sections" />
    </df-navigation-right>
  </v-container>
  <chat-panel-notice v-else />
</template>

<i18n lang="yaml">
en:
  agents: Agents
  configuration: Configuration
  autonomousAgents: Autonomous agents
  activity: Activity
  usage: Usage
  usageIndividual: Per user
  moderation: Moderation
  traces: Stored conversations
fr:
  agents: Agents
  configuration: Configuration
  autonomousAgents: Agents autonomes
  activity: Activité
  usage: Consommation
  usageIndividual: Par utilisateur
  moderation: Modération
  traces: Conversations enregistrées
</i18n>

<script lang="ts" setup>
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { getAccountRole, useSession } from '@data-fair/lib-vue/session.js'
import { mdiAccountMultiple, mdiChartBar, mdiForum, mdiShieldCheckOutline } from '@mdi/js'
import DfSectionTabs from '@data-fair/lib-vuetify/section-tabs.vue'
import DfNavigationRight from '@data-fair/lib-vuetify/navigation-right.vue'
import DfToc from '@data-fair/lib-vuetify/toc.vue'
import ChatPanelNotice from '~/components/chat-panel-notice.vue'
import OrgConfigSection from '~/components/org-config-section.vue'
import AutonomousAgentsSection from '~/components/autonomous-agents-section.vue'
import UsageCard from '~/components/usage-card.vue'
import MonitoringGlobalSection from '~/components/monitoring-global-section.vue'
import MonitoringIndividualSection from '~/components/monitoring-individual-section.vue'
import ModerationSection from '~/components/moderation-section.vue'
import ReviewList from '~/components/review-list.vue'
import { setBreadcrumbs } from '~/utils/breadcrumbs'

const { t } = useI18n()
const route = useRoute('/[type]/[id]/')
const session = useSession()
const accountType = route.params.type as string
const accountId = route.params.id as string

// Host route: data-fair frames this page at /agents-activity, named Agents there. An empty
// list would replace the host's own crumb with nothing.
setBreadcrumbs([{ text: t('agents') }])

// Every section of this page is admin-only (the settings, usage and traces
// endpoints it consumes are all admin-gated), so a non-admin member is pointed
// to the chat panel instead.
const isAdmin = computed(() =>
  !!session.state.user?.isAdmin ||
  getAccountRole(session.state, { type: accountType as 'user' | 'organization', id: accountId }) === 'admin'
)

const activityTab = ref('usage')
const activityTabs = computed(() => [
  { key: 'usage', title: t('usage'), icon: mdiChartBar },
  { key: 'usageIndividual', title: t('usageIndividual'), icon: mdiAccountMultiple },
  { key: 'moderation', title: t('moderation'), icon: mdiShieldCheckOutline },
  { key: 'traces', title: t('traces'), icon: mdiForum }
])

const sections = computed(() => [
  { id: 'configuration', title: t('configuration') },
  ...(accountType === 'organization' ? [{ id: 'autonomous-agents', title: t('autonomousAgents') }] : []),
  { id: 'activity', title: t('activity') }
])
</script>
