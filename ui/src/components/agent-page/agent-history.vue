<template>
  <div data-testid="agent-history">
    <h1 class="text-title-large">
      {{ t('title') }}
    </h1>
    <p class="text-body-medium text-medium-emphasis mb-4">
      {{ t('purpose') }}
    </p>
    <!-- Read through review and its consent rules; a row opens in this page, not on the account's review page. -->
    <review-list
      :account-type="accountType"
      :account-id="accountId"
      :agent-id="agentId"
      :row-to="row => ({ query: { view: 'history', conversation: row.conversationId } })"
    />
  </div>
</template>

<i18n lang="yaml">
en:
  title: Conversation history
  purpose: The organization members' conversations with this agent, read-only, according to their consent.
fr:
  title: Historique des conversations
  purpose: Les conversations des membres de l'organisation avec cet agent, en lecture seule, selon leur consentement.
</i18n>

<script lang="ts" setup>
/** The organization's conversations with one agent, for its admins. */
import { useI18n } from 'vue-i18n'
import ReviewList from '~/components/review-list.vue'

defineProps<{
  agentId: string
  accountType: string
  accountId: string
}>()

const { t } = useI18n()
</script>
