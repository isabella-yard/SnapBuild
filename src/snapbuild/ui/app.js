/**
 * 秒筑 (SnapBuild) - 前端交互控制层与 SketchUp HtmlDialog 双向通信桥
 */
(function () {
  'use strict';

  const LAST_SCHEMA_KEY = 'snapbuild_last_house_schema_v1';
  const PARAM_KEYS = ['floorHeight', 'doorHeight', 'sillHeight', 'windowHeight', 'ceilingThickness'];
  const CEILING_STYLE_LABELS = {
    flat: '平顶',
    double_eyelid: '双眼皮',
    recessed_cove: '回字灯槽',
    curtain_box: '窗帘盒',
    grid_panel: '铝扣板',
    open: '原始顶'
  };

  const state = {
    schema: null,
    mode: 'create', // 'create' | 'edit'
    editTarget: '',
    activeTab: 'house', // 'house' | 'ceiling' | 'furn'
    editingComponentName: '',
    selectedOpeningId: null,
    selectedCeilingId: null,
    ceilingViewMode: 'ghost'
  };

  const dom = {
    trim: document.getElementById('include-trim'),
    shared: document.getElementById('apply-shared'),
    sharedRow: document.getElementById('shared-row'),
    sharedTitle: document.getElementById('shared-title'),
    tabs: document.querySelectorAll('.tab-btn'),
    tabMain: document.getElementById('tab-main'),
    tabFurn: document.getElementById('tab-furn'),
    sidebarHouse: document.getElementById('sidebar-house'),
    sidebarCeiling: document.getElementById('sidebar-ceiling'),
    btnBackHouse: document.getElementById('btn-back-house'),
    btnUpload: document.getElementById('btn-upload'),
    btnSecondaryCad: document.getElementById('btn-secondary-cad'),
    btnLoadSample: document.getElementById('btn-load-sample'),
    fileInput: document.getElementById('file-input'),
    btnUploadCeiling: document.getElementById('btn-upload-ceiling'),
    btnResetCeilings: document.getElementById('btn-reset-ceilings'),
    ceilingFileInput: document.getElementById('ceiling-file-input'),
    cviewBtns: document.querySelectorAll('.cview-btn'),
    ceilingSourceBadge: document.getElementById('ceiling-source-badge'),
    ceilingZoneList: document.getElementById('ceiling-zone-list'),
    btnSubmit: document.getElementById('btn-submit'),
    shortcutTip: document.getElementById('shortcut-tip'),
    statusTip: document.getElementById('status-tip'),
    metricsBar: document.getElementById('metrics-bar'),
    editPill: document.getElementById('edit-pill'),
    editPillText: document.getElementById('edit-pill-text'),
    btnApplyPill: document.getElementById('btn-apply-pill'),
    btnExitEdit: document.getElementById('btn-exit-edit'),
    emptyState: document.getElementById('empty-state'),
    canvasWrap: document.getElementById('canvas-wrap'),
    viewportFooter: document.getElementById('viewport-footer'),
    popover: document.getElementById('opening-popover'),
    popoverTitle: document.getElementById('popover-title'),
    btnResetOpening: document.getElementById('btn-reset-opening'),
    popoverWtypeRow: document.getElementById('popover-wtype-row'),
    wtypeBtns: document.querySelectorAll('.wtype-btn'),
    popoverSillRow: document.getElementById('popover-sill-row'),
    popoverBayRow: document.getElementById('popover-bay-row'),
    popNumSill: document.getElementById('pop-num-sill'),
    popRngSill: document.getElementById('pop-rng-sill'),
    popNumHeight: document.getElementById('pop-num-height'),
    popRngHeight: document.getElementById('pop-rng-height'),
    popNumBay: document.getElementById('pop-num-bay'),
    popRngBay: document.getElementById('pop-rng-bay'),
    btnFlipBay: document.getElementById('btn-flip-bay'),
    cPopover: document.getElementById('ceiling-popover'),
    cpopTitle: document.getElementById('cpop-title'),
    cpopElev: document.getElementById('cpop-elev'),
    cstyleBtns: document.querySelectorAll('.cstyle-btn'),
    cpopDropRow: document.getElementById('cpop-drop-row'),
    cpopNumDrop: document.getElementById('cpop-num-drop'),
    cpopRngDrop: document.getElementById('cpop-rng-drop'),
    cpopEdgeRow: document.getElementById('cpop-edge-row'),
    cpopNumEdge: document.getElementById('cpop-num-edge'),
    cpopRngEdge: document.getElementById('cpop-rng-edge'),
    cpopEyelidRow: document.getElementById('cpop-eyelid-row'),
    cpopNumStep: document.getElementById('cpop-num-step'),
    cpopRngStep: document.getElementById('cpop-rng-step'),
    cpopCoveRow: document.getElementById('cpop-cove-row'),
    cpopNumCove: document.getElementById('cpop-num-cove'),
    cpopRngCove: document.getElementById('cpop-rng-cove'),
    cpopChkStrip: document.getElementById('cpop-chk-strip'),
    cpopLightRow: document.getElementById('cpop-light-row'),
    clightBtns: document.querySelectorAll('.clight-btn')
  };

  const preview3d = new window.SnapBuildPreview3D(dom.canvasWrap, {
    onSelectOpening: handleOpeningSelected,
    onSelectCeiling: handleCeilingSelected
  });

  function inSketchUp() {
    return typeof window.sketchup === 'object' && window.sketchup !== null;
  }

  function setStatus(msg, kind) {
    dom.statusTip.textContent = msg || '';
    dom.statusTip.className = 'status-tip' + (kind ? ' ' + kind : '');
  }

  function refreshSecondaryCadBtn() {
    if (state.mode === 'edit') {
      dom.btnSecondaryCad.textContent = '更换当前户型图纸';
      dom.btnSecondaryCad.disabled = false;
    } else {
      dom.btnSecondaryCad.textContent = '恢复上次上传的图纸';
      dom.btnSecondaryCad.disabled = !localStorage.getItem(LAST_SCHEMA_KEY);
    }
  }

  function normalizeInputs() {
    const changes = window.SnapBuildParams.normalize(state.schema);
    syncGlobalInputsFromSchema();
    if (changes.length) setStatus(changes.slice(0,2).join('，') + (changes.length>2 ? ' 等' : ''), '');
    return changes;
  }

  function syncGlobalInputsFromSchema() {
    if (!state.schema) return;
    const p = state.schema.params;
    for (const key of PARAM_KEYS) {
      const val = p[key];
      document.getElementById('num-' + key).value = val;
      document.getElementById('rng-' + key).value = val;
    }
  }

  function updateMetricsHeader() {
    if (!state.schema) {
      dom.metricsBar.textContent = '户型预览';
      return;
    }
    const { grossArea, netArea } = state.schema.metrics;
    const wCount = (state.schema.wallPolygons && state.schema.wallPolygons.length) || (state.schema.walls && state.schema.walls.length) || 0;
    const dCount = state.schema.openings.filter(o => o.type === 'door').length;
    const winCount = state.schema.openings.filter(o => o.type === 'window').length;
    const cCount = (state.schema.ceilings && state.schema.ceilings.length) || 0;
    const area = grossArea && netArea ? `外轮廓 ${grossArea.toFixed(2)} ㎡ · 室内约 ${netArea.toFixed(2)} ㎡` : '未识别到封闭空间，请核对墙线';
    dom.metricsBar.textContent = `${area}（${wCount}墙块 / ${dCount}门 / ${winCount}窗段 / ${cCount}吊顶区）`;
  }

  function updateModeUI() {
    const hasSchema = !!state.schema;
    dom.emptyState.classList.toggle('hidden', hasSchema);
    dom.btnSubmit.disabled = !hasSchema;
    dom.btnUploadCeiling.disabled = !hasSchema;
    dom.btnResetCeilings.disabled = !hasSchema;

    if (state.mode === 'edit' && hasSchema) {
      dom.editPill.classList.remove('hidden');
      dom.editPillText.textContent = `正在编辑 ${state.editingComponentName || state.schema.sourceName}`;
      dom.btnSubmit.textContent = '完成';
      dom.shortcutTip.textContent = 'Ctrl+Enter 应用参数';
    } else {
      dom.editPill.classList.add('hidden');
      dom.sharedRow.classList.add('hidden');
      dom.shared.checked = false;
      state.editTarget = '';
      dom.btnSubmit.textContent = '载入';
      dom.shortcutTip.textContent = 'Ctrl+Enter 载入';
    }
    refreshSecondaryCadBtn();
  }

  function ensureCeilingsPresent(schema) {
    if (!schema) return;
    if (!Array.isArray(schema.ceilings) || schema.ceilings.length === 0) {
      if (window.SnapBuildTopology && window.SnapBuildTopology.buildAutoCeilingZonesFromSchema) {
        schema.ceilings = window.SnapBuildTopology.buildAutoCeilingZonesFromSchema(schema);
      } else {
        schema.ceilings = [];
      }
    }
  }

  function loadSchemaIntoWorkspace(schema, options) {
    const opts = options || {};
    ensureCeilingsPresent(schema);
    state.schema = schema;
    if (schema.metrics.netArea && schema.outerPolygon?.length >= 3) {
      schema.metrics.grossArea = window.SnapBuildTopology.footprintArea(schema.outerPolygon);
    }
    const detectedBays = schema.openings.filter(o => o.windowType === 'bay').map(o => o.id);
    preview3d.glazed = new Set(opts.glazed ?? detectedBays);
    if (opts.trim != null || !opts.keepMode) dom.trim.checked = opts.trim ?? schema.ceilings.some(z => z.source === 'cad');
    if (opts.mode === 'edit') {
      state.editTarget = opts.target;
      dom.shared.checked = false;
      dom.sharedRow.classList.toggle('hidden', !(opts.count > 1));
      dom.sharedTitle.textContent = '同步修改全部 ' + opts.count + ' 个同源户型';
    }
    state.selectedOpeningId = null;
    state.selectedCeilingId = null;
    dom.popover.classList.add('hidden');
    dom.cPopover.classList.add('hidden');

    if (opts.mode === 'edit') {
      state.mode = 'edit';
      state.editingComponentName = opts.componentName || schema.sourceName;
    } else if (opts.keepMode !== true) {
      state.mode = 'create';
      state.editingComponentName = '';
    }

    if (opts.saveCache !== false) {
      try {
        localStorage.setItem(LAST_SCHEMA_KEY, JSON.stringify(schema));
      } catch (e) { /* ignore quota */ }
    }

    normalizeInputs();
    updateMetricsHeader();
    updateModeUI();
    renderCeilingZoneList();
    preview3d.setHouseSchema(schema, opts.fitCamera !== false);
  }

  // ---------------- 门窗单体点选与覆盖参数 ----------------
  function getSelectedOpening() {
    if (!state.schema || !state.selectedOpeningId) return null;
    return state.schema.openings.find(o => o.id === state.selectedOpeningId) || null;
  }

  function handleOpeningSelected(openingId) {
    state.selectedOpeningId = openingId;
    const op = getSelectedOpening();
    if (!op) {
      dom.popover.classList.add('hidden');
      return;
    }

    dom.popover.classList.remove('hidden');
    dom.popoverTitle.textContent = op.label;
    const p = state.schema.params;
    const ov = op.override || {};
    const door = op.type === 'door';
    dom.popNumHeight.min = dom.popRngHeight.min = door ? 600 : 250;
    dom.popNumHeight.max = dom.popRngHeight.max = Math.min(door ? 3400 : 4480, p.floorHeight - 20);

    if (op.type === 'door') {
      dom.popoverWtypeRow.classList.add('hidden');
      dom.popoverSillRow.classList.add('hidden');
      dom.popoverBayRow.classList.add('hidden');
      const h = ov.doorHeight != null ? ov.doorHeight : p.doorHeight;
      dom.popNumHeight.value = h;
      dom.popRngHeight.value = h;
    } else {
      dom.popoverWtypeRow.classList.remove('hidden');
      dom.popoverSillRow.classList.remove('hidden');
      const wtype = ov.windowType || op.windowType || 'normal';
      dom.wtypeBtns.forEach(b => b.classList.toggle('active', b.dataset.wtype === wtype));

      const defSill = wtype === 'floor' ? 0 : (wtype === 'bay' ? 500 : p.sillHeight);
      const defWh = wtype === 'floor' ? Math.max(1800, p.floorHeight - 250) : (wtype === 'bay' ? 1800 : p.windowHeight);
      const sill = ov.sillHeight != null ? ov.sillHeight : defSill;
      const wh = ov.windowHeight != null ? ov.windowHeight : defWh;
      dom.popNumSill.min = dom.popRngSill.min = wtype === 'bay' ? 50 : 0;
      dom.popNumHeight.max = dom.popRngHeight.max = p.floorHeight - sill - 20;
      dom.popNumSill.value = sill;
      dom.popRngSill.value = sill;
      dom.popNumHeight.value = wh;
      dom.popRngHeight.value = wh;

      if (wtype === 'bay') {
        dom.popoverBayRow.classList.remove('hidden');
        document.querySelectorAll('.bay-style').forEach(btn => {
          btn.classList.toggle('active', (btn.dataset.bay === 'glass') === preview3d.glazed.has(op.id));
        });
        const bayD = ov.bayDepth != null ? ov.bayDepth : 600;
        dom.popNumBay.value = bayD;
        dom.popRngBay.value = bayD;
        const isOut = (ov.bayOutward != null ? ov.bayOutward : (op.outwardSign || 1)) === (op.outwardSign || 1);
        dom.btnFlipBay.textContent = isOut ? '翻转方向（当前：外飘）' : '翻转方向（当前：内飘）';
      } else {
        dom.popoverBayRow.classList.add('hidden');
      }
    }
  }

  function applyOpeningOverride(field, value) {
    const op = getSelectedOpening();
    if (!op) return;
    op.override = op.override || {};
    if (op.type === 'door' && field === 'height') {
      op.override.doorHeight = value;
    } else if (op.type === 'window' && field === 'sill') {
      op.override.sillHeight = value;
    } else if (op.type === 'window' && field === 'height') {
      op.override.windowHeight = value;
    } else if (op.type === 'window' && field === 'bayDepth') {
      op.override.bayDepth = value;
    }
    normalizeInputs();
    handleOpeningSelected(op.id);
    preview3d.rebuildGeometry();
  }

  // ---------------- 吊顶分区点选与参数联动 ----------------
  function getSelectedCeiling() {
    if (!state.schema || !state.selectedCeilingId) return null;
    return (state.schema.ceilings || []).find(c => c.id === state.selectedCeilingId) || null;
  }

  function renderCeilingZoneList() {
    const list = dom.ceilingZoneList;
    list.innerHTML = '';
    if (!state.schema || !state.schema.ceilings || state.schema.ceilings.length === 0) {
      dom.ceilingSourceBadge.textContent = '未加载';
      dom.ceilingSourceBadge.className = 'zone-source-tag';
      list.innerHTML = '<div class="zone-empty">请先在「户型」页加载图纸</div>';
      return;
    }

    const zones = state.schema.ceilings;
    const hasCad = zones.some(z => z.source === 'cad');
    dom.ceilingSourceBadge.textContent = hasCad ? `CAD分区 · ${zones.length}区` : `房间分区 · ${zones.length}区`;
    dom.ceilingSourceBadge.className = 'zone-source-tag' + (hasCad ? ' cad' : '');

    const floorH = state.schema.params.floorHeight || 2800;
    for (const z of zones) {
      const card = document.createElement('div');
      card.className = 'zone-card' + (z.id === state.selectedCeilingId ? ' active' : '');
      const styleName = CEILING_STYLE_LABELS[z.style] || '平顶';
      const drop = z.style === 'open' ? 0 : (z.dropHeight || 0);
      const elev = Math.round(floorH - drop);
      const srcTag = z.source === 'cad' ? 'CAD' : '房间';

      card.innerHTML = `
        <div class="zone-card-top">
          <span class="zone-card-name">${z.label}</span>
          <span class="zone-card-elev">CH+${elev}</span>
        </div>
        <div class="zone-card-meta">
          <span>${styleName}${z.hasLightStrip && z.style === 'recessed_cove' ? ' · 灯带' : ''}</span>
          <span>${srcTag} · ${Number(z.areaM2 || 0).toFixed(1)}㎡</span>
        </div>
      `;
      card.addEventListener('click', () => {
        state.selectedCeilingId = z.id;
        preview3d.setSelectedCeiling(z.id);
        handleCeilingSelected(z.id);
      });
      list.appendChild(card);
    }
  }

  function handleCeilingSelected(ceilingId) {
    state.selectedCeilingId = ceilingId;
    renderCeilingZoneList();
    const z = getSelectedCeiling();
    if (!z || state.activeTab !== 'ceiling') {
      dom.cPopover.classList.add('hidden');
      return;
    }

    dom.cPopover.classList.remove('hidden');
    const floorH = state.schema.params.floorHeight || 2800;
    const style = z.style || 'flat';
    const drop = style === 'open' ? 0 : (z.dropHeight != null ? z.dropHeight : 240);
    dom.cpopTitle.textContent = z.label;
    dom.cpopElev.textContent = style === 'open' ? `原顶 ${floorH}` : `净高 ${Math.round(floorH - drop)}`;

    dom.cstyleBtns.forEach(b => b.classList.toggle('active', b.dataset.cstyle === style));

    dom.cpopDropRow.classList.toggle('hidden', style === 'open');
    dom.cpopNumDrop.value = drop;
    dom.cpopRngDrop.value = drop;

    const showEdge = (style === 'double_eyelid' || style === 'recessed_cove') && !(z.holes && z.holes.length > 0);
    dom.cpopEdgeRow.classList.toggle('hidden', !showEdge);
    dom.cpopNumEdge.value = z.edgeWidth || 360;
    dom.cpopRngEdge.value = z.edgeWidth || 360;

    dom.cpopEyelidRow.classList.toggle('hidden', style !== 'double_eyelid');
    dom.cpopNumStep.value = z.eyelidStep || 40;
    dom.cpopRngStep.value = z.eyelidStep || 40;

    dom.cpopCoveRow.classList.toggle('hidden', style !== 'recessed_cove');
    dom.cpopNumCove.value = z.coveDepth || 80;
    dom.cpopRngCove.value = z.coveDepth || 80;
    dom.cpopChkStrip.checked = z.hasLightStrip === true;

    const showLight = style !== 'curtain_box' && (style !== 'open' || z.lights?.length > 0);
    dom.cpopLightRow.classList.toggle('hidden', !showLight);
    const lmode = z.lightMode || 'auto';
    dom.clightBtns.forEach(b => b.classList.toggle('active', b.dataset.lmode === lmode));
  }

  function updateSelectedCeiling(mutator) {
    const z = getSelectedCeiling();
    if (!z) return;
    mutator(z);
    dom.trim.checked = true;
    preview3d.rebuildGeometry();
    handleCeilingSelected(z.id);
  }

  // ---------------- 事件绑定 ----------------
  function switchTab(target) {
    state.activeTab = target;
    dom.tabs.forEach(b => b.classList.toggle('active', b.dataset.tab === target));
    const isFurn = target === 'furn';
    dom.tabMain.classList.toggle('active', !isFurn);
    dom.tabFurn.classList.toggle('active', isFurn);

    if (!isFurn) {
      dom.sidebarHouse.classList.toggle('hidden', target !== 'house');
      dom.sidebarCeiling.classList.toggle('hidden', target !== 'ceiling');
      if (target === 'ceiling') {
        dom.popover.classList.add('hidden');
        preview3d.setInteractionMode('ceiling');
        dom.viewportFooter.textContent = '拖动旋转（支持向上仰视），点击吊顶分区或左侧清单可改造型、标高与灯槽';
        renderCeilingZoneList();
        if (state.selectedCeilingId) handleCeilingSelected(state.selectedCeilingId);
      } else {
        dom.cPopover.classList.add('hidden');
        preview3d.setInteractionMode('house');
        state.ceilingViewMode = preview3d.ceilingViewMode;
        dom.cviewBtns.forEach(b => b.classList.toggle('active', b.dataset.cview === state.ceilingViewMode));
        dom.viewportFooter.textContent = '拖动旋转，中键平移，滚轮缩放；空白双击复位，点击门窗或门洞可以修改参数';
        if (state.selectedOpeningId) handleOpeningSelected(state.selectedOpeningId);
      }
      preview3d.resize();
    }
  }

  dom.tabs.forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  dom.btnBackHouse.addEventListener('click', () => switchTab('house'));

  // 吊顶观察视图切换
  dom.cviewBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.cview;
      state.ceilingViewMode = mode;
      dom.cviewBtns.forEach(b => b.classList.toggle('active', b.dataset.cview === mode));
      preview3d.setCeilingViewMode(mode);
    });
  });

  // 吊顶分区浮层事件绑定
  dom.cstyleBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const style = btn.dataset.cstyle;
      updateSelectedCeiling(z => {
        z.style = style;
        if (style === 'open') {
          z.dropHeight = 0;
        } else if (!z.dropHeight || z.dropHeight < 40) {
          z.dropHeight = style === 'curtain_box' ? 200 : (style === 'recessed_cove' ? 260 : 240);
        }
        if (style === 'recessed_cove') z.hasLightStrip = true;
      });
    });
  });

  function bindCeilingRange(rngEl, numEl, prop) {
    const onVal = (v) => {
      const n = Number(v);
      if (Number.isNaN(n)) return;
      rngEl.value = n;
      numEl.value = n;
      updateSelectedCeiling(z => { z[prop] = n; });
    };
    rngEl.addEventListener('input', e => onVal(e.target.value));
    numEl.addEventListener('change', e => onVal(e.target.value));
  }
  bindCeilingRange(dom.cpopRngDrop, dom.cpopNumDrop, 'dropHeight');
  bindCeilingRange(dom.cpopRngEdge, dom.cpopNumEdge, 'edgeWidth');
  bindCeilingRange(dom.cpopRngStep, dom.cpopNumStep, 'eyelidStep');
  bindCeilingRange(dom.cpopRngCove, dom.cpopNumCove, 'coveDepth');

  dom.cpopChkStrip.addEventListener('change', e => {
    updateSelectedCeiling(z => { z.hasLightStrip = !!e.target.checked; });
  });

  dom.clightBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.lmode;
      updateSelectedCeiling(z => { z.lightMode = mode; });
    });
  });

  // 叠加 CAD 天花图 / 按房间重置吊顶
  dom.btnUploadCeiling.addEventListener('click', () => {
    if (!state.schema) return;
    if (inSketchUp()) {
      setStatus('请选择 CAD 天花布置图 (.dxf / .dwg)...', '');
      window.sketchup.pick_ceiling_cad_file();
    } else {
      dom.ceilingFileInput.value = '';
      dom.ceilingFileInput.click();
    }
  });

  dom.ceilingFileInput.addEventListener('change', e => {
    const file = e.target.files[0];
    if (!file || !state.schema) return;
    if (file.name.toLowerCase().endsWith('.dwg')) {
      setStatus('纯浏览器模式下天花叠加仅支持 .dxf，请在 SketchUp 中直接叠加 .dwg', 'error');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => mergeCeilingDxfText(reader.result, file.name);
    reader.readAsText(file, 'utf-8');
  });

  dom.btnResetCeilings.addEventListener('click', () => {
    if (!state.schema) return;
    state.schema.ceilings = window.SnapBuildTopology.buildAutoCeilingZonesFromSchema(state.schema);
    state.schema.ceilingSourceName = '';
    dom.trim.checked = true;
    state.selectedCeilingId = null;
    dom.cPopover.classList.add('hidden');
    updateMetricsHeader();
    renderCeilingZoneList();
    preview3d.rebuildGeometry();
    setStatus('已按房间轮廓重新生成基础吊顶分区', 'ok');
  });

  function mergeCeilingDxfText(dxfText, sourceName) {
    try {
      const raw = window.SnapBuildTopology.extractFromDxfText(dxfText);
      applyMergedCeilingRaw(raw, sourceName);
    } catch (err) {
      setStatus(err.message || '天花 DXF 解析失败', 'error');
    }
  }

  function applyMergedCeilingRaw(rawData, sourceName) {
    try {
      const merged = window.SnapBuildTopology.mergeCeilingCadIntoSchema(state.schema, rawData, sourceName);
      state.schema = merged;
      dom.trim.checked = true;
      state.selectedCeilingId = null;
      dom.cPopover.classList.add('hidden');
      updateMetricsHeader();
      renderCeilingZoneList();
      preview3d.setHouseSchema(state.schema, false);
      setStatus(`已叠加 CAD 天花分区（${merged.ceilings.length} 区）：${sourceName}`, 'ok');
    } catch (err) {
      setStatus(err.message || '叠加天花分区失败', 'error');
    }
  }

  // 全局 5 参数滑块与输入框实时联动
  for (const key of PARAM_KEYS) {
    const numEl = document.getElementById('num-' + key);
    const rngEl = document.getElementById('rng-' + key);

    const onChange = (val) => {
      if (val === '' || !Number.isFinite(Number(val))) { syncGlobalInputsFromSchema(); return; }
      const n = Number(val);
      numEl.value = n;
      rngEl.value = n;
      if (state.schema) {
        state.schema.params[key] = n;
        normalizeInputs();
        preview3d.rebuildGeometry();
        if (state.selectedOpeningId) handleOpeningSelected(state.selectedOpeningId);
        if (state.activeTab === 'ceiling') {
          renderCeilingZoneList();
          if (state.selectedCeilingId) handleCeilingSelected(state.selectedCeilingId);
        }
      }
    };

    rngEl.addEventListener('input', e => onChange(e.target.value));
    numEl.addEventListener('change', e => onChange(e.target.value));
  }

  // 单体门窗浮层滑块与三窗型切换联动
  dom.wtypeBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const op = getSelectedOpening();
      if (!op || op.type !== 'window') return;
      const wtype = btn.dataset.wtype;
      const p = state.schema.params;
      op.override = op.override || {};
      if ((op.override.windowType || op.windowType || 'normal') === wtype) return;
      op.override.windowType = wtype;
      if (wtype === 'bay') preview3d.glazed.add(op.id);
      else preview3d.glazed.delete(op.id);
      if (wtype === 'normal') {
        delete op.override.sillHeight;
        delete op.override.windowHeight;
        delete op.override.bayDepth;
      } else if (wtype === 'floor') {
        op.override.sillHeight = 0;
        op.override.windowHeight = Math.max(1800, p.floorHeight - 250);
        delete op.override.bayDepth;
      } else if (wtype === 'bay') {
        op.override.sillHeight = 500;
        op.override.windowHeight = 1800;
        op.override.bayDepth = op.override.bayDepth || 600;
        op.override.bayOutward = op.outwardSign || 1;
      }
      normalizeInputs();
      handleOpeningSelected(op.id);
      preview3d.rebuildGeometry();
    });
  });

  document.querySelectorAll('.bay-style').forEach(btn => btn.addEventListener('click', () => {
    const op = getSelectedOpening();
    if (!op) return;
    if (btn.dataset.bay === 'glass') preview3d.glazed.add(op.id);
    else preview3d.glazed.delete(op.id);
    handleOpeningSelected(op.id);
    preview3d.rebuildGeometry();
  }));

  dom.popRngBay.addEventListener('input', e => {
    dom.popNumBay.value = e.target.value;
    applyOpeningOverride('bayDepth', Number(e.target.value));
  });
  dom.popNumBay.addEventListener('change', e => {
    if (!e.target.value) return handleOpeningSelected(state.selectedOpeningId);
    dom.popRngBay.value = e.target.value;
    applyOpeningOverride('bayDepth', Number(e.target.value));
  });
  dom.btnFlipBay.addEventListener('click', () => {
    const op = getSelectedOpening();
    if (!op || op.type !== 'window') return;
    op.override = op.override || {};
    const cur = op.override.bayOutward != null ? op.override.bayOutward : (op.outwardSign || 1);
    op.override.bayOutward = -cur;
    handleOpeningSelected(op.id);
    preview3d.rebuildGeometry();
  });

  dom.popRngSill.addEventListener('input', e => {
    dom.popNumSill.value = e.target.value;
    applyOpeningOverride('sill', Number(e.target.value));
  });
  dom.popNumSill.addEventListener('change', e => {
    if (!e.target.value) return handleOpeningSelected(state.selectedOpeningId);
    dom.popRngSill.value = e.target.value;
    applyOpeningOverride('sill', Number(e.target.value));
  });
  dom.popRngHeight.addEventListener('input', e => {
    dom.popNumHeight.value = e.target.value;
    applyOpeningOverride('height', Number(e.target.value));
  });
  dom.popNumHeight.addEventListener('change', e => {
    if (!e.target.value) return handleOpeningSelected(state.selectedOpeningId);
    dom.popRngHeight.value = e.target.value;
    applyOpeningOverride('height', Number(e.target.value));
  });
  dom.btnResetOpening.addEventListener('click', () => {
    const op = getSelectedOpening();
    if (!op) return;
    const detected = op.windowType === 'bay';
    op.override = detected ? { bayDepth: op.override?.bayDepth ?? 600 } : {};
    if (detected) preview3d.glazed.add(op.id);
    else preview3d.glazed.delete(op.id);
    normalizeInputs();
    handleOpeningSelected(op.id);
    preview3d.rebuildGeometry();
  });

  // 上传 CAD 户型（在 SU 内优先走 Ruby 原生文件选择框以同时通吃 .dwg 与 .dxf）
  function triggerUploadCad() {
    if (inSketchUp()) {
      setStatus('请选择 .dxf 或 .dwg 户型图纸...', '');
      window.sketchup.pick_cad_file();
    } else {
      dom.fileInput.value = '';
      dom.fileInput.click();
    }
  }

  dom.btnUpload.addEventListener('click', triggerUploadCad);

  dom.btnSecondaryCad.addEventListener('click', () => {
    if (state.mode === 'edit') {
      triggerUploadCad();
      return;
    }
    const raw = localStorage.getItem(LAST_SCHEMA_KEY);
    if (!raw) return;
    try {
      const cached = JSON.parse(raw);
      if (!cached.metrics?.netArea) { setStatus('上次图纸未闭合，请重新上传原始 CAD 图纸进行识别', 'error'); return; }
      loadSchemaIntoWorkspace(cached, { mode: 'create', saveCache: false });
      setStatus(`已恢复上次图纸：${cached.sourceName}`, 'ok');
    } catch (e) {
      setStatus('恢复缓存失败，请重新上传', 'error');
    }
  });

  dom.fileInput.addEventListener('change', e => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.name.toLowerCase().endsWith('.dwg')) {
      setStatus('纯浏览器模式下仅支持 .dxf，请在 SketchUp 中打开以原生直读 .dwg', 'error');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      parseAndLoadDxf(reader.result, file.name);
    };
    reader.readAsText(file, 'utf-8');
  });

  dom.btnLoadSample.addEventListener('click', () => {
    if (inSketchUp()) {
      window.sketchup.load_sample_dxf();
    } else {
      setStatus('请在 SketchUp 中点击，或直接上传 samples/test_house.dxf', '');
    }
  });

  function parseAndLoadDxf(dxfText, sourceName) {
    try {
      const keepParams = state.schema ? state.schema.params : undefined;
      const schema = window.SnapBuildTopology.parseDxfToHouseSchema(dxfText, sourceName, keepParams);
      loadSchemaIntoWorkspace(schema, { keepMode: state.mode === 'edit' });
      setStatus(`解析完成：${sourceName}`, 'ok');
    } catch (err) {
      setStatus(err.message || 'DXF 解析失败', 'error');
    }
  }

  // 提交到 SketchUp（载入放置 / 完成原地更新）
  function submitToSketchUp() {
    if (!state.schema) return;
    if (!inSketchUp()) {
      setStatus('当前在独立浏览器中预览，请在 SketchUp 2027 中点击载入。', '');
      return;
    }
    normalizeInputs();
    if (!state.schema.metrics.netArea) { setStatus('未找到封闭空间，请检查墙线和洞口', 'error'); return; }
    for (const zone of state.schema.ceilings || []) zone.renderLights = window.SnapBuildTopology.zoneLights(zone);
    const options = { glazed: [...preview3d.glazed], trim: dom.trim.checked, shared: dom.shared.checked, target: state.editTarget };
    setStatus(state.mode === 'edit' ? '正在更新户型…' : '正在准备户型…', '');
    const payload = JSON.stringify(state.schema);
    if (state.mode === 'edit') {
      window.sketchup.apply_house_update(payload, options);
    } else {
      window.sketchup.load_house_to_su(payload, options);
    }
  }

  dom.btnSubmit.addEventListener('click', submitToSketchUp);
  dom.btnApplyPill.addEventListener('click', submitToSketchUp);

  dom.btnExitEdit.addEventListener('click', () => {
    state.mode = 'create';
    state.editingComponentName = '';
    updateModeUI();
    setStatus('已退出回溯编辑，点「载入」将生成新户型组件', '');
  });

  // Ctrl+Enter 快捷键提交
  window.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      submitToSketchUp();
    }
  });

  // ---------------- 暴露给 SketchUp Ruby 回调的全局桥接 API ----------------
  window.SnapBuildApp = {
    // Ruby 传回 DXF 文本
    onDxfTextLoaded: function (b64Text, sourceName) {
      try {
        const bin = atob(b64Text);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const text = new TextDecoder('utf-8').decode(bytes);
        parseAndLoadDxf(text, sourceName);
      } catch (e) {
        setStatus('解码 DXF 失败：' + e.message, 'error');
      }
    },

    // Ruby 从 DWG 原生提取的线段 JSON 传回前端拓扑引擎
    onRawCadLoaded: function (rawJsonStr, sourceName) {
      try {
        const rawData = JSON.parse(rawJsonStr);
        const keepParams = state.schema ? state.schema.params : undefined;
        const schema = window.SnapBuildTopology.parseRawSegmentsToHouseSchema(rawData, sourceName, keepParams);
        loadSchemaIntoWorkspace(schema, { keepMode: state.mode === 'edit' });
        setStatus(`DWG 原生解析完成：${sourceName}`, 'ok');
      } catch (e) {
        setStatus('DWG 拓扑识别失败：' + e.message, 'error');
      }
    },

    // Ruby 传回叠加天花 DXF 文本
    onCeilingDxfLoaded: function (b64Text, sourceName) {
      try {
        const bin = atob(b64Text);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const text = new TextDecoder('utf-8').decode(bytes);
        mergeCeilingDxfText(text, sourceName);
      } catch (e) {
        setStatus('解码天花 DXF 失败：' + e.message, 'error');
      }
    },

    // Ruby 传回叠加天花 DWG 提取线段 JSON
    onCeilingRawCadLoaded: function (rawJsonStr, sourceName) {
      try {
        const rawData = JSON.parse(rawJsonStr);
        applyMergedCeilingRaw(rawData, sourceName);
      } catch (e) {
        setStatus('天花 DWG 解析失败：' + e.message, 'error');
      }
    },

    // 用户在 SU 中选中了一个已生成的秒筑户型组件 -> 面板自动进入「正在编辑」状态
    onSelectionHouseLoaded: function (schemaJsonStr, componentName, trim, count, target, glazed) {
      try {
        const schema = JSON.parse(schemaJsonStr);
        loadSchemaIntoWorkspace(schema, { mode: 'edit', componentName, trim, count, target, glazed, fitCamera: true, saveCache: false });
        setStatus(`已载入选中组件「${componentName}」，修改后点完成原地更新`, '');
      } catch (e) {
        setStatus('读取组件参数失败：' + e.message, 'error');
      }
    },

    // 用户取消选中秒筑户型组件
    onSelectionCleared: function () {
      if (state.mode === 'edit') {
        state.mode = 'create';
        state.editingComponentName = '';
        updateModeUI();
      }
    },

    // Ruby 推送状态提示
    onStatus: function (msg, kind) {
      setStatus(msg, kind || '');
    }
  };

  // 初始化按钮状态并通知 Ruby 面板已就绪
  refreshSecondaryCadBtn();
  updateModeUI();
  if (inSketchUp()) {
    window.sketchup.ui_ready();
  }
})();
