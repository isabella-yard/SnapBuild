#!/usr/bin/env node
// =====================================================================================================
// build_scene.mjs — 0-Token Dual-DXF (Original Wall + Floor Layout) -> 3D Proposal Scene JSON Generator
// Usage:
//   node scripts/build_scene.mjs --orig orig.dxf --layout layout.dxf --out data/scene.json \
//        [--ceiling 2800] [--bay-sill 650]
// =====================================================================================================
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function readDxfText(p) {
  const buf = fs.readFileSync(p);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { return new TextDecoder('gb18030').decode(buf); }
}

// Parse full DXF (BLOCKS + ENTITIES) with layer preservation
function parseDxfRaw(text) {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i].trim(), lines[i + 1]]);

  function parseEnts(slice) {
    const ents = [];
    let cur = null, lv = null;
    const push = () => { if (cur) ents.push(cur); cur = null; lv = null; };
    for (const [c, v] of slice) {
      if (c === '0') {
        push();
        const t = v.trim();
        if (['LINE', 'LWPOLYLINE', 'ARC', 'CIRCLE', 'INSERT', 'TEXT', 'MTEXT', 'SPLINE'].includes(t)) {
          cur = { type: t, layer: '0', pts: [], closed: false, sx: 1, sy: 1, rot: 0, text: '' };
        }
        continue;
      }
      if (!cur) continue;
      const f = parseFloat(v);
      if (c === '8') cur.layer = v.trim();
      else if (cur.type === 'LINE') {
        if (c === '10') cur.x1 = f; else if (c === '20') cur.y1 = f;
        else if (c === '11') cur.x2 = f; else if (c === '21') cur.y2 = f;
      } else if (cur.type === 'LWPOLYLINE') {
        if (c === '70') cur.closed = (parseInt(v, 10) & 1) === 1;
        else if (c === '10') { lv = { x: f, y: 0 }; cur.pts.push(lv); }
        else if (c === '20' && lv) lv.y = f;
      } else if (cur.type === 'SPLINE') {
        if (c === '10') { lv = { x: f, y: 0 }; cur.pts.push(lv); }
        else if (c === '20' && lv) lv.y = f;
      } else if (cur.type === 'ARC' || cur.type === 'CIRCLE') {
        if (c === '10') cur.cx = f; else if (c === '20') cur.cy = f;
        else if (c === '40') cur.r = f;
        else if (c === '50') cur.a0 = f; else if (c === '51') cur.a1 = f;
      } else if (cur.type === 'INSERT') {
        if (c === '2') cur.name = v.trim();
        else if (c === '10') cur.x = f; else if (c === '20') cur.y = f;
        else if (c === '41') cur.sx = f; else if (c === '42') cur.sy = f;
        else if (c === '50') cur.rot = f;
      } else if (cur.type === 'TEXT' || cur.type === 'MTEXT') {
        if (c === '1' || c === '3') cur.text += v;
        else if (c === '10') cur.x = f; else if (c === '20') cur.y = f;
      }
    }
    push();
    return ents;
  }

  const blocks = {};
  let modelEnts = [];
  let i = 0;
  while (i < pairs.length) {
    if (pairs[i][0] === '0' && pairs[i][1].trim() === 'SECTION') {
      const sec = pairs[i + 1]?.[1]?.trim();
      let j = i + 2;
      while (j < pairs.length && !(pairs[j][0] === '0' && pairs[j][1].trim() === 'ENDSEC')) j++;
      if (sec === 'BLOCKS') {
        let k = i + 2;
        while (k < j) {
          if (pairs[k][0] === '0' && pairs[k][1].trim() === 'BLOCK') {
            let bn = '', bx = 0, by = 0, s = k + 1;
            while (s < j && pairs[s][0] !== '0') {
              if (pairs[s][0] === '2') bn = pairs[s][1].trim();
              if (pairs[s][0] === '10') bx = parseFloat(pairs[s][1]);
              if (pairs[s][0] === '20') by = parseFloat(pairs[s][1]);
              s++;
            }
            let e = s;
            while (e < j && !(pairs[e][0] === '0' && pairs[e][1].trim() === 'ENDBLK')) e++;
            blocks[bn] = { bx, by, ents: parseEnts(pairs.slice(s, e)) };
            k = e + 1;
          } else k++;
        }
      } else if (sec === 'ENTITIES') {
        modelEnts = parseEnts(pairs.slice(i + 2, j));
      }
      i = j + 1;
    } else i++;
  }
  return { blocks, modelEnts };
}

function mulMat(m1, m2) {
  return [
    m1[0]*m2[0] + m1[1]*m2[3], m1[0]*m2[1] + m1[1]*m2[4], m1[0]*m2[2] + m1[1]*m2[5] + m1[2],
    m1[3]*m2[0] + m1[4]*m2[3], m1[3]*m2[1] + m1[4]*m2[4], m1[3]*m2[2] + m1[4]*m2[5] + m1[5],
  ];
}
function xf(x, y, m) { return [m[0]*x + m[1]*y + m[2], m[3]*x + m[4]*y + m[5]]; }

