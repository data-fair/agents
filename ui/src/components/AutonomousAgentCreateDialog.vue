<template>
  <v-dialog
    v-model="open"
    max-width="560"
  >
    <v-card :title="t('title')">
      <v-card-text>
        <v-form
          ref="formRef"
          @submit.prevent="create()"
        >
          <v-text-field
            v-model="title"
            :label="t('name')"
            :rules="[v => !!v?.trim() || t('required')]"
            :maxlength="AUTONOMOUS_AGENT_TITLE_MAX"
            data-testid="autonomous-agent-create-title"
            counter
            autofocus
          />
          <v-select
            v-model="role"
            :items="roles"
            :label="t('role')"
            :hint="t('roleHint')"
            :rules="[v => !!v || t('required')]"
            class="mb-4"
            data-testid="autonomous-agent-create-role"
            persistent-hint
          />
          <nhi-scopes-field
            v-model="scopes"
            :items="scopeItems"
            class="mb-4"
          />
          <div class="text-title-small mb-1">
            {{ t('example') }}
          </div>
          <v-btn-toggle
            v-model="example"
            color="primary"
            variant="outlined"
            mandatory
            divided
          >
            <v-btn
              v-for="key of AUTONOMOUS_AGENT_EXAMPLE_KEYS"
              :key="key"
              :value="key"
              :text="t('examples.' + key)"
              :data-testid="`autonomous-agent-create-example-${key}`"
            />
          </v-btn-toggle>
        </v-form>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn
          :text="t('cancel')"
          variant="text"
          @click="open = false"
        />
        <v-btn
          :loading="saving"
          :text="t('create')"
          color="primary"
          variant="flat"
          data-testid="autonomous-agent-save"
          @click="create()"
        />
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<i18n lang="yaml">
en:
  title: Create an autonomous agent
  name: Name
  required: Required
  role: Role in the organization
  roleHint: What the autonomous agent can do in data-fair, like a member with this role.
  example: Start from an example
  examples:
    publication: Data publication
    quality: Quality monitoring
    blank: Blank
  cancel: Cancel
  create: Create
  createFailed: Could not create this autonomous agent.
  notEnrolled: "The autonomous agent was created, but its identity could not be: {reason}"
  rolesFailed: The organization's roles could not be read, only the default ones are offered.
fr:
  title: Créer un agent autonome
  name: Nom
  required: Obligatoire
  role: Rôle dans l'organisation
  roleHint: Ce que l'agent autonome peut faire dans data-fair, comme un membre ayant ce rôle.
  example: Partir d'un exemple
  examples:
    publication: Publication de données
    quality: Suivi de qualité
    blank: Vierge
  cancel: Annuler
  create: Créer
  createFailed: Impossible de créer cet agent autonome.
  notEnrolled: "L'agent autonome a été créé, mais pas son identité : {reason}"
  rolesFailed: Les rôles de l'organisation n'ont pas pu être lus, seuls les rôles par défaut sont proposés.
</i18n>

<script lang="ts" setup>
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { ofetch } from 'ofetch'
import { useUiNotif } from '@data-fair/lib-vue/ui-notif.js'
import { $apiPath, $fetch, $sdUrl } from '~/context'
import { useAutonomousAgentEnrolment } from '~/composables/use-autonomous-agent-enrolment'
import { AUTONOMOUS_AGENT_EXAMPLE_KEYS, exampleFields } from '~/utils/autonomous-agent-examples'
import type { AutonomousAgentExampleKey } from '~/utils/autonomous-agent-examples'
import { enrolmentErrorMessage } from '~/utils/autonomous-agent-enrolment-error'
import NhiScopesField from '~/components/agent-page/NhiScopesField.vue'
import type { ScopeRow } from '~/utils/nhi-scopes'

const props = defineProps<{ accountType: string, accountId: string }>()
const open = defineModel<boolean>({ default: false })

const { t, locale } = useI18n()
const router = useRouter()
const { sendUiNotif } = useUiNotif()
const { enrol, readScopes } = useAutonomousAgentEnrolment(props.accountType, props.accountId)

// simple-directory caps an identity name at 150 characters and ours adds " (autonomous agent)" (19): keep in step with api/types/autonomous-agent/schema.js.
const AUTONOMOUS_AGENT_TITLE_MAX = 131
const DEFAULT_ROLES = ['admin', 'user']
const formRef = ref<any>(null)
const title = ref('')
const role = ref('user')
const example = ref<AutonomousAgentExampleKey>('blank')
const roles = ref<string[]>(DEFAULT_ROLES)
// Nothing chosen by default: an identity with no maximum scopes is unrestricted, what its role allows.
const scopes = ref<string[]>([])
const scopeItems = ref<ScopeRow[]>([])
const saving = ref(false)

// The organization's own roles (simple-directory), so a role it does not have is not offered. Cross-service:
// ofetch directly, not $fetch, whose baseURL would rewrite the path (see use-autonomous-agent-enrolment).
const loadRoles = async () => {
  try {
    const list = await ofetch<string[]>(`${$sdUrl}/api/organizations/${props.accountId}/roles`, { credentials: 'include' })
    roles.value = Array.isArray(list) && list.length ? list : DEFAULT_ROLES
  } catch {
    roles.value = DEFAULT_ROLES
    sendUiNotif({ type: 'warning', msg: t('rolesFailed') })
  }
  // Least privilege: without a `user` role, the first non-admin one, else none (the admin must choose).
  if (!roles.value.includes(role.value)) role.value = roles.value.find(r => r !== 'admin') ?? ''
}

watch(open, (isOpen) => {
  if (!isOpen) return
  title.value = ''
  role.value = 'user'
  example.value = 'blank'
  scopes.value = []
  loadRoles()
  readScopes().then(rows => { scopeItems.value = rows }).catch(() => { scopeItems.value = [] })
})

const create = async () => {
  if (saving.value) return
  if (!(await formRef.value?.validate())?.valid) return
  saving.value = true
  let created: { id: string, title: string, role?: string }
  try {
    const name = title.value.trim()
    // An empty instructions string is left out rather than stored, as the configuration form holds an
    // empty field.
    const { instructions, ...fields } = exampleFields(example.value, locale.value === 'fr' ? 'fr' : 'en', name)
    created = await $fetch(`${$apiPath}/autonomous-agents/${props.accountType}/${props.accountId}`, {
      method: 'POST',
      body: { title: name, role: role.value, ...fields, ...(instructions ? { instructions } : {}), mcpServers: [], enabled: true },
      credentials: 'include'
    })
  } catch (error) {
    sendUiNotif({ type: 'error', msg: t('createFailed'), error })
    saving.value = false
    return
  }
  let enrolReason = ''
  try {
    await enrol({ ...created, scopes: scopes.value })
  } catch (error) {
    // The agent exists; only its identity does not. Say so, and land on the page, where it can be retried.
    const reason = enrolmentErrorMessage(error)
    sendUiNotif({ type: 'warning', msg: t('notEnrolled', { reason }) })
    enrolReason = reason
  }
  open.value = false
  saving.value = false
  // The page shows the reason persistently beside its retry button (the notification above is transient).
  await router.push({ path: `/${props.accountType}/${props.accountId}/agents/${created.id}`, state: enrolReason ? { enrolError: enrolReason } : {} })
}
</script>
