# AutoCAD Studio — Backend-Only 2D & 3D CAD Render API (Technical POC Report)

> **Architecture:** Server-Side CAD Parsing & Skia Image Rendering (`Node.js` + `LibreDWG WASM` + `ACIS SAT 3D Parser` + `@napi-rs/canvas`) with a **Zero-CAD-Parsing Angular Thin Client**.

---

## 1. Executive Summary

This Proof of Concept (POC) demonstrates a **thin-client web CAD viewer** capable of rendering both **2D engineering drawings** and **3D ACIS solid models** (`.dwg` and `.dxf`) entirely on the backend server.

### Key Architectural Guarantees
- **Zero Client-Side CAD Parsing:** The browser never downloads raw `.dwg`/`.dxf` files, never loads WebAssembly or Three.js/WebGL, and never receives geometry vertices.
- **IP & Data Security:** Proprietary CAD files remain exclusively on the Node.js server. Only compressed viewport JPEG frames (46–82 KB) travel to the browser.
- **Automatic 2D / 3D Mode Switching:** The server inspects each drawing during parsing and flags whether it contains 3D geometry (`is3D: true | false`). The Angular UI dynamically adapts its toolbar, camera presets, and mouse controls based on that flag.
- **Sub-50ms Interactive Rendering:** Parsed models are cached in server memory; subsequent zoom, pan, rotate, and 3D orbit frames render in **25–47 ms** on CPU using Skia.

---

## 2. System Architecture & End-to-End Data Flow

```mermaid
flowchart LR
  subgraph Client["Angular Thin Client (localhost:4300)"]
    UI["Toolbar & Viewport<br/>(img.ssr-image)"]
    Cam["Camera State<br/>zoom, panX, panY,<br/>rotation, pitch, mode"]
    Preview["Instant CSS matrix()<br/>Preview while in-flight"]
  end

  subgraph Server["Node.js Render Server (localhost:3000)"]
    API["Express API<br/>/api/drawings, /api/upload,<br/>/api/render"]
    WASM["LibreDWG WASM<br/>DWG → DXF (in memory)"]
    P2D["dxf-parser<br/>2D Entities, Blocks, Layers"]
    P3D["acis-parser.js<br/>3DSOLID / BODY / REGION<br/>ACIS SAT → 3D Faces & Edges"]
    Cache["In-Memory Model Cache<br/>(CadModel + 2D/3D Bounds)"]
    Skia["Skia Renderer<br/>(@napi-rs/canvas)<br/>render2D() / render3D()"]
  end

  UI -- "1. Upload or Select file" --> API
  API --> WASM --> P2D & P3D --> Cache
  Cache -- "2. Metadata JSON<br/>{ entities, is3D, solids, faces }" --> UI
  Cam -- "3. GET /api/render?zoom&pan&rot&pitch&mode" --> API
  API --> Cache --> Skia
  Skia -- "4. JPEG Frame (46–82 KB)<br/>+ X-Render-Time-Ms" --> UI
  UI -.-> Preview
```

---

## 3. How 2D vs. 3D Detection & Dynamic Controls Work

A common question in demos is: **how do the `Extents`, `Iso`, `Top`, `Front`, `Right`, and `Shaded / Wireframe` buttons appear automatically for 3D files and stay hidden for 2D files?**

### Step 1 — Server Computes `is3D` During Parsing (`server/cad-renderer.js`)
When a drawing is uploaded (`POST /api/upload`) or selected (`GET /api/drawings/:file`), `CadModel.computeBounds()` inspects both 2D entities and extracted 3D solids:

```js
this.is3D = this.faceCount > 0 || this.edgeCount > 0 || this.depth > 1e-3;
```

- A **2D drawing** (e.g., `architectural_example-imperial.dwg`) has `faceCount = 0`, `edgeCount = 0`, and `Z-depth = 0`, so the API returns:
  ```json
  { "name": "1797488251511-architectural_example-imperial.dwg", "entities": 48, "is3D": false, "solids": 0, "faces": 0 }
  ```
- A **3D drawing** (e.g., `Drawing1.dwg`) has `1` ACIS `3DSOLID` with `149` faces, `453` edges, and `Z ∈ [0, 3.7]`, so the API returns:
  ```json
  { "name": "1797497188765-Drawing1.dwg", "entities": 158, "is3D": true, "solids": 1, "faces": 149 }
  ```

