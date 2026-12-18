<template>
  <div
    :class="inline ? 'd-flex flex-wrap ga-2' : ''"
    data-testid="autonomous-agent-membership"
  >
    <v-select
      :model-value="modelValue.role"
      :items="roleItems"
      :label="t('role')"
      :hint="inline ? undefined : t('roleHint')"
      :persistent-hint="!inline"
      :rules="[(v: string) => !!v || t('required')]"
      :readonly="readonly"
      :density="inline ? 'compact' : undefined"
      :hide-details="inline"
      :class="inline ? 'membership-inline' : 'mb-4'"
      data-testid="autonomous-agent-role"
      @update:model-value="(role: string) => emit('update:modelValue', { ...modelValue, role })"
    />
    <!-- An organization without departments has nothing to offer: the identity stays at its root. -->
    <v-select
      v-if="departments.length"
      :model-value="modelValue.department ?? null"
      :items="departments"
      :label="departmentLabel"
      :hint="inline ? undefined : t('departmentHint')"
      :persistent-hint="!inline"
      :readonly="readonly"
      :clearable="!readonly"
      :density="inline ? 'compact' : undefined"
      :hide-details="inline"
      :class="inline ? 'membership-inline' : 'mb-4'"
      item-title="name"
      item-value="id"
      data-testid="autonomous-agent-department"
      @update:model-value="(department: string | null) => emit('update:modelValue', department ? { ...modelValue, department } : { role: modelValue.role })"
    />
  </div>
</template>

<i18n lang="yaml">
en:
  role: Role in the organization
  roleHint: What the agent can do in the platform's services, like a member with this role.
  department: Department
  departmentHint: Leave empty for the organization's root.
  required: Required
  rolesFailed: The organization's roles could not be read, only the default ones are offered.
fr:
  role: Rôle dans l'organisation
  roleHint: Ce que l'agent peut faire dans les services de la plateforme, comme un membre ayant ce rôle.
  department: Département
  departmentHint: Laissez vide pour la racine de l'organisation.
  required: Obligatoire
  rolesFailed: Les rôles de l'organisation n'ont pas pu être lus, seuls les rôles par défaut sont proposés.
</i18n>

<script lang="ts" setup>
/**
 * The agent's membership in its organization, its role and its department. Both are its identity's, in
 * simple-directory: this only offers the organization's own roles and departments, the caller reads and
 * writes the identity.
 */
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ofetch } from 'ofetch'
import { useUiNotif } from '@data-fair/lib-vue/ui-notif.js'
import type { IdentityMembership } from '@agents/shared/autonomous-agent-identity'
import { $sdUrl } from '~/context'

const props = defineProps<{
  accountId: string
  modelValue: IdentityMembership
  readonly?: boolean
  /** On one line, without hints: beside the button that creates the identity. */
  inline?: boolean
  /** For an identity not created yet: a role the organization does not have is replaced by the least privilege. */
  fresh?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: IdentityMembership] }>()

const { t } = useI18n()
const { sendUiNotif } = useUiNotif()

const DEFAULT_ROLES = ['admin', 'user']
const roles = ref<string[]>(DEFAULT_ROLES)
const departments = ref<{ id: string, name: string }[]>([])
const orgDepartmentLabel = ref<string | undefined>()
// An existing identity's role is shown even when the organization's roles could not be read.
const roleItems = computed(() => !props.modelValue.role || roles.value.includes(props.modelValue.role) ? roles.value : [...roles.value, props.modelValue.role])
const departmentLabel = computed(() => orgDepartmentLabel.value || t('department'))

// Cross-service: ofetch directly, not $fetch, whose baseURL would rewrite the path (see use-autonomous-agent-enrolment).
const orgUrl = `${$sdUrl}/api/organizations/${props.accountId}`

onMounted(async () => {
  const [rolesResult, orgResult] = await Promise.allSettled([
    ofetch<string[]>(`${orgUrl}/roles`, { credentials: 'include' }),
    ofetch<{ departments?: { id: string, name: string }[], departmentLabel?: string }>(orgUrl, { credentials: 'include' })
  ])
  if (rolesResult.status === 'fulfilled' && Array.isArray(rolesResult.value) && rolesResult.value.length) {
    roles.value = rolesResult.value
  } else if (rolesResult.status === 'rejected' && !props.readonly) {
    sendUiNotif({ type: 'warning', msg: t('rolesFailed') })
  }
  if (orgResult.status === 'fulfilled') {
    departments.value = orgResult.value.departments ?? []
    orgDepartmentLabel.value = orgResult.value.departmentLabel
  }
  if (!props.fresh) return
  // Least privilege: without a `user` role, the first non-admin one, else none (the admin must choose).
  if (!roles.value.includes(props.modelValue.role)) {
    emit('update:modelValue', { ...props.modelValue, role: roles.value.find(r => r !== 'admin') ?? '' })
  }
})
</script>

<style scoped>
.membership-inline {
  min-width: 180px;
  max-width: 260px;
}
</style>
