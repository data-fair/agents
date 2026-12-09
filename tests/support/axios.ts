import { axiosBuilder } from '@data-fair/lib-node/axios.js'
import { privateHttpAgent, privateHttpsAgent } from '@data-fair/lib-node/http-agents.js'
import { axiosAuth as _axiosAuth } from '@data-fair/lib-node/axios-auth.js'
import { prefix } from './sd-fixtures.ts'

export const directoryUrl = `http://${process.env.DEV_HOST}:${process.env.NGINX_PORT}/simple-directory`
export const baseURL = `http://localhost:${process.env.DEV_API_PORT}`

// API tests address the server directly on DEV_API_PORT, so unlike every real client
// (and unlike the e2e tests) nothing sits in front of it to set the x-forwarded-*
// headers. The server needs the client IP for two things and has no fallback for a
// missing header: per-IP anonymous quota tracking, and the hard IP binding that
// simple-directory stamps into sensitive sessions (superadmins get boundIp in their
// token, and a mismatch or missing header rejects the request). So the test client
// stands in for the reverse proxy here.
// 127.0.0.1 is the address simple-directory itself records as boundIp at login: it is
// reached through nginx, which resolves this same loopback client. The two must agree.
// Exported because the gateway specs drive the API through the AI SDK rather than these
// axios instances, and those clients have to set the header for themselves.
export const proxyHeaders = { 'x-forwarded-for': '127.0.0.1' }

// The private agents: the test services are on localhost, which lib-node's default agents refuse (SSRF guard).
const axiosOpts = { baseURL, headers: proxyHeaders, httpAgent: privateHttpAgent, httpsAgent: privateHttpsAgent }

export const axios = (opts = {}) => axiosBuilder({ ...axiosOpts, ...opts })
export const anonymousAx = axios()

// The agents service THROUGH nginx. This is the only way a request arrives carrying the
// x-forwarded-* headers that createSiteMiddleware and reqSiteUrl require, so any spec
// exercising a request-derived url (the NHI issuer's discovery document) must use this
// client rather than the direct one above.
// Deliberately NOT solved by adding those headers to the shared direct client:
// createSiteMiddleware('agents') is called with no options, so a non-internal request
// whose path lacks an /agents segment throws 404 'URL path does not contain service
// prefix' — which would break every api spec that addresses /api/... directly.
export const nginxAx = axios({ baseURL: `http://${process.env.DEV_HOST}:${process.env.NGINX_PORT}/agents` })

/**
 * A simple-directory anonymous action token, once usable: the directory may issue it with a not-before
 * delay (ANONYMOUS_ACTION_NOT_BEFORE, against bots), and a token used before it is refused.
 */
export const getAnonymousActionToken = async (): Promise<string> => {
  const res = await anonymousAx.get(directoryUrl + '/api/auth/anonymous-action')
  const token = typeof res.data === 'string' ? res.data : String(res.data)
  const nbf = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString() || '{}').nbf
  const wait = typeof nbf === 'number' ? nbf * 1000 - Date.now() : 0
  if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait + 100))
  return token
}

export const axiosAuth = (user: string, opts?: { adminMode?: boolean, org?: string, dep?: string }) => {
  // globalCookies: the session is on the site (DEV_HOST), the API is called directly on localhost
  return _axiosAuth({ email: user + '@test.com', password: 'passwd', adminMode: opts?.adminMode, org: opts?.org, dep: opts?.dep, axiosOpts, directoryUrl, globalCookies: true })
}

export const superAdmin = axiosAuth('test_agents_superadmin', { adminMode: true })

export const defaultQuotas = {
  admin: { unlimited: true, monthlyLimit: 0 },
  contrib: { unlimited: false, monthlyLimit: 0 },
  user: { unlimited: false, monthlyLimit: 0 },
  external: { unlimited: false, monthlyLimit: 0 },
  anonymous: { unlimited: false, monthlyLimit: 0 },
  untrusted: { unlimited: false, monthlyLimit: 0 },
  // unlimited, so the agents' own specs meet the ceilings they test (budget, credit cap), not this one
  autonomousAgent: { unlimited: true, monthlyLimit: 0 }
}

/** Remove what the accounts of the test sub-space (tests/support/sd-fixtures.ts) own, nothing else. */
export const clean = async () => {
  await anonymousAx.delete(`http://localhost:${process.env.DEV_API_PORT}/api/test-env`, { params: { prefix } })
}
