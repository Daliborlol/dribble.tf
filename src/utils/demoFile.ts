// Every SourceTV demo starts with this.
const DEMO_MAGIC = 'HL2DEMO'
const HEADER_LENGTH = 1072

export const isDemoFile = (buffer: ArrayBuffer) =>
  buffer.byteLength >= HEADER_LENGTH &&
  new TextDecoder().decode(new Uint8Array(buffer, 0, DEMO_MAGIC.length)) === DEMO_MAGIC
