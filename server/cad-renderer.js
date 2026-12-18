const fs = require('fs');
const path = require('path');
const DxfParser = require('dxf-parser');
const { createCanvas } = require('@napi-rs/canvas');
const { extractAcisSolids } = require('./acis-parser');

/**
 * Server-side CAD renderer (2D + 3D).
 *  - DXF: parsed directly with dxf-parser + ACIS SAT parser for 3DSOLID/BODY/REGION
 *  - DWG: converted to DXF in-memory with LibreDWG (WebAssembly), then parsed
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

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// ---------- DXF layout & viewport extraction ----------

/**
 * Extract Paper Space layouts, BLOCK_RECORD mappings, and VIEWPORT entities from raw DXF text.
 * dxf-parser skips LAYOUT objects and VIEWPORT entities, so we scan the raw group-code pairs.
 */
function extractLayoutsAndViewports(dxfText) {
  const lines = dxfText.split(/\r?\n/);
  const blockRecords = new Map(); // handle -> { name, layoutHandle }
  const rawLayouts = [];
  const viewports = [];

  for (let i = 0; i < lines.length - 1; i += 2) {
    const code = lines[i].trim();
    const val = lines[i + 1].trim();
    if (code !== '0') continue;

    if (val === 'BLOCK_RECORD') {
      let handle = '', name = '', layoutHandle = '';
      for (let j = i + 2; j < lines.length - 1; j += 2) {
        const c = lines[j].trim(), v = lines[j + 1].trim();
        if (c === '0') { i = j - 2; break; }
        if (c === '5') handle = v;
        else if (c === '2') name = v;
        else if (c === '340') layoutHandle = v;
      }
      if (handle) blockRecords.set(handle.toUpperCase(), { name, layoutHandle: layoutHandle.toUpperCase() });
    } else if (val === 'LAYOUT') {
      const lay = { name: '', btrHandle: '', tabOrder: 0, minX: NaN, minY: NaN, maxX: NaN, maxY: NaN };
      let inAcDbLayout = false;
      for (let j = i + 2; j < lines.length - 1; j += 2) {
        const c = lines[j].trim(), v = lines[j + 1].trim();
        if (c === '0') { i = j - 2; break; }
        if (c === '100' && v === 'AcDbLayout') inAcDbLayout = true;
        else if (inAcDbLayout) {
          if (c === '1') lay.name = v;
          else if (c === '71') lay.tabOrder = parseInt(v, 10) || 0;
          else if (c === '330') lay.btrHandle = v.toUpperCase();
          else if (c === '10') lay.minX = parseFloat(v);
          else if (c === '20') lay.minY = parseFloat(v);
          else if (c === '11') lay.maxX = parseFloat(v);
          else if (c === '21') lay.maxY = parseFloat(v);
        } else if (c === '330' && !lay.btrHandle) {
          lay.btrHandle = v.toUpperCase();
        }
      }
      if (lay.name) rawLayouts.push(lay);
    } else if (val === 'VIEWPORT') {
      const vp = {
        ownerHandle: '', id: 0, status: 1,
        cx: 0, cy: 0, w: 0, h: 0,
        viewCenterX: 0, viewCenterY: 0,
        targetX: 0, targetY: 0, targetZ: 0,
        dirX: 0, dirY: 0, dirZ: 1,
        viewHeight: 0, twistAngle: 0
      };
      for (let j = i + 2; j < lines.length - 1; j += 2) {
        const c = lines[j].trim(), v = lines[j + 1].trim();
        if (c === '0') { i = j - 2; break; }
        if (c === '330') vp.ownerHandle = v.toUpperCase();
        else if (c === '69') vp.id = parseInt(v, 10) || 0;
        else if (c === '68') vp.status = parseInt(v, 10);
        else if (c === '10') vp.cx = parseFloat(v) || 0;
        else if (c === '20') vp.cy = parseFloat(v) || 0;
        else if (c === '40') vp.w = parseFloat(v) || 0;
        else if (c === '41') vp.h = parseFloat(v) || 0;
        else if (c === '12') vp.viewCenterX = parseFloat(v) || 0;
        else if (c === '22') vp.viewCenterY = parseFloat(v) || 0;
        else if (c === '17') vp.targetX = parseFloat(v) || 0;
        else if (c === '27') vp.targetY = parseFloat(v) || 0;
        else if (c === '37') vp.targetZ = parseFloat(v) || 0;
        else if (c === '16') vp.dirX = parseFloat(v) || 0;
        else if (c === '26') vp.dirY = parseFloat(v) || 0;
        else if (c === '36') vp.dirZ = parseFloat(v) || 0;
        else if (c === '45') vp.viewHeight = parseFloat(v) || 0;
        else if (c === '51') vp.twistAngle = parseFloat(v) || 0;
      }
      // id === 1 is the Paper Space itself; id >= 2 are model-space viewports on the sheet
      if (vp.id >= 2 && vp.status > 0 && vp.w > 0 && vp.h > 0 && vp.viewHeight > 0) {
        viewports.push(vp);
      }
    }
  }

  return { blockRecords, rawLayouts, viewports };
}

