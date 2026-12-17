import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC } from '@shared/ipc'
import type { ClothStudioApi, Job, LogEntry } from '@shared/types'
import type { RmFile, RmScanProgress } from '@shared/ragemp'

const api: ClothStudioApi = {
  window: {
    minimize: () => ipcRenderer.send(IPC.winMinimize),
    toggleMaximize: () => ipcRenderer.send(IPC.winToggleMaximize),
    close: () => ipcRenderer.send(IPC.winClose)
  },
  engine: {
    info: () => ipcRenderer.invoke(IPC.engineInfo),
    getCatalog: () => ipcRenderer.invoke(IPC.catalogGet),
    rescan: () => ipcRenderer.invoke(IPC.catalogRescan),
    connectDlc: () => ipcRenderer.invoke(IPC.dlcConnect),
    renderPreviews: (ids) => ipcRenderer.invoke(IPC.previewsRender, ids),
    ensurePreview: (id, tex) => ipcRenderer.invoke(IPC.previewEnsure, id, tex),
    getModel: (id, tex, mods, wheel) => ipcRenderer.invoke(IPC.modelGet, id, tex, mods, wheel),
    getAnimation: (dictId, clip, gender) => ipcRenderer.invoke(IPC.animGet, dictId, clip, gender),
    buildDlc: (req) => ipcRenderer.invoke(IPC.dlcBuild, req),
    repackDlc: (inputDir) => ipcRenderer.invoke(IPC.dlcRepack, inputDir),
    getOutfitModel: (gender, items) => ipcRenderer.invoke(IPC.outfitModel, gender, items),
    getHandling: (vehicleId) => ipcRenderer.invoke(IPC.handlingGet, vehicleId),
    buildHandling: (vehicleId, values) => ipcRenderer.invoke(IPC.handlingBuild, vehicleId, values),
    textureDiffuse: (itemId, textureIndex) => ipcRenderer.invoke(IPC.texDiffuse, itemId, textureIndex),
    textureCustom: (itemId, baseTexture, rgba, width, height) => ipcRenderer.invoke(IPC.texCustom, itemId, baseTexture, rgba, width, height),
    rebuildDlc: (dir) => ipcRenderer.invoke(IPC.dlcRebuild, dir),
    buildVinyl: (vehicleId, label, stickers, bake, liveries) => ipcRenderer.invoke(IPC.vinylBuild, vehicleId, label, stickers, bake, liveries)
  },
  jobs: {
    list: () => ipcRenderer.invoke(IPC.jobsList),
    cancel: (id) => ipcRenderer.invoke(IPC.jobCancel, id),
    onUpdate: (cb) => {
      const listener = (_e: IpcRendererEvent, job: Job): void => cb(job)
      ipcRenderer.on(IPC.jobUpdate, listener)
      return () => ipcRenderer.removeListener(IPC.jobUpdate, listener)
    }
  },
  files: {
    saveList: (list) => ipcRenderer.invoke(IPC.listSave, list),
    loadList: () => ipcRenderer.invoke(IPC.listLoad),
    openPath: (p) => ipcRenderer.invoke(IPC.pathOpen, p),
    pickFolder: (title) => ipcRenderer.invoke(IPC.folderPick, title),
    saveImage: (dataUrl, name) => ipcRenderer.invoke(IPC.imageSave, dataUrl, name)
  },
  map: {
    searchGameProps: (q) => ipcRenderer.invoke(IPC.mapProps, q),
    importPhoto: (name, w, h, rgba, png) => ipcRenderer.invoke(IPC.mapPhoto, name, w, h, rgba, png),
    saveProject: (p) => ipcRenderer.invoke(IPC.mapSave, p),
    listProjects: () => ipcRenderer.invoke(IPC.mapList),
    loadProject: (n) => ipcRenderer.invoke(IPC.mapLoad, n),
    build: (p, objects) => ipcRenderer.invoke(IPC.mapBuild, p, objects)
  },
  archive: {
    scan: (roots) => ipcRenderer.invoke(IPC.archiveScan, roots),
    entries: (diskPath, innerPath) => ipcRenderer.invoke(IPC.archiveEntries, diskPath, innerPath),
    export: (req) => ipcRenderer.invoke(IPC.archiveExport, req),
    pickRoots: () => ipcRenderer.invoke(IPC.archivePickRoots)
  },
  log: {
    list: (limit) => ipcRenderer.invoke(IPC.logList, limit),
    onEntry: (cb) => {
      const listener = (_e: IpcRendererEvent, entry: LogEntry): void => cb(entry)
      ipcRenderer.on(IPC.logEntry, listener)
      return () => ipcRenderer.removeListener(IPC.logEntry, listener)
    },
    clear: () => ipcRenderer.invoke(IPC.logClear),
    file: () => ipcRenderer.invoke(IPC.logFile)
  },
  ragemp: {
    pickCacheDir: () => ipcRenderer.invoke(IPC.rmPickCacheDir),
    pickOutDir: () => ipcRenderer.invoke(IPC.rmPickOutDir),
    pickServerDir: () => ipcRenderer.invoke(IPC.rmPickServerDir),
    pickMappingFiles: () => ipcRenderer.invoke(IPC.rmPickMappingFiles),
    getSettings: () => ipcRenderer.invoke(IPC.rmSettingsGet),
    setSettings: (patch) => ipcRenderer.invoke(IPC.rmSettingsSet, patch),
    scan: (root, opts) => ipcRenderer.invoke(IPC.rmScan, root, opts),
    lastScan: () => ipcRenderer.invoke(IPC.rmLastScan),
    onScanProgress: (cb) => {
      const listener = (_e: IpcRendererEvent, p: RmScanProgress): void => cb(p)
      ipcRenderer.on(IPC.rmScanProgress, listener)
      return () => ipcRenderer.removeListener(IPC.rmScanProgress, listener)
    },
    decode: (req) => ipcRenderer.invoke(IPC.rmDecode, req),
    onDecodeProgress: (cb) => {
      const listener = (_e: IpcRendererEvent, p: { jobId: string; files: RmFile[]; done: boolean }): void => cb(p)
      ipcRenderer.on(IPC.rmDecodeProgress, listener)
      return () => ipcRenderer.removeListener(IPC.rmDecodeProgress, listener)
    },
    lastDecode: () => ipcRenderer.invoke(IPC.rmLastDecode),
    inspect: (id) => ipcRenderer.invoke(IPC.rmInspect, id),
    hex: (path, offset, length) => ipcRenderer.invoke(IPC.rmHex, path, offset, length),
    strings: (path, minLen, limit, maxBytes) => ipcRenderer.invoke(IPC.rmStrings, path, minLen, limit, maxBytes),
    search: (path, query, mode, limit) => ipcRenderer.invoke(IPC.rmSearch, path, query, mode, limit),
    readText: (path, maxBytes) => ipcRenderer.invoke(IPC.rmReadText, path, maxBytes),
    providers: () => ipcRenderer.invoke(IPC.rmProviders),
    rpfInfo: (path) => ipcRenderer.invoke(IPC.rmRpfInfo, path),
    serverProject: (serverDir, cacheRoot) => ipcRenderer.invoke(IPC.rmServerProject, serverDir, cacheRoot),
    disableListPreview: (serverDir, paths) => ipcRenderer.invoke(IPC.rmDisableListPreview, serverDir, paths),
    disableListWrite: (serverDir, content) => ipcRenderer.invoke(IPC.rmDisableListWrite, serverDir, content),
    exportSource: (serverDir, outputDir, rel) => ipcRenderer.invoke(IPC.rmExportSource, serverDir, outputDir, rel)
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    set: (patch) => ipcRenderer.invoke(IPC.settingsSet, patch)
  }
}

contextBridge.exposeInMainWorld('clothStudio', api)
