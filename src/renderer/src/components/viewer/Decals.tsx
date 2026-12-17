import { useEffect, useMemo } from 'react'
import { useLoader } from '@react-three/fiber'
import * as THREE from 'three'
import { DecalGeometry } from 'three/examples/jsm/geometries/DecalGeometry.js'

/** Винил/стикер на кузове: точка и нормаль поверхности (в координатах модели), размер в метрах. */
export interface Vinyl {
  id: string
  url: string
  /** пиксели для выгрузки в игру */
  rawPath?: string
  texWidth?: number
  texHeight?: number
  aspect: number
  position: [number, number, number] | null
  normal: [number, number, number]
  size: number
  angle: number
  opacity: number
  mirror: boolean
  /** обтянуть весь кузов: картинка оборачивается по длине машины и через крышу с борта на борт */
  wrap?: boolean
}

/** Готовые сетки наклеек (для выгрузки в игру): `${id}:${mirrored}` → геометрии в координатах модели */
export const decalRegistry = new Map<string, THREE.BufferGeometry[]>()

/** Проецирует наклейки на все меши модели, которые попадают в «коробку» проектора. */
export function Decals({ root, vinyls, active = null }: { root: THREE.Object3D; vinyls: Vinyl[]; active?: string | null }) {
  return (
    <>
      {vinyls
        .filter((v) => v.position)
        .map((v) => (
          <group key={v.id}>
            <OneDecal root={root} v={v} mirrored={false} selected={active === v.id} />
            {v.mirror && <OneDecal root={root} v={v} mirrored selected={active === v.id} />}
          </group>
        ))}
    </>
  )
}

function OneDecal({ root, v, mirrored, selected }: { root: THREE.Object3D; v: Vinyl; mirrored: boolean; selected: boolean }) {
  const tex = useLoader(THREE.TextureLoader, v.url)

  const map = useMemo(() => {
    const t = tex.clone()
    t.colorSpace = THREE.SRGBColorSpace
    t.wrapS = THREE.RepeatWrapping
    if (mirrored) {
      t.repeat.x = -1
      t.offset.x = 1
    }
    t.needsUpdate = true
    return t
  }, [tex, mirrored])

  const material = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        map,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        roughness: 0.35,
        metalness: 0.1
      }),
    [map]
  )
  useEffect(() => {
    material.opacity = v.opacity
    // выбранный стикер слегка подсвечиваем
    material.emissive = new THREE.Color(selected ? 0x1d3fa0 : 0x000000)
    material.emissiveIntensity = selected ? 0.35 : 0
  }, [material, v.opacity, selected])

  const meshes = useMemo(() => {
    if (v.wrap) {
      if (mirrored) return []
      return wrapBody(root).map((g) => {
        const d = new THREE.Mesh(g, material)
        d.userData.isDecal = true
        d.userData.vinylId = v.id
        d.renderOrder = 3
        return d
      })
    }
    const [px, py, pz] = v.position!
    const [nx, ny, nz] = v.normal
    // зеркало — на другой борт (машина симметрична по X)
    const pos = new THREE.Vector3(mirrored ? -px : px, py, pz)
    const nrm = new THREE.Vector3(mirrored ? -nx : nx, ny, nz).normalize()
    const helper = new THREE.Object3D()
    helper.position.copy(pos)
    helper.lookAt(pos.clone().add(nrm))
    helper.rotateZ(THREE.MathUtils.degToRad(mirrored ? -v.angle : v.angle))
    const orientation = helper.rotation.clone()
    const size = new THREE.Vector3(v.size, v.size / Math.max(0.05, v.aspect), Math.max(0.3, v.size))
    const probe = new THREE.Box3().setFromCenterAndSize(pos, new THREE.Vector3(size.x, size.x, size.x).multiplyScalar(1.5))

    const res: THREE.Mesh[] = []
    root.updateMatrixWorld(true)
    // клеим на окрашенный кузов (paint_*); если кузов не задет — на остальные детали
    const candidates: THREE.Mesh[] = []
    root.traverse((o) => {
      const m = o as THREE.Mesh
      if (m.isMesh && !m.userData.isDecal) candidates.push(m)
    })
    const isPaint = (m: THREE.Mesh): boolean =>
      ((Array.isArray(m.material) ? m.material[0] : m.material) as THREE.Material)?.name?.startsWith('paint') ?? false
    const hits = (m: THREE.Mesh): boolean => {
      m.geometry.computeBoundingBox()
      return m.geometry.boundingBox!.clone().applyMatrix4(m.matrixWorld).intersectsBox(probe)
    }
    const paintHit = candidates.some((m) => isPaint(m) && hits(m))
    candidates.forEach((m) => {
      const mat = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial
      if (paintHit && !isPaint(m)) return
      if (mat?.name === 'glass' || mat?.name === 'tire' || mat?.transparent) return // на стёкла и шины не клеим
      m.geometry.computeBoundingBox()
      const bb = m.geometry.boundingBox!.clone().applyMatrix4(m.matrixWorld)
      if (!bb.intersectsBox(probe)) return
      try {
        const g = new DecalGeometry(m, pos, orientation, size)
        if (g.attributes.position.count === 0) return
        const d = new THREE.Mesh(g, material)
        d.userData.isDecal = true
        d.userData.vinylId = v.id
        d.renderOrder = 3
        res.push(d)
      } catch {
        /* у меша нет нормалей/UV — пропускаем */
      }
    })
    return res
  }, [root, v.position, v.normal, v.size, v.angle, v.aspect, v.wrap, mirrored, material])

  useEffect(() => {
    const key = `${v.id}:${mirrored}`
    decalRegistry.set(key, meshes.map((m) => m.geometry))
    return () => {
      if (decalRegistry.get(key)?.[0] === meshes[0]?.geometry) decalRegistry.delete(key)
      meshes.forEach((m) => m.geometry.dispose())
    }
  }, [meshes, v.id, mirrored])

  return (
    <>
      {meshes.map((m, i) => (
        <primitive key={i} object={m} />
      ))}
    </>
  )
}


