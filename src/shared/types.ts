// Общие типы для main / preload / renderer.

import type { ClothStudioRageMpApi, RmSettings } from './ragemp'

export type PedGender = 'male' | 'female'
export type GenderFilter = PedGender | 'all'

/** Компоненты педа (drawables) и пропсы — коды как в файлах GTA V. */
export type ComponentSlot =
  | 'berd' | 'hair' | 'uppr' | 'lowr' | 'hand' | 'feet'
  | 'teef' | 'accs' | 'task' | 'decl' | 'jbib'
  | 'p_head' | 'p_eyes' | 'p_ears' | 'p_lwrist' | 'p_rwrist'

export interface TextureVariant {
  /** 0-based индекс расцветки (a, b, c ...) */
  index: number
  /** Имя файла, напр. jbib_diff_139_a_uni.ytd */
  file: string
  /** Путь к PNG-превью этой расцветки (cs-asset://...) */
  previewUrl?: string
}

export interface ClothingItem {
  id: string
  gender: PedGender
  slot: ComponentSlot
  /** Номер drawable внутри исходного пака */
  drawableIndex: number
  /** Человеческое имя: «Футболка Techwear» */
  title: string
  /** Имя модели: jbib_139_u.ydd */
  modelFile: string
  /** Исходный DLC, напр. GTA5RP_SKINS2AB */
  sourcePack: string
  textures: TextureVariant[]
  hasPreview: boolean
  previewUrl?: string
  /** Суммарный размер модели и всех расцветок */
  sizeBytes: number
}

export type VehicleClass =
  | 'sedan' | 'sports' | 'super' | 'offroad' | 'coupe'
  | 'muscle' | 'suv' | 'motorcycle' | 'commercial' | 'compact' | 'other'

export interface VehicleModOption {
  index: number
  modelName: string
  label: string
}

export interface VehicleModGroup {
  /** VMT_SPOILER, VMT_LIVERY_MOD … */
  type: string
  label: string
  options: VehicleModOption[]
}

export interface VehicleItem {
  id: string
  /** Спавн-имя: 918spyder */
  spawnName: string
  title: string
  brand: string
  vehicleClass: VehicleClass
  sourcePack: string
  tuningCount: number
  mods: VehicleModGroup[]
  liveryCount: number
  /** Заводские цвета (индексы палитры GTA): основной, вторичный, перламутр, диски */
  colors: number[]
  colorHex: string[]
  hasPreview: boolean
  previewUrl?: string
}

export interface WheelItem {
  id: string
  modelName: string
  label: string
  sourcePack: string
  /** dlc — отдельная модель диска; vehicle — штатные диски другой машины */
  kind: 'dlc' | 'vehicle'
}

export interface MapItem {
  id: string
  name: string
  sourcePack: string
  file: string
  entities: number
  mloInstances: number
  carGenerators: number
  /** объектов, модели которых есть в подключённых DLC */
  resolved: number
  size: [number, number, number]
}

export interface RoomInfo {
  name: string
  entities: number
}

export interface InteriorItem {
  id: string
  name: string
  sourcePack: string
  file: string
  rooms: RoomInfo[]
  portals: number
  entities: number
  entitySets: number
  resolved: number
}

export interface ArchetypeItem {
  id: string
  name: string
  sourcePack: string
  file: string
  txd: string
  lodDist: number
  size: [number, number, number]
  hasPreview?: boolean
  previewUrl?: string
}

export interface ClipInfo {
  name: string
  duration: number
  frames: number
  bones: number
  /** ped — для персонажа; object — объект/машина/камера */
  kind: 'ped' | 'object' | 'other'
}

export interface AnimDictItem {
  id: string
  name: string
  sourcePack: string
  file: string
  clips: ClipInfo[]
}

/** Стикер, спроецированный на кузов: треугольники в координатах модели GTA */
export interface VinylSticker {
  rawPath: string
  width: number
  height: number
  positions: number[]
  normals: number[]
  uvs: number[]
}

/** Ливрея для выгрузки: название в тюнинге и её стикеры */
export interface VinylLiveryExport {
  label: string
  stickers: VinylSticker[]
}

export interface ModelResult {
  url: string
  /** пояснение движка: сколько объектов показано и т.п. */
  note?: string
}

export interface CatalogSnapshot {
  clothing: ClothingItem[]
  vehicles: VehicleItem[]
  wheels: WheelItem[]
  maps: MapItem[]
  interiors: InteriorItem[]
  props: ArchetypeItem[]
  anims: AnimDictItem[]
  packs: number
  /** Проблемы при чтении (нет ключей, битый архив …) */
  warnings: string[]
}

export type JobKind = 'scan' | 'previews' | 'build' | 'map' | 'vinyl' | 'handling' | 'archive' | 'ragemp'
export type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled'

export interface Job {
  id: string
  kind: JobKind
  title: string
  status: JobStatus
  /** 0..1 */
  progress: number
  detail: string
  createdAt: number
  finishedAt?: number
  outputPath?: string
  sizeBytes?: number
}

