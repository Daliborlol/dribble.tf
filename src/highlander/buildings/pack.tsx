// Pack models for the buildings layer (asset contract 12.4, 12.5 W-buildings). A building draws its TF2 model when
// the pack serves the model of its current state, else its placeholder (per item, contract 5 cases 4 and 5).
// Everything is posed from tick arithmetic (4.4): build and upgrade sequences through AnimationMixer.setTime, the
// sentry aim through the model's own aim layers (additive deltas of `layer_aim_yaw` and `layer_aim_pitch`), so the
// same tickF always gives the same pose (D12). No number of a Valve model is written here; attachments, clips and
// skins come from the pack.

import { useEffect, useMemo } from 'react'
import * as THREE from 'three'

import { BLD, BUILDING_TYPE } from '@highlander/extras/enums'
import { sinceTick } from '@highlander/extras/track'
import type { HighlanderExtras } from '@highlander/extras/types'
import { attachmentMatrix, packTeamSkin, usePackModel, type PackModelHandle } from '@pack/models'
import { skipSceneUpdateWhileHidden } from '@highlander/perf/hiddenSubtree'

import { hideBoneSubtrees } from '@highlander/perf/sceneUpdate'
import { lastShotTicks, type BuildingDraw } from './render'
import { MINI_SCALE } from './sentryAim'

const M = (name: string) => `models/buildables/${name}.mdl`
/** sentry1_heavy's include model: it holds the sentry's build sequence, which plays on sentry1_heavy's bones. */
const SENTRY_ANIMS = M('sentry1_animations')
/** A disabled sentry without aim pose data lowers its gun to this pitch (Source: positive is down). */
const DROOP_PITCH = 50
/** Seconds the droop takes. */
const DROOP_SECONDS = 0.5
/** A sentry keeps cycling its fire sequence while shots follow within this many seconds. */
const FIRE_HOLD_SECONDS = 0.3

/** Model keys a building of `type` may draw, in a fixed order per type (one usePackModel call each). */
export function packBuildingKeys(type: number, mini: boolean): string[] {
  if (type === BUILDING_TYPE.SENTRY) {
    return mini
      ? [M('sentry1'), M('sentry1_heavy'), SENTRY_ANIMS, M('sapper_sentry1')]
      : [M('sentry1'), M('sentry2'), M('sentry3'), M('sentry1_heavy'), M('sentry2_heavy'), M('sentry3_heavy'), SENTRY_ANIMS, M('sapper_sentry1'), M('sapper_sentry2'), M('sapper_sentry3')]
  }
  // the _light models are the finished buildings; the plain ones unfold from the toolbox
  if (type === BUILDING_TYPE.DISPENSER) return [M('dispenser'), M('dispenser_light'), M('dispenser_lvl2'), M('dispenser_lvl3'), M('sapper_dispenser')]
  if (type === BUILDING_TYPE.TELEPORTER) return [M('teleporter'), M('teleporter_light'), M('sapper_teleporter')]
  return []
}

/** Skin of a team, the mini variant's pair for mini sentries when the item lists one. */
export function skinOf(handle: PackModelHandle, team: 'red' | 'blue', mini: boolean): number {
  const pair = mini ? handle.info.variants?.mini?.skins : undefined
  if (pair && pair.length >= 2) return team === 'blue' ? pair[1] : pair[0]
  return packTeamSkin(handle.info, team === 'blue' ? 3 : 2)
}

export const packTeamSkinOf = (handle: PackModelHandle, team: 'red' | 'blue') => skinOf(handle, team, false)

// ─── one posed copy ───────────────────────────────────────────────────────────

interface Rest { node: THREE.Object3D; p: THREE.Vector3; q: THREE.Quaternion; s: THREE.Vector3 }
interface Delta { node: THREE.Object3D; q: THREE.Quaternion | null; p: THREE.Vector3 | null }
/** One track of the fire sequence, which holds deltas like the aim layers (STUDIO_DELTA). */
interface FireTrack { node: THREE.Object3D; path: string; at: THREE.Interpolant }

