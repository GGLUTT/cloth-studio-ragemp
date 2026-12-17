import { createHash } from 'crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs'
import { basename, dirname, join, relative } from 'path'
import type { RmFile, RmScanResult, RmStats } from '@shared/ragemp'
import { HASH_CONCURRENCY, HEADER_HEX_BYTES, HEAD_BYTES, MAX_SCAN_DEPTH, PROGRESS_BATCH } from './constants'
import { compressionOf, detectFormat, isReadable } from './detector'
import { entropy, entropyUpperBound, isNearRandom, printableRatio, readHead } from './inspector'
import { classify } from './classifier'
import { hashFile } from './validator'

/**
 * CacheScanner — рекурсивный обход только на чтение:
 *  1) listing: stat всех файлов (быстро, без чтения содержимого);
 *  2) inspecting: первые 64 КиБ → формат, энтропия, предварительный статус;
 *  3) hashing: sha256 потоком, ограниченная параллельность; результаты прошлого
 *     сканирования (size + mtime совпали) берутся из индекса без повторного хэширования.
 * Результаты уходят пакетами через onProgress — интерфейс не ждёт конца.
 */

export interface ScanOptions {
  root: string
  /** файл индекса для повторного использования хэшей */
  indexFile?: string
  rehash?: boolean
  isCancelled?(): boolean
  onProgress?(batch: RmFile[], phase: 'listing' | 'inspecting' | 'hashing' | 'done', stats: RmStats, done: number, total: number): void
  onWarn?(msg: string): void
}

interface IndexEntry {
  size: number
  mtime: number
  sha256: string
}

const HEX32 = /^[0-9a-f]{32}$/i

export function fileId(absPath: string): string {
  return createHash('sha1').update(absPath.toLowerCase()).digest('hex').slice(0, 20)
}

export function emptyStats(): RmStats {
  return { totalFiles: 0, totalBytes: 0, recognized: 0, compressed: 0, encryptedSuspected: 0, decoded: 0, unsupported: 0, exported: 0, formats: {}, statuses: {}, hashed: 0 }
}

export function computeStats(files: Iterable<RmFile>): RmStats {
  const s = emptyStats()
  for (const f of files) {
    s.totalFiles++
    s.totalBytes += f.sizeBytes
    if (f.sha256) s.hashed++
    if (f.detection.format !== 'unknown') s.recognized++
    if (f.compression !== 'none' && f.compression !== 'unknown') s.compressed++
    if (f.encryption === 'suspected' || f.encryption === 'confirmed') s.encryptedSuspected++
    if (f.status === 'decoded' || f.status === 'decompressed' || f.status === 'recovered-from-source') s.decoded++
    if (f.status === 'unsupported-format' || f.status === 'encrypted-key-required') s.unsupported++
    if (f.outputPath) s.exported++
    s.formats[f.detection.format] = (s.formats[f.detection.format] ?? 0) + 1
    s.statuses[f.status] = (s.statuses[f.status] ?? 0) + 1
  }
  return s
}

/** Первичная классификация файла по заголовку (без хэша) */
export function inspectFile(absPath: string, root: string, size: number, st: { birthtimeMs: number; mtimeMs: number }, looksLikeRageCache: boolean): RmFile {
  const name = basename(absPath)
  const head = size > 0 ? readHead(absPath, HEAD_BYTES) : Buffer.alloc(0)
  const detection = detectFormat(head, size)
  const ent = entropy(head)
  const entMax = entropyUpperBound(head.length)
  const sensitive = name === '.storage' || /^\.?(storage|session|token|credential)/i.test(name)
  const compression = compressionOf(detection)
  const opaque = detection.format === 'unknown'
  // «похоже на шифротекст»: нераспознано и энтропия в пределах 0.05 бит от максимума для такого объёма
  const nearRandom = opaque && isNearRandom(ent, head.length)
  const encryption: RmFile['encryption'] = opaque ? (nearRandom ? 'suspected' : 'unknown') : 'none'
  let status: RmFile['status']
  let statusDetail: string
  if (sensitive) {
    status = 'sensitive-skipped'
    statusDetail = 'Client-side storage: not exported automatically (may contain tokens or personal data)'
  } else if (!opaque) {
    status = 'recognized'
    statusDetail = isReadable(detection) ? `${detection.label} — readable as-is` : compression !== 'none' ? `${detection.label} — decompression supported` : `${detection.label} (${detection.confidence})`
  } else if (nearRandom && looksLikeRageCache && HEX32.test(name)) {
    status = 'encrypted-key-required'
    statusDetail = `Opaque content in RAGE MP 1.1 cache layout (entropy ${ent.toFixed(3)}, random-data bound ${entMax.toFixed(3)}); no authorized decoder`
  } else if (nearRandom) {
    status = 'unsupported-format'
    statusDetail = `No known signature; statistically near-random (entropy ${ent.toFixed(3)}, random-data bound ${entMax.toFixed(3)}) — compressed or encrypted, not provable from bytes alone`
  } else {
    status = 'unsupported-format'
    statusDetail = `No known signature (entropy ${ent.toFixed(3)}, random-data bound ${entMax.toFixed(3)})`
  }
  const relDir = relative(root, dirname(absPath)).replace(/\\/g, '/')
  return {
    id: fileId(absPath),
    cacheName: name,
    relDir,
    absPath,
    sizeBytes: size,
    createdAt: Math.round(st.birthtimeMs),
    modifiedAt: Math.round(st.mtimeMs),
    sha256: null,
    detection,
    compression,
    encryption,
    entropy: Number(ent.toFixed(4)),
    entropyMax: Number(entMax.toFixed(4)),
    printableRatio: Number(printableRatio(head).toFixed(3)),
    header: head.subarray(0, HEADER_HEX_BYTES).toString('hex'),
    category: sensitive ? 'unknown' : classify(detection, null),
    sensitive,
    status,
    statusDetail,
    originalPath: null,
    pathSource: null,
    outputPath: null,
    verified: false,
    recoveryMethod: null
  }
}

