<template>
  <v-container data-iframe-height>
    <v-alert
      type="info"
      variant="tonal"
      data-testid="chat-panel-notice"
      :text="t('account')"
    />
  </v-container>
</template>

<i18n lang="yaml">
en:
  account: This page is for administrators. Your assistant and your agents are in the chat panel, which you open from the top right of the back office.
fr:
  account: Cette page est réservée aux administrateurs. Votre assistant et vos agents sont dans le panneau de conversation, qui s'ouvre en haut à droite du back-office.
</i18n>

<script lang="ts" setup>
import { useI18n } from 'vue-i18n'

/**
 * What someone who is not an admin sees on an admin page. They used to be sent to a full-page chat;
 * the chat is the back office's panel now. (An autonomous agent's page is no admin page: whoever may
 * instruct the agent talks to it there.)
 */
const { t } = useI18n()
</script>