function flattenEntities(ents, blocks) {
  const segs = [];
  const circles = [];
  const arcs = [];
  const labels = [];
  const inserts = [];

  function bboxOfEnt(e) {
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    const add = (x, y) => {
      if (!isFinite(x) || !isFinite(y)) return;
      if (x < minx) minx = x; if (x > maxx) maxx = x;
      if (y < miny) miny = y; if (y > maxy) maxy = y;
    };
    function walk(ent, mat, d = 0) {
      if (d > 5) return;
      if (ent.type === 'LINE') { add(...xf(ent.x1, ent.y1, mat)); add(...xf(ent.x2, ent.y2, mat)); }
      else if (ent.type === 'LWPOLYLINE' || ent.type === 'SPLINE') ent.pts.forEach(p => add(...xf(p.x, p.y, mat)));
      else if (ent.type === 'CIRCLE') {
        for (let a = 0; a < 8; a++) add(...xf(ent.cx + Math.cos(a*Math.PI/4)*ent.r, ent.cy + Math.sin(a*Math.PI/4)*ent.r, mat));
      } else if (ent.type === 'ARC') {
        let a0 = (ent.a0||0)*Math.PI/180, a1 = (ent.a1||0)*Math.PI/180;
        if (a1 <= a0) a1 += Math.PI*2;
        for (let s = 0; s <= 8; s++) {
          const t = a0 + (a1-a0)*s/8;
          add(...xf(ent.cx + Math.cos(t)*ent.r, ent.cy + Math.sin(t)*ent.r, mat));
        }
      } else if (ent.type === 'INSERT' && blocks[ent.name]) {
        const b = blocks[ent.name];
        const rad = (ent.rot||0)*Math.PI/180, co = Math.cos(rad), si = Math.sin(rad);
        const sx = ent.sx||1, sy = ent.sy||1;
        const lm = [co*sx, -si*sy, (ent.x||0)-(co*sx*b.bx - si*sy*b.by), si*sx, co*sy, (ent.y||0)-(si*sx*b.bx + co*sy*b.by)];
        b.ents.forEach(sub => walk(sub, mulMat(mat, lm), d+1));
      }
    }
    walk(e, [1,0,0,0,1,0], 0);
    if (!isFinite(minx)) return null;
    return { minx, miny, maxx, maxy, w: maxx-minx, h: maxy-miny, cx: (minx+maxx)/2, cy: (miny+maxy)/2 };
  }

  function emit(list, mat, parentLayer, depth = 0) {
    if (depth > 6) return;
    for (const e of list) {
      const lay = (e.layer && e.layer !== '0') ? e.layer : parentLayer;
      if (depth === 0 && e.type === 'INSERT') {
        const b = bboxOfEnt(e);
        if (b) inserts.push({ layer: lay, name: e.name, rot: e.rot || 0, ...b });
      }
      if (e.type === 'LINE' && isFinite(e.x1) && isFinite(e.x2)) {
        const [x1, y1] = xf(e.x1, e.y1, mat);
        const [x2, y2] = xf(e.x2, e.y2, mat);
        if (Math.hypot(x2-x1, y2-y1) > 1) segs.push({ layer: lay, x1, y1, x2, y2 });
      } else if (e.type === 'LWPOLYLINE' && e.pts.length >= 2) {
        const n = e.pts.length;
        const cnt = e.closed ? n : n - 1;
        for (let k = 0; k < cnt; k++) {
          const p1 = e.pts[k], p2 = e.pts[(k + 1) % n];
          const [x1, y1] = xf(p1.x, p1.y, mat);
          const [x2, y2] = xf(p2.x, p2.y, mat);
          if (Math.hypot(x2-x1, y2-y1) > 1) segs.push({ layer: lay, x1, y1, x2, y2 });
        }
      } else if (e.type === 'ARC' && isFinite(e.cx) && isFinite(e.r)) {
        if (depth === 0) arcs.push({ layer: lay, cx: e.cx, cy: e.cy, r: e.r, a0: e.a0||0, a1: e.a1||0 });
        let a0 = (e.a0||0)*Math.PI/180, a1 = (e.a1||0)*Math.PI/180;
        if (a1 <= a0) a1 += Math.PI*2;
        for (let s = 0; s < 12; s++) {
          const t1 = a0 + (a1-a0)*s/12, t2 = a0 + (a1-a0)*(s+1)/12;
          const [x1, y1] = xf(e.cx + Math.cos(t1)*e.r, e.cy + Math.sin(t1)*e.r, mat);
          const [x2, y2] = xf(e.cx + Math.cos(t2)*e.r, e.cy + Math.sin(t2)*e.r, mat);
          segs.push({ layer: lay, x1, y1, x2, y2 });
        }
      } else if (e.type === 'CIRCLE' && isFinite(e.cx) && isFinite(e.r)) {
        const [cx, cy] = xf(e.cx, e.cy, mat);
        const scale = Math.hypot(mat[0], mat[3]);
        circles.push({ layer: lay, cx, cy, r: e.r * scale });
      } else if (e.type === 'INSERT' && blocks[e.name]) {
        const b = blocks[e.name];
        const rad = (e.rot||0)*Math.PI/180, co = Math.cos(rad), si = Math.sin(rad);
        const sx = e.sx||1, sy = e.sy||1;
        const lm = [co*sx, -si*sy, (e.x||0)-(co*sx*b.bx - si*sy*b.by), si*sx, co*sy, (e.y||0)-(si*sx*b.bx + co*sy*b.by)];
        emit(b.ents, mulMat(mat, lm), lay, depth + 1);
      } else if ((e.type === 'TEXT' || e.type === 'MTEXT') && depth === 0 && e.text) {
        const clean = e.text.replace(/\\P/g, ' ').replace(/\\[A-Za-z][^;]*;/g, '').replace(/[{}]/g, '').trim();
        if (clean) {
          const [x, y] = xf(e.x || 0, e.y || 0, mat);
          labels.push({ layer: lay, x, y, text: clean });
        }
      }
    }
  }
  emit(ents, [1,0,0,0,1,0], '0', 0);
  return { segs, circles, arcs, labels, inserts };
}

// Compute wall bbox for auto-alignment
function getWallBBox(segs) {
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const s of segs) {
    if (!/墙|wall/i.test(s.layer)) continue;
    minx = Math.min(minx, s.x1, s.x2); miny = Math.min(miny, s.y1, s.y2);
    maxx = Math.max(maxx, s.x1, s.x2); maxy = Math.max(maxy, s.y1, s.y2);
  }
  return { minx, miny, maxx, maxy, w: maxx-minx, h: maxy-miny };
}

// Load SnapBuild v0.3.1 official topology engine (SSOT for walls, openings, 4-decimal jamb alignment & area)
function runSnapBuildV3(dxfText, sourceName, ceilingH) {
  const topoPath = path.resolve('d:/FZL/草图大师插件/src/snapbuild/ui/dxf_topology.js');
  const code = fs.readFileSync(topoPath, 'utf8');
  const ctx = {
    console: { log(){}, warn(){}, error(){} },
    Math, JSON, Array, Object, Number, String, Boolean, RegExp, Set, Map,
    Float64Array, Int32Array, Uint8Array, isNaN, isFinite, parseFloat, parseInt,
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return ctx.SnapBuildTopology.parseDxfToHouseSchema(dxfText, sourceName, {
    floorHeight: ceilingH,
    doorHeight: 2150,
    sillHeight: 900,
    windowHeight: 1500,
  });
}

// Compute exact 4-decimal bounding box of Y-原墙体 for exact orig <-> layout alignment
function getExactOrigWallMin(segs) {
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const s of segs) {
    if (!/原墙|1-wall/i.test(s.layer)) continue;
    minx = Math.min(minx, s.x1, s.x2); miny = Math.min(miny, s.y1, s.y2);
    maxx = Math.max(maxx, s.x1, s.x2); maxy = Math.max(maxy, s.y1, s.y2);
  }
  return { minx, miny, maxx, maxy, w: maxx - minx, h: maxy - miny };
}

