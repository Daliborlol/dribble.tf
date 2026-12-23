// Damage numbers of the POV subject, after TF2's hud_combattext (setting pov.damageNumbers).
//
// Each hit the subject dealt to another player shows "-N" in red above the victim's position at the hit tick, rises
// and fades; crits and minicrits are larger. For a medic the hits of the player he heals show too, as in the game. Hits
// of one player on one victim in one tick are one number (a shotgun's pellets), and with pov.damageBatchSeconds also
// the hits that follow each other within that time (a minigun, afterburn). A newer number pushes the older ones of its
// victim up, so fast hits stack instead of covering each other. Like the game's, the numbers keep their screen size and
// draw over walls and the viewmodel. Everything is a pure function of the extras, the base caches, tickF and the camera
// (D12), so a seek shows the numbers of the hits before it.
//
// One instanced quad per glyph from a canvas atlas: one draw call, nothing while no number shows.

import React, { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { useFrame } from '@react-three/fiber'

import type { AsyncParser } from '@components/Analyse/Data/AsyncParser'
import { getState, useInstance } from '@zus/store'
import { frameTime, readyExtras, type FrameTime } from '@highlander/combat/time'
import { registerHlProbe } from '@highlander/debug'
import { medigunAt } from '@highlander/extras/getters'
import { getHlSetting, useExtras, useHlSetting } from '@highlander/extras/hooks'
import { eventRange } from '@highlander/extras/track'
import type { HighlanderExtras } from '@highlander/extras/types'
import { getPovSubject } from '@highlander/pov/subject'
import { VM_GLOW_ORDER } from '@highlander/scene/viewmodel/kit'

const LIFE_SECONDS = 1.5
/** The number starts about at the head of a standing player. */
const ABOVE_FEET = 85
const FADE_FROM = 0.6
const MAX_NUMBERS = 16
const MAX_DAMAGE = 9999
const MAX_GLYPHS = MAX_NUMBERS * 5
/** With pov.damageBatchSeconds: a number whose hits run longer than this counts only the last part. */
const LOOKBACK_SECONDS = 10
/** On-screen sizes at a 1080 px tall canvas; they scale with its height. */
const GLYPH_HEIGHT_PX = 30
const RISE_PX = 70
/** TF2's large combat text for crits and minicrits. */
const CRIT_SCALE = 1.4
/** Distance between two stacked numbers as a share of their height: the glyph cells have empty space around them. */
const STACK_STEP = 0.8
/** The digits' share of a number's height, and of its width: closer than that and two numbers cover each other. */
const INK_HEIGHT = 0.6
const INK_WIDTH = 0.9
const REFERENCE_HEIGHT = 1080

const GLYPHS = '-0123456789'
const CELL_W = 64
const CELL_H = 96
const ADVANCE = 0.56
const MINUS_NUDGE = 0.25

export interface DamageNumber {
  /** The hit, or the last hit of a combined number. */
  tick: number
  /** Its first hit. */
  since: number
  attacker: number
  victim: number
  damage: number
  /** 2 when a crit is in it, 1 for a minicrit, else 0 */
  crit: number
  x: number; y: number; z: number
  /** 0 at the hit, 1 at the end of its life */
  age: number
  /** How far it has risen above its place, in px at the reference height */
  rise: number
}

const scaleOf = (n: DamageNumber) => (n.crit > 0 ? CRIT_SCALE : 1)
const textOf = (n: DamageNumber) => `-${Math.min(n.damage, MAX_DAMAGE)}`
const widthOf = (n: DamageNumber) => textOf(n).length * GLYPH_HEIGHT_PX * ADVANCE * scaleOf(n)

/** The numbers showing at tickF, oldest first; at most MAX_NUMBERS, the newest. `p` is the POV subject. */
export function damageNumbersAt(x: HighlanderExtras, demo: AsyncParser, p: number, tickF: number, batchSeconds = 0): DamageNumber[] {
  const { hurts } = x
  const life = LIFE_SECONDS / x.meta.intervalPerTick
  const gap = Math.max(0, batchSeconds) / x.meta.intervalPerTick
  const lookback = gap > 0 ? LOOKBACK_SECONDS / x.meta.intervalPerTick : 0
  const out: DamageNumber[] = []
  const [from, to] = eventRange(hurts.tick, Math.ceil(tickF - life - lookback), Math.floor(tickF) + 1)
  for (let h = to - 1; h >= from; h--) {
    const attacker = hurts.attacker[h]
    const victim = hurts.victim[h]
    const damage = hurts.damage[h]
    if (attacker === 255 || victim === attacker || damage <= 0) continue
    const tick = hurts.tick[h]
    if (attacker !== p) {
      const medigun = medigunAt(x, p, tick)
      if (!medigun?.healing || medigun.target !== attacker) continue
    }
    // the oldest number so far of this pair: it takes the hit when that came within the gap before its first one
    let i = out.length - 1
    while (i >= 0 && (out[i].victim !== victim || out[i].attacker !== attacker)) i--
    const open = out[i]
    if (open && open.since - tick <= gap) {
      open.damage += damage
      open.crit = Math.max(open.crit, hurts.crit[h])
      open.since = tick
      continue
    }
    if (tickF - tick > life || out.length === MAX_NUMBERS || !demo.entityPlayerMap.has(victim)) continue
    const at = demo.playerCache.positionCache.getPosition(victim, Math.min(tick, demo.ticks - 1))
    const age = (tickF - tick) / life
    out.push({ tick, since: tick, attacker, victim, damage, crit: hurts.crit[h], x: at.x, y: at.y, z: at.z + ABOVE_FEET, age, rise: RISE_PX * age })
  }
  // Newest first here: each number stays clear of the next newer one of its victim
  for (let i = 1; i < out.length; i++) {
    for (let k = i - 1; k >= 0; k--) {
      if (out[k].victim !== out[i].victim) continue
      const step = (STACK_STEP * GLYPH_HEIGHT_PX * (scaleOf(out[k]) + scaleOf(out[i]))) / 2
      out[i].rise = Math.max(out[i].rise, out[k].rise + step)
      break
    }
  }
  return out.reverse()
}

const _at = new THREE.Vector3()
const _screenX = new Float64Array(MAX_NUMBERS)
const _screenY = new Float64Array(MAX_NUMBERS)

/**
 * Raises older numbers off the newer ones of their victim that still cover them on the screen. Each number hangs where
 * the victim was at its own hit, so when he goes up or comes closer the stacking of damageNumbersAt is not enough.
 */
export function uncoverNumbers(numbers: DamageNumber[], camera: THREE.Camera, aspect: number) {
  camera.updateWorldMatrix(true, false)
  for (let i = numbers.length - 1; i >= 0; i--) {
    const n = numbers[i]
    _at.set(n.x, n.y, n.z).applyMatrix4(camera.matrixWorldInverse)
    // NaN at or behind the eye: covers nothing
    const half = _at.z < -1 ? REFERENCE_HEIGHT / 2 : NaN
    _at.applyMatrix4(camera.projectionMatrix)
    _screenX[i] = _at.x * half * aspect
    _screenY[i] = _at.y * half + n.rise
    for (let k = i + 1; k < numbers.length; k++) {
      const newer = numbers[k]
      if (newer.victim !== n.victim) continue
      if (!(Math.abs(_screenX[k] - _screenX[i]) < (INK_WIDTH * (widthOf(newer) + widthOf(n))) / 2)) continue
      const clear = (INK_HEIGHT * GLYPH_HEIGHT_PX * (scaleOf(newer) + scaleOf(n))) / 2
      if (Math.abs(_screenY[k] - _screenY[i]) > clear - 0.01) continue
      const lift = _screenY[k] + clear - _screenY[i]
      n.rise += lift
      _screenY[i] += lift
      // It may cover another one now. It only ever goes up, so this ends
      k = i
    }
  }
}

function makeAtlas(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = CELL_W * GLYPHS.length
  canvas.height = CELL_H
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D
  ctx.font = `900 ${Math.round(CELL_H * 0.82)}px "Arial Black", Arial, Helvetica, sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  ctx.lineWidth = 10
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)'
  ctx.fillStyle = '#ff2a2a'
  for (let i = 0; i < GLYPHS.length; i++) {
    const cx = (i + 0.5) * CELL_W
    ctx.strokeText(GLYPHS[i], cx, CELL_H / 2)
    ctx.fillText(GLYPHS[i], cx, CELL_H / 2)
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.generateMipmaps = true
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.magFilter = THREE.LinearFilter
  return texture
}

const VERTEX = /* glsl */ `
  attribute vec3 iWorld;
  attribute vec2 iOffset;
  attribute vec3 iGlyph; // atlas cell, opacity, scale
  uniform vec2 uViewport;
  uniform vec2 uCellPx;
  uniform float uGlyphs;
  varying vec2 vUv;
  varying float vAlpha;
  void main() {
    vec4 clip = projectionMatrix * viewMatrix * vec4(iWorld, 1.0);
    if (clip.w <= 0.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    } else {
      vec2 px = position.xy * uCellPx * iGlyph.z + iOffset;
      clip.xy += px * 2.0 / uViewport * clip.w;
      gl_Position = clip;
    }
    vUv = vec2((iGlyph.x + uv.x) / uGlyphs, uv.y);
    vAlpha = iGlyph.y;
  }
`

const FRAGMENT = /* glsl */ `
  uniform sampler2D uMap;
  varying vec2 vUv;
  varying float vAlpha;
  void main() {
    vec4 c = texture2D(uMap, vUv);
    gl_FragColor = vec4(c.rgb, c.a * vAlpha);
    #include <colorspace_fragment>
  }
`

function makeMesh(): THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial> {
  const quad = new THREE.PlaneGeometry(1, 1)
  const geometry = new THREE.InstancedBufferGeometry()
  geometry.index = quad.index
  geometry.setAttribute('position', quad.getAttribute('position'))
  geometry.setAttribute('uv', quad.getAttribute('uv'))
  const dynamic = (name: string, size: number) => {
    const attribute = new THREE.InstancedBufferAttribute(new Float32Array(MAX_GLYPHS * size), size)
    attribute.setUsage(THREE.DynamicDrawUsage)
    geometry.setAttribute(name, attribute)
  }
  dynamic('iWorld', 3)
  dynamic('iOffset', 2)
  dynamic('iGlyph', 3)
  geometry.instanceCount = 0
  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: {
      uMap: { value: makeAtlas() },
      uViewport: { value: new THREE.Vector2(1, 1) },
      uCellPx: { value: new THREE.Vector2(1, 1) },
      uGlyphs: { value: GLYPHS.length },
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

export const DamageNumbersLayer = React.memo(() => {
  const enabled = useHlSetting<boolean>('pov.damageNumbers')
  const extras = useExtras()
  const available = !!extras?.meta.available.hurts
  const mesh = useMemo(() => (enabled && available ? makeMesh() : null), [enabled, available])

  useEffect(() => {
    if (!mesh) return
    return () => {
      mesh.geometry.dispose()
      ;(mesh.material.uniforms.uMap.value as THREE.Texture).dispose()
      mesh.material.dispose()
    }
  }, [mesh])

  useFrame(state => {
    if (!mesh) return
    const { parsedDemo } = useInstance.getState()
    const x = readyExtras()
    frameTime(_time)
    const subject = getPovSubject(_time.tick)
    const numbers =
      x && parsedDemo && subject && subject.p >= 0 && !getState().ui.hudHidden
        ? damageNumbersAt(x, parsedDemo, subject.p, _time.tickF, getHlSetting<number>('pov.damageBatchSeconds'))
        : null
    if (!numbers?.length) {
      mesh.visible = false
      return
    }
    if (numbers.length > 1) uncoverNumbers(numbers, state.camera, state.size.width / state.size.height)
    const scale = state.size.height / REFERENCE_HEIGHT
    const glyphH = GLYPH_HEIGHT_PX * scale
    const glyphW = (glyphH * CELL_W) / CELL_H
    const { uViewport, uCellPx } = mesh.material.uniforms
    ;(uViewport.value as THREE.Vector2).set(state.size.width, state.size.height)
    ;(uCellPx.value as THREE.Vector2).set(glyphW, glyphH)

    const world = mesh.geometry.getAttribute('iWorld') as THREE.InstancedBufferAttribute
    const offset = mesh.geometry.getAttribute('iOffset') as THREE.InstancedBufferAttribute
    const glyph = mesh.geometry.getAttribute('iGlyph') as THREE.InstancedBufferAttribute
    let count = 0
    for (const n of numbers) {
      const text = textOf(n)
      const step = glyphH * ADVANCE * scaleOf(n)
      const alpha = n.age < FADE_FROM ? 1 : 1 - (n.age - FADE_FROM) / (1 - FADE_FROM)
      for (let i = 0; i < text.length && count < MAX_GLYPHS; i++, count++) {
        world.setXYZ(count, n.x, n.y, n.z)
        // the minus is narrower than its cell
        offset.setXY(count, (i - (text.length - 1) / 2 + (i === 0 ? MINUS_NUDGE : 0)) * step, n.rise * scale)
        glyph.setXYZ(count, GLYPHS.indexOf(text[i]), alpha, scaleOf(n))
      }
    }
    world.needsUpdate = offset.needsUpdate = glyph.needsUpdate = true
    mesh.geometry.instanceCount = count
    mesh.visible = true
  })

  return mesh ? <primitive object={mesh} /> : null
})

registerHlProbe('pov.damageNumbers', (tick?: number) => {
  const { parsedDemo } = useInstance.getState()
  const x = readyExtras()
  const at = tick ?? frameTime().tick
  const subject = getPovSubject(at)
  if (!x || !parsedDemo || !subject || subject.p < 0) return { subject: null, numbers: [] }
  return { subject: subject.entityId, numbers: damageNumbersAt(x, parsedDemo, subject.p, at, getHlSetting<number>('pov.damageBatchSeconds')) }
})
