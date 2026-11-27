/**
 * service.ts contains stateful logic (config, mongo) built on top of operations.ts
 */
import config from '#config'
import { privateAxiosInstance as axios } from '@data-fair/lib-node/axios.js'
import log from '@data-fair/lib-node/log.js'
import { createSiteKindReader } from './site-kind.ts'

/**
 * Whether a site is a portal (a secondary site simple-directory knows), not the main site: see ./site-kind.ts.
 * An answer that fails or comes late (SITE_KIND_TIMEOUT_MS) reads as not a portal, with a warning.
 */
export const siteIsPortal = createSiteKindReader({
  directoryUrl: config.privateDirectoryUrl,
  get: async (url, opts) => await axios.get(url, opts),
  onFailure: (siteUrl, err: any) => log.warn('could not read the kind of a site from simple-directory', { code: 'site-kind-unreadable', siteUrl, reason: err?.message })
})
