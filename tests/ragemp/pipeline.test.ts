import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { RmFile } from '@shared/ragemp'
import { scanCache } from '../../src/main/ragemp/core/scanner'
import { recoverFiles } from '../../src/main/ragemp/core/engine'
import { buildDisableList, buildServerProject, disableListPreview, disableListWrite, exportSource } from '../../src/main/ragemp/core/serverProject'
import { ExportManager } from '../../src/main/ragemp/core/exporter'
import { aesGcm, cacheDir, CSS, gzip, HTML, JS, JSON_DOC, lz4, md5, png, rpf, rsc7, sha256, tmp } from './fixtures'

const byName = (files: RmFile[], name: string): RmFile => {
  const f = files.find((x) => x.cacheName === name)
  assert.ok(f, `file ${name} in scan`)
  return f
}

describe('CacheScanner + CacheRecoveryEngine (end-to-end on synthetic cache)', () => {
  const key = randomBytes(32)
  const enc = aesGcm(JS, key)
  const encNoKey = aesGcm(HTML, randomBytes(32))
  const badGz = gzip(CSS)
  badGz[badGz.length - 2] ^= 0x7f
  const zlibLike = Buffer.concat([Buffer.from([0x78, 0x9c]), randomBytes(500)])
  const entries: Record<string, Buffer> = {
    [md5('index.js')]: JS,
    [md5('phone/ui.html')]: HTML,
    [md5('css')]: gzip(CSS),
    [md5('json')]: lz4(JSON_DOC),
    [md5('png')]: png(16, 16),
    [md5('pack')]: rpf([{ path: 'setup2.xml', data: Buffer.from('<SetupData/>') }, { path: 'x64/models/a.ydd', data: randomBytes(900) }]),
    [md5('ytd')]: rsc7(13),
    [md5('ydd')]: rsc7(165),
    [md5('enc')]: enc.data,
    [md5('enc-nokey')]: encNoKey.data,
    [md5('opaque')]: randomBytes(20000),
    [md5('badgz')]: badGz,
    [md5('zlibfake')]: zlibLike,
    [md5('big')]: randomBytes(8 * 1024 * 1024),
    [md5('dup')]: JS,
    [md5('empty')]: Buffer.alloc(0)
  }
  const { root, server } = cacheDir(entries)
  const indexFile = join(tmp('rm-idx-'), 'idx.json')

  it('scans, classifies and hashes everything incrementally', async () => {
    const phases: string[] = []
    let batches = 0
    const r = await scanCache({ root, indexFile, onProgress: (b, phase) => (phases.push(phase), (batches += b.length ? 1 : 0)) })
    assert.equal(r.partial, false)
    assert.ok(r.looksLikeRageCache)
    assert.equal(r.files.length, Object.keys(entries).length + 1)
    assert.ok(phases.includes('inspecting') && phases.includes('hashing') && phases.includes('done'))
    assert.ok(batches >= 2)
    assert.ok(r.files.every((f) => f.sha256))
    const js = byName(r.files, md5('index.js'))
    assert.equal(js.detection.format, 'javascript')
    assert.equal(js.status, 'recognized')
    assert.equal(byName(r.files, md5('opaque')).status, 'encrypted-key-required')
    assert.equal(byName(r.files, md5('opaque')).encryption, 'suspected')
    assert.equal(byName(r.files, md5('enc')).status, 'encrypted-key-required') // до манифеста — просто непрозрачный
    assert.equal(byName(r.files, '.storage').status, 'sensitive-skipped')
    assert.equal(byName(r.files, md5('pack')).detection.format, 'rpf')
    assert.equal(byName(r.files, md5('empty')).detection.format, 'unknown')
    assert.equal(r.stats.totalFiles, r.files.length)
    assert.equal(r.stats.encryptedSuspected, r.files.filter((f) => f.encryption === 'suspected').length)
    // повторный скан берёт хэши из индекса
    const r2 = await scanCache({ root, indexFile })
    assert.equal(r2.reused, r.files.length)
  })

  it('supports cancellation mid-scan', async () => {
    let calls = 0
    const r = await scanCache({ root, rehash: true, isCancelled: () => ++calls > 3 })
    assert.equal(r.partial, true)
  })

  it('recovers only what is verifiable, with honest statuses', async () => {
    const scan = await scanCache({ root, indexFile })
    const out = tmp('rm-out-')
    const manifest = join(tmp('rm-map-'), 'map.json')
    writeFileSync(
      manifest,
      JSON.stringify({
        keys: { main: key.toString('hex') },
        files: [
          { cacheName: md5('index.js'), path: 'index.js' },
          { cacheName: md5('phone/ui.html'), path: 'ui/phone/ui.html' },
          { cacheName: md5('enc'), algorithm: 'aes-256-gcm', keyId: 'main', iv: enc.iv, path: 'secret/decoded.js' },
          { cacheName: md5('enc-nokey'), algorithm: 'aes-256-gcm', keyId: 'missing', iv: encNoKey.iv },
          { cacheName: md5('dup'), path: 'index.js' }, // другой файл, тот же путь и тот же контент → без переименования
          { cacheName: md5('png'), path: '../../escape.png' } // отклоняется
        ]
      })
    )
    const files: RmFile[] = []
    const r = await recoverFiles({ cacheRoot: root, files: scan.files, outputDir: out, mappingFiles: [manifest], onFile: (f) => files.push(f) })
    const st = (n: string): RmFile => byName(scan.files, n)
    assert.equal(st(md5('index.js')).status, 'already-readable')
    assert.equal(st(md5('index.js')).outputPath, join(out, 'client', 'index.js'))
    assert.ok(st(md5('index.js')).verified)
    assert.equal(st(md5('phone/ui.html')).status, 'already-readable')
    assert.equal(st(md5('phone/ui.html')).category, 'cef')
    assert.ok(existsSync(join(out, 'cef', 'ui', 'phone', 'ui.html')))
    assert.equal(st(md5('css')).status, 'decompressed')
    assert.equal(st(md5('css')).detection.format, 'css')
    assert.ok(readFileSync(st(md5('css')).outputPath!).equals(CSS))
    assert.equal(st(md5('json')).status, 'decompressed')
    assert.equal(st(md5('json')).recoveryMethod, 'lz4-inflate')
    assert.equal(st(md5('png')).status, 'already-readable')
    assert.ok(st(md5('png')).outputPath!.includes('unmapped')) // путь из манифеста отклонён — остаётся имя кэша
    assert.equal(st(md5('pack')).status, 'already-readable')
    assert.ok(st(md5('pack')).outputPath!.endsWith(join('dlc', 'unmapped', md5('pack'), 'dlc.rpf')))
    assert.equal(st(md5('ytd')).status, 'already-readable')
    assert.ok(st(md5('ytd')).outputPath!.endsWith('.ytd'))
    assert.ok(st(md5('ydd')).outputPath!.endsWith('.rsc7'))
    assert.equal(st(md5('enc')).status, 'decoded')
    assert.ok(readFileSync(st(md5('enc')).outputPath!).equals(JS))
    assert.equal(st(md5('enc')).encryption, 'confirmed')
    assert.equal(st(md5('enc-nokey')).status, 'encrypted-key-required')
    assert.equal(st(md5('enc-nokey')).outputPath, null)
    assert.equal(st(md5('opaque')).status, 'encrypted-key-required')
    assert.equal(st(md5('opaque')).outputPath, null)
    assert.equal(st(md5('badgz')).status, 'corrupted')
    assert.equal(st(md5('zlibfake')).status, 'unsupported-format')
    assert.equal(st(md5('big')).outputPath, null)
    assert.equal(st('.storage').status, 'sensitive-skipped')
    assert.equal(st(md5('dup')).outputPath, join(out, 'client', 'index.js'))
    assert.equal(r.written, 10)
    assert.ok(r.failed === 0, `failed: ${scan.files.filter((f) => f.status === 'corrupted').map((f) => f.statusDetail)}`)
    assert.ok(existsSync(r.manifestPath))
    const m = JSON.parse(readFileSync(r.manifestPath, 'utf8'))
    assert.equal(m.files.length, scan.files.length)
    assert.ok(m.files.find((f: { cacheName: string }) => f.cacheName === md5('opaque')).verified === false)
    assert.ok(!existsSync(join(out, 'unknown')))
    assert.ok(!existsSync(join(out, '.tmp')))
    assert.ok(!readdirSync(out, { recursive: true }).some((f) => String(f).endsWith('.partial')))
    assert.ok(files.length === scan.files.length)
  })

  it('renames on content collision and copies unknown files only when asked', async () => {
    const scan = await scanCache({ root, indexFile })
    const out = tmp('rm-out2-')
    const manifest = join(tmp('rm-map2-'), 'map.json')
    writeFileSync(manifest, JSON.stringify({ [md5('index.js')]: 'same.js', [md5('json')]: 'same.js' }))
    await recoverFiles({ cacheRoot: root, files: scan.files, outputDir: out, mappingFiles: [manifest], includeUnknown: true })
    const names = readdirSync(join(out, 'client'))
    assert.ok(names.includes('same.js'))
    assert.ok(names.some((n) => /^same~[0-9a-f]{8}\.js$/.test(n)))
    assert.ok(existsSync(join(out, 'unknown', md5('opaque'))))
    const opaque = byName(scan.files, md5('opaque'))
    assert.equal(opaque.status, 'encrypted-key-required') // копия не меняет статус
    assert.equal(opaque.verified, false)
  })

  it('cleans up partial output when cancelled', async () => {
    const scan = await scanCache({ root, indexFile })
    const out = tmp('rm-out3-')
    let n = 0
    await assert.rejects(recoverFiles({ cacheRoot: root, files: scan.files, outputDir: out, isCancelled: () => ++n > 40 }), /cancelled/)
    assert.ok(!readdirSync(out, { recursive: true }).some((f) => String(f).endsWith('.partial')))
    assert.ok(!existsSync(join(out, '.tmp')))
  })

  it('recovers originals from an authorized server source without decrypting the cache', async () => {
    // сервер: client_packages с index.js и cef/ui.html; в кэше имя index.js = md5(path), содержимое непрозрачно
    const srv = tmp('rm-srv-')
    const cp = join(srv, 'server-files', 'client_packages')
    mkdirSync(join(cp, 'phone'), { recursive: true })
    mkdirSync(join(cp, 'game_resources', 'dlcpacks', 'mypack'), { recursive: true })
    writeFileSync(join(cp, 'index.js'), JS)
    writeFileSync(join(cp, 'phone', 'ui.html'), HTML)
    writeFileSync(join(cp, 'game_resources', 'dlcpacks', 'mypack', 'dlc.rpf'), rpf([{ path: 'setup2.xml', data: Buffer.from('<x/>') }]))
    writeFileSync(join(srv, 'server-files', 'conf.json'), '{}')
    const scan = await scanCache({ root, indexFile })
    const project = await buildServerProject(srv, scan.files)
    assert.equal(project.clientPackagesDir, cp)
    assert.ok(project.confPath)
    assert.ok(project.hasDlcpacks)
    assert.equal(project.nameProbe?.variant, 'md5(path/)')
    assert.equal(project.nameProbe?.matches, 2)
    const idx = project.files.find((f) => f.relativePath === 'index.js')!
    assert.equal(idx.cacheMatch, md5('index.js')) // контент совпал (нешифрованная копия)
    assert.equal(idx.nameMatch, md5('index.js'))
    const out = tmp('rm-out4-')
    const sourceIndex = new Map(project.files.map((f) => [f.relativePath, { absPath: f.absPath, sha256: f.sha256, relativePath: f.relativePath }]))
    await recoverFiles({ cacheRoot: root, files: [byName(scan.files, md5('index.js')), byName(scan.files, md5('opaque'))], outputDir: out, sourceIndex })
    const js = byName(scan.files, md5('index.js'))
    assert.equal(js.status, 'recovered-from-source')
    assert.equal(js.originalPath, 'index.js')
    assert.ok(['source-match', 'name-probe'].includes(js.pathSource!))
    assert.equal(byName(scan.files, md5('opaque')).status, 'encrypted-key-required')

    // DISABLE_ENCRYPTION_LIST: превью, запись с резервной копией, формат с «\»
    const prev = disableListPreview(srv, ['game_resources/dlcpacks/mypack/dlc.rpf', 'phone/ui.html', '../evil'])
    assert.equal(prev.existing, null)
    assert.equal(prev.proposed, 'game_resources\\dlcpacks\\mypack\\dlc.rpf\r\nphone\\ui.html\r\n')
    const w1 = disableListWrite(srv, prev.proposed)
    assert.equal(w1.backupPath, null)
    assert.equal(readFileSync(w1.path, 'utf8'), prev.proposed)
    const prev2 = disableListPreview(srv, ['index.js', 'phone\\ui.html'])
    assert.equal(prev2.proposed.split('\r\n').filter(Boolean).length, 3)
    const w2 = disableListWrite(srv, prev2.proposed)
    assert.ok(w2.backupPath && existsSync(w2.backupPath))
    assert.equal(buildDisableList(['a\\b.js'], ['a/b.js', 'c.js']), 'a\\b.js\r\nc.js\r\n')
    const p2 = await buildServerProject(srv, null)
    assert.ok(p2.files.find((f) => f.relativePath === 'index.js')!.listed)

    // выгрузка исходников без расшифровки
    const srcOut = tmp('rm-src-')
    const ex = await exportSource(srv, srcOut, ['index.js', 'phone/ui.html', '../../etc/passwd'])
    assert.equal(ex.written, 2)
    assert.ok(readFileSync(join(srcOut, 'source', 'phone', 'ui.html')).equals(HTML))
  })
})

describe('ExportManager', () => {
  it('refuses paths escaping the output dir and verifies copies by sha256', async () => {
    const out = tmp('rm-ex-')
    const ex = new ExportManager(out)
    ex.init(1024)
    const src = join(tmp(), 'a.js')
    writeFileSync(src, JS)
    await assert.rejects(ex.writeFile(src, '../x.js'), /escapes/)
    await assert.rejects(ex.writeFile(src, 'ok.js', 'deadbeef'), /sha256 mismatch/)
    assert.ok(!existsSync(join(out, 'ok.js')) && !existsSync(join(out, 'ok.js.partial')))
    const w = await ex.writeFile(src, 'client/ok.js', sha256(JS))
    assert.equal(statSync(w.outputPath).size, JS.length)
    const w2 = await ex.writeFile(src, 'client/copy.js')
    assert.equal(w2.duplicateOf, 'client/ok.js')
  })
})
