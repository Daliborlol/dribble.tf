import type { AsyncParser } from '@components/Analyse/Data/AsyncParser'
import type { DemoSource } from '@utils/recentDemos'

// Where the demo on screen came from, for sharing it in a live session: a link others can open too, or the file. The
// File of a drop is a handle to the disk and costs no memory. Kept per demo and gone with it (memory rule).

const sources = new WeakMap<AsyncParser, DemoSource>()

export const rememberDemoSource = (demo: AsyncParser, source: DemoSource) => void sources.set(demo, source)

export const demoSourceOf = (demo: AsyncParser): DemoSource | undefined => sources.get(demo)
