import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useState } from 'react'

import { warmUpObject } from '@pack/loaders'

import { PeoplePicture } from './peoplePicture'

/** The other people of the session on the map: where they point, where their cameras are and who draws where. */
const LivePeople = () => {
  const gl = useThree(state => state.gl)
  const scene = useThree(state => state.scene)
  const camera = useThree(state => state.camera)
  const [picture, setPicture] = useState<PeoplePicture | null>(null)

  useEffect(() => {
    const created = new PeoplePicture()
    void warmUpObject(gl, created.createSample(), camera, scene)
    setPicture(created)
    return () => created.dispose()
  }, [gl, scene]) // eslint-disable-line react-hooks/exhaustive-deps

  useFrame(state => picture?.update(state))

  return picture && <primitive object={picture.group} />
}

export default LivePeople