const _qa = new THREE.Quaternion()
const _qb = new THREE.Quaternion()
const _va = new THREE.Vector3()
const _zero = new THREE.Vector3()

/** The node and the property a track of `clip` writes; null for a node the copy lacks. */
function trackTarget(copy: THREE.Object3D, track: THREE.KeyframeTrack): { node: THREE.Object3D; path: string } | null {
  const dot = track.name.lastIndexOf('.')
  const node = copy.getObjectByName(track.name.slice(0, dot))
  return node ? { node, path: track.name.slice(dot + 1) } : null
}

/** Frame 0 of an additive layer clip, resolved to the copy's nodes. */
function layerDeltas(copy: THREE.Object3D, clip: THREE.AnimationClip | undefined): Map<THREE.Object3D, Delta> | null {
  if (!clip) return null
  const out = new Map<THREE.Object3D, Delta>()
  for (const track of clip.tracks) {
    const target = trackTarget(copy, track)
    if (!target) continue
    const { node, path } = target
    const d = out.get(node) ?? { node, q: null, p: null }
    if (path === 'quaternion') d.q = new THREE.Quaternion().fromArray(track.values, 0)
    else if (path === 'position') d.p = new THREE.Vector3().fromArray(track.values, 0)
    out.set(node, d)
  }
  return out
}

export class PackCopy {
  readonly object: THREE.Object3D
  readonly handle: PackModelHandle
  private mixer: THREE.AnimationMixer
  private rest: Rest[] = []
  private active: THREE.AnimationClip | null = null
  private yaw: { deg: number; deltas: Map<THREE.Object3D, Delta> | null }[] = []
  private pitch: { deg: number; deltas: Map<THREE.Object3D, Delta> | null }[] = []
  private fire: FireTrack[] = []
  private fireDuration = 0
  private layerNodes: Rest[] = []
  private pad: { rest: Rest; up: THREE.Vector3 } | null = null
  private parts: THREE.Object3D[] = []

  constructor(handle: PackModelHandle, skin: number) {
    this.handle = handle
    this.object = handle.instantiate(skin)
    this.object.visible = false
    skipSceneUpdateWhileHidden(this.object)
    hideBoneSubtrees(this.object)
    this.mixer = new THREE.AnimationMixer(this.object)
    this.object.traverse(node => this.rest.push({ node, p: node.position.clone(), q: node.quaternion.clone(), s: node.scale.clone() }))
    this.parts = this.rest.flatMap(({ node }) => (node.userData.sourceBodyPart === undefined ? [] : [node]))
    const clip = (name: string) => handle.clips.find(c => c.name === name)
    // the aim layers by pose name, positive yaw to the left and positive pitch down as Source angles
    const yawPoses: [number, string][] = [[-180, 'a_yaw_back'], [-90, 'a_yaw_right'], [0, 'a_yaw_forward'], [90, 'a_yaw_left'], [180, 'a_yaw_back']]
    const pitchPoses: [number, string][] = [[-50, 'a_pitch_up'], [0, 'a_pitch_center'], [50, 'a_pitch_down']]
    if (yawPoses.every(([, n]) => clip(n))) this.yaw = yawPoses.map(([deg, n]) => ({ deg, deltas: layerDeltas(this.object, clip(n)) }))
    if (pitchPoses.every(([, n]) => clip(n))) this.pitch = pitchPoses.map(([deg, n]) => ({ deg, deltas: layerDeltas(this.object, clip(n)) }))
    const fire = this.hasAim ? clip('@fire') : undefined
    for (const track of fire?.tracks ?? []) {
      const target = trackTarget(this.object, track)
      if (target) this.fire.push({ ...target, at: track.createInterpolant() })
    }
    this.fireDuration = fire?.duration ?? 0
    const touched = new Set<THREE.Object3D>(this.fire.map(f => f.node))
    for (const pose of [...this.yaw, ...this.pitch]) pose.deltas?.forEach((_, node) => touched.add(node))
    this.layerNodes = this.rest.filter(r => touched.has(r.node))
    const pad = this.rest.find(r => r.node.name === 'mid_section')
    if (pad) this.pad = { rest: pad, up: new THREE.Vector3(0, 0, 1).applyQuaternion(pad.node.getWorldQuaternion(_qa).invert()) }
  }

