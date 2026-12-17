import { createDecipheriv, getCiphers } from 'crypto'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import type { RmProviderInfo } from '@shared/ragemp'

/**
 * AuthorizedDecryptionProvider — расширяемый реестр декодеров.
 * Правила:
 *  - провайдер применяется только к файлу, для которого манифест явно указал алгоритм и ключ;
 *  - алгоритм RAGE MP 1.1 нигде не угадывается: провайдер «ragemp-1.1» объявлен недоступным
 *    и честно сообщает, чего не хватает;
 *  - имена файлов, sha256 и .storage ключами не считаются.
 */

export interface KeyManifestEntry {
  cacheName?: string
  sha256?: string
  algorithm: string
  keyId?: string
  key?: string
  iv?: string
  tag?: string
  aad?: string
  /** где искать тег GCM: 'appended' (по умолчанию) или 'manifest' */
  tagLocation?: 'appended' | 'manifest'
  /** оригинальный путь (если известен) */
  path?: string
  /** sha256 ожидаемого открытого текста */
  expectedSha256?: string
  /** сжатие внутри после расшифровки */
  compression?: string
}

export interface KeyManifest {
  version?: number
  keys?: Record<string, string>
  keyFiles?: Record<string, string>
  files?: KeyManifestEntry[]
}

export interface DecryptResult {
  data: Buffer
  method: string
}

export interface DecryptionProvider {
  readonly info: RmProviderInfo
  /** подходит ли провайдер для записи манифеста */
  matches(entry: KeyManifestEntry): boolean
  /** расшифровать (в памяти). Бросает при любой проблеме ключа/тега/длины. */
  decrypt(data: Buffer, entry: KeyManifestEntry, resolveKey: (e: KeyManifestEntry) => Buffer): DecryptResult
}

const hex = (s: string | undefined, what: string): Buffer => {
  if (!s || !/^([0-9a-f]{2})+$/i.test(s)) throw new Error(`${what}: expected hex string`)
  return Buffer.from(s, 'hex')
}

/** Симметричные шифры из Node crypto, описанные манифестом (AES-GCM/CBC/CTR, ChaCha20-Poly1305) */
export class ManifestCipherProvider implements DecryptionProvider {
  private static ALGOS: Record<string, { node: string; keyLen: number; ivLen: number; aead: boolean }> = {
    'aes-256-gcm': { node: 'aes-256-gcm', keyLen: 32, ivLen: 12, aead: true },
    'aes-128-gcm': { node: 'aes-128-gcm', keyLen: 16, ivLen: 12, aead: true },
    'aes-256-cbc': { node: 'aes-256-cbc', keyLen: 32, ivLen: 16, aead: false },
    'aes-128-cbc': { node: 'aes-128-cbc', keyLen: 16, ivLen: 16, aead: false },
    'aes-256-ctr': { node: 'aes-256-ctr', keyLen: 32, ivLen: 16, aead: false },
    'chacha20-poly1305': { node: 'chacha20-poly1305', keyLen: 32, ivLen: 12, aead: true }
  }

  readonly info: RmProviderInfo = {
    id: 'manifest-cipher',
    format: 'Generic symmetric cipher described by a user-supplied key manifest',
    available: true,
    requiredInputs: ['key manifest JSON (algorithm, keyId/key, iv, optional tag/aad per file)'],
    keyRequirements: 'Raw key bytes in hex (16/32 bytes) inline or via keyFiles; keys are never derived from file names, hashes or .storage',
    metadataRequirements: 'Per-file entry matched by cacheName or sha256; iv required; GCM tag appended or given',
    validation: 'AEAD tag (GCM/ChaCha) must verify; CBC padding must be valid; plaintext must match expectedSha256 or be a recognizable format',
    note: `Algorithms: ${Object.keys(ManifestCipherProvider.ALGOS).join(', ')}`
  }

  matches(entry: KeyManifestEntry): boolean {
    return entry.algorithm.toLowerCase() in ManifestCipherProvider.ALGOS
  }

  decrypt(data: Buffer, entry: KeyManifestEntry, resolveKey: (e: KeyManifestEntry) => Buffer): DecryptResult {
    const spec = ManifestCipherProvider.ALGOS[entry.algorithm.toLowerCase()]
    if (!spec) throw new Error(`unsupported algorithm ${entry.algorithm}`)
    if (!getCiphers().includes(spec.node)) throw new Error(`cipher ${spec.node} not available in runtime`)
    const key = resolveKey(entry)
    if (key.length !== spec.keyLen) throw new Error(`key length ${key.length}, expected ${spec.keyLen}`)
    const iv = hex(entry.iv, 'iv')
    if (iv.length !== spec.ivLen && !(spec.node.includes('gcm') && iv.length > 0)) throw new Error(`iv length ${iv.length}, expected ${spec.ivLen}`)
    let body = data
    let tag: Buffer | null = null
    if (spec.aead) {
      if (entry.tagLocation === 'manifest' || entry.tag) tag = hex(entry.tag, 'tag')
      else {
        if (data.length < 16) throw new Error('ciphertext shorter than GCM tag')
        tag = data.subarray(data.length - 16)
        body = data.subarray(0, data.length - 16)
      }
    }
    const d = spec.aead
      ? (createDecipheriv(spec.node as 'aes-256-gcm', key, iv, { authTagLength: 16 }) as import('crypto').DecipherGCM)
      : (createDecipheriv(spec.node, key, iv) as unknown as import('crypto').DecipherGCM)
    if (spec.aead) {
      d.setAuthTag(tag!)
      if (entry.aad) d.setAAD(hex(entry.aad, 'aad'))
    }
    const out = Buffer.concat([d.update(body), d.final()])
    return { data: out, method: `${spec.node}(manifest)` }
  }
}

