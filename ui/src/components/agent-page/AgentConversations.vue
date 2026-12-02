<template>
  <div data-testid="agent-conversations">
    <h2 class="text-h6 mb-2">
      {{ t('mine') }}
    </h2>
    <p
      v-if="threadsFetch.data.value && !threads.length"
      class="text-body-2 text-medium-emphasis"
    >
      {{ t('noConversations') }}
    </p>
    <v-list
      v-else
      density="compact"
    >
      <v-list-item
        v-for="thread of threads"
        :key="thread.id"
        :to="{ query: { view: 'conversation', conversation: thread.id } }"
        data-testid="agent-conversation"
      >
        <v-list-item-title class="text-body-2">
          {{ thread.title || formatDate(thread.createdAt) }}
        </v-list-item-title>
        <v-list-item-subtitle class="text-caption">
          {{ formatDate(thread.lastMessageAt ?? thread.createdAt) }}<span v-if="thread.fromRunId"> · {{ t('fromRun') }}</span>
        </v-list-item-subtitle>
      </v-list-item>
    </v-list>

    <!-- The organization's conversations with this agent, read through review and its consent rules. -->
    <div
      v-if="isAdmin"
      class="mt-6"
      data-testid="agent-conversations-review"
    >
      <h2 class="text-h6 mb-2">
        {{ t('organization') }}
      </h2>
      <review-list
        :account-type="accountType"
        :account-id="accountId"
        :agent-id="agentId"
        :base="`/${accountType}/${accountId}`"
      />
    </div>
  </div>
</template>

<i18n lang="yaml">
en:
  mine: My conversations
  noConversations: No conversation with this agent yet.
  fromRun: continued from a task run
  organization: The organization's conversations
fr:
  mine: Mes conversations
  noConversations: Aucune conversation avec cet agent pour l'instant.
  fromRun: suite d'une exécution de tâche
  organization: Les conversations de l'organisation
</i18n>

<script lang="ts" setup>
/**
 * The person's own threads with the agent (whoever they are: a conversation belongs to one person), and for
 * an organization admin the organization's, through the review list.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFetch } from '@data-fair/lib-vue/fetch.js'
import { useLocaleDayjs } from '@data-fair/lib-vue/locale-dayjs.js'
import ReviewList from '~/components/ReviewList.vue'
import { $apiPath } from '~/context'

const props = defineProps<{
  agentId: string
  accountType: string
  accountId: string
  isAdmin: boolean
}>()

const { t } = useI18n()
const { dayjs } = useLocaleDayjs()
const formatDate = (value?: string) => value ? dayjs(value).format('lll') : ''

const threadsFetch = useFetch<{ results: any[] }>(() => `${$apiPath}/conversations/${props.accountType}/${props.accountId}`, {
  query: computed(() => ({ agentId: props.agentId }))
})
// One agent's list keeps the threads with no message yet (a socket closed before the first one): not history.
const threads = computed(() => (threadsFetch.data.value?.results ?? []).filter(thread => (thread.messageSeq ?? 0) > 0))
</script>
