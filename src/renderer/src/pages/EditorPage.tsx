import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Canvas, useLoader, useThree } from '@react-three/fiber'
import { Grid, OrbitControls, TransformControls } from '@react-three/drei'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import clsx from 'clsx'
import {
  Box, Copy, ImagePlus, Magnet, Move3d, Plus, Rotate3d, Save, Scaling, Search, Trash2, Wand2
} from 'lucide-react'
import type { MapSceneObject } from '@shared/types'
import { PageHeader } from '../components/shell/PageHeader'
import { PreviewImage } from '../components/catalog/PreviewImage'
import { Select } from '../components/ui/Select'
import { Toggle } from '../components/ui/Toggle'
import { cleanError } from '../hooks/useBuildDlc'
import { ENV_INTENSITY, EXPOSURE, prepareMaterials, TONE } from '../lib/scene'
import { imageToTexture, toGta } from '../lib/mapCoords'
import { emptyProject, useEditor, type GizmoMode } from '../store/useEditor'
import { useApp } from '../store/useApp'

type LibTab = 'game' | 'dlc' | 'photo'
const DEG = 180 / Math.PI

/** Конструктор интерьера / маппинга: расстановка пропов и фото → готовый DLC. */
export function EditorPage() {
  const ed = useEditor()
  const { toast, setView, upsertJob } = useApp()
  const [projects, setProjects] = useState<string[]>([])

  useEffect(() => {
    window.clothStudio.map.listProjects().then(setProjects).catch(() => undefined)
  }, [])

  // горячие клавиши: W/E/R — режим, Delete — удалить, Ctrl+D — копия
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') return
      const s = useEditor.getState()
      if (e.code === 'KeyW') s.setMode('translate')
      if (e.code === 'KeyE') s.setMode('rotate')
      if (e.code === 'KeyR') s.setMode('scale')
      if ((e.key === 'Delete' || e.key === 'Backspace') && s.selected) s.remove(s.selected)
      if (e.ctrlKey && e.code === 'KeyD' && s.selected) {
        e.preventDefault()
        s.duplicate(s.selected)
      }
      if (e.key === 'Escape') s.select(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const save = async (): Promise<void> => {
    try {
      await window.clothStudio.map.saveProject(ed.project)
      ed.markSaved()
      setProjects(await window.clothStudio.map.listProjects())
      toast('Проект сохранён', 'success')
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  const load = async (name: string): Promise<void> => {
    try {
      ed.setProject(await window.clothStudio.map.loadProject(name))
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  const build = async (): Promise<void> => {
    try {
      const objects = ed.project.objects.map(toGta)
      const job = await window.clothStudio.map.build(ed.project, objects)
      upsertJob(job)
      toast('Сборка DLC маппинга запущена — прогресс в «Выгрузках»')
      setView('exports')
    } catch (e) {
      toast(cleanError(e), 'error')
    }
  }

  return (
    <div className="flex h-full flex-col px-8 pb-6">
      <PageHeader
        icon={<Wand2 size={18} />}
        title="Конструктор интерьера"
        subtitle="Расставь пропы игры и DLC, добавь свои фото (постеры, картины, вывески) — и собери готовый DLC маппинга."
      />

      {/* панель проекта */}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <input
          value={ed.project.name}
          onChange={(e) => ed.patchProject({ name: e.target.value })}
          className="h-10 w-[220px] rounded-lg border border-line bg-elevated px-3 text-[13px] text-white outline-none focus:border-accent"
          title="Название проекта"
        />
        <div className="w-[200px]">
          <Select
            value=""
            onChange={(v) => v && load(String(v))}
            options={[{ value: '', label: 'Открыть проект…' }, ...projects.map((p) => ({ value: p, label: p }))]}
            maxHeight={320}
          />
        </div>
        <button className="btn-ghost" onClick={save}>
          <Save size={15} /> Сохранить{ed.dirty ? ' *' : ''}
        </button>
        <button className="btn-ghost" onClick={() => ed.setProject(emptyProject())}>
          <Plus size={15} /> Новый
        </button>
        <div className="ml-auto flex items-center gap-2 text-[12px] text-muted">
          Пак
          <input
            value={ed.project.packName}
            onChange={(e) => ed.patchProject({ packName: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 32) })}
            className="h-10 w-[150px] rounded-lg border border-line bg-elevated px-3 font-mono text-[12px] text-white outline-none focus:border-accent"
          />
          <span className="ml-2">Точка в игре</span>
          {[0, 1, 2].map((i) => (
            <input
              key={i}
              type="number"
              value={ed.project.origin[i]}
              onChange={(e) => {
                const o = [...ed.project.origin] as [number, number, number]
                o[i] = Number(e.target.value)
                ed.patchProject({ origin: o })
              }}
              title={['X', 'Y', 'Z'][i] + ' в координатах GTA'}
              className="h-10 w-[84px] rounded-lg border border-line bg-elevated px-2 font-mono text-[12px] text-white outline-none focus:border-accent"
            />
          ))}
          <button className="btn-primary ml-2 h-10" onClick={build} disabled={ed.project.objects.length === 0}>
            <Box size={15} /> Собрать DLC
          </button>
        </div>
      </div>

      <div className="mt-4 flex min-h-0 flex-1 gap-3">
        <Library />
        <div className="card-surface relative min-w-0 flex-1 overflow-hidden">
          <Toolbar />
          <EditorCanvas />
          {ed.project.objects.length === 0 && (
            <div className="pointer-events-none absolute inset-0 grid place-items-center text-[12.5px] text-muted">
              Добавь пропы или фото из панели слева
            </div>
          )}
        </div>
        <Inspector />
      </div>
    </div>
  )
}

// ---------------- библиотека ----------------

function Library() {
  const [tab, setTab] = useState<LibTab>('game')
  const [q, setQ] = useState('prop_')
  const [game, setGame] = useState<string[]>([])
  const [err, setErr] = useState<string | null>(null)
  const catalog = useApp((s) => s.catalog)
  const { add, project, addPhoto, updatePhoto } = useEditor()
  const fileRef = useRef<HTMLInputElement>(null)
  const toast = useApp((s) => s.toast)

  useEffect(() => {
    if (tab !== 'game') return
    const t = setTimeout(() => {
      window.clothStudio.map
        .searchGameProps(q)
        .then((r) => {
          setGame(r)
          setErr(null)
        })
        .catch((e) => setErr(cleanError(e)))
    }, 250)
    return () => clearTimeout(t)
  }, [q, tab])

  const dlcProps = useMemo(
    () => (catalog?.props ?? []).filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase())).slice(0, 300),
    [catalog, q]
  )

  const addProp = (name: string, modelId: string): void =>
    add({ kind: 'prop', name, modelId, position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 })

  const importPhotos = async (files: FileList | null): Promise<void> => {
    for (const f of Array.from(files ?? [])) {
      try {
        const tex = await imageToTexture(f)
        const r = await window.clothStudio.map.importPhoto(f.name, tex.width, tex.height, tex.rgba, tex.png)
        const w = 2
        addPhoto({
          id: r.id, name: f.name.replace(/\.[^.]+$/, ''), url: r.url, rawPath: r.rawPath,
          width: tex.width, height: tex.height, widthMeters: w, heightMeters: +(w / tex.aspect).toFixed(2), doubleSided: false
        })
      } catch (e) {
        toast(`${f.name}: ${cleanError(e)}`, 'error')
      }
    }
  }

  return (
    <div className="card-surface flex w-[280px] shrink-0 flex-col overflow-hidden">
      <div className="flex border-b border-line p-1">
        {([['game', 'Игра'], ['dlc', 'Пропы DLC'], ['photo', 'Фото']] as [LibTab, string][]).map(([id, label]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={clsx('flex-1 rounded-md py-1.5 text-[12px] font-medium', tab === id ? 'bg-accent text-white' : 'text-muted hover:text-white')}
          >
            {label}
          </button>
        ))}
      </div>

      {tab !== 'photo' && (
        <label className="m-2 flex h-9 items-center gap-2 rounded-lg border border-line bg-elevated px-3">
          <Search size={14} className="text-muted" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск пропа…" className="min-w-0 flex-1 bg-transparent text-[12px] text-white outline-none" />
        </label>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {tab === 'game' &&
          (err ? (
            <div className="p-3 text-[11.5px] text-amber-300">{err}</div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {game.map((n) => (
                <LibItem key={n} id={`game:${n}`} name={n} onAdd={() => addProp(n, `game:${n}`)} />
              ))}
            </div>
          ))}
        {tab === 'dlc' &&
          (dlcProps.length === 0 ? (
            <div className="p-3 text-[11.5px] text-muted">Пропов из DLC нет — подключи пак с маппингом (вкладка «Карты и интерьеры» → «Объекты»).</div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {dlcProps.map((p) => (
                <LibItem key={p.id} id={p.id} url={p.previewUrl} name={p.name} onAdd={() => addProp(p.name, p.id)} />
              ))}
            </div>
          ))}
        {tab === 'photo' && (
          <div className="space-y-2 pt-2">
            <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => importPhotos(e.target.files)} />
            <button className="btn-primary h-9 w-full text-[12px]" onClick={() => fileRef.current?.click()}>
              <ImagePlus size={15} /> Загрузить фото
            </button>
            <p className="text-[10.5px] leading-snug text-dim">
              Фото станет плоским пропом (постер, картина, вывеска). Размер текстуры подгоняется до степени двойки, максимум 1024.
            </p>
            {project.photos.map((ph) => (
              <div key={ph.id} className="rounded-lg border border-line bg-elevated p-2">
                <img src={ph.url} alt={ph.name} className="h-24 w-full rounded object-contain" />
                <div className="mt-1 truncate text-[11.5px] text-white">{ph.name}</div>
                <div className="mt-1 flex items-center gap-1 text-[10.5px] text-muted">
                  <NumInput value={ph.widthMeters} onChange={(v) => updatePhoto(ph.id, { widthMeters: v })} /> ×
                  <NumInput value={ph.heightMeters} onChange={(v) => updatePhoto(ph.id, { heightMeters: v })} /> м
                </div>
                <div className="mt-1.5">
                  <Toggle checked={ph.doubleSided} onChange={(v) => updatePhoto(ph.id, { doubleSided: v })} label="С двух сторон" />
                </div>
                <button
                  className="btn-ghost mt-2 h-8 w-full text-[11.5px]"
                  onClick={() => add({ kind: 'photo', name: ph.name, photoId: ph.id, position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 })}
                >
                  <Plus size={13} /> В сцену
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function LibItem({ id, name, url, onAdd }: { id: string; name: string; url?: string; onAdd(): void }) {
  return (
    <button onClick={onAdd} className="group rounded-lg border border-line bg-elevated p-1.5 text-left hover:border-accent" title={`${name} — добавить в сцену`}>
      <div className="h-[70px]">
        <PreviewImage itemId={id} textureIndex={0} url={url} alt={name} />
      </div>
      <div className="mt-1 truncate font-mono text-[10px] text-zinc-300 group-hover:text-white">{name}</div>
    </button>
  )
}

function NumInput({ value, onChange, step = 0.1, w = 'w-14' }: { value: number; onChange(v: number): void; step?: number; w?: string }) {
  return (
    <input
      type="number"
      step={step}
      value={Number.isFinite(value) ? +value.toFixed(3) : 0}
      onChange={(e) => onChange(Number(e.target.value))}
      className={clsx(w, 'rounded border border-line bg-base px-1.5 py-0.5 font-mono text-[11px] text-white outline-none focus:border-accent')}
    />
  )
}

// ---------------- панель инструментов и инспектор ----------------

function Toolbar() {
  const { mode, setMode, snap, setSnap } = useEditor()
  const btn = (m: GizmoMode, icon: React.ReactNode, title: string): React.ReactNode => (
    <button
      onClick={() => setMode(m)}
      title={title}
      className={clsx('grid h-8 w-8 place-items-center rounded-md', mode === m ? 'bg-accent text-white' : 'text-muted hover:bg-white/10 hover:text-white')}
    >
      {icon}
    </button>
  )
  return (
    <div className="absolute left-3 top-3 z-10 flex items-center gap-1 rounded-lg border border-line bg-black/60 p-1 backdrop-blur">
      {btn('translate', <Move3d size={15} />, 'Перемещение (W)')}
      {btn('rotate', <Rotate3d size={15} />, 'Поворот (E)')}
      {btn('scale', <Scaling size={15} />, 'Масштаб (R)')}
      <div className="mx-1 h-5 w-px bg-line" />
      <button
        onClick={() => setSnap(!snap)}
        title="Привязка к сетке (0.25 м / 15°)"
        className={clsx('grid h-8 w-8 place-items-center rounded-md', snap ? 'bg-accent/20 text-accent' : 'text-muted hover:text-white')}
      >
        <Magnet size={15} />
      </button>
    </div>
  )
}

function Inspector() {
  const { project, selected, select, update, remove, duplicate } = useEditor()
  const obj = project.objects.find((o) => o.uid === selected)
  return (
    <div className="card-surface flex w-[260px] shrink-0 flex-col overflow-hidden">
      <div className="border-b border-line px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-white">Объект</div>
      {obj ? (
        <div className="space-y-2.5 p-3 text-[11.5px]">
          <div className="break-all font-mono text-[12px] text-white">{obj.name}</div>
          <div className="text-muted">{obj.kind === 'photo' ? 'Фото-проп' : obj.modelId?.startsWith('game:') ? 'Проп игры' : 'Проп DLC'}</div>
          <Vec label="Позиция, м" v={obj.position} onChange={(v) => update(obj.uid, { position: v })} />
          <Vec
            label="Поворот, °"
            v={obj.rotation.map((r) => r * DEG) as [number, number, number]}
            step={5}
            onChange={(v) => update(obj.uid, { rotation: v.map((d) => d / DEG) as [number, number, number] })}
          />
          <div>
            <div className="mb-1 text-muted">Масштаб</div>
            <NumInput value={obj.scale} onChange={(s) => update(obj.uid, { scale: Math.max(0.05, s) })} w="w-20" />
          </div>
          <div className="flex gap-2 pt-1">
            <button className="btn-ghost h-8 flex-1 text-[11.5px]" onClick={() => duplicate(obj.uid)} title="Ctrl+D">
              <Copy size={13} /> Копия
            </button>
            <button className="btn-ghost h-8 flex-1 text-[11.5px] hover:border-red-500/50" onClick={() => remove(obj.uid)} title="Delete">
              <Trash2 size={13} /> Удалить
            </button>
          </div>
        </div>
      ) : (
        <div className="p-3 text-[11.5px] text-muted">Кликни по объекту в сцене. W/E/R — перемещение/поворот/масштаб.</div>
      )}
      <div className="mt-auto border-t border-line">
        <div className="px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-white">Сцена · {project.objects.length}</div>
        <div className="max-h-[220px] overflow-y-auto pb-2">
          {project.objects.map((o) => (
            <button
              key={o.uid}
              onClick={() => select(o.uid)}
              className={clsx('block w-full truncate px-3 py-1 text-left font-mono text-[11px]', o.uid === selected ? 'bg-accent/20 text-white' : 'text-zinc-400 hover:bg-white/5')}
            >
              {o.kind === 'photo' ? '🖼 ' : ''}
              {o.name}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

function Vec({ label, v, onChange, step = 0.1 }: { label: string; v: [number, number, number]; onChange(v: [number, number, number]): void; step?: number }) {
  return (
    <div>
      <div className="mb-1 text-muted">{label}</div>
      <div className="flex gap-1">
        {[0, 1, 2].map((i) => (
          <NumInput
            key={i}
            step={step}
            value={v[i]}
            onChange={(n) => {
              const c = [...v] as [number, number, number]
              c[i] = n
              onChange(c)
            }}
          />
        ))}
      </div>
    </div>
  )
}

// ---------------- 3D-сцена ----------------

function EditorCanvas() {
  const { project, select } = useEditor()
  return (
    <Canvas
      camera={{ fov: 45, position: [6, 5, 8] }}
      onPointerMissed={() => select(null)}
      gl={{ antialias: true, toneMapping: TONE, toneMappingExposure: EXPOSURE, outputColorSpace: THREE.SRGBColorSpace }}
      className="absolute inset-0"
    >
      <color attach="background" args={['#111114']} />
      <Env />
      <hemisphereLight args={['#ffffff', '#202024', 0.6]} />
      <directionalLight position={[5, 10, 6]} intensity={1.8} />
      <Grid args={[60, 60]} cellSize={0.25} sectionSize={1} cellColor="#25252b" sectionColor="#2f3a55" fadeDistance={45} infiniteGrid />
      {project.objects.map((o) => (
        <Suspense key={o.uid} fallback={null}>
          <SceneObject obj={o} />
        </Suspense>
      ))}
      <OrbitControls makeDefault />
    </Canvas>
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

/** Кэш URL моделей: modelId → GLB (экспорт движком один раз) */
const modelUrls = new Map<string, Promise<string>>()
function useModelUrl(id?: string): string | null {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!id) return
    let alive = true
    if (!modelUrls.has(id)) modelUrls.set(id, window.clothStudio.engine.getModel(id, 0).then((r) => r.url))
    modelUrls.get(id)!.then((u) => alive && setUrl(u)).catch(() => modelUrls.delete(id))
    return () => {
      alive = false
    }
  }, [id])
  return url
}

function SceneObject({ obj }: { obj: MapSceneObject }) {
  const { selected, select, mode, snap, update, project } = useEditor()
  const group = useRef<THREE.Group>(null)
  const isSel = selected === obj.uid
  const photo = obj.kind === 'photo' ? project.photos.find((p) => p.id === obj.photoId) : undefined
  const [ready, setReady] = useState<THREE.Group | null>(null)

  useEffect(() => setReady(group.current), [])

  const commit = (): void => {
    const g = group.current
    if (!g) return
    update(obj.uid, {
      position: [g.position.x, g.position.y, g.position.z],
      rotation: [g.rotation.x, g.rotation.y, g.rotation.z],
      scale: g.scale.x
    })
  }

  return (
    <>
      <group
        ref={group}
        position={obj.position}
        rotation={obj.rotation}
        scale={obj.scale}
        onClick={(e) => {
          e.stopPropagation()
          select(obj.uid)
        }}
      >
        {photo ? <PhotoPlane url={photo.url} w={photo.widthMeters} h={photo.heightMeters} double={photo.doubleSided} /> : <PropModel id={obj.modelId} />}
        {isSel && <SelectionBox />}
      </group>
      {isSel && ready && (
        <TransformControls
          object={ready}
          mode={mode}
          translationSnap={snap ? 0.25 : null}
          rotationSnap={snap ? Math.PI / 12 : null}
          scaleSnap={snap ? 0.1 : null}
          onMouseUp={commit}
        />
      )}
    </>
  )
}

function PropModel({ id }: { id?: string }) {
  const url = useModelUrl(id)
  if (!url) return <PlaceholderBox />
  return <GltfModel url={url} />
}

function GltfModel({ url }: { url: string }) {
  const gltf = useLoader(GLTFLoader, url)
  const root = useMemo(() => {
    const r = gltf.scene.clone(true)
    prepareMaterials(r)
    return r
  }, [gltf])
  return <primitive object={root} />
}

function PhotoPlane({ url, w, h, double }: { url: string; w: number; h: number; double: boolean }) {
  const tex = useLoader(THREE.TextureLoader, url)
  useMemo(() => {
    tex.colorSpace = THREE.SRGBColorSpace
  }, [tex])
  return (
    <mesh position={[0, h / 2, 0]}>
      <planeGeometry args={[w, h]} />
      <meshStandardMaterial map={tex} side={double ? THREE.DoubleSide : THREE.FrontSide} roughness={0.8} />
    </mesh>
  )
}

function PlaceholderBox() {
  return (
    <mesh position={[0, 0.25, 0]}>
      <boxGeometry args={[0.5, 0.5, 0.5]} />
      <meshStandardMaterial color="#2563eb" wireframe />
    </mesh>
  )
}

function SelectionBox() {
  const ref = useRef<THREE.BoxHelper>(null)
  const { scene } = useThree()
  useEffect(() => {
    const parent = (ref.current as unknown as THREE.Object3D | null)?.parent
    if (!parent) return
    const helper = new THREE.BoxHelper(parent, 0x3b82f6)
    scene.add(helper)
    const id = setInterval(() => helper.update(), 200)
    return () => {
      clearInterval(id)
      scene.remove(helper)
      helper.dispose()
    }
  }, [scene])
  return <group ref={ref as unknown as React.Ref<THREE.Group>} />
}

export default EditorPage
