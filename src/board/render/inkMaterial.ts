import * as THREE from 'three'

import { ROLE } from './inkBuffer'

//
// ─── HOW INK LOOKS ──────────────────────────────────────────────────────────────
//
// One shader for every line on the map. Strokes on a surface are ribbons lying on it, strokes
// through the air turn to the viewer. The widths are map units, but never under or over so many
// pixels, also when the ground is seen from a flat angle. All edges are smoothed here: the canvas
// may have no antialiasing.
//
// A stroke is drawn several times from the same vertices, each time with one of the passes below.
// The rims of all strokes come before the ink of all strokes, so lines that cross, sharp corners
// and an arrow with its head look like one drawing without seams.
//

/** Shared by all materials of a layer, set once a frame. */
export type InkUniforms = {
  /** The height of the canvas in CSS pixels. */
  uViewportHeight: THREE.IUniform<number>
}

export type InkPass = 'ink' | 'rim' | 'hidden' | 'glow'

type InkLook = {
  /** Pixels that a rim or a glow reaches past the stroke. */
  reach?: number
  /** The most a stroke is wide, in pixels. */
  maxWidth?: number
  opacity?: number
  /** One colour for everything instead of the strokes' own. */
  color?: string
  isDashed?: boolean
  /** Hidden ink that shows on the bodies of players as well, instead of behind them. */
  isOverPlayers?: boolean
}

/** Widest on the screen, in pixels. */
const MAX_WIDTH_PX = 24

const COMMON = /* glsl */ `
  varying vec4 vColor;
  // Across the stroke, along the stroke past its end, half its width as it is seen, its length up to here: in units
  varying vec4 vLine;
  // How far it is to the tip, the length of the arrow head, units per pixel seen face on
  varying vec3 vMeasure;
  // 0 stroke, 1 dashed stroke, 2 arrow head, 3 cross, 4 fill
  varying float vKind;
`

