import { useEffect, useLayoutEffect, useMemo, useRef, type MutableRefObject } from 'react'

import * as THREE from 'three'
import { useFrame, useLoader, useThree } from '@react-three/fiber'

import classIconsAtlasUrl from '@assets/class_icons_64.png'
import { useStore, getState, useInstance } from '@zus/store'
import {
  addStickerAction,
  cancelStickerDragAction,
  moveStickerAction,
  selectStickerAction,
  startStickerDragAction,
} from '@zus/actions'
import { isCutAway } from '@board/cutState'
import { canChange } from '@board/edit'
import { momentOpacity } from '@board/moments'
import { markOpacity } from '@board/render/marks'
import { boardMapOf, sceneToSource, sourceToScene } from '@board/scene'
import { getActiveTool, useBoard } from '@board/store'
import type { Moment, Point, StickerContent, StickerElement } from '@live/shared/board'
import {
  STICKER_CLASS_IDS,
  STICKER_SYMBOL_COLORS,
  STICKER_TEAM_COLORS,
} from '@constants/stickers'
import { CLASS_ORDER_MAP } from '@constants/mappings'
import { StickerSymbol, StickerTeam } from '@constants/types'
import { useIsMobile } from '@utils/hooks'
import { isDrawnUnder } from '@utils/raycast'

const STICKER_GROUP_NAME = 'stickers'
/** Above the drawings on the map, below texts and name tags (src/board/render). */
const STICKER_RENDER_ORDER = 31
const STICKER_MARKER_NAME = 'sticker-marker'
const IS_FIXED_SIZE = true
const STICKER_FIXED_SCREEN_SIZE_PX = 45
const STICKER_MARKER_SIZE_MIN = 60
const STICKER_MARKER_SIZE_MAX = 100
const STICKER_MARKER_SIZE_FACTOR = 0.045
const STICKER_WORLD_OFFSET = 4
const STICKER_DRAG_COMMIT_DISTANCE_PX = 10
const STICKER_RING_ANIMATION_SPEED = 12
const STICKER_RING_SCALE_MIN = 1.1
const STICKER_RING_SCALE_MAX = 1.45

type SceneStickerProps = {
  stickerId?: string
  /** In Source units, like the group all stickers are in */
  position: Point
  moment?: Moment
  texture?: THREE.Texture
  selected?: boolean
  preview?: boolean
  dragged?: boolean
  ringTexture: THREE.Texture
  dragPreviewPositionRef: MutableRefObject<THREE.Vector3 | null>
}

/** Drops the atlas from the loader's cache, a failed one included: the next mount asks for it again. */
export const clearStickerAtlas = () => useLoader.clear(THREE.TextureLoader, classIconsAtlasUrl)

/** While the atlas loads, or when it failed. Nothing here can end a drag from the palette, and one that stays open
 * holds the camera. */
export const StickersFallback = () => {
  const dragging = useStore(state => state.drawing.stickerDrag.active)
  useEffect(() => {
    if (dragging) cancelStickerDragAction()
  }, [dragging])
  return null
}

const NO_POSITION: Point = [0, 0, 0]

