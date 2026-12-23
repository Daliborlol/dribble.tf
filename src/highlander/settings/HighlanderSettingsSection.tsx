// The Highlander rows of the settings panel (contract section 6.3), one component per place in its tabs. Every control
// writes through updateSettingsOptionAction('highlander.<path>', value).

import { get } from 'lodash'

import {
  SectionTitle,
  SelectOption,
  SliderOption,
  ToggleOption,
} from '@components/UI/Shared/SettingsOptions'
import { useStore } from '@zus/store'
import { setSettingsTabAction, updateSettingsOptionAction } from '@zus/actions'
import { cn } from '@utils/styling'
import { useHlSetting } from '@highlander/extras/hooks'
import { EFFECT_PRESETS, HighlanderSettings, type ViewStyle } from '@highlander/settings'
import { applyViewStyle, currentViewStyle, VIEW_STYLE_LABELS } from '@highlander/view/viewStyle'

type PresetKey = keyof typeof EFFECT_PRESETS

const PRESET_OPTIONS: { label: string; value: PresetKey }[] = [
  { label: 'Minimal', value: 'minimal' },
  { label: 'Standard', value: 'standard' },
  { label: 'Everything', value: 'everything' },
]

const DISGUISE_VIEW_OPTIONS: {
  label: string
  value: HighlanderSettings['players']['disguiseView']
}[] = [
  { label: 'Auto', value: 'auto' },
  { label: 'Spectator view', value: 'true' },
  { label: 'Enemy view', value: 'enemy' },
  { label: "POV player's view", value: 'pov' },
]

const DEAD_POV_OPTIONS: { label: string; value: HighlanderSettings['pov']['deadPov'] }[] = [
  { label: 'Follow spectated player', value: 'spectated' },
  { label: 'Stay', value: 'stay' },
]

const VIEW_STYLE_OPTIONS: { label: string; value: ViewStyle }[] = [
  { label: VIEW_STYLE_LABELS.analysis, value: 'analysis' },
  { label: VIEW_STYLE_LABELS.tf2, value: 'tf2' },
]

const PLATES_OPTIONS: { label: string; value: HighlanderSettings['view']['plates'] }[] = [
  { label: 'Nearest 12 and pinned', value: 'all' },
  { label: 'Followed, hovered, POV team', value: 'focus' },
]

const PLATE_TAGS_OPTIONS: { label: string; value: HighlanderSettings['view']['plateTags'] }[] = [
  { label: 'Always', value: 'always' },
  { label: 'For 2 s when they start', value: 'brief' },
  { label: 'Off', value: 'off' },
]

const BUILDING_LABEL_OPTIONS: { label: string; value: HighlanderSettings['view']['buildingLabels'] }[] = [
  { label: 'All', value: 'all' },
  { label: 'Followed engineer and hover', value: 'focus' },
]

const OBJECTIVE_MARKER_OPTIONS: { label: string; value: HighlanderSettings['view']['objectiveMarkers'] }[] = [
  { label: 'Full', value: 'full' },
  { label: 'Subtle', value: 'subtle' },
]

const update = (path: string, value: unknown) =>
  updateSettingsOptionAction(`highlander.${path}`, value)

/** The preset whose keys all match the current values, or 'custom'. */
const currentPreset = (hl: HighlanderSettings): PresetKey | 'custom' =>
  (Object.keys(EFFECT_PRESETS) as PresetKey[]).find(key =>
    Object.entries(EFFECT_PRESETS[key]).every(([path, value]) => get(hl, path) === value)
  ) ?? 'custom'

const applyPreset = (key: PresetKey) => {
  for (const [path, value] of Object.entries(EFFECT_PRESETS[key])) update(path, value)
}

const HlToggle = ({ label, path, keyCode }: { label: string; path: string; keyCode?: string }) => (
  <ToggleOption
    label={label}
    keyCode={keyCode}
    checked={!!useHlSetting(path)}
    onChange={checked => update(path, checked)}
  />
)

const toggle = (label: string, path: string, keyCode?: string) => (
  <HlToggle label={label} path={path} keyCode={keyCode} />
)

/** Rows that need Highlander on: greyed while it is off, but still there to be set. */
const HlRows = ({ children }: { children: React.ReactNode }) => {
  const on = useHlSetting<boolean>('enabled')

  return (
    <div
      className={cn(!on && 'opacity-40')}
      title={on ? undefined : 'Needs the Highlander features (General)'}
    >
      {children}
    </div>
  )
}

/** Why rows are grey, on every tab but the one with the switch: a touch screen never shows their hover title. */
export const HlOffNote = () => {
  if (useHlSetting<boolean>('enabled')) return null

  return (
    <div className="mb-5 flex items-center gap-3 rounded-xl bg-white/10 px-3 py-2 text-sm [&+*]:!mt-0">
      <span className="flex-1">Greyed rows need the Highlander features</span>
      <button className="rounded-xl border px-2" onClick={() => setSettingsTabAction('general')}>
        General
      </button>
    </div>
  )
}

