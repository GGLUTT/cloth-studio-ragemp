// RAGE MP Dumper — общие типы main / preload / renderer.
// Всё, что здесь описано, считается ненадёжными данными: имена файлов кэша — хэши,
// содержимое — чаще всего зашифровано. Статусы отражают только то, что реально проверено.

import type { Job } from './types'

/** Что удалось узнать о формате по сигнатуре/разбору. */
export type RmFormatId =
  | 'rpf' | 'rsc7' | 'pso'
  | 'png' | 'jpeg' | 'dds' | 'webp' | 'gif' | 'bmp' | 'ico' | 'svg'
  | 'zip' | 'gzip' | 'zlib' | 'zstd' | 'lz4' | '7z' | 'rar'
  | 'json' | 'html' | 'css' | 'javascript' | 'typescript' | 'xml' | 'text'
  | 'ttf' | 'otf' | 'woff' | 'woff2'
  | 'ogg' | 'mp3' | 'wav' | 'mp4' | 'pdf'
  | 'unknown'

export type RmConfidence = 'exact' | 'high' | 'medium' | 'low'

export interface RmDetection {
  format: RmFormatId
  /** человеческое имя: «PNG image», «RSC7 resource v13 (ytd)» */
  label: string
  /** расширение для выгрузки; null — не определено (не придумываем) */
  extension: string | null
  confidence: RmConfidence
  method: 'signature' | 'parse' | 'heuristic' | 'manifest' | 'none'
  /** подробности разбора (версия RSC7, число записей RPF, размеры …) */
  details?: string
  /** для RSC7 — версия ресурса; для RPF — шифрование */
  meta?: Record<string, string | number | boolean>
}

export type RmCompression = 'none' | 'gzip' | 'zlib' | 'deflate' | 'zstd' | 'lz4' | 'rsc7-deflate' | 'unknown'

/**
 * none — содержимое читаемо/распознано; suspected — непрозрачно и статистически похоже на шифротекст;
 * confirmed — указано манифестом/провайдером; unknown — не проверялось.
 */
export type RmEncryption = 'none' | 'suspected' | 'confirmed' | 'unknown'

export type RmStatus =
  | 'pending'
  | 'recognized'
  | 'decoded'
  | 'decompressed'
  | 'recovered-from-source'
  | 'already-readable'
  | 'encrypted-key-required'
  | 'unsupported-format'
  | 'corrupted'
  | 'failed-validation'
  | 'sensitive-skipped'

export type RmCategory = 'client' | 'cef' | 'dlc' | 'textures' | 'models' | 'images' | 'fonts' | 'binary' | 'unknown'

export interface RmFile {
  /** стабильный id: sha1(absPath) */
  id: string
  cacheName: string
  /** папка относительно корня сканирования (обычно <хэш сервера>) */
  relDir: string
  absPath: string
  sizeBytes: number
  createdAt: number
  modifiedAt: number
  /** null — хэш ещё не посчитан (сканирование не закончено/остановлено) */
  sha256: string | null
  detection: RmDetection
  compression: RmCompression
  encryption: RmEncryption
  /** энтропия Шеннона первых 64 КиБ (бит/байт) и верхняя граница для такого объёма */
  entropy: number
  entropyMax: number
  /** доля печатных ASCII/UTF-8 байт в заголовке */
  printableRatio: number
  /** первые 32 байта hex */
  header: string
  category: RmCategory
  /** .storage и похожие — потенциально чувствительные данные клиента */
  sensitive: boolean
  status: RmStatus
  statusDetail: string
  /** восстановленный относительный путь (если известен) */
  originalPath: string | null
  pathSource: 'manifest' | 'source-match' | 'user-map' | 'name-probe' | null
  outputPath: string | null
  verified: boolean
  /** способ восстановления: copy / gunzip / lz4 / aes-256-gcm(manifest) / rpf-copy … */
  recoveryMethod: string | null
}