// Cluster nearby boxes
function clusterBoxes(rawBoxes, pad = 60) {
  const boxes = rawBoxes.map(b => ({ ...b, n: b.n || 1 }));
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < boxes.length; i++) {
      if (!boxes[i]) continue;
      for (let j = i + 1; j < boxes.length; j++) {
        if (!boxes[j]) continue;
        const a = boxes[i], b = boxes[j];
        if (a.minx - pad <= b.maxx && a.maxx + pad >= b.minx && a.miny - pad <= b.maxy && a.maxy + pad >= b.miny) {
          a.minx = Math.min(a.minx, b.minx); a.miny = Math.min(a.miny, b.miny);
          a.maxx = Math.max(a.maxx, b.maxx); a.maxy = Math.max(a.maxy, b.maxy);
          a.n += b.n;
          boxes[j] = null;
          changed = true;
        }
      }
    }
  }
  return boxes.filter(Boolean).map(b => ({
    x: b.minx, y: b.miny, w: b.maxx - b.minx, h: b.maxy - b.miny,
    cx: (b.minx + b.maxx) / 2, cy: (b.miny + b.maxy) / 2, n: b.n
  }));
}

function pointInPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
    if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-9) + xi)) inside = !inside;
  }
  return inside;
}

// Build openings strictly from SnapBuild v0.3.1 exact 4-decimal schema + kitchen sliding door from layout
function buildExactOpenings(snapSchema, layFlat, ox, oy, ceilingH, baySill) {
  const doors = [];
  const windows = [];
  const bayLabels = layFlat.labels.filter(l => /飘窗/.test(l.text)).map(l => ({ x: l.x - ox, y: l.y - oy }));
  const balcLabels = layFlat.labels.filter(l => /阳台|落地|纱帘/.test(l.text)).map(l => ({ x: l.x - ox, y: l.y - oy }));
  const doorArcs = layFlat.arcs.filter(a => /door|门/i.test(a.layer) && !/天花|门套/i.test(a.layer) && a.r >= 550 && a.r <= 1250);

  for (const op of (snapSchema.openings || [])) {
    if (op.type === 'door') {
      // Match nearest CAD door arc solely to infer swing side (+1 or -1) while keeping SnapBuild's EXACT 4-decimal cx/cy/width/thickness/angle
      let hingeEnd = -1; // -1 = left end (-width/2), +1 = right end (+width/2)
      let swingSign = 1;
      const ux = Math.cos(op.angle || 0), uy = Math.sin(op.angle || 0);
      const pNeg = [op.cx - ux * op.width * 0.5, op.cy - uy * op.width * 0.5];
      const pPos = [op.cx + ux * op.width * 0.5, op.cy + uy * op.width * 0.5];
      let bestArc = null, bestD = 320;
      for (const a of doorArcs) {
        const ax = a.cx - ox, ay = a.cy - oy;
        const d = Math.min(Math.hypot(ax - pNeg[0], ay - pNeg[1]), Math.hypot(ax - pPos[0], ay - pPos[1]));
        if (d < bestD) { bestD = d; bestArc = { ax, ay, a0: a.a0, a1: a.a1 }; }
      }
      if (bestArc) {
        const dNeg = Math.hypot(bestArc.ax - pNeg[0], bestArc.ay - pNeg[1]);
        const dPos = Math.hypot(bestArc.ax - pPos[0], bestArc.ay - pPos[1]);
        hingeEnd = dNeg <= dPos ? -1 : 1;
        let a0 = ((bestArc.a0 % 360) + 360) % 360;
        let a1 = ((bestArc.a1 % 360) + 360) % 360;
        if (a1 <= a0) a1 += 360;
        const midRad = ((a0 + a1) * 0.5) * Math.PI / 180;
        // Normal vector of doorway (nx, ny) = (-uy, ux)
        const dotN = Math.cos(midRad) * (-uy) + Math.sin(midRad) * ux;
        swingSign = (dotN >= 0 ? 1 : -1) * (hingeEnd === -1 ? 1 : -1);
      }
      doors.push({
        id: op.id,
        kind: 'swing',
        cx: op.cx,
        cy: op.cy,
        width: op.width,
        thickness: op.thickness,
        angle: op.angle || 0,
        height: 2150,
        hingeEnd,
        swingSign,
      });
    } else if (op.type === 'window') {
      const nearBay = bayLabels.some(l => Math.hypot(l.x - op.cx, l.y - op.cy) < 1200);
      const nearBalc = balcLabels.some(l => Math.hypot(l.x - op.cx, l.y - op.cy) < 1400) && op.width >= 2200;
      let kind = 'normal', sill = 950, height = 1450;
      if (nearBay) { kind = 'bay'; sill = baySill; height = ceilingH - baySill - 350; }
      else if (nearBalc) { kind = 'floor'; sill = 0; height = ceilingH - 250; }
      else if (op.width < 950) { kind = 'normal'; sill = 1150; height = 1100; }
      windows.push({
        id: op.id,
        kind,
        cx: op.cx,
        cy: op.cy,
        width: op.width,
        thickness: op.thickness,
        angle: op.angle || 0,
        outwardSign: op.outwardSign || 1,
        sill,
        height,
      });
    }
  }

  // Add kitchen 3-panel sliding door from layout.dxf INSERT panels, snapped to exact SnapBuild wall jambs!
  const slideIns = layFlat.inserts.filter(i => /door|门/i.test(i.layer) && !/天花|门套/i.test(i.layer));
  if (slideIns.length >= 2) {
    const clusters = clusterBoxes(slideIns.map(i => ({ minx: i.minx - ox, miny: i.miny - oy, maxx: i.maxx - ox, maxy: i.maxy - oy })), 160);
    const allPolys = (snapSchema.wallPolygons || []).map(wp => wp.polygon);
    clusters.forEach((c, idx) => {
      const horiz = c.w >= c.h;
      let cx = c.cx, cy = c.cy, width = horiz ? c.w : c.h, thickness = Math.max(120, horiz ? c.h : c.w);
      // Snap vertical sliding opening to nearest wall jambs above (+y) and below (-y) along X band
      if (!horiz) {
        let bestTop = Infinity, bestBot = -Infinity, jambX0 = null, jambX1 = null;
        for (const poly of allPolys) {
          for (let i = 0; i < poly.length; i++) {
            const p1 = poly[i], p2 = poly[(i + 1) % poly.length];
            if (Math.abs(p1[1] - p2[1]) < 5) { // horizontal wall end/edge
              const ex0 = Math.min(p1[0], p2[0]), ex1 = Math.max(p1[0], p2[0]), ey = p1[1];
              if (ex0 <= cx + 150 && ex1 >= cx - 150) {
                if (ey >= cy && ey < bestTop && ey - c.y < 2400) {
                  bestTop = ey;
                  if (ex1 - ex0 >= 80 && ex1 - ex0 <= 360) { jambX0 = ex0; jambX1 = ex1; }
                }
                if (ey <= cy && ey > bestBot && (c.y + c.h) - ey < 2400) {
                  bestBot = ey;
                  if (jambX0 == null && ex1 - ex0 >= 80 && ex1 - ex0 <= 360) { jambX0 = ex0; jambX1 = ex1; }
                }
              }
            }
          }
        }
        if (isFinite(bestTop) && isFinite(bestBot) && bestTop - bestBot >= 800) {
          cy = (bestTop + bestBot) / 2;
          width = bestTop - bestBot;
        }
        if (jambX0 != null && jambX1 != null) {
          cx = (jambX0 + jambX1) / 2;
          thickness = jambX1 - jambX0;
        }
      }
      doors.push({
        id: `door_slide_${idx + 1}`,
        kind: 'sliding',
        cx: Number(cx.toFixed(4)),
        cy: Number(cy.toFixed(4)),
        width: Number(width.toFixed(4)),
        thickness: Number(thickness.toFixed(4)),
        angle: horiz ? 0 : Math.PI / 2,
        height: 2200,
        leaves: Math.max(2, c.n),
        orientation: horiz ? 'H' : 'V',
      });
    });
  }
  return { doors, windows };
}

