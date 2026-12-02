/**
 * What a new autonomous agent starts with: a minimal, standard persona naming it, no instructions, and the
 * default approval routes. An agent is specialised by its instructions and its skills, written once it
 * exists, not by a template chosen at creation. Pure: no Vue, so the specs can read the expected text.
 */

import { DEFAULT_APPROVAL_ROUTES } from '@agents/shared/approval-policy'
import type { ApprovalRoutes } from '@agents/shared/approval-policy'

export type DefaultsLocale = 'fr' | 'en'

export interface AgentDefaults { persona: string, approvalRoutes: ApprovalRoutes }

const persona = (locale: DefaultsLocale, title: string) => locale === 'fr'
  ? `Tu es « ${title} », un agent autonome de cette organisation. Tu travailles avec les outils et les compétences à ta disposition. Vérifie ce que tu affirmes, dis-le quand tu ne sais pas, et rends compte clairement de ce que tu as fait et de ce que tu n'as pas pu faire.`
  : `You are "${title}", an autonomous agent of this organization. You work with the tools and skills available to you. Check what you state, say so when you don't know, and report clearly what you did and what you could not do.`

export function agentDefaults (locale: DefaultsLocale, title: string): AgentDefaults {
  return { persona: persona(locale, title), approvalRoutes: { ...DEFAULT_APPROVAL_ROUTES } }
}
