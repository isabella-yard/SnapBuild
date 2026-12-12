// =====================================================================================================
// SnapBuild 3D Interactive Space Proposal Engine
// Coordinate convention: CAD (x_mm East, y_mm North, z_mm Up) -> Three.js (X = x/1000, Y = z/1000, Z = -y/1000)
// =====================================================================================================
(() => {
  const MM = 0.001;
  let SCENE_DATA = null;

  // Three.js core
  let renderer, scene, camera;
  let sunLight, hemiLight, fillLight;
  let nightLightsGroup = new THREE.Group();
  let rootGroup = new THREE.Group();
  let groupOrigWalls = new THREE.Group();
  let groupKeptWalls = new THREE.Group();
  let groupAddedWalls = new THREE.Group();
  let groupDoors = new THREE.Group();
  let groupWindows = new THREE.Group();
  let groupCabinets = new THREE.Group();
  let groupFurniture = new THREE.Group();
  let avatarGroup = new THREE.Group();

  // Animated door refs
  const swingDoorPivots = [];
  const slidingDoorLeaves = [];
  const cabinetMeshes = [];

  // Camera & Orbit state
  const orbit = {
    target: new THREE.Vector3(6.6, 0.7, -4.6),
    radius: 16.4,
    theta: -0.26,
    phi: 0.64,
    dragging: false,
    panning: false,
    lastX: 0,
    lastY: 0,
  };

  // Camera smooth animation
  let camAnim = null;

  // Walkthrough & First-Person state
  let walking = false;
  let walkProgress = 0;
  let walkCurve = null;
  let fpMode = false;
  const fpKeys = new Set();
  const fpState = { pos: new THREE.Vector3(6.25, 1.48, -6.95), yaw: Math.PI, pitch: -0.05 };

  // App UI state
  let stageMode = 'final'; // original | renovation | final
  let doorsOpen = false;
  let doorAnimT = 0;
  let cabinetsHighlight = false;
  let nightModelMode = false;
  let activeView = null;
  let activeLayer = 'model'; // model | day | night
  let activePromptTab = 'day';
  let locked16x9 = false;
  const customImages = {}; // { [viewId]: { day: url, night: url } }

  // Helper: CAD mm -> Three.js meters
  function cad2v(x, y, z = 0) {
    return new THREE.Vector3(x * MM, z * MM, -y * MM);
  }

  function showToast(msg, ms = 2400) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.add('hidden'), ms);
  }

  // Materials palette (Architectural gallery maquette)
  const MAT = {
    floor: new THREE.MeshStandardMaterial({ color: 0xe6dfd0, roughness: 0.88, metalness: 0.02 }),
    floorWet: new THREE.MeshStandardMaterial({ color: 0xdcd9d0, roughness: 0.72, metalness: 0.04 }),
    wallKept: new THREE.MeshStandardMaterial({ color: 0xfaf8f3, roughness: 0.82, metalness: 0.02 }),
    wallAdded: new THREE.MeshStandardMaterial({ color: 0xfaf8f3, roughness: 0.82, metalness: 0.02 }),
    wallAddedReno: new THREE.MeshStandardMaterial({ color: 0xe86b58, roughness: 0.65, metalness: 0.04 }),
    wallEdge: new THREE.LineBasicMaterial({ color: 0x8f96a3, transparent: true, opacity: 0.45 }),
    woodLight: new THREE.MeshStandardMaterial({ color: 0xd3bc9c, roughness: 0.72, metalness: 0.02 }),
    woodWarm: new THREE.MeshStandardMaterial({ color: 0xab855b, roughness: 0.68, metalness: 0.03 }),
    cabinet: new THREE.MeshStandardMaterial({ color: 0xebe4d6, roughness: 0.74, metalness: 0.02 }),
    cabinetHi: new THREE.MeshStandardMaterial({ color: 0x002fa7, roughness: 0.45, metalness: 0.05, transparent: true, opacity: 0.82 }),
    fabric: new THREE.MeshStandardMaterial({ color: 0xd9cfc0, roughness: 0.92, metalness: 0.0 }),
    fabricPillow: new THREE.MeshStandardMaterial({ color: 0xf6f3ec, roughness: 0.9, metalness: 0.0 }),
    rug: new THREE.MeshStandardMaterial({ color: 0xdfd8ca, roughness: 0.96, metalness: 0.0 }),
    stone: new THREE.MeshStandardMaterial({ color: 0xe8e5de, roughness: 0.45, metalness: 0.06 }),
    metalDark: new THREE.MeshStandardMaterial({ color: 0x2d323b, roughness: 0.4, metalness: 0.55 }),
    glass: new THREE.MeshPhysicalMaterial({ color: 0xcbe4f5, roughness: 0.08, metalness: 0.05, transparent: true, opacity: 0.34, side: THREE.DoubleSide }),
    ceramic: new THREE.MeshStandardMaterial({ color: 0xfafaf8, roughness: 0.25, metalness: 0.04 }),
    plant: new THREE.MeshStandardMaterial({ color: 0x6f8f6b, roughness: 0.85, metalness: 0.0 }),
    pot: new THREE.MeshStandardMaterial({ color: 0xd6cfc2, roughness: 0.8, metalness: 0.0 }),
    doorLeaf: new THREE.MeshStandardMaterial({ color: 0xe5d7c1, roughness: 0.68, metalness: 0.02 }),
    avatar: new THREE.MeshStandardMaterial({ color: 0x002fa7, roughness: 0.38, metalness: 0.08 }),
    fovCone: new THREE.MeshBasicMaterial({ color: 0x002fa7, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }),
  };

  function addBox(parent, xMm, yMm, zMm, wMm, dMm, hMm, mat, rotDeg = 0, withEdges = false) {
    const geo = new THREE.BoxGeometry(Math.max(0.01, wMm * MM), Math.max(0.01, hMm * MM), Math.max(0.01, dMm * MM));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set((xMm + wMm / 2) * MM, (zMm + hMm / 2) * MM, -(yMm + dMm / 2) * MM);
    if (rotDeg) mesh.rotation.y = rotDeg * Math.PI / 180;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (withEdges) {
      const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 28), MAT.wallEdge);
      mesh.add(e);
    }
    parent.add(mesh);
    return mesh;
  }

  function addBoxCentered(parent, cxMm, cyMm, zMm, wMm, dMm, hMm, mat, rotDeg = 0, withEdges = false) {
    const geo = new THREE.BoxGeometry(Math.max(0.01, wMm * MM), Math.max(0.01, hMm * MM), Math.max(0.01, dMm * MM));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(cxMm * MM, (zMm + hMm / 2) * MM, -cyMm * MM);
    if (rotDeg) mesh.rotation.y = rotDeg * Math.PI / 180;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (withEdges) mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 28), MAT.wallEdge));
    parent.add(mesh);
    return mesh;
  }

  function extrudePolygon(parent, polyMm, z0Mm, hMm, mat, withEdges = true) {
    if (!polyMm || polyMm.length < 3) return null;
    const shape = new THREE.Shape();
    shape.moveTo(polyMm[0][0] * MM, polyMm[0][1] * MM);
    for (let i = 1; i < polyMm.length; i++) shape.lineTo(polyMm[i][0] * MM, polyMm[i][1] * MM);
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, { depth: hMm * MM, bevelEnabled: false });
    // Rotate X by -90 deg so 2D (x, y) maps to (X=x, Z=-y) and Extrude depth (+z) maps to +Y
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = z0Mm * MM;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (withEdges) {
      mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 26), MAT.wallEdge));
    }
    parent.add(mesh);
    return mesh;
  }

  // ---------------- Build Architectural Scene ----------------
  function buildScene(data) {
    SCENE_DATA = data;
    const H = data.meta.ceilingHeight || 2800;
    const baySill = data.meta.bayWindowSill || 650;
    const bw = data.meta.bounds.w, bh = data.meta.bounds.h;

    document.getElementById('project-title').textContent = data.meta.title;
    const areaStr = data.meta.grossArea ? ` · 建面 ${data.meta.grossArea}㎡ / 套内 ${data.meta.netArea}㎡` : '';
    document.getElementById('project-meta').textContent =
      `秒筑 v0.3.1 精度底座 · 房高 ${H}mm · 飘窗 ${baySill}mm${areaStr} · ${data.meta.stats.cabinetCount} 组柜 / ${data.meta.stats.furnitureCount} 件家具`;
    document.getElementById('cab-badge').textContent = data.meta.stats.cabinetCount;

    // 1. Floor Slab + Ground Plinth
    const plinth = new THREE.Mesh(
      new THREE.BoxGeometry(bw * MM + 4.5, 0.14, bh * MM + 4.5),
      new THREE.MeshStandardMaterial({ color: 0xe6e1d7, roughness: 0.95 })
    );
    plinth.position.set(bw * MM / 2, -0.09, -bh * MM / 2);
    plinth.receiveShadow = true;
    rootGroup.add(plinth);

    if (data.outerPolygon && data.outerPolygon.length >= 3) {
      extrudePolygon(rootGroup, data.outerPolygon, -20, 20, MAT.floor, false);
    } else {
      addBox(rootGroup, 0, 0, -20, bw, bh, 20, MAT.floor);
    }

    // Subtle floor wood plank lines
    const gridHelper = new THREE.GridHelper(Math.max(bw, bh) * MM + 2, 28, 0xd4cec2, 0xe1dcd1);
    gridHelper.position.set(bw * MM / 2, 0.002, -bh * MM / 2);
    gridHelper.material.transparent = true;
    gridHelper.material.opacity = 0.25;
    rootGroup.add(gridHelper);

    // 2. Walls (Original / Kept / Added)
    (data.walls.original || []).forEach(p => extrudePolygon(groupOrigWalls, p, 0, H, MAT.wallKept, true));
    (data.walls.kept || []).forEach(p => extrudePolygon(groupKeptWalls, p, 0, H, MAT.wallKept, true));
    (data.walls.added || []).forEach(p => extrudePolygon(groupAddedWalls, p, 0, H, MAT.wallAdded, true));

    // 3. Doors — EXACT SnapBuild v0.3.1 4-decimal jamb-aligned geometry (0 step, 0 thickness mismatch)
    (data.doors || []).forEach(d => {
      const dh = d.height || 2150;
      const lintelH = Math.max(0, H - dh);
      const mx = d.cx * MM, mz = -d.cy * MM;
      const rotY = d.angle || 0;
      const opLenM = d.width * MM;
      const thickM = (d.thickness || 240) * MM;

      if (d.kind === 'swing') {
        // Exact flush over-door lintel matching SnapBuild preview3d.js
        if (lintelH > 20) {
          addBoxCentered(groupDoors, d.cx, d.cy, dh, d.width, d.thickness, lintelH, MAT.wallKept, rotY * 180 / Math.PI, true);
        }
        // Door frame group aligned strictly to (mx, 0, mz) & rotY
        const hM = dh * MM;
        const frameT = 0.045;
        const doorGroup = new THREE.Group();
        doorGroup.position.set(mx, 0, mz);
        doorGroup.rotation.y = rotY;
        const addLocal = (w, h, dep, mat, x, y, z) => {
          const geo = new THREE.BoxGeometry(w, h, dep);
          const m = new THREE.Mesh(geo, mat);
          m.position.set(x, y, z);
          m.castShadow = true; m.receiveShadow = true;
          m.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 26), MAT.wallEdge));
          doorGroup.add(m);
          return m;
        };
        addLocal(frameT, hM, thickM + 0.016, MAT.woodLight, -opLenM * 0.5 + frameT * 0.5, hM * 0.5, 0);
        addLocal(frameT, hM, thickM + 0.016, MAT.woodLight, opLenM * 0.5 - frameT * 0.5, hM * 0.5, 0);
        addLocal(opLenM, frameT, thickM + 0.016, MAT.woodLight, 0, hM - frameT * 0.5, 0);

        // Pivoting door leaf hinged cleanly inside the frame jamb
        const hingeEnd = d.hingeEnd || -1;
        const leafW = Math.max(0.08, opLenM - frameT * 2);
        const leafH = Math.max(0.1, hM - frameT);
        const pivot = new THREE.Group();
        pivot.position.set(hingeEnd * (opLenM * 0.5 - frameT), 0, 0);
        const leafGeo = new THREE.BoxGeometry(leafW, leafH, 0.045);
        const leaf = new THREE.Mesh(leafGeo, MAT.doorLeaf);
        leaf.position.set(-hingeEnd * leafW * 0.5, leafH * 0.5, 0);
        leaf.castShadow = true; leaf.receiveShadow = true;
        const handle = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.022, 0.088), MAT.metalDark);
        handle.position.set(-hingeEnd * leafW * 0.38, -0.05, 0);
        leaf.add(handle);
        pivot.add(leaf);
        doorGroup.add(pivot);
        groupDoors.add(doorGroup);
        swingDoorPivots.push({ pivot, closed: 0, open: (d.swingSign || 1) * Math.PI * 0.44 });
      } else if (d.kind === 'sliding') {
        const horiz = d.orientation === 'H';
        const w = d.width, th = d.thickness || 120;
        const nLeaves = Math.min(3, d.leaves || 3);
        if (lintelH > 20) {
          addBoxCentered(groupDoors, d.cx, d.cy, dh, horiz ? w : th + 20, horiz ? th + 20 : w, lintelH, MAT.wallKept, 0, true);
        }
        addBoxCentered(groupDoors, d.cx, d.cy, dh - 35, horiz ? w : th, horiz ? th : w, 35, MAT.metalDark);
        const leafSpan = (w / nLeaves) + 40;
        for (let i = 0; i < nLeaves; i++) {
          const offset = -w / 2 + (i + 0.5) * (w / nLeaves);
          const trackOff = (i - 1) * 32;
          const panel = new THREE.Group();
          const lx = horiz ? d.cx + offset : d.cx + trackOff;
          const ly = horiz ? d.cy + trackOff : d.cy + offset;
          panel.position.set(lx * MM, 0, -ly * MM);
          const gW = horiz ? leafSpan * MM : 0.018;
          const gD = horiz ? 0.018 : leafSpan * MM;
          const glass = new THREE.Mesh(new THREE.BoxGeometry(gW, (dh - 60) * MM, gD), MAT.glass);
          glass.position.y = (dh / 2) * MM;
          panel.add(glass);
          const st1 = new THREE.Mesh(new THREE.BoxGeometry(0.032, dh * MM, 0.032), MAT.metalDark);
          const st2 = st1.clone();
          if (horiz) { st1.position.set(-leafSpan * MM / 2, dh * MM / 2, 0); st2.position.set(leafSpan * MM / 2, dh * MM / 2, 0); }
          else { st1.position.set(0, dh * MM / 2, -leafSpan * MM / 2); st2.position.set(0, dh * MM / 2, leafSpan * MM / 2); }
          panel.add(st1, st2);
          groupDoors.add(panel);
          slidingDoorLeaves.push({
            panel, horiz,
            basePos: horiz ? lx * MM : -ly * MM,
            slideDelta: (i * (w / nLeaves) * 0.62) * MM * (horiz ? -1 : 1),
          });
        }
      }
    });

    // 4. Windows — EXACT SnapBuild v0.3.1 4-decimal flush sill/lintel + 25mm zero Z-fighting 650mm bay stone sill
    (data.windows || []).forEach(w => {
      const mx = w.cx * MM, mz = -w.cy * MM;
      const rotY = w.angle || 0;
      const rotDeg = rotY * 180 / Math.PI;
      const opLenM = w.width * MM;
      const thickM = (w.thickness || 240) * MM;
      const effSill = w.sill || 0;
      const effWinH = w.height || 1450;
      const topZ = effSill + effWinH;

      // Flush lower sill wall (bay window leaves 25mm gap for stone top -> ZERO Z-fighting)
      const lowerWallH = (w.kind === 'bay' && effSill >= 30) ? (effSill - 25) : effSill;
      if (lowerWallH > 20) {
        addBoxCentered(groupWindows, w.cx, w.cy, 0, w.width, w.thickness, lowerWallH, MAT.wallKept, rotDeg, true);
      }
      // Flush top lintel
      if (H - topZ > 20) {
        addBoxCentered(groupWindows, w.cx, w.cy, topZ, w.width, w.thickness, H - topZ, MAT.wallKept, rotDeg, true);
      }

      // Bay window interior 650mm bench + 25mm stone top (zero Z-fighting!)
      if (w.kind === 'bay') {
        const bayDepth = 520;
        // Extend interior north (+y in CAD) into bedroom with flush base & 25mm recessed stone top
        const innerY = w.cy + w.thickness * 0.5 + bayDepth * 0.5;
        addBoxCentered(groupWindows, w.cx, innerY, 0, w.width, bayDepth, effSill - 25, MAT.wallKept, rotDeg, true);
        const stoneD = w.thickness + bayDepth + 25;
        const stoneCy = w.cy + bayDepth * 0.5 + 12.5;
        addBoxCentered(groupWindows, w.cx, stoneCy, effSill - 25, w.width + 40, stoneD, 25, MAT.stone, rotDeg, true);
      }

      // Sleek aluminum window frame + mullions + glass inside exact SnapBuild opening
      const sillM = effSill * MM, winHM = effWinH * MM, fT = 0.045;
      const winGroup = new THREE.Group();
      winGroup.position.set(mx, sillM, mz);
      winGroup.rotation.y = rotY;
      const addF = (fw, fh, fd, x, y, z) => {
        const m = new THREE.Mesh(new THREE.BoxGeometry(fw, fh, fd), MAT.metalDark);
        m.position.set(x, y, z); m.castShadow = true;
        winGroup.add(m);
      };
      addF(opLenM, fT, 0.072, 0, fT * 0.5, 0);
      addF(opLenM, fT, 0.072, 0, winHM - fT * 0.5, 0);
      addF(fT, winHM, 0.072, -opLenM * 0.5 + fT * 0.5, winHM * 0.5, 0);
      addF(fT, winHM, 0.072, opLenM * 0.5 - fT * 0.5, winHM * 0.5, 0);
      if (opLenM > 2.2) {
        addF(fT * 0.8, winHM - fT * 2, 0.06, -opLenM / 6, winHM * 0.5, 0);
        addF(fT * 0.8, winHM - fT * 2, 0.06, opLenM / 6, winHM * 0.5, 0);
      } else if (opLenM > 1.1) {
        addF(fT * 0.8, winHM - fT * 2, 0.06, 0, winHM * 0.5, 0);
      }
      if (w.kind === 'floor' && effWinH >= 2100) {
        addF(Math.max(0.05, opLenM - fT * 2), fT * 0.8, 0.06, 0, winHM - 0.45, 0);
      }
      const glass = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.05, opLenM - fT * 2), Math.max(0.05, winHM - fT * 2), 0.014), MAT.glass);
      glass.position.set(0, winHM * 0.5, 0);
      winGroup.add(glass);
      groupWindows.add(winGroup);
    });

    // 5. Built-in Cabinets (9 custom storage units with vertical panel seams)
    (data.cabinets || []).forEach(c => {
      const m = addBox(groupCabinets, c.x, c.y, c.baseZ || 0, c.w, c.d, c.height, MAT.cabinet, 0, true);
      cabinetMeshes.push(m);
      // Add subtle vertical door seams for realism
      const horiz = c.w >= c.d;
      const span = horiz ? c.w : c.d;
      const doorsN = Math.max(1, Math.round(span / 520));
      for (let i = 1; i < doorsN; i++) {
        const f = i / doorsN;
        if (horiz) {
          addBox(groupCabinets, c.x + c.w * f - 4, c.y - 2, 40, 8, 6, c.height - 80, MAT.wallEdge ? MAT.stone : MAT.metalDark);
        } else {
          addBox(groupCabinets, c.x - 2, c.y + c.d * f - 4, 40, 6, 8, c.height - 80, MAT.stone);
        }
      }
    });

    // 6. Simple White-Model Furniture (Architectural Multi-Part Silhouettes)
    (data.furniture || []).forEach(f => buildFurniturePiece(f));

    // 7. Night Warm Architectural Lights (2700K)
    const lightSpots = [
      [6400, 7800, 2500], // dining
      [6600, 4000, 2500], // living
      [10400, 2600, 2400], // master bed
      [2900, 2300, 2400], // second bed
      [2300, 7400, 2400], // study
      [11800, 7600, 2400], // kitchen
    ];
    lightSpots.forEach(([x, y, z]) => {
      const pt = new THREE.PointLight(0xffb86c, 0.72, 6.8, 1.8);
      pt.position.set(x * MM, z * MM, -y * MM);
      nightLightsGroup.add(pt);
    });
    nightLightsGroup.visible = false;

    // 8. 1:1 Klein-Blue Architectural Avatar + 60° FOV Sector Cone
    buildAvatar();
    const startPt = data.walkthroughPath[0];
    if (startPt) {
      avatarGroup.position.set(startPt.x * MM, 0, -startPt.y * MM);
      const ang = Math.atan2(startPt.look[1] - startPt.y, startPt.look[0] - startPt.x);
      avatarGroup.rotation.y = ang - Math.PI / 2;
    }

    // Build smooth walkthrough curve
    if (data.walkthroughPath && data.walkthroughPath.length >= 2) {
      const pts = data.walkthroughPath.map(p => new THREE.Vector3(p.x * MM, 0, -p.y * MM));
      walkCurve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.3);
    }

    rootGroup.add(groupOrigWalls, groupKeptWalls, groupAddedWalls, groupDoors, groupWindows, groupCabinets, groupFurniture, nightLightsGroup, avatarGroup);
    scene.add(rootGroup);

    // Default orbit centered on house
    orbit.target.set(bw * MM * 0.5, 0.8, -bh * MM * 0.5);
    applyStageMode('final');
    buildRoomLabels();
    buildSpaceCards();
    selectView(null, false);
  }

  function buildFurniturePiece(f) {
    const g = groupFurniture;
    switch (f.type) {
      case 'sofa': {
        // Base plinth + seat cushions + backrest + 2 armrests + pillows
        const facingW = f.facing === 'W';
        addBox(g, f.x, f.y, 0, f.w, f.d, 160, MAT.woodWarm);
        addBox(g, f.x + 20, f.y + 20, 160, f.w - 40, f.d - 40, 260, MAT.fabric, 0, true);
        if (facingW) {
          addBox(g, f.x + f.w - 220, f.y + 10, 160, 210, f.d - 20, 620, MAT.fabric, 0, true); // back on east
          addBox(g, f.x + 10, f.y, 160, f.w - 20, 160, 440, MAT.fabric, 0, true);
          addBox(g, f.x + 10, f.y + f.d - 160, 160, f.w - 20, 160, 440, MAT.fabric, 0, true);
          for (let i = 0; i < 3; i++) {
            addBox(g, f.x + f.w - 340, f.y + 240 + i * 620, 420, 130, 480, 320, MAT.fabricPillow);
          }
        } else {
          addBox(g, f.x + 10, f.y + f.d - 220, 160, f.w - 20, 210, 620, MAT.fabric, 0, true);
        }
        break;
      }
      case 'bed': {
        const east = f.headSide === 'E';
        // Bed frame + mattress + headboard + 2 pillows + folded throw
        addBox(g, f.x, f.y, 0, f.w, f.d, 240, MAT.woodLight, 0, true);
        addBox(g, f.x + 40, f.y + 40, 240, f.w - 80, f.d - 80, 240, MAT.fabricPillow, 0, true);
        if (east) {
          addBox(g, f.x + f.w - 110, f.y - 20, 0, 120, f.d + 40, 1020, MAT.fabric, 0, true);
          addBox(g, f.x + f.w - 520, f.y + 160, 480, 360, f.d / 2 - 220, 130, MAT.fabric);
          addBox(g, f.x + f.w - 520, f.y + f.d / 2 + 60, 480, 360, f.d / 2 - 220, 130, MAT.fabric);
          addBox(g, f.x + 50, f.y + 30, 470, f.w * 0.52, f.d - 60, 45, MAT.rug);
        } else {
          addBox(g, f.x - 10, f.y - 20, 0, 120, f.d + 40, 980, MAT.fabric, 0, true);
          addBox(g, f.x + 160, f.y + 160, 480, 360, f.d / 2 - 200, 120, MAT.fabric);
          addBox(g, f.x + 160, f.y + f.d / 2 + 40, 480, 360, f.d / 2 - 200, 120, MAT.fabric);
          addBox(g, f.x + f.w * 0.44, f.y + 30, 470, f.w * 0.52, f.d - 60, 45, MAT.rug);
        }
        break;
      }
      case 'round_table': {
        const r = f.r * MM;
        const top = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.045, 32), MAT.woodLight);
        top.position.set(f.cx * MM, (f.height - 22) * MM, -f.cy * MM);
        top.castShadow = true; top.receiveShadow = true;
        const ped = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.24, r * 0.36, (f.height - 45) * MM, 20), MAT.woodWarm);
        ped.position.set(f.cx * MM, (f.height - 45) * MM / 2, -f.cy * MM);
        ped.castShadow = true;
        g.add(top, ped);
        break;
      }
      case 'chair': {
        const cg = new THREE.Group();
        cg.position.set(f.cx * MM, 0, -f.cy * MM);
        cg.rotation.y = (f.rot || 0) * Math.PI / 180;
        const seat = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.05, 0.45), MAT.woodLight);
        seat.position.y = 0.45; seat.castShadow = true;
        const back = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.38, 0.045), MAT.woodWarm);
        back.position.set(0, 0.66, -0.2); back.castShadow = true;
        for (const sx of [-0.18, 0.18]) for (const sz of [-0.18, 0.18]) {
          const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.014, 0.44, 8), MAT.metalDark);
          leg.position.set(sx, 0.22, sz); cg.add(leg);
        }
        cg.add(seat, back);
        g.add(cg);
        break;
      }
      case 'mobile_tv': {
        const tv = new THREE.Group();
        tv.position.set(f.cx * MM, 0, -f.cy * MM);
        tv.rotation.y = (f.rot || 24) * Math.PI / 180;
        // Rolling easel stand + slim black display panel
        const base = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.04, 0.42), MAT.metalDark);
        base.position.y = 0.04;
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.028, 1.38, 12), MAT.metalDark);
        pole.position.y = 0.72;
        const screen = new THREE.Mesh(new THREE.BoxGeometry(f.w * MM, 0.72, 0.04), MAT.metalDark);
        screen.position.y = 1.24; screen.castShadow = true;
        tv.add(base, pole, screen);
        g.add(tv);
        break;
      }
      case 'coffee_table':
        addBox(g, f.x, f.y, f.height - 45, f.w, f.d, 45, MAT.stone, 0, true);
        addBox(g, f.x + 80, f.y + 80, 0, f.w - 160, f.d - 160, f.height - 45, MAT.woodWarm);
        break;
      case 'rug':
        addBox(g, f.x, f.y, 4, f.w, f.d, 10, MAT.rug);
        break;
      case 'nightstand':
      case 'low_cabinet':
      case 'vanity':
      case 'counter':
        addBox(g, f.x, f.y, 0, f.w, f.d, f.height - 30, MAT.cabinet, 0, true);
        addBox(g, f.x - 10, f.y - 10, f.height - 30, f.w + 20, f.d + 20, 32, MAT.stone, 0, true);
        break;
      case 'desk':
        addBox(g, f.x, f.y, f.height - 40, f.w, f.d, 40, MAT.woodLight, 0, true);
        addBox(g, f.x + 30, f.y + 30, 0, 50, f.d - 60, f.height - 40, MAT.woodWarm);
        addBox(g, f.x + f.w - 80, f.y + 30, 0, 50, f.d - 60, f.height - 40, MAT.woodWarm);
        break;
      case 'fridge':
        addBox(g, f.x, f.y, 0, f.w, f.d, f.height || 1850, MAT.ceramic, 0, true);
        break;
      case 'washer':
        addBox(g, f.x, f.y, 0, f.w, f.d, f.height || 850, MAT.ceramic, 0, true);
        break;
      case 'stove':
        addBox(g, f.x, f.y, 855, f.w, f.d, 25, MAT.metalDark);
        break;
      case 'sink':
        addBox(g, f.x + 40, f.y + 40, 855, f.w - 80, f.d - 80, 20, MAT.metalDark);
        break;
      case 'toilet': {
        addBox(g, f.x + 30, f.y + f.d - 220, 0, f.w - 60, 200, 760, MAT.ceramic, 0, true); // tank
        const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.14, 0.41, 18), MAT.ceramic);
        bowl.position.set((f.x + f.w / 2) * MM, 0.21, -(f.y + f.d * 0.36) * MM);
        bowl.castShadow = true;
        g.add(bowl);
        break;
      }
      case 'shower': {
        const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 2.05, 8), MAT.metalDark);
        rod.position.set((f.x + f.w / 2) * MM, 1.05, -(f.y + f.d / 2) * MM);
        const head = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.025, 16), MAT.metalDark);
        head.position.set((f.x + f.w / 2) * MM, 2.06, -(f.y + f.d / 2) * MM);
        g.add(rod, head);
        break;
      }
      case 'ac_cylinder': {
        const ac = new THREE.Mesh(new THREE.CylinderGeometry(f.r * MM, f.r * MM, f.height * MM, 20), MAT.ceramic);
        ac.position.set(f.cx * MM, f.height * MM / 2, -f.cy * MM);
        ac.castShadow = true;
        g.add(ac);
        break;
      }
      case 'plant': {
        const r = Math.max(0.14, (f.r || 150) * MM);
        const potH = f.tall ? 0.42 : 0.28;
        const pot = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.85, r * 0.65, potH, 14), MAT.pot);
        pot.position.set(f.cx * MM, potH / 2, -f.cy * MM);
        const foliageH = f.tall ? 1.15 : 0.55;
        const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(r * (f.tall ? 1.35 : 1.0), 1), MAT.plant);
        crown.scale.set(1, foliageH / (r * 2), 1);
        crown.position.set(f.cx * MM, potH + foliageH * 0.48, -f.cy * MM);
        crown.castShadow = true;
        g.add(pot, crown);
        break;
      }
    }
  }

  function buildAvatar() {
    // Minimalist 1:1 architectural figure (1.72m tall) in Klein Blue
    const baseRing = new THREE.Mesh(new THREE.RingGeometry(0.24, 0.30, 32), new THREE.MeshBasicMaterial({ color: 0x002fa7, side: THREE.DoubleSide }));
    baseRing.rotation.x = -Math.PI / 2;
    baseRing.position.y = 0.015;

    const legs = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.11, 0.85, 16), MAT.avatar);
    legs.position.y = 0.43; legs.castShadow = true;

    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.14, 0.56, 16), MAT.avatar);
    torso.position.y = 1.13; torso.castShadow = true;

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.125, 20, 16), MAT.avatar);
    head.position.y = 1.58; head.castShadow = true;

    // 60-degree FOV sector cone facing +Z in local avatar space
    const fovShape = new THREE.Shape();
    fovShape.moveTo(0, 0);
    const fovR = 2.6, halfA = Math.PI / 6;
    for (let i = 0; i <= 20; i++) {
      const a = -halfA + (2 * halfA) * (i / 20);
      fovShape.lineTo(Math.sin(a) * fovR, Math.cos(a) * fovR);
    }
    fovShape.closePath();
    const fovGeo = new THREE.ShapeGeometry(fovShape);
    fovGeo.rotateX(Math.PI / 2); // maps shape (x, y) to (x, 0, +y)
    const fovMesh = new THREE.Mesh(fovGeo, MAT.fovCone);
    fovMesh.position.y = 0.025;

    avatarGroup.add(baseRing, legs, torso, head, fovMesh);
  }

  // ---------------- UI Builders ----------------
  function buildRoomLabels() {
    const layer = document.getElementById('labels-layer');
    layer.innerHTML = '';
    (SCENE_DATA.rooms || []).forEach(r => {
      const el = document.createElement('div');
      el.className = 'room-tag';
      el.textContent = r.name;
      el._pos = cad2v(r.x, r.y, 2400);
      layer.appendChild(el);
    });
  }

  function buildSpaceCards() {
    const wrap = document.getElementById('space-cards');
    wrap.innerHTML = '';
    (SCENE_DATA.heroViews || []).forEach((v, idx) => {
      const card = document.createElement('div');
      card.className = 'space-card';
      card.dataset.id = v.id;
      card.innerHTML = `
        <div>
          <div class="sc-name">0${idx + 1} · ${v.title.split('·')[0].trim()}</div>
          <div class="sc-tag">${v.title.split('·')[1]?.trim() || '1:1 锁定机位'}</div>
        </div>
        <span class="sc-dive">俯冲实景</span>
      `;
      card.addEventListener('click', () => selectView(v, true));
      wrap.appendChild(card);
    });
  }

  function applyStageMode(mode) {
    stageMode = mode;
    document.querySelectorAll('#stage-mode-group .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
    groupOrigWalls.visible = (mode === 'original');
    groupKeptWalls.visible = (mode !== 'original');
    groupAddedWalls.visible = (mode !== 'original');
    groupAddedWalls.traverse(o => {
      if (o.isMesh) o.material = (mode === 'renovation') ? MAT.wallAddedReno : MAT.wallAdded;
    });
    const showFurn = (mode === 'final');
    groupCabinets.visible = showFurn;
    groupFurniture.visible = showFurn;
    groupDoors.visible = (mode !== 'original');
    groupWindows.visible = true;
  }

  function updateMaterialsList(view) {
    const list = document.getElementById('materials-list');
    list.innerHTML = '';
    const mats = view?.materials || [
      { ratio: '50%', label: '墙顶地壳体', desc: '全屋暖白微水泥/乳胶漆 + 浅橡木人字拼木地板' },
      { ratio: '35%', label: '主家具软装', desc: '低饱和棉麻与温润胡桃木家具简模组合' },
      { ratio: '15%', label: '点睛氛围', desc: '斜摆移动电视、三联动黑框玻璃门与 2700K 隐藏灯带' },
    ];
    mats.forEach(m => {
      const row = document.createElement('div');
      row.className = 'mat-item';
      row.innerHTML = `<div class="mat-ratio">${m.ratio}</div><div><div class="mat-label">${m.label}</div><div class="mat-desc">${m.desc}</div></div>`;
      list.appendChild(row);
    });
  }

  function updatePromptBox() {
    const box = document.getElementById('flow-prompt-box');
    const v = activeView || SCENE_DATA?.heroViews?.[0];
    if (!v) return;
    box.value = activePromptTab === 'day' ? v.flowPromptDay : v.flowPromptNight;
  }

  // ---------------- 16:9 Stage Frame Lock & Camera Dive ----------------
  function applyStageAspect() {
    const wrap = document.getElementById('viewport-wrap');
    const frame = document.getElementById('stage-frame');
    if (locked16x9) {
      const ww = wrap.clientWidth, wh = wrap.clientHeight;
      let fw = ww, fh = ww * 9 / 16;
      if (fh > wh) { fh = wh; fw = wh * 16 / 9; }
      frame.style.width = `${Math.floor(fw)}px`;
      frame.style.height = `${Math.floor(fh)}px`;
      frame.classList.add('aspect-16x9');
    } else {
      frame.style.width = '100%';
      frame.style.height = '100%';
      frame.classList.remove('aspect-16x9');
    }
    resizeRenderer();
  }

  function resizeRenderer() {
    const frame = document.getElementById('stage-frame');
    const w = Math.max(1, frame.clientWidth);
    const h = Math.max(1, frame.clientHeight);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }

  function startCameraDive(toPos, toTarget, toFov, durationMs = 1050, onDone = null) {
    camAnim = {
      t0: performance.now(),
      dur: durationMs,
      fromPos: camera.position.clone(),
      fromTarget: orbit.target.clone(),
      fromFov: camera.fov,
      toPos: toPos.clone(),
      toTarget: toTarget.clone(),
      toFov,
      onDone,
    };
  }

  async function resolveViewImages(v) {
    const c = customImages[v.id] || {};
    const checkUrl = async (url) => {
      if (!url) return null;
      if (url.startsWith('blob:') || url.startsWith('data:')) return url;
      try {
        const r = await fetch(url, { method: 'HEAD' });
        return r.ok ? url : null;
      } catch { return null; }
    };
    const dayUrl = c.day || await checkUrl(v.dayImage);
    const nightUrl = c.night || await checkUrl(v.nightImage);
    return { dayUrl, nightUrl };
  }

  async function selectView(view, diveIntoRender = true) {
    walking = false;
    updateWalkButton();
    if (fpMode) exitFirstPerson();

    activeView = view;
    document.querySelectorAll('.space-card').forEach(c => c.classList.toggle('active', view && c.dataset.id === view.id));

    if (!view) {
      locked16x9 = false;
      applyStageAspect();
      setRenderLayer('model');
      document.getElementById('active-view-title').textContent = '全景鸟瞰 · 自由看模';
      document.getElementById('active-view-desc').textContent = '左键旋转、右键平移、滚轮缩放；点击下方任意空间卡片，小人立即带路前往并俯冲进入 1:1 实景叠化机位。';
      updateMaterialsList(null);
      updatePromptBox();
      return;
    }

    // Move 1:1 avatar to this space's anchor
    avatarGroup.position.set(view.avatarPos[0] * MM, 0, -view.avatarPos[1] * MM);
    const dx = view.lookAt[0] - view.avatarPos[0], dy = view.lookAt[1] - view.avatarPos[1];
    avatarGroup.rotation.y = Math.atan2(dy, dx) - Math.PI / 2;
    document.getElementById('walk-step-label').textContent = `小人已抵达 · ${view.title.split('·')[0].trim()}`;

    document.getElementById('active-view-title').textContent = view.title;
    document.getElementById('active-view-desc').textContent = view.subtitle;
    updateMaterialsList(view);
    updatePromptBox();

    if (diveIntoRender) {
      // Switch to final layout and lock exact 16:9 viewport before landing
      applyStageMode('final');
      locked16x9 = true;
      applyStageAspect();
      setRenderLayer('model');

      const eyeV = cad2v(view.eye[0], view.eye[1], view.eye[2]);
      const lookV = cad2v(view.lookAt[0], view.lookAt[1], view.lookAt[2]);
      avatarGroup.visible = false; // hide avatar right at eye-level camera

      startCameraDive(eyeV, lookV, view.fov || 54, 1050, async () => {
        const { dayUrl, nightUrl } = await resolveViewImages(view);
        if (dayUrl || nightUrl) {
          setRenderLayer(dayUrl ? 'day' : 'night');
        } else {
          // Show crisp prompt overlay guiding 16:9 export -> Google Flow
          showOverlayEmptyPrompt(view);
        }
      });
    }
  }

  function showOverlayEmptyPrompt(view) {
    const ov = document.getElementById('render-overlay');
    const hint = document.getElementById('overlay-empty-hint');
    document.getElementById('hint-space-title').textContent = `${view.title.split('·')[0].trim()} · 待导入 Flow 实景图`;
    document.getElementById('img-day').style.opacity = 0;
    document.getElementById('img-night').style.opacity = 0;
    ov.classList.remove('hidden');
    ov.classList.add('interactive');
    hint.classList.remove('hidden');
    document.getElementById('render-status-pill').textContent = '机位已锁 · 待导图';
  }

  async function setRenderLayer(layer) {
    activeLayer = layer;
    document.querySelectorAll('.tri-btn').forEach(b => b.classList.toggle('active', b.dataset.layer === layer));
    const ov = document.getElementById('render-overlay');
    const hint = document.getElementById('overlay-empty-hint');
    const imgDay = document.getElementById('img-day');
    const imgNight = document.getElementById('img-night');
    const pill = document.getElementById('render-status-pill');

    if (layer === 'model' || !activeView) {
      ov.classList.add('hidden');
      ov.classList.remove('interactive');
      hint.classList.add('hidden');
      pill.textContent = '3D 白模';
      avatarGroup.visible = !locked16x9;
      return;
    }

    const { dayUrl, nightUrl } = await resolveViewImages(activeView);
    if (!dayUrl && !nightUrl) {
      showOverlayEmptyPrompt(activeView);
      return;
    }

    hint.classList.add('hidden');
    ov.classList.remove('hidden', 'interactive');
    if (dayUrl) imgDay.src = dayUrl;
    if (nightUrl) imgNight.src = nightUrl;

    const alpha = Number(document.getElementById('slider-overlay-alpha').value) / 100;
    ov.style.opacity = alpha;

    if (layer === 'day') {
      document.getElementById('slider-night-mix').value = 0;
      document.getElementById('val-night-mix').textContent = '0%';
      imgDay.style.opacity = dayUrl ? 1 : 0;
      imgNight.style.opacity = 0;
      pill.textContent = '日景实景';
    } else {
      document.getElementById('slider-night-mix').value = 100;
      document.getElementById('val-night-mix').textContent = '100%';
      imgDay.style.opacity = dayUrl ? 1 : 0;
      imgNight.style.opacity = nightUrl ? 1 : 0;
      pill.textContent = nightUrl ? '夜景实景' : '缺夜景图';
      if (!nightUrl) showToast('尚未载入该空间的夜景图，请点击「导入夜景图」');
    }
  }

  function applyCrossfadeSliders() {
    const alpha = Number(document.getElementById('slider-overlay-alpha').value);
    const mix = Number(document.getElementById('slider-night-mix').value);
    document.getElementById('val-overlay-alpha').textContent = `${alpha}%`;
    document.getElementById('val-night-mix').textContent = `${mix}%`;
    const ov = document.getElementById('render-overlay');
    if (!ov.classList.contains('hidden')) {
      ov.style.opacity = alpha / 100;
      document.getElementById('img-night').style.opacity = mix / 100;
    }
  }

  // ---------------- Exact 1920x1080 (16:9) White Model Export for Google Flow ----------------
  function exportBase16x9() {
    const v = activeView || SCENE_DATA.heroViews[0];
    if (!v) return;
    const prevW = renderer.domElement.width;
    const prevH = renderer.domElement.height;
    const prevPR = renderer.getPixelRatio();
    const prevAspect = camera.aspect;
    const prevAv = avatarGroup.visible;

    // Snap camera strictly to view eye/lookAt/fov (or current locked view)
    camera.position.copy(cad2v(v.eye[0], v.eye[1], v.eye[2]));
    camera.lookAt(cad2v(v.lookAt[0], v.lookAt[1], v.lookAt[2]));
    camera.fov = v.fov || 54;
    camera.aspect = 16 / 9;
    camera.updateProjectionMatrix();

    avatarGroup.visible = false;
    renderer.setPixelRatio(1);
    renderer.setSize(1920, 1080, false);
    renderer.render(scene, camera);

    const dataUrl = renderer.domElement.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${v.id}_base_16x9.png`;
    a.click();

    // Restore
    avatarGroup.visible = prevAv;
    renderer.setPixelRatio(prevPR);
    camera.aspect = prevAspect;
    camera.updateProjectionMatrix();
    resizeRenderer();
    showToast(`已导出 1920×1080 锁定透视底图：${v.id}_base_16x9.png`);
  }

  // ---------------- Sun & Night White Model Lighting ----------------
  function updateSunHour(hour) {
    const h = Math.floor(hour), m = Math.round((hour - h) * 60);
    document.getElementById('val-sun-hour').textContent = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    if (nightModelMode) return;
    // South is +Z (CAD y=0 -> Z=0; interior is Z in [-9.2..0], so south sunlight shines from +Z toward -Z!)
    const t = (hour - 6) / 12; // 0..1
    const az = (t - 0.5) * Math.PI * 0.85; // East (+X) morning -> South (+Z) noon -> West (-X) afternoon
    const el = Math.sin(Math.max(0.08, t) * Math.PI) * 0.95 + 0.25;
    const dist = 22;
    const cx = SCENE_DATA ? SCENE_DATA.meta.bounds.w * MM / 2 : 6.6;
    const cz = SCENE_DATA ? -SCENE_DATA.meta.bounds.h * MM / 2 : -4.6;
    sunLight.position.set(cx + Math.sin(az) * dist, Math.sin(el) * dist, cz + Math.cos(az) * dist);
    // Warm golden tint near morning/sunset
    const warm = 1 - Math.sin(t * Math.PI);
    sunLight.color.setHSL(0.11 - warm * 0.03, 0.28 + warm * 0.35, 0.96);
    sunLight.intensity = 0.85 + Math.sin(t * Math.PI) * 0.45;
  }

  function setNightModelMode(on) {
    nightModelMode = on;
    document.getElementById('btn-toggle-night').classList.toggle('active', on);
    nightLightsGroup.visible = on;
    if (on) {
      scene.background = new THREE.Color(0x161b26);
      sunLight.intensity = 0.14;
      sunLight.color.setHex(0x6c8cc4);
      hemiLight.intensity = 0.22;
      fillLight.intensity = 0.1;
    } else {
      scene.background = new THREE.Color(0xf3f0e8);
      hemiLight.intensity = 0.72;
      fillLight.intensity = 0.28;
      updateSunHour(Number(document.getElementById('slider-sun-hour').value));
    }
  }

  // ---------------- First-Person Walkthrough ----------------
  function enterFirstPerson() {
    walking = false;
    updateWalkButton();
    locked16x9 = false;
    applyStageAspect();
    setRenderLayer('model');
    fpMode = true;
    avatarGroup.visible = false;
    document.getElementById('fp-hud').classList.remove('hidden');
    document.getElementById('btn-toggle-fp').classList.add('active');
    const p = activeView ? cad2v(activeView.eye[0], activeView.eye[1], 1480) : cad2v(6250, 6950, 1480);
    fpState.pos.copy(p);
    fpState.yaw = 0; // look south (+Z)
    fpState.pitch = -0.04;
    camera.fov = 60;
    camera.updateProjectionMatrix();
    showToast('已进入 1:1 第一人称漫游（W/A/S/D 移动，鼠标拖拽环顾）');
  }

  function exitFirstPerson() {
    fpMode = false;
    avatarGroup.visible = true;
    document.getElementById('fp-hud').classList.add('hidden');
    document.getElementById('btn-toggle-fp').classList.remove('active');
    camera.fov = 44;
    camera.updateProjectionMatrix();
    syncOrbitCamera();
  }

  function updateWalkButton() {
    document.getElementById('btn-walkthrough').textContent = walking ? '⏸ 暂停小人漫游' : '▶ 小人自动漫游';
  }

  function syncOrbitCamera() {
    const sinP = Math.sin(orbit.phi);
    camera.position.set(
      orbit.target.x + orbit.radius * sinP * Math.sin(orbit.theta),
      orbit.target.y + orbit.radius * Math.cos(orbit.phi),
      orbit.target.z + orbit.radius * sinP * Math.cos(orbit.theta)
    );
    camera.lookAt(orbit.target);
  }

  // ---------------- Main Loop ----------------
  let lastFrameTime = performance.now();
  function animate(now) {
    requestAnimationFrame(animate);
    const dt = Math.min(0.05, (now - lastFrameTime) / 1000);
    lastFrameTime = now;

    // 1. Animated doors
    const targetDoor = doorsOpen ? 1 : 0;
    if (Math.abs(doorAnimT - targetDoor) > 0.002) {
      doorAnimT += (targetDoor - doorAnimT) * Math.min(1, dt * 6);
      swingDoorPivots.forEach(d => { d.pivot.rotation.y = d.closed + (d.open - d.closed) * doorAnimT; });
      slidingDoorLeaves.forEach(s => {
        if (s.horiz) s.panel.position.x = s.basePos + s.slideDelta * doorAnimT;
        else s.panel.position.z = s.basePos + s.slideDelta * doorAnimT;
      });
    }

    // 2. Smooth camera dive animation
    if (camAnim) {
      const p = Math.min(1, (now - camAnim.t0) / camAnim.dur);
      const e = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
      camera.position.lerpVectors(camAnim.fromPos, camAnim.toPos, e);
      orbit.target.lerpVectors(camAnim.fromTarget, camAnim.toTarget, e);
      camera.fov = camAnim.fromFov + (camAnim.toFov - camAnim.fromFov) * e;
      camera.updateProjectionMatrix();
      camera.lookAt(orbit.target);
      if (p >= 1) {
        const done = camAnim.onDone;
        // Sync orbit spherical coordinates to landed view
        const off = camera.position.clone().sub(orbit.target);
        orbit.radius = Math.max(0.5, off.length());
        orbit.phi = Math.acos(Math.max(-1, Math.min(1, off.y / orbit.radius)));
        orbit.theta = Math.atan2(off.x, off.z);
        camAnim = null;
        if (done) done();
      }
    } else if (fpMode) {
      // First-person WASD movement
      const speed = 2.6 * dt;
      const fwd = new THREE.Vector3(Math.sin(fpState.yaw), 0, Math.cos(fpState.yaw));
      const right = new THREE.Vector3(-Math.cos(fpState.yaw), 0, Math.sin(fpState.yaw));
      if (fpKeys.has('KeyW') || fpKeys.has('ArrowUp')) fpState.pos.addScaledVector(fwd, speed);
      if (fpKeys.has('KeyS') || fpKeys.has('ArrowDown')) fpState.pos.addScaledVector(fwd, -speed);
      if (fpKeys.has('KeyD') || fpKeys.has('ArrowRight')) fpState.pos.addScaledVector(right, speed);
      if (fpKeys.has('KeyA') || fpKeys.has('ArrowLeft')) fpState.pos.addScaledVector(right, -speed);
      // Keep within house footprint
      if (SCENE_DATA) {
        fpState.pos.x = Math.max(0.4, Math.min(SCENE_DATA.meta.bounds.w * MM - 0.4, fpState.pos.x));
        fpState.pos.z = Math.min(-0.4, Math.max(-SCENE_DATA.meta.bounds.h * MM + 0.4, fpState.pos.z));
      }
      camera.position.copy(fpState.pos);
      const look = new THREE.Vector3(
        fpState.pos.x + Math.sin(fpState.yaw) * Math.cos(fpState.pitch),
        fpState.pos.y + Math.sin(fpState.pitch),
        fpState.pos.z + Math.cos(fpState.yaw) * Math.cos(fpState.pitch)
      );
      camera.lookAt(look);
    } else if (walking && walkCurve) {
      walkProgress = (walkProgress + dt * 0.055) % 1;
      const pos = walkCurve.getPointAt(walkProgress);
      const tan = walkCurve.getTangentAt(walkProgress);
      avatarGroup.visible = true;
      avatarGroup.position.copy(pos);
      avatarGroup.rotation.y = Math.atan2(tan.x, tan.z);
      // Gentle bird's-eye follow camera
      orbit.target.lerp(new THREE.Vector3(pos.x, 0.9, pos.z), dt * 3.5);
      syncOrbitCamera();
      // Update step label
      const idx = Math.min(SCENE_DATA.walkthroughPath.length - 1, Math.floor(walkProgress * SCENE_DATA.walkthroughPath.length));
      document.getElementById('walk-step-label').textContent = `漫游中 · ${SCENE_DATA.walkthroughPath[idx].name}`;
    }

    // 3. Project room labels (hide when locked in eye-level render or FP)
    const showLabels = !locked16x9 && !fpMode && activeLayer === 'model';
    const layer = document.getElementById('labels-layer');
    layer.style.display = showLabels ? 'block' : 'none';
    if (showLabels) {
      const frame = document.getElementById('stage-frame');
      const w = frame.clientWidth, h = frame.clientHeight;
      for (const el of layer.children) {
        const p = el._pos.clone().project(camera);
        if (p.z < 1) {
          el.style.display = 'block';
          el.style.left = `${(p.x * 0.5 + 0.5) * w}px`;
          el.style.top = `${(-p.y * 0.5 + 0.5) * h}px`;
        } else {
          el.style.display = 'none';
        }
      }
    }

    renderer.render(scene, camera);
  }

  // ---------------- Event Wiring ----------------
  function initEvents() {
    const canvas = document.getElementById('webgl');
    canvas.addEventListener('pointerdown', (e) => {
      if (camAnim) return;
      orbit.dragging = true;
      orbit.panning = e.button === 2 || e.shiftKey;
      orbit.lastX = e.clientX;
      orbit.lastY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!orbit.dragging) return;
      const dx = e.clientX - orbit.lastX, dy = e.clientY - orbit.lastY;
      orbit.lastX = e.clientX; orbit.lastY = e.clientY;
      if (fpMode) {
        fpState.yaw -= dx * 0.004;
        fpState.pitch = Math.max(-0.55, Math.min(0.55, fpState.pitch - dy * 0.003));
        return;
      }
      if (locked16x9) {
        // Allow subtle camera adjustment even in 16:9 mode
        locked16x9 = false;
        applyStageAspect();
        setRenderLayer('model');
      }
      if (orbit.panning) {
        const s = orbit.radius * 0.0014;
        const right = new THREE.Vector3(Math.cos(orbit.theta), 0, -Math.sin(orbit.theta));
        const fwd = new THREE.Vector3(-Math.sin(orbit.theta), 0, -Math.cos(orbit.theta));
        orbit.target.addScaledVector(right, -dx * s);
        orbit.target.addScaledVector(fwd, dy * s);
      } else {
        orbit.theta -= dx * 0.006;
        orbit.phi = Math.max(0.18, Math.min(Math.PI / 2 - 0.04, orbit.phi - dy * 0.006));
      }
      syncOrbitCamera();
    });
    canvas.addEventListener('pointerup', () => { orbit.dragging = false; });
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    canvas.addEventListener('wheel', (e) => {
      if (fpMode) return;
      e.preventDefault();
      if (locked16x9) { locked16x9 = false; applyStageAspect(); setRenderLayer('model'); }
      orbit.radius = Math.max(1.8, Math.min(34, orbit.radius * (1 + e.deltaY * 0.001)));
      syncOrbitCamera();
    }, { passive: false });

    // Top bar
    document.querySelectorAll('#stage-mode-group .seg-btn').forEach(b =>
      b.addEventListener('click', () => applyStageMode(b.dataset.mode))
    );
    document.getElementById('btn-toggle-doors').addEventListener('click', () => {
      doorsOpen = !doorsOpen;
      document.getElementById('btn-toggle-doors').classList.toggle('active', doorsOpen);
    });
    document.getElementById('btn-toggle-cabinets').addEventListener('click', () => {
      cabinetsHighlight = !cabinetsHighlight;
      document.getElementById('btn-toggle-cabinets').classList.toggle('active', cabinetsHighlight);
      cabinetMeshes.forEach(m => { m.material = cabinetsHighlight ? MAT.cabinetHi : MAT.cabinet; });
      if (cabinetsHighlight) {
        const totalLen = (SCENE_DATA.cabinets || []).reduce((s, c) => s + Math.max(c.w, c.d), 0) / 1000;
        showToast(`全屋 ${SCENE_DATA.cabinets.length} 组定制柜高亮 · 总延米约 ${totalLen.toFixed(1)} m`);
      }
    });
    document.getElementById('btn-toggle-night').addEventListener('click', () => setNightModelMode(!nightModelMode));
    document.getElementById('btn-toggle-fp').addEventListener('click', () => fpMode ? exitFirstPerson() : enterFirstPerson());
    document.getElementById('btn-exit-fp').addEventListener('click', exitFirstPerson);
    document.getElementById('btn-reset-cam').addEventListener('click', () => {
      selectView(null, false);
      const startPt = SCENE_DATA.walkthroughPath[0];
      if (startPt) {
        avatarGroup.visible = true;
        avatarGroup.position.set(startPt.x * MM, 0, -startPt.y * MM);
        avatarGroup.rotation.y = Math.atan2(startPt.look[1] - startPt.y, startPt.look[0] - startPt.x) - Math.PI / 2;
      }
      document.getElementById('walk-step-label').textContent = '小人待命 · 入户玄关';
      const bw = SCENE_DATA.meta.bounds.w * MM, bh = SCENE_DATA.meta.bounds.h * MM;
      orbit.radius = 16.4; orbit.theta = -0.26; orbit.phi = 0.64;
      startCameraDive(
        new THREE.Vector3(bw * 0.5 + orbit.radius * Math.sin(orbit.phi) * Math.sin(orbit.theta), 0.7 + orbit.radius * Math.cos(orbit.phi), -bh * 0.5 + orbit.radius * Math.sin(orbit.phi) * Math.cos(orbit.theta)),
        new THREE.Vector3(bw * 0.5, 0.7, -bh * 0.5),
        44, 700
      );
    });

    // Side panel
    document.getElementById('btn-collapse-panel').addEventListener('click', () => {
      const p = document.getElementById('side-panel');
      p.classList.toggle('collapsed');
      document.getElementById('btn-collapse-panel').textContent = p.classList.contains('collapsed') ? '‹' : '›';
    });
    document.querySelectorAll('.tri-btn').forEach(b =>
      b.addEventListener('click', () => setRenderLayer(b.dataset.layer))
    );
    document.getElementById('slider-overlay-alpha').addEventListener('input', applyCrossfadeSliders);
    document.getElementById('slider-night-mix').addEventListener('input', applyCrossfadeSliders);
    document.getElementById('slider-sun-hour').addEventListener('input', e => updateSunHour(Number(e.target.value)));

    // Local image loaders (Day / Night) for instant Google Flow testing
    const bindFileLoad = (btnId, inputId, which) => {
      document.getElementById(btnId).addEventListener('click', () => {
        if (!activeView) { selectView(SCENE_DATA.heroViews[0], true); }
        document.getElementById(inputId).click();
      });
    };
    bindFileLoad('btn-load-day', 'file-day', 'day');
    bindFileLoad('btn-load-night', 'file-night', 'night');
    bindFileLoad('btn-hint-load-day', 'file-day', 'day');
    bindFileLoad('btn-hint-load-night', 'file-night', 'night');

    const handleFile = (which, file) => {
      if (!file) return;
      const v = activeView || SCENE_DATA.heroViews[0];
      if (!customImages[v.id]) customImages[v.id] = {};
      customImages[v.id][which] = URL.createObjectURL(file);
      showToast(`已载入 ${v.title.split('·')[0].trim()} ${which === 'day' ? '日景' : '夜景'} 实景图`);
      setRenderLayer(which);
    };
    document.getElementById('file-day').addEventListener('change', e => handleFile('day', e.target.files[0]));
    document.getElementById('file-night').addEventListener('change', e => handleFile('night', e.target.files[0]));

    // Drag & drop images directly onto viewport
    document.getElementById('viewport-wrap').addEventListener('dragover', e => e.preventDefault());
    document.getElementById('viewport-wrap').addEventListener('drop', e => {
      e.preventDefault();
      const f = e.dataTransfer?.files?.[0];
      if (!f || !f.type.startsWith('image/')) return;
      const isNight = /night|夜|晚/i.test(f.name);
      handleFile(isNight ? 'night' : 'day', f);
    });

    // Flow export & prompts
    document.getElementById('btn-export-16x9').addEventListener('click', exportBase16x9);
    document.getElementById('btn-hint-export').addEventListener('click', exportBase16x9);
    document.getElementById('btn-hint-exit').addEventListener('click', () => setRenderLayer('model'));
    document.getElementById('btn-lock-current').addEventListener('click', () => {
      const v = activeView || SCENE_DATA.heroViews[0];
      if (!v) return;
      v.eye = [Math.round(camera.position.x / MM), Math.round(-camera.position.z / MM), Math.round(camera.position.y / MM)];
      v.lookAt = [Math.round(orbit.target.x / MM), Math.round(-orbit.target.z / MM), Math.round(orbit.target.y / MM)];
      v.fov = Math.round(camera.fov);
      showToast(`已将当前视角锁定为「${v.title.split('·')[0].trim()}」的新机位`);
    });
    document.querySelectorAll('.ptab').forEach(t =>
      t.addEventListener('click', () => {
        activePromptTab = t.dataset.pt;
        document.querySelectorAll('.ptab').forEach(x => x.classList.toggle('active', x === t));
        updatePromptBox();
      })
    );
    document.getElementById('btn-copy-prompt').addEventListener('click', async () => {
      const txt = document.getElementById('flow-prompt-box').value;
      try { await navigator.clipboard.writeText(txt); showToast('已复制 Google Flow 1:1 提示词'); }
      catch { document.getElementById('flow-prompt-box').select(); document.execCommand('copy'); showToast('已复制提示词'); }
    });

    // Walkthrough play/pause
    document.getElementById('btn-walkthrough').addEventListener('click', () => {
      if (fpMode) exitFirstPerson();
      locked16x9 = false;
      applyStageAspect();
      setRenderLayer('model');
      walking = !walking;
      updateWalkButton();
      if (walking) {
        orbit.radius = 9.2;
        orbit.phi = 0.88;
      }
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', e => {
      if (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT') return;
      fpKeys.add(e.code);
      if (e.code === 'Escape' && fpMode) exitFirstPerson();
      if (e.code === 'KeyO') document.getElementById('btn-toggle-doors').click();
      if (e.code === 'KeyN') document.getElementById('btn-toggle-night').click();
      if (e.code === 'KeyP') document.getElementById('btn-toggle-fp').click();
    });
    window.addEventListener('keyup', e => fpKeys.delete(e.code));
    window.addEventListener('resize', applyStageAspect);
  }

  // ---------------- Boot ----------------
  async function boot() {
    const canvas = document.getElementById('webgl');
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.04;

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0xf3f0e8);

    camera = new THREE.PerspectiveCamera(44, window.innerWidth / window.innerHeight, 0.08, 120);

    hemiLight = new THREE.HemisphereLight(0xffffff, 0xd8cfc2, 0.72);
    scene.add(hemiLight);

    sunLight = new THREE.DirectionalLight(0xfff5e4, 1.15);
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.set(2048, 2048);
    sunLight.shadow.camera.near = 1;
    sunLight.shadow.camera.far = 48;
    const d = 14;
    sunLight.shadow.camera.left = -d; sunLight.shadow.camera.right = d;
    sunLight.shadow.camera.top = d; sunLight.shadow.camera.bottom = -d;
    sunLight.shadow.bias = -0.0005;
    scene.add(sunLight);

    fillLight = new THREE.DirectionalLight(0xdce8ff, 0.28);
    fillLight.position.set(-10, 12, -16);
    scene.add(fillLight);

    const res = await fetch('data/scene.json');
    const data = await res.json();
    buildScene(data);
    updateSunHour(14.5);
    applyStageAspect();
    syncOrbitCamera();
    initEvents();
    requestAnimationFrame(animate);

    // Expose hooks for automated QA / base-image export scripts
    window.__PROPOSAL__ = {
      sceneData: data,
      selectView: (idx) => selectView(data.heroViews[idx], true),
      snapToView: (idx) => {
        const v = data.heroViews[idx];
        activeView = v;
        applyStageMode('final');
        locked16x9 = true;
        applyStageAspect();
        setRenderLayer('model');
        avatarGroup.visible = false;
        camera.position.copy(cad2v(v.eye[0], v.eye[1], v.eye[2]));
        orbit.target.copy(cad2v(v.lookAt[0], v.lookAt[1], v.lookAt[2]));
        camera.fov = v.fov || 54;
        camera.updateProjectionMatrix();
        camera.lookAt(orbit.target);
        renderer.render(scene, camera);
      },
      setStageMode: applyStageMode,
      setNight: setNightModelMode,
      setDoorsOpen: (v) => { doorsOpen = v; doorAnimT = v ? 0.99 : 0.01; },
      resetOverview: () => {
        locked16x9 = false;
        applyStageAspect();
        setRenderLayer('model');
        avatarGroup.visible = true;
        const bw = data.meta.bounds.w * MM, bh = data.meta.bounds.h * MM;
        orbit.target.set(bw * 0.5, 0.8, -bh * 0.5);
        orbit.radius = 17.5; orbit.theta = 0.48; orbit.phi = 0.92;
        syncOrbitCamera();
        renderer.render(scene, camera);
      },
    };
  }

  boot().catch(err => {
    console.error(err);
    showToast('加载场景数据失败：' + err.message, 6000);
  });
})();
