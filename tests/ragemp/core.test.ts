import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'crypto'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import * as zlib from 'zlib'
import { compressionOf, detectFormat, rsc7SizeFromFlags } from '../../src/main/ragemp/core/detector'
import { entropy, entropyUpperBound, extractStrings, isNearRandom, looksLikeText, readWindow, searchBytes } from '../../src/main/ragemp/core/inspector'
import { compressFrame, decompressFrame, Lz4Error, xxh32 } from '../../src/main/ragemp/core/lz4'
import { decompressBuffer, decompressToFile, DecompressError } from '../../src/main/ragemp/core/compression'
import { looksLikeDlc, readRpfToc, rpfInfo } from '../../src/main/ragemp/core/rpf'
import { CollisionGuard, parseMapping, probeNameDerivation, sanitizeRelative } from '../../src/main/ragemp/core/paths'
import { validateFile, validatePng } from '../../src/main/ragemp/core/validator'
import { DecryptionRegistry } from '../../src/main/ragemp/core/decryption'
import { aesGcm, CSS, gzip, HTML, JS, JSON_DOC, lz4, md5, png, rpf, rsc7, tmp, zlibC, zstd } from './fixtures'

describe('FormatDetector', () => {
  const d = (b: Buffer): ReturnType<typeof detectFormat> => detectFormat(b, b.length)
  it('recognizes images and validates PNG header', () => {
    const p = d(png(8, 3))
    assert.equal(p.format, 'png')
    assert.equal(p.confidence, 'exact')
    assert.equal(p.details, '8×3')
    assert.equal(d(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])).format, 'jpeg')
  })
  it('recognizes compression containers', () => {
    assert.equal(d(gzip(JS)).format, 'gzip')
    assert.equal(d(zlibC(JS)).format, 'zlib')
    assert.equal(d(lz4(JS)).format, 'lz4')
    const z = zstd(JS)
    if (z) assert.equal(d(z).format, 'zstd')
    assert.equal(compressionOf(d(gzip(JS))), 'gzip')
  })
  it('recognizes text formats with honest confidence', () => {
    assert.equal(d(JS).format, 'javascript')
    assert.notEqual(d(JS).confidence, 'exact')
    assert.equal(d(HTML).format, 'html')
    assert.equal(d(CSS).format, 'css')
    assert.equal(d(JSON_DOC).format, 'json')
    assert.equal(d(JSON_DOC).confidence, 'exact')
    assert.equal(d(Buffer.from('<?xml version="1.0"?><a/>')).format, 'xml')
    assert.equal(d(Buffer.from('{"a": 1, "b": "x", "c": [1,2,3]').subarray(0, 20)).format, 'json') // усечённый — prefix only
  })
  it('recognizes GTA containers: RPF7 and RSC7', () => {
    const a = rpf([{ path: 'setup2.xml', data: Buffer.from('<x/>') }])
    const r = d(a)
    assert.equal(r.format, 'rpf')
    assert.equal(r.confidence, 'exact')
    assert.equal(r.meta?.encryption, 'open')
    const s = d(rsc7(13))
    assert.equal(s.format, 'rsc7')
    assert.equal(s.extension, 'ytd')
    assert.equal(s.meta?.systemSize, 512)
    const amb = d(rsc7(165))
    assert.equal(amb.extension, null) // ydr/ydd неоднозначно
    assert.equal(amb.confidence, 'medium')
    assert.equal(rsc7SizeFromFlags(1 << 27), 512)
  })
  it('does not claim anything for random bytes', () => {
    const r = d(randomBytes(4096))
    assert.equal(r.format, 'unknown')
    assert.equal(r.extension, null)
  })
  it('entropy bound depends on sample size', () => {
    assert.ok(entropyUpperBound(100) < 6.5)
    assert.ok(isNearRandom(entropy(randomBytes(246)), 246))
    assert.ok(!isNearRandom(entropy(JS), JS.length))
    assert.ok(entropyUpperBound(65536) > 7.99)
    const e = entropy(randomBytes(65536))
    assert.ok(e > 7.99 && e <= 8)
    assert.ok(entropy(Buffer.alloc(1000, 65)) === 0)
    assert.ok(looksLikeText(JS))
    assert.ok(!looksLikeText(randomBytes(200)))
  })
})

