/**
 * 秒筑 (SnapBuild) v0.2 - 双图纸（内置标准三居室 + 真实工程 cs.dwg）自动化回归测试
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const topology = require('../src/snapbuild/ui/dxf_topology.js');

// 1. 标准三居室 test_house.dxf 回归测试
const dxfPath = path.resolve(__dirname, '../samples/test_house.dxf');
const t0 = Date.now();
const th = topology.parseDxfToHouseSchema(fs.readFileSync(dxfPath, 'utf8'), 'test_house.dxf');
const thMs = Date.now() - t0;

const thDoors = th.openings.filter(o => o.type === 'door');
const thWins = th.openings.filter(o => o.type === 'window');
const thCeilings = th.ceilings || [];
console.log(`[test_house.dxf] ${thMs}ms | 墙块=${th.wallPolygons.length} | 门=${thDoors.length} | 窗=${thWins.length} | 建面=${th.metrics.grossArea}㎡ | 套内=${th.metrics.netArea}㎡ | 房间=${th.rooms.length} | 吊顶分区=${thCeilings.length}`);
assert(th.wallPolygons.length >= 10, 'test_house 墙体多边形异常');
assert(thDoors.length === 6, `test_house 期望6门，实际${thDoors.length}`);
assert(thWins.length === 7, `test_house 期望7窗，实际${thWins.length}`);
assert(th.metrics.grossArea > 85 && th.metrics.grossArea < 95, `test_house 建面异常: ${th.metrics.grossArea}`);
assert(thCeilings.length >= 8, `test_house 期望识别 >=8 个 CAD 吊顶分区（含窗帘盒与回字内外区），实际${thCeilings.length}`);
assert(thCeilings.every(z => z.source === 'cad'), 'test_house 吊顶分区来源应为 cad');

const coveZone = thCeilings.find(z => z.style === 'recessed_cove' && z.holes && z.holes.length > 0);
assert(coveZone, 'test_house 应识别出客厅带内孔的回字灯槽边吊分区');
assert(coveZone.dropHeight === 260, `客厅回字灯槽 CH+2540 期望下吊260mm，实际${coveZone.dropHeight}`);
assert(coveZone.lights && coveZone.lights.length >= 6, `客厅边吊期望识别 >=6 盏 CAD 筒灯，实际${coveZone.lights ? coveZone.lights.length : 0}`);

const curtainZones = thCeilings.filter(z => z.style === 'curtain_box');
assert(curtainZones.length >= 3, `test_house 期望识别 >=3 个窗帘盒分区，实际${curtainZones.length}`);

const gridZones = thCeilings.filter(z => z.style === 'grid_panel');
assert(gridZones.length >= 2, `test_house 期望识别厨卫 >=2 个铝扣板分区，实际${gridZones.length}`);

// 1.5 双图叠加测试：先按房间重置，再调用 mergeCeilingCadIntoSchema 叠加天花 DXF
const resetZones = topology.buildAutoCeilingZonesFromSchema(th);
assert(resetZones.length === th.rooms.length, `按房间重置期望 ${th.rooms.length} 区，实际 ${resetZones.length}`);
const rawCeil = topology.extractFromDxfText(fs.readFileSync(dxfPath, 'utf8'));
const merged = topology.mergeCeilingCadIntoSchema({ ...th, ceilings: resetZones }, rawCeil, 'test_ceiling.dxf');
assert(merged.ceilings.length === thCeilings.length, `叠加天花 DXF 期望恢复 ${thCeilings.length} 区，实际 ${merged.ceilings.length}`);

// 2. 真实工程图纸 cs.dwg 回归测试（如有提取缓存）
const csRawPath = path.resolve(__dirname, './cs_raw.json');
if (fs.existsSync(csRawPath)) {
  const csRaw = JSON.parse(fs.readFileSync(csRawPath, 'utf8'));
  const t1 = Date.now();
  const cs = topology.parseRawSegmentsToHouseSchema(csRaw, 'cs.dwg');
  const csMs = Date.now() - t1;
  const csDoors = cs.openings.filter(o => o.type === 'door');
  const csWins = cs.openings.filter(o => o.type === 'window');
  const csCeilings = cs.ceilings || [];

  console.log(`[cs.dwg] ${csMs}ms | 墙块=${cs.wallPolygons.length} | 门=${csDoors.length} | 窗=${csWins.length} | 建面=${cs.metrics.grossArea}㎡ | 套内=${cs.metrics.netArea}㎡ | 房间=${cs.rooms.length} | 吊顶分区=${csCeilings.length}`);
  assert(cs.wallPolygons.length >= 10, `cs.dwg 墙体多边形遗漏: ${cs.wallPolygons.length}`);
  assert(csDoors.length === 5, `cs.dwg 期望5门，实际${csDoors.length}`);
  assert(csWins.length === 7, `cs.dwg 期望7窗，实际${csWins.length}`);
  assert(csCeilings.length === cs.rooms.length, `无天花层的 cs.dwg 应自动按房间生成 ${cs.rooms.length} 个吊顶分区，实际${csCeilings.length}`);
  assert(csCeilings.every(z => z.source === 'room_auto'), 'cs.dwg 吊顶分区来源应为 room_auto');

  // 校验全部 5 扇门方向均为精确正交（3 扇 90° 竖门 + 2 扇 0° 横门），零偏位
  const vDoors = csDoors.filter(d => Math.abs(d.angle - Math.PI / 2) < 0.05);
  const hDoors = csDoors.filter(d => Math.abs(d.angle) < 0.05 || Math.abs(d.angle - Math.PI) < 0.05);
  assert(vDoors.length === 3, `cs.dwg 期望3扇竖门，实际${vDoors.length}`);
  assert(hDoors.length === 2, `cs.dwg 期望2扇横门，实际${hDoors.length}`);
}

console.log('ALL REGRESSION TESTS PASSED!');
