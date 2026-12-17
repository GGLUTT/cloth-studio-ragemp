import { useEffect, useMemo, useState } from 'react'
import clsx from 'clsx'
import { Loader2, PackagePlus, Save, Shirt, Trash2, X } from 'lucide-react'
import type { ClothingItem, PedGender } from '@shared/types'
import { PageHeader } from '../components/shell/PageHeader'
import { SceneViewer } from '../components/viewer/SceneViewer'
import { cleanError } from '../hooks/useBuildDlc'
import { useApp } from '../store/useApp'

/** Слоты образа в порядке «как одеваются» */
const SLOTS: { slot: string; label: string }[] = [
  { slot: 'jbib', label: 'Верх' },
  { slot: 'uppr', label: 'Торс / руки' },
  { slot: 'lowr', label: 'Низ' },
  { slot: 'feet', label: 'Обувь' },
  { slot: 'hair', label: 'Волосы' },
  { slot: 'p_head', label: 'Головной убор' },
  { slot: 'p_eyes', label: 'Очки' },
  { slot: 'p_ears', label: 'Уши' },
  { slot: 'berd', label: 'Маска' },
  { slot: 'teef', label: 'Аксессуары' },
  { slot: 'hand', label: 'Сумка / рюкзак' },
  { slot: 'task', label: 'Бронежилет' },
  { slot: 'decl', label: 'Нашивки' },
  { slot: 'p_lwrist', label: 'Часы' },
  { slot: 'p_rwrist', label: 'Браслет' }
]

interface Pick {
  itemId: string
  tex: number
}
interface Outfit {
  id: string
  name: string
  gender: 'male' | 'female'
  parts: Record<string, Pick>
}

const KEY = 'cs.outfits'
const load = (): Outfit[] => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]')
  } catch {
    return []
  }
}
const store = (o: Outfit[]): void => {
  try {
    localStorage.setItem(KEY, JSON.stringify(o))
  } catch {
    /* пусто */
  }
}