/** The stickers of the board (src/board): placed from the palette, dragged and selected with the mouse. */
export const Stickers = () => {
  const { camera, gl, scene } = useThree()
  const isMobile = useIsMobile()

  const map = useStore(state => state.scene.map)
  const origin = useStore(state => state.scene.bounds.min)
  const elements = useBoard(state => state.elements)
  const stickers = useMemo(() => {
    const boardMap = boardMapOf(map)
    return [...elements.values()].filter(
      (element): element is StickerElement => element.kind === 'sticker' && element.map === boardMap
    )
  }, [elements, map])
  const stickerDrag = useStore(state => state.drawing.stickerDrag)
  const selectedId = useBoard(state => state.selectedId)

  // Moves with the scene's origin only, so its matrix need not be composed every frame
  const groupRef = useRef<THREE.Group>(null)
  useLayoutEffect(() => {
    groupRef.current?.position.copy(origin).negate()
    groupRef.current?.updateMatrix()
  }, [origin])

  const classIconsAtlas = useLoader(THREE.TextureLoader, classIconsAtlasUrl)
  const stickerTextures = useMemo(
    () => createStickerTextureMap(classIconsAtlas.image as HTMLImageElement),
    [classIconsAtlas.image]
  )
  const ringTexture = useMemo(() => createStickerRingTexture(), [])
  // The canvas textures are this component's own: freed when replaced and on unmount.
  useEffect(() => () => Object.values(stickerTextures).forEach(texture => texture.dispose()), [stickerTextures])
  useEffect(() => () => ringTexture.dispose(), [ringTexture])
  const dragCursorRef = useRef<{ screenX: number; screenY: number } | null>(null)
  const dragPreviewPositionRef = useRef<THREE.Vector3 | null>(null)
  const dragPlaneRef = useRef<THREE.Plane | null>(null)
  const dragRaycasterRef = useRef(new THREE.Raycaster())
  const dragPointerRef = useRef(new THREE.Vector2())
  const dragPlaneNormalRef = useRef(new THREE.Vector3())
  const dragPlaneAnchorRef = useRef(new THREE.Vector3())
  const dragPlaneIntersectionRef = useRef(new THREE.Vector3())

  // Phones show the stickers of a saved or shared setup, but cannot place or move any. isMobile changes when a phone
  // is turned or a window resized, so nothing here may return before the last hook.
  const interactionEnabled = !isMobile

  // The window became phone-sized in the middle of a drag
  useEffect(() => {
    if (!interactionEnabled && stickerDrag.active) cancelStickerDragAction()
  }, [interactionEnabled, stickerDrag.active])

  useEffect(() => {
    if (!interactionEnabled || stickerDrag.active) return

    const handlePointerDownCapture = (event: PointerEvent) => {
      if (event.button !== 0) return
      // In flight the hidden cursor stays where it was; a sticker there is not what was clicked
      if (document.pointerLockElement) return
      // Buttons that act on the selected sticker must find it still selected
      if (event.target !== gl.domElement) return
      // The press belongs to the tool
      if (getActiveTool()) return

      const stickerId = getStickerIdFromScreen({
        camera,
        domElement: gl.domElement,
        scene,
        screenX: event.clientX,
        screenY: event.clientY,
      })

      if (!stickerId) {
        const { elements, selectedId } = useBoard.getState()
        if (selectedId && elements.get(selectedId)?.kind === 'sticker') selectStickerAction()
        return
      }

      disableRtsControls()

      event.preventDefault()
      event.stopImmediatePropagation()

      selectStickerAction(stickerId)
      startStickerDragAction({
        kind: 'move',
        stickerId,
        screenX: event.clientX,
        screenY: event.clientY,
      })
    }

    window.addEventListener('pointerdown', handlePointerDownCapture, true)

    return () => {
      window.removeEventListener('pointerdown', handlePointerDownCapture, true)
    }
  }, [camera, gl, interactionEnabled, scene, stickerDrag.active])

  useEffect(() => {
    if (!interactionEnabled || !stickerDrag.active) return

    disableRtsControls()

    // Unless the pointer has moved since the press
    dragCursorRef.current ??= {
      screenX: stickerDrag.screenX,
      screenY: stickerDrag.screenY,
    }

    if (stickerDrag.kind === 'move' && stickerDrag.stickerId) {
      // Not a dependency of this effect: what others change on the board meanwhile must not start the drag again
      const draggedSticker = useBoard.getState().elements.get(stickerDrag.stickerId)

      if (draggedSticker?.kind === 'sticker') {
        dragPreviewPositionRef.current = new THREE.Vector3(...draggedSticker.position)
        initializeDragPlane(
          camera,
          sourceToScene(draggedSticker.position),
          dragPlaneRef,
          dragPlaneNormalRef,
          dragPlaneAnchorRef
        )
      }
    } else {
      dragPreviewPositionRef.current = null
      dragPlaneRef.current = null
    }

    return () => {
      dragCursorRef.current = null
      dragPreviewPositionRef.current = null
      dragPlaneRef.current = null
    }
  }, [
    camera,
    interactionEnabled,
    stickerDrag.active,
    stickerDrag.kind,
    stickerDrag.screenX,
    stickerDrag.screenY,
    stickerDrag.stickerId,
  ])

  // There all the time: a quick click is over before an effect of its press could listen for the release
  useEffect(() => {
    if (!interactionEnabled) return

    const handlePointerMove = (event: PointerEvent) => {
      if (!getState().drawing.stickerDrag.active) return
      dragCursorRef.current = {
        screenX: event.clientX,
        screenY: event.clientY,
      }
    }

    const handlePointerUp = () => {
      const currentDrag = getState().drawing.stickerDrag
      if (!currentDrag.active) return
      const currentCursor = dragCursorRef.current
      const hasCommittedDrag =
        currentCursor &&
        hasExceededStickerDragThreshold(
          currentDrag.screenX,
          currentDrag.screenY,
          currentCursor.screenX,
          currentCursor.screenY
        )

      if (!hasCommittedDrag) {
        cancelStickerDragAction()
        return
      }

      const currentHit = getSurfaceHitFromScreen({
        camera,
        domElement: gl.domElement,
        scene,
        screenX: currentCursor.screenX,
        screenY: currentCursor.screenY,
        raycaster: dragRaycasterRef.current,
        pointer: dragPointerRef.current,
      })

      if (currentHit) {
        const position = sceneToSource(currentHit)
        if (currentDrag.kind === 'create' && currentDrag.sticker) {
          addStickerAction(currentDrag.sticker, position)
        }

        if (currentDrag.kind === 'move' && currentDrag.stickerId) {
          moveStickerAction(currentDrag.stickerId, position)
        }
      }

      cancelStickerDragAction()
    }

    const handlePointerCancel = () => {
      if (getState().drawing.stickerDrag.active) cancelStickerDragAction()
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerCancel)

    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerCancel)
    }
  }, [camera, gl, interactionEnabled, scene])

  useFrame(() => {
    if (!interactionEnabled || !stickerDrag.active || !dragCursorRef.current) return

    const { screenX, screenY } = dragCursorRef.current
    const hasCommittedDrag = hasExceededStickerDragThreshold(
      stickerDrag.screenX,
      stickerDrag.screenY,
      screenX,
      screenY
    )

    if (!hasCommittedDrag) return

    const raycasterReady = setRaycasterFromScreen({
      camera,
      domElement: gl.domElement,
      screenX,
      screenY,
      raycaster: dragRaycasterRef.current,
      pointer: dragPointerRef.current,
    })

    if (!raycasterReady) return

    if (!dragPlaneRef.current) {
      const initialHit = getSurfaceHitFromScreen({
        camera,
        domElement: gl.domElement,
        scene,
        screenX,
        screenY,
        raycaster: dragRaycasterRef.current,
        pointer: dragPointerRef.current,
      })

      if (!initialHit) return

      initializeDragPlane(
        camera,
        initialHit,
        dragPlaneRef,
        dragPlaneNormalRef,
        dragPlaneAnchorRef
      )
    }

    if (!dragPlaneRef.current) return

    const intersection = dragRaycasterRef.current.ray.intersectPlane(
      dragPlaneRef.current,
      dragPlaneIntersectionRef.current
    )

    if (!intersection) return

    dragPreviewPositionRef.current ??= new THREE.Vector3()
    dragPreviewPositionRef.current.copy(intersection).add(getState().scene.bounds.min)
  })

  const previewTexture = stickerDrag.sticker
    ? stickerTextures[getStickerTextureKey(stickerDrag.sticker)]
    : undefined

  return (
    <group ref={groupRef} name={STICKER_GROUP_NAME} matrixAutoUpdate={false}>
      {stickers.map(({ id, sticker, position, moment }) => (
        <SceneSticker
          key={id}
          stickerId={id}
          texture={stickerTextures[getStickerTextureKey(sticker)]}
          position={position}
          moment={moment}
          selected={selectedId === id}
          dragged={
            stickerDrag.active && stickerDrag.kind === 'move' && stickerDrag.stickerId === id
          }
          ringTexture={ringTexture}
          dragPreviewPositionRef={dragPreviewPositionRef}
        />
      ))}

      {interactionEnabled && stickerDrag.active && stickerDrag.kind === 'create' ? (
        <SceneSticker
          texture={previewTexture}
          position={NO_POSITION}
          preview
          ringTexture={ringTexture}
          dragPreviewPositionRef={dragPreviewPositionRef}
        />
      ) : null}
    </group>
  )
}