const isPaintMat = (m: THREE.Mesh): boolean =>
  ((Array.isArray(m.material) ? m.material[0] : m.material) as THREE.Material)?.name?.startsWith('paint') ?? false

/**
 * «Плёнка» на весь кузов. Окрашенные детали получают UV развёртки вокруг продольной оси машины:
 * U — вдоль машины, V — по сечению от порога (низ картинки) до середины крыши (верх картинки); на каждом борту
 * картинка стоит ровно и читается слева направо (правый борт отражён). Ось развёртки лежит на уровне порогов —
 * иначе капот и багажник, лежащие на высоте оси, «стягиваются» в точку. Передняя и задняя стенки (бампер, решётка,
 * крышка багажника) смотрят вдоль машины, у них нет длины для U — они получают свою плоскую проекцию.
 * Днище не оклеивается. Геометрия в координатах сцены (three.js: Y вверх, машина вдоль Z), как у DecalGeometry.
 */
function wrapBody(root: THREE.Object3D): THREE.BufferGeometry[] {
  root.updateMatrixWorld(true)
  const paint: THREE.Mesh[] = []
  root.traverse((o) => {
    const m = o as THREE.Mesh
    if (m.isMesh && !m.userData.isDecal && isPaintMat(m)) paint.push(m)
  })
  if (paint.length === 0) return []
  const box = new THREE.Box3()
  paint.forEach((m) => box.expandByObject(m))
  const size = box.getSize(new THREE.Vector3())
  const cx = (box.min.x + box.max.x) / 2
  // ось сечения — на уровне порогов: всё, что выше, разворачивается без особых точек
  const cy = box.min.y
  const theta = (x: number, y: number): number => Math.atan2(x - cx, Math.max(0, y - cy)) // 0 — середина крыши, <0 — левый борт

  // mode: 0 — борта и верх (цилиндр), 1 — передняя стенка, 2 — задняя стенка
  type Tri = { pos: number[]; nrm: number[]; th: number[]; z: number[]; right: boolean[]; mode: number[] }
  const geoms: Tri[] = []
  let thMax = 0
  const cap = [null, new THREE.Box3(), new THREE.Box3()] as (THREE.Box3 | null)[]
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  const na = new THREE.Vector3(), nb = new THREE.Vector3(), nc = new THREE.Vector3()
  const nm = new THREE.Matrix3()
  for (const m of paint) {
    const g = m.geometry
    const P = g.attributes.position
    const N = g.attributes.normal
    if (!P || !N) continue
    nm.getNormalMatrix(m.matrixWorld)
    const idx = g.index
    const count = idx ? idx.count : P.count
    const out: Tri = { pos: [], nrm: [], th: [], z: [], right: [], mode: [] }
    for (let i = 0; i + 2 < count; i += 3) {
      const ia = idx ? idx.getX(i) : i, ib = idx ? idx.getX(i + 1) : i + 1, ic = idx ? idx.getX(i + 2) : i + 2
      a.fromBufferAttribute(P, ia).applyMatrix4(m.matrixWorld)
      b.fromBufferAttribute(P, ib).applyMatrix4(m.matrixWorld)
      c.fromBufferAttribute(P, ic).applyMatrix4(m.matrixWorld)
      na.fromBufferAttribute(N, ia).applyMatrix3(nm).normalize()
      nb.fromBufferAttribute(N, ib).applyMatrix3(nm).normalize()
      nc.fromBufferAttribute(N, ic).applyMatrix3(nm).normalize()
      const fy = (na.y + nb.y + nc.y) / 3
      const fz = (na.z + nb.z + nc.z) / 3
      // днище и то, что смотрит вниз, не трогаем
      if (fy < -0.6) continue
      // стенка, смотрящая вдоль машины, — своя проекция (перед: нормаль к −Z, зад: к +Z)
      const mode = Math.abs(fz) > 0.7 && Math.abs(fy) < 0.6 ? (fz < 0 ? 1 : 2) : 0
      const t = [theta(a.x, a.y), theta(b.x, b.y), theta(c.x, c.y)]
      const right = (a.x + b.x + c.x) / 3 > cx // сторона — по центру треугольника, чтобы не рвать его
      for (const [p, n, th] of [[a, na, t[0]], [b, nb, t[1]], [c, nc, t[2]]] as const) {
        out.right.push(right)
        out.pos.push(p.x, p.y, p.z)
        out.nrm.push(n.x, n.y, n.z)
        out.th.push(th)
        out.z.push(p.z)
        out.mode.push(mode)
        if (mode === 0) thMax = Math.max(thMax, Math.abs(th))
        else cap[mode]!.expandByPoint(p)
      }
    }
    if (out.pos.length) geoms.push(out)
  }
  thMax = Math.min(Math.PI / 2, Math.max(0.5, thMax))
  const span = (bb: THREE.Box3, axis: 'x' | 'y'): number => Math.max(1e-3, bb.max[axis] - bb.min[axis])
  return geoms.map((o) => {
    const uv = new Float32Array((o.pos.length / 3) * 2)
    for (let i = 0; i < o.th.length; i++) {
      const mode = o.mode[i]
      if (mode === 0) {
        const u = (o.z[i] - box.min.z) / Math.max(1e-4, size.z) // вдоль машины: перед → зад
        uv[i * 2] = o.right[i] ? 1 - u : u // справа отражаем — картинка читается с обеих сторон
        uv[i * 2 + 1] = 1 - Math.abs(o.th[i]) / thMax // порог — низ картинки, середина крыши — верх
      } else {
        // стенка: картинка целиком на её прямоугольник; если смотреть на стенку снаружи, читается слева направо
        const bb = cap[mode]!
        const x = o.pos[i * 3], y = o.pos[i * 3 + 1]
        const u = (x - bb.min.x) / span(bb, 'x')
        uv[i * 2] = mode === 1 ? 1 - u : u
        uv[i * 2 + 1] = (y - bb.min.y) / span(bb, 'y')
      }
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(o.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(o.nrm, 3))
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
    return g
  })
}
