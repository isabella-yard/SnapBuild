/**
 * 秒筑 (SnapBuild) v0.2 - 离线 Three.js 60 帧三维预览引擎
 * 支持 v2.0 wallPolygons 无缝闭合墙体多边形直接挤出 + 门窗过梁/窗下墙独立生成 + 射线点选高亮
 */
(function (root) {
  'use strict';

  const SCALE = 0.001; // mm -> m

  class SnapBuildPreview3D {
    constructor(container, callbacks) {
      this.container = container;
      this.callbacks = callbacks || {};
      this.schema = null;
      this.glazed = new Set();
      this.selectedOpeningId = null;
      this.selectedCeilingId = null;
      this.interactionMode = 'house'; // 'house' | 'ceiling'
      this.ceilingViewMode = 'ghost'; // 'ghost' | 'solid' | 'upward' | 'hidden'

      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(0xffffff);

      const w = Math.max(container.clientWidth, 300);
      const h = Math.max(container.clientHeight, 300);
      this.camera = new THREE.PerspectiveCamera(35, w / h, 0.1, 200);

      this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.setSize(w, h);
      this.renderer.shadowMap.enabled = false;
      container.appendChild(this.renderer.domElement);

      const hemi = new THREE.HemisphereLight(0xffffff, 0xe8e2d8, 0.82);
      hemi.position.set(0, 20, 0);
      this.scene.add(hemi);

      const dir1 = new THREE.DirectionalLight(0xffffff, 0.52);
      dir1.position.set(14, 22, 16);
      this.scene.add(dir1);

      const dir2 = new THREE.DirectionalLight(0xfff7ed, 0.25);
      dir2.position.set(-12, 14, -10);
      this.scene.add(dir2);

      this.houseGroup = new THREE.Group();
      this.scene.add(this.houseGroup);

      this.pickMeshes = [];
      this.ceilingPickMeshes = [];
      this.highlightMesh = null;

      this.mats = {
        wall: new THREE.MeshLambertMaterial({ color: 0xddd6c9 }),
        floor: new THREE.MeshLambertMaterial({ color: 0xd6c7b2 }),
        bayStone: new THREE.MeshLambertMaterial({ color: 0xf0ede8 }),
        doorFrame: new THREE.MeshLambertMaterial({ color: 0x6b4a2f }),
        doorLeaf: new THREE.MeshLambertMaterial({ color: 0x8f623d }),
        winFrame: new THREE.MeshLambertMaterial({ color: 0x3f3f46 }),
        winGlass: new THREE.MeshLambertMaterial({ color: 0x93c5fd, transparent: true, opacity: 0.42, depthWrite: false }),
        ceilGypsum: new THREE.MeshLambertMaterial({ color: 0xf4f2ec }),
        ceilGypsumGhost: new THREE.MeshLambertMaterial({ color: 0xeef3f8, transparent: true, opacity: 0.68, side: THREE.DoubleSide }),
        ceilEyelid: new THREE.MeshLambertMaterial({ color: 0xe6e0d5 }),
        ceilEyelidGhost: new THREE.MeshLambertMaterial({ color: 0xdbe6f2, transparent: true, opacity: 0.78, side: THREE.DoubleSide }),
        ceilGrid: new THREE.MeshLambertMaterial({ color: 0xe4e9ee }),
        ceilGridGhost: new THREE.MeshLambertMaterial({ color: 0xd9e4ee, transparent: true, opacity: 0.72, side: THREE.DoubleSide }),
        ceilCurtain: new THREE.MeshLambertMaterial({ color: 0xede9e1 }),
        ceilCurtainGhost: new THREE.MeshLambertMaterial({ color: 0xeee6d8, transparent: true, opacity: 0.78, side: THREE.DoubleSide }),
        lightStrip: new THREE.MeshBasicMaterial({ color: 0xffd66b }),
        lightTrim: new THREE.MeshLambertMaterial({ color: 0x38383e }),
        lightGlow: new THREE.MeshBasicMaterial({ color: 0xfff2b2 }),
        edge: new THREE.LineBasicMaterial({ color: 0x3b3834, transparent: true, opacity: 0.65 }),
        ceilEdge: new THREE.LineBasicMaterial({ color: 0x475569, transparent: true, opacity: 0.6 }),
        pick: new THREE.MeshBasicMaterial({ visible: false }),
        highlightFill: new THREE.MeshBasicMaterial({ color: 0x2563eb, transparent: true, opacity: 0.24, depthTest: true, depthWrite: false }),
        highlightEdge: new THREE.LineBasicMaterial({ color: 0x2563eb })
      };

      this.orbit = {
        target: new THREE.Vector3(0, 1.2, 0),
        defaultTarget: new THREE.Vector3(0, 1.2, 0),
        radius: 16,
        defaultRadius: 16,
        theta: Math.PI * 0.22,
        phi: Math.PI * 0.30,
        defaultTheta: Math.PI * 0.22,
        defaultPhi: Math.PI * 0.30
      };

      this.raycaster = new THREE.Raycaster();
      this.pointer = new THREE.Vector2();
      this._bindInteractions();
      this._updateCamera();
      this._animate();
    }

    _bindInteractions() {
      const dom = this.renderer.domElement;
      let dragging = false;
      let mode = 'rotate';
      let lastX = 0, lastY = 0;
      let movedDist = 0;

      dom.addEventListener('contextmenu', e => e.preventDefault());

      dom.addEventListener('mousedown', e => {
        dragging = true;
        movedDist = 0;
        lastX = e.clientX;
        lastY = e.clientY;
        mode = (e.button === 1 || e.button === 2 || e.shiftKey) ? 'pan' : 'rotate';
      });

      window.addEventListener('mousemove', e => {
        if (!dragging) {
          this._updateHoverCursor(e);
          return;
        }
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        movedDist += Math.hypot(dx, dy);
        lastX = e.clientX;
        lastY = e.clientY;

        if (mode === 'rotate') {
          this.manualView = true;
          this.orbit.theta -= dx * 0.0075;
          this.orbit.phi = Math.max(0.12, Math.min(Math.PI * 0.85, this.orbit.phi - dy * 0.0075));
        } else {
          this.manualView = true;
          const panSpeed = this.orbit.radius * 0.0014;
          const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 0);
          const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 1);
          this.orbit.target.addScaledVector(right, -dx * panSpeed);
          this.orbit.target.addScaledVector(up, dy * panSpeed);
        }
        this._updateCamera();
      });

      window.addEventListener('mouseup', e => {
        if (!dragging) return;
        dragging = false;
        if (movedDist < 5 && e.button === 0 && e.target === dom) {
          this._handlePick(e);
        }
      });

      dom.addEventListener('wheel', e => {
        e.preventDefault();
        this.manualView = true;
        const factor = e.deltaY > 0 ? 1.1 : 0.91;
        this.orbit.radius = Math.max(3, Math.min(this.camera.far * 0.6, this.orbit.radius * factor));
        this._updateCamera();
      }, { passive: false });

      dom.addEventListener('dblclick', e => {
        if (!this._raycastActive(e)) this.resetView();
      });

      window.addEventListener('resize', () => this.resize());
    }

    resize() {
      const w = Math.max(this.container.clientWidth, 200);
      const h = Math.max(this.container.clientHeight, 200);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
      if (this.schema && !this.manualView) this.resetView();
    }

    resetView() {
      this.manualView = false;
      this.orbit.theta = this.orbit.defaultTheta;
      this.orbit.phi = this.ceilingViewMode === 'upward' ? Math.PI * 0.68 : this.orbit.defaultPhi;
      const box = new THREE.Box3().setFromObject(this.houseGroup);
      if (box.isEmpty()) return;
      box.getCenter(this.orbit.target);
      this.orbit.radius = 1;
      this._updateCamera();
      const inverse = this.camera.quaternion.clone().invert();
      const tanY = Math.tan(this.camera.fov * Math.PI / 360) * 0.86;
      const tanX = tanY * this.camera.aspect;
      // Fit all eight corners in camera space, including depth and bay projections.
      let distance = 3;
      for (const x of [box.min.x,box.max.x]) for (const y of [box.min.y,box.max.y]) {
        for (const z of [box.min.z,box.max.z]) {
          const v = new THREE.Vector3(x,y,z).sub(this.orbit.target).applyQuaternion(inverse);
          distance = Math.max(distance, v.z + Math.max(Math.abs(v.x)/tanX,Math.abs(v.y)/tanY));
        }
      }
      this.orbit.radius = distance;
      this.camera.far = Math.max(200, distance * 4);
      this.camera.updateProjectionMatrix();
      this._updateCamera();
    }

    _updateCamera() {
      const { target, radius, theta, phi } = this.orbit;
      const sinPhi = Math.sin(phi);
      this.camera.position.set(
        target.x + radius * sinPhi * Math.sin(theta),
        target.y + radius * Math.cos(phi),
        target.z + radius * sinPhi * Math.cos(theta)
      );
      this.camera.lookAt(target);
    }

    _raycastActive(e) {
      const pool = this.interactionMode === 'ceiling' ? this.ceilingPickMeshes : this.pickMeshes;
      if (!pool.length) return null;
      const rect = this.renderer.domElement.getBoundingClientRect();
      this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      this.raycaster.setFromCamera(this.pointer, this.camera);
      const hits = this.raycaster.intersectObjects(pool, false);
      return hits.length > 0 ? hits[0].object : null;
    }

    _updateHoverCursor(e) {
      if (e.target !== this.renderer.domElement) return;
      this.renderer.domElement.style.cursor = this._raycastActive(e) ? 'pointer' : 'grab';
    }

    _handlePick(e) {
      const hit = this._raycastActive(e);
      if (this.interactionMode === 'ceiling') {
        if (hit && hit.userData && hit.userData.ceilingId) {
          this.selectedCeilingId = hit.userData.ceilingId;
          this._renderHighlight();
          if (this.callbacks.onSelectCeiling) this.callbacks.onSelectCeiling(this.selectedCeilingId);
        } else if (this.selectedCeilingId) {
          this.selectedCeilingId = null;
          this._renderHighlight();
          if (this.callbacks.onSelectCeiling) this.callbacks.onSelectCeiling(null);
        }
        return;
      }

      if (hit && hit.userData && hit.userData.openingId) {
        this.selectedOpeningId = hit.userData.openingId;
        this._renderHighlight();
        if (this.callbacks.onSelectOpening) this.callbacks.onSelectOpening(this.selectedOpeningId);
      } else if (this.selectedOpeningId) {
        this.selectedOpeningId = null;
        this._renderHighlight();
        if (this.callbacks.onSelectOpening) this.callbacks.onSelectOpening(null);
      }
    }

    setInteractionMode(mode) {
      this.interactionMode = mode === 'ceiling' ? 'ceiling' : 'house';
      if (this.interactionMode === 'house' && this.ceilingViewMode === 'upward') {
        this.ceilingViewMode = 'ghost';
        this.manualView = false;
      }
      if (this.interactionMode === 'ceiling' && this.ceilingViewMode === 'hidden') {
        this.ceilingViewMode = 'ghost';
      }
      this.rebuildGeometry();
    }

    setCeilingViewMode(viewMode) {
      this.ceilingViewMode = viewMode || 'ghost';
      if (viewMode === 'upward') {
        this.orbit.phi = Math.PI * 0.68;
        this._updateCamera();
      } else if (this.orbit.phi > Math.PI * 0.48) {
        this.orbit.phi = this.orbit.defaultPhi;
        this._updateCamera();
      }
      this.rebuildGeometry();
    }

    setSelectedOpening(openingId) {
      this.selectedOpeningId = openingId;
      this._renderHighlight();
    }

    setSelectedCeiling(ceilingId) {
      this.selectedCeilingId = ceilingId;
      this._renderHighlight();
    }

    setHouseSchema(schema, fitCamera) {
      this.schema = schema;
      if (!schema) {
        this._clearHouse();
        return;
      }

      if (fitCamera) this.manualView = false;
      this.rebuildGeometry();
    }

    _clearHouse() {
      while (this.houseGroup.children.length > 0) {
        const obj = this.houseGroup.children.pop();
        obj.traverse(node => { if (node.geometry) node.geometry.dispose(); });
      }
      this.pickMeshes = [];
      this.ceilingPickMeshes = [];
      this.highlightMesh = null;
    }

    _addBoxWithEdges(parent, w, h, d, material, x, y, z, rotY) {
      if (w <= 0.002 || h <= 0.002 || d <= 0.002) return null;
      const geo = new THREE.BoxGeometry(w, h, d);
      const mesh = new THREE.Mesh(geo, material);
      mesh.position.set(x, y, z);
      if (rotY) mesh.rotation.y = rotY;
      const line = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 22), this.mats.edge);
      mesh.add(line);
      parent.add(mesh);
      return mesh;
    }

    _addExtrudedPoly(polyMm, zBotMm, heightMm, material) {
      if (!polyMm || polyMm.length < 3 || heightMm <= 1) return;
      const shape = new THREE.Shape();
      shape.moveTo(polyMm[0][0] * SCALE, polyMm[0][1] * SCALE);
      for (let i = 1; i < polyMm.length; i++) {
        shape.lineTo(polyMm[i][0] * SCALE, polyMm[i][1] * SCALE);
      }
      shape.closePath();

      const geo = new THREE.ExtrudeGeometry(shape, { depth: heightMm * SCALE, bevelEnabled: false });
      geo.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geo, material);
      mesh.position.y = zBotMm * SCALE;
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 22), this.mats.edge);
      mesh.add(edges);
      this.houseGroup.add(mesh);
    }

    _addExtrudedPolyWithHoles(polyMm, holesMm, zBotMm, heightMm, material, edgeMat) {
      if (!polyMm || polyMm.length < 3 || heightMm <= 1) return null;
      const shape = new THREE.Shape();
      shape.moveTo(polyMm[0][0] * SCALE, polyMm[0][1] * SCALE);
      for (let i = 1; i < polyMm.length; i++) {
        shape.lineTo(polyMm[i][0] * SCALE, polyMm[i][1] * SCALE);
      }
      shape.closePath();

      for (const h of (holesMm || [])) {
        if (!h || h.length < 3) continue;
        const path = new THREE.Path();
        path.moveTo(h[0][0] * SCALE, h[0][1] * SCALE);
        for (let i = 1; i < h.length; i++) {
          path.lineTo(h[i][0] * SCALE, h[i][1] * SCALE);
        }
        path.closePath();
        shape.holes.push(path);
      }

      const geo = new THREE.ExtrudeGeometry(shape, { depth: heightMm * SCALE, bevelEnabled: false });
      geo.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geo, material);
      mesh.position.y = zBotMm * SCALE;
      if (edgeMat !== null) {
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 22), edgeMat || this.mats.edge);
        mesh.add(edges);
      }
      this.houseGroup.add(mesh);
      return mesh;
    }

    _buildCeilingsGeometry(floorH) {
      const ceilings = (this.schema && this.schema.ceilings) || [];
      if (!ceilings.length) return;
      if (this.interactionMode === 'house') return;
      if (this.ceilingViewMode === 'hidden') return;

      const isGhost = this.ceilingViewMode === 'ghost';
      const insetFn = window.SnapBuildTopology && window.SnapBuildTopology.insetPolygon;
      const zTop = floorH - 1;

      for (const zone of ceilings) {
        const poly = zone.polygon;
        if (!poly || poly.length < 3) continue;
        const holes = (zone.holes || []).filter(h => h && h.length >= 3);
        const style = zone.style || 'flat';
        const dropH = Math.max(0, Math.min(floorH - 1800, Number(zone.dropHeight != null ? zone.dropHeight : 240)));
        const edgeW = Math.max(120, Math.min(1200, Number(zone.edgeWidth || 360)));
        const stepH = Math.max(15, Math.min(Math.max(20, dropH - 30), Number(zone.eyelidStep || 40)));
        const coveD = Math.max(40, Math.min(220, Number(zone.coveDepth || 80)));
        const zBot = style === 'open' ? floorH : floorH - dropH;

        const mGypsum = isGhost ? this.mats.ceilGypsumGhost : this.mats.ceilGypsum;
        const mEyelid = isGhost ? this.mats.ceilEyelidGhost : this.mats.ceilEyelid;
        const mGrid   = isGhost ? this.mats.ceilGridGhost : this.mats.ceilGrid;
        const mCurt   = isGhost ? this.mats.ceilCurtainGhost : this.mats.ceilCurtain;

        if (style === 'flat' && dropH >= 25) {
          this._addExtrudedPolyWithHoles(poly, holes, zBot, zTop - zBot, mGypsum, this.mats.ceilEdge);
        } else if (style === 'double_eyelid' && dropH >= 25) {
          const innerHoles = holes.length ? holes : (insetFn ? [insetFn(poly, edgeW)].filter(Boolean) : []);
          if (!innerHoles.length) {
            this._addExtrudedPolyWithHoles(poly, [], zBot, zTop - zBot, mGypsum, this.mats.ceilEdge);
          } else {
            const zMid = zBot + stepH;
            if (zTop - zMid > 10) {
              this._addExtrudedPolyWithHoles(poly, innerHoles, zMid, zTop - zMid, mGypsum, this.mats.ceilEdge);
            }
            const lowerHoles = holes.length
              ? holes.map(h => insetFn(h, -45)).filter(Boolean)
              : [insetFn(poly, Math.max(80, edgeW - 45))].filter(Boolean);
            this._addExtrudedPolyWithHoles(poly, lowerHoles.length ? lowerHoles : innerHoles, zBot, stepH, mEyelid, this.mats.ceilEdge);
          }
        } else if (style === 'recessed_cove' && dropH >= 25) {
          const innerHoles = holes.length ? holes : (insetFn ? [insetFn(poly, edgeW)].filter(Boolean) : []);
          if (!innerHoles.length) {
            this._addExtrudedPolyWithHoles(poly, [], zBot, zTop - zBot, mGypsum, this.mats.ceilEdge);
          } else {
            const lipT = Math.min(35, dropH * 0.35);
            const zLipTop = zBot + lipT;
            if (zTop - zLipTop > 10) {
              this._addExtrudedPolyWithHoles(poly, innerHoles, zLipTop, zTop - zLipTop, mGypsum, this.mats.ceilEdge);
            }
            const coveHoles = insetFn ? innerHoles.map(h => insetFn(h, coveD)).filter(Boolean) : [];
            this._addExtrudedPolyWithHoles(poly, coveHoles.length ? coveHoles : innerHoles, zBot, lipT, mGypsum, this.mats.ceilEdge);
            if (zone.hasLightStrip && coveHoles.length && insetFn) {
              const stripInner = innerHoles.map(h => insetFn(h, Math.max(22, coveD * 0.45))).filter(Boolean);
              innerHoles.forEach((ih, idx) => {
                if (stripInner[idx]) {
                  this._addExtrudedPolyWithHoles(ih, [stripInner[idx]], zLipTop, 14, this.mats.lightStrip, null);
                }
              });
            }
          }
        } else if (style === 'curtain_box' && dropH >= 25) {
          const topT = Math.min(35, dropH * 0.3);
          this._addExtrudedPolyWithHoles(poly, holes, zTop - topT, topT, mCurt, this.mats.ceilEdge);
          const cavity = insetFn ? insetFn(poly, 32) : null;
          if (zTop - topT - zBot > 15) {
            this._addExtrudedPolyWithHoles(poly, cavity ? [cavity] : holes, zBot, zTop - topT - zBot, mCurt, this.mats.ceilEdge);
          }
        } else if (style === 'grid_panel' && dropH >= 25) {
          this._addExtrudedPolyWithHoles(poly, holes, zBot, zTop - zBot, mGrid, this.mats.ceilEdge);
        }

        // 筒灯/主灯点位渲染
        if (style === 'open' || dropH >= 25) {
          const effLights = window.SnapBuildTopology.zoneLights(zone);
          zone.renderLights = effLights;

          for (const lt of effLights) {
            const lr = Math.max(0.03, Math.min(0.25, (lt.r || 45) * SCALE));
            const hCyl = lt.type === 'pendant' ? 0.035 : 0.012;
            const cylGeo = new THREE.CylinderGeometry(lr, lr, hCyl, 16);
            const cyl = new THREE.Mesh(cylGeo, lt.type === 'pendant' ? this.mats.lightGlow : this.mats.lightTrim);
            cyl.position.set(lt.cx * SCALE, (zBot - 4) * SCALE, -lt.cy * SCALE);
            this.houseGroup.add(cyl);

            if (lt.type !== 'pendant') {
              const glowGeo = new THREE.CylinderGeometry(lr * 0.7, lr * 0.7, 0.014, 14);
              const glow = new THREE.Mesh(glowGeo, this.mats.lightGlow);
              glow.position.set(lt.cx * SCALE, (zBot - 6) * SCALE, -lt.cy * SCALE);
              this.houseGroup.add(glow);
            }
          }
        } else {
          zone.renderLights = [];
        }

        // 吊顶分区点击拾取网格（包括 open 原始顶也支持点选恢复）
        const pickY = style === 'open' ? (floorH - 40) : Math.max(zBot, floorH - Math.max(dropH, 80));
        const pickH = style === 'open' ? 30 : Math.max(40, zTop - pickY);
        const pickMesh = this._addCeilingPickMesh(zone.id, poly, holes, pickY, pickH);
        if (pickMesh) this.ceilingPickMeshes.push(pickMesh);
      }
    }

    _addCeilingPickMesh(ceilingId, polyMm, holesMm, zBotMm, heightMm) {
      if (!polyMm || polyMm.length < 3) return null;
      const shape = new THREE.Shape();
      shape.moveTo(polyMm[0][0] * SCALE, polyMm[0][1] * SCALE);
      for (let i = 1; i < polyMm.length; i++) shape.lineTo(polyMm[i][0] * SCALE, polyMm[i][1] * SCALE);
      shape.closePath();
      for (const h of (holesMm || [])) {
        if (!h || h.length < 3) continue;
        const p = new THREE.Path();
        p.moveTo(h[0][0] * SCALE, h[0][1] * SCALE);
        for (let i = 1; i < h.length; i++) p.lineTo(h[i][0] * SCALE, h[i][1] * SCALE);
        p.closePath();
        shape.holes.push(p);
      }
      const geo = new THREE.ExtrudeGeometry(shape, { depth: Math.max(0.03, heightMm * SCALE), bevelEnabled: false });
      geo.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geo, this.mats.pick);
      mesh.position.y = zBotMm * SCALE;
      mesh.userData = { ceilingId, polyMm, holesMm, zBotMm, heightMm };
      this.houseGroup.add(mesh);
      return mesh;
    }

    rebuildGeometry() {
      this._clearHouse();
      if (!this.schema) return;

      const { wallPolygons, openings, outerPolygon, params } = this.schema;
      const floorH = params.floorHeight;

      // 1. 地面（仰视看吊顶时自动隐藏地面，不遮挡视野）
      if (outerPolygon && outerPolygon.length >= 3 && this.ceilingViewMode !== 'upward') {
        this._addExtrudedPoly(outerPolygon, -20, 20, this.mats.floor);
      }

      // 2. 无缝闭合墙体多边形直接挤出（0 交叉、0 细缝、保留全部短墙垛）
      if (wallPolygons && wallPolygons.length > 0) {
        for (const wp of wallPolygons) {
          this._addExtrudedPoly(wp.polygon, 0, floorH, this.mats.wall);
        }
      }

      // 3. 门窗洞口：精确生成门头过梁 / 窗下槛墙 / 窗上过梁 + 门套门扇 / 窗框玻璃 + 拾取盒
      for (const op of (openings || [])) {
        const mx = op.cx * SCALE;
        const mz = -op.cy * SCALE;
        const rotY = op.angle || 0;
        const opLenM = op.width * SCALE;
        const thickM = (op.thickness || 240) * SCALE;

        if (op.type === 'door') {
          const effH = Math.min(
            floorH - 20,
            Math.max(600, op.override && op.override.doorHeight != null ? op.override.doorHeight : params.doorHeight)
          );
          const lintelH = floorH - effH;
          if (lintelH > 1) {
            this._addBoxWithEdges(
              this.houseGroup, opLenM, lintelH * SCALE, thickM, this.mats.wall,
              mx, (effH + lintelH * 0.5) * SCALE, mz, rotY
            );
          }

          const hM = effH * SCALE;
          const frameT = 0.045;
          const doorGroup = new THREE.Group();
          doorGroup.position.set(mx, 0, mz);
          doorGroup.rotation.y = rotY;
          this._addBoxWithEdges(doorGroup, frameT, hM, thickM + 0.02, this.mats.doorFrame, -opLenM * 0.5 + frameT * 0.5, hM * 0.5, 0, 0);
          this._addBoxWithEdges(doorGroup, frameT, hM, thickM + 0.02, this.mats.doorFrame, opLenM * 0.5 - frameT * 0.5, hM * 0.5, 0, 0);
          this._addBoxWithEdges(doorGroup, opLenM, frameT, thickM + 0.02, this.mats.doorFrame, 0, hM - frameT * 0.5, 0, 0);
          this._addBoxWithEdges(doorGroup, Math.max(0.05, opLenM - frameT * 2), Math.max(0.05, hM - frameT), 0.045, this.mats.doorLeaf, 0, (hM - frameT) * 0.5, 0, 0);
          this.houseGroup.add(doorGroup);

          this._addPickBox(op.id, opLenM, hM, thickM + 0.06, mx, hM * 0.5, mz, rotY);
        } else {
          const ov = op.override || {};
          const wtype = ov.windowType || op.windowType || 'normal';
          const defaultSill = wtype === 'floor' ? 0 : (wtype === 'bay' ? 500 : params.sillHeight);
          const defaultWinH = wtype === 'floor' ? Math.max(1800, floorH - 250) : (wtype === 'bay' ? 1800 : params.windowHeight);

          const effSill = Math.min(floorH - 300, Math.max(wtype === 'bay' ? 50 : 0, ov.sillHeight != null ? ov.sillHeight : defaultSill));
          const effWinH = Math.min(floorH - effSill - 20, Math.max(250, ov.windowHeight != null ? ov.windowHeight : defaultWinH));
          const topZ = effSill + effWinH;

          // 主墙窗下槛墙（落地窗 effSill=0 不生成；飘窗留出 25mm 给石材台板避免重面）与窗上过梁
          const lowerWallH = (wtype === 'bay' && effSill >= 30) ? (effSill - 25) : effSill;
          if (lowerWallH > 1) {
            this._addBoxWithEdges(
              this.houseGroup, opLenM, lowerWallH * SCALE, thickM, this.mats.wall,
              mx, lowerWallH * 0.5 * SCALE, mz, rotY
            );
          }
          if (floorH - topZ > 1) {
            const topH = floorH - topZ;
            this._addBoxWithEdges(
              this.houseGroup, opLenM, topH * SCALE, thickM, this.mats.wall,
              mx, (topZ + topH * 0.5) * SCALE, mz, rotY
            );
          }

          const sillM = effSill * SCALE;
          const winHM = effWinH * SCALE;
          let winCenterX = mx;
          let winCenterZ = mz;
          let pickX = mx, pickZ = mz;
          let pickDepth = thickM + 0.06;

          // 飘窗外挑三维结构（底座 + 石材台面 + 左右侧封墙 + 顶封板）
          if (wtype === 'bay') {
            const bayDepthMm = Math.min(1100, Math.max(250, ov.bayDepth != null ? ov.bayDepth : 600));
            const outSign = (ov.bayOutward != null ? ov.bayOutward : (op.outwardSign || 1)) >= 0 ? 1 : -1;
            const nxCad = -Math.sin(rotY) * outSign;
            const nyCad = Math.cos(rotY) * outSign;
            // CAD (x, y) -> Three (x, -y)
            const nx3 = nxCad;
            const nz3 = -nyCad;

            const bayD = bayDepthMm * SCALE;
            const sideT = 0.12;
            const glazed = this.glazed.has(op.id);
            const outerW = glazed ? opLenM : opLenM + sideT * 2;
            const bayOff = thickM * 0.5 + bayD * 0.5;
            const bcx = mx + nx3 * bayOff;
            const bcz = mz + nz3 * bayOff;

            const bh = Math.min(sillM - 0.025, glazed ? 0.12 : sillM);
            this._addBoxWithEdges(this.houseGroup, outerW, bh, bayD, this.mats.wall, bcx, sillM - 0.025 - bh * 0.5, bcz, rotY);
            const lipOffset = -(thickM / 2 + 0.0125);
            pickX += nx3 * bayD / 2;
            pickZ += nz3 * bayD / 2;
            this._addBoxWithEdges(this.houseGroup, opLenM, 0.025, thickM + bayD, this.mats.bayStone,
              pickX, sillM - 0.0125, pickZ, rotY);
            this._addBoxWithEdges(this.houseGroup, opLenM + 0.06, 0.025, 0.025, this.mats.bayStone,
              mx + nx3 * lipOffset, sillM - 0.0125, mz + nz3 * lipOffset, rotY);
            // 顶部封板
            if (floorH - topZ > 1) {
              const th = Math.min((floorH - topZ) * SCALE, glazed ? 0.12 : Infinity);
              this._addBoxWithEdges(this.houseGroup, outerW, th, bayD, this.mats.wall, bcx, (topZ * SCALE) + th * 0.5, bcz, rotY);
            }
            // 左右侧封墙
            const ux3 = Math.cos(rotY), uz3 = -Math.sin(rotY);
            for (const dir of [-1, 1]) {
              if (glazed) {
                const offset = dir * (opLenM / 2 - 0.0375);
                this._addWindow(bcx + ux3*offset - nx3*0.0375, bcz + uz3*offset - nz3*0.0375,
                  sillM, rotY + Math.PI/2, bayD - 0.075, winHM, 'bay');
              } else {
                const offset = dir * (opLenM + sideT) / 2;
                this._addBoxWithEdges(this.houseGroup, sideT, winHM + 0.025, bayD, this.mats.wall,
                  bcx + ux3*offset, sillM + winHM * 0.5 - 0.0125, bcz + uz3*offset, rotY);
              }
            }
            const winOff = thickM * 0.5 + bayD - 0.0375;
            winCenterX = mx + nx3 * winOff;
            winCenterZ = mz + nz3 * winOff;
            pickDepth = bayD + thickM;
          }

          this._addWindow(winCenterX, winCenterZ, sillM, rotY, opLenM, winHM, wtype);
          this._addPickBox(op.id, opLenM, winHM, pickDepth, pickX, sillM + winHM * 0.5, pickZ, rotY);
        }
      }

      // 4. 吊顶造型与灯具三维预览
      this._buildCeilingsGeometry(floorH);
      if (!this.manualView) this.resetView();
      this._renderHighlight();
    }

    _addWindow(winCenterX, winCenterZ, sillM, rotY, opLenM, winHM, wtype) {
      const fT = 0.045;
      const winGroup = new THREE.Group();
      winGroup.position.set(winCenterX, sillM, winCenterZ);
      winGroup.rotation.y = rotY;
      this._addBoxWithEdges(winGroup, opLenM, fT, 0.075, this.mats.winFrame, 0, fT * 0.5, 0, 0);
      this._addBoxWithEdges(winGroup, opLenM, fT, 0.075, this.mats.winFrame, 0, winHM - fT * 0.5, 0, 0);
      this._addBoxWithEdges(winGroup, fT, winHM, 0.075, this.mats.winFrame, -opLenM * 0.5 + fT * 0.5, winHM * 0.5, 0, 0);
      this._addBoxWithEdges(winGroup, fT, winHM, 0.075, this.mats.winFrame, opLenM * 0.5 - fT * 0.5, winHM * 0.5, 0, 0);
      if (opLenM > 2.2) {
        this._addBoxWithEdges(winGroup, fT * 0.8, winHM - fT * 2, 0.065, this.mats.winFrame, -opLenM / 6, winHM * 0.5, 0, 0);
        this._addBoxWithEdges(winGroup, fT * 0.8, winHM - fT * 2, 0.065, this.mats.winFrame, opLenM / 6, winHM * 0.5, 0, 0);
      } else if (opLenM > 1.1) {
        this._addBoxWithEdges(winGroup, fT * 0.8, winHM - fT * 2, 0.065, this.mats.winFrame, 0, winHM * 0.5, 0, 0);
      }
      if (wtype === 'floor' && winHM >= 2.1) {
        this._addBoxWithEdges(winGroup, Math.max(0.05, opLenM - fT * 2), fT * 0.8, 0.065, this.mats.winFrame, 0, winHM - 0.432, 0, 0);
      }
      const glassGeo = new THREE.BoxGeometry(Math.max(0.05, opLenM - fT * 2), Math.max(0.05, winHM - fT * 2), 0.014);
      const glassMesh = new THREE.Mesh(glassGeo, this.mats.winGlass);
      glassMesh.position.set(0, winHM * 0.5, 0);
      winGroup.add(glassMesh);
      this.houseGroup.add(winGroup);
    }

    _addPickBox(openingId, w, h, d, x, y, z, rotY) {
      const geo = new THREE.BoxGeometry(Math.max(0.1, w), Math.max(0.1, h), Math.max(0.1, d));
      const mesh = new THREE.Mesh(geo, this.mats.pick);
      mesh.position.set(x, y, z);
      mesh.rotation.y = rotY;
      mesh.userData = { openingId, dims: [w, h, d] };
      this.houseGroup.add(mesh);
      this.pickMeshes.push(mesh);
    }

    _renderHighlight() {
      if (this.highlightMesh) {
        this.houseGroup.remove(this.highlightMesh);
        this.highlightMesh.traverse(n => { if (n.geometry) n.geometry.dispose(); });
        this.highlightMesh = null;
      }

      if (this.interactionMode === 'ceiling') {
        if (!this.selectedCeilingId) return;
        const target = this.ceilingPickMeshes.find(m => m.userData.ceilingId === this.selectedCeilingId);
        if (!target) return;
        const hlGeo = target.geometry.clone();
        const hl = new THREE.Mesh(hlGeo, this.mats.highlightFill);
        hl.position.copy(target.position);
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(hlGeo, 20), this.mats.highlightEdge);
        hl.add(edges);
        this.houseGroup.add(hl);
        this.highlightMesh = hl;
        return;
      }

      if (!this.selectedOpeningId) return;
      const target = this.pickMeshes.find(m => m.userData.openingId === this.selectedOpeningId);
      if (!target) return;

      const [w, h, d] = target.userData.dims;
      const geo = new THREE.BoxGeometry(w + 0.03, h + 0.03, d + 0.04);
      const hl = new THREE.Mesh(geo, this.mats.highlightFill);
      hl.position.copy(target.position);
      hl.rotation.copy(target.rotation);
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), this.mats.highlightEdge);
      hl.add(edges);
      this.houseGroup.add(hl);
      this.highlightMesh = hl;
    }

    _animate() {
      requestAnimationFrame(() => this._animate());
      this.renderer.render(this.scene, this.camera);
    }
  }

  root.SnapBuildPreview3D = SnapBuildPreview3D;
})(window);