  /** Draws model `model` of bodygroup `name` (0 is the default); nothing happens when the model has no such group. */
  setBodygroup(name: string, model: number) {
    const part = this.handle.info.bodygroups?.findIndex(g => g.name === name) ?? -1
    if (part < 0) return
    for (const node of this.parts) if (node.userData.sourceBodyPart === part) node.visible = node.userData.sourceModel === model
  }

  /** The bodygroups as the events of `handle`'s sequence `clip` leave them at `cycle` (0..1), from the defaults. */
  playBodygroups(handle: PackModelHandle, clip: THREE.AnimationClip, cycle: number) {
    const events = handle.info.sequences?.find(s => s.clip === clip.name)?.bodygroups
    if (!events) return
    for (const e of events) this.setBodygroup(e.group, 0)
    for (const e of events) if (e.cycle <= cycle) this.setBodygroup(e.group, e.model)
  }

  private toolbox: THREE.Object3D | null | undefined

  /**
   * Shows or hides the engineer's toolbox bones (the build sequence unfolds the building from it and leaves its lid
   * beside the built model); a hidden toolbox scales its root bone to zero.
   */
  showToolbox(visible: boolean) {
    if (this.toolbox === undefined) this.toolbox = this.object.getObjectByName('toolboxRoot') ?? null
    if (this.toolbox) this.toolbox.scale.setScalar(visible ? 1 : 0)
  }

  /** Turns a teleporter's pad by `deg` about the vertical, over its rest pose, clockwise as TF2's running sequence. */
  turnPad(deg: number) {
    if (this.pad) this.pad.rest.node.quaternion.copy(this.pad.rest.q).multiply(_qa.setFromAxisAngle(this.pad.up, (-deg * Math.PI) / 180))
  }

  get hasAim() {
    return this.yaw.length > 0 && this.pitch.length > 0
  }

  clipNamed(name: string) {
    return this.handle.clips.find(c => c.name === name) ?? null
  }