const SceneSticker = ({
  stickerId,
  position,
  moment,
  texture,
  selected = false,
  preview = false,
  dragged = false,
  ringTexture,
  dragPreviewPositionRef,
}: SceneStickerProps) => {
  const viewportHeight = useThree(state => state.size.height)
  const groupRef = useRef<THREE.Group>(null)
  const markerMaterialRef = useRef<THREE.SpriteMaterial>(null)
  const ringMaterialRef = useRef<THREE.SpriteMaterial>(null)
  const hitMaterialRef = useRef<THREE.SpriteMaterial>(null)
  const markerSpriteRef = useRef<THREE.Sprite>(null)
  const ringSpriteRef = useRef<THREE.Sprite>(null)
  const hitSpriteRef = useRef<THREE.Sprite>(null)
  const cameraPositionRef = useRef(new THREE.Vector3())
  const stickerPositionRef = useRef(new THREE.Vector3())
  const basePositionRef = useRef(new THREE.Vector3(...position))
  const targetPositionRef = useRef(new THREE.Vector3(...position))
  const ringSelectionProgressRef = useRef(selected ? 1 : 0)

  // The JSX sprite materials stay the same objects while mounted; r3f's own dispose of them never runs here
  useEffect(() => {
    const materials = [markerMaterialRef.current, ringMaterialRef.current, hitMaterialRef.current]
    return () => materials.forEach(material => material?.dispose())
  }, [])

  useEffect(() => {
    basePositionRef.current.set(position[0], position[1], position[2])
    targetPositionRef.current.set(position[0], position[1], position[2])

    if (!dragged && groupRef.current) {
      groupRef.current.position.copy(basePositionRef.current)
    }
  }, [dragged, position])

  useEffect(() => {
    if (markerMaterialRef.current) {
      markerMaterialRef.current.map = texture ?? null
      markerMaterialRef.current.needsUpdate = true
    }
  }, [texture])

  useFrame(({ camera }, delta) => {
    if (
      !groupRef.current ||
      !markerMaterialRef.current ||
      !ringMaterialRef.current ||
      !hitMaterialRef.current ||
      !markerSpriteRef.current ||
      !ringSpriteRef.current ||
      !hitSpriteRef.current ||
      !texture
    ) {
      return
    }

    const dragPosition = dragPreviewPositionRef.current
    // One in the hand shows even when its moment passes
    const shown = (dragged ? 1 : momentOpacity(moment)) * (stickerId ? markOpacity(stickerId) : 1)

    if ((dragged || preview) && dragPosition) {
      targetPositionRef.current.copy(dragPosition)
      groupRef.current.visible = true
      groupRef.current.position.copy(targetPositionRef.current)
    } else if (preview) {
      groupRef.current.visible = false
    } else {
      groupRef.current.visible = shown > 0
    }
    if (!groupRef.current.visible) return

    camera.getWorldPosition(cameraPositionRef.current)
    groupRef.current.getWorldPosition(stickerPositionRef.current)

    const distance = cameraPositionRef.current.distanceTo(stickerPositionRef.current)
    const markerSize = IS_FIXED_SIZE
      ? getWorldSpaceSizeForScreenPixels(
          camera,
          viewportHeight,
          STICKER_FIXED_SCREEN_SIZE_PX,
          distance
        )
      : THREE.MathUtils.clamp(
          distance * STICKER_MARKER_SIZE_FACTOR,
          STICKER_MARKER_SIZE_MIN,
          STICKER_MARKER_SIZE_MAX
        )

    markerSpriteRef.current.scale.set(markerSize, markerSize, 1)
    hitSpriteRef.current.scale.set(markerSize * 1.35, markerSize * 1.35, 1)

    ringSelectionProgressRef.current = THREE.MathUtils.damp(
      ringSelectionProgressRef.current,
      selected ? 1 : 0,
      STICKER_RING_ANIMATION_SPEED,
      delta
    )

    const ringScaleMultiplier = THREE.MathUtils.lerp(
      STICKER_RING_SCALE_MIN,
      STICKER_RING_SCALE_MAX,
      ringSelectionProgressRef.current
    )
    ringSpriteRef.current.scale.set(
      markerSize * ringScaleMultiplier,
      markerSize * ringScaleMultiplier,
      1
    )

    if (preview) {
      markerMaterialRef.current.opacity = 0.9
      ringMaterialRef.current.opacity = 0
      hitMaterialRef.current.opacity = 0
      return
    }

    markerMaterialRef.current.opacity = shown
    ringMaterialRef.current.opacity = ringSelectionProgressRef.current * shown
    hitMaterialRef.current.opacity = 0.001
  })

  return (
    <group ref={groupRef} userData={{ stickerId }}>
      <sprite renderOrder={STICKER_RENDER_ORDER} ref={hitSpriteRef} name="sticker-hit-area" userData={{ stickerId }}>
        <spriteMaterial
          ref={hitMaterialRef}
          map={texture ?? null}
          color="#ffffff"
          transparent
          depthTest={false}
          depthWrite={false}
          opacity={0.001}
        />
      </sprite>

      <sprite renderOrder={STICKER_RENDER_ORDER} ref={ringSpriteRef} name="sticker-ring" userData={{ stickerId }}>
        <spriteMaterial
          ref={ringMaterialRef}
          map={ringTexture}
          color="#FFC800"
          transparent
          depthTest={false}
          depthWrite={false}
          opacity={selected ? 1 : 0}
        />
      </sprite>

      <sprite renderOrder={STICKER_RENDER_ORDER} ref={markerSpriteRef} name={STICKER_MARKER_NAME} userData={{ stickerId }}>
        <spriteMaterial
          ref={markerMaterialRef}
          map={texture ?? null}
          color="#ffffff"
          transparent
          depthTest={false}
          depthWrite={false}
          opacity={preview ? 0.9 : 1}
        />
      </sprite>
    </group>
  )
}

