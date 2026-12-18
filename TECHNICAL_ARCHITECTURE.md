# AutoCAD Studio — Technical Architecture & How It Works

## 1. System Overview

**AutoCAD Studio** is a **backend-only CAD rendering platform** with a **thin-client Angular frontend**. The browser never downloads, parses, or holds raw `.dwg` / `.dxf` geometry. Instead, every file parse, layout/viewport calculation, layer filter, and 2D/3D frame render executes on the Node.js server using **LibreDWG (WebAssembly)** and **Skia (`@napi-rs/canvas`)**, streaming lightweight JPEG/PNG frames to the browser.

```mermaid
flowchart LR
  subgraph Browser["Frontend (Angular 21 Thin Client · :4300)"]
    UI["Toolbar, Layers Panel & Sheet Tabs"]
    Cam["Camera State (zoom, pan, rot, pitch)"]
    CSS["Instant CSS Affine Preview"]
    Img["Rendered JPEG/PNG Display"]
    UI --> Cam --> CSS --> Img
  end

  subgraph Server["Backend (Node.js + Express · :3000)"]
    API["REST API (/api/drawings, /api/upload, /api/render)"]
    DWG["LibreDWG WASM (DWG -> DXF)"]
    DXF["dxf-parser (2D/3D Entities, Blocks, Layers)"]
    ACIS["acis-parser.js (3DSOLID / BODY / REGION)"]
    LAY["Layout & Viewport Extractor (LAYOUT, VIEWPORT)"]
    CACHE["In-Memory CadModel Cache"]
    SKIA["Skia Canvas Renderer (@napi-rs/canvas)"]

    API --> DWG --> DXF
    DWG --> ACIS
    DWG --> LAY
    DXF --> CACHE
    ACIS --> CACHE
    LAY --> CACHE
    CACHE --> SKIA --> API
  end

  Cam -- "GET /api/render?zoom=&panX=&layout=&hiddenLayers=" --> API
  API -- "JPEG/PNG + X-Render-Time-Ms" --> Img
```

---

## 2. Standalone Project Structure

The workspace is split into two independent projects with zero cross-folder coupling:

```text
d:\AudoCAD\
├── backend/                     # Standalone Node.js CAD Render API
│   ├── server.js                # Express REST endpoints & query validation
│   ├── cad-renderer.js          # CadModel, Layout/Viewport parser, 2D/3D/Sheet Skia renderer
│   ├── acis-parser.js           # Pure-JS ACIS SAT decoder for 3D solids
│   ├── package.json             # Backend-only dependencies
│   ├── wasm/                    # LibreDWG WebAssembly runtime (libredwg-web.js + .wasm)
│   ├── samples/                 # Built-in sample .dwg / .dxf files
│   └── uploads/                 # User-uploaded .dwg / .dxf files (up to 200 MB)
├── frontend/                    # Standalone Angular 21 Thin-Client Viewer
│   ├── src/app/components/server-cad-viewer/
│   │   ├── server-cad-viewer.component.ts
│   │   └── server-cad-viewer.component.scss
│   ├── angular.json
│   └── package.json             # Angular + RxJS only (no CAD/Three.js libraries)
├── start.js                     # Zero-dependency launcher to run both together
└── package.json                 # Workspace convenience scripts
```

---

## 3. End-to-End Request Lifecycle

1. **Discovery (`GET /api/drawings`)**: Frontend fetches the list of available drawings from `backend/samples/` and `backend/uploads/`.
2. **Parse & Cache (`GET /api/drawings/:file` or `POST /api/upload`)**:
   - Backend loads the file once, parses all geometry/layouts/layers into a `CadModel`, and caches it in `CadRenderer.cache` (keyed by absolute path).
   - Backend returns lightweight JSON metadata: entity count, `is3D` flag, `layouts` (`Model` + Paper Space sheets), and `layerDetails` (name, color, default visibility, entity count).
3. **Interactive Render Loop (`GET /api/render`)**:
   - On every zoom, pan, rotate, 3D orbit, layer toggle, or sheet switch, the browser sends only camera/filter parameters.
   - Backend renders the exact requested viewport resolution (`width × height`, scaled by `devicePixelRatio` up to `2x`) into a Skia canvas and returns a JPEG buffer (`~15–80 KB`) typically in **10–60 ms**.

---

## 4. Backend Rendering Pipeline (Deep Dive)

### Stage 1: DWG to DXF Conversion
- `.dxf` files are read directly as UTF-8 text.
- `.dwg` files are converted in-memory to DXF using **`@mlightcad/libredwg-web`** (initialized once as a singleton WebAssembly instance from `backend/wasm/libredwg-web.js`).

### Stage 2: Three Parallel Parsers
Because no single JS library parses every CAD construct, the backend combines three extractors on the DXF text:

