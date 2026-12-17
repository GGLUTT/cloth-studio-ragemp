import { Suspense, useEffect, useMemo, useRef } from 'react'
import { Canvas, useFrame, useLoader, useThree, type ThreeEvent } from '@react-three/fiber'
import { Decals, type Vinyl } from './Decals'
import { OrbitControls } from '@react-three/drei'
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js'
import { applyPaint, ENV_INTENSITY, EXPOSURE, frame, prepareMaterials, TONE, type PaintColors, type SceneKind } from '../../lib/scene'

export interface AnimControl {
  playing: boolean
  speed: number
  loop: boolean
  /** задать время (перемотка); null — не трогать */
  seek: number | null
}

interface Props {
  url: string
  kind: SceneKind
  /** смена ключа → камера заново кадрирует модель */
  frameKey: string
  paint?: PaintColors
  anim?: AnimControl
  onTime?(t: number, duration: number): void
  onSeeked?(): void
  pad?: number
  /** винилы, спроецированные на модель */
  vinyls?: Vinyl[]
  /** клик по поверхности модели (для установки винила): точка и нормаль в координатах модели */
  onSurfaceClick?(point: [number, number, number], normal: [number, number, number]): void
  /** нужен для скриншота (toDataURL) */
  canvasRef?: React.MutableRefObject<HTMLCanvasElement | null>
  /** редактирование винилов мышью */
  vinylEdit?: VinylEdit
}

/** Управление винилами: клик по стикеру — выбрать, перетаскивание — двигать по кузову, колесо с Shift/Alt — поворот/размер */
export interface VinylEdit {
  active: string | null
  onSelect(id: string | null): void
  onMove(id: string, point: [number, number, number], normal: [number, number, number]): void
  onWheel(id: string, mode: 'rotate' | 'scale', delta: number): void
}

/** 3D-вьювер: GLB из движка, орбитальная камера, окружение без внешних HDR. */
export function SceneViewer({ url, kind, frameKey, paint, anim, onTime, onSeeked, pad = 1.1, vinyls, onSurfaceClick, canvasRef, vinylEdit }: Props) {
  const controls = useRef<OrbitControlsImpl>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const editRef = useRef(vinylEdit)
  editRef.current = vinylEdit

  // колесо: Shift — поворот стикера, Alt/Ctrl — размер (перехватываем до OrbitControls, чтобы не было зума)
  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      const ed = editRef.current
      if (!ed?.active || !(e.shiftKey || e.altKey || e.ctrlKey)) return
      e.preventDefault()
      e.stopPropagation()
      const d = Math.sign(e.deltaY || e.deltaX)
      ed.onWheel(ed.active, e.shiftKey ? 'rotate' : 'scale', d)
    }
    el.addEventListener('wheel', onWheel, { capture: true, passive: false })
    return () => el.removeEventListener('wheel', onWheel, { capture: true })
  }, [])

  return (
    <div ref={wrap} className="absolute inset-0" onDoubleClick={() => controls.current?.reset()}>
      <Canvas
        camera={{ fov: 30, position: [2, 1, -3] }}
        dpr={[1, 2]}
        gl={{ antialias: true, toneMapping: TONE, toneMappingExposure: EXPOSURE, outputColorSpace: THREE.SRGBColorSpace, preserveDrawingBuffer: !!canvasRef }}
        onCreated={({ gl }) => {
          if (canvasRef) canvasRef.current = gl.domElement
        }}
      >
        <Env />
        <hemisphereLight args={['#ffffff', '#202024', 0.55]} />
        <directionalLight position={[-3, 5, -4]} intensity={2.0} />
        <directionalLight position={[4, 2, 5]} intensity={0.6} color="#d6e4ff" />
        <Suspense fallback={null}>
          <Model
            url={url}
            kind={kind}
            paint={paint}
            frameKey={frameKey}
            controls={controls}
            anim={anim}
            onTime={onTime}
            onSeeked={onSeeked}
            pad={pad}
            vinyls={vinyls}
            onSurfaceClick={onSurfaceClick}
            vinylEdit={vinylEdit}
          />
        </Suspense>
        <OrbitControls ref={controls} makeDefault enablePan enableDamping />
      </Canvas>
    </div>
  )
}

function Env() {
  const { gl, scene } = useThree()
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl)
    const tex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    scene.environment = tex
    scene.environmentIntensity = ENV_INTENSITY
    return () => {
      tex.dispose()
      pmrem.dispose()
    }
  }, [gl, scene])
  return null
}

