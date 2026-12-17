import { createReadStream, createWriteStream, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { pipeline } from 'stream/promises'
import { Transform } from 'stream'
import * as zlib from 'zlib'
import type { RmCompression } from '@shared/ragemp'
import { MAX_DECOMPRESSED_BYTES, MAX_DECOMPRESS_RATIO, MAX_IN_MEMORY_BYTES, STREAM_CHUNK } from './constants'
import { decompressFrame, Lz4Error } from './lz4'

/**
 * CompressionDecoder — распаковка только когда формат установлен (сигнатурой или манифестом).
 * Потоковая запись в <dst>.partial с ограничением объёма и отношения; незавершённый файл удаляется.
 */

export class DecompressError extends Error {
  constructor(
    message: string,
    public readonly kind: 'limit' | 'corrupt' | 'unsupported' | 'cancelled'
  ) {
    super(message)
  }
}

export interface DecompressOptions {
  maxOut?: number
  maxRatio?: number
  isCancelled?(): boolean
  onProgress?(doneIn: number, totalIn: number): void
}

const zstdDecompressStream = (zlib as unknown as { createZstdDecompress?: () => Transform }).createZstdDecompress

export function zstdAvailable(): boolean {
  return typeof zstdDecompressStream === 'function'
}

export const SUPPORTED_DECOMPRESSION: RmCompression[] = ['gzip', 'zlib', 'deflate', 'rsc7-deflate', 'lz4', ...(zstdAvailable() ? (['zstd'] as RmCompression[]) : [])]

/** Ограничитель: считает байты, прерывает при превышении лимита или отмене */
function limiter(maxOut: number, isCancelled?: () => boolean): Transform & { written: number } {
  const t = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      if (isCancelled?.()) return cb(new DecompressError('cancelled', 'cancelled'))
      t.written += chunk.length
      if (t.written > maxOut) return cb(new DecompressError(`decompressed output exceeds limit ${maxOut} bytes`, 'limit'))
      cb(null, chunk)
    }
  }) as Transform & { written: number }
  t.written = 0
  return t
}

/**
 * Распаковать src → dst (через .partial). Возвращает размер результата.
 * rsc7-deflate: пропускает 16-байтный заголовок RSC7 и инфлейтит raw deflate.
 */
export async function decompressToFile(src: string, dst: string, algo: RmCompression, o: DecompressOptions = {}): Promise<{ bytes: number }> {
  const srcSize = statSync(src).size
  const maxOut = Math.min(o.maxOut ?? MAX_DECOMPRESSED_BYTES, Math.max(1024 * 1024, srcSize * (o.maxRatio ?? MAX_DECOMPRESS_RATIO)))
  const partial = dst + '.partial'
  try {
    if (algo === 'lz4' || algo === 'zstd') {
      // кадровые форматы без надёжного потокового декодера в рантайме — целиком в памяти с жёстким лимитом
      if (srcSize > MAX_IN_MEMORY_BYTES) throw new DecompressError(`${algo}: file larger than in-memory limit (${MAX_IN_MEMORY_BYTES} bytes)`, 'limit')
      const input = readFileSync(src)
      let out: Uint8Array
      if (algo === 'lz4') {
        try {
          out = decompressFrame(input, maxOut).data
        } catch (e) {
          if (e instanceof Lz4Error) throw new DecompressError(`lz4: ${e.message}`, /limit/.test(e.message) ? 'limit' : 'corrupt')
          throw e
        }
      } else {
        const z = zlib as unknown as { zstdDecompressSync?: (b: Buffer, o: { maxOutputLength: number }) => Buffer }
        if (typeof z.zstdDecompressSync !== 'function') throw new DecompressError('zstd is not available in this runtime (Node < 22.15)', 'unsupported')
        try {
          out = z.zstdDecompressSync(input, { maxOutputLength: maxOut })
        } catch (e) {
          const msg = (e as Error).message
          throw new DecompressError(`zstd: ${msg}`, /ERR_BUFFER_TOO_LARGE|maxOutputLength/.test(msg) ? 'limit' : 'corrupt')
        }
      }
      if (o.isCancelled?.()) throw new DecompressError('cancelled', 'cancelled')
      writeFileSync(partial, out)
      o.onProgress?.(srcSize, srcSize)
    } else {
      const inflater =
        algo === 'gzip' ? zlib.createGunzip() : algo === 'zlib' ? zlib.createInflate() : algo === 'deflate' || algo === 'rsc7-deflate' ? zlib.createInflateRaw() : null
      if (!inflater) throw new DecompressError(`unsupported compression: ${algo}`, 'unsupported')
      const lim = limiter(maxOut, o.isCancelled)
      let doneIn = 0
      const progress = new Transform({
        transform(chunk: Buffer, _e, cb) {
          doneIn += chunk.length
          o.onProgress?.(doneIn, srcSize)
          cb(null, chunk)
        }
      })
      const rs = createReadStream(src, { highWaterMark: STREAM_CHUNK, start: algo === 'rsc7-deflate' ? 16 : 0 })
      try {
        await pipeline(rs, progress, inflater, lim, createWriteStream(partial))
      } catch (e) {
        if (e instanceof DecompressError) throw e
        throw new DecompressError(`${algo}: ${(e as Error).message}`, 'corrupt')
      }
    }
    const bytes = statSync(partial).size
    rmSync(dst, { force: true })
    renameSync(partial, dst)
    return { bytes }
  } catch (e) {
    rmSync(partial, { force: true })
    throw e
  }
}

/** Распаковка в память (малые файлы — для проверки/превью). Лимит жёсткий. */
export function decompressBuffer(buf: Buffer, algo: RmCompression, maxOut = 64 * 1024 * 1024): Buffer {
  switch (algo) {
    case 'gzip':
      return zlib.gunzipSync(buf, { maxOutputLength: maxOut })
    case 'zlib':
      return zlib.inflateSync(buf, { maxOutputLength: maxOut })
    case 'deflate':
      return zlib.inflateRawSync(buf, { maxOutputLength: maxOut })
    case 'rsc7-deflate':
      return zlib.inflateRawSync(buf.subarray(16), { maxOutputLength: maxOut })
    case 'lz4':
      return Buffer.from(decompressFrame(buf, maxOut).data)
    case 'zstd': {
      const z = zlib as unknown as { zstdDecompressSync?: (b: Buffer, o: { maxOutputLength: number }) => Buffer }
      if (typeof z.zstdDecompressSync !== 'function') throw new DecompressError('zstd is not available in this runtime', 'unsupported')
      return z.zstdDecompressSync(buf, { maxOutputLength: maxOut })
    }
    default:
      throw new DecompressError(`unsupported compression: ${algo}`, 'unsupported')
  }
}
