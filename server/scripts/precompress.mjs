// Compresses the files of a built viewer that get much smaller, next to the originals: server/src/site.ts sends those to
// browsers that take them. The two demo parsers alone go from 5.4 MB to 1.2 MB.
//
//   node server/scripts/precompress.mjs <dist>
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress, constants, gzip } from 'node:zlib'

const TYPES = new Set(['.html', '.js', '.css', '.json', '.wasm', '.svg', '.glb'])
const MIN_BYTES = 1024
/** Not worth the disk and the second request form above this share of the size. */
const MAX_SHARE = 0.9

const [root] = process.argv.slice(2)
if (!root) {
  console.error('usage: node server/scripts/precompress.mjs <dist>')
  process.exit(2)
}

const files = (await readdir(root, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile() && TYPES.has(path.extname(entry.name).toLowerCase()))
  .map(entry => path.join(entry.parentPath, entry.name))

let before = 0
let after = 0
const compress = async file => {
  const { size } = await stat(file)
  if (size < MIN_BYTES) return
  const data = await readFile(file)
  // Large map files take minutes at the best quality, for a few percent
  const quality = size > 1024 * 1024 ? 6 : 10
  const [br, gz] = await Promise.all([
    promisify(brotliCompress)(data, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: quality,
        [constants.BROTLI_PARAM_SIZE_HINT]: size,
      },
    }),
    promisify(gzip)(data, { level: 8 }),
  ])
  if (br.length > size * MAX_SHARE) return
  await writeFile(`${file}.br`, br)
  await writeFile(`${file}.gz`, gz)
  before += size
  after += br.length
}

const queue = [...files]
const workers = Array.from({ length: 4 }, async () => {
  while (queue.length > 0) await compress(queue.pop())
})
await Promise.all(workers)
const mb = bytes => (bytes / 1024 / 1024).toFixed(1)
console.log(`compressed ${files.length} files: ${mb(before)} MB to ${mb(after)} MB`)
