import { useMemo } from 'react'
import clsx from 'clsx'
import { AlertTriangle, ChevronDown, ChevronRight, Lock, Package } from 'lucide-react'
import type { ArchiveNode } from '@shared/types'
import { flatten, useArchives } from '../../store/useArchives'
import { formatKiB } from '../../lib/format'

/**
 * Левая панель: дерево архивов (вложенные .rpf раскрываются), чекбокс для выгрузки,
 * имя, размер и путь. Фильтр — по имени/пути.
 */
export function ArchiveTree() {
  const scan = useArchives((s) => s.scan)
  const selectedId = useArchives((s) => s.selectedId)
  const checked = useArchives((s) => s.checked)
  const expanded = useArchives((s) => s.expanded)
  const filter = useArchives((s) => s.filter)
  const { select, toggleCheck, toggleExpand } = useArchives.getState()

  const rows = useMemo(() => {
    if (!scan) return []
    const q = filter.trim().toLowerCase()
    const all = flatten(scan.archives)
    if (q) return all.filter(({ node }) => node.name.toLowerCase().includes(q) || node.diskPath.toLowerCase().includes(q) || node.innerPath.toLowerCase().includes(q))
    // без фильтра — скрываем детей свёрнутых узлов
    const out: typeof all = []
    const hidden = new Set<string>()
    for (const r of all) {
      const parentCollapsed = r.node.innerPath && [...hidden].some((h) => r.node.id.startsWith(h + '/') || r.node.id === h)
      if (parentCollapsed) continue
      out.push(r)
      if (r.node.children.length && !expanded.has(r.node.id)) hidden.add(r.node.id)
    }
    return out
  }, [scan, filter, expanded])

  if (!scan || scan.archives.length === 0) return null

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <table className="w-full border-collapse text-[12px]">
        <thead className="sticky top-0 z-10 bg-panel text-[10.5px] uppercase tracking-wider text-dim">
          <tr>
            <th className="w-8 px-2 py-1.5 text-left font-medium">
              <input
                type="checkbox"
                className="accent-accent"
                checked={rows.length > 0 && rows.every((r) => checked.has(r.node.id))}
                onChange={(e) => useArchives.getState().checkAll(e.target.checked)}
                title="Отметить все"
              />
            </th>
            <th className="px-2 py-1.5 text-left font-medium">Архив</th>
            <th className="w-24 px-2 py-1.5 text-right font-medium">Размер</th>
            <th className="w-16 px-2 py-1.5 text-right font-medium">Файлов</th>
            <th className="px-2 py-1.5 text-left font-medium">Путь</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ node, depth }) => (
            <Row
              key={node.id}
              node={node}
              depth={filter ? 0 : depth}
              active={node.id === selectedId}
              checked={checked.has(node.id)}
              expanded={expanded.has(node.id)}
              onSelect={() => select(node.id)}
              onCheck={() => toggleCheck(node.id)}
              onExpand={() => toggleExpand(node.id)}
            />
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Row({
  node, depth, active, checked, expanded, onSelect, onCheck, onExpand
}: {
  node: ArchiveNode
  depth: number
  active: boolean
  checked: boolean
  expanded: boolean
  onSelect(): void
  onCheck(): void
  onExpand(): void
}) {
  const nested = node.innerPath.length > 0
  const encrypted = node.encryption === 'aes' || node.encryption === 'ng'
  return (
    <tr
      onClick={onSelect}
      onDoubleClick={() => node.children.length && onExpand()}
      className={clsx('cursor-default border-b border-line/60', active ? 'bg-accent-soft' : 'hover:bg-white/[0.03]')}
    >
      <td className="px-2 py-1.5" onClick={(e) => e.stopPropagation()}>
        <input type="checkbox" className="accent-accent" checked={checked} onChange={onCheck} />
      </td>
      <td className="px-2 py-1.5">
        <div className="flex items-center gap-1.5" style={{ paddingLeft: depth * 16 }}>
          {node.children.length > 0 ? (
            <button
              className="grid h-4 w-4 place-items-center text-muted hover:text-white"
              onClick={(e) => {
                e.stopPropagation()
                onExpand()
              }}
            >
              {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
          ) : (
            <span className="h-4 w-4" />
          )}
          <Package size={13} className={clsx('shrink-0', node.error ? 'text-red-400' : nested ? 'text-zinc-500' : 'text-accent')} />
          <span className={clsx('truncate', active ? 'font-semibold text-white' : 'text-zinc-200')}>{node.name}</span>
          {encrypted && <Lock size={11} className="shrink-0 text-amber-300" />}
          {node.error && <AlertTriangle size={11} className="shrink-0 text-red-400" />}
        </div>
      </td>
      <td className="px-2 py-1.5 text-right tabular-nums text-zinc-300">{formatKiB(node.sizeBytes)}</td>
      <td className="px-2 py-1.5 text-right tabular-nums text-muted">{node.files < 0 ? '—' : node.files}</td>
      <td className="max-w-[220px] truncate px-2 py-1.5 font-mono text-[11px] text-dim" title={nested ? `${node.diskPath} :: ${node.innerPath}` : node.diskPath}>
        {nested ? node.innerPath : node.diskPath}
      </td>
    </tr>
  )
}
