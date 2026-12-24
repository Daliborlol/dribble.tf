// Damage direction in POV (setting pov.damageDirection): a red arc round the middle of the screen on the side a hit on
// the subject came from, turning with his view and fading. It looks like TF2's CHudDamageIndicator but shows where the
// shot was fired, not the place the game reports (combat/hurtSource.ts).
//
// One arc per attacker, from his latest hit; combat/hurtSource.ts finds where it came from. Only through the subject's
// own eyes (no chase or death camera). A pure function of the extras, the base caches, tickF and the camera (D12).
//
// One instanced quad per arc, shaped in the fragment shader: one draw call, nothing while no arc shows.

import React, { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { useFrame } from '@react-three/fiber'

import { getState, useInstance } from '@zus/store'
import { hitsTakenAt } from '@highlander/combat/hurtSource'
import { frameTime, readyExtras, type FrameTime } from '@highlander/combat/time'
import { registerHlProbe } from '@highlander/debug'
import { useExtras, useHlSetting } from '@highlander/extras/hooks'
import { getPovSubject } from '@highlander/pov/subject'
import { VM_GLOW_ORDER } from '@highlander/scene/viewmodel/kit'

const SHOW_SECONDS = 1.5
const FADE_SECONDS = 0.6
const MAX_ARCS = 6
const OPACITY = 0.75
/** A source this close to the camera, sideways, has no side to show. */
const MIN_DISTANCE = 16
/** Sizes as shares of the canvas's smaller side. */
const RADIUS = 0.2
const THICKNESS = 0.009
const HALF_ANGLE = 0.32
/** Room for the arc's dark rim, px. */
const PAD_PX = 5

/**
 * The arc's place on the ring, clockwise from the top of the screen, for a source at (dx, dy) from the camera that
 * looks along (fx, fy) on the ground; null when there is no side to show.
 */
export function arcAngle(fx: number, fy: number, dx: number, dy: number): number | null {
  if (Math.hypot(dx, dy) < MIN_DISTANCE || Math.hypot(fx, fy) < 1e-6) return null
  // Source's z is up: counter-clockwise on the ground is to the left
  return -Math.atan2(fx * dy - fy * dx, fx * dx + fy * dy)
}

const VERTEX = /* glsl */ `
  attribute vec2 iArc;
  uniform vec2 uViewport;
  uniform vec2 uHalf;
  uniform float uRadius;
  varying vec2 vPx;
  varying float vAlpha;
  void main() {
    // px from the middle of the screen, the arc at the top; then turned to its place
    vPx = position.xy * 2.0 * uHalf + vec2(0.0, uRadius);
    float s = sin(iArc.x), c = cos(iArc.x);
    vec2 px = vec2(c * vPx.x + s * vPx.y, c * vPx.y - s * vPx.x);
    gl_Position = vec4(px * 2.0 / uViewport, 0.0, 1.0);
    vAlpha = iArc.y;
  }
`

const FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uRadius;
  uniform float uThickness;
  uniform float uHalfAngle;
  varying vec2 vPx;
  varying float vAlpha;
  void main() {
    // thickest in the middle, a point at both ends
    float t = atan(vPx.x, vPx.y) / uHalfAngle;
    float d = abs(length(vPx) - uRadius) - 0.5 * uThickness * (1.0 - t * t);
    float fill = 1.0 - smoothstep(-0.75, 0.75, d);
    float rim = 0.55 * (1.0 - smoothstep(0.0, 3.5, d)) * (1.0 - smoothstep(0.8, 1.05, abs(t)));
    float alpha = max(fill, rim);
    if (alpha <= 0.004) discard;
    gl_FragColor = vec4(uColor * (fill / alpha), alpha * vAlpha);
    #include <colorspace_fragment>
  }
`

function makeMesh(): THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial> {
  const quad = new THREE.PlaneGeometry(1, 1)
  const geometry = new THREE.InstancedBufferGeometry()
  geometry.index = quad.index
  geometry.setAttribute('position', quad.getAttribute('position'))
  const arcs = new THREE.InstancedBufferAttribute(new Float32Array(MAX_ARCS * 2), 2)
  arcs.setUsage(THREE.DynamicDrawUsage)
  geometry.setAttribute('iArc', arcs)
  geometry.instanceCount = 0
  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: {
      uColor: { value: new THREE.Color('#e8261c') },
      uViewport: { value: new THREE.Vector2(1, 1) },
      uHalf: { value: new THREE.Vector2(1, 1) },
      uRadius: { value: 1 },
      uThickness: { value: 1 },
      uHalfAngle: { value: HALF_ANGLE },
    },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.frustumCulled = false
  mesh.visible = false
  mesh.renderOrder = VM_GLOW_ORDER + 1
  mesh.raycast = () => {}
  return mesh
}

const _time: FrameTime = { tick: 0, tickF: 0 }
const _eye = new THREE.Vector3()
const _forward = new THREE.Vector3()

export const DamageDirectionLayer = React.memo(() => {
  const enabled = useHlSetting<boolean>('pov.damageDirection')
  const extras = useExtras()
  const available = !!extras?.meta.available.hurts
  const mesh = useMemo(() => (enabled && available ? makeMesh() : null), [enabled, available])

  useEffect(() => {
    if (!mesh) return
    return () => {
      mesh.geometry.dispose()
      mesh.material.dispose()
    }
  }, [mesh])

  useFrame(({ camera, size }) => {
    if (!mesh) return
    mesh.visible = false
    if (getState().ui.hudHidden) return
    const { parsedDemo } = useInstance.getState()
    const x = readyExtras()
    frameTime(_time)
    const subject = getPovSubject(_time.tick)
    if (!x || !parsedDemo || !subject || subject.p < 0 || (subject.camera !== 'own' && subject.camera !== 'spectated')) return
    const hits = hitsTakenAt(x, parsedDemo, subject.p, _time.tickF, SHOW_SECONDS / x.meta.intervalPerTick, MAX_ARCS)
    if (!hits.length) return

    camera.getWorldPosition(_eye)
    camera.getWorldDirection(_forward)
    const arcs = mesh.geometry.getAttribute('iArc') as THREE.InstancedBufferAttribute
    let count = 0
    for (const { tick, source } of hits) {
      const angle = arcAngle(_forward.x, _forward.y, source.x - _eye.x, source.y - _eye.y)
      if (angle === null) continue
      const age = (_time.tickF - tick) * x.meta.intervalPerTick
      arcs.setXY(count++, angle, OPACITY * Math.min(1, (SHOW_SECONDS - age) / FADE_SECONDS))
    }
    if (!count) return
    arcs.needsUpdate = true

    const side = Math.min(size.width, size.height)
    const { uViewport, uHalf, uRadius, uThickness } = mesh.material.uniforms
    ;(uViewport.value as THREE.Vector2).set(size.width, size.height)
    uRadius.value = side * RADIUS
    uThickness.value = side * THICKNESS
    // The quad holds the arc's ends, which sit lower than its middle
    const drop = uRadius.value * (1 - Math.cos(HALF_ANGLE))
    ;(uHalf.value as THREE.Vector2).set(uRadius.value * Math.sin(HALF_ANGLE) + PAD_PX, uThickness.value / 2 + drop + PAD_PX)
    mesh.geometry.instanceCount = count
    mesh.visible = true
  })

  return mesh ? <primitive object={mesh} /> : null
})

registerHlProbe('pov.damageDirection', (tick?: number) => {
  const { parsedDemo } = useInstance.getState()
  const x = readyExtras()
  const at = tick ?? frameTime().tick
  const subject = getPovSubject(at)
  if (!x || !parsedDemo || !subject || subject.p < 0 || (subject.camera !== 'own' && subject.camera !== 'spectated')) return { subject: null, hits: [] }
  const seconds = x.meta.intervalPerTick
  const { x: ex, y: ey } = parsedDemo.playerCache.positionCache.getPosition(subject.p, at)
  const yaw = (parsedDemo.playerCache.viewAnglesCache.getAngles(subject.p, at).y * Math.PI) / 180
  return {
    subject: subject.entityId,
    hits: hitsTakenAt(x, parsedDemo, subject.p, at, SHOW_SECONDS / seconds, MAX_ARCS).map(({ tick: hitTick, attacker, damage, source }) => {
      const angle = arcAngle(Math.cos(yaw), Math.sin(yaw), source.x - ex, source.y - ey)
      return { tick: hitTick, attacker, damage, from: source.kind, degrees: angle === null ? null : Math.round((angle * 180) / Math.PI) }
    }),
  }
})
