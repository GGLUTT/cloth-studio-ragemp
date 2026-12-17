import * as THREE from 'three'
import type { MapBuildObject, MapSceneObject } from '@shared/types'

/** Поворот GTA (Z вверх) → редактор/three.js (Y вверх): (x, y, z) → (x, z, −y) */
const C = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2)
const Cinv = C.clone().invert()

/** Объект редактора → координаты игры для сборки ymap */
export function toGta(o: MapSceneObject): MapBuildObject {
  const [x, y, z] = o.position
  const q3 = new THREE.Quaternion().setFromEuler(new THREE.Euler(...o.rotation, 'XYZ'))
  const qg = Cinv.clone().multiply(q3).multiply(C)
  return {
    kind: o.kind,
    name: o.name,
    position: [x, -z, y],
    rotation: [qg.x, qg.y, qg.z, qg.w],
    scale: o.scale,
    photoId: o.photoId ?? null
  }
}

/**
 * Картинка → RGBA степени двойки. maxSize — предел стороны (для фото-пропов 1024, для винилов 2048).
 * Стороны — степени двойки (так требует движок игры). Для винилов округляем ВВЕРХ (1500 → 2048), чтобы не терять детали;
 * для фото-пропов — как раньше, к ближайшей.
 */
export async function imageToTexture(file: File, maxSize = 1024): Promise<{ width: number; height: number; rgba: ArrayBuffer; png: ArrayBuffer; aspect: number }> {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image()
      i.onload = () => resolve(i)
      i.onerror = () => reject(new Error('Не удалось открыть изображение'))
      i.src = url
    })
    const round = maxSize > 1024 ? (x: number): number => Math.ceil(x - 0.05) : Math.round
    const pot = (n: number): number => Math.min(maxSize, Math.max(16, 2 ** round(Math.log2(n))))
    const width = pot(img.naturalWidth)
    const height = pot(img.naturalHeight)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, 0, 0, width, height)
    const rgba = ctx.getImageData(0, 0, width, height).data.buffer.slice(0)
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/png'))
    return { width, height, rgba, png: await blob.arrayBuffer(), aspect: img.naturalWidth / img.naturalHeight }
  } finally {
    URL.revokeObjectURL(url)
  }
}
