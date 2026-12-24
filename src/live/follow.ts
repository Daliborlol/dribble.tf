import { isEqual } from 'lodash'
import * as THREE from 'three'

import { useBoard } from '@board/store'
import { sourceToScene } from '@board/scene'
import { isTouchScreen } from '@utils/misc'
import { getSceneActors } from '@utils/scene'
import { jumpToPlayerPOVCamera, jumpToRtsCamera, jumpToSpectatorCamera } from '@zus/actions'
import { dispatch, getState, useInstance } from '@zus/store'

import { followHook, type FollowedView } from './hooks'
import { syncAgain } from './playback'
import { latestPose, posesAround } from './presence'
import type { Point } from './shared/board'
import type { Pose } from './shared/protocol'
import { getPerson, showToast, useLive } from './store'

//
// ─── FOLLOWING ──────────────────────────────────────────────────────────────────
//
// This screen shows what someone else sees, until the user moves the camera. The camera mode
// becomes the same as theirs, because much of the viewer goes by it (labels, crosshair, faded
// props). In RTS and free flight the camera is copied; in POV the same player is watched, so the
// picture is this viewer's own and as smooth as ever.
//

/** Between two tries to get to the player someone watches: he may not be in the scene at this tick. */
const POV_RETRY_MS = 300
/** How long the way back is offered after the user has moved the camera. */
const REJOIN_MS = 10_000
/** Where the orbit point goes when free flight becomes an RTS view and nothing is in the way. */
const LOOK_AHEAD = 1000

let povTriedAt = 0
let rejoinTimer: ReturnType<typeof setTimeout> | undefined
/** The chase camera is a setting; while following it is theirs, without being stored. */
let ownChase: boolean | null = null

const from = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() }
const to = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() }

const lerp = (a: number, b: number, share: number) => a + (b - a) * share

const setChase = (on: boolean) => {
  if ((getState().settings.highlander?.pov?.chase ?? false) === on) return
  // Not updateSettingsOptionAction, which would keep it for good
  dispatch({ type: 'UPDATE_SETTINGS_OPTION', payload: { option: 'highlander.pov.chase', value: on } })
}

const followMode = (pose: Pose) => {
  const { mode } = getState().scene.controls
  if (pose.mode !== 'pov') {
    if (mode === pose.mode) return
    if (pose.mode === 'rts') void jumpToRtsCamera({ follow: true })
    else void jumpToSpectatorCamera({ follow: true })
    return
  }

  if (ownChase === null) ownChase = getState().settings.highlander?.pov?.chase ?? false
  setChase(pose.chase === true)
  const watched = useInstance.getState().focusedObject?.userData?.entityId
  if ((mode === 'pov' && watched === pose.entityId) || pose.entityId === undefined) return
  const now = performance.now()
  if (now - povTriedAt < POV_RETRY_MS) return
  povTriedAt = now
  const { entityId } = pose
  // Every call cancels the one before it, so only once he is there
  const isThere = getSceneActors(useInstance.getState().threeScene).some(
    ({ userData }) => userData.entityId === entityId
  )
  if (isThere) void jumpToPlayerPOVCamera(entityId, { follow: true })
}

/** The angle of a camera from straight above what it orbits. */
const tiltOf = ({ position, target }: Pose, radius: number) =>
  target ? Math.acos(THREE.MathUtils.clamp((position[2] - target[2]) / Math.max(radius, 1e-3), -1, 1)) : 0

const radiusOf = ({ position, target }: Pose) =>
  target ? Math.hypot(position[0] - target[0], position[1] - target[1], position[2] - target[2]) : 0

const orbitBetween = (a: Pose, b: Pose, share: number): FollowedView['orbit'] => {
  if (!a.target || !b.target) return undefined
  const [radiusA, radiusB] = [radiusOf(a), radiusOf(b)]
  const [thetaA, thetaB] = [a.theta ?? 0, b.theta ?? 0]
  // The short way round
  const turn = thetaB - thetaA - 2 * Math.PI * Math.round((thetaB - thetaA) / (2 * Math.PI))
  return {
    target: a.target.map((value, axis) => lerp(value, b.target![axis], share)) as Point,
    // Like the target: when that jumps along the view, as at the start of a turn, the camera stays where it is
    radius: lerp(radiusA, radiusB, share),
    theta: thetaA + turn * share,
    phi: lerp(tiltOf(a, radiusA), tiltOf(b, radiusB), share),
  }
}

