import { useCallback, useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import { ImagePlus, Loader2, Maximize2, RotateCw, Save, X } from 'lucide-react'
import type { ClothingItem } from '@shared/types'
import { cleanError } from '../../hooks/useBuildDlc'
import { useApp } from '../../store/useApp'
import { applyMaterial, MATERIALS, tint, type MaterialOptions } from '../../lib/materials'

interface Recolor {
  on: boolean
  color: string
  amount: number
}

/** Весь конвейер: перекраска → фото → материал ткани. texPerPx — пикселей полной текстуры в пикселе (для предпросмотра). */
function render(base: Uint8ClampedArray, w: number, h: number, layer: Layer | null, mode: Mode, rc: Recolor, mat: MaterialOptions, texPerPx: number): Uint8ClampedArray {
  let src = base
  if (rc.on) {
    src = new Uint8ClampedArray(base)
    tint(src, rc.color, rc.amount)
  }
  const out = compose(src, w, h, layer, mode)
  applyMaterial(out, w, h, mat, texPerPx)
  return out
}

type Mode = 'fabric' | 'normal' | 'multiply'

const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: 'fabric', label: 'Ткань', hint: 'Цвета фото, а складки и тени — от оригинала. Лучший вариант почти всегда' },
  { id: 'normal', label: 'Обычный', hint: 'Фото поверх как есть' },
  { id: 'multiply', label: 'Умножение', hint: 'Фото «впитывается» в ткань — для светлых вещей' }
]

interface Layer {
  img: HTMLImageElement
  cx: number // центр фото в пикселях текстуры
  cy: number
  scale: number // пикселей текстуры на пиксель фото
  rot: number // градусы
  opacity: number
}

const loadImage = (src: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const i = new Image()
    i.onload = () => resolve(i)
    i.onerror = () => reject(new Error('Не удалось открыть изображение'))
    i.src = src
  })

/**
 * Смешивание фото с текстурой вещи (размер w×h). base — пиксели исходной расцветки.
 * «Ткань»: цвет фото × (яркость оригинала / средняя яркость под фото) — складки и тени сохраняются даже на тёмных вещах.
 */
function compose(base: Uint8ClampedArray, w: number, h: number, layer: Layer | null, mode: Mode): Uint8ClampedArray {
  const out = new Uint8ClampedArray(base)
  if (!layer) return out
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.translate(layer.cx, layer.cy)
  ctx.rotate((layer.rot * Math.PI) / 180)
  ctx.scale(layer.scale, layer.scale)
  ctx.drawImage(layer.img, -layer.img.naturalWidth / 2, -layer.img.naturalHeight / 2)
  const ph = ctx.getImageData(0, 0, w, h).data

  const lum = (i: number): number => 0.2126 * base[i] + 0.7152 * base[i + 1] + 0.0722 * base[i + 2]
  let mean = 0
  let n = 0
  if (mode === 'fabric') {
    for (let i = 0; i < ph.length; i += 4)
      if (ph[i + 3] > 8) {
        mean += lum(i)
        n++
      }
    mean = n ? Math.max(8, mean / n) : 128
  }
  for (let i = 0; i < ph.length; i += 4) {
    const a = (ph[i + 3] / 255) * layer.opacity
    if (a <= 0) continue
    let r = ph[i], g = ph[i + 1], b = ph[i + 2]
    if (mode === 'fabric') {
      const s = Math.min(1.8, Math.max(0.3, lum(i) / mean))
      r *= s
      g *= s
      b *= s
    } else if (mode === 'multiply') {
      r = (r * base[i]) / 255
      g = (g * base[i + 1]) / 255
      b = (b * base[i + 2]) / 255
    }
    out[i] = base[i] + (r - base[i]) * a
    out[i + 1] = base[i + 1] + (g - base[i + 1]) * a
    out[i + 2] = base[i + 2] + (b - base[i + 2]) * a
    // альфа оригинала не трогаем — прозрачные места вещи остаются прозрачными
  }
  return out
}

