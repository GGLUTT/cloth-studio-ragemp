/**
 * Материалы ткани для своей расцветки: процедурные бесшовные узоры (плетение, ворс, рип-стоп, саржа, кожа…),
 * которые «запекаются» в текстуру расцветки поверх цвета. Модель вещи не меняется — поэтому это безопасно
 * для игры: результат — обычная текстура расцветки.
 */

export type MaterialId = 'none' | 'knit' | 'wool' | 'nylon' | 'denim' | 'leather' | 'suede' | 'silk' | 'fleece' | 'neon'

export const MATERIALS: { id: MaterialId; label: string; hint: string }[] = [
  { id: 'none', label: 'Как есть', hint: 'Без изменения фактуры' },
  { id: 'knit', label: 'Вязаная', hint: 'Петли вязки рядами — свитер, шапка' },
  { id: 'wool', label: 'Шерсть', hint: 'Мягкий ворс и волокна' },
  { id: 'fleece', label: 'Флис', hint: 'Пушистый мягкий ворс' },
  { id: 'nylon', label: 'Нейлон', hint: 'Рип-стоп сетка и гладкий блеск — пуховики, ветровки' },
  { id: 'denim', label: 'Джинса', hint: 'Диагональная саржа и потёртость' },
  { id: 'leather', label: 'Кожа', hint: 'Мелкие складки кожи и блеск' },
  { id: 'suede', label: 'Замша', hint: 'Бархатистая матовая поверхность' },
  { id: 'silk', label: 'Шёлк', hint: 'Гладкий переливающийся блеск' },
  { id: 'neon', label: 'Неон', hint: 'Яркие насыщенные цвета. В игре не светится в темноте — это вид, а не свет' }
]

const T = 256 // сторона бесшовной плитки узора

/** Детерминированный шум 0..1 по целым координатам (периодичный по p) */
function hash(x: number, y: number, p: number, seed: number): number {
  x = ((x % p) + p) % p
  y = ((y % p) + p) % p
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0
  h = (h ^ (h >>> 13)) * 1274126177
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295
}

/** Бесшовный value-noise: период p клеток на плитку */
function noise(x: number, y: number, p: number, seed: number): number {
  const fx = (x / T) * p, fy = (y / T) * p
  const x0 = Math.floor(fx), y0 = Math.floor(fy)
  const tx = fx - x0, ty = fy - y0
  const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty)
  const a = hash(x0, y0, p, seed), b = hash(x0 + 1, y0, p, seed)
  const c = hash(x0, y0 + 1, p, seed), d = hash(x0 + 1, y0 + 1, p, seed)
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy
}

function fbm(x: number, y: number, base: number, oct: number, seed: number): number {
  let v = 0, amp = 0.5, sum = 0, p = base
  for (let o = 0; o < oct; o++) {
    v += noise(x, y, p, seed + o) * amp
    sum += amp
    amp *= 0.5
    p *= 2
  }
  return v / sum
}

interface Tile {
  /** множитель яркости (≈1 — без изменений) */
  lum: Float32Array
  /** блик 0..1 (добавляется светом) */
  spec: Float32Array
}

const cache = new Map<MaterialId, Tile>()

function buildTile(id: MaterialId): Tile {
  const lum = new Float32Array(T * T).fill(1)
  const spec = new Float32Array(T * T)
  for (let y = 0; y < T; y++)
    for (let x = 0; x < T; x++) {
      const i = y * T + x
      let l = 1, s = 0
      switch (id) {
        case 'knit': {
          // петли: столбики «V» из двух наклонных долек, ряды со сдвигом
          const cw = 16, ch = 20
          const u = (x % cw) / cw, v = (y % ch) / ch
          const s1 = Math.exp(-((u - (0.3 + 0.22 * (v - 0.5))) ** 2) / 0.011)
          const s2 = Math.exp(-((u - (0.7 - 0.22 * (v - 0.5))) ** 2) / 0.011)
          const loop = Math.max(s1, s2) * (0.55 + 0.45 * Math.sin(Math.PI * v))
          l = 0.6 + 0.55 * loop + (fbm(x, y, 32, 2, 3) - 0.5) * 0.12
          s = loop * 0.15
          break
        }
        case 'wool': {
          const soft = fbm(x, y, 16, 4, 7)
          const fiber = noise(x * 6, y * 1.2, 64, 11) // вытянутые волокна
          l = 0.82 + soft * 0.24 + (fiber - 0.5) * 0.18
          break
        }
        case 'fleece': {
          const tufts = fbm(x, y, 24, 3, 21)
          l = 0.86 + tufts * 0.26 + (noise(x, y, 128, 23) - 0.5) * 0.1
          break
        }
        case 'nylon': {
          // рип-стоп: усиленная сетка каждые 12 px + мелкая нить
          const grid = x % 12 === 0 || y % 12 === 0 ? 1 : 0
          l = 0.96 + grid * 0.1 + (noise(x, y, 128, 31) - 0.5) * 0.05
          s = 0.25 + 0.75 * Math.pow(0.5 + 0.5 * Math.sin(((x + y) / T) * Math.PI * 2), 6)
          break
        }
        case 'denim': {
          // саржа 2/1 по диагонали + вертикальные потёртости
          const tw = ((x + y * 2) % 6) / 6
          const line = tw < 0.5 ? 1 : 0
          const streak = fbm(x * 0.3, y * 3, 8, 3, 41)
          l = 0.84 + line * 0.18 + (streak - 0.5) * 0.22
          break
        }
        case 'leather': {
          // клеточный шум: складки на границах «зёрен»
          const cell = 24
          const gx = Math.floor(x / cell), gy = Math.floor(y / cell)
          let f1 = 1e9, f2 = 1e9
          for (let oy = -1; oy <= 1; oy++)
            for (let ox = -1; ox <= 1; ox++) {
              const cx = (gx + ox) * cell + hash(gx + ox, gy + oy, T / cell, 51) * cell
              const cy = (gy + oy) * cell + hash(gx + ox, gy + oy, T / cell, 52) * cell
              const d = Math.hypot(x - cx, y - cy)
              if (d < f1) { f2 = f1; f1 = d } else if (d < f2) f2 = d
            }
          const crease = Math.min(1, (f2 - f1) / 5)
          l = 0.78 + crease * 0.28 + (noise(x, y, 96, 53) - 0.5) * 0.06
          s = crease * 0.45
          break
        }
        case 'suede': {
          l = 0.9 + (fbm(x, y, 64, 3, 61) - 0.5) * 0.18 + (noise(x * 2, y * 0.6, 96, 63) - 0.5) * 0.06
          break
        }
        case 'silk': {
          const w = fbm(x, y, 3, 3, 71)
          l = 0.92 + w * 0.14
          s = Math.pow(0.5 + 0.5 * Math.sin(w * Math.PI * 4 + (x / T) * Math.PI * 2), 4)
          break
        }
        default:
          break
      }
      lum[i] = l
      spec[i] = s
    }
  return { lum, spec }
}

