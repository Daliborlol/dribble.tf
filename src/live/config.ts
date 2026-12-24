// Where the session server is. Same rules as the asset pack (src/assetpack/config.ts): a site that was built without
// one shows no session buttons and makes no request.

const configured: string | undefined = import.meta.env.VITE_LIVE_URL

/**
 * Base URL of the session server without a slash at the end, or null when there is none.
 * 1. VITE_LIVE_URL set and not 'off': that value, a path on this site or a full address. 2. 'off': null.
 * 3. Unset in `npm run dev`: '/live', which vite.config.mts serves. 4. Unset in a production build: null.
 */
export const LIVE_URL: string | null = configured
  ? configured === 'off'
    ? null
    : configured.replace(/\/+$/, '')
  : import.meta.env.DEV
    ? '/live'
    : null

export const liveHttpUrl = (path: string) => new URL(`${LIVE_URL}${path}`, window.location.href).href

export const liveSocketUrl = () => {
  const url = new URL(`${LIVE_URL}/socket`, window.location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.href
}