/** Редактор своей расцветки: развёртка вещи + фото поверх (двигать мышью, колесо — размер, Shift+колесо — поворот). */
export function CustomTextureEditor({
  item, baseTexture, onClose, onSaved
}: {
  item: ClothingItem
  baseTexture: number
  onClose(): void
  onSaved(textureIndex: number, textures: { index: number; file: string }[]): void
}) {
  const toast = useApp((s) => s.toast)
  const view = useRef<HTMLCanvasElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const basePx = useRef<Uint8ClampedArray | null>(null)
  const smallBase = useRef<{ px: Uint8ClampedArray; w: number; h: number } | null>(null)
  const [layer, setLayer] = useState<Layer | null>(null)
  const [mode, setMode] = useState<Mode>('fabric')
  const [recolor, setRecolor] = useState<Recolor>({ on: false, color: '#2b59c3', amount: 1 })
  const [material, setMaterial] = useState<MaterialOptions>({ id: 'none', strength: 0.8, scale: 1 })
  const changed = !!layer || recolor.on || material.id !== 'none'
  const [busy, setBusy] = useState<string | null>('Загрузка текстуры вещи…')
  const drag = useRef<{ x: number; y: number } | null>(null)

  const VIEW = 560
  const k = size ? Math.min(VIEW / size.w, VIEW / size.h) : 1 // масштаб «текстура → экран»

  // исходная текстура вещи
  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const r = await window.clothStudio.engine.textureDiffuse(item.id, baseTexture)
        const url = URL.createObjectURL(new Blob([r.png], { type: 'image/png' }))
        const img = await loadImage(url).finally(() => setTimeout(() => URL.revokeObjectURL(url), 1000))
        if (!alive) return
        const w = r.width, h = r.height
        const c = document.createElement('canvas')
        c.width = w
        c.height = h
        const ctx = c.getContext('2d', { willReadFrequently: true })!
        ctx.drawImage(img, 0, 0)
        basePx.current = ctx.getImageData(0, 0, w, h).data
        const kk = Math.min(VIEW / w, VIEW / h)
        const sw = Math.max(1, Math.round(w * kk)), sh = Math.max(1, Math.round(h * kk))
        const s = document.createElement('canvas')
        s.width = sw
        s.height = sh
        const sctx = s.getContext('2d', { willReadFrequently: true })!
        sctx.drawImage(img, 0, 0, sw, sh)
        smallBase.current = { px: sctx.getImageData(0, 0, sw, sh).data, w: sw, h: sh }
        setSize({ w, h })
        setBusy(null)
      } catch (e) {
        toast(cleanError(e), 'error')
        onClose()
      }
    })()
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id, baseTexture])

  // предпросмотр в уменьшенном масштабе
  const raf = useRef(0)
  const redraw = useCallback(() => {
    cancelAnimationFrame(raf.current)
    raf.current = requestAnimationFrame(() => {
      const c = view.current
      const sb = smallBase.current
      if (!c || !sb || !size) return
      c.width = sb.w
      c.height = sb.h
      const scaled = layer ? { ...layer, cx: layer.cx * k, cy: layer.cy * k, scale: layer.scale * k } : null
      const px = render(sb.px, sb.w, sb.h, scaled, mode, recolor, material, 1 / k)
      // в предпросмотре — без «прозрачности»: альфа текстур одежды обычно не прозрачность, вещь в игре сплошная
      for (let i = 3; i < px.length; i += 4) px[i] = 255
      c.getContext('2d')!.putImageData(new ImageData(px, sb.w, sb.h), 0, 0)
    })
  }, [layer, mode, size, k, recolor, material])
  useEffect(redraw, [redraw])

  const fit = (img: HTMLImageElement, cover: boolean): Layer => {
    const w = size!.w, h = size!.h
    const s = cover ? Math.max(w / img.naturalWidth, h / img.naturalHeight) : Math.min(w / img.naturalWidth, h / img.naturalHeight) * 0.5
    return { img, cx: w / 2, cy: h / 2, scale: s, rot: 0, opacity: 1 }
  }

  const upload = async (f: File | undefined): Promise<void> => {
    if (!f || !size) return
    const url = URL.createObjectURL(f)
    try {
      const img = await loadImage(url)
      setLayer(fit(img, false))
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  const patch = (p: Partial<Layer>): void => setLayer((l) => (l ? { ...l, ...p } : l))

  const save = async (): Promise<void> => {
    if (!changed || !size || !basePx.current) return
    setBusy('Собираю расцветку…')
    try {
      const px = render(basePx.current, size.w, size.h, layer, mode, recolor, material, 1)
      const r = await window.clothStudio.engine.textureCustom(item.id, baseTexture, px.buffer.slice(0) as ArrayBuffer, size.w, size.h)
      toast(`Своя расцветка сохранена — №${r.textureIndex + 1}. В пак войдёт как обычная`, 'success')
      onSaved(r.textureIndex, r.textures)
    } catch (e) {
      toast(cleanError(e), 'error')
      setBusy(null)
    }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="flex max-h-[96vh] w-[900px] max-w-[96vw] flex-col rounded-xl border border-line bg-[#121215] shadow-2xl">
        <div className="flex items-center justify-between border-b border-line px-5 py-3">
          <div>
            <div className="text-[14px] font-semibold text-white">Своя расцветка: фото, цвет и материал</div>
            <div className="text-[11.5px] text-muted">
              {item.title} · на основе расцветки {baseTexture + 1}
              {size ? ` · ${size.w}×${size.h}` : ''}
            </div>
          </div>
          <button className="btn-ghost h-8 w-8 p-0" onClick={onClose} title="Закрыть">
            <X size={16} />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 gap-4 p-4">
          <div className="relative grid shrink-0 place-items-center rounded-lg bg-[repeating-conic-gradient(#1d1d22_0%_25%,#16161a_0%_50%)] [background-size:20px_20px]" style={{ width: VIEW, height: VIEW }}>
            {busy && !size ? (
              <div className="flex items-center gap-2 text-[12px] text-muted">
                <Loader2 size={14} className="animate-spin" /> {busy}
              </div>
            ) : (
              <canvas
                ref={view}
                className={clsx('max-h-full max-w-full', layer ? 'cursor-move' : 'cursor-default')}
                onPointerDown={(e) => {
                  if (!layer) return
                  ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
                  drag.current = { x: e.clientX, y: e.clientY }
                }}
                onPointerMove={(e) => {
                  if (!drag.current || !layer) return
                  const dx = (e.clientX - drag.current.x) / k
                  const dy = (e.clientY - drag.current.y) / k
                  drag.current = { x: e.clientX, y: e.clientY }
                  patch({ cx: layer.cx + dx, cy: layer.cy + dy })
                }}
                onPointerUp={() => (drag.current = null)}
                onWheel={(e) => {
                  if (!layer) return
                  const d = Math.sign(e.deltaY)
                  if (e.shiftKey) patch({ rot: layer.rot + d * 3 })
                  else patch({ scale: Math.max(0.01, layer.scale * (d < 0 ? 1.06 : 1 / 1.06)) })
                }}
              />
            )}
            {size && !layer && (
              <div className="pointer-events-none absolute bottom-3 left-3 right-3 rounded bg-black/60 px-2 py-1.5 text-center text-[11px] text-zinc-300">
                Это развёртка вещи: каждая часть картинки ложится на свою часть одежды. Загрузи фото, перекрась или выбери материал справа.
              </div>
            )}
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto">
            <button className="btn-primary h-10 text-[12.5px]" onClick={() => file.current?.click()} disabled={!size || !!busy}>
              <ImagePlus size={15} /> {layer ? 'Другое фото' : 'Загрузить фото'}
            </button>
            <input ref={file} type="file" accept="image/*" hidden onChange={(e) => upload(e.target.files?.[0])} />

            {layer && (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <button className="btn-ghost h-8 text-[11.5px]" onClick={() => setLayer({ ...fit(layer.img, true), opacity: layer.opacity })} title="Растянуть фото на всю текстуру">
                    <Maximize2 size={13} /> На всю вещь
                  </button>
                  <button className="btn-ghost h-8 text-[11.5px]" onClick={() => patch({ rot: (layer.rot + 90) % 360 })}>
                    <RotateCw size={13} /> Повернуть 90°
                  </button>
                </div>

                <div>
                  <div className="mb-1.5 text-[11px] text-muted">Наложение</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {MODES.map((m) => (
                      <button
                        key={m.id}
                        title={m.hint}
                        onClick={() => setMode(m.id)}
                        className={clsx('rounded-md border px-2 py-1.5 text-[11.5px]', mode === m.id ? 'border-accent bg-accent/15 text-white' : 'border-line bg-base text-zinc-300 hover:text-white')}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                  <div className="mt-1 text-[10.5px] leading-snug text-dim">{MODES.find((m) => m.id === mode)?.hint}</div>
                </div>

                <Range label="Размер" value={layer.scale} min={0.02} max={Math.max(4, layer.scale * 2)} step={0.01} onChange={(v) => patch({ scale: v })} fmt={(v) => `${Math.round(v * 100)}%`} />
                <Range label="Поворот" value={layer.rot} min={-180} max={180} step={1} onChange={(v) => patch({ rot: v })} fmt={(v) => `${Math.round(v)}°`} />
                <Range label="Прозрачность" value={layer.opacity} min={0.05} max={1} step={0.01} onChange={(v) => patch({ opacity: v })} fmt={(v) => `${Math.round(v * 100)}%`} />

                <div className="rounded-md border border-line bg-base px-2.5 py-2 text-[10.5px] leading-relaxed text-muted">
                  <b className="text-zinc-200">Тяни мышью</b> — двигать · <b className="text-zinc-200">колесо</b> — размер · <b className="text-zinc-200">Shift + колесо</b> — поворот
                </div>
              </>
            )}

            <div className="rounded-lg border border-line bg-base p-2.5">
              <label className="flex items-center gap-2 text-[11.5px] text-zinc-200">
                <input type="checkbox" checked={recolor.on} onChange={(e) => setRecolor({ ...recolor, on: e.target.checked })} className="accent-[#2563eb]" />
                Перекрасить вещь
                <input
                  type="color"
                  value={recolor.color}
                  onChange={(e) => setRecolor({ ...recolor, color: e.target.value, on: true })}
                  className="ml-auto h-6 w-10 cursor-pointer rounded border border-line bg-transparent"
                  title="Цвет — складки и тени остаются от оригинала"
                />
              </label>
              {recolor.on && (
                <div className="mt-2">
                  <Range label="Сила" value={recolor.amount} min={0.1} max={1} step={0.01} onChange={(v) => setRecolor({ ...recolor, amount: v })} fmt={(v) => `${Math.round(v * 100)}%`} />
                </div>
              )}
            </div>

            <div className="rounded-lg border border-line bg-base p-2.5">
              <div className="mb-1.5 text-[11px] text-muted">Материал ткани</div>
              <div className="grid grid-cols-5 gap-1">
                {MATERIALS.map((m) => (
                  <button
                    key={m.id}
                    title={m.hint}
                    onClick={() => setMaterial({ ...material, id: m.id })}
                    className={clsx('rounded border px-1 py-1 text-[10.5px]', material.id === m.id ? 'border-accent bg-accent/15 text-white' : 'border-line bg-elevated text-zinc-300 hover:text-white')}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <div className="mt-1 text-[10.5px] leading-snug text-dim">{MATERIALS.find((m) => m.id === material.id)?.hint}</div>
              {material.id !== 'none' && (
                <div className="mt-2 space-y-1.5">
                  <Range label="Сила" value={material.strength} min={0.1} max={1.5} step={0.01} onChange={(v) => setMaterial({ ...material, strength: v })} fmt={(v) => `${Math.round(v * 100)}%`} />
                  {material.id !== 'neon' && (
                    <Range label="Узор" value={material.scale} min={0.3} max={3} step={0.01} onChange={(v) => setMaterial({ ...material, scale: v })} fmt={(v) => `×${v.toFixed(2)}`} />
                  )}
                </div>
              )}
            </div>

            <div className="mt-auto rounded-md border border-line bg-base px-2.5 py-2 text-[10.5px] leading-relaxed text-dim">
              Расцветка сохраняется в полном разрешении текстуры ({size ? `${size.w}×${size.h}` : '…'}) без сжатия, с mip-уровнями.
              Она появится в списке расцветок вещи, её видно в 3D, и в пак она войдёт как обычная (до 26 расцветок на вещь).
            </div>
            <button className="btn-primary h-10 text-[12.5px]" onClick={save} disabled={!changed || !!busy}>
              {busy && size ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} {busy && size ? busy : 'Сохранить расцветку'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function Range({ label, value, min, max, step, onChange, fmt }: { label: string; value: number; min: number; max: number; step: number; onChange(v: number): void; fmt(v: number): string }) {
  return (
    <label className="flex items-center gap-2 text-[11px] text-muted">
      <span className="w-[78px] shrink-0">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="h-1 min-w-0 flex-1 accent-[#2563eb]" />
      <span className="w-11 shrink-0 text-right font-mono text-zinc-300">{fmt(value)}</span>
    </label>
  )
}