  /** Plays `clip` at `seconds` (clamped to its end unless `loop`), or the rest pose for null. */
  play(clip: THREE.AnimationClip | null, seconds: number, loop = false) {
    if (clip !== this.active) {
      this.mixer.stopAllAction()
      for (const r of this.rest) {
        r.node.position.copy(r.p)
        r.node.quaternion.copy(r.q)
        r.node.scale.copy(r.s)
      }
      this.active = clip
      if (clip) {
        const action = this.mixer.clipAction(clip)
        action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity)
        action.clampWhenFinished = true
        action.play()
      }
    }
    if (!clip) return
    const d = clip.duration
    const t = loop ? ((seconds % d) + d) % d : Math.max(0, Math.min(d - 1e-4, seconds))
    this.mixer.setTime(t)
  }

  private applyLayer(poses: { deg: number; deltas: Map<THREE.Object3D, Delta> | null }[], deg: number) {
    let i = 0
    while (i < poses.length - 2 && deg > poses[i + 1].deg) i++
    const a = poses[i], b = poses[i + 1]
    const w = Math.max(0, Math.min(1, (deg - a.deg) / (b.deg - a.deg)))
    const nodes = new Set<THREE.Object3D>()
    a.deltas?.forEach((_, n) => nodes.add(n))
    b.deltas?.forEach((_, n) => nodes.add(n))
    nodes.forEach(node => {
      const da = a.deltas?.get(node), db = b.deltas?.get(node)
      _qa.copy(da?.q ?? _qb.identity())
      if (db?.q) _qa.slerp(db.q, w)
      else _qa.slerp(_qb.identity(), w)
      node.quaternion.multiply(_qa)
      _va.copy(da?.p ?? _zero).lerp(db?.p ?? _zero, w)
      node.position.add(_va)
    })
  }

  get hasFire() {
    return this.fireDuration > 0
  }

  /**
   * The aim layers at relYaw and pitch (degrees, Source signs) over the rest pose, and under them the looping fire
   * sequence at `fireSeconds` (negative: not firing). That sequence is a delta too: the mixer would write it as the
   * absolute pose, and skips values that did not change, so it is sampled and added here.
   */
  aim(relYaw: number, pitch: number, fireSeconds = -1) {
    this.play(null, 0)
    for (const r of this.layerNodes) {
      r.node.position.copy(r.p)
      r.node.quaternion.copy(r.q)
    }
    if (fireSeconds >= 0 && this.hasFire) {
      for (const { node, path, at } of this.fire) {
        const v: number[] = at.evaluate(fireSeconds % this.fireDuration)
        if (path === 'quaternion') node.quaternion.multiply(_qa.fromArray(v))
        else if (path === 'position') node.position.add(_va.fromArray(v))
      }
    }
    const yaw = ((((relYaw + 180) % 360) + 360) % 360) - 180
    this.applyLayer(this.yaw, yaw)
    this.applyLayer(this.pitch, Math.max(-50, Math.min(50, pitch)))
  }

  /** Height of the model's top above its origin in the current pose, from every fourth vertex (half a unit off at most). */
  top(): number {
    const { visible } = this.object
    this.object.visible = true
    this.object.updateMatrixWorld(true)
    _inv.copy(this.object.matrixWorld).invert()
    let top = 0
    this.object.traverseVisible(node => {
      const mesh = node as THREE.Mesh
      if (!mesh.isMesh) return
      for (let i = 0; i < mesh.geometry.attributes.position.count; i += 4) {
        top = Math.max(top, mesh.getVertexPosition(i, _va).applyMatrix4(mesh.matrixWorld).applyMatrix4(_inv).z)
      }
    })
    this.object.visible = visible
    return top
  }

  dispose() {
    this.mixer.stopAllAction()
    this.mixer.uncacheRoot(this.object)
    this.object.removeFromParent()
    this.handle.release(this.object)
  }
}

// ─── the building's pack set ──────────────────────────────────────────────────

const _m = new THREE.Matrix4()
const _att = new THREE.Matrix4()
const _inv = new THREE.Matrix4()

/** The attachment's matrix relative to the copy's root (independent of where the copy is drawn). */
export function attachmentLocal(copy: PackCopy, name: string, out: THREE.Matrix4): boolean {
  if (!attachmentMatrix(copy.object, name, _att)) return false
  copy.object.updateWorldMatrix(true, false)
  out.copy(_inv.copy(copy.object.matrixWorld).invert()).multiply(_att)
  return true
}

export interface PackFrame {
  /** the building copy drawn this frame, or null for the placeholder */
  body: PackCopy | null
  /** the sapper copy drawn this frame */
  sapper: PackCopy | null
  /** top of the finished building above its origin, units; 0 when not measured (teleporters are flat) */
  top: number
}

/** Tops of the finished models, measured once each (1 to 5 ms); with the light on minis. */
const tops = { full: new WeakMap<PackModelHandle, number>(), mini: new WeakMap<PackModelHandle, number>() }

/** Picks and poses the copy for a draw state; returns null when the placeholder draws. */
export class PackBuilding {
  readonly group = new THREE.Group()
  private handles = new Map<string, PackModelHandle>()
  private team: 'red' | 'blue' = 'red'
  /** made on first use: a sentry may draw nine models and mostly draws one or two */
  private copies = new Map<string, PackCopy>()
  /** the clip-only sentry1_animations model (no copy: its clips play on sentry1_heavy) */
  private anims: PackModelHandle | null = null
  readonly frame: PackFrame = { body: null, sapper: null, top: 0 }

  constructor(private type: number, private mini: boolean) {
    this.group.name = 'packBuilding'
    if (mini) this.group.scale.setScalar(MINI_SCALE)
  }

