import { createHash } from 'crypto'
import { existsSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import type { RmDecodeResult, RmDetection, RmFile, RmRecoveredFile, RmRecoveryManifest, RmStatus } from '@shared/ragemp'
import { MAX_IN_MEMORY_BYTES } from './constants'
import { classify } from './classifier'
import { decompressBuffer, decompressToFile, DecompressError, SUPPORTED_DECOMPRESSION } from './compression'
import { DecryptionRegistry, type KeyManifestEntry } from './decryption'
import { detectFormat } from './detector'
import { ExportManager, type WriteResult } from './exporter'
import { isNearRandom, readHead } from './inspector'
import { loadMappingFile, PathReconstructor, probeNameDerivation } from './paths'
import { looksLikeDlc, readRpfToc } from './rpf'
import { computeStats } from './scanner'
import { hashFile, validateFile } from './validator'

/**
 * CacheRecoveryEngine — конвейер:
 *   metadata → detect → container → compression → encryption → decoder → validate → classify → path → export.
 * Статус файла меняется только по результату реальной проверки.
 */

export interface RecoveryOptions {
  cacheRoot: string
  files: RmFile[]
  outputDir: string
  includeUnknown?: boolean
  mappingFiles?: string[]
  /** авторизованные исходники: relativePath → { absPath, sha256 } */
  sourceIndex?: Map<string, { absPath: string; sha256: string; relativePath: string }>
  isCancelled?(): boolean
  onProgress?(fraction: number, detail: string): void
  onFile?(file: RmFile): void
  log?(level: 'info' | 'warn' | 'error', text: string): void
}

export class CancelledError extends Error {
  constructor() {
    super('cancelled')
  }
}

const sha256Of = (b: Buffer): string => createHash('sha256').update(b).digest('hex')

export async function recoverFiles(o: RecoveryOptions): Promise<RmDecodeResult> {
  const cancelled = (): boolean => o.isCancelled?.() ?? false
  const log = (level: 'info' | 'warn' | 'error', text: string): void => o.log?.(level, text)
  const warnings: string[] = []
  const recovered: RmRecoveredFile[] = []
  const exporter = new ExportManager(o.outputDir, cancelled)
  const totalBytes = o.files.reduce((s, f) => s + f.sizeBytes, 0)
  exporter.init(Math.round(totalBytes * 1.1))
  exporter.log(`recovery start: ${o.files.length} files, ${totalBytes} bytes, root ${o.cacheRoot}`)

  // --- источники путей и ключей ---
  const paths = new PathReconstructor()
  const keys = new DecryptionRegistry()
  for (const mf of o.mappingFiles ?? []) {
    try {
      const m = loadMappingFile(mf)
      paths.addMapping(m, 'user-map')
      if (m.keyManifest) {
        const n = keys.loadManifest(m.keyManifest)
        log('info', `${mf}: key manifest with ${n} entries`)
      }
      log('info', `${mf}: ${m.byCacheName.size + m.bySha256.size} path mappings` + (m.errors.length ? `, ${m.errors.length} rejected` : ''))
      for (const e of m.errors.slice(0, 20)) warnings.push(`${mf}: ${e}`)
    } catch (e) {
      warnings.push(`${mf}: ${(e as Error).message}`)
      log('warn', `${mf}: ${(e as Error).message}`)
    }
  }
  if (o.sourceIndex?.size) {
    const names = new Set(o.files.map((f) => f.cacheName.toLowerCase()))
    for (const s of o.sourceIndex.values()) paths.addSourceHash(s.sha256, s.relativePath)
    const probe = probeNameDerivation([...o.sourceIndex.keys()], names)
    if (probe) {
      paths.addNameProbe(probe.map)
      log('info', `name derivation probe: ${probe.variant} matched ${probe.matches} cache names`)
    } else log('info', 'name derivation probe: no variant matched any cache name')
  }

  let doneBytes = 0
  let written = 0
  let skipped = 0
  let failed = 0
  const sourceByRel = new Map<string, { absPath: string; sha256: string }>()
  for (const [rel, s] of o.sourceIndex ?? []) sourceByRel.set(rel.toLowerCase(), s)

  for (let i = 0; i < o.files.length; i++) {
    if (cancelled()) break
    const f = o.files[i]
    const report = (fr: number, d: string): void => o.onProgress?.((doneBytes + fr * f.sizeBytes) / Math.max(1, totalBytes), `${f.cacheName}: ${d}`)
    report(0, 'start')
    try {
      const r = await processOne(f, { exporter, paths, keys, sourceByRel, includeUnknown: !!o.includeUnknown, cancelled, report })
      if (r.written) {
        written++
        recovered.push(r.written)
        exporter.log(`${f.cacheName} → ${r.written.relativePath} [${f.status}] ${f.recoveryMethod ?? ''} verified=${f.verified}`)
      } else {
        skipped++
        exporter.log(`${f.cacheName}: skipped [${f.status}] ${f.statusDetail}`)
      }
    } catch (e) {
      if (e instanceof CancelledError || cancelled()) break
      failed++
      f.status = f.status === 'pending' ? 'corrupted' : f.status
      f.statusDetail = (e as Error).message
      f.verified = false
      exporter.log(`${f.cacheName}: ERROR ${(e as Error).message}`)
      log('error', `${f.cacheName}: ${(e as Error).message}`)
    }
    doneBytes += f.sizeBytes
    o.onFile?.(f)
  }

  const wasCancelled = cancelled()
  const removed = exporter.cleanup()
  if (removed) log('warn', `removed ${removed} unfinished .partial files`)

  const manifest: RmRecoveryManifest = {
    source: 'local-cache',
    generatedAt: new Date().toISOString(),
    cacheRoot: o.cacheRoot,
    outputDir: exporter.outputDir,
    files: o.files.map((f) => ({
      cacheName: f.cacheName,
      sourcePath: f.absPath,
      sha256: f.sha256,
      detectedType: f.detection.label,
      confidence: f.detection.confidence,
      compression: f.compression,
      encryption: f.encryption,
      status: f.status,
      statusDetail: f.statusDetail,
      originalPath: f.originalPath,
      pathSource: f.pathSource,
      outputPath: f.outputPath,
      verified: f.verified,
      method: f.recoveryMethod
    })),
    summary: { ...computeStats(o.files).statuses, written, skipped, failed, cancelled: wasCancelled ? 1 : 0 }
  }
  const manifestPath = exporter.writeManifest(manifest)
  exporter.log(`recovery ${wasCancelled ? 'cancelled' : 'done'}: written ${written}, skipped ${skipped}, failed ${failed}, ${exporter.bytes} bytes`)
  if (wasCancelled) throw new CancelledError()
  return { outputDir: exporter.outputDir, manifestPath, logPath: exporter.logPath, written, skipped, failed, bytes: exporter.bytes, recovered, warnings }
}

interface Ctx {
  exporter: ExportManager
  paths: PathReconstructor
  keys: DecryptionRegistry
  sourceByRel: Map<string, { absPath: string; sha256: string }>
  includeUnknown: boolean
  cancelled(): boolean
  report(fraction: number, detail: string): void
}

function setResult(f: RmFile, status: RmStatus, detail: string, method: string | null, w: WriteResult | null, verified: boolean, detection?: RmDetection): void {
  f.status = status
  f.statusDetail = detail
  f.recoveryMethod = method
  f.outputPath = w?.outputPath ?? null
  f.verified = verified
  if (detection) f.detection = detection
}

function recovery(f: RmFile, w: WriteResult, method: string): RmRecoveredFile {
  return {
    cacheName: f.cacheName,
    sourcePath: f.absPath,
    outputPath: w.outputPath,
    relativePath: w.relativePath,
    category: f.category,
    status: f.status,
    detectedType: f.detection.label,
    sizeBytes: w.bytes,
    sha256: w.sha256,
    verified: f.verified,
    method,
    duplicateOf: w.duplicateOf
  }
}

async function processOne(f: RmFile, c: Ctx): Promise<{ written: RmRecoveredFile | null }> {
  if (c.cancelled()) throw new CancelledError()
  if (!existsSync(f.absPath)) {
    setResult(f, 'corrupted', 'source file disappeared', null, null, false)
    return { written: null }
  }
  if (f.sha256 == null) f.sha256 = await hashFile(f.absPath, c.cancelled)
  const sha = f.sha256

  // 0. чувствительные файлы — никогда автоматически
  if (f.sensitive) {
    setResult(f, 'sensitive-skipped', f.statusDetail, null, null, false)
    return { written: null }
  }

  // 1. путь из надёжных источников (по имени кэша или по sha256 исходного файла)
  const hit = c.paths.resolve(f.cacheName, f.sha256)
  if (hit) {
    f.originalPath = hit.path
    f.pathSource = hit.source
  }
  f.category = classify(f.detection, f.originalPath)

  // 2. оригинал из авторизованных исходников (по совпадению sha256 или известному пути) — без расшифровки кэша
  const src = f.originalPath ? c.sourceByRel.get(f.originalPath.toLowerCase()) : undefined
  if (src && (hit?.source === 'source-match' || hit?.source === 'name-probe' || hit?.source === 'user-map')) {
    const srcHead = readHead(src.absPath, 64 * 1024)
    const srcDet = detectFormat(srcHead, statSync(src.absPath).size)
    f.category = classify(srcDet, f.originalPath)
    const plan = c.exporter.plan(f.category, f.originalPath, f.cacheName, srcDet.extension, src.sha256)
    const w = await c.exporter.writeFile(src.absPath, plan.rel, src.sha256, (d, t) => c.report(0.2 + (0.7 * d) / Math.max(1, t), 'copy from server source'))
    const v = await validateFile(w.outputPath, srcDet, src.sha256, c.cancelled)
    const same = src.sha256 === f.sha256
    setResult(
      f,
      v.ok ? 'recovered-from-source' : 'failed-validation',
      (same ? 'cache content equals server source; ' : 'original taken from server source (cache copy is opaque); ') + (v.ok ? v.checks.join(', ') : v.problems.join('; ')),
      'copy-from-source' + (hit.source === 'name-probe' ? '+name-probe' : ''),
      w,
      v.ok,
      srcDet
    )
    return { written: v.ok ? recovery(f, w, f.recoveryMethod!) : null }
  }

  // 3. манифест ключей → авторизованный провайдер
  const entry = c.keys.entryFor(f.cacheName, f.sha256)
  if (entry) return decryptOne(f, entry, c)

  // 4. сжатие с известной сигнатурой
  if (f.compression !== 'none' && f.compression !== 'unknown' && f.compression !== 'rsc7-deflate') return decompressOne(f, c)

  // 5. RPF
  if (f.detection.format === 'rpf') return copyRpf(f, c)

  // 6. RSC7 и прочие распознанные — копия с проверкой
  if (f.detection.format !== 'unknown') return copyReadable(f, c)

  // 7. непрозрачное содержимое
  if (c.includeUnknown) {
    const plan = c.exporter.plan('unknown', null, f.cacheName, null, sha)
    const w = await c.exporter.writeFile(f.absPath, plan.rel, sha, (d, t) => c.report(d / Math.max(1, t), 'copy (unknown)'))
    f.outputPath = w.outputPath
    f.recoveryMethod = 'copy-unknown'
    f.verified = false // копия проверена по sha256, но содержимое не декодировано — не считаем восстановлением
    f.statusDetail += ' · raw copy kept in unknown/'
    return { written: recovery(f, w, 'copy-unknown') }
  }
  return { written: null }
}

async function copyReadable(f: RmFile, c: Ctx): Promise<{ written: RmRecoveredFile | null }> {
  let det = f.detection
  let extension = det.extension
  let detail = ''
  if (det.format === 'rsc7') {
    extension = det.extension ?? 'rsc7'
    detail = det.extension ? '' : `ambiguous resource type (${det.meta?.types}); kept .rsc7 extension. `
  }
  if (det.format === 'json' && det.confidence !== 'exact') {
    // подтверждаем полным разбором
    if (f.sizeBytes <= 64 * 1024 * 1024) {
      try {
        JSON.parse(readFileSync(f.absPath, 'utf8'))
        det = { ...det, confidence: 'exact', method: 'parse', label: 'JSON document' }
      } catch (e) {
        det = { ...det, format: 'text', label: 'Text (invalid JSON)', extension: 'txt', confidence: 'low', details: (e as Error).message.slice(0, 80) }
        extension = 'txt'
      }
    }
  }
  const plan = c.exporter.plan(f.category, f.originalPath, f.cacheName, extension, f.sha256!)
  const w = await c.exporter.writeFile(f.absPath, plan.rel, f.sha256, (d, t) => c.report((0.8 * d) / Math.max(1, t), 'copy'))
  c.report(0.85, 'validate')
  const v = await validateFile(w.outputPath, det, f.sha256, c.cancelled)
  setResult(f, v.ok ? 'already-readable' : 'failed-validation', detail + (v.ok ? v.checks.join(', ') : v.problems.join('; ')), 'copy', w, v.ok, det)
  return { written: v.ok ? recovery(f, w, 'copy') : null }
}

async function copyRpf(f: RmFile, c: Ctx): Promise<{ written: RmRecoveredFile | null }> {
  let toc
  try {
    toc = readRpfToc(f.absPath)
  } catch (e) {
    setResult(f, 'corrupted', `RPF7 signature but table unreadable: ${(e as Error).message}`, null, null, false)
    return { written: null }
  }
  const dlc = toc.entries.length > 0 && looksLikeDlc(toc)
  let originalPath = f.originalPath
  let detail = ''
  if (!originalPath && dlc) {
    // имя dlc.rpf обосновано содержимым корня (setup2.xml / content.xml) — путь папки остаётся именем кэша
    originalPath = `unmapped/${f.cacheName}/dlc.rpf`
    detail = 'named dlc.rpf because archive root contains setup2.xml/content.xml; folder = cache name. '
  }
  const plan = c.exporter.plan('dlc', originalPath, f.cacheName, 'rpf', f.sha256!)
  const w = await c.exporter.writeFile(f.absPath, plan.rel, f.sha256, (d, t) => c.report((0.85 * d) / Math.max(1, t), 'copy archive'))
  c.report(0.9, 'verify table')
  const v = await validateFile(w.outputPath, f.detection, f.sha256, c.cancelled)
  const tocNote = toc.encryption === 'none' || toc.encryption === 'open' ? `${toc.entries.length} entries` : `${toc.encryption.toUpperCase()} table (needs GTA V keys in engine)`
  setResult(f, v.ok ? 'already-readable' : 'failed-validation', detail + `RPF7 ${tocNote}; ` + (v.ok ? v.checks.join(', ') : v.problems.join('; ')), 'copy-rpf', w, v.ok)
  f.category = 'dlc'
  return { written: v.ok ? recovery(f, w, 'copy-rpf') : null }
}

async function decompressOne(f: RmFile, c: Ctx): Promise<{ written: RmRecoveredFile | null }> {
  const algo = f.compression
  if (!SUPPORTED_DECOMPRESSION.includes(algo)) {
    setResult(f, 'unsupported-format', `${algo} decompression is not available in this runtime`, null, null, false)
    return { written: null }
  }
  const tmp = c.exporter.tempPath(f.cacheName)
  try {
    await decompressToFile(f.absPath, tmp, algo, { isCancelled: c.cancelled, onProgress: (d, t) => c.report((0.6 * d) / Math.max(1, t), `inflate ${algo}`) })
  } catch (e) {
    c.exporter.releaseTemp(tmp)
    if (e instanceof DecompressError) {
      if (e.kind === 'cancelled') throw new CancelledError()
      if (e.kind === 'corrupt' && f.detection.confidence !== 'high') {
        // слабая сигнатура (zlib) не подтвердилась — файл непрозрачный
        f.encryption = isNearRandom(f.entropy, Math.min(f.sizeBytes, 65536)) ? 'suspected' : 'unknown'
        setResult(f, 'unsupported-format', `${algo}-like header but inflate failed (${e.message}); treated as opaque`, null, null, false, { ...f.detection, format: 'unknown', label: 'Unknown', extension: null, confidence: 'low' })
        f.compression = 'unknown'
        return { written: null }
      }
      setResult(f, e.kind === 'limit' ? 'failed-validation' : 'corrupted', `${algo}: ${e.message}`, null, null, false)
      return { written: null }
    }
    throw e
  }
  const innerSize = statSync(tmp).size
  const innerDet = detectFormat(readHead(tmp, 64 * 1024), innerSize)
  const innerSha = await hashFile(tmp, c.cancelled)
  // путь мог быть известен по sha256 распакованного содержимого
  const hit = c.paths.resolve(f.cacheName, f.sha256, innerSha)
  if (hit && !f.originalPath) {
    f.originalPath = hit.path
    f.pathSource = hit.source
  }
  f.category = classify(innerDet, f.originalPath)
  const plan = c.exporter.plan(f.category, f.originalPath, f.cacheName, innerDet.extension, innerSha)
  const w = c.exporter.moveFile(tmp, plan.rel, innerSha)
  c.report(0.9, 'validate')
  const v = await validateFile(w.outputPath, innerDet, innerSha, c.cancelled)
  const method = `${algo}-inflate`
  setResult(
    f,
    v.ok ? 'decompressed' : 'failed-validation',
    `${algo} → ${innerDet.label} (${innerSize} bytes); ` + (v.ok ? v.checks.join(', ') : v.problems.join('; ')) + (innerDet.format === 'unknown' ? '; inner content not recognized' : ''),
    method,
    w,
    v.ok,
    innerDet
  )
  return { written: v.ok ? recovery(f, w, method) : null }
}

async function decryptOne(f: RmFile, entry: KeyManifestEntry, c: Ctx): Promise<{ written: RmRecoveredFile | null }> {
  f.encryption = 'confirmed'
  const provider = c.keys.providerFor(entry)
  if (!provider || !provider.info.available) {
    setResult(f, 'encrypted-key-required', provider ? `${provider.info.id}: ${provider.info.note}` : `no provider for algorithm "${entry.algorithm}"`, null, null, false)
    return { written: null }
  }
  if (f.sizeBytes > MAX_IN_MEMORY_BYTES) {
    setResult(f, 'unsupported-format', `file too large for in-memory decryption (${f.sizeBytes} bytes)`, null, null, false)
    return { written: null }
  }
  let plain: Buffer
  let method: string
  try {
    c.report(0.1, `decrypt ${entry.algorithm}`)
    const r = c.keys.decrypt(readFileSync(f.absPath), entry)
    plain = r.data
    method = r.method
  } catch (e) {
    const msg = (e as Error).message
    const keyProblem = /key|not found|manifest/i.test(msg) && !/auth|tag|padding|bad decrypt/i.test(msg)
    setResult(f, keyProblem ? 'encrypted-key-required' : 'failed-validation', `${entry.algorithm}: ${msg}`, null, null, false)
    return { written: null }
  }
  if (entry.compression && entry.compression !== 'none') {
    try {
      plain = decompressBuffer(plain, entry.compression as RmFile['compression'])
      method += `+${entry.compression}`
    } catch (e) {
      setResult(f, 'failed-validation', `decrypted but ${entry.compression} failed: ${(e as Error).message}`, method, null, false)
      return { written: null }
    }
  }
  const plainSha = sha256Of(plain)
  if (entry.expectedSha256 && entry.expectedSha256.toLowerCase() !== plainSha) {
    setResult(f, 'failed-validation', `plaintext sha256 ${plainSha.slice(0, 12)}… does not match manifest`, method, null, false)
    return { written: null }
  }
  const det = detectFormat(plain.subarray(0, 64 * 1024), plain.length)
  if (!entry.expectedSha256 && det.format === 'unknown') {
    setResult(f, 'failed-validation', 'decryption produced unrecognized bytes and manifest gives no expected hash — likely wrong key', method, null, false)
    return { written: null }
  }
  if (!f.originalPath && entry.path) {
    f.originalPath = entry.path
    f.pathSource = 'manifest'
  }
  f.category = classify(det, f.originalPath)
  const plan = c.exporter.plan(f.category, f.originalPath, f.cacheName, det.extension, plainSha)
  const w = c.exporter.writeBuffer(plain, plan.rel)
  const v = await validateFile(w.outputPath, det, plainSha, c.cancelled)
  setResult(f, v.ok ? 'decoded' : 'failed-validation', `${method} → ${det.label}; ` + (v.ok ? v.checks.join(', ') : v.problems.join('; ')), method, w, v.ok, det)
  return { written: v.ok ? recovery(f, w, method) : null }
}

/** Папка индекса/временных файлов движка внутри рабочей папки */
export function engineDir(workspaceDir: string): string {
  return join(workspaceDir, 'ragemp')
}
