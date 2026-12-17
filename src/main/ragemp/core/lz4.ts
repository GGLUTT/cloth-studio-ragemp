/**
 * LZ4 — блочный формат и формат кадра (LZ4 Frame v1.6.x, магия 0x184D2204), чистая реализация.
 * Спецификация: https://github.com/lz4/lz4/blob/dev/doc/lz4_Frame_format.md
 * Контрольные суммы xxHash32 проверяются (заголовок обязательно, содержимое — если есть).
 * Все размеры ограничены maxOut — защита от «бомб».
 */

const PRIME1 = 0x9e3779b1
const PRIME2 = 0x85ebca77
const PRIME3 = 0xc2b2ae3d
const PRIME4 = 0x27d4eb2f
const PRIME5 = 0x165667b1

const rotl = (x: number, r: number): number => ((x << r) | (x >>> (32 - r))) >>> 0
const mul = (a: number, b: number): number => Math.imul(a, b) >>> 0

/** xxHash32 (seed по умолчанию 0) */
export function xxh32(buf: Uint8Array, seed = 0): number {
  const len = buf.length
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let i = 0
  let h: number
  const round = (acc: number, input: number): number => {
    acc = (acc + mul(input, PRIME2)) >>> 0
    acc = rotl(acc, 13)
    return mul(acc, PRIME1)
  }
  if (len >= 16) {
    let v1 = (seed + PRIME1 + PRIME2) >>> 0
    let v2 = (seed + PRIME2) >>> 0
    let v3 = seed >>> 0
    let v4 = (seed - PRIME1) >>> 0
    const limit = len - 16
    do {
      v1 = round(v1, view.getUint32(i, true))
      v2 = round(v2, view.getUint32(i + 4, true))
      v3 = round(v3, view.getUint32(i + 8, true))
      v4 = round(v4, view.getUint32(i + 12, true))
      i += 16
    } while (i <= limit)
    h = (rotl(v1, 1) + rotl(v2, 7) + rotl(v3, 12) + rotl(v4, 18)) >>> 0
  } else {
    h = (seed + PRIME5) >>> 0
  }
  h = (h + len) >>> 0
  while (i + 4 <= len) {
    h = (h + mul(view.getUint32(i, true), PRIME3)) >>> 0
    h = mul(rotl(h, 17), PRIME4)
    i += 4
  }
  while (i < len) {
    h = (h + mul(buf[i], PRIME5)) >>> 0
    h = mul(rotl(h, 11), PRIME1)
    i++
  }
  h ^= h >>> 15
  h = mul(h, PRIME2)
  h ^= h >>> 13
  h = mul(h, PRIME3)
  h ^= h >>> 16
  return h >>> 0
}

export class Lz4Error extends Error {}

/**
 * Декодирование одного LZ4-блока в dst начиная с dstOff. Возвращает число записанных байт.
 * Совпадения могут ссылаться на данные до dstOff (предыдущие блоки при linked blocks).
 */
export function decodeBlock(src: Uint8Array, dst: Uint8Array, dstOff: number, dstLimit: number): number {
  let s = 0
  let d = dstOff
  const n = src.length
  while (s < n) {
    const token = src[s++]
    let lit = token >>> 4
    if (lit === 15) {
      let b: number
      do {
        if (s >= n) throw new Lz4Error('truncated literal length')
        b = src[s++]
        lit += b
      } while (b === 255)
    }
    if (s + lit > n) throw new Lz4Error('literals exceed block')
    if (d + lit > dstLimit) throw new Lz4Error('output limit exceeded')
    dst.set(src.subarray(s, s + lit), d)
    s += lit
    d += lit
    if (s >= n) break // последняя последовательность — только литералы
    if (s + 2 > n) throw new Lz4Error('truncated offset')
    const offset = src[s] | (src[s + 1] << 8)
    s += 2
    if (offset === 0 || offset > d) throw new Lz4Error('invalid match offset')
    let mlen = (token & 0xf) + 4
    if ((token & 0xf) === 15) {
      let b: number
      do {
        if (s >= n) throw new Lz4Error('truncated match length')
        b = src[s++]
        mlen += b
      } while (b === 255)
    }
    if (d + mlen > dstLimit) throw new Lz4Error('output limit exceeded')
    let from = d - offset
    if (offset >= mlen) {
      dst.copyWithin(d, from, from + mlen)
      d += mlen
    } else {
      for (let k = 0; k < mlen; k++) dst[d++] = dst[from++]
    }
  }
  return d - dstOff
}

