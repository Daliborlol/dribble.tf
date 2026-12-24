import { Component, useSyncExternalStore, type ReactNode } from 'react'

import { cn } from '@utils/styling'

//
// ─── ERROR BOUNDARY ─────────────────────────────────────────────────────────────
//
// React unmounts the whole page when nothing catches a render error, and the r3f Canvas rethrows every error of the
// scene into the page. Each part that can fail alone gets one of these, inside the Canvas or outside. It catches
// render errors and failed loads (useLoader, useGLTF, lazy), not errors thrown in useFrame.
//

export interface ErrorBoundaryProps {
  /** The part that is lost, as the notice and the console name it */
  name: string
  children?: ReactNode
  /** Drawn in place of the children, nothing by default */
  fallback?: ReactNode | ((error: Error, retry: () => void) => ReactNode)
  /** Lists the part in FaultNotice, with a retry */
  notify?: boolean
  /** The children mount again when this changes, e.g. with another demo */
  resetKey?: unknown
  /** Waits (ms) before the children mount again by themselves, one per failure; the last one repeats */
  retryDelays?: readonly number[]
  onError?: (error: Error) => void
  /** Runs before the children mount again, e.g. to drop a cached rejection */
  onRetry?: () => void
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, { error: Error | null }> {
  state: { error: Error | null } = { error: null }

  private failures = 0
  private timer: ReturnType<typeof setTimeout> | undefined

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }

  componentDidCatch(error: unknown) {
    const { name, notify, retryDelays, onError } = this.props
    const caught = error instanceof Error ? error : new Error(String(error))

    console.error(`${name} failed:`, caught)
    onError?.(caught)
    failed.add(this)
    if (notify) reportFault(this, { name, message: caught.message })

    if (!retryDelays?.length) return
    this.timer = setTimeout(this.retry, retryDelays[Math.min(this.failures++, retryDelays.length - 1)])
  }

  componentDidUpdate(prev: ErrorBoundaryProps) {
    if (prev.resetKey === this.props.resetKey) return
    this.failures = 0
    if (this.state.error) this.retry()
  }

  componentWillUnmount() {
    clearTimeout(this.timer)
    failed.delete(this)
    reportFault(this, null)
  }

  retry = () => {
    clearTimeout(this.timer)
    failed.delete(this)
    reportFault(this, null)
    this.props.onRetry?.()
    this.setState({ error: null })
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children ?? null

    const { fallback } = this.props
    return (typeof fallback === 'function' ? fallback(error, this.retry) : fallback) ?? null
  }
}

//
// ─── NOTICE ─────────────────────────────────────────────────────────────────────
//

interface Fault {
  name: string
  message: string
}

/** Every boundary that shows its fallback, also the ones the notice does not list */
const failed = new Set<ErrorBoundary>()
const faults = new Map<ErrorBoundary, Fault>()
const faultListeners = new Set<() => void>()
let faultList: Fault[] = []

const reportFault = (boundary: ErrorBoundary, fault: Fault | null) => {
  if (fault) faults.set(boundary, fault)
  else if (!faults.delete(boundary)) return
  publishFaults()
}

const publishFaults = () => {
  faultList = [...faults.values()]
  faultListeners.forEach(listener => listener())
}

const dismissFaults = () => {
  faults.clear()
  publishFaults()
}

// Also the parts that failed without a notice: mostly it was the same lost connection
const retryAll = () => [...failed].forEach(boundary => boundary.retry())

const subscribeFaults = (listener: () => void) => {
  faultListeners.add(listener)
  return () => {
    faultListeners.delete(listener)
  }
}

const buttonClass =
  'rounded-lg bg-white/10 px-3 py-1.5 font-semibold transition-colors hover:bg-white/20 active:bg-white/20'

/** Names the parts of the viewer that failed while the rest keeps running. */
export const FaultNotice = () => {
  const list = useSyncExternalStore(subscribeFaults, () => faultList)
  if (list.length === 0) return null

  return (
    <div className="ui-layer hud-keep pointer-events-none items-start justify-center">
      <div
        role="alert"
        className="mt-[22vh] w-[min(26rem,calc(100vw-2rem))] rounded-2xl bg-pp-panel/90 px-5 py-4 text-sm"
      >
        <div className="font-semibold">Not shown: {[...new Set(list.map(({ name }) => name))].join(', ')}</div>
        <div className="mt-1 max-h-24 overflow-y-auto text-xs opacity-60 [overflow-wrap:anywhere]">{list[0].message}</div>
        <div className="mt-3 flex gap-2">
          <button type="button" className={buttonClass} onClick={retryAll}>
            Try again
          </button>
          <button type="button" className={buttonClass} onClick={dismissFaults}>
            Dismiss
          </button>
        </div>
      </div>
    </div>
  )
}

/** Fills the place of the 3D view, or the whole page, when that is what failed. */
export const FailurePanel = ({
  title,
  error,
  onRetry,
  className,
}: {
  title: string
  error: Error
  onRetry?: () => void
  className?: string
}) => (
  <div role="alert" className={cn('flex h-full w-full items-center justify-center p-4', className)}>
    <div className="w-[min(26rem,100%)] rounded-2xl bg-white/5 px-6 py-5">
      <div className="text-lg font-semibold">{title}</div>
      <div className="mt-1 max-h-40 overflow-y-auto text-xs opacity-60 [overflow-wrap:anywhere]">{error.message}</div>
      <div className="mt-4 flex gap-2 text-sm">
        {onRetry && (
          <button type="button" className={buttonClass} onClick={onRetry}>
            Try again
          </button>
        )}
        <button type="button" className={buttonClass} onClick={() => window.location.reload()}>
          Reload the page
        </button>
      </div>
    </div>
  </div>
)
