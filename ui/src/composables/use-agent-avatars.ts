import { computed, type MaybeRefOrGetter, toValue } from 'vue'
import { useFetch } from '@data-fair/lib-vue/fetch.js'
import { $apiPath } from '~/context'

/**
 * The avatars of an account's autonomous agents, by agent id: one read of the admin list, for the screens
 * (the review list and page) whose own routes name the agent but do not carry its avatar. An unreadable
 * list (not an admin of the account) gives no avatar, which the robot icon stands for.
 */
export const useAgentAvatars = (owner: MaybeRefOrGetter<{ type: string, id: string }>) => {
  const fetched = useFetch<{ results: Array<{ id: string, avatarUrl?: string }> }>(() => {
    const { type, id } = toValue(owner)
    return type === 'organization' ? `${$apiPath}/autonomous-agents/${type}/${id}` : null
  }, { notifError: false })
  return computed(() => new Map((fetched.data.value?.results ?? []).map(agent => [agent.id, agent.avatarUrl])))
}
