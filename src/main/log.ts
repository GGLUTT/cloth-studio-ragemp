import { BrowserWindow } from 'electron'
import { appendFileSync, mkdirSync } from 'fs'
import { join } from 'path'
import { IPC } from '@shared/ipc'
import type { LogEntry, LogLevel } from '@shared/types'
import { getSettings } from './settings'

const RING = 2000

/**
 * Журнал операций: кольцевой буфер в main, рассылка каждой записи во все окна (IPC.logEntry)
 * и дублирование в файл <workspace>/logs/cloth-studio_<дата>.log.
 * Используется сканером/выгрузкой архивов и мостом движка (нотификации job.log).
 */
export class LogBus {
  private buf: LogEntry[] = []
  private seq = 0
  private fileDay = ''
  private filePath = ''

  /** путь текущего файла журнала (создаётся при первой записи за день) */
  file(): string {
    const day = new Date().toISOString().slice(0, 10)
    if (day !== this.fileDay) {
      const dir = join(getSettings().workspaceDir, 'logs')
      mkdirSync(dir, { recursive: true })
      this.fileDay = day
      this.filePath = join(dir, `cloth-studio_${day}.log`)
    }
    return this.filePath
  }

  push(level: LogLevel, source: string, text: string, jobId?: string): LogEntry {
    const e: LogEntry = { seq: ++this.seq, ts: Date.now(), level, source, text, jobId }
    this.buf.push(e)
    if (this.buf.length > RING) this.buf.splice(0, this.buf.length - RING)
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.logEntry, e)
    try {
      const t = new Date(e.ts).toISOString().replace('T', ' ').slice(0, 19)
      appendFileSync(this.file(), `${t} [${level.toUpperCase().padEnd(5)}] ${source}: ${text}\n`, 'utf8')
    } catch (err) {
      console.error('[log] файл', err)
    }
    return e
  }

  debug = (source: string, text: string, jobId?: string): LogEntry => this.push('debug', source, text, jobId)
  info = (source: string, text: string, jobId?: string): LogEntry => this.push('info', source, text, jobId)
  warn = (source: string, text: string, jobId?: string): LogEntry => this.push('warn', source, text, jobId)
  error = (source: string, text: string, jobId?: string): LogEntry => this.push('error', source, text, jobId)

  list(limit = 500): LogEntry[] {
    return this.buf.slice(-limit)
  }

  clear(): void {
    this.buf = []
  }
}