function createStickerTextureMap(image: HTMLImageElement): Record<string, THREE.Texture> {
  const textures: Record<string, THREE.Texture> = {}
  const sliceSize = image.width

  STICKER_CLASS_IDS.forEach(classId => {
    const classIndex = CLASS_ORDER_MAP[classId]

    ;(['red', 'blue'] as StickerTeam[]).forEach(team => {
      const canvas = document.createElement('canvas')
      canvas.width = 128
      canvas.height = 128

      const context = canvas.getContext('2d')
      if (!context) return

      context.clearRect(0, 0, canvas.width, canvas.height)
      context.translate(64, 64)

      context.beginPath()
      context.arc(0, 0, 56, 0, Math.PI * 2)
      context.fillStyle = STICKER_TEAM_COLORS[team]
      context.fill()

      context.beginPath()
      context.arc(0, 0, 56, 0, Math.PI * 2)
      context.strokeStyle = '#ffffff'
      context.lineWidth = 10
      context.stroke()

      context.beginPath()
      context.arc(0, 0, 48, 0, Math.PI * 2)
      context.fillStyle = 'rgba(15, 18, 24, 0.12)'
      context.fill()

      context.save()
      context.beginPath()
      context.arc(0, 0, 47, 0, Math.PI * 2)
      context.clip()
      context.drawImage(image, 0, classIndex * sliceSize, sliceSize, sliceSize, -38, -38, 76, 76)
      context.restore()

      const texture = new THREE.CanvasTexture(canvas)
      texture.colorSpace = THREE.SRGBColorSpace
      texture.needsUpdate = true
      textures[getStickerTextureKey({ kind: 'class', classId, team })] = texture
    })
  })

  textures[
    getStickerTextureKey({ kind: 'symbol', symbol: StickerSymbol.A })
  ] = createSymbolStickerTexture({
    backgroundColor: STICKER_SYMBOL_COLORS[StickerSymbol.A],
    drawSymbol: context => {
      drawSymbolText(context, 'A')
    },
  })

  textures[
    getStickerTextureKey({ kind: 'symbol', symbol: StickerSymbol.B })
  ] = createSymbolStickerTexture({
    backgroundColor: STICKER_SYMBOL_COLORS[StickerSymbol.B],
    drawSymbol: context => {
      drawSymbolText(context, 'B')
    },
  })

  textures[
    getStickerTextureKey({ kind: 'symbol', symbol: StickerSymbol.C })
  ] = createSymbolStickerTexture({
    backgroundColor: STICKER_SYMBOL_COLORS[StickerSymbol.C],
    drawSymbol: context => {
      drawSymbolText(context, 'C')
    },
  })

  textures[
    getStickerTextureKey({ kind: 'symbol', symbol: StickerSymbol.GREEN_TICK })
  ] = createSymbolStickerTexture({
    backgroundColor: STICKER_SYMBOL_COLORS[StickerSymbol.GREEN_TICK],
    drawSymbol: context => {
      context.strokeStyle = '#ffffff'
      context.lineCap = 'round'
      context.lineJoin = 'round'
      context.lineWidth = 14
      context.beginPath()
      context.moveTo(-24, 2)
      context.lineTo(-6, 22)
      context.lineTo(28, -18)
      context.stroke()
    },
  })

  textures[
    getStickerTextureKey({ kind: 'symbol', symbol: StickerSymbol.RED_X })
  ] = createSymbolStickerTexture({
    backgroundColor: STICKER_SYMBOL_COLORS[StickerSymbol.RED_X],
    drawSymbol: context => {
      context.strokeStyle = '#ffffff'
      context.lineCap = 'round'
      context.lineJoin = 'round'
      context.lineWidth = 14
      context.beginPath()
      context.moveTo(-24, -24)
      context.lineTo(24, 24)
      context.moveTo(24, -24)
      context.lineTo(-24, 24)
      context.stroke()
    },
  })

  return textures
}

