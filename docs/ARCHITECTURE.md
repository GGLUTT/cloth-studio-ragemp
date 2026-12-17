# Cloth Studio — архитектура и план реализации

Десктоп-инструмент для сборки кастомных паков одежды и машин для GTA V / FiveM / RAGE MP.

## 1. Слои

```
┌──────────────────────────── Electron ────────────────────────────┐
│  Renderer (React + TS + Tailwind + R3F)                          │
│   ├─ Shell: TitleBar, Sidebar                                    │
│   ├─ Pages: Каталог / В паке / Машины / Мой пак / Выгрузки / ... │
│   └─ Store (zustand): фильтры, выбор, активные расцветки, задачи │
│                 ▲  window.clothStudio (contextBridge)            │
│  Preload ───────┘  типизированный API, без доступа к Node        │
│                 ▼  ipcRenderer.invoke / on                       │
│  Main process                                                    │
│   ├─ ipc.ts        — регистрация каналов                         │
│   ├─ engine.ts     — EngineBridge: JSON-RPC по stdio к C# воркеру│
│   ├─ mockEngine.ts — заглушка, если воркер ещё не собран         │
│   └─ protocol cs-asset:// — отдача PNG-превью и glTF из workspace│
└───────────────────────────────┬──────────────────────────────────┘
                                │ stdin/stdout, NDJSON (1 строка = 1 сообщение)
┌───────────────────────────────▼──────────────────────────────────┐
│  ClothStudio.Engine (.NET 8)                                     │
│   ├─ RpcHost         — цикл чтения запросов, нотификации progress│
│   ├─ IArchiveReader  — чтение RPF (CodeWalker.Core)              │
│   ├─ CatalogScanner  — обход dlcpacks, разбор .ymt / .meta       │
│   ├─ PreviewRenderer — рендер PNG (offscreen) / экспорт glTF     │
│   └─ DlcBuilder      — перенумерация, манифесты, упаковка dlc.rpf│
└──────────────────────────────────────────────────────────────────┘
```

### Про «интеграцию с OpenIV»

У OpenIV **нет публичного SDK** — его библиотеки закрыты, а лицензия запрещает их встраивание.
Практический путь, которым идут все подобные инструменты: **CodeWalker.Core** (открытый исходный код)
— он умеет то же самое, что OpenIV на уровне файлов:

| Задача                              | CodeWalker.Core                                   |
|-------------------------------------|---------------------------------------------------|
| Ключи шифрования (AES / NG)         | `GTA5Keys.LoadFromPath(gtaFolder)` — достаёт ключи из **вашего** `GTA5.exe`. Ключи в репозиторий не кладём. |
| Чтение `.rpf` (в т.ч. вложенных)    | `RpfManager`, `RpfFile`, `RpfFileEntry`           |
| `.ydd` / `.yft` / `.ytd`            | `YddFile`, `YftFile`, `YtdFile`                   |
| `.ymt` (CPedVariationInfo)          | `YmtFile` + `MetaXml` / `XmlMeta` (XML ⇄ бинарь)  |
| Создание нового `dlc.rpf`           | `RpfFile.CreateNew` + `RpfFile.CreateFile`        |

Если нужна поддержка именно форматов OpenIV (`.oiv`-пакеты для установки) — это отдельный шаг экспорта:
`.oiv` — это zip с `assembly.xml`, его можно генерировать без OpenIV.

## 2. Протокол Main ⇄ Engine

NDJSON по stdio. Запрос: `{"id":1,"method":"catalog.scan","params":{...}}`
Ответ: `{"id":1,"result":{...}}` или `{"id":1,"error":{"message":"..."}}`
Нотификация (без id): `{"method":"job.progress","params":{"jobId":"...","progress":0.42,"detail":"Снято 3 из 6"}}`

| Метод               | Параметры                                   | Результат            |
|---------------------|---------------------------------------------|----------------------|
| `ping`              | —                                           | `{version}`          |
| `keys.load`         | `{gtaPath}`                                 | `{ok}`               |
| `catalog.scan`      | `{dlcPaths[]}`                              | `CatalogSnapshot`    |
| `previews.render`   | `{jobId, itemIds[], outDir}`                | `{rendered}`         |
| `model.export`      | `{itemId, textureIndex}`                    | `{gltfPath}`         |
| `dlc.build`         | `{jobId, BuildRequest}`                     | `BuildResult`        |

## 3. Логика «СОБРАТЬ DLC»

1. **Сбор**: для каждой выбранной вещи читаем `.ydd` + все `.ytd` расцветок (+ `_p` физику/`.yld`, если есть) из исходных `dlc.rpf`.
2. **Перенумерация** по слоту и полу: `jbib_000_u.ydd`, `jbib_001_u.ydd`… текстуры `jbib_diff_000_a_uni.ytd`, `_b_`, `_c_`…
   Суффикс сохраняется (`_u` → `_uni`, `_r` → `_whi`/`_wht`…).
3. **Манифесты**:
   - `content.xml`, `setup2.xml` (корень `dlc.rpf`);
   - `mp_m_freemode_01_<pack>.ymt` / `mp_f_freemode_01_<pack>.ymt` (CPedVariationInfo, XML → бинарь через CodeWalker);
   - `<pack>_shop_ped_apparel.meta` / `mp_m_freemode_01_<pack>.meta` (ShopPedApparel).
4. **Упаковка**: `dlcpacks/<pack>/dlc.rpf` → `x64/models/cdimages/<pack>_male.rpf` (+ `_female`).
5. **Выходная папка**:
   ```
   <pack>/
     dlcpacks/<pack>/dlc.rpf      — готовый архив
     files/                       — распакованные файлы с новыми ID
     previews/                    — PNG-иконки (тёмный фон)
     build_report.json            — что куда переехало (old → new ID)
     УСТАНОВКА.txt                — инструкция для FiveM / RAGE MP / SP
   ```

