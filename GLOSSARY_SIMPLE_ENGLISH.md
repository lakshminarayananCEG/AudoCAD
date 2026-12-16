# AutoCAD Studio — Every Technical Term Explained in Simple English

> **Why this file exists:** This guide explains **every single technical word** used in [POC_GUIDE.md](POC_GUIDE.md), the PowerPoint deck, and the codebase — in plain, everyday English with simple real-life examples, so you can understand and confidently explain any part of the project in a meeting.

---

## Quick 30-Second Summary (How to Explain This Project Out Loud)

> *"In this POC, the user's browser never downloads the heavy AutoCAD `.dwg` file or any heavy CAD engine. Instead, our Node.js backend reads the `.dwg` file once, keeps it in memory, and whenever the user zooms, pans, or rotates, the browser sends the camera position and the backend draws just that visible screen area and sends back one small JPEG photo (~100 KB). That makes it fast, secure, and able to run on any laptop or phone."*

---

## 1. Big-Picture Architecture Terms

### Frontend (Client)
- **Simple meaning:** The website you see and click on inside your browser (Chrome/Edge) at `http://localhost:4300`.
- **In our project:** Built with **Angular**. It only shows buttons, dropdowns, and the rendered JPEG image.

### Backend (Server)
- **Simple meaning:** The hidden program running on a server (`http://localhost:3000`) that does all the heavy work.
- **In our project:** Built with **Node.js**. It stores the CAD files, reads them, and draws the JPEG images.

### Thin Client vs Thick (Rich) Client
- **Thin Client (what we built):** The browser does almost no heavy work — it just displays images from the server (like watching Netflix). Fast to open, works on weak laptops/phones.
- **Thick Client (what we removed):** The browser downloads the whole CAD engine (~20 MB) and the raw `.dwg` file and draws everything using the user's own PC/graphics card.

### Backend Rendering (Server-Side Rendering)
- **Simple meaning:** Turning the CAD blueprint into a picture happens on the **server**, not on the user's computer.

### POC (Proof of Concept) vs Production
- **POC:** A working demo built to **prove an idea works** (fast to build, great for demos, has known limits like 1 server process and no login yet).
- **Production:** Hardened for hundreds of real users (login/security, background workers, auto-cleanup, huge file support).

### REST API & Endpoints
- **Simple meaning:** A menu of web addresses (URLs) that the frontend calls to ask the backend for something.
- **Example:** `GET /api/drawings` = *"Give me the list of drawings."* `POST /api/upload` = *"Here is a new file to save."* `GET /api/render` = *"Draw me a JPEG of this area."*

### HTTP `GET` vs `POST`
- **`GET`:** Asking the server to **give** you data (like a list or an image).
- **`POST`:** **Sending** new data to the server (like uploading a `.dwg` file).

### HTTP Status Codes (`200`, `400`, `404`, `500`)
- **`200 OK`:** Everything worked!
- **`400 Bad Request`:** You sent something invalid (e.g., uploading a `.pdf` instead of `.dwg`/`.dxf`).
- **`404 Not Found`:** The drawing name does not exist on the server.
- **`500 Internal Server Error`:** Something crashed on the backend while reading or drawing the file.

### HTTP Headers (`X-Render-Time-Ms`, `X-Entity-Count`, `Cache-Control: no-store`)
- **Simple meaning:** Small sticky notes attached to every API response.
- **`X-Render-Time-Ms`:** Tells the frontend how many milliseconds the server took to draw the image (shown in the top-right toolbar).
- **`X-Entity-Count`:** Tells the frontend how many shapes are in the drawing.
- **`Cache-Control: no-store`:** Tells the browser not to cache old zoom images because every zoom/pan frame is unique.

### CORS (Cross-Origin Resource Sharing)
- **Simple meaning:** A browser security rule. Because our frontend runs on port **`4300`** and our backend runs on port **`3000`**, the browser blocks them from talking unless the backend explicitly says *"Port 4300 is allowed to talk to me."* The `cors` package in `server.js` enables that permission.

