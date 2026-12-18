/**
 * Pure-JS ACIS SAT parser for DXF 3DSOLID / BODY / REGION entities.
 * Decodes DXF-obfuscated SAT records (159 - charCode) and extracts
 * 3D face polygons (with hole loops) and 3D wireframe edges.
 */

function decodeSat(str) {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    // AutoCAD / LibreDWG SAT encoding: '^ ' encodes 'A' (159 - 65 = 94 = '^')
    if (c === 0x5e && i + 1 < str.length && str.charCodeAt(i + 1) === 0x20) {
      out += 'A';
      i++;
    } else if (c > 32 && c < 127) {
      out += String.fromCharCode(159 - c);
    } else {
      out += str[i];
    }
  }
  return out;
}

function parseRef(tok) {
  if (!tok || tok[0] !== '$') return -1;
  const n = parseInt(tok.slice(1), 10);
  return Number.isFinite(n) ? n : -1;
}

function parseTransform(toks) {
  // transform <attrib> <id> r00 r01 r02 r10 r11 r12 r20 r21 r22 tx ty tz scale ...
  // Find first 13 consecutive numbers
  const nums = [];
  for (let i = 1; i < toks.length; i++) {
    if (toks[i][0] === '$') continue;
    const v = parseFloat(toks[i]);
    if (Number.isFinite(v)) {
      nums.push(v);
      if (nums.length === 13) break;
    } else if (nums.length > 0) {
      break;
    }
  }
  if (nums.length < 13) return null;
  return {
    r: [
      [nums[0], nums[1], nums[2]],
      [nums[3], nums[4], nums[5]],
      [nums[6], nums[7], nums[8]]
    ],
    t: [nums[9], nums[10], nums[11]],
    s: nums[12] || 1
  };
}

function applyTransform(pt, xf) {
  if (!xf) return pt;
  const { r, t, s } = xf;
  return [
    s * (r[0][0] * pt[0] + r[0][1] * pt[1] + r[0][2] * pt[2]) + t[0],
    s * (r[1][0] * pt[0] + r[1][1] * pt[1] + r[1][2] * pt[2]) + t[1],
    s * (r[2][0] * pt[0] + r[2][1] * pt[1] + r[2][2] * pt[2]) + t[2]
  ];
}

/**
 * Sample an ACIS ellipse-curve between pStart and pEnd (or full ellipse if closed).
 * Returns intermediate 3D points (excluding pStart and pEnd).
 */
function sampleEllipseCurve(curveToks, pStart, pEnd, segments = 16) {
  // ellipse-curve $-1 $-1 $-1 cx cy cz nx ny nz mx my mz ratio ...
  const nums = [];
  for (let i = 1; i < curveToks.length; i++) {
    if (curveToks[i][0] === '$') continue;
    const v = parseFloat(curveToks[i]);
    if (Number.isFinite(v)) {
      nums.push(v);
      if (nums.length === 10) break;
    } else if (nums.length > 0) {
      break;
    }
  }
  if (nums.length < 10) return [];
  const c = [nums[0], nums[1], nums[2]];
  const n = [nums[3], nums[4], nums[5]];
  const maj = [nums[6], nums[7], nums[8]];
  const ratio = nums[9];

  const nLen = Math.hypot(n[0], n[1], n[2]) || 1;
  const nx = n[0] / nLen, ny = n[1] / nLen, nz = n[2] / nLen;
  const rx = Math.hypot(maj[0], maj[1], maj[2]);
  if (rx < 1e-9) return [];
  const ux = maj[0] / rx, uy = maj[1] / rx, uz = maj[2] / rx;
  // minor axis unit = n x u
  const vx = ny * uz - nz * uy;
  const vy = nz * ux - nx * uz;
  const vz = nx * uy - ny * ux;
  const ry = rx * ratio;

  const angleOf = (p) => {
    const dx = p[0] - c[0], dy = p[1] - c[1], dz = p[2] - c[2];
    const x = (dx * ux + dy * uy + dz * uz) / rx;
    const y = (dx * vx + dy * vy + dz * vz) / (ry || rx);
    return Math.atan2(y, x);
  };

  let a0 = angleOf(pStart);
  let a1 = angleOf(pEnd);
  const closed = Math.hypot(pStart[0] - pEnd[0], pStart[1] - pEnd[1], pStart[2] - pEnd[2]) < 1e-5;
  let sweep = closed ? Math.PI * 2 : a1 - a0;
  if (!closed) {
    while (sweep <= 0) sweep += Math.PI * 2;
    if (sweep > Math.PI * 2) sweep -= Math.PI * 2;
  }

  const steps = Math.max(4, Math.min(segments, Math.round((Math.abs(sweep) / (Math.PI * 2)) * segments)));
  const pts = [];
  for (let i = 1; i < steps; i++) {
    const a = a0 + (sweep * i) / steps;
    const ca = Math.cos(a), sa = Math.sin(a);
    pts.push([
      c[0] + rx * ca * ux + ry * sa * vx,
      c[1] + rx * ca * uy + ry * sa * vy,
      c[2] + rx * ca * uz + ry * sa * vz
    ]);
  }
  return pts;
}

