import { Fragment, useEffect } from 'react'

import { ResetSettings } from '@components/UI/ResetSettings'
import { ShortcutRow } from '@components/UI/Shared/ShortcutRow'
import { TogglePanel, TogglePanelButton } from '@components/UI/Shared/TogglePanel'
import {
  Option,
  SectionTitle,
  SelectOption,
  SliderOption,
  ToggleOption,
} from '@components/UI/Shared/SettingsOptions'
import {
  IoMdSettingsIcon,
  CrosshairStyleIcon,
  CrossStyleIcon,
  CircleStyleIcon,
  DotStyleIcon,
} from '@components/Misc/Icons'
import { CrosshairStyle, DrawingActivation, SceneMode, SettingsTab } from '@constants/types'
import { BRUSH_COLOR_OPTIONS } from '@constants/drawing'
import { SHORTCUTS, TOUCH_CONTROLS } from '@constants/shortcuts'

import { useStore } from '@zus/store'
import {
  resetRtsCameraAction,
  setHudHiddenAction,
  setSettingsTabAction,
  toggleUIPanelAction,
  updateSettingsOptionAction,
} from '@zus/actions'
import { cn } from '@utils/styling'
import { clearRecentDemos } from '@utils/recentDemos'
import { RTS_SPEED_RANGE } from '@utils/rtsSettings'
import { useIsMobile } from '@utils/hooks'
import { isTouchScreen } from '@utils/misc'
import {
  HlEffectsSettings,
  HlHudSettings,
  HlKillfeedSettings,
  HlMapObjectSettings,
  HlMapSettings,
  HlMasterSwitch,
  HlNameplateSettings,
  HlOffNote,
  HlPlayerSettings,
  HlPovSettings,
  HlTimelineSettings,
  HlViewStyleSettings,
} from '@highlander/settings/HighlanderSettingsSection'
import { AssetSettingsSection } from '@pack/AssetSettingsSection'
import { resolveAssetPack } from '@pack/pack'

const updateSettingsOption = (option: string, value: any) => {
  updateSettingsOptionAction(option, value)
}

//
// ─── TABS ───────────────────────────────────────────────────────────────────────
//

const HudTab = () => {
  const ui = useStore(state => state.settings.ui)

  return (
    <>
      <HlViewStyleSettings />
      <Option label="Hide the HUD and all labels" keyCode="U">
        <button className="rounded-xl border px-2 text-sm" onClick={() => setHudHiddenAction(true)}>
          Hide
        </button>
      </Option>

      <SectionTitle>Panels</SectionTitle>
      <HlHudSettings />
      <ToggleOption
        label="Show Chat"
        keyCode="T"
        checked={ui.showChat}
        onChange={checked => updateSettingsOption('ui.showChat', checked)}
      />
      <ToggleOption
        label="Show FPS"
        checked={ui.showStats}
        onChange={checked => updateSettingsOption('ui.showStats', checked)}
      />

      <SectionTitle>Killfeed</SectionTitle>
      <HlKillfeedSettings />
      <SliderOption
        label="Killfeed seek buffer"
        min={1}
        max={10}
        step={1}
        value={ui.killfeedSeekBuffer}
        onChange={value => updateSettingsOption('ui.killfeedSeekBuffer', value)}
      />

      <SectionTitle>Timeline</SectionTitle>
      <HlTimelineSettings />

      <SectionTitle>Crosshair</SectionTitle>
      <Option label="Style">
        <div className="flex flex-wrap justify-end gap-1">
          {([
            { label: 'None', value: CrosshairStyle.NONE, icon: null },
            { label: 'Crosshair', value: CrosshairStyle.CROSSHAIR, icon: <CrosshairStyleIcon className="h-4 w-4" /> },
            { label: 'Cross', value: CrosshairStyle.CROSS, icon: <CrossStyleIcon className="h-4 w-4" /> },
            { label: 'Circle', value: CrosshairStyle.CIRCLE, icon: <CircleStyleIcon className="h-4 w-4" /> },
            { label: 'Dot', value: CrosshairStyle.DOT, icon: <DotStyleIcon className="h-4 w-4" /> },
          ] as const).map(button => (
            <button
              key={`crosshair-style-btn-${button.value}`}
              className={cn(
                'flex items-center gap-1 rounded-xl border px-2 py-0.5 text-sm',
                ui.crosshair.style === button.value && 'border-[#3273f6] bg-[#3273f6]'
              )}
              onClick={() => updateSettingsOption('ui.crosshair.style', button.value)}
            >
              {button.icon}
              {button.label}
            </button>
          ))}
        </div>
      </Option>

      {ui.crosshair.style !== 'none' && (
        <>
          <SliderOption
            label="Size"
            min={10}
            max={60}
            step={1}
            value={ui.crosshair.size}
            onChange={value => updateSettingsOption('ui.crosshair.size', value)}
          />

          <SliderOption
            label="Opacity"
            min={0.1}
            max={1}
            step={0.05}
            value={ui.crosshair.opacity}
            onChange={value => updateSettingsOption('ui.crosshair.opacity', value)}
          />

          <Option label="Color">
            <div className="flex items-center gap-1.5">
              {BRUSH_COLOR_OPTIONS.map(({ color }) => (
                <div
                  key={`crosshair-color-${color}`}
                  className={cn(
                    'h-6 w-6 cursor-pointer rounded-full [transition:0.2s_ease_all] hover:scale-110',
                    ui.crosshair.color === color
                      ? '[border:2px_solid_white] scale-110'
                      : '[border:2px_solid_transparent]'
                  )}
                  style={{ backgroundColor: color }}
                  onClick={() => updateSettingsOption('ui.crosshair.color', color)}
                />
              ))}
            </div>
          </Option>
        </>
      )}
    </>
  )
}

