import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { isSessionId } from '../../src/live/shared/protocol.ts'

//
// ─── STORAGE ────────────────────────────────────────────────────────────────────
//
// One folder per session: session.json with the board and the people, and its demo files. The
// age of session.json says when the session was last used.
//

const FILE = 'session.json'

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

export type StoredSession = {
  id: string
  usedAt: number
  /** Bytes of session.json, and of the demo files next to it. */
  board: number
  files: number
}

export class Storage {
  readonly directory: string
  /** Sessions whose last version is on the disk. A write that was under way must not replace it with an older one. */
  private readonly finished = new Set<string>()

  constructor(directory: string) {
    this.directory = path.resolve(directory)
  }

  /** Rejects when the folder cannot be used: it may exist and still belong to someone else. */
  async init() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    await readdir(this.directory)
    await this.probe()
  }

  /** Writes and deletes a small file. Rejects when that does not work, as on a full disk. */
  async probe() {
    const file = path.join(this.directory, `.probe-${process.pid}`)
    await writeFile(file, 'x')
    await rm(file, { force: true })
  }

  /** Only for ids that isSessionId accepts: they become a folder name. */
  folderOf(id: string) {
    if (!isSessionId(id)) throw new Error('not a session id')
    return path.join(this.directory, id)
  }

  /** Null when there is no such session, or its file is broken. Rejects when the disk has a problem right now. */
  async read(id: string): Promise<unknown> {
    let text: string
    try {
      text = await readFile(path.join(this.folderOf(id), FILE), 'utf8')
    } catch (error) {
      if (isMissing(error)) return null
      throw error
    }
    try {
      return JSON.parse(text) as unknown
    } catch (error) {
      console.error(`[live] the file of session ${id} is broken`, error)
      return null
    }
  }

  /** Whole or not at all: a crash in the middle leaves the older version. Resolves with the bytes written. */
  async write(id: string, value: unknown): Promise<number> {
    const text = JSON.stringify(value)
    const folder = this.folderOf(id)
    await mkdir(folder, { recursive: true, mode: 0o700 })
    const temporary = path.join(folder, `${FILE}.tmp`)
    await writeFile(temporary, text, { mode: 0o600 })
    // Checked and renamed in one go: writeSync cannot come in between
    if (this.finished.has(id)) await rm(temporary, { force: true })
    else renameSync(temporary, path.join(folder, FILE))
    return Buffer.byteLength(text)
  }

  /** The last version, for the moment the process ends and nothing can be waited for. */
  writeSync(id: string, value: unknown) {
    const folder = this.folderOf(id)
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    const temporary = path.join(folder, `${FILE}.exit.tmp`)
    writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 })
    renameSync(temporary, path.join(folder, FILE))
    this.finished.add(id)
  }

  async delete(id: string) {
    await rm(this.folderOf(id), { recursive: true, force: true })
  }

  /** Every stored session. */
  async list(): Promise<StoredSession[]> {
    const sessions: StoredSession[] = []
    for (const id of (await readdir(this.directory)).filter(isSessionId)) {
      const folder = path.join(this.directory, id)
      const session: StoredSession = { id, usedAt: 0, board: 0, files: 0 }
      let newest = 0
      for (const name of await readdir(folder).catch(() => [] as string[])) {
        const info = await stat(path.join(folder, name)).catch(() => null)
        if (!info) continue
        newest = Math.max(newest, info.mtimeMs)
        if (name === FILE) session.usedAt = info.mtimeMs
        if (name.endsWith('.dem')) session.files += info.size
        else session.board += info.size
      }
      // A folder whose session.json never came is as old as its newest file
      session.usedAt ||= newest || ((await stat(folder).catch(() => null))?.mtimeMs ?? 0)
      sessions.push(session)
    }
    return sessions
  }

  /** The demo files in a session's folder, by the id in their name. Rejects when the folder cannot be read right now. */
  async demoFiles(id: string): Promise<{ fileId: string; size: number }[]> {
    const folder = this.folderOf(id)
    const files: { fileId: string; size: number }[] = []
    for (const name of await readdir(folder)) {
      const fileId = /^([A-Za-z0-9]{16})\.dem$/.exec(name)?.[1]
      if (fileId) files.push({ fileId, size: (await stat(path.join(folder, name))).size })
    }
    return files
  }
}
