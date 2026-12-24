import { memo, Suspense } from 'react'

import { ErrorBoundary } from '@components/Misc/ErrorBoundary'
import { isInSession, useLive } from '@live/store'
import { lazyPart } from '@utils/lazyPart'
import { useStore } from '@zus/store'

import { selectCut, selectHasDrawings, useBoard } from './store'

// Nothing of this is loaded or mounted before someone draws or joins a session
const BoardLayer = lazyPart(() => import('./render/BoardLayer'))
const BoardTools = lazyPart(() => import('./tools/BoardTools'))
const LivePeople = lazyPart(() => import('@live/scene/LivePeople'))
const MapCut = lazyPart(() => import('./cut'))

/** The drawings on the map, the tools that make them and the other people of a session. Goes inside the canvas. */
export const BoardCanvas = memo(() => {
  const map = useStore(state => state.scene.map)
  const isDrawing = useBoard(state => state.isOpen)
  const hasDrawings = useBoard(selectHasDrawings)
  const isLive = useLive(isInSession)
  const hasTools = useBoard(state => state.hasTools)
  const hasCut = useBoard(state => selectCut(state) !== null)
  const isUsed = isDrawing || hasTools || isLive

  return (
    <>
      {(isUsed || hasDrawings) && (
        <ErrorBoundary name="Drawings" notify resetKey={map} onRetry={BoardLayer.retry}>
          <Suspense fallback={null}>
            <BoardLayer />
          </Suspense>
        </ErrorBoundary>
      )}
      {(isUsed || hasDrawings) && (
        <ErrorBoundary name="Drawing tools" notify resetKey={map} onRetry={BoardTools.retry}>
          <Suspense fallback={null}>
            <BoardTools />
          </Suspense>
        </ErrorBoundary>
      )}
      {(isUsed || hasCut) && (
        <ErrorBoundary name="Look into buildings" notify resetKey={map} onRetry={MapCut.retry}>
          <Suspense fallback={null}>
            <MapCut />
          </Suspense>
        </ErrorBoundary>
      )}
      {isLive && (
        <ErrorBoundary name="People in the session" notify resetKey={map} onRetry={LivePeople.retry}>
          <Suspense fallback={null}>
            <LivePeople />
          </Suspense>
        </ErrorBoundary>
      )}
    </>
  )
})