export interface RmStats {
  totalFiles: number
  totalBytes: number
  recognized: number
  compressed: number
  encryptedSuspected: number
  decoded: number
  unsupported: number
  exported: number
  /** по форматам: format → число */
  formats: Record<string, number>
  statuses: Record<string, number>
  hashed: number
}

export interface RmScanResult {
  root: string
  files: RmFile[]
  stats: RmStats
  warnings: string[]
  elapsedMs: number
  /** true — сканирование не дошло до конца (остановлено/ошибка) */
  partial: boolean
  /** сколько файлов взято из индекса прошлого сканирования (без повторного хэширования) */
  reused: number
  /** похоже ли на кэш RAGE MP 1.1: имена из 32 hex, .storage в папках серверов */
  looksLikeRageCache: boolean
}

/** Пакет инкрементальных результатов сканирования (IPC-событие) */
export interface RmScanProgress {
  jobId: string
  /** добавленные/обновлённые файлы */
  files: RmFile[]
  stats: RmStats
  done: boolean
  phase: 'listing' | 'inspecting' | 'hashing' | 'done'
}

// ---------- инспектор ----------

export interface RmHexWindow {
  offset: number
  length: number
  total: number
  /** hex без пробелов */
  hex: string
}

export interface RmStringHit {
  offset: number
  text: string
  encoding: 'ascii' | 'utf16le'
}

export interface RmSearchHit {
  offset: number
  /** 16 байт контекста (hex) начиная с offset */
  context: string
}

export interface RmStructureNode {
  name: string
  value?: string
  children?: RmStructureNode[]
}

export interface RmInspection {
  file: RmFile
  structure: RmStructureNode[]
  /** текстовое превью (до 256 КиБ), если файл текстовый/декодирован; null — бинарный */
  textPreview: string | null
  textTruncated: boolean
  diagnostics: string[]
}

// ---------- восстановление / выгрузка ----------

export interface RmDecodeRequest {
  /** id файлов; пусто — все отсканированные */
  fileIds: string[]
  outputDir: string
  /** копировать нераспознанные файлы в unknown/ (по умолчанию нет) */
  includeUnknown?: boolean
  /** манифесты путей/ключей (JSON), выбранные пользователем */
  mappingFiles?: string[]
  /** папка с исходниками сервера (client_packages) для сопоставления по хэшу */
  sourceDir?: string
}

export interface RmRecoveredFile {
  cacheName: string
  sourcePath: string
  outputPath: string
  relativePath: string
  category: RmCategory
  status: RmStatus
  detectedType: string
  sizeBytes: number
  sha256: string
  verified: boolean
  method: string
  /** если содержимое совпало с уже выгруженным файлом */
  duplicateOf?: string
}

export interface RmRecoveryManifest {
  source: 'local-cache' | 'server-source'
  generatedAt: string
  cacheRoot: string
  outputDir: string
  files: {
    cacheName: string
    sourcePath: string
    sha256: string | null
    detectedType: string
    confidence: RmConfidence
    compression: RmCompression
    encryption: RmEncryption
    status: RmStatus
    statusDetail: string
    originalPath: string | null
    pathSource: RmFile['pathSource']
    outputPath: string | null
    verified: boolean
    method: string | null
  }[]
  summary: Record<string, number>
}

export interface RmDecodeResult {
  outputDir: string
  manifestPath: string
  logPath: string
  written: number
  skipped: number
  failed: number
  bytes: number
  recovered: RmRecoveredFile[]
  warnings: string[]
}

// ---------- RPF / DLC ----------

export interface RmRpfInfo {
  path: string
  sizeBytes: number
  version: number
  encryption: 'none' | 'open' | 'aes' | 'ng' | 'unknown'
  entryCount: number
  namesLength: number
  /** таблица прочитана средствами Node (только OPEN/none) */
  tocParsed: boolean
  files: number
  dirs: number
  /** первые имена из таблицы (для подтверждения, что это dlc.rpf) */
  sampleNames: string[]
  error?: string
}