const VERTEX = /* glsl */ `
  attribute vec4 aDirection;
  attribute vec4 aSurface;
  attribute vec3 aLine;
  attribute vec4 aColor;
  uniform float uViewportHeight;
  uniform float uReach;
  uniform float uMaxWidth;
  ${COMMON}

  // From a flat angle a pixel covers a long way on the ground, but no more than this is made of it
  const float MIN_SEEN = 0.12;

  vec3 toLinear(vec3 c) {
    return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
  }

  void main() {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    if (aColor.a == 0.0) return;

    float role = floor(aDirection.w * 8.0 + 0.5);
    float edge = aSurface.w;
    vColor = vec4(toLinear(aColor.rgb), aColor.a);
    vKind = aLine.x < 0.0 ? 1.0 : 0.0;

    vec3 center = (modelViewMatrix * vec4(position, 1.0)).xyz;
    float depth = max(-center.z, 1.0);
    float unitsPerPx = 2.0 * depth / (projectionMatrix[1][1] * uViewportHeight);
    vec3 toEye = normalize(-center);

    if (role == ${ROLE.fill}.0) {
      #ifndef IS_INK
        return;
      #endif
      vKind = 4.0;
      vLine = vec4(0.0);
      vMeasure = vec3(0.0, 0.0, unitsPerPx);
      vec4 drawn = projectionMatrix * vec4(center, 1.0);
      vec4 nearer = projectionMatrix * vec4(center + toEye * min(2.0 + unitsPerPx, depth * 0.5), 1.0);
      gl_Position = drawn.w > 1.0 ? vec4(drawn.xy, nearer.z / nearer.w * drawn.w, drawn.w) : drawn;
      return;
    }

    // Along the stroke and across it, in the plane of the surface or facing the viewer
    bool isOnSurface = dot(aSurface.xyz, aSurface.xyz) > 0.25;
    vec3 normal = isOnSurface ? normalize(mat3(modelViewMatrix) * aSurface.xyz) : toEye;
    vec3 tangent = mat3(modelViewMatrix) * aDirection.xyz;
    if (dot(tangent, tangent) < 0.25) tangent = cross(normal, abs(normal.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0));
    tangent = normalize(tangent);
    vec3 side = cross(tangent, normal);
    if (dot(side, side) < 0.1) side = cross(tangent, toEye);
    if (dot(side, side) < 0.0001) side = cross(tangent, vec3(0.0, 1.0, 0.0));
    side = normalize(side);

    // How long a unit of either is on the screen: 1 face on, less from a flat angle
    vec2 seenTangent = tangent.xy + center.xy / depth * tangent.z;
    vec2 seenSide = side.xy + center.xy / depth * side.z;
    float seenAlong = length(seenTangent);
    vec2 perpendicular = seenAlong > 0.02 ? vec2(-seenTangent.y, seenTangent.x) / seenAlong : normalize(seenSide);
    float across = dot(seenSide, perpendicular);
    float seenAcross = abs(across);
    float lengthen = 1.0 / clamp(seenAlong, MIN_SEEN, 1.0);

    float width = 2.0 * abs(aLine.x);
    float minHalf = 0.5 * min(min(1.0 + 0.25 * width, 5.0), uMaxWidth) * unitsPerPx;
    float faceHalf = clamp(0.5 * width, minHalf, 0.5 * uMaxWidth * unitsPerPx);
    float seenHalf = max(faceHalf * seenAcross, minHalf);
    // Room for the rim and the smoothing
    float margin = (uReach + 1.0) * unitsPerPx;

    float headFace = max(9.0 * faceHalf, 14.0 * unitsPerPx);
    float headLength = min(max(9.0 * faceHalf, 14.0 * unitsPerPx * lengthen), 0.4 * aLine.z);
    vMeasure = vec3(aLine.z > 0.0 ? aLine.z - aLine.y : 1e9, headLength, unitsPerPx);

    // Sideways the corner lies on the ground as far as the width goes, and is moved on the screen for what is missing
    // to the minimum. Doing all of it on the ground would draw corners out into spikes when seen from a flat angle.
    float onGround;
    float seen;
    float forward = 0.0;

    if (role < 2.5) {
      onGround = faceHalf + margin;
      seen = seenHalf + margin;
      vLine = vec4(edge * seen, 0.0, seenHalf, aLine.y);
      if (role > 0.5) {
        float capHalf = max(faceHalf, minHalf * lengthen);
        float reach = capHalf + margin * lengthen;
        forward = role < 1.5 ? -reach : reach;
        vLine.y = reach * seenHalf / capHalf;
      }
    } else if (role < 4.5) {
      vKind = 2.0;
      float headGround = 0.42 * headFace * min(1.0, 0.4 * aLine.z / (headFace * lengthen));
      float headHalf = max(headGround * seenAcross, 1.7 * seenHalf);
      onGround = headGround + 2.0 * margin;
      seen = headHalf + 2.0 * margin;
      forward = role < 3.5 ? 3.0 * margin * lengthen : -headLength - margin * lengthen;
      vLine = vec4(edge * seen, -forward, headHalf, aLine.y);
    } else {
      vKind = 3.0;
      float arm = max(1.1 * width, 7.0 * unitsPerPx);
      float reach = arm + margin;
      float up = role < 5.5 ? 1.0 : -1.0;
      vLine = vec4(edge * reach, up * reach, arm, 0.0);
      center += vec3(edge, up, 0.0) * reach;
      onGround = 0.0;
      seen = 0.0;
    }

    center += tangent * forward;
    vec4 drawn = projectionMatrix * vec4(center + side * edge * onGround, 1.0);
    if (drawn.w > 1.0) {
      float missingPx = max(0.0, seen - onGround * seenAcross) / unitsPerPx;
      vec2 clipPerPx = 2.0 / uViewportHeight * vec2(projectionMatrix[0][0] / projectionMatrix[1][1], 1.0);
      drawn.xy += perpendicular * (across < 0.0 ? -edge : edge) * missingPx * clipPerPx * drawn.w;

      // As deep as the ground is where this ends up, and a little nearer: a wide ribbon would sink into uneven ground
      vec3 ground = center + side * edge * seen / max(seenAcross, MIN_SEEN);
      float nearerBy = min(1.0 + 0.5 * faceHalf / max(seenAcross, 0.25), 24.0) + (vKind == 3.0 ? 6.0 : 0.0);
      vec4 nearer = projectionMatrix * vec4(ground + toEye * min(nearerBy, depth * 0.5), 1.0);
      if (nearer.w > 1.0) drawn.z = nearer.z / nearer.w * drawn.w;
    }
    gl_Position = drawn;
  }
`

