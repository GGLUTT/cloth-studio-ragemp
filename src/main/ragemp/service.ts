import { BrowserWindow, dialog, ipcMain } from 'electron'
import { existsSync, readFileSync, statSync } from 'fs'
import { basename, join } from 'path'
import * as zlib from 'zlib'
import { IPC } from '@shared/ipc'
import type { Job } from '@shared/types'
import type {
  RmDecodeRequest, RmDecodeResult, RmFile, RmInspection, RmScanProgress, RmScanResult, RmSettings, RmStructureNode
} from '@shared/ragemp'
import type { Engine } from '../engine'
import type { JobManager } from '../jobs'
import type { LogBus } from '../log'
import { getSettings, setSettings } from '../settings'
import { PROGRESS_BATCH, TEXT_PREVIEW_BYTES } from './core/constants'
import { zstdAvailable } from './core/compression'
import { DecryptionRegistry } from './core/decryption'
import { detectFormat, parseRsc7 } from './core/detector'
import { CancelledError, engineDir, recoverFiles } from './core/engine'
import { extractStrings, looksLikeText, readHead, readWindow, searchBytes } from './core/inspector'
import { parseFrameHeader } from './core/lz4'
import { readRpfToc, rpfInfo } from './core/rpf'
import { computeStats, fileId, scanCache } from './core/scanner'
import { buildServerProject, disableListPreview, disableListWrite, exportSource, findClientPackages, indexSourceDir } from './core/serverProject'
import { validatePng } from './core/validator'

/**
 * RageMpService — модуль «RAGE MP Dumper»: задачи (JobManager), журнал (LogBus), настройки и IPC.
 * Вся тяжёлая работа — в core/* (без Electron), здесь — оркестрация и диалоги.
 */
export class RageMpService {
  private lastScanResult: RmScanResult | null = null
  private files = new Map<string, RmFile>()
  private lastDecodeResult: RmDecodeResult | null = null
  private activeScan: string | null = null
  private activeDecode: string | null = null

  constructor(
    private engine: Engine,
    private jobs: JobManager,
    private log: LogBus
  ) {}

  private settings(): RmSettings {
    const s = getSettings().ragemp
    return { cacheDir: '', outDir: '', serverDir: '', mappingFiles: [], includeUnknown: false, ...(s ?? {}) }
  }

  private broadcast(channel: string, payload: unknown): void {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send(channel, payload)
  }

  // ---------- сканирование ----------

  scan(root: string, rehash = false): Job {
    if (!root || !existsSync(root)) throw new Error('Select a cache directory first')
    if (this.activeScan && !this.jobs.isCancelled(this.activeScan)) throw new Error('A scan is already running')
    const job = this.jobs.create('ragemp', `RAGE MP · scan ${basename(root)}`, root)
    this.activeScan = job.id
    let cancelled = false
    this.jobs.onCancel(job.id, () => {
      cancelled = true
    })
    this.log.info('ragemp.scan', `Scan started: ${root}` + (rehash ? ' (full rehash)' : ''), job.id)
    const indexFile = join(engineDir(getSettings().workspaceDir), 'index', fileId(root) + '.json')
    const t0 = Date.now()
    this.files.clear()
    scanCache({
      root,
      indexFile,
      rehash,
      isCancelled: () => cancelled,
      onWarn: (m) => this.log.warn('ragemp.scan', m, job.id),
      onProgress: (batch, phase, stats, done, total) => {
        for (const f of batch) this.files.set(f.id, f)
        const frac = phase === 'listing' ? 0.02 : phase === 'inspecting' ? 0.05 + 0.35 * (done / Math.max(1, total)) : phase === 'hashing' ? 0.4 + 0.6 * (done / Math.max(1, total)) : 1
        this.jobs.update(job.id, {
          status: 'running',
          progress: frac,
          detail: phase === 'listing' ? `listing: ${total} files` : phase === 'inspecting' ? `inspecting ${done}/${total}` : phase === 'hashing' ? `sha256 ${done}/${total}` : 'done'
        })
        const p: RmScanProgress = { jobId: job.id, files: batch, stats, done: phase === 'done', phase }
        this.broadcast(IPC.rmScanProgress, p)
      }
    })
      .then((r) => {
        this.lastScanResult = r
        for (const f of r.files) this.files.set(f.id, f)
        const secs = ((Date.now() - t0) / 1000).toFixed(1)
        this.jobs.update(job.id, {
          status: r.partial ? 'cancelled' : 'done',
          progress: 1,
          detail: `${r.stats.totalFiles} files · ${Math.round(r.stats.totalBytes / 1048576)} MiB · recognized ${r.stats.recognized} · opaque ${r.stats.unsupported}` + (r.reused ? ` · ${r.reused} hashes reused` : '')
        })
        this.log.info(
          'ragemp.scan',
          `Scan ${r.partial ? 'stopped' : 'finished'} in ${secs} s: ${r.stats.totalFiles} files, recognized ${r.stats.recognized}, compressed ${r.stats.compressed}, encrypted-suspected ${r.stats.encryptedSuspected}, warnings ${r.warnings.length}` +
            (r.looksLikeRageCache ? ' · layout matches RAGE MP 1.1 client_resources' : ''),
          job.id
        )
      })
      .catch((e) => {
        this.jobs.update(job.id, { status: 'error', detail: (e as Error).message })
        this.log.error('ragemp.scan', `Scan failed: ${(e as Error).message}`, job.id)
      })
      .finally(() => {
        if (this.activeScan === job.id) this.activeScan = null
      })
    return job
  }