### Path Traversal (`path.basename()`)
- **Simple meaning:** A hacking trick where someone asks for `../../Windows/secret.txt` instead of `canteen.dwg`.
- **Our protection:** `path.basename()` strips away all folder paths (`../`) so the server only ever looks for a plain filename inside `samples/` or `uploads/`.

---

## 2. CAD & Construction File Terms

### CAD & BIM
- **CAD (Computer-Aided Design):** 2D/3D engineering drawings made of precise lines, arcs, and dimensions (e.g., AutoCAD).
- **BIM (Building Information Modeling):** Smart 3D construction models that store not just shapes, but real building data like wall material, cost, HVAC specs, and clashes (e.g., Revit, Navisworks, IFC).

### `.dwg` vs `.dxf`
- **`.dwg` (Drawing):** AutoCAD's **binary** (compressed, machine-readable) format. Smaller file size, but harder for other programs to read.
- **`.dxf` (Drawing Exchange Format):** AutoCAD's **plain-text** format. Easy for programs to read, but much larger file size than `.dwg`.
- **In our project:** When you open a `.dwg`, our server first converts it to `.dxf` text using LibreDWG, then reads the shapes.

### Vector Graphics vs Raster Image (`JPEG` / `PNG`)
- **Vector (`.dwg` / `.dxf`):** Stored as **math formulas** (e.g., *"Line from (0,0) to (100,50)"*). You can zoom in 1,000× and it never gets blurry.
- **Raster (`JPEG` / `PNG`):** A **grid of colored pixels** (like a phone photo). If you stretch a photo, it gets blurry.
- **Why our zoomed JPEG stays sharp:** Whenever you zoom in, the backend goes back to the **vector math** and creates a brand-new sharp raster photo for that zoomed area!

### Entities
- **Simple meaning:** Individual shapes inside a CAD drawing. A big floor plan (`canteen.dwg`) has **24,845 entities**.
- **Common entities our POC draws:**
  - **`LINE`:** A single straight line.
  - **`POLYLINE` / `LWPOLYLINE`:** Connected straight lines forming one continuous shape (like a room outline).
  - **`CIRCLE` / `ARC` / `ELLIPSE`:** Round and curved shapes.
  - **`SPLINE`:** Smooth freeform curve (drawn as short straight segments in this POC).
  - **`TEXT` / `MTEXT`:** Single-line and multi-line text labels.
  - **`INSERT` (Block Reference):** A reusable symbol placed in the drawing (like a door, chair, or column). One block can be reused 100 times!

### Layers & ACI Colors
- **Layers:** Transparent sheets stacked on top of each other (e.g., Layer 1 = Walls, Layer 2 = Electrical, Layer 3 = Plumbing). Hidden layers are skipped during rendering.
- **ACI (AutoCAD Color Index):** AutoCAD's standard color numbering system (1 = Red, 2 = Yellow, 3 = Green, 4 = Cyan, 5 = Blue, 7 = White on dark background / Black on light background).

### CAD Elements NOT Drawn Yet (POC Limits)
- **`HATCH`:** Pattern fills inside walls or concrete sections (diagonal stripes, brick patterns).
- **`DIMENSION`:** Measurement arrows and numbers (e.g., `|<--- 4500 mm --->|`).
- **`LEADER` / `MULTILEADER`:** Callout arrows pointing to a detail with a note.
- **`XREF` (External Reference):** A drawing that links to *another* separate `.dwg` file on disk.
- **Model Space vs Paper Space (Layouts):** Model Space is the infinite 1:1 drawing area; Paper Space is the printable sheet with a title block border. This POC renders Model Space.
- **Polyline Bulge Arcs:** Curved segments inside a polyline (currently drawn as straight lines).
- **3D Solids:** 3D boxes/cylinders/meshes (this POC is 2D only).

### Other Construction / Engineering File Formats (Not in This POC)
- **Revit (`.rvt`):** Autodesk's 3D BIM software format (very common in L&T Construction).
- **Navisworks (`.nwd`, `.nwc`):** Combined ("federated") 3D BIM models used for clash detection and 4D scheduling.
- **IFC (`.ifc`):** Open-standard 3D BIM format (can be exported from Revit, Tekla, ArchiCAD).
- **Bentley MicroStation / OpenRoads (`.dgn`):** Common in metro, highway, bridge, and infrastructure projects.
- **CATIA (`.CATPart`, `.CATProduct`) / `.step` / `.iges`:** Mechanical/industrial 3D CAD formats.