// ---------- model ----------
class CadModel {
  constructor(name, parsed, solids = [], layoutData = null) {
    this.name = name;
    const allEntities = parsed.entities || [];
    this.entities = allEntities.filter((e) => !e.inPaperSpace);
    this.paperEntities = allEntities.filter((e) => e.inPaperSpace);
    this.blocks = parsed.blocks || {};
    this.layers = parsed.tables?.layer?.layers || {};
    this.solids = solids;

    // Also collect any 3DFACE entities from dxf-parser into a synthetic solid
    const dxf3dFaces = [];
    const dxf3dEdges = [];
    for (const e of this.entities) {
      if (e.type === '3DFACE' && Array.isArray(e.vertices) && e.vertices.length >= 3) {
        const ring = e.vertices.map((v) => [v.x || 0, v.y || 0, v.z || 0]);
        // Remove duplicate 4th vertex if triangle
        if (ring.length === 4) {
          const a = ring[2], b = ring[3];
          if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-6) ring.pop();
        }
        if (ring.length >= 3) {
          const u = [ring[1][0] - ring[0][0], ring[1][1] - ring[0][1], ring[1][2] - ring[0][2]];
          const v = [ring[2][0] - ring[0][0], ring[2][1] - ring[0][1], ring[2][2] - ring[0][2]];
          const nx = u[1] * v[2] - u[2] * v[1];
          const ny = u[2] * v[0] - u[0] * v[2];
          const nz = u[0] * v[1] - u[1] * v[0];
          const nLen = Math.hypot(nx, ny, nz) || 1;
          dxf3dFaces.push({ rings: [ring], normal: [nx / nLen, ny / nLen, nz / nLen] });
          for (let i = 0; i < ring.length; i++) {
            dxf3dEdges.push([ring[i], ring[(i + 1) % ring.length]]);
          }
        }
      }
    }
    if (dxf3dFaces.length > 0) {
      this.solids.push({ type: '3DFACE', layer: '0', faces: dxf3dFaces, edges: dxf3dEdges });
    }

    this.solidCount = this.solids.length;
    this.faceCount = this.solids.reduce((sum, s) => sum + s.faces.length, 0);
    this.edgeCount = this.solids.reduce((sum, s) => sum + s.edges.length, 0);
    this.totalCount = this.entities.length + this.faceCount;