1. **Entities, Blocks & Layers (`dxf-parser`)**:
   - Extracts `LINE`, `LWPOLYLINE`, `POLYLINE`, `CIRCLE`, `ARC`, `ELLIPSE`, `SPLINE`, `TEXT`, `MTEXT`, `INSERT` (nested block references up to depth 8), and `3DFACE`.
   - Extracts `parsed.blocks` (for `INSERT` affine transforms: translation, scale, rotation, base point) and `parsed.tables.layer.layers` (layer colors and default on/off state).
   - Separates Model Space (`!e.inPaperSpace`) from Paper Space (`e.inPaperSpace`).

2. **3D ACIS Solids (`backend/acis-parser.js`)**:
   - AutoCAD stores `3DSOLID`, `BODY`, and `REGION` geometry as obfuscated ACIS SAT text inside DXF.
   - `decodeSat()` reverses the AutoCAD character cipher (`159 - charCode`, handling `^ ` → `A`).
   - Walks the ACIS topology (`body` → `lump` → `shell` → `face` → `loop` → `coedge` → `edge` → `vertex`/`point`), applies 3×3 rotation + translation + scale transforms, samples curved `ellipse-curve` edges, and produces 3D face polygons (with hole rings) and wireframe edges.

3. **Paper Space Sheets & Viewports (`extractLayoutsAndViewports()` in `cad-renderer.js`)**:
   - Scans raw DXF group codes for `BLOCK_RECORD` (handle → `*Model_Space` / `*Paper_Space*`), `LAYOUT` (sheet name, tab order, owner block record), and `VIEWPORT` entities (`id >= 2`, paper-space rectangle `cx, cy, w, h`, model-space center/target, `viewHeight`, and `twistAngle`).
   - Computes per-layout bounding boxes so each sheet frames its title block and viewports cleanly.

### Stage 3: Model Indexing & 3D Detection (`CadModel`)
- **Per-Entity Bounding Boxes (`__bbox`)**: Computed once during load for fast frustum and sub-pixel culling during every 2D pan/zoom.
- **3D Detection**: `is3D = faceCount > 0 || edgeCount > 0 || depth > 1e-3`. When 3D solids are present, `bounds3D` and `radius3D` frame the solids directly so stray 2D helper geometry doesn't shrink the 3D view.
- **Layer Details (`buildLayerDetails()`)**: Aggregates all layers from the DXF `LAYER` table plus any layers referenced by entities/solids, resolves hex colors (RGB or ACI palette), preserves default visibility, and counts entities per layer.

### Stage 4: Three Skia Rendering Modes (`@napi-rs/canvas`)

