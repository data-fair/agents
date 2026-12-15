<template>
  <v-row class="mb-2">
    <v-col
      cols="12"
      sm="6"
      md="4"
    >
      <v-select
        v-model="period"
        :items="periodItems"
        :label="t('period')"
        density="compact"
        variant="outlined"
        hide-details
      />
    </v-col>
    <v-col
      cols="12"
      sm="6"
      md="4"
    >
      <v-select
        v-model="dimension"
        :items="dimensionItems"
        :label="t('breakdown')"
        density="compact"
        variant="outlined"
        hide-details
      />
    </v-col>
  </v-row>

  <!-- One chart at a time: the period is picked like the breakdown. -->
  <monitoring-account-histogram
    v-if="historyFetch.data.value"
    :entries="historyFetch.data.value.entries"
    :dimension="dimension || null"
    data-testid="usage-history-chart"
  />
</template>

<i18n lang="yaml">
en:
  period: Period
  monthly: By month, last 12 months
  daily: By day, last 30 days
  breakdown: Breakdown
  total: Total
  byModelRole: By model use
  byModel: By model
  byProfile: By user profile
  byTokenClass: By token class
fr:
  period: Période
  monthly: Par mois, 12 derniers mois
  daily: Par jour, 30 derniers jours
  breakdown: Répartition
  total: Total
  byModelRole: Par usage du modèle
  byModel: Par modèle
  byProfile: Par profil utilisateur
  byTokenClass: Par classe de jetons
</i18n>

<script lang="ts" setup>
import { ref, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { $apiPath } from '~/context.ts'
import MonitoringAccountHistogram from '~/components/monitoring-account-histogram.vue'
import type { UsageDimension, UsageEntry } from '~/utils/usage-breakdown'

const props = defineProps<{
  accountType: string
  accountId: string
}>()

const { t } = useI18n()

const dimension = ref<UsageDimension | ''>('')
const period = ref<'monthly' | 'daily'>('monthly')
const periodItems = computed(() => [
  { title: t('monthly'), value: 'monthly' },
  { title: t('daily'), value: 'daily' }
])

const dimensionItems = computed(() => [
  { title: t('total'), value: '' },
  { title: t('byModelRole'), value: 'modelRole' },
  { title: t('byModel'), value: 'model' },
  { title: t('byProfile'), value: 'profile' },
  { title: t('byTokenClass'), value: 'tokenType' }
])

const dimensionQuery = computed(() => dimension.value ? `&dimension=${dimension.value}` : '')

const historyFetch = useFetch<{ entries: UsageEntry[] }>(() => {
  const range = period.value === 'monthly' ? 'scope=account-monthly&months=12' : 'scope=account-daily&days=30'
  return `${$apiPath}/usage/${props.accountType}/${props.accountId}/history?${range}${dimensionQuery.value}`
})
</script>
