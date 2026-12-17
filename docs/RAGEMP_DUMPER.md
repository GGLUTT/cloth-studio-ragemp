# RAGE MP Dumper — cache analyzer & resource recovery

Module of Cloth Studio (sidebar → **RAGE MP Dumper**). It scans a RAGE Multiplayer 1.1 `client_resources`
cache (or any folder of extension-less files), reports what every file *verifiably* is, recovers the
resources for which a supported method exists, and never claims a decode it cannot prove.

## 1. Where the code lives

```
src/shared/ragemp.ts                 IPC contract and data types (RmFile, statuses, API)
src/main/ragemp/service.ts           Electron side: jobs, LogBus, settings, dialogs, IPC handlers
src/main/ragemp/core/                CacheRecoveryEngine — pure Node, no Electron, unit-tested
  ├── scanner.ts        CacheScanner        recursive listing → header inspection → bounded-concurrency sha256
  ├── inspector.ts      BinaryInspector     entropy (size-aware bound), hex windows, strings, byte search
  ├── detector.ts       FormatDetector      signatures + light parsing, confidence levels, RSC7/RPF/PSO
  ├── compression.ts    CompressionDecoder  gzip/zlib/deflate/RSC7-deflate/LZ4 (+zstd when the runtime has it)
  ├── lz4.ts                                LZ4 frame/block decoder + xxHash32 (spec implementation)
  ├── decryption.ts     AuthorizedDecryptionProvider registry (manifest ciphers; honest RAGE MP 1.1 stub)
  ├── rpf.ts            RpfReader           RPF7 header + table of contents for OPEN/NONE tables
  ├── classifier.ts     ResourceClassifier  category → output folder (client/cef/dlc/textures/models…)
  ├── paths.ts          PathReconstructor   mapping files, sha256 matches, name-derivation probe, sanitizing
  ├── validator.ts      IntegrityValidator  sha256 re-hash, re-detection, PNG CRC, ZIP EOCD, RPF TOC, RSC7 inflate, JSON parse
  ├── exporter.ts       ExportManager       .partial writes, traversal guard, collisions, disk space, manifest, cleanup
  ├── engine.ts         pipeline (recoverFiles)
  └── serverProject.ts  own-server workflow: client_packages index, cache correlation, DISABLE_ENCRYPTION_LIST, source export
src/renderer/src/store/useRageMp.ts   zustand store (incremental scan results, selection, panel sizes)
src/renderer/src/pages/RageMpPage.tsx + components/ragemp/**   UI (8 tabs)
tests/ragemp/*.test.ts                node:test suites with synthetic fixtures (npm test)
```

Existing services are reused, not replaced: `JobManager` (progress/cancel, shown in «Выгрузки»), `LogBus`
(journal, `ragemp.*` sources), `settings.json` (`ragemp` key), the CodeWalker engine through the existing
`archive.entries / archive.export` IPC for RPF contents, and the catalog (`dlcDirs` + rescan) for integration.

## 2. Pipeline

```
list files (stat only) → read first 64 KiB → detect format → entropy/printable stats → preliminary status
   → sha256 (4 workers, streaming; reused from the per-root index when size+mtime match)
Decode Supported / Export All, per file:
   sensitive (.storage)        → Sensitive — Skipped (never exported automatically)
   path known? (mapping / recovery manifest / sha256 match / name probe)
   original exists in server source? → copy original, validate → Recovered from Source
   key-manifest entry?          → provider.decrypt → optional inner decompression → validate → Decoded
   gzip / zlib / lz4 / zstd     → streamed inflate with size+ratio limits → detect inner → validate → Decompressed
   RPF7                         → copy, re-read table → Already Readable (dlc/… layout)
   recognized format            → copy, re-detect, structural checks → Already Readable
   opaque                       → Encrypted — Key Required (RAGE cache layout) / Unsupported Format; optional raw copy to unknown/
```

Every exported file is written to `<name>.partial`, hashed while writing, size-checked, re-validated on disk
and only then renamed. Cancellation removes all `.partial` files and the `.tmp` folder. A JSON manifest
(`manifests/recovery_<timestamp>.json`) and `logs/recovery.log` document every processed file, including the
ones that were *not* recovered and why.

Output layout (folders are created only when used):

```
ClothStudio_Recovery/
├── client/   cef/   dlc/   textures/   models/      ← files with a reliable original path
├── unmapped/<category>/<cacheName>[.ext]            ← recognized content, path unknown (cache id preserved)
├── unknown/<cacheName>                              ← raw copies of opaque files (only if enabled)
├── dlc/unmapped/<cacheName>/dlc.rpf                 ← RPF whose root holds setup2.xml/content.xml
├── source/…                                         ← server-source export (no decryption involved)
├── manifests/   logs/
```

## 3. Support report (what is genuinely supported)

