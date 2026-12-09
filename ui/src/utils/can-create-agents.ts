/**
 * The rule to CREATE (configure) an autonomous agent on an account: an administrator of an organization
 * (an agent's identity rests on an NHI bound to exactly one organization, so never on a personal account)
 * and, while the progressive rollout gate is on, in superadmin admin mode. The write routes refuse anyone
 * else, so offering the form would be offering a form whose every save fails.
 */
export const canCreateAgents = (args: { accountType?: string, isAdmin: boolean, adminMode: boolean, requireAdminMode: boolean }): boolean =>
  args.accountType === 'organization' && args.isAdmin && (!args.requireAdminMode || args.adminMode)
