import { useEffect, useMemo, useState } from 'react'
import clsx from 'clsx'
import { ChevronDown, ChevronRight, Eye, FileCode2, FolderOpen, Image as ImageIcon, Loader2 } from 'lucide-react'
import type { RmRecoveredFile } from '@shared/ragemp'
import { useRageMp } from '../../../store/useRageMp'
import { useApp } from '../../../store/useApp'
import { cleanError } from '../../../hooks/useBuildDlc'
import { formatKiB } from '../../../lib/format'
import { CodeView } from '../CodeView'
import { SplitPane } from '../SplitPane'

interface Node {
  name: string
  path: string
  children: Node[]
  file?: RmRecoveredFile
}

const TEXT_EXT = /\.(html?|css|js|mjs|ts|json|xml|svg|txt)$/i
const IMG_EXT = /\.(png|jpe?g|webp|gif|bmp|ico)$/i

function buildTree(files: RmRecoveredFile[]): Node {
  const root: Node = { name: '', path: '', children: [] }
  for (const f of files) {
    const parts = f.relativePath.split('/')
    let cur = root
    for (let i = 0; i < parts.length; i++) {
      const name = parts[i]
      let n = cur.children.find((c) => c.name === name)
      if (!n) {
        n = { name, path: parts.slice(0, i + 1).join('/'), children: [] }
        cur.children.push(n)
      }
      if (i === parts.length - 1) n.file = f
      cur = n
    }
  }
  const sort = (n: Node): void => {
    n.children.sort((a, b) => Number(!!a.file) - Number(!!b.file) || a.name.localeCompare(b.name))
    n.children.forEach(sort)
  }
  sort(root)
  return root
}

/**
 * CEF Recovery: дерево восстановленных HTML/CSS/JS/изображений/шрифтов, просмотр кода,
 * изолированный предпросмотр HTML без скриптов и список отсутствующих зависимостей.
 */
export function CefRecoveryTab() {
  const result = useRageMp((s) => s.decodeResult)
  const [sel, setSel] = useState<string | null>(null)
  const [open, setOpen] = useState<Set<string>>(new Set(['cef', 'client']))

  const files = useMemo(
    () => (result?.recovered ?? []).filter((r) => r.category === 'cef' || r.category === 'images' || r.category === 'fonts' || (r.category === 'client' && TEXT_EXT.test(r.relativePath))),
    [result]
  )
  const tree = useMemo(() => buildTree(files), [files])
  const known = useMemo(() => new Set(files.map((f) => f.relativePath.toLowerCase())), [files])
  const current = files.find((f) => f.relativePath === sel) ?? null

  const rows: { node: Node; depth: number }[] = []
  const walk = (n: Node, depth: number): void => {
    for (const c of n.children) {
      rows.push({ node: c, depth })
      if (c.children.length && open.has(c.path)) walk(c, depth + 1)
    }
  }
  walk(tree, 0)

  return (
    <SplitPane
      id="cef"
      defaultSize={360}
      min={240}
      first={
        <div className="card-surface flex h-full min-h-0 flex-col overflow-hidden">
          <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-3 text-[11px] text-muted">
            <span className="font-semibold uppercase tracking-wider">Recovered interface files</span>
            <span className="tabular-nums">{files.length}</span>
          </div>
          <div className="min-h-0 flex-1 overflow-auto py-1">
            {rows.length === 0 && (
              <div className="px-4 py-6 text-center text-[12px] text-dim">Nothing recovered yet. Run &quot;Decode Supported&quot; — readable HTML/CSS/JS/images from the cache or your server source will appear here with their relative paths when known.</div>
            )}
            {rows.map(({ node, depth }) => (
              <div
                key={node.path}
                onClick={() => {
                  if (node.file) setSel(node.path)
                  else
                    setOpen((o) => {
                      const n = new Set(o)
                      n.has(node.path) ? n.delete(node.path) : n.add(node.path)
                      return n
                    })
                }}
                className={clsx('flex h-6 cursor-default items-center gap-1 px-2 text-[11.5px]', sel === node.path ? 'bg-accent-soft text-white' : 'text-zinc-300 hover:bg-white/[0.03]')}
                style={{ paddingLeft: 8 + depth * 14 }}
              >
                {node.file ? <span className="w-3" /> : open.has(node.path) ? <ChevronDown size={12} className="text-muted" /> : <ChevronRight size={12} className="text-muted" />}
                {node.file ? IMG_EXT.test(node.name) ? <ImageIcon size={12} className="text-fuchsia-300/80" /> : <FileCode2 size={12} className="text-sky-300/80" /> : <FolderOpen size={12} className="text-amber-200/80" />}
                <span className="truncate font-mono">{node.name}</span>
                {node.file && <span className="ml-auto tabular-nums text-dim">{formatKiB(node.file.sizeBytes)}</span>}
              </div>
            ))}
          </div>
        </div>
      }
      second={<div className="card-surface h-full min-h-0 overflow-hidden">{current ? <CefFileView file={current} known={known} /> : <div className="grid h-full place-items-center text-[12.5px] text-dim">Select a file</div>}</div>}
    />
  )
}