---

## 3. Backend Libraries & Performance Terms

### Node.js & Express
- **Node.js:** Lets us run JavaScript on the backend server (outside the browser).
- **Express:** A lightweight Node.js framework that makes it easy to create REST API routes like `/api/drawings` and `/api/render`.

### LibreDWG & WebAssembly (WASM)
- **LibreDWG:** A free, open-source C library that knows how to read binary AutoCAD `.dwg` files.
- **WebAssembly (WASM):** A way to compile C/C++ code so it can run inside JavaScript (Node.js or a browser). In our project, LibreDWG WASM runs **only on the Node.js server**, never in the browser.

### `dxf-parser`
- **Simple meaning:** A JavaScript library that reads `.dxf` text and turns it into clean JavaScript objects (lists of lines, circles, layers, blocks).

### Skia (`@napi-rs/canvas`)
- **Skia:** Google's super-fast C++ 2D graphics engine (the exact same engine Chrome and Android use to draw everything on screen).
- **`@napi-rs/canvas`:** A Node.js library that lets our backend draw CAD lines onto an invisible Skia canvas and save it as a JPEG in ~30 milliseconds.

### Multer (`multipart/form-data`)
- **Simple meaning:** A Node.js helper library that receives uploaded files from the browser and saves them into `server/uploads/`.

### In-Memory Cache (`CadModel`)
- **Simple meaning:** Reading a `.dwg` file from scratch takes ~1–2 seconds. Once the server reads it the first time, it saves the parsed shapes (`CadModel`) in server RAM (memory). The next time you zoom or pan, it skips parsing and renders in ~30 ms!

### Bounding Box (`__bbox`)
- **Simple meaning:** The smallest imaginary rectangle (`minX, minY, maxX, maxY`) that fits around a shape or the entire drawing. Used to quickly check if a shape is visible on screen.

### Viewport Culling
- **Simple meaning:** **"Don't draw what the user can't see!"** When you zoom into one room of a huge building, the server checks each shape's bounding box and skips all the rooms outside your screen. That's why zooming in makes rendering *faster* (from ~320 ms down to ~20 ms).

### LOD (Level of Detail)
- **Simple meaning:** **"Don't draw tiny dust specks!"** If a bolt or text label would be smaller than `0.75 pixels` on screen at the current zoom, the server skips drawing it. Once you zoom in closer, it becomes bigger than `0.75 px` and appears cleanly.

### Hairline Stroke (`lineWidth = 1 / scale`)
- **Simple meaning:** Keeps every CAD line exactly **1 pixel thin** on screen whether you are zoomed out to `1×` or zoomed in to `50×`, so lines never turn into thick chunky bars.

### Single-Threaded Event Loop vs Worker Threads
- **Single-Threaded (current POC):** Node.js handles requests one at a time on one main worker. If one giant/corrupt file takes 4 minutes to parse, everyone else has to wait.
- **Worker Threads (Production upgrade):** Moving heavy parsing to separate background workers so the main server stays fast and responsive for all users.

### OOM (Out of Memory) & V8 Heap
- **Simple meaning:** If a 300 MB `.dwg` expands to several gigabytes of text and JS objects in RAM, Node.js runs out of allowed memory (**V8 Heap**) and crashes with an **OOM** error.

### Spatial Index (R-tree) & Tile Pyramid (Production Scaling for 300 MB+)
- **R-tree (Spatial Index):** Like a book's index, but for 2D map coordinates — lets the server jump straight to the shapes inside your zoomed box without looping through millions of shapes.
- **Tile Pyramid (like Google Maps):** Pre-cutting a huge drawing into small `256×256` square image tiles at every zoom level so the server just serves ready-made tiles at 0% CPU.

### LRU Cache (Least Recently Used)
- **Simple meaning:** A smart cache with a maximum size (e.g., keep only the 20 most recently viewed drawings in RAM, and automatically drop the oldest ones so RAM never fills up).

