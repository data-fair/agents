<template>
  <div>
    <v-alert
      v-if="credits"
      color="primary"
      variant="outlined"
      density="compact"
      class="mb-4"
    >
      <template v-if="credits.limit === -1">
        {{ t('globalUnlimited') }}
      </template>
      <template v-else>
        {{ t('globalLimit', { limit: formatNumber(credits.limit) }) }}
      </template>
      {{ t('globalHint') }}
    </v-alert>
    <v-table density="comfortable">
      <thead>
        <tr>
          <th>{{ t('profile') }}</th>
          <th>{{ t('unlimited') }}</th>
          <th style="min-width: 220px;">
            {{ t('monthlyLimit') }}
          </th>
          <th class="text-right">
            {{ t('weekly') }}
          </th>
          <th class="text-right">
            {{ t('daily') }}
          </th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="role in roles"
          :key="role"
        >
          <td>
            <div class="font-weight-medium">
              {{ t(`roles.${role}`) }}
            </div>
            <div
              v-if="role === 'untrusted' || role === 'autonomousAgent'"
              class="text-body-small text-medium-emphasis"
            >
              {{ t(`hints.${role}`) }}
            </div>
          </td>
          <td>
            <v-checkbox-btn
              :model-value="quota(role).unlimited"
              :aria-label="`${t(`roles.${role}`)} - ${t('unlimited')}`"
              color="primary"
              @update:model-value="(unlimited: boolean) => setUnlimited(role, unlimited)"
            />
          </td>
          <td>
            <v-text-field
              v-if="!quota(role).unlimited"
              :model-value="quota(role).monthlyLimit"
              :aria-label="`${t(`roles.${role}`)} - ${t('monthlyLimit')}`"
              :suffix="limitSuffix"
              :rules="[nonNegative]"
              type="number"
              min="0"
              density="compact"
              variant="outlined"
              hide-details="auto"
              class="my-1"
              @update:model-value="(value: string) => setMonthlyLimit(role, value)"
            />
            <span
              v-else
              class="text-medium-emphasis"
            >{{ t('unlimitedValue') }}</span>
          </td>
          <td class="text-right text-medium-emphasis">
            {{ derived(role, 2) }}
          </td>
          <td class="text-right text-medium-emphasis">
            {{ derived(role, 4) }}
          </td>
        </tr>
      </tbody>
    </v-table>
    <p class="text-body-small text-medium-emphasis mt-2">
      {{ t('footnote') }}
    </p>
  </div>
</template>

<i18n lang="yaml">
en:
  profile: Limit for
  unlimited: Unlimited
  unlimitedValue: unlimited
  monthlyLimit: Per month
  weekly: Per week
  daily: Per day
  globalLimit: "Account global limit: {limit} AI credits."
  globalUnlimited: "Account global limit: unlimited."
  globalHint: It applies to everyone together, on top of the individual limits below.
  hints:
    untrusted: Shared by all
    autonomousAgent: Conversations and planned tasks together
  footnote: In AI credits, 0 = no access. A person's conversations with the personal assistant count in their limit.
  mustBePositive: Must be positive or zero
  roles:
    admin: Each admin
    contrib: Each contributor
    user: Each simple user
    external: Each external user
    anonymous: Each anonymous user
    untrusted: All anonymous and external users together
    autonomousAgent: Each autonomous agent
fr:
  profile: Limite pour
  unlimited: Illimité
  unlimitedValue: illimité
  monthlyLimit: Par mois
  weekly: Par semaine
  daily: Par jour
  globalLimit: "Limite globale du compte : {limit} crédits IA."
  globalUnlimited: "Limite globale du compte : illimitée."
  globalHint: Elle s'applique à tous ensemble, en plus des limites individuelles ci-dessous.
  hints:
    untrusted: Partagée par tous
    autonomousAgent: Conversations et tâches planifiées ensemble
  footnote: En crédits IA, 0 = aucun accès. Les conversations d'une personne avec l'assistant personnel comptent dans sa limite.
  mustBePositive: Doit être positif ou nul
  roles:
    admin: Chaque administrateur
    contrib: Chaque contributeur
    user: Chaque utilisateur simple
    external: Chaque utilisateur externe
    anonymous: Chaque utilisateur anonyme
    untrusted: Tous les anonymes et externes ensemble
    autonomousAgent: Chaque agent autonome
