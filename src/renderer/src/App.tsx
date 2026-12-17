import { lazy, Suspense, useEffect } from 'react'
import clsx from 'clsx'
import { Sidebar } from './components/shell/Sidebar'
import { TitleBar } from './components/shell/TitleBar'
import { CatalogPage } from './pages/CatalogPage'
import { ExportsPage } from './pages/ExportsPage'
import { ArchivesPage } from './pages/ArchivesPage'
import { MyPackPage } from './pages/MyPackPage'
import { SettingsPage } from './pages/SettingsPage'
import { VehiclesPage } from './pages/VehiclesPage'
import { WorldPage } from './pages/WorldPage'
import { AnimationsPage } from './pages/AnimationsPage'
import { EditorPage } from './pages/EditorPage'
import { useApp } from './store/useApp'
import { cleanError } from './hooks/useBuildDlc'

// three.js тяжёлый — грузим только при открытии 3D
const Preview3DModal = lazy(() => import('./components/viewer/Preview3DModal'))
const AnimViewer = lazy(() => import('./components/viewer/AnimViewer'))
const OutfitsPage = lazy(() => import('./pages/OutfitsPage'))
const RageMpPage = lazy(() => import('./pages/RageMpPage').then((m) => ({ default: m.RageMpPage })))

export default function App() {
  const view = useApp((s) => s.view)
  const preview3d = useApp((s) => s.preview3d)
  const animView = useApp((s) => s.animView)

  useEffect(() => {
    useApp.getState().init().catch((e) => {
      useApp.setState({ loading: false })
      useApp.getState().toast(`Не удалось загрузить каталог: ${cleanError(e)}`, 'error')
    })
  }, [])

  return (
    <div className="flex h-full bg-base">
      <Sidebar />
      <main className="flex min-w-0 flex-1 flex-col">
        <TitleBar />
        <div className="min-h-0 flex-1">
          {view === 'catalog' && <CatalogPage key="catalog" mode="catalog" />}
          {view === 'pack' && <CatalogPage key="pack" mode="pack" />}
          {view === 'vehicles' && <VehiclesPage />}
          {view === 'world' && <WorldPage />}
          {view === 'anims' && <AnimationsPage />}
          {view === 'editor' && <EditorPage />}
          {view === 'outfits' && (
            <Suspense fallback={null}>
              <OutfitsPage />
            </Suspense>
          )}
          {view === 'mypack' && <MyPackPage />}
          {view === 'exports' && <ExportsPage />}
          {view === 'archives' && <ArchivesPage />}
          {view === 'ragemp' && (
            <Suspense fallback={null}>
              <RageMpPage />
            </Suspense>
          )}
          {view === 'settings' && <SettingsPage />}
        </div>
      </main>
      {preview3d && (
        <Suspense fallback={null}>
          <Preview3DModal />
        </Suspense>
      )}
      {animView && (
        <Suspense fallback={null}>
          <AnimViewer />
        </Suspense>
      )}
      <Toasts />
    </div>
  )
}

function Toasts() {
  const toasts = useApp((s) => s.toasts)
  return (
    <div className="pointer-events-none fixed right-5 top-12 z-50 flex flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={clsx(
            'animate-rise max-w-sm rounded-lg border-l-4 bg-[#18181c] px-4 py-3 text-[12.5px] text-zinc-100 shadow-2xl shadow-black/60',
            t.tone === 'error' ? 'border-red-500' : t.tone === 'success' ? 'border-emerald-500' : 'border-accent'
          )}
        >
          {t.text}
        </div>
      ))}
    </div>
  )
}
