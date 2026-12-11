/**
 * 秒筑 (SnapBuild) - 前端交互控制层与 SketchUp HtmlDialog 双向通信桥
 */
(function () {
  'use strict';

  const LAST_SCHEMA_KEY = 'snapbuild_last_house_schema_v1';
  const PARAM_KEYS = ['floorHeight', 'doorHeight', 'sillHeight', 'windowHeight', 'ceilingThickness'];

  const state = {
    schema: null,
    mode: 'create', // 'create' | 'edit'
    editingComponentName: '',
    selectedOpeningId: null
  };

  const dom = {
    tabs: document.querySelectorAll('.tab-btn'),
    tabHouse: document.getElementById('tab-house'),
    tabWardrobe: document.getElementById('tab-wardrobe'),
    btnBackHouse: document.getElementById('btn-back-house'),
    btnUpload: document.getElementById('btn-upload'),
    btnSecondaryCad: document.getElementById('btn-secondary-cad'),
    btnLoadSample: document.getElementById('btn-load-sample'),
    fileInput: document.getElementById('file-input'),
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
    btnFlipBay: document.getElementById('btn-flip-bay')
  };

  const preview3d = new window.SnapBuildPreview3D(dom.canvasWrap, {
    onSelectOpening: handleOpeningSelected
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
    dom.metricsBar.textContent = `建筑面积 ${grossArea.toFixed(2)} ㎡ · 套内 ${netArea.toFixed(2)} ㎡（${wCount}墙块 / ${dCount}门 / ${winCount}窗）`;
  }

  function updateModeUI() {
    const hasSchema = !!state.schema;
    dom.emptyState.classList.toggle('hidden', hasSchema);
    dom.btnSubmit.disabled = !hasSchema;

    if (state.mode === 'edit' && hasSchema) {
      dom.editPill.classList.remove('hidden');
      dom.editPillText.textContent = `正在编辑 ${state.editingComponentName || state.schema.sourceName}`;
      dom.btnSubmit.textContent = '完成';
      dom.shortcutTip.textContent = 'Ctrl+Enter 应用参数';
    } else {
      dom.editPill.classList.add('hidden');
      dom.btnSubmit.textContent = '载入';
      dom.shortcutTip.textContent = 'Ctrl+Enter 载入';
    }
    refreshSecondaryCadBtn();
  }

  function loadSchemaIntoWorkspace(schema, options) {
    const opts = options || {};
    state.schema = schema;
    state.selectedOpeningId = null;
    dom.popover.classList.add('hidden');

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

    syncGlobalInputsFromSchema();
    updateMetricsHeader();
    updateModeUI();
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
      dom.popNumSill.value = sill;
      dom.popRngSill.value = sill;
      dom.popNumHeight.value = wh;
      dom.popRngHeight.value = wh;

      if (wtype === 'bay') {
        dom.popoverBayRow.classList.remove('hidden');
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
    preview3d.rebuildGeometry();
  }

  // ---------------- 事件绑定 ----------------
  dom.tabs.forEach(btn => {
    btn.addEventListener('click', () => {
      dom.tabs.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const target = btn.dataset.tab;
      dom.tabHouse.classList.toggle('active', target === 'house');
      dom.tabWardrobe.classList.toggle('active', target === 'wardrobe');
      if (target === 'house') preview3d.resize();
    });
  });

  dom.btnBackHouse.addEventListener('click', () => {
    dom.tabs[0].click();
  });

  // 全局 5 参数滑块与输入框实时联动
  for (const key of PARAM_KEYS) {
    const numEl = document.getElementById('num-' + key);
    const rngEl = document.getElementById('rng-' + key);

    const onChange = (val) => {
      const n = Number(val);
      if (Number.isNaN(n)) return;
      numEl.value = n;
      rngEl.value = n;
      if (state.schema) {
        state.schema.params[key] = n;
        preview3d.rebuildGeometry();
        if (state.selectedOpeningId) handleOpeningSelected(state.selectedOpeningId);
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
      op.override.windowType = wtype;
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
      handleOpeningSelected(op.id);
      preview3d.rebuildGeometry();
    });
  });

  dom.popRngBay.addEventListener('input', e => {
    dom.popNumBay.value = e.target.value;
    applyOpeningOverride('bayDepth', Number(e.target.value));
  });
  dom.popNumBay.addEventListener('change', e => {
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
    dom.popRngSill.value = e.target.value;
    applyOpeningOverride('sill', Number(e.target.value));
  });
  dom.popRngHeight.addEventListener('input', e => {
    dom.popNumHeight.value = e.target.value;
    applyOpeningOverride('height', Number(e.target.value));
  });
  dom.popNumHeight.addEventListener('change', e => {
    dom.popRngHeight.value = e.target.value;
    applyOpeningOverride('height', Number(e.target.value));
  });
  dom.btnResetOpening.addEventListener('click', () => {
    const op = getSelectedOpening();
    if (!op) return;
    op.override = {};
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
    setStatus('正在计算并生成三维构件...', '');
    const payload = JSON.stringify(state.schema);
    if (state.mode === 'edit') {
      window.sketchup.apply_house_update(payload);
    } else {
      window.sketchup.load_house_to_su(payload);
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

    // 用户在 SU 中选中了一个已生成的秒筑户型组件 -> 面板自动进入「正在编辑」状态
    onSelectionHouseLoaded: function (schemaJsonStr, componentName) {
      try {
        const schema = JSON.parse(schemaJsonStr);
        loadSchemaIntoWorkspace(schema, { mode: 'edit', componentName, fitCamera: true });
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
