import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import { createInterface } from 'readline'
import type { ArchiveEntry, ArchiveExportRequest, ArchiveExportResult, ArchiveScanResult, BuildRequest, CatalogSnapshot, EngineInfo } from '@shared/types'
import type { LogBus } from './log'
import type { JobManager } from './jobs'
import { MockEngine } from './mockEngine'

export interface BuildResult {
  outputPath: string
  sizeBytes: number
  rpfPacked: boolean
  warnings: string[]
}

export interface ExportRequest {
  itemId: string
  textureIndex: number
  mods?: Record<string, number>
  outPath: string
  maxTexture: number
  wheel?: string
}

export type RepackResult = {
  outputPath: string
  sizeBytes: number
  packs: { name: string; sourceBytes: number; archives: number; split: boolean; note?: string | null }[]
  warnings: string[]
}

export type VinylResult = {
  outputPath: string
  sizeBytes: number
  modelName: string
  liveryIndex: number
  packFolder: string
  warnings: string[]
  liveries?: { label: string; part: string; index: number }[]
}

export interface ExportResult {
  path: string
  note?: string
}

export interface AnimRequest {
  dictId: string
  clip: string
  gender: 'male' | 'female'
  outPath: string
}

/** Контракт движка. Реализуется C# воркером (NativeEngine) или заглушкой (MockEngine). */
export interface Engine {
  readonly info: EngineInfo
  loadKeys(gtaDir: string): Promise<{ loaded: boolean; error?: string }>
  scan(dlcDirs: string[], gtaDir: string): Promise<CatalogSnapshot>
  exportModel(req: ExportRequest): Promise<ExportResult>
  exportAnim(req: AnimRequest): Promise<ExportResult>
  gameProps(query: string): Promise<string[]>
  /** текстура расцветки вещи как PNG (фон редактора своей расцветки) */
  textureDiffuse(itemId: string, textureIndex: number, outPath: string): Promise<{ path: string; width: number; height: number; fullWidth: number; fullHeight: number }>
  /** новая расцветка вещи из RGBA (ровно размер текстуры вещи) → .ytd */
  textureCustom(p: { itemId: string; baseTexture: number; rgbaPath: string; width: number; height: number; outPath: string }): Promise<{ textureIndex: number; textures: { index: number; file: string }[] }>
  handlingGet(vehicleId: string): Promise<{ vehicleId: string; handlingName: string; packFolder: string; fields: { name: string; value: number }[] }>
  handlingBuild(p: { jobId: string; vehicleId: string; outputDir: string; values: Record<string, number> }): Promise<{ outputPath: string; sizeBytes: number; packFolder: string; handlingName: string; changed: number; warnings: string[] }>
  outfitExport(p: { gender: string; items: { itemId: string; textureIndex: number }[]; outPath: string; maxTexture: number }): Promise<{ path: string }>
  /** подключить свои расцветки к вещам каталога */
  customApply(items: Record<string, string[]>): Promise<{ applied: number }>
  buildMap(params: Record<string, unknown>): Promise<BuildResult>
  buildVinyl(params: Record<string, unknown>): Promise<VinylResult>
  build(jobId: string, req: BuildRequest, outDir: string): Promise<BuildResult>
  repack(jobId: string, inputDir: string, outDir: string): Promise<RepackResult>
  /** файловый менеджер RPF: архивы в папках (рекурсивно) + вложенные .rpf */
  archiveScan(roots: string[], jobId?: string): Promise<ArchiveScanResult>
  /** файлы внутри архива (диск или вложенный) */
  archiveEntries(diskPath: string, innerPath: string): Promise<ArchiveEntry[]>
  /** выгрузка на диск через .partial с проверкой */
  archiveExport(jobId: string, req: ArchiveExportRequest): Promise<ArchiveExportResult>
  /** прервать сборку (dlc/map/vinyl) с этим jobId */
  cancel(jobId: string): Promise<void>
  dispose(): void
}

interface Pending {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
}