  sync(handles: (PackModelHandle | null)[], team: 'red' | 'blue') {
    this.anims = null
    this.handles.clear()
    for (const h of handles) {
      if (!h) continue
      if (h.key === SENTRY_ANIMS) this.anims = h
      else this.handles.set(h.key, h)
    }
    for (const [key, copy] of this.copies) {
      if (this.handles.get(key) === copy.handle && team === this.team) continue
      copy.dispose()
      this.copies.delete(key)
    }
    this.team = team
  }

  dispose() {
    for (const copy of this.copies.values()) copy.dispose()
    this.copies.clear()
    this.handles.clear()
    this.frame.body = this.frame.sapper = null
  }

  private copy(name: string) {
    const key = M(name)
    let copy = this.copies.get(key) ?? null
    const handle = this.handles.get(key)
    if (!copy && handle) {
      copy = new PackCopy(handle, skinOf(handle, this.team, this.mini))
      if (this.mini) copy.setBodygroup('mini_sentry_light', 1)
      this.copies.set(key, copy)
      this.group.add(copy.object)
    }
    return copy
  }

  /** Poses the finished model of `level` when it is not measured yet, so call it before posing the drawn copy. */
  private finishedTop(level: number): number {
    if (this.type === BUILDING_TYPE.TELEPORTER) return 0
    const dispenser = this.type === BUILDING_TYPE.DISPENSER
    const name = !dispenser ? `sentry${level}` : level === 1 ? 'dispenser_light' : `dispenser_lvl${level}`
    const handle = this.handles.get(M(name))
    if (!handle) return 0
    const known = this.mini ? tops.mini : tops.full
    let top = known.get(handle)
    if (top === undefined) {
      const copy = this.copy(name)!
      copy.play(dispenser ? copy.clipNamed('@upgrade') : null, Infinity)
      known.set(handle, (top = copy.top()))
    }
    return top
  }

  /**
   * A built sentry: a firing one cycles its `fire` sequence from the first shot of the burst while the shots last,
   * otherwise it rests; the aim layers go on top. A disabled or sapped one without pose data lowers its gun over
   * DROOP_SECONDS. Every time comes from tick arithmetic (D12).
   */
  private poseSentry(x: HighlanderExtras, body: PackCopy, d: BuildingDraw, tickF: number, tick: number) {
    if (!body.hasAim || !d.aim) {
      body.play(null, 0)
      return
    }
    const ipt = x.meta.intervalPerTick || 0.015
    const s = x.buildings.state
    const OFF = BLD.SAPPED | BLD.DISABLED | BLD.PLASMA
    // the networked aim pose already lowers a disabled sentry's gun (about 30 degrees within 1.5 s); only a sentry
    // without pose data lowers it here
    if (d.aim.source === 'none' && !d.ghost && (d.sapped || d.disabled)) {
      const since = sinceTick(s, d.instance, tick, i => (s.flags[i] & OFF) !== 0) ?? tick
      const seconds = Math.max(0, (tickF - since) * ipt)
      body.aim(d.aim.relYaw, d.aim.pitch + (DROOP_PITCH - d.aim.pitch) * Math.min(1, seconds / DROOP_SECONDS))
      return
    }
    const shots = body.hasFire ? lastShotTicks(x, d.instance, tickF, FIRE_HOLD_SECONDS / ipt) : null
    const firing = !!shots && (tickF - shots.last) * ipt < FIRE_HOLD_SECONDS
    body.aim(d.aim.relYaw, d.aim.pitch, firing ? (tickF - shots!.first) * ipt : -1)
  }