function loadIndex(file?: string): Record<string, IndexEntry> {
  if (!file || !existsSync(file)) return {}
  try {
    const j = JSON.parse(readFileSync(file, 'utf8')) as { version: number; entries: Record<string, IndexEntry> }
    return j.version === 1 && j.entries ? j.entries : {}
  } catch {
    return {}
  }
}

function saveIndex(file: string | undefined, entries: Record<string, IndexEntry>): void {
  if (!file) return
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ version: 1, entries }), 'utf8')
  } catch {
    /* индекс — только ускорение, ошибка не критична */
  }
}

export async function scanCache(o: ScanOptions): Promise<RmScanResult> {
  const t0 = Date.now()
  const warnings: string[] = []
  const warn = (m: string): void => {
    warnings.push(m)
    o.onWarn?.(m)
  }
  const cancelled = (): boolean => o.isCancelled?.() ?? false
  const root = o.root
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`Not a directory: ${root}`)

  // --- 1. listing ---
  type Listed = { abs: string; size: number; birth: number; mtime: number }
  const listed: Listed[] = []
  let hexDirs = 0
  let hexFiles = 0
  let storages = 0
  const walk = (dir: string, depth: number): void => {
    if (cancelled() || depth > MAX_SCAN_DEPTH) return
    let names: import('fs').Dirent[]
    try {
      names = readdirSync(dir, { withFileTypes: true })
    } catch (e) {
      warn(`${dir}: ${(e as Error).message}`)
      return
    }
    for (const d of names) {
      const p = join(dir, d.name)
      if (d.isDirectory()) {
        if (HEX32.test(d.name)) hexDirs++
        walk(p, depth + 1)
      } else if (d.isFile()) {
        try {
          const st = statSync(p)
          listed.push({ abs: p, size: st.size, birth: st.birthtimeMs, mtime: st.mtimeMs })
          if (HEX32.test(d.name)) hexFiles++
          if (d.name === '.storage') storages++
        } catch (e) {
          warn(`${p}: ${(e as Error).message}`)
        }
      }
    }
  }
  walk(root, 0)
  const looksLikeRageCache = listed.length > 0 && hexFiles / listed.length >= 0.5 && (hexDirs > 0 || HEX32.test(basename(root)) || storages > 0)
  const files = new Map<string, RmFile>()
  o.onProgress?.([], 'listing', computeStats(files.values()), 0, listed.length)

  // --- 2. inspecting ---
  let batch: RmFile[] = []
  const flush = (phase: 'inspecting' | 'hashing', done: number, total: number): void => {
    if (batch.length === 0 && phase === 'inspecting') return
    o.onProgress?.(batch, phase, computeStats(files.values()), done, total)
    batch = []
  }
  for (let i = 0; i < listed.length; i++) {
    if (cancelled()) break
    const l = listed[i]
    try {
      const f = inspectFile(l.abs, root, l.size, { birthtimeMs: l.birth, mtimeMs: l.mtime }, looksLikeRageCache)
      files.set(f.id, f)
      batch.push(f)
    } catch (e) {
      warn(`${l.abs}: ${(e as Error).message}`)
    }
    if (batch.length >= PROGRESS_BATCH) flush('inspecting', i + 1, listed.length)
    // не держим цикл событий: раз в пакет отдаём управление
    if (i % PROGRESS_BATCH === 0) await new Promise((r) => setImmediate(r))
  }
  flush('inspecting', listed.length, listed.length)

  // --- 3. hashing (bounded concurrency, индекс для повторных сканирований) ---
  const index = o.rehash ? {} : loadIndex(o.indexFile)
  const nextIndex: Record<string, IndexEntry> = {}
  let reused = 0
  const queue = [...files.values()]
  let qi = 0
  let hashed = 0
  const worker = async (): Promise<void> => {
    while (qi < queue.length && !cancelled()) {
      const f = queue[qi++]
      const key = f.absPath.toLowerCase()
      const old = index[key]
      if (old && old.size === f.sizeBytes && old.mtime === f.modifiedAt) {
        f.sha256 = old.sha256
        reused++
      } else {
        try {
          f.sha256 = await hashFile(f.absPath, cancelled)
        } catch (e) {
          if (!cancelled()) warn(`${f.cacheName}: hash failed — ${(e as Error).message}`)
          continue
        }
      }
      nextIndex[key] = { size: f.sizeBytes, mtime: f.modifiedAt, sha256: f.sha256 }
      hashed++
      batch.push(f)
      if (batch.length >= PROGRESS_BATCH) flush('hashing', hashed, queue.length)
    }
  }
  await Promise.all(Array.from({ length: HASH_CONCURRENCY }, worker))
  flush('hashing', hashed, queue.length)
  // сохраняем индекс даже при отмене — что успели, пригодится при продолжении
  saveIndex(o.indexFile, { ...index, ...nextIndex })

  const partial = cancelled()
  const result: RmScanResult = {
    root,
    files: [...files.values()].sort((a, b) => (a.relDir + '/' + a.cacheName).localeCompare(b.relDir + '/' + b.cacheName)),
    stats: computeStats(files.values()),
    warnings,
    elapsedMs: Date.now() - t0,
    partial,
    reused,
    looksLikeRageCache
  }
  o.onProgress?.([], 'done', result.stats, hashed, queue.length)
  return result
}
