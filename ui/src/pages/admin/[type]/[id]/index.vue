<template>
  <div
    v-if="session.state.user?.isAdmin"
    class="d-flex flex-column fill-height"
  >
    <v-container class="d-flex align-center ga-4 flex-shrink-0">
      <h2 class="text-title-large">
        {{ t('agents') }}
      </h2>
      <account-selector />
    </v-container>
    <v-container
      v-if="editedSettings"
      data-iframe-height
    >
      <df-section-tabs
        id="section-configuration"
        :title="t('configuration')"
        :subtitle="t('configurationSubtitle')"
        color="admin"
      >
        <template #actions>
          <form-actions
            :has-diff="hasDiff"
            :valid="valid"
            :loading="save.loading.value"
            @save="save.execute()"
            @cancel="cancel()"
          />
        </template>
        <template #content>
          <div class="pa-4">
            <v-alert
              v-if="modelErrors.length"
              :title="t('modelErrorsTitle')"
              type="warning"
              variant="tonal"
              class="mb-4"
            >
              <ul class="ms-4 mt-2">
                <li
                  v-for="err in modelErrors"
                  :key="err.providerId"
                >
                  {{ errorLabel(err) }}
                </li>
              </ul>
            </v-alert>
            <v-form v-model="valid">
              <vjsf-put-req
                v-model="editedSettings"
                :options="vjsfOptions"
                :locale="locale"
              />
            </v-form>
          </div>
        </template>
      </df-section-tabs>

      <df-section-tabs
        id="section-activity"
        v-model="activityTab"
        :title="t('activity')"
        :tabs="activityTabs"
      >
        <template #windows>
          <v-tabs-window-item value="usage">
            <usage-card
              :account-type="accountType"
              :account-id="accountId"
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
              :base="`/admin/${accountType}/${accountId}`"
            />
          </v-tabs-window-item>
        </template>
      </df-section-tabs>

      <df-navigation-right>
        <v-list-item
          :to="`/${accountType}/${accountId}`"
          link
        >
          <template #prepend>
            <v-icon
              :icon="mdiCog"
              color="primary"
            />
          </template>
          {{ t('orgConfig') }}
        </v-list-item>
        <df-toc :sections="sections" />
      </df-navigation-right>
    </v-container>
  </div>
</template>

<i18n lang="yaml">
en:
  settings: Settings
  agents: Agents
  saved: Changes have been saved
  configuration: Providers and models
  configurationSubtitle: AI providers and models specific to this account, on top of the platform's global catalog.
  orgConfig: Account settings
  activity: Activity
  usage: Usage
  usageIndividual: Per user
  moderation: Moderation
  traces: Stored conversations
  modelErrorsTitle: Some providers could not list their models
fr:
  agents: Agents
  settings: Paramètres
  saved: Les modifications ont été enregistrées
  configuration: Fournisseurs et modèles
  configurationSubtitle: Fournisseurs d'IA et modèles propres à ce compte, en plus du catalogue global de la plateforme.
  orgConfig: Réglages du compte
  activity: Activité
  usage: Consommation
  usageIndividual: Par utilisateur
  moderation: Modération
  traces: Conversations enregistrées
  modelErrorsTitle: Certains fournisseurs n'ont pas pu lister leurs modèles
</i18n>