function tile(id: MaterialId): Tile {
  let t = cache.get(id)
  if (!t) {
    t = buildTile(id)
    cache.set(id, t)
  }
  return t
}

export interface MaterialOptions {
  id: MaterialId
  /** 0..1.5 — сила фактуры */
  strength: number
  /** масштаб узора: 1 — обычный, больше — крупнее */
  scale: number
}

/**
 * Наложить материал на пиксели (RGBA, w×h). texPerPx — сколько пикселей полной текстуры в одном пикселе
 * (для предпросмотра в уменьшенном виде узор остаётся той же плотности, что в итоге).
 */
export function applyMaterial(px: Uint8ClampedArray, w: number, h: number, m: MaterialOptions, texPerPx = 1): void {
  if (m.id === 'none' || m.strength <= 0) return
  if (m.id === 'neon') {
    // альфа у текстур одежды часто не прозрачность (вещь в игре сплошная) — обрабатываем все пиксели
    for (let i = 0; i < px.length; i += 4) {
      let r = px[i] / 255, g = px[i + 1] / 255, b = px[i + 2] / 255
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b)
      if (mx <= 0.001) continue
      // насыщенность → 1, яркость вверх
      const k = m.strength
      const sat = mx - mn
      const boost = Math.min(1.9, 1 + 0.9 * k)
      r = mx - (mx - r) * Math.min(3, 1 + (1 - sat) * 2 * k)
      g = mx - (mx - g) * Math.min(3, 1 + (1 - sat) * 2 * k)
      b = mx - (mx - b) * Math.min(3, 1 + (1 - sat) * 2 * k)
      px[i] = Math.max(0, Math.min(255, r * boost * 255))
      px[i + 1] = Math.max(0, Math.min(255, g * boost * 255))
      px[i + 2] = Math.max(0, Math.min(255, b * boost * 255))
    }
    return
  }
  const t = tile(m.id)
  // одна плитка узора ≈ 1/6 ширины типичной текстуры 1024 при масштабе 1
  const tilePx = 170 * Math.max(0.2, m.scale)
  const k = T / tilePx
  for (let y = 0; y < h; y++) {
    const ty = Math.floor(y * texPerPx * k) % T
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const tx = Math.floor(x * texPerPx * k) % T
      const j = ty * T + tx
      const l = 1 + (t.lum[j] - 1) * m.strength
      const s = t.spec[j] * m.strength * 60
      px[i] = Math.min(255, px[i] * l + s)
      px[i + 1] = Math.min(255, px[i + 1] * l + s)
      px[i + 2] = Math.min(255, px[i + 2] * l + s)
    }
  }
}

/**
 * Перекрасить вещь в цвет со складками и тенями оригинала (яркость оригинала / средняя яркость).
 * amount 0..1 — сила перекраски.
 */
export function tint(px: Uint8ClampedArray, hex: string, amount: number): void {
  if (amount <= 0) return
  const c = parseInt(hex.replace('#', ''), 16)
  const cr = (c >> 16) & 255, cg = (c >> 8) & 255, cb = c & 255
  const lum = (i: number): number => 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]
  // «подъём» тёмного: у чёрной вещи иначе цвет не проявится — тени остаются мягкими
  const LIFT = 48
  let mean = 0
  for (let i = 0; i < px.length; i += 4) mean += lum(i)
  mean = mean / Math.max(1, px.length / 4)
  for (let i = 0; i < px.length; i += 4) {
    const s = Math.min(1.8, Math.max(0.3, (lum(i) + LIFT) / (mean + LIFT)))
    px[i] = px[i] + (Math.min(255, cr * s) - px[i]) * amount
    px[i + 1] = px[i + 1] + (Math.min(255, cg * s) - px[i + 1]) * amount
    px[i + 2] = px[i + 2] + (Math.min(255, cb * s) - px[i + 2]) * amount
  }
}