    this.computeBounds();
    this.buildLayouts(layoutData);
    this.buildLayerDetails();
  }

  buildLayerDetails() {
    const counts = new Map();
    const countEntity = (e, depth = 0) => {
      if (!e || depth > 4) return;
      const l = e.layer || '0';
      counts.set(l, (counts.get(l) || 0) + 1);
      if (e.type === 'INSERT') {
        const blk = this.blocks[e.name];
        if (blk?.entities) blk.entities.forEach((be) => countEntity(be, depth + 1));
      }
    };
    this.entities.forEach((e) => countEntity(e));
    this.paperEntities.forEach((e) => countEntity(e));
    this.solids.forEach((s) => {
      const l = s.layer || '0';
      counts.set(l, (counts.get(l) || 0) + (s.faces?.length || 1));
    });

    const allNames = new Set([...Object.keys(this.layers), ...counts.keys()]);
    this.layerDetails = Array.from(allNames)
      .map((name) => {
        const l = this.layers[name];
        let color = '#cccccc';
        if (l) {
          if (typeof l.color === 'number') color = '#' + l.color.toString(16).padStart(6, '0');
          else if (l.colorIndex !== undefined && ACI_BASIC[l.colorIndex]) color = ACI_BASIC[l.colorIndex];
        }
        return {
          name,
          color,
          visible: l ? l.visible !== false : true,
          entityCount: counts.get(name) || 0
        };
      })
      .sort((a, b) => {
        if (a.name === '0') return -1;
        if (b.name === '0') return 1;
        return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      });
  }

  computeEntitySetBounds(entities, viewports = []) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const add = (p) => {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    };
    const visit = (e, m, depth) => {
      if (!e || depth > 8) return;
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
    entities.forEach((e) => visit(e, IDENTITY, 0));
    for (const vp of viewports) {
      add({ x: vp.cx - vp.w / 2, y: vp.cy - vp.h / 2 });
      add({ x: vp.cx + vp.w / 2, y: vp.cy + vp.h / 2 });
    }
    if (!Number.isFinite(minX)) { minX = 0; minY = 0; maxX = 100; maxY = 100; }
    return {
      bounds: { minX, minY, maxX, maxY },
      width: Math.max(maxX - minX, 1e-6),
      height: Math.max(maxY - minY, 1e-6),
      center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2 }
    };
  }

  buildLayouts(layoutData) {
    this.layoutMap = new Map();
    const modelLayout = {
      name: 'Model',
      type: 'model',
      tabOrder: 0,
      entities: this.entities,
      viewports: [],
      bounds: this.bounds,
      width: this.width,
      height: this.height,
      center: this.center
    };
    this.layoutMap.set('Model', modelLayout);

    if (layoutData) {
      const { blockRecords, rawLayouts, viewports } = layoutData;
      // Case-insensitive lookup for blocks
      const blockByLower = new Map();
      for (const [k, v] of Object.entries(this.blocks)) blockByLower.set(k.toLowerCase(), v);

      const paperLayouts = rawLayouts
        .filter((l) => l.name.toLowerCase() !== 'model')
        .sort((a, b) => a.tabOrder - b.tabOrder);

      for (const rl of paperLayouts) {
        const btr = blockRecords.get(rl.btrHandle);
        const blockName = btr?.name || '';
        const isPrimaryPaper = blockName.toLowerCase() === '*paper_space';
        const blk = blockName ? blockByLower.get(blockName.toLowerCase()) : null;

        const ents = [];
        if (isPrimaryPaper && this.paperEntities.length > 0) ents.push(...this.paperEntities);
        if (blk?.entities?.length) ents.push(...blk.entities);

        const layVps = viewports.filter((vp) => vp.ownerHandle === rl.btrHandle || (isPrimaryPaper && !vp.ownerHandle));

        // Skip completely empty paper space layouts unless they have entities or viewports
        if (ents.length === 0 && layVps.length === 0) continue;

        const geom = this.computeEntitySetBounds(ents, layVps);
        this.layoutMap.set(rl.name, {
          name: rl.name,
          type: 'paper',
          tabOrder: rl.tabOrder || 1,
          entities: ents,
          viewports: layVps,
          ...geom
        });
      }
    }

    // Fallback: if paperEntities exist but no LAYOUT object matched them
    if (this.layoutMap.size === 1 && this.paperEntities.length > 0) {
      const geom = this.computeEntitySetBounds(this.paperEntities, []);
      this.layoutMap.set('Layout1', {
        name: 'Layout1',
        type: 'paper',
        tabOrder: 1,
        entities: this.paperEntities,
        viewports: [],
        ...geom
      });
    }

    this.layouts = Array.from(this.layoutMap.values()).map((l) => ({
      name: l.name,
      type: l.type,
      entityCount: l.type === 'model' ? this.totalCount : l.entities.length,
      viewportCount: l.viewports.length
    }));
  }

  computeBounds() {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let cur = null;

    const add3 = (x, y, z = 0) => {
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      if (cur) {
        if (x < cur[0]) cur[0] = x;
        if (y < cur[1]) cur[1] = y;
        if (x > cur[2]) cur[2] = x;
        if (y > cur[3]) cur[3] = y;
      }
    };
    const add = (p, z = 0) => add3(p.x, p.y, z);

    const visit = (e, m, depth) => {
      if (!e || depth > 8) return;
      const layer = this.layers[e.layer];
      if (layer && layer.visible === false) return;
      switch (e.type) {
        case 'LINE':
        case 'LWPOLYLINE':
        case 'POLYLINE':
          (e.vertices || []).forEach((v) => add(applyPt(m, v.x, v.y), v.z || 0));
          break;
        case 'CIRCLE':
        case 'ARC': {
          const r = e.radius || 0;
          const z = e.center?.z || 0;
          [[-r, -r], [r, r], [-r, r], [r, -r]].forEach(([dx, dy]) => add(applyPt(m, e.center.x + dx, e.center.y + dy), z));
          break;
        }
        case 'ELLIPSE': {
          const r = Math.hypot(e.majorAxisEndPoint?.x || 0, e.majorAxisEndPoint?.y || 0);
          const z = e.center?.z || 0;
          [[-r, -r], [r, r]].forEach(([dx, dy]) => add(applyPt(m, e.center.x + dx, e.center.y + dy), z));
          break;
        }
        case 'SPLINE':
          (e.controlPoints || e.fitPoints || []).forEach((v) => add(applyPt(m, v.x, v.y), v.z || 0));
          break;
        case 'TEXT':
        case 'MTEXT': {
          const p = e.startPoint || e.position;
          if (p) {
            const h = e.textHeight || e.height || 2.5;
            const len = Math.min(String(e.text || '').length, 200) * h * 0.7;
            add(applyPt(m, p.x, p.y), p.z || 0);
            add(applyPt(m, p.x + len, p.y + h), p.z || 0);
            add(applyPt(m, p.x, p.y - h), p.z || 0);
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

    // Include 3D solids in bounds (and track solid-only bounds so stray 2D helpers don't shrink 3D framing)
    cur = null;
    let sMinX = Infinity, sMinY = Infinity, sMinZ = Infinity;
    let sMaxX = -Infinity, sMaxY = -Infinity, sMaxZ = -Infinity;
    const addSolid = (x, y, z) => {
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
      add3(x, y, z);
      if (x < sMinX) sMinX = x; if (x > sMaxX) sMaxX = x;
      if (y < sMinY) sMinY = y; if (y > sMaxY) sMaxY = y;
      if (z < sMinZ) sMinZ = z; if (z > sMaxZ) sMaxZ = z;
    };
    for (const s of this.solids) {
      const layer = this.layers[s.layer];
      if (layer && layer.visible === false) continue;
      for (const f of s.faces) {
        for (const ring of f.rings) {
          for (const p of ring) addSolid(p[0], p[1], p[2]);
        }
      }
      for (const ed of s.edges) {
        for (const p of ed) addSolid(p[0], p[1], p[2]);
      }
    }

    if (!Number.isFinite(minX)) {
      minX = -100; minY = -100; minZ = 0;
      maxX = 100; maxY = 100; maxZ = 0;
    }

    const useSolidBounds = Number.isFinite(sMinX);
    const bMinX = useSolidBounds ? sMinX : minX;
    const bMaxX = useSolidBounds ? sMaxX : maxX;
    const bMinY = useSolidBounds ? sMinY : minY;
    const bMaxY = useSolidBounds ? sMaxY : maxY;
    const bMinZ = useSolidBounds ? sMinZ : minZ;
    const bMaxZ = useSolidBounds ? sMaxZ : maxZ;

    this.bounds = { minX, minY, maxX, maxY };
    this.bounds3D = { minX: bMinX, minY: bMinY, minZ: bMinZ, maxX: bMaxX, maxY: bMaxY, maxZ: bMaxZ };
    this.width = Math.max(maxX - minX, 1e-6);
    this.height = Math.max(maxY - minY, 1e-6);
    this.depth = Math.max(bMaxZ - bMinZ, 0);
    this.center = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
    this.center3D = { x: (bMinX + bMaxX) / 2, y: (bMinY + bMaxY) / 2, z: (bMinZ + bMaxZ) / 2 };
    this.radius3D = Math.max(Math.hypot(bMaxX - bMinX, bMaxY - bMinY, bMaxZ - bMinZ) / 2, 1e-6);
    this.is3D = this.faceCount > 0 || this.edgeCount > 0 || this.depth > 1e-3;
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
    const solids = extractAcisSolids(dxfText);
    const layoutData = extractLayoutsAndViewports(dxfText);
    const model = new CadModel(name, parsed, solids, layoutData);
    console.log(
      `[CadRenderer] Loaded ${name}: ${model.totalCount} entities, ${model.layouts.length} layouts, ${model.layerDetails.length} layers` +
      (model.is3D ? ` (${model.solidCount} 3D solids, ${model.faceCount} faces)` : '') +
      ` in ${Math.round(performance.now() - t0)} ms`
    );
    this.cache.set(abs, model);
    return model;
  }

  isLayerVisible(model, layerName, layerFilter) {
    const name = layerName || '0';
    if (layerFilter) {
      if (layerFilter.visible) return layerFilter.visible.has(name);
      if (layerFilter.hidden && layerFilter.hidden.has(name)) return false;
      return true;
    }
    const layer = model.layers[name];
    return !layer || layer.visible !== false;
  }

  render(model, options = {}) {
    const {
      width = 1280, height = 720, zoom = 1, panX = 0, panY = 0, rotation = 0, pitch = 0,
      theme = 'dark', showGrid = true, renderMode = 'shaded', format = 'image/jpeg', quality = 0.9,
      layout = 'Model', layerFilter = null
    } = options;

    const lay = model.layoutMap.get(layout) || model.layoutMap.get('Model');
    if (lay && lay.type === 'paper') {
      return this.renderPaperSheet(model, lay, { width, height, zoom, panX, panY, rotation, theme, showGrid, format, quality, layerFilter });
    }

    const use3D = model.is3D || Math.abs(pitch) > 0.01;
    if (use3D) {
      return this.render3D(model, { width, height, zoom, panX, panY, rotation, pitch, theme, showGrid, renderMode, format, quality, layerFilter });
    }
    return this.render2D(model, { width, height, zoom, panX, panY, rotation, theme, showGrid, format, quality, layerFilter });
  }

  resolveColor(model, e, inherited, fg) {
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
  }

  drawGrid(ctx, width, height, panX, panY, isDark) {
    const g = 25;
    ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = ((width / 2 + panX) % g + g) % g; x < width; x += g) { ctx.moveTo(x, 0); ctx.lineTo(x, height); }
    for (let y = ((height / 2 + panY) % g + g) % g; y < height; y += g) { ctx.moveTo(0, y); ctx.lineTo(width, y); }
    ctx.stroke();
  }

  render3D(model, options) {
    const { width, height, zoom, panX, panY, rotation, pitch, theme, showGrid, renderMode, format, quality, layerFilter } = options;
    const t0 = performance.now();
    const isDark = theme === 'dark';
    const fg = isDark ? '#FFFFFF' : '#000000';
    const defaultSolidHex = isDark ? '#6f9fd8' : '#5b86ba';

    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = isDark ? '#14171d' : '#f8f9fa';
    ctx.fillRect(0, 0, width, height);
    if (showGrid) this.drawGrid(ctx, width, height, panX, panY, isDark);

    // 3D orthographic camera: yaw around Z, then pitch around X
    const yawRad = (rotation * Math.PI) / 180;
    const pitchRad = (pitch * Math.PI) / 180;
    const cy = Math.cos(yawRad), sy = Math.sin(yawRad);
    const cp = Math.cos(pitchRad), sp = Math.sin(pitchRad);

    const pad = 40;
    const fit = Math.min(width - pad * 2, height - pad * 2) / (model.radius3D * 2);
    const scale = fit * zoom;
    const cxScreen = width / 2 + panX;
    const cyScreen = height / 2 + panY;
    const mc = model.center3D;

    const project = (x, y, z) => {
      const dx = x - mc.x, dy = y - mc.y, dz = z - mc.z;
      const x1 = dx * cy - dy * sy;
      const y1 = dx * sy + dy * cy;
      const vx = x1;
      const vy = y1 * cp + dz * sp;
      const vz = -y1 * sp + dz * cp;
      return [cxScreen + vx * scale, cyScreen - vy * scale, vz];
    };

    const projectNormal = (nx, ny, nz) => {
      const x1 = nx * cy - ny * sy;
      const y1 = nx * sy + ny * cy;
      return [x1, y1 * cp + nz * sp, -y1 * sp + nz * cp];
    };

    let drawn = 0;

    // 1. Draw any 2D/3D wireframe entities (LINE, POLYLINE, LWPOLYLINE, CIRCLE, ARC, SPLINE)
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 1;
    const drawEntity3D = (e, m, inherited, depth) => {
      if (!e || depth > 6) return;
      if (!this.isLayerVisible(model, e.layer, layerFilter)) return;
      const color = this.resolveColor(model, e, inherited, fg);
      ctx.strokeStyle = color;

      switch (e.type) {
        case 'LINE':
        case 'LWPOLYLINE':
        case 'POLYLINE': {
          const v = e.vertices;
          if (!v || v.length < 2) break;
          ctx.beginPath();
          for (let i = 0; i < v.length; i++) {
            const p2 = applyPt(m, v[i].x, v[i].y);
            const [sx, sy] = project(p2.x, p2.y, v[i].z || 0);
            if (i === 0) ctx.moveTo(sx, sy);
            else ctx.lineTo(sx, sy);
          }
          if (e.shape || e.closed) ctx.closePath();
          ctx.stroke();
          drawn++;
          break;
        }
        case 'CIRCLE':
        case 'ARC': {
          const start = e.type === 'ARC' ? (e.startAngle || 0) : 0;
          let end = e.type === 'ARC' ? (e.endAngle ?? Math.PI * 2) : Math.PI * 2;
          if (end <= start) end += Math.PI * 2;
          const steps = 32;
          const z = e.center?.z || 0;
          ctx.beginPath();
          for (let i = 0; i <= steps; i++) {
            const a = start + ((end - start) * i) / steps;
            const p2 = applyPt(m, e.center.x + e.radius * Math.cos(a), e.center.y + e.radius * Math.sin(a));
            const [sx, sy] = project(p2.x, p2.y, z);
            if (i === 0) ctx.moveTo(sx, sy);
            else ctx.lineTo(sx, sy);
          }
          ctx.stroke();
          drawn++;
          break;
        }
        case 'SPLINE': {
          const pts = e.fitPoints?.length > 1 ? e.fitPoints : e.controlPoints;
          if (!pts || pts.length < 2) break;
          ctx.beginPath();
          for (let i = 0; i < pts.length; i++) {
            const p2 = applyPt(m, pts[i].x, pts[i].y);
            const [sx, sy] = project(p2.x, p2.y, pts[i].z || 0);
            if (i === 0) ctx.moveTo(sx, sy);
            else ctx.lineTo(sx, sy);
          }
          ctx.stroke();
          drawn++;
          break;
        }
        case 'INSERT': {
          const blk = model.blocks[e.name];
          if (!blk?.entities) break;
          const bm = multiply(m, insertMatrix(e, blk));
          blk.entities.forEach((be) => drawEntity3D(be, bm, color, depth + 1));
          break;
        }
      }
    };

    for (const e of model.entities) {
      drawEntity3D(e, IDENTITY, fg, 0);
    }

    // 2. Render 3D solids (shaded faces with painter's algorithm, or crisp wireframe)
    if (renderMode === 'wireframe') {
      ctx.lineWidth = 1.1;
      for (const s of model.solids) {
        if (!this.isLayerVisible(model, s.layer, layerFilter)) continue;
        const rawColor = this.resolveColor(model, s, fg, fg);
        ctx.strokeStyle = rawColor === fg ? (isDark ? '#7cc4ff' : '#1d4ed8') : rawColor;
        ctx.beginPath();
        for (const ed of s.edges) {
          if (ed.length < 2) continue;
          for (let i = 0; i < ed.length; i++) {
            const [sx, sy] = project(ed[i][0], ed[i][1], ed[i][2]);
            if (i === 0) ctx.moveTo(sx, sy);
            else ctx.lineTo(sx, sy);
          }
          drawn++;
        }
        ctx.stroke();
      }
    } else {
      // Shaded + edge outlines
      // Key light from upper-left-front, fill light from right
      const l1 = [0.35, 0.55, 0.76];
      const l2 = [-0.5, -0.2, 0.4];
      const projectedFaces = [];

      for (const s of model.solids) {
        if (!this.isLayerVisible(model, s.layer, layerFilter)) continue;
        const resolved = this.resolveColor(model, s, defaultSolidHex, defaultSolidHex);
        const baseRgb = hexToRgb(resolved === '#FFFFFF' || resolved === '#000000' ? defaultSolidHex : resolved);

        for (const f of s.faces) {
          let sumZ = 0;
          let count = 0;
          const screenRings = [];
          for (const ring of f.rings) {
            const sr = [];
            for (const p of ring) {
              const pr = project(p[0], p[1], p[2]);
              sr.push(pr);
              sumZ += pr[2];
              count++;
            }
            screenRings.push(sr);
          }
          if (count === 0) continue;

          const [vnx, vny, vnz] = projectNormal(f.normal[0], f.normal[1], f.normal[2]);
          const d1 = Math.abs(vnx * l1[0] + vny * l1[1] + vnz * l1[2]);
          const d2 = Math.max(0, vnx * l2[0] + vny * l2[1] + vnz * l2[2]);
          const shade = Math.min(1.18, 0.34 + 0.62 * d1 + 0.18 * d2);

          const r = Math.min(255, Math.round(baseRgb[0] * shade));
          const g = Math.min(255, Math.round(baseRgb[1] * shade));
          const b = Math.min(255, Math.round(baseRgb[2] * shade));

          projectedFaces.push({
            avgZ: sumZ / count,
            screenRings,
            fill: `rgb(${r},${g},${b})`
          });
        }
      }

      // Painter's algorithm: farthest first (smallest vz -> largest vz)
      projectedFaces.sort((a, b) => a.avgZ - b.avgZ);

      ctx.strokeStyle = isDark ? 'rgba(12, 18, 28, 0.65)' : 'rgba(15, 23, 42, 0.45)';
      ctx.lineWidth = 0.85;
      for (const pf of projectedFaces) {
        ctx.beginPath();
        for (const sr of pf.screenRings) {
          ctx.moveTo(sr[0][0], sr[0][1]);
          for (let i = 1; i < sr.length; i++) ctx.lineTo(sr[i][0], sr[i][1]);
          ctx.closePath();
        }
        ctx.fillStyle = pf.fill;
        ctx.fill('evenodd');
        ctx.stroke();
        drawn++;
      }
    }

    // 3D XYZ Axes Gizmo (top-right)
    const gx = width - 48, gy = 48, gLen = 24;
    const axes = [
      { label: 'X', vec: [1, 0, 0], color: '#ef4444' },
      { label: 'Y', vec: [0, 1, 0], color: '#22c55e' },
      { label: 'Z', vec: [0, 0, 1], color: '#3b82f6' }
    ].map((a) => {
      const [vx, vy, vz] = projectNormal(a.vec[0], a.vec[1], a.vec[2]);
      return { ...a, ex: gx + vx * gLen, ey: gy - vy * gLen, vz };
    }).sort((a, b) => a.vz - b.vz);

    ctx.save();
    ctx.fillStyle = isDark ? 'rgba(20, 23, 29, 0.7)' : 'rgba(248, 249, 250, 0.8)';
    ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(gx, gy, 34, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.font = 'bold 10px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const a of axes) {
      ctx.strokeStyle = a.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(gx, gy);
      ctx.lineTo(a.ex, a.ey);
      ctx.stroke();
      ctx.fillStyle = a.color;
      const lx = gx + (a.ex - gx) * 1.25;
      const ly = gy + (a.ey - gy) * 1.25;
      ctx.fillText(a.label, lx, ly);
    }
    ctx.restore();

    const buffer = format === 'image/png'
      ? canvas.toBuffer('image/png')
      : canvas.toBuffer('image/jpeg', Math.round(Math.min(Math.max(quality, 0.5), 1) * 100));

    return { buffer, drawn, renderTimeMs: Math.round((performance.now() - t0) * 10) / 10 };
  }

  createDraw2D(ctx, model, fg, scale, layerFilter) {
    const draw = (e, inherited, depth) => {
      if (!e || depth > 8) return;
      if (!this.isLayerVisible(model, e.layer, layerFilter)) return;
      const color = this.resolveColor(model, e, inherited, fg);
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
          if (!p || !e.text || h * scale < 2) break;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(((e.rotation || 0) * Math.PI) / 180);
          ctx.scale(1, -1);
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
    return draw;
  }

  renderPaperSheet(model, layout, options) {
    const { width, height, zoom, panX, panY, rotation, theme, showGrid, format, quality, layerFilter } = options;
    const t0 = performance.now();
    const isDark = theme === 'dark';
    const fg = isDark ? '#FFFFFF' : '#000000';
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = isDark ? '#0f1218' : '#e5e7eb';
    ctx.fillRect(0, 0, width, height);
    if (showGrid) this.drawGrid(ctx, width, height, panX, panY, isDark);

    const pad = 36;
    const fit = Math.min((width - pad * 2) / layout.width, (height - pad * 2) / layout.height);
    const scale = fit * zoom;

    ctx.save();
    ctx.translate(width / 2 + panX, height / 2 + panY);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(scale, -scale);
    ctx.translate(-layout.center.x, -layout.center.y);
    ctx.lineWidth = 1 / scale;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Draw paper sheet backdrop
    const b = layout.bounds;
    const margin = Math.max(layout.width, layout.height) * 0.015;
    ctx.fillStyle = isDark ? '#181c24' : '#ffffff';
    ctx.fillRect(b.minX - margin, b.minY - margin, layout.width + margin * 2, layout.height + margin * 2);
    ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.25)';
    ctx.lineWidth = 1.5 / scale;
    ctx.strokeRect(b.minX - margin, b.minY - margin, layout.width + margin * 2, layout.height + margin * 2);
    ctx.lineWidth = 1 / scale;

    let drawn = 0;

    // 1. Render each Model Space VIEWPORT clipped to its paper-space rectangle
    for (const vp of layout.viewports) {
      const vpScale = vp.h / vp.viewHeight;
      if (!Number.isFinite(vpScale) || vpScale <= 0) continue;

      ctx.save();
      ctx.beginPath();
      ctx.rect(vp.cx - vp.w / 2, vp.cy - vp.h / 2, vp.w, vp.h);
      ctx.clip();

      // Transform Paper Space -> Model Space inside this viewport
      const modelCenterX = vp.targetX + vp.viewCenterX;
      const modelCenterY = vp.targetY + vp.viewCenterY;
      ctx.translate(vp.cx, vp.cy);
      if (vp.twistAngle) ctx.rotate((vp.twistAngle * Math.PI) / 180);
      ctx.scale(vpScale, vpScale);
      ctx.translate(-modelCenterX, -modelCenterY);

      const effScale = scale * vpScale;
      ctx.lineWidth = 1 / effScale;
      const drawModel = this.createDraw2D(ctx, model, fg, effScale, layerFilter);

      // Cull model entities against the viewport's model-space bounding box
      const halfH = vp.viewHeight / 2;
      const halfW = halfH * (vp.w / vp.h);
      const padM = Math.max(halfW, halfH) * 0.15;
      const vx0 = modelCenterX - halfW - padM, vx1 = modelCenterX + halfW + padM;
      const vy0 = modelCenterY - halfH - padM, vy1 = modelCenterY + halfH + padM;
      const minPx = 0.75 / effScale;

      for (const e of model.entities) {
        const eb = e.__bbox;
        if (eb && Number.isFinite(eb[0])) {
          if (eb[2] < vx0 || eb[0] > vx1 || eb[3] < vy0 || eb[1] > vy1) continue;
          if (eb[2] - eb[0] < minPx && eb[3] - eb[1] < minPx) continue;
        }
        drawModel(e, fg, 0);
        drawn++;
      }
      ctx.restore();

      // Subtle viewport frame
      ctx.save();
      ctx.strokeStyle = isDark ? 'rgba(0, 180, 216, 0.28)' : 'rgba(2, 132, 199, 0.32)';
      ctx.lineWidth = 1 / scale;
      ctx.strokeRect(vp.cx - vp.w / 2, vp.cy - vp.h / 2, vp.w, vp.h);
      ctx.restore();
    }

    // 2. Render Paper Space entities (title block, border, annotations, callouts)
    const drawPaper = this.createDraw2D(ctx, model, fg, scale, layerFilter);
    ctx.lineWidth = 1 / scale;
    for (const e of layout.entities) {
      drawPaper(e, fg, 0);
      drawn++;
    }

    ctx.restore();

    const buffer = format === 'image/png'
      ? canvas.toBuffer('image/png')
      : canvas.toBuffer('image/jpeg', Math.round(Math.min(Math.max(quality, 0.5), 1) * 100));

    return { buffer, drawn, renderTimeMs: Math.round((performance.now() - t0) * 10) / 10 };
  }

  render2D(model, options) {
    const { width, height, zoom, panX, panY, rotation, theme, showGrid, format, quality, layerFilter } = options;

    const t0 = performance.now();
    const isDark = theme === 'dark';
    const fg = isDark ? '#FFFFFF' : '#000000';
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = isDark ? '#14171d' : '#f8f9fa';
    ctx.fillRect(0, 0, width, height);
    if (showGrid) this.drawGrid(ctx, width, height, panX, panY, isDark);

    // Camera: screen center + pan -> rotate -> scale (flip Y) -> model center at origin
    const pad = 30;
    const fit = Math.min((width - pad * 2) / model.width, (height - pad * 2) / model.height);
    const scale = fit * zoom;

    ctx.save();
    ctx.translate(width / 2 + panX, height / 2 + panY);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(scale, -scale);
    ctx.translate(-model.center.x, -model.center.y);
    ctx.lineWidth = 1 / scale;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const draw = this.createDraw2D(ctx, model, fg, scale, layerFilter);

    const rad = (rotation * Math.PI) / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    let vx0 = Infinity, vy0 = Infinity, vx1 = -Infinity, vy1 = -Infinity;
    for (const [sx, sy] of [[0, 0], [width, 0], [0, height], [width, height]]) {
      const dx = sx - (width / 2 + panX), dy = sy - (height / 2 + panY);
      const rx = (dx * cos + dy * sin) / scale;
      const ry = -(-dx * sin + dy * cos) / scale;
      const wx = rx + model.center.x, wy = ry + model.center.y;
      vx0 = Math.min(vx0, wx); vx1 = Math.max(vx1, wx);
      vy0 = Math.min(vy0, wy); vy1 = Math.max(vy1, wy);
    }

    let drawn = 0;
    const minPx = 0.75 / scale;
    for (const e of model.entities) {
      const b = e.__bbox;
      if (b && Number.isFinite(b[0])) {
        if (b[2] < vx0 || b[0] > vx1 || b[3] < vy0 || b[1] > vy1) continue;
        if (b[2] - b[0] < minPx && b[3] - b[1] < minPx) continue;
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
