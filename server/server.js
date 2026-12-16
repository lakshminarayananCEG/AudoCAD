const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { CadRenderer } = require('./cad-renderer');

const app = express();
const PORT = process.env.PORT || 3000;
const SAMPLES_DIR = path.resolve(__dirname, '../public/samples');
const UPLOAD_DIR = path.join(__dirname, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

app.use(cors({ exposedHeaders: ['X-Render-Time-Ms', 'X-Entity-Count'] }));
app.use(express.json());

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => cb(null, `${Date.now()}-${file.originalname.replace(/[^\w.-]/g, '_')}`)
  }),
  limits: { fileSize: 200 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, /\.(dwg|dxf)$/i.test(file.originalname))
});

const renderer = new CadRenderer();

/** Resolve a drawing id (file name) to a path inside samples/ or uploads/ (no path traversal). */
function resolveDrawing(file) {
  const safe = path.basename(String(file || ''));
  for (const dir of [UPLOAD_DIR, SAMPLES_DIR]) {
    const p = path.join(dir, safe);
    if (safe && fs.existsSync(p)) return p;
  }
  return null;
}

function listDrawings() {
  const out = [];
  for (const [dir, source] of [[SAMPLES_DIR, 'sample'], [UPLOAD_DIR, 'upload']]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!/\.(dwg|dxf)$/i.test(f)) continue;
      const size = fs.statSync(path.join(dir, f)).size;
      out.push({
        name: f,
        type: path.extname(f).slice(1).toUpperCase(),
        size,
        sizeFormatted: size > 1048576 ? `${(size / 1048576).toFixed(1)} MB` : `${(size / 1024).toFixed(1)} KB`,
        source
      });
    }
  }
  return out;
}

const modelInfo = (m) => ({
  name: m.name, entities: m.totalCount, bounds: m.bounds, center: m.center,
  width: m.width, height: m.height, layers: Object.keys(m.layers)
});

app.get('/api/status', (req, res) => res.json({ status: 'online', port: PORT }));

app.get('/api/drawings', (req, res) => res.json({ drawings: listDrawings() }));

// Parse a drawing on the server (cached) and return its metadata
app.get('/api/drawings/:file', async (req, res) => {
  const p = resolveDrawing(req.params.file);
  if (!p) return res.status(404).json({ error: 'Drawing not found' });
  try {
    res.json(modelInfo(await renderer.loadCadFile(p)));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Upload a DWG/DXF; it is parsed on the server, never in the browser
app.post('/api/upload', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Upload a .dwg or .dxf file' });
  try {
    const model = await renderer.loadCadFile(req.file.path);
    res.json({ file: req.file.filename, ...modelInfo(model) });
  } catch (err) {
    fs.unlink(req.file.path, () => {});
    res.status(500).json({ error: err.message });
  }
});

// Download a DWG/DXF from a remote HTTP(S) URL directly on the server, parse & cache it
app.post('/api/load-url', async (req, res) => {
  const rawUrl = String(req.body?.url || '').trim();
  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return res.status(400).json({ error: 'Invalid URL' });
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return res.status(400).json({ error: 'Only http:// and https:// URLs are supported' });
  }

  const base = path.basename(parsedUrl.pathname || '') || 'online-drawing.dwg';
  const safeName = base.replace(/[^\w.-]/g, '_');
  const finalName = /\.(dwg|dxf)$/i.test(safeName) ? safeName : `${safeName}.dwg`;
  const storedName = `${Date.now()}-${finalName}`;
  const destPath = path.join(UPLOAD_DIR, storedName);

  try {
    const response = await fetch(parsedUrl.href);
    if (!response.ok) {
      return res.status(502).json({ error: `Remote server returned HTTP ${response.status}` });
    }
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length > 200 * 1024 * 1024) {
      return res.status(413).json({ error: 'File exceeds 200 MB limit' });
    }
    fs.writeFileSync(destPath, buf);
    const model = await renderer.loadCadFile(destPath);
    res.json({ file: storedName, ...modelInfo(model) });
  } catch (err) {
    fs.unlink(destPath, () => {});
    res.status(500).json({ error: err.message || 'Failed to load URL on server' });
  }
});

/**
 * Render the view as an image.
 * GET /api/render?file=canteen.dwg&width=1280&height=720&zoom=1&panX=0&panY=0&rotation=0&theme=dark&grid=true&format=jpeg
 */
app.get('/api/render', async (req, res) => {
  const p = resolveDrawing(req.query.file);
  if (!p) return res.status(404).send('Drawing not found');
  try {
    const model = await renderer.loadCadFile(p);
    const num = (v, d) => (Number.isFinite(parseFloat(v)) ? parseFloat(v) : d);
    const format = req.query.format === 'png' ? 'image/png' : 'image/jpeg';

    const { buffer, renderTimeMs } = renderer.render(model, {
      width: Math.round(Math.min(Math.max(num(req.query.width, 1280), 100), 4096)),
      height: Math.round(Math.min(Math.max(num(req.query.height, 720), 100), 4096)),
      zoom: Math.min(Math.max(num(req.query.zoom, 1), 0.01), 10000),
      panX: num(req.query.panX, 0),
      panY: num(req.query.panY, 0),
      rotation: num(req.query.rotation, 0),
      theme: req.query.theme === 'light' ? 'light' : 'dark',
      showGrid: req.query.grid !== 'false',
      format,
      quality: num(req.query.quality, 0.9)
    });

    res.set({
      'Content-Type': format,
      'Cache-Control': 'no-store',
      'X-Render-Time-Ms': String(renderTimeMs),
      'X-Entity-Count': String(model.totalCount)
    });
    res.send(buffer);
  } catch (err) {
    console.error('[Server] Render error:', err);
    res.status(500).send(err.message);
  }
});

app.listen(PORT, () => {
  console.log(`[CAD Render Server] http://localhost:${PORT}`);
  console.log('  GET  /api/drawings');
  console.log('  GET  /api/drawings/:file');
  console.log('  POST /api/upload            (multipart field "file")');
  console.log('  POST /api/load-url          (JSON body { "url": "https://..." })');
  console.log('  GET  /api/render?file=...&zoom=&panX=&panY=&rotation=&width=&height=');
});
