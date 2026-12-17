import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { createHash } from 'crypto'
import { IPC } from '@shared/ipc'
import type { AppSettings, BuildRequest, CatalogSnapshot, EngineInfo, Job, MapBuildObject, MapProject, SavedList } from '@shared/types'
import type { Engine } from './engine'
import type { JobManager } from './jobs'
import type { PreviewService } from './previews'
import { detectGtaDir, getSettings, setSettings } from './settings'

const PACK_NAME_RE = /^[a-z0-9_]{1,32}$/i

export function registerIpc(engine: Engine, jobs: JobManager, previews: PreviewService): void {
  let catalog: CatalogSnapshot | null = null
  let scanning: Promise<CatalogSnapshot> | null = null
  let keys: { loaded: boolean; error?: string } | null = null

  const gtaDir = (): string => {
    const s = getSettings()
    if (s.gtaDir) return s.gtaDir
    const found = detectGtaDir()
    if (found) setSettings({ gtaDir: found })
    return found ?? ''
  }

  // --- свои расцветки (из фото): workspace/custom/index.json = { itemId: [путь .ytd, …] } ---
  const customDir = (): string => join(getSettings().workspaceDir, 'custom')
  const customIndexPath = (): string => join(customDir(), 'index.json')
  const readCustom = (): Record<string, string[]> => {
    try {
      return JSON.parse(readFileSync(customIndexPath(), 'utf8')) as Record<string, string[]>
    } catch {
      return {}
    }
  }
  /** после сканирования: свои расцветки → к вещам (в движке и в снимке каталога) */
  const applyCustom = async (snap: CatalogSnapshot): Promise<void> => {
    const idx = readCustom()
    const live: Record<string, string[]> = {}
    for (const [id, files] of Object.entries(idx)) {
      const ok = files.filter((f) => existsSync(f))
      if (ok.length) live[id] = ok
    }
    if (Object.keys(live).length === 0) return
    try {
      await engine.customApply(live)
    } catch (e) {
      console.error('[custom.apply]', e)
      return
    }
    for (const item of snap.clothing) {
      const files = live[item.id]
      if (!files) continue
      for (const f of files) {
        const key = 'custom:' + f
        if (!item.textures.some((t) => t.file === key)) item.textures.push({ index: item.textures.length, file: key })
      }
    }
  }

  /** Скан всех подключённых DLC (одна операция за раз) */
  const scan = (title = 'Чтение DLC'): Promise<CatalogSnapshot> => {
    if (scanning) return scanning
    const dirs = getSettings().dlcDirs
    const job = dirs.length ? jobs.create('scan', title, 'Чтение архивов RPF…') : null
    scanning = engine
      .scan(dirs, gtaDir())
      .then(async (snap) => {
        await applyCustom(snap)
        catalog = previews.decorate(snap)
        if (job)
          jobs.update(job.id, {
            status: 'done',
            progress: 1,
            detail:
              `Найдено ${snap.clothing.length} вещей · ${snap.vehicles.length} машин` +
              (snap.warnings.length ? ` · предупреждений: ${snap.warnings.length}` : '')
          })
        return catalog
      })
      .catch((err) => {
        if (job) jobs.update(job.id, { status: 'error', detail: (err as Error).message })
        throw err
      })
      .finally(() => {
        scanning = null
      })
    return scanning
  }
  const loadCatalog = async (): Promise<CatalogSnapshot> => (catalog ? previews.decorate(catalog) : scan())

  const win = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): BrowserWindow | null =>
    BrowserWindow.fromWebContents(e.sender)

  // --- окно ---
  ipcMain.on(IPC.winMinimize, (e) => win(e)?.minimize())
  ipcMain.on(IPC.winToggleMaximize, (e) => {
    const w = win(e)
    if (w) w.isMaximized() ? w.unmaximize() : w.maximize()
  })
  ipcMain.on(IPC.winClose, (e) => win(e)?.close())

  // --- движок ---
  ipcMain.handle(IPC.engineInfo, async (): Promise<EngineInfo> => {
    const dir = gtaDir()
    if (!keys && dir && engine.info.mode === 'native') keys = await engine.loadKeys(dir).catch((e) => ({ loaded: false, error: String(e) }))
    return { ...engine.info, keysLoaded: keys?.loaded, keysError: keys?.error ?? (dir ? undefined : 'Папка GTA V не найдена') }
  })
  ipcMain.handle(IPC.catalogGet, () => loadCatalog())
  ipcMain.handle(IPC.catalogRescan, () => scan('Повторное чтение DLC'))

  ipcMain.handle(IPC.dlcConnect, async (e) => {
    const res = await dialog.showOpenDialog(win(e)!, {
      title: 'Подключить DLC: папку пака (с dlc.rpf), папку с паками или сам .rpf',
      properties: ['openDirectory', 'multiSelections']
    })
    if (res.canceled || res.filePaths.length === 0) return null
    setSettings({ dlcDirs: [...new Set([...getSettings().dlcDirs, ...res.filePaths])] })
    return scan()
  })

  ipcMain.handle(IPC.previewsRender, async (_e, itemIds: string[]) => {
    await loadCatalog()
    return previews.batch(itemIds)
  })

  ipcMain.handle(IPC.previewEnsure, async (_e, itemId: string, tex: number) => {
    await loadCatalog()
    return previews.ensure(itemId, tex)
  })

  ipcMain.handle(IPC.modelGet, async (_e, itemId: string, tex: number, mods?: Record<string, number>, wheel?: string) => {
    await loadCatalog()
    const r = await previews.model(itemId, tex, mods, wheel)
    return { url: previews.url(r.path), note: r.note }
  })

  ipcMain.handle(IPC.animGet, async (_e, dictId: string, clip: string, gender: 'male' | 'female') => {
    await loadCatalog()
    const r = await previews.anim(dictId, clip, gender)
    return { url: previews.url(r.path), note: r.note }
  })

  /** Запуск сборки: задача в «Выгрузках» + промис её завершения (для пересборки нескольких паков по очереди) */
  const startBuild = async (req: BuildRequest): Promise<{ job: Job; done: Promise<unknown> }> => {
    if (!PACK_NAME_RE.test(req.packName)) {
      throw new Error('Имя пака: только латиница, цифры и «_», до 32 символов')
    }
    const snap = await loadCatalog()
    const known = new Set(snap.clothing.map((i) => i.id))
    const itemIds = req.itemIds.filter((id) => known.has(id))
    if (itemIds.length === 0) throw new Error('Пак пуст — выберите хотя бы одну вещь')

    const outDir = req.outputDir || join(getSettings().workspaceDir, 'selected_clothing', req.packName)
    const job = jobs.create('build', `Сборка DLC · ${req.packName}`)
    jobs.onCancel(job.id, () => void engine.cancel(job.id).catch((e) => console.error('[cancel]', e)))
    const done = engine
      .build(job.id, { ...req, itemIds }, outDir)
      .then(async (r) => {
        // превью каждой расцветки — в <пак>/previews под новыми именами (jbib_diff_000_a_uni.png)
        let shots = 0
        let failed = 0
        try {
          const report = JSON.parse(readFileSync(join(outDir, 'build_report.json'), 'utf8')) as {
            items: { itemId: string; to: { collection?: string; model: string; textures: string[] } }[]
          }
          const total = report.items.reduce((s, i) => s + i.to.textures.length, 0)
          // несколько коллекций (>255 вещей в слоте) — имена файлов повторяются, раскладываем по папкам
          const multi = new Set(report.items.map((i) => i.to.collection)).size > 1
          for (const it of report.items) {
            const dir = multi && it.to.collection ? join(outDir, 'previews', it.to.collection) : join(outDir, 'previews')
            mkdirSync(dir, { recursive: true })
            for (let t = 0; t < it.to.textures.length; t++) {
              if (jobs.isCancelled(job.id)) return // остановили на этапе превью: dlc.rpf уже собран
              try {
                await previews.ensure(it.itemId, t)
                const png = previews.previewPath(it.itemId, t)
                const base = it.to.textures[t].replace(/\.ytd$/i, '')
                copyFileSync(png, join(dir, base + '.png'))
                if (t === 0) copyFileSync(png, join(dir, it.to.model.replace(/\.ydd$/i, '') + '.png'))
                shots++
              } catch (e) {
                failed++
                console.error('[build preview]', it.itemId, t, e)
              }
              jobs.update(job.id, {
                status: 'running',
                progress: 0.97 + (0.03 * (shots + failed)) / Math.max(1, total),
                detail: `Превью: снято ${shots + failed} из ${total} · ${Math.round(((shots + failed) / Math.max(1, total)) * 100)}%`
              })
            }
          }
        } catch (e) {
          console.error('[build previews]', e)
        }
        jobs.update(job.id, {
          status: 'done',
          progress: 1,
          detail:
            (r.rpfPacked
              ? `Готово · DLC собран и проверен · ${itemIds.length} вещей`
              : `Собрано без dlc.rpf: ${r.warnings.join('; ')}`) +
            ` · превью: ${shots}` + (failed ? ` (ошибок: ${failed})` : '') +
            (r.rpfPacked && r.warnings.length ? ` · ⚠ ${r.warnings.join(' · ')}` : ''),
          outputPath: r.outputPath,
          sizeBytes: r.sizeBytes
        })
      })
      .catch((err) => jobs.update(job.id, { status: 'error', detail: (err as Error).message }))
    return { job, done }
  }
  ipcMain.handle(IPC.dlcBuild, async (_e, req: BuildRequest) => (await startBuild(req)).job)

  // --- пересборка по build_report.json прошлых сборок: те же вещи в том же порядке (номера не меняются) ---
  ipcMain.handle(IPC.dlcRebuild, async (_e, dir: string) => {
    if (!dir) throw new Error('Не выбрана папка')
    const reports: string[] = []
    const direct = join(dir, 'build_report.json')
    if (existsSync(direct)) reports.push(direct)
    else
      for (const d of readdirSync(dir, { withFileTypes: true }))
        if (d.isDirectory() && existsSync(join(dir, d.name, 'build_report.json'))) reports.push(join(dir, d.name, 'build_report.json'))
    if (reports.length === 0) throw new Error('В папке нет build_report.json — выбери папку пака (selected_clothing/<пак>) или папку selected_clothing')
    const snap = await loadCatalog()
    const known = new Set(snap.clothing.map((i) => i.id))
    const plans: { packName: string; itemIds: string[]; outDir: string; missing: number }[] = []
    for (const f of reports) {
      try {
        const r = JSON.parse(readFileSync(f, 'utf8')) as { packName?: string; items?: { itemId: string }[] }
        if (!r.packName || !r.items?.length) continue
        const ids = r.items.map((i) => i.itemId)
        plans.push({ packName: r.packName, itemIds: ids, outDir: join(f, '..'), missing: ids.filter((id) => !known.has(id)).length })
      } catch (e) {
        console.error('[rebuild]', f, e)
      }
    }
    if (plans.length === 0) throw new Error('Отчёты сборок не прочитались')
    const broken = plans.filter((p) => p.missing > 0)
    if (broken.length)
      throw new Error(
        `Не все вещи найдены в подключённых DLC — подключи исходные паки и повтори: ` +
          broken.map((p) => `${p.packName} (нет ${p.missing})`).join(', ')
      )
    // по очереди: большие паки весят гигабайты, параллельно не нужно
    const first = await startBuild({ packName: plans[0].packName, itemIds: plans[0].itemIds, outputDir: plans[0].outDir })
    void (async () => {
      await first.done
      for (const p of plans.slice(1)) {
        try {
          const s = await startBuild({ packName: p.packName, itemIds: p.itemIds, outputDir: p.outDir })
          await s.done
        } catch (e) {
          console.error('[rebuild]', p.packName, e)
        }
      }
    })()
    return { count: plans.length, packs: plans.map((p) => p.packName), first: first.job }
  })

  // --- конструктор образов: 3D персонажа с вещами (кэш по составу образа) ---
  ipcMain.handle(IPC.outfitModel, async (_e, gender: 'male' | 'female', items: { itemId: string; textureIndex: number }[]) => {
    await loadCatalog()
    const key = createHash('sha1').update(JSON.stringify([gender, items, readCustom()])).digest('hex').slice(0, 16)
    const dir = join(getSettings().workspaceDir, 'cache', 'outfits')
    mkdirSync(dir, { recursive: true })
    const out = join(dir, `${gender}_${key}.glb`)
    if (!existsSync(out)) await engine.outfitExport({ gender, items, outPath: out, maxTexture: 1024 })
    return { url: previews.url(out) }
  })

  // --- управляемость машин ---
  ipcMain.handle(IPC.handlingGet, async (_e, vehicleId: string) => {
    await loadCatalog()
    return engine.handlingGet(vehicleId)
  })
  ipcMain.handle(IPC.handlingBuild, async (_e, vehicleId: string, values: Record<string, number>) => {
    await loadCatalog()
    const model = vehicleId.replace(/^veh:/, '')
    const outDir = join(getSettings().workspaceDir, 'handling', `${model}_${Date.now().toString(36)}`)
    const job = jobs.create('handling', `Управляемость · ${model}`)
    jobs.onCancel(job.id, () => void engine.cancel(job.id).catch((e) => console.error('[cancel]', e)))
    engine
      .handlingBuild({ jobId: job.id, vehicleId, outputDir: outDir, values })
      .then((r) =>
        jobs.update(job.id, {
          status: 'done',
          progress: 1,
          detail: `Готово · изменено значений: ${r.changed} (handling «${r.handlingName}») · замени пак ${r.packFolder}` + (r.warnings.length ? ` · ${r.warnings.join('; ')}` : ''),
          outputPath: r.outputPath,
          sizeBytes: r.sizeBytes
        })
      )
      .catch((err) => {
        if (jobs.isCancelled(job.id)) rmSync(outDir, { recursive: true, force: true })
        jobs.update(job.id, { status: 'error', detail: (err as Error).message })
      })
    return job
  })

  // --- свои расцветки ---
  const safe = (s: string): string => s.replace(/[^a-z0-9_]+/gi, '_')
  ipcMain.handle(IPC.texDiffuse, async (_e, itemId: string, textureIndex: number) => {
    await loadCatalog()
    const out = join(getSettings().workspaceDir, 'cache', 'custom_base', `${safe(itemId)}_${textureIndex}.png`)
    const r = await engine.textureDiffuse(itemId, textureIndex, out)
    // PNG байтами: в редакторе — blob: того же origin (картинка с cs-asset испортила бы canvas для getImageData)
    const buf = readFileSync(r.path)
    return { png: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), width: r.width, height: r.height, fullWidth: r.fullWidth, fullHeight: r.fullHeight }
  })
  ipcMain.handle(IPC.texCustom, async (_e, itemId: string, baseTexture: number, rgba: ArrayBuffer, width: number, height: number) => {
    const snap = await loadCatalog()
    const item = snap.clothing.find((c) => c.id === itemId)
    if (!item) throw new Error('Вещь не найдена в каталоге')
    if (rgba.byteLength < width * height * 4) throw new Error('Повреждена картинка')
    const dir = join(customDir(), safe(itemId))
    mkdirSync(dir, { recursive: true })
    const tmp = join(dir, '_last.rgba')
    writeFileSync(tmp, Buffer.from(rgba))
    const out = join(dir, `custom_${Date.now().toString(36)}.ytd`)
    const r = await engine.textureCustom({ itemId, baseTexture, rgbaPath: tmp, width, height, outPath: out })
    rmSync(tmp, { force: true })
    const idx = readCustom()
    idx[itemId] = [...(idx[itemId] ?? []), out]
    writeFileSync(customIndexPath(), JSON.stringify(idx, null, 2), 'utf8')
    item.textures = r.textures // снимок каталога в main — тот же объект, что у движка
    return r
  })

  // --- перепаковка готовых паков на части (без пересборки) ---
  ipcMain.handle(IPC.dlcRepack, async (_e, inputDir: string) => {
    // отключено: раскладка «основной (.ymt) + части с моделями» в RAGE MP падает с ERR_SYS_FILELOAD (проверено в игре)
    throw new Error('Перепаковка на части отключена: такие паки не загружаются в RAGE MP. Собирайте пак одним dlc.rpf')
    // eslint-disable-next-line no-unreachable
    if (!inputDir) throw new Error('Не выбрана папка')
    await loadCatalog()
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
    const outDir = join(getSettings().workspaceDir, 'repacked', stamp)
    const job = jobs.create('build', `Перепаковка DLC · ${inputDir.split(/[\\/]/).pop()}`)
    jobs.onCancel(job.id, () => void engine.cancel(job.id).catch((e) => console.error('[cancel]', e)))
    engine
      .repack(job.id, inputDir, outDir)
      .then((r) => {
        const split = r.packs.filter((p) => p.split)
        const same = r.packs.filter((p) => !p.split)
        jobs.update(job.id, {
          status: 'done',
          progress: 1,
          detail:
            (split.length
              ? `Готово · разбито: ${split.map((p) => `${p.name} → ${p.archives}`).join(', ')}`
              : 'Все паки и так меньше 145 МБ — перепаковка не нужна') +
            (same.length && split.length ? ` · скопировано без изменений: ${same.length}` : '') +
            ' · номера вещей не изменились · см. УСТАНОВКА.txt' +
            (r.warnings.length ? ` · ${r.warnings.join('; ')}` : ''),
          outputPath: r.outputPath,
          sizeBytes: r.sizeBytes
        })
      })
      .catch((err) => jobs.update(job.id, { status: 'error', detail: (err as Error).message }))
    return job
  })

  // --- конструктор маппинга ---
  const projDir = (): string => {
    const d = join(getSettings().workspaceDir, 'projects')
    mkdirSync(d, { recursive: true })
    return d
  }
  const safeName = (s: string): string => s.replace(/[^a-z0-9_\-а-яё ]+/gi, '_').trim() || 'project'

  ipcMain.handle(IPC.mapProps, async (_e, q: string) => {
    await loadCatalog()
    return engine.gameProps(q)
  })

  ipcMain.handle(IPC.mapPhoto, (_e, name: string, w: number, h: number, rgba: ArrayBuffer, png: ArrayBuffer) => {
    const id = `ph_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    const dir = join(projDir(), 'photos')
    mkdirSync(dir, { recursive: true })
    const rawPath = join(dir, `${id}.rgba`)
    const pngPath = join(dir, `${id}.png`)
    if (rgba.byteLength < w * h * 4) throw new Error('Повреждено изображение')
    writeFileSync(rawPath, Buffer.from(rgba))
    writeFileSync(pngPath, Buffer.from(png))
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ name, w, h }), 'utf8')
    return { id, url: previews.url(pngPath), rawPath }
  })

  ipcMain.handle(IPC.mapSave, (_e, p: MapProject) => {
    const file = join(projDir(), safeName(p.name) + '.json')
    writeFileSync(file, JSON.stringify(p, null, 2), 'utf8')
    return file
  })

  ipcMain.handle(IPC.mapList, () =>
    readdirSync(projDir())
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.replace(/\.json$/, ''))
  )

  ipcMain.handle(IPC.mapLoad, (_e, name: string) => {
    const p = JSON.parse(readFileSync(join(projDir(), safeName(name) + '.json'), 'utf8')) as MapProject
    // адреса превью фото зависят от рабочей папки — обновляем
    for (const ph of p.photos) ph.url = previews.url(ph.rawPath.replace(/\.rgba$/, '.png'))
    return p
  })

  ipcMain.handle(IPC.mapBuild, async (_e, p: MapProject, objects: MapBuildObject[]) => {
    if (!PACK_NAME_RE.test(p.packName)) throw new Error('Имя пака: только латиница, цифры и «_», до 32 символов')
    if (objects.length === 0) throw new Error('В сцене нет объектов')
    await loadCatalog()
    const outDir = join(getSettings().workspaceDir, 'maps', p.packName)
    const job = jobs.create('map', `Маппинг · ${p.packName}`)
    jobs.onCancel(job.id, () => void engine.cancel(job.id).catch((e) => console.error('[cancel]', e)))
    engine
      .buildMap({
        jobId: job.id,
        packName: p.packName,
        outputDir: outDir,
        origin: p.origin,
        objects: objects.map((o) => ({ ...o, photoId: o.photoId ?? null })),
        photos: p.photos.map((ph) => ({
          id: ph.id, name: ph.name, rawPath: ph.rawPath, width: ph.width, height: ph.height,
          widthMeters: ph.widthMeters, heightMeters: ph.heightMeters, doubleSided: ph.doubleSided
        }))
      })
      .then((r) =>
        jobs.update(job.id, {
          status: 'done',
          progress: 1,
          detail: (r.rpfPacked ? `Готово · DLC маппинга собран · ${objects.length} объектов` : 'Собрано без dlc.rpf') +
            (r.warnings.length ? ` · ${r.warnings.join('; ')}` : ''),
          outputPath: r.outputPath,
          sizeBytes: r.sizeBytes
        })
      )
      .catch((err) => jobs.update(job.id, { status: 'error', detail: (err as Error).message }))
    return job
  })

  ipcMain.handle(IPC.vinylBuild, async (_e, vehicleId: string, label: string, stickers: unknown[], bake?: boolean, liveries?: unknown[]) => {
    await loadCatalog()
    const model = vehicleId.replace(/^veh:/, '')
    const outDir = join(getSettings().workspaceDir, 'vinyls', `${model}_${Date.now().toString(36)}`)
    const many = !bake && Array.isArray(liveries) && liveries.length > 0
    const job = jobs.create(
      'vinyl',
      bake ? `Винил в кузов · ${model}` : many ? `Ливреи · ${model} · ${liveries!.length} шт.` : `Ливрея · ${model} · ${label}`
    )
    jobs.onCancel(job.id, () => void engine.cancel(job.id).catch((e) => console.error('[cancel]', e)))
    const run = engine.buildVinyl({
      jobId: job.id, vehicleId, label, outputDir: outDir, stickers, bake: !!bake, ...(many ? { liveries } : {})
    })
    // папка ливреи своя у каждой выгрузки — после остановки удаляем её целиком
    run.catch(() => {
      if (jobs.isCancelled(job.id)) rmSync(outDir, { recursive: true, force: true })
    })
    run
      .then((r) =>
        jobs.update(job.id, {
          status: 'done',
          progress: 1,
          detail:
            (bake
              ? `Готово · винил вшит в ${r.modelName} · замени пак ${r.packFolder}`
              : r.liveries && r.liveries.length > 1
                ? `Готово · ливреи в тюнинге: ${r.liveries.map((l) => `${l.index} «${l.label}»`).join(', ')} (SetVehicleMod 48, номер) · замени пак ${r.packFolder}`
                : `Готово · ${r.modelName}.yft · ливрея №${r.liveryIndex} (SetVehicleMod 48, ${r.liveryIndex}) · замени пак ${r.packFolder}`) +
            (r.warnings.length ? ` · ${r.warnings.join('; ')}` : ''),
          outputPath: r.outputPath,
          sizeBytes: r.sizeBytes
        })
      )
      .catch((err) => jobs.update(job.id, { status: 'error', detail: (err as Error).message }))
    return job
  })

  ipcMain.handle(IPC.jobsList, () => jobs.list())
  ipcMain.handle(IPC.jobCancel, (_e, id: string) => jobs.cancel(id))

  // --- файлы ---
  ipcMain.handle(IPC.listSave, async (e, list: SavedList) => {
    const res = await dialog.showSaveDialog(win(e)!, {
      title: 'Сохранить список',
      defaultPath: join(getSettings().workspaceDir, `${list.packName}.json`),
      filters: [{ name: 'Список Cloth Studio', extensions: ['json'] }]
    })
    if (res.canceled || !res.filePath) return null
    writeFileSync(res.filePath, JSON.stringify(list, null, 2), 'utf8')
    return res.filePath
  })

  ipcMain.handle(IPC.listLoad, async (e) => {
    const res = await dialog.showOpenDialog(win(e)!, {
      title: 'Загрузить список',
      filters: [{ name: 'Список Cloth Studio', extensions: ['json'] }],
      properties: ['openFile']
    })
    if (res.canceled || !res.filePaths[0]) return null
    const data = JSON.parse(readFileSync(res.filePaths[0], 'utf8')) as SavedList
    if (!Array.isArray(data.itemIds)) throw new Error('Файл не похож на список Cloth Studio')
    return data
  })

  ipcMain.handle(IPC.pathOpen, async (_e, p: string) => {
    const err = await shell.openPath(p)
    if (err) throw new Error(err)
  })

  ipcMain.handle(IPC.folderPick, async (e, title: string) => {
    const res = await dialog.showOpenDialog(win(e)!, { title, properties: ['openDirectory', 'createDirectory'] })
    return res.canceled ? null : (res.filePaths[0] ?? null)
  })

  ipcMain.handle(IPC.imageSave, (_e, dataUrl: string, name: string) => {
    const m = /^data:image\/png;base64,(.+)$/.exec(dataUrl)
    if (!m) throw new Error('Пустой кадр')
    const dir = join(getSettings().workspaceDir, 'screenshots')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${Date.now()}_${name.replace(/[^a-z0-9_.-]+/gi, '_')}`)
    writeFileSync(file, Buffer.from(m[1], 'base64'))
    shell.showItemInFolder(file)
    return file
  })

  // --- настройки ---
  ipcMain.handle(IPC.settingsGet, () => {
    gtaDir()
    return getSettings()
  })
  ipcMain.handle(IPC.settingsSet, (_e, patch: Partial<AppSettings>) => {
    const before = getSettings()
    const next = setSettings(patch)
    if (patch.gtaDir !== undefined && patch.gtaDir !== before.gtaDir) keys = null
    if (patch.dlcDirs || patch.workspaceDir) catalog = null // пересканируем при следующем запросе
    return next
  })
}