export interface BuildRequest {
  packName: string
  itemIds: string[]
  /** Если пусто — <workspace>/selected_clothing/<packName> */
  outputDir?: string
  /** тяжёлые текстуры → DXT1/DXT5 с mip-уровнями (с проверкой качества) */
  optimizeTextures?: boolean
  /** предел стороны текстуры при оптимизации (по умолчанию 2048) */
  maxTextureSize?: number
}

export interface SavedList {
  packName: string
  itemIds: string[]
  savedAt: string
}

export interface AppSettings {
  workspaceDir: string
  gtaDir: string
  dlcDirs: string[]
  /** папки/архивы для вкладки «Архивы» */
  archiveRoots?: string[]
  /** куда выгружать архивы по умолчанию (пусто — <workspace>/archives) */
  archiveOutDir?: string
  /** модуль RAGE MP Dumper */
  ragemp?: RmSettings
}

export interface EngineInfo {
  mode: 'native' | 'mock'
  version: string
  keysLoaded?: boolean
  keysError?: string
}

/** API, который preload пробрасывает в window.clothStudio */
export interface ClothStudioApi {
  window: {
    minimize(): void
    toggleMaximize(): void
    close(): void
  }
  engine: {
    info(): Promise<EngineInfo>
    getCatalog(): Promise<CatalogSnapshot>
    /** Пересканировать подключённые DLC */
    rescan(): Promise<CatalogSnapshot>
    connectDlc(): Promise<CatalogSnapshot | null>
    renderPreviews(itemIds: string[]): Promise<Job>
    /** PNG-превью одной расцветки (рендерит, если ещё нет). Возвращает cs-asset:// URL */
    ensurePreview(itemId: string, textureIndex: number): Promise<string | null>
    /** GLB-модель для 3D-просмотра. mods: тип тюнинга → индекс опции; wheel — id диска */
    getModel(itemId: string, textureIndex: number, mods?: Record<string, number>, wheel?: string): Promise<ModelResult>
    /** Персонаж с запечённой анимацией (GLB) */
    getAnimation(dictId: string, clip: string, gender: 'male' | 'female'): Promise<ModelResult>
    buildDlc(req: BuildRequest): Promise<Job>
    /** Винилы → ливрея (деталь тюнинга) в копии dlc.rpf машины */
    /** перепаковка готовых паков (папка пака или dlcpacks) на части ≤145 МБ — без пересборки, номера вещей те же */
    repackDlc(inputDir: string): Promise<Job>
    /** 3D образа: тело персонажа + несколько вещей */
    getOutfitModel(gender: 'male' | 'female', items: { itemId: string; textureIndex: number }[]): Promise<{ url: string }>
    /** управляемость машины (handling.meta её пака) */
    getHandling(vehicleId: string): Promise<{ vehicleId: string; handlingName: string; packFolder: string; fields: { name: string; value: number }[] }>
    /** сохранить управляемость — копия dlc.rpf машины с изменённым handling.meta */
    buildHandling(vehicleId: string, values: Record<string, number>): Promise<Job>
    /** текстура расцветки вещи (для редактора своей расцветки): cs-asset url PNG и размер */
    textureDiffuse(itemId: string, textureIndex: number): Promise<{ png: ArrayBuffer; width: number; height: number; fullWidth: number; fullHeight: number }>
    /** сохранить свою расцветку (RGBA размера текстуры вещи) — вернёт новый список расцветок вещи */
    textureCustom(itemId: string, baseTexture: number, rgba: ArrayBuffer, width: number, height: number): Promise<{ textureIndex: number; textures: { index: number; file: string }[] }>
    /** пересборка по build_report.json прошлых сборок (те же вещи, те же номера) — все паки по очереди */
    rebuildDlc(dir: string): Promise<{ count: number; packs: string[]; first: Job }>
    /** liveries — все ливреи машины одним паком (заменяют прошлые ливреи Cloth Studio); без них — одна ливрея / «вшить» */
    buildVinyl(vehicleId: string, label: string, stickers: VinylSticker[], bake?: boolean, liveries?: VinylLiveryExport[]): Promise<Job>
  }
  jobs: {
    list(): Promise<Job[]>
    /** остановить выполняющуюся задачу */
    cancel(id: string): Promise<boolean>
    onUpdate(cb: (job: Job) => void): () => void
  }
  files: {
    saveList(list: SavedList): Promise<string | null>
    loadList(): Promise<SavedList | null>
    openPath(path: string): Promise<void>
    pickFolder(title: string): Promise<string | null>
    /** PNG (dataURL) → рабочая папка/screenshots; возвращает путь */
    saveImage(dataUrl: string, name: string): Promise<string>
  }
  map: ClothStudioMapApi
  archive: ClothStudioArchiveApi
  log: ClothStudioLogApi
  ragemp: ClothStudioRageMpApi
  settings: {
    get(): Promise<AppSettings>
    set(patch: Partial<AppSettings>): Promise<AppSettings>
  }
}

// ---------- конструктор маппинга / интерьера ----------