/**
 * Parse a single ACIS SAT text block (array of decoded lines) into 3D faces and edges.
 */
function parseAcisSat(satLines) {
  if (satLines.length < 4) return { faces: [], edges: [] };

  // Skip 3 SAT header lines, concatenate body, split records by '#'
  const bodyStr = satLines.slice(3).join('');
  const rawRecs = bodyStr
    .split('#')
    .map((r) => r.trim())
    .filter((r) => r && !r.startsWith('End-of-ACIS') && !r.startsWith('End-of-ASM'));

  if (rawRecs.length === 0) return { faces: [], edges: [] };

  // Detect explicit record numbering (e.g. "-0 asmheader ...") vs implicit sequential
  const hasExplicitIds = /^-\d+\s+/.test(rawRecs[0]);

  const byId = new Map();
  if (hasExplicitIds) {
    for (const r of rawRecs) {
      const m = r.match(/^-(\d+)\s+(.*)$/);
      if (m) byId.set(parseInt(m[1], 10), m[2].trim().split(/\s+/));
    }
  } else {
    // LibreDWG sometimes omits *-attrib records when converting SAB -> SAT,
    // leaving gaps at the record IDs referenced by entity's first $N pointer.
    const hasAnyAttrib = rawRecs.some((r) => r.includes('-attrib '));
    const omitted = new Set();
    if (!hasAnyAttrib) {
      for (const r of rawRecs) {
        const toks = r.split(/\s+/);
        const ref = parseRef(toks[1]);
        if (ref >= 0) omitted.add(ref);
      }
    }
    let id = 0;
    for (const r of rawRecs) {
      while (omitted.has(id)) id++;
      byId.set(id, r.split(/\s+/));
      id++;
    }
  }

  // Find body transform (if any)
  let xf = null;
  for (const toks of byId.values()) {
    if (toks[0] === 'body') {
      // body <attrib> <id> <unk> <lump> <wire> <transform>
      const xfRef = parseRef(toks[toks.length - 1]);
      const xfToks = byId.get(xfRef);
      if (xfToks && xfToks[0] === 'transform') {
        xf = parseTransform(xfToks);
      }
      break;
    }
  }

  // Extract points (with body transform applied)
  const points = new Map();
  for (const [id, toks] of byId) {
    if (toks[0] === 'point') {
      const n = toks.length;
      const x = parseFloat(toks[n - 3]);
      const y = parseFloat(toks[n - 2]);
      const z = parseFloat(toks[n - 1]);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        points.set(id, applyTransform([x, y, z], xf));
      }
    }
  }

  // Extract vertex -> 3D point
  const vertices = new Map();
  for (const [id, toks] of byId) {
    if (toks[0] === 'vertex') {
      const ptRef = parseRef(toks[toks.length - 1]);
      const pt = points.get(ptRef);
      if (pt) vertices.set(id, pt);
    }
  }

  // Extract edges: start vertex, end vertex, optional curve points
  const edgesMap = new Map();
  const edgePolylines = [];
  for (const [id, toks] of byId) {
    if (toks[0] !== 'edge') continue;
    // ACIS v7+ format: edge <attrib> <unk> <unk> <vStart> <tStart> <vEnd> <tEnd> <coedge> <curve> <sense> ...
    // Collect all $N refs after the first 3 header fields ($-1 $-1 $-1)
    // Better: find $refs at positions 4 (vStart) and 6 (vEnd), or fallback to first two vertex refs
    let vStartRef = parseRef(toks[4]);
    let vEndRef = parseRef(toks[6]);
    let curveRef = parseRef(toks[8]);

    if (!vertices.has(vStartRef) || !vertices.has(vEndRef)) {
      const vRefs = [];
      for (let i = 2; i < toks.length; i++) {
        const r = parseRef(toks[i]);
        if (vertices.has(r)) vRefs.push(r);
      }
      if (vRefs.length >= 2) {
        vStartRef = vRefs[0];
        vEndRef = vRefs[1];
      } else if (vRefs.length === 1) {
        vStartRef = vRefs[0];
        vEndRef = vRefs[0];
      }
    }

    const p0 = vertices.get(vStartRef);
    const p1 = vertices.get(vEndRef);
    if (!p0 || !p1) continue;

    let midPts = [];
    const curveToks = byId.get(curveRef);
    if (curveToks && curveToks[0] === 'ellipse-curve') {
      // Sample in local space then transform
      const p0Local = points.get(parseRef(byId.get(vStartRef)?.slice(-1)[0])) || p0;
      const p1Local = points.get(parseRef(byId.get(vEndRef)?.slice(-1)[0])) || p1;
      // Note: points map already has xf applied, so extract raw local point if xf exists
      if (xf) {
        const rawPt = (vRef) => {
          const vt = byId.get(vRef);
          const ptToks = vt ? byId.get(parseRef(vt[vt.length - 1])) : null;
          if (!ptToks || ptToks[0] !== 'point') return null;
          const n = ptToks.length;
          return [parseFloat(ptToks[n - 3]), parseFloat(ptToks[n - 2]), parseFloat(ptToks[n - 1])];
        };
        const lp0 = rawPt(vStartRef);
        const lp1 = rawPt(vEndRef);
        if (lp0 && lp1) {
          midPts = sampleEllipseCurve(curveToks, lp0, lp1).map((p) => applyTransform(p, xf));
        }
      } else {
        midPts = sampleEllipseCurve(curveToks, p0Local, p1Local);
      }
    }

    const sense = toks.includes('reversed') ? -1 : 1;
    const pts = [p0, ...midPts, p1];
    edgesMap.set(id, { p0, p1, midPts, pts, sense });
    edgePolylines.push(pts);
  }

  // Extract coedges: next, prev, partner, edge, sense ('forward' | 'reversed' | 'F' | 'I')
  const coedges = new Map();
  for (const [id, toks] of byId) {
    if (toks[0] !== 'coedge') continue;
    // coedge <attrib> <unk> <unk> <next> <prev> <partner> <edge> <sense> <loop> <pcurve>
    // Note: in SAT, 'forward' is sometimes 'forward' or 'F' (Wait: in ACIS SAT, 'forward'/'reversed' or 'I'/'F'?)
    // Actually in ACIS SAT, sense token is 'forward' or 'reversed' (or single-char 'F'/'R' or 'I' for forward/reversed).
    // Let's determine direction dynamically by matching vertex continuity along the loop!
    coedges.set(id, {
      next: parseRef(toks[4]),
      prev: parseRef(toks[5]),
      edge: parseRef(toks[7])
    });
  }

  // Extract loops: nextLoop, firstCoedge
  const loops = new Map();
  for (const [id, toks] of byId) {
    if (toks[0] !== 'loop') continue;
    // loop <attrib> <unk> <unk> <nextLoop> <firstCoedge> <face>
    loops.set(id, {
      next: parseRef(toks[4]),
      firstCoedge: parseRef(toks[5])
    });
  }

  const distSq = (a, b) => {
    const dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
    return dx * dx + dy * dy + dz * dz;
  };

  // Walk each face's loops to reconstruct 3D polygons (outer + holes)
  const faces = [];
  for (const [id, toks] of byId) {
    if (toks[0] !== 'face') continue;
    // face <attrib> <unk> <unk> <nextFace> <firstLoop> <shell> <subshell> <surface> <sense> ...
    let loopRef = parseRef(toks[5]);
    const rings = [];
    const visitedLoops = new Set();

    while (loopRef >= 0 && !visitedLoops.has(loopRef)) {
      visitedLoops.add(loopRef);
      const lp = loops.get(loopRef);
      if (!lp) break;

      // Walk circular coedge list
      const edgeSeq = [];
      let ceRef = lp.firstCoedge;
      const visitedCe = new Set();
      while (ceRef >= 0 && !visitedCe.has(ceRef)) {
        visitedCe.add(ceRef);
        const ce = coedges.get(ceRef);
        if (!ce) break;
        const ed = edgesMap.get(ce.edge);
        if (ed) edgeSeq.push(ed);
        ceRef = ce.next;
      }

      if (edgeSeq.length >= 2) {
        // Chain edges continuously by matching endpoints (robust regardless of sense encoding)
        const ring = [];
        // Determine orientation of first edge by checking which endpoint connects to edgeSeq[1]
        const e0 = edgeSeq[0];
        const e1 = edgeSeq[1];
        const d01 = Math.min(distSq(e0.p1, e1.p0), distSq(e0.p1, e1.p1));
        const d00 = Math.min(distSq(e0.p0, e1.p0), distSq(e0.p0, e1.p1));
        let curPts = d01 <= d00 ? e0.pts : [...e0.pts].reverse();
        for (let k = 0; k < curPts.length - 1; k++) ring.push(curPts[k]);
        let lastPt = curPts[curPts.length - 1];

        for (let i = 1; i < edgeSeq.length; i++) {
          const ei = edgeSeq[i];
          const fwd = distSq(lastPt, ei.p0) <= distSq(lastPt, ei.p1);
          const seg = fwd ? ei.pts : [...ei.pts].reverse();
          for (let k = 0; k < seg.length - 1; k++) ring.push(seg[k]);
          lastPt = seg[seg.length - 1];
        }

        if (ring.length >= 3) rings.push(ring);
      } else if (edgeSeq.length === 1 && edgeSeq[0].pts.length >= 4) {
        // Closed curved edge (e.g. full circle loop on a cylinder/hole)
        rings.push(edgeSeq[0].pts.slice(0, -1));
      }

      loopRef = lp.next;
    }

    if (rings.length > 0) {
      // Compute face normal from first ring (Newell's method, robust for non-convex polygons)
      const r0 = rings[0];
      let nx = 0, ny = 0, nz = 0;
      for (let i = 0; i < r0.length; i++) {
        const a = r0[i];
        const b = r0[(i + 1) % r0.length];
        nx += (a[1] - b[1]) * (a[2] + b[2]);
        ny += (a[2] - b[2]) * (a[0] + b[0]);
        nz += (a[0] - b[0]) * (a[1] + b[1]);
      }
      const nLen = Math.hypot(nx, ny, nz) || 1;
      faces.push({
        rings,
        normal: [nx / nLen, ny / nLen, nz / nLen]
      });
    }
  }

  return { faces, edges: edgePolylines };
}

