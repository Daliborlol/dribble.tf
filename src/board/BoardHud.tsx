import { memo, Suspense } from 'react'

import { ErrorBoundary } from '@components/Misc/ErrorBoundary'
import { lazyPart } from '@utils/lazyPart'

import { useBoard } from './store'
import { selectHasDrawBar } from './ui/layout'

const DrawBar = lazyPart(() => import('./ui/DrawBar'))

/** The drawing bar, loaded with the first use of a tool. Goes with the HUD. */
export const BoardHud = memo(() => {
  const hasDrawBar = useBoard(selectHasDrawBar)
  if (!hasDrawBar) return null

  return (
    <ErrorBoundary name="Drawing bar" notify onRetry={DrawBar.retry}>
      <Suspense fallback={null}>
        <DrawBar />
      </Suspense>
    </ErrorBoundary>
  )
})
