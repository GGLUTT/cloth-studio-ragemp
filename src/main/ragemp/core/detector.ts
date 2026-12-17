import type { RmCompression, RmDetection, RmFormatId } from '@shared/ragemp'
import { looksLikeText } from './inspector'

/**
 * FormatDetector — распознавание по сигнатурам и лёгкому разбору заголовка.
 * Возвращает только то, что подтверждено байтами; расширение — лишь когда формат однозначен.
 * Уровни уверенности:
 *   exact   — сигнатура + структурная проверка (RPF7 заголовок, PNG IHDR, ZIP EOCD …);
 *   high    — однозначная сигнатура;
 *   medium  — сигнатура есть, но тип внутри неоднозначен (RSC7 v165 = ydr или ydd);
 *   low     — эвристика по тексту (CSS/JS).
 */

const RPF7 = 0x37465052 // 'RPF7' как LE uint32
const RSC7 = 0x37435352 // 'RSC7'
const PSIN = 0x5053494e // 'PSIN' (BE)
const RBF0 = 0x30464252 // 'RBF0'

/** Версии RSC7 (gen8 / legacy и gen9) → тип ресурса. Источник: CodeWalker.Core (GetVersion / LoadResourceFile). */
const RSC7_VERSIONS: Record<number, { types: string[]; ext: string | null; gen?: string }> = {
  165: { types: ['ydr', 'ydd'], ext: null },
  159: { types: ['ydr', 'ydd'], ext: null, gen: 'gen9' },
  162: { types: ['yft'], ext: 'yft' },
  171: { types: ['yft'], ext: 'yft', gen: 'gen9' },
  13: { types: ['ytd'], ext: 'ytd' },
  5: { types: ['ytd'], ext: 'ytd', gen: 'gen9' },
  43: { types: ['ybn'], ext: 'ybn' },
  68: { types: ['ypt'], ext: 'ypt' },
  71: { types: ['ypt'], ext: 'ypt', gen: 'gen9' },
  46: { types: ['ycd'], ext: 'ycd' },
  2: { types: ['ymap', 'ytyp', 'ymt', 'ynv'], ext: null },
  1: { types: ['ynd', 'ywr', 'yvr'], ext: null }
}

/** Размер сегмента по флагам RSC7 (CodeWalker RpfResourceFileEntry.GetSizeFromFlags) */
export function rsc7SizeFromFlags(flags: number): number {
  const s0 = ((flags >>> 27) & 0x1) << 0
  const s1 = ((flags >>> 26) & 0x1) << 1
  const s2 = ((flags >>> 25) & 0x1) << 2
  const s3 = ((flags >>> 24) & 0x1) << 3
  const s4 = ((flags >>> 17) & 0x7f) << 4
  const s5 = ((flags >>> 11) & 0x3f) << 5
  const s6 = ((flags >>> 7) & 0xf) << 6
  const s7 = ((flags >>> 5) & 0x3) << 7
  const s8 = ((flags >>> 4) & 0x1) << 8
  const ss = flags & 0xf
  const base = 0x200 << ss
  return base * (s0 + s1 + s2 + s3 + s4 + s5 + s6 + s7 + s8)
}

export interface Rsc7Header {
  version: number
  systemFlags: number
  graphicsFlags: number
  systemSize: number
  graphicsSize: number
}

export function parseRsc7(head: Buffer): Rsc7Header | null {
  if (head.length < 16 || head.readUInt32LE(0) !== RSC7) return null
  const systemFlags = head.readUInt32LE(8)
  const graphicsFlags = head.readUInt32LE(12)
  return {
    version: head.readUInt32LE(4),
    systemFlags,
    graphicsFlags,
    systemSize: rsc7SizeFromFlags(systemFlags),
    graphicsSize: rsc7SizeFromFlags(graphicsFlags)
  }
}

const det = (
  format: RmFormatId,
  label: string,
  extension: string | null,
  confidence: RmDetection['confidence'],
  method: RmDetection['method'],
  details?: string,
  meta?: RmDetection['meta']
): RmDetection => ({ format, label, extension, confidence, method, details, meta })

export const UNKNOWN: RmDetection = det('unknown', 'Unknown', null, 'low', 'none')

