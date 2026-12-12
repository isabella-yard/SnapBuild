const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const topology = require('../src/snapbuild/ui/dxf_topology.js');
const THREE = require('../src/snapbuild/ui/vendor/three.min.js');
const ui = path.resolve(__dirname, '../src/snapbuild/ui');
const sample = topology.parseDxfToHouseSchema(fs.readFileSync(path.join(ui, '../assets/test_house.dxf'), 'utf8'), 'test_house.dxf');
const cases = { sample };
if (fs.existsSync(path.join(__dirname, 'cs_raw.json'))) {
  cases.cs = topology.parseRawSegmentsToHouseSchema(require('./cs_raw.json'), 'cs.dwg');
}
if (process.argv[2]) {
  for (const [name, data] of Object.entries(cases)) {
    for (const zone of data.ceilings) zone.renderLights = topology.zoneLights(zone);
    fs.writeFileSync(path.join(process.argv[2], `${name}-041.json`), JSON.stringify(data));
  }
}
// Exercise real meshes and camera matrices without a GPU.
global.THREE = { ...THREE, WebGLRenderer: class {
  constructor() { this.shadowMap = {}; this.domElement = {addEventListener() {}}; }
  setPixelRatio() {} setSize() {} render() {}
} };
global.window = { addEventListener() {}, SnapBuildTopology: topology };
global.requestAnimationFrame = () => {};
require('../src/snapbuild/ui/house_params.js');
require('../src/snapbuild/ui/preview3d.js');
function preview(data) {
  const p = new window.SnapBuildPreview3D({clientWidth:696, clientHeight:540, appendChild() {}});
  p.setHouseSchema(structuredClone(data), true);
  return p;
}
function checkFit(p) {
  p.camera.updateMatrixWorld(); p.scene.updateMatrixWorld(true);
  p.houseGroup.traverse(obj => {
    if (!obj.isMesh || obj.userData.openingId) return;
    const pos = obj.geometry.attributes.position;
    for (let i=0; i<pos.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(pos,i).applyMatrix4(obj.matrixWorld).project(p.camera);
      assert.ok(Math.max(Math.abs(v.x),Math.abs(v.y)) < 0.96 && Math.abs(v.z)<1, `Clipped vertex ${v.toArray()}`);
    }
  });
}
for (const [name, s] of Object.entries(cases)) {
  test(`${name}: footprint matches slab`, () => {
    const poly = s.outerPolygon;
    const area = Math.abs(poly.reduce((n,[x,y],i) => {
      const [u,v] = poly[(i+1)%poly.length]; return n + x*v-y*u;
    },0)) / 2e6;
    assert.ok(Math.abs(s.metrics.grossArea-area)<0.005);
  });
  test(`${name}: fit view at normal and narrow sizes`, () => {
    const p=preview(s); checkFit(p); p.container.clientWidth=376; p.resize(); checkFit(p);
    assert.equal(p.pickMeshes.length,s.openings.length);
  });
}
test('bay: stone, frame and pick envelope match both directions', () => {
  const p=preview(sample); const w=p.schema.openings.find(o=>o.type==='window');
  for (const sign of [1,-1]) {
    w.override={windowType:'bay',bayDepth:600,bayOutward:sign,sillHeight:500,windowHeight:1800};
    p.rebuildGeometry(); p.resetView(); checkFit(p);
    const pick=p.pickMeshes.find(o=>o.userData.openingId===w.id);
    assert.ok(Math.abs(pick.position.z+w.cy/1000+Math.cos(w.angle)*sign*0.3)<1e-6);
    const stone=p.houseGroup.children.filter(o=>o.material===p.mats.bayStone);
    assert.equal(stone.length,2);
    assert.deepEqual(stone.map(o=>Math.round(o.geometry.parameters.width*1000)),[w.width,w.width+60]);
  }
});
test('ceiling thickness slider accepts 240 mm', () => {
  const tag=fs.readFileSync(path.join(ui,'index.html'),'utf8').match(/<input id="rng-ceilingThickness"[^>]+>/)[0];
  const attr=k=>Number(tag.match(new RegExp(k+'="(\\d+)"'))[1]);
  assert.equal((240-attr('min'))%attr('step'),0);
});

test('glass bay adds two side panes and a single pick target', () => {
  const p=preview(sample), w=p.schema.openings.find(o=>o.type==='window');
  const panes=()=>{ let count=0; p.houseGroup.traverse(o=>{if(o.material===p.mats.winGlass) count++;}); return count; };
  const before=panes();
  w.override={windowType:'bay',bayDepth:600};
  p.glazed.add(w.id); p.rebuildGeometry();
  assert.equal(panes(),before+2);
  assert.equal(p.pickMeshes.filter(o=>o.userData.openingId===w.id).length,1);
  p.glazed.delete(w.id); p.rebuildGeometry();
  assert.equal(panes(),before);
});
test('low floor height limits the opening before preview and submission', () => {
  const s=structuredClone(sample); s.params.floorHeight=2200;
  assert.ok(window.SnapBuildParams.normalize(s).length);
  assert.equal(s.params.windowHeight,1280);
  assert.deepEqual(window.SnapBuildParams.normalize(s),[]);
});
test('open ceiling preserves CAD pendant and bedroom perimeter has downlights', () => {
  const open=sample.ceilings.find(z=>z.style==='open');
  assert.equal(topology.zoneLights(open)[0].type,'pendant');
  assert.ok(topology.zoneLights(sample.ceilings.find(z=>z.label==='次卧')).length>0);
});
function windowPlan(near,far,returns=true) {
  const segments=[];
  const line=(x1,y1,x2,y2,layer='wall')=>segments.push({x1,y1,x2,y2,layer});
  const outline=[[0,0],[1500,0],[1500,240],[240,240],[240,3760],[4760,3760],
    [4760,240],[3500,240],[3500,0],[5000,0],[5000,4000],[0,4000]];
  outline.forEach(([x,y],i)=>line(x,y,...outline[(i+1)%outline.length]));
  line(1500,far,3500,far,'window');
  line(1500,near,1500,far,'window');
  if(returns) line(3500,near,3500,far,'window');
  return topology.parseRawSegmentsToHouseSchema({segments},'window.dxf').openings[0];
}
test('deep interior sill or a single return cannot trigger a bay',()=>{
  assert.equal(windowPlan(0,600).windowType,'normal');
  assert.equal(windowPlan(0,-600,false).windowType,'normal');
});
test('external U-shaped window seats on the jambs, measuring only the projection',()=>{
  for (const near of [0,240]) {
    const w=windowPlan(near,-600);
    assert.equal(w.windowType,'bay');
    assert.equal(w.thickness,240);
    assert.equal(w.cy,720);
    assert.equal(w.outwardSign,-1);
    assert.equal(w.override.bayDepth,600);
  }
});

test('CAD double eyelid lower opening expands by 45 mm on each side',()=>{
  const s=structuredClone(sample);
  const polygon=[[0,0],[4000,0],[4000,3000],[0,3000]];
  const hole=[[300,300],[3700,300],[3700,2700],[300,2700]];
  s.ceilings=[{style:'double_eyelid',lightMode:'none',polygon,holes:[hole],dropHeight:200}];
  const p=preview(s); p.interactionMode='ceiling'; p.ceilingViewMode='solid';
  const levels=[];
  p._addExtrudedPolyWithHoles=(poly,holes)=>{levels.push(holes[0]);};
  p._buildCeilingsGeometry(2800);
  assert.deepEqual(levels[0],hole);
  assert.deepEqual(levels[1],[[255,255],[3745,255],[3745,2745],[255,2745]]);
});