/** Честная заглушка для RAGE MP 1.1: алгоритм и ключи не документированы — расшифровка не выполняется. */
export class RageMp11Provider implements DecryptionProvider {
  readonly info: RmProviderInfo = {
    id: 'ragemp-1.1',
    format: 'RAGE Multiplayer 1.1 client_resources cache (hashed file names, opaque content)',
    available: false,
    requiredInputs: ['documented container format', 'cipher and key-derivation specification', 'authorized key material'],
    keyRequirements: 'Unknown — not derivable from file names, sha256 or .storage',
    metadataRequirements: 'Unknown — original paths are not stored on disk',
    validation: 'n/a',
    note: 'No authorized decoder is available. Files are reported as "Encrypted — Key Required". Use the server-source workflow (client_packages + DISABLE_ENCRYPTION_LIST) for resources you own.'
  }

  matches(entry: KeyManifestEntry): boolean {
    return /^ragemp/i.test(entry.algorithm)
  }

  decrypt(): DecryptResult {
    throw new Error('RAGE MP 1.1 cache decryption is not supported: no documented algorithm or authorized key material')
  }
}

export class DecryptionRegistry {
  private providers: DecryptionProvider[] = [new ManifestCipherProvider(), new RageMp11Provider()]
  private manifests: KeyManifest[] = []
  private keyCache = new Map<string, Buffer>()

  list(): RmProviderInfo[] {
    return this.providers.map((p) => p.info)
  }

  register(p: DecryptionProvider): void {
    this.providers.push(p)
  }

  loadManifest(m: KeyManifest, baseDir?: string): number {
    const copy: KeyManifest = { ...m, keyFiles: { ...(m.keyFiles ?? {}) } }
    if (baseDir && copy.keyFiles) {
      for (const [k, v] of Object.entries(copy.keyFiles)) copy.keyFiles[k] = resolve(baseDir, v)
    }
    this.manifests.push(copy)
    return (m.files ?? []).filter((f) => f.algorithm).length
  }

  clear(): void {
    this.manifests = []
    this.keyCache.clear()
  }

  /** Запись манифеста для файла (по имени кэша или sha256) */
  entryFor(cacheName: string, sha256: string | null): KeyManifestEntry | null {
    for (const m of this.manifests) {
      for (const f of m.files ?? []) {
        if (!f.algorithm) continue
        if ((f.cacheName && f.cacheName.toLowerCase() === cacheName.toLowerCase()) || (sha256 && f.sha256 && f.sha256.toLowerCase() === sha256)) return f
      }
    }
    return null
  }

  providerFor(entry: KeyManifestEntry): DecryptionProvider | null {
    return this.providers.find((p) => p.matches(entry)) ?? null
  }

  resolveKey = (e: KeyManifestEntry): Buffer => {
    if (e.key) return hex(e.key, 'key')
    if (!e.keyId) throw new Error('entry has neither key nor keyId')
    const cached = this.keyCache.get(e.keyId)
    if (cached) return cached
    for (const m of this.manifests) {
      const inline = m.keys?.[e.keyId]
      if (inline) {
        const k = hex(inline, `keys.${e.keyId}`)
        this.keyCache.set(e.keyId, k)
        return k
      }
      const file = m.keyFiles?.[e.keyId]
      if (file) {
        const raw = readFileSync(file)
        const text = raw.toString('utf8').trim()
        const k = /^([0-9a-f]{2})+$/i.test(text) ? Buffer.from(text, 'hex') : raw
        this.keyCache.set(e.keyId, k)
        return k
      }
    }
    throw new Error(`key "${e.keyId}" not found in loaded manifests`)
  }

  decrypt(data: Buffer, entry: KeyManifestEntry): DecryptResult {
    const p = this.providerFor(entry)
    if (!p) throw new Error(`no provider for algorithm ${entry.algorithm}`)
    if (!p.info.available) throw new Error(`${p.info.id}: ${p.info.note}`)
    return p.decrypt(data, entry, this.resolveKey)
  }
}