export interface MapPhotoAsset {
  id: string
  name: string
  /** cs-asset:// PNG для показа в редакторе */
  url: string
  /** RGBA-пиксели для сборки (путь на диске) */
  rawPath: string
  width: number
  height: number
  widthMeters: number
  heightMeters: number
  doubleSided: boolean
}

export interface MapSceneObject {
  uid: string
  kind: 'prop' | 'photo'
  /** имя архетипа (prop_bench_01) или фото */
  name: string
  /** id модели для 3D: game:prop_bench_01 / arch:xxx */
  modelId?: string
  photoId?: string
  /** координаты редактора (Y вверх, метры) */
  position: [number, number, number]
  /** углы Эйлера редактора, радианы */
  rotation: [number, number, number]
  scale: number
}

export interface MapProject {
  name: string
  packName: string
  /** где в мире GTA разместить сцену (координаты игры) */
  origin: [number, number, number]
  objects: MapSceneObject[]
  photos: MapPhotoAsset[]
}

/** Объект в координатах GTA (Z вверх) — уходит в движок при сборке */
export interface MapBuildObject {
  kind: 'prop' | 'photo'
  name: string
  position: [number, number, number]
  rotation: [number, number, number, number]
  scale: number
  photoId?: string | null
}

export interface ClothStudioMapApi {
  searchGameProps(query: string): Promise<string[]>
  importPhoto(name: string, width: number, height: number, rgba: ArrayBuffer, png: ArrayBuffer): Promise<{ id: string; url: string; rawPath: string }>
  saveProject(p: MapProject): Promise<string>
  listProjects(): Promise<string[]>
  loadProject(name: string): Promise<MapProject>
  build(p: MapProject, objects: MapBuildObject[]): Promise<Job>
}

// ---------- архивы RPF: сканирование, просмотр, выгрузка ----------

export type ArchiveEncryption = 'none' | 'open' | 'aes' | 'ng' | 'unknown'

/** Узел дерева архивов: .rpf на диске или вложенный .rpf внутри другого архива */
export interface ArchiveNode {
  /** стабильный id: <диск-путь>::<путь внутри архива> (для вложенных) */
  id: string
  name: string
  /** .rpf на диске, в котором лежит узел (для вложенных — внешний архив) */
  diskPath: string
  /** путь внутри внешнего архива (пусто для архива на диске), разделитель «/» */
  innerPath: string
  sizeBytes: number
  encryption: ArchiveEncryption
  /** версия RPF (7 = GTA V) */
  version: number
  /** файлов внутри (без вложенных архивов), -1 — не читалось */
  files: number
  /** папок внутри */
  dirs: number
  /** вложенные .rpf */
  children: ArchiveNode[]
  /** ошибка чтения структуры (если была) */
  error?: string
}

/** Файл внутри архива (для панели деталей) */
export interface ArchiveEntry {
  /** путь внутри архива, разделитель «/» */
  path: string
  name: string
  sizeBytes: number
  kind: 'binary' | 'resource' | 'rpf'
  encrypted: boolean
}

export interface ArchiveScanResult {
  /** корни, которые просили просканировать */
  roots: string[]
  archives: ArchiveNode[]
  /** всего .rpf (включая вложенные) */
  total: number
  /** суммарный размер архивов на диске */
  sizeBytes: number
  warnings: string[]
  /** длительность сканирования, мс */
  elapsedMs: number
}

/** Что выгружать: архив на диске (innerPath пуст), вложенный .rpf или один файл внутри архива */
export interface ArchiveExportItem {
  diskPath: string
  innerPath: string
  /** имя для сохранения; если пусто — берётся из пути */
  saveAs?: string
}

export interface ArchiveExportRequest {
  items: ArchiveExportItem[]
  outputDir: string
  /** проверять хэш после записи (медленнее на гигабайтных архивах) */
  verifyHash?: boolean
}

export interface ArchiveExportResult {
  outputDir: string
  written: number
  skipped: number
  sizeBytes: number
  warnings: string[]
}

// ---------- журнал операций ----------

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface LogEntry {
  seq: number
  ts: number
  level: LogLevel
  /** источник: archive.scan, archive.export, engine … */
  source: string
  text: string
  /** задача, к которой относится запись */
  jobId?: string
}

export interface ClothStudioArchiveApi {
  /** найти .rpf в папках (рекурсивно) и прочитать структуру (вложенные архивы) */
  scan(roots: string[]): Promise<ArchiveScanResult>
  /** файлы внутри архива (архив на диске или вложенный) */
  entries(diskPath: string, innerPath: string): Promise<ArchiveEntry[]>
  /** выгрузка выбранного на диск: .partial → проверка → переименование. Возвращает задачу */
  export(req: ArchiveExportRequest): Promise<Job>
  /** выбрать файл .rpf или папку с архивами */
  pickRoots(): Promise<string[] | null>
}

export interface ClothStudioLogApi {
  /** последние записи (кольцевой буфер main-процесса) */
  list(limit?: number): Promise<LogEntry[]>
  onEntry(cb: (e: LogEntry) => void): () => void
  clear(): Promise<void>
  /** путь к файлу журнала на диске (открыть в проводнике) */
  file(): Promise<string>
}
