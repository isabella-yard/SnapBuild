(function (root) {
  'use strict';
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Math.round(n)));
  const fields = {
    floorHeight: [2200,4500,'层高'], doorHeight: [1800,3000,'门洞高'],
    sillHeight: [0,1800,'窗台高'], windowHeight: [250,2800,'窗洞高'],
    ceilingThickness: [50,600,'天花厚']
  };
  function normalize(schema) {
    const p = schema.params;
    const changes = [];
    function limit(obj, key, lo, hi, label) {
      if (obj[key] == null) return;
      const next = clamp(obj[key],lo,hi);
      if (next !== obj[key]) changes.push(`${label}已调整为 ${next} mm`);
      obj[key] = next;
    }
    for (const [key, [lo, hi, label]] of Object.entries(fields)) {
      const max = key === 'windowHeight' ? p.floorHeight - p.sillHeight - 20
        : key === 'doorHeight' ? p.floorHeight - 20 : hi;
      limit(p,key,lo,Math.min(hi,max),label);
    }
    for (const op of schema.openings) {
      const ov = op.override || {};
      if (op.type === 'door') {
        limit(ov,'doorHeight',600,Math.min(3400,p.floorHeight-20),op.label);
        continue;
      }
      const type = ov.windowType || op.windowType || 'normal';
      const bay = type === 'bay';
      limit(ov,'bayDepth',250,1100,`${op.label}进深`);
      limit(ov,'sillHeight',bay ? 50 : 0,1800,`${op.label}窗台高`);
      const sill = ov.sillHeight ?? (bay ? 500 : type === 'floor' ? 0 : p.sillHeight);
      const h = ov.windowHeight ?? (bay ? 1800 : type === 'floor' ? p.floorHeight-250 : p.windowHeight);
      const max = p.floorHeight-sill-20;
      if (h>max || h<250 || ov.windowHeight != null) {
        op.override = ov;
        ov.windowHeight = h;
        limit(ov,'windowHeight',250,max,`${op.label}洞高`);
      }
    }
    return changes;
  }
  root.SnapBuildParams = { normalize };
})(window);