/**
 * Мост к ClothStudio.Engine (.NET 8 + CodeWalker.Core). Протокол — NDJSON по stdio:
 *  → {"id":1,"method":"catalog.scan","params":{...}}
 *  ← {"id":1,"result":{...}} | {"id":1,"error":{"message":"..."}}
 *  ← {"method":"job.progress","params":{"jobId":"...","progress":0.5,"detail":"..."}}
 */
export class NativeEngine implements Engine {
  info: EngineInfo = { mode: 'native', version: '?' }
  private proc: ChildProcessWithoutNullStreams
  private seq = 0
  private pending = new Map<number, Pending>()
  private dead: Error | null = null

  constructor(exePath: string, private jobs: JobManager, private log?: LogBus) {
    this.proc = spawn(exePath, [], { stdio: 'pipe', windowsHide: true })
    this.proc.stdout.setEncoding('utf8')
    createInterface({ input: this.proc.stdout }).on('line', (line) => this.onLine(line))
    this.proc.stderr.on('data', (d) => console.error('[engine]', String(d).trim().slice(0, 2000)))
    this.proc.on('exit', (code) => {
      this.dead = new Error(`Движок завершился (код ${code}). Перезапустите приложение.`)
      for (const p of this.pending.values()) p.reject(this.dead)
      this.pending.clear()
    })
  }

  async init(): Promise<void> {
    const r = (await this.call('ping', {}, 15000)) as { version: string }
    this.info.version = r.version
  }

