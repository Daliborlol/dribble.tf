import * as THREE from 'three'

import { packNormal } from '@live/shared/board'

import { INK_LIFT } from '../stroke/path'
import type { MapRays } from './mapRays'
import type { StrokePoints } from './strokeShape'

//
// ─── THE GROUND UNDER A JUMP ────────────────────────────────────────────────────
//
// Nobody can read where a line in the air is without its shadow. Everyone works it out alone, with
// short rays down from the stroke, a few in each frame.
//

/** Between two rays along the stroke, in units, and the most of them for one stroke. */
const STEP = 24
const MAX_SAMPLES = 160
const MAX_DROP = 3000
/** What is lower over the ground than this needs no shadow. */
const MIN_HEIGHT = 20
/** The shadow is not joined where the ground jumps by more than this. */
const MAX_LEDGE = 40
const MIN_FLOOR_Z = 0.3
const BUDGET_MS = 1.2

type Job = {
  samples: THREE.Vector3[]
  /** Samples after which the stroke has a break. */
  ends: Set<number>
  next: number
  points: number[]
  normals: number[]
  breaks: number[]
  lastGround?: number
  onDone: (shadow: StrokePoints | null) => void
}

/** Points along a stroke at even distances. */
const samplesOf = ({ points, breaks }: StrokePoints): Pick<Job, 'samples' | 'ends'> => {
  const pieceStarts = new Set(Array.from(breaks ?? []))
  const count = Math.floor(points.length / 3)
  const pointAt = (i: number) => new THREE.Vector3(points[i * 3], points[i * 3 + 1], points[i * 3 + 2])

  let length = 0
  for (let i = 1; i < count; i++) if (!pieceStarts.has(i)) length += pointAt(i).distanceTo(pointAt(i - 1))
  const step = Math.max(STEP, length / MAX_SAMPLES)

  const samples: THREE.Vector3[] = []
  const ends = new Set<number>()
  let wait = 0
  for (let i = 0; i < count; i++) {
    const point = pointAt(i)
    if (i === 0 || pieceStarts.has(i)) {
      if (samples.length > 0) ends.add(samples.length - 1)
      samples.push(point)
      wait = step
      continue
    }
    const before = pointAt(i - 1)
    const distance = point.distanceTo(before)
    let done = wait
    for (; done <= distance; done += step) samples.push(before.clone().lerp(point, done / distance))
    wait = done - distance
    const isLast = i === count - 1 || pieceStarts.has(i + 1)
    if (isLast && wait < step * 0.9) samples.push(point)
  }
  return { samples, ends }
}

export class GroundShadows {
  private readonly rays: MapRays
  private jobs = new Map<string, Job>()

  constructor(rays: MapRays) {
    this.rays = rays
  }

  isWorkingOn(id: string) {
    return this.jobs.has(id)
  }

  /** `onDone` gets the shadow, or null when the stroke is on the ground everywhere. */
  request(id: string, stroke: StrokePoints, onDone: Job['onDone']) {
    this.jobs.set(id, { ...samplesOf(stroke), next: 0, points: [], normals: [], breaks: [], onDone })
  }

  cancel(id: string) {
    this.jobs.delete(id)
  }

  /** Once a frame. */
  update() {
    if (this.jobs.size === 0 || !this.rays.prepare(BUDGET_MS)) return
    for (const [id, job] of this.jobs) {
      while (job.next < job.samples.length && this.rays.hasTime) this.sample(job)
      if (job.next < job.samples.length) break
      this.jobs.delete(id)
      const { points, normals, breaks } = job
      job.onDone(points.length > 0 ? { points, normals, breaks } : null)
    }
  }

  private sample(job: Job) {
    const i = job.next++
    const { x, y, z } = job.samples[i]
    const hit = this.rays.map.blocked({ x, y, z: z + 1 }, { x, y, z: z - MAX_DROP })
    if (!hit || hit.distance < MIN_HEIGHT || hit.normal.z < MIN_FLOOR_Z) {
      job.lastGround = undefined
      return
    }
    const { point, normal } = hit
    const isJoined =
      job.lastGround !== undefined && Math.abs(point.z - job.lastGround) < MAX_LEDGE && !job.ends.has(i - 1)
    if (!isJoined && job.points.length > 0) job.breaks.push(job.points.length / 3)
    job.points.push(x, y, point.z + INK_LIFT)
    job.normals.push(packNormal(normal.x, normal.y, normal.z))
    job.lastGround = point.z
  }
}
