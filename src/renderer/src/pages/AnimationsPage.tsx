import { useMemo, useState } from 'react'
import clsx from 'clsx'
import { Clapperboard, FolderOpen, Play } from 'lucide-react'
import type { AnimDictItem } from '@shared/types'
import { PageHeader } from '../components/shell/PageHeader'
import { SearchInput } from '../components/catalog/SearchInput'
import { EmptyState } from '../components/catalog/EmptyState'
import { Select } from '../components/ui/Select'
import { Toggle } from '../components/ui/Toggle'
import { connectDlc } from '../hooks/useCatalogActions'
import { countLabel, formatInt, plural } from '../lib/format'
import { useApp } from '../store/useApp'

const LIMIT = 300

const KIND_LABEL = { ped: 'Персонаж', object: 'Объект', other: 'Другое' } as const

/** Анимации из DLC: словари .ycd, клипы, проигрывание на персонаже в 3D. */
export function AnimationsPage() {
  const { catalog, loading, openAnim } = useApp()
  const all = catalog?.anims ?? []
  const [search, setSearch] = useState('')
  const [pack, setPack] = useState('all')
  const [onlyPed, setOnlyPed] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)

  const packs = useMemo(() => [...new Set(all.map((a) => a.sourcePack))].sort(), [all])
  const clipsTotal = useMemo(() => all.reduce((s, a) => s + a.clips.length, 0), [all])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return all.filter(
      (d) =>
        (pack === 'all' || d.sourcePack === pack) &&
        (!onlyPed || d.clips.some((c) => c.kind === 'ped')) &&
        (!q || d.name.toLowerCase().includes(q) || d.clips.some((c) => c.name.toLowerCase().includes(q)))
    )
  }, [all, search, pack, onlyPed])

  const current: AnimDictItem | undefined = filtered.find((d) => d.id === selected) ?? filtered[0]
  const q = search.trim().toLowerCase()
  const clips = (current?.clips ?? []).filter((c) => (!onlyPed || c.kind === 'ped') && (!q || current!.name.toLowerCase().includes(q) || c.name.toLowerCase().includes(q)))

  return (
    <div className="flex h-full flex-col px-8 pb-6">
      <PageHeader
        icon={<Clapperboard size={18} />}
        title="Анимации"
        subtitle="Словари анимаций (.ycd) из DLC: названия клипов, длительность и просмотр на персонаже в 3D."
        right={
          <>
            <b className="font-semibold text-zinc-200">{formatInt(all.length)}</b> {plural(all.length, ['словарь', 'словаря', 'словарей'])}
            <span className="ml-4">
              <b className="font-semibold text-zinc-200">{formatInt(clipsTotal)}</b> {plural(clipsTotal, ['клип', 'клипа', 'клипов'])}
            </span>
          </>
        }
      />
      <div className="mt-4 flex gap-3">
        <SearchInput value={search} onChange={setSearch} placeholder="Словарь или клип…" />
        <div className="w-[240px] shrink-0">
          <Select
            size="lg"
            value={pack}
            onChange={(v) => setPack(String(v))}
            maxHeight={380}
            options={[{ value: 'all', label: 'Все паки' }, ...packs.map((p) => ({ value: p, label: p }))]}
          />
        </div>
        <button className="btn-ghost h-12 px-5 text-[13.5px]" onClick={connectDlc}>
          <FolderOpen size={17} /> Подключить DLC
        </button>
      </div>
      <div className="mt-4 flex items-center text-[11.5px]">
        <span className="text-muted">
          {formatInt(filtered.length)} из {countLabel(all.length, ['словаря', 'словарей', 'словарей'])}
          {filtered.length > LIMIT ? ` · показаны первые ${LIMIT}, уточни поиск` : ''}
        </span>
        <div className="ml-auto">
          <Toggle checked={onlyPed} onChange={setOnlyPed} label="Только для персонажа" />
        </div>
      </div>

      {loading ? (
        <div className="pt-20 text-center text-muted">Чтение DLC…</div>
      ) : filtered.length === 0 ? (
        <EmptyState
          hint={all.length ? 'По текущим фильтрам ничего не найдено.' : 'Подключи DLC с анимациями (.ycd) — они появятся здесь.'}
          action={all.length ? undefined : { label: 'Подключить DLC', onClick: connectDlc }}
        />
      ) : (
        <div className="mt-4 flex min-h-0 flex-1 gap-4">
          {/* словари */}
          <div className="card-surface w-[340px] shrink-0 overflow-y-auto">
            {filtered.slice(0, LIMIT).map((d) => (
              <button
                key={d.id}
                onClick={() => setSelected(d.id)}
                className={clsx(
                  'flex w-full items-center gap-3 border-b border-line px-4 py-2.5 text-left last:border-0',
                  current?.id === d.id ? 'bg-accent/15' : 'hover:bg-white/[0.03]'
                )}
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono text-[12.5px] text-white">{d.name}</div>
                  <div className="mt-0.5 truncate text-[10.5px] text-muted">{d.sourcePack}</div>
                </div>
                <span className="shrink-0 rounded bg-white/5 px-1.5 py-0.5 text-[10.5px] text-zinc-300">{d.clips.length}</span>
              </button>
            ))}
          </div>

          {/* клипы */}
          <div className="card-surface min-w-0 flex-1 overflow-y-auto">
            {current && (
              <>
                <div className="sticky top-0 z-10 border-b border-line bg-card px-4 py-3">
                  <div className="font-mono text-[13px] font-semibold text-white">{current.name}.ycd</div>
                  <div className="mt-0.5 text-[11px] text-muted">
                    {current.sourcePack} · {countLabel(current.clips.length, ['клип', 'клипа', 'клипов'])}
                  </div>
                </div>
                <table className="w-full text-left text-[12px]">
                  <thead className="text-[10.5px] uppercase tracking-wide text-muted">
                    <tr>
                      <th className="px-4 py-2 font-medium">Клип</th>
                      <th className="px-2 py-2 font-medium">Тип</th>
                      <th className="px-2 py-2 text-right font-medium">Длит.</th>
                      <th className="px-2 py-2 text-right font-medium">Кадров</th>
                      <th className="px-2 py-2 text-right font-medium">Костей</th>
                      <th className="px-4 py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {clips.map((c) => (
                      <tr key={c.name} className="border-t border-line hover:bg-white/[0.02]">
                        <td className="max-w-0 truncate px-4 py-2 font-mono text-zinc-100" title={c.name}>
                          {c.name}
                        </td>
                        <td className="px-2 py-2">
                          <span
                            className={clsx(
                              'rounded px-1.5 py-0.5 text-[10.5px]',
                              c.kind === 'ped' ? 'bg-accent/15 text-accent' : 'bg-white/5 text-muted'
                            )}
                          >
                            {KIND_LABEL[c.kind]}
                          </span>
                        </td>
                        <td className="px-2 py-2 text-right tabular-nums text-zinc-300">{c.duration.toFixed(2)} с</td>
                        <td className="px-2 py-2 text-right tabular-nums text-muted">{c.frames}</td>
                        <td className="px-2 py-2 text-right tabular-nums text-muted">{c.bones}</td>
                        <td className="px-4 py-2 text-right">
                          <button
                            onClick={() => openAnim({ dictId: current.id, clip: c.name })}
                            disabled={c.kind !== 'ped'}
                            title={c.kind === 'ped' ? 'Смотреть в 3D' : 'Анимация не для персонажа — проиграть на педе нельзя'}
                            className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-accent-hover disabled:bg-white/5 disabled:text-dim"
                          >
                            <Play size={11} /> 3D
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