### Step 2 — Angular Conditionally Renders 3D Controls (`server-cad-viewer.component.ts`)
The thin client stores `is3D` in an Angular signal (`is3D = signal(false)`). The toolbar template uses `@if (is3D())` to reveal the 3D controls only when needed:

| Control | Always Visible? | What It Sends to `/api/render` |
| --- | --- | --- |
| **`Extents`** | Always (2D & 3D) | Resets `zoom=1, panX=0, panY=0`. In **2D**, sets `rotation=0, pitch=0`. In **3D**, resets to Isometric (`rotation=-35, pitch=60`). |
| **`Grid`** | Always (2D & 3D) | Toggles `grid=true` / `grid=false` (server draws screen-space grid). |
| **`Iso`** | Only when `is3D() === true` | Sets `rotation=-35°, pitch=60°` (classic 3D isometric angle, Z-up). |
| **`Top`** | Only when `is3D() === true` | Sets `rotation=0°, pitch=0°` (plan view looking down the Z axis). |
| **`Front`** | Only when `is3D() === true` | Sets `rotation=0°, pitch=90°` (front elevation with Z pointing up). |
| **`Right`** | Only when `is3D() === true` | Sets `rotation=-90°, pitch=90°` (right side elevation). |
| **`Shaded` / `Wireframe`** | Only when `is3D() === true` | Toggles `mode=shaded` (lit depth-sorted faces + edge outlines) vs. `mode=wireframe` (3D edge lines only). |

### Step 3 — Mouse Interaction Adapts Automatically
- **2D files:** Right-drag / Shift-drag rotates the drawing flat in 2D (`rotation` only) and shows a **2D North Compass** in the top-right corner.
- **3D files:** Right-drag / Shift-drag performs full **3D Orbit** (horizontal drag updates yaw `rotation`, vertical drag updates elevation `pitch`) and renders a live **3D XYZ Axes Gizmo** (Red X, Green Y, Blue Z) in the top-right corner.

---

## 4. Deep Dive: Backend Parsing & Rendering Engine

### 4.1 DWG → DXF Conversion (`server/cad-renderer.js`)
- Binary `.dwg` files (including `AC1021` / AutoCAD 2007+ and newer) are converted to DXF text **in memory** via `@mlightcad/libredwg-web` (LibreDWG compiled to WebAssembly) running inside Node.js.
- Standard 2D entities (`LINE`, `LWPOLYLINE`, `POLYLINE`, `CIRCLE`, `ARC`, `ELLIPSE`, `SPLINE`, `TEXT`, `MTEXT`, `INSERT`, `3DFACE`) are parsed by `dxf-parser`.

### 4.2 Pure-JS ACIS SAT `3DSOLID` Parser (`server/acis-parser.js`)
Standard DXF parsers ignore `3DSOLID` entities because AutoCAD stores 3D solid boundary representations (B-Rep) as obfuscated **ACIS SAT** text inside DXF group codes `1` and `3`. To support 3D solids without heavy native C++ CAD kernels, we built a lightweight pure-JS ACIS parser:

1. **SAT De-obfuscation:** Reverses AutoCAD's character cipher (`159 - charCode` for printable ASCII, with `^ ` decoding to `'A'`).
2. **Omitted Attribute Slot Recovery:** LibreDWG drops `*-attrib` records during SAB→SAT conversion, shifting sequential `$N` record pointers. The parser detects referenced attribute slots and reconstructs exact 1-to-1 record IDs (verified 100% resolution across all 302 vertices, 453 edges, and 149 faces in `Drawing1.dwg`).
3. **B-Rep Topology Reconstruction:**
   - Applies the `body`'s 3×3 + translation `transform` matrix to all `point` coordinates.
   - Walks `face → loop → coedge → edge → vertex → point` to build ordered 3D polygon rings (preserving outer boundaries and inner hole loops).
   - Samples curved `ellipse-curve` edges into smooth 3D polylines.
   - Computes robust face normals using **Newell's method**.