describe('LZ4', () => {
  it('xxh32 matches reference vectors', () => {
    assert.equal(xxh32(Buffer.alloc(0)), 0x02cc5d05)
    assert.equal(xxh32(Buffer.from('a')), 0x550d7456)
    assert.equal(xxh32(Buffer.from('Nobody inspects the spammish repetition')), 0xe2293b2f)
  })
  it('round-trips frames with all checksums', () => {
    const src = Buffer.concat([JS, JS, JS, randomBytes(3000), JS])
    const enc = compressFrame(src, { contentSize: true, blockChecksum: true, contentChecksum: true })
    const out = decompressFrame(enc, 1 << 20)
    assert.ok(Buffer.from(out.data).equals(src))
    assert.equal(out.info.contentSize, src.length)
    const enc2 = compressFrame(src)
    assert.ok(Buffer.from(decompressFrame(enc2, 1 << 20).data).equals(src))
  })
  it('rejects corruption and enforces output limit', () => {
    const src = Buffer.alloc(100_000, 0x41)
    const enc = Buffer.from(compressFrame(src, { contentChecksum: true }))
    enc[enc.length - 10] ^= 0xff
    assert.throws(() => decompressFrame(enc, 1 << 20), Lz4Error)
    const ok = compressFrame(src)
    assert.throws(() => decompressFrame(ok, 50_000), /limit/)
  })
})

describe('CompressionDecoder', () => {
  it('inflates gzip/zlib/lz4 (and zstd where the runtime has it) to a file with .partial handling', async () => {
    const dir = tmp()
    const cases: [string, Buffer][] = [
      ['gzip', gzip(JS)],
      ['zlib', zlibC(JS)],
      ['lz4', lz4(JS)]
    ]
    const z = zstd(JS)
    if (z) cases.push(['zstd', z])
    for (const [algo, data] of cases) {
      const src = join(dir, algo + '.in')
      const dst = join(dir, algo + '.out')
      writeFileSync(src, data)
      const r = await decompressToFile(src, dst, algo as never)
      assert.equal(r.bytes, JS.length)
      assert.ok(readFileSync(dst).equals(JS))
      assert.ok(!existsSync(dst + '.partial'))
    }
  })
  it('refuses decompression bombs and reports corruption', async () => {
    const dir = tmp()
    const bomb = join(dir, 'bomb.gz')
    writeFileSync(bomb, zlib.gzipSync(Buffer.alloc(50 * 1024 * 1024)))
    await assert.rejects(decompressToFile(bomb, join(dir, 'bomb.out'), 'gzip', { maxOut: 1024 * 1024 }), (e: DecompressError) => e.kind === 'limit')
    assert.ok(!existsSync(join(dir, 'bomb.out.partial')))
    const bad = join(dir, 'bad.gz')
    const g = gzip(JS)
    g[g.length - 3] ^= 0x55
    writeFileSync(bad, g)
    await assert.rejects(decompressToFile(bad, join(dir, 'bad.out'), 'gzip'), (e: DecompressError) => e.kind === 'corrupt')
    assert.throws(() => decompressBuffer(randomBytes(64), 'zlib'))
  })
})

