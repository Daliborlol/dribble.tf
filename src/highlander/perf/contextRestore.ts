// A lost WebGL context (GPU reset, sleep, a phone that evicts a background tab) comes back empty. three uploads what it
// draws again by itself; what is left are results that live on the GPU only.

import { useEffect, useState } from 'react'
import { useThree } from '@react-three/fiber'

/** How often the canvas got its WebGL context back: a key or a dependency for whatever has to be made again then. */
export function useContextRestores(): number {
  const canvas = useThree(state => state.gl.domElement)
  const [restores, setRestores] = useState(0)
  useEffect(() => {
    const onRestored = () => setRestores(n => n + 1)
    canvas.addEventListener('webglcontextrestored', onRestored)
    return () => canvas.removeEventListener('webglcontextrestored', onRestored)
  }, [canvas])
  return restores
}
