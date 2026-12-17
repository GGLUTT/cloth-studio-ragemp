import { closeSync, createReadStream, openSync, readSync, statSync } from 'fs'
import type { RmHexWindow, RmSearchHit, RmStringHit } from '@shared/ragemp'
import { MAX_HEX_WINDOW, MAX_SEARCH_BYTES, STREAM_CHUNK } from './constants'

/**
 * BinaryInspector — только чтение: энтропия, печатные байты, окна hex, поиск строк и байтовых
 * последовательностей потоком (файл целиком в память не поднимается).
 */

/** Энтропия Шеннона, бит/байт (0..8) */
export function entropy(buf: Uint8Array): number {
  if (buf.length === 0) return 0
  const counts = new Uint32Array(256)
  for (let i = 0; i < buf.length; i++) counts[buf[i]]++
  let e = 0
  const n = buf.length
  for (let i = 0; i < 256; i++) {
    const c = counts[i]
    if (c) {
      const p = c / n
      e -= p * Math.log2(p)
    }
  }
  return e
}

/**
 * Ожидаемая энтропия равномерно случайных байт для выборки длины n (бит/байт).
 * Для коротких выборок она заметно ниже 8 (256 бакетов не заполняются), поэтому «высокая энтропия»
 * сравнивается с этой границей, а не с 8. До 1024 байт — таблица, измеренная на случайных данных
 * (среднее по 200 выборкам), дальше — поправка Миллера–Мэдоу: 8 − (m−1)/(2·n·ln2), m = 256·(1−(255/256)^n).
 */
export function entropyUpperBound(n: number): number {
  if (n <= 1) return 0
  if (n < 1024) {
    const table: [number, number][] = [
      [1, 0], [2, 1], [4, 2], [8, 2.9], [16, 3.8], [32, 4.75], [64, 5.77], [128, 6.56], [256, 7.18], [512, 7.59], [1024, 7.81]
    ]
    const x = Math.log2(n)
    for (let i = 1; i < table.length; i++) {
      const [n1, e1] = table[i]
      if (n <= n1) {
        const [n0, e0] = table[i - 1]
        const x0 = Math.log2(n0)
        const x1 = Math.log2(n1)
        return e0 + ((e1 - e0) * (x - x0)) / (x1 - x0)
      }
    }
  }
  const m = 256 * (1 - Math.pow(255 / 256, n))
  return Math.max(0, 8 - (m - 1) / (2 * n * Math.LN2))
}

/**
 * «Статистически похоже на случайные байты»: энтропия не ниже границы минус допуск.
 * Допуск растёт для коротких выборок (разброс больше): 0.05 + 0.4·(8 − граница).
 */
export function isNearRandom(ent: number, sampleLength: number): boolean {
  if (sampleLength < 64) return false
  const bound = entropyUpperBound(sampleLength)
  return ent >= bound - (0.05 + 0.4 * (8 - bound))
}

/** Доля байт, похожих на текст (ASCII печатные, табуляция, перевод строки, UTF-8 продолжение) */
export function printableRatio(buf: Uint8Array): number {
  if (buf.length === 0) return 0
  let ok = 0
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i]
    if ((b >= 0x20 && b < 0x7f) || b === 0x09 || b === 0x0a || b === 0x0d || b >= 0x80) ok++
  }
  return ok / buf.length
}

/** Похоже ли на текст UTF-8: нет NUL, мало управляющих, корректные последовательности */
export function looksLikeText(buf: Uint8Array): boolean {
  if (buf.length === 0) return false
  let control = 0
  let i = 0
  const n = buf.length
  while (i < n) {
    const b = buf[i]
    if (b === 0) return false
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d && b !== 0x0c) control++
    if (b < 0x80) {
      i++
      continue
    }
    // UTF-8: 110xxxxx 10xxxxxx | 1110xxxx 10.. 10.. | 11110xxx 10.. 10.. 10..
    const len = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 0
    if (len === 0) return false
    if (i + len > n) break // обрезано на границе окна — не считаем ошибкой
    for (let k = 1; k < len; k++) if ((buf[i + k] & 0xc0) !== 0x80) return false
    i += len
  }
  return control / n < 0.01
}

export function readHead(path: string, bytes: number): Buffer {
  const fd = openSync(path, 'r')
  try {
    const size = statSync(path).size
    const buf = Buffer.alloc(Math.min(bytes, size))
    if (buf.length === 0) return buf
    const n = readSync(fd, buf, 0, buf.length, 0)
    return n === buf.length ? buf : buf.subarray(0, n)
  } finally {
    closeSync(fd)
  }
}

