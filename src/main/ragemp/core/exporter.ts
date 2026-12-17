import { createHash } from 'crypto'
import { appendFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from 'fs'
import { dirname, join, normalize, resolve, sep } from 'path'
import type { RmCategory, RmRecoveryManifest } from '@shared/ragemp'
import { DISK_SPACE_MARGIN, STREAM_CHUNK } from './constants'
import { categoryDir } from './classifier'
import { CollisionGuard, sanitizeRelative } from './paths'

/**
 * ExportManager — запись результатов:
 *  - папки создаются только по факту записи;
 *  - каждый файл пишется в .partial, хэшируется по ходу записи и переименовывается после проверки;
 *  - путь всегда внутри outputDir (защита от traversal), коллизии — суффикс хэша;
 *  - проверка свободного места, журнал и манифест, уборка незавершённых файлов при отмене.
 */

export interface WriteResult {
  outputPath: string
  relativePath: string
  sha256: string
  bytes: number
  duplicateOf?: string
  renamed: boolean
}

export class ExportError extends Error {}

export class ExportManager {
  private guard = new CollisionGuard()
  private bySha = new Map<string, string>()
  private partials = new Set<string>()
  private logFile: string
  readonly outputDir: string
  written = 0
  bytes = 0

  constructor(
    outputDir: string,
    private isCancelled: () => boolean = () => false
  ) {
    this.outputDir = resolve(outputDir)
    this.logFile = join(this.outputDir, 'logs', 'recovery.log')
  }

  /** Проверка доступности и места (needBytes — ожидаемый объём) */
  init(needBytes: number): void {
    mkdirSync(this.outputDir, { recursive: true })
    try {
      const s = statfsSync(this.outputDir)
      const free = Number(s.bavail) * Number(s.bsize)
      if (free < needBytes + DISK_SPACE_MARGIN) throw new ExportError(`Not enough disk space: need ~${Math.ceil(needBytes / 1048576)} MiB, free ${Math.floor(free / 1048576)} MiB`)
    } catch (e) {
      if (e instanceof ExportError) throw e
      /* statfs недоступен — продолжаем */
    }
    mkdirSync(join(this.outputDir, 'logs'), { recursive: true })
  }

  log(line: string): void {
    try {
      appendFileSync(this.logFile, `${new Date().toISOString()} ${line}\n`, 'utf8')
    } catch {
      /* журнал не критичен */
    }
  }

  /** Относительный путь результата по правилам раскладки */
  plan(category: RmCategory, originalPath: string | null, cacheName: string, extension: string | null, sha256: string): { rel: string; renamed: boolean } {
    let rel: string
    if (originalPath) {
      const safe = sanitizeRelative(originalPath)
      rel = safe ? `${categoryDir(category)}/${safe}` : `unmapped/${categoryDir(category)}/${cacheName}`
    } else if (category === 'unknown') {
      rel = `unknown/${cacheName}`
    } else {
      rel = `unmapped/${categoryDir(category)}/${cacheName}${extension ? '.' + extension : ''}`
    }
    const c = this.guard.claim(rel, sha256)
    return { rel: c.path, renamed: c.renamed }
  }

  private resolveInside(rel: string): string {
    const full = normalize(join(this.outputDir, rel))
    if (!full.startsWith(this.outputDir + sep) && full !== this.outputDir) throw new ExportError(`path escapes output dir: ${rel}`)
    return full
  }

  /** Копия файла с хэшированием потока; expectedSha256 — если контент заранее известен */
  async writeFile(src: string, rel: string, expectedSha256?: string | null, onProgress?: (done: number, total: number) => void): Promise<WriteResult> {
    const dst = this.resolveInside(rel)
    mkdirSync(dirname(dst), { recursive: true })
    const partial = dst + '.partial'
    this.partials.add(partial)
    const total = statSync(src).size
    const h = createHash('sha256')
    let done = 0
    try {
      await new Promise<void>((res, rej) => {
        const rs = createReadStream(src, { highWaterMark: STREAM_CHUNK })
        const ws = createWriteStream(partial)
        rs.on('data', (c: Buffer | string) => {
          if (this.isCancelled()) return rs.destroy(new ExportError('cancelled'))
          h.update(c as Buffer)
          done += c.length
          onProgress?.(done, total)
        })
        rs.on('error', rej)
        ws.on('error', rej)
        ws.on('finish', res)
        rs.pipe(ws)
      })
      const sha256 = h.digest('hex')
      const written = statSync(partial).size
      if (written !== total) throw new ExportError(`size mismatch: wrote ${written} of ${total}`)
      if (expectedSha256 && sha256 !== expectedSha256.toLowerCase()) throw new ExportError('sha256 mismatch while copying source')
      rmSync(dst, { force: true })
      renameSync(partial, dst)
      this.partials.delete(partial)
      return this.record(dst, rel, sha256, written)
    } catch (e) {
      rmSync(partial, { force: true })
      this.partials.delete(partial)
      throw e
    }
  }

  writeBuffer(buf: Buffer, rel: string): WriteResult {
    const dst = this.resolveInside(rel)
    mkdirSync(dirname(dst), { recursive: true })
    const partial = dst + '.partial'
    this.partials.add(partial)
    try {
      writeFileSync(partial, buf)
      const sha256 = createHash('sha256').update(buf).digest('hex')
      if (statSync(partial).size !== buf.length) throw new ExportError('size mismatch after write')
      rmSync(dst, { force: true })
      renameSync(partial, dst)
      this.partials.delete(partial)
      return this.record(dst, rel, sha256, buf.length)
    } catch (e) {
      rmSync(partial, { force: true })
      this.partials.delete(partial)
      throw e
    }
  }

  /** Переместить готовый временный файл (например, результат распаковки) на место */
  moveFile(tmp: string, rel: string, sha256: string): WriteResult {
    const dst = this.resolveInside(rel)
    mkdirSync(dirname(dst), { recursive: true })
    rmSync(dst, { force: true })
    renameSync(tmp, dst)
    return this.record(dst, rel, sha256, statSync(dst).size)
  }

  private record(dst: string, rel: string, sha256: string, bytes: number): WriteResult {
    const dup = this.bySha.get(sha256)
    if (!dup) this.bySha.set(sha256, rel)
    this.written++
    this.bytes += bytes
    return { outputPath: dst, relativePath: rel, sha256, bytes, duplicateOf: dup && dup !== rel ? dup : undefined, renamed: false }
  }

  tempPath(name: string): string {
    const dir = join(this.outputDir, '.tmp')
    mkdirSync(dir, { recursive: true })
    const p = join(dir, name + '.partial')
    this.partials.add(p)
    return p
  }

  releaseTemp(p: string): void {
    this.partials.delete(p)
    rmSync(p, { force: true })
  }

  writeManifest(m: RmRecoveryManifest): string {
    const dir = join(this.outputDir, 'manifests')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `recovery_${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
    writeFileSync(file, JSON.stringify(m, null, 2), 'utf8')
    return file
  }

  /** Удалить незавершённые .partial и временную папку (при отмене/ошибке) */
  cleanup(): number {
    let n = 0
    for (const p of this.partials) {
      if (existsSync(p)) {
        rmSync(p, { force: true })
        n++
      }
    }
    this.partials.clear()
    rmSync(join(this.outputDir, '.tmp'), { recursive: true, force: true })
    return n
  }

  get logPath(): string {
    return this.logFile
  }
}
