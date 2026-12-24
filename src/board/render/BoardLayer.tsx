import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useState } from 'react'

import { warmUpObject } from '@pack/loaders'

import { BoardPicture } from './boardPicture'

/** The drawings on the map, with the strokes in progress, the pings and the lasers of everyone. */
const BoardLayer = () => {
  const gl = useThree(state => state.gl)
  const scene = useThree(state => state.scene)
  const camera = useThree(state => state.camera)
  const [picture, setPicture] = useState<BoardPicture | null>(null)

  useEffect(() => {
    const created = new BoardPicture(scene)
    // A shader that is compiled with the first stroke stops the picture just then
    void warmUpObject(gl, created.createSample(), camera, scene)
    setPicture(created)
    return () => created.dispose()
  }, [gl, scene]) // eslint-disable-line react-hooks/exhaustive-deps

  useFrame((state, delta) => picture?.update(state, delta))

  return picture && <primitive object={picture.group} />
}

export default BoardLayer