const sample = (): FollowedView | undefined => {
  const { followingId } = useLive.getState()
  if (!followingId) return undefined
  const around = posesAround(followingId)
  if (!around) return undefined

  const { from: before, to: after } = around
  followMode(after)
  const { cut } = after
  const { followedCut } = useBoard.getState()
  // Every pose is a new object, and a change here goes through all materials of the map
  if (followedCut === undefined || !isEqual(followedCut, cut ?? null)) {
    useBoard.setState({ followedCut: cut ?? null })
  }
  if (after.mode === 'pov') return undefined

  // Between two modes there is nothing in between
  const share = before.mode === after.mode ? around.share : 1
  from.position.fromArray(before.position)
  to.position.fromArray(after.position)
  from.quaternion.fromArray(before.quaternion).normalize()
  to.quaternion.fromArray(after.quaternion).normalize()
  return {
    mode: after.mode,
    position: from.position.lerp(to.position, share).toArray() as Point,
    quaternion: from.quaternion.slerp(to.quaternion, share).toArray() as FollowedView['quaternion'],
    fov: lerp(before.fov, after.fov, share),
    aspect: after.aspect,
    ...(after.mode === 'rts' ? { orbit: orbitBetween(before.mode === 'rts' ? before : after, after, share) } : {}),
  }
}

let sendFollowing: (id: string | null) => void = () => {}

export const startFollowSync = (send: (id: string | null) => void) => {
  sendFollowing = send
}

const end = ({ offerWayBack }: { offerWayBack: boolean }) => {
  const { followingId } = useLive.getState()
  if (!followingId) return
  followHook.isActive = false
  followHook.sample = undefined
  followHook.takeOver = undefined
  useBoard.setState({ followedCut: undefined })
  if (ownChase !== null) setChase(ownChase)
  ownChase = null
  const { controls } = useInstance.getState().threeScene as THREE.Scene & {
    controls?: { name?: string; stopFollowing?: () => void }
  }
  controls?.stopFollowing?.()

  clearTimeout(rejoinTimer)
  useLive.setState({ followingId: undefined, stoppedFollowingId: offerWayBack ? followingId : undefined })
  if (offerWayBack) {
    rejoinTimer = setTimeout(() => useLive.setState({ stoppedFollowingId: undefined }), REJOIN_MS)
  }
  sendFollowing(null)

  // Free flight needs a mouse
  const pose = latestPose(followingId)
  if (pose?.mode === 'spectator' && getState().scene.controls.mode === 'spectator' && isTouchScreen()) {
    showView(pose)
  }
}

export const followPerson = (id: string) => {
  const live = useLive.getState()
  const person = getPerson(id)
  if (!person || id === live.selfId) return
  if (person.following === live.selfId) {
    showToast(`${person.name} is following you`, person.color)
    return
  }
  // What they see is also their moment of the demo
  if (person.synced) syncAgain()
  if (id === live.followingId) return
  if (live.followingId) end({ offerWayBack: false })
  clearTimeout(rejoinTimer)
  povTriedAt = 0
  useLive.setState({ followingId: id, stoppedFollowingId: undefined })
  followHook.isActive = true
  followHook.sample = sample
  followHook.takeOver = () => end({ offerWayBack: true })
  sendFollowing(id)
}

/** The user has seen enough: the view stays where it is. */
export const stopFollowing = () => end({ offerWayBack: false })

/** Whoever was followed has left. */
export const stopFollowingLeaver = (id: string) => {
  if (useLive.getState().followingId === id) stopFollowing()
  if (useLive.getState().stoppedFollowingId === id) useLive.setState({ stoppedFollowingId: undefined })
}

/** Back to the person whose view the user has just left (useLive.stoppedFollowingId). */
export const followAgain = () => {
  const { stoppedFollowingId } = useLive.getState()
  if (stoppedFollowingId) followPerson(stoppedFollowingId)
}

/** Puts the camera where a pose is, once. */
const showView = (pose: Pose) => {
  const bridge = useInstance.getState().setupCameraBridge
  if (!bridge) return
  const position = sourceToScene(pose.position)
  if (pose.mode === 'rts' && pose.target) {
    bridge.apply({
      mode: 'rts',
      position: position.toArray(),
      target: sourceToScene(pose.target).toArray(),
    })
    return
  }
  if (!isTouchScreen()) {
    bridge.apply({ mode: 'spectator', position: position.toArray(), quaternion: pose.quaternion })
    return
  }
  const direction = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion(...pose.quaternion))
  bridge.apply({
    mode: 'rts',
    position: position.toArray(),
    target: position.clone().addScaledVector(direction, LOOK_AHEAD).toArray(),
  })
}