  // ---------- восстановление ----------

  decode(req: RmDecodeRequest): Job {
    if (!this.lastScanResult && this.files.size === 0) throw new Error('Scan a cache directory first')
    if (this.activeDecode && !this.jobs.isCancelled(this.activeDecode)) throw new Error('A recovery job is already running')
    const all = [...this.files.values()]
    const files = req.fileIds.length ? req.fileIds.map((id) => this.files.get(id)).filter((f): f is RmFile => !!f) : all
    if (files.length === 0) throw new Error('Nothing selected')
    const outputDir = req.outputDir || join(getSettings().workspaceDir, 'ClothStudio_Recovery')
    const job = this.jobs.create('ragemp', `RAGE MP · recover ${files.length} files`, `→ ${outputDir}`)
    this.activeDecode = job.id
    let cancelled = false
    this.jobs.onCancel(job.id, () => {
      cancelled = true
    })
    const root = this.lastScanResult?.root ?? ''
    this.log.info('ragemp.recover', `Recovery started: ${files.length} files → ${outputDir}` + (req.sourceDir ? ` · source ${req.sourceDir}` : '') + (req.mappingFiles?.length ? ` · ${req.mappingFiles.length} mapping files` : ''), job.id)
    let batch: RmFile[] = []
    const flush = (done: boolean): void => {
      if (batch.length || done) this.broadcast(IPC.rmDecodeProgress, { jobId: job.id, files: batch, done })
      batch = []
    }
    const t0 = Date.now()
    ;(async () => {
      let sourceIndex: Map<string, { absPath: string; sha256: string; relativePath: string }> | undefined
      if (req.sourceDir) {
        const cp = findClientPackages(req.sourceDir)
        if (!cp) this.log.warn('ragemp.recover', `${req.sourceDir}: client_packages not found — source matching disabled`, job.id)
        else {
          this.jobs.update(job.id, { status: 'running', progress: 0, detail: 'indexing server source…' })
          const idx = await indexSourceDir(cp, { isCancelled: () => cancelled, onProgress: (d, t) => this.jobs.update(job.id, { status: 'running', progress: 0, detail: `indexing server source ${d}/${t}` }) })
          sourceIndex = new Map(idx.map((s) => [s.relativePath, { absPath: s.absPath, sha256: s.sha256, relativePath: s.relativePath }]))
          this.log.info('ragemp.recover', `Server source indexed: ${idx.length} files`, job.id)
        }
      }
      return recoverFiles({
        cacheRoot: root,
        files,
        outputDir,
        includeUnknown: req.includeUnknown,
        mappingFiles: req.mappingFiles,
        sourceIndex,
        isCancelled: () => cancelled,
        onProgress: (fr, detail) => this.jobs.update(job.id, { status: 'running', progress: fr, detail }),
        onFile: (f) => {
          batch.push(f)
          if (batch.length >= PROGRESS_BATCH / 4) flush(false)
        },
        log: (level, text) => this.log[level]('ragemp.recover', text, job.id)
      })
    })()
      .then((r) => {
        this.lastDecodeResult = r
        flush(true)
        const secs = ((Date.now() - t0) / 1000).toFixed(1)
        this.jobs.update(job.id, {
          status: 'done',
          progress: 1,
          detail: `written ${r.written} · skipped ${r.skipped} · failed ${r.failed} · ${Math.round(r.bytes / 1048576)} MiB · manifest saved`,
          outputPath: r.outputDir,
          sizeBytes: r.bytes
        })
        this.log.info('ragemp.recover', `Recovery finished in ${secs} s: written ${r.written}, skipped ${r.skipped}, failed ${r.failed} · ${r.manifestPath}`, job.id)
        for (const w of r.warnings) this.log.warn('ragemp.recover', w, job.id)
      })
      .catch((e) => {
        flush(true)
        if (e instanceof CancelledError || cancelled) {
          this.log.warn('ragemp.recover', 'Recovery cancelled; unfinished files removed', job.id)
          return
        }
        this.jobs.update(job.id, { status: 'error', detail: (e as Error).message })
        this.log.error('ragemp.recover', `Recovery failed: ${(e as Error).message}`, job.id)
      })
      .finally(() => {
        if (this.activeDecode === job.id) this.activeDecode = null
      })
    return job
  }