<script lang="ts" setup>
import { ref, computed, watch, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { useSession } from '@data-fair/lib-vue/session.js'
import type { Settings } from '#api/types'
import { mdiAccountMultiple, mdiChartBar, mdiCog, mdiForum, mdiShieldCheckOutline } from '@mdi/js'
import DfSectionTabs from '@data-fair/lib-vuetify/section-tabs.vue'
import DfNavigationRight from '@data-fair/lib-vuetify/navigation-right.vue'
import DfToc from '@data-fair/lib-vuetify/toc.vue'
import { useSettingsForm } from '~/composables/use-settings-form'
import FormActions from '~/components/FormActions.vue'
import AccountSelector from '~/components/AccountSelector.vue'
import { useAccountNames } from '~/composables/use-account-names'
import UsageCard from '~/components/UsageCard.vue'
import MonitoringGlobalSection from '~/components/MonitoringGlobalSection.vue'
import MonitoringIndividualSection from '~/components/MonitoringIndividualSection.vue'
import ModerationSection from '~/components/ModerationSection.vue'
import ReviewList from '~/components/ReviewList.vue'
import { setBreadcrumbs } from '~/utils/breadcrumbs'

const { t, locale } = useI18n()
const route = useRoute('/admin/[type]/[id]/')
const router = useRouter()
const session = useSession()

// superadmin gate
if (!session.state.user?.isAdmin) router.replace('/')

const accountType = computed(() => route.params.type as string)
const accountId = computed(() => route.params.id as string)
const accountNames = useAccountNames(() => [{ type: accountType.value, id: accountId.value }])

watchEffect(() => {
  setBreadcrumbs([
    { text: t('agents'), to: '/admin/agents' },
    { text: accountNames.value[`${accountType.value}/${accountId.value}`] ?? accountId.value }
  ])
})

/**
 * The subset of the settings document this (superadmin) form owns. The rest —
 * modelMapping/quotas/moderation/reviewPersonalAssistant — belongs to the org admin and is
 * written through PUT /api/settings/:type/:id/org (see OrgConfigSection.vue).
 *
 * The projection mirrors the form's own normalization: `models` is hidden — and
 * thus pruned by vjsf — until the account has at least one provider, and
 * materialized to its `[]` default as soon as it has one. See
 * `useSettingsForm` for why the projection is needed at all.
 */
type OwnedSettings = Pick<Settings, 'providers' | 'models'>

const projectOwned = (settings: Settings): OwnedSettings => {
  const providers = structuredClone(settings.providers ?? [])
  return providers.length ? { providers, models: structuredClone(settings.models ?? []) } : { providers }
}

const { settingsFetch, edited: editedSettings, hasDiff, save, cancel, valid, vjsfOptions } = useSettingsForm<OwnedSettings>({
  accountType: () => accountType.value,
  accountId: () => accountId.value,
  project: projectOwned,
  savedMessage: t('saved'),
  locale
})

// Per-provider model-listing failures, so an empty/short model dropdown is
// explained (e.g. a wrong key or project) instead of silently empty. Refreshed
// on account change and whenever settings are saved (updatedAt changes).
type ProviderModelsError = { providerId: string, providerName: string, providerType: string, status?: number, message: string }
const modelErrors = ref<ProviderModelsError[]>([])
const loadModelErrors = async () => {
  try {
    const res = await fetch(`${$apiPath}/models/${accountType.value}/${accountId.value}`, { credentials: 'include' })
    modelErrors.value = res.ok ? (await res.json()).errors ?? [] : []
  } catch { modelErrors.value = [] }
}
const errorLabel = (err: ProviderModelsError) =>
  `${err.providerName} (${err.providerType}${err.status ? `, HTTP ${err.status}` : ''}): ${err.message}`
watch(
  () => [accountType.value, accountId.value, settingsFetch.data.value?.updatedAt] as const,
  () => { if (settingsFetch.data.value) loadModelErrors() },
  { immediate: true }
)

const activityTab = ref('usage')
const activityTabs = computed(() => [
  { key: 'usage', title: t('usage'), icon: mdiChartBar },
  { key: 'usageIndividual', title: t('usageIndividual'), icon: mdiAccountMultiple },
  { key: 'moderation', title: t('moderation'), icon: mdiShieldCheckOutline },
  { key: 'traces', title: t('traces'), icon: mdiForum }
])

const sections = computed(() => [
  { id: 'section-configuration', title: t('configuration') },
  { id: 'section-activity', title: t('activity') }
])
</script>