function createSymbolStickerTexture({
  backgroundColor,
  drawSymbol,
}: {
  backgroundColor: string
  drawSymbol: (context: CanvasRenderingContext2D) => void
}): THREE.Texture {
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 128

  const context = canvas.getContext('2d')
  if (!context) return new THREE.Texture()

  context.clearRect(0, 0, canvas.width, canvas.height)
  context.translate(64, 64)

  context.beginPath()
  context.arc(0, 0, 56, 0, Math.PI * 2)
  context.fillStyle = backgroundColor
  context.fill()

  context.beginPath()
  context.arc(0, 0, 56, 0, Math.PI * 2)
  context.strokeStyle = '#ffffff'
  context.lineWidth = 10
  context.stroke()

  context.beginPath()
  context.arc(0, 0, 48, 0, Math.PI * 2)
  context.fillStyle = 'rgba(15, 18, 24, 0.12)'
  context.fill()

  drawSymbol(context)

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.needsUpdate = true
  return texture
}

function drawSymbolText(context: CanvasRenderingContext2D, value: string) {
  context.fillStyle = '#ffffff'
  context.font = '700 58px Arial'
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.fillText(value, 0, 4)
}

function createStickerRingTexture(): THREE.Texture {
  const canvas = document.createElement('canvas')
  canvas.width = 128
  canvas.height = 128

  const context = canvas.getContext('2d')
  if (!context) return new THREE.Texture()

  context.clearRect(0, 0, canvas.width, canvas.height)
  context.translate(64, 64)
  context.beginPath()
  context.arc(0, 0, 56, 0, Math.PI * 2)
  context.strokeStyle = '#ffffff'
  context.lineWidth = 10
  context.stroke()

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.needsUpdate = true
  return texture
}

