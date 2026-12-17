import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import { basename, dirname, resolve } from 'path'
import type { KeyManifest, KeyManifestEntry } from './decryption'

/**
 * PathReconstructor — восстановление исходных путей только из надёжных источников:
 *  - пользовательские карты (JSON: cacheName/sha256 → путь);
 *  - манифест прошлой выгрузки Cloth Studio;
 *  - совпадение sha256 с файлами авторизованной папки исходников;
 *  - проба имени: имя кэша == хэш(вариант относительного пути) — применяется только при совпадениях.
 * Ничего не придумывается: нет источника — файл идёт в unmapped/<cacheName>.
 */

export type PathSource = 'manifest' | 'source-match' | 'user-map' | 'name-probe'

export interface PathHit {
  path: string
  source: PathSource
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/** Безопасный относительный путь: без «..», абсолютных корней, запрещённых символов и зарезервированных имён */
export function sanitizeRelative(p: string): string | null {
  let s = p.replace(/\\/g, '/').replace(/^[a-zA-Z]:/, '').replace(/^\/+/, '').trim()
  if (!s) return null
  const parts: string[] = []
  for (const raw of s.split('/')) {
    const seg = raw.trim()
    if (!seg || seg === '.') continue
    if (seg === '..') return null
    let clean = seg.replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '')
    if (!clean) return null
    if (WINDOWS_RESERVED.test(clean)) clean = '_' + clean
    parts.push(clean)
  }
  if (parts.length === 0) return null
  s = parts.join('/')
  return s.length > 1024 ? null : s
}

export interface LoadedMapping {
  byCacheName: Map<string, string>
  bySha256: Map<string, string>
  keyManifest: KeyManifest | null
  errors: string[]
}

/** Разбор JSON-карты. Понимает несколько форм записи, невалидные пути отбрасывает. */
export function parseMapping(text: string): LoadedMapping {
  const out: LoadedMapping = { byCacheName: new Map(), bySha256: new Map(), keyManifest: null, errors: [] }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch (e) {
    out.errors.push(`not JSON: ${(e as Error).message}`)
    return out
  }
  const add = (key: string | undefined, path: string | undefined): void => {
    if (!key || !path) return
    const safe = sanitizeRelative(path)
    if (!safe) {
      out.errors.push(`rejected path "${path}"`)
      return
    }
    const k = key.toLowerCase()
    if (/^[0-9a-f]{64}$/.test(k)) out.bySha256.set(k, safe)
    else out.byCacheName.set(k, safe)
  }
  const entryList = (arr: unknown[]): void => {
    for (const it of arr) {
      if (!it || typeof it !== 'object') continue
      const e = it as Record<string, unknown>
      const path = (e.path ?? e.relativePath ?? e.originalPath ?? e.file) as string | undefined
      add((e.cacheName ?? e.name ?? e.id) as string | undefined, path)
      add((e.sha256 ?? e.hash) as string | undefined, path)
    }
  }
  if (Array.isArray(data)) entryList(data)
  else if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>
    if (Array.isArray(obj.files)) {
      entryList(obj.files)
      const keyed = (obj.files as KeyManifestEntry[]).filter((f) => f && typeof f === 'object' && typeof f.algorithm === 'string')
      if (keyed.length || obj.keys || obj.keyFiles) {
        out.keyManifest = { version: Number(obj.version ?? 1), keys: obj.keys as Record<string, string>, keyFiles: obj.keyFiles as Record<string, string>, files: keyed }
      }
    } else {
      for (const [k, v] of Object.entries(obj)) if (typeof v === 'string') add(k, v)
    }
  }
  return out
}

export function loadMappingFile(file: string): LoadedMapping {
  const m = parseMapping(readFileSync(file, 'utf8'))
  if (m.keyManifest?.keyFiles) {
    const dir = dirname(file)
    for (const [k, v] of Object.entries(m.keyManifest.keyFiles)) m.keyManifest.keyFiles[k] = resolve(dir, v)
  }
  return m
}

