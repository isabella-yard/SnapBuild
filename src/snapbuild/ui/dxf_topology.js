/**
 * 秒筑 (SnapBuild) v0.2 - 纯本地 0 Token CAD 拓扑识别引擎
 * 核心架构：
 * 1. 闭合多边形墙体直拉（Planar Wall Polygon）：直接追踪 CAD 墙体闭合环 + 孤立端头智能封口，
 *    彻底根治转角交叉叠影、丁字口细缝与短墙垛漏生成；对无端头双线草图自动降级平行双线兜底。
 * 2. 门弧 H→S 精确矢量定位：通过 90° 开门圆弧圆心 H 与门扇线段唯一判定门扇打开位 L 与关门框位 S，
 *    真实门洞 = H→S，再吸附两侧墙垛端头实测墙厚与中线，彻底杜绝门偏位到旁边垂直墙。
 * 3. 精细栅格泛洪：以真实墙体多边形 + 门窗封口光栅化，精确测算凹凸异形户型的建筑面积与套内面积。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SnapBuildTopology = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_PARAMS = {
    floorHeight: 2800,
    doorHeight: 2100,
    sillHeight: 900,
    windowHeight: 1500,
    ceilingThickness: 240
  };

  // ---------------- 1. 图层语义分类 ----------------
  const IGNORE_LAYER_RE = /(dim|标注|尺寸|axis|轴|text|文字|furn|家具|hatch|填充|light|灯|outlet|插座|switched|开关|ttlb|图框|sign|索引|clng|天花|eqpm|洁具|电器|fire|消防|note|说明|grid|标高|elev|立面|defpoints|门套)/i;
  const WALL_LAYER_RE   = /(^1-wall$|^2-wall$|wall|墙|砌体|结构柱|剪力墙)/i;
  const DOOR_LAYER_RE   = /(^2-door$|^0-door$|door|门)/i;
  const WINDOW_LAYER_RE = /(^1-window-glaz$|^2-window$|win|窗|glaz|幕墙|玻璃)/i;

  function classifyLayer(layerName, blockName) {
    const raw = String(layerName || '0').trim();
    const blk = String(blockName || '').trim();
    if (IGNORE_LAYER_RE.test(raw)) return 'ignore';
    if (WALL_LAYER_RE.test(raw)) return 'wall';
    if (DOOR_LAYER_RE.test(raw)) return 'door';
    if (WINDOW_LAYER_RE.test(raw)) return 'window';
    if (DOOR_LAYER_RE.test(blk)) return 'door';
    if (WINDOW_LAYER_RE.test(blk)) return 'window';
    return 'unknown';
  }

  // ---------------- 2. ASCII DXF 解析器 ----------------
  function parseDxfPairs(text) {
    const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const pairs = [];
    for (let i = 0; i + 1 < lines.length; i += 2) {
      const code = parseInt(lines[i].trim(), 10);
      if (Number.isNaN(code)) continue;
      pairs.push([code, lines[i + 1].trim()]);
    }
    return pairs;
  }

  function parseEntityStream(pairs, startIdx, endMarker) {
    const entities = [];
    let i = startIdx;
    while (i < pairs.length) {
      const [code, val] = pairs[i];
      if (code === 0 && (val === endMarker || val === 'ENDSEC' || val === 'ENDBLK' || val === 'EOF')) {
        return { entities, nextIndex: i };
      }
      if (code === 0) {
        const type = val;
        i++;
        if (type === 'LINE') {
          const e = { type: 'LINE', layer: '0', x1: 0, y1: 0, x2: 0, y2: 0 };
          while (i < pairs.length && pairs[i][0] !== 0) {
            const [c, v] = pairs[i++];
            if (c === 8) e.layer = v;
            else if (c === 10) e.x1 = parseFloat(v);
            else if (c === 20) e.y1 = parseFloat(v);
            else if (c === 11) e.x2 = parseFloat(v);
            else if (c === 21) e.y2 = parseFloat(v);
          }
          entities.push(e);
        } else if (type === 'LWPOLYLINE') {
          const e = { type: 'LWPOLYLINE', layer: '0', closed: false, points: [] };
          let curX = null;
          while (i < pairs.length && pairs[i][0] !== 0) {
            const [c, v] = pairs[i++];
            if (c === 8) e.layer = v;
            else if (c === 70) e.closed = (parseInt(v, 10) & 1) === 1;
            else if (c === 10) curX = parseFloat(v);
            else if (c === 20 && curX !== null) {
              e.points.push([curX, parseFloat(v)]);
              curX = null;
            }
          }
          entities.push(e);
        } else if (type === 'POLYLINE') {
          const e = { type: 'LWPOLYLINE', layer: '0', closed: false, points: [] };
          while (i < pairs.length && pairs[i][0] !== 0) {
            const [c, v] = pairs[i++];
            if (c === 8) e.layer = v;
            else if (c === 70) e.closed = (parseInt(v, 10) & 1) === 1;
          }
          while (i < pairs.length) {
            if (pairs[i][0] === 0 && pairs[i][1] === 'SEQEND') {
              i++;
              while (i < pairs.length && pairs[i][0] !== 0) i++;
              break;
            }
            if (pairs[i][0] === 0 && pairs[i][1] === 'VERTEX') {
              i++;
              let vx = 0, vy = 0;
              while (i < pairs.length && pairs[i][0] !== 0) {
                const [c, v] = pairs[i++];
                if (c === 10) vx = parseFloat(v);
                else if (c === 20) vy = parseFloat(v);
              }
              e.points.push([vx, vy]);
            } else {
              break;
            }
          }
          entities.push(e);
        } else if (type === 'ARC') {
          const e = { type: 'ARC', layer: '0', cx: 0, cy: 0, r: 0, startAngle: 0, endAngle: 0 };
          while (i < pairs.length && pairs[i][0] !== 0) {
            const [c, v] = pairs[i++];
            if (c === 8) e.layer = v;
            else if (c === 10) e.cx = parseFloat(v);
            else if (c === 20) e.cy = parseFloat(v);
            else if (c === 40) e.r = parseFloat(v);
            else if (c === 50) e.startAngle = parseFloat(v);
            else if (c === 51) e.endAngle = parseFloat(v);
          }
          entities.push(e);
        } else if (type === 'INSERT') {
          const e = { type: 'INSERT', layer: '0', name: '', x: 0, y: 0, sx: 1, sy: 1, rot: 0 };
          while (i < pairs.length && pairs[i][0] !== 0) {
            const [c, v] = pairs[i++];
            if (c === 8) e.layer = v;
            else if (c === 2) e.name = v;
            else if (c === 10) e.x = parseFloat(v);
            else if (c === 20) e.y = parseFloat(v);
            else if (c === 41) e.sx = parseFloat(v);
            else if (c === 42) e.sy = parseFloat(v);
            else if (c === 50) e.rot = parseFloat(v);
          }
          entities.push(e);
        } else {
          while (i < pairs.length && pairs[i][0] !== 0) i++;
        }
      } else {
        i++;
      }
    }
    return { entities, nextIndex: i };
  }

  function extractFromDxfText(dxfText) {
    const pairs = parseDxfPairs(dxfText);
    const blocks = {};
    let rootEntities = [];
    let i = 0;

    while (i < pairs.length) {
      const [code, val] = pairs[i];
      if (code === 0 && val === 'SECTION' && i + 1 < pairs.length && pairs[i + 1][0] === 2) {
        const secName = pairs[i + 1][1];
        i += 2;
        if (secName === 'BLOCKS') {
          while (i < pairs.length) {
            if (pairs[i][0] === 0 && pairs[i][1] === 'ENDSEC') { i++; break; }
            if (pairs[i][0] === 0 && pairs[i][1] === 'BLOCK') {
              i++;
              let blkName = '', bx = 0, by = 0;
              while (i < pairs.length && pairs[i][0] !== 0) {
                const [c, v] = pairs[i++];
                if (c === 2) blkName = v;
                else if (c === 10) bx = parseFloat(v);
                else if (c === 20) by = parseFloat(v);
              }
              const res = parseEntityStream(pairs, i, 'ENDBLK');
              blocks[blkName] = { bx, by, entities: res.entities };
              i = res.nextIndex + 1;
            } else {
              i++;
            }
          }
        } else if (secName === 'ENTITIES') {
          const res = parseEntityStream(pairs, i, 'ENDSEC');
          rootEntities = res.entities;
          i = res.nextIndex + 1;
        }
      } else {
        i++;
      }
    }

    const segments = [];
    const arcs = [];

    function transformPt(x, y, mat) {
      return [mat.a * x + mat.c * y + mat.e, mat.b * x + mat.d * y + mat.f];
    }
    function composeMat(m1, m2) {
      return {
        a: m1.a * m2.a + m1.c * m2.b, b: m1.b * m2.a + m1.d * m2.b,
        c: m1.a * m2.c + m1.c * m2.d, d: m1.b * m2.c + m1.d * m2.d,
        e: m1.a * m2.e + m1.c * m2.f + m1.e, f: m1.b * m2.e + m1.d * m2.f + m1.f
      };
    }

    function flattenEntities(list, mat, inheritedLayer, inheritedBlock, depth) {
      if (depth > 6) return;
      for (const e of list) {
        const layer = (e.layer && e.layer !== '0') ? e.layer : (inheritedLayer || e.layer || '0');
        if (e.type === 'LINE') {
          const p1 = transformPt(e.x1, e.y1, mat);
          const p2 = transformPt(e.x2, e.y2, mat);
          if (Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) > 1e-4) {
            segments.push({ x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1], layer, block: inheritedBlock || '' });
          }
        } else if (e.type === 'LWPOLYLINE' && e.points.length >= 2) {
          const pts = e.points.map(p => transformPt(p[0], p[1], mat));
          for (let k = 0; k < pts.length - 1; k++) {
            if (Math.hypot(pts[k + 1][0] - pts[k][0], pts[k + 1][1] - pts[k][1]) > 1e-4) {
              segments.push({ x1: pts[k][0], y1: pts[k][1], x2: pts[k + 1][0], y2: pts[k + 1][1], layer, block: inheritedBlock || '' });
            }
          }
          if (e.closed && pts.length > 2) {
            const p1 = pts[pts.length - 1], p2 = pts[0];
            if (Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) > 1e-4) {
              segments.push({ x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1], layer, block: inheritedBlock || '' });
            }
          }
        } else if (e.type === 'ARC') {
          const cp = transformPt(e.cx, e.cy, mat);
          const scale = Math.hypot(mat.a, mat.b);
          const rotDeg = Math.atan2(mat.b, mat.a) * 180 / Math.PI;
          arcs.push({
            cx: cp[0], cy: cp[1], r: e.r * scale,
            startAngle: e.startAngle + rotDeg, endAngle: e.endAngle + rotDeg,
            layer, block: inheritedBlock || ''
          });
        } else if (e.type === 'INSERT' && blocks[e.name]) {
          const blk = blocks[e.name];
          const rad = (e.rot || 0) * Math.PI / 180;
          const cos = Math.cos(rad), sin = Math.sin(rad);
          const sx = e.sx || 1, sy = e.sy || 1;
          const localMat = {
            a: cos * sx, b: sin * sx, c: -sin * sy, d: cos * sy,
            e: e.x - (cos * sx * blk.bx - sin * sy * blk.by),
            f: e.y - (sin * sx * blk.bx + cos * sy * blk.by)
          };
          flattenEntities(blk.entities, composeMat(mat, localMat), layer, e.name, depth + 1);
        }
      }
    }

    flattenEntities(rootEntities, { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }, '0', '', 0);
    return { segments, arcs };
  }

  // ---------------- 3. 基础几何工具 ----------------
  function normAngle(dx, dy) {
    let a = Math.atan2(dy, dx);
    if (a < 0) a += Math.PI;
    if (a >= Math.PI - 1e-6) a = 0;
    return a;
  }

  function angleDiff(a1, a2) {
    let d = Math.abs(a1 - a2);
    if (d > Math.PI / 2) d = Math.PI - d;
    return d;
  }

  function roundMm(v) {
    return Math.round(v * 10) / 10;
  }

  function polygonSignedArea(pts) {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const p1 = pts[i], p2 = pts[(i + 1) % pts.length];
      a += p1[0] * p2[1] - p2[0] * p1[1];
    }
    return a * 0.5;
  }

  function pointInPolygon(px, py, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1];
      const xj = poly[j][0], yj = poly[j][1];
      const intersect = ((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi + 1e-12) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function pointToSegDist(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-9) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / l2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function cleanPolygonVertices(pts) {
    if (!pts || pts.length < 3) return [];
    const out = [];
    for (const p of pts) {
      if (out.length === 0 || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) > 1.5) {
        out.push([roundMm(p[0]), roundMm(p[1])]);
      }
    }
    if (out.length > 2 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= 1.5) {
      out.pop();
    }
    // 去除共线冗余中点
    const clean = [];
    const n = out.length;
    for (let i = 0; i < n; i++) {
      const prev = out[(i - 1 + n) % n];
      const cur = out[i];
      const next = out[(i + 1) % n];
      const v1x = cur[0] - prev[0], v1y = cur[1] - prev[1];
      const v2x = next[0] - cur[0], v2y = next[1] - cur[1];
      const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
      if (l1 < 1e-3 || l2 < 1e-3) continue;
      const sinA = Math.abs(v1x * v2y - v1y * v2x) / (l1 * l2);
      if (sinA > 0.005) clean.push(cur);
    }
    if (clean.length < 3) return [];
    if (polygonSignedArea(clean) < 0) clean.reverse();
    return clean;
  }

  // ---------------- 4. 闭合墙体多边形追踪引擎（Planar Wall Polygon） ----------------
  function extractWallPolygons(wallSegs) {
    // 1) 打断 T 型交点（端点落在线段内）与 X 型十字交点（两线段中部相交）
    const baseSegs = wallSegs.filter(s => Math.hypot(s.x2 - s.x1, s.y2 - s.y1) >= 2.0);
    const splitPoints = baseSegs.map(() => []);

    for (let i = 0; i < baseSegs.length; i++) {
      const a = baseSegs[i];
      const ax = a.x2 - a.x1, ay = a.y2 - a.y1;
      const alen = Math.hypot(ax, ay);
      const ends = [[a.x1, a.y1], [a.x2, a.y2]];
      for (let j = 0; j < baseSegs.length; j++) {
        if (i === j) continue;
        const b = baseSegs[j];
        const bx = b.x2 - b.x1, by = b.y2 - b.y1;
        const blen = Math.hypot(bx, by);
        if (blen < 10) continue;

        // T 型端点吸附打断
        for (const [px, py] of ends) {
          const t = ((px - b.x1) * bx + (py - b.y1) * by) / (blen * blen);
          if (t > 0.01 && t < 0.99) {
            const projX = b.x1 + t * bx, projY = b.y1 + t * by;
            if (Math.hypot(px - projX, py - projY) <= 4.0) {
              splitPoints[j].push({ t, x: projX, y: projY });
            }
          }
        }

        // X 型十字相交打断（仅 j > i 算一次）
        if (j > i && alen >= 10) {
          const denom = ax * by - ay * bx;
          if (Math.abs(denom) > 1e-4) {
            const dx = b.x1 - a.x1, dy = b.y1 - a.y1;
            const ta = (dx * by - dy * bx) / denom;
            const tb = (dx * ay - dy * ax) / denom;
            if (ta > 0.005 && ta < 0.995 && tb > 0.005 && tb < 0.995) {
              const ix = a.x1 + ta * ax, iy = a.y1 + ta * ay;
              splitPoints[i].push({ t: ta, x: ix, y: iy });
              splitPoints[j].push({ t: tb, x: ix, y: iy });
            }
          }
        }
      }
    }

    const splitSegs = [];
    for (let i = 0; i < baseSegs.length; i++) {
      const s = baseSegs[i];
      const sp = splitPoints[i];
      if (sp.length === 0) {
        splitSegs.push(s);
      } else {
        sp.sort((a, b) => a.t - b.t);
        let cx = s.x1, cy = s.y1;
        for (const p of sp) {
          if (Math.hypot(p.x - cx, p.y - cy) >= 2.0) {
            splitSegs.push({ x1: cx, y1: cy, x2: p.x, y2: p.y, layer: s.layer });
            cx = p.x; cy = p.y;
          }
        }
        if (Math.hypot(s.x2 - cx, s.y2 - cy) >= 2.0) {
          splitSegs.push({ x1: cx, y1: cy, x2: s.x2, y2: s.y2, layer: s.layer });
        }
      }
    }

    // 2) 建立顶点容差图（容差 4mm 合并节点）
    const ptTol = 4.0;
    const pts = [];
    function getPtId(x, y) {
      for (let i = 0; i < pts.length; i++) {
        if (Math.hypot(pts[i][0] - x, pts[i][1] - y) <= ptTol) return i;
      }
      pts.push([x, y]);
      return pts.length - 1;
    }

    const adj = new Map();
    const edgeSet = new Set();
    function addEdge(u, v) {
      if (u === v) return;
      const k = u < v ? `${u}_${v}` : `${v}_${u}`;
      if (edgeSet.has(k)) return;
      edgeSet.add(k);
      if (!adj.has(u)) adj.set(u, []);
      if (!adj.has(v)) adj.set(v, []);
      adj.get(u).push(v);
      adj.get(v).push(u);
    }

    for (const s of splitSegs) {
      addEdge(getPtId(s.x1, s.y1), getPtId(s.x2, s.y2));
    }

    // 3) 孤立端点智能封口（修补 <= 350mm 的微小缺口与未画封口线的墙端头）
    // 第一轮：优先闭合极小微缝（<= 45mm）
    // 第二轮：将剩余度数为 1 的开放墙头按最近邻（<= 360mm）配对封口
    const capPasses = [45, 360];
    for (const maxCapDist of capPasses) {
      const deg1 = [];
      for (const [u, nbs] of adj.entries()) {
        if (nbs.length === 1) deg1.push(u);
      }
      if (deg1.length < 2) continue;

      const candPairs = [];
      for (let i = 0; i < deg1.length; i++) {
        for (let j = i + 1; j < deg1.length; j++) {
          const u = deg1[i], v = deg1[j];
          const d = Math.hypot(pts[u][0] - pts[v][0], pts[u][1] - pts[v][1]);
          if (d <= maxCapDist && d >= 1.0) {
            candPairs.push({ u, v, d });
          }
        }
      }
      candPairs.sort((a, b) => a.d - b.d);

      const paired = new Set();
      for (const p of candPairs) {
        if (paired.has(p.u) || paired.has(p.v)) continue;
        paired.add(p.u);
        paired.add(p.v);
        addEdge(p.u, p.v);
      }
    }

    // 4) 剥离悬空度数为 1 的毛刺枝条
    let pruned = true;
    while (pruned) {
      pruned = false;
      for (const [u, nbs] of adj.entries()) {
        if (nbs.length === 1) {
          const v = nbs[0];
          adj.delete(u);
          const vn = adj.get(v);
          if (vn) {
            const idx = vn.indexOf(u);
            if (idx >= 0) vn.splice(idx, 1);
          }
          pruned = true;
        }
      }
    }

    // 5) 提取平面最小面（Half-Edge 左转追踪，完美兼容普通闭合环与 T/十字共享边多边形）
    const directedEdges = [];
    const halfEdgeIndex = new Map();
    for (const [u, nbs] of adj.entries()) {
      for (const v of nbs) {
        const idx = directedEdges.length;
        directedEdges.push({ u, v, used: false });
        halfEdgeIndex.set(`${u}_${v}`, idx);
      }
    }

    // 为每个顶点按极角逆时针排序邻接点
    const sortedNeighbors = new Map();
    for (const [u, nbs] of adj.entries()) {
      const sorted = nbs.slice().sort((a, b) => {
        const angA = Math.atan2(pts[a][1] - pts[u][1], pts[a][0] - pts[u][0]);
        const angB = Math.atan2(pts[b][1] - pts[u][1], pts[b][0] - pts[u][0]);
        return angA - angB;
      });
      sortedNeighbors.set(u, sorted);
    }

    const wallPolygons = [];
    for (let i = 0; i < directedEdges.length; i++) {
      if (directedEdges[i].used) continue;

      const facePts = [];
      let curIdx = i;
      let guard = 0;
      let closed = false;

      while (guard++ < 5000) {
        const he = directedEdges[curIdx];
        if (he.used) break;
        he.used = true;
        facePts.push(pts[he.u]);

        const nbs = sortedNeighbors.get(he.v);
        if (!nbs || nbs.length < 2) break;
        const backPos = nbs.indexOf(he.u);
        if (backPos < 0) break;
        // 在逆时针邻接表里取前一项 = 最紧左转（最小逆时针内面）
        const nextV = nbs[(backPos - 1 + nbs.length) % nbs.length];
        const nextIdx = halfEdgeIndex.get(`${he.v}_${nextV}`);
        if (nextIdx === undefined) break;
        if (nextIdx === i) {
          closed = true;
          break;
        }
        curIdx = nextIdx;
      }

      if (!closed || facePts.length < 3) continue;
      const area = polygonSignedArea(facePts);
      // 正面积为内面（逆时针）；过滤掉整个建筑外边界无限面（负面积）和巨大房间误判面
      if (area > 5000) { // >= 0.005 ㎡
        const cleaned = cleanPolygonVertices(facePts);
        if (cleaned.length >= 3) {
          // 检验是否真的是“瘦长墙体多边形”而不是一个完整的 15 ㎡ 房间闭环
          let perim = 0;
          for (let k = 0; k < cleaned.length; k++) {
            const p1 = cleaned[k], p2 = cleaned[(k + 1) % cleaned.length];
            perim += Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
          }
          // 墙体特征厚度估算：2 * area / perim <= 550mm（正常房间 4m x 4m 的 2A/P = 2000mm）
          const estThick = (2 * area) / Math.max(perim, 1);
          if (estThick <= 650) {
            wallPolygons.push(cleaned);
          }
        }
      }
    }

    return wallPolygons;
  }

  // 从所有闭合墙体多边形中收集全部边界边（供门窗吸附实测墙厚与墙中线）
  function collectWallBoundaryEdges(wallPolygons) {
    const edges = [];
    for (const poly of wallPolygons) {
      for (let i = 0; i < poly.length; i++) {
        const p1 = poly[i], p2 = poly[(i + 1) % poly.length];
        const len = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
        if (len < 10) continue;
        edges.push({
          x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1],
          mx: (p1[0] + p2[0]) * 0.5, my: (p1[1] + p2[1]) * 0.5,
          len,
          ang: normAngle(p2[0] - p1[0], p2[1] - p1[1])
        });
      }
    }
    return edges;
  }

  // ---------------- 5. 兜底方案：无封口双线草图转闭合墙体多边形 ----------------
  function extractFallbackWallPolygons(wallSegs) {
    const angleTol = 2.5 * Math.PI / 180;
    const minThick = 75, maxThick = 420, minOv = 150;
    const segs = wallSegs.filter(s => Math.hypot(s.x2 - s.x1, s.y2 - s.y1) >= minOv).map(s => {
      const ang = normAngle(s.x2 - s.x1, s.y2 - s.y1);
      const ux = Math.cos(ang), uy = Math.sin(ang);
      const nx = -uy, ny = ux;
      const t1 = s.x1 * ux + s.y1 * uy, t2 = s.x2 * ux + s.y2 * uy;
      return {
        ...s, ang, ux, uy, nx, ny,
        n: ((s.x1 + s.x2) * 0.5) * nx + ((s.y1 + s.y2) * 0.5) * ny,
        tMin: Math.min(t1, t2), tMax: Math.max(t1, t2)
      };
    });

    const polys = [];
    const used = new Set();
    for (let i = 0; i < segs.length; i++) {
      const a = segs[i];
      for (let j = i + 1; j < segs.length; j++) {
        const b = segs[j];
        if (angleDiff(a.ang, b.ang) > angleTol) continue;
        const dn = (((b.x1 + b.x2) * 0.5) * a.nx + ((b.y1 + b.y2) * 0.5) * a.ny) - a.n;
        const thick = Math.abs(dn);
        if (thick < minThick || thick > maxThick) continue;
        const bt1 = b.x1 * a.ux + b.y1 * a.uy, bt2 = b.x2 * a.ux + b.y2 * a.uy;
        const ov0 = Math.max(a.tMin, Math.min(bt1, bt2));
        const ov1 = Math.min(a.tMax, Math.max(bt1, bt2));
        if (ov1 - ov0 < Math.max(minOv, thick * 0.9)) continue;
        const key = `${i}_${j}`;
        if (used.has(key)) continue;
        used.add(key);

        const midN = a.n + dn * 0.5;
        const ht = thick * 0.5;
        const rect = cleanPolygonVertices([
          [a.ux * ov0 + a.nx * (midN - ht), a.uy * ov0 + a.ny * (midN - ht)],
          [a.ux * ov1 + a.nx * (midN - ht), a.uy * ov1 + a.ny * (midN - ht)],
          [a.ux * ov1 + a.nx * (midN + ht), a.uy * ov1 + a.ny * (midN + ht)],
          [a.ux * ov0 + a.nx * (midN + ht), a.uy * ov0 + a.ny * (midN + ht)]
        ]);
        if (rect.length >= 3) polys.push(rect);
      }
    }
    return polys;
  }

  // ---------------- 6. 门窗洞口精准识别（门弧 H→S 矢量定律 + 墙垛测厚对齐） ----------------
  function clusterBoxes(items, distTol) {
    const n = items.length;
    const visited = new Array(n).fill(false);
    const clusters = [];
    const close = (a, b) => !(a.maxX + distTol < b.minX || b.maxX + distTol < a.minX || a.maxY + distTol < b.minY || b.maxY + distTol < a.minY);
    for (let i = 0; i < n; i++) {
      if (visited[i]) continue;
      const q = [i]; visited[i] = true;
      const grp = [];
      while (q.length) {
        const cur = items[q.shift()];
        grp.push(cur);
        for (let j = 0; j < n; j++) {
          if (!visited[j] && close(cur.box, items[j].box)) {
            visited[j] = true; q.push(j);
          }
        }
      }
      clusters.push(grp);
    }
    return clusters;
  }

  // 在墙体边界中查找与洞口垂直的左右墙垛端头封口边，以拿到 100% 真实的墙厚与对齐中心
  function alignOpeningToWallJambs(cx, cy, holeAng, initWidth, defaultThick, wallEdges) {
    const ux = Math.cos(holeAng), uy = Math.sin(holeAng);
    const nx = -uy, ny = ux;
    const halfW = initWidth * 0.5;

    // 寻找两端（t ≈ -halfW 和 t ≈ +halfW）垂直于洞口方向的短墙端头边（长 60~450mm）
    const end1Pt = [cx - ux * halfW, cy - uy * halfW];
    const end2Pt = [cx + ux * halfW, cy + uy * halfW];

    let bestE1 = null, bestD1 = 260;
    let bestE2 = null, bestD2 = 260;

    for (const e of wallEdges) {
      if (e.len < 60 || e.len > 450) continue;
      // 必须近似垂直于洞口方向（即夹角接近 90°）
      if (angleDiff(e.ang, holeAng) < 70 * Math.PI / 180) continue;

      const d1 = pointToSegDist(end1Pt[0], end1Pt[1], e.x1, e.y1, e.x2, e.y2);
      if (d1 < bestD1) { bestD1 = d1; bestE1 = e; }

      const d2 = pointToSegDist(end2Pt[0], end2Pt[1], e.x1, e.y1, e.x2, e.y2);
      if (d2 < bestD2) { bestD2 = d2; bestE2 = e; }
    }

    // 如果同一条边被两边抢到，只保留更近的那边
    if (bestE1 && bestE2 && bestE1 === bestE2) {
      if (bestD1 <= bestD2) bestE2 = null;
      else bestE1 = null;
    }

    let finalCx = cx, finalCy = cy;
    let finalWidth = initWidth;
    let finalThick = defaultThick;
    let finalAngle = holeAng;

    // 利用垂直墙垛端头边校准精确方向角，并对近正交角 (<=2°) 强制锁定精确 0° / 90°
    const refJamb = bestE1 || bestE2;
    if (refJamb) {
      const orthAng = normAngle(-Math.sin(refJamb.ang), Math.cos(refJamb.ang));
      if (angleDiff(orthAng, holeAng) <= 15 * Math.PI / 180) {
        finalAngle = orthAng;
      }
    }
    const snapOrthoTol = 2.0 * Math.PI / 180;
    if (angleDiff(finalAngle, 0) <= snapOrthoTol) finalAngle = 0;
    else if (angleDiff(finalAngle, Math.PI * 0.5) <= snapOrthoTol) finalAngle = Math.PI * 0.5;

    const fux = Math.cos(finalAngle), fuy = Math.sin(finalAngle);
    const fnx = -fuy, fny = fux;

    if (bestE1 && bestE2) {
      const t1 = bestE1.mx * fux + bestE1.my * fuy;
      const t2 = bestE2.mx * fux + bestE2.my * fuy;
      const gap = Math.abs(t2 - t1);
      if (gap >= 400 && gap <= 5200 && Math.abs(gap - initWidth) <= Math.max(300, initWidth * 0.45)) {
        finalWidth = gap;
        const midT = (t1 + t2) * 0.5;
        const thinner = bestE1.len <= bestE2.len ? bestE1 : bestE2;
        const wider   = bestE1.len >  bestE2.len ? bestE1 : bestE2;
        // 仅当较薄垛 < 220mm 且较厚垛为标准外墙厚 (225~255mm，如入户门 210 vs 240) 才取较厚外墙；
        // 其他情况（如 240 标准外墙 vs 283/360 加厚柱垛）一律严格对齐较薄标准墙垛，确保内外墙皮 0.000mm 共面！
        const picked = (thinner.len < 220 && wider.len >= 225 && wider.len <= 255) ? wider : thinner;
        const midN = picked.mx * fnx + picked.my * fny;
        finalCx = fux * midT + fnx * midN;
        finalCy = fuy * midT + fny * midN;
        finalThick = picked.len;
      }
    } else if (refJamb) {
      const jambN = refJamb.mx * fnx + refJamb.my * fny;
      const curT = cx * fux + cy * fuy;
      finalCx = fux * curT + fnx * jambN;
      finalCy = fuy * curT + fny * jambN;
      finalThick = refJamb.len;
    }

    // 保留 4 位小数精度，避免 0.1mm 舍入导致 SketchUp Solid Union 出现微台阶竖线
    const exactMm = (v) => Math.round(v * 10000) / 10000;
    return {
      cx: exactMm(finalCx),
      cy: exactMm(finalCy),
      width: exactMm(finalWidth),
      thickness: Math.max(80, Math.min(420, exactMm(finalThick))),
      angle: Math.round(finalAngle * 1000000) / 1000000
    };
  }

  function detectDoors(doorSegs, doorArcs, allArcs, wallEdges) {
    const doors = [];
    const candidateArcs = (doorArcs.length > 0 ? doorArcs : allArcs).filter(a => {
      if (a.r < 480 || a.r > 1500) return false;
      let sweep = a.endAngle - a.startAngle;
      while (sweep <= 0) sweep += 360;
      if (sweep > 180) sweep = 360 - sweep;
      return sweep >= 55 && sweep <= 125;
    });

    // 针对每一条 90° 开门圆弧，用「铰链 H + 门扇 L => 门洞 H→S」精确数学定位
    for (const a of candidateArcs) {
      const hx = a.cx, hy = a.cy, r = a.r;
      const r1 = a.startAngle * Math.PI / 180;
      const r2 = a.endAngle * Math.PI / 180;
      const p1 = [hx + r * Math.cos(r1), hy + r * Math.sin(r1)];
      const p2 = [hx + r * Math.cos(r2), hy + r * Math.sin(r2)];

      const u1 = [Math.cos(r1), Math.sin(r1)];
      const u2 = [Math.cos(r2), Math.sin(r2)];

      // 在 doorSegs 中打分：哪条径向方向 (H→P1 还是 H→P2) 上画着黄色/门层门扇长线段？
      let score1 = 0, score2 = 0;
      for (const s of doorSegs) {
        const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
        if (len < r * 0.45 || len > r * 1.35) continue;
        // 必须有一端接近铰链 H，另一端接近 P1 或 P2
        const dH1 = Math.hypot(s.x1 - hx, s.y1 - hy);
        const dH2 = Math.hypot(s.x2 - hx, s.y2 - hy);
        const minDH = Math.min(dH1, dH2);
        if (minDH > 220) continue;

        const farX = dH1 <= dH2 ? s.x2 : s.x1;
        const farY = dH1 <= dH2 ? s.y2 : s.y1;
        const dP1 = Math.hypot(farX - p1[0], farY - p1[1]);
        const dP2 = Math.hypot(farX - p2[0], farY - p2[1]);
        if (dP1 < 220) score1 += len;
        if (dP2 < 220) score2 += len;
      }

      let strikePt;
      if (score1 > score2) {
        strikePt = p2; // P1 是门扇打开位 L -> P2 是关门框位 S
      } else if (score2 > score1) {
        strikePt = p1; // P2 是门扇打开位 L -> P1 是关门框位 S
      } else {
        // 若图面没有画门扇线段，检查哪个端点 (P1 还是 P2) 紧贴着墙垛端头边 -> 该端即为关门框位 S
        const minWallDist = (pt) => {
          let md = Infinity;
          for (const e of wallEdges) md = Math.min(md, pointToSegDist(pt[0], pt[1], e.x1, e.y1, e.x2, e.y2));
          return md;
        };
        strikePt = minWallDist(p1) <= minWallDist(p2) ? p1 : p2;
      }

      const rawCx = (hx + strikePt[0]) * 0.5;
      const rawCy = (hy + strikePt[1]) * 0.5;
      const holeAng = normAngle(strikePt[0] - hx, strikePt[1] - hy);

      // 对齐到两侧真实墙垛端头，获得 100% 精准的墙厚、洞宽与法向中心
      const aligned = alignOpeningToWallJambs(rawCx, rawCy, holeAng, r, 200, wallEdges);

      // 去重（防止双弧/重复弧生成两扇重合门）
      const dup = doors.find(d => Math.hypot(d.cx - aligned.cx, d.cy - aligned.cy) < Math.min(d.width, aligned.width) * 0.5);
      if (dup) continue;

      doors.push({
        type: 'door',
        cx: aligned.cx,
        cy: aligned.cy,
        width: aligned.width,
        thickness: aligned.thickness,
        angle: aligned.angle,
        override: {}
      });
    }

    return doors;
  }

  function detectWindows(winSegs, wallEdges) {
    const windows = [];
    const items = winSegs
      .filter(s => Math.hypot(s.x2 - s.x1, s.y2 - s.y1) >= 20)
      .map(s => ({
        s,
        len: Math.hypot(s.x2 - s.x1, s.y2 - s.y1),
        box: { minX: Math.min(s.x1, s.x2), maxX: Math.max(s.x1, s.x2), minY: Math.min(s.y1, s.y2), maxY: Math.max(s.y1, s.y2) }
      }));

    const clusters = clusterBoxes(items, 125);
    for (const grp of clusters) {
      // 按最长窗框线确定窗户主方向
      let longest = grp[0];
      for (const it of grp) if (it.len > longest.len) longest = it;
      const ang = normAngle(longest.s.x2 - longest.s.x1, longest.s.y2 - longest.s.y1);
      const ux = Math.cos(ang), uy = Math.sin(ang);
      const nx = -uy, ny = ux;

      let tMin = Infinity, tMax = -Infinity, nMin = Infinity, nMax = -Infinity;
      for (const it of grp) {
        const pts = [[it.s.x1, it.s.y1], [it.s.x2, it.s.y2]];
        for (const [px, py] of pts) {
          const t = px * ux + py * uy;
          const n = px * nx + py * ny;
          tMin = Math.min(tMin, t); tMax = Math.max(tMax, t);
          nMin = Math.min(nMin, n); nMax = Math.max(nMax, n);
        }
      }

      const rawWidth = tMax - tMin;
      const rawThick = Math.max(100, Math.min(400, nMax - nMin));
      if (rawWidth < 350 || rawWidth > 6000) continue;

      const rawCx = ux * ((tMin + tMax) * 0.5) + nx * ((nMin + nMax) * 0.5);
      const rawCy = uy * ((tMin + tMax) * 0.5) + ny * ((nMin + nMax) * 0.5);

      const aligned = alignOpeningToWallJambs(rawCx, rawCy, ang, rawWidth, rawThick, wallEdges);
      const dup = windows.find(w => Math.hypot(w.cx - aligned.cx, w.cy - aligned.cy) < Math.min(w.width, aligned.width) * 0.5);
      if (dup) continue;

      // 自动初判飘窗：若 CAD 窗层图元原始深度 > 420mm（外挑飘窗框特征），默认标为飘窗
      const isBayHint = (nMax - nMin) > 420;
      windows.push({
        type: 'window',
        windowType: isBayHint ? 'bay' : 'normal',
        cx: aligned.cx,
        cy: aligned.cy,
        width: aligned.width,
        thickness: aligned.thickness,
        angle: aligned.angle,
        outwardSign: 1,
        override: isBayHint ? { windowType: 'bay', sillHeight: 500, windowHeight: 1800, bayDepth: Math.round(Math.min(900, Math.max(450, nMax - nMin))) } : {}
      });
    }

    return windows;
  }

  // ---------------- 7. 精细栅格泛洪：基于真实墙体多边形 + 门窗封口测算面积与外轮廓 ----------------
  function computeGridMetricsAndPolygons(wallPolygons, openings, bounds) {
    const spanX = Math.max(1000, bounds.maxX - bounds.minX);
    const spanY = Math.max(1000, bounds.maxY - bounds.minY);
    const maxSpan = Math.max(spanX, spanY);
    const cell = Math.max(25, Math.ceil(maxSpan / 320));
    const pad = 3;
    const cols = Math.ceil(spanX / cell) + pad * 2;
    const rows = Math.ceil(spanY / cell) + pad * 2;
    const ox = bounds.minX - pad * cell;
    const oy = bounds.minY - pad * cell;

    // 0: 空气, 1: 墙体实心, 2: 室外空气, 3: 门窗封口（计入围护封闭，但不虚增实墙厚）
    const grid = new Uint8Array(cols * rows);

    // 1) 光栅化所有闭合墙体多边形
    for (const poly of wallPolygons) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const [x, y] of poly) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
      const c0 = Math.max(1, Math.floor((minX - ox) / cell));
      const c1 = Math.min(cols - 2, Math.ceil((maxX - ox) / cell));
      const r0 = Math.max(1, Math.floor((minY - oy) / cell));
      const r1 = Math.min(rows - 2, Math.ceil((maxY - oy) / cell));

      for (let r = r0; r <= r1; r++) {
        const py = oy + (r + 0.5) * cell;
        for (let c = c0; c <= c1; c++) {
          const px = ox + (c + 0.5) * cell;
          if (pointInPolygon(px, py, poly)) {
            grid[r * cols + c] = 1;
          }
        }
      }
    }

    // 2) 光栅化所有门窗洞口矩形作为封闭围护边界（防止室外空气从门窗洞灌进室内）
    for (const op of openings) {
      const ux = Math.cos(op.angle), uy = Math.sin(op.angle);
      const nx = -uy, ny = ux;
      const hw = op.width * 0.5 + cell * 0.8;
      const ht = Math.max(op.thickness * 0.5, cell * 0.9);
      const corners = [
        [op.cx - ux * hw - nx * ht, op.cy - uy * hw - ny * ht],
        [op.cx + ux * hw - nx * ht, op.cy + uy * hw - ny * ht],
        [op.cx + ux * hw + nx * ht, op.cy + uy * hw + ny * ht],
        [op.cx - ux * hw + nx * ht, op.cy - uy * hw + ny * ht]
      ];
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const [x, y] of corners) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
      const c0 = Math.max(1, Math.floor((minX - ox) / cell));
      const c1 = Math.min(cols - 2, Math.ceil((maxX - ox) / cell));
      const r0 = Math.max(1, Math.floor((minY - oy) / cell));
      const r1 = Math.min(rows - 2, Math.ceil((maxY - oy) / cell));

      for (let r = r0; r <= r1; r++) {
        const py = oy + (r + 0.5) * cell;
        for (let c = c0; c <= c1; c++) {
          const px = ox + (c + 0.5) * cell;
          const dt = Math.abs((px - op.cx) * ux + (py - op.cy) * uy);
          const dn = Math.abs((px - op.cx) * nx + (py - op.cy) * ny);
          if (dt <= hw && dn <= ht && grid[r * cols + c] === 0) {
            grid[r * cols + c] = 3;
          }
        }
      }
    }

    // 3) BFS 泛洪标记室外
    const queue = new Int32Array(cols * rows);
    let qh = 0, qt = 0;
    for (let c = 0; c < cols; c++) {
      if (grid[c] === 0) { grid[c] = 2; queue[qt++] = c; }
      const bot = (rows - 1) * cols + c;
      if (grid[bot] === 0) { grid[bot] = 2; queue[qt++] = bot; }
    }
    for (let r = 1; r < rows - 1; r++) {
      const left = r * cols;
      if (grid[left] === 0) { grid[left] = 2; queue[qt++] = left; }
      const right = r * cols + (cols - 1);
      if (grid[right] === 0) { grid[right] = 2; queue[qt++] = right; }
    }

    while (qh < qt) {
      const idx = queue[qh++];
      const r = (idx / cols) | 0;
      const c = idx - r * cols;
      if (c > 0 && grid[idx - 1] === 0) { grid[idx - 1] = 2; queue[qt++] = idx - 1; }
      if (c + 1 < cols && grid[idx + 1] === 0) { grid[idx + 1] = 2; queue[qt++] = idx + 1; }
      if (r > 0 && grid[idx - cols] === 0) { grid[idx - cols] = 2; queue[qt++] = idx - cols; }
      if (r + 1 < rows && grid[idx + cols] === 0) { grid[idx + cols] = 2; queue[qt++] = idx + cols; }
    }

    let wallCells = 0, insideCells = 0;
    for (let k = 0; k < grid.length; k++) {
      if (grid[k] === 1 || grid[k] === 3) wallCells++;
      else if (grid[k] === 0) insideCells++;
    }

    const cellAreaM2 = (cell * cell) / 1e6;
    const netArea = Math.round(insideCells * cellAreaM2 * 100) / 100;
    const grossArea = Math.round((insideCells + wallCells) * cellAreaM2 * 100) / 100;

    const outerPolygon = traceGridBoundary(grid, cols, rows, ox, oy, cell, v => v !== 2);
    const roomPolygons = extractConnectedRoomPolygons(grid, cols, rows, ox, oy, cell);

    const fallbackRect = [
      [roundMm(bounds.minX), roundMm(bounds.minY)],
      [roundMm(bounds.maxX), roundMm(bounds.minY)],
      [roundMm(bounds.maxX), roundMm(bounds.maxY)],
      [roundMm(bounds.minX), roundMm(bounds.maxY)]
    ];

    // 将粗糙网格追踪的外轮廓正交化并吸附到真实外墙皮（消除地面/天花 ±20mm 毛边与微斜边）
    const rawOuter = outerPolygon.length >= 3 ? outerPolygon : fallbackRect;
    const snappedOuter = snapOuterPolygonToWalls(rawOuter, wallPolygons, cell * 1.8);

    return {
      grossArea: grossArea > 0 ? grossArea : Math.round(spanX * spanY / 1e6 * 100) / 100,
      netArea: netArea > 0 ? netArea : Math.round(spanX * spanY * 0.82 / 1e6 * 100) / 100,
      outerPolygon: snappedOuter.length >= 3 ? snappedOuter : rawOuter,
      rooms: roomPolygons.length > 0
        ? roomPolygons.map((poly, idx) => ({ id: `room_${idx + 1}`, polygon: poly }))
        : [{ id: 'room_1', polygon: snappedOuter.length >= 3 ? snappedOuter : rawOuter }]
    };
  }

  // 把正交网格外轮廓的每条水平/竖直边吸附到距离最近的真实外墙坐标，保证天花/地面与外墙 0mm 齐平
  function snapOuterPolygonToWalls(poly, wallPolygons, tol) {
    if (!poly || poly.length < 4 || !wallPolygons || wallPolygons.length === 0) return poly;

    // 收集所有真实墙体多边形的水平 Y 值和竖直 X 值（附带边长区间）
    const hWalls = [];
    const vWalls = [];
    for (const wp of wallPolygons) {
      for (let i = 0; i < wp.length; i++) {
        const a = wp[i], b = wp[(i + 1) % wp.length];
        const dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1]);
        if (dx > 80 && dy < 4) {
          hWalls.push({ y: (a[1] + b[1]) * 0.5, xMin: Math.min(a[0], b[0]), xMax: Math.max(a[0], b[0]) });
        } else if (dy > 80 && dx < 4) {
          vWalls.push({ x: (a[0] + b[0]) * 0.5, yMin: Math.min(a[1], b[1]), yMax: Math.max(a[1], b[1]) });
        }
      }
    }

    // 拷贝顶点数组并逐边吸附
    const pts = poly.map(p => [p[0], p[1]]);
    const n = pts.length;

    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      const dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1]);
      if (dx >= dy && dx > 40) {
        // 水平边：吸附 Y
        const y0 = (a[1] + b[1]) * 0.5;
        const xMin = Math.min(a[0], b[0]), xMax = Math.max(a[0], b[0]);
        let bestY = null, bestScore = tol;
        for (const hw of hWalls) {
          const d = Math.abs(hw.y - y0);
          if (d > bestScore) continue;
          const ov = Math.min(xMax, hw.xMax) - Math.max(xMin, hw.xMin);
          if (ov > 60) {
            bestScore = d;
            bestY = hw.y;
          }
        }
        if (bestY !== null) {
          a[1] = bestY;
          b[1] = bestY;
        }
      } else if (dy > dx && dy > 40) {
        // 竖直边：吸附 X
        const x0 = (a[0] + b[0]) * 0.5;
        const yMin = Math.min(a[1], b[1]), yMax = Math.max(a[1], b[1]);
        let bestX = null, bestScore = tol;
        for (const vw of vWalls) {
          const d = Math.abs(vw.x - x0);
          if (d > bestScore) continue;
          const ov = Math.min(yMax, vw.yMax) - Math.max(yMin, vw.yMin);
          if (ov > 60) {
            bestScore = d;
            bestX = vw.x;
          }
        }
        if (bestX !== null) {
          a[0] = bestX;
          b[0] = bestX;
        }
      }
    }

    return cleanPolygonVertices(pts);
  }

  function extractConnectedRoomPolygons(grid, cols, rows, ox, oy, cell) {
    const visited = new Uint8Array(cols * rows);
    const polys = [];
    const queue = new Int32Array(cols * rows);

    for (let i = 0; i < grid.length; i++) {
      if (grid[i] !== 0 || visited[i]) continue;
      const mask = new Uint8Array(cols * rows);
      let qh = 0, qt = 0, count = 0;
      visited[i] = 1; mask[i] = 1; queue[qt++] = i;
      while (qh < qt) {
        const idx = queue[qh++];
        count++;
        const r = (idx / cols) | 0;
        const c = idx - r * cols;
        for (const nIdx of [idx - 1, idx + 1, idx - cols, idx + cols]) {
          if (nIdx >= 0 && nIdx < grid.length && grid[nIdx] === 0 && !visited[nIdx]) {
            visited[nIdx] = 1; mask[nIdx] = 1; queue[qt++] = nIdx;
          }
        }
      }
      if (count * cell * cell >= 400000) {
        const poly = traceGridBoundary(mask, cols, rows, ox, oy, cell, v => v === 1);
        if (poly.length >= 3) polys.push(poly);
      }
    }
    return polys;
  }

  function traceGridBoundary(grid, cols, rows, ox, oy, cell, isInside) {
    const edgeMap = new Map();
    function addEdge(x1, y1, x2, y2) {
      const k = `${x1},${y1}`;
      if (!edgeMap.has(k)) edgeMap.set(k, []);
      edgeMap.get(k).push([x2, y2]);
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (!isInside(grid[r * cols + c])) continue;
        if (r === 0 || !isInside(grid[(r - 1) * cols + c])) addEdge(c, r, c + 1, r);
        if (c === cols - 1 || !isInside(grid[r * cols + (c + 1)])) addEdge(c + 1, r, c + 1, r + 1);
        if (r === rows - 1 || !isInside(grid[(r + 1) * cols + c])) addEdge(c + 1, r + 1, c, r + 1);
        if (c === 0 || !isInside(grid[r * cols + (c - 1)])) addEdge(c, r + 1, c, r);
      }
    }

    let bestLoop = [], bestArea = 0;
    while (edgeMap.size > 0) {
      const startKey = edgeMap.keys().next().value;
      const [sx, sy] = startKey.split(',').map(Number);
      const loop = [[sx, sy]];
      let cx = sx, cy = sy, guard = 0;
      while (guard++ < 200000) {
        const k = `${cx},${cy}`;
        const nexts = edgeMap.get(k);
        if (!nexts || nexts.length === 0) break;
        const [nx, ny] = nexts.pop();
        if (nexts.length === 0) edgeMap.delete(k);
        cx = nx; cy = ny;
        if (cx === sx && cy === sy) break;
        loop.push([cx, cy]);
      }
      if (loop.length >= 4) {
        const area = Math.abs(polygonSignedArea(loop));
        if (area > bestArea) { bestArea = area; bestLoop = loop; }
      }
    }

    if (bestLoop.length < 3) return [];
    const worldPts = bestLoop.map(([c, r]) => [roundMm(ox + c * cell), roundMm(oy + r * cell)]);
    const clean = cleanPolygonVertices(worldPts);
    // 消除微锯齿（相邻边 < 1.5*cell）
    if (clean.length <= 4) return clean;
    const simp = [];
    for (const p of clean) {
      if (simp.length === 0 || Math.hypot(p[0] - simp[simp.length - 1][0], p[1] - simp[simp.length - 1][1]) >= cell * 1.4) {
        simp.push(p);
      }
    }
    return simp.length >= 3 ? simp : clean;
  }

  // ---------------- 8. 统一入口：buildHouseSchema (Schema v2.0) ----------------
  function buildHouseSchema(rawData, sourceName, paramsOverride) {
    const rawSegs = rawData.segments || [];
    const rawArcs = rawData.arcs || [];
    if (rawSegs.length === 0) {
      throw new Error('图纸中未解析到有效线段，请检查是否为有效 DXF 或 DWG 文件。');
    }

    // 优先用墙体/门/窗层的包围盒做原点归零，避免远处的标注/图框拉偏坐标系
    const structuralSegs = rawSegs.filter(s => {
      const k = classifyLayer(s.layer, s.block);
      return k === 'wall' || k === 'door' || k === 'window';
    });
    const boundPool = structuralSegs.length >= 4 ? structuralSegs : rawSegs.filter(s => classifyLayer(s.layer, s.block) !== 'ignore');

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const s of boundPool) {
      minX = Math.min(minX, s.x1, s.x2); maxX = Math.max(maxX, s.x1, s.x2);
      minY = Math.min(minY, s.y1, s.y2); maxY = Math.max(maxY, s.y1, s.y2);
    }

    const rawSpan = Math.max(maxX - minX, maxY - minY);
    let unitScale = 1;
    if (rawSpan > 0 && rawSpan < 60) unitScale = 1000;
    else if (rawSpan >= 60 && rawSpan < 3000) unitScale = 10;

    const wallSegs = [], unknownSegs = [], doorSegs = [], winSegs = [];
    for (const s of rawSegs) {
      const kind = classifyLayer(s.layer, s.block);
      if (kind === 'ignore') continue;
      const ns = {
        x1: (s.x1 - minX) * unitScale, y1: (s.y1 - minY) * unitScale,
        x2: (s.x2 - minX) * unitScale, y2: (s.y2 - minY) * unitScale,
        layer: s.layer || '0'
      };
      if (kind === 'wall') wallSegs.push(ns);
      else if (kind === 'door') doorSegs.push(ns);
      else if (kind === 'window') winSegs.push(ns);
      else unknownSegs.push(ns);
    }

    const doorArcs = [], allArcs = [];
    for (const a of rawArcs) {
      const kind = classifyLayer(a.layer, a.block);
      if (kind === 'ignore') continue;
      const na = {
        cx: (a.cx - minX) * unitScale, cy: (a.cy - minY) * unitScale,
        r: a.r * unitScale,
        startAngle: a.startAngle, endAngle: a.endAngle,
        layer: a.layer || '0'
      };
      allArcs.push(na);
      if (kind === 'door') doorArcs.push(na);
    }

    const candidateWallSegs = wallSegs.length >= 4 ? wallSegs : wallSegs.concat(unknownSegs);

    // 优先走闭合多边形直拉（零交叉、零细缝、零漏短墙）
    let wallPolygons = extractWallPolygons(candidateWallSegs);
    if (wallPolygons.length === 0) {
      wallPolygons = extractFallbackWallPolygons(candidateWallSegs);
    }
    if (wallPolygons.length === 0) {
      throw new Error('未能从图纸中识别出有效墙体，请确认墙体图层或闭合墙线绘制规范。');
    }

    const wallEdges = collectWallBoundaryEdges(wallPolygons);
    const doors = detectDoors(doorSegs, doorArcs, allArcs, wallEdges);
    const windows = detectWindows(winSegs, wallEdges);

    // 统一连续编号
    const openings = [];
    doors.forEach((d, i) => {
      openings.push({ id: `door_${i + 1}`, index: i + 1, label: `门洞 ${i + 1}`, ...d });
    });
    windows.forEach((w, i) => {
      openings.push({ id: `win_${i + 1}`, index: i + 1, label: `窗洞 ${i + 1}`, ...w });
    });

    // 精准包围盒
    let bMinX = Infinity, bMaxX = -Infinity, bMinY = Infinity, bMaxY = -Infinity;
    for (const poly of wallPolygons) {
      for (const [x, y] of poly) {
        bMinX = Math.min(bMinX, x); bMaxX = Math.max(bMaxX, x);
        bMinY = Math.min(bMinY, y); bMaxY = Math.max(bMaxY, y);
      }
    }
    const bounds = { minX: roundMm(bMinX), minY: roundMm(bMinY), maxX: roundMm(bMaxX), maxY: roundMm(bMaxY) };

    const gridInfo = computeGridMetricsAndPolygons(wallPolygons, openings, bounds);

    // 利用精确外轮廓自动判定每扇窗哪一侧是「室外」（用于飘窗默认精准朝外挑出）
    for (const op of openings) {
      if (op.type !== 'window') continue;
      const nx = -Math.sin(op.angle), ny = Math.cos(op.angle);
      const probeDist = Math.max(350, (op.thickness || 240) * 1.4);
      const inPos = pointInPolygon(op.cx + nx * probeDist, op.cy + ny * probeDist, gridInfo.outerPolygon);
      const inNeg = pointInPolygon(op.cx - nx * probeDist, op.cy - ny * probeDist, gridInfo.outerPolygon);
      if (!inPos && inNeg) op.outwardSign = 1;
      else if (inPos && !inNeg) op.outwardSign = -1;
      else op.outwardSign = 1;
    }

    return {
      schemaVersion: '2.1',
      sourceName: sourceName || '未命名户型',
      unit: 'mm',
      bounds,
      origin: { x: roundMm(minX * unitScale), y: roundMm(minY * unitScale) },
      metrics: {
        grossArea: gridInfo.grossArea,
        netArea: gridInfo.netArea
      },
      params: Object.assign({}, DEFAULT_PARAMS, paramsOverride || {}),
      wallPolygons: wallPolygons.map((poly, idx) => ({ id: `wpoly_${idx + 1}`, polygon: poly })),
      walls: [], // 兼容保留字段，v2 几何全由 wallPolygons + openings 精确驱动
      openings,
      rooms: gridInfo.rooms,
      outerPolygon: gridInfo.outerPolygon
    };
  }

  return {
    DEFAULT_PARAMS,
    classifyLayer,
    extractFromDxfText,
    parseDxfToHouseSchema: (text, name, params) => buildHouseSchema(extractFromDxfText(text), name, params),
    parseRawSegmentsToHouseSchema: (raw, name, params) => buildHouseSchema(raw, name, params)
  };
});