function getStickerTextureKey(sticker: StickerContent): string {
  if (sticker.kind === 'class') {
    return `${sticker.team}-${sticker.classId}`
  }

  return sticker.symbol
}

function getSurfaceHitFromScreen({
  camera,
  domElement,
  scene,
  screenX,
  screenY,
  raycaster,
  pointer,
}: {
  camera: THREE.Camera
  domElement: HTMLCanvasElement
  scene: THREE.Scene
  screenX: number
  screenY: number
  raycaster?: THREE.Raycaster
  pointer?: THREE.Vector2
}): THREE.Vector3 | null {
  const rect = domElement.getBoundingClientRect()
  if (screenX < rect.left || screenX > rect.right || screenY < rect.top || screenY > rect.bottom) {
    return null
  }

  const world = scene.getObjectByName('world')
  if (!world) return null

  const nextPointer = pointer ?? new THREE.Vector2()
  nextPointer.set(
    ((screenX - rect.left) / rect.width) * 2 - 1,
    -((screenY - rect.top) / rect.height) * 2 + 1
  )

  const nextRaycaster = raycaster ?? new THREE.Raycaster()
  nextRaycaster.setFromCamera(nextPointer, camera)

  const intersections = nextRaycaster.intersectObject(world, true)
  const intersection = intersections.find(
    ({ object, point }) => isDrawnUnder(object, world) && !isCutAway(point)
  )

  if (!intersection) return null

  const point = intersection.point.clone()
  if (intersection.face) {
    const worldNormal = intersection.face.normal
      .clone()
      .transformDirection(intersection.object.matrixWorld)
      .normalize()
    point.addScaledVector(worldNormal, STICKER_WORLD_OFFSET)
  }

  return point
}

