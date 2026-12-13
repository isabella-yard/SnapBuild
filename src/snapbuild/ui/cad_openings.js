(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SnapBuildOpenings = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const dist = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1]);
  const ends = s => [[s.x1,s.y1],[s.x2,s.y2]];
  const near = (a,b) => dist(a,b)<=2;
  const mid = (a,b) => [(a[0]+b[0])/2,(a[1]+b[1])/2];
  const mm = n => Math.round(n*10000)/10000;
  const dot = (a,b) => a[0]*b[0]+a[1]*b[1];
  const sub = (a,b) => [a[0]-b[0],a[1]-b[1]];
  function run(a,b,thickness) {
    const [cx,cy]=mid(a,b);
    let angle=Math.atan2(b[1]-a[1],b[0]-a[0]);
    if (angle<0) angle+=Math.PI;
    if (angle>=Math.PI-1e-8) angle=0;
    return {cx:mm(cx),cy:mm(cy),angle,width:mm(dist(a,b)),thickness:mm(thickness)};
  }

  // SketchUp may retain a coincident edge only on the furniture layer. Require
  // both short wall ends AND the opposite wall edge before restoring that side.
  function restoreWallEdges(walls,other) {
    const index=new Map();
    const key=([x,y])=>`${mm(x)},${mm(y)}`;
    function link(a,b) {
      if (!index.has(key(a))) index.set(key(a),[]);
      index.get(key(a)).push(b);
    }
    for(const s of walls) { const [a,b]=ends(s); link(a,b); link(b,a); }
    const next=p=>index.get(key(p))||[];
    return walls.concat(other.filter(s=>{
      const [a,b]=ends(s),len=dist(a,b);
      if(len<360 || next(a).some(p=>near(p,b))) return false;
      return next(a).some(c=>{
        const w=dist(a,c);
        if(w<50 || w>400 || w>=len || Math.abs(dot(sub(c,a),sub(b,a)))>2*len) return false;
        return next(b).some(d=>dist(sub(c,a),sub(d,b))<=2 && next(c).some(p=>near(p,d)));
      });
    }));
  }

  function pairedDoors(lines,doors,walls) {
    const candidates=[];
    const hit=p=>walls.some(e=>{
      const [a,b]=ends(e),v=sub(b,a),t=Math.max(0,Math.min(1,dot(sub(p,a),v)/dot(v,v)));
      return dist(p,[a[0]+t*v[0],a[1]+t*v[1]])<4;
    });
    for(let i=0;i<lines.length;i++) {
      const [a,b]=ends(lines[i]),len=dist(a,b);
      if(len<480 || len>3200) continue;
      const v=sub(b,a);
      for(let j=i+1;j<lines.length;j++) {
        let [c,d]=ends(lines[j]);
        if(dist(a,c)>dist(a,d)) [c,d]=[d,c];
        const w=dist(a,c);
        if(w<55 || w>360 || dist(sub(a,c),sub(b,d))>3 || Math.abs(dot(v,sub(c,a)))>3*len) continue;
        const op=run(mid(a,c),mid(b,d),w);
        // Ignore the open leaf of a swing door, including thick double lines.
        if(doors.some(o=>[a,b,c,d].some(p=>dist(p,[o.cx,o.cy])<o.width/2+60))) continue;
        candidates.push({op,score:[a,b,c,d].filter(hit).length});
      }
    }
    candidates.sort((a,b)=>b.score-a.score || a.op.thickness-b.op.thickness);
    for(const {op} of candidates) {
      if(doors.some(o=>dist([op.cx,op.cy],[o.cx,o.cy])<Math.min(o.width,op.width)*0.5)) continue;
      doors.push({type:'door',...op,override:{}});
    }
  }

  // Keep each straight tangent separate. Replace only the matching arc edges,
  // which DWG emits in addition to the arcs and ASCII DXF does not emit.
  function roundedWindows(lines,arcs) {
    const used=new Set(),runs=[];
    const rad=a=>a*Math.PI/180;
    const unit=a=>[Math.cos(a),Math.sin(a)];
    const groups=[];
    for(const a of arcs) {
      const start=rad(a.startAngle),end=rad(a.endAngle);
      let sweep=Math.atan2(Math.sin(end-start),Math.cos(end-start));
      if(Math.abs(sweep)<0.2 || a.r<250) continue;
      const center=[a.cx,a.cy];
      const points=[unit(start),unit(end)];
      const group=groups.find(g=>near(center,g.center)&&points.every(p=>g.points.some(q=>dist(p,q)<0.001)));
      if(group) group.radii.push(a.r);
      else groups.push({center,points,start,sweep,radii:[a.r]});
    }
    for(const {center,points,start,sweep,radii} of groups) {
      const lo=Math.min(...radii),hi=Math.max(...radii),w=hi-lo,r=(lo+hi)/2;
      if(w<55 || w>420) continue;
      const at=(v,radius)=>[center[0]+radius*v[0],center[1]+radius*v[1]];
      const tangentRuns=points.map(u=>{
        const matches=[];
        for(const s of lines) {
          let [a,b]=ends(s);
          if(dist(a,at(u,r))>dist(b,at(u,r))) [a,b]=[b,a];
          if(dist(a,b)<350 || Math.abs(dot(sub(b,a),u))>2) continue;
          if(radii.some(radius=>near(a,at(u,radius)))) matches.push({s,v:sub(b,a)});
        }
        if(matches.length<2 || !matches.every(m=>dist(m.v,matches[0].v)<3)) return null;
        const p=at(u,r),[dx,dy]=matches[0].v;
        return {matches,op:run(p,[p[0]+dx,p[1]+dy],w)};
      });
      if(tangentRuns.some(t=>!t)) continue;
      for(const t of tangentRuns) {
        runs.push(t.op);
        t.matches.forEach(m=>used.add(m.s));
      }
      for(const s of lines) {
        const [a,b]=ends(s);
        if(radii.some(radius=>[a,b].every(p=>{
          const [x,y]=sub(p,center),theta=Math.atan2(y,x)-start;
          const t=Math.atan2(Math.sin(theta),Math.cos(theta))/sweep;
          return Math.abs(dist(p,center)-radius)<0.5 && t>=-0.001 && t<=1.001;
        }))) used.add(s);
      }
      const count=Math.max(2,Math.min(Math.ceil(Math.abs(sweep)/(Math.PI/10)),Math.floor(r*Math.abs(sweep)/150)));
      const point=i=>at(unit(start+sweep*i/count),r);
      for(let i=0;i<count;i++) runs.push(run(point(i),point(i+1),w));
    }
    return {lines:lines.filter(s=>!used.has(s)),runs};
  }
  // A thin divider can be drawn as a single centreline ending at the door.
  function addPartitions(doors,lines,polys,inside) {
    for(const o of doors) {
      if(o.thickness>80) continue;
      const u=[Math.cos(o.angle),Math.sin(o.angle)];
      for(const side of [-1,1]) {
        const x=o.cx+side*u[0]*o.width/2,y=o.cy+side*u[1]*o.width/2;
        for(const s of lines) {
          let [a,b]=ends(s);
          if(near(b,[x,y])) [a,b]=[b,a];
          if(!near(a,[x,y]) || side*dot(sub(b,a),u)<100) continue;
          const nx=-u[1],ny=u[0];
          if(Math.abs(dot(sub(b,a),[nx,ny]))>2 || polys.some(p=>inside(...mid(a,b),p))) continue;
          const corner=(p,k)=>[mm(p[0]+nx*k*o.thickness/2),mm(p[1]+ny*k*o.thickness/2)];
          const poly=[corner(a,-1),corner(b,-1),corner(b,1),corner(a,1)];
          polys.push(side>0 ? poly : poly.reverse());
          break;
        }
      }
    }
  }

  // Match a front pane to both returns in opening-local coordinates. A side
  // may be diagonal or continue directly into a wall perpendicular to the sill.
  function splayedBay(group,wallEdges,angle) {
    const ux=Math.cos(angle),uy=Math.sin(angle);
    const local=(x,y)=>[x*ux+y*uy,y*ux-x*uy];
    const lines=group.map(({s})=>ends(s).map(([x,y])=>local(x,y)));
    const jambs=wallEdges.map(e=>ends(e).map(([x,y])=>local(x,y)));
    for(const [a,b] of lines) {
      if(Math.abs(a[1]-b[1])>2 || Math.abs(a[0]-b[0])<500) continue;
      const left=Math.min(a[0],b[0]),right=Math.max(a[0],b[0]),back=a[1];
      for(const sign of [-1,1]) {
        const widths=[left,right].map(x=>jambs.flatMap(([p,q])=>{
          if(Math.abs(p[0]-x)>2 || Math.abs(q[0]-x)>2) return [];
          if(Math.abs(q[1]-back)<2) [p,q]=[q,p];
          const w=sign*(q[1]-back);
          return Math.abs(p[1]-back)<2 && w>=80 && w<=420 ? [w] : [];
        }));
        const thick=widths.flat()[0];
        if(!thick) continue;
        const face=back+sign*thick;
        const fronts=lines.filter(([p,q])=>Math.abs(p[1]-q[1])<2 && Math.abs(p[0]-q[0])>=(right-left)*0.4)
          .sort(([p],[q])=>sign*(q[1]-p[1]));
        for(const [p,q] of fronts) {
          const depth=Math.round(sign*(p[1]-face));
          if(depth<250 || depth>1100) continue;
          const tips=p[0]<q[0]?[p,q]:[q,p];
          let diagonal=false;
          const matched=[left,right].every((x,i)=>{
            const tip=tips[i],offset=(tip[0]-x)*(i===0?1:-1);
            if(offset < -5 || offset>depth*2) return false;
            if(Math.abs(offset)<5 && jambs.some(([u,v])=>Math.abs(u[0]-x)<2 && Math.abs(v[0]-x)<2 &&
              Math.min(u[1],v[1])<=Math.min(face,tip[1])+2 && Math.max(u[1],v[1])>=Math.max(face,tip[1])-2)) return true;
            if(!widths[i].includes(thick)) return false;
            if(offset>10) diagonal=true;
            return lines.some(([u,v])=>{
              if(near(u,tip)) [u,v]=[v,u];
              return near(v,tip) && Math.abs(u[1]-face)<3 && Math.abs(u[0]-x)<=220;
            });
          });
          if(!matched || !diagonal) continue;
          const t=(left+right)/2,n=back+sign*thick/2;
          const opening={cx:mm(ux*t-uy*n),cy:mm(uy*t+ux*n),angle,width:mm(right-left),thickness:mm(thick)};
          return {opening,sign,depth,confirmed:true};
        }
      }
    }
    return null;
  }
  return {restoreWallEdges,pairedDoors,roundedWindows,addPartitions,splayedBay};
});
