# AutoCAD Files Viewer Web App (Angular 21 + MLightCAD + LibreDWG)

A high-performance, browser-native AutoCAD DWG and DXF viewer built with **Angular 21**, **`@mlightcad/cad-viewer`**, and **`@mlightcad/libredwg-web`**. 

This application runs **100% client-side** in the web browser using **WebAssembly (WASM)**, **Web Workers**, and **WebGL / Three.js** rendering without requiring any backend server or cloud file conversion.

---

## 🌟 Key Features

1. **AutoCAD DWG & DXF Support**:
   - Client-side parsing of binary `.dwg` files (AutoCAD R14 through AutoCAD 2018/2024+) via `@mlightcad/libredwg-web` compiled to WebAssembly.
   - Built-in ASCII and binary `.dxf` format parsing.
   - Opt-in background Web Worker (`libredwg-parser-worker.js`) preventing UI freezing during large file parsing.

2. **Full-Featured Modern CAD Workstation UI**:
   - **Interactive Ribbon Toolbar**: Zoom to extents, pan, orbit, window box selection, fit-to-view.
   - **Layer Management**: View all CAD layers, toggle layer visibility, freeze/thaw, and lock states with AutoCAD Color Index (ACI) swatches.
   - **Model & Paper Space Layouts**: Seamless switching between Model Space and Layout sheets.
   - **Entity Properties & Inspection**: Inspect lines, polylines, circles, arcs, text, dimensions, and hatch entities.
   - **Measurement & Markup Tools**: Measure distances, angles, and coordinates directly on the vector canvas.
   - **Command Line & Status Bar**: AutoCAD-style command input with real-time cursor coordinate tracking.

3. **LibreDWG Deep Database Inspector**:
   - Inspect DWG internal database tables (`LAYER`, `BLOCK_RECORD`, `APPID`, `STYLE`, `LTYPE`, etc.).
   - Entity type distribution and breakdown (percentages and counts).
   - AutoCAD Header variables (Version code, Codepage, System variables).

4. **Multi-Mode Workspace**:
   - **CAD Viewer**: Dedicated 2D/3D WebGL drafting canvas.
   - **DWG Inspector**: Deep data model inspection of layers, entities, and blocks.
   - **Split View**: Side-by-side view with synchronized visual drawing and database schema.

5. **Built-in AutoCAD Sample Drawings**:
   - 🏛️ `autodesk-architectural.dwg`: Official Autodesk multi-room building blueprint with 64 layers (132 KB).
   - 🗺️ `map-of-uae.dwg`: Geographic Information System (GIS) and civil infrastructure map (195 KB).
   - 🏢 `canteen.dwg`: Architectural floor plan with doors, walls, and interior layout (2.6 MB).
   - 🗄️ `lockers.dwg`: Storage and locker room drafting with block references (2.2 MB).
   - 💺 `patient-chairs.dwg`: Medical clinic equipment drawing with multi-layer symbols (568 KB).
   - 📐 `baseline-sample.dwg`: Mechanical engineering baseline with dimensions (81.6 KB).
   - 📍 `polyline-survey_2013.dwg`: AutoCAD 2013 (AC1027) boundary survey polylines (16.3 KB).
   - 🎨 `block-color.dxf`: AutoCAD block definitions with ACI color matrix (606 KB).
   - 🏁 `hatch.dxf`: Associative boundaries and hatch fill patterns (732 KB).

6. **Load from Online HTTPS URLs**:
   - Click the **"Open from Online URL"** button in the header to paste any direct public URL for a `.dwg` or `.dxf` drawing (GitHub raw, S3, cloud CDN, or intranet).
   - Includes quick-test online preset links with one-click loading.

7. **Drag & Drop Local File Loading**:
   - Open any `.dwg` or `.dxf` drawing from your computer by clicking "Open Drawing" or dropping it directly onto the window.
   - All files remain completely private on your machine.

---

## 🏗️ Architecture

```
d:\AudoCAD\
├── public/
│   ├── samples/                     # Built-in official AutoCAD DWG and DXF sample drawings
│   │   ├── baseline-sample.dwg
│   │   ├── canteen.dwg
│   │   ├── lockers.dwg
│   │   ├── patient-chairs.dwg
│   │   ├── block-color.dxf
│   │   └── hatch.dxf
│   ├── wasm/                        # LibreDWG WebAssembly binary and JavaScript glue code
│   │   ├── libredwg-web.js
│   │   └── libredwg-web.wasm
│   └── workers/                     # Web Worker scripts for off-thread CAD parsing
│       ├── libredwg-parser-worker.js
│       ├── libredwg-web.wasm
│       └── mtext-renderer-worker.js
├── src/
│   ├── app/
│   │   ├── components/
│   │   │   ├── cad-viewer/          # Angular wrapper for @mlightcad/cad-viewer Vue component
│   │   │   │   ├── cad-viewer.component.ts
│   │   │   │   └── cad-viewer.component.scss
│   │   │   └── cad-inspector/       # LibreDWG WebAssembly database & layer inspector
│   │   │       ├── cad-inspector.component.ts
│   │   │       └── cad-inspector.component.scss
│   │   ├── services/
│   │   │   └── cad-engine.service.ts # Bridge service for AcDbLibreDwgConverter and LibreDwg WASM
│   │   ├── app.ts                   # Root studio controller with reactive signals
│   │   ├── app.html                 # CAD studio layout (Header, Canvas, Inspector, Footer)
│   │   └── app.scss                 # Studio engineering dark/light theme styles
│   ├── styles.scss                  # Global drafting styles and resets
│   └── index.html
├── angular.json                     # Angular 21 configuration with assets & externalDependencies
├── tsconfig.json                    # TypeScript compiler configuration with Three.js paths
└── package.json
```

---

## 🚀 Getting Started

### Prerequisites
- **Node.js**: v20 or v22+
- **npm**: v10+

### Development Server
Run the local dev server:
```bash
npm start
```
Navigate to `http://localhost:4200/`. The app will automatically reload on source changes.

### Production Build
Build the production-ready distribution:
```bash
npm run build
```
Output bundles are written to `dist/cad-viewer-app/browser/`.

---

## 📜 Libraries & Credits
- **[@mlightcad/cad-viewer](https://www.npmjs.com/package/@mlightcad/cad-viewer)**: Browser-based CAD viewer & editor component.
- **[@mlightcad/libredwg-web](https://www.npmjs.com/package/@mlightcad/libredwg-web)**: WebAssembly LibreDWG parser.
- **[@mlightcad/libredwg-converter](https://www.npmjs.com/package/@mlightcad/libredwg-converter)**: Multi-threaded DWG to ARX database converter.
- **[Angular 21](https://angular.dev)**: Next-generation standalone components with signals.
