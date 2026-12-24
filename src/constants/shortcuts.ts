// Every key and gesture the viewer answers to. The Keys tab of the settings lists them all, the About panel the basic
// ones, and the tip of each camera its own group.
//
// The handlers are CanvasKeyHandler (with the scene focused), GlobalKeyHandler (anywhere but in a text field) and the
// cameras themselves (RtsControls, SpectatorControls). A key can have two meanings only where one of them never
// listens: C flies down in the spectator camera and clears a drawing everywhere else.

export type Shortcut = {
  /** Each entry is one key, or keys pressed together, and gets its own <kbd> */
  keys: string[]
  label: string
  /** Does nothing with Highlander off */
  highlander?: boolean
  /** The About panel lists it too */
  basic?: boolean
  /** Works while the spectator camera waits for the click that starts it */
  idle?: boolean
}

type ShortcutGroup =
  | 'playback'
  | 'cameras'
  | 'pov'
  | 'spectator'
  | 'rts'
  | 'view'
  | 'drawing'
  | 'panels'

export const SHORTCUTS: Record<ShortcutGroup, { title: string; items: Shortcut[] }> = {
  playback: {
    title: 'Playback',
    items: [
      { keys: ['Space'], label: 'Play / pause', basic: true },
      { keys: ['←', '→'], label: 'Jump back / forward', basic: true },
      { keys: [',', '.'], label: 'Previous / next tick' },
      { keys: ['↓', '↑'], label: 'Slower / faster' },
      { keys: ['B'], label: 'Add or remove a bookmark' },
      { keys: ['[', ']'], label: 'Previous / next timeline marker', highlander: true },
    ],
  },
  cameras: {
    title: 'Cameras',
    items: [{ keys: ['1', '2', '3'], label: 'POV / spectator / RTS camera', basic: true }],
  },
  pov: {
    title: 'POV camera',
    items: [
      { keys: ['1'], label: 'Next player' },
      { keys: ['Shift + 1'], label: 'Previous player' },
      { keys: ['4'], label: 'Chase camera', highlander: true },
    ],
  },
  spectator: {
    title: 'Spectator camera',
    items: [
      { keys: ['Left mouse'], label: 'Start flying', idle: true },
      { keys: ['Esc', 'Right mouse'], label: 'Stop flying' },
      { keys: ['W', 'A', 'S', 'D'], label: 'Move' },
      { keys: ['E', 'C'], label: 'Up / down' },
      { keys: ['Shift'], label: 'Boost' },
    ],
  },
  rts: {
    title: 'RTS camera',
    items: [
      { keys: ['Left mouse'], label: 'Rotate camera', basic: true },
      { keys: ['Right mouse'], label: 'Pan camera', basic: true },
      { keys: ['W', 'A', 'S', 'D'], label: 'Move camera', basic: true },
      { keys: ['Q', 'E'], label: 'Turn camera', basic: true },
      { keys: ['Shift'], label: 'Boost', basic: true },
      { keys: ['Scroll'], label: 'Zoom to the cursor', basic: true },
      { keys: ['Scroll on'], label: 'Through a roof' },
      { keys: ['Double click'], label: 'Center on spot', basic: true },
      { keys: ['R'], label: 'Map overview', basic: true },
    ],
  },
  view: {
    title: 'View',
    items: [
      { keys: ['U'], label: 'Hide the HUD and all labels', basic: true },
      { keys: ['H'], label: 'View style: TF2 look / Analysis', highlander: true },
      { keys: ['Tab'], label: 'Scoreboard, while held', highlander: true },
      { keys: ['P'], label: 'Player columns', highlander: true },
      { keys: ['T'], label: 'Chat' },
      { keys: ['N'], label: 'Nameplates' },
      { keys: ['O'], label: 'Player outlines' },
      { keys: ['X'], label: 'Player glow through walls', highlander: true },
      { keys: ['I'], label: 'Disguise view', highlander: true },
      { keys: ['V'], label: 'Viewmodel in POV', highlander: true },
      { keys: ['M'], label: 'Map material' },
    ],
  },
  drawing: {
    title: 'Drawing and stickers',
    items: [
      { keys: ['F'], label: 'Draw on the screen', basic: true },
      { keys: ['G'], label: 'Stickers' },
      { keys: ['C'], label: 'Clear' },
      { keys: ['Z'], label: 'Undo' },
      { keys: ['Shift + Z'], label: 'Redo a sticker' },
      { keys: ['Delete'], label: 'Delete the selected sticker' },
    ],
  },
  panels: {
    title: 'Panels',
    items: [
      { keys: ['?'], label: 'All keys' },
      { keys: ['Esc'], label: 'Close, or bring the HUD back' },
    ],
  },
}

/** Shown on touch screens. */
export const TOUCH_CONTROLS: Shortcut[] = [
  { keys: ['Drag'], label: 'Rotate camera' },
  { keys: ['Pinch'], label: 'Zoom and pan' },
  { keys: ['Double tap'], label: 'Jump back (left half) or forward (right half)' },
  { keys: ['Tap a class icon'], label: "Watch that player's POV" },
  { keys: ['Tap the timer'], label: 'Scoreboard', highlander: true },
]
