<template>
  <div data-testid="agent-conversations">
    <h1 class="text-title-large">
      {{ t('title') }}
    </h1>
    <p class="text-body-medium text-medium-emphasis mb-4">
      {{ t('purpose') }}
    </p>
    <p
      v-if="threadsFetch.data.value && !threads.length"
      class="text-body-medium"
      data-testid="agent-conversations-empty"
    >
      {{ t('noConversations') }}
      <router-link :to="{ query: {} }">
        {{ t('start') }}
      </router-link>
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
        <v-list-item-title class="text-body-medium">
          {{ thread.title || formatDate(thread.createdAt) }}
        </v-list-item-title>
        <v-list-item-subtitle class="text-body-small">
          {{ formatDate(thread.lastMessageAt ?? thread.createdAt) }}<span v-if="thread.fromRunId"> · {{ t('fromRun') }}</span>
        </v-list-item-subtitle>
      </v-list-item>
    </v-list>
  </div>
</template>

<i18n lang="yaml">
en:
  title: Conversations
  purpose: Your conversations with this agent. Pick one up where you left it.
  noConversations: No conversation with this agent yet.
  start: Start one
  fromRun: continued from a task run
fr:
  title: Conversations
  purpose: Vos conversations avec cet agent. Reprenez-en une là où vous l'aviez laissée.
  noConversations: Aucune conversation avec cet agent pour l'instant.
  start: En commencer une
  fromRun: suite d'une exécution de tâche
</i18n>

<script lang="ts" setup>
/**
 * The person's own threads with the agent, whoever they are: a conversation belongs to one person. The
 * organization's conversations are another view, for admins (AgentHistory).
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFetch } from '@data-fair/lib-vue/fetch.js'
import { useLocaleDayjs } from '@data-fair/lib-vue/locale-dayjs.js'
import { $apiPath } from '~/context'

const props = defineProps<{
  agentId: string
  accountType: string
  accountId: string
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