## 4. Статус

Готово:
1. Каркас: electron-vite, frameless-окно, preload API, IPC.
2. Движок на CodeWalker.Core (`engine/external/CodeWalker`): чтение OPEN/NG `dlc.rpf` (ключи — из `GTA5.exe`, папка GTA ищется автоматически), вложенные RPF, распакованные папки.
3. Каталог: одежда (ydd + ytd, все слоты и пропсы), машины (`vehicles.meta`, тюнинг из `carcols.meta` + `carvariations.meta`).
4. 3D: экспорт YDD/YFT → GLB (геометрия High-LOD, текстуры DXT → PNG, колёса, детали тюнинга, ливреи), просмотр в R3F, перекраска кузова.
5. Превью: скрытое окно `render.html` (three.js) → PNG в `workspace/previews`; пакетно («Создать превью») и по запросу для каждой расцветки.
6. Сборка DLC: перенумерация, `content.xml`, `setup2.xml`, `ShopPedApparel .meta`, бинарный `.ymt` (через XmlMeta), вложенные `<pack>_male.rpf` / `_p.rpf`, упаковка `dlc.rpf` (OPEN) и проверка повторным открытием.

7. Превью без заглушек: карточка сама просит рендер, когда видна; ошибки показываются с кнопкой «Повторить». Превью всех расцветок копируются в `<пак>/previews` при сборке.
8. Машины: заводские цвета из `carvariations.meta` (палитра GTA), отдельно цвет дисков, примерка дисков (из DLC с дисками и штатных дисков других машин).
9. «Карты и интерьеры»: ymap (сборка сцены, недостающие модели берутся из файлов игры), MLO (комнаты, порталы, entity sets), объекты из ytyp, диски.
10. «Анимации»: словари .ycd, клипы (длительность, кадры, кости), воспроизведение на freemode-педе из игры (скиннинг + запечённые треки в GLB).

Дальше:
- Текстуры из `vehshare.ytd` игры (сейчас общие текстуры машин заменяются серым).
- Манекен `mp_m/f_freemode_01` под одеждой в 3D.
- Сборка DLC машин (сейчас собирается только одежда).
- Установщик (electron-builder), кэш каталога в SQLite.

## 5. Модуль «Архивы» — файловый менеджер RPF и журнал операций

```
Renderer                                   Main                                 Engine (C#)
pages/ArchivesPage.tsx                     archives.ts  ArchiveService          ArchiveExplorer.cs
 ├─ components/archives/ArchiveTree        │  scan()   → Job 'archive'           ├─ Scan(roots)   → ArchiveScanResult
 ├─ components/archives/ArchiveDetails     │  export() → Job 'archive'           ├─ Entries(disk, inner)
 ├─ components/archives/LogConsole         │  IPC archive:* / log:*             └─ Export(items, outDir)
 └─ store/useArchives.ts (zustand)         log.ts  LogBus (кольцевой буфер      нотификации: job.progress, job.log
        ▲ IPC.logEntry / IPC.jobUpdate     + файл workspace/logs/*.log)
                                           rpfNode.ts — Node-заглушка (заголовок RPF7, копия через .partial + sha256)
```

| Метод движка      | Параметры                                  | Результат                      |
|-------------------|--------------------------------------------|--------------------------------|
| `archive.scan`    | `{roots[], jobId?}`                        | `ArchiveScanResult` (дерево `ArchiveNode`, вложенные .rpf — `children`) |
| `archive.entries` | `{diskPath, innerPath}`                    | `ArchiveEntry[]` (путь, размер, binary/resource/rpf, шифрование) |
| `archive.export`  | `{jobId, items[], outputDir, verifyHash}`  | `ArchiveExportResult`          |

Нотификация журнала: `{"method":"job.log","params":{"level":"info","source":"archive.export","text":"…","jobId":"…"}}` —
main кладёт её в `LogBus`, окно получает по `IPC.logEntry` и показывает в `LogConsole` (автопрокрутка, фильтр «проблемы»).

**Выгрузка с проверкой целостности.** Каждый элемент пишется в `<имя>.partial`:
1. архив с диска — потоковое копирование 4 МБ блоками, sha256 на лету, затем повторный sha256 записанного файла;
2. вложенный .rpf / файл внутри архива — `ExtractFile` (ресурсы получают заголовок RSC7), запись, sha256;
3. для .rpf — повторное открытие (`RpfFile.ScanStructure`) и сравнение числа записей;
4. только после этого `File.Move(partial → dst)`; при ошибке/отмене `.partial` удаляется.

Прогресс — через `ProgressSink` (отмена кнопкой «Отмена» → `job.cancel`). Папки для сканирования и папка выгрузки
хранятся в настройках (`archiveRoots`, `archiveOutDir`). Без собранного движка вкладка работает в демо-режиме:
только заголовки RPF7 и копия архивов целиком (`rpfNode.ts`).


## RAGE MP Dumper

Модуль анализа кэша RAGE MP 1.1 (`client_resources`) и восстановления поддерживаемых ресурсов: `src/main/ragemp/` (ядро без Electron в `core/`, сервис-оркестратор `service.ts`), `src/shared/ragemp.ts`, `src/renderer/src/pages/RageMpPage.tsx` + `components/ragemp/`. Тесты — `npm test` (`tests/ragemp`). Подробности и отчёт о поддерживаемых форматах: [RAGEMP_DUMPER.md](RAGEMP_DUMPER.md).