// Extract cabinets (built-in storage) from HIGH CABINET & 固定家具
function extractCabinets(flat, ox, oy, ceilingH) {
  const cabSegs = flat.segs.filter(s => /cabinet|高隔断|固定家具/i.test(s.layer));
  const raw = cabSegs.map(s => ({
    minx: Math.min(s.x1, s.x2) - ox, miny: Math.min(s.y1, s.y2) - oy,
    maxx: Math.max(s.x1, s.x2) - ox, maxy: Math.max(s.y1, s.y2) - oy,
  }));
  const clusters = clusterBoxes(raw, 45);
  const labels = flat.labels.map(l => ({ x: l.x - ox, y: l.y - oy, text: l.text }));

  const cabs = [];
  for (const c of clusters) {
    // Filter out tiny line artifacts or huge accidental diagonals (like TV cone lines on cabinet layer)
    if (c.w < 250 || c.h < 250) continue;
    if (c.n <= 4 && c.w > 900 && c.h > 900) continue; // diagonal vision cone lines
    let name = '定制收纳柜';
    let h = ceilingH - 50;
    let baseZ = 0;
    // Trim wardrobe door swing dashed arc overshoot (door swing extends ~160mm beyond 600mm body)
    let x = c.x, y = c.y, w = c.w, d = c.h;
    if (w > 1600 && d > 680 && d < 850) {
      // North wardrobe doors open southward (toward -y): keep northern 600mm cabinet body
      y = y + (d - 600);
      d = 600;
      name = '通顶衣柜';
    } else if (c.cx > 9400 && c.cy > 4100 && c.cy < 5100) {
      name = '次净衣区柜';
    } else if (c.cy < 1200 && c.w <= 600) {
      name = c.cx > 4700 && c.cx < 5500 ? '阳台收纳高柜' : '飘窗侧柜';
    } else if (c.cx > 10000 && c.cy > 8000) {
      name = '厨房高柜';
    } else if (c.cx > 4300 && c.cx < 5100 && c.cy > 7200) {
      name = '餐厅边柜';
    }
    const nearLab = labels.find(l => Math.hypot(l.x - c.cx, l.y - c.cy) < 750 && /柜|次净衣/.test(l.text));
    if (nearLab) name = nearLab.text;

    cabs.push({
      id: `cab_${cabs.length + 1}`,
      name,
      x: Math.round(x), y: Math.round(y),
      w: Math.round(w), d: Math.round(d),
      baseZ,
      height: h,
    });
  }
  return cabs;
}