const FRAGMENT = /* glsl */ `
  uniform float uReach;
  uniform float uOpacity;
  uniform vec3 uColor;
  uniform float uHasColor;
  ${COMMON}

  const float FILL_OPACITY = 0.2;
  const float DASH = 32.0;
  const float DASH_SHARE = 0.58;

  float slope(float value) {
    return max(length(vec2(dFdx(value), dFdy(value))), 1e-6);
  }

  // A cross of two bars at 45 degrees
  float crossDistance(vec2 p, float arm) {
    p = abs(vec2(p.x + p.y, p.y - p.x)) * 0.7071;
    if (p.y > p.x) p = p.yx;
    return max(p.x - arm, p.y - arm * 0.2);
  }

  void main() {
    if (vKind > 3.5) {
      gl_FragColor = vec4(vColor.rgb, vColor.a * FILL_OPACITY * uOpacity);
      #include <colorspace_fragment>
      return;
    }

    // The distance to the edge of the shape in units, negative inside
    float dist;
    if (vKind < 1.5) {
      dist = length(vec2(vLine.x, max(vLine.y, 0.0))) - vLine.z;
    } else if (vKind < 2.5) {
      vec2 p = vec2(abs(vLine.x), vLine.y);
      vec2 head = vec2(vLine.z, vMeasure.y);
      dist = max((p.x * head.y - p.y * head.x) / length(head), p.y - head.y);
    } else {
      dist = crossDistance(vLine.xy, vLine.z);
    }
    float px = dist / slope(dist);
    float along = vLine.w;
    float alongSlope = slope(along);
    // The stroke ends inside the head, or it would stick out at the tip
    if (vKind < 1.5 && vMeasure.x < vMeasure.y * HEAD_OVERLAP) discard;

    #ifdef IS_DASHED
      bool isDashed = vKind < 1.5;
    #else
      bool isDashed = vKind == 1.0;
    #endif
    float share = 1.0;
    if (isDashed) {
      // Dashes keep a readable length on the screen. Each step is twice the last, so they stay in place.
      float period = DASH * exp2(max(0.0, ceil(log2(12.0 * vMeasure.z / DASH))));
      float dash = (abs(fract(along / period) - 0.5) - 0.5 * DASH_SHARE) * period;
      // Where they run together, as on a stroke going away from the eye, they become a tint
      float blur = smoothstep(0.25, 0.6, alongSlope / period);
      share = mix(1.0, DASH_SHARE, blur);
      px = max(px, mix(dash / alongSlope, -100.0, blur));
    }

    vec3 color = mix(vColor.rgb, uColor, uHasColor);
    #if defined(IS_RIM)
      // Pure black is a shadow and has none; other dark ink gets a light one
      float light = dot(color, vec3(0.2126, 0.7152, 0.0722));
      float alpha = (1.0 - smoothstep(uReach - 0.5, uReach + 0.5, px)) * smoothstep(-0.5, 0.5, px + 1.0);
      alpha *= light == 0.0 ? 0.0 : 1.0;
      color = light < 0.03 ? vec3(1.0) : vec3(0.0);
    #elif defined(IS_GLOW)
      float alpha = 1.0 - smoothstep(0.35 * uReach, uReach, px);
    #else
      float alpha = 1.0 - smoothstep(-0.5, 0.5, px);
    #endif
    alpha *= share * vColor.a * uOpacity;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(color, alpha);
    #include <colorspace_fragment>
  }
`

export const createInkMaterial = (
  pass: InkPass,
  shared: InkUniforms,
  { reach = 0, maxWidth = MAX_WIDTH_PX, opacity = 1, color, isDashed = false, isOverPlayers = false }: InkLook = {}
): THREE.ShaderMaterial => {
  const defines: Record<string, string> = {
    // Two layers of half transparent ink would show as a patch
    HEAD_OVERLAP: pass === 'hidden' ? '1.0' : '0.75',
  }
  if (pass === 'ink' || pass === 'hidden') defines.IS_INK = ''
  if (pass === 'rim') defines.IS_RIM = ''
  if (pass === 'glow') defines.IS_GLOW = ''
  if (isDashed) defines.IS_DASHED = ''

  const isAmongTransparent = pass !== 'hidden' || isOverPlayers

  return new THREE.ShaderMaterial({
    name: `board-${pass}`,
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    defines,
    uniforms: {
      uViewportHeight: shared.uViewportHeight,
      uReach: { value: reach },
      uMaxWidth: { value: maxWidth },
      uOpacity: { value: opacity },
      uColor: { value: new THREE.Color(color ?? '#ffffff') },
      uHasColor: { value: color ? 1 : 0 },
    },
    depthWrite: false,
    depthFunc: pass === 'hidden' ? THREE.GreaterDepth : THREE.LessEqualDepth,
    side: THREE.DoubleSide,
    toneMapped: false,
    // three draws everything that is not `transparent` first. Hidden ink goes there, after the map and before the
    // players, or it would show on the bodies of those who stand in front of it.
    transparent: isAmongTransparent,
    ...(!isAmongTransparent
      ? {
          blending: THREE.CustomBlending,
          blendSrc: THREE.SrcAlphaFactor,
          blendDst: THREE.OneMinusSrcAlphaFactor,
        }
      : {}),
  })
}