function initializeDragPlane(
  camera: THREE.Camera,
  anchor: THREE.Vector3,
  planeRef: MutableRefObject<THREE.Plane | null>,
  normalRef: MutableRefObject<THREE.Vector3>,
  anchorRef: MutableRefObject<THREE.Vector3>
) {
  camera.getWorldDirection(normalRef.current)
  anchorRef.current.copy(anchor)
  planeRef.current = new THREE.Plane().setFromNormalAndCoplanarPoint(
    normalRef.current,
    anchorRef.current
  )
}

function setRaycasterFromScreen({
  camera,
  domElement,
  screenX,
  screenY,
  raycaster,
  pointer,
}: {
  camera: THREE.Camera
  domElement: HTMLCanvasElement
  screenX: number
  screenY: number
  raycaster: THREE.Raycaster
  pointer: THREE.Vector2
}): boolean {
  const rect = domElement.getBoundingClientRect()
  if (screenX < rect.left || screenX > rect.right || screenY < rect.top || screenY > rect.bottom) {
    return false
  }

  pointer.set(
    ((screenX - rect.left) / rect.width) * 2 - 1,
    -((screenY - rect.top) / rect.height) * 2 + 1
  )
  raycaster.setFromCamera(pointer, camera)

  return true
}

function getStickerIdFromScreen({
  camera,
  domElement,
  scene,
  screenX,
  screenY,
}: {
  camera: THREE.Camera
  domElement: HTMLCanvasElement
  scene: THREE.Scene
  screenX: number
  screenY: number
}): string | null {
  const rect = domElement.getBoundingClientRect()
  if (screenX < rect.left || screenX > rect.right || screenY < rect.top || screenY > rect.bottom) {
    return null
  }

  const stickerGroup = scene.getObjectByName(STICKER_GROUP_NAME)
  if (!stickerGroup) return null

  const pointer = new THREE.Vector2(
    ((screenX - rect.left) / rect.width) * 2 - 1,
    -((screenY - rect.top) / rect.height) * 2 + 1
  )

  const raycaster = new THREE.Raycaster()
  raycaster.setFromCamera(pointer, camera)

  // What a pin hides or someone else has put there lets the press through to what is behind it
  const { elements } = useBoard.getState()
  for (const { object } of raycaster.intersectObject(stickerGroup, true)) {
    const element = elements.get(resolveStickerId(object) ?? '')
    if (element && canChange(element) && isDrawnUnder(object, stickerGroup)) return element.id
  }
  return null
}

function resolveStickerId(object: THREE.Object3D): string | undefined {
  if (typeof object.userData.stickerId === 'string') return object.userData.stickerId
  if (typeof object.parent?.userData.stickerId === 'string') return object.parent.userData.stickerId
  return undefined
}

function hasExceededStickerDragThreshold(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number
): boolean {
  return Math.hypot(currentX - startX, currentY - startY) >= STICKER_DRAG_COMMIT_DISTANCE_PX
}

function getWorldSpaceSizeForScreenPixels(
  camera: THREE.Camera,
  viewportHeight: number,
  pixelSize: number,
  distance: number
): number {
  const safeViewportHeight = Math.max(viewportHeight, 1)

  if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
    const perspectiveCamera = camera as THREE.PerspectiveCamera
    const verticalFov = THREE.MathUtils.degToRad(perspectiveCamera.fov)
    return ((2 * Math.tan(verticalFov / 2) * distance) / safeViewportHeight) * pixelSize
  }

  if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
    const orthographicCamera = camera as THREE.OrthographicCamera
    return (
      ((orthographicCamera.top - orthographicCamera.bottom) /
        orthographicCamera.zoom /
        safeViewportHeight) *
      pixelSize
    )
  }

  return pixelSize
}

/** Not the spectator camera: its `enabled` says that it holds the mouse, which only its disable() gives back. */
function disableRtsControls() {
  const { controls } = useInstance.getState().threeScene as any
  if (controls?.name === 'rts') controls.enabled = false
}
