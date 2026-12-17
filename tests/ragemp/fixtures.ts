// Синтетические фикстуры: PNG, RPF7 (OPEN), RSC7, gzip/zlib/lz4/zstd, AES-GCM с манифестом.
import { createCipheriv, createHash, randomBytes } from 'crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import * as zlib from 'zlib'
import { compressFrame } from '../../src/main/ragemp/core/lz4'
import { crc32 } from '../../src/main/ragemp/core/validator'

export function tmp(name = 'rm-'): string {
  return mkdtempSync(join(tmpdir(), name))
}

export const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex')
export const md5 = (s: string): string => createHash('md5').update(s).digest('hex')

/** Минимальный валидный PNG w×h RGBA (одноцветный) */
export function png(w = 4, h = 4, color = [255, 0, 0, 255]): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(td))
    return Buffer.concat([len, td, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const raw = Buffer.alloc((w * 4 + 1) * h)
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0
    for (let x = 0; x < w; x++) raw.set(color, y * (w * 4 + 1) + 1 + x * 4)
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

export interface RpfSpec {
  path: string
  data: Buffer
}

/**
 * Синтетический RPF7 с таблицей OPEN: корень + папки + бинарные файлы (без сжатия).
 * Раскладка как в CodeWalker: заголовок, записи по 16 байт, блок имён, данные по 512-байтным блокам.
 */
export function rpf(files: RpfSpec[], encryption: 'open' | 'none' | 'ng' = 'open'): Buffer {
  type Node = { name: string; children: Map<string, Node>; data?: Buffer }
  const root: Node = { name: '', children: new Map() }
  for (const f of files) {
    const parts = f.path.split('/')
    let cur = root
    for (let i = 0; i < parts.length - 1; i++) {
      let n = cur.children.get(parts[i])
      if (!n) {
        n = { name: parts[i], children: new Map() }
        cur.children.set(parts[i], n)
      }
      cur = n
    }
    cur.children.set(parts[parts.length - 1], { name: parts[parts.length - 1], children: new Map(), data: f.data })
  }
  // порядок: BFS — записи детей директории лежат подряд
  const order: Node[] = [root]
  const index = new Map<Node, number>()
  const childIdx = new Map<Node, number>()
  const q: Node[] = [root]
  while (q.length) {
    const n = q.shift()!
    index.set(n, order.indexOf(n))
    const kids = [...n.children.values()].sort((a, b) => a.name.localeCompare(b.name))
    childIdx.set(n, order.length)
    for (const k of kids) {
      order.push(k)
      if (!k.data) q.push(k)
    }
  }
  const names: Buffer[] = []
  let nameOff = 0
  const nameOffsets = new Map<Node, number>()
  for (const n of order) {
    nameOffsets.set(n, nameOff)
    const b = Buffer.from(n.name + '\0', 'utf8')
    names.push(b)
    nameOff += b.length
  }
  const namesBlock = Buffer.concat(names)
  const headerLen = 16 + order.length * 16 + namesBlock.length
  const dataStart = Math.ceil(headerLen / 512) * 512
  let dataOff = dataStart
  const entries = Buffer.alloc(order.length * 16)
  const blobs: Buffer[] = []
  order.forEach((n, i) => {
    const p = i * 16
    if (!n.data) {
      entries.writeUInt32LE(nameOffsets.get(n)!, p)
      entries.writeUInt32LE(0x7fffff00, p + 4)
      entries.writeUInt32LE(childIdx.get(n)!, p + 8)
      entries.writeUInt32LE(n.children.size, p + 12)
    } else {
      const size = n.data.length
      const block = dataOff / 512
      const packed = BigInt(nameOffsets.get(n)!) | (BigInt(size) << 16n) | (BigInt(block) << 40n)
      entries.writeBigUInt64LE(packed, p)
      entries.writeUInt32LE(0, p + 8) // uncompressed size 0 = не сжат
      entries.writeUInt32LE(0, p + 12) // не шифрован
      const padded = Buffer.alloc(Math.ceil(size / 512) * 512)
      n.data.copy(padded)
      blobs.push(padded)
      dataOff += padded.length
    }
  })
  const header = Buffer.alloc(16)
  header.writeUInt32LE(0x37465052, 0)
  header.writeUInt32LE(order.length, 4)
  header.writeUInt32LE(namesBlock.length, 8)
  header.writeUInt32LE(encryption === 'open' ? 0x4e45504f : encryption === 'ng' ? 0x0feffffff : 0, 12)
  const head = Buffer.concat([header, entries, namesBlock])
  const pad = Buffer.alloc(dataStart - head.length)
  return Buffer.concat([head, pad, ...blobs])
}

/** RSC7: версия + system-сегмент 512 байт (флаг бит 27 → 1 × 0x200) + raw deflate */
export function rsc7(version = 13, payload = randomBytes(512)): Buffer {
  const h = Buffer.alloc(16)
  h.writeUInt32LE(0x37435352, 0)
  h.writeUInt32LE(version, 4)
  h.writeUInt32LE(1 << 27, 8) // 512 bytes system
  h.writeUInt32LE(0, 12)
  return Buffer.concat([h, zlib.deflateRawSync(payload)])
}

export const gzip = (b: Buffer): Buffer => zlib.gzipSync(b)
export const zlibC = (b: Buffer): Buffer => zlib.deflateSync(b)
export const lz4 = (b: Buffer): Buffer => Buffer.from(compressFrame(b, { contentSize: true, contentChecksum: true, blockChecksum: true }))
export const zstd = (b: Buffer): Buffer | null => {
  const z = zlib as unknown as { zstdCompressSync?: (b: Buffer) => Buffer }
  return typeof z.zstdCompressSync === 'function' ? z.zstdCompressSync(b) : null
}

export function aesGcm(plain: Buffer, key: Buffer, iv = randomBytes(12)): { data: Buffer; iv: string } {
  const c = createCipheriv('aes-256-gcm', key, iv)
  const enc = Buffer.concat([c.update(plain), c.final()])
  return { data: Buffer.concat([enc, c.getAuthTag()]), iv: iv.toString('hex') }
}

export const JS = Buffer.from(
  `// client script\nconst mp = global.mp;\nmp.events.add('render', () => {\n  const x = 1;\n  console.log('tick', x);\n});\nfunction helper(a, b) { return a + b; }\nmodule.exports = { helper };\n`,
  'utf8'
)
export const HTML = Buffer.from('<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>Phone</title><link rel="stylesheet" href="style.css"></head><body><div id="app"></div><script src="index.js"></script></body></html>\n', 'utf8')
export const CSS = Buffer.from('body { margin: 0; background: #111; }\n.app { display: flex; color: #fff; }\n#phone { width: 320px; }\n@media (max-width: 600px) { .app { display: block; } }\n', 'utf8')
export const JSON_DOC = Buffer.from(JSON.stringify({ name: 'inventory', items: [1, 2, 3], nested: { ok: true } }), 'utf8')

/** Папка в стиле client_resources/<server>/<32hex> + .storage */
export function cacheDir(entries: Record<string, Buffer>, withStorage = true): { root: string; server: string } {
  const root = tmp('rm-cache-')
  const server = join(root, md5('server'))
  mkdirSync(server)
  if (withStorage) writeFileSync(join(server, '.storage'), '{}')
  for (const [name, data] of Object.entries(entries)) writeFileSync(join(server, name), data)
  return { root, server }
}
