<template>
  <v-avatar
    :size="size"
    data-testid="agent-avatar"
    class="agent-avatar flex-shrink-0"
  >
    <img
      v-if="avatarUrl && !failed"
      :src="avatarUrl"
      alt=""
      class="agent-avatar__img"
      @error="failed = true"
    >
    <v-icon
      v-else
      :icon="mdiRobotOutline"
      class="text-secondary"
    />
  </v-avatar>
</template>

<script lang="ts" setup>
import { ref, watch } from 'vue'
import { mdiRobotOutline } from '@mdi/js'

/**
 * An autonomous agent's face: its identity's avatar (the API's `avatarUrl`), or the robot icon when it
 * has none — a personal assistant, an agent not enrolled yet — or when the image cannot load, so a
 * missing avatar never shows as a broken image.
 */
const props = withDefaults(defineProps<{
  avatarUrl?: string
  size?: number
}>(), {
  avatarUrl: undefined,
  size: 32
})

const failed = ref(false)
// Another agent, another chance: a failure is about one url.
watch(() => props.avatarUrl, () => { failed.value = false })
</script>

<style scoped>
.agent-avatar__img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
</style>
