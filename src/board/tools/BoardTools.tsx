import { useEffect, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'

import { registerHlProbe } from '@highlander/debug'

import { useMapPicking } from '../pick'
import { ToolController } from './controller'
import { setToolbox } from './toolbox'

/** Before the drawing layer, which then shows a stroke in the same frame, and after the cameras of the POV. */
const FRAME_ORDER = -0.5

let current: ToolController | null = null

/** The pointer on the map: draws, erases, selects, points. Mounted inside the canvas while the tools are in use. */
export const BoardTools = () => {
  const canvas = useThree(state => state.gl.domElement)
  const [tools, setTools] = useState<ToolController | null>(null)
  useMapPicking()

  useEffect(() => {
    const created = new ToolController(canvas)
    current = created
    setToolbox(created)
    setTools(created)
    return () => {
      current = null
      setToolbox(null)
      created.dispose()
    }
  }, [canvas])

  useFrame((state, delta) => tools?.update(state, delta), FRAME_ORDER)

  return tools && <primitive object={tools.marks.group} />
}

export default BoardTools

registerHlProbe('board.tools', () => current?.describe() ?? { press: null, ready: false })
registerHlProbe('board.spot', (x: number, y: number, within?: number) => current?.spotAt(x, y, within) ?? null)