  /**
   * Poses the copy for `d` at `tickF`. Returns the pack frame (body null: draw the placeholder). The group's z
   * scale undoes the construction squash for models with a build sequence.
   */
  update(x: HighlanderExtras, d: BuildingDraw, tickF: number): PackFrame {
    const f = this.frame
    for (const c of this.copies.values()) c.object.visible = false
    f.body = f.sapper = null
    if (!d.drawn || !d.team) return f
    const ipt = x.meta.intervalPerTick || 0.015
    const s = x.buildings.state
    const tick = Math.floor(tickF)
    const flags = d.ghost ? BLD.BUILDING : 0
    const upgrading = d.upgradeRing >= 0
    const since = upgrading ? sinceTick(s, d.instance, tick, i => (s.flags[i] & BLD.UPGRADING) !== 0) ?? tick : tick
    const upSeconds = (tickF - since) * ipt
    let body: PackCopy | null = null
    let squash = true
    let toolbox = this.type !== BUILDING_TYPE.SENTRY
    const level = this.mini ? 1 : d.level
    f.top = this.finishedTop(level)
    if (this.type === BUILDING_TYPE.SENTRY) {
      const heavy = upgrading && level >= 2 ? this.copy(`sentry${level}_heavy`) : null
      const upgrade = heavy?.clipNamed('@upgrade')
      // construction: sentry1_heavy unfolds from the toolbox with the build sequence of its include model, as in
      // game, a mini sentry too (in its mini skin when the pack lists sentry1_heavy's mini variant); without that
      // model or clip (older packs) the level 1 model keeps the z scale-up
      const builder = flags ? this.copy('sentry1_heavy') : null
      const build = builder ? this.anims?.clips.find(c => c.name === '@build') ?? null : null
      if (heavy && upgrade && !flags) {
        body = heavy
        body.play(upgrade, upSeconds)
        body.playBodygroups(body.handle, upgrade, upSeconds / upgrade.duration)
      } else if (builder && build) {
        body = builder
        body.play(build, d.builtFrac * build.duration)
        body.playBodygroups(this.anims!, build, d.builtFrac)
        squash = false
        toolbox = true
      } else {
        body = this.copy(`sentry${level}`)
        if (body) this.poseSentry(x, body, d, tickF, tick)
      }
    } else if (this.type === BUILDING_TYPE.DISPENSER) {
      if (flags) {
        body = this.copy('dispenser')
        const build = body?.clipNamed('a_build_1') ?? body?.handle.clips.find(c => /build/.test(c.name)) ?? null
        if (body && build) {
          body.play(build, d.builtFrac * build.duration)
          body.playBodygroups(body.handle, build, d.builtFrac)
          squash = false
        } else body?.play(null, 0)
      } else {
        body = (level === 1 && this.copy('dispenser_light')) || this.copy(level === 1 ? 'dispenser' : `dispenser_lvl${level}`)
        // the level 2 and 3 models only carry their upgrade sequence and the level 1 toolbox model (packs without
        // dispenser_light) its build: their last frame is the built model
        const clip = body ? (level >= 2 ? body.clipNamed('@upgrade') : body.clipNamed('a_build_1')) : null
        if (body) body.play(clip, upgrading && level >= 2 ? upSeconds : Infinity)
        if (body && clip && level === 1) body.playBodygroups(body.handle, clip, 1)
      }
    } else if (this.type === BUILDING_TYPE.TELEPORTER) {
      const built = flags ? null : this.copy('teleporter_light')
      body = built ?? this.copy('teleporter')
      const build = body?.clipNamed('@build') ?? null
      if (body && flags && build) {
        body.play(build, d.builtFrac * build.duration)
        squash = false
      } else body?.play(null, 0)
      built?.turnPad(d.spin)
    }
    if (!body) return f
    if (toolbox) body.showToolbox(!!flags)
    body.object.visible = true
    f.body = body
    const miniScale = this.mini ? MINI_SCALE : 1
    this.group.scale.set(miniScale, miniScale, miniScale * (squash ? 1 : 1 / Math.max(0.01, d.scaleZ)))
    f.top *= this.group.scale.z * d.scaleZ

    if (d.sapper) {
      const name =
        this.type === BUILDING_TYPE.SENTRY ? `sapper_sentry${level}` : this.type === BUILDING_TYPE.DISPENSER ? 'sapper_dispenser' : 'sapper_teleporter'
      const sapper = this.copy(name)
      if (sapper && attachmentLocal(body, 'build_point_0', _m)) {
        // the clip first: its first play resets every node of the copy, the one placed here included
        sapper.play(sapper.clipNamed('@idle'), tickF * ipt, true)
        _m.decompose(sapper.object.position, sapper.object.quaternion, sapper.object.scale)
        sapper.object.scale.setScalar(1)
        // a teleporter's build point sits on the pad's own bone, which lies on its side while it is built and turns later
        if (this.type === BUILDING_TYPE.TELEPORTER) sapper.object.quaternion.identity()
        sapper.object.visible = true
        f.sapper = sapper
      }
    }
    return f
  }
}