// Extract semantic simple 3D furniture models from DXF blocks, circles, polylines & labels
function extractFurniture(flat, ox, oy, baySill) {
  const items = [];
  const labels = flat.labels.map(l => ({ x: l.x - ox, y: l.y - oy, text: l.text }));
  const findLabel = (re) => labels.find(l => re.test(l.text));
  const usedInsertIdx = new Set();

  // 1. Direct semantic mapping for known INSERT blocks
  flat.inserts.forEach((ins, idx) => {
    const x = ins.minx - ox, y = ins.miny - oy, w = ins.w, d = ins.h, cx = ins.cx - ox, cy = ins.cy - oy;
    if (/J-洁具/i.test(ins.layer)) {
      usedInsertIdx.add(idx);
      if (w < 500 && d > 650) {
        items.push({ id: `toilet_${items.length+1}`, type: 'toilet', name: '马桶', x: Math.round(x), y: Math.round(y), w: Math.round(w), d: Math.round(d), rot: ins.rot });
      } else {
        items.push({ id: `shower_${items.length+1}`, type: 'shower', name: '淋浴区', x: Math.round(x), y: Math.round(y), w: Math.round(w), d: Math.round(d), rot: ins.rot });
      }
      return;
    }
    if (/D-电器/i.test(ins.layer)) {
      usedInsertIdx.add(idx);
      items.push({ id: `fridge_${items.length+1}`, type: 'fridge', name: '冰箱', x: Math.round(x), y: Math.round(y), w: Math.round(w), d: Math.round(d), height: 1850 });
      return;
    }
    if (!/furn|活动家具/i.test(ins.layer)) return;

    // Stove
    if (/灶/.test(ins.name)) {
      usedInsertIdx.add(idx);
      items.push({ id: `stove_${items.length+1}`, type: 'stove', name: '燃气灶', x: Math.round(x), y: Math.round(y), w: Math.round(w), d: Math.round(d) });
      return;
    }
    // Sofa (wide/tall ~850 x 2240)
    if ((w > 700 && w < 1100 && d > 1700) || (d > 700 && d < 1100 && w > 1700)) {
      usedInsertIdx.add(idx);
      items.push({
        id: `sofa_${items.length+1}`, type: 'sofa', name: '三人沙发',
        x: Math.round(x), y: Math.round(y), w: Math.round(w), d: Math.round(d),
        facing: w < d ? 'W' : 'S',
      });
      return;
    }
    // Chairs (approx 450~620 square)
    if (w >= 430 && w <= 640 && d >= 430 && d <= 640) {
      usedInsertIdx.add(idx);
      items.push({
        id: `chair_${items.length+1}`, type: 'chair', name: '椅',
        cx: Math.round(cx), cy: Math.round(cy), w: 480, d: 480, rot: ins.rot,
      });
      return;
    }
    // Potted plants (~260~420)
    if ((w >= 240 && w <= 420 && d >= 240 && d <= 420) || (w > 550 && w < 750 && d > 650 && d < 800 && cy < 1500)) {
      usedInsertIdx.add(idx);
      items.push({
        id: `plant_${items.length+1}`, type: 'plant', name: '绿植',
        cx: Math.round(cx), cy: Math.round(cy), r: Math.round(Math.min(w, d) / 2),
        tall: d > 550,
      });
      return;
    }
    // Kitchen sink block
    if (cx > 11000 && cy > 6300 && cy < 7600 && w > 550 && d > 400) {
      usedInsertIdx.add(idx);
      items.push({ id: `sink_${items.length+1}`, type: 'sink', name: '厨房水槽', x: Math.round(x), y: Math.round(y), w: Math.round(w), d: Math.round(d) });
      return;
    }
    // Angled Mobile TV block (rot != 0, near 移动电视)
    const tvLab = findLabel(/移动电视|电视/);
    if (tvLab && Math.hypot(cx - tvLab.x, cy - tvLab.y) < 1200 && (ins.rot % 90 !== 0)) {
      usedInsertIdx.add(idx);
      items.push({
        id: `mobile_tv_${items.length+1}`, type: 'mobile_tv', name: '移动电视',
        cx: Math.round(cx - 260), cy: Math.round(cy - 180), w: 1250, d: 180, rot: ins.rot,
      });
      return;
    }
  });

  // 2. Round dining table from circles on furniture layer
  const bigCircles = flat.circles.filter(c => /furn|活动家具/i.test(c.layer) && c.r >= 380 && c.r <= 800);
  bigCircles.forEach((c, idx) => {
    items.push({
      id: `dining_table_${idx+1}`, type: 'round_table', name: '圆餐桌',
      cx: Math.round(c.cx - ox), cy: Math.round(c.cy - oy), r: Math.round(c.r), height: 750,
    });
  });

  // 3. Standing AC from circles near 空调 label
  const acLab = findLabel(/空调/);
  if (acLab) {
    const acCirc = flat.circles.find(c => Math.hypot((c.cx - ox) - acLab.x, (c.cy - oy) - acLab.y) < 600 && c.r >= 150 && c.r <= 320);
    if (acCirc) {
      items.push({ id: 'ac_1', type: 'ac_cylinder', name: '立式空调', cx: Math.round(acCirc.cx - ox), cy: Math.round(acCirc.cy - oy), r: Math.round(acCirc.r), height: 1750 });
    }
  }

  // 4. Non-block architectural furniture clusters (beds, coffee table + rug, L-desk, kitchen counter, vanities, credenzas)
  const furnSegs = flat.segs.filter(s => /furn|活动家具/i.test(s.layer));
  // Detect beds & nightstands inside rooms with 主卧/次卧 labels
  // Check closed/large rectangles on furn layer directly from raw modelEnts (unexploded)
  const rawFurnPolys = [];
  // Helper: find axis-aligned bounding boxes of clean furniture sub-clusters by room zone
  const roomZones = [
    { name: '客厅', label: findLabel(/^客厅$/) },
    { name: '主卧', label: findLabel(/^主卧$/) },
    { name: '次卧', label: findLabel(/^次卧$/) },
    { name: '衣帽间/书房', label: findLabel(/衣帽间|书房/) },
    { name: '厨房', label: findLabel(/^厨房$/) },
    { name: '玄关', label: findLabel(/^玄关$/) },
    { name: '主卫', label: findLabel(/^主卫$/) },
    { name: '客卫', label: findLabel(/^客卫$/) },
  ];

  // Living room: rug + double coffee table + east/west credenzas
  const lr = roomZones.find(z => z.name === '客厅')?.label;
  if (lr) {
    // Living rug + coffee table centered west of sofa
    const sofa = items.find(i => i.type === 'sofa');
    if (sofa) {
      items.push({ id: 'rug_living', type: 'rug', name: '客厅地毯', x: sofa.x - 1600, y: sofa.y - 350, w: 2450, d: 3100 });
      items.push({ id: 'coffee_1', type: 'coffee_table', name: '主茶几', x: sofa.x - 1020, y: sofa.y + 620, w: 680, d: 680, height: 380 });
      items.push({ id: 'coffee_2', type: 'coffee_table', name: '副茶几', x: sofa.x - 1240, y: sofa.y + 1150, w: 560, d: 560, height: 430 });
      // North-east credenza behind/north of sofa
      items.push({ id: 'credenza_ne', type: 'low_cabinet', name: '客厅边柜', x: sofa.x + 420, y: sofa.y + sofa.d + 20, w: 420, d: 1200, height: 850 });
    }
    // West credenza & entry console
    const westCred = clusterBoxes(furnSegs.filter(s => (s.x1 - ox) > 4850 && (s.x1 - ox) < 5400 && (s.y1 - oy) > 3000 && (s.y1 - oy) < 4600)
      .map(s => ({ minx: Math.min(s.x1,s.x2)-ox, miny: Math.min(s.y1,s.y2)-oy, maxx: Math.max(s.x1,s.x2)-ox, maxy: Math.max(s.y1,s.y2)-oy })), 50);
    if (westCred[0]) {
      items.push({ id: 'credenza_w', type: 'low_cabinet', name: '客厅西边柜', x: Math.round(westCred[0].x), y: Math.round(westCred[0].y), w: Math.round(westCred[0].w), d: Math.round(westCred[0].h), height: 820 });
    }
  }

  // Entry console (玄关端景矮柜)
  const entryCred = clusterBoxes(furnSegs.filter(s => (s.x1 - ox) > 8300 && (s.x1 - ox) < 10200 && (s.y1 - oy) > 6450 && (s.y1 - oy) < 7100)
    .map(s => ({ minx: Math.min(s.x1,s.x2)-ox, miny: Math.min(s.y1,s.y2)-oy, maxx: Math.max(s.x1,s.x2)-ox, maxy: Math.max(s.y1,s.y2)-oy })), 60);
  if (entryCred[0]) {
    items.push({ id: 'entry_console', type: 'low_cabinet', name: '玄关端景柜', x: Math.round(entryCred[0].x), y: Math.round(entryCred[0].y), w: Math.round(entryCred[0].w), d: Math.round(entryCred[0].h), height: 860 });
  }

  // Master bed + nightstands (主卧)
  const mb = roomZones.find(z => z.name === '主卧')?.label;
  if (mb) {
    const mbSegs = furnSegs.filter(s => (s.x1 - ox) > 8900 && (s.x1 - ox) < 11800 && (s.y1 - oy) > 1200 && (s.y1 - oy) < 4300);
    if (mbSegs.length) {
      const xs = mbSegs.flatMap(s => [s.x1-ox, s.x2-ox]), ys = mbSegs.flatMap(s => [s.y1-oy, s.y2-oy]);
      const maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
      const cy = (minY + maxY) / 2;
      // Bed headboard against east wall (maxX)
      items.push({ id: 'bed_master', type: 'bed', name: '主卧双人床', x: Math.round(maxX - 2100), y: Math.round(cy - 900), w: 2100, d: 1800, headSide: 'E' });
      items.push({ id: 'ns_m1', type: 'nightstand', name: '主卧床头柜', x: Math.round(maxX - 500), y: Math.round(cy + 940), w: 480, d: 450, height: 520 });
      items.push({ id: 'ns_m2', type: 'nightstand', name: '主卧床头柜', x: Math.round(maxX - 500), y: Math.round(cy - 1390), w: 480, d: 450, height: 520 });
      items.push({ id: 'rug_master', type: 'rug', name: '主卧地毯', x: Math.round(maxX - 2550), y: Math.round(cy - 1350), w: 2300, d: 2700 });
    }
  }

  // Second bedroom bed + nightstand + desk (次卧)
  const sb = roomZones.find(z => z.name === '次卧')?.label;
  if (sb) {
    const sbSegs = furnSegs.filter(s => (s.x1 - ox) > 1850 && (s.x1 - ox) < 4000 && (s.y1 - oy) > 1000 && (s.y1 - oy) < 3700);
    if (sbSegs.length) {
      const xs = sbSegs.flatMap(s => [s.x1-ox, s.x2-ox]), ys = sbSegs.flatMap(s => [s.y1-oy, s.y2-oy]);
      const minX = Math.min(...xs), maxY = Math.max(...ys), minY = Math.min(...ys);
      // Bed headboard against west wall (minX)
      items.push({ id: 'bed_second', type: 'bed', name: '次卧双人床', x: Math.round(minX + 10), y: Math.round(maxY - 1950), w: 1950, d: 1500, headSide: 'W' });
      items.push({ id: 'ns_s1', type: 'nightstand', name: '次卧床头柜', x: Math.round(minX + 10), y: Math.round(maxY - 430), w: 450, d: 430, height: 520 });
      items.push({ id: 'desk_second', type: 'desk', name: '次卧书桌', x: Math.round(minX + 10), y: Math.round(minY + 10), w: 550, d: 1050, height: 750 });
    }
  }

  // Study / Cloakroom L-desk + low cabinet (衣帽间/书房)
  const st = roomZones.find(z => z.name === '衣帽间/书房')?.label;
  if (st) {
    items.push({ id: 'desk_study_w', type: 'desk', name: '书房转角书桌(西)', x: 840, y: 6950, w: 620, d: 1850, height: 750 });
    items.push({ id: 'desk_study_s', type: 'desk', name: '书房转角书桌(南)', x: 840, y: 6380, w: 2320, d: 600, height: 750 });
    items.push({ id: 'study_lowcab', type: 'low_cabinet', name: '书房矮柜', x: 3180, y: 6380, w: 380, d: 580, height: 750 });
  }

  // Kitchen U/L counter (厨房操作台)
  const kit = roomZones.find(z => z.name === '厨房')?.label;
  if (kit) {
    items.push({ id: 'kit_n', type: 'counter', name: '厨房灶台柜', x: 11380, y: 8360, w: 1740, d: 580, height: 850 });
    items.push({ id: 'kit_e', type: 'counter', name: '厨房东操作台', x: 12520, y: 6620, w: 600, d: 1760, height: 850 });
    items.push({ id: 'kit_s', type: 'counter', name: '厨房水槽柜', x: 11260, y: 6620, w: 1280, d: 600, height: 850 });
  }

  // Bathrooms: vanities & washing machine
  const washLab = findLabel(/洗衣机/);
  if (washLab) {
    items.push({ id: 'washer_1', type: 'washer', name: '洗衣机', x: 3680, y: 5470, w: 600, d: 620, height: 850 });
    items.push({ id: 'vanity_guest', type: 'vanity', name: '客卫洗面台', x: 4290, y: 5470, w: 540, d: 620, height: 840 });
  }
  const mVanLab = labels.find(l => /洗面台/.test(l.text) && l.x > 8000);
  if (mVanLab) {
    items.push({ id: 'vanity_master', type: 'vanity', name: '主卫洗面台', x: 10310, y: 4410, w: 1350, d: 540, height: 840 });
  }

  return items;
}

