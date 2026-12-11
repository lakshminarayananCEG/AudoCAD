const fs = require('fs');
const path = require('path');
const DxfParser = require('dxf-parser');
const { createCanvas } = require('@napi-rs/canvas');

/**
 * Server-side CAD renderer.
 *  - DXF: parsed directly with dxf-parser
 *  - DWG: converted to DXF in-memory with LibreDWG (WebAssembly, same engine as the frontend), then parsed
 *  - Rendering: Skia (@napi-rs/canvas) -> JPEG/PNG buffer sent to the browser
 */

let libredwgPromise = null;
function getLibreDwg() {
  if (!libredwgPromise) {
    libredwgPromise = (async () => {
      const wasmDir = path.resolve(__dirname, '../public/wasm');
      const wasmJs = require(path.join(wasmDir, 'libredwg-web.js'));
      const { LibreDwg } = require(path.resolve(__dirname, '../node_modules/@mlightcad/libredwg-web'));
      const createModule = wasmJs.default || wasmJs;
      const wasm = await createModule({ locateFile: (f) => path.join(wasmDir, f) });
      console.log('[CadRenderer] LibreDWG WebAssembly initialized');
      return LibreDwg.createByWasmInstance(wasm);
    })();
  }
  return libredwgPromise;
}

// ---------- geometry helpers ----------
const IDENTITY = [1, 0, 0, 1, 0, 0]; // [a, b, c, d, e, f] 2D affine

function multiply(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5]
  ];
}

function insertMatrix(e, blk) {
  const pos = e.position || { x: 0, y: 0 };
  const sx = e.xScale ?? 1;
  const sy = e.yScale ?? 1;
  const r = ((e.rotation || 0) * Math.PI) / 180;
  const base = blk.position || { x: 0, y: 0 };
  const cos = Math.cos(r), sin = Math.sin(r);
  // T(pos) * R(r) * S(sx,sy) * T(-base)
  const rs = [cos * sx, sin * sx, -sin * sy, cos * sy, 0, 0];
  const m = [rs[0], rs[1], rs[2], rs[3], pos.x, pos.y];
  return multiply(m, [1, 0, 0, 1, -base.x, -base.y]);
}

