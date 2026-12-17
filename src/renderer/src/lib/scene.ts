import * as THREE from 'three'

export type SceneKind = 'clothing' | 'vehicle' | 'object' | 'world' | 'ped'

export interface PaintColors {
  /** null — заводской цвет из DLC */
  primary?: string | null
  wheel?: string | null
}

/**
 * Перекраска: материалы paint_primary/paint_secondary — кузов, paint_wheel — диски
 * (имена задаёт движок при экспорте; заводские цвета уже записаны в материал).
 */
export function applyPaint(root: THREE.Object3D, colors: PaintColors): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    for (const m of mats) {
      const std = m as THREE.MeshStandardMaterial
      if (!std?.name?.startsWith('paint')) continue
      if (!std.userData.baseColor) std.userData.baseColor = std.color.clone()
      const want = std.name === 'paint_wheel' ? colors.wheel : colors.primary
      std.color = want ? new THREE.Color(want) : (std.userData.baseColor as THREE.Color).clone()
      std.needsUpdate = true
    }
  })
}

/** Подготовка материалов GTA для three.js: прозрачность, отражения без «молочной дымки». */
export function prepareMaterials(root: THREE.Object3D): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    mesh.frustumCulled = false
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    for (const m of mats) {
      const std = m as THREE.MeshStandardMaterial
      if (std.transparent) {
        std.depthWrite = false
        mesh.renderOrder = 2
      }
      if (std.name === 'glass') {
        std.envMapIntensity = 0.9
        std.opacity = 0.6
      } else if (std.name?.startsWith('paint')) {
        std.envMapIntensity = 0.55
      } else if ((std.metalness ?? 0) >= 0.5) {
        // хром / металл — отражения нужны, иначе выглядит серым
        std.envMapIntensity = 1.0
      } else {
        // матовые детали: отражения окружения почти не нужны — иначе всё «светлеет»
        std.envMapIntensity = 0.25
      }
    }
  })
}

/**
 * Ставит камеру так, чтобы модель целиком попала в кадр.
 * После перевода Z-up → Y-up машины смотрят в −Z, а педы — в +Z.
 */
export function frame(
  camera: THREE.PerspectiveCamera,
  root: THREE.Object3D,
  kind: SceneKind,
  aspect: number,
  /** >1 — дальше (запас по краям) */
  pad = 1
): { center: THREE.Vector3; radius: number } {
  root.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(root, true)
  const center = box.getCenter(new THREE.Vector3())
  const size = box.getSize(new THREE.Vector3())
  const radius = Math.max(0.05, size.length() / 2)

  const az = THREE.MathUtils.degToRad(kind === 'vehicle' ? 38 : kind === 'world' ? 35 : kind === 'object' ? 30 : 18)
  const el = THREE.MathUtils.degToRad(kind === 'vehicle' ? 16 : kind === 'world' ? 40 : kind === 'object' ? 20 : 6)
  const vfov = THREE.MathUtils.degToRad(camera.fov)
  const hfov = 2 * Math.atan(Math.tan(vfov / 2) * aspect)
  const fit = Math.min(vfov, hfov)
  const k = kind === 'vehicle' ? 0.66 : kind === 'world' ? 0.75 : kind === 'object' ? 0.8 : 0.86
  const dist = (radius / Math.sin(fit / 2)) * k * pad

  const side = kind === 'clothing' ? 1 : -1
  camera.position.set(
    center.x + side * Math.sin(az) * Math.cos(el) * dist,
    center.y + Math.sin(el) * dist,
    center.z + side * Math.cos(az) * Math.cos(el) * dist
  )
  camera.near = Math.max(0.01, dist / 200)
  camera.far = dist * 50
  camera.lookAt(center)
  camera.updateProjectionMatrix()
  return { center, radius }
}

export const TONE = THREE.NeutralToneMapping
export const EXPOSURE = 1.0
/** Интенсивность окружения (RoomEnvironment) */
export const ENV_INTENSITY = 0.6

export function addLights(scene: THREE.Scene): void {
  scene.add(new THREE.HemisphereLight(0xffffff, 0x202024, 0.55))
  const key = new THREE.DirectionalLight(0xffffff, 2.0)
  key.position.set(-3, 5, -4)
  scene.add(key)
  const fill = new THREE.DirectionalLight(0xd6e4ff, 0.6)
  fill.position.set(4, 2, 5)
  scene.add(fill)
}