// Compute renovation diff (demolished vs new walls) between orig & layout
function computeRenovationDiff(origPolys, layoutPolys) {
  // Simple centroid/bbox matching to tag original vs newly added walls
  const polyBBox = (poly) => {
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    for (const [x, y] of poly) {
      if (x < minx) minx = x; if (x > maxx) maxx = x;
      if (y < miny) miny = y; if (y > maxy) maxy = y;
    }
    return { minx, miny, maxx, maxy, cx: (minx+maxx)/2, cy: (miny+maxy)/2, area: (maxx-minx)*(maxy-miny) };
  };
  const oBoxes = origPolys.map(polyBBox);
  const lBoxes = layoutPolys.map(polyBBox);

  const overlapRatio = (a, b) => {
    const ix = Math.max(0, Math.min(a.maxx, b.maxx) - Math.max(a.minx, b.minx));
    const iy = Math.max(0, Math.min(a.maxy, b.maxy) - Math.max(a.miny, b.miny));
    const inter = ix * iy;
    return inter / Math.max(1, Math.min(a.area, b.area));
  };

  const kept = [], added = [], demolished = [];
  layoutPolys.forEach((p, i) => {
    const best = Math.max(0, ...oBoxes.map(ob => overlapRatio(lBoxes[i], ob)));
    if (best > 0.35) kept.push(p);
    else added.push(p);
  });
  origPolys.forEach((p, i) => {
    const best = Math.max(0, ...lBoxes.map(lb => overlapRatio(oBoxes[i], lb)));
    if (best <= 0.35) demolished.push(p);
  });
  return { kept, added, demolished };
}

// Main CLI
const argv = process.argv.slice(2);
function getArg(name, def = null) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
}

const origPath = getArg('--orig');
const layoutPath = getArg('--layout');
const outPath = getArg('--out', 'data/scene.json');
const ceilingH = Number(getArg('--ceiling', '2800'));
const baySill = Number(getArg('--bay-sill', '650'));

if (!layoutPath) {
  console.error('Usage: node build_scene.mjs [--orig orig.dxf] --layout layout.dxf --out data/scene.json [--ceiling 2800] [--bay-sill 650]');
  process.exit(1);
}

const t0 = Date.now();
const layText = readDxfText(layoutPath);
const layRaw = parseDxfRaw(layText);
const layFlat = flattenEntities(layRaw.modelEnts, layRaw.blocks);

// Run SnapBuild v0.3.1 official engine on orig.dxf (cs.dwg) as 4-decimal SSOT for ALL walls & openings!
const archText = (origPath && fs.existsSync(origPath)) ? readDxfText(origPath) : layText;
const snapSchema = runSnapBuildV3(archText, path.basename(origPath || layoutPath), ceilingH);