  // ---------- инспектор ----------

  inspect(id: string): RmInspection {
    const f = this.files.get(id)
    if (!f) throw new Error('File not found in current scan')
    if (!existsSync(f.absPath)) throw new Error('Source file no longer exists')
    const size = statSync(f.absPath).size
    const head = readHead(f.absPath, 64 * 1024)
    const structure: RmStructureNode[] = []
    const diagnostics: string[] = []
    const node = (name: string, value?: string | number, children?: RmStructureNode[]): RmStructureNode => ({ name, value: value == null ? undefined : String(value), children })
    structure.push(
      node('File', undefined, [
        node('size', `${size} bytes`),
        node('sha256', f.sha256 ?? 'not computed'),
        node('entropy (first 64 KiB)', `${f.entropy} / max ${f.entropyMax} bits per byte`),
        node('printable ratio', f.printableRatio),
        node('size mod 16 / 512', `${size % 16} / ${size % 512}`),
        node('header', f.header)
      ])
    )
    const d = f.detection
    structure.push(node('Detection', `${d.label} · ${d.confidence} · ${d.method}`, d.details ? [node('details', d.details)] : undefined))
    try {
      switch (d.format) {
        case 'rpf': {
          const toc = readRpfToc(f.absPath)
          const files = toc.entries.filter((e) => e.kind !== 'dir')
          structure.push(
            node('RPF7', undefined, [
              node('encryption', toc.encryption),
              node('entries', toc.entryCount),
              node('names block', `${toc.namesLength} bytes`),
              node('table parsed', toc.entries.length ? `${files.length} files, ${toc.entries.length - files.length} dirs` : 'no (encrypted table — engine with GTA V keys required)'),
              ...(toc.entries.length ? [node('contents', undefined, toc.entries.slice(0, 200).map((e) => node(e.path, e.kind === 'dir' ? 'dir' : `${e.kind} ${e.size} B${e.encrypted ? ' 🔒' : ''}`)))] : [])
            ])
          )
          break
        }
        case 'rsc7': {
          const h = parseRsc7(head)!
          structure.push(
            node('RSC7', undefined, [
              node('version', h.version),
              node('resource types for version', String(d.meta?.types ?? 'unknown')),
              node('system flags', `0x${h.systemFlags.toString(16)} → ${h.systemSize} B`),
              node('graphics flags', `0x${h.graphicsFlags.toString(16)} → ${h.graphicsSize} B`),
              node('payload', `${size - 16} bytes raw deflate`)
            ])
          )
          break
        }
        case 'png': {
          const p = validatePng(f.absPath)
          const chunks: RmStructureNode[] = []
          let q = 8
          while (q + 12 <= head.length && chunks.length < 30) {
            const len = head.readUInt32BE(q)
            chunks.push(node(head.toString('latin1', q + 4, q + 8), `${len} B`))
            q += 12 + len
          }
          structure.push(node('PNG', p ? `invalid: ${p}` : 'chunks and CRC valid', chunks))
          break
        }
        case 'gzip': {
          const flg = head[3]
          const mtime = head.readUInt32LE(4)
          structure.push(node('gzip', undefined, [node('flags', `0x${flg.toString(16)}${flg & 8 ? ' (name)' : ''}`), node('mtime', mtime ? new Date(mtime * 1000).toISOString() : '0'), node('os', head[9])]))
          if (size <= 64 * 1024 * 1024) {
            try {
              const out = zlib.gunzipSync(readFileSync(f.absPath), { maxOutputLength: 256 * 1024 * 1024 })
              const inner = detectFormat(out.subarray(0, 64 * 1024), out.length)
              structure.push(node('inflated', `${out.length} bytes → ${inner.label}`))
            } catch (e) {
              diagnostics.push(`gzip inflate failed: ${(e as Error).message}`)
            }
          }
          break
        }
        case 'zlib': {
          if (size <= 64 * 1024 * 1024) {
            try {
              const out = zlib.inflateSync(readFileSync(f.absPath), { maxOutputLength: 256 * 1024 * 1024 })
              const inner = detectFormat(out.subarray(0, 64 * 1024), out.length)
              structure.push(node('inflated', `${out.length} bytes → ${inner.label}`))
            } catch (e) {
              diagnostics.push(`zlib-like header but inflate failed (${(e as Error).message}) — header match is probably coincidental`)
            }
          }
          break
        }
        case 'lz4': {
          const info = parseFrameHeader(head)
          structure.push(node('LZ4 frame', undefined, [node('block max', info.blockMaxSize), node('content size', info.contentSize ?? 'not declared'), node('checksums', `block ${info.blockChecksum}, content ${info.contentChecksum}`), node('dict', info.dictId ?? 'none')]))
          break
        }
        case 'zip': {
          structure.push(node('ZIP', 'local header found; central directory validated on export'))
          break
        }
        case 'json': {
          if (size <= 8 * 1024 * 1024) {
            try {
              const j = JSON.parse(readFileSync(f.absPath, 'utf8'))
              const keys = j && typeof j === 'object' ? Object.keys(j).slice(0, 50) : []
              structure.push(node('JSON', Array.isArray(j) ? `array[${j.length}]` : `object with ${keys.length} keys`, keys.map((k) => node(k))))
            } catch (e) {
              diagnostics.push(`JSON parse failed: ${(e as Error).message}`)
            }
          }
          break
        }
        case 'unknown': {
          const notes: RmStructureNode[] = []
          if (f.encryption === 'suspected') notes.push(node('statistics', 'byte distribution is near-uniform: consistent with encryption or strong compression'))
          else notes.push(node('statistics', 'byte distribution is not uniform: not typical ciphertext, format simply unrecognized'))
          if (size % 512 === 0) notes.push(node('size', 'multiple of 512 — same padding RPF archives use (circumstantial only)'))
          if (f.cacheName === '.storage') notes.push(node('.storage', 'client-side storage; contents treated as sensitive'))
          structure.push(node('Diagnostics', undefined, notes))
          break
        }
        default:
          break
      }
    } catch (e) {
      diagnostics.push(`structure: ${(e as Error).message}`)
    }
    if (f.sensitive) diagnostics.push('Sensitive client-side storage: preview disabled, not exported automatically')
    if (f.status === 'encrypted-key-required') diagnostics.push('No authorized decoder for RAGE MP 1.1 cache content; see Providers')

    let textPreview: string | null = null
    let textTruncated = false
    if (!f.sensitive && looksLikeText(head) && f.detection.format !== 'unknown') {
      const buf = readHead(f.absPath, TEXT_PREVIEW_BYTES)
      textPreview = buf.toString('utf8')
      textTruncated = size > TEXT_PREVIEW_BYTES
    }
    return { file: f, structure, textPreview, textTruncated, diagnostics }
  }