/** Варианты вычисления имени кэша из относительного пути (проверяются против реального кэша) */
export const NAME_PROBE_VARIANTS: { id: string; fn(rel: string): string }[] = (() => {
  const md5 = (s: string): string => createHash('md5').update(s, 'utf8').digest('hex')
  const sha1 = (s: string): string => createHash('sha1').update(s, 'utf8').digest('hex').slice(0, 32)
  const sha256 = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 32)
  const fwd = (s: string): string => s.replace(/\\/g, '/')
  const back = (s: string): string => s.replace(/\//g, '\\')
  const out: { id: string; fn(rel: string): string }[] = []
  for (const [hid, h] of [['md5', md5], ['sha1-32', sha1], ['sha256-32', sha256]] as const) {
    out.push({ id: `${hid}(path/)`, fn: (r) => h(fwd(r)) })
    out.push({ id: `${hid}(path\\)`, fn: (r) => h(back(r)) })
    out.push({ id: `${hid}(lower path/)`, fn: (r) => h(fwd(r).toLowerCase()) })
    out.push({ id: `${hid}(lower path\\)`, fn: (r) => h(back(r).toLowerCase()) })
    out.push({ id: `${hid}(client_packages/path)`, fn: (r) => h('client_packages/' + fwd(r)) })
    out.push({ id: `${hid}(client_packages\\path)`, fn: (r) => h('client_packages\\' + back(r)) })
    out.push({ id: `${hid}(basename)`, fn: (r) => h(basename(fwd(r))) })
  }
  return out
})()

/**
 * Проба: какой вариант хэша пути порождает имена, реально присутствующие в кэше.
 * Возвращает лучший вариант с числом совпадений, либо null (ни одного совпадения).
 */
export function probeNameDerivation(relativePaths: string[], cacheNames: Set<string>): { variant: string; matches: number; map: Map<string, string> } | null {
  let best: { variant: string; matches: number; map: Map<string, string> } | null = null
  for (const v of NAME_PROBE_VARIANTS) {
    const map = new Map<string, string>()
    for (const rel of relativePaths) {
      const name = v.fn(rel)
      if (cacheNames.has(name)) map.set(name, rel)
    }
    if (map.size > 0 && (!best || map.size > best.matches)) best = { variant: v.id, matches: map.size, map }
  }
  return best
}

export class PathReconstructor {
  private byCacheName = new Map<string, PathHit>()
  private bySha256 = new Map<string, PathHit>()
  readonly errors: string[] = []

  addMapping(m: LoadedMapping, source: PathSource): void {
    for (const [k, v] of m.byCacheName) this.byCacheName.set(k, { path: v, source })
    for (const [k, v] of m.bySha256) this.bySha256.set(k, { path: v, source })
    this.errors.push(...m.errors)
  }

  addSourceHash(sha256: string, relativePath: string): void {
    const safe = sanitizeRelative(relativePath)
    if (safe) this.bySha256.set(sha256.toLowerCase(), { path: safe, source: 'source-match' })
  }

  addNameProbe(map: Map<string, string>): void {
    for (const [name, rel] of map) {
      const safe = sanitizeRelative(rel)
      if (safe && !this.byCacheName.has(name)) this.byCacheName.set(name, { path: safe, source: 'name-probe' })
    }
  }

  resolve(cacheName: string, sha256: string | null, decodedSha256?: string | null): PathHit | null {
    const byName = this.byCacheName.get(cacheName.toLowerCase())
    if (byName) return byName
    if (sha256) {
      const h = this.bySha256.get(sha256.toLowerCase())
      if (h) return h
    }
    if (decodedSha256) {
      const h = this.bySha256.get(decodedSha256.toLowerCase())
      if (h) return h
    }
    return null
  }

  get size(): number {
    return this.byCacheName.size + this.bySha256.size
  }
}

/**
 * Уникальный путь внутри папки выгрузки: при коллизии (другой контент под тем же путём)
 * добавляется короткий суффикс хэша. Одинаковый контент под тем же путём — коллизии нет.
 */
export class CollisionGuard {
  private used = new Map<string, string>() // lowercase rel → sha256

  claim(rel: string, sha256: string): { path: string; renamed: boolean } {
    const key = rel.toLowerCase()
    const had = this.used.get(key)
    if (!had) {
      this.used.set(key, sha256)
      return { path: rel, renamed: false }
    }
    if (had === sha256) return { path: rel, renamed: false }
    const dot = rel.lastIndexOf('.')
    const slash = rel.lastIndexOf('/')
    const suffix = '~' + sha256.slice(0, 8)
    const alt = dot > slash ? rel.slice(0, dot) + suffix + rel.slice(dot) : rel + suffix
    this.used.set(alt.toLowerCase(), sha256)
    return { path: alt, renamed: true }
  }
}