| Mode | Trigger | How It Renders |
| :--- | :--- | :--- |
| **2D Model Space** (`render2D`) | `layout === 'Model'` and `!is3D` | Applies 2D affine camera transform (`translate → rotate → scale(s, -s) → translate(-center)`), computes inverse-projected viewport bounds, skips off-screen and sub-pixel (`< 0.75px`) entities, resolves `BYLAYER` / `BYBLOCK` / ACI colors, draws crisp 1px-compensated strokes and readable `TEXT`/`MTEXT`, plus a top-right North compass. |
| **3D Orthographic** (`render3D`) | `layout === 'Model'` and `is3D` (or non-zero `pitch`) | Projects 3D coordinates via yaw (`rotation` around Z) then pitch (`pitch` around X). Supports **Shaded** mode (Painter's algorithm depth-sorted faces with dual directional lighting + `evenodd` fill for holes) and **Wireframe** mode (3D solid edges + 3D wireframe entities), plus a live **XYZ axes gizmo**. |
| **Paper Space Sheet** (`renderPaperSheet`) | `layout !== 'Model'` | Draws a paper sheet backdrop, clips Skia to each `VIEWPORT` rectangle, transforms from Paper Space into Model Space (`scale = vp.h / vp.viewHeight`) to render culled Model Space entities inside each viewport, then draws Paper Space entities (title block, border, rev stamps, callouts) on top. |

---

## 5. Frontend Thin-Client Mechanics

Implemented in [server-cad-viewer.component.ts](file:///d:/AudoCAD/frontend/src/app/components/server-cad-viewer/server-cad-viewer.component.ts):

- **Zero-Latency CSS Preview (`previewTransform`)**:
  While a server render request is in flight, the browser computes the exact 2D affine CSS `matrix(a, b, -b, a, e, f)` mapping the previously rendered image (`view`) onto the live camera (`cam`). Panning, zooming, and rotating feel instant at 60 FPS, and the sharp server-rendered image seamlessly replaces it when ready.
- **Single In-Flight Request Coalescing**:
  At most **one** `/api/render` request is in flight at a time. If the user keeps dragging/scrolling while a frame is rendering, a `dirty` flag triggers exactly one follow-up render for the latest camera state — preventing request floods. Sequence numbers (`seq` / `appliedSeq`) guarantee stale responses never overwrite newer frames, and `img.decode()` prevents visual flicker on swap.
- **Smart Layer Filter Encoding**:
  When layers are toggled in the **Layers & Phases** panel, the client sends whichever list is shorter: `hiddenLayers=...` (when ≤ 50% are hidden) or `visibleLayers=...` (when isolating a few layers), keeping query URLs compact even on drawings with 50+ layers.
- **3D Elevation & Plan Presets**:
  Shown automatically when `is3D() && activeLayoutType() === 'model'`:
  - **Iso** (`rot -35°, pitch 60°`), **Plan** (`0°, 0°`), **Front** (`0°, 90°`), **Back** (`180°, 90°`), **Left** (`90°, 90°`), **Right** (`-90°, 90°`), **Bottom** (`0°, 180°`).

---

## 6. REST API Reference

| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `/api/status` | `GET` | Health check (`{ status: "online", port }`). |
| `/api/drawings` | `GET` | Lists all `.dwg` / `.dxf` files in `samples/` and `uploads/`. |
| `/api/drawings/:file` | `GET` | Parses (or hits cache) and returns metadata: `entities`, `is3D`, `solids`, `faces`, `bounds`, `layouts`, `layerDetails`. |
| `/api/upload` | `POST` | Accepts multipart field `file` (`.dwg`/`.dxf`, max 200 MB), parses on server, and returns metadata. |
| `/api/render` | `GET` | Renders the requested view as `image/jpeg` or `image/png`. |

### `/api/render` Query Parameters
| Parameter | Default | Description |
| :--- | :--- | :--- |
| `file` | *(required)* | Drawing filename (sanitized via `path.basename` to prevent path traversal). |
| `layout` | `Model` | Layout/Sheet name (`Model` or Paper Space sheet name). |
| `width`, `height` | `1280`, `720` | Output image dimensions in pixels (`100`–`4096`). |
| `zoom` | `1` | Zoom multiplier (`0.01`–`10000`). |
| `panX`, `panY` | `0`, `0` | Viewport pan offset in pixels. |
| `rotation` | `0` | 2D rotation or 3D yaw angle in degrees. |
| `pitch` | `0` / `55` | 3D tilt angle in degrees (`-180` to `180`). |
| `mode` | `shaded` | 3D rendering mode: `shaded` or `wireframe`. |
| `hiddenLayers` / `visibleLayers` | *(none)* | Comma-separated layer names to hide or isolate. |
| `theme` | `dark` | `dark` or `light` background/foreground palette. |
| `grid` | `true` | Toggle background reference grid (`true` / `false`). |
| `format`, `quality` | `jpeg`, `0.9` | Output format (`jpeg` / `png`) and JPEG quality (`0.5`–`1.0`). |

Response headers include `X-Render-Time-Ms`, `X-Entity-Count`, and `Cache-Control: no-store`.

---

## 7. Libraries Used

- **Backend (`backend/package.json`)**:
  - `@mlightcad/libredwg-web` (`^0.9.2`) — DWG → DXF conversion via WebAssembly
  - `dxf-parser` (`^1.1.2`) — DXF entity, block, and layer parsing
  - `@napi-rs/canvas` (`^0.1.65`) — Native Skia 2D canvas rendering & JPEG/PNG encoding
  - `express` (`^4.21.2`), `multer` (`^1.4.5-lts.1`), `cors` (`^2.8.5`) — HTTP server & file uploads
- **Frontend (`frontend/package.json`)**:
  - `@angular/*` (`^21.2.0`), `rxjs` (`~7.8.0`) — Standalone Angular thin-client UI

---

## 8. Running Commands

- **Run both together** (from `d:\AudoCAD`): `node start.js`
- **Run backend only** (`http://localhost:3000`): `cd backend` → `node server.js`
- **Run frontend only** (`http://localhost:4300`): `cd frontend` → `npm.cmd start`
- **Install all dependencies**: `npm.cmd run install:all`
- **Build frontend**: `npm.cmd run build:frontend`

---

## 9. Current Limitations & Potential Next Steps

- **Entities not yet rendered**: `HATCH` fills, `DIMENSION`, `MLEADER`, and custom dashed/center linetypes (`LTYPE`).
- **Memory management**: `CadRenderer.cache` is currently an unbounded in-memory `Map`; adding an LRU cap is recommended for production workloads with many large files.
- **Viewer utilities**: 2-point Distance Measure, Zoom Window (box zoom), and PNG Snapshot Download can be added on top of the existing API without breaking the backend-only model.