describe('RpfReader', () => {
  it('parses an OPEN table with nested directories', () => {
    const dir = tmp()
    const file = join(dir, 'pack')
    writeFileSync(
      file,
      rpf([
        { path: 'setup2.xml', data: Buffer.from('<SetupData/>') },
        { path: 'content.xml', data: Buffer.from('<CDataFileMgr__ContentsOfDataFileXml/>') },
        { path: 'x64/models/jbib_000_u.ydd', data: randomBytes(2000) },
        { path: 'x64/models/jbib_diff_000_a_uni.ytd', data: randomBytes(700) }
      ])
    )
    const toc = readRpfToc(file)
    assert.equal(toc.encryption, 'open')
    const paths = toc.entries.map((e) => e.path)
    assert.deepEqual(paths, ['content.xml', 'setup2.xml', 'x64', 'x64/models', 'x64/models/jbib_000_u.ydd', 'x64/models/jbib_diff_000_a_uni.ytd'])
    assert.equal(toc.entries.find((e) => e.name === 'jbib_000_u.ydd')?.size, 2000)
    assert.ok(looksLikeDlc(toc))
    const info = rpfInfo(file)
    assert.equal(info.files, 4)
    assert.equal(info.dirs, 2)
  })
  it('reads only the header for NG-encrypted tables and rejects bogus headers', () => {
    const dir = tmp()
    const ng = join(dir, 'ng')
    writeFileSync(ng, rpf([{ path: 'a.bin', data: randomBytes(10) }], 'ng'))
    const toc = readRpfToc(ng)
    assert.equal(toc.encryption, 'ng')
    assert.equal(toc.entries.length, 0)
    const bogus = join(dir, 'bogus')
    const h = Buffer.alloc(64)
    h.writeUInt32LE(0x37465052, 0)
    h.writeUInt32LE(999999, 4) // записей больше, чем влезает
    writeFileSync(bogus, h)
    assert.throws(() => readRpfToc(bogus), /exceeds file size/)
    assert.ok(rpfInfo(bogus).error)
  })
})

describe('PathReconstructor', () => {
  it('sanitizes paths against traversal and reserved names', () => {
    assert.equal(sanitizeRelative('client_packages/../../../etc/passwd'), null)
    assert.equal(sanitizeRelative('C:\\x\\y.js'), 'x/y.js')
    assert.equal(sanitizeRelative('/abs/path.js'), 'abs/path.js')
    assert.equal(sanitizeRelative('dir/CON.js'), 'dir/_CON.js')
    assert.equal(sanitizeRelative('a/b:c?.js'), 'a/b_c_.js')
    assert.equal(sanitizeRelative('   '), null)
  })
  it('parses several mapping shapes and rejects bad entries', () => {
    const flat = parseMapping(JSON.stringify({ abc: 'index.js', ['a'.repeat(64)]: 'ui/phone.html', bad: '../x' }))
    assert.equal(flat.byCacheName.get('abc'), 'index.js')
    assert.equal(flat.bySha256.get('a'.repeat(64)), 'ui/phone.html')
    assert.equal(flat.errors.length, 1)
    const list = parseMapping(JSON.stringify({ files: [{ cacheName: 'X1', path: 'a.js' }, { sha256: 'b'.repeat(64), relativePath: 'b.css' }] }))
    assert.equal(list.byCacheName.get('x1'), 'a.js')
    assert.equal(list.bySha256.get('b'.repeat(64)), 'b.css')
    assert.equal(list.keyManifest, null)
    const keyed = parseMapping(JSON.stringify({ keys: { k: '00' }, files: [{ cacheName: 'c', algorithm: 'aes-256-gcm', keyId: 'k', iv: '00' }] }))
    assert.equal(keyed.keyManifest?.files?.length, 1)
    assert.ok(parseMapping('not json').errors.length)
  })
  it('collision guard keeps identical content, renames different content', () => {
    const g = new CollisionGuard()
    assert.equal(g.claim('a/b.js', 'h1').path, 'a/b.js')
    assert.equal(g.claim('a/b.js', 'h1').path, 'a/b.js')
    const alt = g.claim('a/b.js', 'h2deadbeef')
    assert.equal(alt.path, 'a/b~h2deadbe.js')
    assert.ok(alt.renamed)
  })
  it('name derivation probe only reports real matches', () => {
    const rels = ['index.js', 'phone/ui.html']
    const names = new Set([md5('phone/ui.html'), md5('index.js'), 'ffff'])
    const p = probeNameDerivation(rels, names)
    assert.equal(p?.variant, 'md5(path/)')
    assert.equal(p?.matches, 2)
    assert.equal(probeNameDerivation(rels, new Set(['zzz'])), null)
  })
})

