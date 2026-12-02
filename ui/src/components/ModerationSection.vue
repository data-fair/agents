<template>
  <div>
    <v-alert
      v-if="failOpenAlert"
      :text="t('failOpenWarning', { rate: failOpenRatePct })"
      type="warning"
      density="compact"
      class="mb-4"
    />
    <p
      v-if="loadError"
      class="text-error text-body-small"
    >
      {{ loadError }}
    </p>
    <v-row
      v-if="stats"
      class="mb-2"
      density="compact"
    >
      <v-col
        v-for="card in statCards"
        :key="card.label"
        cols="6"
        md="3"
      >
        <v-card density="compact">
          <v-card-text>
            <div class="text-title-large">
              {{ card.value }}
            </div>
            <div class="text-body-small text-medium-emphasis">
              {{ card.label }}
            </div>
          </v-card-text>
        </v-card>
      </v-col>
    </v-row>

    <v-btn
      :loading="probing"
      size="small"
      variant="tonal"
      class="mb-2"
      @click="runProbe"
    >
      {{ t('probe') }}
    </v-btn>
    <v-list
      v-if="probeResults.length"
      density="compact"
    >
      <v-list-item
        v-for="row in probeResults"
        :key="row.key"
      >
        <template #prepend>
          <v-chip
            :color="row.error ? 'warning' : (row.action === 'block' ? 'error' : 'success')"
            size="small"
            class="mr-2"
          >
            {{ row.error ? t('probeError') : row.action }}
          </v-chip>
        </template>
        <v-list-item-title class="text-body-medium">
          {{ row.message }}
        </v-list-item-title>
        <v-list-item-subtitle class="text-body-small">
          {{ t('stage1', { answer: row.stage1 ?? '—' }) }} · {{ row.category || row.error || '—' }} · {{ Math.round(row.latencyMs) }}ms
        </v-list-item-subtitle>
      </v-list-item>
    </v-list>
    <template v-if="tripwireResults.length">
      <h4 class="text-title-small mt-2">
        {{ t('tripwireProbe') }}
        <v-chip
          v-if="!tripwireEnabled"
          size="x-small"
          class="ml-2"
        >
          {{ t('tripwireOff') }}
        </v-chip>
      </h4>
      <v-list density="compact">
        <v-list-item
          v-for="row in tripwireResults"
          :key="row.key"
        >
          <template #prepend>
            <v-chip
              :color="row.error ? 'warning' : (row.suspected ? 'error' : 'success')"
              size="small"
              class="mr-2"
            >
              {{ row.error && row.suspected === undefined ? t('probeError') : (row.suspected ? t('withheld') : t('passed')) }}
            </v-chip>
          </template>
          <v-list-item-title class="text-body-medium">
            {{ row.text }}
          </v-list-item-title>
          <v-list-item-subtitle class="text-body-small">
            {{ t('stage1', { answer: row.stage1 ?? '—' }) }} · {{ row.error || row.reason || '—' }} · {{ Math.round(row.latencyMs) }}ms
          </v-list-item-subtitle>
        </v-list-item>
      </v-list>
    </template>

    <h4 class="text-title-medium mt-4 mb-2">
      {{ t('recentBlocks') }}
    </h4>
    <p
      v-if="!blocks.length"
      class="text-body-small text-medium-emphasis"
    >
      {{ t('noBlocks') }}
    </p>
    <v-list
      v-else
      density="compact"
    >
      <v-list-item
        v-for="(row, i) in blocks"
        :key="i"
      >
        <v-list-item-title class="text-body-medium">
          {{ row.messageExcerpt || '—' }}
        </v-list-item-title>
        <v-list-item-subtitle class="text-body-small">
          {{ row.category || '—' }} · {{ row.reason || '—' }} · {{ row.role }}
        </v-list-item-subtitle>
        <template #append>
          <span class="text-body-small text-medium-emphasis text-no-wrap ml-2">
            {{ formatDate(row.createdAt) }}
          </span>
        </template>
      </v-list-item>
    </v-list>
  </div>
</template>

