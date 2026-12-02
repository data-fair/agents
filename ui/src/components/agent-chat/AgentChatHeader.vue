<template>
  <v-sheet
    :elevation="elevated ? 3 : 0"
    class="agent-chat-header d-flex align-center py-2 px-4"
    data-testid="agent-chat-header"
  >
    <owner-avatar
      v-if="avatarOwner"
      :owner="avatarOwner"
      :size="28"
      :show-tooltip="false"
      class="mr-2"
    />
    <v-avatar
      v-else
      :size="28"
      class="mr-2"
      data-testid="agent-avatar-placeholder"
    >
      <v-icon
        :icon="mdiRobotOutline"
        class="text-secondary"
      />
    </v-avatar>

    <span
      class="text-title-medium text-truncate text-secondary"
      data-testid="agent-chat-title"
    >
      {{ title }}
    </span>

    <v-menu
      v-if="historyEnabled"
      location="bottom end"
    >
      <template #activator="{ props: menuProps }">
        <v-btn
          v-bind="menuProps"
          :icon="mdiHistory"
          variant="flat"
          density="compact"
          :title="t('history')"
          class="ml-2"
          data-testid="agent-chat-history"
        />
      </template>
      <v-list
        density="compact"
        min-width="280"
        max-height="420"
        class="overflow-y-auto"
        data-testid="agent-chat-conversations"
      >
        <v-list-item
          v-for="conversation of conversations"
          :key="conversation.id"
          :active="conversation.id === activeConversationId"
          data-testid="agent-chat-conversation"
          @click="$emit('selectConversation', conversation)"
        >
          <v-list-item-title class="text-body-medium text-truncate">
            {{ conversation.title || t('untitled') }}
          </v-list-item-title>
          <v-list-item-subtitle class="text-caption">
            {{ formatDate(conversation.lastMessageAt ?? conversation.createdAt) }}
          </v-list-item-subtitle>
        </v-list-item>
        <v-list-item
          v-if="!conversations?.length"
          :title="t('noConversations')"
          disabled
        />
      </v-list>
    </v-menu>

    <!-- Drop this thread and start another with the same agent (use-session-chat's newConversation);
         a signed-in person finds the earlier ones in the history. -->
    <v-btn
      :icon="mdiRefresh"
      variant="flat"
      density="compact"
      :title="t('reset')"
      class="ml-2"
      data-testid="agent-chat-reset"
      @click="$emit('reset')"
    />
    <v-btn
      :icon="mdiCog"
      variant="flat"
      density="compact"
      :title="t('settings')"
      class="ml-2"
      @click="$emit('showDebug')"
    />
    <v-spacer />
  </v-sheet>
</template>

<i18n lang="yaml">
fr:
  settings: Paramètres
  reset: Réinitialiser la conversation
  history: Historique des conversations
  noConversations: Aucune conversation
  untitled: Sans titre
en:
  settings: Settings
  reset: Reset conversation
  history: Conversation history
  noConversations: No conversations
  untitled: Untitled
</i18n>

<script lang="ts" setup>
import type { AvatarOwner } from '@agents/shared/autonomous-agent-identity'
import { useI18n } from 'vue-i18n'
import { mdiCog, mdiRefresh, mdiHistory, mdiRobotOutline } from '@mdi/js'
import OwnerAvatar from '@data-fair/lib-vuetify/owner-avatar.vue'
import type { ConversationSummary } from '~/utils/chat-agents'

defineProps<{
  isAdmin?: boolean
  title?: string
  // Raised (box-shadow) when the transcript is scrolled under the header, mirroring
  // v-app-bar's scroll-behavior="elevate". Driven by the messages container's scroll.
  elevated?: boolean
  /** Whose avatar the agent shows (lib-vuetify's owner-avatar); the robot icon without one. */
  avatarOwner?: AvatarOwner
  /** The person's threads with this chat's agent (the personal assistants' for theirs), newest first. */
  conversations?: ConversationSummary[]
  activeConversationId?: string
  /** Show the history control. Distinct from a populated `conversations`: an empty list is a valid
   * answer and the control must stay there to say so. */
  historyEnabled?: boolean
}>()

defineEmits<{
  showDebug: []
  reset: []
  selectConversation: [conversation: ConversationSummary]
}>()

const { t, locale } = useI18n()

const formatDate = (value?: string) => {
  if (!value) return ''
  return new Intl.DateTimeFormat(locale.value, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value))
}
</script>

<style scoped>
/* Sit above the transcript so the scroll-triggered shadow is cast over it, and
   ease the elevation in/out like a native app bar. */
.agent-chat-header {
  position: relative;
  z-index: 1;
  transition: box-shadow 0.2s ease;
}
</style>
