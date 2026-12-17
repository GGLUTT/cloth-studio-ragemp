import { BrowserWindow } from 'electron'
import { randomUUID } from 'crypto'
import { IPC } from '@shared/ipc'
import type { Job, JobKind } from '@shared/types'

/** Очередь фоновых задач. Каждое изменение рассылается во все окна. */
export class JobManager {
  private jobs = new Map<string, Job>()
  private cancelHandlers = new Map<string, () => void>()

  create(kind: JobKind, title: string, detail = 'В очереди'): Job {
    const job: Job = {
      id: randomUUID(),
      kind,
      title,
      status: 'queued',
      progress: 0,
      detail,
      createdAt: Date.now()
    }
    this.jobs.set(job.id, job)
    this.emit(job)
    return job
  }

  update(id: string, patch: Partial<Job>): Job | undefined {
    const job = this.jobs.get(id)
    if (!job) return undefined
    // остановленная задача больше не меняется: поздний прогресс/ошибка движка игнорируются
    if (job.status === 'cancelled') return job
    Object.assign(job, patch)
    if ((patch.status === 'done' || patch.status === 'error') && !job.finishedAt) {
      job.finishedAt = Date.now()
    }
    if (job.finishedAt) this.cancelHandlers.delete(id)
    this.emit(job)
    return job
  }

  /** Что сделать при остановке (например, сказать движку прервать сборку) */
  onCancel(id: string, fn: () => void): void {
    this.cancelHandlers.set(id, fn)
  }

  isCancelled(id: string): boolean {
    return this.jobs.get(id)?.status === 'cancelled'
  }

  /** Остановить задачу. false — если она уже завершилась. */
  cancel(id: string): boolean {
    const job = this.jobs.get(id)
    if (!job || job.status === 'done' || job.status === 'error' || job.status === 'cancelled') return false
    const fn = this.cancelHandlers.get(id)
    this.cancelHandlers.delete(id)
    Object.assign(job, { status: 'cancelled', detail: 'Остановлено', finishedAt: Date.now() })
    this.emit(job)
    try {
      fn?.()
    } catch (e) {
      console.error('[jobs] cancel', e)
    }
    return true
  }

  list(): Job[] {
    return [...this.jobs.values()].sort((a, b) => b.createdAt - a.createdAt)
  }

  private emit(job: Job): void {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(IPC.jobUpdate, { ...job })
    }
  }
}
