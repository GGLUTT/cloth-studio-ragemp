import type { RmCategory, RmDetection } from '@shared/ragemp'

/** ResourceClassifier — категория для раскладки выгрузки и интеграции с Cloth Studio. */
export function classify(d: RmDetection, originalPath: string | null): RmCategory {
  const p = (originalPath ?? '').toLowerCase().replace(/\\/g, '/')
  if (p.includes('dlcpacks/') || p.endsWith('dlc.rpf')) return 'dlc'
  if (/\.(ydd|ydr|yft|ybn|ycd|ymap|ytyp|ymt|ypt|ynd|ynv)$/.test(p)) return 'models'
  if (/\.ytd$/.test(p)) return 'textures'
  switch (d.format) {
    case 'rpf':
      return 'dlc'
    case 'rsc7': {
      const types = String(d.meta?.types ?? '')
      return types === 'ytd' ? 'textures' : 'models'
    }
    case 'pso':
      return 'models'
    case 'javascript':
    case 'typescript':
    case 'json':
    case 'xml':
    case 'text':
      // внутри CEF-папки это ресурсы интерфейса; иначе клиентские скрипты
      return isCefPath(p) ? 'cef' : 'client'
    case 'html':
    case 'css':
      return 'cef'
    case 'png':
    case 'jpeg':
    case 'webp':
    case 'gif':
    case 'bmp':
    case 'ico':
    case 'svg':
      return isCefPath(p) || !p ? 'images' : 'cef'
    case 'dds':
      return 'textures'
    case 'ttf':
    case 'otf':
    case 'woff':
    case 'woff2':
      return 'fonts'
    case 'unknown':
      return 'unknown'
    default:
      return 'binary'
  }
}

function isCefPath(p: string): boolean {
  return /(^|\/)(cef|ui|html|browser|web|interface|frontend)(\/|$)/.test(p)
}

/** Папка выгрузки для категории */
export function categoryDir(c: RmCategory): string {
  switch (c) {
    case 'client':
      return 'client'
    case 'cef':
      return 'cef'
    case 'dlc':
      return 'dlc'
    case 'textures':
      return 'textures'
    case 'models':
      return 'models'
    case 'images':
    case 'fonts':
    case 'binary':
      return 'client'
    default:
      return 'unknown'
  }
}
