# AutoCAD Studio — Backend-Only CAD Viewer (POC Guide)

> **What this document is:** A simple, plain-English guide to how this Proof of Concept (POC) works, with live screenshots, flowcharts, libraries used, and a complete **Q&A section** for demos and stakeholder reviews.

---

## 1. What This POC Does (In Simple English)

Normally, viewing an AutoCAD **`.dwg`** or **`.dxf`** drawing in a web browser requires downloading heavy CAD engines (~20 MB+ of WebAssembly/WebGL) and sending the raw engineering blueprint file to the user's browser.

**This POC takes a different approach — 100% Backend Rendering (Thin Client):**
- Think of the **Node.js backend** as a **camera crew** standing over the blueprint.
- Think of the **Angular web app** as a **TV screen** that only displays pictures.
- Every time you **zoom in, zoom out, pan, rotate, toggle fullscreen, or switch theme**, the browser sends a few small numbers (**camera params**) to the backend.
- The backend draws **only the visible part** of the drawing at crisp resolution and sends back **one single JPEG image** (~96–133 KB).
- **The raw CAD file never leaves the server and is never downloaded to the browser.**

---

## 2. Live Screenshots (Captured from Running POC)

### Initial Load — Dark Drafting Theme (`1.00×` Zoom)
![Initial Dark Render](docs/images/01-initial-dark.png)
*Default drawing (`architectural_-_annotation_scaling_and_multileaders.dwg`, 1,325 entities) rendered on Node.js Skia canvas and delivered as a single JPEG.*

### Zoomed In (`1.95×`+ Zoom) — Razor-Sharp Vector Re-Render
![Zoomed In Render](docs/images/02-zoomed-in.png)
*When zoomed in, the backend re-renders at the exact zoom level with 1 px hairline strokes (~31–39 ms server render time) — zero pixelation.*

### Large Architectural Floor Plan — `canteen.dwg` (2.5 MB, 24,845 Entities)
![Canteen Dark Theme](docs/images/03-canteen-dark.png)
*2.5 MB DWG parsed once on the server, cached in memory, and delivered to the browser as a ~123 KB JPEG.*

### Instant Light Theme Switch (`theme=light`)
![Canteen Light Theme](docs/images/04-canteen-light.png)
*Toggling the header theme button immediately requests a freshly rendered light-mode JPEG from the backend.*

---

## 3. High-Level Architecture Diagram

```mermaid
flowchart LR
    subgraph BROWSER ["User Browser — http://localhost:4300 (Angular 21 Thin Client)"]
        UI["App Shell (Header, Upload, Theme, Fullscreen)"]
        VIEW["ServerCadViewerComponent<br/>Camera State + CSS matrix() Preview<br/>120 ms Debounce + img Display"]
        UI --> VIEW
    end

    subgraph SERVER ["Node.js Backend — http://localhost:3000 (Express 5)"]
        API["REST API (server/server.js)<br/>/api/drawings, /api/upload, /api/render"]
        PARSE["Parser (server/cad-renderer.js)<br/>DWG to LibreDWG WASM to DXF to dxf-parser"]
        CACHE[("In-Memory Model Cache<br/>Entities and Bounding Boxes")]
        SKIA["Skia Canvas (@napi-rs/canvas)<br/>Viewport Culling + LOD + Hairlines"]
        DISK[("Disk Storage<br/>public/samples/ and server/uploads/")]

        API --> PARSE
        PARSE --> CACHE
        API --> SKIA
        CACHE --> SKIA
        PARSE -.->|"reads CAD files"| DISK
    end

    VIEW -->|"1. Camera Params (zoom, panX, panY, rotation, WxH)"| API
    SKIA -->|"2. Single JPEG Image (96-133 KB)"| VIEW
```

---

## 4. End-to-End Flowchart (How Every Action Works)

