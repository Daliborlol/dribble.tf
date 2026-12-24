import type { ComponentType, SVGProps } from 'react'

import {
  ArcToolIcon,
  AreaToolIcon,
  ArrowToolIcon,
  CircleToolIcon,
  EraserToolIcon,
  LaserToolIcon,
  PenToolIcon,
  ScreenBrushIcon,
  SightlineToolIcon,
  TextToolIcon,
} from '@components/Misc/Icons'
import type { StrokeWidth } from '@live/shared/board'

import type { BoardTool } from '../store'

//
// ─── WHAT THE DRAWING BAR SHOWS ─────────────────────────────────────────────────
//

type ToolOption = {
  tool: BoardTool
  label: string
  key?: string
  /** One line about how it is used, in the tooltip. */
  hint: string
  Icon: ComponentType<SVGProps<SVGSVGElement>>
}

export const TOOLS: ToolOption[] = [
  {
    tool: 'arrow',
    label: 'Arrow',
    key: '5',
    hint: 'Follows the floor. Click a player to trace their way.',
    Icon: ArrowToolIcon,
  },
  { tool: 'arc', label: 'Jump', hint: 'An arc from one spot to another.', Icon: ArcToolIcon },
  { tool: 'pen', label: 'Pen', key: '6', hint: 'Draws freely on the floor.', Icon: PenToolIcon },
  {
    tool: 'sightline',
    label: 'Sightline',
    key: '7',
    hint: 'Shows whether two spots see each other.',
    Icon: SightlineToolIcon,
  },
  { tool: 'circle', label: 'Circle', key: '8', hint: 'Click to ring what is nearest, or drag.', Icon: CircleToolIcon },
  { tool: 'area', label: 'Area', hint: 'A closed shape with tinted ground.', Icon: AreaToolIcon },
  { tool: 'text', label: 'Text', key: '9', hint: 'Click a spot and type.', Icon: TextToolIcon },
  { tool: 'eraser', label: 'Eraser', key: '0', hint: 'Removes whole drawings.', Icon: EraserToolIcon },
  { tool: 'laser', label: 'Laser', key: 'K', hint: 'Points at something. Leaves nothing behind.', Icon: LaserToolIcon },
  {
    tool: 'screen',
    label: 'Screen brush',
    key: 'Shift + F',
    hint: 'Draws on the glass. Only you see it.',
    Icon: ScreenBrushIcon,
  },
]

type Uses = { color?: boolean; width?: boolean; depth?: boolean; pin?: boolean }

const STROKE: Uses = { color: true, width: true, pin: true }
const FLOOR_STROKE: Uses = { ...STROKE, depth: true }

/** What can be chosen for each tool; the bar shows nothing else. */
export const TOOL_USES: Record<BoardTool, Uses> = {
  arrow: FLOOR_STROKE,
  arc: STROKE,
  pen: FLOOR_STROKE,
  sightline: STROKE,
  circle: STROKE, // always on the floor
  area: FLOOR_STROKE,
  text: { color: true, pin: true },
  eraser: {},
  laser: {},
  screen: {},
}

export const DEFAULT_COLOR = '#f8a300'

const COLORS = [
  { color: '#ff2020', label: 'RED' },
  { color: '#2f8cff', label: 'BLU' },
  { color: '#ffe14d', label: 'Yellow' },
  { color: '#40db14', label: 'Green' },
  { color: '#ffffff', label: 'White' },
  { color: '#111111', label: 'Black' },
]

/** The colours to draw with: one's own of the session first. */
export const drawingColors = (own = DEFAULT_COLOR) => [
  { color: own, label: 'Your colour' },
  ...COLORS.filter(({ color }) => color !== own),
]

export const WIDTHS: { width: StrokeWidth; label: string; px: number }[] = [
  { width: 0, label: 'Thin', px: 2 },
  { width: 1, label: 'Medium', px: 4 },
  { width: 2, label: 'Thick', px: 7 },
]