export interface Lz4FrameInfo {
  version: number
  blockIndependence: boolean
  blockChecksum: boolean
  contentSize: number | null
  contentChecksum: boolean
  dictId: number | null
  blockMaxSize: number
  headerLength: number
}

export function parseFrameHeader(buf: Uint8Array): Lz4FrameInfo {
  if (buf.length < 7) throw new Lz4Error('frame too short')
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  if (view.getUint32(0, true) !== 0x184d2204) throw new Lz4Error('not an LZ4 frame')
  const flg = buf[4]
  const bd = buf[5]
  const version = flg >>> 6
  if (version !== 1) throw new Lz4Error(`unsupported frame version ${version}`)
  const blockIndependence = !!(flg & 0x20)
  const blockChecksum = !!(flg & 0x10)
  const hasContentSize = !!(flg & 0x08)
  const contentChecksum = !!(flg & 0x04)
  const hasDictId = !!(flg & 0x01)
  const bmax = (bd >>> 4) & 0x7
  if (bmax < 4) throw new Lz4Error('invalid block max size')
  const blockMaxSize = [0, 0, 0, 0, 64 * 1024, 256 * 1024, 1024 * 1024, 4 * 1024 * 1024][bmax]
  let p = 6
  let contentSize: number | null = null
  if (hasContentSize) {
    if (buf.length < p + 8) throw new Lz4Error('truncated content size')
    contentSize = Number(view.getBigUint64(p, true))
    p += 8
  }
  let dictId: number | null = null
  if (hasDictId) {
    if (buf.length < p + 4) throw new Lz4Error('truncated dict id')
    dictId = view.getUint32(p, true)
    p += 4
  }
  if (buf.length < p + 1) throw new Lz4Error('truncated header checksum')
  const hc = buf[p]
  const expect = (xxh32(buf.subarray(4, p)) >>> 8) & 0xff
  if (hc !== expect) throw new Lz4Error('header checksum mismatch')
  return { version, blockIndependence, blockChecksum, contentSize, contentChecksum, dictId, blockMaxSize, headerLength: p + 1 }
}

/**
 * Полная распаковка LZ4-кадра (один кадр, пропускаемые кадры 0x184D2A5X поддерживаются).
 * maxOut — абсолютный предел выхода. Словари (dictId) не поддерживаются — ошибка.
 */
export function decompressFrame(buf: Uint8Array, maxOut: number): { data: Uint8Array; info: Lz4FrameInfo } {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let p = 0
  // пропускаемые кадры
  while (p + 8 <= buf.length && (view.getUint32(p, true) & 0xfffffff0) === 0x184d2a50) {
    const size = view.getUint32(p + 4, true)
    p += 8 + size
  }
  const info = parseFrameHeader(buf.subarray(p))
  if (info.dictId != null) throw new Lz4Error('frame requires external dictionary — not supported')
  if (info.contentSize != null && info.contentSize > maxOut) throw new Lz4Error(`declared content size ${info.contentSize} exceeds limit ${maxOut}`)
  p += info.headerLength
  let cap = info.contentSize != null ? info.contentSize : Math.min(maxOut, Math.max(64 * 1024, buf.length * 4))
  let out = new Uint8Array(cap)
  let d = 0
  const ensure = (need: number): void => {
    if (need <= out.length) return
    if (need > maxOut) throw new Lz4Error('output limit exceeded')
    cap = Math.min(maxOut, Math.max(need, out.length * 2))
    const n = new Uint8Array(cap)
    n.set(out.subarray(0, d))
    out = n
  }
  for (;;) {
    if (p + 4 > buf.length) throw new Lz4Error('truncated block size')
    const bs = view.getUint32(p, true)
    p += 4
    if (bs === 0) break // EndMark
    const uncompressed = !!(bs & 0x80000000)
    const size = bs & 0x7fffffff
    if (size > info.blockMaxSize) throw new Lz4Error('block larger than declared max')
    if (p + size > buf.length) throw new Lz4Error('truncated block')
    const block = buf.subarray(p, p + size)
    p += size
    if (info.blockChecksum) {
      if (p + 4 > buf.length) throw new Lz4Error('truncated block checksum')
      if (view.getUint32(p, true) !== xxh32(block)) throw new Lz4Error('block checksum mismatch')
      p += 4
    }
    if (uncompressed) {
      ensure(d + size)
      out.set(block, d)
      d += size
    } else {
      // один блок даёт не больше blockMaxSize байт; буфер растёт до этой границы, но не дальше maxOut —
      // превышение внутри decodeBlock означает либо ложный contentSize, либо «бомбу»
      const need = Math.min(d + info.blockMaxSize, maxOut)
      if (need > out.length) ensure(need)
      d += decodeBlock(block, out, d, out.length)
    }
  }
  if (info.contentChecksum) {
    if (p + 4 > buf.length) throw new Lz4Error('truncated content checksum')
    if (view.getUint32(p, true) !== xxh32(out.subarray(0, d))) throw new Lz4Error('content checksum mismatch')
    p += 4
  }
  if (info.contentSize != null && info.contentSize !== d) throw new Lz4Error(`content size mismatch: declared ${info.contentSize}, got ${d}`)
  return { data: out.subarray(0, d), info }
}