export const HlMasterSwitch = () => toggle('Highlander features (applies on next demo load)', 'enabled')

//
// ─── HUD ────────────────────────────────────────────────────────────────────────
//

export const HlViewStyleSettings = () => {
  const settings = useStore(state => state.settings)
  const viewStyle = currentViewStyle(settings)

  return (
    <HlRows>
      <SelectOption<ViewStyle | 'custom'>
        label="View style"
        keyCode="H"
        value={viewStyle}
        options={viewStyle === 'custom' ? [...VIEW_STYLE_OPTIONS, { label: 'Custom', value: 'custom' }] : VIEW_STYLE_OPTIONS}
        onChange={value => {
          if (value !== 'custom') applyViewStyle(value)
        }}
      />
      {toggle('Hide controls while playing', 'view.autoHideControls')}
    </HlRows>
  )
}

export const HlHudSettings = () => (
  <HlRows>
    {toggle('Player columns', 'view.playerColumns', 'P')}
    <div className="ml-3">
      {toggle('- Compact player list', 'hud.compactStatuses')}
      {toggle('- Status badges', 'hud.statusBadges')}
      {toggle('- Medic panel', 'hud.medicPanel')}
    </div>
    {toggle('Scoreboard', 'hud.scoreboard', 'Tab')}
    {toggle('Objective HUD', 'hud.objective')}
    {toggle('Round banner', 'hud.roundBanner')}
  </HlRows>
)

export const HlKillfeedSettings = () => (
  <HlRows>
    <SliderOption
      label="Killfeed lines"
      min={3}
      max={12}
      step={1}
      value={useHlSetting<number>('hud.killfeedMaxLines')}
      onChange={value => update('hud.killfeedMaxLines', value)}
    />

    {toggle('Show Dead Ringer fakes', 'hud.killfeedFeignDeaths')}
    {toggle('Objective lines in killfeed', 'hud.killfeedObjectives')}
  </HlRows>
)

export const HlTimelineSettings = () => (
  <HlRows>
    {toggle('Timeline markers', 'hud.timelineMarkers', '[ ]')}
    {useHlSetting<boolean>('hud.timelineMarkers') && (
      <div className="ml-3">
        {toggle('- Medic markers', 'hud.timelineMedic')}
        {toggle('- Objective markers', 'hud.timelineObjective')}
        {toggle('- Spy markers', 'hud.timelineSpy')}
        {toggle('- Engineer markers', 'hud.timelineEngineer')}
        {toggle('- Rounds and kills', 'hud.timelineKills')}
      </div>
    )}
  </HlRows>
)

//
// ─── PLAYERS ────────────────────────────────────────────────────────────────────
//

export const HlNameplateSettings = () => {
  const { players, view } = useStore(state => state.settings.highlander)

  return (
    <HlRows>
      <SelectOption
        label="Nameplates for"
        value={view.plates}
        options={PLATES_OPTIONS}
        onChange={value => update('view.plates', value)}
      />
      <SelectOption
        label="Nameplate tags"
        value={view.plateTags}
        options={PLATE_TAGS_OPTIONS}
        onChange={value => update('view.plateTags', value)}
      />
      {toggle('Nameplate extras', 'players.nameplateExtras')}
      {toggle('Weapon icon on nameplates', 'players.nameplateWeapon')}

      <SliderOption
        label="Nameplate fade distance (0 = off)"
        min={0}
        max={6000}
        step={250}
        inputClassName="w-16"
        value={players.nameplateFadeDistance}
        onChange={value => update('players.nameplateFadeDistance', value)}
      />
    </HlRows>
  )
}

export const HlPlayerSettings = () => {
  const { players } = useStore(state => state.settings.highlander)

  return (
    <HlRows>
      {toggle('Player glow through walls', 'players.xrayGlow', 'X')}

      <SelectOption
        label="Disguise view"
        keyCode="I"
        value={players.disguiseView}
        options={DISGUISE_VIEW_OPTIONS}
        onChange={value => update('players.disguiseView', value)}
      />

      {toggle('Cloak fade', 'players.cloak')}
      {players.cloak && (
        <div className="ml-3">
          <SliderOption
            label="- Cloak visibility"
            min={0.05}
            max={0.5}
            step={0.05}
            value={players.cloakFloor}
            onChange={value => update('players.cloakFloor', value)}
          />
        </div>
      )}
    </HlRows>
  )
}

//
// ─── EFFECTS ────────────────────────────────────────────────────────────────────
//

