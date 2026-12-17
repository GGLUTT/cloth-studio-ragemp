import type { ClothingItem, ComponentSlot } from './types'

const pad3 = (n: number): string => String(n).padStart(3, '0')
export const letter = (i: number): string => String.fromCharCode(97 + i) // 0 → a

/** jbib_139_u.ydd → "u"; p_head_012.ydd → "" */
export function modelSuffix(modelFile: string): string {
  const m = /_\d{3}_([a-z]+)\.ydd$/i.exec(modelFile)
  return m ? m[1].toLowerCase() : ''
}

/** Суффикс модели → суффикс текстуры (как в оригинальных ресурсах R*) */
export function textureSuffix(suffix: string): string {
  switch (suffix) {
    case 'u': return 'uni'
    case 'r': return 'whi'
    case 'm': return 'uni'
    default: return suffix
  }
}

const isProp = (slot: ComponentSlot): boolean => slot.startsWith('p_')

export function modelName(slot: ComponentSlot, index: number, suffix: string): string {
  return isProp(slot) || !suffix ? `${slot}_${pad3(index)}.ydd` : `${slot}_${pad3(index)}_${suffix}.ydd`
}

export function textureName(slot: ComponentSlot, index: number, tex: number, suffix: string): string {
  return isProp(slot) || !suffix
    ? `${slot}_diff_${pad3(index)}_${letter(tex)}.ytd`
    : `${slot}_diff_${pad3(index)}_${letter(tex)}_${textureSuffix(suffix)}.ytd`
}

export interface ReindexEntry {
  itemId: string
  title: string
  gender: ClothingItem['gender']
  slot: ComponentSlot
  from: { pack: string; model: string; textures: string[] }
  to: { drawable: number; model: string; textures: string[] }
}

/**
 * Перенумерация выбранных вещей: для каждой пары (пол, слот) — с нуля,
 * в порядке выбора. Возвращает таблицу old → new для build_report.json.
 */
export function reindex(items: ClothingItem[]): ReindexEntry[] {
  const counters = new Map<string, number>()
  return items.map((item) => {
    const key = `${item.gender}:${item.slot}`
    const idx = counters.get(key) ?? 0
    counters.set(key, idx + 1)
    const suffix = modelSuffix(item.modelFile)
    return {
      itemId: item.id,
      title: item.title,
      gender: item.gender,
      slot: item.slot,
      from: { pack: item.sourcePack, model: item.modelFile, textures: item.textures.map((t) => t.file) },
      to: {
        drawable: idx,
        model: modelName(item.slot, idx, suffix),
        textures: item.textures.map((t) => textureName(item.slot, idx, t.index, suffix))
      }
    }
  })
}
