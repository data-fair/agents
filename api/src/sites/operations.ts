/**
 * operations.ts contains pure stateless functions
 * should not reference #mongo, #config, store state in memory or import anything else than other operations.ts
 *
 * A SITE is an origin: the platform serves each organization's domains from the same services, and
 * which one a request came through is what decides the session it may carry (simple-directory's
 * sessions are host-only) and the data it reaches (data-fair resolves the publication site from the
 * host). Sites' path prefix is ignored: it is being deprecated.
 */

/** The origin of a site URL: lowercase scheme and host, default port dropped, no path. The site a proxied
 * request came through is lib-express's reqOrigin, normalized the same way. */
export function siteOrigin (url: string): string {
  return new URL(url).origin
}

/** What tells a stack service which site a server-to-server call acts on. */
export function forwardedSiteHeaders (siteUrl: string): { 'x-forwarded-host': string, 'x-forwarded-proto': string } {
  const url = new URL(siteUrl)
  return { 'x-forwarded-host': url.host, 'x-forwarded-proto': url.protocol.slice(0, -1) }
}

/** What simple-directory's `/api/sites/_public` answers for a host: that site, or the main site (`main: true`) for its own host or an unknown one. */
export interface PublicSiteInfo { host?: string, main?: boolean }

/**
 * Whether a site is a secondary site (a portal) rather than the main one (the back office): simple-directory
 * answered with a site of that very host, not flagged main. An unknown host is answered with the main site, whose
 * host differs, so it is not one either (a simple-directory without the `main` flag still answers that way).
 */
export function isSecondarySite (info: PublicSiteInfo | undefined, siteUrl: string): boolean {
  if (!info?.host || info.main) return false
  return info.host.toLowerCase() === new URL(siteUrl).host.toLowerCase()
}

/** A site as simple-directory's public listing gives it: what tells its authentication realm. */
export interface ListedSite { host: string, authMode?: string, authOnlyOtherSite?: string }

/**
 * The realm a site authenticates in, mirroring simple-directory's resolveAccountMainSite: `'platform'` (no
 * authMode, or onlyBackOffice), the host of the site it relies on (onlyOtherSite), or its own host. `null` when
 * the chain cannot be resolved from the listing — a backing site not listed, or itself onlyOtherSite, which
 * simple-directory refuses: such a site is unreachable, never an error.
 */
export function siteRealm (site: ListedSite | undefined, byHost: (host: string) => ListedSite | undefined): string | null {
  if (!site?.authMode || site.authMode === 'onlyBackOffice') return 'platform'
  if (site.authMode === 'onlyOtherSite' && site.authOnlyOtherSite) {
    const backing = byHost(site.authOnlyOtherSite)
    if (!backing) return null
    if (!backing.authMode || backing.authMode === 'onlyBackOffice') return 'platform'
    if (backing.authMode === 'onlyOtherSite' && backing.authOnlyOtherSite) return null
    return backing.host.toLowerCase()
  }
  return site.host.toLowerCase()
}

/**
 * The agent's authentication space: the site it was enrolled on (its issuer), then the sites simple-directory
 * lists for its organization (hosts only, served on the enrolment site's protocol) — reachable when they are in
 * the issuer's realm, which is the only place its token endpoint issues tokens for. The enrolment site's realm is
 * its listed entry's, or the platform's when it is not listed (the platform's main site belongs to no organization).
 */
export function accountSites (enrolmentSiteUrl: string, listed: ListedSite[]): { reachable: string[], unreachable: string[] } {
  const protocol = new URL(enrolmentSiteUrl).protocol
  const enrolled = siteOrigin(enrolmentSiteUrl)
  const byHost = (host: string) => listed.find(site => site.host?.toLowerCase() === host.toLowerCase())
  const issuerRealm = siteRealm(byHost(new URL(enrolled).host), byHost) ?? 'platform'
  const reachable = new Set([enrolled])
  const unreachable = new Set<string>()
  for (const site of listed) {
    let origin: string
    // a malformed listed host is skipped: one bad entry must not take the whole listing down
    try { origin = siteOrigin(`${protocol}//${site.host}`) } catch { continue }
    if (reachable.has(origin)) continue
    if (siteRealm(site, byHost) === issuerRealm) reachable.add(origin)
    else unreachable.add(origin)
  }
  return { reachable: [...reachable], unreachable: [...unreachable] }
}
