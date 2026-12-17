import { mkdirSync, writeFileSync } from 'fs'
import { basename, join } from 'path'
import { reindex, textureName, modelSuffix } from '@shared/naming'
import type {
  ArchiveEntry, ArchiveExportRequest, ArchiveExportResult, ArchiveScanResult,
  BuildRequest, CatalogSnapshot, ClothingItem, ComponentSlot, EngineInfo, PedGender, VehicleClass, VehicleItem
} from '@shared/types'
import type { AnimRequest, BuildResult, Engine, ExportRequest, ExportResult } from './engine'
import type { JobManager } from './jobs'
import type { LogBus } from './log'
import { copyWithPartial, scanDisk } from './rpfNode'

/** Детерминированный ГПСЧ, чтобы каталог не «прыгал» между запусками. */
function rng(seed: number): () => number {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }
}

const NAMES: Partial<Record<ComponentSlot, string[]>> = {
  jbib: ['Футболка Techwear', 'Пиджак Металлик', 'Футболка Urban', 'Укороченная водолазка', 'Рубашка Пейсли',
    'Рубашка Бриз', 'Футболка Daddy', 'Свитер с жилеткой Rockout', 'Худи Oversize', 'Бомбер Night', 'Куртка Varsity',
    'Ветровка Storm', 'Пуховик Arctic', 'Кожаная куртка Rebel', 'Лонгслив Basic'],
  lowr: ['Джинсы Slim', 'Карго Tactical', 'Джоггеры Street', 'Шорты Beach', 'Брюки Classic', 'Спортивки Track'],
  feet: ['Кроссовки Runner', 'Ботинки Combat', 'Кеды Low', 'Лоферы Royal', 'Слипоны Summer'],
  accs: ['Майка Basic', 'Футболка под низ', 'Водолазка тонкая'],
  teef: ['Цепь Gold', 'Шарф Knit', 'Галстук Office'],
  hand: ['Рюкзак City', 'Сумка через плечо'],
  berd: ['Маска Skull', 'Бандана Paisley', 'Балаклава'],
  p_head: ['Кепка NY', 'Панама Bucket', 'Шапка Beanie'],
  p_eyes: ['Очки Aviator', 'Очки Retro']
}

const PACKS = ['GTA5RP_SKINS2', 'GTA5RP_SKINS2AB', 'GTA5RP_SKINS4I', 'GTA5RP_SKINS7', 'MAJESTIC_CLOTHES', 'RP_WEAR_01']
const SLOT_COUNTS: Partial<Record<ComponentSlot, number>> = {
  jbib: 96, lowr: 48, feet: 36, accs: 24, teef: 18, hand: 10, berd: 14, p_head: 20, p_eyes: 12, task: 6, decl: 8
}

function makeClothing(): ClothingItem[] {
  const r = rng(1337)
  const out: ClothingItem[] = []
  for (const gender of ['male', 'female'] as PedGender[]) {
    for (const [slot, count] of Object.entries(SLOT_COUNTS) as [ComponentSlot, number][]) {
      for (let i = 0; i < count; i++) {
        const drawable = 139 + i
        const pool = NAMES[slot]
        const named = pool && r() < 0.55
        const prop = slot.startsWith('p_')
        const suffix = prop ? '' : 'u'
        const modelFile = prop ? `${slot}_${String(drawable).padStart(3, '0')}.ydd` : `${slot}_${drawable}_u.ydd`
        const texCount = r() < 0.4 ? 3 : 8 + Math.floor(r() * 9)
        out.push({
          id: `${gender}:${slot}:${drawable}`,
          gender,
          slot,
          drawableIndex: drawable,
          title: named ? pool![Math.floor(r() * pool!.length)] : `${slotTitle(slot)} ${drawable}`,
          modelFile,
          sourcePack: PACKS[Math.floor(r() * PACKS.length)],
          textures: Array.from({ length: texCount }, (_, t) => ({
            index: t,
            file: textureName(slot, drawable, t, suffix || modelSuffix(modelFile))
          })),
          hasPreview: false,
          sizeBytes: Math.round((0.6 + r() * 1.4) * 1024 * 1024)
        })
      }
    }
  }
  return out
}

function slotTitle(slot: ComponentSlot): string {
  const map: Partial<Record<ComponentSlot, string>> = {
    jbib: 'Верх', lowr: 'Низ', feet: 'Обувь', accs: 'Майка', teef: 'Аксессуар', hand: 'Сумка',
    berd: 'Маска', p_head: 'Головной убор', p_eyes: 'Очки', task: 'Бронежилет', decl: 'Нашивка'
  }
  return map[slot] ?? slot
}

