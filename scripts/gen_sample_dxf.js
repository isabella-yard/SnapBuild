/**
 * 生成标准三居室户型测试 DXF（严格采用公司规范图层：1-WALL / 2-WALL / 2-DOOR / 2-WINDOW）
 * 附带少量标注/家具噪声层，用于端到端验收过滤与拓扑精度
 */
const fs = require('fs');
const path = require('path');

const entities = [];

function addLine(x1, y1, x2, y2, layer) {
  entities.push([
    '0', 'LINE',
    '8', layer,
    '10', x1.toFixed(2), '20', y1.toFixed(2), '30', '0.0',
    '11', x2.toFixed(2), '21', y2.toFixed(2), '31', '0.0'
  ].join('\n'));
}

function addArc(cx, cy, r, startAng, endAng, layer) {
  entities.push([
    '0', 'ARC',
    '8', layer,
    '10', cx.toFixed(2), '20', cy.toFixed(2), '30', '0.0',
    '40', r.toFixed(2),
    '50', startAng.toFixed(2),
    '51', endAng.toFixed(2)
  ].join('\n'));
}

// 绘制平行双线墙段（支持分段跳过门窗洞口）
function addDoubleWall(x1, y1, x2, y2, thickness, layer, gaps = []) {
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  const ux = dx / len, uy = dy / len;
  const nx = -uy, ny = ux;
  const ht = thickness * 0.5;

  const sortedGaps = [...gaps].sort((a, b) => a[0] - b[0]);
  const segs = [];
  let cur = 0;
  for (const [g0, g1] of sortedGaps) {
    if (g0 > cur + 1) segs.push([cur, g0]);
    cur = Math.max(cur, g1);
  }
  if (len > cur + 1) segs.push([cur, len]);

  for (const [t0, t1] of segs) {
    const ax1 = x1 + ux * t0 + nx * ht, ay1 = y1 + uy * t0 + ny * ht;
    const ax2 = x1 + ux * t1 + nx * ht, ay2 = y1 + uy * t1 + ny * ht;
    const bx1 = x1 + ux * t0 - nx * ht, by1 = y1 + uy * t0 - ny * ht;
    const bx2 = x1 + ux * t1 - nx * ht, by2 = y1 + uy * t1 - ny * ht;
    addLine(ax1, ay1, ax2, ay2, layer);
    addLine(bx1, by1, bx2, by2, layer);
    // 端头封口
    addLine(ax1, ay1, bx1, by1, layer);
    addLine(ax2, ay2, bx2, by2, layer);
  }
}

// 在水平墙上画门（门扇 + 90度圆弧）
function addDoorH(cx, cy, width, thickness, swingDir = 1) {
  const hx = cx - width * 0.5;
  addLine(hx, cy, hx, cy + swingDir * width, '2-DOOR');
  if (swingDir > 0) addArc(hx, cy, width, 0, 90, '2-DOOR');
  else addArc(hx, cy, width, 270, 360, '2-DOOR');
}

// 在竖直墙上画门
function addDoorV(cx, cy, width, thickness, swingDir = 1) {
  const hy = cy - width * 0.5;
  addLine(cx, hy, cx + swingDir * width, hy, '2-DOOR');
  if (swingDir > 0) addArc(cx, hy, width, 0, 90, '2-DOOR');
  else addArc(cx, hy, width, 90, 180, '2-DOOR');
}

// 在水平墙上画三线窗
function addWinH(cx, cy, width, thickness) {
  const x0 = cx - width * 0.5, x1 = cx + width * 0.5;
  const ht = thickness * 0.5;
  addLine(x0, cy - ht, x1, cy - ht, '2-WINDOW');
  addLine(x0, cy,      x1, cy,      '2-WINDOW');
  addLine(x0, cy + ht, x1, cy + ht, '2-WINDOW');
  addLine(x0, cy - ht, x0, cy + ht, '2-WINDOW');
  addLine(x1, cy - ht, x1, cy + ht, '2-WINDOW');
}

// 在竖直墙上画三线窗
function addWinV(cx, cy, width, thickness) {
  const y0 = cy - width * 0.5, y1 = cy + width * 0.5;
  const ht = thickness * 0.5;
  addLine(cx - ht, y0, cx - ht, y1, '2-WINDOW');
  addLine(cx,      y0, cx,      y1, '2-WINDOW');
  addLine(cx + ht, y0, cx + ht, y1, '2-WINDOW');
  addLine(cx - ht, y0, cx + ht, y0, '2-WINDOW');
  addLine(cx - ht, y1, cx + ht, y1, '2-WINDOW');
}

