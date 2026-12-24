import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { useThree } from '@react-three/fiber'

import { getMapSkyboxUrls } from '@utils/game'
import { useContextRestores } from '@highlander/perf/contextRestore'

export interface SkyboxProps {
  map: string
  /** The sky always lights the models (scene.environment); this only draws it behind the map. */
  showBackground: boolean
}

export const Skybox = (props: SkyboxProps) => {
  const { scene, gl } = useThree()
  const { showBackground } = props
  // The environment is drawn once and lives on the GPU only
  const restores = useContextRestores()
  const textureRef = useRef<THREE.CubeTexture | null>(null)
  const showBackgroundRef = useRef(showBackground)
  showBackgroundRef.current = showBackground

  useEffect(() => {
    let skyboxTexture: THREE.CubeTexture | null = null
    let environmentTarget: THREE.WebGLRenderTarget | null = null
    let pmrem: THREE.PMREMGenerator | null = null
    let cancelled = false

    const loadCubeFaceImages = (urls: string[]) => {
      const imageLoader = new THREE.ImageLoader()
      imageLoader.setCrossOrigin('anonymous')

      return Promise.all(
        urls.map(
          url =>
            new Promise<HTMLImageElement>((resolve, reject) => {
              imageLoader.load(url, image => resolve(image as HTMLImageElement), undefined, reject)
            })
        )
      )
    }

    const pickTargetFaceSize = (images: HTMLImageElement[]) => {
      let size = 0
      for (const image of images) {
        const width = image.naturalWidth || image.width || 0
        const height = image.naturalHeight || image.height || 0
        size = Math.max(size, width, height)
      }
      return size
    }

    const normalizeCubeFace = (image: HTMLImageElement, size: number) => {
      const canvas = document.createElement('canvas')
      canvas.width = size
      canvas.height = size

      const context = canvas.getContext('2d')
      if (context) {
        context.imageSmoothingEnabled = true
        context.imageSmoothingQuality = 'high'
        context.clearRect(0, 0, size, size)
        context.drawImage(image, 0, 0, size, size)
      }

      return canvas
    }

    const loadSkybox = async () => {
      try {
        const mapSkyboxFileUrls = getMapSkyboxUrls(props.map)

        if (!mapSkyboxFileUrls) {
          console.warn(`Failed to load skybox for map ${props.map}`)
          return
        }

        const urls = [
          mapSkyboxFileUrls.lf,
          mapSkyboxFileUrls.rt,
          mapSkyboxFileUrls.bk,
          mapSkyboxFileUrls.ft,
          mapSkyboxFileUrls.up,
          mapSkyboxFileUrls.dn,
        ]

        const images = await loadCubeFaceImages(urls)
        if (cancelled) return

        if (images.length !== 6) {
          console.warn(
            `[Skybox] Invalid cubemap faces for ${props.map}: expected 6, got ${images.length}`
          )
          return
        }

        const targetSize = pickTargetFaceSize(images)
        if (targetSize <= 0) {
          console.warn(`[Skybox] Invalid cubemap dimensions for ${props.map}`)
          return
        }

        const sizes = images.map(img => ({
          width: img.naturalWidth || img.width || 0,
          height: img.naturalHeight || img.height || 0,
        }))
        const hasMixedDimensions = sizes.some(
          s => s.width !== targetSize || s.height !== targetSize
        )
        if (hasMixedDimensions) {
          console.warn(`[Skybox] Normalizing cubemap face sizes for ${props.map}`, {
            targetSize,
            sizes,
          })
        }

        const normalizedFaces = images.map(image => normalizeCubeFace(image, targetSize))

        skyboxTexture = new THREE.CubeTexture(normalizedFaces)
        skyboxTexture.colorSpace = THREE.SRGBColorSpace
        skyboxTexture.generateMipmaps = false
        skyboxTexture.minFilter = THREE.LinearFilter
        skyboxTexture.magFilter = THREE.LinearFilter
        skyboxTexture.needsUpdate = true

        if (cancelled) {
          skyboxTexture.dispose()
          return
        }

        textureRef.current = skyboxTexture
        scene.background = showBackgroundRef.current ? skyboxTexture : null

        // A context lost again right after a restore makes the generator throw halfway, and the renderer would go on
        // drawing into its target: always put the old one back, and leave the environment to the restore that comes.
        if (gl.getContext().isContextLost()) return
        const target = gl.getRenderTarget()
        const autoClear = gl.autoClear
        // The target is what has to be disposed later: disposing its texture frees nothing. The generator holds a
        // second target of the same size (24 to 96 MB), so it goes right away.
        pmrem = new THREE.PMREMGenerator(gl)
        try {
          environmentTarget = pmrem.fromCubemap(skyboxTexture)
        } finally {
          gl.setRenderTarget(target)
          gl.autoClear = autoClear
        }
        scene.environment = environmentTarget.texture
        pmrem.dispose()
        pmrem = null
      } catch (error) {
        console.warn(`Failed to load skybox for map ${props.map}`)
        console.error(error)
      }
    }

    loadSkybox()

    return () => {
      cancelled = true

      textureRef.current = null
      scene.background = null
      scene.environment = null

      if (environmentTarget) environmentTarget.dispose()
      if (skyboxTexture) skyboxTexture.dispose()
      if (pmrem) pmrem.dispose()
    }
  }, [props.map, scene, gl, restores])

  useEffect(() => {
    scene.background = showBackground ? textureRef.current : null
  }, [showBackground, scene])

  return null
}