function CefFileView({ file, known }: { file: RmRecoveredFile; known: Set<string> }) {
  const [text, setText] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [view, setView] = useState<'code' | 'preview'>('code')
  const [workspace, setWorkspace] = useState('')
  const toast = useApp((s) => s.toast)
  const isText = TEXT_EXT.test(file.relativePath)
  const isImg = IMG_EXT.test(file.relativePath)
  const ext = file.relativePath.split('.').pop()!.toLowerCase()
  const fmt = ext === 'htm' ? 'html' : ext === 'js' || ext === 'mjs' ? 'javascript' : ext === 'ts' ? 'typescript' : ext

  useEffect(() => {
    window.clothStudio.settings.get().then((c) => setWorkspace(c.workspaceDir))
  }, [])
  useEffect(() => {
    setText(null)
    setView('code')
    if (!isText) return
    setLoading(true)
    window.clothStudio.ragemp
      .readText(file.outputPath)
      .then((r) => setText(r?.text ?? null))
      .catch((e) => toast(cleanError(e), 'error'))
      .finally(() => setLoading(false))
  }, [file.outputPath, isText, toast])

  // ссылки на ресурсы внутри HTML/CSS → какие из них восстановлены, какие отсутствуют
  const refs = useMemo(() => {
    if (!text || !(fmt === 'html' || fmt === 'css')) return []
    const out = new Set<string>()
    const re = /(?:src|href)\s*=\s*["']([^"'#?]+)["']|url\(\s*["']?([^"')]+)["']?\s*\)/gi
    let m: RegExpExecArray | null
    while ((m = re.exec(text))) {
      const r = (m[1] ?? m[2]).trim()
      if (/^(https?:|data:|javascript:|mailto:|\/\/|package:\/\/|http:\/\/package)/i.test(r)) {
        out.add(r)
        continue
      }
      out.add(r)
    }
    const base = file.relativePath.split('/').slice(0, -1)
    return [...out].map((r) => {
      if (/^(https?:|data:|javascript:|mailto:|\/\/)/i.test(r)) return { ref: r, status: 'external' as const }
      if (/^package:\/\/|^http:\/\/package/i.test(r)) return { ref: r, status: 'runtime' as const }
      const parts = [...base]
      for (const seg of r.replace(/^\.\//, '').split('/')) {
        if (seg === '..') parts.pop()
        else if (seg !== '.') parts.push(seg)
      }
      const rel = parts.join('/').toLowerCase()
      return { ref: r, status: known.has(rel) ? ('found' as const) : ('missing' as const) }
    })
  }, [text, fmt, file.relativePath, known])
  const missing = refs.filter((r) => r.status === 'missing' || r.status === 'runtime')

  const inWorkspace = workspace && file.outputPath.toLowerCase().startsWith(workspace.toLowerCase())
  const assetUrl = inWorkspace ? 'cs-asset://ws/' + file.outputPath.slice(workspace.length).replace(/\\/g, '/').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/') : null

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3 text-[11px] text-muted">
        <span className="truncate font-mono text-zinc-200">{file.relativePath}</span>
        <span className="text-dim">· {file.detectedType} · {file.verified ? 'verified' : 'not verified'}</span>
        <span className="flex-1" />
        {fmt === 'html' && (
          <>
            <button className={clsx('link-btn', view === 'code' && 'text-white')} onClick={() => setView('code')}>
              code
            </button>
            <button className={clsx('link-btn flex items-center gap-1', view === 'preview' && 'text-white')} onClick={() => setView('preview')}>
              <Eye size={12} /> local preview
            </button>
          </>
        )}
        <button className="link-btn flex items-center gap-1" onClick={() => window.clothStudio.files.openPath(file.outputPath.replace(/[\\/][^\\/]+$/, ''))}>
          <FolderOpen size={12} /> folder
        </button>
      </div>
      {loading && (
        <div className="flex items-center gap-2 px-3 py-2 text-[11.5px] text-muted">
          <Loader2 size={12} className="animate-spin" /> loading…
        </div>
      )}
      {isImg &&
        (assetUrl ? (
          <div className="grid flex-1 place-items-center overflow-auto bg-[#0b0b0d] p-4">
            <img src={assetUrl} alt={file.relativePath} className="max-h-full max-w-full" style={{ imageRendering: 'pixelated' }} />
          </div>
        ) : (
          <div className="grid flex-1 place-items-center px-6 text-center text-[12px] text-dim">Image preview is available only for outputs inside the Cloth Studio workspace folder. Open the folder to view it.</div>
        ))}
      {isText && text != null && view === 'code' && <CodeView text={text} format={fmt} />}
      {isText && text != null && view === 'preview' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="shrink-0 border-b border-amber-500/30 bg-amber-500/5 px-3 py-1.5 text-[11px] text-amber-200">
            Isolated preview: scripts disabled, no RAGE MP runtime (<span className="font-mono">mp.trigger</span>, <span className="font-mono">package://</span>), relative assets resolve only if recovered next to this file. This is not what the live CEF shows.
          </div>
          <iframe title="preview" sandbox="" srcDoc={text} className="min-h-0 flex-1 bg-white" />
        </div>
      )}
      {isText && !loading && text == null && <div className="grid flex-1 place-items-center text-[12px] text-dim">Not readable as text.</div>}
      {!isText && !isImg && <div className="grid flex-1 place-items-center text-[12px] text-dim">Binary asset ({file.detectedType}).</div>}
      {refs.length > 0 && (
        <div className="max-h-40 shrink-0 overflow-auto border-t border-line px-3 py-2 text-[11px]">
          <div className="mb-1 text-dim">
            References: {refs.length} · missing/runtime: <span className={missing.length ? 'text-amber-300' : 'text-emerald-300'}>{missing.length}</span>
          </div>
          {refs.map((r) => (
            <div key={r.ref} className="flex gap-2 font-mono">
              <span className={clsx('w-16 shrink-0', r.status === 'found' ? 'text-emerald-300' : r.status === 'external' ? 'text-dim' : 'text-amber-300')}>{r.status}</span>
              <span className="truncate text-zinc-400">{r.ref}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
