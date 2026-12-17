import { FileUp, Package, Save } from 'lucide-react'
import { slotLabel } from '@shared/slots'
import { reindex } from '@shared/naming'
import { PageHeader } from '../components/shell/PageHeader'
import { countLabel } from '../lib/format'
import { useApp } from '../store/useApp'
import { cleanError } from '../hooks/useBuildDlc'
import { useMemo } from 'react'

/** «Мой пак»: загрузка/сохранение списка и предпросмотр перенумерации. */
export function MyPackPage() {
  const { selected, catalog, packName, setSelected, setPackName, toast } = useApp()

  const items = useMemo(() => {
    const byId = new Map((catalog?.clothing ?? []).map((i) => [i.id, i]))
    return selected.map((id) => byId.get(id)).filter((i): i is NonNullable<typeof i> => !!i)
  }, [catalog, selected])
  const table = useMemo(() => reindex(items), [items])

  const load = async (): Promise<void> => {
    try {
      const list = await window.clothStudio.files.loadList()
      if (!list) return
      const known = new Set((catalog?.clothing ?? []).map((i) => i.id))
      const ok = list.itemIds.filter((id) => known.has(id))
      setSelected(ok)
      setPackName(list.packName)
      const lost = list.itemIds.length - ok.length
      toast(
        `Загружено: ${countLabel(ok.length, ['вещь', 'вещи', 'вещей'])}` + (lost ? ` · не найдено в каталоге: ${lost}` : ''),
        lost ? 'error' : 'success'
      )
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  const save = async (): Promise<void> => {
    const p = await window.clothStudio.files.saveList({ packName, itemIds: selected, savedAt: new Date().toISOString() })
    if (p) toast('Список сохранён', 'success')
  }

  return (
    <div className="h-full overflow-y-auto px-8 pb-10">
      <PageHeader
        icon={<Package size={18} />}
        title="Мой пак"
        subtitle="Загрузи сохранённый список или проверь, какие ID получат вещи после сборки."
      />
      <div className="mt-5 flex gap-3">
        <button className="btn-ghost" onClick={load}>
          <FileUp size={16} /> Загрузить список
        </button>
        <button className="btn-ghost" onClick={save} disabled={selected.length === 0}>
          <Save size={16} /> Сохранить список
        </button>
      </div>

      <div className="card-surface mt-5 overflow-hidden">
        <table className="w-full text-left text-[12px]">
          <thead className="bg-elevated text-[11px] uppercase tracking-wide text-muted">
            <tr>
              <th className="px-4 py-2.5 font-medium">Вещь</th>
              <th className="px-4 py-2.5 font-medium">Пол</th>
              <th className="px-4 py-2.5 font-medium">Категория</th>
              <th className="px-4 py-2.5 font-medium">Было</th>
              <th className="px-4 py-2.5 font-medium">Станет</th>
              <th className="px-4 py-2.5 text-right font-medium">Расцветок</th>
            </tr>
          </thead>
          <tbody>
            {table.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-muted">
                  Пак пуст
                </td>
              </tr>
            )}
            {table.map((r) => (
              <tr key={r.itemId} className="border-t border-line">
                <td className="px-4 py-2 text-white">{r.title}</td>
                <td className="px-4 py-2 text-zinc-400">{r.gender === 'male' ? 'Муж.' : 'Жен.'}</td>
                <td className="px-4 py-2 text-zinc-400">{slotLabel(r.slot)}</td>
                <td className="px-4 py-2 font-mono text-muted">
                  {r.from.pack}/{r.from.model}
                </td>
                <td className="px-4 py-2 font-mono text-accent">{r.to.model}</td>
                <td className="px-4 py-2 text-right text-zinc-300">{r.to.textures.length}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