/** The pack set of one mounted building: handles from usePackModel, copies owned by the component. */
export function usePackBuilding(type: number, mini: boolean, team: 'red' | 'blue'): PackBuilding {
  const keys = useMemo(() => packBuildingKeys(type, mini), [type, mini])
  // the key list is fixed for an instance (type and mini never change), so the hook count is stable
  const handles = keys.map(key => usePackModel(key)) // eslint-disable-line react-hooks/rules-of-hooks
  const pack = useMemo(() => new PackBuilding(type, mini), [type, mini])
  useEffect(() => () => pack.dispose(), [pack])
  // copies follow the handles at once, so turning assets.models off returns to the placeholder in the same frame
  pack.sync(handles, team)
  return pack
}

/** Every model the layer may draw (buildings, sappers, blueprints). */
export const PACK_LAYER_KEYS = [
  ...packBuildingKeys(BUILDING_TYPE.SENTRY, false),
  ...packBuildingKeys(BUILDING_TYPE.DISPENSER, false),
  ...packBuildingKeys(BUILDING_TYPE.TELEPORTER, false),
  M('sentry1_blueprint'),
  M('dispenser_blueprint'),
  M('teleporter_blueprint_enter'),
  M('teleporter_blueprint_exit'),
]

/**
 * Holds one reference to every building model while the layer is mounted, so a seek that unmounts the last sentry
 * neither disposes its model nor reloads it on the next one (and no model is released while it still compiles).
 */
export function useRetainPackModels() {
  // a constant list: the hook count never changes
  for (const key of PACK_LAYER_KEYS) usePackModel(key) // eslint-disable-line react-hooks/rules-of-hooks
}

// ─── sentry muzzle registry (sentryMuzzleAt reads the drawn pack sentry's attachments) ─────────────────

export interface PackMuzzle {
  /** The barrel's tip in the building's frame (origin at its position, +X along its build yaw), or false. */
  (tickF: number, barrel: number, out: THREE.Vector3): boolean
}

const muzzles = new WeakMap<HighlanderExtras, Map<number, PackMuzzle>>()

export function setPackMuzzle(x: HighlanderExtras, j: number, fn: PackMuzzle | null) {
  let map = muzzles.get(x)
  if (!map) muzzles.set(x, (map = new Map()))
  if (fn) map.set(j, fn)
  else map.delete(j)
}

export function packMuzzleOf(x: HighlanderExtras, j: number): PackMuzzle | null {
  return muzzles.get(x)?.get(j) ?? null
}

/** Attachment name of a muzzle: `muzzle` on level 1, `muzzle_l` and `muzzle_r` for the twin barrels. */
export function muzzleAttachment(copy: PackCopy, barrel: number): string {
  const a = copy.handle.info.attachments
  if (a.muzzle_l && a.muzzle_r) return SENTRY_SIDE[barrel] ?? 'muzzle_l'
  return 'muzzle'
}
// SENTRY.barrel offsets: barrel 0 at -y (right), barrel 1 at +y (left)
const SENTRY_SIDE = ['muzzle_r', 'muzzle_l']

const _rel = new THREE.Matrix4()
/** The muzzle in the building's frame: the copy's attachment through the pack group's scale. */
export function muzzleInBuilding(pack: PackBuilding, copy: PackCopy, barrel: number, out: THREE.Vector3, scaleZ: number): boolean {
  if (!attachmentLocal(copy, muzzleAttachment(copy, barrel), _rel)) return false
  out.setFromMatrixPosition(_rel)
  out.multiply(pack.group.scale)
  out.z *= scaleZ
  return true
}