<i18n lang="yaml">
en:
  checks: Checks (30d)
  blocks: Blocked messages (30d)
  failOpenRate: Fail-open rate (24h)
  avgLatency: Average verdict latency
  probe: Test moderation
  probeError: error
  stage1: "stage 1: {answer}"
  tripwireProbe: Tool-output tripwire
  tripwireOff: "off on this deployment: tool results pass unscanned"
  withheld: withheld
  passed: passed
  recentBlocks: Recent blocked messages
  noBlocks: No blocked messages.
  failOpenWarning: "Moderation failed open for {rate}% of checks in the last 24h — check your moderator model."
  loadError: Failed to load moderation data.
fr:
  checks: Vérifications (30j)
  blocks: Messages bloqués (30j)
  failOpenRate: Taux de fail-open (24h)
  avgLatency: Latence moyenne du verdict
  probe: Tester la modération
  probeError: erreur
  stage1: "1re étape : {answer}"
  tripwireProbe: Filtre des résultats d'outils
  tripwireOff: "désactivé sur ce déploiement : les résultats d'outils passent sans analyse"
  withheld: retenu
  passed: transmis
  recentBlocks: Derniers messages bloqués
  noBlocks: Aucun message bloqué.
  failOpenWarning: "La modération a échoué en mode ouvert pour {rate}% des vérifications des dernières 24h — vérifiez le modèle modérateur."
  loadError: Erreur de chargement des données de modération.
</i18n>

<script lang="ts" setup>
import { ref, computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { useLocaleDayjs } from '@data-fair/lib-vue/locale-dayjs.js'
import { $apiPath } from '~/context'

const props = defineProps<{ accountType: string, accountId: string }>()
const { t } = useI18n()
const { dayjs } = useLocaleDayjs()

const stats = ref<any>(null)
const blocks = ref<any[]>([])
const probeResults = ref<any[]>([])
const tripwireResults = ref<any[]>([])
const tripwireEnabled = ref(true)
const probing = ref(false)
const loadError = ref('')

const formatDate = (iso: string) => dayjs(iso).format('lll')

const failOpenRatePct = computed(() => {
  if (!stats.value || !stats.value.last24h.checks) return 0
  return Math.round((stats.value.last24h.failOpen / stats.value.last24h.checks) * 100)
})

// the "silently broken" alarm: >20% fail-open over the last 24h, min 10 checks
const failOpenAlert = computed(() => !!stats.value && stats.value.last24h.checks >= 10 && failOpenRatePct.value > 20)

const statCards = computed(() => {
  const totals = stats.value?.totals ?? {}
  const checks = (totals.allow ?? 0) + (totals.block ?? 0) + (totals['late-block'] ?? 0) +
    (totals['fail-open-timeout'] ?? 0) + (totals['fail-open-error'] ?? 0) + (totals['fail-open-confirm'] ?? 0)
  return [
    { label: t('checks'), value: checks },
    { label: t('blocks'), value: (totals.block ?? 0) + (totals['late-block'] ?? 0) },
    { label: t('failOpenRate'), value: `${failOpenRatePct.value}%` },
    { label: t('avgLatency'), value: stats.value?.latency?.avg != null ? `${Math.round(stats.value.latency.avg)}ms` : '—' }
  ]
})

const base = computed(() => `${$apiPath}/moderation/${props.accountType}/${props.accountId}`)

const fetchAll = async () => {
  try {
    const [sRes, eRes] = await Promise.all([
      fetch(`${base.value}/stats`, { credentials: 'include' }),
      fetch(`${base.value}/events?action=block,late-block&size=10`, { credentials: 'include' })
    ])
    if (!sRes.ok || !eRes.ok) { loadError.value = t('loadError'); return }
    stats.value = await sRes.json()
    blocks.value = (await eRes.json()).results
  } catch { loadError.value = t('loadError') }
}

const runProbe = async () => {
  probing.value = true
  try {
    const res = await fetch(`${base.value}/probe`, { method: 'POST', credentials: 'include' })
    if (!res.ok) { loadError.value = t('loadError'); return }
    const body = await res.json()
    probeResults.value = body.results
    tripwireResults.value = body.tripwire ?? []
    tripwireEnabled.value = body.tripwireEnabled !== false
  } catch { loadError.value = t('loadError') } finally { probing.value = false }
}

onMounted(fetchAll)
</script>
