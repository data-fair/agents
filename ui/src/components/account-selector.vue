<template>
  <v-autocomplete
    v-model="selectedOwner"
    v-model:search="search"
    :items="owners"
    :item-value="(o: any) => o"
    :label="t('org')"
    :loading="ownersFetch.loading.value"
    :no-filter="true"
    :return-object="true"
    :placeholder="t('searchName')"
    :clearable="!navigate"
    item-title="name"
    density="compact"
    max-width="300"
    variant="outlined"
    hide-details
    hide-no-data
    @update:model-value="onSelect"
  >
    <!-- Render the selection in a slot so the typed search text stays
         decoupled from the selected org's name (otherwise the selected name
         is pushed into `search` and filters the next server query). -->
    <template #selection>
      {{ selectedOwner?.name }}
    </template>
  </v-autocomplete>
</template>

<i18n lang="yaml">
en:
  org: Organization
  searchName: Search an organization name
fr:
  org: Organisation
  searchName: Saisissez un nom d'organisation
</i18n>

<script lang="ts" setup>
import { ref, computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { useAccountNames } from '~/composables/use-account-names'

type Owner = { type: string, id: string, name: string }

/**
 * `navigate` (default): picking an account opens its page under /admin, and the route says which is picked.
 * Off: a filter — the choice is only emitted (`update:modelValue`), the route is neither read nor changed.
 */
const props = withDefaults(defineProps<{ navigate?: boolean }>(), { navigate: true })
const emit = defineEmits<{ 'update:modelValue': [owner: Owner | null] }>()

const { t } = useI18n()
const route = useRoute()
const router = useRouter()

const selectedOwner = ref<Owner | null>(null)

// this component is mounted on several routes, so route.params is a union of
// their param shapes; narrow it once rather than naming a single route
const routeParams = computed(() => route.params as { type?: string, id?: string })

const syncFromRoute = () => {
  if (!props.navigate) return
  const type = routeParams.value.type
  const id = routeParams.value.id
  if (type && id) {
    if (!selectedOwner.value || selectedOwner.value.type !== type || selectedOwner.value.id !== id) {
      selectedOwner.value = { type, id, name: id }
    }
  } else {
    selectedOwner.value = null
  }
}
syncFromRoute()
watch(() => [routeParams.value.type, routeParams.value.id], syncFromRoute)

// the route only gives the id: show the account's name once simple-directory gives it
const accountNames = useAccountNames(() => selectedOwner.value ? [{ type: selectedOwner.value.type, id: selectedOwner.value.id }] : [])
watch(accountNames, (names) => {
  const owner = selectedOwner.value
  const name = owner && names[`${owner.type}/${owner.id}`]
  if (owner && name && owner.name !== name) selectedOwner.value = { ...owner, name }
})

const search = ref('')
const query = () => ({ type: 'organization', q: search.value, size: 20 })
const ownersFetch = useFetch<{ results: Owner[] }>($sitePath + '/simple-directory/api/accounts', { query })

const owners = computed(() => {
  const results = ownersFetch.data.value?.results ?? []
  if (selectedOwner.value && !results.find(o => o.id === selectedOwner.value!.id && o.type === selectedOwner.value!.type)) {
    return [selectedOwner.value, ...results]
  }
  return results
})

const onSelect = (o: Owner | null) => {
  if (!props.navigate) emit('update:modelValue', o)
  else if (o) router.push(`/admin/${o.type}/${o.id}`)
  else router.push('/admin')
}
</script>
