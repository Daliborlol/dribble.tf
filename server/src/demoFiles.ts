import { constants } from 'node:fs'
import { open, rm, stat, statfs, type FileHandle } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'

//
// ─── DEMO FILES ─────────────────────────────────────────────────────────────────
//
// The host's own demo on its way to the guests. The browser that opened it uploads it once, it
// goes to disk as it arrives, and the guests can download it from the first byte on, so everyone
// waits once and not twice. The file goes with its session.
//

const DEMO_MAGIC = Buffer.from('HL2DEMO\0')
/** An upload or download that has not moved for this long is given up. */
const IDLE_MS = 60_000
const CHUNK = 256 * 1024

export type DemoFileInfo = {
  id: string
  /** The demo's key, see SessionSource. */
  demo: string
  size: number
}

export class DemoFile {
  readonly info: DemoFileInfo
  readonly path: string
  state: 'waiting' | 'uploading' | 'ready' | 'failed'
  /** Bytes on disk so far. */
  private received = 0
  private waiters: (() => void)[] = []

  constructor(directory: string, info: DemoFileInfo, state: 'waiting' | 'ready' = 'waiting') {
    this.info = info
    this.path = path.join(directory, `${info.id}.dem`)
    this.state = state
    if (state === 'ready') this.received = info.size
  }

  /** Bytes that are promised to this file and not on the disk yet. */
  get missingBytes() {
    return this.state === 'waiting' || this.state === 'uploading' ? this.info.size - this.received : 0
  }

  private wake() {
    const { waiters } = this
    this.waiters = []
    waiters.forEach(resolve => resolve())
  }

  /** Resolves once more bytes are there, or the upload has ended. */
  private moreThan(position: number): Promise<void> {
    if (this.received > position || this.state === 'ready' || this.state === 'failed') {
      return Promise.resolve()
    }
    return new Promise(resolve => this.waiters.push(resolve))
  }

  /** Takes the body of `request` as the file. Resolves with the HTTP status to answer. */
  async receive(request: IncomingMessage): Promise<number> {
    if (this.state !== 'waiting' && this.state !== 'failed') return 409
    if (Number(request.headers['content-length']) !== this.info.size) return 400

    this.state = 'uploading'
    this.received = 0
    let file: FileHandle | undefined
    let start = Buffer.alloc(0)
    let status = 200

    request.setTimeout(IDLE_MS, () => request.destroy(new Error('idle')))
    try {
      file = await open(this.path, 'w', 0o600)
      // Left open when this stops early, for the answer that says why
      const chunks = request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>
      for await (const chunk of chunks) {
        if (start.length < DEMO_MAGIC.length) {
          start = Buffer.concat([start, chunk.subarray(0, DEMO_MAGIC.length)])
          // Only demos: this is no place to park other files
          const known = Math.min(start.length, DEMO_MAGIC.length)
          if (!start.subarray(0, known).equals(DEMO_MAGIC.subarray(0, known))) {
            status = 415
            break
          }
        }
        if (this.received + chunk.length > this.info.size) {
          status = 413
          break
        }
        // One after another, so the network slows down with the disk
        await writeAll(file, chunk)
        this.received += chunk.length
        this.wake()
      }
      if (status === 200 && this.received !== this.info.size) status = 400
      // The session says that the file is there, so it has to be, also after a power cut
      if (status === 200) await file.sync()
    } catch (error) {
      console.warn(`[live] demo upload failed: ${error instanceof Error ? error.message : error}`)
      status = 500
    }

    await file?.close().catch(() => {})
    this.state = status === 200 ? 'ready' : 'failed'
    this.wake()
    if (status !== 200) await this.delete()
    return status
  }

  /** Sends the file, also while it still arrives. */
  async send(request: IncomingMessage, response: ServerResponse) {
    if (this.state === 'failed') {
      response.writeHead(404).end()
      return
    }

    let gone = false
    let drained = () => {}
    const onGone = () => {
      gone = true
      drained()
      this.wake()
    }
    response.on('close', onGone)
    response.on('error', onGone)
    request.setTimeout(0)
    response.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': this.info.size,
      'Content-Disposition': 'attachment; filename="demo.dem"',
      'X-Content-Type-Options': 'nosniff',
    })
    // Before the first byte is there: an upload through a proxy may arrive only once the proxy has all of it, and the
    // guest's browser would give up on an answer that does not begin
    response.flushHeaders()

    let file: FileHandle | undefined
    try {
      const buffer = Buffer.allocUnsafe(CHUNK)
      let position = 0
      while (position < this.info.size && !gone) {
        await this.moreThan(position)
        const state = this.state as DemoFile['state'] // it has changed while waiting
        if (gone || state === 'failed') break
        if (!file) {
          file = await open(this.path, constants.O_RDONLY)
          response.setTimeout(IDLE_MS, () => response.destroy())
        }
        const { bytesRead } = await file.read(buffer, 0, Math.min(CHUNK, this.received - position), position)
        if (bytesRead === 0) {
          if (state === 'ready') break // shorter than it says: cut off, which the browser reports
          continue
        }
        position += bytesRead
        // A copy: the response may still hold this chunk when the next one is read
        if (!response.write(Buffer.from(buffer.subarray(0, bytesRead))) && !gone) {
          await new Promise<void>(resolve => {
            drained = resolve
            response.once('drain', resolve)
          })
          response.off('drain', drained)
        }
      }
      // Ended early the browser sees a failed download and not a short file
      if (position === this.info.size) response.end()
      else response.destroy()
    } catch {
      response.destroy()
    } finally {
      await file?.close().catch(() => {})
    }
  }

  /** Gives up on a file that is not wanted any more, or does not come. An upload that runs ends by itself. */
  fail() {
    if (this.state !== 'waiting') return
    this.state = 'failed'
    this.wake()
  }

  /** Never rejects: a file that stays is a pity, and no reason to stop anything. */
  async delete() {
    await rm(this.path, { force: true }).catch(error => console.error('[live] a demo file could not be deleted', error))
  }
}

/** A write to a full disk can take a part of the bytes and say so only by their number. */
const writeAll = async (file: FileHandle, chunk: Buffer) => {
  let offset = 0
  while (offset < chunk.length) {
    const { bytesWritten } = await file.write(chunk, offset)
    if (bytesWritten === 0) throw new Error('nothing was written')
    offset += bytesWritten
  }
}

/** Bytes free on the disk of `directory`; plenty where that cannot be told. */
export const freeBytes = async (directory: string): Promise<number> => {
  try {
    const { bavail, bsize } = await statfs(directory)
    return bavail * bsize
  } catch {
    return Infinity
  }
}

export const fileSizeOf = async (file: string): Promise<number | null> => {
  try {
    return (await stat(file)).size
  } catch {
    return null
  }
}
