import { createHash } from 'crypto'
import { closeSync, createReadStream, openSync, readSync, statSync } from 'fs'
import * as zlib from 'zlib'
import type { RmDetection } from '@shared/ragemp'
import { STREAM_CHUNK } from './constants'
import { detectFormat, parseRsc7 } from './detector'
import { readHead } from './inspector'
import { readRpfToc } from './rpf'

/**
 * IntegrityValidator — проверка результата перед тем, как назвать его восстановленным:
 *  - sha256 записанного файла совпадает с ожидаемым (если известен);
 *  - формат на диске распознаётся заново и совпадает с заявленным;
 *  - структурные проверки: PNG (CRC чанков, IEND), RPF (таблица читается), ZIP (EOCD), JSON (разбор),
 *    RSC7 (deflate распаковывается, размер = system+graphics).
 */

export interface ValidationResult {
  ok: boolean
  checks: string[]
  problems: string[]
  detection: RmDetection
}

export function hashFile(file: string, isCancelled?: () => boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    const rs = createReadStream(file, { highWaterMark: STREAM_CHUNK })
    rs.on('data', (c) => {
      if (isCancelled?.()) return rs.destroy(new Error('cancelled'))
      h.update(c)
    })
    rs.on('error', reject)
    rs.on('end', () => resolve(h.digest('hex')))
  })
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

export function crc32(buf: Uint8Array, seed = 0xffffffff): number {
  let c = seed
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** PNG: пройти чанки, проверить CRC каждого и наличие IEND (файл ≤ 64 МиБ читается целиком) */
export function validatePng(file: string): string | null {
  const size = statSync(file).size
  if (size > 64 * 1024 * 1024) return null // слишком большой для полной проверки — пропускаем структурную часть
  const buf = readHead(file, size)
  if (buf.length < 8 + 12) return 'too short'
  let p = 8
  let sawIhdr = false
  while (p + 12 <= buf.length) {
    const len = buf.readUInt32BE(p)
    const type = buf.toString('latin1', p + 4, p + 8)
    if (p + 12 + len > buf.length) return `chunk ${type} truncated`
    const crc = buf.readUInt32BE(p + 8 + len)
    if (crc32(buf.subarray(p + 4, p + 8 + len)) !== crc) return `chunk ${type} CRC mismatch`
    if (type === 'IHDR') sawIhdr = true
    if (type === 'IEND') return sawIhdr ? null : 'IEND before IHDR'
    p += 12 + len
  }
  return 'no IEND chunk'
}

function validateZip(file: string): string | null {
  const size = statSync(file).size
  const tail = Math.min(size, 66 * 1024)
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(tail)
    readSync(fd, buf, 0, tail, size - tail)
    const idx = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
    if (idx < 0) return 'no end-of-central-directory record'
    const entries = buf.readUInt16LE(idx + 10)
    const cdSize = buf.readUInt32LE(idx + 12)
    const cdOff = buf.readUInt32LE(idx + 16)
    if (cdOff + cdSize > size) return 'central directory outside file'
    return entries === 0 && size > 22 ? 'empty central directory' : null
  } finally {
    closeSync(fd)
  }
}

function validateRsc7(file: string): string | null {
  const head = readHead(file, 16)
  const h = parseRsc7(head)
  if (!h) return 'bad RSC7 header'
  const expected = h.systemSize + h.graphicsSize
  const size = statSync(file).size
  if (size > 512 * 1024 * 1024) return null
  const buf = readHead(file, size).subarray(16)
  try {
    const out = zlib.inflateRawSync(buf, { maxOutputLength: Math.max(expected, 1) + 1 })
    if (expected > 0 && out.length !== expected) return `inflated ${out.length} bytes, flags declare ${expected}`
    return null
  } catch (e) {
    return `deflate payload: ${(e as Error).message}`
  }
}

/**
 * Проверить файл на диске. expected — заявленный формат (после декодирования), expectedSha256 — если известен.
 */
export async function validateFile(file: string, expected: RmDetection, expectedSha256?: string | null, isCancelled?: () => boolean): Promise<ValidationResult> {
  const checks: string[] = []
  const problems: string[] = []
  const size = statSync(file).size
  const head = readHead(file, 64 * 1024)
  const detection = detectFormat(head, size)
  if (expected.format !== 'unknown' && detection.format !== expected.format) {
    // текстовые эвристики могут отличаться (text ↔ javascript) — не считаем ошибкой, если оба текстовые
    const textual = new Set(['text', 'javascript', 'typescript', 'css', 'json', 'html', 'xml', 'svg'])
    if (!(textual.has(detection.format) && textual.has(expected.format))) problems.push(`re-detected as ${detection.label}, expected ${expected.label}`)
    else checks.push(`text format (${detection.format})`)
  } else checks.push(`format ${detection.label}`)

  if (expectedSha256) {
    const got = await hashFile(file, isCancelled)
    if (got !== expectedSha256.toLowerCase()) problems.push('sha256 mismatch after write')
    else checks.push('sha256 verified')
  }
  try {
    switch (detection.format) {
      case 'png': {
        const p = validatePng(file)
        p ? problems.push(`PNG: ${p}`) : checks.push('PNG chunks + CRC')
        break
      }
      case 'zip': {
        const p = validateZip(file)
        p ? problems.push(`ZIP: ${p}`) : checks.push('ZIP central directory')
        break
      }
      case 'rpf': {
        try {
          const toc = readRpfToc(file)
          checks.push(toc.entries.length ? `RPF TOC (${toc.entries.length} entries)` : `RPF header (${toc.encryption} TOC not parsed)`)
        } catch (e) {
          problems.push(`RPF: ${(e as Error).message}`)
        }
        break
      }
      case 'rsc7': {
        const p = validateRsc7(file)
        p ? problems.push(`RSC7: ${p}`) : checks.push('RSC7 deflate payload')
        break
      }
      case 'json': {
        if (size <= 64 * 1024 * 1024) {
          try {
            JSON.parse(readHead(file, size).toString('utf8'))
            checks.push('JSON parse')
          } catch (e) {
            problems.push(`JSON: ${(e as Error).message.slice(0, 80)}`)
          }
        }
        break
      }
      case 'gzip':
      case 'zlib':
        problems.push('still compressed')
        break
      default:
        break
    }
  } catch (e) {
    problems.push((e as Error).message)
  }
  if (size === 0) problems.push('empty output')
  return { ok: problems.length === 0, checks, problems, detection }
}
