<template>
  <div />
</template>

<script lang="ts" setup>
/**
 * The run's former own page, still the shape of notification links (api/src/autonomous-agents/page-url.ts):
 * on to the agent's page, on that run.
 */
import { useRoute, useRouter } from 'vue-router'

const route = useRoute('/[type]/[id]/agents/[agentId]/runs/[runId]')
const router = useRouter()
router.replace({
  path: `/${route.params.type}/${route.params.id}/agents/${route.params.agentId}`,
  query: { view: 'run', run: route.params.runId }
})
</script>