describe('IntegrityValidator', () => {
  it('detects PNG CRC corruption and validates written files', async () => {
    const dir = tmp()
    const good = join(dir, 'g.png')
    writeFileSync(good, png())
    assert.equal(validatePng(good), null)
    const bad = join(dir, 'b.png')
    const b = png()
    b[40] ^= 1
    writeFileSync(bad, b)
    assert.match(validatePng(bad)!, /CRC/)
    const v = await validateFile(bad, detectFormat(b, b.length))
    assert.equal(v.ok, false)
    const v2 = await validateFile(good, detectFormat(png(), png().length))
    assert.ok(v2.ok && v2.checks.some((c) => /CRC/.test(c)))
  })
})

describe('DecryptionRegistry', () => {
  it('decrypts AES-256-GCM from a manifest and rejects wrong keys', () => {
    const key = randomBytes(32)
    const { data, iv } = aesGcm(JS, key)
    const reg = new DecryptionRegistry()
    reg.loadManifest({ keys: { main: key.toString('hex') }, files: [{ cacheName: 'f1', algorithm: 'aes-256-gcm', keyId: 'main', iv }] })
    const e = reg.entryFor('F1', null)!
    assert.ok(reg.decrypt(data, e).data.equals(JS))
    const wrong = new DecryptionRegistry()
    wrong.loadManifest({ keys: { main: randomBytes(32).toString('hex') }, files: [{ cacheName: 'f1', algorithm: 'aes-256-gcm', keyId: 'main', iv }] })
    assert.throws(() => wrong.decrypt(data, wrong.entryFor('f1', null)!), /auth|Unsupported state/)
    const noKey = new DecryptionRegistry()
    noKey.loadManifest({ files: [{ cacheName: 'f1', algorithm: 'aes-256-gcm', keyId: 'missing', iv }] })
    assert.throws(() => noKey.decrypt(data, noKey.entryFor('f1', null)!), /not found/)
  })
  it('never decrypts RAGE MP 1.1 content', () => {
    const reg = new DecryptionRegistry()
    reg.loadManifest({ files: [{ cacheName: 'x', algorithm: 'ragemp-1.1' }] })
    assert.throws(() => reg.decrypt(randomBytes(10), reg.entryFor('x', null)!), /No authorized decoder/)
    const info = reg.list().find((p) => p.id === 'ragemp-1.1')!
    assert.equal(info.available, false)
  })
})

describe('BinaryInspector', () => {
  it('reads windows, strings and searches bytes across chunk boundaries', async () => {
    const dir = tmp()
    const file = join(dir, 'bin')
    const buf = Buffer.concat([Buffer.alloc(100, 0x01), Buffer.from('hello_world_string'), Buffer.alloc(50, 0x02), Buffer.from('n\0e\0e\0d\0l\0e\0'), Buffer.alloc(10, 0x03)])
    writeFileSync(file, buf)
    const w = readWindow(file, 100, 5)
    assert.equal(w.hex, Buffer.from('hello').toString('hex'))
    const s = await extractStrings(file, 6, 10)
    assert.ok(s.some((h) => h.text === 'hello_world_string' && h.offset === 100))
    assert.ok(s.some((h) => h.text === 'needle' && h.encoding === 'utf16le'))
    const hits = await searchBytes(file, Buffer.from('world'), 10)
    assert.equal(hits[0].offset, 106)
  })
})