function applyPt(m, x, y) {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

function stripMText(s) {
  return String(s)
    .replace(/\\P/g, ' ')
    .replace(/\\[A-Za-z][^;\\]*;/g, '')
    .replace(/[{}]/g, '')
    .replace(/\\~/g, ' ');
}

const ACI_BASIC = {
  1: '#FF0000', 2: '#FFFF00', 3: '#00FF00', 4: '#00FFFF', 5: '#0000FF', 6: '#FF00FF',
  8: '#808080', 9: '#C0C0C0'
};

// ---------- model ----------
class CadModel {
  constructor(name, parsed) {
    this.name = name;
    this.entities = parsed.entities || [];
    this.blocks = parsed.blocks || {};
    this.layers = parsed.tables?.layer?.layers || {};
    this.totalCount = this.entities.length;
    this.computeBounds();
  }

  computeBounds() {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let cur = null; // bbox of the top-level entity being visited (used for viewport culling)
    const add = (p) => {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
      if (p.x < cur[0]) cur[0] = p.x;
      if (p.y < cur[1]) cur[1] = p.y;
      if (p.x > cur[2]) cur[2] = p.x;
      if (p.y > cur[3]) cur[3] = p.y;
    };

    const visit = (e, m, depth) => {
      if (!e || depth > 8) return;
      const layer = this.layers[e.layer];
      if (layer && layer.visible === false) return;
      switch (e.type) {
        case 'LINE':
        case 'LWPOLYLINE':
        case 'POLYLINE':
          (e.vertices || []).forEach((v) => add(applyPt(m, v.x, v.y)));
          break;
        case 'CIRCLE':
        case 'ARC': {
          const r = e.radius || 0;
          [[-r, -r], [r, r], [-r, r], [r, -r]].forEach(([dx, dy]) => add(applyPt(m, e.center.x + dx, e.center.y + dy)));
          break;
        }
        case 'ELLIPSE': {
          const r = Math.hypot(e.majorAxisEndPoint?.x || 0, e.majorAxisEndPoint?.y || 0);
          [[-r, -r], [r, r]].forEach(([dx, dy]) => add(applyPt(m, e.center.x + dx, e.center.y + dy)));
          break;
        }
        case 'SPLINE':
          (e.controlPoints || e.fitPoints || []).forEach((v) => add(applyPt(m, v.x, v.y)));
          break;
        case 'TEXT':
        case 'MTEXT': {
          const p = e.startPoint || e.position;
          if (p) {
            const h = e.textHeight || e.height || 2.5;
            const len = Math.min(String(e.text || '').length, 200) * h * 0.7;
            add(applyPt(m, p.x, p.y));
            add(applyPt(m, p.x + len, p.y + h));
            add(applyPt(m, p.x, p.y - h)); // MTEXT grows downward
          }
          break;
        }
        case 'INSERT': {
          const blk = this.blocks[e.name];
          if (blk?.entities) {
            const bm = multiply(m, insertMatrix(e, blk));
            blk.entities.forEach((be) => visit(be, bm, depth + 1));
          }
          break;
        }
      }
    };

    this.entities.forEach((e) => {
      cur = [Infinity, Infinity, -Infinity, -Infinity];
      visit(e, IDENTITY, 0);
      e.__bbox = cur;
    });
    if (!Number.isFinite(minX)) { minX = -100; minY = -100; maxX = 100; maxY = 100; }

    this.bounds = { minX, minY, maxX, maxY };
    this.width = Math.max(maxX - minX, 1e-6);
    this.height = Math.max(maxY - minY, 1e-6);
    this.center = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  }
}

// ---------- renderer ----------
class CadRenderer {
  constructor() {
    this.cache = new Map(); // absolute path -> CadModel
  }

  async loadCadFile(filePath) {
    const abs = path.resolve(filePath);
    if (this.cache.has(abs)) return this.cache.get(abs);

    const ext = path.extname(abs).toLowerCase();
    const name = path.basename(abs);
    let dxfText;

    const t0 = performance.now();
    if (ext === '.dxf') {
      dxfText = fs.readFileSync(abs, 'utf-8');
    } else if (ext === '.dwg') {
      const libredwg = await getLibreDwg();
      const bytes = libredwg.dwg_write_dxf(fs.readFileSync(abs));
      if (!bytes) throw new Error(`LibreDWG failed to convert ${name}`);
      dxfText = Buffer.from(bytes).toString('utf-8');
    } else {
      throw new Error(`Unsupported CAD format: ${ext} (only .dwg and .dxf)`);
    }

    const parsed = new DxfParser().parseSync(dxfText);
    const model = new CadModel(name, parsed);
    console.log(`[CadRenderer] Loaded ${name}: ${model.totalCount} entities in ${Math.round(performance.now() - t0)} ms`);
    this.cache.set(abs, model);
    return model;
  }

  render(model, options = {}) {
    const {
      width = 1280, height = 720, zoom = 1, panX = 0, panY = 0, rotation = 0,
      theme = 'dark', showGrid = true, format = 'image/jpeg', quality = 0.9
    } = options;

    const t0 = performance.now();
    const isDark = theme === 'dark';
    const fg = isDark ? '#FFFFFF' : '#000000';
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = isDark ? '#14171d' : '#f8f9fa';
    ctx.fillRect(0, 0, width, height);

    // Grid (screen space, follows pan)
    if (showGrid) {
      const g = 25;
      ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.06)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = ((width / 2 + panX) % g + g) % g; x < width; x += g) { ctx.moveTo(x, 0); ctx.lineTo(x, height); }
      for (let y = ((height / 2 + panY) % g + g) % g; y < height; y += g) { ctx.moveTo(0, y); ctx.lineTo(width, y); }
      ctx.stroke();
    }

    // Camera: screen center + pan -> rotate -> scale (flip Y) -> model center at origin
    const pad = 30;
    const fit = Math.min((width - pad * 2) / model.width, (height - pad * 2) / model.height);
    const scale = fit * zoom;

    ctx.save();
    ctx.translate(width / 2 + panX, height / 2 + panY);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(scale, -scale);
    ctx.translate(-model.center.x, -model.center.y);
    ctx.lineWidth = 1 / scale; // hairline: 1 screen pixel at any zoom
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const resolveColor = (e, inherited) => {
      let idx = e.colorIndex;
      let rgb = e.color;
      if (idx === 0) return inherited || fg; // BYBLOCK
      if (idx === undefined || idx === 256) { // BYLAYER
        const layer = model.layers[e.layer];
        idx = layer?.colorIndex;
        rgb = layer?.color;
      }
      if (idx === undefined || idx === 7 || idx === 255) return fg;
      if (typeof rgb === 'number') return '#' + rgb.toString(16).padStart(6, '0');
      return ACI_BASIC[idx] || fg;
    };

    const draw = (e, inherited, depth) => {
      if (!e || depth > 8) return;
      const layer = model.layers[e.layer];
      if (layer && layer.visible === false) return;
      const color = resolveColor(e, inherited);
      ctx.strokeStyle = color;

      switch (e.type) {
        case 'LINE':
        case 'LWPOLYLINE':
        case 'POLYLINE': {
          const v = e.vertices;
          if (!v || v.length < 2) break;
          ctx.beginPath();
          ctx.moveTo(v[0].x, v[0].y);
          for (let i = 1; i < v.length; i++) ctx.lineTo(v[i].x, v[i].y);
          if (e.shape || e.closed) ctx.closePath();
          ctx.stroke();
          break;
        }
        case 'CIRCLE':
          ctx.beginPath();
          ctx.arc(e.center.x, e.center.y, e.radius, 0, Math.PI * 2);
          ctx.stroke();
          break;
        case 'ARC':
          ctx.beginPath();
          ctx.arc(e.center.x, e.center.y, e.radius, e.startAngle || 0, e.endAngle ?? Math.PI * 2);
          ctx.stroke();
          break;
        case 'ELLIPSE': {
          const mj = e.majorAxisEndPoint || { x: 1, y: 0 };
          const rx = Math.hypot(mj.x, mj.y);
          ctx.beginPath();
          ctx.ellipse(e.center.x, e.center.y, rx, rx * (e.axisRatio || 1), Math.atan2(mj.y, mj.x),
            e.startAngle || 0, e.endAngle ?? Math.PI * 2);
          ctx.stroke();
          break;
        }
        case 'SPLINE': {
          const pts = e.fitPoints?.length > 1 ? e.fitPoints : e.controlPoints;
          if (!pts || pts.length < 2) break;
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
          ctx.stroke();
          break;
        }
        case 'TEXT':
        case 'MTEXT': {
          const p = e.startPoint || e.position;
          const h = e.textHeight || e.height || 2.5;
          if (!p || !e.text || h * scale < 2) break; // skip unreadable text (perf)
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(((e.rotation || 0) * Math.PI) / 180);
          ctx.scale(1, -1); // undo Y-flip so text is upright
          ctx.fillStyle = color;
          ctx.font = `${h}px sans-serif`;
          ctx.textBaseline = e.type === 'MTEXT' ? 'top' : 'alphabetic';
          ctx.fillText(e.type === 'MTEXT' ? stripMText(e.text) : e.text, 0, 0);
          ctx.restore();
          break;
        }
        case 'INSERT': {
          const blk = model.blocks[e.name];
          if (!blk?.entities) break;
          const m = insertMatrix(e, blk);
          ctx.save();
          ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
          const s = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
          const prevLw = ctx.lineWidth;
          ctx.lineWidth = prevLw / s;
          blk.entities.forEach((be) => draw(be, color, depth + 1));
          ctx.lineWidth = prevLw;
          ctx.restore();
          break;
        }
      }
    };

    // Visible world rectangle (inverse of camera transform applied to screen corners)
    const rad = (rotation * Math.PI) / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    let vx0 = Infinity, vy0 = Infinity, vx1 = -Infinity, vy1 = -Infinity;
    for (const [sx, sy] of [[0, 0], [width, 0], [0, height], [width, height]]) {
      const dx = sx - (width / 2 + panX), dy = sy - (height / 2 + panY);
      const rx = (dx * cos + dy * sin) / scale;      // undo rotation, then scale
      const ry = -(-dx * sin + dy * cos) / scale;    // undo Y-flip
      const wx = rx + model.center.x, wy = ry + model.center.y;
      vx0 = Math.min(vx0, wx); vx1 = Math.max(vx1, wx);
      vy0 = Math.min(vy0, wy); vy1 = Math.max(vy1, wy);
    }

    let drawn = 0;
    const minPx = 0.75 / scale; // entities smaller than ~1 screen pixel are skipped (level of detail)
    for (const e of model.entities) {
      const b = e.__bbox;
      if (b && Number.isFinite(b[0])) {
        if (b[2] < vx0 || b[0] > vx1 || b[3] < vy0 || b[1] > vy1) continue; // off-screen
        if (b[2] - b[0] < minPx && b[3] - b[1] < minPx) continue;          // sub-pixel
      }
      draw(e, fg, 0);
      drawn++;
    }
    ctx.restore();

    // Compass (top-right) shows current view rotation
    ctx.save();
    ctx.translate(width - 40, 40);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.strokeStyle = fg; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(0, 0, 18, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#ff334b';
    ctx.beginPath(); ctx.moveTo(0, -16); ctx.lineTo(5, 0); ctx.lineTo(-5, 0); ctx.closePath(); ctx.fill();
    ctx.restore();

    const buffer = format === 'image/png'
      ? canvas.toBuffer('image/png')
      : canvas.toBuffer('image/jpeg', Math.round(Math.min(Math.max(quality, 0.5), 1) * 100));

    return { buffer, drawn, renderTimeMs: Math.round((performance.now() - t0) * 10) / 10 };
  }
}

module.exports = { CadModel, CadRenderer };