// ---------- сервер: client_packages ----------

export interface RmSourceFile {
  relativePath: string
  absPath: string
  sizeBytes: number
  sha256: string
  detection: RmDetection
  /** есть ли в кэше файл с таким же sha256 (нешифрованная копия) */
  cacheMatch: string | null
  /** имя кэша совпало с хэшем пути (если пробa имени дала результат) */
  nameMatch: string | null
  listed: boolean
}

export interface RmServerProject {
  serverDir: string
  clientPackagesDir: string | null
  confPath: string | null
  hasDlcpacks: boolean
  disableListPath: string
  disableListExists: boolean
  disableList: string[]
  files: RmSourceFile[]
  /** результат пробы: какой вариант хэша имени совпал и сколько раз */
  nameProbe: { variant: string; matches: number } | null
  warnings: string[]
}

export interface RmDisableListPreview {
  path: string
  existing: string | null
  proposed: string
  backupPath: string
}

// ---------- провайдеры дешифрования ----------

export interface RmProviderInfo {
  id: string
  format: string
  available: boolean
  requiredInputs: string[]
  keyRequirements: string
  metadataRequirements: string
  validation: string
  note: string
}

export interface RmProviderStatus {
  providers: RmProviderInfo[]
  /** поддержка zstd в текущем Node/Electron */
  zstdAvailable: boolean
}

export interface RmSettings {
  cacheDir: string
  outDir: string
  serverDir: string
  mappingFiles: string[]
  includeUnknown: boolean
}

/** API, который preload пробрасывает в window.clothStudio.ragemp */
export interface ClothStudioRageMpApi {
  pickCacheDir(): Promise<string | null>
  pickOutDir(): Promise<string | null>
  pickServerDir(): Promise<string | null>
  pickMappingFiles(): Promise<string[] | null>
  getSettings(): Promise<RmSettings>
  setSettings(patch: Partial<RmSettings>): Promise<RmSettings>
  /** начать сканирование (фоновая задача); результаты приходят через onScanProgress */
  scan(root: string, opts?: { rehash?: boolean }): Promise<Job>
  /** последний результат сканирования (после перезапуска страницы) */
  lastScan(): Promise<RmScanResult | null>
  onScanProgress(cb: (p: RmScanProgress) => void): () => void
  /** декодирование/выгрузка (фоновая задача) */
  decode(req: RmDecodeRequest): Promise<Job>
  onDecodeProgress(cb: (p: { jobId: string; files: RmFile[]; done: boolean }) => void): () => void
  lastDecode(): Promise<RmDecodeResult | null>
  inspect(fileId: string): Promise<RmInspection>
  hex(path: string, offset: number, length: number): Promise<RmHexWindow>
  strings(path: string, minLen: number, limit: number, maxBytes?: number): Promise<RmStringHit[]>
  search(path: string, query: string, mode: 'hex' | 'text', limit: number): Promise<RmSearchHit[]>
  /** текст декодированного/читаемого файла (для просмотра) — только если он текстовый, до 1 МиБ */
  readText(path: string, maxBytes?: number): Promise<{ text: string; truncated: boolean } | null>
  providers(): Promise<RmProviderStatus>
  rpfInfo(path: string): Promise<RmRpfInfo>
  /** сервер: прочитать проект (client_packages), сопоставить с кэшем */
  serverProject(serverDir: string, cacheRoot: string | null): Promise<RmServerProject>
  disableListPreview(serverDir: string, paths: string[]): Promise<RmDisableListPreview>
  disableListWrite(serverDir: string, content: string): Promise<{ path: string; backupPath: string | null }>
  /** выгрузка исходников сервера (без расшифровки кэша) */
  exportSource(serverDir: string, outputDir: string, relativePaths: string[]): Promise<Job>
}
