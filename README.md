<div align="center">

# Cloth Studio

**Desktop toolkit for GTA V / RAGE MP: browse, preview in 3D and build clothing, vehicle and map DLC packs**

![Cloth Studio catalog](docs/screenshots/catalog.png)

</div>

---

**Cloth Studio** is a desktop application for GTA V / RAGE MP server developers. Connect existing DLC packs, look at every item in a real 3D viewer, pick what you need and build a clean, ready-to-use pack for your server — without hand-editing XML/meta files.

> Status: `v1.6.0-beta` · Windows · Electron + React + TypeScript UI · .NET 8 engine built on [CodeWalker.Core](https://github.com/dexyfex/CodeWalker) (MIT).

## Features

- **Clothing catalog** — male / female / all peds, filter by component (tops, legs, shoes…), search by name / model / pack, texture count and variant switcher, 3D preview for each item.
- **One-click pack building** — select items, press *Build* and get a pack with `content.xml`, `setup2.xml`, `ShopPedApparel` meta and compiled `.ymt` files. The result is always packed into **a single `dlc.rpf`**, the layout RAGE MP loads reliably.
- **Vehicles** — 3D viewer, body colours and wheels, livery / tuning checks (`carcols.meta`), livery export.
- **Maps & interiors** — MLO / ymap / ytyp browser with 3D view and object / model / portal / entity-set statistics.
- **Animations** — `.ycd` browser with playback on a male or female ped, bones / duration / frames info, clip list.
- **Archive manager** — scan folders for `.rpf`, tree and table view with sizes and paths, safe export (`.partial` temp file + SHA-256 + re-open check), live log console.
- **Exports page** — background jobs with progress, cancel and logs.
- **Connect DLC** — attach any DLC folder as a source without copying it.

## Screenshots

| Clothing catalog | Vehicles |
|---|---|
| ![Catalog](docs/screenshots/catalog.png) | ![Vehicles](docs/screenshots/vehicles.png) |

| Maps & interiors | Animations |
|---|---|
| ![Maps](docs/screenshots/maps-interiors.png) | ![Animations](docs/screenshots/animations.png) |

## How it works

1. **Connect DLC** — point the app at folders with your source packs.
2. **Browse** — the engine parses `.ydd` / `.ytd` / `.ymt` / `.rpf` and the UI shows previews.
3. **Select** — add items to *My pack*.
4. **Build** — the engine generates meta files, compiles resources and packs a single `dlc.rpf`.
5. **Deploy** — drop the folder into your server's `client_packages/game_resources/dlcpacks/`.

## Build from source

Requirements: Windows, [Node.js 20+](https://nodejs.org/), [.NET 8 SDK](https://dotnet.microsoft.com/download/dotnet/8.0), [Git](https://git-scm.com/).

```powershell
git clone https://github.com/GGLUTT/cloth-studio-ragemp.git
cd cloth-studio-ragemp

# CodeWalker.Core is referenced by the engine; clone it next to the engine project
git clone --depth 1 https://github.com/dexyfex/CodeWalker.git engine/external/CodeWalker

npm install
npm run engine:build     # builds the .NET engine (Release)
npm run dev              # starts the app in development mode
```

Other scripts: `npm run build` (production bundle), `npm run typecheck`, `npm test`.

You need your own GTA V game files / DLC packs as input — none are included in this repository.

## Project layout

| Path | What is inside |
|---|---|
| `src/main` | Electron main process: jobs, IPC, settings, archive service |
| `src/preload` | Typed bridge exposed to the UI as `window.clothStudio` |
| `src/renderer` | React UI (catalog, vehicles, maps, animations, archives, exports) |
| `src/shared` | Types and IPC channel names shared by all processes |
| `engine/ClothStudio.Engine` | C# engine (JSON-RPC over stdio): scanning, 3D export, DLC building |
| `docs/ARCHITECTURE.md` | Architecture notes |

## Notes

- Keep a single pack reasonably small (the app warns above ~1 GB); split content into several packs instead.
- The tool is meant for files you own and content of your own server.

## Author

[GGLUTT](https://github.com/GGLUTT) · Licensed under the [MIT License](LICENSE).