---

## 4. Frontend (Browser) & Smooth UX Terms

### Angular (Standalone, Signals, Zoneless, `OnPush`)
- **Angular:** Google's frontend web framework used to build the UI.
- **Signals:** Small reactive variables (`zoom`, `file`, `theme`) that automatically tell Angular *only* the exact piece of screen that needs to update when a value changes.
- **Zoneless + `OnPush`:** Modern Angular speed optimizations — avoids unnecessary re-checking of the whole page.

### Bundle Size (`100.6 KB` vs `13.6 MB`)
- **Simple meaning:** How much JavaScript code the browser must download before the website opens. Removing client-side CAD engines shrank our frontend from **~13.6 MB + ~20 MB WASM** down to just **~100.6 KB**.

### Camera Params (`zoom`, `panX`, `panY`, `rotation`, `width`, `height`)
- **Simple meaning:** The 6 numbers sent to `GET /api/render` that describe *where* you are looking (`zoom`, `panX`, `panY`, `rotation`) and *how big* your screen is (`width`, `height`).

### DPR (Device Pixel Ratio)
- **Simple meaning:** High-resolution displays (like laptops with 125%/150% Windows scaling or Retina screens) pack 1.5× or 2× physical pixels into every CSS pixel. We multiply `width` and `height` by DPR (capped at `2×`) so the JPEG looks super sharp on HD screens without getting huge.

### CSS `matrix()` Preview Transform
- **Simple meaning:** A clever visual trick. While the backend takes ~35 ms to render your new zoomed/panned JPEG, the browser uses CSS `transform: matrix(...)` to stretch/slide the *old* image instantly at 60 FPS. The moment the new crisp JPEG arrives, it swaps in seamlessly. That's why it feels like a desktop app!

### Debounce (`120 ms`)
- **Simple meaning:** **"Wait until the user finishes moving before calling the server."** One flick of a mouse wheel fires 4–6 scroll events in 100 ms. With a `120 ms` debounce, the browser waits 120 ms after the *last* scroll tick and sends **strictly 1 API call** instead of 6.

### `inFlight` & `dirty` Flag (Request Coalescing)
- **Simple meaning:** Ensures at most **1** `/api/render` request is running at a time. If you move the mouse while a request is already `inFlight`, we set `dirty = true` and wait — as soon as the current request finishes, we send 1 fresh request for your latest position. Prevents flooding the backend.

### Sequence Numbers (`seq` / `appliedSeq`)
- **Simple meaning:** Every render request gets a ticket number (`#1`, `#2`, `#3`). If `#2` somehow arrives slower than `#3`, the browser sees `2 < 3` and throws `#2` away so an older image never overwrites a newer one.

### `ResizeObserver`
- **Simple meaning:** A built-in browser watcher that notices whenever you resize the browser window or click **Fullscreen**, so we automatically request a new JPEG matching the new screen size.

### `Blob`, `URL.createObjectURL()`, `img.decode()`, `URL.revokeObjectURL()`
- **`Blob`:** Raw binary image data (the JPEG bytes) received from `fetch('/api/render')`.
- **`URL.createObjectURL(blob)`:** Creates a temporary local memory address like `blob:http://localhost:4300/abc-123` so an HTML `<img>` tag can display those bytes.
- **Why DevTools shows `blob:` with `0 B`:** That is **not** an extra API call — it's just the browser reading its own RAM. Filter by **Fetch/XHR** in DevTools to see only real backend calls.
- **`img.decode()`:** Tells the browser to finish unpacking the JPEG *before* putting it on screen (prevents white flashes/flicker).
- **`URL.revokeObjectURL()`:** Deletes the old image from browser RAM once the new one is shown (prevents memory leaks).

### Playwright
- **Simple meaning:** An automated browser testing tool (like a robot driving Chrome). We used Playwright to open `http://localhost:4300`, click zoom in/out, switch drawings, toggle themes, verify **0 console errors**, verify **1 API call per gesture**, and take the live screenshots in [POC_GUIDE.md](POC_GUIDE.md).
