import { BrowserWindow } from 'electron'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs'
import { join, relative, sep } from 'path'
import type { CatalogSnapshot, Job } from '@shared/types'
import type { Engine } from './engine'
import type { JobManager } from './jobs'
import { getSettings } from './settings'

export interface RenderOptions {
  kind: 'clothing' | 'vehicle' | 'object'
  width: number
  height: number
  paint?: string
}

const safe = (id: string): string => id.replace(/[^a-z0-9_-]+/gi, '_')
const modsKey = (mods?: Record<string, number>): string =>
  mods && Object.keys(mods).length
    ? Object.entries(mods)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k.replace('VMT_', '').toLowerCase()}${v}`)
        .join('_')
    : ''

/** Версия кэша: меняется, когда меняется экспорт/рендер — старые файлы не используются */
const CACHE = 'cache/v7'

/**
 * Превью и 3D-модели:
 *  workspace/cache/v3/models/<id>[__tN][__mods][__wheel].glb  — экспорт движка (+ .json с пояснением)
 *  workspace/cache/v3/previews/<id>__tN.png                   — рендер скрытым окном (three.js)
 *  workspace/cache/v3/anims/<dict>__<clip>__<gender>.glb       — персонаж с анимацией
 */
export class PreviewService {
  private win: BrowserWindow | null = null
  private ready: Promise<void> | null = null
  private inflight = new Map<string, Promise<string | null>>()

  constructor(private engine: Engine, private jobs: JobManager) {}

  private get ws(): string {
    return getSettings().workspaceDir
  }
  private dir(name: string): string {
    const d = join(this.ws, name)
    mkdirSync(d, { recursive: true })
    return d
  }

  url(abs: string): string {
    const rel = relative(this.ws, abs).split(sep).map(encodeURIComponent).join('/')
    let v = 0
    try {
      v = Math.round(statSync(abs).mtimeMs)
    } catch {
      /* нет файла */
    }
    return `cs-asset://ws/${rel}?v=${v}`
  }

  modelPath(id: string, tex: number, mods?: Record<string, number>, wheel?: string): string {
    const m = modsKey(mods)
    return join(this.dir(`${CACHE}/models`), `${safe(id)}__t${tex}${m ? '__' + m : ''}${wheel ? '__' + safe(wheel) : ''}.glb`)
  }
  previewPath(id: string, tex: number): string {
    return join(this.dir(`${CACHE}/previews`), `${safe(id)}__t${tex}.png`)
  }

  /** Проставляет hasPreview / previewUrl по файлам в previews/ */
  decorate(snap: CatalogSnapshot): CatalogSnapshot {
    let files = new Set<string>()
    try {
      files = new Set(readdirSync(this.dir(`${CACHE}/previews`)))
    } catch {
      /* пусто */
    }
    const prev = (id: string, t: number): string | undefined => {
      const name = `${safe(id)}__t${t}.png`
      return files.has(name) ? this.url(join(this.ws, CACHE, 'previews', name)) : undefined
    }
    for (const c of snap.clothing) {
      c.textures = c.textures.map((t) => ({ ...t, previewUrl: prev(c.id, t.index) }))
      c.previewUrl = c.textures[0]?.previewUrl
      c.hasPreview = !!c.previewUrl
    }
    for (const v of snap.vehicles) {
      v.previewUrl = prev(v.id, 0)
      v.hasPreview = !!v.previewUrl
      v.mods ??= []
    }
    for (const a of snap.props ?? []) {
      a.previewUrl = prev(a.id, 0)
      a.hasPreview = !!a.previewUrl
    }
    snap.wheels ??= []
    snap.maps ??= []
    snap.interiors ??= []
    snap.props ??= []
    snap.anims ??= []
    return snap
  }

  /** GLB для вьювера (из кэша или экспортом в движке) + пояснение (сколько объектов показано и т.п.) */
  async model(id: string, tex: number, mods?: Record<string, number>, wheel?: string): Promise<{ path: string; note?: string }> {
    const path = this.modelPath(id, tex, mods, wheel)
    const meta = path + '.json'
    if (!existsSync(path)) {
      const world = id.startsWith('map:') || id.startsWith('mlo:')
      const r = await this.engine.exportModel({
        itemId: id,
        textureIndex: tex,
        mods,
        wheel,
        outPath: path,
        maxTexture: world ? 128 : 1024
      })
      writeFileSync(meta, JSON.stringify({ note: r.note ?? '' }), 'utf8')
      return { path, note: r.note }
    }
    let note: string | undefined
    try {
      note = JSON.parse(readFileSync(meta, 'utf8')).note
    } catch {
      /* нет пояснения */
    }
    return { path, note }
  }

  /** Персонаж freemode с запечённой анимацией */
  async anim(dictId: string, clip: string, gender: 'male' | 'female'): Promise<{ path: string; note?: string }> {
    const path = join(this.dir(`${CACHE}/anims`), `${safe(dictId)}__${safe(clip)}__${gender}.glb`)
    const meta = path + '.json'
    if (!existsSync(path)) {
      const r = await this.engine.exportAnim({ dictId, clip, gender, outPath: path })
      writeFileSync(meta, JSON.stringify({ note: r.note ?? '' }), 'utf8')
      return { path, note: r.note }
    }
    let note: string | undefined
    try {
      note = JSON.parse(readFileSync(meta, 'utf8')).note
    } catch {
      /* нет */
    }
    return { path, note }
  }

  /**
   * PNG одной расцветки. Рендер строго по одному (одно скрытое окно), очередь — стек:
   * последний запрос (видимая карточка, только что выбранная расцветка) выполняется первым.
   */
  ensure(id: string, tex: number, force = false): Promise<string | null> {
    const key = `${id}#${tex}`
    const existing = this.inflight.get(key)
    if (existing) return existing
    const out = this.previewPath(id, tex)
    if (!force && existsSync(out)) return Promise.resolve(this.url(out))

    const task = new Promise<string | null>((resolve, reject) => {
      this.stack.push({
        run: async () => {
          const { path: glb } = await this.model(id, tex)
          const isVeh = id.startsWith('veh:')
          const isObj = id.startsWith('arch:') || id.startsWith('game:') || id.startsWith('wheel:') || id.startsWith('vwheel:')
          const png = await this.render(this.url(glb), {
            kind: isVeh ? 'vehicle' : isObj ? 'object' : 'clothing',
            width: isVeh ? 640 : 480,
            height: 400
          })
          writeFileSync(out, png)
          return this.url(out)
        },
        resolve,
        reject
      })
      void this.pump()
    })
    this.inflight.set(key, task)
    task.finally(() => this.inflight.delete(key)).catch(() => undefined)
    return task
  }

  private stack: { run: () => Promise<string | null>; resolve: (v: string | null) => void; reject: (e: unknown) => void }[] = []
  private busy = false

  private async pump(): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      while (this.stack.length) {
        const t = this.stack.pop()!
        try {
          t.resolve(await t.run())
        } catch (e) {
          t.reject(e)
        }
      }
    } finally {
      this.busy = false
    }
  }

  /** Пакетный рендер с прогрессом в «Выгрузках» */
  batch(ids: string[]): Job {
    const job = this.jobs.create('previews', `Превью · ${ids.length} шт.`, 'Подготовка…')
    void (async () => {
      let ok = 0
      const errors: string[] = []
      for (let i = 0; i < ids.length; i++) {
        if (this.jobs.isCancelled(job.id)) return // остановили — остальное не снимаем
        try {
          await this.ensure(ids[i], 0)
          ok++
        } catch (e) {
          errors.push(`${ids[i]}: ${(e as Error).message}`)
          console.error('[preview]', ids[i], e)
        }
        this.jobs.update(job.id, {
          status: 'running',
          progress: (i + 1) / ids.length,
          detail: `Снято ${i + 1} из ${ids.length} · ${Math.round(((i + 1) / ids.length) * 100)}%`
        })
      }
      this.jobs.update(job.id, {
        status: ok === 0 && errors.length ? 'error' : 'done',
        progress: 1,
        detail: errors.length
          ? `Готово ${ok} из ${ids.length} · ошибок: ${errors.length} (${errors[0].slice(0, 120)})`
          : `Готово · снято ${ok}`
      })
    })()
    return job
  }

  // ---------- скрытое окно-рендерер ----------

  private async window(): Promise<BrowserWindow> {
    if (this.win && !this.win.isDestroyed()) {
      await this.ready
      return this.win
    }
    const win = new BrowserWindow({
      show: false,
      width: 800,
      height: 600,
      webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false }
    })
    this.win = win
    this.ready = new Promise<void>((resolve, reject) => {
      win.webContents.once('did-finish-load', () => resolve())
      win.webContents.once('did-fail-load', (_e, _c, desc) => reject(new Error('Рендер-окно: ' + desc)))
    })
    win.webContents.on('console-message', (_e, level, msg) => {
      if (level >= 2) console.error('[render]', msg)
    })
    if (process.env['ELECTRON_RENDERER_URL']) win.loadURL(process.env['ELECTRON_RENDERER_URL'] + '/render.html')
    else win.loadFile(join(__dirname, '../renderer/render.html'))
    await this.ready
    return win
  }

  private async render(url: string, opts: RenderOptions): Promise<Buffer> {
    const win = await this.window()
    const dataUrl = (await win.webContents.executeJavaScript(
      `window.renderGlb(${JSON.stringify(url)}, ${JSON.stringify(opts)})`,
      true
    )) as string
    if (!dataUrl?.startsWith('data:image/png;base64,')) throw new Error('Рендер вернул пустой кадр')
    return Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64')
  }

  dispose(): void {
    if (this.win && !this.win.isDestroyed()) this.win.destroy()
  }
}
