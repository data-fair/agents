/**
 * service.ts contains stateful logic (config, mongo) built on top of operations.ts
 */
import memoize from 'memoizee'
import config from '#config'
import { privateAxiosInstance as axios } from '@data-fair/lib-node/axios.js'
import log from '@data-fair/lib-node/log.js'
import { forwardedSiteHeaders, isSecondarySite, siteOrigin } from './operations.ts'

/** How long a site's kind is reused: a site becomes a portal far less often than a turn starts. */
export const SITE_KIND_TTL_MS = 60_000

const askSecondarySite = memoize(async (origin: string): Promise<boolean> => {
  const res = await axios.get(`${config.privateDirectoryUrl.replace(/\/+$/, '')}/simple-directory/api/sites/_public`, {
    headers: forwardedSiteHeaders(origin)
  })
  return isSecondarySite(res.data, origin)
}, { promise: true, maxAge: SITE_KIND_TTL_MS, max: 1000 })

/**
 * Whether a site is a portal (a secondary site simple-directory knows), not the main site: the back office, or a
 * page served on it. What simple-directory says of the site, as its own pages read it (`/api/sites/_public`).
 * Undefined site: not a portal. A failed answer is not cached, and reads as a portal: an outage of the directory
 * must not take a portal's data reach away, and off a portal the datasets server's calls fail as they always did.
 */
export const siteIsPortal = async (siteUrl: string | undefined): Promise<boolean> => {
  if (!siteUrl) return false
  try {
    return await askSecondarySite(siteOrigin(siteUrl))
  } catch (err: any) {
    log.warn('could not read the kind of a site from simple-directory', { code: 'site-kind-unreadable', siteUrl, reason: err?.message })
    return true
  }
}