```mermaid
flowchart TD
    START(["User opens http://localhost:4300"]) --> LIST["GET /api/drawings<br/>Fetch list of drawings on server"]
    LIST --> PICK{"User selects sample<br/>or uploads .dwg/.dxf"}
    PICK -->|"Select from list"| INFO["GET /api/drawings/:file"]
    PICK -->|"Upload / Drag and Drop"| UP["POST /api/upload<br/>Saved in server/uploads/"]
    INFO --> CACHED{"Model already<br/>in server cache?"}
    UP --> CACHED
    CACHED -->|"No (first time)"| CONVERT["DWG to LibreDWG WASM to DXF<br/>DXF to dxf-parser to CadModel<br/>Compute bounding boxes and cache"]
    CACHED -->|"Yes"| READY["Return metadata<br/>(entity count, bounds, layers)"]
    CONVERT --> READY
    READY --> RENDER["GET /api/render with file, width, height, zoom=1"]
    RENDER --> DRAW["Skia Canvas draws visible entities<br/>Skips off-screen and tiny entities (below 0.75 px)<br/>Encodes JPEG"]
    DRAW --> SHOW["Browser decodes JPEG and displays in img tag"]
    SHOW --> INTERACT{"User zooms, pans,<br/>rotates, or resizes?"}
    INTERACT -->|"Yes"| PREVIEW["Instant CSS matrix() preview<br/>(60 FPS, zero wait)"]
    PREVIEW --> DEBOUNCE["Wait 120 ms for gesture/resize to settle<br/>(Strict 1 API call per gesture)"]
    DEBOUNCE --> RENDER
```

---

## 5. Sequence Diagram — What Happens When You Zoom In / Out

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant Browser as Angular Frontend (:4300)
    participant API as Express Server (:3000)
    participant Skia as Skia Renderer + Cache

    User->>Browser: Scrolls mouse wheel (or drags / resizes)
    Browser->>Browser: Update cam signal (zoom, panX, panY)
    Browser->>Browser: Apply CSS matrix() transform immediately (60 FPS preview)
    Note over Browser: 120 ms debounce coalesces rapid wheel/resize ticks into 1 call
    Browser->>API: GET /api/render (file=canteen.dwg, 1440x776, zoom=2.27)
    API->>Skia: Lookup cached CadModel (no re-parsing)
    Skia->>Skia: Cull off-screen entities, draw visible vectors (1 px hairlines)
    Skia-->>API: JPEG Buffer (~110 KB) + renderTimeMs (~35 ms)
    API-->>Browser: HTTP 200 image/jpeg + X-Render-Time-Ms header
    Browser->>Browser: URL.createObjectURL(blob) -> img.decode() -> swap img element
    Browser->>Browser: Reset CSS transform to none and revoke old Blob URL
```

---

## 6. Libraries & Technology Stack

### Backend (`D:\AudoCAD\server\`)
| Library / Tool | Version | What it does |
|---|---|---|
| **Node.js** | 22.x | Backend runtime |
| **Express** | 5.x | HTTP REST API server (port `3000`) |
| **`@mlightcad/libredwg-web`** | 0.9.2 | Open-source LibreDWG (WebAssembly) — converts binary `.dwg` to `.dxf` on the server |
| **`dxf-parser`** | 1.1.2 | Parses DXF text into JavaScript entities, blocks, and layers |
| **`@napi-rs/canvas`** | 1.2.0 | Native **Skia** 2D graphics engine (Rust/C++ binding) — draws CAD vectors and encodes fast JPEG/PNG |
| **`multer`** | 2.5.0 | Handles `.dwg` / `.dxf` file uploads (`POST /api/upload`) |
| **`cors`** | 2.8.5 | Enables browser API access and exposes timing headers (`X-Render-Time-Ms`, `X-Entity-Count`) |

### Frontend (`D:\AudoCAD\src\`)
| Library / Tool | Version | What it does |
|---|---|---|
| **Angular** | 21.2 (standalone, signals, zoneless, `OnPush`) | Lightweight thin-client UI (~100.6 KB dev bundle) |
| **TypeScript** | 5.9 | Strongly typed frontend code |
| **Native `fetch` + `HttpClient`** | Built-in | Calls `/api/drawings`, `/api/upload`, and `/api/render` |
| **Zero CAD libraries in browser** | — | No WASM, no WebGL, no Three.js, no CAD workers sent to client |

---

## 7. Backend REST API Summary

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/status` | Health check (`{ status: "online", port: 3000 }`) |
| `GET` | `/api/drawings` | Lists all available `.dwg` / `.dxf` files in `public/samples/` and `server/uploads/` |
| `GET` | `/api/drawings/:file` | Parses & caches the drawing on the server; returns entity count, bounds, and layer names |
| `POST` | `/api/upload` | Uploads a local `.dwg` or `.dxf` file (multipart field `file`, max 200 MB) and parses it on the server |
| `GET` | `/api/render` | Renders the requested viewport and returns a single `image/jpeg` (or `image/png`) |

