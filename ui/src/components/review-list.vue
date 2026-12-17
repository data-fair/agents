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
        :to="rowTo ? rowTo(row) : `${base}/review/${row.conversationId}`"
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

import type { RouteLocationRaw } from 'vue-router'

/**
 * `agentId`: one agent's conversations only, on that agent's page (where naming the agent on each row is noise).
 * A row opens the account's review page under `base`, or where `rowTo` says (the agent's page opens it in place).
 */
const props = defineProps<{ accountType: string, accountId: string, base?: string, agentId?: string, rowTo?: (row: any) => RouteLocationRaw }>()
const { t } = useI18n()
const { dayjs } = useLocaleDayjs()
const SIZE = 20

const page = ref(1)

const formatDate = (iso: string) => dayjs(iso).format('lll')
const rowLine = (row: any) => [row.userName || row.userId || '—', formatDate(row.lastMessageAt || row.startedAt), ...(props.agentId ? [] : [row.agentTitle ?? row.agentId])].join(' · ')

const apiBase = computed(() => `${$apiPath}/review/${props.accountType}/${props.accountId}`)

// the section is reused across org switches in the admin settings view: a new account starts at page 1
watch([apiBase, () => props.agentId], () => { page.value = 1 })

const rowsFetch = useFetch<{ results: any[], count?: number, personalAssistantIncluded?: boolean }>(apiBase, {
  query: computed(() => ({ page: page.value, size: SIZE, ...(props.agentId ? { agentId: props.agentId } : {}) })),
  notifError: false
})
const rows = computed(() => rowsFetch.data.value?.results ?? [])
const pageCount = computed(() => Math.max(1, Math.ceil((rowsFetch.data.value?.count ?? 0) / SIZE)))
// One agent's list (a configured agent's page) never holds personal-assistant threads: nothing is hidden there.
const personalAssistantHidden = computed(() => !props.agentId && rowsFetch.data.value?.personalAssistantIncluded === false)
const loadError = computed(() => rowsFetch.error.value ? t('loadError') : '')
</script>
