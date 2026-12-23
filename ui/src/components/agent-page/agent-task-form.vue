<template>
  <h1 class="text-title-large mb-4">
    {{ taskId ? t('editTask') : t('newTask') }}
  </h1>

  <df-layout-fetch-error
    v-if="taskFetch.error.value"
    :error="taskFetch.error.value"
    :retry="taskFetch.refresh"
  />

  <v-skeleton-loader
    v-else-if="!draft"
    type="article, actions"
  />

  <template v-else>
    <v-form
      ref="formRef"
      v-model="valid"
      data-testid="agent-task-form"
    >
      <vjsf-task-write-req
        v-model="draft"
        :locale="locale"
        :options="vjsfOptions"
      />
    </v-form>
    <!-- A refusal (the per-agent cap, the minimum interval, a schedule with no next slot) keeps the input. -->
    <v-alert
      v-if="formError"
      :text="formError"
      type="warning"
      variant="outlined"
      density="compact"
      class="mt-4"
      data-testid="agent-task-form-error"
    />
    <div class="d-flex justify-end ga-2 mt-4">
      <v-btn
        :text="t('cancel')"
        :to="{ query: { view: 'tasks' } }"
        :active="false"
        variant="text"
      />
      <v-btn
        :loading="saving"
        :disabled="valid === false"
        :text="t('save')"
        color="primary"
        variant="flat"
        data-testid="agent-task-save"
        @click="save()"
      />
    </div>
  </template>
</template>

<i18n lang="yaml">
en:
  newTask: New task
  editTask: Edit task
  cancel: Cancel
  save: Save
  saved: The task has been saved
  failed: The task could not be saved
fr:
  newTask: Nouvelle tâche
  editTask: Modifier la tâche
  cancel: Annuler
  save: Enregistrer
  saved: La tâche a été enregistrée
  failed: La tâche n'a pas pu être enregistrée
</i18n>

<script lang="ts" setup>
/** The one task form, for create (no task id) and edit: a view of the agent's page, back to its tasks once saved. */
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useFetch } from '@data-fair/lib-vue/fetch.js'
import { useUiNotif } from '@data-fair/lib-vue/ui-notif.js'
import VjsfTaskWriteReq from '~/components/vjsf/vjsf-task-write-req.vue'
import { apiErrorMessage } from '~/utils/api-error'
import { $apiPath, $fetch } from '~/context'

const props = defineProps<{
  agentId: string
  accountType: string
  accountId: string
  taskId?: string
}>()
/** What the open form is about, for the host's breadcrumbs. */
const emit = defineEmits<{ label: [label: string] }>()

const { t, locale } = useI18n()
const router = useRouter()
const { sendUiNotif } = useUiNotif()

const tasksUrl = `${$apiPath}/autonomous-agents/${props.accountType}/${props.accountId}/${props.agentId}/tasks`
const taskFetch = useFetch<any>(() => props.taskId ? `${tasksUrl}/${props.taskId}` : null, { notifError: false })

const formRef = ref<any>(null)
const valid = ref<boolean | null>(null)
const draft = ref<any>(props.taskId ? undefined : {})
const formError = ref<string | null>(null)
const saving = ref(false)

const vjsfOptions = {
  // 'input', as the agent form: a value that reaches the model only on blur is missed by a Save
  // clicked right after typing it.
  validateOn: 'input' as const,
  updateOn: 'input' as const,
  density: 'comfortable' as const,
  titleDepth: 4,
  readOnlyPropertiesMode: 'hide' as const
}

watch(taskFetch.data, task => {
  if (!task) return
  // the four keys the PUT replaces
  draft.value = { title: task.title, prompt: task.prompt, scheduling: task.scheduling, enabled: task.enabled }
  emit('label', task.title)
}, { immediate: true })
if (!props.taskId) emit('label', t('newTask'))

const save = async () => {
  const validation = await formRef.value?.validate()
  if (validation && validation.valid === false) return
  saving.value = true
  formError.value = null
  try {
    await $fetch(props.taskId ? `${tasksUrl}/${props.taskId}` : tasksUrl, {
      method: props.taskId ? 'PUT' : 'POST', body: draft.value, credentials: 'include'
    })
    sendUiNotif({ type: 'success', msg: t('saved') })
    await router.push({ query: { view: 'tasks' } })
  } catch (error) {
    formError.value = apiErrorMessage(error) ?? t('failed')
  } finally {
    saving.value = false
  }
}
</script>
