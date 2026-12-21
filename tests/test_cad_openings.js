const test = require('node:test');
const assert = require('node:assert/strict');
const t = require('../src/snapbuild/ui/dxf_topology.js');
const line = (layer,x1,y1,x2,y2) => ({layer,x1,y1,x2,y2});
const wall = (...p) => line('1-WALL',...p);
const door = (...p) => line('FF-Door',...p);
const win = (...p) => line('FF-Win',...p);
const parse = (segments,arcs=[]) => t.parseRawSegmentsToHouseSchema({segments,arcs},'plan.dwg');
function shell() {
  const points=[[0,0],[1100,0],[1100,200],[200,200],[200,3800],[4800,3800],
    [4800,200],[2000,200],[2000,0],[5000,0],[5000,4000],[0,4000]];
  return points.map(([x,y],i)=>wall(x,y,...points[(i+1)%points.length]));
}
test('paired door lines close an exterior gap without a swing arc',()=>{
  const lines=[door(1100,0,2000,0),door(2000,200,1100,200),door(1100,200,2000,200),door(1100,460,2000,460)];
  for(const group of [lines,lines.toReversed()]) {
    const s=parse([...shell(),...group]);
    assert.equal(s.openings.length,1);
    const [o]=s.openings;
    assert.deepEqual([o.type,o.cx,o.cy,o.width,o.thickness],['door',1550,100,900,200]);
    assert.ok(s.metrics.netArea>16 && s.metrics.grossArea===20);
  }
});
test('window arcs never supply a door hinge',()=>{
  const s=parse(shell(),[{cx:1100,cy:0,r:900,startAngle:0,endAngle:90,layer:'FF-Win'}]);
  assert.equal(s.openings.filter(o=>o.type==='door').length,0);
  assert.equal(s.metrics.netArea,0);
});
test('concentric glazing with tessellated edges connects tangent runs without merging a nearby window',()=>{
  const arcs=[800,880,960,1040].map(r=>({cx:3500,cy:2600,r,startAngle:0,endAngle:90,layer:'FF-Win'}));
  const lines=[];
  for(const {r} of arcs){
    lines.push(win(1500,2600+r,3500,2600+r),win(3500+r,1500,3500+r,2600),win(4540,1500+r-1040,5500,1500+r-1040));
    const p=i=>[3500+r*Math.cos(i*Math.PI/48),2600+r*Math.sin(i*Math.PI/48)];
    for(let i=0;i<24;i++) lines.push(win(...p(i),...p(i+1)));
  }
  const windows=segs=>parse([...shell(),...segs],arcs).openings.filter(o=>o.type==='window');
  const found=windows(lines);
  assert.ok(found.some(o=>o.width===2000 && o.cy===3520));
  assert.ok(found.some(o=>o.width===1100 && o.cx===4420));
  assert.ok(found.some(o=>o.width===960));
  assert.ok(found.some(o=>o.angle>0.1 && o.angle<1.5 || o.angle>1.65 && o.angle<3.04));
  assert.deepEqual(found,windows(lines.filter(s=>s.x1===s.x2 || s.y1===s.y2)));
});
test('a narrow U-shaped wall only recovers its missing edge when the exact line exists',()=>{
  const u=[wall(3000,1000,3100,1000),wall(3000,1000,3000,1900),wall(3000,1900,3100,1900)];
  const extra=line('FF-Fixed',3100,1900,3100,1000);
  assert.equal(parse([...shell(),...u,extra]).wallPolygons.length,2);
  assert.equal(parse([...shell(),...u]).wallPolygons.length,1);
});

test('diagonal bay returns use the jamb span rather than the outside trim',()=>{
  const lines=[win(1100,200,2000,200),win(1100,0,1290,-300),win(1290,-300,1810,-300),
    win(1810,-300,2000,0),win(1010,0,1250,-350),win(1250,-350,1850,-350),win(1850,-350,2090,0)];
  const [w]=parse([...shell(),...lines]).openings;
  assert.deepEqual([w.cx,w.width,w.windowType,w.override.bayDepth],[1550,900,'bay',350]);
});
test('only a wall centreline continuing a slim door gets the matching partition',()=>{
  const lines=[door(2270,1600,2270,2250),door(2330,1600,2330,2250),
    wall(2300,2250,2300,3800),wall(2300,1600,2300,200),wall(2700,900,2700,1800)];
  const s=parse([...shell(),...lines]);
  assert.equal(s.wallPolygons.length,3);
  assert.deepEqual(s.wallPolygons.slice(1).map(w=>[...new Set(w.polygon.map(p=>p[0]))].sort()),[[2270,2330],[2270,2330]]);
});
test('a three-rail window inherits its missing edge from an adjacent door',()=>{
  const lines=[door(2300,1800,3100,1800),door(2300,1900,3100,1900),
    ...[1800,1833.33,1866.67].map(y=>win(1000,y,2300,y))];
  const w=parse([...shell(),...lines]).openings.find(o=>o.type==='window');
  assert.equal(w.cy,1850);
});
test('mixed door-window layer honors explicit block names',()=>{
  assert.equal(t.classifyLayer('DS-门窗','WINDOW_abc#5'),'window');
  assert.equal(t.classifyLayer('DS-门窗','DOOR_xyz#5'),'door');
  assert.equal(t.classifyLayer('DS-门窗','LEGEND_123#5'),'door');
  assert.equal(t.classifyLayer('DOOR_WIN','WINDOW_1'),'window');
});
