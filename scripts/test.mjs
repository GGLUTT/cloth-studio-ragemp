// Тесты ядра RAGE MP Dumper: tests/**/*.test.ts → esbuild (cjs, alias @shared) → node --test
import { build } from 'esbuild'
import { spawnSync } from 'child_process'
import { readdirSync, rmSync, mkdirSync } from 'fs'
import { join, resolve } from 'path'

const root = resolve(import.meta.dirname, '..')
const outDir = join(root, '.test-out')
rmSync(outDir, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })

const entries = readdirSync(join(root, 'tests'), { recursive: true })
  .map(String)
  .filter((f) => f.endsWith('.test.ts'))
  .map((f) => join(root, 'tests', f))

await build({
  entryPoints: entries,
  outdir: outDir,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outExtension: { '.js': '.cjs' },
  alias: { '@shared': join(root, 'src/shared') },
  external: ['electron'],
  sourcemap: 'inline',
  logLevel: 'warning'
})

const files = readdirSync(outDir).filter((f) => f.endsWith('.cjs')).map((f) => join(outDir, f))
const r = spawnSync(process.execPath, ['--test', '--test-reporter=spec', ...files], { stdio: 'inherit' })
process.exit(r.status ?? 1)