### What are "Camera Params" in `GET /api/render`?
Example URL:
```text
GET /api/render?file=canteen.dwg&width=1440&height=776&zoom=2.27&panX=120.50&panY=-45.00&rotation=15&theme=dark&grid=true&quality=0.85
```
- **`zoom`** — Zoom level (`1` = full drawing fits screen, `2` = 2× zoomed in).
- **`panX` / `panY`** — Horizontal and vertical drag offset in pixels.
- **`rotation`** — Rotation angle in degrees.
- **`width` / `height`** — Output image dimensions matching the browser viewport (capped at 2× DPR and max `4096×4096`).
- **`theme` / `grid` / `quality`** — Dark/light colors, background grid on/off, JPEG compression quality (`0.85`).

---

## 8. Folder Structure

```text
D:\AudoCAD
├── server/                       Node.js Render Backend (port 3000)
│   ├── server.js                 Express REST API routes & upload handling
│   ├── cad-renderer.js           LibreDWG → dxf-parser → Cache → Skia JPEG renderer
│   └── uploads/                  Uploaded .dwg/.dxf files (auto-created)
├── src/                          Angular 21 Thin-Client Frontend (port 4300)
│   └── app/
│       ├── app.ts / app.html     Header, file badge, upload, drag & drop, theme, fullscreen
│       └── components/
│           └── server-cad-viewer/  Viewport, camera math, CSS preview, 120 ms debounce, <img>
├── public/                       Server-only CAD resources (NOT shipped to browser)
│   ├── samples/                  11 sample drawings (9 DWG + 2 DXF)
│   └── wasm/                     LibreDWG WASM used by Node.js backend
├── docs/images/                  Live screenshots embedded in this guide
└── POC_GUIDE.md                  This document
```

---

## 9. How to Run Locally (2 Minutes)

Open two PowerShell terminals in `D:\AudoCAD`:

```powershell
# Terminal 1 — Start the Node.js backend render server (port 3000)
cd D:\AudoCAD
npm.cmd run server
```

```powershell
# Terminal 2 — Start the Angular thin-client frontend (port 4300)
cd D:\AudoCAD
npm.cmd start
```

Open **http://localhost:4300** in your browser. You should see a green **"Render server online"** badge and the rendered CAD drawing.

---

## 10. POC Questions & Answers (FAQ for Demos & Reviews)

### Q1: Where does rendering happen — frontend or backend?
**100% on the backend (Node.js).** The frontend Angular app does zero CAD parsing and zero WebGL drawing — it only displays JPEG images received from `GET /api/render`.

### Q2: Does the actual `.dwg` or `.dxf` file ever get sent to the user's browser?
**No.** In `angular.json`, `public/samples/` and `public/wasm/` are excluded from browser assets. Verified with Playwright: **0** `.dwg`, `.dxf`, `.wasm`, or worker requests ever occur in the browser. This protects confidential engineering drawings.

### Q3: What types of files can this POC render?
- **Supported right now:** 2D AutoCAD **`.dwg`** (binary) and **`.dxf`** (text).
- **Not supported in this POC:**
  - **Revit** (`.rvt`) & **Navisworks** (`.nwd`, `.nwc`)
  - **OpenBIM IFC** (`.ifc`)
  - **Bentley MicroStation / OpenRoads** (`.dgn`)
  - **CATIA / 3D CAD** (`.CATPart`, `.CATProduct`, `.step`, `.iges`)
  - To support those formats in production, the backend parser would be swapped or extended with an enterprise CAD/BIM engine (e.g., **ODA SDK**, **Autodesk Platform Services**, **Bentley iTwin**, or **IfcOpenShell**).

### Q4: Which CAD elements are drawn vs skipped in this POC?
- **Drawn:** `LINE`, `LWPOLYLINE`, `POLYLINE` (straight segments), `CIRCLE`, `ARC`, `ELLIPSE`, `SPLINE` (approximated), `TEXT`, `MTEXT`, and nested `INSERT` blocks (up to 8 levels deep), with layer/block ACI color mapping.
- **Not drawn yet (POC limitation):** `HATCH` fills, `DIMENSION` objects, `LEADER`/`MULTILEADER`, `SOLID`, `XREF` external references, Paper Space layouts/title blocks, polyline bulge arcs, and 3D solids.

