// Every SourceTV demo starts with this.
const DEMO_MAGIC = 'HL2DEMO'

// The map name in the demo header: magic (8), two int32 versions, then the server and client names (260 each).
const MAP_NAME_OFFSET = 536
const MAP_NAME_LENGTH = 260

const readString = (buffer: ArrayBuffer, offset: number, length: number) => {
  const bytes = new Uint8Array(buffer, offset, length)
  const end = bytes.indexOf(0)
  return new TextDecoder().decode(end === -1 ? bytes : bytes.subarray(0, end))
}

export const isDemoFile = (buffer: ArrayBuffer) =>
  buffer.byteLength >= MAP_NAME_OFFSET + MAP_NAME_LENGTH &&
  readString(buffer, 0, DEMO_MAGIC.length) === DEMO_MAGIC

/** The map a demo was played on, from its header. Only for a buffer that isDemoFile accepts. */
export const readDemoMap = (buffer: ArrayBuffer) =>
  readString(buffer, MAP_NAME_OFFSET, MAP_NAME_LENGTH)
