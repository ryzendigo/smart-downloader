// Packs dist/ into a store-uploadable zip. Node-only so it works without the
// `zip` binary, which is absent on plenty of minimal boxes.
import { createWriteStream } from 'node:fs'
import { readdir, stat, readFile } from 'node:fs/promises'
import { deflateRawSync, crc32 } from 'node:zlib'
import { join, relative, sep } from 'node:path'

const DIST = 'dist'
const OUT = 'smart-downloader.zip'

async function walk(dir) {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await walk(p)))
    else out.push(p)
  }
  return out
}

const files = (await walk(DIST)).sort()
if (files.length === 0) {
  console.error('dist/ is empty. Run `npm run build` first.')
  process.exit(1)
}

const chunks = []
const central = []
let offset = 0

for (const file of files) {
  const name = relative(DIST, file).split(sep).join('/')
  const data = await readFile(file)
  const comp = deflateRawSync(data, { level: 9 })
  const sum = crc32(data)
  const nameBuf = Buffer.from(name, 'utf8')

  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(0, 6)
  local.writeUInt16LE(8, 8)
  local.writeUInt32LE(sum, 14)
  local.writeUInt32LE(comp.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(nameBuf.length, 26)
  chunks.push(local, nameBuf, comp)

  const cen = Buffer.alloc(46)
  cen.writeUInt32LE(0x02014b50, 0)
  cen.writeUInt16LE(20, 4)
  cen.writeUInt16LE(20, 6)
  cen.writeUInt16LE(8, 10)
  cen.writeUInt32LE(sum, 16)
  cen.writeUInt32LE(comp.length, 20)
  cen.writeUInt32LE(data.length, 24)
  cen.writeUInt16LE(nameBuf.length, 28)
  cen.writeUInt32LE(offset, 42)
  central.push(cen, nameBuf)

  offset += local.length + nameBuf.length + comp.length
}

const centralBuf = Buffer.concat(central)
const end = Buffer.alloc(22)
end.writeUInt32LE(0x06054b50, 0)
end.writeUInt16LE(files.length, 8)
end.writeUInt16LE(files.length, 10)
end.writeUInt32LE(centralBuf.length, 12)
end.writeUInt32LE(offset, 16)

const stream = createWriteStream(OUT)
for (const c of [...chunks, centralBuf, end]) stream.write(c)
stream.end()

const size = (await stat(OUT).catch(() => null))
console.log(`packed ${files.length} files -> ${OUT}`)
