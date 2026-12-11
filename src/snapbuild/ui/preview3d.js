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
      this.selectedOpeningId = null;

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
      this.highlightMesh = null;

      this.mats = {
        wall: new THREE.MeshLambertMaterial({ color: 0xddd6c9 }),
        floor: new THREE.MeshLambertMaterial({ color: 0xd6c7b2 }),
        bayStone: new THREE.MeshLambertMaterial({ color: 0xf0ede8 }),
        doorFrame: new THREE.MeshLambertMaterial({ color: 0x6b4a2f }),
        doorLeaf: new THREE.MeshLambertMaterial({ color: 0x8f623d }),
        winFrame: new THREE.MeshLambertMaterial({ color: 0x3f3f46 }),
        winGlass: new THREE.MeshLambertMaterial({ color: 0x93c5fd, transparent: true, opacity: 0.42, depthWrite: false }),
        edge: new THREE.LineBasicMaterial({ color: 0x3b3834, transparent: true, opacity: 0.65 }),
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
          this.orbit.theta -= dx * 0.0075;
          this.orbit.phi = Math.max(0.12, Math.min(Math.PI * 0.48, this.orbit.phi - dy * 0.0075));
        } else {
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
        const factor = e.deltaY > 0 ? 1.1 : 0.91;
        this.orbit.radius = Math.max(3, Math.min(80, this.orbit.radius * factor));
        this._updateCamera();
      }, { passive: false });

      dom.addEventListener('dblclick', e => {
        if (!this._raycastOpening(e)) this.resetView();
      });

      window.addEventListener('resize', () => this.resize());
    }

    resize() {
      const w = Math.max(this.container.clientWidth, 200);
      const h = Math.max(this.container.clientHeight, 200);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    }

    resetView() {
      this.orbit.target.copy(this.orbit.defaultTarget);
      this.orbit.radius = this.orbit.defaultRadius;
      this.orbit.theta = this.orbit.defaultTheta;
      this.orbit.phi = this.orbit.defaultPhi;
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

    _raycastOpening(e) {
      if (!this.pickMeshes.length) return null;
      const rect = this.renderer.domElement.getBoundingClientRect();
      this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      this.raycaster.setFromCamera(this.pointer, this.camera);
      const hits = this.raycaster.intersectObjects(this.pickMeshes, false);
      return hits.length > 0 ? hits[0].object : null;
    }

    _updateHoverCursor(e) {
      if (e.target !== this.renderer.domElement) return;
      this.renderer.domElement.style.cursor = this._raycastOpening(e) ? 'pointer' : 'grab';
    }

    _handlePick(e) {
      const hit = this._raycastOpening(e);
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

    setSelectedOpening(openingId) {
      this.selectedOpeningId = openingId;
      this._renderHighlight();
    }

    setHouseSchema(schema, fitCamera) {
      this.schema = schema;
      if (!schema) {
        this._clearHouse();
        return;
      }

      if (fitCamera) {
        const b = schema.bounds;
        const cx = (b.minX + b.maxX) * 0.5 * SCALE;
        const cz = -((b.minY + b.maxY) * 0.5) * SCALE;
        const span = Math.max(b.maxX - b.minX, b.maxY - b.minY) * SCALE;
        this.orbit.defaultTarget.set(cx, 1.1, cz);
        this.orbit.defaultRadius = Math.max(6, span * 1.45);
        this.resetView();
      }

      this.rebuildGeometry();
    }

    _clearHouse() {
      while (this.houseGroup.children.length > 0) {
        const obj = this.houseGroup.children.pop();
        obj.traverse(node => { if (node.geometry) node.geometry.dispose(); });
      }
      this.pickMeshes = [];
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

    rebuildGeometry() {
      this._clearHouse();
      if (!this.schema) return;

      const { wallPolygons, openings, outerPolygon, params } = this.schema;
      const floorH = params.floorHeight;

      // 1. 地面
      if (outerPolygon && outerPolygon.length >= 3) {
        this._addExtrudedPoly(outerPolygon, -30, 30, this.mats.floor);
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
          if (lintelH > 20) {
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

          const effSill = Math.min(floorH - 300, Math.max(0, ov.sillHeight != null ? ov.sillHeight : defaultSill));
          const effWinH = Math.min(floorH - effSill - 20, Math.max(250, ov.windowHeight != null ? ov.windowHeight : defaultWinH));
          const topZ = effSill + effWinH;

          // 主墙窗下槛墙（落地窗 effSill=0 不生成；飘窗留出 25mm 给石材台板避免重面）与窗上过梁
          const lowerWallH = (wtype === 'bay' && effSill >= 30) ? (effSill - 25) : effSill;
          if (lowerWallH > 20) {
            this._addBoxWithEdges(
              this.houseGroup, opLenM, lowerWallH * SCALE, thickM, this.mats.wall,
              mx, lowerWallH * 0.5 * SCALE, mz, rotY
            );
          }
          if (floorH - topZ > 20) {
            const topH = floorH - topZ;
            this._addBoxWithEdges(
              this.houseGroup, opLenM, topH * SCALE, thickM, this.mats.wall,
              mx, (topZ + topH * 0.5) * SCALE, mz, rotY
            );
          }

          const sillM = effSill * SCALE;
          const winHM = effWinH * SCALE;
          const fT = 0.045;
          let winCenterX = mx;
          let winCenterZ = mz;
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
            const outerW = opLenM + sideT * 2;
            const bayOff = thickM * 0.5 + bayD * 0.5;
            const bcx = mx + nx3 * bayOff;
            const bcz = mz + nz3 * bayOff;

            // 台座
            if (effSill > 50) {
              const bh = Math.max(0.05, (effSill - 25) * SCALE);
              this._addBoxWithEdges(this.houseGroup, outerW, bh, bayD, this.mats.wall, bcx, bh * 0.5, bcz, rotY);
            }
            // 石材飘窗台面
            if (effSill >= 25) {
              const stoneD = thickM + bayD + 0.025;
              const sOff = bayD * 0.5 - 0.0125;
              this._addBoxWithEdges(
                this.houseGroup, opLenM + 0.04, 0.025, stoneD, this.mats.bayStone,
                mx + nx3 * sOff, (effSill - 12.5) * SCALE, mz + nz3 * sOff, rotY
              );
            }
            // 顶部封板
            if (floorH - topZ > 20) {
              const th = (floorH - topZ) * SCALE;
              this._addBoxWithEdges(this.houseGroup, outerW, th, bayD, this.mats.wall, bcx, (topZ * SCALE) + th * 0.5, bcz, rotY);
            }
            // 左右侧封墙
            const ux3 = Math.cos(rotY), uz3 = -Math.sin(rotY);
            const sSide = opLenM * 0.5 + sideT * 0.5;
            this._addBoxWithEdges(this.houseGroup, sideT, winHM, bayD, this.mats.wall, bcx - ux3 * sSide, sillM + winHM * 0.5, bcz - uz3 * sSide, rotY);
            this._addBoxWithEdges(this.houseGroup, sideT, winHM, bayD, this.mats.wall, bcx + ux3 * sSide, sillM + winHM * 0.5, bcz + uz3 * sSide, rotY);

            // 窗框移到飘窗最外沿
            const winOff = thickM * 0.5 + bayD - 0.045;
            winCenterX = mx + nx3 * winOff;
            winCenterZ = mz + nz3 * winOff;
            pickDepth = bayD + thickM;
          }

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
          if (wtype === 'floor' && effWinH >= 2100) {
            this._addBoxWithEdges(winGroup, Math.max(0.05, opLenM - fT * 2), fT * 0.8, 0.065, this.mats.winFrame, 0, winHM - 0.45, 0, 0);
          }
          const glassGeo = new THREE.BoxGeometry(Math.max(0.05, opLenM - fT * 2), Math.max(0.05, winHM - fT * 2), 0.014);
          const glassMesh = new THREE.Mesh(glassGeo, this.mats.winGlass);
          glassMesh.position.set(0, winHM * 0.5, 0);
          winGroup.add(glassMesh);
          this.houseGroup.add(winGroup);

          this._addPickBox(op.id, opLenM, winHM, pickDepth, winCenterX, sillM + winHM * 0.5, winCenterZ, rotY);
        }
      }

      this._renderHighlight();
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