4. **Solid-Focused 3D Framing:** When a drawing mixes 3D solids with stray 2D layout rectangles (such as `visualization_-_condominium_with_skylight.dwg`), `computeBounds()` centers the 3D camera on the 3D solids' bounding sphere so the model fills the viewport cleanly.

### 4.3 Skia 2D & 3D Rendering (`server/cad-renderer.js`)
- **2D Path (`render2D`):** Uses Skia's 2D affine canvas transform, hairline `1 / scale` stroke width (crisp at any zoom), AutoCAD ACI/BYLAYER/BYBLOCK color resolution, viewport bounding-box culling, and sub-pixel LOD skipping.
- **3D Path (`render3D`):**
  - **Orthographic 3D Camera:** Applies `Rz(yaw)` followed by `Rx(pitch)` around `center3D`.
  - **Shaded Mode:** Evaluates two-sided Lambertian directional lighting (key + fill + ambient) per face, sorts all faces back-to-front by view-space depth (**Painter's Algorithm**), fills multi-loop polygons with `ctx.fill('evenodd')` for accurate holes, and strokes crisp architectural crease edges.
  - **Wireframe Mode:** Projects and strokes all 3D edges directly.
  - **Mixed 2D+3D Support:** Also projects any 2D entities (`LINE`, `LWPOLYLINE`, `CIRCLE`, `ARC`, `SPLINE`) into the same 3D space.

### 4.4 Thin-Client Smoothness (`server-cad-viewer.component.ts`)
- **Zero-Flicker Frame Swap:** Returned JPEG blobs are decoded off-screen via `img.decode()` before replacing the displayed `<img class="ssr-image">`.
- **Instant Pan/Zoom Feedback:** While a server request is in flight (~25–50 ms), the client applies a CSS `transform: matrix(a, b, -b, a, e, f)` to the current image so dragging and wheel-zoom feel instantaneous.
- **Single-Flight Request Queue:** At most **one** `/api/render` request is in flight at any time; rapid user input coalesces into a single follow-up request with the latest camera state, preventing server overload.

---

## 5. Live Visual Showcase & Measured Benchmarks

All screenshots below were captured live via **Playwright** against `http://localhost:4300` connected to the Node.js render server (`http://localhost:3000`) at `1366×768`.

### Benchmark Summary (4 Test Drawings)

| Drawing File | File Size | Mode (`is3D`) | Entities / Solids / Faces | Server Render | Round Trip | JPEG Size |
| --- | --- | --- | --- | --- | --- | --- |
| `architectural_example-imperial.dwg` | 145 KB | **2D** (`false`) | 48 entities · 0 solids | **26.1 ms** | 44 ms | 46 KB |
| `architectural_-_annotation_scaling_and_multileaders.dwg` | 185 KB | **2D** (`false`) | 1,325 entities · 0 solids | **46.6 ms** | 69 ms | 82 KB |
| `Drawing1.dwg` *(Shaded Iso)* | 1.5 MB | **3D** (`true`) | 158 entities · 1 solid · 149 faces | **30.1 ms** | 52 ms | 53 KB |
| `Drawing1.dwg` *(Wireframe Iso)* | 1.5 MB | **3D** (`true`) | 158 entities · 1 solid · 453 edges | **25.1 ms** | 42 ms | 71 KB |
| `Drawing1.dwg` *(Front Elevation)* | 1.5 MB | **3D** (`true`) | 158 entities · 1 solid · 149 faces | **25.7 ms** | 49 ms | 55 KB |
| `visualization_-_condominium_with_skylight.dwg` *(Shaded Iso)* | 1.4 MB | **3D** (`true`) | 391 entities · 47 solids · 378 faces | **40.4 ms** | 62 ms | 53 KB |

---

### 5.1 2D Architectural Floor Plan (`architectural_example-imperial.dwg`)
Notice that `is3D === false`, so the toolbar stays clean (`Extents`, `Grid` only) and the top-right shows the **2D Compass**.

![2D Architectural Floor Plan](screenshots/01-2d-architectural-imperial.png)

---

### 5.2 Complex 2D Structural & Annotation Drawing (`architectural_-_annotation_scaling_and_multileaders.dwg`)
1,325 entities across 49 layers rendered server-side in **46.6 ms** (82 KB JPEG).

![2D Annotation Scaling and Multileaders](screenshots/02-2d-annotation-multileaders.png)

---

### 5.3 3D ACIS Solid — Shaded Isometric View (`Drawing1.dwg`)
Automatically detected as `is3D: true` (1 ACIS `3DSOLID`, 149 faces). The toolbar automatically reveals **`Iso` · `Top` · `Front` · `Right` · `Shaded`**, the HUD adds **`3D`** and **`tilt 60°`**, and the top-right renders the **3D XYZ Axes Gizmo**.

![3D Staircase Shaded Isometric](screenshots/03-3d-staircase-shaded-iso.png)

---

### 5.4 3D ACIS Solid — Wireframe Mode (`Drawing1.dwg`)
Clicking **`Shaded`** toggles to **`Wireframe`** (`mode=wireframe`), rendering all 453 projected 3D edges in **25.1 ms**.

![3D Staircase Wireframe](screenshots/04-3d-staircase-wireframe.png)

---

### 5.5 3D View Preset — Front Elevation (`Drawing1.dwg`)
Clicking **`Front`** sets `rotation=0°, pitch=90°` for an orthographic side/front elevation view with Z pointing straight up.

![3D Staircase Front Elevation](screenshots/05-3d-staircase-front.png)

---

### 5.6 Multi-Solid 3D Architectural Model (`visualization_-_condominium_with_skylight.dwg`)
47 separate ACIS `3DSOLID` entities (378 faces) plus 2D wireframe elements rendered together in **40.4 ms**.

![3D Condominium with Skylight](screenshots/06-3d-condominium-shaded.png)

---

## 6. Backend REST API Reference (`server/server.js`)

| Endpoint | Method | Purpose | Response |
| --- | --- | --- | --- |
| `/api/status` | `GET` | Health check | `{ status: "online", port: 3000 }` |
| `/api/drawings` | `GET` | List available samples & uploaded files | `{ drawings: [{ name, type, size, sizeFormatted, source }] }` |
| `/api/drawings/:file` | `GET` | Parse (if not cached) and return metadata | `{ name, entities, is3D, solids, faces, bounds, center, width, height, layers }` |
| `/api/upload` | `POST` | Upload `.dwg` or `.dxf` (`multipart/form-data`, field `file`, max 200 MB) | `{ file, name, entities, is3D, solids, faces, ... }` |
| `/api/render` | `GET` | Render current camera view as JPEG or PNG | Binary image + headers `X-Render-Time-Ms`, `X-Entity-Count` |

### `/api/render` Query Parameters
```text
GET /api/render?file=1797497188765-Drawing1.dwg
               &width=1920&height=1080
               &zoom=1.0&panX=0&panY=0
               &rotation=-35&pitch=60
               &mode=shaded
               &theme=dark&grid=true&quality=0.85
```

---

## 7. Presentation Talking Points (Q&A Prep)

1. **"Is the browser doing any CAD math or WebGL?"**
   - **No.** `src/app/` imports only `@angular/core`, `@angular/common`, and `HttpClient`. Every vertex, solid, and pixel is computed on Node.js.
2. **"Why does this work on low-end laptops, mobile devices, or locked-down corporate browsers?"**
   - Because the client only renders a single `<img>` tag receiving ~50 KB JPEGs — no GPU/WebGL driver issues, no browser memory spikes on 100 MB CAD files.
3. **"How does it handle both 2D blueprints and 3D models seamlessly?"**
   - The server parses both 2D DXF entities and 3D ACIS `3DSOLID` B-Rep geometry in one pass, returns `is3D: true/false`, and the thin client automatically adapts its toolbar (`Iso/Top/Front/Right/Shaded`) and 3D orbit controls.
4. **"What are the next steps for production hardening?"**
   - Add an LRU eviction policy on `CadRenderer.cache` for bounded server RAM.
   - Support curved surface tessellation (`cone-surface`, `sphere-surface`, `torus-surface`, `spline-surface`) or integrate OpenCascade WASM on the server for complex organic NURBS solids.
   - Add layer toggle UI (layer list is already returned by `/api/drawings/:file`) and per-session auth/signed URLs for multi-tenant deployments.
