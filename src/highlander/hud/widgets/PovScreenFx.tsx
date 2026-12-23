// What TF2 lays over a player's own screen (setting pov.screenFx; POV only): the uber, a Vaccinator uber, fire,
// bleeding, Jarate and Mad Milk of the POV subject. In first person none of the overlays on his model shows.
//
// A tint at the edges of the screen, so the middle stays as clear as without it, and still: the picture is a pure
// function of the tick (D12). One element for all effects, portalled just below the scope overlay (above the drei Html
// nameplates, below the HUD), and nothing at all while no effect is on.
//
// The groups follow the switches of the same effects on the models: players.conditions, fxUber and fxDebuffs.

import React from 'react'
import { createPortal } from 'react-dom'

import { useInstance, useStore } from '@zus/store'
import { renderTickOf, useStoreValue } from '@utils/tickData'
import { TEAM_FX } from '@highlander/constants'
import { readyExtras } from '@highlander/combat/time'
import { registerHlProbe } from '@highlander/debug'
import { COND, HL } from '@highlander/extras/enums'
import { condAt, flagsAt } from '@highlander/extras/getters'
import { getHlSetting, useExtras } from '@highlander/extras/hooks'
import type { HighlanderExtras } from '@highlander/extras/types'
import { BLEED_COLOR, JARATE_COLOR, MILK_COLOR, VACC_COLORS } from '@highlander/players/fxState'
import { getPovSubject, usePovSubject, type PovSubject } from '@highlander/pov/subject'

/** `color` with a two-digit hex alpha, from `clear` % of the way to the corners outwards. */
const edge = (color: string, clear: number, alpha: string, middle = '00') =>
  `radial-gradient(ellipse at 50% 50%, ${color}${middle} ${clear}%, ${color}${alpha} 100%)`

const FIRE = '#ff5a0a'

/** The background of each effect, in paint order: the first one lies on top. */
const EFFECTS: Record<string, string> = {
  uberRed: edge(TEAM_FX.red, 55, '6b'),
  uberBlue: edge(TEAM_FX.blue, 55, '6b'),
  uberFadingRed: edge(TEAM_FX.red, 60, '38'),
  uberFadingBlue: edge(TEAM_FX.blue, 60, '38'),
  [`vacc${COND.MEDIGUN_UBER_BULLET_RESIST}`]: edge(VACC_COLORS[COND.MEDIGUN_UBER_BULLET_RESIST], 58, '6b'),
  [`vacc${COND.MEDIGUN_UBER_BLAST_RESIST}`]: edge(VACC_COLORS[COND.MEDIGUN_UBER_BLAST_RESIST], 58, '6b'),
  [`vacc${COND.MEDIGUN_UBER_FIRE_RESIST}`]: edge(VACC_COLORS[COND.MEDIGUN_UBER_FIRE_RESIST], 58, '6b'),
  burning: `linear-gradient(to top, ${FIRE}42, ${FIRE}14 14%, ${FIRE}00 28%), ${edge(FIRE, 62, '3d')}`,
  bleeding: edge(BLEED_COLOR, 55, '6b'),
  jarate: edge(JARATE_COLOR, 40, '61', '0f'),
  milk: edge(MILK_COLOR, 45, '52', '0a'),
}

const VACC_CONDS = [COND.MEDIGUN_UBER_BULLET_RESIST, COND.MEDIGUN_UBER_BLAST_RESIST, COND.MEDIGUN_UBER_FIRE_RESIST]

/** Names of the effects on the subject's screen at a cache tick, comma separated ('' for none). */
export function screenFxAt(x: HighlanderExtras | undefined, subject: PovSubject | null, tick: number): string {
  if (!x || !x.meta.available.cond || !subject || subject.p < 0) return ''
  if (subject.camera !== 'own' && subject.camera !== 'spectated') return ''
  if (!getHlSetting<boolean>('pov.screenFx') || !getHlSetting<boolean>('players.conditions')) return ''
  const { p } = subject
  const f = flagsAt(x, p, tick)
  const names: string[] = []
  if (f & (HL.UBER | HL.UBER_FADING | HL.VACC_UBER) && getHlSetting<boolean>('players.fxUber')) {
    const team = useInstance.getState().parsedDemo?.playerCache.metaCache.getMeta(p, tick).teamId === 3 ? 'Blue' : 'Red'
    // UBER stays set while the uber wears off, so that is tested first
    if (f & HL.UBER_FADING) names.push(`uberFading${team}`)
    else if (f & HL.UBER) names.push(`uber${team}`)
    if (f & HL.VACC_UBER) for (const cond of VACC_CONDS) if (condAt(x, p, tick, cond)) names.push(`vacc${cond}`)
  }
  if (f & (HL.BURNING | HL.BLEEDING | HL.JARATED | HL.MILKED) && getHlSetting<boolean>('players.fxDebuffs')) {
    if (f & HL.BURNING) names.push('burning')
    if (f & HL.BLEEDING) names.push('bleeding')
    if (f & HL.JARATED) names.push('jarate')
    if (f & HL.MILKED) names.push('milk')
  }
  return names.join(',')
}

export const PovScreenFx = React.memo(() => {
  const extras = useExtras()
  const subject = usePovSubject()
  const effects = useStoreValue(s => screenFxAt(extras, subject, renderTickOf(s.playback.tick)))
  if (!effects) return null
  return createPortal(
    <div
      data-hl="pov-screen-fx"
      className="pointer-events-none fixed inset-0"
      style={{ zIndex: 1999999998, background: effects.split(',').map(name => EFFECTS[name]).join(', ') }}
    />,
    document.body
  )
})

// Probe: the effects on the POV subject's screen at a cache tick (default: the current renderTick).
registerHlProbe('pov.screenFx', (tick?: number) => {
  const at = Math.floor(tick ?? renderTickOf(useStore.getState().playback.tick))
  const effects = screenFxAt(readyExtras(), getPovSubject(at), at)
  return { effects: effects ? effects.split(',') : [], inDom: !!document.querySelector('[data-hl="pov-screen-fx"]') }
})
