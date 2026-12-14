import { ref, watch, toValue, type MaybeRefOrGetter } from 'vue'
import { $sitePath } from '~/context'
import type { AccountNames } from '~/utils/usage-breakdown'

type AccountRef = { type: string, id: string }

const listPaths: Record<string, string> = { organization: 'organizations', user: 'users' }

/**
 * The display names of accounts known only by type and id (usage records, route params), from
 * simple-directory: one list request per account type, filtered by ids. Keyed by 'type/id'. An
 * account simple-directory does not return (deleted, or a list mode hiding it) stays absent, and
 * the caller falls back to its id.
 */
export const useAccountNames = (accounts: MaybeRefOrGetter<AccountRef[]>) => {
  const names = ref<AccountNames>({})

  const fetchNames = async (type: string, ids: string[]) => {
    const params = new URLSearchParams({ ids: ids.join(','), size: String(ids.length), select: 'id,name' })
    const res = await fetch(`${$sitePath}/simple-directory/api/${listPaths[type]}?${params}`, { credentials: 'include' })
    if (!res.ok) return
    const { results } = await res.json() as { results: { id: string, name?: string }[] }
    const found: AccountNames = {}
    for (const account of results) if (account.name) found[`${type}/${account.id}`] = account.name
    names.value = { ...names.value, ...found }
  }

  watch(() => toValue(accounts), (list) => {
    const missing = new Map<string, Set<string>>()
    for (const { type, id } of list) {
      if (!listPaths[type] || names.value[`${type}/${id}`]) continue
      if (!missing.has(type)) missing.set(type, new Set())
      missing.get(type)!.add(id)
    }
    for (const [type, ids] of missing) fetchNames(type, [...ids]).catch(err => console.warn('account names', err))
  }, { immediate: true, deep: true })

  return names
}