| Capability | Status | Evidence / notes |
|---|---|---|
| Recursive scan, 10 000+ files, GiB-sized files | **Supported** | streaming sha256, bounded concurrency, incremental IPC batches, index reuse, cancel. Verified on a real cache: 3 789 files / 10.75 GiB |
| Signature detection: RPF7, RSC7, PSO/RBF, PNG, JPEG, DDS, WebP, GIF, BMP, ICO, ZIP, gzip, zlib, zstd, LZ4, 7z, RAR, PDF, TTF/OTF/WOFF/WOFF2, OGG, MP3(ID3), MP4, WAV | **Supported** | `detector.ts`; PNG/DDS/BMP/RPF are *parsed* (exact), others are signature-level (high) |
| Text detection: JSON, HTML, XML, SVG, CSS, JS, TS, plain text | **Supported with confidence levels** | JSON is confirmed by a full parse; CSS/JS/TS are heuristics and never reported as "exact" |
| RSC7 resource type (ydd/ydr/yft/ytd/ybn/ycd/ypt/ymap/ytyp…) | **Partial** | version table from CodeWalker: ytd/yft/ybn/ycd/ypt are unique; v165 = ydr **or** ydd, v2 = ymap/ytyp/ymt/ynv → exported with `.rsc7` and the ambiguity stated. Payload is validated by inflating and comparing with the sizes encoded in the flags |
| gzip / zlib / raw deflate / RSC7 deflate decompression | **Supported** | Node zlib, streamed, 2 GiB / 400× limits, `.partial` cleanup; bombs rejected (tested) |
| LZ4 frame decompression | **Supported** | own implementation of the LZ4 frame spec with xxHash32 header/block/content checksums (tested against reference vectors) |
| Zstandard | **Runtime-dependent** | `zlib.zstdDecompressSync` exists in Node ≥ 22.15. Electron 33 bundles Node 20 → reported as unavailable in the app; works under `npm test` on Node 22.17. Upgrading Electron (≥ 35) enables it without code changes |
| RPF7 archives | **Supported** | header + full table of contents for OPEN/NONE tables in Node; AES/NG tables (game archives) are opened by the existing CodeWalker engine with GTA V keys. Contents browsing and inner-file extraction reuse the Archives module |
| Encrypted content with user-supplied keys | **Supported via manifest** | `manifest-cipher` provider: AES-128/256-GCM, AES-128/256-CBC, AES-256-CTR, ChaCha20-Poly1305. The manifest must name algorithm, key (hex or key file), IV and (optionally) tag/AAD/expected plaintext sha256. Wrong keys → "Failed Validation", missing keys → "Encrypted — Key Required" (tested) |
| **RAGE MP 1.1 encrypted client_resources** | **Not supported** | No documented container format, cipher or key-derivation exists for the on-disk cache, and keys are not derivable from file names, sha256 or `.storage`. The `ragemp-1.1` provider is a declared-unavailable stub; such files are reported as *Encrypted — Key Required* and never renamed to `.js`/`.rpf` |
| Original path reconstruction | **Supported from reliable sources only** | user mapping JSON (several shapes), previous recovery manifests, sha256 match with `client_packages`, and a name-derivation probe (md5/sha1/sha256 of path variants) that is applied only when it actually matches cache names. Paths are sanitized (no `..`, drive letters, reserved names); content collisions get a `~hash` suffix |
| Own-server workflow | **Supported** | index `client_packages` (sha256 + format), correlate with the cache (content match / derived name), export originals, DISABLE_ENCRYPTION_LIST preview → backup → write |
| Cloth Studio integration | **Supported** | recovered `dlc.rpf` → *Connect to Catalog* (adds folder to `dlcDirs`, rescans), *Preview Model* (3D modal), *Inspect Texture* (catalog cards), *Add to My Pack* |
| CEF preview | **Partial by design** | sandboxed `<iframe sandbox="">` with scripts disabled; references are checked against recovered files and missing/runtime (`package://`, `mp.*`) dependencies are listed. It is explicitly not a reproduction of the live CEF |
| `.storage` | **Handled separately** | classified sensitive, never exported automatically, preview disabled; observed content on the test machine was `{}` |

### Findings on the real cache (G:\RAGEMP\client_resources, 3 servers, 3 789 files, 10.75 GiB)

* No file carries a recognizable signature; the first 16 bytes differ for every file (no shared header to key
  on). Shannon entropy of the first 64 KiB is 7.99+ for all but tiny files, and small files sit at the
  expected maximum for their length. Sizes are not 16-byte aligned (not a plain block cipher with padding);
  in one server folder 74 % of sizes are multiples of 512, which is the RPF block size — circumstantial only.
* Conclusion: the content is opaque to signature analysis and consistent with the documented behaviour that
  RAGE MP 1.1 encrypts client packages unless they are listed in `DISABLE_ENCRYPTION_LIST`.
  The tool therefore reports these files honestly as *Encrypted — Key Required*. Recovery of your own server's
  resources works through the authorized source workflow (section 5), not through decryption.

