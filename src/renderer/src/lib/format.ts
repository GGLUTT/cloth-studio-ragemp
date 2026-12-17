const intFmt = new Intl.NumberFormat('ru-RU')

export const formatInt = (n: number): string => intFmt.format(n)

/** Русское склонение: plural(5, ['вещь', 'вещи', 'вещей']) → «вещей» */
export function plural(n: number, forms: [string, string, string]): string {
  const a = Math.abs(n) % 100
  const b = a % 10
  if (a > 10 && a < 20) return forms[2]
  if (b > 1 && b < 5) return forms[1]
  if (b === 1) return forms[0]
  return forms[2]
}

export const countLabel = (n: number, forms: [string, string, string]): string =>
  `${formatInt(n)} ${plural(n, forms)}`

export function formatSize(bytes: number): string {
  const mb = bytes / 1024 / 1024
  if (mb < 0.1) return `${Math.max(1, Math.round(bytes / 1024))} КБ`
  return `${mb.toFixed(1).replace('.', ',')} МБ`
}

export const pad2 = (n: number): string => String(n).padStart(2, '0')

/** Имя файла без расширения: jbib_diff_139_a_uni.ytd → jbib_diff_139_a_uni */
export const stripExt = (file: string): string => file.replace(/\.[^.]+$/, '')

export function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
}

/** Стабильный хэш строки → число (для цвета заглушек) */
export function hash(str: string): number {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/** Размер как в файловых менеджерах: 64762 KiB / 1,2 MiB */
export function formatKiB(bytes: number): string {
  if (bytes === 0) return '0 B'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KiB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MiB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2).replace('.', ',')} GiB`
}
