<template>
  <v-chip
    size="small"
    variant="outlined"
    :color="color"
    :text="t(`outcomes.${key}`)"
    data-testid="agent-run-outcome"
  />
</template>

<i18n lang="yaml">
en:
  outcomes:
    done: Done
    nothing-to-do: Nothing to do
    to-follow-up: To follow up
    handled: Handled
fr:
  outcomes:
    done: Fait
    nothing-to-do: Rien à faire
    to-follow-up: À traiter
    handled: Traitée
</i18n>

<script lang="ts" setup>
/**
 * A task run's reported outcome, in the one name its follow-up has everywhere: a run that needs attention is
 * "to follow up" until an admin continues it or marks it as handled, then "handled".
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { runOutcomeKey } from '~/utils/follow-ups'

const props = defineProps<{ run: any }>()
const { t } = useI18n()

const key = computed(() => runOutcomeKey(props.run))
const colors: Record<string, string> = { done: 'success', 'nothing-to-do': 'default', 'to-follow-up': 'warning', handled: 'default' }
const color = computed(() => colors[key.value ?? ''] ?? 'default')
</script>
