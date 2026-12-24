import { memo, Suspense } from 'react'

import { ErrorBoundary } from '@components/Misc/ErrorBoundary'
import { lazyPart } from '@utils/lazyPart'

import { LIVE_URL } from './config'

// A site without a session server loads none of this and shows no button
const LiveHud = LIVE_URL ? lazyPart(() => import('./ui/LiveHud')) : null
const SessionPanel = LIVE_URL ? lazyPart(() => import('./ui/SessionPanel')) : null

/** What a session shows over the scene. */
export const LiveRoot = memo(() =>
  LiveHud ? (
    <ErrorBoundary name="Session" notify onRetry={LiveHud.retry}>
      <Suspense fallback={null}>
        <LiveHud />
      </Suspense>
    </ErrorBoundary>
  ) : null
)

/** The session's button in the toolbar, with its panel. */
export const SessionButton = memo(() =>
  SessionPanel ? (
    <ErrorBoundary name="Session panel" notify onRetry={SessionPanel.retry}>
      <Suspense fallback={null}>
        <SessionPanel />
      </Suspense>
    </ErrorBoundary>
  ) : null
)

export const hasLiveServer = LIVE_URL !== null
