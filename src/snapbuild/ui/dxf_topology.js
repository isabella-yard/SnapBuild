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
    module.exports = factory(require('./cad_openings.js'));
  } else {
    root.SnapBuildTopology = factory(root.SnapBuildOpenings);
  }
})(typeof self !== 'undefined' ? self : this, function (cadOpenings) {
  'use strict';

  const DEFAULT_PARAMS = {
    floorHeight: 2800,
    doorHeight: 2100,
    sillHeight: 900,
    windowHeight: 1500,
    ceilingThickness: 240
  };

  const DEFAULT_CEILING_DEFAULTS = {
    dropHeight: 240,
    edgeWidth: 360,
    eyelidStep: 40,
    coveDepth: 80,
    curtainBoxWidth: 180
  };

  // ---------------- 1. 图层语义分类 ----------------
  const CEILING_IGNORE_RE = /(bhatch|hatch|填充|dim|标注|尺寸|fire|消防|hvac|风口|text|文字|sign|索引|location|辅助)/i;
  const CEILING_LIGHT_RE  = /(^3-clng-light$|clng-light|天花灯|顶灯|筒灯|射灯|灯带)/i;
  const CEILING_PATT_RE   = /(^3-clng-patt$|^3-clng-door$|clng-patt|天花造型|天花轮廓|吊顶轮廓|吊顶分区|吊顶线|^t-天花|^3-clng|clng|ceil|天花|吊顶)/i;
  const CURTAIN_LAYER_RE  = /(^0-dra$|窗帘|curtain)/i;
  const IGNORE_LAYER_RE   = /(dim|标注|尺寸|axis|轴|text|文字|furn|家具|hatch|填充|light|灯|outlet|插座|switched|开关|ttlb|图框|sign|索引|clng|天花|eqpm|洁具|电器|fire|消防|note|说明|grid|标高|elev|立面|defpoints|门套)/i;
  const WALL_LAYER_RE     = /(^1-wall$|^2-wall$|wall|墙|砌体|结构柱|剪力墙)/i;
  const DOOR_LAYER_RE     = /(^2-door$|^0-door$|door|门)/i;
  const WINDOW_LAYER_RE   = /(^1-window-glaz$|^2-window$|win|窗|glaz|幕墙|玻璃)/i;

  function classifyLayer(layerName, blockName) {
    const raw = String(layerName || '0').trim();
    const blk = String(blockName || '').trim();
    if (CEILING_LIGHT_RE.test(raw) || CEILING_LIGHT_RE.test(blk)) return 'ceiling_light';
    if (CEILING_PATT_RE.test(raw) && !CEILING_IGNORE_RE.test(raw)) return 'ceiling';
    if (CURTAIN_LAYER_RE.test(raw)) return 'curtain';
    if (IGNORE_LAYER_RE.test(raw)) return 'ignore';
    if (WALL_LAYER_RE.test(raw)) return 'wall';
    const rawDoor = DOOR_LAYER_RE.test(raw);
    const rawWin = WINDOW_LAYER_RE.test(raw);
    const blkDoor = DOOR_LAYER_RE.test(blk);
    const blkWin = WINDOW_LAYER_RE.test(blk);
    if (rawDoor && rawWin) {
      if (blkWin && !blkDoor) return 'window';
      if (blkDoor && !blkWin) return 'door';
      return 'door';
    }
    if (rawDoor) return 'door';
    if (rawWin) return 'window';
    if (blkDoor) return 'door';
    if (blkWin) return 'window';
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
        } else if (type === 'CIRCLE') {
          const e = { type: 'CIRCLE', layer: '0', cx: 0, cy: 0, r: 0 };
          while (i < pairs.length && pairs[i][0] !== 0) {
            const [c, v] = pairs[i++];
            if (c === 8) e.layer = v;
            else if (c === 10) e.cx = parseFloat(v);
            else if (c === 20) e.cy = parseFloat(v);
            else if (c === 40) e.r = parseFloat(v);
          }
          entities.push(e);
        } else if (type === 'TEXT' || type === 'MTEXT') {
          const e = { type, layer: '0', x: 0, y: 0, text: '' };
          while (i < pairs.length && pairs[i][0] !== 0) {
            const [c, v] = pairs[i++];
            if (c === 8) e.layer = v;
            else if (c === 10) e.x = parseFloat(v);
            else if (c === 20) e.y = parseFloat(v);
            else if (c === 1 || c === 3) e.text += v;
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
    const circles = [];
    const texts = [];

    function cleanDxfText(raw) {
      return String(raw || '')
        .replace(/\\P/g, ' ')
        .replace(/\\[A-Za-z][^;]*;/g, '')
        .replace(/[{}]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    }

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
        } else if (e.type === 'CIRCLE') {
          const cp = transformPt(e.cx, e.cy, mat);
          const scale = Math.hypot(mat.a, mat.b);
          if (e.r * scale > 0.5) {
            circles.push({
              cx: cp[0], cy: cp[1], r: e.r * scale,
              layer, block: inheritedBlock || ''
            });
          }
        } else if (e.type === 'TEXT' || e.type === 'MTEXT') {
          const txt = cleanDxfText(e.text);
          if (txt) {
            const tp = transformPt(e.x, e.y, mat);
            texts.push({ x: tp[0], y: tp[1], text: txt, layer, block: inheritedBlock || '' });
          }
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
    return { segments, arcs, circles, texts };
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
  function alignOpeningToWallJambs(cx, cy, holeAng, initWidth, defaultThick, wallEdges, requirePair = false) {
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

    let paired = false;
    if (bestE1 && bestE2) {
      const t1 = bestE1.mx * fux + bestE1.my * fuy;
      const t2 = bestE2.mx * fux + bestE2.my * fuy;
      const gap = Math.abs(t2 - t1);
      if (gap >= 400 && gap <= 5200 && Math.abs(gap - initWidth) <= Math.max(300, initWidth * 0.45)) {
        paired = true;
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

    if (requirePair && !paired) return null;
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

  // Look for a front pane with two returns, anchored to the same wall opening.
  function projectedWindow(grp, wallEdges, ang, tMin, tMax, nMin, nMax) {
    if (nMax - nMin < 250) return null;
    const splayed = cadOpenings.splayedBay(grp, wallEdges, ang);
    if (splayed) return splayed;
    const ux = Math.cos(ang), uy = Math.sin(ang), t = (tMin+tMax)/2;
    const lines = grp.map(({s}) => {
      const a = s.x1*ux+s.y1*uy, b = s.x2*ux+s.y2*uy;
      const c = s.y1*ux-s.x1*uy, d = s.y2*ux-s.x2*uy;
      return [Math.min(a,b), Math.max(a,b), Math.min(c,d), Math.max(c,d)];
    });
    for (const sign of [1,-1]) {
      const near = sign > 0 ? nMin : nMax, far = sign > 0 ? nMax : nMin;
      const opening = alignOpeningToWallJambs(ux*t-uy*near, uy*t+ux*near, ang, tMax-tMin, 240, wallEdges, true);
      if (!opening) continue;
      const wallFace = opening.cy*ux-opening.cx*uy + sign*opening.thickness/2;
      const depth = Math.round(sign*(far-wallFace));
      const front = lines.some(([a,b,c,d]) => a<=tMin+100 && b>=tMax-100 && Math.abs(c-far)<100 && Math.abs(d-far)<100);
      const sides = [tMin,tMax].every(end => lines.some(([a,b,c,d]) =>
        Math.abs(a-end)<100 && Math.abs(b-end)<100 && c<=Math.min(wallFace,far)+100 && d>=Math.max(wallFace,far)-100));
      return { opening, sign, depth, confirmed: front && sides && depth>=250 && depth<=1100 };
    }
    return null;
  }

  function detectWindows(winSegs, wallEdges, projections, doors) {
    const windows = [];
    const items = winSegs
      .filter(s => Math.hypot(s.x2 - s.x1, s.y2 - s.y1) >= 20)
      .map(s => ({
        s,
        len: Math.hypot(s.x2 - s.x1, s.y2 - s.y1),
        box: { minX: Math.min(s.x1, s.x2), maxX: Math.max(s.x1, s.x2), minY: Math.min(s.y1, s.y2), maxY: Math.max(s.y1, s.y2) }
      }));

    // Some importers keep coincident jamb lines only on the wall layer.
    // Link the sill to the angled return only across that exact jamb.
    for (const e of wallEdges) {
      if (e.len < 80 || e.len > 420) continue;
      const ends = [[e.x1,e.y1],[e.x2,e.y2]];
      const links = ends.map(([x,y]) => items.filter(({s}) =>
        Math.hypot(x-s.x1,y-s.y1)<2 || Math.hypot(x-s.x2,y-s.y2)<2));
      if (links.some(group => !group.length) || links[0].some(it => links[1].includes(it))) continue;
      if (!links.flat().some(({s}) => {
        const diff = angleDiff(e.ang, normAngle(s.x2-s.x1,s.y2-s.y1));
        return diff>0.15 && diff<1.4;
      })) continue;
      items.push({s:e, len:e.len, box:{minX:Math.min(e.x1,e.x2),maxX:Math.max(e.x1,e.x2),
        minY:Math.min(e.y1,e.y2),maxY:Math.max(e.y1,e.y2)}});
    }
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

      // A shared door/window partition can lose its outer rail on DWG import.
      if (grp.length === 3 && nMax - nMin >= 40 && grp.every(it => Math.abs(it.len - (tMax-tMin)) < 2)) {
        for (const door of doors) {
          if (angleDiff(ang, door.angle) > 0.001) continue;
          const t = door.cx * ux + door.cy * uy, n = door.cx * nx + door.cy * ny;
          if (Math.min(Math.abs(t + door.width/2 - tMin), Math.abs(t - door.width/2 - tMax)) > 2) continue;
          if (Math.abs((nMax-nMin)*1.5 - door.thickness) > 2) continue;
          if (Math.min(Math.abs(n-door.thickness/2-nMin), Math.abs(n+door.thickness/2-nMax)) > 2) continue;
          nMin = n - door.thickness/2;
          nMax = n + door.thickness/2;
          break;
        }
      }
      const rawWidth = tMax - tMin;
      const rawThick = Math.max(100, Math.min(400, nMax - nMin));
      if (rawWidth < 350 || rawWidth > 6000) continue;

      const rawCx = ux * ((tMin + tMax) * 0.5) + nx * ((nMin + nMax) * 0.5);
      const rawCy = uy * ((tMin + tMax) * 0.5) + ny * ((nMin + nMax) * 0.5);

      const hint = projectedWindow(grp, wallEdges, ang, tMin, tMax, nMin, nMax);
      const aligned = hint?.opening || alignOpeningToWallJambs(rawCx, rawCy, ang, rawWidth, rawThick, wallEdges);
      const dup = windows.find(w => Math.hypot(w.cx - aligned.cx, w.cy - aligned.cy) < Math.min(w.width, aligned.width) * 0.5);
      if (dup) continue;

      if (hint?.confirmed) projections.set(windows.length+1, hint);
      windows.push({
        type: 'window',
        windowType: 'normal',
        cx: aligned.cx,
        cy: aligned.cy,
        width: aligned.width,
        thickness: aligned.thickness,
        angle: aligned.angle,
        outwardSign: 1,
        override: {}
      });
    }

    return windows;
  }

  // ---------------- 7. 精细栅格泛洪：基于真实墙体多边形 + 门窗封口测算面积与外轮廓 ----------------
  function footprintArea(poly) {
    return Math.round(Math.abs(polygonSignedArea(poly)) / 1e4) / 100;
  }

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

    let insideCells = 0;
    for (let k = 0; k < grid.length; k++) {
      if (grid[k] === 0) insideCells++;
    }

    const cellAreaM2 = (cell * cell) / 1e6;
    const netArea = Math.round(insideCells * cellAreaM2 * 100) / 100;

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

    const outline = snappedOuter.length >= 3 ? snappedOuter : rawOuter;
    return {
      grossArea: insideCells ? footprintArea(outline) : 0,
      netArea,
      outerPolygon: outline,
      rooms: roomPolygons.length > 0
        ? roomPolygons.map((poly, idx) => ({ id: `room_${idx + 1}`, polygon: poly }))
        : [{ id: 'room_1', polygon: snappedOuter.length >= 3 ? snappedOuter : rawOuter }],
      _gridCtx: { grid, cols, rows, ox, oy, cell }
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

  // ---------------- 7.5 CAD 吊顶分区与参数化造型引擎 (v0.4) ----------------
  function polygonBounds(poly) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [x, y] of poly) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    return { minX, maxX, minY, maxY, w: maxX - minX, h: maxY - minY, cx: (minX + maxX) * 0.5, cy: (minY + maxY) * 0.5 };
  }

  function pointInPolygonWithHoles(px, py, poly, holes) {
    if (!pointInPolygon(px, py, poly)) return false;
    for (const h of (holes || [])) {
      if (pointInPolygon(px, py, h)) return false;
    }
    return true;
  }

  // 追踪单个连通掩码的外轮廓及所有真实内孔（支持回字形边吊、柱体避让等带孔分区）
  function traceGridLoops(mask, cols, rows, ox, oy, cell, isInside) {
    const edgeMap = new Map();
    function addEdge(x1, y1, x2, y2) {
      const k = `${x1},${y1}`;
      if (!edgeMap.has(k)) edgeMap.set(k, []);
      edgeMap.get(k).push([x2, y2]);
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (!isInside(mask[r * cols + c])) continue;
        if (r === 0 || !isInside(mask[(r - 1) * cols + c])) addEdge(c, r, c + 1, r);
        if (c === cols - 1 || !isInside(mask[r * cols + (c + 1)])) addEdge(c + 1, r, c + 1, r + 1);
        if (r === rows - 1 || !isInside(mask[(r + 1) * cols + c])) addEdge(c + 1, r + 1, c, r + 1);
        if (c === 0 || !isInside(mask[r * cols + (c - 1)])) addEdge(c, r + 1, c, r);
      }
    }

    const loops = [];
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
        const worldPts = loop.map(([c, r]) => [roundMm(ox + c * cell), roundMm(oy + r * cell)]);
        const clean = cleanPolygonVertices(worldPts);
        if (clean.length >= 3) {
          const area = Math.abs(polygonSignedArea(clean));
          if (area >= 60000) loops.push({ poly: clean, area });
        }
      }
    }

    if (loops.length === 0) return null;
    loops.sort((a, b) => b.area - a.area);
    const outer = loops[0].poly;
    const holes = [];
    for (let i = 1; i < loops.length; i++) {
      const cand = loops[i].poly;
      const b = polygonBounds(cand);
      if (pointInPolygon(b.cx, b.cy, outer) || pointInPolygon(cand[0][0], cand[0][1], outer)) {
        holes.push(cand);
      }
    }
    return { polygon: outer, holes };
  }

  // 把正交网格边界吸附到最近的墙体内皮线段与 CAD 吊顶分区线段（消除锯齿，0mm 精准贴合）
  function snapPolygonToRefSegs(poly, wallPolygons, extraSegs, tol) {
    if (!poly || poly.length < 4) return poly;
    const hLines = [];
    const vLines = [];

    const pushSeg = (x1, y1, x2, y2) => {
      const dx = Math.abs(x2 - x1), dy = Math.abs(y2 - y1);
      if (dx > 60 && dy < 5) {
        hLines.push({ y: (y1 + y2) * 0.5, xMin: Math.min(x1, x2), xMax: Math.max(x1, x2) });
      } else if (dy > 60 && dx < 5) {
        vLines.push({ x: (x1 + x2) * 0.5, yMin: Math.min(y1, y2), yMax: Math.max(y1, y2) });
      }
    };

    for (const wp of (wallPolygons || [])) {
      const pts = Array.isArray(wp) ? wp : wp.polygon;
      if (!pts) continue;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        pushSeg(a[0], a[1], b[0], b[1]);
      }
    }
    for (const s of (extraSegs || [])) {
      pushSeg(s.x1, s.y1, s.x2, s.y2);
    }

    const pts = poly.map(p => [p[0], p[1]]);
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      const dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1]);
      if (dx >= dy && dx > 35) {
        const y0 = (a[1] + b[1]) * 0.5;
        const xMin = Math.min(a[0], b[0]), xMax = Math.max(a[0], b[0]);
        let bestY = null, bestScore = tol;
        for (const hl of hLines) {
          const d = Math.abs(hl.y - y0);
          if (d > bestScore) continue;
          const ov = Math.min(xMax, hl.xMax) - Math.max(xMin, hl.xMin);
          if (ov > 40) { bestScore = d; bestY = hl.y; }
        }
        if (bestY !== null) { a[1] = bestY; b[1] = bestY; }
      } else if (dy > dx && dy > 35) {
        const x0 = (a[0] + b[0]) * 0.5;
        const yMin = Math.min(a[1], b[1]), yMax = Math.max(a[1], b[1]);
        let bestX = null, bestScore = tol;
        for (const vl of vLines) {
          const d = Math.abs(vl.x - x0);
          if (d > bestScore) continue;
          const ov = Math.min(yMax, vl.yMax) - Math.max(yMin, vl.yMin);
          if (ov > 40) { bestScore = d; bestX = vl.x; }
        }
        if (bestX !== null) { a[0] = bestX; b[0] = bestX; }
      }
    }
    return cleanPolygonVertices(pts);
  }

  // 简单多边形向内等距偏移（支持正交与任意凹凸房间，用于自动生成双眼皮/回字跌级灯槽内孔）
  function insetPolygon(poly, insetMm) {
    if (!poly || poly.length < 3 || Math.abs(insetMm) <= 1) return null;
    const pts = poly.slice();
    if (polygonSignedArea(pts) < 0) pts.reverse(); // 统一逆时针，内法线为 (-uy, ux)
    const n = pts.length;
    const origArea = Math.abs(polygonSignedArea(pts));
    const lines = [];

    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const len = Math.hypot(dx, dy);
      if (len < 1e-3) continue;
      const nx = -dy / len, ny = dx / len;
      lines.push({
        x1: a[0] + nx * insetMm, y1: a[1] + ny * insetMm,
        dx: dx / len, dy: dy / len
      });
    }
    if (lines.length < 3) return null;

    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const l1 = lines[(i - 1 + lines.length) % lines.length];
      const l2 = lines[i];
      const det = l1.dx * l2.dy - l1.dy * l2.dx;
      if (Math.abs(det) < 1e-5) {
        out.push([roundMm(l2.x1), roundMm(l2.y1)]);
      } else {
        const rx = l2.x1 - l1.x1, ry = l2.y1 - l1.y1;
        const t = (rx * l2.dy - ry * l2.dx) / det;
        out.push([roundMm(l1.x1 + l1.dx * t), roundMm(l1.y1 + l1.dy * t)]);
      }
    }

    const clean = cleanPolygonVertices(out);
    if (clean.length < 3) return null;
    const newArea = Math.abs(polygonSignedArea(clean));
    if (insetMm < 0) {
      const bounds = polygonBounds(clean);
      return newArea > origArea && bounds.w >= 220 && bounds.h >= 220 ? clean : null;
    }
    if (newArea < 160000 || newArea >= origArea * 0.96) return null;

    // 防翻转/自交校验：检查每个顶点都在原多边形内（容差内）且无边交叉
    const b = polygonBounds(clean);
    if (b.w < 300 || b.h < 300) return null;
    let validPts = 0;
    for (const p of clean) {
      if (pointInPolygon(p[0], p[1], pts)) validPts++;
    }
    if (validPts < Math.ceil(clean.length * 0.75)) {
      // 复杂狭长异形房间回退为安全内接矩形（仅当内接矩形完全落在原多边形内）
      const ob = polygonBounds(pts);
      const rx0 = ob.minX + insetMm, rx1 = ob.maxX - insetMm;
      const ry0 = ob.minY + insetMm, ry1 = ob.maxY - insetMm;
      if (rx1 - rx0 >= 400 && ry1 - ry0 >= 400) {
        const rect = [[roundMm(rx0), roundMm(ry0)], [roundMm(rx1), roundMm(ry0)], [roundMm(rx1), roundMm(ry1)], [roundMm(rx0), roundMm(ry1)]];
        if (rect.every(p => pointInPolygon(p[0], p[1], pts))) return rect;
      }
      return null;
    }
    return clean;
  }

  // 解析 CAD 吊顶标高与做法文字（兼容 CH+2550 / CH=2450 / +2.600 / 下吊300 / 双眼皮 / 铝扣板 等）
  function parseCeilingAnnotation(texts, floorHeight) {
    let roomName = null;
    let style = null;
    let dropHeight = null;

    const ROOM_RE = /(客餐厅|客厅|餐厅|主卧|次卧|卧室|书房|衣帽间|厨房|主卫|客卫|卫生间|玄关|走廊|过道|阳台|入户)/;
    for (const item of texts) {
      const t = item.text || '';
      if (!roomName) {
        const rm = t.match(ROOM_RE);
        if (rm) roomName = rm[1];
      }
      if (!style) {
        if (/窗帘盒|窗帘槽/.test(t)) style = 'curtain_box';
        else if (/双眼皮/.test(t)) style = 'double_eyelid';
        else if (/灯槽|反光|回字|跌级/.test(t)) style = 'recessed_cove';
        else if (/铝扣板|集成吊顶|蜂窝|格栅/.test(t)) style = 'grid_panel';
        else if (/原顶|不吊顶|留白|镂空/.test(t)) style = 'open';
        else if (/平顶|石膏板/.test(t)) style = 'flat';
      }
      if (dropHeight === null) {
        const dropM = t.match(/(?:下吊|降板|吊顶高)\s*[:=+]?\s*(\d{2,3})/);
        if (dropM) {
          dropHeight = Math.max(40, Math.min(800, parseInt(dropM[1], 10)));
          continue;
        }
        const mmM = t.match(/(?:CH|H|CL|标高)?\s*[:=+]?\s*([1234]\d{3})(?:\s*mm)?/i);
        if (mmM) {
          const elev = parseInt(mmM[1], 10);
          if (elev >= 1800 && elev <= floorHeight + 100) {
            dropHeight = Math.max(0, Math.min(900, Math.round(floorHeight - elev)));
            continue;
          }
        }
        const mM = t.match(/(?:CH|H|CL|标高)?\s*[:=+]?\s*([1234]\.\d{2,3})(?:\s*m)?/i);
        if (mM) {
          const elev = Math.round(parseFloat(mM[1]) * 1000);
          if (elev >= 1800 && elev <= floorHeight + 100) {
            dropHeight = Math.max(0, Math.min(900, Math.round(floorHeight - elev)));
          }
        }
      }
    }
    return { roomName, style, dropHeight };
  }

  // 为指定吊顶分区按几何自动阵列推荐筒灯（用于「自动布灯」模式）
  function zoneLights(zone) {
    const mode = zone.lightMode;
    if (mode === 'none' || zone.style === 'curtain_box') return [];
    if (mode === 'cad' || (!mode && zone.lights?.length)) return zone.lights || [];
    if (zone.style === 'open') return [];
    const holes = zone.holes?.length ? zone.holes : ['flat', 'grid_panel'].includes(zone.style)
      ? [] : [insetPolygon(zone.polygon, zone.edgeWidth || 360)].filter(Boolean);
    return generateAutoDownlights(zone.polygon, holes, zone.style);
  }

  function generateAutoDownlights(poly, holes, style) {
    if (!poly || poly.length < 3 || style === 'open' || style === 'curtain_box') return [];
    const b = polygonBounds(poly);
    const out = [];
    if (holes?.length && ['double_eyelid','recessed_cove'].includes(style)) {
      // Place lights along the perimeter instead of clipping a room-wide grid to a narrow ring.
      for (let i = 0; i < poly.length; i++) {
        const [x,y] = poly[i], [x2,y2] = poly[(i+1)%poly.length];
        const length = Math.hypot(x2-x,y2-y);
        if (length < 700) continue;
        const count = Math.max(1, Math.round(length/1400));
        const sign = polygonSignedArea(poly)>0 ? 1 : -1;
        const nx = sign*(y-y2)/length, ny = sign*(x2-x)/length;
        for (let j=0; j<count; j++) {
          const t = (j+0.5)/count, px=x+t*(x2-x), py=y+t*(y2-y);
          let depth=10;
          while (depth<1000 && pointInPolygonWithHoles(px+depth*nx,py+depth*ny,poly,holes)) depth+=10;
          const cx=roundMm(px+nx*depth/2), cy=roundMm(py+ny*depth/2);
          if (depth<180 || out.some(l=>Math.hypot(l.cx-cx,l.cy-cy)<650)) continue;
          if ([-60,60].every(dx=>[-60,60].every(dy=>pointInPolygonWithHoles(cx+dx,cy+dy,poly,holes)))) {
            out.push({cx,cy,r:45,type:'downlight',auto:true});
          }
        }
      }
      return out;
    }
    const stepX = Math.max(1100, Math.min(1800, b.w / Math.max(2, Math.round(b.w / 1400))));
    const stepY = Math.max(1100, Math.min(1800, b.h / Math.max(2, Math.round(b.h / 1400))));
    const padX = Math.min(500, b.w * 0.2);
    const padY = Math.min(500, b.h * 0.2);

    const nx = Math.max(1, Math.min(5, Math.floor((b.w - padX * 2) / stepX) + 1));
    const ny = Math.max(1, Math.min(5, Math.floor((b.h - padY * 2) / stepY) + 1));

    for (let ix = 0; ix < nx; ix++) {
      const px = nx === 1 ? b.cx : (b.minX + padX + (b.w - padX * 2) * (ix / (nx - 1)));
      for (let iy = 0; iy < ny; iy++) {
        const py = ny === 1 ? b.cy : (b.minY + padY + (b.h - padY * 2) * (iy / (ny - 1)));
        if (pointInPolygonWithHoles(px, py, poly, holes)) {
          out.push({ cx: roundMm(px), cy: roundMm(py), r: 45, type: 'downlight', auto: true });
        }
      }
    }
    return out;
  }

  function isNearWindowOpening(poly, openings) {
    const b = polygonBounds(poly);
    const narrow = Math.min(b.w, b.h);
    const wide = Math.max(b.w, b.h);
    if (narrow < 100 || narrow > 380 || wide < 600 || wide / Math.max(1, narrow) < 2.6) return false;
    for (const op of (openings || [])) {
      if (op.type !== 'window') continue;
      if (op.cx >= b.minX - 280 && op.cx <= b.maxX + 280 && op.cy >= b.minY - 280 && op.cy <= b.maxY + 280) {
        return true;
      }
    }
    return false;
  }

  function rasterizeLineOnCeilingGrid(cGrid, cols, rows, ox, oy, cell, x1, y1, x2, y2) {
    let c0 = Math.floor((x1 - ox) / cell);
    let r0 = Math.floor((y1 - oy) / cell);
    let c1 = Math.floor((x2 - ox) / cell);
    let r1 = Math.floor((y2 - oy) / cell);
    const dc = Math.abs(c1 - c0), dr = Math.abs(r1 - r0);
    const sc = c0 < c1 ? 1 : -1, sr = r0 < r1 ? 1 : -1;
    let err = dc - dr;
    let guard = 0;
    while (guard++ < 20000) {
      if (r0 >= 0 && r0 < rows && c0 >= 0 && c0 < cols) {
        const idx = r0 * cols + c0;
        if (cGrid[idx] === 0) cGrid[idx] = 4;
      }
      if (c0 === c1 && r0 === r1) break;
      const e2 = err * 2;
      if (e2 > -dr) { err -= dr; c0 += sc; }
      if (e2 < dc) { err += dc; r0 += sr; }
    }
  }

  // 从 CAD 天花分区线或房间轮廓生成统一吊顶分区数组
  function extractCeilingZones(gridCtx, wallPolygons, openings, ceilingSegs, lightItems, textItems, floorHeight, ceilingDefaults) {
    const defs = Object.assign({}, DEFAULT_CEILING_DEFAULTS, ceilingDefaults || {});
    const { grid, cols, rows, ox, oy, cell } = gridCtx;
    const hasCadCeiling = ceilingSegs && ceilingSegs.length >= 2;
    const cGrid = new Uint8Array(grid);

    if (hasCadCeiling) {
      for (const s of ceilingSegs) {
        rasterizeLineOnCeilingGrid(cGrid, cols, rows, ox, oy, cell, s.x1, s.y1, s.x2, s.y2);
      }
    }

    const visited = new Uint8Array(cols * rows);
    const queue = new Int32Array(cols * rows);
    const rawZones = [];
    const minZoneAreaMm2 = hasCadCeiling ? 140000 : 400000;

    for (let i = 0; i < cGrid.length; i++) {
      if (cGrid[i] !== 0 || visited[i]) continue;
      const mask = new Uint8Array(cols * rows);
      let qh = 0, qt = 0, count = 0;
      visited[i] = 1; mask[i] = 1; queue[qt++] = i;
      while (qh < qt) {
        const idx = queue[qh++];
        count++;
        const r = (idx / cols) | 0;
        const c = idx - r * cols;
        if (c > 0 && cGrid[idx - 1] === 0 && !visited[idx - 1]) { visited[idx - 1] = 1; mask[idx - 1] = 1; queue[qt++] = idx - 1; }
        if (c + 1 < cols && cGrid[idx + 1] === 0 && !visited[idx + 1]) { visited[idx + 1] = 1; mask[idx + 1] = 1; queue[qt++] = idx + 1; }
        if (r > 0 && cGrid[idx - cols] === 0 && !visited[idx - cols]) { visited[idx - cols] = 1; mask[idx - cols] = 1; queue[qt++] = idx - cols; }
        if (r + 1 < rows && cGrid[idx + cols] === 0 && !visited[idx + cols]) { visited[idx + cols] = 1; mask[idx + cols] = 1; queue[qt++] = idx + cols; }
      }
      if (count * cell * cell < minZoneAreaMm2) continue;

      const traced = traceGridLoops(mask, cols, rows, ox, oy, cell, v => v === 1);
      if (!traced || traced.polygon.length < 3) continue;

      const snappedOuter = snapPolygonToRefSegs(traced.polygon, wallPolygons, ceilingSegs, cell * 2.2);
      const snappedHoles = traced.holes
        .map(h => snapPolygonToRefSegs(h, wallPolygons, ceilingSegs, cell * 2.2))
        .filter(h => h.length >= 3 && Math.abs(polygonSignedArea(h)) >= 80000);

      const finalPoly = snappedOuter.length >= 3 ? snappedOuter : traced.polygon;
      let netAreaMm2 = Math.abs(polygonSignedArea(finalPoly));
      for (const h of snappedHoles) netAreaMm2 -= Math.abs(polygonSignedArea(h));
      if (netAreaMm2 < minZoneAreaMm2 * 0.7) continue;

      rawZones.push({
        polygon: finalPoly,
        holes: snappedHoles,
        areaM2: Math.round((netAreaMm2 / 1e6) * 100) / 100
      });
    }

    // 判定嵌套关系（某分区是否位于另一带孔分区的内孔之中）
    const nestedSet = new Set();
    for (let i = 0; i < rawZones.length; i++) {
      const b = polygonBounds(rawZones[i].polygon);
      for (let j = 0; j < rawZones.length; j++) {
        if (i === j || rawZones[j].holes.length === 0) continue;
        if (rawZones[j].holes.some(h => pointInPolygon(b.cx, b.cy, h))) {
          nestedSet.add(i);
          break;
        }
      }
    }

    // 按面积从大到小排序编号
    const indexed = rawZones.map((z, i) => ({ z, isNested: nestedSet.has(i) }));
    indexed.sort((a, b) => b.z.areaM2 - a.z.areaM2);

    const ceilings = [];
    indexed.forEach((entry, idx) => {
      const { polygon, holes, areaM2 } = entry.z;
      const matchedTexts = (textItems || []).filter(t => pointInPolygonWithHoles(t.x, t.y, polygon, holes));
      const anno = parseCeilingAnnotation(matchedTexts, floorHeight);

      let style = anno.style;
      let dropHeight = anno.dropHeight;

      if (!style) {
        if (isNearWindowOpening(polygon, openings)) {
          style = 'curtain_box';
        } else if (holes.length > 0) {
          style = 'recessed_cove';
        } else if (entry.isNested) {
          style = 'open';
        } else if (anno.roomName && /厨|卫/.test(anno.roomName)) {
          style = 'grid_panel';
        } else if (!hasCadCeiling && areaM2 >= 14) {
          style = 'double_eyelid';
        } else if (!hasCadCeiling && areaM2 < 6.5) {
          style = 'grid_panel';
        } else {
          style = 'flat';
        }
      }

      if (dropHeight === null) {
        if (style === 'open') dropHeight = 0;
        else if (style === 'curtain_box') dropHeight = 200;
        else if (style === 'recessed_cove') dropHeight = 260;
        else if (style === 'double_eyelid') dropHeight = 220;
        else if (style === 'grid_panel') dropHeight = 260;
        else dropHeight = defs.dropHeight;
      }

      // 匹配落入本分区的 CAD 灯具点位
      const matchedLights = (lightItems || [])
        .filter(l => pointInPolygonWithHoles(l.cx, l.cy, polygon, holes))
        .map(l => ({
          cx: roundMm(l.cx),
          cy: roundMm(l.cy),
          r: roundMm(Math.max(30, Math.min(280, l.r || 45))),
          type: (l.r || 45) > 95 ? 'pendant' : 'downlight',
          auto: false
        }));

      const styleSuffix = style === 'curtain_box' ? '窗帘盒'
        : (holes.length > 0 ? '回字边吊'
          : (entry.isNested ? '中心区' : '吊顶区'));
      const label = anno.roomName
        ? (hasCadCeiling && (style === 'curtain_box' || holes.length > 0 || entry.isNested) ? `${anno.roomName}·${styleSuffix}` : anno.roomName)
        : (style === 'curtain_box' ? `窗帘盒 ${idx + 1}` : `吊顶分区 ${idx + 1}`);

      ceilings.push({
        id: `ceil_${idx + 1}`,
        index: idx + 1,
        label,
        source: hasCadCeiling ? 'cad' : 'room_auto',
        areaM2,
        polygon,
        holes,
        style,
        dropHeight,
        edgeWidth: defs.edgeWidth,
        eyelidStep: defs.eyelidStep,
        coveDepth: defs.coveDepth,
        hasLightStrip: style === 'recessed_cove',
        lightMode: matchedLights.length > 0 ? 'cad' : (style === 'open' || style === 'curtain_box' ? 'none' : 'auto'),
        lights: matchedLights
      });
    });

    return ceilings;
  }

  // 在已有户型 Schema 上重建网格并叠加新上传的天花 CAD 图（或按房间重置）
  function rebuildGridForSchema(schema) {
    const wallPolys = (schema.wallPolygons || []).map(wp => wp.polygon);
    return computeGridMetricsAndPolygons(wallPolys, schema.openings || [], schema.bounds)._gridCtx;
  }

  function buildAutoCeilingZonesFromSchema(schema) {
    const gridCtx = rebuildGridForSchema(schema);
    const wallPolys = (schema.wallPolygons || []).map(wp => wp.polygon);
    const floorH = (schema.params && schema.params.floorHeight) || DEFAULT_PARAMS.floorHeight;
    return extractCeilingZones(gridCtx, wallPolys, schema.openings || [], [], [], [], floorH, schema.ceilingDefaults);
  }

  function mergeCeilingCadIntoSchema(schema, rawCeilingData, ceilingSourceName) {
    const rawSegs = rawCeilingData.segments || [];
    const rawArcs = rawCeilingData.arcs || [];
    const rawCircles = rawCeilingData.circles || [];
    const rawTexts = rawCeilingData.texts || [];

    // 计算天花图坐标系向当前户型的对齐平移与单位缩放
    const structSegs = rawSegs.filter(s => {
      const k = classifyLayer(s.layer, s.block);
      return k === 'wall' || k === 'door' || k === 'window';
    });
    const ceilOnlySegs = rawSegs.filter(s => classifyLayer(s.layer, s.block) === 'ceiling');
    const refPool = structSegs.length >= 4 ? structSegs : (ceilOnlySegs.length >= 2 ? ceilOnlySegs : rawSegs);
    if (refPool.length === 0) {
      throw new Error('天花图纸中未识别到有效线条，请检查是否包含 3-CLNG-PATT 或吊顶图层。');
    }

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const s of refPool) {
      minX = Math.min(minX, s.x1, s.x2); maxX = Math.max(maxX, s.x1, s.x2);
      minY = Math.min(minY, s.y1, s.y2); maxY = Math.max(maxY, s.y1, s.y2);
    }
    const rawSpan = Math.max(maxX - minX, maxY - minY);
    let unitScale = 1;
    if (rawSpan > 0 && rawSpan < 60) unitScale = 1000;
    else if (rawSpan >= 60 && rawSpan < 3000) unitScale = 10;

    let offsetX = -minX * unitScale;
    let offsetY = -minY * unitScale;
    // 如果天花图没有墙体只有纯天花线，则按包围盒中心对齐当前户型室内包围盒
    if (structSegs.length < 4 && schema.bounds) {
      const sb = schema.bounds;
      const curCx = (sb.minX + sb.maxX) * 0.5;
      const curCy = (sb.minY + sb.maxY) * 0.5;
      const rawCx = ((minX + maxX) * 0.5) * unitScale;
      const rawCy = ((minY + maxY) * 0.5) * unitScale;
      offsetX = curCx - rawCx;
      offsetY = curCy - rawCy;
    }

    const ceilingSegs = [];
    for (const s of rawSegs) {
      const k = classifyLayer(s.layer, s.block);
      if (k === 'ceiling' || (ceilOnlySegs.length < 2 && k === 'unknown')) {
        ceilingSegs.push({
          x1: s.x1 * unitScale + offsetX, y1: s.y1 * unitScale + offsetY,
          x2: s.x2 * unitScale + offsetX, y2: s.y2 * unitScale + offsetY,
          layer: s.layer || '0'
        });
      }
    }
    if (ceilingSegs.length < 2) {
      throw new Error('未在图纸中检测到天花造型分区线（如 3-CLNG-PATT / 天花 / 吊顶 图层）。');
    }

    const lightItems = collectCeilingLightItems(rawCircles, rawArcs, unitScale, offsetX, offsetY);
    const textItems = rawTexts.map(t => ({
      x: t.x * unitScale + offsetX,
      y: t.y * unitScale + offsetY,
      text: t.text,
      layer: t.layer || '0'
    }));

    const gridCtx = rebuildGridForSchema(schema);
    const wallPolys = (schema.wallPolygons || []).map(wp => wp.polygon);
    const floorH = (schema.params && schema.params.floorHeight) || DEFAULT_PARAMS.floorHeight;
    const ceilings = extractCeilingZones(gridCtx, wallPolys, schema.openings || [], ceilingSegs, lightItems, textItems, floorH, schema.ceilingDefaults);

    return Object.assign({}, schema, {
      schemaVersion: '2.2',
      ceilingSourceName: ceilingSourceName || '叠加天花图',
      ceilings
    });
  }

  function collectCeilingLightItems(rawCircles, rawArcs, unitScale, offsetX, offsetY) {
    const items = [];
    const pushIfNew = (cx, cy, r) => {
      if (r < 18 || r > 450) return;
      for (const ex of items) {
        if (Math.hypot(ex.cx - cx, ex.cy - cy) < 60) return;
      }
      items.push({ cx, cy, r });
    };
    for (const c of (rawCircles || [])) {
      if (classifyLayer(c.layer, c.block) !== 'ceiling_light') continue;
      pushIfNew(c.cx * unitScale + offsetX, c.cy * unitScale + offsetY, c.r * unitScale);
    }
    for (const a of (rawArcs || [])) {
      if (classifyLayer(a.layer, a.block) !== 'ceiling_light') continue;
      pushIfNew(a.cx * unitScale + offsetX, a.cy * unitScale + offsetY, a.r * unitScale);
    }
    return items;
  }

  // ---------------- 8. 统一入口：buildHouseSchema (Schema v2.2) ----------------
  function buildHouseSchema(rawData, sourceName, paramsOverride) {
    const rawSegs = rawData.segments || [];
    const rawArcs = rawData.arcs || [];
    const rawCircles = rawData.circles || [];
    const rawTexts = rawData.texts || [];
    if (rawSegs.length === 0) {
      throw new Error('图纸中未解析到有效线段，请检查是否为有效 DXF 或 DWG 文件。');
    }

    // 优先用墙体/门/窗层的包围盒做原点归零，避免远处的标注/图框拉偏坐标系
    const structuralSegs = rawSegs.filter(s => {
      const k = classifyLayer(s.layer, s.block);
      return k === 'wall' || k === 'door' || k === 'window';
    });
    const boundPool = structuralSegs.length >= 4 ? structuralSegs : rawSegs.filter(s => {
      const k = classifyLayer(s.layer, s.block);
      return k !== 'ignore' && k !== 'ceiling' && k !== 'ceiling_light' && k !== 'curtain';
    });

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const s of boundPool) {
      minX = Math.min(minX, s.x1, s.x2); maxX = Math.max(maxX, s.x1, s.x2);
      minY = Math.min(minY, s.y1, s.y2); maxY = Math.max(maxY, s.y1, s.y2);
    }

    const rawSpan = Math.max(maxX - minX, maxY - minY);
    let unitScale = 1;
    if (rawSpan > 0 && rawSpan < 60) unitScale = 1000;
    else if (rawSpan >= 60 && rawSpan < 3000) unitScale = 10;

    const wallSegs = [], unknownSegs = [], doorSegs = [], winSegs = [], ceilingSegs = [];
    for (const s of rawSegs) {
      const kind = classifyLayer(s.layer, s.block);
      if (kind === 'ignore' || kind === 'curtain' || kind === 'ceiling_light') continue;
      const ns = {
        x1: (s.x1 - minX) * unitScale, y1: (s.y1 - minY) * unitScale,
        x2: (s.x2 - minX) * unitScale, y2: (s.y2 - minY) * unitScale,
        layer: s.layer || '0'
      };
      if (kind === 'wall') wallSegs.push(ns);
      else if (kind === 'door') doorSegs.push(ns);
      else if (kind === 'window') winSegs.push(ns);
      else if (kind === 'ceiling') ceilingSegs.push(ns);
      else unknownSegs.push(ns);
    }

    const doorArcs = [], allArcs = [], windowArcs = [];
    for (const a of rawArcs) {
      const kind = classifyLayer(a.layer, a.block);
      if (kind === 'ignore' || kind === 'ceiling' || kind === 'ceiling_light' || kind === 'curtain') continue;
      const na = {
        cx: (a.cx - minX) * unitScale, cy: (a.cy - minY) * unitScale,
        r: a.r * unitScale,
        startAngle: a.startAngle, endAngle: a.endAngle,
        layer: a.layer || '0'
      };
      if (kind === 'window') windowArcs.push(na);
      else allArcs.push(na);
      if (kind === 'door') doorArcs.push(na);
    }

    const candidateWallSegs = wallSegs.length >= 4 ? cadOpenings.restoreWallEdges(wallSegs, unknownSegs) : wallSegs.concat(unknownSegs);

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
    cadOpenings.pairedDoors(doorSegs, doors, candidateWallSegs);
    cadOpenings.addPartitions(doors, candidateWallSegs, wallPolygons, pointInPolygon);
    const projections = new Map();
    const rounded = cadOpenings.roundedWindows(winSegs, windowArcs);
    const windows = detectWindows(rounded.lines, wallEdges, projections, doors);
    for (const run of rounded.runs) {
      windows.push({type:'window', windowType:'normal', ...run, outwardSign:1, override:{}});
    }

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
      const hint = projections.get(op.index);
      if (hint && inPos !== inNeg && hint.sign === op.outwardSign && gridInfo.netArea > 0) {
        op.windowType = 'bay';
        op.override = { windowType: 'bay', sillHeight: 500, windowHeight: 1800, bayDepth: hint.depth };
      }
    }

    const params = Object.assign({}, DEFAULT_PARAMS, paramsOverride || {});
    const lightItems = collectCeilingLightItems(rawCircles, rawArcs, unitScale, -minX * unitScale, -minY * unitScale);
    const textItems = rawTexts.map(t => ({
      x: (t.x - minX) * unitScale,
      y: (t.y - minY) * unitScale,
      text: t.text,
      layer: t.layer || '0'
    }));
    const ceilings = extractCeilingZones(
      gridInfo._gridCtx,
      wallPolygons,
      openings,
      ceilingSegs,
      lightItems,
      textItems,
      params.floorHeight,
      DEFAULT_CEILING_DEFAULTS
    );

    return {
      schemaVersion: '2.2',
      sourceName: sourceName || '未命名户型',
      ceilingSourceName: ceilingSegs.length >= 2 ? (sourceName || '同图天花层') : '',
      unit: 'mm',
      bounds,
      origin: { x: roundMm(minX * unitScale), y: roundMm(minY * unitScale) },
      metrics: {
        grossArea: gridInfo.grossArea,
        netArea: gridInfo.netArea
      },
      params,
      ceilingDefaults: Object.assign({}, DEFAULT_CEILING_DEFAULTS),
      wallPolygons: wallPolygons.map((poly, idx) => ({ id: `wpoly_${idx + 1}`, polygon: poly })),
      walls: [], // 兼容保留字段，v2 几何全由 wallPolygons + openings 精确驱动
      openings,
      rooms: gridInfo.rooms,
      outerPolygon: gridInfo.outerPolygon,
      ceilings
    };
  }

  return {
    DEFAULT_PARAMS,
    DEFAULT_CEILING_DEFAULTS,
    classifyLayer,
    extractFromDxfText,
    insetPolygon,
    generateAutoDownlights,
    zoneLights,
    footprintArea,
    buildAutoCeilingZonesFromSchema,
    mergeCeilingCadIntoSchema,
    parseDxfToHouseSchema: (text, name, params) => buildHouseSchema(extractFromDxfText(text), name, params),
    parseRawSegmentsToHouseSchema: (raw, name, params) => buildHouseSchema(raw, name, params)
  };
});