/**
 * Scan raw DXF text and extract all 3DSOLID / BODY / REGION entities as 3D meshes.
 * Returns array of { type, layer, colorIndex, color, faces, edges }.
 */
function extractAcisSolids(dxfText) {
  const solids = [];
  const lines = dxfText.split(/\r?\n/);

  let inEntities = false;
  let cur = null;

  const finish = () => {
    if (!cur) return;
    if (cur.satLines.length >= 4) {
      const { faces, edges } = parseAcisSat(cur.satLines);
      if (faces.length > 0 || edges.length > 0) {
        solids.push({
          type: cur.type,
          layer: cur.layer,
          colorIndex: cur.colorIndex,
          color: cur.color,
          faces,
          edges
        });
      }
    }
    cur = null;
  };

  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = lines[i].trim();
    const val = lines[i + 1];
    const vTrim = val.trim();

    if (code === '0' && vTrim === 'SECTION') {
      const secName = (lines[i + 3] || '').trim();
      inEntities = secName === 'ENTITIES';
      continue;
    }
    if (code === '0' && vTrim === 'ENDSEC') {
      finish();
      inEntities = false;
      continue;
    }
    if (!inEntities) continue;

    if (code === '0') {
      finish();
      if (vTrim === '3DSOLID' || vTrim === 'BODY' || vTrim === 'REGION') {
        cur = { type: vTrim, layer: '0', colorIndex: undefined, color: undefined, satLines: [] };
      }
    } else if (cur) {
      if (code === '8') cur.layer = vTrim;
      else if (code === '62') cur.colorIndex = parseInt(vTrim, 10);
      else if (code === '420') cur.color = parseInt(vTrim, 10);
      else if (code === '1' || code === '3') cur.satLines.push(decodeSat(val));
    }
  }
  finish();
  return solids;
}

module.exports = { extractAcisSolids, parseAcisSat, decodeSat };