function startsWith(buf: Buffer, bytes: number[], offset = 0): boolean {
  if (buf.length < offset + bytes.length) return false
  for (let i = 0; i < bytes.length; i++) if (buf[offset + i] !== bytes[i]) return false
  return true
}

function ascii(buf: Buffer, from: number, len: number): string {
  return buf.toString('latin1', from, Math.min(buf.length, from + len))
}

/** Распознавание по первым байтам (head — до 64 КиБ) и размеру файла */
export function detectFormat(head: Buffer, fileSize: number): RmDetection {
  if (head.length === 0) return det('unknown', 'Empty file', null, 'exact', 'parse', '0 bytes')

  // ---- контейнеры GTA V ----
  if (head.length >= 16 && head.readUInt32LE(0) === RPF7) {
    const entries = head.readUInt32LE(4)
    const names = head.readUInt32LE(8)
    const enc = head.readUInt32LE(12)
    const encName = enc === 0 ? 'none' : enc === 0x4e45504f ? 'open' : enc === 0x0ffffff9 ? 'aes' : enc === 0x0feffffff ? 'ng' : 'unknown'
    // структурная правдоподобность: таблица записей + имена не больше файла
    const plausible = entries > 0 && entries < 10_000_000 && 16 + entries * 16 + names <= fileSize
    return det(
      'rpf',
      `RPF7 archive (${encName}, ${entries} entries)`,
      'rpf',
      plausible ? 'exact' : 'medium',
      'parse',
      plausible ? undefined : 'header counts do not fit file size',
      { entries, namesLength: names, encryption: encName }
    )
  }
  const rsc = parseRsc7(head)
  if (rsc) {
    const v = RSC7_VERSIONS[rsc.version]
    const types = v ? v.types.join('/') : 'unknown type'
    return det(
      'rsc7',
      `RSC7 resource v${rsc.version} (${types}${v?.gen ? ', ' + v.gen : ''})`,
      v?.ext ?? null,
      v ? (v.ext ? 'high' : 'medium') : 'low',
      'parse',
      `system ${rsc.systemSize} B, graphics ${rsc.graphicsSize} B, deflate payload`,
      { version: rsc.version, systemSize: rsc.systemSize, graphicsSize: rsc.graphicsSize, types }
    )
  }
  if (head.length >= 4 && head.readUInt32BE(0) === PSIN) return det('pso', 'PSO meta (ymt/ymf/meta)', null, 'high', 'signature')
  if (head.length >= 4 && head.readUInt32LE(0) === RBF0) return det('pso', 'RBF meta', null, 'high', 'signature')

  // ---- изображения ----
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    const ihdr = head.length >= 24 && ascii(head, 12, 4) === 'IHDR'
    const details = ihdr ? `${head.readUInt32BE(16)}×${head.readUInt32BE(20)}` : 'no IHDR'
    return det('png', 'PNG image', 'png', ihdr ? 'exact' : 'medium', ihdr ? 'parse' : 'signature', details)
  }
  if (startsWith(head, [0xff, 0xd8, 0xff])) return det('jpeg', 'JPEG image', 'jpg', 'high', 'signature')
  if (ascii(head, 0, 4) === 'DDS ' && head.length >= 8 && head.readUInt32LE(4) === 124) {
    const h = head.readUInt32LE(12)
    const w = head.readUInt32LE(16)
    const fourcc = head.length >= 88 ? ascii(head, 84, 4).replace(/\0/g, '') : ''
    return det('dds', 'DDS texture', 'dds', 'exact', 'parse', `${w}×${h}${fourcc ? ' ' + fourcc : ''}`)
  }
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 4) === 'WEBP') return det('webp', 'WebP image', 'webp', 'exact', 'parse')
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 4) === 'WAVE') return det('wav', 'WAV audio', 'wav', 'exact', 'parse')
  if (ascii(head, 0, 6) === 'GIF87a' || ascii(head, 0, 6) === 'GIF89a') return det('gif', 'GIF image', 'gif', 'high', 'signature')
  if (ascii(head, 0, 2) === 'BM' && head.length >= 6 && head.readUInt32LE(2) === fileSize) return det('bmp', 'BMP image', 'bmp', 'exact', 'parse')
  if (startsWith(head, [0, 0, 1, 0]) && head.length >= 6 && head.readUInt16LE(4) > 0 && head.readUInt16LE(4) < 64) return det('ico', 'ICO icon', 'ico', 'medium', 'signature')

  // ---- архивы / сжатие ----
  if (startsWith(head, [0x50, 0x4b, 0x03, 0x04]) || startsWith(head, [0x50, 0x4b, 0x05, 0x06])) return det('zip', 'ZIP archive', 'zip', 'high', 'signature')
  if (startsWith(head, [0x1f, 0x8b, 0x08])) return det('gzip', 'gzip stream', null, 'high', 'signature', 'deflate inside')
  if (startsWith(head, [0x28, 0xb5, 0x2f, 0xfd])) return det('zstd', 'Zstandard frame', null, 'high', 'signature')
  if (startsWith(head, [0x04, 0x22, 0x4d, 0x18])) return det('lz4', 'LZ4 frame', null, 'high', 'signature')
  if (startsWith(head, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return det('7z', '7-Zip archive', '7z', 'high', 'signature')
  if (ascii(head, 0, 6) === 'Rar!\x1a\x07') return det('rar', 'RAR archive', 'rar', 'high', 'signature')
  if (ascii(head, 0, 5) === '%PDF-') return det('pdf', 'PDF document', 'pdf', 'high', 'signature')
  // zlib: CMF=0x78 (deflate, окно 32K), FLG с контрольной суммой (CMF*256+FLG) % 31 == 0
  if (head.length >= 2 && head[0] === 0x78 && ((head[0] << 8) | head[1]) % 31 === 0) {
    return det('zlib', 'zlib stream', null, 'medium', 'signature', 'header checksum ok; content verified only on inflate')
  }

  // ---- шрифты / медиа ----
  if (ascii(head, 0, 4) === 'wOFF') return det('woff', 'WOFF font', 'woff', 'high', 'signature')
  if (ascii(head, 0, 4) === 'wOF2') return det('woff2', 'WOFF2 font', 'woff2', 'high', 'signature')
  if (ascii(head, 0, 4) === 'OTTO') return det('otf', 'OpenType font', 'otf', 'high', 'signature')
  if (startsWith(head, [0, 1, 0, 0]) && head.length >= 12) {
    const tables = head.readUInt16BE(4)
    if (tables > 0 && tables < 64 && /^[A-Za-z0-9\/ ]{4}$/.test(ascii(head, 12, 4))) return det('ttf', 'TrueType font', 'ttf', 'high', 'parse', `${tables} tables`)
  }
  if (ascii(head, 0, 4) === 'OggS') return det('ogg', 'Ogg container', 'ogg', 'high', 'signature')
  if (ascii(head, 0, 3) === 'ID3' || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0 && (head[1] & 0x06) !== 0 && head.length > 4 && ascii(head, 0, 4) !== '\xff\xfe\x00\x00')) {
    if (ascii(head, 0, 3) === 'ID3') return det('mp3', 'MP3 audio (ID3)', 'mp3', 'high', 'signature')
  }
  if (head.length >= 12 && ascii(head, 4, 4) === 'ftyp') return det('mp4', 'MP4/ISO media', 'mp4', 'high', 'signature', ascii(head, 8, 4))

  // ---- текст ----
  return detectText(head)
}

