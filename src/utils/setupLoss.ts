import { canChange, ownAuthor } from '@board/edit'
import { boardMapOf } from '@board/scene'
import { useBoard } from '@board/store'
import { pickGuard } from '@live/hooks'
import { useInstance } from '@zus/store'

/** What everyone in a session loses when a setup of this map is loaded; null when nothing, and without a session. */
export const lossOf = (map: string): string | null => {
  // Whoever may not pick is told so instead
  if (!pickGuard.reason || pickGuard.reason() !== null) return null
  const own = ownAuthor()
  const hasDemo = !!useInstance.getState().parsedDemo
  const hasOthers = [...useBoard.getState().elements.values()].some(
    element => element.map === boardMapOf(map) && element.by !== own && canChange(element)
  )
  if (hasDemo && hasOthers) return "Closes the demo for everyone and replaces everyone's drawings on this map."
  if (hasDemo) return 'Closes the demo for everyone.'
  return hasOthers ? "Replaces everyone's drawings on this map." : null
}
