import { closeSync, openSync, readSync, statSync } from 'fs'
import type { RmRpfInfo } from '@shared/ragemp'

/**
 * RpfReader (Node-часть): заголовок RPF7 и таблица записей для архивов без шифрования
 * таблицы (NONE / OPEN — моды и серверные паки). Структура зеркалит CodeWalker RpfFile.ReadHeader.
 * AES/NG-таблицы (архивы самой игры) здесь не читаются — это делает движок с ключами GTA V.
 */

const RPF7_LE = 0x37465052

export interface RpfTocEntry {
  name: string
  path: string
  kind: 'dir' | 'binary' | 'resource'
  /** для файлов: размер в архиве (байт) */
  size: number
  /** для binary: размер распакованного (0 — не сжат) */
  uncompressedSize: number
  encrypted: boolean
  offset: number
  systemFlags?: number
  graphicsFlags?: number
}

export interface RpfToc {
  version: number
  encryption: RmRpfInfo['encryption']
  entryCount: number
  namesLength: number
  entries: RpfTocEntry[]
}

export function encryptionName(raw: number): RmRpfInfo['encryption'] {
  return raw === 0 ? 'none' : raw === 0x4e45504f ? 'open' : raw === 0x0ffffff9 ? 'aes' : raw === 0x0feffffff ? 'ng' : 'unknown'
}

export class RpfError extends Error {}

/** Прочитать заголовок и, если таблица не шифрована, все записи с путями. */
export function readRpfToc(file: string, maxEntries = 2_000_000): RpfToc {
  const size = statSync(file).size
  const fd = openSync(file, 'r')
  try {
    const head = Buffer.alloc(16)
    if (readSync(fd, head, 0, 16, 0) < 16) throw new RpfError('file shorter than RPF7 header')
    if (head.readUInt32LE(0) !== RPF7_LE) throw new RpfError('not an RPF7 archive')
    const entryCount = head.readUInt32LE(4)
    const namesLength = head.readUInt32LE(8)
    const encryption = encryptionName(head.readUInt32LE(12))
    const toc: RpfToc = { version: 7, encryption, entryCount, namesLength, entries: [] }
    if (entryCount === 0 || entryCount > maxEntries) throw new RpfError(`implausible entry count ${entryCount}`)
    if (16 + entryCount * 16 + namesLength > size) throw new RpfError('entry table exceeds file size')
    if (encryption !== 'none' && encryption !== 'open') return toc // таблица зашифрована — только заголовок
    const entries = Buffer.alloc(entryCount * 16)
    readSync(fd, entries, 0, entries.length, 16)
    const names = Buffer.alloc(namesLength)
    readSync(fd, names, 0, names.length, 16 + entries.length)
    const nameAt = (off: number): string => {
      if (off >= names.length) throw new RpfError('name offset outside names block')
      let end = names.indexOf(0, off)
      if (end < 0) end = names.length
      return names.toString('utf8', off, Math.min(end, off + 256))
    }
    type Raw = { kind: 'dir' | 'binary' | 'resource'; name: string; idx: number; count: number; size: number; usize: number; off: number; enc: boolean; sf?: number; gf?: number }
    const raw: Raw[] = []
    for (let i = 0; i < entryCount; i++) {
      const p = i * 16
      const x = entries.readUInt32LE(p + 4)
      if (x === 0x7fffff00) {
        raw.push({ kind: 'dir', name: nameAt(entries.readUInt32LE(p)), idx: entries.readUInt32LE(p + 8), count: entries.readUInt32LE(p + 12), size: 0, usize: 0, off: 0, enc: false })
      } else if ((x & 0x80000000) === 0) {
        const lo = entries.readUInt32LE(p)
        const hi = entries.readUInt32LE(p + 4)
        const nameOff = lo & 0xffff
        const fsize = ((lo >>> 16) | ((hi & 0xff) << 16)) >>> 0
        const foff = (hi >>> 8) & 0xffffff
        const usize = entries.readUInt32LE(p + 8)
        const encType = entries.readUInt32LE(p + 12)
        if (encType !== 0 && encType !== 1) throw new RpfError(`bad binary entry #${i}`)
        raw.push({ kind: 'binary', name: nameAt(nameOff), idx: 0, count: 0, size: fsize, usize, off: foff, enc: encType === 1 })
      } else {
        const nameOff = entries.readUInt16LE(p)
        const fsize = entries[p + 2] | (entries[p + 3] << 8) | (entries[p + 4] << 16)
        const foff = (entries[p + 5] | (entries[p + 6] << 8) | (entries[p + 7] << 16)) & 0x7fffff
        raw.push({
          kind: 'resource', name: nameAt(nameOff), idx: 0, count: 0, size: fsize, usize: 0, off: foff, enc: false,
          sf: entries.readUInt32LE(p + 8), gf: entries.readUInt32LE(p + 12)
        })
      }
    }
    if (raw[0]?.kind !== 'dir') throw new RpfError('first entry is not the root directory')
    // обход дерева: записи директории лежат подряд начиная с idx
    const out: RpfTocEntry[] = []
    const visited = new Set<number>()
    const walk = (dirIndex: number, prefix: string, depth: number): void => {
      if (visited.has(dirIndex) || depth > 32) throw new RpfError('cyclic directory table')
      visited.add(dirIndex)
      const d = raw[dirIndex]
      for (let k = d.idx; k < d.idx + d.count; k++) {
        const e = raw[k]
        if (!e) throw new RpfError('directory child index out of range')
        const path = prefix ? `${prefix}/${e.name}` : e.name
        out.push({ name: e.name, path, kind: e.kind, size: e.size, uncompressedSize: e.usize, encrypted: e.enc, offset: e.off * 512, systemFlags: e.sf, graphicsFlags: e.gf })
        if (e.kind === 'dir') walk(k, path, depth + 1)
      }
    }
    walk(0, '', 0)
    toc.entries = out
    return toc
  } finally {
    closeSync(fd)
  }
}

export function rpfInfo(file: string): RmRpfInfo {
  const sizeBytes = statSync(file).size
  try {
    const toc = readRpfToc(file)
    const files = toc.entries.filter((e) => e.kind !== 'dir')
    return {
      path: file,
      sizeBytes,
      version: toc.version,
      encryption: toc.encryption,
      entryCount: toc.entryCount,
      namesLength: toc.namesLength,
      tocParsed: toc.encryption === 'none' || toc.encryption === 'open',
      files: files.length,
      dirs: toc.entries.length - files.length,
      sampleNames: files.slice(0, 12).map((e) => e.path)
    }
  } catch (e) {
    return { path: file, sizeBytes, version: 0, encryption: 'unknown', entryCount: 0, namesLength: 0, tocParsed: false, files: 0, dirs: 0, sampleNames: [], error: (e as Error).message }
  }
}

/** Похоже ли на dlc.rpf: в корне есть setup2.xml или content.xml */
export function looksLikeDlc(toc: RpfToc): boolean {
  return toc.entries.some((e) => /^(setup2|content)\.xml$/i.test(e.path))
}