const PlayersTab = () => {
  const { nameplate, playerOutlines } = useStore(state => state.settings.ui)

  return (
    <>
      <SectionTitle>Nameplates</SectionTitle>
      <ToggleOption
        label="Show nameplates"
        keyCode="N"
        checked={nameplate.enabled}
        onChange={checked => updateSettingsOption('ui.nameplate.enabled', checked)}
      />

      {nameplate.enabled && (
        <div className="ml-3">
          <ToggleOption
            label="- Name"
            checked={nameplate.showName}
            onChange={checked => updateSettingsOption('ui.nameplate.showName', checked)}
          />

          <ToggleOption
            label="- Health"
            checked={nameplate.showHealth}
            onChange={checked => updateSettingsOption('ui.nameplate.showHealth', checked)}
          />

          <ToggleOption
            label="- Class"
            checked={nameplate.showClass}
            onChange={checked => updateSettingsOption('ui.nameplate.showClass', checked)}
          />
        </div>
      )}
      <HlNameplateSettings />

      <SectionTitle>Models</SectionTitle>
      <ToggleOption
        label="Player outlines (*expensive)"
        keyCode="O"
        checked={playerOutlines}
        onChange={checked => updateSettingsOption('ui.playerOutlines', checked)}
      />
      <HlPlayerSettings />
    </>
  )
}

const MapTab = () => {
  const mode = useStore(state => state.settings.scene.mode)
  const viewDistance = useStore(state => state.settings.ui.viewDistance)
  const showSkybox = useStore(state => state.settings.ui.showSkybox)

  return (
    <>
      <SectionTitle>World</SectionTitle>
      <SelectOption
        label="Material"
        keyCode="M"
        value={mode}
        options={[
          { label: 'Wireframe', value: SceneMode.WIREFRAME },
          { label: 'Plain', value: SceneMode.UNTEXTURED },
          { label: 'Textured', value: SceneMode.TEXTURED },
        ]}
        onChange={value => updateSettingsOption('scene.mode', value)}
      />

      <SliderOption
        label="View distance"
        min={2000}
        max={30000}
        step={500}
        inputClassName="w-16"
        value={viewDistance}
        onChange={value => updateSettingsOption('ui.viewDistance', value)}
      />

      <ToggleOption
        label="Show Skybox"
        checked={showSkybox}
        onChange={checked => updateSettingsOption('ui.showSkybox', checked)}
      />
      <HlMapSettings />

      <SectionTitle>Objects</SectionTitle>
      <HlMapObjectSettings />
    </>
  )
}