/** Конструктор образов: персонаж в 3D + вещи из разных паков сразу, сохранение образов и отправка вещей в пак. */
export default function OutfitsPage() {
  const catalog = useApp((s) => s.catalog)
  const selected = useApp((s) => s.selected)
  const addMany = useApp((s) => s.addMany)
  const toast = useApp((s) => s.toast)
  const [gender, setGender] = useState<'male' | 'female'>('male')
  const [parts, setParts] = useState<Record<string, Pick>>({})
  const [onlyPack, setOnlyPack] = useState(false)
  const [name, setName] = useState('Мой образ')
  const [outfits, setOutfits] = useState<Outfit[]>(load)
  const [url, setUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const sel = useMemo(() => new Set(selected), [selected])
  const byId = useMemo(() => new Map((catalog?.clothing ?? []).map((c) => [c.id, c])), [catalog])
  const bySlot = useMemo(() => {
    const m = new Map<string, ClothingItem[]>()
    for (const c of catalog?.clothing ?? []) {
      if (c.gender !== (gender as PedGender)) continue
      if (onlyPack && !sel.has(c.id)) continue
      const l = m.get(c.slot) ?? []
      l.push(c)
      m.set(c.slot, l)
    }
    return m
  }, [catalog, gender, onlyPack, sel])

  // 3D образа — пересобираем при каждом изменении (с небольшой задержкой)
  const key = JSON.stringify([gender, parts])
  useEffect(() => {
    const items = Object.values(parts).filter((p) => byId.has(p.itemId)).map((p) => ({ itemId: p.itemId, textureIndex: p.tex }))
    let alive = true
    setBusy(true)
    setError(null)
    const t = setTimeout(() => {
      window.clothStudio.engine
        .getOutfitModel(gender, items)
        .then((r) => alive && setUrl(r.url))
        .catch((e) => alive && setError(cleanError(e)))
        .finally(() => alive && setBusy(false))
    }, 250)
    return () => {
      alive = false
      clearTimeout(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, byId])

  const setPart = (slot: string, p: Pick | null): void =>
    setParts((cur) => {
      const n = { ...cur }
      if (p) n[slot] = p
      else delete n[slot]
      return n
    })

  const saveOutfit = (): void => {
    if (Object.keys(parts).length === 0) return toast('Выбери хотя бы одну вещь', 'error')
    const o: Outfit = { id: `of_${Date.now().toString(36)}`, name: name.trim() || 'Образ', gender, parts }
    const next = [o, ...outfits.filter((x) => x.name !== o.name || x.gender !== o.gender)]
    setOutfits(next)
    store(next)
    toast(`Образ «${o.name}» сохранён`, 'success')
  }

  const toPack = (o: { parts: Record<string, Pick> }): void => {
    const ids = Object.values(o.parts).map((p) => p.itemId).filter((id) => byId.has(id))
    addMany(ids)
    toast(`Вещи образа добавлены в пак: ${ids.length}`, 'success')
  }

  return (
    <div className="flex h-full flex-col overflow-hidden px-8 pb-6">
      <PageHeader icon={<Shirt size={18} />} title="Конструктор образов" subtitle="Одень персонажа вещами из разных паков, посмотри в 3D, сохрани образ и отправь вещи в свой пак." />

      <div className="mt-4 flex min-h-0 flex-1 gap-5">
        {/* слоты */}
        <div className="flex w-[430px] shrink-0 flex-col overflow-hidden rounded-xl border border-line bg-elevated">
          <div className="flex items-center gap-2 border-b border-line p-3">
            {(['male', 'female'] as const).map((g) => (
              <button
                key={g}
                onClick={() => {
                  setGender(g)
                  setParts({})
                }}
                className={clsx('rounded-md border px-3 py-1.5 text-[12px]', gender === g ? 'border-accent bg-accent/15 text-white' : 'border-line text-zinc-300 hover:text-white')}
              >
                {g === 'male' ? 'Мужской' : 'Женский'}
              </button>
            ))}
            <label className="ml-auto flex items-center gap-1.5 text-[11.5px] text-zinc-300" title="Показывать только вещи, уже добавленные в пак">
              <input type="checkbox" checked={onlyPack} onChange={(e) => setOnlyPack(e.target.checked)} className="accent-[#2563eb]" />
              Только из пака
            </label>
          </div>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
            {SLOTS.map(({ slot, label }) => {
              const list = bySlot.get(slot) ?? []
              const cur = parts[slot]
              const item = cur ? byId.get(cur.itemId) : undefined
              return (
                <div key={slot} className={clsx('rounded-lg border p-2', cur ? 'border-accent/50 bg-accent/5' : 'border-line bg-base')}>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-zinc-200">{label}</span>
                    <span className="text-dim">{list.length} вещей</span>
                  </div>
                  <div className="mt-1.5 flex gap-1.5">
                    <select
                      value={cur?.itemId ?? ''}
                      onChange={(e) => setPart(slot, e.target.value ? { itemId: e.target.value, tex: 0 } : null)}
                      disabled={list.length === 0}
                      className="h-8 min-w-0 flex-1 rounded border border-line bg-elevated px-1.5 text-[11.5px] text-zinc-200"
                    >
                      <option value="">— не надето —</option>
                      {list.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title} · {c.sourcePack}
                        </option>
                      ))}
                    </select>
                    {item && (
                      <select
                        value={cur!.tex}
                        onChange={(e) => setPart(slot, { itemId: cur!.itemId, tex: Number(e.target.value) })}
                        className="h-8 w-[86px] shrink-0 rounded border border-line bg-elevated px-1 text-[11.5px] text-zinc-200"
                        title="Расцветка"
                      >
                        {item.textures.map((t) => (
                          <option key={t.index} value={t.index}>
                            {t.file.startsWith('custom:') ? `★ ${t.index + 1}` : `цвет ${t.index + 1}`}
                          </option>
                        ))}
                      </select>
                    )}
                    {cur && (
                      <button className="btn-ghost h-8 w-8 shrink-0 p-0" onClick={() => setPart(slot, null)} title="Снять">
                        <X size={13} />
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        {/* 3D + сохранённые */}
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <div className="relative min-h-0 flex-1 overflow-hidden rounded-xl border border-line bg-[radial-gradient(ellipse_at_center,#1b1d24,#0c0c0f)]">
            {url && <SceneViewer url={url} kind="clothing" frameKey={`outfit_${gender}`} pad={1.05} />}
            {(busy || error) && (
              <div className="absolute left-3 top-3 flex items-center gap-2 rounded-md bg-black/60 px-2.5 py-1.5 text-[11.5px] text-zinc-300">
                {busy ? <Loader2 size={13} className="animate-spin" /> : null}
                {error ?? 'Одеваю персонажа…'}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <input value={name} onChange={(e) => setName(e.target.value.slice(0, 40))} className="h-9 w-[220px] rounded border border-line bg-base px-2 text-[12px] text-white outline-none focus:border-accent" placeholder="Название образа" />
            <button className="btn-ghost h-9 text-[12px]" onClick={saveOutfit}>
              <Save size={14} /> Сохранить образ
            </button>
            <button className="btn-primary h-9 text-[12px]" onClick={() => toPack({ parts })} disabled={Object.keys(parts).length === 0} title="Добавить все вещи этого образа в свой пак">
              <PackagePlus size={14} /> Вещи образа — в пак
            </button>
          </div>

          {outfits.length > 0 && (
            <div className="max-h-[180px] overflow-y-auto rounded-xl border border-line bg-elevated p-2">
              {outfits.map((o) => (
                <div key={o.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-white/5">
                  <button
                    className="min-w-0 flex-1 truncate text-left text-[12px] text-zinc-200"
                    onClick={() => {
                      setGender(o.gender)
                      setParts(o.parts)
                      setName(o.name)
                    }}
                    title="Надеть"
                  >
                    {o.name} <span className="text-dim">· {o.gender === 'male' ? 'муж' : 'жен'} · {Object.keys(o.parts).length} вещей</span>
                  </button>
                  <button className="btn-ghost h-7 px-2 text-[11px]" onClick={() => toPack(o)} title="Все вещи образа — в пак">
                    <PackagePlus size={12} />
                  </button>
                  <button
                    className="btn-ghost h-7 px-2 text-[11px] hover:text-red-300"
                    onClick={() => {
                      const next = outfits.filter((x) => x.id !== o.id)
                      setOutfits(next)
                      store(next)
                    }}
                    title="Удалить образ"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
