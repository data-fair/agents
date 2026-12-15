<template>
  <div
    class="d-flex align-center ga-4"
    data-testid="agent-avatar-field"
  >
    <owner-avatar
      :key="version"
      :owner="agent.avatarOwner"
      :size="64"
      :show-tooltip="false"
    />
    <div>
      <v-file-input
        :label="t('label')"
        :prepend-icon="''"
        :prepend-inner-icon="mdiCamera"
        :loading="upload.loading.value"
        accept="image/png,image/jpeg"
        density="compact"
        variant="outlined"
        style="min-width: 260px"
        hide-details
        @update:model-value="onPick"
      />
      <div class="text-body-small text-medium-emphasis mt-1">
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
import type { AvatarOwner } from '@agents/shared/autonomous-agent-identity'
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { mdiCamera } from '@mdi/js'
import { useAsyncAction } from '@data-fair/lib-vue/async-action.js'
import OwnerAvatar from '@data-fair/lib-vuetify/owner-avatar.vue'

/**
 * The agent's avatar, set by the admins of its organization: a multipart POST to simple-directory's own
 * avatar route for the agent's identity (field `avatar`, one image), from the browser with the admin's
 * session, as the enrolment is. owner-avatar builds the same URL and has no cache-buster: after an upload
 * the image is fetched again past the browser's cache, then the preview is re-keyed to show it.
 */
const props = defineProps<{ agent: { avatarOwner: AvatarOwner } }>()
const emit = defineEmits<{ changed: [] }>()
const { t } = useI18n()

const version = ref(0)

const upload = useAsyncAction(async (file: File) => {
  const { type, id } = props.agent.avatarOwner
  const url = `/simple-directory/api/avatars/${type}/${id}/avatar.png`
  const body = new FormData()
  body.append('avatar', file)
  const res = await globalThis.fetch(url, { method: 'POST', body, credentials: 'include' })
  if (!res.ok) throw new Error(await res.text() || String(res.status))
  await globalThis.fetch(url, { cache: 'reload', credentials: 'include' }).catch(() => {})
  version.value++
  emit('changed')
}, { success: t('uploaded') })

const onPick = (value: File | File[] | null) => {
  const file = Array.isArray(value) ? value[0] : value
  if (file) upload.execute(file)
}
</script>
