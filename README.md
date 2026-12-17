<div align="center">

# Cloth Studio

**Desktop toolkit for GTA V / RAGE MP: browse, preview in 3D and build clothing & vehicle DLC packs**
**Десктопный инструмент для GTA V / RAGE MP: просмотр, 3D-превью и сборка DLC-паков одежды и машин**

[English](#english) · [Русский](#русский)

![Cloth Studio catalog](catalog.png)

</div>

---

## English

**Cloth Studio** is a desktop application for GTA V / RAGE MP server developers. It lets you connect existing DLC packs, look at every item in a real 3D viewer, pick what you need and build a clean, ready-to-use pack for your server — without hand-editing XML/meta files.

> Status: `v1.6.0-beta`. Windows. Electron + React + TypeScript UI, .NET 8 engine built on CodeWalker.Core.

### Features

- **Clothing catalog** — male / female / all peds, filter by component (tops, legs, shoes…), search by name / model / pack, textures count and variant switcher, 3D preview for each item.
- **One-click pack building** — select items, press *Build* and get a pack with `content.xml`, `setup2.xml`, `ShopPedApparel` meta and compiled `.ymt` files. The result is always packed into **a single `dlc.rpf`**, which is the layout RAGE MP loads reliably.
- **Vehicles** — 3D viewer, body colours and wheels, livery/tuning checks (`carcols.meta`), export of liveries.
- **Maps & interiors** — MLO / ymap / ytyp browser with 3D view, object / model / portal / entity-set statistics.
- **Animations** — `.ycd` browser with playback on a male or female ped, bones / duration / frames info, clip list.
- **Archive manager** — scan folders for `.rpf`, tree and table view with sizes and paths, safe export (`.partial` temp file + SHA-256 + re-open check), live log console.
- **Exports page** — background jobs with progress, cancel and logs.
- **Connect DLC** — attach any DLC folder as a source without copying it.

### Screenshots

| Clothing catalog | Vehicles |
|---|---|
| ![Catalog](catalog.png) | ![Vehicles](vehicles.png) |

| Maps & interiors | Animations |
|---|---|
| ![Maps](maps-interiors.png) | ![Animations](animations.png) |

### How it works

1. **Connect DLC** — point the app at folders with your source packs.
2. **Browse** — the engine parses `.ydd` / `.ytd` / `.ymt` / `.rpf` and the UI shows previews.
3. **Select** — add items to *My pack*.
4. **Build** — the engine generates meta files and compiles resources, then packs a single `dlc.rpf`.
5. **Deploy** — drop the folder into your server `client_packages/game_resources/dlcpacks/`.

### Tech stack

Electron · React 18 · TypeScript · Tailwind · Zustand · three.js (react-three-fiber) · .NET 8 · CodeWalker.Core.

### Notes

- Large packs: keep a single pack reasonably small (the app warns above ~1 GB); split content into several packs instead.
- The tool works with files you own / your own server content.

### Author

[GGLUTT](https://github.com/GGLUTT)

---

## Русский

**Cloth Studio** — десктопное приложение для разработчиков серверов GTA V / RAGE MP. Подключаете готовые DLC-паки, смотрите каждую вещь в настоящем 3D-вьюере, выбираете нужное и собираете чистый готовый пак для сервера — без ручной правки XML/meta-файлов.

> Статус: `v1.6.0-beta`. Windows. Интерфейс на Electron + React + TypeScript, движок на .NET 8 поверх CodeWalker.Core.

### Возможности

- **Каталог одежды** — мужское / женское / всё, фильтр по компонентам (верх, низ, обувь…), поиск по названию / модели / паку, количество текстур и переключатель расцветок, 3D-превью каждой вещи.
- **Сборка пака в один клик** — выбираете вещи, жмёте *Собрать* и получаете пак с `content.xml`, `setup2.xml`, мета `ShopPedApparel` и скомпилированными `.ymt`. Результат всегда упаковывается в **один `dlc.rpf`** — именно такую раскладку RAGE MP загружает без ошибок.
- **Машины** — 3D-просмотр, цвета кузова и диски, проверка тюнинга для ливрей (`carcols.meta`), экспорт ливрей.
- **Карты и интерьеры** — браузер MLO / ymap / ytyp с 3D-видом, статистика объектов / моделей / порталов / entity sets.
- **Анимации** — браузер `.ycd` с проигрыванием на мужском или женском педе, инфо о костях / длительности / кадрах, список клипов.
- **Менеджер архивов** — сканирование папок на `.rpf`, дерево и таблица с размерами и путями, безопасная выгрузка (временный `.partial` + SHA-256 + повторная проверка), консоль логов в реальном времени.
- **Страница выгрузок** — фоновые задачи с прогрессом, отменой и логами.
- **Подключение DLC** — любую папку с DLC можно подключить как источник без копирования.

### Скриншоты

| Каталог одежды | Машины |
|---|---|
| ![Каталог](catalog.png) | ![Машины](vehicles.png) |

| Карты и интерьеры | Анимации |
|---|---|
| ![Карты](maps-interiors.png) | ![Анимации](animations.png) |

### Как это работает

1. **Подключите DLC** — укажите папки с исходными паками.
2. **Смотрите** — движок разбирает `.ydd` / `.ytd` / `.ymt` / `.rpf`, интерфейс показывает превью.
3. **Выбирайте** — добавляйте вещи в «Мой пак».
4. **Собирайте** — движок генерирует meta-файлы, компилирует ресурсы и упаковывает один `dlc.rpf`.
5. **Заливайте на сервер** — папку в `client_packages/game_resources/dlcpacks/`.

### Стек

Electron · React 18 · TypeScript · Tailwind · Zustand · three.js (react-three-fiber) · .NET 8 · CodeWalker.Core.

### Примечания

- Большие паки: держите один пак разумного размера (приложение предупреждает выше ~1 ГБ), лучше разделить вещи на несколько паков.
- Инструмент работает с файлами, которые у вас есть, и контентом вашего собственного сервера.

### Автор

[GGLUTT](https://github.com/GGLUTT)