export function readWindow(path: string, offset: number, length: number): RmHexWindow {
  const total = statSync(path).size
  const off = Math.max(0, Math.min(offset, total))
  const len = Math.max(0, Math.min(length, MAX_HEX_WINDOW, total - off))
  const buf = Buffer.alloc(len)
  const fd = openSync(path, 'r')
  try {
    const n = len ? readSync(fd, buf, 0, len, off) : 0
    return { offset: off, length: n, total, hex: buf.subarray(0, n).toString('hex') }
  } finally {
    closeSync(fd)
  }
}

/** Читаемые строки (ASCII и UTF-16LE) потоком, не более limit штук и maxBytes просмотренных байт */
export function extractStrings(path: string, minLen: number, limit: number, maxBytes = MAX_SEARCH_BYTES): Promise<RmStringHit[]> {
  return new Promise((resolve, reject) => {
    const hits: RmStringHit[] = []
    let pos = 0
    let asciiStart = -1
    let ascii: number[] = []
    let wideStart = -1
    let wide: number[] = []
    let wideExpectLow = true
    const flushAscii = (): void => {
      if (ascii.length >= minLen && hits.length < limit) hits.push({ offset: asciiStart, text: String.fromCharCode(...ascii), encoding: 'ascii' })
      ascii = []
      asciiStart = -1
    }
    const flushWide = (): void => {
      if (wide.length >= minLen && hits.length < limit) hits.push({ offset: wideStart, text: String.fromCharCode(...wide), encoding: 'utf16le' })
      wide = []
      wideStart = -1
      wideExpectLow = true
    }
    const rs = createReadStream(path, { highWaterMark: STREAM_CHUNK, end: Math.max(0, maxBytes - 1) })
    rs.on('data', (chunk: Buffer | string) => {
      const c = chunk as Buffer
      for (let i = 0; i < c.length; i++) {
        const b = c[i]
        const printable = b >= 0x20 && b < 0x7f
        if (printable) {
          if (asciiStart < 0) asciiStart = pos + i
          if (ascii.length < 4096) ascii.push(b)
        } else if (asciiStart >= 0) flushAscii()
        // UTF-16LE: печатный байт, затем 0
        if (wideExpectLow) {
          if (printable) {
            if (wideStart < 0) wideStart = pos + i
            wide.push(b)
            wideExpectLow = false
          } else if (wideStart >= 0) flushWide()
        } else {
          if (b === 0) wideExpectLow = true
          else {
            wide.pop()
            flushWide()
            if (printable) {
              wideStart = pos + i
              wide.push(b)
              wideExpectLow = false
            }
          }
        }
      }
      pos += c.length
      if (hits.length >= limit) rs.destroy()
    })
    rs.on('close', () => {
      flushAscii()
      flushWide()
      resolve(hits.slice(0, limit))
    })
    rs.on('error', reject)
  })
}

/** Поиск байтовой последовательности потоком с перекрытием на границах чанков */
export function searchBytes(path: string, needle: Buffer, limit: number, maxBytes = MAX_SEARCH_BYTES): Promise<RmSearchHit[]> {
  return new Promise((resolve, reject) => {
    if (needle.length === 0) return resolve([])
    const hits: RmSearchHit[] = []
    let carry = Buffer.alloc(0)
    let base = 0
    const rs = createReadStream(path, { highWaterMark: STREAM_CHUNK, end: Math.max(0, maxBytes - 1) })
    rs.on('data', (chunk: Buffer | string) => {
      const buf = carry.length ? Buffer.concat([carry, chunk as Buffer]) : (chunk as Buffer)
      let idx = buf.indexOf(needle)
      while (idx >= 0 && hits.length < limit) {
        hits.push({ offset: base + idx, context: buf.subarray(idx, idx + 16).toString('hex') })
        idx = buf.indexOf(needle, idx + 1)
      }
      const keep = Math.min(buf.length, needle.length - 1)
      carry = Buffer.from(buf.subarray(buf.length - keep))
      base += buf.length - keep
      if (hits.length >= limit) rs.destroy()
    })
    rs.on('close', () => resolve(hits))
    rs.on('error', reject)
  })
}

export function hexDump(buf: Uint8Array, baseOffset = 0, width = 16): string {
  const lines: string[] = []
  for (let i = 0; i < buf.length; i += width) {
    const row = buf.subarray(i, i + width)
    const hex = [...row].map((b) => b.toString(16).padStart(2, '0')).join(' ')
    const asc = [...row].map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join('')
    lines.push(`${(baseOffset + i).toString(16).padStart(8, '0')}  ${hex.padEnd(width * 3 - 1)}  ${asc}`)
  }
  return lines.join('\n')
}
