/**
 * Whether a site is a portal, read from simple-directory. Built from what it is given (the directory's address
 * and a GET), not from `#config`, so its failure branch is unit tested (a module importing `#config` cannot be).
 */
import memoize from 'memoizee'
import { forwardedSiteHeaders, isSecondarySite, siteOrigin, type PublicSiteInfo } from './operations.ts'

/** How long a site's kind is reused: a site becomes a portal far less often than a turn starts. */
export const SITE_KIND_TTL_MS = 60_000
/** How long a turn waits for the answer before reading the site as not a portal. */
export const SITE_KIND_TIMEOUT_MS = 3_000

export type SiteInfoGet = (url: string, opts: { headers: Record<string, string>, timeout: number }) => Promise<{ data: PublicSiteInfo | undefined }>

/**
 * `siteIsPortal(siteUrl)`: a secondary site simple-directory knows, not the main site (the back office, or a page
 * served on it), from its `/api/sites/_public`. Undefined site: not a portal. A failed or late answer is not cached
 * (memoizee's promise mode drops a rejection) and reads as NOT a portal: the turn then has no datasets server,
 * and keeps the page's own reads (session keepPageReads), which work wherever the page is.
 */
export function createSiteKindReader (opts: { directoryUrl: string, get: SiteInfoGet, onFailure?: (siteUrl: string, err: unknown) => void, timeoutMs?: number }): (siteUrl: string | undefined) => Promise<boolean> {
  const timeout = opts.timeoutMs ?? SITE_KIND_TIMEOUT_MS
  const ask = memoize(async (origin: string): Promise<boolean> => {
    const res = await opts.get(`${opts.directoryUrl.replace(/\/+$/, '')}/simple-directory/api/sites/_public`, { headers: forwardedSiteHeaders(origin), timeout })
    return isSecondarySite(res.data, origin)
  }, { promise: true, maxAge: SITE_KIND_TTL_MS, max: 1000 })
  return async (siteUrl) => {
    if (!siteUrl) return false
    try {
      return await ask(siteOrigin(siteUrl))
    } catch (err) {
      opts.onFailure?.(siteUrl, err)
      return false
    }
  }
}