  private onLine(line: string): void {
    if (!line.trim()) return
    let msg: { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: any }
    try {
      msg = JSON.parse(line)
    } catch {
      console.warn('[engine] не JSON:', line.slice(0, 200))
      return
    }
    if (msg.id != null) {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result)
    } else if (msg.method === 'job.progress' && msg.params) {
      const { jobId, ...patch } = msg.params
      this.jobs.update(jobId, { status: 'running', ...patch })
    } else if (msg.method === 'job.log' && msg.params) {
      // журнал операций движка → LogBus (окно получает по IPC.logEntry)
      const { level, source, text, jobId } = msg.params as { level: string; source: string; text: string; jobId?: string | null }
      const lvl = level === 'debug' || level === 'warn' || level === 'error' ? level : 'info'
      this.log?.push(lvl, source || 'engine', String(text), jobId ?? undefined)
    }
  }

  call(method: string, params: unknown, timeoutMs = 0): Promise<unknown> {
    if (this.dead) return Promise.reject(this.dead)
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      if (timeoutMs > 0) {
        setTimeout(() => {
          if (this.pending.delete(id)) reject(new Error(`Движок не ответил (${method})`))
        }, timeoutMs)
      }
      this.proc.stdin.write(JSON.stringify({ id, method, params }) + '\n')
    })
  }

  loadKeys(gtaDir: string): Promise<{ loaded: boolean; error?: string }> {
    return this.call('keys.load', { gtaDir }) as Promise<{ loaded: boolean; error?: string }>
  }

  scan(dlcDirs: string[], gtaDir: string): Promise<CatalogSnapshot> {
    return this.call('catalog.scan', { dlcDirs, gtaDir }) as Promise<CatalogSnapshot>
  }

  exportModel(req: ExportRequest): Promise<ExportResult> {
    return this.call('model.export', req) as Promise<ExportResult>
  }

  exportAnim(req: AnimRequest): Promise<ExportResult> {
    return this.call('anim.export', req) as Promise<ExportResult>
  }

  textureDiffuse(itemId: string, textureIndex: number, outPath: string): Promise<{ path: string; width: number; height: number; fullWidth: number; fullHeight: number }> {
    return this.call('texture.diffuse', { itemId, textureIndex, outPath, maxSize: 4096 }, 120_000) as Promise<{ path: string; width: number; height: number; fullWidth: number; fullHeight: number }>
  }

  textureCustom(p: { itemId: string; baseTexture: number; rgbaPath: string; width: number; height: number; outPath: string }): Promise<{ textureIndex: number; textures: { index: number; file: string }[] }> {
    return this.call('texture.custom', p, 300_000) as Promise<{ textureIndex: number; textures: { index: number; file: string }[] }>
  }

  handlingGet(vehicleId: string): Promise<{ vehicleId: string; handlingName: string; packFolder: string; fields: { name: string; value: number }[] }> {
    return this.call('handling.get', { vehicleId }, 120_000) as Promise<{ vehicleId: string; handlingName: string; packFolder: string; fields: { name: string; value: number }[] }>
  }

  handlingBuild(p: { jobId: string; vehicleId: string; outputDir: string; values: Record<string, number> }): Promise<{ outputPath: string; sizeBytes: number; packFolder: string; handlingName: string; changed: number; warnings: string[] }> {
    return this.call('handling.build', p) as Promise<{ outputPath: string; sizeBytes: number; packFolder: string; handlingName: string; changed: number; warnings: string[] }>
  }

  outfitExport(p: { gender: string; items: { itemId: string; textureIndex: number }[]; outPath: string; maxTexture: number }): Promise<{ path: string }> {
    return this.call('outfit.export', p, 300_000) as Promise<{ path: string }>
  }

  customApply(items: Record<string, string[]>): Promise<{ applied: number }> {
    return this.call('custom.apply', { items }, 60_000) as Promise<{ applied: number }>
  }

  gameProps(query: string): Promise<string[]> {
    return this.call('game.props', { query, limit: 300 }) as Promise<string[]>
  }

  buildMap(params: Record<string, unknown>): Promise<BuildResult> {
    return this.call('map.build', params) as Promise<BuildResult>
  }

  buildVinyl(params: Record<string, unknown>): Promise<VinylResult> {
    return this.call('vinyl.build', params) as Promise<VinylResult>
  }

  build(jobId: string, req: BuildRequest, outDir: string): Promise<BuildResult> {
    return this.call('dlc.build', { jobId, ...req, outputDir: outDir }) as Promise<BuildResult>
  }

  async cancel(jobId: string): Promise<void> {
    await this.call('job.cancel', { jobId }, 10_000)
  }

  repack(jobId: string, inputDir: string, outDir: string): Promise<RepackResult> {
    return this.call('dlc.repack', { jobId, inputDir, outputDir: outDir }) as Promise<RepackResult>
  }

  archiveScan(roots: string[], jobId?: string): Promise<ArchiveScanResult> {
    return this.call('archive.scan', { roots, jobId: jobId ?? null }) as Promise<ArchiveScanResult>
  }

  archiveEntries(diskPath: string, innerPath: string): Promise<ArchiveEntry[]> {
    return this.call('archive.entries', { diskPath, innerPath }, 120_000) as Promise<ArchiveEntry[]>
  }

  archiveExport(jobId: string, req: ArchiveExportRequest): Promise<ArchiveExportResult> {
    return this.call('archive.export', {
      jobId, items: req.items, outputDir: req.outputDir, verifyHash: req.verifyHash ?? true
    }) as Promise<ArchiveExportResult>
  }

  dispose(): void {
    this.proc.kill()
  }
}

/** Ищем собранный воркер: в resources (прод) или в engine/bin (dev). */
function findEngineExe(): string | null {
  const name = 'ClothStudio.Engine.exe'
  if (process.env.CLOTH_STUDIO_ENGINE && existsSync(process.env.CLOTH_STUDIO_ENGINE)) return process.env.CLOTH_STUDIO_ENGINE
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'engine', name)]
    : [
        join(app.getAppPath(), 'engine/ClothStudio.Engine/bin/Release/net8.0', name),
        join(app.getAppPath(), 'engine/ClothStudio.Engine/bin/Debug/net8.0', name)
      ]
  return candidates.find(existsSync) ?? null
}

export async function createEngine(jobs: JobManager, log?: LogBus): Promise<Engine> {
  const exe = process.env.CLOTH_STUDIO_MOCK ? null : findEngineExe()
  if (exe) {
    try {
      const native = new NativeEngine(exe, jobs, log)
      await native.init()
      return native
    } catch (e) {
      console.error('[engine] не удалось запустить, переключаюсь на заглушку:', e)
    }
  }
  return new MockEngine(jobs, log)
}
