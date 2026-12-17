import { useMemo, useState } from 'react'
import clsx from 'clsx'
import { Loader2 } from 'lucide-react'
import type { ArchiveEntry, ArchiveNode } from '@shared/types'
import { useArchives } from '../../store/useArchives'
import { formatInt, formatKiB } from '../../lib/format'

const ENC_LABEL: Record<ArchiveNode['encryption'], string> = {
  none: 'без шифрования',
  open: 'OPEN (мод / серверный пак)',
  aes: 'AES (нужны ключи GTA V)',
  ng: 'NG (нужны ключи GTA V)',
  unknown: 'неизвестно'
}

/** Правая панель: сводка по архиву + таблица файлов внутри. */
export function ArchiveDetails({ node }: { node: ArchiveNode | null }) {
  const entries = useArchives((s) => (node ? s.entries[node.id] : undefined))
  const [q, setQ] = useState('')

  const list = useMemo(() => {
    if (!Array.isArray(entries)) return []
    const s = q.trim().toLowerCase()
    return s ? entries.filter((e) => e.path.toLowerCase().includes(s)) : entries
  }, [entries, q])

  if (!node) {
    return <div className="grid h-full place-items-center text-[12.5px] text-dim">Выберите архив слева</div>
  }

  const nested = node.innerPath.length > 0
  const totalInside = Array.isArray(entries) ? entries.reduce((s, e) => s + e.sizeBytes, 0) : 0

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-line px-4 py-3 font-mono text-[11.5px] leading-[1.6] text-zinc-300">
        <div>
          <span className="text-dim">DLC / RPF: </span>
          <span className="text-white">{nested ? node.innerPath : node.name}</span>
        </div>
        <div>
          <span className="text-dim">Размер: </span>
          {formatInt(node.sizeBytes)} байт ({formatKiB(node.sizeBytes)})
        </div>
        <div>
          <span className="text-dim">Файл: </span>
          {node.diskPath}
          {nested && <span className="text-dim"> :: {node.innerPath}</span>}
        </div>
        <div>
          <span className="text-dim">Шифрование: </span>
          {ENC_LABEL[node.encryption]}
          <span className="text-dim"> · RPF v{node.version || '?'}</span>
        </div>
        <div>
          <span className="text-dim">Содержимое: </span>
          {node.files < 0 ? 'структура не прочитана' : `${node.files} файлов · ${node.dirs} папок · вложенных архивов: ${node.children.length}`}
        </div>
        {node.error && <div className="text-red-300">Ошибка: {node.error}</div>}
        <div className="mt-2 text-dim">
          Выгрузка сохраняет {nested ? 'вложенный архив как отдельный .rpf' : 'копию архива'} в папку выгрузки.
          <br />
          Во время записи файл — .partial; после проверки размера, sha256 и таблицы записей переименовывается.
        </div>
      </div>

      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-3 text-[11px] text-muted">
        <span className="font-semibold uppercase tracking-wider">Файлы</span>
        {Array.isArray(entries) && (
          <span className="tabular-nums">
            {list.length}
            {q && ` из ${entries.length}`} · {formatKiB(totalInside)}
          </span>
        )}
        <span className="flex-1" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="фильтр по пути…"
          className="h-6 w-48 rounded border border-line bg-elevated px-2 text-[11px] text-zinc-100 outline-none focus:border-accent"
        />
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {entries === 'loading' && (
          <div className="flex items-center gap-2 px-4 py-3 text-[12px] text-muted">
            <Loader2 size={14} className="animate-spin" /> Чтение таблицы записей…
          </div>
        )}
        {entries && typeof entries === 'object' && 'error' in entries && (
          <div className="px-4 py-3 text-[12px] text-red-300">{entries.error}</div>
        )}
        {Array.isArray(entries) && (
          <table className="w-full border-collapse text-[11.5px]">
            <thead className="sticky top-0 bg-panel text-[10.5px] uppercase tracking-wider text-dim">
              <tr>
                <th className="px-3 py-1.5 text-left font-medium">Путь</th>
                <th className="w-20 px-3 py-1.5 text-left font-medium">Тип</th>
                <th className="w-24 px-3 py-1.5 text-right font-medium">Размер</th>
              </tr>
            </thead>
            <tbody>
              {list.slice(0, 2000).map((e) => (
                <EntryRow key={e.path} e={e} />
              ))}
              {list.length > 2000 && (
                <tr>
                  <td colSpan={3} className="px-3 py-2 text-dim">
                    … ещё {formatInt(list.length - 2000)} — уточните фильтр
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}

function EntryRow({ e }: { e: ArchiveEntry }) {
  return (
    <tr className="border-b border-line/50 hover:bg-white/[0.03]">
      <td className="truncate px-3 py-1 font-mono text-zinc-300" title={e.path}>
        {e.path}
      </td>
      <td className={clsx('px-3 py-1', e.kind === 'rpf' ? 'text-accent' : e.kind === 'resource' ? 'text-emerald-300/80' : 'text-muted')}>
        {e.kind}
        {e.encrypted && ' 🔒'}
      </td>
      <td className="px-3 py-1 text-right tabular-nums text-zinc-400">{formatKiB(e.sizeBytes)}</td>
    </tr>
  )
}
