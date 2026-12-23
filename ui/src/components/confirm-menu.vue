<template>
  <v-menu
    v-model="menu"
    :activator="activator"
    :open-on-click="!activator"
    :close-on-content-click="false"
    :location="location"
  >
    <template
      v-if="$slots.activator"
      #activator="{ props }"
    >
      <slot
        :props="props"
        name="activator"
      />
    </template>
    <v-card
      :title="title"
      :text="text"
      max-width="500"
      data-testid="confirm-menu"
      data-iframe-height
    >
      <v-card-actions>
        <v-spacer />
        <v-btn
          :text="t('cancel')"
          variant="text"
          @click="menu = false"
        />
        <v-btn
          :loading="action.loading.value"
          :text="yesText"
          color="warning"
          variant="flat"
          data-testid="confirm-menu-yes"
          @click="confirm()"
        />
      </v-card-actions>
    </v-card>
  </v-menu>
</template>

<i18n lang="yaml">
en:
  cancel: Cancel
fr:
  cancel: Annuler
</i18n>

<script lang="ts" setup>
import type { Ref } from 'vue'
import type { VMenu } from 'vuetify/components'
import { useI18n } from 'vue-i18n'

// the object returned by useAsyncAction: its loading shows on the confirm button, an error keeps the menu open
type ConfirmAction = {
  execute: (...args: any[]) => Promise<unknown>
  loading: Readonly<Ref<boolean>>
  error: Readonly<Ref<string | undefined>>
}

const { action, target, activator, location = 'bottom' } = defineProps<{
  action: ConfirmAction
  /** Passed to the action: the row, in a list. */
  target?: unknown
  /** The element to anchor on, when the menu is opened by code rather than by its activator slot. */
  activator?: string
  title: string
  text: string
  yesText: string
  location?: VMenu['location']
}>()

const { t } = useI18n()
const menu = defineModel<boolean>({ default: false })

const confirm = async () => {
  await action.execute(target)
  if (!action.error.value) menu.value = false
}
</script>
