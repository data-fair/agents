<template>
  <v-container data-iframe-height>
    <v-alert
      :text="t('account')"
      color="primary"
      variant="outlined"
      data-testid="chat-panel-notice"
    />
  </v-container>
</template>

<i18n lang="yaml">
en:
  account: This page is for administrators. Your assistant is in the chat panel, which you open from the top right of the back office. Each agent you may instruct has its own page, reached from the agents block of the dashboard.
fr:
  account: Cette page est réservée aux administrateurs. Votre assistant est dans le panneau de conversation, qui s'ouvre en haut à droite du back-office. Chaque agent que vous pouvez solliciter a sa propre page, accessible depuis le bloc des agents du tableau de bord.
</i18n>

<script lang="ts" setup>
import { useI18n } from 'vue-i18n'

/**
 * What someone who is not an admin sees on an admin page. They used to be sent to a full-page chat;
 * the chat is the back office's panel now, for the personal assistant. (An autonomous agent's page is no
 * admin page: whoever may instruct the agent talks to it there, and finds it in the dashboard's agents block.)
 */
const { t } = useI18n()
</script>