// Compute exact 4-decimal alignment offset between layout.dxf and SnapBuild's origin
const archRaw = parseDxfRaw(archText);
const archFlat = flattenEntities(archRaw.modelEnts, archRaw.blocks);
const archOrigWallBox = getExactOrigWallMin(archFlat.segs);
const layOrigWallBox = getExactOrigWallMin(layFlat.segs);
// A point in archText is shifted by (snapSchema.origin.x, snapSchema.origin.y).
// layout.dxf is translated by (layOrigWallBox.minx - archOrigWallBox.minx, layOrigWallBox.miny - archOrigWallBox.miny) relative to archText.
const ox = snapSchema.origin.x + (layOrigWallBox.minx - archOrigWallBox.minx);
const oy = snapSchema.origin.y + (layOrigWallBox.miny - archOrigWallBox.miny);

// Preserve EXACT 4-decimal wallPolygons & outerPolygon from SnapBuild v0.3.1 (NO integer rounding!)
const snapWallPolys = (snapSchema.wallPolygons || []).map(wp => wp.polygon);

// Classify SnapBuild wall polygons into kept (original) vs added (new 80mm red walls) by matching against X-新建墙体 segments
const newWallSegs = layFlat.segs.filter(s => /^X-新建墙体$/i.test(s.layer));
const keptWalls = [], addedWalls = [];
for (const poly of snapWallPolys) {
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const [x, y] of poly) {
    if (x < minx) minx = x; if (x > maxx) maxx = x;
    if (y < miny) miny = y; if (y > maxy) maxy = y;
  }
  const cx = (minx + maxx) / 2, cy = (miny + maxy) / 2;
  const isNew = newWallSegs.some(s => {
    const sx = (s.x1 + s.x2) / 2 - ox, sy = (s.y1 + s.y2) / 2 - oy;
    return sx >= minx - 40 && sx <= maxx + 40 && sy >= miny - 40 && sy <= maxy + 40;
  }) && Math.min(maxx - minx, maxy - miny) < 1200;
  if (isNew) addedWalls.push(poly);
  else keptWalls.push(poly);
}

const origWalls = keptWalls;
const diff = { kept: keptWalls, added: addedWalls, demolished: [] };

const { doors, windows } = buildExactOpenings(snapSchema, layFlat, ox, oy, ceilingH, baySill);
const cabinets = extractCabinets(layFlat, ox, oy, ceilingH);
const furniture = extractFurniture(layFlat, ox, oy, baySill);

// Room labels
const mainRoomNames = new Set(['客厅', '餐厅', '玄关', '厨房', '阳台', '主卧', '次卧', '主卫', '客卫', '衣帽间/书房']);
const rooms = layFlat.labels
  .filter(l => mainRoomNames.has(l.text))
  .map(l => ({ name: l.text, x: Math.round(l.x - ox), y: Math.round(l.y - oy) }));

// Build default guided walkthrough path & 4 locked 16:9 hero viewpoints (in mm, Z=up; web converts to Three.js Y-up meters)
// Coordinates: x in [0..13379], y in [0..9199] (north=+y, south=0)
const walkthroughPath = [
  { name: '入户玄关', x: 9300, y: 8300, look: [7200, 7400] },
  { name: '餐厅中心', x: 6450, y: 7300, look: [6450, 3200] },
  { name: '客厅全景', x: 6250, y: 5000, look: [6550, 1400] },
  { name: '南阳台采光', x: 6400, y: 1750, look: [6400, 5600] },
  { name: '公区过道', x: 7500, y: 6500, look: [9200, 6200] },
  { name: '主卧套间', x: 9000, y: 5300, look: [10400, 1800] },
  { name: '客餐厅回廊', x: 6200, y: 7100, look: [4200, 7100] },
  { name: '衣帽间/书房', x: 4100, y: 7150, look: [1800, 7800] },
];

