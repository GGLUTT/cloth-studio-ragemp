// Скрытое окно: рендер GLB → PNG для карточек. Вызывается из main через executeJavaScript.
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { addLights, ENV_INTENSITY, EXPOSURE, frame, prepareMaterials, TONE, type SceneKind } from '../lib/scene'

interface Opts {
  kind: SceneKind
  width: number
  height: number
  paint?: string
}

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true })
renderer.setPixelRatio(1)
renderer.outputColorSpace = THREE.SRGBColorSpace
renderer.toneMapping = TONE
renderer.toneMappingExposure = EXPOSURE
renderer.setClearColor(0x000000, 0)
document.body.appendChild(renderer.domElement)

const pmrem = new THREE.PMREMGenerator(renderer)
const envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
const loader = new GLTFLoader()

declare global {
  interface Window {
    renderGlb(url: string, opts: Opts): Promise<string>
  }
}

window.renderGlb = async (url, opts) => {
  const gltf = await loader.loadAsync(url)
  const scene = new THREE.Scene()
  scene.environment = envMap
  scene.environmentIntensity = ENV_INTENSITY
  addLights(scene)
  const root = gltf.scene
  prepareMaterials(root)
  scene.add(root)

  // supersampling ×2 для гладких краёв, затем уменьшаем через canvas
  const ss = 2
  renderer.setSize(opts.width * ss, opts.height * ss, false)
  const camera = new THREE.PerspectiveCamera(30, opts.width / opts.height, 0.01, 1000)
  frame(camera, root, opts.kind, opts.width / opts.height)
  renderer.render(scene, camera)

  const out = document.createElement('canvas')
  out.width = opts.width
  out.height = opts.height
  const ctx = out.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(renderer.domElement, 0, 0, opts.width, opts.height)
  const data = out.toDataURL('image/png')

  // освобождаем GPU
  root.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    mesh.geometry.dispose()
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    for (const m of mats) {
      for (const v of Object.values(m)) if (v instanceof THREE.Texture) v.dispose()
      m.dispose()
    }
  })
  renderer.renderLists.dispose()
  return data
}
