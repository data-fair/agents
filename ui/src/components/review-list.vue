<template>
  <div>
    <v-alert
      v-if="personalAssistantHidden"
      type="warning"
      variant="tonal"
      density="compact"
      class="mb-3"
      data-testid="review-personal-assistant-hidden"
    >
      {{ t('personalAssistantHidden') }}
      <router-link :to="`/${accountType}/${accountId}#configuration-moderation`">
        {{ t('settingName') }}
      </router-link>
    </v-alert>
    <p
      v-if="loadError"
      class="text-error text-body-small"
    >
      {{ loadError }}
    </p>
    <p
      v-else-if="!rows.length"
      class="text-body-small text-medium-emphasis"
    >
      {{ t('noConversations') }}
    </p>
    <v-list density="compact">
      <v-list-item
        v-for="row in rows"
        :key="row.conversationId"
        :to="rowTo ? rowTo(row) : rowPath(row)"
        data-testid="review-row"
      >
        <template
          v-if="!agentId && row.avatarOwner"
          #prepend
        >
          <owner-avatar
            :owner="row.avatarOwner"
            :size="28"
            :show-tooltip="false"
            class="mr-3"
          />
        </template>
        <v-list-item-title class="text-body-medium">
          {{ row.preview || row.conversationId }}
        </v-list-item-title>
        <v-list-item-subtitle class="text-body-small">
          {{ rowLine(row) }}
        </v-list-item-subtitle>
      </v-list-item>
    </v-list>
    <v-pagination
      v-if="pageCount > 1"
      v-model="page"
      :length="pageCount"
      density="compact"
    />
  </div>
</template>

<i18n lang="yaml">
en:
  noConversations: No stored conversation.
  loadError: Failed to load conversations.
  personalAssistantHidden: "Conversations with the personal assistant are not shown here. To show them, and to ask users for their consent, enable the account setting:"
  settingName: Review personal assistant conversations
fr:
  noConversations: Aucune conversation enregistrée.
  loadError: Erreur de chargement des conversations.
  personalAssistantHidden: "Les conversations avec l'assistant personnel ne sont pas affichées ici. Pour les afficher, et demander leur consentement aux utilisateurs, activez le réglage du compte :"
  settingName: Relire les conversations avec l'assistant personnel
</i18n>

<script lang="ts" setup>
import { ref, computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useLocaleDayjs } from '@data-fair/lib-vue/locale-dayjs.js'
import OwnerAvatar from '@data-fair/lib-vuetify/owner-avatar.vue'
import { useFetch } from '@data-fair/lib-vue/fetch.js'
import { $apiPath } from '~/context'
import { useAccountNames } from '~/composables/use-account-names'

import type { RouteLocationRaw } from 'vue-router'

/**
 * `agentId`: one agent's conversations only, on that agent's page (where naming the agent on each row is noise).
 * A row opens the account's review page under `base`, or where `rowTo` says (the agent's page opens it in place).
 *
 * Without an account: the conversations of EVERY account, for a superadmin (`GET /api/review`), narrowed by
 * `filters`; each row names its account and opens the superadmin's review page in that account.
 */
const props = defineProps<{
  accountType?: string,
  accountId?: string,
  base?: string,
  agentId?: string,
  rowTo?: (row: any) => RouteLocationRaw,
  filters?: { owner?: string, kind?: string, user?: string }
}>()
const { t } = useI18n()
const { dayjs } = useLocaleDayjs()
const SIZE = 20

const page = ref(1)

const formatDate = (iso: string) => dayjs(iso).format('lll')
const allAccounts = computed(() => !props.accountType || !props.accountId)
const accountName = (row: any) => row.owner ? (accountNames.value[`${row.owner.type}/${row.owner.id}`] ?? row.owner.id) : undefined
const rowLine = (row: any) => [
  ...(allAccounts.value ? [accountName(row)] : []),
  row.userName || row.userId || '—',
  formatDate(row.lastMessageAt || row.startedAt),
  ...(props.agentId ? [] : [row.agentTitle ?? row.agentId])
].join(' · ')
const rowPath = (row: any) => allAccounts.value
  ? `/admin/${row.owner.type}/${row.owner.id}/review/${row.conversationId}`
  : `${props.base}/review/${row.conversationId}`

const apiBase = computed(() => allAccounts.value ? `${$apiPath}/review` : `${$apiPath}/review/${props.accountType}/${props.accountId}`)
const filterQuery = computed(() => Object.fromEntries(Object.entries(props.filters ?? {}).filter(([, value]) => !!value)))

// the section is reused across org switches in the admin settings view: a new account starts at page 1, as a
// new filter does
watch([apiBase, () => props.agentId, filterQuery], () => { page.value = 1 })

const rowsFetch = useFetch<{ results: any[], count?: number, personalAssistantIncluded?: boolean }>(apiBase, {
  query: computed(() => ({ page: page.value, size: SIZE, ...(props.agentId ? { agentId: props.agentId } : {}), ...filterQuery.value })),
  notifError: false
})
const rows = computed(() => rowsFetch.data.value?.results ?? [])
const accountNames = useAccountNames(() => rows.value.filter(row => row.owner).map(row => ({ type: row.owner.type, id: row.owner.id })))
const pageCount = computed(() => Math.max(1, Math.ceil((rowsFetch.data.value?.count ?? 0) / SIZE)))
// One agent's list (a configured agent's page) never holds personal-assistant threads: nothing is hidden there.
const personalAssistantHidden = computed(() => !props.agentId && rowsFetch.data.value?.personalAssistantIncluded === false)
const loadError = computed(() => rowsFetch.error.value ? t('loadError') : '')
</script>
