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
    <v-container data-iframe-height>
      <p class="text-medium-emphasis">
        {{ t('selectAccount') }}
      </p>

      <df-section-tabs
        id="section-platform"
        :title="t('platformUsage')"
        class="mt-6"
      >
        <template #content>
          <div class="pa-4">
            <monitoring-platform-section />
          </div>
        </template>
      </df-section-tabs>

      <df-section-tabs
        id="section-conversations"
        :title="t('conversations')"
        :subtitle="t('conversationsSubtitle')"
        class="mt-6"
      >
        <template #content>
          <div class="pa-4">
            <div class="d-flex flex-wrap align-center ga-4 mb-4">
              <account-selector
                :navigate="false"
                @update:model-value="(owner) => filters.owner = owner ? `${owner.type}:${owner.id}` : undefined"
              />
              <v-select
                v-model="filters.kind"
                :items="kinds"
                :label="t('kind')"
                density="compact"
                variant="outlined"
                max-width="220"
                clearable
                hide-details
              />
              <v-text-field
                v-model="userInput"
                :label="t('user')"
                density="compact"
                variant="outlined"
                max-width="240"
                clearable
                hide-details
              />
              <v-text-field
                v-model="idInput"
                :label="t('conversationId')"
                :error-messages="idError"
                density="compact"
                variant="outlined"
                max-width="320"
                hide-details="auto"
                @keydown.enter="openConversation"
              />
            </div>
            <review-list :filters="filters" />
          </div>
        </template>
      </df-section-tabs>
    </v-container>
  </div>
</template>

<i18n lang="yaml">
en:
  agents: Agents
  selectAccount: Select an organization to manage its agents configuration.
  platformUsage: Platform usage
  conversations: Conversations
  conversationsSubtitle: The conversations of every account that may be reviewed - those with configured agents, and those with the personal assistant whose users consented, whatever the account's setting.
  kind: Type
  kinds:
    personal: Personal assistant
    agent: Configured agent
  user: User (id or name)
  conversationId: Conversation id or link
  notFound: No reviewable conversation with this id.
  noId: No conversation id in this input.
fr:
  agents: Agents
  selectAccount: Sélectionnez une organisation pour gérer la configuration de ses agents.
  platformUsage: Consommation de la plateforme
  conversations: Conversations
  conversationsSubtitle: Les conversations de tous les comptes qui peuvent être relues - celles avec les agents configurés, et celles avec l'assistant personnel dont les utilisateurs ont donné leur consentement, quel que soit le réglage du compte.
  kind: Type
  kinds:
    personal: Assistant personnel
    agent: Agent configuré
  user: Utilisateur (id ou nom)
  conversationId: Id ou lien de la conversation
  notFound: Aucune conversation consultable avec cet id.
  noId: Aucun id de conversation dans cette saisie.
</i18n>

<script lang="ts" setup>
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useSession } from '@data-fair/lib-vue/session.js'
import DfSectionTabs from '@data-fair/lib-vuetify/section-tabs.vue'
import AccountSelector from '~/components/account-selector.vue'
import MonitoringPlatformSection from '~/components/monitoring-platform-section.vue'
import ReviewList from '~/components/review-list.vue'
import { conversationIdFromInput } from '~/review/conversation-id'
import { $apiPath } from '~/context'
import { setBreadcrumbs } from '~/utils/breadcrumbs'

const { t } = useI18n()
const router = useRouter()
const session = useSession()

// superadmin gate
if (!session.state.user?.isAdmin) router.replace('/')

setBreadcrumbs([{ text: t('agents') }])

// The conversations of every account (GET /api/review), to trace a situation a client reports.
const filters = reactive<{ owner?: string, kind?: string, user?: string }>({})
const kinds = computed(() => (['personal', 'agent'] as const).map(value => ({ value, title: t(`kinds.${value}`) })))

// typed: the list follows once typing pauses, not on every key
const userInput = ref<string | null>('')
let userTimer: ReturnType<typeof setTimeout> | undefined
watch(userInput, (value) => {
  clearTimeout(userTimer)
  userTimer = setTimeout(() => { filters.user = value?.trim() || undefined }, 400)
})

// a pasted id or link opens the thread in its account, the superadmin's review page
const idInput = ref('')
const idError = ref<string>()
const openConversation = async () => {
  idError.value = undefined
  if (!idInput.value.trim()) return
  const id = conversationIdFromInput(idInput.value)
  if (!id) {
    idError.value = t('noId')
    return
  }
  const res = await fetch(`${$apiPath}/review/conversation/${encodeURIComponent(id)}`, { credentials: 'include' }).catch(() => undefined)
  if (!res?.ok) {
    idError.value = t('notFound')
    return
  }
  const { owner } = await res.json() as { owner: { type: string, id: string } }
  router.push(`/admin/${owner.type}/${owner.id}/review/${id}`)
}
</script>