const CameraTab = () => {
  const fov = useStore(state => state.settings.camera.fov)
  const controls = useStore(state => state.settings.controls)
  const isMobile = useIsMobile()

  return (
    <>
      <SliderOption
        label="FOV"
        min={50}
        max={120}
        step={1}
        value={fov}
        onChange={value => updateSettingsOption('camera.fov', value)}
      />

      <SectionTitle keyCode="3">RTS camera</SectionTitle>
      <SliderOption
        label="Rotate speed"
        {...RTS_SPEED_RANGE}
        value={controls.rts.rotateSpeed}
        onChange={value => updateSettingsOption('controls.rts.rotateSpeed', value)}
      />

      <SliderOption
        label="Zoom speed"
        {...RTS_SPEED_RANGE}
        value={controls.rts.zoomSpeed}
        onChange={value => updateSettingsOption('controls.rts.zoomSpeed', value)}
      />

      {!isMobile && (
        <SliderOption
          label="Keyboard speed"
          {...RTS_SPEED_RANGE}
          value={controls.rts.keyPanSpeed}
          onChange={value => updateSettingsOption('controls.rts.keyPanSpeed', value)}
        />
      )}

      <ToggleOption
        label="Smooth movement"
        checked={controls.rts.smoothing}
        onChange={checked => updateSettingsOption('controls.rts.smoothing', checked)}
      />

      <Option label="Map overview" keyCode="R">
        <button className="rounded-xl border px-2 text-sm" onClick={resetRtsCameraAction}>
          Reset view
        </button>
      </Option>

      <SectionTitle keyCode={isMobile ? undefined : '2'}>Spectator camera</SectionTitle>
      {isMobile ? (
        <div className="mb-4 text-xs opacity-40">Desktop only</div>
      ) : (
        <>
          <SliderOption
            label="Look Sensitivity"
            value={controls.lookSpeed}
            onChange={value => updateSettingsOption('controls.lookSpeed', value)}
          />

          <SliderOption
            label="Move Speed"
            value={controls.moveSpeed}
            onChange={value => updateSettingsOption('controls.moveSpeed', value)}
          />
        </>
      )}

      <SectionTitle keyCode="1">POV camera</SectionTitle>
      <HlPovSettings />
    </>
  )
}

const GeneralTab = () => {
  const interpolateFrames = useStore(state => state.settings.scene.interpolateFrames)
  const antialias = useStore(state => state.settings.ui.antialias)
  const drawing = useStore(state => state.settings.drawing)
  const recentDemos = useStore(state => state.settings.ui.recentDemos)

  return (
    <>
      <HlMasterSwitch />

      <SectionTitle>Graphics</SectionTitle>
      <ToggleOption
        label="Frame smoothing (*expensive)"
        checked={interpolateFrames}
        onChange={checked => updateSettingsOption('scene.interpolateFrames', checked)}
      />

      <ToggleOption
        label="Antialiasing (off is faster, applies after a page reload)"
        checked={antialias !== false}
        onChange={checked => updateSettingsOption('ui.antialias', checked)}
      />

      <SectionTitle keyCode="F">Drawing</SectionTitle>
      <SelectOption
        label="Activation method"
        value={drawing.activation}
        options={[
          { label: 'Hold', value: DrawingActivation.HOLD },
          { label: 'Toggle', value: DrawingActivation.TOGGLE },
        ]}
        onChange={value => updateSettingsOption('drawing.activation', value)}
      />

      <ToggleOption
        label="Clear the screen brush when dismissed"
        checked={drawing.autoClear}
        onChange={checked => updateSettingsOption('drawing.autoClear', checked)}
      />

      <AssetSettingsSection />

      <SectionTitle>Storage</SectionTitle>
      <ToggleOption
        label="Keep recent demos in this browser (off deletes them)"
        checked={recentDemos}
        onChange={checked => {
          updateSettingsOption('ui.recentDemos', checked)
          if (!checked) clearRecentDemos()
        }}
      />

      <SectionTitle>Defaults</SectionTitle>
      <ResetSettings />
    </>
  )
}

