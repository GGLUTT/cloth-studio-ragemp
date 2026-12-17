import { BrowserWindow, dialog, ipcMain } from 'electron'
import { join } from 'path'
import { IPC } from '@shared/ipc'
import type { ArchiveExportRequest, ArchiveScanResult, Job } from '@shared/types'
import type { Engine } from './engine'
import type { JobManager } from './jobs'
import type { LogBus } from './log'
import { getSettings, setSettings } from './settings'

/**
 * Модуль «Архивы»: сканирование .rpf, содержимое архива, выгрузка на диск.
 * Тяжёлая работа — в движке (CodeWalker) или в Node-заглушке (rpfNode.ts);
 * здесь — задачи («Выгрузки»), журнал (LogBus) и IPC.
 */
export class ArchiveService {
  private seq = 0
  private last: ArchiveScanResult | null = null

  constructor(
    private engine: Engine,
    private jobs: JobManager,
    private log: LogBus
  ) {}

  /** Запрос #N в журнале — как в консоли на вкладке */
  private next(): number {
    return ++this.seq
  }

  async scan(roots: string[]): Promise<ArchiveScanResult> {
    const n = this.next()
    const t0 = Date.now()
    if (roots.length === 0) {
      this.log.warn('archive.scan', `Запрос #${n} — нет папок для сканирования. Нажмите «Выбрать папку»`)
      return { roots, archives: [], total: 0, sizeBytes: 0, warnings: [], elapsedMs: 0 }
    }
    const job = this.jobs.create('archive', 'Сканирование RPF', `Корней: ${roots.length}`)
    this.log.info('archive.scan', `Запрос #${n} — сканирование: ${roots.join('; ')}`, job.id)
    try {
      const r = await this.engine.archiveScan(roots, job.id)
      this.last = r
      for (const w of r.warnings) this.log.warn('archive.scan', w, job.id)
      const secs = ((Date.now() - t0) / 1000).toFixed(1)
      this.jobs.update(job.id, {
        status: 'done',
        progress: 1,
        detail: `Найдено RPF: ${r.total} · ${formatKiB(r.sizeBytes)}` + (r.warnings.length ? ` · предупреждений: ${r.warnings.length}` : ''),
        sizeBytes: r.sizeBytes
      })
      this.log.info('archive.scan', `Запрос #${n} — завершён, ${secs} с · найдено RPF: ${r.total}`, job.id)
      return r
    } catch (e) {
      const msg = (e as Error).message
      this.jobs.update(job.id, { status: 'error', detail: msg })
      this.log.error('archive.scan', `Запрос #${n} — ошибка: ${msg}`, job.id)
      throw e
    }
  }

  /** Выгрузка: задача в «Выгрузках», результат — в журнал */
  export(req: ArchiveExportRequest): Job {
    if (req.items.length === 0) throw new Error('Ничего не выбрано для выгрузки')
    const n = this.next()
    const outDir = req.outputDir || join(getSettings().workspaceDir, 'archives')
    const title = req.items.length === 1 ? `Выгрузка · ${labelOf(req.items[0])}` : `Выгрузка · ${req.items.length} архивов`
    const job = this.jobs.create('archive', title, `→ ${outDir}`)
    this.jobs.onCancel(job.id, () => void this.engine.cancel(job.id).catch((e) => console.error('[cancel]', e)))
    this.log.info('archive.export', `Запрос #${n} — выгрузка ${req.items.length} эл. → ${outDir}` + (req.verifyHash === false ? ' (без sha256)' : ''), job.id)
    const t0 = Date.now()
    this.engine
      .archiveExport(job.id, { ...req, outputDir: outDir })
      .then((r) => {
        const secs = ((Date.now() - t0) / 1000).toFixed(1)
        this.jobs.update(job.id, {
          status: r.skipped && !r.written ? 'error' : 'done',
          progress: 1,
          detail:
            `Записано ${r.written}` + (r.skipped ? `, пропущено ${r.skipped}` : '') + ` · ${formatKiB(r.sizeBytes)} · проверено` +
            (r.warnings.length ? ` · ${r.warnings.join('; ')}` : ''),
          outputPath: r.outputDir,
          sizeBytes: r.sizeBytes
        })
        this.log.info('archive.export', `Запрос #${n} — завершён, ${secs} с · записано ${r.written}, пропущено ${r.skipped}`, job.id)
      })
      .catch((err) => {
        const msg = (err as Error).message
        this.jobs.update(job.id, { status: 'error', detail: msg })
        this.log.error('archive.export', `Запрос #${n} — ${this.jobs.isCancelled(job.id) ? 'остановлен' : 'ошибка'}: ${msg}`, job.id)
      })
    return job
  }

  register(): void {
    const win = (e: Electron.IpcMainInvokeEvent): BrowserWindow | null => BrowserWindow.fromWebContents(e.sender)

    ipcMain.handle(IPC.archiveScan, (_e, roots: string[]) => {
      const list = Array.isArray(roots) && roots.length ? roots : (getSettings().archiveRoots ?? [])
      setSettings({ archiveRoots: list })
      return this.scan(list)
    })

    ipcMain.handle(IPC.archiveEntries, async (_e, diskPath: string, innerPath: string) => {
      const n = this.next()
      const t0 = Date.now()
      try {
        const list = await this.engine.archiveEntries(diskPath, innerPath || '')
        this.log.debug('archive.entries', `Запрос #${n} — ${innerPath || diskPath}: файлов ${list.length}, ${Date.now() - t0} мс`)
        return list
      } catch (e) {
        this.log.error('archive.entries', `Запрос #${n} — ${innerPath || diskPath}: ${(e as Error).message}`)
        throw e
      }
    })

    ipcMain.handle(IPC.archiveExport, (_e, req: ArchiveExportRequest) => this.export(req))

    ipcMain.handle(IPC.archivePickRoots, async (e) => {
      const res = await dialog.showOpenDialog(win(e)!, {
        title: 'Папка с архивами (dlcpacks, client_packages …) или сам .rpf',
        properties: ['openDirectory', 'openFile', 'multiSelections'],
        filters: [{ name: 'RPF-архив', extensions: ['rpf'] }, { name: 'Все файлы', extensions: ['*'] }]
      })
      if (res.canceled || res.filePaths.length === 0) return null
      const roots = [...new Set([...(getSettings().archiveRoots ?? []), ...res.filePaths])]
      setSettings({ archiveRoots: roots })
      return roots
    })

    // --- журнал ---
    ipcMain.handle(IPC.logList, (_e, limit?: number) => this.log.list(limit))
    ipcMain.handle(IPC.logClear, () => this.log.clear())
    ipcMain.handle(IPC.logFile, () => this.log.file())
  }

  get lastScan(): ArchiveScanResult | null {
    return this.last
  }
}

function labelOf(it: { diskPath: string; innerPath: string }): string {
  return it.innerPath ? it.innerPath.split('/').pop()! : it.diskPath.split(/[\\/]/).pop()!
}

export function formatKiB(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KiB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`
}
