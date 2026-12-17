import { app, BrowserWindow, net, protocol, shell } from 'electron'
import { join, normalize, sep } from 'path'
import { pathToFileURL } from 'url'
import { ArchiveService } from './archives'
import { createEngine, type Engine } from './engine'
import { registerIpc } from './ipc'
import { JobManager } from './jobs'
import { LogBus } from './log'
import { PreviewService } from './previews'
import { RageMpService } from './ragemp/service'
import { getSettings } from './settings'

// cs-asset://ws/<относительный путь> — PNG-превью и glTF из рабочей папки
protocol.registerSchemesAsPrivileged([
  { scheme: 'cs-asset', privileges: { standard: true, secure: true, supportFetchAPI: true } }
])

let engine: Engine | null = null
let previews: PreviewService | null = null

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1600,
    height: 940,
    minWidth: 1180,
    minHeight: 700,
    frame: false,
    show: false,
    backgroundColor: '#0d0d0f',
    title: 'Cloth Studio',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  win.once('ready-to-show', () => win.show())

  // Внешние ссылки — в системный браузер, навигацию внутри окна запрещаем
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!process.env['ELECTRON_RENDERER_URL'] || !url.startsWith(process.env['ELECTRON_RENDERER_URL'])) {
      e.preventDefault()
    }
  })

  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return win
}

function registerAssetProtocol(): void {
  protocol.handle('cs-asset', (req) => {
    const root = normalize(getSettings().workspaceDir)
    const rel = decodeURIComponent(new URL(req.url).pathname).replace(/^\/+/, '')
    const full = normalize(join(root, rel))
    if (!full.startsWith(root + sep)) return new Response('Forbidden', { status: 403 })
    return net.fetch(pathToFileURL(full).toString())
  })
}

app.whenReady().then(async () => {
  app.setAppUserModelId('studio.cloth')
  registerAssetProtocol()

  const jobs = new JobManager()
  const log = new LogBus()
  engine = await createEngine(jobs, log)
  console.log(`[engine] режим: ${engine.info.mode}, версия ${engine.info.version}`)
  log.info('engine', `режим ${engine.info.mode}, версия ${engine.info.version}`)
  previews = new PreviewService(engine, jobs)
  registerIpc(engine, jobs, previews)
  new ArchiveService(engine, jobs, log).register()
  new RageMpService(engine, jobs, log).register()

  const main = createWindow()
  // скрытое окно рендера превью не должно держать приложение открытым
  main.on('closed', () => {
    previews?.dispose()
    engine?.dispose()
    app.quit()
  })
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  previews?.dispose()
  engine?.dispose()
  if (process.platform !== 'darwin') app.quit()
})