export const HlEffectsSettings = () => {
  const hl = useStore(state => state.settings.highlander)
  const preset = currentPreset(hl)

  return (
    <>
      <SectionTitle>Players</SectionTitle>
      <HlRows>
        <SelectOption<PresetKey | 'custom'>
          label="Effects preset"
          value={preset}
          options={
            preset === 'custom'
              ? [...PRESET_OPTIONS, { label: 'Custom', value: 'custom' }]
              : PRESET_OPTIONS
          }
          onChange={value => {
            if (value !== 'custom') applyPreset(value)
          }}
        />

        {toggle('Condition effects', 'players.conditions')}
        {hl.players.conditions && (
          <div className="ml-3">
            {toggle('- Uber', 'players.fxUber')}
            {toggle('- Crit and buffs', 'players.fxCrit')}
            {toggle('- Debuffs', 'players.fxDebuffs')}
            {toggle('- Overheal and teleport', 'players.fxOverheal')}
          </div>
        )}

        <SliderOption
          label="Heal beam width"
          min={0.25}
          max={1}
          step={0.05}
          value={hl.view.healBeamScale}
          onChange={value => update('view.healBeamScale', value)}
        />
      </HlRows>

      <SectionTitle>Combat</SectionTitle>
      <HlRows>
        {toggle('Extra projectiles', 'projectiles.extraTypes')}
        {toggle('Crit glow', 'projectiles.critGlow')}
        {toggle('Explosions', 'projectiles.explosions')}
        {toggle('Tracers', 'projectiles.tracers')}
        {toggle('Flames', 'projectiles.flames')}
        {toggle('Airblast', 'projectiles.airblast')}

        {toggle('Sniper dots', 'sniper.dots')}
        {toggle('Laser beams', 'sniper.beams')}
      </HlRows>

      <SectionTitle>Buildings</SectionTitle>
      <HlRows>
        {toggle('Buildings', 'buildings.enabled')}
        {hl.buildings.enabled && (
          <div className="ml-3">
            {toggle('- Labels', 'buildings.labels')}
            <SelectOption
              label="- Labels for"
              value={hl.view.buildingLabels}
              options={BUILDING_LABEL_OPTIONS}
              onChange={value => update('view.buildingLabels', value)}
            />
            {toggle('- Sentry range', 'buildings.sentryRange')}
            {toggle('- Blueprints', 'buildings.blueprints')}
          </div>
        )}
      </HlRows>
    </>
  )
}

//
// ─── MAP ────────────────────────────────────────────────────────────────────────
//

/** These four work with Highlander off too. */
export const HlMapSettings = () => (
  <>
    <SliderOption
      label="Map brightness"
      min={0.5}
      max={2}
      step={0.05}
      value={useHlSetting<number>('map.brightness')}
      onChange={value => update('map.brightness', value)}
    />
    {toggle('Fog', 'map.fog')}
    {toggle('Map props', 'map.staticProps')}
    {toggle('Respawn room walls', 'map.respawnVisualizers')}
  </>
)

export const HlMapObjectSettings = () => (
  <HlRows>
    {toggle('Moving doors', 'map.movers')}
    <SelectOption
      label="Control point markers"
      value={useHlSetting<HighlanderSettings['view']['objectiveMarkers']>('view.objectiveMarkers')}
      options={OBJECTIVE_MARKER_OPTIONS}
      onChange={value => update('view.objectiveMarkers', value)}
    />
    {toggle('Pickups', 'map.pickups')}
    {toggle('Kit respawn rings', 'view.respawnRings')}
    {toggle('Dropped items', 'map.drops')}
    {toggle('Death markers', 'map.deathMarkers')}
  </HlRows>
)

//
// ─── POV ────────────────────────────────────────────────────────────────────────
//

export const HlPovSettings = () => {
  const { pov } = useStore(state => state.settings.highlander)

  return (
    <HlRows>
      {toggle('Viewmodel', 'pov.viewmodel', 'V')}
      {pov.viewmodel && (
        <div className="ml-3">
          <SliderOption
            label="- Viewmodel FOV"
            min={54}
            max={90}
            step={1}
            value={pov.viewmodelFov}
            onChange={value => update('pov.viewmodelFov', value)}
          />
          {toggle('- Minimal viewmodels', 'pov.minimalViewmodel')}
        </div>
      )}

      {toggle('TF2 field of view in POV', 'pov.tf2Fov')}
      {toggle('Class eye height', 'pov.eyeHeight')}
      {toggle('Scope overlay', 'pov.scopeOverlay')}
      {toggle('Weapon HUD', 'pov.weaponHud')}
      {toggle('Damage numbers', 'pov.damageNumbers')}
      {pov.damageNumbers && (
        <div className="ml-3">
          <SliderOption
            label="- Combine hits within (s)"
            min={0}
            max={2}
            step={0.05}
            value={pov.damageBatchSeconds}
            onChange={value => update('pov.damageBatchSeconds', value)}
          />
        </div>
      )}
      {toggle('Damage direction', 'pov.damageDirection')}
      {toggle('Screen effects (uber, fire, bleeding)', 'pov.screenFx')}
      {toggle('Chase camera in POV', 'pov.chase', '4')}

      <SelectOption
        label="When the POV player dies"
        value={pov.deadPov}
        options={DEAD_POV_OPTIONS}
        onChange={value => update('pov.deadPov', value)}
      />
    </HlRows>
  )
}