### Q5: Which libraries are used to parse and draw the CAD files?
- **DWG reading:** `@mlightcad/libredwg-web` (LibreDWG compiled to WebAssembly, running inside Node.js).
- **DXF parsing:** `dxf-parser`.
- **2D rendering & JPEG encoding:** `@napi-rs/canvas` (native **Skia** graphics engine).

### Q6: When I zoom in, zoom out, pan, rotate, or go fullscreen — how many API calls happen?
**Strictly 1 `GET /api/render` call per gesture or resize.**
- Rapid mouse-wheel ticks and multi-step fullscreen resizes are debounced (`120 ms`) so they coalesce into a single backend request.
- While waiting for that 1 image, the browser applies an instant CSS `matrix()` transform so interaction feels 60 FPS smooth.

### Q7: Why do I see `blob:http://localhost:4300/...` rows in Chrome/Edge DevTools Network tab?
Those are **not network/API calls** — notice their size is **`0 B`** and time is `1–2 ms`. After `fetch('/api/render')` downloads the JPEG, the browser creates a local in-memory `blob:` URL so `<img>` can decode it cleanly without flickering. Click the **Fetch/XHR** filter in DevTools to see only real backend API calls.

### Q8: If the frontend only shows JPEG images, why doesn't it get blurry when I zoom in?
Because the browser does **not** just stretch a static image permanently. When you zoom to `2.27×`, the backend re-renders the original vector math at `2.27×` with `lineWidth = 1 / scale` (always 1 crisp screen pixel) and sends a fresh full-resolution JPEG for that exact zoomed region.

### Q9: How fast is the rendering? (Measured on Windows, `1440×900`)
- **Small/Medium DWG** (`184 KB`, 1,325 entities): ~180 ms first parse, then **31–39 ms** per zoom/pan frame (~100–120 KB JPEG).
- **Large DWG** (`2.5 MB` `canteen.dwg`, 24,845 entities): ~1.8 s first parse (cached afterward), **~320 ms** at full extents (`1.00×`), dropping to **~20 ms** when zoomed in thanks to viewport culling.

### Q10: What if someone uploads a 300 MB CAD file?
This POC will **not** handle a 300 MB file:
1. Uploads are currently capped at **200 MB** in `server/server.js`.
2. Even if raised, converting a 300 MB binary DWG to DXF text in memory via LibreDWG WASM + `dxf-parser` would expand to several GB of RAM and crash Node.js (OOM) or freeze the single thread.
- **How to solve 300 MB+ in production:** Replace the in-memory WASM/JS parser with a **native 64-bit C++ CAD engine** (ODA SDK / Autodesk APS / native CLI) running in a background worker queue, and pre-build a **spatial index (R-tree)** or **2D tile pyramid** (like Google Maps) on disk.

### Q11: How big is the frontend download for users? Can it run on phones or weak PCs?
The Angular frontend dev bundle is only **~100.6 KB** (and even smaller when production-minified), with **0 MB** of CAD engines. Because the user's device only displays JPEGs, it runs effortlessly on mobile phones, tablets, and low-spec office laptops.

### Q12: Is the server multi-user ready right now?
**Not yet — it is a single-process POC.** Parsing a complex DWG currently runs synchronously on Node's main thread (for example, `lockers.dwg` can block other requests while parsing), and the in-memory model cache has no eviction limit.

### Q13: What is needed to move this POC to Production?
1. **Background worker pool** (`worker_threads` or separate C++ worker service) with timeouts so heavy files never block other users.
2. **Native C++ parser + spatial index / tiling** for large (50–300+ MB) construction drawings and full fidelity (`HATCH`, `DIMENSION`, layouts, XREFs).
3. **LRU cache + upload retention policy** to bound RAM and disk usage.
4. **Authentication, CORS restriction, and rate limiting** on all `/api/*` routes.
5. **Environment-based API URL** (or Nginx reverse proxy) instead of hardcoded `http://localhost:3000`.