// ---------- кодирование (для тестов/фикстур; простой жадный компрессор) ----------

export function encodeBlock(src: Uint8Array): Uint8Array {
  const out: number[] = []
  const n = src.length
  const table = new Map<number, number>()
  let anchor = 0
  let i = 0
  const key = (p: number): number => (src[p] | (src[p + 1] << 8) | (src[p + 2] << 16) | (src[p + 3] << 24)) >>> 0
  const emit = (litStart: number, litEnd: number, mlen: number, offset: number): void => {
    const lit = litEnd - litStart
    const tokenLit = lit >= 15 ? 15 : lit
    const tokenMl = mlen >= 4 ? (mlen - 4 >= 15 ? 15 : mlen - 4) : 0
    out.push((tokenLit << 4) | tokenMl)
    if (lit >= 15) {
      let r = lit - 15
      while (r >= 255) {
        out.push(255)
        r -= 255
      }
      out.push(r)
    }
    for (let k = litStart; k < litEnd; k++) out.push(src[k])
    if (mlen >= 4) {
      out.push(offset & 0xff, (offset >>> 8) & 0xff)
      if (mlen - 4 >= 15) {
        let r = mlen - 4 - 15
        while (r >= 255) {
          out.push(255)
          r -= 255
        }
        out.push(r)
      }
    }
  }
  // последние 5 байт — всегда литералы (требование формата), совпадение ≥4 и не ближе 12 к концу
  while (i + 12 <= n) {
    const k = key(i)
    const cand = table.get(k)
    table.set(k, i)
    if (cand != null && i - cand <= 0xffff && key(cand) === k) {
      let mlen = 4
      while (i + mlen < n - 5 && src[cand + mlen] === src[i + mlen]) mlen++
      emit(anchor, i, mlen, i - cand)
      i += mlen
      anchor = i
      continue
    }
    i++
  }
  emit(anchor, n, 0, 0)
  return Uint8Array.from(out)
}

export function compressFrame(src: Uint8Array, opts: { contentSize?: boolean; blockChecksum?: boolean; contentChecksum?: boolean } = {}): Uint8Array {
  const blockMax = 4 * 1024 * 1024
  const parts: number[] = [0x04, 0x22, 0x4d, 0x18]
  const flg = 0x40 | 0x20 | (opts.blockChecksum ? 0x10 : 0) | (opts.contentSize ? 0x08 : 0) | (opts.contentChecksum ? 0x04 : 0)
  const bd = 7 << 4
  const hdr: number[] = [flg, bd]
  if (opts.contentSize) {
    let s = BigInt(src.length)
    for (let k = 0; k < 8; k++) {
      hdr.push(Number(s & 0xffn))
      s >>= 8n
    }
  }
  const hc = (xxh32(Uint8Array.from(hdr)) >>> 8) & 0xff
  parts.push(...hdr, hc)
  for (let off = 0; off < src.length; off += blockMax) {
    const chunk = src.subarray(off, off + blockMax)
    const enc = encodeBlock(chunk)
    const useRaw = enc.length >= chunk.length
    const payload = useRaw ? chunk : enc
    const bs = (payload.length | (useRaw ? 0x80000000 : 0)) >>> 0
    parts.push(bs & 0xff, (bs >>> 8) & 0xff, (bs >>> 16) & 0xff, (bs >>> 24) & 0xff)
    for (let k = 0; k < payload.length; k++) parts.push(payload[k])
    if (opts.blockChecksum) {
      const c = xxh32(payload)
      parts.push(c & 0xff, (c >>> 8) & 0xff, (c >>> 16) & 0xff, (c >>> 24) & 0xff)
    }
  }
  parts.push(0, 0, 0, 0)
  if (opts.contentChecksum) {
    const c = xxh32(src)
    parts.push(c & 0xff, (c >>> 8) & 0xff, (c >>> 16) & 0xff, (c >>> 24) & 0xff)
  }
  return Uint8Array.from(parts)
}
