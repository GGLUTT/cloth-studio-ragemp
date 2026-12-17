import { createHash } from 'crypto'
import { closeSync, createReadStream, createWriteStream, existsSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync } from 'fs'
import { basename, join } from 'path'
import type { ArchiveEncryption, ArchiveNode } from '@shared/types'

/**
 * Чистая Node-реализация работы с .rpf без движка:
 *  - поиск архивов на диске и чтение заголовка RPF7 (версия, число записей, шифрование);
 *  - копирование архива целиком через .partial с проверкой размера/хэша.
 * Вложенные архивы и файлы внутри RPF умеет только движок (CodeWalker) — здесь они не раскрываются.
 */

const RPF7 = 0x52504637 // "RPF7" little-endian как uint32 → читаем как BE для наглядности

export interface RpfHeader {
  version: number
  entryCount: number
  namesLength: number
  encryption: ArchiveEncryption
}

export function readRpfHeader(file: string): RpfHeader {
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(16)
    const n = readSync(fd, buf, 0, 16, 0)
    if (n < 16) throw new Error('файл короче заголовка RPF')
    const magic = buf.readUInt32BE(0)
    if (magic !== RPF7) throw new Error('не RPF7 (сигнатура ' + buf.toString('latin1', 0, 4) + ')')
    const encRaw = buf.readUInt32LE(12)
    const encryption: ArchiveEncryption =
      encRaw === 0 ? 'none' : encRaw === 0x4e45504f ? 'open' : encRaw === 0x0ffffff9 ? 'aes' : encRaw === 0x0feffffff ? 'ng' : 'unknown'
    return { version: 7, entryCount: buf.readUInt32LE(4), namesLength: buf.readUInt32LE(8), encryption }
  } finally {
    closeSync(fd)
  }
}

/** Все .rpf в корне (файл или папка, рекурсивно). Возвращает плоский список узлов без вложенных. */
export function scanDisk(roots: string[], onWarn: (w: string) => void): ArchiveNode[] {
  const out: ArchiveNode[] = []
  const seen = new Set<string>()
  const visit = (p: string, depth: number): void => {
    let st
    try {
      st = statSync(p)
    } catch (e) {
      onWarn(`${p}: ${(e as Error).message}`)
      return
    }
    if (st.isFile()) {
      if (!/\.rpf$/i.test(p) || seen.has(p.toLowerCase())) return
      seen.add(p.toLowerCase())
      try {
        const h = readRpfHeader(p)
        out.push({
          id: p, name: basename(p), diskPath: p, innerPath: '', sizeBytes: st.size,
          encryption: h.encryption, version: h.version, files: h.entryCount, dirs: 0, children: []
        })
      } catch (e) {
        out.push({
          id: p, name: basename(p), diskPath: p, innerPath: '', sizeBytes: st.size,
          encryption: 'unknown', version: 0, files: -1, dirs: 0, children: [], error: (e as Error).message
        })
      }
      return
    }
    if (!st.isDirectory() || depth > 12) return
    let names: string[]
    try {
      names = readdirSync(p)
    } catch (e) {
      onWarn(`${p}: ${(e as Error).message}`)
      return
    }
    for (const n of names) visit(join(p, n), depth + 1)
  }
  for (const r of roots) visit(r, 0)
  return out.sort((a, b) => a.diskPath.localeCompare(b.diskPath))
}

export interface CopyOptions {
  verifyHash: boolean
  onProgress(done: number, total: number): void
  isCancelled(): boolean
}

/**
 * Копия файла через <dst>.partial: пишем, проверяем размер (+sha256 при verifyHash),
 * только потом переименовываем. Незавершённый .partial удаляется.
 */
export async function copyWithPartial(src: string, dst: string, o: CopyOptions): Promise<{ sizeBytes: number; sha256?: string }> {
  mkdirSync(join(dst, '..'), { recursive: true })
  const partial = dst + '.partial'
  const total = statSync(src).size
  const hash = o.verifyHash ? createHash('sha256') : null
  let done = 0
  try {
    await new Promise<void>((resolve, reject) => {
      const rs = createReadStream(src, { highWaterMark: 4 * 1024 * 1024 })
      const ws = createWriteStream(partial)
      rs.on('data', (chunk: Buffer | string) => {
        if (o.isCancelled()) {
          rs.destroy(new Error('Остановлено пользователем'))
          return
        }
        done += chunk.length
        hash?.update(chunk)
        o.onProgress(done, total)
      })
      rs.on('error', reject)
      ws.on('error', reject)
      ws.on('finish', resolve)
      rs.pipe(ws)
    })
    const written = statSync(partial).size
    if (written !== total) throw new Error(`размер не совпал: записано ${written} из ${total}`)
    if (o.verifyHash) {
      // хэш записанного файла должен совпасть с хэшем потока-источника
      const back = await hashFile(partial)
      const expect = hash!.digest('hex')
      if (back !== expect) throw new Error('sha256 записанного файла не совпал с источником')
      readRpfHeader(partial) // заголовок на месте
      if (existsSync(dst)) rmSync(dst, { force: true })
      renameSync(partial, dst)
      return { sizeBytes: written, sha256: expect }
    }
    readRpfHeader(partial)
    if (existsSync(dst)) rmSync(dst, { force: true })
    renameSync(partial, dst)
    return { sizeBytes: written }
  } catch (e) {
    rmSync(partial, { force: true })
    throw e
  }
}

export function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(file, { highWaterMark: 4 * 1024 * 1024 })
      .on('data', (c) => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')))
  })
}
