import { test as base } from '@playwright/test'
import { loginFixtures, type GoToWithAuth } from '@data-fair/lib-node/playwright-login.js'

/**
 * The `test` of every e2e spec, logged in by the shared helper of @data-fair/lib-node.
 *
 * Sessions come from simple-directory's API, not its login form: one login per user and account
 * (`<id>@test.com`, `passwd`, see tests/support/sd-fixtures.ts), shared by every test of the worker.
 * The cached cookies are the login's only, so the app-level cookies a test sets for itself
 * (agent-chat-flags, agent-chat-trace-consent, …) never leak into a later test.
 *
 * - `goToWithAuth(url, user, { org?, dep?, adminMode? })`: lands on url (relative to baseURL) logged
 *   in as user, on the organization's account when `org` is given (pages scoped to an org check the
 *   role of the session's current account) or in admin mode.
 * - `page` override: English, and no session keepalive.
 */
export const test = base.extend<{ goToWithAuth: GoToWithAuth }>(loginFixtures({
  baseUrl: `http://${process.env.DEV_HOST}:${process.env.NGINX_PORT}`,
  redirect: `http://${process.env.DEV_HOST}:${process.env.NGINX_PORT}/agents/`,
  lang: 'en'
}))
