// Root of every Highlander scene layer (contract section 6.4). Mounted inside the Canvas right after
// <Projectiles />. Renders nothing while settings.highlander.enabled is false.

import React from 'react'

import { ErrorBoundary } from '@components/Misc/ErrorBoundary'
import { useInstance } from '@zus/store'
import { useHlSetting } from '@highlander/extras/hooks'
import { BuildingsLayer } from '@highlander/scene/layers/BuildingsLayer'
import { CombatFxLayer } from '@highlander/scene/layers/CombatFxLayer'
import { DamageDirectionLayer } from '@highlander/scene/layers/DamageDirectionLayer'
import { DamageNumbersLayer } from '@highlander/scene/layers/DamageNumbersLayer'
import { MapDynamicsLayer } from '@highlander/scene/layers/MapDynamicsLayer'
import { ObjectivesLayer } from '@highlander/scene/layers/ObjectivesLayer'
import { PlayerFxLayer } from '@highlander/scene/layers/PlayerFxLayer'
import { PovLayer } from '@highlander/scene/layers/PovLayer'
import { ProjectilesExtraLayer } from '@highlander/scene/layers/ProjectilesExtraLayer'
import { SniperLayer } from '@highlander/scene/layers/SniperLayer'
import { ViewmodelLayer } from '@highlander/scene/viewmodel/ViewmodelLayer'

// Each layer behind its own boundary (the name is what the user reads when it fails), in draw order
const LAYERS: [string, React.ComponentType][] = [
  ['Player effects', PlayerFxLayer],
  ['Buildings', BuildingsLayer],
  ['Highlander projectiles', ProjectilesExtraLayer],
  ['Combat effects', CombatFxLayer],
  ['Sniper dots', SniperLayer],
  ['Objectives', ObjectivesLayer],
  ['Doors, trains and pickups', MapDynamicsLayer],
  ['POV cameras', PovLayer],
  ['Viewmodel', ViewmodelLayer],
  ['Damage numbers', DamageNumbersLayer],
  ['Damage direction', DamageDirectionLayer],
]

export const HighlanderScene = React.memo(() => {
  const enabled = useHlSetting<boolean>('enabled')
  const demoId = useInstance(state => state.parsedDemo?.id)
  if (!enabled) return null
  return (
    <group name="highlander">
      {LAYERS.map(([name, Layer]) => (
        <ErrorBoundary key={name} name={name} notify resetKey={demoId}>
          <Layer />
        </ErrorBoundary>
      ))}
    </group>
  )
})