  private readText(path: string, maxBytes = 1024 * 1024): { text: string; truncated: boolean } | null {
    if (!existsSync(path)) throw new Error('File not found')
    const size = statSync(path).size
    const buf = readHead(path, Math.min(size, maxBytes))
    if (!looksLikeText(buf.subarray(0, 64 * 1024))) return null
    return { text: buf.toString('utf8'), truncated: size > maxBytes }
  }

  // ---------- IPC ----------

  register(): void {
    const win = (e: Electron.IpcMainInvokeEvent): BrowserWindow | null => BrowserWindow.fromWebContents(e.sender)
    const pickDir = async (e: Electron.IpcMainInvokeEvent, title: string, key: keyof RmSettings): Promise<string | null> => {
      const res = await dialog.showOpenDialog(win(e)!, { title, properties: ['openDirectory'] })
      if (res.canceled || !res.filePaths[0]) return null
      setSettings({ ragemp: { ...this.settings(), [key]: res.filePaths[0] } })
      return res.filePaths[0]
    }
    ipcMain.handle(IPC.rmPickCacheDir, (e) => pickDir(e, 'RAGE MP client_resources folder (or one server cache folder)', 'cacheDir'))
    ipcMain.handle(IPC.rmPickOutDir, (e) => pickDir(e, 'Recovery output folder', 'outDir'))
    ipcMain.handle(IPC.rmPickServerDir, (e) => pickDir(e, 'Your RAGE MP server folder (server-files with client_packages)', 'serverDir'))
    ipcMain.handle(IPC.rmPickMappingFiles, async (e) => {
      const res = await dialog.showOpenDialog(win(e)!, {
        title: 'Path mapping / key manifest (JSON)',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'JSON', extensions: ['json'] }]
      })
      if (res.canceled || res.filePaths.length === 0) return null
      const files = [...new Set([...this.settings().mappingFiles, ...res.filePaths])]
      setSettings({ ragemp: { ...this.settings(), mappingFiles: files } })
      return files
    })
    ipcMain.handle(IPC.rmSettingsGet, () => this.settings())
    ipcMain.handle(IPC.rmSettingsSet, (_e, patch: Partial<RmSettings>) => {
      setSettings({ ragemp: { ...this.settings(), ...patch } })
      return this.settings()
    })
    ipcMain.handle(IPC.rmScan, (_e, root: string, opts?: { rehash?: boolean }) => this.scan(root, !!opts?.rehash))
    ipcMain.handle(IPC.rmLastScan, () => {
      if (!this.lastScanResult && this.files.size === 0) return null
      const files = [...this.files.values()]
      return { ...(this.lastScanResult ?? { root: this.settings().cacheDir, warnings: [], elapsedMs: 0, partial: true, reused: 0, looksLikeRageCache: false }), files, stats: computeStats(files) }
    })
    ipcMain.handle(IPC.rmDecode, (_e, req: RmDecodeRequest) => this.decode(req))
    ipcMain.handle(IPC.rmLastDecode, () => this.lastDecodeResult)
    ipcMain.handle(IPC.rmInspect, (_e, id: string) => this.inspect(id))
    ipcMain.handle(IPC.rmHex, (_e, path: string, offset: number, length: number) => {
      this.assertKnownPath(path)
      return readWindow(path, offset, length)
    })
    ipcMain.handle(IPC.rmStrings, (_e, path: string, minLen: number, limit: number, maxBytes?: number) => {
      this.assertKnownPath(path)
      return extractStrings(path, Math.max(3, minLen | 0), Math.min(5000, limit | 0), maxBytes)
    })
    ipcMain.handle(IPC.rmSearch, (_e, path: string, query: string, mode: 'hex' | 'text', limit: number) => {
      this.assertKnownPath(path)
      const needle = mode === 'hex' ? Buffer.from(query.replace(/[^0-9a-f]/gi, ''), 'hex') : Buffer.from(query, 'utf8')
      if (needle.length === 0) throw new Error('Empty search pattern')
      return searchBytes(path, needle, Math.min(1000, limit | 0))
    })
    ipcMain.handle(IPC.rmReadText, (_e, path: string, maxBytes?: number) => {
      this.assertKnownPath(path)
      return this.readText(path, maxBytes)
    })
    ipcMain.handle(IPC.rmProviders, () => ({ providers: new DecryptionRegistry().list(), zstdAvailable: zstdAvailable() }))
    ipcMain.handle(IPC.rmRpfInfo, (_e, path: string) => rpfInfo(path))
    ipcMain.handle(IPC.rmServerProject, async (_e, serverDir: string, cacheRoot: string | null) => {
      const t0 = Date.now()
      const cache = cacheRoot ? [...this.files.values()] : null
      const p = await buildServerProject(serverDir, cache)
      this.log.info('ragemp.server', `Server project read in ${Date.now() - t0} ms: ${p.files.length} files` + (p.nameProbe ? ` · name probe ${p.nameProbe.variant} = ${p.nameProbe.matches} matches` : ' · name probe: no matches') + (p.warnings.length ? ` · ${p.warnings.join('; ')}` : ''))
      return p
    })
    ipcMain.handle(IPC.rmDisableListPreview, (_e, serverDir: string, paths: string[]) => disableListPreview(serverDir, paths))
    ipcMain.handle(IPC.rmDisableListWrite, (_e, serverDir: string, content: string) => {
      const r = disableListWrite(serverDir, content)
      this.log.warn('ragemp.server', `DISABLE_ENCRYPTION_LIST written: ${r.path}` + (r.backupPath ? ` (backup ${r.backupPath})` : ' (new file)'))
      return r
    })
    ipcMain.handle(IPC.rmExportSource, (_e, serverDir: string, outputDir: string, rel: string[]) => {
      if (!rel.length) throw new Error('Nothing selected')
      const out = outputDir || join(getSettings().workspaceDir, 'ClothStudio_Recovery')
      const job = this.jobs.create('ragemp', `RAGE MP · export ${rel.length} source files`, `→ ${out}`)
      let cancelled = false
      this.jobs.onCancel(job.id, () => {
        cancelled = true
      })
      this.log.info('ragemp.server', `Source export: ${rel.length} files → ${out}`, job.id)
      exportSource(serverDir, out, rel, { isCancelled: () => cancelled, onProgress: (fr, d) => this.jobs.update(job.id, { status: 'running', progress: fr, detail: d }) })
        .then((r) => {
          this.jobs.update(job.id, { status: 'done', progress: 1, detail: `written ${r.written} · failed ${r.failed} · ${Math.round(r.bytes / 1048576)} MiB`, outputPath: r.outputDir, sizeBytes: r.bytes })
          this.log.info('ragemp.server', `Source export done: ${r.written} written, ${r.failed} failed · ${r.manifestPath}`, job.id)
        })
        .catch((e) => {
          if (cancelled) return
          this.jobs.update(job.id, { status: 'error', detail: (e as Error).message })
          this.log.error('ragemp.server', `Source export failed: ${(e as Error).message}`, job.id)
        })
      return job
    })
  }

  /** Инспектор читает только файлы текущего сканирования, выгрузки или исходников сервера */
  private assertKnownPath(path: string): void {
    const p = path.toLowerCase()
    for (const f of this.files.values()) if (f.absPath.toLowerCase() === p || f.outputPath?.toLowerCase() === p) return
    const s = this.settings()
    const roots = [s.cacheDir, s.outDir, s.serverDir, getSettings().workspaceDir, this.lastDecodeResult?.outputDir ?? ''].filter(Boolean).map((r) => r.toLowerCase().replace(/[\\/]+$/, ''))
    if (roots.some((r) => p.startsWith(r + '\\') || p.startsWith(r + '/'))) return
    throw new Error('Path is outside the scanned cache, output or server folders')
  }

  get engineInfo(): Engine['info'] {
    return this.engine.info
  }
}