function makeVehicles(): VehicleItem[] {
  const r = rng(42)
  const list: [string, string, string, VehicleClass][] = [
    ['2023audirs3', 'Audi RS3 2023', 'Audi', 'sedan'], ['240z', 'Datsun 240Z', 'Nissan', 'sports'],
    ['296gtb', 'Ferrari 296 GTB', 'Ferrari', 'super'], ['350z', 'Nissan 350Z', 'Nissan', 'sports'],
    ['365outlaw', 'Porsche 356 Outlaw', 'Porsche', 'sports'], ['5rp_skate', 'Скейт', '5RP', 'offroad'],
    ['812superfast', 'Ferrari 812 Superfast', 'Ferrari', 'super'], ['918spyder', '918 Spyder', 'Porsche', 'super'],
    ['a45', 'Mercedes-AMG A45', 'Mercedes', 'compact'], ['m5f90', 'BMW M5 F90', 'BMW', 'sedan'],
    ['g63amg', 'Mercedes G63 AMG', 'Mercedes', 'suv'], ['supra', 'Toyota Supra A80', 'Toyota', 'sports'],
    ['challenger', 'Dodge Challenger SRT', 'Dodge', 'muscle'], ['r1', 'Yamaha R1', 'Yamaha', 'motorcycle'],
    ['actros', 'Mercedes Actros', 'Mercedes', 'commercial'], ['rs6c8', 'Audi RS6 C8', 'Audi', 'sedan'],
    ['urus', 'Lamborghini Urus', 'Lamborghini', 'suv'], ['m4g82', 'BMW M4 G82', 'BMW', 'coupe']
  ]
  return list.map(([spawn, title, brand, cls]) => ({
    id: `veh:${spawn}`,
    spawnName: spawn,
    title,
    brand,
    vehicleClass: cls,
    sourcePack: `GTA5RP_VEH_${spawn.toUpperCase()}`,
    tuningCount: 1 + Math.floor(r() * 28),
    mods: [],
    liveryCount: 0,
    colors: [],
    colorHex: [],
    hasPreview: false
  }))
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Заглушка движка (нет собранного ClothStudio.Engine): демо-каталог, без 3D и без реальной сборки RPF. */
export class MockEngine implements Engine {
  info: EngineInfo = { mode: 'mock', version: 'mock-1.0' }
  private snapshot: CatalogSnapshot = {
    clothing: makeClothing(),
    vehicles: makeVehicles(),
    wheels: [],
    maps: [],
    interiors: [],
    props: [],
    anims: [],
    packs: PACKS.length,
    warnings: ['Демо-режим: C# движок не найден. Соберите его командой npm run engine:build']
  }

  constructor(private jobs: JobManager, private log?: LogBus) {}

  async loadKeys(): Promise<{ loaded: boolean; error?: string }> {
    return { loaded: false, error: 'Демо-режим' }
  }

  async scan(): Promise<CatalogSnapshot> {
    return this.snapshot
  }

  async exportModel(_req: ExportRequest): Promise<ExportResult> {
    throw new Error('3D недоступно в демо-режиме — соберите движок: npm run engine:build')
  }

  async gameProps(): Promise<string[]> {
    throw new Error('Пропы игры недоступны в демо-режиме')
  }

  async buildVinyl(): Promise<never> {
    throw new Error('Выгрузка ливреи недоступна в демо-режиме')
  }

  async buildMap(): Promise<BuildResult> {
    throw new Error('Сборка маппинга недоступна в демо-режиме')
  }

  async exportAnim(_req: AnimRequest): Promise<ExportResult> {
    throw new Error('Анимации недоступны в демо-режиме')
  }

  async build(jobId: string, req: BuildRequest, outDir: string): Promise<BuildResult> {
    const steps = ['Чтение исходных DLC', 'Перенумерация', 'Генерация манифестов', 'Проверка']
    for (let i = 0; i < steps.length; i++) {
      if (this.cancelled.has(jobId)) throw new Error('Остановлено пользователем')
      this.jobs.update(jobId, { status: 'running', progress: i / steps.length, detail: steps[i] })
      await sleep(400)
    }
    const byId = new Map(this.snapshot.clothing.map((c) => [c.id, c]))
    const items = req.itemIds.map((id) => byId.get(id)).filter((i): i is ClothingItem => !!i)
    const table = reindex(items)
    for (const d of ['dlcpacks/' + req.packName, 'files', 'previews']) mkdirSync(join(outDir, d), { recursive: true })
    const sizeBytes = items.reduce((s, i) => s + i.sizeBytes, 0)
    writeFileSync(
      join(outDir, 'build_report.json'),
      JSON.stringify({ packName: req.packName, engine: 'mock', builtAt: new Date().toISOString(), sizeBytes, items: table }, null, 2),
      'utf8'
    )
    writeFileSync(join(outDir, 'УСТАНОВКА.txt'), installText(req.packName), 'utf8')
    return { outputPath: outDir, sizeBytes, rpfPacked: false, warnings: ['Демо-режим: dlc.rpf не создаётся'] }
  }

  async textureDiffuse(): Promise<never> {
    throw new Error('Свои расцветки недоступны в демо-режиме')
  }

  async textureCustom(): Promise<never> {
    throw new Error('Свои расцветки недоступны в демо-режиме')
  }

  async handlingGet(): Promise<never> {
    throw new Error('Управляемость недоступна в демо-режиме')
  }

  async handlingBuild(): Promise<never> {
    throw new Error('Управляемость недоступна в демо-режиме')
  }

  async outfitExport(): Promise<never> {
    throw new Error('Образы недоступны в демо-режиме')
  }

  async customApply(): Promise<{ applied: number }> {
    return { applied: 0 }
  }

  async repack(): Promise<never> {
    throw new Error('Перепаковка недоступна в демо-режиме')
  }

  // --- архивы: без CodeWalker читаем только заголовок RPF7 и копируем архивы целиком ---
  async archiveScan(roots: string[], jobId?: string): Promise<ArchiveScanResult> {
    const t0 = Date.now()
    const warnings: string[] = []
    const archives = scanDisk(roots, (w) => {
      warnings.push(w)
      this.log?.warn('archive.scan', w, jobId)
    })
    const sizeBytes = archives.reduce((s, a) => s + a.sizeBytes, 0)
    if (jobId) this.jobs.update(jobId, { status: 'running', progress: 1, detail: 'Готово' })
    this.log?.info(
      'archive.scan',
      `Найдено RPF: ${archives.length} (демо-режим: без вложенных) · ${Math.round(sizeBytes / 1024)} KiB · ${Date.now() - t0} мс`,
      jobId
    )
    return { roots, archives, total: archives.length, sizeBytes, warnings, elapsedMs: Date.now() - t0 }
  }

  async archiveEntries(): Promise<ArchiveEntry[]> {
    throw new Error('Содержимое архива доступно только с движком (ClothStudio.Engine)')
  }

  async archiveExport(jobId: string, req: ArchiveExportRequest): Promise<ArchiveExportResult> {
    const warnings: string[] = []
    let written = 0
    let skipped = 0
    let sizeBytes = 0
    this.log?.info('archive.export', `Выгрузка: элементов ${req.items.length} → ${req.outputDir}`, jobId)
    for (let i = 0; i < req.items.length; i++) {
      const it = req.items[i]
      if (this.cancelled.has(jobId)) throw new Error('Остановлено пользователем')
      const name = it.saveAs || basename(it.diskPath)
      if (it.innerPath) {
        skipped++
        warnings.push(`${it.innerPath}: вложенные архивы выгружает только движок`)
        this.log?.warn('archive.export', `${it.innerPath}: пропущен (демо-режим)`, jobId)
        continue
      }
      try {
        const r = await copyWithPartial(it.diskPath, join(req.outputDir, name), {
          verifyHash: req.verifyHash ?? true,
          isCancelled: () => this.cancelled.has(jobId),
          onProgress: (d, t) =>
            this.jobs.update(jobId, {
              status: 'running',
              progress: (i + d / Math.max(1, t)) / req.items.length,
              detail: `${name}: ${Math.round((100 * d) / Math.max(1, t))}%`
            })
        })
        written++
        sizeBytes += r.sizeBytes
        this.log?.info(
          'archive.export',
          `${name} · ${Math.round(r.sizeBytes / 1024)} KiB · проверен${r.sha256 ? ' · sha256 ' + r.sha256.slice(0, 12) : ''}`,
          jobId
        )
      } catch (e) {
        skipped++
        warnings.push(`${name}: ${(e as Error).message}`)
        this.log?.error('archive.export', `${name}: ${(e as Error).message}`, jobId)
      }
    }
    return { outputDir: req.outputDir, written, skipped, sizeBytes, warnings }
  }

  private cancelled = new Set<string>()

  async cancel(jobId: string): Promise<void> {
    this.cancelled.add(jobId)
  }

  dispose(): void {}
}

export function installText(pack: string): string {
  return [
    `Cloth Studio — пак «${pack}»`,
    '',
    'FiveM:',
    `  1. Скопируйте папку dlcpacks/${pack} в resources/[clothes]/${pack}/stream (или используйте как DLC-ресурс).`,
    `  2. Добавьте в server.cfg: ensure ${pack}`,
    '',
    'RAGE MP:',
    `  1. Скопируйте dlcpacks/${pack} в <сервер>/client_packages/game_resources/dlcpacks/${pack}.`,
    '',
    'Одиночная игра (OpenIV, папка mods):',
    `  1. Скопируйте dlcpacks/${pack} в mods/update/x64/dlcpacks/${pack}.`,
    `  2. Добавьте в update.rpf/common/data/dlclist.xml: <Item>dlcpacks:/${pack}/</Item>`,
    '',
    'Соответствие старых и новых ID — в build_report.json.',
    ''
  ].join('\r\n')
}