// 户型外形：10200 x 9200 略带右下角内凹的真实住宅轮廓（建面约 91 ㎡）
// 1. 南外墙 (y = 120): 从 x = 0 到 x = 7600（南向客厅落地窗 + 次卧飘窗）
addDoubleWall(0, 120, 7600, 120, 240, '1-WALL', [[1200, 3400], [4900, 6500]]);
addWinH(2300, 120, 2200, 240);
addWinH(5700, 120, 1600, 240);

// 2. 右下退台外墙 (x = 7600, y = 120 -> 1920) 与东延南外墙 (y = 1920, x = 7600 -> 10200)
addDoubleWall(7600, 120, 7600, 1920, 240, '1-WALL', []);
addDoubleWall(7600, 1920, 10200, 1920, 240, '1-WALL', [[800, 1800]]);
addDoorH(8900, 1920, 1000, 240, 1); // 入户大门

// 3. 东外墙 (x = 10080, y = 1920 -> 9200)
addDoubleWall(10080, 1920, 10080, 9200, 240, '1-WALL', [[2200, 3400], [5000, 6200]]);
addWinV(10080, 4720, 1200, 240);
addWinV(10080, 7520, 1200, 240);

// 4. 北外墙 (y = 9080, x = 0 -> 10200)
addDoubleWall(0, 9080, 10200, 9080, 240, '1-WALL', [[1100, 2700], [4500, 6000]]);
addWinH(1900, 9080, 1600, 240);
addWinH(5250, 9080, 1500, 240);

// 5. 西外墙 (x = 120, y = 0 -> 9200)
addDoubleWall(120, 0, 120, 9200, 240, '1-WALL', [[3800, 5200]]);
addWinV(120, 4500, 1400, 240);

// 6. 室内隔墙 (2-WALL, 厚度 120mm)
// 客厅与次卧分墙 (x = 4300, y = 120 -> 4800)
addDoubleWall(4300, 120, 4300, 4800, 120, '2-WALL', [[3400, 4300]]);
addDoorV(4300, 3970, 900, 120, 1); // 南次卧门

// 横向主走廊隔墙 (y = 4800, x = 120 -> 7600)
addDoubleWall(120, 4800, 7600, 4800, 120, '2-WALL', [[2700, 3600], [5800, 6700]]);
addDoorH(3270, 4800, 900, 120, 1); // 主卧门
addDoorH(6370, 4800, 900, 120, 1); // 书房/北卧门

// 主卧与北卧隔墙 (x = 4000, y = 4800 -> 9080)
addDoubleWall(4000, 4800, 4000, 9080, 120, '2-WALL', []);

// 厨卫与玄关纵向隔墙 (x = 7600, y = 1920 -> 9080)
addDoubleWall(7600, 1920, 7600, 9080, 120, '2-WALL', [[2200, 3050], [4700, 5500]]);
addDoorV(7600, 4545, 850, 120, 1); // 卫生间门
addDoorV(7600, 7020, 800, 120, 1); // 厨房门

// 卫生间与厨房分墙 (y = 5800, x = 7600 -> 10080)
addDoubleWall(7600, 5800, 10080, 5800, 120, '2-WALL', []);

// 故意添加公司规范里的家具线与标注线，验证拓扑引擎能够准确忽略噪声层
addLine(1000, 1500, 3200, 1500, '2-PLAN-FURN-MOVE');
addLine(1000, 2300, 3200, 2300, '2-PLAN-FURN-MOVE');
addLine(0, -600, 10200, -600, '0-DIM-PL-1');

const dxf = [
  '0', 'SECTION',
  '2', 'HEADER',
  '9', '$ACADVER', '1', 'AC1024',
  '9', '$INSUNITS', '70', '4',
  '0', 'ENDSEC',
  '0', 'SECTION',
  '2', 'ENTITIES',
  ...entities,
  '0', 'ENDSEC',
  '0', 'EOF'
].join('\n') + '\n';

const root = path.resolve(__dirname, '..');
const out1 = path.join(root, 'samples', 'test_house.dxf');
const out2 = path.join(root, 'src', 'snapbuild', 'assets', 'test_house.dxf');

fs.writeFileSync(out1, dxf, 'utf8');
fs.writeFileSync(out2, dxf, 'utf8');
console.log(`已生成标准测试户型 DXF:\n  ${out1}\n  ${out2}\n  图元数: ${entities.length}`);
