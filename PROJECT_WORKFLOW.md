# AutoCAD Studio — Detailed Project Report

- **Project:** `cad-viewer-app` (shown in the UI as **AutoCAD Studio**)
- **Folder:** `D:\AudoCAD`
- **Purpose:** open and view AutoCAD **DWG** and **DXF** drawings in a web browser
- **Report basis:** full source-code review **and** a live run on 11 Dec 2026 (Windows, Node.js v22.12.0, npm 10.9.0). All timings in this report were measured on this machine.

> 📖 **How to read this report** — every section starts with a short *In simple words* part, followed by the technical details (files, methods, APIs, numbers).
>
> 🖼️ **Diagrams** use Mermaid. They render automatically on GitHub, GitLab and Azure DevOps. In VS Code, install the **Markdown Preview Mermaid Support** extension (`bierner.markdown-mermaid`) and open the preview with `Ctrl+Shift+V`. Section 3 also contains a plain-text version of the main flow.

**Contents**

1. [Project Overview](#1-project-overview)
2. [Folder/File Responsibilities](#2-folderfile-responsibilities)
3. [End-to-End Mermaid Workflow Diagram](#3-end-to-end-mermaid-workflow-diagram)
4. [Detailed Runtime Flow](#4-detailed-runtime-flow)
5. [Server-Render vs Client-Render Pipelines](#5-server-render-vs-client-render-pipelines)
6. [State Management and Performance Behavior](#6-state-management-and-performance-behavior)
7. [Run Instructions](#7-run-instructions)
8. [Presentation (PPT Slides)](#8-presentation-ppt-slides)

---

## 1. Project Overview

### 1.1 In simple words

AutoCAD Studio is a website for **looking at AutoCAD drawings**. You choose a drawing — a built-in sample, a file from your computer, or a link from the internet — and the app shows it so you can zoom, pan, rotate and look inside it (layers, blocks, object types).

The interesting part: the drawing can be drawn in **two different places**.

| Question | Server Render | CAD Viewer |
|---|---|---|
| Who does the hard work? | A small **Node.js server** | **Your browser** (graphics card) |
| What travels over the network? | Only **pictures** (JPEG) | The **whole drawing** + the CAD engine |
| Best for | Quick viewing, weak devices, big files | Full CAD tools, private local files |

A third view, the **DWG Inspector**, opens the drawing's internal tables and shows statistics.

### 1.2 Screen modes (tabs)

| Tab | Angular component | Drawing is read by | Drawing is drawn by | Browser receives | Needs Node server? |
|---|---|---|---|---|---|
| **Server Render** (default) | `ServerCadViewerComponent` | Node.js — `server/cad-renderer.js` | Node.js — Skia canvas | JPEG images (≈18–150 KB each) | ✅ Yes (port 3000) |
| **CAD Viewer** | `CadViewerComponent` → Vue `MlCadViewer` | Browser — LibreDWG WASM worker (DWG) or data-model parser (DXF) | Browser — Three.js / WebGL | Drawing file + JS/WASM engines | ❌ No |
| **DWG Inspector** | `CadInspectorComponent` | Browser — LibreDWG WASM (main thread) | Nothing is drawn — tables and stats only | Drawing file + 7.5 MB WASM | ❌ No |
| **Split View** | CAD Viewer + Inspector side by side | Browser | Browser | Same as above | ❌ No |

### 1.3 Main features

- **Formats:** DWG (binary, read with LibreDWG) and DXF (text).
- **Ways to open a drawing:** 9 built-in samples (header list), *Open Local File*, drag & drop, *Open from Online URL* (4 quick links included), and *Upload* to the server (Server Render tab).
- **Server Render tools:** wheel zoom around the cursor, left-drag pan, right-drag or Shift-drag rotate, ＋ / －, ⟲ / ⟳ (±15°), *Extents* (or double-click), grid on/off, live metrics (server ms, round-trip ms, image KB).
- **CAD Viewer tools (MLightCAD):** ribbon (File, Home, Insert, Review, Measurement), layer manager, properties, command line, Model/Layout tabs, find text, measure, markup, export (PDF/SVG/HTML plugins), notifications.
- **DWG Inspector:** version, entity total, entity-type breakdown, layers table (ACI colour, linetype, frozen/locked), block records with handles.
- **UI:** dark/light theme, fullscreen, drag-and-drop overlay, footer status bar.

### 1.4 Technology stack (installed versions)

| Layer | Technology | Version | Role |
|---|---|---|---|
| Frontend framework | Angular — standalone components, signals, OnPush, **zoneless** (no zone.js) | 21.2.26 | App shell, state, UI |
| Build / dev server | `@angular/build:application` (esbuild) + Vite-based dev server | 21.2.30 | Bundling and serving |
| Language | TypeScript (strict mode) | 5.9.3 | Frontend code |
| CAD viewer UI | `@mlightcad/cad-viewer` (Vue 3 component `MlCadViewer`) | 1.7.8 | Complete CAD user interface |
| CAD core | `@mlightcad/cad-simple-viewer`, `@mlightcad/data-model`, `@mlightcad/three-renderer` | 1.7.8 / 1.15.30 / 1.7.8 | Document manager, CAD database, rendering |
| DWG reader | `@mlightcad/libredwg-web` (LibreDWG compiled to WebAssembly), `@mlightcad/libredwg-converter` | 0.9.2 / 3.15.30 | Reads DWG files |
| Graphics | Three.js (WebGL) | 0.187.0 | GPU drawing in the browser |
| Vue runtime (needed by `MlCadViewer`) | Vue, Element Plus, vue-i18n | 3.5.46 / 2.14.8 / 11.4.23 | UI framework of the CAD viewer |
| Server | Node.js + Express | 22.12.0 / 5.3.0 | REST API |
| Server drawing | `@napi-rs/canvas` (Skia backend) | 1.2.0 | Draws the drawing into JPEG/PNG |
| Server parsing | `dxf-parser` + LibreDWG WASM from `public/wasm/` | 1.1.2 | DXF parsing, DWG → DXF conversion |
| Upload handling | `multer` | 2.5.0 | Saves uploads in `server/uploads/` |
| Tests | Vitest + jsdom via `@angular/build:unit-test` | 4.1.12 | Unit tests |

> ℹ️ The server versions above are the **installed** ones (they match `server/package-lock.json`). `server/package.json` still declares older ranges — see §7.3.

### 1.5 Big picture

```mermaid
flowchart LR
    subgraph BROWSER ["Browser - http://localhost:4300"]
        APP["App component<br/>header, tabs, signals"]
        SRVUI["ServerCadViewerComponent<br/>shows server images"]
        CLIUI["CadViewerComponent<br/>hosts Vue MlCadViewer"]
        INSUI["CadInspectorComponent<br/>tables and stats"]
        ENG["CadEngineService<br/>LibreDWG WASM + converter setup"]
        WRK["Web Workers<br/>DWG parser + MTEXT renderer"]
    end
    subgraph ASSETS ["Static files - public/"]
        SMP["samples: DWG and DXF files"]
        WSM["wasm/libredwg-web.wasm"]
        WKS["workers: JS + WASM"]
    end
    subgraph NODE ["Node.js render server - http://localhost:3000"]
        API["Express API<br/>server.js"]
        REN["CadRenderer<br/>cad-renderer.js"]
        CCH[("In-memory model cache")]
        UPD[("server/uploads/")]
    end
    APP --> SRVUI
    APP --> CLIUI
    APP --> INSUI
    APP --> ENG
    SRVUI -->|"JSON + JPEG over HTTP"| API
    API --> REN
    REN --> CCH
    API --> UPD
    REN -.->|"reads"| SMP
    REN -.->|"loads"| WSM
    CLIUI --> ENG
    CLIUI --> WRK
    CLIUI -.->|"fetches drawing"| SMP
    ENG -.->|"fetches"| WSM
    WRK -.->|"fetches"| WKS
```

### 1.6 Status at a glance (verified by running the app)

| Area | Result | Details |
|---|---|---|
| Server Render | ✅ Works | 9 samples rendered correctly. `lockers.dwg` never finished parsing (> 4 min at 100 % CPU) and blocked the whole server. `block-color.dxf` was not tested. See §5.1.7 and §6.10. |
| CAD Viewer — local files | ✅ Works (from the second visit of the tab) | `hatch.dxf` and `polyline-survey_2013.dwg` opened and were drawn. See §5.2.5. |
| CAD Viewer — first visit | ⚠️ Empty drawing area | The WebGL canvas is created outside the page. See §5.2.5. |
| CAD Viewer — built-in samples | ⚠️ "Failed to open file /samples/…" | Relative URL problem. See §5.2.5. |
| DWG Inspector | ⚠️ Works, with 2 display bugs | Version shows `[object Object]`; entity breakdown is not refreshed. See §5.3. |
| Unit tests | ⚠️ Outdated | `app.spec.ts` is still the Angular CLI starter test. See §7.6. |
| Docs / config | ℹ️ Drift | `README.md` says port 4200 and "no backend needed"; the real dev port is **4300** and the default tab needs the Node server. |

---

## 2. Folder/File Responsibilities

### 2.1 In simple words

- `src/` is the **website** (Angular).
- `server/` is the **picture-making server** (Node.js).
- `public/` holds files the browser downloads **as they are**: sample drawings, the WebAssembly engine and worker scripts.
- The root config files tell npm, Angular and TypeScript how to build and run everything.

### 2.2 Folder tree

```text
D:\AudoCAD
├── angular.json             Angular workspace: build / serve / test targets, assets, global styles
├── package.json             Frontend dependencies, npm scripts, three.js postinstall patch
├── package-lock.json        Exact frontend dependency versions
├── tsconfig.json            Shared TypeScript settings (strict) + path aliases for three.js examples
├── tsconfig.app.json        Compiles src/**/*.ts for the app (specs excluded)
├── tsconfig.spec.json       Compiles specs with vitest/globals types
├── .editorconfig            Editor formatting rules
├── .prettierrc              Prettier formatting rules
├── .gitignore               Ignores dist, node_modules, .angular/cache, server/node_modules, server/uploads
├── .vscode/                 extensions.json, launch.json, tasks.json, mcp.json
├── README.md                Original project readme
├── PROJECT_WORKFLOW.md      This report
├── public/                  Copied as-is to the site root (/)
│   ├── favicon.ico
│   ├── samples/             11 sample drawings (9 DWG + 2 DXF)
│   ├── wasm/                LibreDWG WebAssembly (used by the Inspector and the Node server)
│   └── workers/             Web Worker bundles used by the CAD Viewer
├── src/                     Angular application
│   ├── index.html           Page shell: <app-root>, base href, Google Fonts
│   ├── main.ts              Starts Angular: bootstrapApplication(App, appConfig)
│   ├── styles.scss          Global styles
│   └── app/
│       ├── app.ts           Root component "App": state (signals), file loading, tabs
│       ├── app.html         Layout: header, modals, main area, footer
│       ├── app.scss         Studio theme and layout styles
│       ├── app.config.ts    Global providers (HttpClient with fetch, error listeners)
│       ├── app.spec.ts      Unit test (Angular CLI starter test)
│       ├── services/
│       │   └── cad-engine.service.ts     LibreDWG WASM + DWG converter + metadata
│       └── components/
│           ├── server-cad-viewer/        Server Render tab (.ts + .scss)
│           ├── cad-viewer/               CAD Viewer tab: Angular -> Vue bridge (.ts + .scss)
│           └── cad-inspector/            DWG Inspector tab (.ts + .scss)
├── server/                  Node.js render server (its own npm project)
│   ├── package.json         start = node server.js
│   ├── package-lock.json    Exact server dependency versions
│   ├── server.js            Express API: routes, upload, safe file lookup
│   ├── cad-renderer.js      Parse DWG/DXF -> model -> draw JPEG/PNG
│   └── uploads/             Uploaded drawings (auto-created, git-ignored)
├── dist/                    Production build output (git-ignored)
├── .angular/                Angular CLI build cache (git-ignored)
└── node_modules/            Installed frontend packages (git-ignored)
```

### 2.3 Root configuration files

| File | Responsibility | Important details |
|---|---|---|
| `package.json` | Frontend dependencies and npm scripts | `start` → `ng serve --port 4300` · `server` → `npm --prefix server start` · `build` → `ng build` · `watch` → `ng build --watch --configuration development` · `test` → `ng test` · `postinstall` adds `./examples/jsm/controls/OrbitControls` and `./examples/jsm/libs/stats.module` to the `exports` of `node_modules/three/package.json` (MLightCAD imports these paths, three 0.187 does not export them). The `@mlightcad/*-plugin`, `pdf-renderer`, `cad-agent-*` and `cad-script-*` packages are listed because `@mlightcad/cad-viewer` declares them as **peer dependencies** — the source code imports only 5 MLightCAD packages. |
| `angular.json` | Build, serve and test targets | Builder `@angular/build:application`, entry `src/main.ts` · `externalDependencies: node:module, node:fs, node:path` — the LibreDWG Emscripten loader references these Node-only modules, so they are kept out of the browser bundle · `assets`: everything in `public/` is copied to `/` · global styles in order: Element Plus CSS → `cad-viewer.css` → `src/styles.scss` · production budgets: initial bundle 12 MB warning / 20 MB error, component styles 50 kB / 100 kB · `outputHashing: all` · `ng serve` uses the development configuration (no optimisation, source maps) · test builder `@angular/build:unit-test`. |
| `tsconfig.json` | TypeScript and Angular compiler settings | `strict`, `noImplicitOverride`, `noPropertyAccessFromIndexSignature`, `noImplicitReturns`, `isolatedModules`, target `ES2022`, module `preserve` · Angular: `strictTemplates`, `strictInjectionParameters`, `strictInputAccessModifiers` · `paths` map the two three.js example imports to real `.js` files. |
| `tsconfig.app.json` | App compilation | Includes `src/**/*.ts`, excludes `*.spec.ts`. |
| `tsconfig.spec.json` | Test compilation | Includes specs and `.d.ts` files; types `vitest/globals`. |
| `.vscode/launch.json` | Debug configurations | "ng serve" opens `http://localhost:4200/` — ⚠️ the app actually runs on **4300**. |
| `.vscode/tasks.json` | npm tasks | Background tasks for `npm: start` and `npm: test`. |
| `.vscode/extensions.json` | Recommended extensions | `angular.ng-template`. |
| `.gitignore` | Git ignore rules | Also ignores `server/node_modules` and `server/uploads`. |

### 2.4 Frontend source — `src/`

| File | Type | Responsibility | Key members |
|---|---|---|---|
| `src/index.html` | HTML shell | Loads Google Fonts (Inter, JetBrains Mono), sets `<base href="/">`, contains `<app-root>` | — |
| `src/main.ts` | Entry point | `bootstrapApplication(App, appConfig)` | — |
| `src/styles.scss` | Global styles | Resets and shared drafting styles | — |
| `src/app/app.config.ts` | Providers | `provideBrowserGlobalErrorListeners()` (sends uncaught errors and unhandled promise rejections to Angular's `ErrorHandler`) and `provideHttpClient(withFetch())`. No router is configured (single screen; `@angular/router` is installed but unused). No zone.js. | `appConfig` |
| `src/app/app.ts` | Root component `App` (`app-root`) | Owns the global state (signals); sample catalogue (9 items) and 4 online quick links; loading from sample, local file, drag & drop and URL; tab switching; theme; fullscreen | `selectSample()`, `openUrlModal()`, `closeUrlModal()`, `loadFromOnlineUrl()`, `onFileInputChange()`, `handleLoadedFile()`, `inspectUrlDrawing()` (private), `setTab()`, `toggleTheme()`, `toggleFullscreen()`, `onDragOver()`, `onDragLeave()`, `onDrop()`, `formatFileSize()` |
| `src/app/app.html` | Template | Drag-and-drop overlay, online-URL modal, header (logo, file pill, sample picker, 4 mode buttons, URL / local file / theme / fullscreen buttons), main area (`@if` per mode), footer status bar | Uses `@if`, `@else` and `@for` control flow |
| `src/app/app.scss` | Styles | Dark/light theme classes and the main layout (including `mode-split`) | — |
| `src/app/services/cad-engine.service.ts` | `CadEngineService` (root singleton) | 1) registers the DWG converter and creates the `AcApDocManager` singleton with worker URLs; 2) lazily loads LibreDWG WASM; 3) extracts DWG metadata | `initConverters()`, `getLibreDwg()`, `parseDwgMetadata()`, interface `DwgInspectionResult` |
| `components/server-cad-viewer/server-cad-viewer.component.ts` | `ServerCadViewerComponent` | Thin client for the Node server: drawing list, upload, camera maths, render requests, instant preview | Inputs `theme`, `serverUrl` (default `http://localhost:3000`) · `init()`, `selectDrawing()`, `upload()`, `resetView()`, `zoomBy()`, `rotateBy()`, `onWheel()`, `onPointerDown()`, `onPointerMove`, `onPointerUp`, `requestRender()`, `previewTransform` |
| `components/cad-viewer/cad-viewer.component.ts` | `CadViewerComponent` | Mounts a Vue 3 app with `MlCadViewer` inside an Angular `<div>`, forwards inputs to Vue, shows an error card with retry | Inputs `url`, `localFile`, `theme`, `locale`, `background` · outputs `fileLoaded`, `loadingError` (declared, never emitted) · `mountVueViewer()`, `retryLoad()` |
| `components/cad-inspector/cad-inspector.component.ts` | `CadInspectorComponent` | Shows a `DwgInspectionResult`: stat cards, entity chips with % bars, layers table with ACI colour swatch, block cards | Input `inspectionData` · `entityList` (computed), `getAciHex()` |
| `components/*/*.component.scss` | Component styles | The server image uses `transform-origin: 0 0` and `will-change: transform` (required by the preview maths in §6.8) | — |
| `src/app/app.spec.ts` | Unit test | Angular CLI starter test: "should create the app" and "should render title" (expects an `<h1>` with "Hello, cad-viewer-app", which the current template does not have) | — |

### 2.5 Static assets — `public/` (served at the site root `/`)

| URL path | Size | Listed in | Purpose |
|---|---|---|---|
| `/samples/architectural_-_annotation_scaling_and_multileaders.dwg` | 184.6 KB | Server list only (its default drawing) | Annotation scaling and multileaders |
| `/samples/autodesk-architectural.dwg` | 129.0 KB | Header (default) + Server list | Autodesk building plan, 64 layers |
| `/samples/baseline-sample.dwg` | 79.7 KB | Header + Server list | Mechanical drawing with dimensions |
| `/samples/block-color.dxf` | 592.1 KB | Header + Server list | ACI colours and blocks |
| `/samples/canteen.dwg` | 2.5 MB | Header + Server list | Floor plan, 24,845 entities |
| `/samples/geometry-circle_2013.dwg` | 16.0 KB | Server list only | AutoCAD 2013 circle test |
| `/samples/hatch.dxf` | 715.6 KB | Header + Server list | Hatch patterns |
| `/samples/lockers.dwg` | 2.1 MB | Header + Server list | Locker room layout (⚠️ blocks the server, §6.10) |
| `/samples/map-of-uae.dwg` | 190.5 KB | Header + Server list | GIS map |
| `/samples/patient-chairs.dwg` | 555.4 KB | Header + Server list | Clinic equipment blocks |
| `/samples/polyline-survey_2013.dwg` | 15.9 KB | Header + Server list | AutoCAD 2013 survey polyline |
| `/wasm/libredwg-web.wasm` | 7.5 MB | Inspector (browser) + Node server | LibreDWG engine |
| `/wasm/libredwg-web.js` | 107.6 KB | Node server (`require()`) | Emscripten loader ("glue") for the WASM |
| `/wasm/libredwg-web.d.ts`, `/wasm/.inputs-sha256` | 37.9 KB / tiny | Developers | Type definitions and build checksum |
| `/workers/libredwg-parser-worker.js` | 203.2 KB | CAD Viewer | Web Worker that parses DWG files |
| `/workers/libredwg-web.wasm` | 10.8 MB | CAD Viewer (parser worker) | LibreDWG engine used by the worker |
| `/workers/libredwg-converter.umd.cjs` | 60.7 KB | CAD Viewer support file | UMD build of the LibreDWG converter |
| `/workers/mtext-renderer-worker.js` | 1.4 MB | CAD Viewer | Web Worker for MTEXT (multi-line text) layout |
| `/favicon.ico` | 14.7 KB | Browser tab | Icon |

### 2.6 Server — `server/`

| File | Responsibility | Important details |
|---|---|---|
| `server/package.json` | Server dependencies and `start` script | `start` → `node server.js` · declares `express ^4.21.2`, `multer ^1.4.5-lts.1`, `@napi-rs/canvas ^0.1.65`, `cors ^2.8.5`, `dxf-parser ^1.1.2` — ⚠️ out of sync with the lock file (Express 5.3.0, Multer 2.5.0, canvas 1.2.0) |
| `server/server.js` | HTTP API | Port `process.env.PORT` or 3000 · CORS for all origins, exposes `X-Render-Time-Ms` and `X-Entity-Count` · Multer disk storage in `server/uploads/`, file name `<Date.now()>-<safe name>`, 200 MB limit, only `.dwg` / `.dxf` · `resolveDrawing()` uses `path.basename` (blocks `../` tricks — a traversal attempt returned 404 in testing) and searches `uploads/` first, then `public/samples/` · routes in §5.1.2 |
| `server/cad-renderer.js` | Parsing + drawing engine | `getLibreDwg()` loads `public/wasm/libredwg-web.js` and `@mlightcad/libredwg-web` from the **root** `node_modules` (once) · `CadModel` holds entities, blocks, layers, drawing bounds and a bounding box per entity · `CadRenderer.loadCadFile()` parses and caches · `CadRenderer.render()` draws with Skia and encodes JPEG/PNG |
| `server/uploads/` | Uploaded files | Created at start-up; files are never deleted automatically |

### 2.7 How the pieces depend on each other

```mermaid
flowchart TD
    MAIN["main.ts"] --> APP["App - app.ts / app.html"]
    CFG["app.config.ts<br/>HttpClient with fetch, global error listeners"] --> APP
    APP --> SV["ServerCadViewerComponent"]
    APP --> CV["CadViewerComponent"]
    APP -->|"inspectionData input"| CI["CadInspectorComponent"]
    APP --> ES["CadEngineService"]
    ES -.->|"DwgInspectionResult"| APP
    CV --> ES
    SV -->|"HttpClient + fetch"| SJS["server/server.js"]
    SJS --> CR["server/cad-renderer.js"]
    CR --> LW1["LibreDWG WASM<br/>public/wasm"]
    CR --> DXP["dxf-parser"]
    CR --> SKIA["@napi-rs/canvas - Skia"]
    CV -->|"Vue createApp"| MLC["MlCadViewer<br/>@mlightcad/cad-viewer"]
    MLC --> DOC["AcApDocManager<br/>@mlightcad/cad-simple-viewer"]
    ES -->|"registers DWG converter"| CVM["AcDbDatabaseConverterManager<br/>@mlightcad/data-model"]
    ES -->|"createInstance"| DOC
    DOC --> CVM
    CVM --> LDC["AcDbLibreDwgConverter<br/>workers/libredwg-parser-worker.js"]
    DOC --> VIEW["AcTrView2d<br/>Three.js WebGL"]
    DOC --> MTX["MTEXT worker pool<br/>mtext-renderer-worker.js"]
    ES -->|"parseDwgMetadata"| LW2["@mlightcad/libredwg-web<br/>/wasm/libredwg-web.wasm"]
```

---

## 3. End-to-End Mermaid Workflow Diagram

### 3.1 In simple words

A drawing can take **three journeys**:

1. **Server Render** — the drawing stays on the server; only pictures come back to the browser.
2. **CAD Viewer** — the drawing comes to the browser and is drawn by the graphics card.
3. **DWG Inspector** — the drawing comes to the browser and is read for statistics.

The file you pick in the **header** feeds journeys 2 and 3. The **Server Render** tab has its own drawing list and its own *Upload* button.

### 3.2 Master workflow (all modes)

```mermaid
flowchart TD
    START(["User opens http://localhost:4300"]) --> BOOT["index.html loads main.ts<br/>bootstrapApplication(App, appConfig)"]
    BOOT --> INIT["App created<br/>signals get default values<br/>activeTab = server"]
    INIT --> TAB{"Which tab is active?"}
    INIT --> PICK{"User picks a drawing<br/>in the header?"}

    TAB -->|"Server Render - default"| S1["ServerCadViewerComponent starts<br/>ResizeObserver + 5 s status timer"]
    S1 --> S2["GET /api/drawings"]
    S2 -->|"no answer"| S0["Overlay: render server offline<br/>auto retry every 5 s"]
    S0 --> S2
    S2 -->|"list received"| S3["selectDrawing(name)<br/>GET /api/drawings/:file"]
    S3 --> S4["Server parses once and caches<br/>DWG to DXF via LibreDWG, dxf-parser, CadModel"]
    S4 --> S5["resetView() then requestRender()"]
    S5 --> S6["GET /api/render with size, zoom,<br/>pan, rotation, theme, grid, quality"]
    S6 --> S7["Server culls, draws with Skia,<br/>encodes JPEG"]
    S7 --> S8["Browser decodes and swaps the image<br/>shows server ms, round trip, KB"]
    S8 --> S9{"Zoom, pan, rotate,<br/>resize or upload?"}
    S9 -->|"camera change"| S10["Update cam signal<br/>instant CSS preview transform"]
    S10 --> S5
    S9 -->|"upload"| S11["POST /api/upload<br/>saved in server/uploads"]
    S11 --> S4

    TAB -->|"CAD Viewer or Split View"| C1["CadViewerComponent starts"]
    C1 --> C2["CadEngineService.initConverters()<br/>register DWG converter, create AcApDocManager"]
    C2 --> C3["Vue app with MlCadViewer<br/>mounted in viewer-canvas-host"]
    C3 --> C4{"url or localFile?"}
    C4 -->|"url"| C5["Viewer fetches the URL"]
    C4 -->|"localFile"| C6["Viewer reads the File"]
    C5 --> C7{"File type?"}
    C6 --> C7
    C7 -->|"DWG"| C8["LibreDWG converter<br/>parser Web Worker + WASM"]
    C7 -->|"DXF"| C9["data-model DXF parser<br/>main thread"]
    C8 --> C10["AcDbDatabase<br/>entities, layers, blocks, layouts"]
    C9 --> C10
    C10 --> C11["AcTrView2d builds a Three.js WebGL scene<br/>MTEXT via worker pool"]
    C11 --> C12["User works with layers, measure,<br/>find, markup, export"]

    PICK -->|"sample"| P1["selectSample()"]
    PICK -->|"local file or drag and drop"| P2["handleLoadedFile(file)"]
    PICK -->|"online URL"| P3["loadFromOnlineUrl()<br/>fetch, Blob, File"]
    P3 --> P2
    P1 --> P4["Signals updated: currentUrl,<br/>currentLocalFile, name, type, size"]
    P2 --> P4
    P4 -->|"inputs"| C1
    P4 --> P5{"DWG?"}
    P5 -->|"yes"| P6["parseDwgMetadata()<br/>LibreDWG WASM on the main thread"]
    P5 -->|"no - DXF"| P7["Placeholder result"]
    P6 --> P8["currentInspection signal"]
    P7 --> P8
    P8 --> P9["CadInspectorComponent<br/>stats, entity chips, layers, blocks"]
```

### 3.3 Server Render — request sequence

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant B as Browser - ServerCadViewerComponent
    participant E as Express - server.js
    participant R as CadRenderer
    participant L as LibreDWG WASM in Node
    participant P as dxf-parser
    participant K as Skia canvas

    U->>B: Open the app (Server Render is the default tab)
    B->>E: GET /api/drawings
    E-->>B: list of samples and uploads
    B->>E: GET /api/drawings/name
    E->>R: loadCadFile(path)
    alt model already in cache
        R-->>E: cached CadModel
    else first time for this file
        alt DWG file
            R->>L: dwg_write_dxf(bytes)
            L-->>R: DXF text
        else DXF file
            R->>R: read the file as UTF-8 text
        end
        R->>P: parseSync(dxfText)
        P-->>R: entities, blocks, layers
        R->>R: build CadModel with bounds and per-entity boxes, store in cache
    end
    E-->>B: name, entities, bounds, center, layers
    loop every camera change, at most 1 request in flight
        U->>B: wheel, drag, buttons or window resize
        B->>B: update cam signal and CSS preview
        B->>E: GET /api/render?file, size, zoom, pan, rotation, theme, grid, quality
        E->>R: render(model, options)
        R->>K: draw only visible, large-enough entities
        K-->>R: JPEG buffer
        R-->>E: buffer and render time
        E-->>B: image/jpeg with X-Render-Time-Ms and X-Entity-Count
        B->>B: decode, swap image, revoke old blob URL
    end
```

### 3.4 CAD Viewer — request sequence

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant A as App component
    participant S as CadEngineService
    participant V as CadViewerComponent
    participant M as Vue MlCadViewer
    participant D as AcApDocManager
    participant C as Converter manager
    participant W as DWG parser worker
    participant G as Three.js WebGL view

    U->>A: Click CAD Viewer (or Split View)
    A->>S: initConverters() - first time only
    S->>C: register DWG with AcDbLibreDwgConverter (worker mode)
    S->>D: createInstance(worker URLs) - singleton created here
    A->>V: render app-cad-viewer with url, localFile, theme, background
    V->>S: initConverters() - already done, no-op
    V->>M: createApp, use i18n and ElementPlus, mount
    M->>D: createInstance(container, baseUrl, autoResize)
    Note over M,D: First call wins. On the first visit the existing<br/>singleton is reused and these options are ignored (see 5.2.5)
    alt localFile is set
        M->>D: open the File (DWG as ArrayBuffer, DXF as text)
    else url is set
        M->>D: openUrl(url)
    end
    D->>C: choose converter by file type
    alt DWG
        C->>W: parse bytes in a Web Worker (LibreDWG WASM)
        W-->>C: parsed DWG data
    else DXF
        C->>C: parse text on the main thread
    end
    C-->>D: AcDbDatabase
    D->>G: convert entities progressively and draw
    G-->>U: interactive drawing (pan, zoom, select, measure)
```

### 3.5 DWG Inspector — request sequence

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant A as App component
    participant S as CadEngineService
    participant L as LibreDWG WASM in browser
    participant I as CadInspectorComponent

    U->>A: pick a sample, local file or URL, or drop a file
    A->>A: update currentUrl or currentLocalFile, name, type, size
    alt DWG file
        A->>A: fetch(url) or file.arrayBuffer()
        A->>S: parseDwgMetadata(buffer)
        S->>L: createModule() on first use, downloads /wasm/libredwg-web.wasm
        S->>L: dwg_read_data, dwg_get_version_type, dwg_get_codepage
        S->>L: convert(dwg) into a JS database
        S->>S: read LAYER and BLOCK_RECORD tables, count entity types
        S->>L: dwg_to_svg (optional), then dwg_free
        S-->>A: DwgInspectionResult
    else DXF file
        A->>A: build a placeholder result (layer 0, 1 entity)
    end
    A->>I: inspectionData input from the currentInspection signal
    I-->>U: stats cards, entity chips, layers table, block cards
```

### 3.6 Plain-text version (for viewers without Mermaid)

```text
User ──► Browser: Angular app (http://localhost:4300)
          │
          ├─ Server Render tab ── camera (zoom/pan/rotate) ──► Node server (http://localhost:3000)
          │        ▲                                            │ parse once: LibreDWG (DWG→DXF) → dxf-parser
          │        └──────────────── JPEG image ◄───────────────┘ cache model, draw with Skia (culling + LOD)
          │
          ├─ CAD Viewer tab ──► Vue MlCadViewer ──► AcApDocManager
          │        DWG → LibreDWG Web Worker (WASM)   |   DXF → data-model parser
          │        → AcDbDatabase → Three.js WebGL canvas (drawn by your graphics card)
          │
          └─ DWG Inspector tab ──► CadEngineService.parseDwgMetadata (LibreDWG WASM)
                   → version, layers, blocks, entity counts → cards and tables
```

---

## 4. Detailed Runtime Flow

### 4.1 In simple words

When the page opens, Angular builds the screen and shows the **Server Render** tab. That tab immediately asks the server for its list of drawings, opens the default drawing and asks for the first picture. Nothing heavy (WebAssembly, workers, drawing files) is downloaded into the browser until you open the CAD Viewer or Inspector — or pick a sample in the header.

### 4.2 Step 1 — Start-up sequence

| # | What happens | Where in the code |
|---|---|---|
| 1 | The browser loads `index.html` (fonts, `styles.css`, `main.js`) | `src/index.html` |
| 2 | Angular starts the root component | `main.ts` → `bootstrapApplication(App, appConfig)` |
| 3 | Global providers are registered: error listeners and `HttpClient` using `fetch`. zone.js is not loaded, so change detection is **zoneless** | `app.config.ts` |
| 4 | `App` is created; signals get their defaults: `activeTab='server'`, `currentUrl='/samples/autodesk-architectural.dwg'`, `currentTheme='dark'`, … | `app.ts` |
| 5 | `App.ngOnInit()` sees the Server tab and does **not** start WASM or download the sample | `app.ts` |
| 6 | The template renders the header, `<app-server-cad-viewer>`, the hidden inspector and the footer | `app.html` |
| 7 | The server viewer starts: `init()` → `GET /api/drawings`; a `ResizeObserver` watches the viewport; window `pointermove` / `pointerup` listeners are added; a 5-second reconnect timer starts | `server-cad-viewer.component.ts` |
| 8 | The default drawing `architectural_-_annotation_scaling_and_multileaders.dwg` (or the first one in the list) is selected → `GET /api/drawings/:file` → the server parses and caches it | `selectDrawing()` |
| 9 | `resetView()` → `requestRender()` → `GET /api/render` → the JPEG is shown with its metrics | `requestRender()` |

**Measured:** Angular dev build 14.4 s. First picture of the default drawing (1,325 entities): 35.5 ms server render, 54 ms round trip, 18 KB image (small test window, 1.5× pixel ratio).

### 4.3 Step 2 — Choosing a drawing

| Input | UI control | Method chain | Network | Affects |
|---|---|---|---|---|
| Built-in sample | Header **Sample** list | `selectSample()` → update signals → DWG: `inspectUrlDrawing(url)` → `fetch(url)` → `parseDwgMetadata()`; DXF: placeholder result | `GET /samples/<file>` (+ `/wasm/libredwg-web.wasm` the first time) | CAD Viewer (`url`), Inspector |
| Local file | **Open Local File** (`<input type="file" accept=".dwg,.dxf">`) | `onFileInputChange()` → `handleLoadedFile(file)` → DWG: `file.arrayBuffer()` → `parseDwgMetadata()` | None — the file stays on your PC | CAD Viewer (`localFile`), Inspector |
| Drag & drop | Drop anywhere on the page | `onDragOver()` (overlay on) → `onDrop()` → extension check → `handleLoadedFile(file)`; wrong type → `alert()` | None | Same as local file |
| Online URL | **Open from Online URL** modal or one of 4 quick links | `openUrlModal()` → `loadFromOnlineUrl(url)` → `fetch(url)` → `Blob` → `new File()` → `handleLoadedFile()` → modal closes | `GET <remote URL>` (the remote server must allow CORS) | Same as local file |
| Server list | Drop-down in the Server Render toolbar | `selectDrawing(name)` → `GET /api/drawings/:file` → `resetView()` | Server API | Server Render only |
| Server upload | **Upload** in the Server Render toolbar | `upload(event)` → `POST /api/upload` (FormData field `file`) → refresh list → select the uploaded file | Server API | Server Render only |

**Rules worth knowing**

- The file type is decided by the **extension only**: `.dxf` → DXF, anything else → DWG.
- For online URLs the file name is the last part of the path without `?query` (fallback `online-drawing.dwg`); the created `File` gets MIME type `application/acad` (DWG) or `application/dxf`.
- Picking a local/online file sets `currentUrl` to `''` and `currentLocalFile` to the `File`; picking a sample does the opposite. `CadViewerComponent.ngOnChanges()` turns this into exactly one of `url` / `localFile` for the Vue viewer.
- DXF files get a **placeholder** inspection result (layer `0` — plus `Defpoints` for samples — and 1 entity). The Inspector does not really analyse DXF.
- ✅ Verified: picking a header sample while on **Server Render** does **not** change the server drawing, but the browser still downloads the file and parses it with WASM (`GET /samples/baseline-sample.dwg` was observed).

### 4.4 Step 3 — Switching tabs

`setTab(tab)` does two things:

1. If the new tab is not `server`, there is no inspection result yet and `currentUrl` is set → `initConverters()` + `inspectUrlDrawing(currentUrl)` (client engines start lazily here).
2. `activeTab.set(tab)`.

| Component | How the template shows it | Effect of leaving and coming back |
|---|---|---|
| Server viewer | `@if (activeTab() === 'server')` | Destroyed on leave (observer, listeners and timer removed). Re-created on return → drawing and camera **reset** to the default (✅ verified: `canteen.dwg` → back to `architectural_-_annotation_scaling_and_multileaders.dwg`) |
| CAD Viewer | `@if` for `viewer` or `split` | Destroyed on leave → Vue app unmounted → `AcApDocManager.destroy()`. Re-created on return → new Vue app, new document manager, drawing opened again |
| Inspector | Always in the DOM; `display: none` unless `inspector` or `split` | Keeps its state |

### 4.5 Step 4 — Working in Server Render

| User action | Handler | Camera change | Result |
|---|---|---|---|
| Mouse wheel | `onWheel()` | `zoomBy(exp(−deltaY × 0.0015), cursorX, cursorY)` — zooms around the cursor, clamped 0.05–5000 | New render |
| Left drag | `onPointerDown()` → `onPointerMove` | `panX += dx`, `panY += dy` | New render (coalesced) |
| Right drag or Shift + drag | Same handlers | `rotateBy(dx × 0.4°)` around the viewport centre | New render |
| ＋ / － | `zoomBy(1.25)` / `zoomBy(0.8)` | Zoom around the centre | New render |
| ⟲ / ⟳ | `rotateBy(−15)` / `rotateBy(15)` | ±15° | New render |
| Extents or double-click | `resetView()` | zoom 1, pan 0, rotation 0 | New render |
| Grid | `grid.set(!grid())` + `requestRender()` | — | Grid on/off |
| Window or panel resize | `ResizeObserver` → `requestRender()` | New width/height | New render |
| Header theme toggle | `theme` input changes | — | CSS updates at once; the **image** uses the new theme only from the next render |

**What happens on every camera change**

1. The `cam` signal changes → the `previewTransform` computed signal recalculates → the current image is moved, zoomed and rotated with CSS **immediately**.
2. `requestRender()`: if a request is already running → set `dirty = true` and stop. Otherwise build the query (size × pixel ratio capped at 2, camera, theme, grid, `quality=0.85`) and call `fetch()`.
3. On response: if it is the newest (`seq > appliedSeq`) → create a Blob URL → `img.decode()` → set the `view` signal → revoke the old Blob URL → update the metrics.
4. `finally`: `inFlight = false`; if `dirty` → send exactly one more request with the latest camera.

### 4.6 Step 5 — Working in CAD Viewer

- Everything inside the viewer is MLightCAD: ribbon, toolbars, layer manager, properties, command line, status bar (coordinates, notification bell, theme, settings) and Model/Layout tabs.
- Angular forwards only 4 values: `url`, `localFile`, `theme`, `background` (`locale` is fixed to `en`).
- `ngOnChanges()` → Vue reactive state:
  - `url` changed → `vueState.url = url`, `vueState.localFile = undefined`
  - `localFile` changed → `vueState.localFile = file`, `vueState.url = undefined`
  - `theme`, `locale`, `background` → copied as they are
- Vue re-renders `MlCadViewer` with the new props, and the viewer opens the new drawing without being remounted.
- Theme note (MLightCAD docs): `theme` is applied when the viewer mounts (it sets the `COLORTHEME` system variable); afterwards the viewer's own theme button controls it.

### 4.7 Step 6 — Error handling

| Where | Trigger | What the user sees |
|---|---|---|
| Server viewer | `GET /api/drawings` fails (server not running) | Overlay "Node.js render server is not running" + `cd server && npm start` + **Retry**; automatic retry every 5 s |
| Server viewer | Parse, render or upload error | Red toast with the server message (click to close). HTTP status 0 or a `TypeError` marks the server offline |
| Server API | Unknown file or path-traversal attempt | `404 Drawing not found` |
| Server API | Upload that is not `.dwg` / `.dxf` | `400 Upload a .dwg or .dxf file` (✅ verified) |
| Server API | Exception while parsing/rendering | `500` with the message; a failed upload is deleted |
| CAD Viewer | Vue error (`app.config.errorHandler`) or mount failure | "Drawing View Notice" card + **Reload Drawing** (unmount + mount again) |
| CAD Viewer | Library-level open failure | MLightCAD notification bell, e.g. "Failed to Open File" |
| Online URL modal | HTTP error or CORS block | Red message inside the modal |
| Metadata parse | LibreDWG exception | Console warning + fallback result (no layers/blocks, 0 entities) |
| Drag & drop | Wrong file type | `alert('Please drop an AutoCAD file (.dwg or .dxf)')` |

---

## 5. Server-Render vs Client-Render Pipelines

### 5.1 Pipeline 1 — Server Render (thin client)

#### 5.1.1 In simple words

The browser behaves like a TV: it only shows pictures. The Node.js server is the camera crew: it keeps the drawing in memory and, every time you move the view, takes a new photo (JPEG) and sends it back.

#### 5.1.2 REST API

| Method | Path | Input | Output | Used by the UI? |
|---|---|---|---|---|
| `GET` | `/api/status` | — | `{"status":"online","port":3000}` | No — health check for people/monitoring |
| `GET` | `/api/drawings` | — | `{ drawings: [{ name, type, size, sizeFormatted, source }] }` (samples + uploads) | Yes — `init()` and after upload |
| `GET` | `/api/drawings/:file` | File name | `{ name, entities, bounds, center, width, height, layers[] }` — parses and caches | Yes — `selectDrawing()` |
| `POST` | `/api/upload` | Multipart field `file` (`.dwg` / `.dxf`, ≤ 200 MB) | `{ file, ...model info }` — stored as `<timestamp>-<name>` | Yes — `upload()` |
| `GET` | `/api/render` | Query parameters (below) | `image/jpeg` (or `image/png`) + headers `X-Render-Time-Ms`, `X-Entity-Count`, `Cache-Control: no-store` | Yes — `requestRender()` via `fetch` |

#### 5.1.3 Render parameters

| Parameter | Sent by the browser | Server rule |
|---|---|---|
| `file` | Current drawing name | `path.basename()` only; must exist in `uploads/` or `public/samples/` |
| `width`, `height` | Viewport CSS pixels × pixel ratio (ratio capped at 2) | Rounded, clamped 100–4096 |
| `zoom` | `cam.zoom` (browser clamp 0.05–5000) | Clamped 0.01–10000 |
| `panX`, `panY` | CSS pixels × pixel ratio | Any number |
| `rotation` | Degrees | Any number |
| `theme` | `dark` or `light` | `light`, otherwise `dark` |
| `grid` | `true` or `false` | Grid shown unless `false` |
| `quality` | `0.85` | JPEG quality clamped 0.5–1 (→ 50–100) |
| `format` | Not sent | `png`, otherwise JPEG |

#### 5.1.4 Inside the server, step by step

1. **Find the file** — `resolveDrawing(file)` keeps only the base name and looks in `server/uploads/` first, then `public/samples/`.
2. **Load the model** — `CadRenderer.loadCadFile(path)`:
   - Cache hit (key = absolute path) → return the stored `CadModel`.
   - `.dxf` → read the file as UTF-8 text.
   - `.dwg` → `getLibreDwg()` (the first call loads the WASM) → `dwg_write_dxf(bytes)` → DXF text.
   - `new DxfParser().parseSync(dxfText)` → entities, blocks, layer table.
   - `new CadModel()` → `computeBounds()` stores the drawing bounds, centre and size, plus a bounding box (`__bbox`) for every top-level entity. Block references (`INSERT`) are expanded with their transforms up to 8 levels deep; entities on hidden layers are skipped.
   - The model is cached **forever** (no eviction).
3. **Draw** — `CadRenderer.render(model, options)`:
   1. Create a Skia canvas (`@napi-rs/canvas`) of `width × height` and fill the background (`#14171d` dark / `#f8f9fa` light).
   2. Optional 25 px screen grid that follows panning.
   3. Camera transform: translate (centre + pan) → rotate → scale (fit × zoom, Y flipped) → translate (−model centre). `fit = min((W − 60) / modelWidth, (H − 60) / modelHeight)`, so zoom 1 = "zoom extents".
   4. Line width = `1 / scale` → every line is exactly 1 screen pixel ("hairline") at any zoom.
   5. Work out the visible world rectangle (inverse transform of the 4 screen corners).
   6. For each top-level entity: **skip** it if its box is off-screen (culling) or smaller than 0.75 px (level of detail); otherwise draw it.
   7. Draw a compass in the top-right corner showing the rotation.
   8. Encode JPEG (quality %) or PNG and return the buffer with the render time.

#### 5.1.5 What the server can draw

| Entity | How it is drawn |
|---|---|
| `LINE`, `LWPOLYLINE`, `POLYLINE` | Straight segments through the vertices (closed if flagged). Polyline **bulges (arc segments) are drawn straight** |
| `CIRCLE`, `ARC` | Canvas arc |
| `ELLIPSE` | Canvas ellipse (major axis, ratio, start/end angle) |
| `SPLINE` | Straight segments through fit points (or control points) — an approximation |
| `TEXT`, `MTEXT` | `sans-serif` text; MTEXT formatting codes removed; skipped when smaller than 2 px |
| `INSERT` (block reference) | Block entities drawn with position/scale/rotation, nested up to 8 levels |
| Everything else (`HATCH`, `DIMENSION`, `SOLID`, `LEADER`/`MULTILEADER`, `POINT`, images, 3D, …) | **Not drawn** |

| Colour rule | Result |
|---|---|
| ACI 0 (BYBLOCK) | Uses the colour of the parent `INSERT` |
| ACI 256 or missing (BYLAYER) | Uses the layer's colour |
| ACI 7, 255 or unknown | Foreground colour: white (dark theme) or black (light theme) |
| Other colours | The RGB value supplied by dxf-parser; if missing, a basic ACI palette (1–6, 8, 9) |

#### 5.1.6 How the browser keeps it smooth

- **One request at a time** — while a render is running, new camera changes only set `dirty`; when it finishes, exactly **one** more request is sent with the latest camera (no request flood).
- **Stale-response guard** — sequence numbers (`seq`, `appliedSeq`) ensure an older image never replaces a newer one.
- **Instant preview** — the `previewTransform` computed signal moves/scales/rotates the current image with a CSS `matrix()` until the new image arrives (maths in §6.8).
- **No flicker, no leaks** — `img.decode()` before swapping; `URL.revokeObjectURL()` for the old image.
- **`fetch` instead of HttpClient** for images — gives direct access to the Blob and the timing headers.
- **Pixel ratio cap of 2** — limits image size on high-DPI screens.

#### 5.1.7 Measured performance (this machine, 1600 × 900 JPEG, quality 0.85)

| Drawing | File size | Top-level entities | Layers | First parse (server log) | Render | Image |
|---|---|---|---|---|---|---|
| `polyline-survey_2013.dwg` | 15.9 KB | 1 | 1 | 287 ms (includes WASM start-up) | 28 ms | 75 KB |
| `geometry-circle_2013.dwg` | 16.0 KB | 1 | 1 | 10 ms | 18 ms | 73 KB |
| `baseline-sample.dwg` | 79.7 KB | 146 | 21 | 38 ms | 186 ms | 95 KB |
| `autodesk-architectural.dwg` | 129.0 KB | 9 | 64 | 146 ms | 304 ms | 75 KB |
| `architectural_-_annotation_scaling_and_multileaders.dwg` | 184.6 KB | 1,325 | 49 | 180 ms | 29 ms | 115 KB |
| `map-of-uae.dwg` | 190.5 KB | 119 | 6 | 80 ms | 26 ms | 97 KB |
| `patient-chairs.dwg` | 555.4 KB | 27 | 3 | 339 ms | 92 ms | 115 KB |
| `hatch.dxf` | 715.6 KB | 11 | 1 | 18 ms | 19 ms | 87 KB |
| `canteen.dwg` | 2.5 MB | 24,845 | 14 | 1,790 ms | 363 ms | 149 KB |
| `lockers.dwg` | 2.1 MB | — | — | ❌ **Did not finish in ~4 min** (100 % CPU, server blocked) | — | — |

- **Cached loads** (`GET /api/drawings/:file` after the first time): 14–21 ms.
- "Top-level entities" are counted **after** DWG → DXF conversion. A drawing with few top-level entities can still be slow to render when its blocks are large (`autodesk-architectural.dwg`: 9 entities, 304 ms).

### 5.2 Pipeline 2 — Client Render (CAD Viewer, rich client)

#### 5.2.1 In simple words

Here the browser does all the work. It downloads the drawing and a CAD engine (JavaScript + WebAssembly), reads the file in background threads (Web Workers) and draws it with the graphics card (WebGL). You get a real CAD program inside the page, and local files never leave your computer.

#### 5.2.2 Angular → Vue bridge

`MlCadViewer` is a **Vue 3** component, so `CadViewerComponent` (Angular) creates a small Vue app inside its `<div #viewerMount class="viewer-canvas-host">`:

1. `vueState = reactive({...})` holds the props; the Vue `render()` function returns `h(MlCadViewer, props)`.
2. Vue plugins installed: `i18n` (from `@mlightcad/cad-viewer`) and `ElementPlus`.
3. `app.config.errorHandler` copies Vue errors into the Angular `errorMessage` signal.
4. Angular `ngOnChanges()` writes input changes into `vueState` → Vue re-renders → `MlCadViewer` reacts.
5. Angular `ngOnDestroy()` → `vueApp.unmount()` → the viewer's unmount hook calls `AcApDocManager.instance.destroy()`.

| Prop sent to `MlCadViewer` | Value | Meaning (MLightCAD docs) |
|---|---|---|
| `url` | `currentUrl()`, e.g. `/samples/autodesk-architectural.dwg` | Load a file from a URL |
| `localFile` | `currentLocalFile()` | Load a `File`; wins over `url` |
| `theme` | `dark` / `light` | Initial theme (sets `COLORTHEME`) |
| `locale` | `en` | UI language |
| `background` | `0x14171d` (dark) / `0xf8fafc` (light) | Canvas background colour |
| `baseUrl` | `/samples/` | Where `fonts/` and `templates/` are loaded from |
| `useMainThreadDraw` | `false` | Draw using Web Workers (faster first paint, more memory) |
| `disableExport` | `false` | Export commands stay enabled |
| `progressiveRendering` | `true` | The loading overlay hides after parsing so pan/zoom work while the scene keeps converting |

#### 5.2.3 Engine set-up — `CadEngineService.initConverters()`

1. Runs **once** per page (`converterRegistered` flag) and only in a browser.
2. DWG support in MLightCAD is **opt-in** (LibreDWG is GPL-licensed), so the app registers it:
   `AcDbDatabaseConverterManager.instance.register(AcDbFileType.DWG, new AcDbLibreDwgConverter({ convertByEntityType: false, useWorker: true, parserWorkerUrl: '/workers/libredwg-parser-worker.js' }))`.
3. Creates the document-manager singleton:
   `AcApDocManager.createInstance({ webworkerFileUrls: { dwgParser: '/workers/libredwg-parser-worker.js', mtextRender: '/workers/mtext-renderer-worker.js' } })`.

#### 5.2.4 Load and draw steps

1. `MlCadViewer` mounts and calls `AcApDocManager.createInstance({ container, busyIndicatorHost, baseUrl, autoResize: true, useMainThreadDraw, … })`.
2. Opening: `localFile` → read it (DWG as `ArrayBuffer`, DXF as text); or `url` → `openUrl(url)` fetches it.
3. The converter is chosen by file type:
   - **DWG** → `AcDbLibreDwgConverter` in a Web Worker (`/workers/libredwg-parser-worker.js` + `/workers/libredwg-web.wasm`).
   - **DXF** → the built-in parser of `@mlightcad/data-model` (main thread, no worker).
4. Result: an `AcDbDatabase` (entities, layers, blocks, layouts, system variables).
5. `AcTrView2d` converts the entities into a Three.js scene (progressively) and renders it with `THREE.WebGLRenderer`. MTEXT layout runs in a pool of MTEXT workers. Fonts load on demand from `<baseUrl>/fonts/`.
6. The view opens and the user can pan, zoom, select, measure, search and export.

#### 5.2.5 ⚠️ Verified initialisation problems

These were confirmed in the browser during the live run (DOM inspection, network log, console and MLightCAD notifications).

| # | What happens | Evidence | Effect |
|---|---|---|---|
| 1 | `AcApDocManager.createInstance()` is **first-call-wins**. `initConverters()` creates the singleton first with only worker URLs — no `container`, default `baseUrl`. The options `MlCadViewer` passes later (`container`, `baseUrl: '/samples/'`, `autoResize`) are ignored. Without a container, `AcTrView2d` puts its WebGL canvas in a **detached** `<div>` | First visit: no canvas inside `.viewer-canvas-host` | **The drawing area stays empty on the first visit** |
| 2 | The first instance uses the library default `baseUrl` `https://cdn.jsdelivr.net/gh/mlightcad/cad-data` | `GET …/fonts/simplex.shx` → HTTP 403 on this network | Fonts need CDN/internet access |
| 3 | When the viewer unmounts, `destroy()` clears the singleton. The next mount creates a new instance with the viewer's own options — the canvas is now correct | After switching tabs and back: an 819 × 238 WebGL canvas inside the host | The drawing becomes visible from the **second** visit |
| 4 | …but `MlCadViewer` does not pass `webworkerFileUrls`, so the new instance uses the default MTEXT worker path `./assets/mtext-renderer-worker.js` (the file is in `/workers/`) | `GET /assets/mtext-renderer-worker.js` returned the dev server's HTML page → "Worker 0–3 error" | MTEXT (multi-line text) may not render |
| 5 | …and `baseUrl '/samples/'` makes it look for fonts in `/samples/fonts/`, which does not exist | `GET /samples/fonts/fonts.json` → 404; notification "Failed to get avaiable fonts from /samples/fonts/" | Text fonts missing |
| 6 | The `url` prop is a **relative** path (`/samples/…`). MLightCAD derives the file name with `new URL(url)`, which needs an absolute URL | Console "Invalid URI … Failed to construct 'URL'" (stack: `getFileNameFromUri` ← `openUrl`); notification "Failed to open file /samples/autodesk-architectural.dwg" | **Built-in samples do not open in the CAD Viewer** |
| 7 | Local files (a `File` object) open fine | `hatch.dxf` and `polyline-survey_2013.dwg` opened; the survey polyline was visible | Workaround: use **Open Local File** |

**Suggested fixes (not applied — this report changes no code)**

- In `initConverters()`, keep the converter registration but **do not** call `AcApDocManager.createInstance()`; let `MlCadViewer` create it with its container.
- Pass absolute URLs to the viewer, e.g. `new URL(url, document.baseURI).href`.
- Also serve `mtext-renderer-worker.js` at `/assets/` (the viewer's default path), or keep a single document-manager instance alive.
- Host the MLightCAD `fonts/` folder under `public/samples/fonts/`, or point `baseUrl` to a reachable resource server.

#### 5.2.6 Download size for client modes

| Item | Size |
|---|---|
| DWG parser worker + its WASM | 203 KB + 10.8 MB |
| MTEXT worker | 1.4 MB |
| Inspector WASM (a separate LibreDWG build) | 7.5 MB |
| Production JS bundle (existing `dist/`, built 21 Nov 2026) | 30 files, 13.6 MB in total (largest chunk 4.6 MB) + ~1 MB CSS |
| The drawing itself | 16 KB – 2.5 MB for the samples |

All of these are cached by the browser after the first load.

### 5.3 Pipeline 3 — DWG Inspector (metadata)

- **Runs on the main thread** (not in a worker), so large DWG files can freeze the UI briefly.
- **WASM start-up:** `createModule({ locateFile: f => '/wasm/' + f })` → `LibreDwg.createByWasmInstance()` → kept in the service for reuse.
- **Steps:** `dwg_read_data(buffer, DWG)` → `dwg_get_version_type()` → `dwg_get_codepage()` → `convert(dwg)` → layers from `tables.LAYER.entries` (name, color, colorIndex, lineType, frozen, locked) → blocks from `tables.BLOCK_RECORD.entries` (name, handle) → entity counts by `type` → `dwg_to_svg(db)` (stored as `svgPreview` but not displayed anywhere) → `dwg_free(dwg)`.
- **Fallback on error:** `{ version: 'AutoCAD Binary Drawing', layers: [], blocks: [], entityCounts: {}, totalEntities: 0 }`.
- **DXF:** not parsed — a placeholder result is shown.
- **UI:** stat cards; entity chips sorted by count with % bars; layer table with an ACI swatch (ACI 1–9 mapped; other values shown sky-blue `#38bdf8`); block cards with handles.
- ✅ **Verified bug 1:** the version shows `AutoCAD DWG (v[object Object])` because `dwg_get_version_type()` returns an object `{ type, hdr, description, version }`, not a string.
- ✅ **Verified bug 2:** after loading `polyline-survey_2013.dwg`, the totals updated (1 entity, 1 layer, 3 blocks) but **Entity Type Breakdown** still showed the previous drawing (ATTRIB 25, INSERT 7, VIEWPORT 3, MTEXT 2). Cause: `entityList` is a `computed()` that reads a plain `@Input` property — it has no signal dependency, so it never recalculates.
- **Counting difference:** the Inspector counts every LibreDWG entity (`autodesk-architectural.dwg` = 37, including 25 ATTRIB and 3 VIEWPORT), while the server counts top-level DXF entities after conversion (9).

### 5.4 Side-by-side comparison

| Aspect | Server Render | Client Render (CAD Viewer) |
|---|---|---|
| Where the file is parsed | Node.js, once per file, then cached | Browser — Web Worker (DWG) or main thread (DXF) |
| Where it is drawn | Node.js Skia canvas → JPEG | Browser GPU (Three.js / WebGL) |
| Data sent to the browser | Only images (≈18–150 KB per frame) | Whole file + ~12.5 MB engines (+ 7.5 MB Inspector WASM) + JS bundle |
| Time to first view | Server parse time (canteen: 1.8 s), then 20–360 ms per frame | Depends on the device and the first download |
| Interaction latency | Network + server render per frame, hidden by the instant CSS preview | Real time on the GPU, no network |
| Server load | High — CPU per frame, memory per cached drawing | None |
| Privacy | The file must be on the server (sample or upload) | Local files never leave the PC |
| Works offline | No | Yes, once assets are cached (fonts may need the CDN) |
| Drawing fidelity | Simplified: no hatch, dimension or bulge arcs; basic text | High: full CAD entities, fonts, layouts |
| Features | View only: zoom, pan, rotate, grid | Full CAD UI: layers, properties, measure, find, markup, export, editing |
| Scalability | Limited: single thread, one slow file blocks everybody | Scales with the users' devices |
| Weak devices / phones | Excellent (just images) | Can struggle with big drawings |

### 5.5 Which one to use when

- **Server Render:** phones, tablets, thin clients, very large drawings, quick previews, or when you do not want to ship ~20 MB of engines.
- **CAD Viewer:** detailed work — layers, measuring, searching, markup, export — and private local files.
- **DWG Inspector:** a quick audit of layers, blocks and the entity mix of a DWG.

---

## 6. State Management and Performance Behavior

### 6.1 In simple words

The app keeps its "memory" — which file, which tab, which theme — in **signals**. A signal is a small box that tells Angular when its value changes, so Angular updates only the parts of the screen that use it. The Server Render tab also remembers a **camera** (zoom, pan, rotation) and the picture currently on screen, and uses the difference between the two to make interaction feel instant.

### 6.2 Change-detection model

- **Zoneless:** zone.js is not installed or loaded. Screen updates are triggered by signal changes, template events and input changes.
- **`ChangeDetectionStrategy.OnPush`** on all four components (`App`, `ServerCadViewerComponent`, `CadViewerComponent`, `CadInspectorComponent`).
- **Built-in control flow:** `@if`, `@else`, `@for` (with `track`).
- **APIs used:** `signal()`, `computed()`, `inject()`, `output()`; inputs still use the `@Input()` decorator. `[(ngModel)]` is bound directly to a writable signal (`customUrlInput`).
- The Vue viewer has its **own** reactivity (`reactive()`); Angular only feeds it through `ngOnChanges()`.

### 6.3 App-level state (signals in `App`)

| Signal | Type | Default | Changed by | Read by |
|---|---|---|---|---|
| `currentUrl` | string | `/samples/autodesk-architectural.dwg` | `selectSample()`, `handleLoadedFile()` (sets `''`) | CAD Viewer `url` input, `setTab()` |
| `currentLocalFile` | File or undefined | undefined | `handleLoadedFile()`, `selectSample()` (clears) | CAD Viewer `localFile` input |
| `currentFileName` | string | `autodesk-architectural.dwg` | Same as above | Header file pill, sample `<option selected>` |
| `currentFileType` | `'DWG'` or `'DXF'` | `'DWG'` | Same as above | Header badge colour |
| `currentFileSize` | string | `132 KB` | Same as above | Header file pill |
| `activeTab` | `'server'`, `'viewer'`, `'inspector'` or `'split'` | `'server'` | `setTab()` | Template `@if`, CSS `mode-split`, `display` |
| `currentTheme` | `'dark'` or `'light'` | `'dark'` | `toggleTheme()` | CSS classes, `theme` inputs of the children |
| `currentBackground` | computed number | `0x14171d` (dark) / `0xf8fafc` (light) | Derived from the theme | CAD Viewer `background` input |
| `isDragging` | boolean | false | Drag events | Drop overlay |
| `isInspecting` | boolean | false | Metadata parse, URL fetch | URL modal button (text + disabled) |
| `currentInspection` | `DwgInspectionResult` or null | null | `selectSample()`, `handleLoadedFile()`, `inspectUrlDrawing()` | Inspector `inspectionData`, `setTab()` |
| `urlModalOpen` | boolean | false | `openUrlModal()`, `closeUrlModal()` | Modal |
| `customUrlInput` | string | `''` | `[(ngModel)]`, quick links | Modal input |
| `urlLoadingError` | string or null | null | `loadFromOnlineUrl()` | Modal error text |

### 6.4 Server viewer state (`ServerCadViewerComponent`)

| Name | Kind | Purpose |
|---|---|---|
| `connected` | signal | Is the server reachable? |
| `drawings` | signal | List from `/api/drawings` |
| `file` | signal | Current drawing (default `architectural_-_annotation_scaling_and_multileaders.dwg`) |
| `entities` | signal | Entity count of the current drawing |
| `busy`, `busyText` | signals | Parsing/uploading overlay |
| `error` | signal | Error toast text |
| `grid` | signal | Grid on/off |
| `cam` | signal | The view the user **wants**: `{ zoom, panX, panY, rotation }` |
| `view` | signal | The view of the image **on screen**: camera + size + Blob URL |
| `inFlight` | signal | A render request is running |
| `serverMs`, `roundTripMs`, `imageKb` | signals | Toolbar metrics |
| `previewTransform` | computed | CSS `matrix()` mapping `view` onto `cam` |
| `seq`, `appliedSeq` | private numbers | Stale-response guard |
| `dirty` | private boolean | One more render is needed |
| `drag` | private object | Drag mode (`pan` / `rotate`) + last pointer position |
| `resizeObserver`, `statusTimer` | private | Lifecycle resources, cleaned up in `ngOnDestroy()` |

### 6.5 CAD Viewer and Inspector state

- **`CadViewerComponent`:** signals `isLoading` (never set to `true`, so the Angular loader never shows), `loadingFileName`, `errorMessage`; plain fields `vueApp` and `vueState` (Vue `reactive`).
- **Inside MLightCAD:** the `AcApDocManager` singleton (documents, views, commands, plugins), `AcApSettingManager` (UI preferences persisted in `localStorage`), and CAD system variables such as `COLORTHEME`.
- **`CadInspectorComponent`:** `@Input() inspectionData` + `entityList = computed(...)` (see the stale-data bug in §5.3).

### 6.6 State flow

```mermaid
flowchart LR
    subgraph APPSIG ["App component signals"]
        URL["currentUrl"]
        LF["currentLocalFile"]
        TH["currentTheme"]
        BG["currentBackground - computed"]
        TAB["activeTab"]
        INSP["currentInspection"]
    end
    TH --> BG
    URL -->|"url input"| CV["CadViewerComponent"]
    LF -->|"localFile input"| CV
    TH -->|"theme input"| CV
    BG -->|"background input"| CV
    CV -->|"ngOnChanges copies values"| VS["Vue reactive state"]
    VS -->|"props"| MLC["MlCadViewer"]
    TH -->|"theme input"| SV["ServerCadViewerComponent"]
    SV --> CAM["cam signal: wanted view"]
    SV --> VIEW["view signal: image on screen"]
    CAM --> PT["previewTransform - computed"]
    VIEW --> PT
    INSP -->|"inspectionData input"| CI["CadInspectorComponent"]
    TAB -->|"creates or destroys"| SV
    TAB -->|"creates or destroys"| CV
    TAB -->|"shows or hides"| CI
```

### 6.7 Server render loop (state machine)

```mermaid
stateDiagram-v2
    [*] --> Offline
    Offline --> Offline: retry GET /api/drawings every 5 s
    Offline --> Online: drawing list received
    Online --> Offline: network error (status 0)
    state Online {
        [*] --> Busy
        Busy --> Idle: drawing parsed, view reset
        Idle --> Busy: selectDrawing or upload
        Idle --> InFlight: requestRender()
        InFlight --> Idle: image applied, nothing queued
        InFlight --> Queued: camera changed while waiting (dirty = true)
        Queued --> Queued: more changes, only the latest camera is kept
        Queued --> InFlight: image applied, send the latest camera
    }
```

### 6.8 Preview transform maths (why interaction feels instant)

While the next server image is on its way, the browser stretches, rotates and moves the **current** image so it already matches the requested camera:

- `k = zoom_new / zoom_shown` (scale) and `θ = rotation_new − rotation_shown` (turn)
- `a = k · cos θ`, `b = k · sin θ`
- Old model anchor `O = (w/2 + panX_shown, h/2 + panY_shown)`; new anchor `N = (w/2 + panX_new, h/2 + panY_new)`
- `e = N.x − (a · O.x − b · O.y)`, `f = N.y − (b · O.x + a · O.y)`
- CSS: `transform: matrix(a, b, −b, a, e, f)` with `transform-origin: 0 0`

When the new image arrives, `view` equals `cam`, the matrix becomes the identity and the transform is reset to `none`.

### 6.9 Performance techniques

| Technique | Where | Benefit (measured where possible) |
|---|---|---|
| Lazy engine start | `App.ngOnInit()` skips WASM in Server mode; `getLibreDwg()` loads WASM on first use | Fast first screen |
| Parse once, cache | `CadRenderer.cache` (Map keyed by absolute path) | Cached load 14–21 ms vs 1,790 ms first parse (canteen) |
| Viewport culling + level of detail | Per-entity boxes; skip off-screen and < 0.75 px entities | canteen render: 359 ms (zoom 1) → 56 ms (zoom 4) → 20 ms (zoom 16) → 19 ms (zoom 64) |
| Skip tiny text | Text shorter than 2 px on screen | Fewer draw calls when zoomed out |
| Hairline width | `lineWidth = 1 / scale` | Crisp 1 px lines at every zoom |
| JPEG instead of PNG | Browser sends `quality=0.85` | canteen: JPEG 149 KB / 255 ms vs PNG 171 KB / 321 ms |
| Pixel-ratio cap 2 | Browser | Smaller images on 3× screens |
| One request in flight + `dirty` flag | Browser | No request flood; the latest camera always wins |
| Sequence guard | Browser | Old responses never overwrite newer images |
| CSS preview transform | Browser | Instant feedback during network latency |
| Decode before swap, revoke Blob URLs | Browser | No flicker, no Blob memory leak |
| `Cache-Control: no-store` | Server | Each image is unique, so it is not cached |
| Web Workers (DWG parsing, MTEXT) | CAD Viewer | UI stays responsive while parsing |
| Progressive rendering | CAD Viewer | Pan/zoom available before the whole scene is converted |
| OnPush + signals + zoneless | All components | Minimal change-detection work |
| Inspector hidden with CSS instead of destroyed | `app.html` | Keeps its state; cheap tab switching |

### 6.10 Risks, issues and improvement ideas

✅ = confirmed in the live run · 📄 = found by code review

| # | Observation | Impact | Suggested improvement |
|---|---|---|---|
| 1 | ✅ Server parsing and rendering are synchronous on Node's single thread | `lockers.dwg` ran > 4 min at 100 % CPU; even `/api/status` stopped answering, so **all users are blocked** | Parse in `worker_threads` or a child process with a timeout; queue the work |
| 2 | 📄 The model cache never evicts; uploads are never deleted | Memory and disk keep growing (the process used ~313 MB during the test) | LRU cache with a size limit; upload clean-up job |
| 3 | ✅ First CAD Viewer visit shows an empty canvas | Users see no drawing | Do not pre-create `AcApDocManager` in `initConverters()` (§5.2.5) |
| 4 | ✅ Built-in samples fail in the CAD Viewer (relative URL) | Samples unusable in client mode | Pass absolute URLs |
| 5 | ✅ Fonts and MTEXT worker paths are wrong after a remount | Missing text | Host `fonts/`; serve the MTEXT worker at `/assets/` |
| 6 | ✅ Inspector version shows `[object Object]` | Wrong information | Use `ver.description` or `ver.hdr` |
| 7 | ✅ Inspector entity breakdown is stale | Wrong numbers after changing the file | Use a signal input (`input()`) or recompute in `ngOnChanges()` |
| 8 | ✅ A header sample picked in Server mode is downloaded and parsed in the browser | Wasted bandwidth and CPU | Skip metadata work while `activeTab() === 'server'` |
| 9 | ✅ The server viewer forgets its drawing and camera after a tab switch | Annoying for users | Keep it alive (hide with CSS) or store the state in a service |
| 10 | 📄 The CAD Viewer is destroyed and re-created on every tab switch | Re-download and re-parse | Keep it alive with CSS, like the Inspector |
| 11 | 📄 In client modes the same DWG is parsed twice (Inspector on the main thread + viewer worker) | Double CPU and memory | Share one parse; move metadata parsing into a worker |
| 12 | 📄 A theme change does not re-render the server image until the next interaction | Image theme lags behind the UI | Call `requestRender()` when `theme` changes |
| 13 | 📄 CORS allows every origin, no authentication, 200 MB uploads, server listens on all network interfaces | Anyone who can reach port 3000 can upload and render | Restrict origins, add authentication and rate limits |
| 14 | 📄 `isLoading` is never set; `fileLoaded` / `loadingError` outputs are never emitted; `svgPreview` is computed but unused; `DomSanitizer` is injected but unused | Dead code, no loading indicator | Wire them up or remove them |
| 15 | 📄 Configuration drift: README port and claims, `launch.json` port 4200, server `package.json` vs lock file, starter unit test | Confusing set-up, `npm ci` fails | Update the docs, config and tests |

### 6.11 Memory and resource lifecycle

- **Server viewer `ngOnDestroy()`:** disconnects the `ResizeObserver`, removes the window listeners and clears the interval. (The Blob URL of the last image is not revoked — a minor leak per tab switch.)
- **CAD Viewer `ngOnDestroy()`:** `vueApp.unmount()` → `AcApDocManager.destroy()`: aborts conversion, unloads plugins, disposes sessions and views, resets the MTEXT renderer, clears the singleton.
- **LibreDWG (Inspector):** `dwg_free(dwg)` releases WASM memory after extraction (skipped if an error happens before it).
- **Server:** cached models stay in memory until restart; uploaded files stay in `server/uploads/`.

---

## 7. Run Instructions

### 7.1 Prerequisites

| Requirement | Version | Why |
|---|---|---|
| Node.js | `^20.19.0`, `^22.12.0` or `>= 24.0.0` (tested with 22.12.0) | Angular 21 engine requirement; the server also `require()`s an ES module, which needs these versions |
| npm | 10 or newer (tested with 10.9.0) | `package.json` mentions `npm@11.18.0` in `packageManager` (informational) |
| Browser | Recent Chrome, Edge or Firefox with WebGL, Web Workers and WebAssembly | Needed by the CAD Viewer and Inspector |
| Free ports | 4300 (Angular) and 3000 (server) | Default ports |
| Internet (optional) | Google Fonts, MLightCAD font CDN (jsDelivr) | UI fonts and CAD text fonts |

### 7.2 Windows PowerShell note

On this machine, `npm` fails in PowerShell with *"npm.ps1 cannot be loaded because running scripts is disabled on this system"*. Either use **`npm.cmd`** (as in all commands below) or allow scripts for your user once:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

### 7.3 Install (first time only)

```powershell
cd D:\AudoCAD
npm.cmd install                   # frontend packages (postinstall patches three.js exports)
npm.cmd install --prefix server   # server packages
```

Notes:

- The server **also needs the root `node_modules`** (it loads `@mlightcad/libredwg-web` from there) and the files in `public/wasm/` and `public/samples/`.
- `server/package.json` and `server/package-lock.json` disagree (Express 4 vs 5, Multer 1 vs 2, @napi-rs/canvas 0.1 vs 1.2). `npm ci --prefix server` will refuse to run; `npm install` will rewrite the lock file to match `package.json` (Express 4.x, Multer 1.x, canvas 0.1.x). The code was verified with the currently installed Express 5.3.0, Multer 2.5.0 and @napi-rs/canvas 1.2.0 — align `package.json` with these versions to make installs reproducible.

### 7.4 Start the app (two terminals)

**Terminal 1 — render server (port 3000)**

```powershell
cd D:\AudoCAD
npm.cmd run server                # same as: npm --prefix server start  →  node server.js
```

Expected output: `[CAD Render Server] http://localhost:3000` followed by the route list. On the first DWG, Node prints an `ExperimentalWarning … loading ES Module … using require()` — this is normal.

**Terminal 2 — Angular app (port 4300)**

```powershell
cd D:\AudoCAD
npm.cmd start                     # ng serve --port 4300
```

Expected output: `Application bundle generation complete` and `Local: http://localhost:4300/` (about 15 s on this machine).

**Then** open <http://localhost:4300>. The Server Render toolbar should show a green **"Render server online"**.

### 7.5 Check that it works

```powershell
curl.exe http://localhost:3000/api/status
curl.exe http://localhost:3000/api/drawings
curl.exe -o test.jpg "http://localhost:3000/api/render?file=canteen.dwg&width=1280&height=720"
```

- In the browser: Server Render shows a drawing; **Open Local File** with `public\samples\hatch.dxf` works in the CAD Viewer (from its second visit — see §5.2.5); the DWG Inspector shows layers and blocks for a DWG sample.

### 7.6 Other commands

| Task | Command | Notes |
|---|---|---|
| Production build | `npm.cmd run build` | Output in `dist/cad-viewer-app/browser/` (static files, including `samples/`, `wasm/` and `workers/`) |
| Rebuild on change | `npm.cmd run watch` | Development configuration |
| Unit tests | `npm.cmd test` | Vitest + jsdom. ⚠️ `app.spec.ts` still expects `<h1>Hello, cad-viewer-app</h1>` — update the test first |
| Server on another port | `$env:PORT=3100; npm.cmd run server` | Also change `serverUrl` in `ServerCadViewerComponent` (default `http://localhost:3000`; it is not bound in `app.html`) |
| Debug in VS Code | Run the "ng serve" launch configuration | First change its URL in `.vscode/launch.json` from 4200 to **4300** |

### 7.7 Deployment notes

- **Frontend** = static files: host `dist/cad-viewer-app/browser/` on any web server or CDN. Serve `.wasm` files with the `application/wasm` MIME type.
- **Render server** = a Node.js process (port via `PORT`). It needs `server/`, the root `node_modules/@mlightcad/libredwg-web`, `public/wasm/` and `public/samples/`.
- The Express server does **not** serve the Angular build — host it separately or add `express.static`.
- The server URL is hard-coded to `http://localhost:3000`; make it configurable before deploying.

### 7.8 Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| *npm.ps1 cannot be loaded* | PowerShell execution policy | Use `npm.cmd`, or `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` |
| "Render server offline" | Node server not running, or another port | Start `npm.cmd run server`; check port 3000 |
| Server hangs, every request waits | A slow file (e.g. `lockers.dwg`) is parsing on the single thread | Restart the server and avoid that file (see §6.10) |
| CAD Viewer empty on the first open | Document manager pre-created without a container (§5.2.5) | Switch to another tab and back, or apply the fix |
| "Failed to open file /samples/…" in the CAD Viewer | Relative URL passed to the viewer | Use **Open Local File**, or apply the absolute-URL fix |
| Text missing in the CAD Viewer | Fonts unreachable (`/samples/fonts/` missing, CDN blocked) | Host the fonts under `public/samples/fonts/` or allow the CDN |
| Online URL fails to load | The remote server does not allow CORS | Use a CORS-enabled URL, or download the file and open it locally |
| Build error about `three/examples/jsm/...` not being exported | `postinstall` patch did not run | Run `npm.cmd install` again |
| `npm ci --prefix server` fails | `package.json` and lock file out of sync | Use `npm install` or align the versions |
| Mermaid diagrams show as code | Markdown preview without Mermaid support | Install `bierner.markdown-mermaid` in VS Code |

---

## 8. Presentation (PPT Slides)

> **How to use:** each `Slide` block below is one slide — the heading is the slide title, the bullets/table are the slide body, 🖼️ suggests a visual and 🎤 gives the speaker notes. Copy them into PowerPoint or Google Slides (16:9).

### Slide 1 — AutoCAD Studio: How It Works

- View AutoCAD **DWG** and **DXF** drawings in a web browser
- Angular 21 front end + Node.js render server
- Two rendering engines: **server pictures** and **in-browser WebGL**
- Based on code review + a live test run (11 Dec 2026)

> 🎤 **Speaker notes:** Today I will explain what the app does, how a drawing travels from a file to the screen, and what we learned when we actually ran it.

### Slide 2 — The Problem We Solve

- DWG files normally need AutoCAD or heavy desktop software
- Teams want a quick, shareable, browser-based viewer
- It must handle small sketches and large plans (2.5 MB, ~25,000 entities)
- It should work on strong PCs and on weak devices

> 🎤 **Speaker notes:** The goal is "open a link, see the drawing" — no installation, and still fast for big files.

### Slide 3 — Four Modes in One Screen

| Mode | What it does |
|---|---|
| Server Render (default) | Server draws, browser shows JPEG pictures |
| CAD Viewer | Browser parses and draws with the GPU |
| DWG Inspector | Shows layers, blocks and entity statistics |
| Split View | CAD Viewer + Inspector side by side |

> 🎤 **Speaker notes:** One header controls everything: pick a sample, a local file, a URL, or drag and drop. Server Render has its own list and upload button.

### Slide 4 — Technology Stack

- **Frontend:** Angular 21.2 (standalone, signals, zoneless), TypeScript 5.9
- **CAD in the browser:** MLightCAD 1.7.8 (Vue 3 component) + Three.js 0.187 (WebGL)
- **DWG reading:** LibreDWG compiled to WebAssembly
- **Server:** Node.js 22, Express 5, Skia canvas (`@napi-rs/canvas`), dxf-parser

> 🎤 **Speaker notes:** The CAD viewer is a Vue component, so the Angular app hosts a small Vue app inside it. LibreDWG is the same engine on the server and in the browser.

### Slide 5 — Architecture at a Glance

```mermaid
flowchart LR
    U["User"] --> NG["Angular app :4300"]
    NG -->|"camera parameters"| N["Node render server :3000"]
    N -->|"JPEG image"| NG
    NG --> V["MlCadViewer + Three.js<br/>in the browser"]
    NG --> I["DWG Inspector<br/>LibreDWG WASM"]
```

> 🎤 **Speaker notes:** Left path = thin client (pictures only). Right paths = rich client (everything runs in the browser).

### Slide 6 — Project Structure

- `src/app/app.*` — app shell, global state, file inputs, tabs
- `src/app/components/` — server viewer, CAD viewer (Angular → Vue bridge), inspector
- `src/app/services/cad-engine.service.ts` — WASM + DWG converter + metadata
- `server/` — Express API (`server.js`) + renderer (`cad-renderer.js`)
- `public/` — 11 sample drawings, LibreDWG WASM, Web Worker bundles

> 🎤 **Speaker notes:** Two npm projects: the root (Angular) and `server/` (Node). The server reuses the root's LibreDWG package and WASM files.

### Slide 7 — Start-up Flow

1. `main.ts` bootstraps the `App` component
2. The default tab is Server Render → no WASM downloaded yet
3. The server viewer calls `GET /api/drawings`
4. The default drawing is parsed and cached on the server
5. First picture shown (≈54 ms round trip)

> 🎤 **Speaker notes:** Heavy engines start lazily, only when the CAD Viewer or Inspector is opened, so the first screen is light.

### Slide 8 — Server Render Pipeline

- **Parse once:** DWG → DXF (LibreDWG) → dxf-parser → `CadModel` with bounding boxes
- **Every camera change:** `GET /api/render` → Skia draws → JPEG
- **Culling + level of detail:** canteen render 359 ms → 20 ms when zoomed in
- **Smooth UI:** one request in flight + instant CSS preview transform

> 🎤 **Speaker notes:** The browser never receives the drawing — only pictures. Between pictures, CSS moves the old image so interaction feels instant.

### Slide 9 — Client Render Pipeline

- Angular hosts the Vue `MlCadViewer` component
- DWG parsed in a Web Worker (LibreDWG WASM); DXF parsed by `@mlightcad/data-model`
- `AcDbDatabase` → Three.js WebGL scene; MTEXT laid out in worker threads
- Full CAD UI: layers, properties, measure, find, markup, export

> 🎤 **Speaker notes:** This mode gives full fidelity and privacy — local files never leave the PC — at the cost of roughly 20 MB of engine downloads the first time.

### Slide 10 — DWG Inspector

- LibreDWG WASM runs in the browser (main thread)
- Shows version, total entities, entity-type breakdown
- Layers table (ACI colour, linetype, frozen/locked) and block records
- DXF files currently get placeholder data

> 🎤 **Speaker notes:** Useful for quick audits — for example, how many layers or blocks a drawing contains — without drawing anything.

### Slide 11 — Server vs Client: Trade-offs

| | Server Render | CAD Viewer |
|---|---|---|
| Network | Images only (18–150 KB) | File + ~20 MB engines |
| Speed | Network + render per frame | Real time on the GPU |
| Fidelity | Simplified | Full CAD |
| Privacy | File on the server | File stays local |
| Scaling | Server CPU is the limit | Scales with users' devices |

> 🎤 **Speaker notes:** Server Render suits phones and quick previews; the CAD Viewer suits detailed technical work.

### Slide 12 — State Management

- Angular **signals** hold file, tab, theme and inspection results
- OnPush + zoneless → Angular updates only what changed
- Server viewer: `cam` (wanted view) vs `view` (image on screen)
- Angular → Vue bridge through a reactive state object

> 🎤 **Speaker notes:** The difference between `cam` and `view` is exactly what drives the instant preview transform.

### Slide 13 — Measured Performance

| Measurement (canteen.dwg, 2.5 MB, 24,845 entities) | Result |
|---|---|
| First server parse | 1,790 ms |
| Cached load | 14 ms |
| Render at zoom 1 / zoom 16 | 363 ms / 20 ms |
| JPEG vs PNG | 149 KB vs 171 KB |
| Default drawing round trip | 54 ms |

> 🎤 **Speaker notes:** Caching and culling are the two biggest wins — parsing is paid once, and zoomed-in views draw only what is visible.

### Slide 14 — Issues Found During Testing

- `lockers.dwg` blocks the whole server (> 4 min at 100 % CPU)
- CAD Viewer: empty on the first visit; samples fail via relative URL; font and MTEXT worker paths are wrong
- Inspector: version shows `[object Object]`; entity breakdown goes stale
- Config drift: server `package.json` vs lock file, `launch.json` port 4200, starter unit test

> 🎤 **Speaker notes:** All of these were reproduced in a real browser and with real API calls — they are not guesses.

### Slide 15 — Recommendations

- Move server parsing to worker threads with a timeout; add an LRU cache
- Fix the viewer start-up order; pass absolute URLs; host fonts and the MTEXT worker
- Fix the Inspector (version text, signal-based input)
- Keep tab components alive; skip browser parsing in Server mode
- Align package versions, update tests and docs; add authentication and CORS limits

> 🎤 **Speaker notes:** The first two items give the biggest user-visible improvement: a server that never freezes and a CAD Viewer that opens the samples.

### Slide 16 — How to Run (Demo)

```powershell
npm.cmd install; npm.cmd install --prefix server
npm.cmd run server     # terminal 1 -> http://localhost:3000
npm.cmd start          # terminal 2 -> http://localhost:4300
```

- Open <http://localhost:4300> → "Render server online"

> 🎤 **Speaker notes:** Use `npm.cmd` on machines where PowerShell blocks `npm.ps1`. Start the server first so the default tab connects immediately.

### Slide 17 — Summary and Q&A

- One app, **two rendering strategies**, one shared LibreDWG engine
- Server mode: light client, central CPU
- Client mode: rich CAD, local privacy
- A clear, tested list of fixes to make both production-ready

> 🎤 **Speaker notes:** Thank the audience and open the floor for questions.

---
