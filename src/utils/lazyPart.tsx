import { lazy, type ComponentType } from 'react'

/**
 * A part of the page that is downloaded when it is first shown. Unlike React.lazy it can be asked for again after a
 * download that failed: pass `retry` to the ErrorBoundary's onRetry. Goes inside a Suspense.
 */
export const lazyPart = (load: () => Promise<{ default: ComponentType }>) => {
  let Part = lazy(load)
  const LazyPart = () => <Part />
  const retry = () => {
    Part = lazy(load)
  }
  return Object.assign(LazyPart, { retry })
}
