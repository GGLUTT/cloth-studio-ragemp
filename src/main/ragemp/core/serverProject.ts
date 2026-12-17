import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs'
import { dirname, join, relative, resolve } from 'path'
import type { RmDisableListPreview, RmFile, RmRecoveryManifest, RmServerProject, RmSourceFile } from '@shared/ragemp'
import { HASH_CONCURRENCY, MAX_SCAN_DEPTH } from './constants'
import { detectFormat } from './detector'
import { ExportManager } from './exporter'
import { readHead } from './inspector'
import { probeNameDerivation, sanitizeRelative } from './paths'
import { hashFile } from './validator'

/**
 * Собственный сервер RAGE MP: server-files/client_packages (+ game_resources/dlcpacks) и conf.json.
 * Что умеем:
 *  - индексировать исходники (sha256, формат) и сопоставлять с кэшем клиента;
 *  - читать/готовить DISABLE_ENCRYPTION_LIST (файл без расширения в client_packages,
 *    одна строка = путь относительно client_packages с «\», как в документации сообщества);
 *  - выгружать исходники без расшифровки кэша.
 * Конфигурация сервера пишется только по явной команде, с резервной копией.
 */

export const DISABLE_LIST_NAME = 'DISABLE_ENCRYPTION_LIST'

export function findClientPackages(serverDir: string): string | null {
  const candidates = [join(serverDir, 'client_packages'), join(serverDir, 'server-files', 'client_packages')]
  if (/client_packages$/i.test(serverDir)) candidates.unshift(serverDir)
  return candidates.find((c) => existsSync(c) && statSync(c).isDirectory()) ?? null
}

export function findConf(serverDir: string): string | null {
  const candidates = [join(serverDir, 'conf.json'), join(serverDir, 'server-files', 'conf.json'), join(serverDir, '..', 'conf.json')]
  return candidates.find((c) => existsSync(c)) ?? null
}

export function parseDisableList(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
}

/** Список к записи: существующие строки + новые, без дублей, с обратными слэшами */
export function buildDisableList(existing: string[], add: string[]): string {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of [...existing, ...add]) {
    const safe = sanitizeRelative(raw)
    if (!safe) continue
    const line = safe.replace(/\//g, '\\')
    const k = line.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    out.push(line)
  }
  return out.join('\r\n') + (out.length ? '\r\n' : '')
}

export interface SourceIndexOptions {
  isCancelled?(): boolean
  onProgress?(done: number, total: number): void
}

/** Индекс client_packages: относительный путь → файл (sha256, формат) */
export async function indexSourceDir(clientPackagesDir: string, o: SourceIndexOptions = {}): Promise<RmSourceFile[]> {
  const list: { abs: string; rel: string; size: number }[] = []
  const walk = (dir: string, depth: number): void => {
    if (depth > MAX_SCAN_DEPTH) return
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, d.name)
      if (d.isDirectory()) walk(p, depth + 1)
      else if (d.isFile()) {
        if (d.name === DISABLE_LIST_NAME) continue
        list.push({ abs: p, rel: relative(clientPackagesDir, p).replace(/\\/g, '/'), size: statSync(p).size })
      }
    }
  }
  walk(clientPackagesDir, 0)
  const out: RmSourceFile[] = []
  let qi = 0
  let done = 0
  const worker = async (): Promise<void> => {
    while (qi < list.length && !o.isCancelled?.()) {
      const it = list[qi++]
      const sha256 = await hashFile(it.abs, o.isCancelled)
      const detection = detectFormat(readHead(it.abs, 64 * 1024), it.size)
      out.push({ relativePath: it.rel, absPath: it.abs, sizeBytes: it.size, sha256, detection, cacheMatch: null, nameMatch: null, listed: false })
      o.onProgress?.(++done, list.length)
    }
  }
  await Promise.all(Array.from({ length: HASH_CONCURRENCY }, worker))
  return out.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
}