const heroViews = [
  {
    id: 'living_dining',
    title: '客餐厅大横贯 · 移动电视与南阳台',
    subtitle: '从北向南贯通视角，展示圆形餐区、东侧直排沙发、西侧斜摆移动电视与南向落地纱帘采光',
    avatarPos: [6250, 6950],
    eye: [6250, 6950, 1450],
    lookAt: [6650, 1400, 1180],
    fov: 54,
    dayImage: 'renders/living_dining_day.jpg',
    nightImage: 'renders/living_dining_night.jpg',
    materials: [
      { ratio: '50%', label: '墙顶地壳体', desc: '奶油白微水泥墙顶 + 蜜糖樱桃木窗帘盒/半高护墙 + 田字拼原木地板' },
      { ratio: '35%', label: '主家具软装', desc: '深普鲁士蓝圆润沙发 + 蜜糖木套奶油白门板边柜 + 砖红流苏编织地毯' },
      { ratio: '15%', label: '点睛氛围', desc: '包豪斯镀铬轮式木抽屉移动电视 + 铁锈红壁灯 + 现代抽象画与橄榄树' },
    ],
    flowPromptDay: 'Interior architectural photography, strictly preserving exact 1:1 perspective, walls, openings, floor-to-ceiling south balcony window straight ahead, 3-seat sofa along the LEFT east wall, angled freestanding mobile TV along the RIGHT west side, and nesting coffee tables in center from reference white model image 1. Warm minimalist contemporary residential style, matte warm-white plaster walls (#F4F1EA), natural light oak wood flooring, cream linen 3-seat sofa, minimalist double nesting coffee tables, sheer white curtains filtering natural afternoon daylight, soft architectural shadows, 24mm lens, eye-level 1.45m, ultra-clean editorial photography, 2K, 16:9. Do NOT alter wall geometry, window frame, or furniture positions.',
    flowPromptNight: 'Exact same camera angle, perspective, furniture, textures, and composition as reference daylight photo 1, transformed into cozy blue-hour evening atmosphere. Warm 2700K indirect LED cove lighting along ceiling and curtain pelmet, warm floor lamp glow beside sofa, soft ambient moonlight blue sky outside balcony glass, zero shift in geometry or furniture placement, architectural night photography, 2K, 16:9.',
  },
  {
    id: 'master_bedroom',
    title: '主卧套间 · 650mm 飘窗与次净衣区',
    subtitle: '步入主卧套间视角，展现 2m 主床、双侧床头柜、南向 650mm 采光飘窗及右侧嵌入式收纳格',
    avatarPos: [8780, 4450],
    eye: [8780, 4450, 1420],
    lookAt: [10550, 1300, 1100],
    fov: 54,
    dayImage: 'renders/master_bedroom_day.jpg',
    nightImage: 'renders/master_bedroom_night.jpg',
    materials: [
      { ratio: '50%', label: '墙顶地壳体', desc: '奶油白艺术漆 + 连续蜜糖木半高护墙转角包 650mm 飘窗 + 田字拼地板' },
      { ratio: '35%', label: '主家具软装', desc: '低矮原木平台床 + 灰褐/雾蓝拼色针织搭毯 + 包豪斯砖红床头柜' },
      { ratio: '15%', label: '点睛氛围', desc: '凹角普鲁士蓝竖条窑变砖壁龛 + 3000K 洗墙暖光 + 白纱罗马帘' },
    ],
    flowPromptDay: 'Interior architectural photography of a serene master bedroom, strictly locked 1:1 to reference white model image 1: bed headboard on the LEFT east wall with twin nightstands, 650mm high bay window ahead on south wall with side recessed cabinet on the left corner, exact wall and opening proportions. Warm oatmeal matte walls (#EDE8E0), natural oak flooring, soft beige upholstered bed with crisp linen bedding, sheer curtains diffusing warm morning sunlight, 24mm lens, eye-level 1.42m, 2K, 16:9. Do NOT move bed, bay window, or walls.',
    flowPromptNight: 'Exact same master bedroom camera angle, furniture, and textiles as reference daylight photo 1, transformed to tranquil night mood. Warm 2700K pendant bedside lamps and hidden headboard grazing light strip, deep twilight blue outside the 650mm bay window, cozy intimate shadows, 0% geometry drift, 2K, 16:9.',
  },
  {
    id: 'study_cloakroom',
    title: '衣帽间 / 书房 · 整排通顶柜与 L 型书桌',
    subtitle: '推门向西望去，北墙 4.1m 整排通顶衣柜与转角双人书桌区一体化收纳办公空间',
    avatarPos: [4420, 7050],
    eye: [4420, 7050, 1450],
    lookAt: [1650, 7900, 1200],
    fov: 56,
    dayImage: 'renders/study_cloakroom_day.jpg',
    nightImage: 'renders/study_cloakroom_night.jpg',
    materials: [
      { ratio: '50%', label: '墙顶地壳体', desc: '奶油白平顶 + 蜜糖木框套奶油白门板通顶衣柜（原木圆拉手）+ 田字拼地板' },
      { ratio: '35%', label: '主家具软装', desc: '蜜糖橡木 L 型转角书桌 + 包豪斯钢管焦糖皮书椅 + 悬挑实木书架' },
      { ratio: '15%', label: '点睛氛围', desc: '经典砖红 PH 小台灯 + 衣柜顶部与层板 3000K 暗藏暖光 + 白纱罗马帘' },
    ],
    flowPromptDay: 'Interior architectural photography of a combined walk-in closet and home study, strictly locked 1:1 to reference white model image 1: full-height handleless wardrobe wall along north right side, L-shaped wooden desk along west and south walls with ergonomic study chairs and south window. Warm off-white matte cabinetry (#F2EFE9), natural walnut desk top, soft daylight from left window, clean minimalist lines, 24mm lens, 2K, 16:9. Preserve exact cabinet and desk geometry.',
    flowPromptNight: 'Exact same study and walk-in closet photo as reference daylight image 1 in evening lighting. Warm 2700K linear LED shelf/desk task lighting and recessed ceiling spots, soft night sky outside window, zero change in wardrobe doors, desk, or chairs, 2K, 16:9.',
  },
  {
    id: 'kitchen_entry',
    title: '玄关与厨房 · 三联动推拉门与餐厨互动',
    subtitle: '从餐厅向东望向入户玄关、洞洞板端景与通透三联动玻璃推拉门厨房',
    avatarPos: [7600, 7750],
    eye: [7600, 7750, 1450],
    lookAt: [12200, 7850, 1250],
    fov: 54,
    dayImage: 'renders/kitchen_entry_day.jpg',
    nightImage: 'renders/kitchen_entry_night.jpg',
    materials: [
      { ratio: '50%', label: '墙顶地壳体', desc: '蜜糖木套框入户门 + 深普鲁士蓝格子三联动玻璃门 + 实木顶梁' },
      { ratio: '35%', label: '主家具软装', desc: '蜜糖樱桃木厨房下柜 + 浅灰岩板台面 + 奶油白吊柜与内嵌冰箱' },
      { ratio: '15%', label: '点睛氛围', desc: '菱形纸艺柔光壁灯 + 龟背竹盆栽 + 手工浅灰竖条防溅砖' },
    ],
    flowPromptDay: 'Interior architectural photography looking from dining room east toward entry foyer and kitchen, strictly locked 1:1 to reference white model image 1: ultra-slim black-framed 3-panel glass sliding door separating foyer and kitchen, U-shaped minimalist kitchen cabinetry with tall cabinet and stove, entry console with greenery on right. Warm minimal palette, light grey sintered stone countertops, natural daylight from kitchen south window, 24mm lens, 2K, 16:9. Keep exact door frame and cabinet geometry.',
    flowPromptNight: 'Exact same entry and kitchen view as reference daylight photo 1 transformed to warm evening lighting. 3000K under-cabinet task strip light illuminating kitchen counter, warm ceiling downlights reflecting softly on glass sliding door, zero shift in geometry or cabinets, 2K, 16:9.',
  },
];

const scene = {
  meta: {
    title: '南北通透三居室 · 3D 交互空间提案',
    generatedAt: new Date().toISOString(),
    parseTimeMs: Date.now() - t0,
    ceilingHeight: ceilingH,
    bayWindowSill: baySill,
    engine: 'SnapBuild v0.3.1 (4-decimal exact)',
    grossArea: snapSchema.metrics?.grossArea || null,
    netArea: snapSchema.metrics?.netArea || null,
    bounds: { w: Number(snapSchema.bounds.maxX.toFixed(4)), h: Number(snapSchema.bounds.maxY.toFixed(4)) },
    stats: {
      origWallCount: origWalls.length,
      keptWallCount: diff.kept.length,
      addedWallCount: diff.added.length,
      demolishedWallCount: diff.demolished.length,
      doorCount: doors.length,
      windowCount: windows.length,
      cabinetCount: cabinets.length,
      furnitureCount: furniture.length,
      roomCount: rooms.length,
    },
  },
  outerPolygon: snapSchema.outerPolygon,
  walls: {
    original: origWalls,
    kept: diff.kept,
    added: diff.added,
    demolished: diff.demolished,
  },
  doors,
  windows,
  cabinets,
  furniture,
  rooms,
  walkthroughPath,
  heroViews,
};

fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
fs.writeFileSync(path.resolve(outPath), JSON.stringify(scene, null, 2), 'utf8');
console.log('=== Scene JSON Generated ===');
console.log(JSON.stringify(scene.meta, null, 2));
