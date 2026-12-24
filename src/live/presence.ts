import type { Pose } from './shared/protocol'

//
// ─── OTHER PEOPLE'S CAMERAS ─────────────────────────────────────────────────────
//
// Where everyone looks and points, up to 20 times a second. Plain objects without listeners, as in
// src/board/drafts.ts: written when a message comes in, read in frame callbacks. Positions are in
// Source units.
//

/** How far behind the newest pose others are drawn, in ms: between two poses instead of guessing ahead. */
export const POSE_DELAY_MS = 110
const KEEP_POSES = 12

type PoseSample = { pose: Pose; at: number }

/** The last few poses of everyone else, by person, oldest first. */
export const poses = new Map<string, PoseSample[]>()

export const addPose = (id: string, pose: Pose) => {
  const samples = poses.get(id) ?? []
  samples.push({ pose, at: performance.now() })
  if (samples.length > KEEP_POSES) samples.shift()
  poses.set(id, samples)
}

export const latestPose = (id: string): Pose | undefined => {
  const samples = poses.get(id)
  return samples?.[samples.length - 1]?.pose
}

/** The two poses around `now - POSE_DELAY_MS` and how far between them that is, 0 to 1. */
export const posesAround = (
  id: string,
  now = performance.now()
): { from: Pose; to: Pose; share: number } | undefined => {
  const samples = poses.get(id)
  if (!samples?.length) return undefined
  const time = now - POSE_DELAY_MS
  for (let i = samples.length - 1; i >= 0; i--) {
    const { pose, at } = samples[i]
    if (at > time && i > 0) continue
    const next = samples[i + 1]
    if (!next || at > time) return { from: pose, to: pose, share: 0 }
    return { from: pose, to: next.pose, share: (time - at) / Math.max(1, next.at - at) }
  }
  return undefined
}