export async function buildServerProject(serverDir: string, cacheFiles: RmFile[] | null, o: SourceIndexOptions = {}): Promise<RmServerProject> {
  const warnings: string[] = []
  const cp = findClientPackages(serverDir)
  const conf = findConf(serverDir)
  const disableListPath = join(cp ?? join(serverDir, 'client_packages'), DISABLE_LIST_NAME)
  const disableListExists = existsSync(disableListPath)
  const disableList = disableListExists ? parseDisableList(readFileSync(disableListPath, 'utf8')) : []
  let files: RmSourceFile[] = []
  if (cp) files = await indexSourceDir(cp, o)
  else warnings.push('client_packages not found (expected <server>/client_packages or <server>/server-files/client_packages)')
  if (!conf) warnings.push('conf.json not found')
  const listed = new Set(disableList.map((l) => l.replace(/\\/g, '/').toLowerCase()))
  for (const f of files) f.listed = listed.has(f.relativePath.toLowerCase())

  let nameProbe: RmServerProject['nameProbe'] = null
  if (cacheFiles && cacheFiles.length) {
    const bySha = new Map<string, RmFile>()
    const names = new Set<string>()
    for (const c of cacheFiles) {
      if (c.sha256) bySha.set(c.sha256, c)
      names.add(c.cacheName.toLowerCase())
    }
    for (const f of files) f.cacheMatch = bySha.get(f.sha256)?.cacheName ?? null
    const probe = probeNameDerivation(
      files.map((f) => f.relativePath),
      names
    )
    if (probe) {
      nameProbe = { variant: probe.variant, matches: probe.matches }
      const rev = new Map<string, string>()
      for (const [name, rel] of probe.map) rev.set(rel.toLowerCase(), name)
      for (const f of files) f.nameMatch = rev.get(f.relativePath.toLowerCase()) ?? null
    }
  }
  return {
    serverDir,
    clientPackagesDir: cp,
    confPath: conf,
    hasDlcpacks: !!cp && existsSync(join(cp, 'game_resources', 'dlcpacks')),
    disableListPath,
    disableListExists,
    disableList,
    files,
    nameProbe,
    warnings
  }
}

export function disableListPreview(serverDir: string, paths: string[]): RmDisableListPreview {
  const cp = findClientPackages(serverDir) ?? join(serverDir, 'client_packages')
  const path = join(cp, DISABLE_LIST_NAME)
  const existing = existsSync(path) ? readFileSync(path, 'utf8') : null
  const proposed = buildDisableList(existing ? parseDisableList(existing) : [], paths)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  return { path, existing, proposed, backupPath: `${path}.${stamp}.bak` }
}

/** Запись списка: только по явной команде; существующий файл копируется в .bak */
export function disableListWrite(serverDir: string, content: string): { path: string; backupPath: string | null } {
  const cp = findClientPackages(serverDir)
  if (!cp) throw new Error('client_packages not found — refusing to create server configuration in an unknown layout')
  const path = join(cp, DISABLE_LIST_NAME)
  let backupPath: string | null = null
  if (existsSync(path)) {
    backupPath = `${path}.${new Date().toISOString().replace(/[:.]/g, '-')}.bak`
    copyFileSync(path, backupPath)
  }
  // нормализуем: без BOM, CRLF, обратные слэши
  const lines = parseDisableList(content.replace(/^﻿/, ''))
  writeFileSync(path, buildDisableList(lines, []), { encoding: 'utf8' })
  return { path, backupPath }
}

export interface SourceExportOptions {
  isCancelled?(): boolean
  onProgress?(fraction: number, detail: string): void
}

/** Выгрузка исходников (без расшифровки): client_packages/<rel> → <out>/source/<rel> + манифест */
export async function exportSource(serverDir: string, outputDir: string, relativePaths: string[], o: SourceExportOptions = {}): Promise<{ outputDir: string; written: number; failed: number; bytes: number; manifestPath: string }> {
  const cp = findClientPackages(serverDir)
  if (!cp) throw new Error('client_packages not found')
  const cancelled = (): boolean => o.isCancelled?.() ?? false
  const ex = new ExportManager(outputDir, cancelled)
  const items = relativePaths.map((r) => ({ rel: sanitizeRelative(r), abs: resolve(cp, r) })).filter((i) => i.rel && i.abs.startsWith(resolve(cp)))
  const total = items.reduce((s, i) => s + (existsSync(i.abs) ? statSync(i.abs).size : 0), 0)
  ex.init(total)
  let written = 0
  let failed = 0
  let done = 0
  const files: RmRecoveryManifest['files'] = []
  for (const it of items) {
    if (cancelled()) break
    try {
      const size = statSync(it.abs).size
      const det = detectFormat(readHead(it.abs, 64 * 1024), size)
      const w = await ex.writeFile(it.abs, `source/${it.rel}`, null, (d) => o.onProgress?.((done + d) / Math.max(1, total), it.rel!))
      written++
      done += size
      files.push({
        cacheName: it.rel!, sourcePath: it.abs, sha256: w.sha256, detectedType: det.label, confidence: det.confidence, compression: 'none', encryption: 'none',
        status: 'recovered-from-source', statusDetail: 'copied from server source', originalPath: it.rel, pathSource: 'source-match', outputPath: w.outputPath, verified: true, method: 'copy-from-source'
      })
      ex.log(`${it.rel} → ${w.relativePath}`)
    } catch (e) {
      failed++
      ex.log(`${it.rel}: ERROR ${(e as Error).message}`)
    }
  }
  ex.cleanup()
  const manifestPath = ex.writeManifest({
    source: 'server-source', generatedAt: new Date().toISOString(), cacheRoot: cp, outputDir: ex.outputDir, files, summary: { written, failed }
  })
  if (cancelled()) throw new Error('cancelled')
  return { outputDir: ex.outputDir, written, failed, bytes: ex.bytes, manifestPath }
}

export function ensureDir(p: string): void {
  mkdirSync(dirname(p), { recursive: true })
}