function Model({
  url, kind, paint, frameKey, controls, anim, onTime, onSeeked, pad, vinyls, onSurfaceClick, vinylEdit
}: Omit<Props, 'onSeeked' | 'canvasRef'> & { controls: React.RefObject<OrbitControlsImpl>; onSeeked?(): void; pad: number }) {
  const dragging = useRef<string | null>(null)
  const lastMove = useRef(0)
  useEffect(() => {
    // отпустили кнопку где угодно — заканчиваем перетаскивание
    const up = (): void => {
      if (!dragging.current) return
      dragging.current = null
      if (controls.current) controls.current.enabled = true
    }
    window.addEventListener('pointerup', up)
    return () => window.removeEventListener('pointerup', up)
  }, [controls])

  const surfaceHit = (e: ThreeEvent<PointerEvent | MouseEvent>): { p: [number, number, number]; n: [number, number, number] } | null => {
    const hit = e.intersections.find((i) => !i.object.userData.isDecal && i.face)
    if (!hit || !hit.face) return null
    const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld)
    return { p: [hit.point.x, hit.point.y, hit.point.z], n: [n.x, n.y, n.z] }
  }
  const gltf = useLoader(GLTFLoader, url)
  const { camera, size } = useThree()
  const framedFor = useRef<string | null>(null)

  const root = useMemo(() => {
    const r = cloneSkinned(gltf.scene)
    r.traverse((o) => {
      const m = o as THREE.Mesh
      if (m.isMesh) m.material = Array.isArray(m.material) ? m.material.map((x) => x.clone()) : m.material.clone()
    })
    prepareMaterials(r)
    return r
  }, [gltf])

  // анимация (для персонажа)
  const mixer = useMemo(() => new THREE.AnimationMixer(root), [root])
  const action = useMemo(() => {
    const clip = gltf.animations[0]
    if (!clip) return null
    const a = mixer.clipAction(clip)
    a.play()
    return a
  }, [mixer, gltf])
  const duration = gltf.animations[0]?.duration ?? 0

  useEffect(() => {
    if (!action) return
    action.setLoop(anim?.loop === false ? THREE.LoopOnce : THREE.LoopRepeat, Infinity)
    action.clampWhenFinished = true
  }, [action, anim?.loop])

  useEffect(() => {
    if (action && anim?.seek != null) {
      action.paused = false
      action.time = Math.min(duration, Math.max(0, anim.seek))
      mixer.update(0)
      onSeeked?.()
    }
  }, [anim?.seek, action, mixer, duration, onSeeked])

  useFrame((_, delta) => {
    if (!action) return
    if (anim?.playing) mixer.update(delta * (anim.speed ?? 1))
    onTime?.(action.time, duration)
  })

  useEffect(() => applyPaint(root, paint ?? {}), [root, paint])

  // камеру ставим один раз на вещь — смена тюнинга/дисков не сбрасывает ракурс
  useEffect(() => {
    if (framedFor.current === frameKey) return
    // полотно ещё без размера (страница только раскладывается) — кадрировать рано, иначе камера «улетит»
    if (!size.width || !size.height) return
    framedFor.current = frameKey
    mixer.update(0)
    const cam = camera as THREE.PerspectiveCamera
    const { center } = frame(cam, root, kind, size.width / size.height, pad)
    const c = controls.current
    if (c) {
      c.target.copy(center)
      c.update()
      c.saveState()
    }
  }, [root, camera, size, kind, frameKey, controls, mixer, pad])

  return (
    <group
      onPointerDown={(e) => {
        if (!vinylEdit || e.button !== 0) return
        // стикер лежит вплотную к кузову — ищем его среди всех попаданий у самой поверхности
        const first = e.intersections[0]?.distance ?? 0
        const id = e.intersections.find((i) => i.object.userData.vinylId && i.distance - first < 0.03)?.object.userData.vinylId as
          | string
          | undefined
        if (!id) return
        e.stopPropagation()
        vinylEdit.onSelect(id)
        dragging.current = id
        if (controls.current) controls.current.enabled = false
      }}
      onPointerMove={(e) => {
        const id = dragging.current
        if (!id || !vinylEdit) return
        e.stopPropagation()
        const now = performance.now()
        if (now - lastMove.current < 45) return // пересчёт проекции не чаще ~20 раз/с
        lastMove.current = now
        const h = surfaceHit(e)
        if (h) vinylEdit.onMove(id, h.p, h.n)
      }}
    >
      <primitive
        object={root}
        onClick={
          onSurfaceClick
            ? (e: ThreeEvent<MouseEvent>) => {
                if (e.delta > 4 || !e.face || (e.object as THREE.Object3D).userData.isDecal) return
                e.stopPropagation()
                const n = e.face.normal.clone().transformDirection(e.object.matrixWorld)
                onSurfaceClick([e.point.x, e.point.y, e.point.z], [n.x, n.y, n.z])
              }
            : undefined
        }
      />
      {vinyls && vinyls.length > 0 && (
        <Suspense fallback={null}>
          <Decals root={root} vinyls={vinyls} active={vinylEdit?.active ?? null} />
        </Suspense>
      )}
    </group>
  )
}