## 4. Statuses

| Status | Meaning |
|---|---|
| Recognized | format identified by signature/parse (scan time, not exported yet) |
| Already Readable | copied as-is, re-detected and structurally validated |
| Decompressed | inflated with a supported algorithm; inner content detected and validated |
| Decoded | decrypted by an authorized provider from a manifest; validated |
| Recovered from Source | original taken from your server's `client_packages` (sha256 match or reliable path) |
| Encrypted — Key Required | opaque content in a RAGE MP cache layout, or a manifest entry whose key/provider is unavailable |
| Unsupported Format | no signature; nothing we can do (opaque or unknown container) |
| Corrupted | signature present but structure broken (bad RPF table, broken gzip stream…) |
| Failed Validation | decode ran but the output did not pass checks (wrong key, size mismatch, CRC, limits) |
| Sensitive — Skipped | `.storage` and similar; not exported automatically |

High entropy alone never produces "Encrypted"; it only sets `encryption: suspected`, and the status depends on
the cache layout (32-hex names + `.storage`). The entropy bound is size-aware (`entropyUpperBound`,
calibrated on random data) so short files are not misclassified.

## 5. Own-server workflow

1. *Client Decoder → From my server source* or *Overview → Select my server folder*: point at `server-files`
   (or the folder containing `client_packages`).
2. The module indexes `client_packages` (sha256, format), shows which files already exist unencrypted in the
   cache (content match) and which cache names derive from path hashes (probe result is shown; "no matches"
   is a valid answer and was the result on the test machine).
3. Export selected source files → `ClothStudio_Recovery/source/<relative path>` + manifest (`source: server-source`).
4. **DISABLE_ENCRYPTION_LIST helper**: pick files → preview the file (`client_packages/DISABLE_ENCRYPTION_LIST`,
   no extension, one path per line relative to `client_packages`, backslashes — the community-documented
   format; official usage is for `dlc.rpf`) → the existing file is shown side by side, the proposed content is
   editable, and nothing is written until *Save to server*; an existing file is backed up as
   `DISABLE_ENCRYPTION_LIST.<timestamp>.bak`. `conf.json` is never modified by the tool (pair with
   `"disable-client-packages-ram-cache": true` manually if you want streaming from disk). Listed files are
   sent to clients unencrypted — use on test servers only.

## 6. Mapping / key manifest format

```json
{
  "keys": { "main": "<64 hex chars>" },
  "keyFiles": { "alt": "keys/alt.key" },
  "files": [
    { "cacheName": "7d01…", "path": "phone/ui.html" },
    { "sha256": "…64 hex…", "path": "index.js" },
    { "cacheName": "0a4d…", "algorithm": "aes-256-gcm", "keyId": "main", "iv": "<24 hex>",
      "path": "inventory/index.js", "expectedSha256": "…", "compression": "gzip" }
  ]
}
```

Flat objects (`{ "<cacheName|sha256>": "<path>" }`) and arrays of `{cacheName|sha256, path}` are accepted too.
Entries with a rejected path (traversal, absolute, reserved name) are reported and ignored.

## 7. Security

Read-only source handling (cache files are opened `r` only), no execution of imported JavaScript (preview is a
tokenizer; CEF preview is a script-less sandboxed iframe), export paths are sanitized and confined to the output
folder, decompression is bounded (2 GiB absolute, 400× ratio, in-memory cap 512 MiB for LZ4/zstd),
`.partial` temp files, cancellation cleanup, disk-space check before writing, hex/strings/search are limited to
files of the current scan/output/server folders. No game process interaction, no anti-cheat interference.

## 8. Build & test

```
npm test              # 28 tests: detector, LZ4/xxh32, decompression & bombs, RPF TOC, paths, validator,
                      # AES-GCM manifest (good/wrong/missing key), scanner (incremental, index reuse, cancel),
                      # end-to-end recovery on a synthetic RAGE-style cache, collisions, interrupted export,
                      # server-source correlation, DISABLE_ENCRYPTION_LIST, export manager traversal guard
npm run typecheck
npm run build         # electron-vite → out/ (Windows build used by `electron-vite preview`)
```

## 9. Known limitations

* zstd is unavailable inside Electron 33 (Node 20); the UI says so in *Overview → Decryption providers*.
* RSC7 v165 (ydr/ydd) and v2 (ymap/ytyp/ymt/ynv) cannot be told apart from the header alone; files keep `.rsc7`.
* AES/NG-encrypted RPF tables need the CodeWalker engine with GTA V keys (same as the Archives module).
* In-memory decryption is capped at 512 MiB per file.
* Large-file structural validation (PNG > 64 MiB, RSC7 > 512 MiB) is skipped; sha256 verification still runs.
