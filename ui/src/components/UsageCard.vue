<template>
  <!-- The subscription's own period and counter: the charts below show the rest, by calendar day and month. -->
  <div
    v-if="credits"
    class="mb-4"
    data-testid="usage-credits"
  >
    <div class="d-flex align-center justify-space-between flex-wrap ga-2">
      <i18n-t
        keypath="creditCap"
        tag="span"
        class="text-body-medium font-weight-medium"
      >
        <template #subscription>
          <!-- The host's page: only where the credits come from a subscription, on the account's own page. -->
          <a
            v-if="subscriptionLink && credits.subscribed"
            :href="`${$siteUrl}/data-fair/subscription`"
            :target="linkTarget"
            data-testid="usage-subscription-link"
          >{{ t('subscription') }}</a>
          <template v-else>
            {{ t('subscription') }}
          </template>
        </template>
      </i18n-t>
      <span class="text-body-medium text-medium-emphasis">
        {{ formatCost(credits.consumption) }} / {{ limited ? `${formatCost(credits.limit)} ${t('credits')}` : t('unlimited') }}
      </span>
    </div>
    <v-progress-linear
      v-if="limited"
      :model-value="credits.limit > 0 ? Math.min(100, credits.consumption / credits.limit * 100) : 100"
      :color="credits.consumption >= credits.limit ? 'error' : 'primary'"
      rounded
      height="6"
      class="mt-2"
    />
  </div>
</template>

<i18n lang="yaml">
fr:
  credits: crédits
  creditCap: Crédits consommés sur la période d'{subscription} en cours
  subscription: abonnement
  unlimited: illimité
en:
  credits: credits
  creditCap: Credits consumed in the current {subscription} period
  subscription: subscription
  unlimited: unlimited
</i18n>

<script lang="ts" setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { $apiPath, $siteUrl } from '../context.ts'
import { formatCredits } from '~/utils/credits'

const props = defineProps<{
  accountType: string
  accountId: string
  /** Link "subscription" to the host's subscription page: on the account's own page, not a superadmin's view of it. */
  subscriptionLink?: boolean
}>()

const { t, locale } = useI18n()

/**
 * The org-wide credit allowance pushed by the customers service, and the counter recordUsage increments,
 * for the subscription's current period. Read from the usage endpoint, which serves the two figures from
 * the same read so they cannot disagree.
 */
const usageFetch = useFetch<{ credits?: { limit: number, consumption: number, subscribed?: boolean } }>(
  () => `${$apiPath}/usage/${props.accountType}/${props.accountId}`
)
const credits = computed(() => usageFetch.data.value?.credits)
// framed by the host: its page replaces the frame's; standalone: a new tab
const linkTarget = window.top !== window.self ? '_top' : '_blank'
const limited = computed(() => !!credits.value && credits.value.limit !== -1)

function formatCost (amount: number): string {
  return formatCredits(locale.value, amount)
}
</script>