const KeysTab = () => (
  <>
    {isTouchScreen() && (
      <>
        <SectionTitle>Touch</SectionTitle>
        {TOUCH_CONTROLS.map(shortcut => (
          <ShortcutRow key={shortcut.label} shortcut={shortcut} />
        ))}
      </>
    )}

    {Object.values(SHORTCUTS).map(({ title, items }) => (
      <Fragment key={title}>
        <SectionTitle>{title}</SectionTitle>
        {items.map(shortcut => (
          <ShortcutRow key={shortcut.label} shortcut={shortcut} />
        ))}
      </Fragment>
    ))}
  </>
)

const TABS: { id: SettingsTab; label: string; Body: () => JSX.Element }[] = [
  { id: 'hud', label: 'HUD', Body: HudTab },
  { id: 'players', label: 'Players', Body: PlayersTab },
  { id: 'effects', label: 'Effects', Body: HlEffectsSettings },
  { id: 'map', label: 'Map', Body: MapTab },
  { id: 'camera', label: 'Camera', Body: CameraTab },
  { id: 'general', label: 'General', Body: GeneralTab },
  { id: 'keys', label: 'Keys', Body: KeysTab },
]

const TabList = ({ current }: { current: SettingsTab }) => {
  const onKeyDown = (event: React.KeyboardEvent) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    const from = TABS.findIndex(({ id }) => id === current)
    const { id } = TABS[(from + step + TABS.length) % TABS.length]
    setSettingsTabAction(id)
    document.getElementById(`settings-tab-${id}`)?.focus()
  }

  return (
    <div
      role="tablist"
      aria-label="Settings"
      className="flex flex-wrap gap-1 border-b border-white/10 pb-3 pl-5 pr-14 pt-4 text-sm"
      onKeyDown={onKeyDown}
    >
      {TABS.map(({ id, label }) => (
        <button
          key={id}
          id={`settings-tab-${id}`}
          type="button"
          role="tab"
          aria-selected={id === current}
          aria-controls="settings-tab-body"
          tabIndex={id === current ? 0 : -1}
          className={cn(
            'rounded-xl px-2 py-1 font-semibold transition-colors max-md:py-2',
            id === current ? 'bg-white/20' : 'opacity-60 hover:opacity-100'
          )}
          onClick={() => setSettingsTabAction(id)}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

//
// ─── SETTINGS PANEL ─────────────────────────────────────────────────────────────
//

export const SettingsPanel = () => {
  const isOpen = useStore(state => state.ui.activePanels.includes('Settings'))
  const settingsTab = useStore(state => (state.ui.keysShown ? 'keys' : state.ui.settingsTab))
  const { id, Body } = TABS.find(tab => tab.id === settingsTab) ?? TABS[0]

  // At start and not with the tab that shows its state: the map load resolves the pack too, but only on a map that has
  // geometry here, and the models need it on every map
  useEffect(() => {
    void resolveAssetPack()
  }, [])

  const toggleUIPanel = () => {
    toggleUIPanelAction('About', false)
    toggleUIPanelAction('MatchKillfeed', false)
    toggleUIPanelAction('Bookmarks', false)
    toggleUIPanelAction('Setups', false)
    toggleUIPanelAction('Session', false)
    toggleUIPanelAction('Settings')
  }

  return (
    <div className="flex items-start">
      <TogglePanelButton label="Settings" active={isOpen} onClick={toggleUIPanel}>
        <IoMdSettingsIcon />
      </TogglePanelButton>

      <TogglePanel
        className="w-[clamp(100px,460px,80vw)]"
        showCloseButton
        isOpen={isOpen}
        onClickClose={toggleUIPanel}
      >
        <TabList current={id} />

        <div
          // a new element per tab, so each one starts at its top
          key={id}
          id="settings-tab-body"
          role="tabpanel"
          aria-labelledby={`settings-tab-${id}`}
          // the sheet of a phone is 85vh tall with a 26 px handle
          className="max-h-[calc(90vh-5rem)] overflow-auto px-8 pb-8 pt-5 max-md:max-h-[calc(85vh-10rem)]"
        >
          {id !== 'general' && <HlOffNote />}
          <Body />
        </div>
      </TogglePanel>
    </div>
  )
}
