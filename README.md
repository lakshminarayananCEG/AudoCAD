# AutoCAD Studio — Backend-Only CAD Viewer (POC)

A thin-client AutoCAD **`.dwg`** and **`.dxf`** viewer built with **Angular 21** (frontend) and **Node.js + Express + LibreDWG WASM + Skia** (backend).

**100% of CAD parsing and rendering happens on the Node.js backend.** The browser never downloads raw `.dwg`/`.dxf` files or WebAssembly CAD engines — it only sends camera parameters (`zoom`, `panX`, `panY`, `rotation`, `width`, `height`) and displays the rendered **JPEG** image returned by `GET /api/render`.

---

## Documentation
- **[POC_GUIDE.md](POC_GUIDE.md)** — Plain-English walkthrough with live screenshots, Mermaid diagrams, flowcharts, and 13 POC Q&As.
- **[GLOSSARY_SIMPLE_ENGLISH.md](GLOSSARY_SIMPLE_ENGLISH.md)** — Every technical term explained in simple everyday English.
- **[AutoCAD_Studio_Backend_Render_v2.pptx](AutoCAD_Studio_Backend_Render_v2.pptx)** — 9-slide presentation deck with embedded screenshots.

---

## Key Features
- **Backend-Only Rendering:** DWG/DXF files are parsed once on Node.js (`@mlightcad/libredwg-web` + `dxf-parser`), cached in memory with per-entity bounding boxes, and rendered to JPEG using Skia (`@napi-rs/canvas`).
- **Thin-Client Frontend (~100.6 KB dev bundle):** Zero client-side CAD libraries, zero WASM/workers in browser assets.
- **Smooth Interaction & Single API Call per Gesture:** Instant CSS `matrix()` preview during zoom/pan/rotate, with a `120 ms` debounce on wheel zoom, dragging, and fullscreen/window resizes so only **1** `GET /api/render` call fires per gesture.
- **Local File Upload & Drag-and-Drop:** Uploads `.dwg`/`.dxf` files to `POST /api/upload` for server-side parsing and rendering.
- **Dark & Light Themes:** Toggling the theme immediately re-renders the CAD image on the backend (`theme=dark|light`).

---

## Backend REST API (`http://localhost:3000`)

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/status` | Health check |
| `GET` | `/api/drawings` | List sample + uploaded `.dwg`/`.dxf` files |
| `GET` | `/api/drawings/:file` | Parse & cache drawing on server; return entity count, bounds, layers |
| `POST` | `/api/upload` | Upload `.dwg`/`.dxf` (multipart field `file`, max 200 MB) |
| `GET` | `/api/render` | Render viewport (`file`, `width`, `height`, `zoom`, `panX`, `panY`, `rotation`, `theme`, `grid`, `quality`) → `image/jpeg` |

---

## Quick Start (Windows PowerShell)

### Prerequisites
- **Node.js** v20.19+ or v22.12+
- **npm** v10+

### Install (first time)
```powershell
cd D:\AudoCAD
npm.cmd install
npm.cmd install --prefix server
```

### Run (2 terminals)
```powershell
# Terminal 1 — Node.js Render Server (port 3000)
cd D:\AudoCAD
npm.cmd run server
```

```powershell
# Terminal 2 — Angular Thin Client (port 4300)
cd D:\AudoCAD
npm.cmd start
```

Open **http://localhost:4300** in your browser.
