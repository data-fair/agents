import { computed, toValue, type MaybeRefOrGetter } from 'vue'
import { getAccountRole, useSession } from '@data-fair/lib-vue/session.js'
import { canCreateAgents } from '~/utils/can-create-agents'
import { $uiConfig } from '~/context'

/** The creation rule (see canCreateAgents) applied to this session and an account. */
export const useCanCreateAgents = (account: MaybeRefOrGetter<{ type: string, id: string } | undefined>) => {
  const session = useSession()
  return computed(() => {
    const target = toValue(account)
    return canCreateAgents({
      accountType: target?.type,
      isAdmin: !!target && (!!session.state.user?.isAdmin ||
        getAccountRole(session.state, { type: target.type as 'user' | 'organization', id: target.id }) === 'admin'),
      adminMode: !!session.state.user?.adminMode,
      requireAdminMode: !!$uiConfig.autonomousAgentsRequireAdminMode
    })
  })
}
