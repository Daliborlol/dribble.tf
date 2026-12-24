/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_APP_ASSET_URL: string
  /** Where the live session server is, see src/live/config.ts */
  readonly VITE_LIVE_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