</i18n>

<script lang="ts" setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFetch } from '@data-fair/lib-vue/fetch.js'
import type { Settings } from '#api/types'
import { $apiPath } from '~/context'
import settingsSchema from '../../../api/types/settings/schema.js'

type Quotas = NonNullable<Settings['quotas']>
type RoleQuota = Quotas['admin']
type QuotaRole = 'admin' | 'contrib' | 'user' | 'external' | 'anonymous' | 'untrusted' | 'autonomousAgent'

const props = defineProps<{
  modelValue: Quotas | undefined
  accountType: string
  accountId: string
}>()
const emit = defineEmits<{ 'update:modelValue': [Quotas] }>()

const { t, locale } = useI18n()

// contributors, simple users and autonomous agents only exist in an organization
const roles = computed<QuotaRole[]>(() => props.accountType === 'organization'
  ? ['admin', 'contrib', 'user', 'external', 'anonymous', 'untrusted', 'autonomousAgent']
  : ['admin', 'external', 'anonymous', 'untrusted'])

const emptyQuota: RoleQuota = { unlimited: false, monthlyLimit: 0 }
// Settings stored before the autonomous agent line get its default, as the server applies it (withQuotaDefaults).
const agentDefault = settingsSchema.properties.quotas.properties.autonomousAgent.default as RoleQuota
const stored = (role: QuotaRole): RoleQuota => (props.modelValue?.[role] as RoleQuota | undefined) ??
  (role === 'autonomousAgent' ? agentDefault : emptyQuota)
// The pool is the one line where the server reads 0 as "no cap" (a person's or an agent's 0 is "no
// access"): it is shown as unlimited, so "0 = no access" holds for every row the table shows.
const quota = (role: QuotaRole): RoleQuota => {
  const q = stored(role)
  return role === 'untrusted' && !q.monthlyLimit ? { ...q, unlimited: true } : q
}
// the cap a pool starts from when it is given one
const poolStartingCap = 1000

const setUnlimited = (role: QuotaRole, unlimited: boolean) => {
  if (role === 'untrusted' && !unlimited && !stored(role).monthlyLimit) update(role, { unlimited, monthlyLimit: poolStartingCap })
  else update(role, { unlimited })
}

const setMonthlyLimit = (role: QuotaRole, value: string) => {
  // an emptied pool field waits for a value: emitting 0 would flip the row to unlimited mid-edit
  if (role === 'untrusted' && value === '') return
  update(role, { monthlyLimit: value === '' ? 0 : Number(value) })
}

// always emit a new object: the parent keeps the exact emitted value as its slice.
// The roles hidden for a personal account are kept as they are.
const update = (role: QuotaRole, patch: Partial<RoleQuota>) => {
  const required: QuotaRole[] = ['admin', 'contrib', 'user', 'external', 'anonymous']
  const base = Object.fromEntries(required.map(r => [r, quota(r)]))
  emit('update:modelValue', { ...base, ...props.modelValue, [role]: { ...quota(role), ...patch } } as Quotas)
}

const nonNegative = (value: any) => value === '' || Number(value) >= 0 || t('mustBePositive')

/**
 * The account-wide credit allowance (pushed by the customers service): every
 * per-profile quota is a share of it, so it is shown next to each limit.
 */
const usageFetch = useFetch<{ credits?: { limit: number, consumption: number } }>(() => `${$apiPath}/usage/${props.accountType}/${props.accountId}`)
const credits = computed(() => usageFetch.data.value?.credits)

const formatNumber = (value: number) => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 2 }).format(value)

const limitSuffix = computed(() => {
  if (!credits.value || credits.value.limit === -1) return undefined
  return `/ ${formatNumber(credits.value.limit)}`
})

const derived = (role: QuotaRole, divider: number) => {
  const q = quota(role)
  if (q.unlimited) return t('unlimitedValue')
  if (!q.monthlyLimit) return '-'
  return formatNumber(q.monthlyLimit / divider)
}
</script>