function detectText(head: Buffer): RmDetection {
  let buf = head
  let bom = ''
  if (startsWith(buf, [0xef, 0xbb, 0xbf])) {
    buf = buf.subarray(3)
    bom = 'UTF-8 BOM'
  } else if (startsWith(buf, [0xff, 0xfe]) || startsWith(buf, [0xfe, 0xff])) {
    // UTF-16: проверка простая — каждый второй байт 0 в первых 64 байтах
    let zeros = 0
    for (let i = 3; i < Math.min(buf.length, 64); i += 2) if (buf[i] === 0) zeros++
    if (zeros > 20) return det('text', 'UTF-16 text', 'txt', 'medium', 'heuristic', 'UTF-16 BOM')
  }
  if (!looksLikeText(buf)) return UNKNOWN
  const text = buf.toString('utf8', 0, Math.min(buf.length, 16 * 1024))
  const t = text.trimStart()
  const lower = t.slice(0, 512).toLowerCase()
  const note = bom ? `${bom}` : undefined

  if (lower.startsWith('<?xml')) {
    if (/<svg[\s>]/.test(lower)) return det('svg', 'SVG image', 'svg', 'high', 'parse', note)
    return det('xml', 'XML document', 'xml', 'high', 'parse', note)
  }
  if (lower.startsWith('<svg')) return det('svg', 'SVG image', 'svg', 'high', 'parse', note)
  if (lower.startsWith('<!doctype html') || lower.startsWith('<html') || /<(head|body|div|script|meta|link|title)[\s>]/.test(lower)) {
    return det('html', 'HTML document', 'html', lower.startsWith('<!doctype html') || lower.startsWith('<html') ? 'high' : 'medium', 'parse', note)
  }
  if (t.startsWith('{') || t.startsWith('[')) {
    // JSON подтверждается полным разбором (если файл поместился в окно)
    if (head.length < 64 * 1024) {
      try {
        JSON.parse(text)
        return det('json', 'JSON document', 'json', 'exact', 'parse', note)
      } catch {
        /* не JSON или не весь файл */
      }
    }
    if (/^[{[]\s*(["{[\]}]|\d|true|false|null)/.test(t)) return det('json', 'JSON (prefix only)', 'json', 'medium', 'heuristic', 'full parse pending')
  }
  const score = scoreCode(t)
  if (score.css >= 3 && score.css > score.js) return det('css', 'CSS stylesheet', 'css', score.css >= 5 ? 'medium' : 'low', 'heuristic', note)
  if (score.ts >= 2 && score.js >= 2) return det('typescript', 'TypeScript source', 'ts', 'low', 'heuristic', note)
  if (score.js >= 3) return det('javascript', 'JavaScript source', 'js', score.js >= 6 ? 'medium' : 'low', 'heuristic', note)
  if (/^<\w/.test(t) && /<\/\w+>/.test(t)) return det('xml', 'XML-like markup', 'xml', 'low', 'heuristic', note)
  return det('text', 'Plain text', 'txt', 'medium', 'heuristic', note)
}

/** Грубые признаки CSS / JS / TS в тексте (только для оценки уверенности) */
function scoreCode(t: string): { css: number; js: number; ts: number } {
  const s = t.slice(0, 16 * 1024)
  const count = (re: RegExp): number => (s.match(re) ?? []).length
  const css =
    count(/[.#][\w-]+\s*\{/g) * 2 +
    count(/[\w-]+\s*:\s*[^;{}]+;/g) +
    count(/@(media|import|font-face|keyframes)/g) * 2 -
    count(/\bfunction\b|=>|\bvar\b|\bconst\b|\blet\b/g) * 3
  const js =
    count(/\b(function|const|let|var|return|require|import|export|mp\.events|mp\.gui|document\.|window\.)\b/g) +
    count(/=>/g) +
    count(/\bconsole\.\w+\(/g) +
    count(/;\s*$/gm) / 10 -
    count(/<\/?(div|span|html|body)[\s>]/g) * 3
  const ts = count(/:\s*(string|number|boolean|any|void)\b/g) + count(/\binterface\s+\w+/g) * 2 + count(/\bas\s+\w+/g) / 2
  return { css: Math.max(0, css), js: Math.max(0, js), ts }
}

/** Сжатие, следующее из формата */
export function compressionOf(d: RmDetection): RmCompression {
  switch (d.format) {
    case 'gzip':
      return 'gzip'
    case 'zlib':
      return 'zlib'
    case 'zstd':
      return 'zstd'
    case 'lz4':
      return 'lz4'
    case 'rsc7':
      return 'rsc7-deflate'
    case 'unknown':
      return 'unknown'
    default:
      return 'none'
  }
}

/** Форматы, читаемые как есть (копируются без преобразования) */
export function isReadable(d: RmDetection): boolean {
  return !['unknown', 'gzip', 'zlib', 'zstd', 'lz4'].includes(d.format) && d.confidence !== 'low'
}
