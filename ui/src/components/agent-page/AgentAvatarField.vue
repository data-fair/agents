<template>
  <div
    class="d-flex align-center ga-4"
    data-testid="agent-avatar-field"
  >
    <agent-avatar
      :avatar-url="previewUrl"
      :size="64"
    />
    <div>
      <v-file-input
        :label="t('label')"
        accept="image/png,image/jpeg"
        :prepend-icon="''"
        :prepend-inner-icon="mdiCamera"
        density="compact"
        variant="outlined"
        hide-details
        :loading="upload.loading.value"
        style="min-width: 260px"
        @update:model-value="onPick"
      />
      <div class="text-caption text-medium-emphasis mt-1">
        {{ t('hint') }}
      </div>
    </div>
  </div>
</template>

<i18n lang="yaml">
en:
  label: Avatar
  hint: "An image of 200 kB at most. It is the agent's face wherever it appears."
  uploaded: The avatar has been updated
fr:
  label: Avatar
  hint: "Une image de 200 Ko au maximum. C'est le visage de l'agent partout où il apparaît."
  uploaded: L'avatar a été mis à jour
</i18n>

<script lang="ts" setup>
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { mdiCamera } from '@mdi/js'
import { useAsyncAction } from '@data-fair/lib-vue/async-action.js'
import AgentAvatar from '~/components/AgentAvatar.vue'

/**
 * The agent's avatar, set by the admins of its organization: a multipart POST to simple-directory's own
 * avatar route for the agent's identity (field `avatar`, one image), from the browser with the admin's
 * session, as the enrolment is. The preview then bypasses the browser's cache of the old image.
 */
const props = defineProps<{ agent: any }>()
const emit = defineEmits<{ changed: [] }>()
const { t } = useI18n()

const version = ref(0)
const previewUrl = computed(() => {
  const url: string | undefined = props.agent.avatarUrl
  return url && version.value ? `${url}?v=${version.value}` : url
})

const upload = useAsyncAction(async (file: File) => {
  const body = new FormData()
  body.append('avatar', file)
  const res = await globalThis.fetch(props.agent.avatarUrl, { method: 'POST', body, credentials: 'include' })
  if (!res.ok) throw new Error(await res.text() || String(res.status))
  version.value = Date.now()
  emit('changed')
}, { success: t('uploaded') })

const onPick = (value: File | File[] | null) => {
  const file = Array.isArray(value) ? value[0] : value
  if (file) upload.execute(file)
}
</script>
