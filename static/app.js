/* ============================================================================
   CamBench v1.2 — Interactive TwinCAT 3 Electronic Cam Designer Frontend
   ============================================================================ */

const TABLE_COLORS = ["#3b82f6", "#22c55e", "#f59e0b", "#38bdf8", "#a855f7", "#ec4899", "#14b8a6"];
const MAX_HISTORY = 50;

const state = {
  meta: null,
  tables: [],
  activeIdx: 0,
  selectedPointIdx: 0,
  evalById: new Map(),
  layout: "quad",       // "quad" | "dual"
  unitMode: "physical", // "physical" | "geometric"
  hoverX: null,
  viewX: null,          // null | { min, max } for synchronized 4-chart X zoom/pan
  panDrag: null,        // { startClientX, startMin, startMax, pw }
  dragPointIdx: null,
  dragStartMetrics: null,
  dragOriginPx: null,
  dragMoved: false,
  dragPreSnap: null,
  lastHitIdx: -1,
  lastHitTime: 0,
  undoStack: [],
  redoStack: [],
  simRunning: false,
  simX: 0,
  simLastTs: 0,
  simRaf: 0,
  exportKind: "motion_function",
  exportContent: "",
  syncDirHandle: null,
  syncIsLocalhost: false,
  syncFolderPath: "C:\\CamTables",
  syncMode: "motion_function",
  syncSamples: 361,
  syncStatus: "idle",   // "idle" | "synced" | "dirty"
  plotMetrics: {},      // { channel: { padL, padR, padT, padB, pw, ph, xMin, xMax, fullXMin, fullXMax, yMin, yMax } }
};

let evalRaf = 0;

// ---------------------------------------------------------------------------
// DOM Helpers, Formatting & Formal Toast Notifications
// ---------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);

function toast(msg, kind = "ok") {
  const container = $("toastContainer");
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = msg;
  container.appendChild(el);

  // Promote toast container to the top of the browser Top Layer (above open <dialog> modals)
  if (typeof container.showPopover === "function") {
    try {
      if (container.matches(":popover-open")) container.hidePopover();
      container.showPopover();
    } catch {}
  }

  setTimeout(() => {
    el.remove();
    if (container.childElementCount === 0 && typeof container.hidePopover === "function") {
      try {
        if (container.matches(":popover-open")) container.hidePopover();
      } catch {}
    }
  }, 3400);
}

async function apiJson(url, payload = null) {
  const opts = payload
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }
    : { method: "GET" };
  const res = await fetch(url, opts);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function activeTable() {
  return state.tables[state.activeIdx];
}

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function fmtNum(v, dec = 2) {
  if (!Number.isFinite(v)) return "—";
  return Math.abs(v) >= 10000 ? v.toFixed(0) : v.toFixed(dec);
}

function computeNiceTicks(minVal, maxVal, targetCount = 5) {
  const span = maxVal - minVal;
  if (!Number.isFinite(span) || span <= 1e-12) return [minVal];
  const roughStep = span / Math.max(2, targetCount - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const norm = roughStep / mag;
  let step;
  if (norm <= 1.2) step = 1 * mag;
  else if (norm <= 2.2) step = 2 * mag;
  else if (norm <= 3.0) step = 2.5 * mag;
  else if (norm <= 6.0) step = 5 * mag;
  else step = 10 * mag;

  const start = Math.ceil((minVal - 1e-9 * step) / step) * step;
  const ticks = [];
  for (let v = start; v <= maxVal + 1e-9 * step; v += step) {
    const clean = Math.abs(v) < step * 1e-9 ? 0 : Number(v.toPrecision(10));
    ticks.push(clean);
    if (ticks.length > 16) break;
  }
  return ticks.length ? ticks : [minVal, maxVal];
}

function fmtTick(v, span) {
  if (!Number.isFinite(v)) return "—";
  if (Math.abs(v) < 1e-12) return "0";
  const s = Math.abs(span);
  if (s >= 200) return v.toFixed(0);
  if (s >= 20) return v.toFixed(1);
  if (s >= 1) return v.toFixed(2);
  if (s >= 0.05) return v.toFixed(3);
  if (s >= 0.002) return v.toFixed(4);
  return v.toExponential(1);
}

function computeSnapStep(span, fine = false) {
  const s = Math.abs(span) || 1;
  if (fine) {
    const rawFine = s / 4000;
    const mag = Math.pow(10, Math.floor(Math.log10(rawFine)));
    return Math.max(1e-6, mag);
  }
  const target = s / 600;
  const mag = Math.pow(10, Math.floor(Math.log10(target)));
  const norm = target / mag;
  if (norm >= 5) return 5 * mag;
  if (norm >= 2) return 2 * mag;
  return mag;
}

function roundToStep(val, step) {
  if (!step || step <= 0) return val;
  const inv = 1 / step;
  return Math.round(val * inv) / inv;
}

// ---------------------------------------------------------------------------
// Undo / Redo & Sync Dirty-State Tracking
// ---------------------------------------------------------------------------

function setSyncStatus(status) {
  state.syncStatus = status;
  const dot = $("syncStatusDot");
  const btn = $("btnQuickCsvSync");
  dot.classList.remove("synced", "dirty");
  if (status === "synced") {
    dot.classList.add("synced");
    btn.title = "Hedef klasör ile eşit (yeniden eşitlemek için tıklayınız)";
  } else if (status === "dirty") {
    dot.classList.add("dirty");
    btn.title = "Eşitlenmemiş değişiklik mevcut — hedef klasöre eşitlemek için tıklayınız";
  } else {
    btn.title = "Hedef klasöre CSV tablolarını eşitle";
  }
}

function markSyncDirty() {
  if (state.syncStatus === "synced") {
    setSyncStatus("dirty");
  }
}

function captureSnapshot() {
  return {
    tablesJson: JSON.stringify(state.tables),
    activeIdx: state.activeIdx,
    selectedPointIdx: state.selectedPointIdx,
  };
}

function updateUndoRedoButtons() {
  $("btnUndo").disabled = state.undoStack.length === 0;
  $("btnRedo").disabled = state.redoStack.length === 0;
}

function commitSnapshot(prevSnap) {
  if (!prevSnap) return;
  const currJson = JSON.stringify(state.tables);
  if (prevSnap.tablesJson === currJson) return;
  state.undoStack.push(prevSnap);
  if (state.undoStack.length > MAX_HISTORY) state.undoStack.shift();
  state.redoStack = [];
  markSyncDirty();
  updateUndoRedoButtons();
}

function applyHistorySnapshot(snap) {
  state.tables = JSON.parse(snap.tablesJson);
  state.activeIdx = Math.max(0, Math.min(state.tables.length - 1, snap.activeIdx || 0));
  const t = activeTable();
  state.selectedPointIdx = Math.max(0, Math.min((t?.points?.length || 1) - 1, snap.selectedPointIdx || 0));
  state.viewX = null;
  $("btnResetZoom").hidden = true;
  markSyncDirty();
  updateUndoRedoButtons();
  renderSidebarTables();
  syncToolbarFromTable();
  renderPointsTable();
  evaluateAllAndDraw();
}

function undo() {
  if (!state.undoStack.length) return;
  const curr = captureSnapshot();
  const prev = state.undoStack.pop();
  state.redoStack.push(curr);
  applyHistorySnapshot(prev);
}

function redo() {
  if (!state.redoStack.length) return;
  const curr = captureSnapshot();
  const next = state.redoStack.pop();
  state.undoStack.push(curr);
  applyHistorySnapshot(next);
}

// ---------------------------------------------------------------------------
// Duplicate CamTableID Detection & PointType Constraints
// ---------------------------------------------------------------------------

function getDuplicateIds() {
  const counts = new Map();
  for (const tbl of state.tables) {
    const id = Number(tbl.camTableId) || 0;
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  const dups = new Set();
  for (const [id, cnt] of counts.entries()) {
    if (cnt > 1) dups.add(id);
  }
  return dups;
}

function promoteRestOnlyLawsForPoint(tbl, idx) {
  const pt = tbl.points[idx];
  if (!pt || pt.pointType === "MOTIONPOINTTYPE_REST") return false;
  let promoted = false;
  const checkSeg = (segIdx) => {
    if (segIdx < 0 || segIdx >= tbl.points.length - 1) return;
    const sp = tbl.points[segIdx];
    if (sp.functionType === "MOTIONFUNCTYPE_POLYNOM5") {
      sp.functionType = "MOTIONFUNCTYPE_POLYNOM5_MM";
      promoted = true;
    } else if (sp.functionType === "MOTIONFUNCTYPE_POLYNOM3") {
      sp.functionType = pt.pointType === "MOTIONPOINTTYPE_VELOCITY"
        ? "MOTIONFUNCTYPE_POLYNOM3_VV"
        : "MOTIONFUNCTYPE_POLYNOM5_MM";
      promoted = true;
    } else if (sp.functionType === "MOTIONFUNCTYPE_POLYNOM3_VV" && pt.pointType === "MOTIONPOINTTYPE_TURN") {
      sp.functionType = "MOTIONFUNCTYPE_POLYNOM5_MM";
      promoted = true;
    }
  };
  checkSeg(idx - 1);
  checkSeg(idx);
  return promoted;
}

function recomputeAndSyncActiveTable(tbl = activeTable()) {
  if (!tbl) return;
  window.CamEngine.recomputePointDerivatives(tbl);
}

function syncPointsTableNumericValues(tbl = activeTable()) {
  if (!tbl) return;
  const tbody = $("pointsTbody");
  if (!tbody) return;
  const keys = ["masterPos", "slavePos", "slaveVelo", "slaveAcc", "slaveJerk"];
  tbl.points.forEach((pt, rIdx) => {
    const row = tbody.children[rIdx];
    if (!row) return;
    const inputs = row.querySelectorAll("input.cell-num");
    keys.forEach((k, cIdx) => {
      const inp = inputs[cIdx];
      if (!inp || inp === document.activeElement) return;
      const val = Number(pt[k] ?? 0);
      if (String(inp.value) !== String(val)) inp.value = val;
    });
  });
}

// ---------------------------------------------------------------------------
// Initialization
// ---------------------------------------------------------------------------

async function init() {
  const savedTheme = localStorage.getItem("cambench_theme") || "dark";
  if (savedTheme === "light") document.documentElement.setAttribute("data-theme", "light");

  state.meta = {
    product: "CamBench",
    version: "1.2.0",
    functionTypes: window.CamEngine.MOTION_FUNCTION_TYPES,
    pointTypes: window.CamEngine.MOTION_POINT_TYPES,
    templates: window.CamEngine.getTemplates(),
  };

  const firstTpl = state.meta.templates[0];
  state.tables = [cloneTable(firstTpl.table, 1)];
  state.tables[0].visible = false;
  state.activeIdx = 0;

  state.syncIsLocalhost = location.hostname === "127.0.0.1" || location.hostname === "localhost";
  const savedSyncFolder = localStorage.getItem("cambench_sync_folder");
  if (savedSyncFolder) {
    state.syncFolderPath = savedSyncFolder;
    $("inpSyncFolder").value = savedSyncFolder;
    $("inpWebSyncFolder").value = savedSyncFolder;
  }
  const savedSyncMode = localStorage.getItem("cambench_sync_mode");
  if (savedSyncMode === "equidistant" || savedSyncMode === "motion_function") state.syncMode = savedSyncMode;
  const savedSyncSamples = parseInt(localStorage.getItem("cambench_sync_samples") || "361", 10);
  if (Number.isFinite(savedSyncSamples) && savedSyncSamples >= 16) state.syncSamples = savedSyncSamples;

  bindEvents();
  renderTemplates();

  let loadedFromFolder = false;
  if (state.syncIsLocalhost) {
    loadedFromFolder = await loadFromDesktopFolder(true);
    if (!loadedFromFolder && localStorage.getItem("cambench_sync_configured") === "1") {
      localStorage.removeItem("cambench_sync_configured");
    }
    setInterval(() => {
      fetch("/api/heartbeat", { method: "POST", body: "{}" }).catch(() => {});
    }, 4000);
  }

  if (!loadedFromFolder) {
    renderSidebarTables();
    syncToolbarFromTable();
    renderPointsTable();
    evaluateAllAndDraw();
  }
  updateUndoRedoButtons();
}

function uniqueTableName(baseName) {
  const existing = new Set(state.tables.map((t) => (t.name || "").toLowerCase()));
  if (!existing.has(baseName.toLowerCase())) return baseName;
  let n = 2;
  while (existing.has(`${baseName}_${n}`.toLowerCase())) n++;
  return `${baseName}_${n}`;
}

function nextUniqueTableId() {
  const used = new Set(state.tables.map((t) => Number(t.camTableId) || 0));
  for (let id = 1; id <= 255; id++) {
    if (!used.has(id)) return id;
  }
  return 1;
}

function cloneTable(tpl, newId) {
  const t = JSON.parse(JSON.stringify(tpl));
  t.uid = "t_" + Math.random().toString(36).slice(2, 9);
  t.camTableId = Math.max(1, Math.min(255, Number(newId) || 1));
  t.name = uniqueTableName(t.name || `CamTable${t.camTableId}`);
  t.visible = false;
  t.color = t.color || TABLE_COLORS[(t.camTableId - 1) % TABLE_COLORS.length];
  window.CamEngine.recomputePointDerivatives(t);
  return t;
}

// ---------------------------------------------------------------------------
// Sidebar: Cam Tables & Templates
// ---------------------------------------------------------------------------

function renderSidebarTables() {
  const list = $("tableList");
  list.innerHTML = "";
  const dupIds = getDuplicateIds();

  state.tables.forEach((tbl, idx) => {
    const row = document.createElement("div");
    row.className = "nav-item" + (idx === state.activeIdx ? " active" : "");
    row.onclick = () => selectTable(idx);

    const swatch = document.createElement("span");
    swatch.className = "tbl-swatch";
    swatch.style.background = tbl.color || TABLE_COLORS[idx % TABLE_COLORS.length];

    const title = document.createElement("span");
    title.className = "nav-title";
    title.textContent = tbl.name || `Cam${tbl.camTableId}`;

    const isDup = dupIds.has(Number(tbl.camTableId));
    const meta = document.createElement("span");
    meta.className = "nav-meta" + (isDup ? " dup" : "");
    meta.textContent = isDup ? `ID:${tbl.camTableId}!` : `ID:${tbl.camTableId}`;
    if (isDup) meta.title = "Çakışan CamTableID — her tablonun ID değeri benzersiz olmalıdır";

    const acts = document.createElement("span");
    acts.className = "tbl-actions";

    // Overlay visibility toggle
    const eyeBtn = document.createElement("button");
    eyeBtn.type = "button";
    eyeBtn.className = "mini-act" + (tbl.visible ? " on" : "");
    eyeBtn.title = tbl.visible ? "Karşılaştırma katmanını gizle" : "Karşılaştırma katmanı olarak göster";
    eyeBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 16 16" fill="none"><path d="M1.5 8C3 4.8 5.3 3.5 8 3.5C10.7 3.5 13 4.8 14.5 8C13 11.2 10.7 12.5 8 12.5C5.3 12.5 3 11.2 1.5 8Z" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="8" r="2" fill="currentColor"/></svg>`;
    eyeBtn.onclick = (e) => {
      e.stopPropagation();
      tbl.visible = !tbl.visible;
      renderSidebarTables();
      drawAllCharts();
    };
    acts.appendChild(eyeBtn);

    // Duplicate table button
    const dupBtn = document.createElement("button");
    dupBtn.type = "button";
    dupBtn.className = "mini-act";
    dupBtn.title = "Tabloyu çoğalt";
    dupBtn.innerHTML = `<svg width="11" height="11" viewBox="0 0 16 16" fill="none"><rect x="5.5" y="5.5" width="8" height="8" rx="1.2" stroke="currentColor" stroke-width="1.3"/><path d="M10.5 3.5H3.7C3 3.5 2.5 4 2.5 4.7V11.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`;
    dupBtn.onclick = (e) => {
      e.stopPropagation();
      const prev = captureSnapshot();
      const nextId = nextUniqueTableId();
      const copy = cloneTable(tbl, nextId);
      copy.color = TABLE_COLORS[(nextId - 1) % TABLE_COLORS.length];
      state.tables.push(copy);
      commitSnapshot(prev);
      selectTable(state.tables.length - 1);
      toast(`Tablo çoğaltıldı: ${copy.name} (ID ${nextId})`);
    };
    acts.appendChild(dupBtn);

    if (state.tables.length > 1) {
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "mini-act del";
      delBtn.title = "Tabloyu sil";
      delBtn.innerHTML = `&times;`;
      delBtn.onclick = (e) => {
        e.stopPropagation();
        const prev = captureSnapshot();
        const removed = state.tables[idx];
        state.tables.splice(idx, 1);
        if (removed) state.evalById.delete(removed.uid);
        if (idx < state.activeIdx) state.activeIdx--;
        if (state.activeIdx >= state.tables.length) state.activeIdx = state.tables.length - 1;
        state.selectedPointIdx = 0;
        commitSnapshot(prev);
        renderSidebarTables();
        syncToolbarFromTable();
        renderPointsTable();
        evaluateAllAndDraw();
      };
      acts.appendChild(delBtn);
    }

    row.append(swatch, title, meta, acts);
    list.appendChild(row);
  });
}

function renderTemplates() {
  const list = $("templateList");
  list.innerHTML = "";
  for (const tpl of state.meta.templates) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "nav-item";
    btn.title = tpl.description;
    btn.innerHTML = `<span class="tbl-swatch" style="background:${tpl.table.color}"></span><span class="nav-title">${tpl.title}</span>`;
    btn.onclick = () => {
      const prev = captureSnapshot();
      const nextId = nextUniqueTableId();
      const t = cloneTable(tpl.table, nextId);
      t.color = TABLE_COLORS[(nextId - 1) % TABLE_COLORS.length];
      state.tables.push(t);
      commitSnapshot(prev);
      selectTable(state.tables.length - 1);
      toast(`Şablon eklendi: ${tpl.title} (ID ${nextId})`);
    };
    list.appendChild(btn);
  }
}

function openMobileSidebar() {
  $("sidebar").classList.add("open");
  $("sidebarBackdrop").hidden = false;
}

function closeMobileSidebar() {
  $("sidebar").classList.remove("open");
  $("sidebarBackdrop").hidden = true;
}

function selectTable(idx) {
  state.activeIdx = idx;
  state.selectedPointIdx = 0;
  state.viewX = null;
  $("btnResetZoom").hidden = true;
  closeMobileSidebar();
  if (state.simRunning) {
    const t = activeTable();
    state.simX = t?.points?.[0]?.masterPos || 0;
  }
  renderSidebarTables();
  syncToolbarFromTable();
  renderPointsTable();
  evaluateAllAndDraw();
}

function addNewTable() {
  const prev = captureSnapshot();
  const nextId = nextUniqueTableId();
  const tbl = {
    uid: "t_" + Math.random().toString(36).slice(2, 9),
    name: uniqueTableName(`CamTable${nextId}`),
    camTableId: nextId,
    periodic: true,
    masterUnit: "°",
    slaveUnit: "mm",
    masterVelo: 360.0,
    veloLimit: 0,
    accLimit: 0,
    jerkLimit: 0,
    visible: false,
    color: TABLE_COLORS[(nextId - 1) % TABLE_COLORS.length],
    points: [
      { masterPos: 0, slavePos: 0, slaveVelo: 0, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM5_MM", pointType: "MOTIONPOINTTYPE_REST" },
      { masterPos: 180, slavePos: 100, slaveVelo: 0, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM5_MM", pointType: "MOTIONPOINTTYPE_REST" },
      { masterPos: 360, slavePos: 0, slaveVelo: 0, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM1", pointType: "MOTIONPOINTTYPE_REST" },
    ],
  };
  state.tables.push(tbl);
  commitSnapshot(prev);
  selectTable(state.tables.length - 1);
  toast(`Yeni cam tablosu oluşturuldu (ID ${nextId})`);
}

// ---------------------------------------------------------------------------
// Top Toolbar Sync
// ---------------------------------------------------------------------------

function syncToolbarFromTable() {
  const t = activeTable();
  const dupIds = getDuplicateIds();
  $("inpTableName").value = t.name || "";
  $("inpTableId").value = t.camTableId || 1;
  $("inpTableId").classList.toggle("invalid", dupIds.has(Number(t.camTableId)));
  $("chkPeriodic").checked = !!t.periodic;
  $("inpMasterVelo").value = t.masterVelo ?? 360;
  $("selMasterUnit").value = t.masterUnit || "°";
  $("selSlaveUnit").value = t.slaveUnit || "mm";
  $("inpVeloLimit").value = t.veloLimit ?? 0;
  $("inpAccLimit").value = t.accLimit ?? 0;
  $("inpJerkLimit").value = t.jerkLimit ?? 0;
}

function onToolbarChange() {
  const t = activeTable();
  t.name = $("inpTableName").value.trim() || `Cam${t.camTableId}`;
  t.camTableId = Math.max(1, Math.min(255, parseInt($("inpTableId").value, 10) || 1));
  t.periodic = $("chkPeriodic").checked;
  t.masterVelo = Math.max(0.001, parseFloat($("inpMasterVelo").value) || 360);
  t.masterUnit = $("selMasterUnit").value;
  t.slaveUnit = $("selSlaveUnit").value;
  t.veloLimit = Math.max(0, parseFloat($("inpVeloLimit").value) || 0);
  t.accLimit = Math.max(0, parseFloat($("inpAccLimit").value) || 0);
  t.jerkLimit = Math.max(0, parseFloat($("inpJerkLimit").value) || 0);

  const dupIds = getDuplicateIds();
  $("inpTableId").classList.toggle("invalid", dupIds.has(Number(t.camTableId)));
  markSyncDirty();
  renderSidebarTables();
  scheduleEval();
}

// ---------------------------------------------------------------------------
// Points Table Editor (with PointType Rules, Smart Locking & Auto-Sort)
// ---------------------------------------------------------------------------

function sortActiveTablePointsKeeping(targetPt) {
  const t = activeTable();
  let changed = false;
  for (let i = 0; i < t.points.length - 1; i++) {
    if (t.points[i + 1].masterPos < t.points[i].masterPos) {
      changed = true;
      break;
    }
  }
  if (changed) {
    t.points.sort((a, b) => a.masterPos - b.masterPos);
    if (targetPt) {
      const newIdx = t.points.indexOf(targetPt);
      if (newIdx >= 0) state.selectedPointIdx = newIdx;
    }
  }
  return changed;
}

function renderPointsTable() {
  const t = activeTable();
  const tbody = $("pointsTbody");
  tbody.innerHTML = "";
  $("pointCountSub").textContent = `${t.points.length} nokta`;

  const ftDefs = state.meta.functionTypes;
  const ptDefs = state.meta.pointTypes;

  t.points.forEach((pt, idx) => {
    const tr = document.createElement("tr");
    if (idx === state.selectedPointIdx) tr.className = "selected";
    tr.onclick = () => {
      state.selectedPointIdx = idx;
      tbody.querySelectorAll("tr").forEach((r, i) => r.classList.toggle("selected", i === idx));
      drawAllCharts();
    };

    const isLast = idx === t.points.length - 1;
    const prevFt = idx > 0 ? ftDefs[t.points[idx - 1].functionType] : null;
    const currFt = !isLast ? ftDefs[pt.functionType] : null;
    const usesVelo = Boolean((prevFt && prevFt.uses_velo) || (currFt && currFt.uses_velo));
    const usesAcc = Boolean((prevFt && prevFt.uses_acc) || (currFt && currFt.uses_acc));
    const usesJerk = Boolean((prevFt && prevFt.uses_jerk) || (currFt && currFt.uses_jerk));

    const ptKind = pt.pointType || "MOTIONPOINTTYPE_MOTION";
    const canEditVelo = usesVelo && ptKind !== "MOTIONPOINTTYPE_REST" && ptKind !== "MOTIONPOINTTYPE_TURN";
    const canEditAcc = usesAcc && (ptKind === "MOTIONPOINTTYPE_MOTION" || ptKind === "MOTIONPOINTTYPE_TURN");
    const canEditJerk = usesJerk && (ptKind === "MOTIONPOINTTYPE_MOTION" || ptKind === "MOTIONPOINTTYPE_TURN");

    // #
    const tdIdx = document.createElement("td");
    tdIdx.className = "cell-idx";
    tdIdx.textContent = String(idx + 1);
    tr.appendChild(tdIdx);

    const numFields = [
      { key: "masterPos", step: "1", editable: true, reason: "" },
      { key: "slavePos", step: "1", editable: true, reason: "" },
      {
        key: "slaveVelo",
        step: "0.1",
        editable: canEditVelo,
        reason: !usesVelo
          ? "Seçili hareket kanunu sınır hız (Y') parametresi kullanmaz"
          : "Rest / Turn nokta tipinde hız değeri 0 olarak sabitlenir",
      },
      {
        key: "slaveAcc",
        step: "0.01",
        editable: canEditAcc,
        reason: !usesAcc
          ? "Seçili hareket kanunu sınır ivme (Y'') parametresi kullanmaz"
          : "Rest / Velocity nokta tipinde ivme değeri 0 olarak sabitlenir",
      },
      {
        key: "slaveJerk",
        step: "0.001",
        editable: canEditJerk,
        reason: !usesJerk
          ? "Yalnızca Polynom 7 hareket kanunu sınır jerk (Y''') parametresi kullanır"
          : "Rest / Velocity nokta tipinde jerk değeri 0 olarak sabitlenir",
      },
    ];

    for (const nf of numFields) {
      const td = document.createElement("td");
      const inp = document.createElement("input");
      inp.type = "number";
      inp.step = nf.step;
      const isDeriv = nf.key === "slaveVelo" || nf.key === "slaveAcc" || nf.key === "slaveJerk";
      const usedByLaw =
        (nf.key === "slaveVelo" && usesVelo) ||
        (nf.key === "slaveAcc" && usesAcc) ||
        (nf.key === "slaveJerk" && usesJerk);
      inp.className = `cell-num ${isDeriv ? (nf.editable ? "active-bc" : "unused-bc") : ""}`;
      inp.value = isDeriv && !usedByLaw ? 0 : Number(pt[nf.key] ?? 0);
      inp.disabled = !nf.editable;
      if (!nf.editable && nf.reason) inp.title = nf.reason;

      let preEditSnap = null;
      inp.onfocus = () => {
        preEditSnap = captureSnapshot();
        state.selectedPointIdx = idx;
        tbody.querySelectorAll("tr").forEach((r, i) => r.classList.toggle("selected", i === idx));
        drawAllCharts();
      };
      inp.oninput = () => {
        if (inp.value.trim() === "") {
          if (nf.key === "slaveVelo") pt.customVelo = false;
          if (nf.key === "slaveAcc") pt.customAcc = false;
          return;
        }
        const val = parseFloat(inp.value);
        if (Number.isFinite(val)) {
          pt[nf.key] = val;
          if (nf.key === "slaveVelo") pt.customVelo = true;
          if (nf.key === "slaveAcc") pt.customAcc = true;
          if (nf.key === "masterPos" || nf.key === "slavePos" || nf.key === "slaveVelo" || nf.key === "slaveAcc") {
            recomputeAndSyncActiveTable(t);
            syncPointsTableNumericValues(t);
          }
          markSyncDirty();
          scheduleEval();
        }
      };
      inp.onkeydown = (ev) => {
        if (ev.key === "Enter") inp.blur();
      };
      inp.onblur = () => {
        const clearedAuto = inp.value.trim() === "" && (nf.key === "slaveVelo" || nf.key === "slaveAcc");
        const reordered = nf.key === "masterPos" ? sortActiveTablePointsKeeping(pt) : false;
        if (clearedAuto || reordered) {
          recomputeAndSyncActiveTable(t);
        }
        commitSnapshot(preEditSnap);
        preEditSnap = null;
        if (clearedAuto || reordered) {
          renderPointsTable();
          evaluateAllAndDraw();
        }
      };

      td.appendChild(inp);
      tr.appendChild(td);
    }

    // FunctionType select
    const tdFt = document.createElement("td");
    const selFt = document.createElement("select");
    selFt.className = "cell-sel";
    for (const [k, info] of Object.entries(ftDefs)) {
      const opt = document.createElement("option");
      opt.value = k;
      opt.textContent = info.label;
      if (pt.functionType === k) opt.selected = true;
      selFt.appendChild(opt);
    }
    if (isLast) {
      selFt.disabled = true;
      selFt.title = "Son nokta bitiş sınırıdır; hareket kanunu bir önceki noktadan tanımlanır";
    }
    selFt.onchange = () => {
      const prev = captureSnapshot();
      pt.functionType = selFt.value;
      recomputeAndSyncActiveTable(t);
      commitSnapshot(prev);
      renderPointsTable();
      scheduleEval();
    };
    tdFt.appendChild(selFt);
    tr.appendChild(tdFt);

    // PointType select
    const tdPt = document.createElement("td");
    const selPt = document.createElement("select");
    selPt.className = "cell-sel";
    for (const [k, info] of Object.entries(ptDefs)) {
      const opt = document.createElement("option");
      opt.value = k;
      opt.textContent = info.label;
      if (pt.pointType === k) opt.selected = true;
      selPt.appendChild(opt);
    }
    selPt.onchange = () => {
      const prev = captureSnapshot();
      pt.pointType = selPt.value;
      pt.customVelo = false;
      pt.customAcc = false;
      const promoted = promoteRestOnlyLawsForPoint(t, idx);
      recomputeAndSyncActiveTable(t);
      commitSnapshot(prev);
      renderPointsTable();
      evaluateAllAndDraw();
      if (promoted) {
        toast("Hareket kanunu seçili nokta tipine göre Motion-Motion olarak güncellendi.");
      } else if (pt.pointType !== "MOTIONPOINTTYPE_REST") {
        const ftDefsLocal = state.meta.functionTypes;
        const pPrev = idx > 0 ? ftDefsLocal[t.points[idx - 1].functionType] : null;
        const pCurr = idx < t.points.length - 1 ? ftDefsLocal[pt.functionType] : null;
        const anyBoundaryAware = Boolean(
          (pPrev && (pPrev.uses_velo || pPrev.uses_acc)) ||
          (pCurr && (pCurr.uses_velo || pCurr.uses_acc))
        );
        if (!anyBoundaryAware) {
          toast("Bitişik sabit VDI/Spline kanunları sınır hız/ivme kullanmaz; etki için Polynom 5 (Motion-Motion) seçiniz.");
        }
      }
    };
    tdPt.appendChild(selPt);
    tr.appendChild(tdPt);

    // Quick row delete
    const tdDel = document.createElement("td");
    const btnDel = document.createElement("button");
    btnDel.type = "button";
    btnDel.className = "mini-act del";
    btnDel.title = "Noktayı sil";
    btnDel.innerHTML = "&times;";
    btnDel.disabled = t.points.length <= 2;
    btnDel.onclick = (e) => {
      e.stopPropagation();
      if (t.points.length <= 2) return;
      const prev = captureSnapshot();
      t.points.splice(idx, 1);
      state.selectedPointIdx = Math.min(state.selectedPointIdx, t.points.length - 1);
      recomputeAndSyncActiveTable(t);
      commitSnapshot(prev);
      renderPointsTable();
      evaluateAllAndDraw();
    };
    tdDel.appendChild(btnDel);
    tr.appendChild(tdDel);

    tbody.appendChild(tr);
  });
}

// ---------------------------------------------------------------------------
// Evaluation & KPI Strip Update
// ---------------------------------------------------------------------------

function scheduleEval() {
  if (evalRaf) return;
  evalRaf = requestAnimationFrame(() => {
    evalRaf = 0;
    evaluateAllAndDraw();
  });
}

function evaluateAllAndDraw() {
  try {
    state.evalById.clear();
    for (const tbl of state.tables) {
      state.evalById.set(tbl.uid, window.CamEngine.evaluateCamTable(tbl, 361));
    }
    updateKpis();
    drawAllCharts();
  } catch (err) {
    toast(err.message, "err");
  }
}

function updateKpis() {
  const t = activeTable();
  const ev = state.evalById.get(t.uid);
  const banner = $("continuityBanner");
  const dupIds = getDuplicateIds();

  if (!ev || !ev.ok) {
    $("kpiStroke").textContent = "—";
    $("kpiVelo").textContent = "—";
    $("kpiAcc").textContent = "—";
    $("kpiRmsAcc").textContent = "—";
    $("kpiJerk").textContent = "—";
    $("kpiContinuity").textContent = "HATA";
    $("kpiContinuity").className = "kpi-badge warn";
    banner.hidden = false;
    banner.textContent = (ev && ev.error) || "Geçersiz nokta tanımı";
    return;
  }

  const k = ev.kpi;
  const su = t.slaveUnit || "mm";
  $("kpiStroke").textContent = `${fmtNum(k.stroke, 2)} ${su}`;

  const elV = $("kpiVelo");
  elV.textContent = `${fmtNum(k.peakVelo, 1)} ${su}/s`;
  elV.classList.toggle("warn", k.veloExceeded);

  const elA = $("kpiAcc");
  elA.textContent = `${fmtNum(k.peakAcc, 0)} ${su}/s²`;
  elA.classList.toggle("warn", k.accExceeded);

  $("kpiRmsAcc").textContent = `${fmtNum(k.rmsAcc, 0)} ${su}/s²`;

  const elJ = $("kpiJerk");
  elJ.textContent = `${fmtNum(k.peakJerk, 0)} ${su}/s³`;
  elJ.classList.toggle("warn", k.jerkExceeded);

  const badge = $("kpiContinuity");
  if (dupIds.size > 0) {
    badge.textContent = "ÇAKIŞAN ID ⚠";
    badge.className = "kpi-badge warn";
    banner.hidden = false;
    banner.textContent = `Çakışan CamTableID (${Array.from(dupIds).join(", ")}): Her tablonun 1..255 arasında benzersiz ID değeri olmalıdır.`;
    return;
  }

  if (k.c0 && k.c1 && k.c2) {
    badge.textContent = "C0 / C1 / C2 OK";
    badge.className = "kpi-badge";
    banner.hidden = true;
  } else {
    const lvls = [k.c0 ? "C0" : null, k.c1 ? "C1" : null, k.c2 ? "C2" : null].filter(Boolean).join("/");
    badge.textContent = `${lvls || "Süreksiz"} ⚠`;
    badge.className = "kpi-badge warn";
    banner.hidden = false;
    banner.textContent = ev.continuityIssues.length
      ? ev.continuityIssues[0].message
      : "Süreklilik uyarısı";
  }
}

// ---------------------------------------------------------------------------
// 4-Channel Synchronized HiDPI Canvas Renderer (with Zoom/Pan & Issue Halos)
// ---------------------------------------------------------------------------

const CHANNELS = [
  { key: "s", geomKey: "s", colorVar: "--accent", limitKey: null },
  { key: "v", geomKey: "vg", colorVar: "--green", limitKey: "veloLimit" },
  { key: "a", geomKey: "ag", colorVar: "--amber", limitKey: "accLimit" },
  { key: "j", geomKey: "jg", colorVar: "--cyan", limitKey: "jerkLimit" },
];

function drawAllCharts() {
  for (const ch of CHANNELS) {
    drawChannel(ch);
  }
}

function drawChannel(ch) {
  const canvas = $(`canvas-${ch.key}`);
  if (!canvas || canvas.offsetParent === null) return;
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 20 || rect.height < 20) return;

  const dpr = window.devicePixelRatio || 1;
  const cw = Math.round(rect.width * dpr);
  const chH = Math.round(rect.height * dpr);
  if (canvas.width !== cw || canvas.height !== chH) {
    canvas.width = cw;
    canvas.height = chH;
  }

  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = rect.width;
  const H = rect.height;
  ctx.clearRect(0, 0, W, H);

  const act = activeTable();
  if (!act) return;
  const actEv = state.evalById.get(act.uid);
  const dataKey = state.unitMode === "geometric" ? ch.geomKey : ch.key;

  const visibleEntries = [];
  state.tables.forEach((tbl, idx) => {
    const ev = state.evalById.get(tbl.uid);
    if (!ev || !ev.ok) return;
    if (idx === state.activeIdx || tbl.visible) {
      visibleEntries.push({ tbl, ev, isActive: idx === state.activeIdx });
    }
  });

  let fullXMin = Infinity, fullXMax = -Infinity;
  for (const { ev } of visibleEntries) {
    const xs = ev.curves.x;
    if (xs.length) {
      if (xs[0] < fullXMin) fullXMin = xs[0];
      if (xs[xs.length - 1] > fullXMax) fullXMax = xs[xs.length - 1];
    }
  }
  if (!Number.isFinite(fullXMin)) {
    for (const p of act.points) {
      if (p.masterPos < fullXMin) fullXMin = p.masterPos;
      if (p.masterPos > fullXMax) fullXMax = p.masterPos;
    }
  }
  if (!Number.isFinite(fullXMin) || fullXMax <= fullXMin) {
    fullXMin = 0;
    fullXMax = 360;
  }

  let xMin = state.viewX ? state.viewX.min : fullXMin;
  let xMax = state.viewX ? state.viewX.max : fullXMax;
  let yMin = Infinity, yMax = -Infinity;

  if (ch.key === "s" && state.dragPointIdx !== null && state.dragStartMetrics) {
    xMin = state.dragStartMetrics.xMin;
    xMax = state.dragStartMetrics.xMax;
    yMin = state.dragStartMetrics.yMin;
    yMax = state.dragStartMetrics.yMax;
  } else {
    for (const { ev } of visibleEntries) {
      const xs = ev.curves.x;
      const ys = ev.curves[dataKey];
      for (let i = 0; i < xs.length; i++) {
        if (xs[i] < xMin - 1e-9 || xs[i] > xMax + 1e-9) continue;
        if (ys[i] < yMin) yMin = ys[i];
        if (ys[i] > yMax) yMax = ys[i];
      }
    }
    if (!Number.isFinite(yMin)) {
      for (const p of act.points) {
        if (p.slavePos < yMin) yMin = p.slavePos;
        if (p.slavePos > yMax) yMax = p.slavePos;
      }
    }

    const lim = state.unitMode === "physical" && ch.limitKey ? Number(act[ch.limitKey] || 0) : 0;
    if (lim > 0) {
      yMax = Math.max(yMax, lim * 1.08);
      yMin = Math.min(yMin, -lim * 1.08);
    }

    // Include Y = 0 by default whenever it is within 1.5x of the curve's own span
    if (Number.isFinite(yMin) && Number.isFinite(yMax)) {
      const rawSpan = Math.abs(yMax - yMin);
      const zeroThreshold = rawSpan > 1e-6 ? rawSpan * 1.5 : 1.0;
      if (yMin > 0 && yMin <= zeroThreshold) yMin = 0;
      if (yMax < 0 && -yMax <= zeroThreshold) yMax = 0;
    }

    if (!Number.isFinite(yMin) || Math.abs(yMax - yMin) < 1e-6) {
      yMin = (Number.isFinite(yMin) ? yMin : 0) - 1;
      yMax = (Number.isFinite(yMax) ? yMax : 0) + 1;
    } else {
      const padY = (yMax - yMin) * 0.12;
      yMin -= padY;
      yMax += padY;
    }
  }
  const lim = state.unitMode === "physical" && ch.limitKey ? Number(act[ch.limitKey] || 0) : 0;

  const padL = 62, padR = 16, padT = 10, padB = 24;
  const pw = W - padL - padR;
  const ph = H - padT - padB;
  const mapX = (x) => padL + ((x - xMin) / (xMax - xMin)) * pw;
  const mapY = (y) => padT + (1 - (y - yMin) / (yMax - yMin)) * ph;

  state.plotMetrics[ch.key] = { padL, padR, padT, padB, pw, ph, xMin, xMax, fullXMin, fullXMax, yMin, yMax };

  // Grid & axes
  const gridCol = cssVar("--grid-line");
  const axisCol = cssVar("--grid-axis");
  const txtCol = cssVar("--text-muted");
  ctx.font = '10.5px "Cascadia Code", Consolas, monospace';

  const ySpan = yMax - yMin;
  const yTicksArr = computeNiceTicks(yMin, yMax, 5);
  ctx.lineWidth = 1;
  for (const val of yTicksArr) {
    const py = mapY(val);
    const isZero = Math.abs(val) < 1e-12;
    ctx.strokeStyle = isZero ? axisCol : gridCol;
    ctx.beginPath();
    ctx.moveTo(padL, py);
    ctx.lineTo(W - padR, py);
    ctx.stroke();

    ctx.fillStyle = isZero ? cssVar("--text-secondary") : txtCol;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(isZero ? "0" : fmtTick(val, ySpan), padL - 6, py);
  }

  if (yMin < 0 && yMax > 0 && !yTicksArr.some((v) => Math.abs(v) < 1e-12)) {
    const py0 = mapY(0);
    ctx.strokeStyle = axisCol;
    ctx.beginPath();
    ctx.moveTo(padL, py0);
    ctx.lineTo(W - padR, py0);
    ctx.stroke();
  }

  const xTicks = pw < 340 ? 4 : 6;
  const xSpan = xMax - xMin;
  const mUnit = act.masterUnit || "°";
  for (let i = 0; i <= xTicks; i++) {
    const val = xMin + (xSpan * i) / xTicks;
    const px = mapX(val);
    ctx.strokeStyle = gridCol;
    ctx.beginPath();
    ctx.moveTo(px, padT);
    ctx.lineTo(px, H - padB);
    ctx.stroke();

    ctx.fillStyle = txtCol;
    ctx.textAlign = i === xTicks ? "right" : i === 0 ? "left" : "center";
    ctx.textBaseline = "top";
    const lbl = fmtTick(val, xSpan) + (i === xTicks ? (mUnit === "°" ? "°" : ` ${mUnit}`) : "");
    ctx.fillText(lbl, px, H - padB + 5);
  }

  // Clip plot region so zoomed curves stay strictly inside frame
  ctx.save();
  ctx.beginPath();
  ctx.rect(padL, padT, pw, ph);
  ctx.clip();

  // Limit dashed lines
  if (lim > 0) {
    const red = cssVar("--red");
    ctx.save();
    ctx.strokeStyle = red;
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.2;
    for (const lv of [lim, -lim]) {
      const py = mapY(lv);
      if (py >= padT && py <= H - padB) {
        ctx.beginPath();
        ctx.moveTo(padL, py);
        ctx.lineTo(W - padR, py);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // Curves (overlays first, active on top)
  const sorted = visibleEntries.sort((a, b) => Number(a.isActive) - Number(b.isActive));
  for (const { tbl, ev, isActive } of sorted) {
    const xs = ev.curves.x;
    const ys = ev.curves[dataKey];
    ctx.save();
    ctx.strokeStyle = isActive ? cssVar(ch.colorVar) : tbl.color || "#64748b";
    ctx.globalAlpha = isActive ? 1.0 : 0.38;
    ctx.lineWidth = isActive ? 2.0 : 1.3;
    ctx.beginPath();
    for (let i = 0; i < xs.length; i++) {
      const px = mapX(xs[i]);
      const py = mapY(ys[i]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.restore();
  }

  // Discontinuity warning halos + draggable control points on Position ('s') chart
  if (ch.key === "s") {
    const issuePointSet = new Set();
    if (actEv && actEv.ok && Array.isArray(actEv.continuityIssues)) {
      for (const iss of actEv.continuityIssues) {
        issuePointSet.add(iss.pointIndex - 1);
        if (String(iss.level).includes("Periodic")) {
          issuePointSet.add(0);
          issuePointSet.add(act.points.length - 1);
        }
      }
    }

    act.points.forEach((pt, idx) => {
      const px = mapX(pt.masterPos);
      const py = mapY(pt.slavePos);
      if (px < padL - 12 || px > padL + pw + 12) return;

      if (issuePointSet.has(idx)) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(px, py, 10, 0, Math.PI * 2);
        ctx.strokeStyle = cssVar("--amber");
        ctx.lineWidth = 1.8;
        ctx.setLineDash([3, 2]);
        ctx.stroke();
        ctx.restore();
      }

      const isSel = idx === state.selectedPointIdx;
      ctx.beginPath();
      ctx.arc(px, py, isSel ? 6 : 4.5, 0, Math.PI * 2);
      ctx.fillStyle = isSel ? cssVar("--cyan") : cssVar("--bg-panel");
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = issuePointSet.has(idx) ? cssVar("--amber") : isSel ? "#ffffff" : cssVar("--accent");
      ctx.stroke();
    });
  } else if ((ch.key === "v" || ch.key === "a") && actEv && actEv.ok && actEv.continuityIssues.length) {
    // Subtle vertical discontinuity guide on Velocity / Acceleration channel
    const targetPrefix = ch.key === "v" ? "C1" : "C2";
    const drawnX = new Set();
    for (const iss of actEv.continuityIssues) {
      if (!String(iss.level).startsWith(targetPrefix)) continue;
      if (drawnX.has(iss.masterPos)) continue;
      drawnX.add(iss.masterPos);
      const px = mapX(iss.masterPos);
      ctx.save();
      ctx.strokeStyle = cssVar("--amber");
      ctx.globalAlpha = 0.55;
      ctx.setLineDash([2, 3]);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, H - padB);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Synchronized crosshair / simulation cursor & numeric readout
  const readoutEl = $(`readout-${ch.key}`);
  if (state.hoverX !== null && state.hoverX >= xMin && state.hoverX <= xMax && actEv && actEv.ok) {
    const px = mapX(state.hoverX);
    ctx.save();
    ctx.strokeStyle = state.simRunning ? cssVar("--green") : cssVar("--text-muted");
    if (!state.simRunning) ctx.setLineDash([3, 3]);
    ctx.lineWidth = state.simRunning ? 1.4 : 1;
    ctx.beginPath();
    ctx.moveTo(px, padT);
    ctx.lineTo(px, H - padB);
    ctx.stroke();
    ctx.restore();

    const xs = actEv.curves.x;
    const ys = actEv.curves[dataKey];
    const ax0 = xs[0];
    const ax1 = xs[xs.length - 1];
    if (state.hoverX >= ax0 && state.hoverX <= ax1 && ax1 > ax0) {
      const frac = (state.hoverX - ax0) / (ax1 - ax0);
      const rawIdx = frac * (xs.length - 1);
      const i0 = Math.max(0, Math.min(xs.length - 1, Math.floor(rawIdx)));
      const i1 = Math.min(xs.length - 1, i0 + 1);
      const alpha = rawIdx - i0;
      const valY = ys[i0] * (1 - alpha) + ys[i1] * alpha;

      ctx.beginPath();
      ctx.arc(px, mapY(valY), state.simRunning ? 4.5 : 3.5, 0, Math.PI * 2);
      ctx.fillStyle = cssVar(ch.colorVar);
      ctx.fill();
      if (state.simRunning) {
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();
      }

      const mu = act.masterUnit || "°";
      const su = act.slaveUnit || "mm";
      const yUnit =
        state.unitMode === "geometric"
          ? ch.key === "s" ? su : ch.key === "v" ? `${su}/${mu}` : ch.key === "a" ? `${su}/${mu}²` : `${su}/${mu}³`
          : ch.key === "s" ? su : ch.key === "v" ? `${su}/s` : ch.key === "a" ? `${su}/s²` : `${su}/s³`;
      readoutEl.textContent = `Master=${fmtTick(state.hoverX, xSpan)}${mu}  Slave=${fmtTick(valY, ySpan)} ${yUnit}`;
    } else {
      readoutEl.textContent = `Master=${fmtTick(state.hoverX, xSpan)}${act.masterUnit || "°"}`;
    }
  } else {
    readoutEl.textContent = "";
  }

  ctx.restore();
}

// ---------------------------------------------------------------------------
// Live Cam Simulation Player (60 FPS)
// ---------------------------------------------------------------------------

function toggleSimulation() {
  state.simRunning = !state.simRunning;
  const btn = $("btnToggleSim");
  btn.classList.toggle("active", state.simRunning);
  $("simIcon").textContent = state.simRunning ? "⏸" : "▶";
  $("simLabel").textContent = state.simRunning ? "Durdur" : "Simüle";

  if (state.simRunning) {
    const t = activeTable();
    const pts = t?.points || [];
    const x0 = pts.length ? pts[0].masterPos : 0;
    const x1 = pts.length ? pts[pts.length - 1].masterPos : 360;
    if (state.hoverX !== null && state.hoverX >= x0 && state.hoverX < x1) {
      state.simX = state.hoverX;
    } else {
      state.simX = x0;
    }
    state.simLastTs = performance.now();
    state.simRaf = requestAnimationFrame(simStep);
  } else {
    if (state.simRaf) cancelAnimationFrame(state.simRaf);
    state.simRaf = 0;
    drawAllCharts();
  }
}

function simStep(now) {
  if (!state.simRunning) return;
  const dt = Math.min(0.1, Math.max(0, (now - state.simLastTs) / 1000));
  state.simLastTs = now;

  const t = activeTable();
  const ev = t ? state.evalById.get(t.uid) : null;
  if (ev && ev.ok && ev.curves.x.length >= 2) {
    const x0 = ev.curves.x[0];
    const x1 = ev.curves.x[ev.curves.x.length - 1];
    const span = x1 - x0;
    if (span > 1e-9) {
      const v = Math.max(0.001, Number(t.masterVelo) || 360);
      state.simX += v * dt;
      if (state.simX > x1) {
        state.simX = x0 + ((state.simX - x0) % span);
      }
      state.hoverX = state.simX;
      drawAllCharts();
    }
  }
  state.simRaf = requestAnimationFrame(simStep);
}

// ---------------------------------------------------------------------------
// Canvas Mouse Interactions (Crosshair, Zoom, Pan, Adaptive Drag, DblClick)
// ---------------------------------------------------------------------------

function resetZoom() {
  state.viewX = null;
  $("btnResetZoom").hidden = true;
  drawAllCharts();
}

function handleWheelZoom(e, chKey) {
  const m = state.plotMetrics[chKey];
  if (!m) return;
  const canvas = $(`canvas-${chKey}`);
  const rect = canvas.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  if (mx < m.padL || mx > m.padL + m.pw) return;

  e.preventDefault();
  const fullSpan = m.fullXMax - m.fullXMin;
  if (fullSpan <= 1e-9) return;

  const curMin = state.viewX ? state.viewX.min : m.fullXMin;
  const curMax = state.viewX ? state.viewX.max : m.fullXMax;
  const curSpan = curMax - curMin;
  const frac = (mx - m.padL) / m.pw;
  const anchorX = curMin + frac * curSpan;

  const factor = e.deltaY < 0 ? 0.8 : 1.25;
  const newSpan = Math.max(fullSpan * 0.02, Math.min(fullSpan, curSpan * factor));

  if (newSpan >= fullSpan * 0.999) {
    resetZoom();
    return;
  }

  let newMin = anchorX - frac * newSpan;
  let newMax = newMin + newSpan;
  if (newMin < m.fullXMin) {
    newMin = m.fullXMin;
    newMax = newMin + newSpan;
  }
  if (newMax > m.fullXMax) {
    newMax = m.fullXMax;
    newMin = newMax - newSpan;
  }

  state.viewX = { min: newMin, max: newMax };
  $("btnResetZoom").hidden = false;
  drawAllCharts();
}

function updateDraggedRowInputs(rowIdx, pt) {
  const row = $("pointsTbody").children[rowIdx];
  if (!row) return;
  const inputs = row.querySelectorAll("input.cell-num");
  if (inputs[0]) inputs[0].value = pt.masterPos;
  if (inputs[1]) inputs[1].value = pt.slavePos;
}

function handleDragMove(clientX, clientY, shiftKey) {
  const sCanvas = $("canvas-s");
  const m = state.dragStartMetrics || state.plotMetrics["s"];
  if (!m || state.dragPointIdx === null) return;

  if (!state.dragMoved && state.dragOriginPx) {
    const dist = Math.hypot(clientX - state.dragOriginPx.x, clientY - state.dragOriginPx.y);
    if (dist < 5) return;
    state.dragMoved = true;
  }

  const rect = sCanvas.getBoundingClientRect();
  const mx = clientX - rect.left;
  const my = clientY - rect.top;

  const t = activeTable();
  const pt = t.points[state.dragPointIdx];
  const xSpan = m.xMax - m.xMin;
  const ySpan = m.yMax - m.yMin;
  const fullSpan = (m.fullXMax - m.fullXMin) || xSpan;

  let newX = m.xMin + ((mx - m.padL) / m.pw) * xSpan;
  let newY = m.yMin + (1 - (my - m.padT) / m.ph) * ySpan;

  const stepX = computeSnapStep(xSpan, shiftKey);
  const stepY = computeSnapStep(ySpan, shiftKey);
  const minGap = Math.max(stepX, fullSpan * 0.002, 1e-4);

  if (state.dragPointIdx === 0 || state.dragPointIdx === t.points.length - 1) {
    newX = pt.masterPos;
  } else {
    const minX = t.points[state.dragPointIdx - 1].masterPos + minGap;
    const maxX = t.points[state.dragPointIdx + 1].masterPos - minGap;
    newX = minX <= maxX ? Math.max(minX, Math.min(maxX, roundToStep(newX, stepX))) : (minX + maxX) / 2;
  }

  pt.masterPos = Number(newX.toFixed(6));
  pt.slavePos = Number(roundToStep(newY, stepY).toFixed(6));
  recomputeAndSyncActiveTable(t);
  if (!state.simRunning) state.hoverX = pt.masterPos;
  syncPointsTableNumericValues(t);
  drawAllCharts();
  scheduleEval();
}

function bindCanvasInteractions() {
  for (const ch of CHANNELS) {
    const canvas = $(`canvas-${ch.key}`);

    canvas.addEventListener("wheel", (e) => handleWheelZoom(e, ch.key), { passive: false });

    canvas.addEventListener("mousemove", (e) => {
      if (state.dragPointIdx !== null || state.panDrag !== null) return;
      if (state.simRunning) return;
      const m = state.plotMetrics[ch.key];
      if (!m) return;
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;

      if (mx >= m.padL && mx <= m.padL + m.pw) {
        state.hoverX = m.xMin + ((mx - m.padL) / m.pw) * (m.xMax - m.xMin);
      } else {
        state.hoverX = null;
      }
      drawAllCharts();
    });

    canvas.addEventListener("mouseleave", () => {
      if (state.dragPointIdx === null && state.panDrag === null && !state.simRunning) {
        state.hoverX = null;
        drawAllCharts();
      }
    });

    // Pan when zoomed in on v/a/j charts or via Middle-click / Alt+Drag
    canvas.addEventListener("mousedown", (e) => {
      const m = state.plotMetrics[ch.key];
      if (!m || !state.viewX) return;
      const isPanGesture = e.button === 1 || (e.button === 0 && (e.altKey || ch.key !== "s"));
      if (!isPanGesture) return;
      e.preventDefault();
      state.panDrag = {
        startClientX: e.clientX,
        startMin: state.viewX.min,
        startMax: state.viewX.max,
        fullMin: m.fullXMin,
        fullMax: m.fullXMax,
        pw: m.pw,
      };
    });
  }

  window.addEventListener("mousemove", (e) => {
    if (state.dragPointIdx !== null) {
      handleDragMove(e.clientX, e.clientY, e.shiftKey);
      return;
    }
    if (state.panDrag !== null && state.viewX) {
      const p = state.panDrag;
      const span = p.startMax - p.startMin;
      const dxUnits = -((e.clientX - p.startClientX) / Math.max(1, p.pw)) * span;
      let newMin = p.startMin + dxUnits;
      let newMax = newMin + span;
      if (newMin < p.fullMin) {
        newMin = p.fullMin;
        newMax = newMin + span;
      }
      if (newMax > p.fullMax) {
        newMax = p.fullMax;
        newMin = newMax - span;
      }
      state.viewX = { min: newMin, max: newMax };
      drawAllCharts();
    }
  });

  // Drag & Double-click on Position ('s') canvas
  const sCanvas = $("canvas-s");
  sCanvas.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || e.altKey) return;
    const m = state.plotMetrics["s"];
    if (!m) return;
    const rect = sCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const t = activeTable();

    let hit = -1;
    let bestD = 18;
    t.points.forEach((pt, idx) => {
      const px = m.padL + ((pt.masterPos - m.xMin) / (m.xMax - m.xMin)) * m.pw;
      const py = m.padT + (1 - (pt.slavePos - m.yMin) / (m.yMax - m.yMin)) * m.ph;
      const d = Math.hypot(px - mx, py - my);
      if (d < bestD) {
        bestD = d;
        hit = idx;
      }
    });

    state.lastHitIdx = hit;
    state.lastHitTime = performance.now();

    if (hit >= 0) {
      e.preventDefault();
      state.selectedPointIdx = hit;
      state.dragPointIdx = hit;
      state.dragStartMetrics = { ...m };
      state.dragOriginPx = { x: e.clientX, y: e.clientY };
      state.dragMoved = false;
      state.dragPreSnap = captureSnapshot();
      renderPointsTable();
      drawAllCharts();
    } else if (state.viewX && mx >= m.padL && mx <= m.padL + m.pw) {
      // Dragging empty space on Position chart while zoomed -> pan!
      e.preventDefault();
      state.panDrag = {
        startClientX: e.clientX,
        startMin: state.viewX.min,
        startMax: state.viewX.max,
        fullMin: m.fullXMin,
        fullMax: m.fullXMax,
        pw: m.pw,
      };
    }
  });

  window.addEventListener("mouseup", () => {
    state.panDrag = null;
    if (state.dragPointIdx !== null) {
      const didMove = state.dragMoved;
      const pre = state.dragPreSnap;
      state.dragPointIdx = null;
      state.dragStartMetrics = null;
      state.dragOriginPx = null;
      state.dragMoved = false;
      state.dragPreSnap = null;
      if (didMove) {
        commitSnapshot(pre);
        renderPointsTable();
        evaluateAllAndDraw();
      }
    }
  });

  sCanvas.addEventListener("dblclick", (e) => {
    const m = state.plotMetrics["s"];
    if (!m) return;
    const rect = sCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    if (mx < m.padL || mx > m.padL + m.pw) return;

    const t = activeTable();

    let hit = -1;
    let bestD = 18;
    t.points.forEach((pt, idx) => {
      const px = m.padL + ((pt.masterPos - m.xMin) / (m.xMax - m.xMin)) * m.pw;
      const py = m.padT + (1 - (pt.slavePos - m.yMin) / (m.yMax - m.yMin)) * m.ph;
      const d = Math.hypot(px - mx, py - my);
      if (d < bestD) {
        bestD = d;
        hit = idx;
      }
    });

    if (hit < 0 && state.lastHitIdx >= 0 && state.lastHitIdx < t.points.length && performance.now() - state.lastHitTime < 500) {
      hit = state.lastHitIdx;
    }

    if (hit >= 0) {
      state.lastHitIdx = -1;
      if (t.points.length <= 2) {
        toast("Bir cam tablosunda en az 2 nokta bulunmalıdır.", "err");
        return;
      }
      const prev = captureSnapshot();
      const removed = t.points[hit];
      t.points.splice(hit, 1);
      state.selectedPointIdx = Math.min(hit, t.points.length - 1);
      recomputeAndSyncActiveTable(t);
      commitSnapshot(prev);
      renderPointsTable();
      evaluateAllAndDraw();
      toast(`Nokta silindi (X=${removed.masterPos}, Y=${removed.slavePos})`);
      return;
    }

    const xSpan = m.xMax - m.xMin;
    const ySpan = m.yMax - m.yMin;
    const stepX = computeSnapStep(xSpan, e.shiftKey);
    const stepY = computeSnapStep(ySpan, e.shiftKey);
    const newX = Number(roundToStep(m.xMin + ((mx - m.padL) / m.pw) * xSpan, stepX).toFixed(6));
    const newY = Number(roundToStep(m.yMin + (1 - (my - m.padT) / m.ph) * ySpan, stepY).toFixed(6));

    if (t.points.some((p) => Math.abs(p.masterPos - newX) < 1e-6)) {
      toast(`X=${newX} konumunda zaten bir nokta mevcut.`, "err");
      return;
    }

    const prev = captureSnapshot();
    const newPt = {
      masterPos: newX,
      slavePos: newY,
      slaveVelo: 0,
      slaveAcc: 0,
      slaveJerk: 0,
      functionType: "MOTIONFUNCTYPE_POLYNOM5_MM",
      pointType: "MOTIONPOINTTYPE_MOTION",
    };
    t.points.push(newPt);
    t.points.sort((a, b) => a.masterPos - b.masterPos);
    state.selectedPointIdx = t.points.indexOf(newPt);
    recomputeAndSyncActiveTable(t);
    commitSnapshot(prev);
    renderPointsTable();
    evaluateAllAndDraw();
    toast(`Nokta eklendi (X=${newX}, Y=${newY})`);
  });

  // Touch support for tablets & phones (drag points on Position canvas)
  sCanvas.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return;
    const m = state.plotMetrics["s"];
    if (!m) return;
    const touch = e.touches[0];
    const rect = sCanvas.getBoundingClientRect();
    const mx = touch.clientX - rect.left;
    const my = touch.clientY - rect.top;
    const t = activeTable();

    let hit = -1;
    let bestD = 26;
    t.points.forEach((pt, idx) => {
      const px = m.padL + ((pt.masterPos - m.xMin) / (m.xMax - m.xMin)) * m.pw;
      const py = m.padT + (1 - (pt.slavePos - m.yMin) / (m.yMax - m.yMin)) * m.ph;
      const d = Math.hypot(px - mx, py - my);
      if (d < bestD) {
        bestD = d;
        hit = idx;
      }
    });

    if (hit >= 0) {
      e.preventDefault();
      state.selectedPointIdx = hit;
      state.dragPointIdx = hit;
      state.dragStartMetrics = { ...m };
      state.dragOriginPx = { x: touch.clientX, y: touch.clientY };
      state.dragMoved = false;
      state.dragPreSnap = captureSnapshot();
      renderPointsTable();
      drawAllCharts();
    }
  }, { passive: false });

  sCanvas.addEventListener("touchmove", (e) => {
    if (state.dragPointIdx === null || e.touches.length !== 1) return;
    e.preventDefault();
    const touch = e.touches[0];
    handleDragMove(touch.clientX, touch.clientY, false);
  }, { passive: false });

  window.addEventListener("touchend", () => {
    if (state.dragPointIdx !== null) {
      const didMove = state.dragMoved;
      const pre = state.dragPreSnap;
      state.dragPointIdx = null;
      state.dragStartMetrics = null;
      state.dragOriginPx = null;
      state.dragMoved = false;
      state.dragPreSnap = null;
      if (didMove) {
        commitSnapshot(pre);
        renderPointsTable();
        evaluateAllAndDraw();
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Live CSV Folder Sync
// ---------------------------------------------------------------------------

function currentSyncFolderPath() {
  const raw = state.syncIsLocalhost
    ? $("inpSyncFolder").value.trim()
    : $("inpWebSyncFolder").value.trim();
  return raw || state.syncFolderPath || "C:\\CamTables";
}

function setSyncedFolderPath(folderPath) {
  const clean = String(folderPath || "").trim() || "C:\\CamTables";
  state.syncFolderPath = clean;
  $("inpSyncFolder").value = clean;
  $("inpWebSyncFolder").value = clean;
  localStorage.setItem("cambench_sync_folder", clean);
  refreshSyncDialogFileSummary();
}

function currentSyncBundle() {
  return window.CamEngine.generateSyncBundle(state.tables, state.syncMode, state.syncSamples, currentSyncFolderPath());
}

function updateSyncModeUi() {
  $("segSyncMode").querySelectorAll(".seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.syncmode === state.syncMode);
  });
  $("wrapSyncSamples").hidden = state.syncMode !== "equidistant";
  $("inpSyncSamples").value = state.syncSamples;
}

function refreshSyncDialogFileSummary() {
  try {
    const bundle = currentSyncBundle();
    $("syncMainPreview").value = bundle.mainSnippet;
    const fnames = Object.keys(bundle.files).sort();
    const modeLbl = state.syncMode === "equidistant" ? `Equidistant (${state.syncSamples} nokta)` : "MotionFunction";
    $("syncFilesList").textContent = `[${modeLbl}] ${fnames.length} dosya: ${fnames.join(", ")}`;
  } catch (err) {
    $("syncFilesList").textContent = err.message;
  }
}

function openSyncDialog() {
  updateSyncModeUi();
  refreshSyncDialogFileSummary();

  if (state.syncIsLocalhost) {
    $("syncModePill").textContent = "Masaüstü Modu (Yerel Disk)";
    $("syncDesktopRow").hidden = false;
    $("syncWebRow").hidden = true;
  } else {
    const hasFsApi = typeof window.showDirectoryPicker === "function";
    $("syncModePill").textContent = hasFsApi ? "Web — Klasör Erişimi" : "Web — ZIP İndirme";
    $("syncDesktopRow").hidden = true;
    $("syncWebRow").hidden = false;
    $("btnPickSyncDir").hidden = !hasFsApi;
    $("btnLoadWebSync").hidden = !hasFsApi;
    $("btnLoadWebSync").disabled = !state.syncDirHandle;
    $("btnSyncWebNow").hidden = !hasFsApi;
    $("btnSyncWebNow").disabled = !state.syncDirHandle;
  }
  $("syncDialog").showModal();
}

async function quickCsvSync() {
  const dupIds = getDuplicateIds();
  if (dupIds.size > 0) {
    toast(`Çakışan CamTableID (${Array.from(dupIds).join(", ")}) nedeniyle eşitleme durduruldu.`, "err");
    return;
  }
  if (state.syncIsLocalhost) {
    if (localStorage.getItem("cambench_sync_configured") === "1") {
      await syncToDesktopFolder();
    } else {
      openSyncDialog();
    }
    return;
  }
  if (state.syncDirHandle) {
    await syncToWebDirectory();
  } else {
    openSyncDialog();
  }
}

async function loadFromDesktopFolder(silentIfMissing = false) {
  const folderPath = $("inpSyncFolder").value.trim() || "C:\\CamTables";
  try {
    const res = await apiJson("/api/sync/load", { folderPath });
    if (!res.hasManifest) {
      if (!silentIfMissing) toast(`${res.folderPath} dizininde manifest.csv bulunamadı.`, "err");
      return false;
    }
    const parsed = window.CamEngine.parseSyncCsvFiles(res.files, res.meta);
    if (!parsed.length) {
      if (!silentIfMissing) toast(`${res.folderPath} dizininde geçerli cam tablosu bulunamadı.`, "err");
      return false;
    }
    if (res.meta && (res.meta.syncMode === "equidistant" || res.meta.syncMode === "motion_function")) {
      state.syncMode = res.meta.syncMode;
      localStorage.setItem("cambench_sync_mode", state.syncMode);
    }
    if (res.meta && Number.isFinite(Number(res.meta.syncSamples))) {
      state.syncSamples = Math.max(16, Math.min(2048, Number(res.meta.syncSamples)));
      localStorage.setItem("cambench_sync_samples", String(state.syncSamples));
    }
    state.tables = [];
    state.tables = parsed.map((t, i) => cloneTable(t, t.camTableId || i + 1));
    state.activeIdx = 0;
    state.selectedPointIdx = 0;
    state.undoStack = [];
    state.redoStack = [];
    state.viewX = null;
    $("btnResetZoom").hidden = true;
    updateUndoRedoButtons();

    localStorage.setItem("cambench_sync_configured", "1");
    setSyncedFolderPath(res.folderPath);
    setSyncStatus("synced");

    const ids = state.tables.map((t) => t.camTableId).join(", ");
    const stEl = $("syncStatusTxt");
    stEl.className = "sync-status-txt ok";
    stEl.textContent = `Yüklendi: ${res.folderPath} (${state.tables.length} tablo)`;
    renderSidebarTables();
    syncToolbarFromTable();
    renderPointsTable();
    evaluateAllAndDraw();
    toast(`${res.folderPath} dizininden ${state.tables.length} cam tablosu yüklendi (ID: ${ids})`);
    return true;
  } catch (err) {
    if (!silentIfMissing) toast(`Yükleme hatası: ${err.message}`, "err");
    return false;
  }
}

async function syncToDesktopFolder() {
  const folderPath = $("inpSyncFolder").value.trim() || "C:\\CamTables";
  try {
    const bundle = currentSyncBundle();
    const ids = state.tables.map((t) => t.camTableId).join(", ");
    const modeTag = state.syncMode === "equidistant" ? `Equidistant ${state.syncSamples}` : "MotionFunction";
    const res = await apiJson("/api/sync/write", { folderPath, files: bundle.files, meta: bundle.meta });
    localStorage.setItem("cambench_sync_configured", "1");
    localStorage.setItem("cambench_sync_mode", state.syncMode);
    localStorage.setItem("cambench_sync_samples", String(state.syncSamples));
    setSyncedFolderPath(res.folderPath);
    setSyncStatus("synced");
    const stEl = $("syncStatusTxt");
    stEl.className = "sync-status-txt ok";
    stEl.textContent = `Eşitlendi (${new Date().toLocaleTimeString()}): ${res.folderPath} [${modeTag}]`;
    toast(`Eşitleme tamamlandı → ${res.folderPath} [${modeTag}] (${state.tables.length} tablo, ID: ${ids})`);
  } catch (err) {
    toast(`Eşitleme hatası: ${err.message}`, "err");
  }
}

async function loadFromWebDirectory(silentIfMissing = false) {
  if (!state.syncDirHandle) return false;
  try {
    const filesMap = {};
    let metaObj = null;
    for await (const [name, handle] of state.syncDirHandle.entries()) {
      if (handle.kind !== "file") continue;
      if (name === "manifest.csv" || /^cam_id_\d+\.csv$/i.test(name)) {
        const f = await handle.getFile();
        filesMap[name] = await f.text();
      } else if (name === ".cambench-meta.json") {
        try {
          const f = await handle.getFile();
          metaObj = JSON.parse(await f.text());
        } catch {}
      }
    }
    const parsed = window.CamEngine.parseSyncCsvFiles(filesMap, metaObj);
    if (!parsed.length) {
      if (!silentIfMissing) toast(`${state.syncDirHandle.name}/ dizininde geçerli cam tablosu bulunamadı.`, "err");
      return false;
    }
    if (metaObj && typeof metaObj.folderPath === "string" && metaObj.folderPath.trim()) {
      setSyncedFolderPath(metaObj.folderPath.replace(/\\+$/, "") || metaObj.folderPath);
    }
    state.tables = [];
    state.tables = parsed.map((t, i) => cloneTable(t, t.camTableId || i + 1));
    state.activeIdx = 0;
    state.selectedPointIdx = 0;
    state.undoStack = [];
    state.redoStack = [];
    state.viewX = null;
    $("btnResetZoom").hidden = true;
    updateUndoRedoButtons();
    setSyncStatus("synced");

    const ids = state.tables.map((t) => t.camTableId).join(", ");
    renderSidebarTables();
    syncToolbarFromTable();
    renderPointsTable();
    evaluateAllAndDraw();
    toast(`${state.syncDirHandle.name}/ dizininden ${state.tables.length} cam tablosu yüklendi (ID: ${ids})`);
    return true;
  } catch (err) {
    if (!silentIfMissing) toast(`Okuma hatası: ${err.message}`, "err");
    return false;
  }
}

async function pickWebSyncDir() {
  try {
    state.syncDirHandle = await window.showDirectoryPicker({ mode: "readwrite" });
    $("btnSyncWebNow").disabled = false;
    $("btnLoadWebSync").disabled = false;
    $("syncStatusTxt").textContent = `Bağlı dizin: ${state.syncDirHandle.name}`;
    // Update PLC target path to match picked folder name if current path doesn't already end with it
    const curNorm = currentSyncFolderPath().replace(/[\\/]+$/, "");
    const curLeaf = curNorm.split(/[\\/]/).pop() || "";
    if (curLeaf.toLowerCase() !== state.syncDirHandle.name.toLowerCase()) {
      setSyncedFolderPath(`C:\\${state.syncDirHandle.name}`);
    }
    const hadExisting = await loadFromWebDirectory(true);
    if (!hadExisting) {
      await syncToWebDirectory();
    }
  } catch (err) {
    if (err && err.name !== "AbortError") toast(err.message, "err");
  }
}

async function syncToWebDirectory() {
  if (!state.syncDirHandle) {
    await pickWebSyncDir();
    return;
  }
  try {
    const bundle = currentSyncBundle();
    const modeTag = state.syncMode === "equidistant" ? `Equidistant ${state.syncSamples}` : "MotionFunction";
    const keepNames = new Set(Object.keys(bundle.files));
    const ordered = Object.entries(bundle.files).sort(([a], [b]) => (a === "manifest.csv" ? 1 : b === "manifest.csv" ? -1 : a.localeCompare(b)));
    for (const [fname, content] of ordered) {
      const fh = await state.syncDirHandle.getFileHandle(fname, { create: true });
      const wr = await fh.createWritable();
      await wr.write(content);
      await wr.close();
    }
    if (bundle.meta) {
      const mh = await state.syncDirHandle.getFileHandle(".cambench-meta.json", { create: true });
      const mw = await mh.createWritable();
      await mw.write(JSON.stringify(bundle.meta, null, 2));
      await mw.close();
    }
    for await (const [name, handle] of state.syncDirHandle.entries()) {
      if (handle.kind === "file" && /^cam_id_\d+\.csv$/i.test(name) && !keepNames.has(name)) {
        try { await state.syncDirHandle.removeEntry(name); } catch {}
      }
    }
    const ids = state.tables.map((t) => t.camTableId).join(", ");
    setSyncedFolderPath(currentSyncFolderPath());
    setSyncStatus("synced");
    const stEl = $("syncStatusTxt");
    stEl.className = "sync-status-txt ok";
    stEl.textContent = `Eşitlendi (${new Date().toLocaleTimeString()}): ${state.syncDirHandle.name}/ [${modeTag}]`;
    toast(`Eşitleme tamamlandı → ${state.syncDirHandle.name}/ [${modeTag}] (${state.tables.length} tablo, ID: ${ids})`);
  } catch (err) {
    toast(`Eşitleme hatası: ${err.message}`, "err");
  }
}

// ---------------------------------------------------------------------------
// Export Dialog (TwinCAT ST, .TcGVL/.TcPOU ZIP, CSV)
// ---------------------------------------------------------------------------

async function openExportDialog(kind) {
  state.exportKind = kind;
  $("segExportKind").querySelectorAll(".seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.kind === kind);
  });
  updateExportControlsVisibility();
  $("exportDialog").showModal();
  refreshExportPreview();
}

function updateExportControlsVisibility() {
  const k = state.exportKind;
  const isCsv = k.startsWith("csv_");
  $("wrapAllTables").hidden = isCsv;
  $("wrapSamples").hidden = !(k === "equidistant" || k === "csv_equidistant");
  $("wrapDelim").hidden = !isCsv;
  $("btnDownloadTcZip").hidden = isCsv;
}

function refreshExportPreview() {
  const k = state.exportKind;
  const tables = $("chkExportAll").checked ? state.tables : [activeTable()];
  const samples = Math.max(16, Math.min(2048, parseInt($("inpExportSamples").value, 10) || 361));
  const delimiter = $("selExportDelim").value;

  try {
    if (k === "motion_function" || k === "equidistant") {
      const res = window.CamEngine.generateTwinCatSt(tables, k, samples);
      state.exportContent = res.combined_st;
    } else {
      const mode = k === "csv_points" ? "points" : "equidistant";
      state.exportContent = window.CamEngine.generateCsv(activeTable(), mode, samples, delimiter);
    }
    $("exportPreview").value = state.exportContent;
  } catch (err) {
    state.exportContent = "";
    $("exportPreview").value = `Hata: ${err.message}`;
  }
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------------------
// Global Event Wiring
// ---------------------------------------------------------------------------

function bindEvents() {
  $("btnAddTable").onclick = addNewTable;
  $("btnMobileMenu").onclick = openMobileSidebar;
  $("btnCloseSidebar").onclick = closeMobileSidebar;
  $("sidebarBackdrop").onclick = closeMobileSidebar;
  $("btnUndo").onclick = undo;
  $("btnRedo").onclick = redo;
  $("btnResetZoom").onclick = resetZoom;
  $("btnToggleSim").onclick = toggleSimulation;

  $("btnToggleTheme").onclick = () => {
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    if (isLight) {
      document.documentElement.removeAttribute("data-theme");
      localStorage.setItem("cambench_theme", "dark");
    } else {
      document.documentElement.setAttribute("data-theme", "light");
      localStorage.setItem("cambench_theme", "light");
    }
    drawAllCharts();
  };

  // Toolbar inputs with clean Undo history capture on focus/blur
  for (const id of [
    "inpTableName", "inpTableId", "inpMasterVelo",
    "inpVeloLimit", "inpAccLimit", "inpJerkLimit",
  ]) {
    let focusSnap = null;
    const el = $(id);
    el.addEventListener("focus", () => { focusSnap = captureSnapshot(); });
    el.addEventListener("input", onToolbarChange);
    el.addEventListener("keydown", (e) => { if (e.key === "Enter") el.blur(); });
    el.addEventListener("blur", () => {
      onToolbarChange();
      commitSnapshot(focusSnap);
      focusSnap = null;
    });
  }

  for (const id of ["chkPeriodic", "selMasterUnit", "selSlaveUnit"]) {
    $(id).addEventListener("change", () => {
      const prev = captureSnapshot();
      onToolbarChange();
      if (id === "chkPeriodic") {
        recomputeAndSyncActiveTable();
        renderPointsTable();
      }
      commitSnapshot(prev);
    });
  }

  // Global keyboard shortcuts (Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z)
  window.addEventListener("keydown", (e) => {
    const tag = (e.target && e.target.tagName) || "";
    const inTextField = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
    if ((e.ctrlKey || e.metaKey) && !inTextField) {
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (k === "y" || (k === "z" && e.shiftKey)) {
        e.preventDefault();
        redo();
      }
    }
  });

  // Layout & unit toggles
  $("segLayout").querySelectorAll(".seg-btn").forEach((btn) => {
    btn.onclick = () => {
      state.layout = btn.dataset.layout;
      $("segLayout").querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      $("chartsGrid").className = `charts-grid layout-${state.layout}`;
      requestAnimationFrame(() => drawAllCharts());
    };
  });

  $("segUnits").querySelectorAll(".seg-btn").forEach((btn) => {
    btn.onclick = () => {
      state.unitMode = btn.dataset.mode;
      $("segUnits").querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      drawAllCharts();
    };
  });

  // Point add / insert / delete
  $("btnAddPoint").onclick = () => {
    const prev = captureSnapshot();
    const t = activeTable();
    const last = t.points[t.points.length - 1];
    const first = t.points[0];
    const defaultStep = t.points.length >= 2 ? Math.max(1, Math.round((last.masterPos - first.masterPos) / 6)) : 60;
    t.points.push({
      masterPos: (last ? last.masterPos : 0) + defaultStep,
      slavePos: last ? last.slavePos : 0,
      slaveVelo: 0,
      slaveAcc: 0,
      slaveJerk: 0,
      functionType: "MOTIONFUNCTYPE_POLYNOM5_MM",
      pointType: "MOTIONPOINTTYPE_REST",
    });
    state.selectedPointIdx = t.points.length - 1;
    recomputeAndSyncActiveTable(t);
    commitSnapshot(prev);
    renderPointsTable();
    evaluateAllAndDraw();
  };

  $("btnInsertMid").onclick = () => {
    const t = activeTable();
    if (t.points.length < 2) return;
    const prev = captureSnapshot();
    const i = Math.min(state.selectedPointIdx, t.points.length - 2);
    const p0 = t.points[i];
    const p1 = t.points[i + 1];
    const mid = {
      masterPos: Number(((p0.masterPos + p1.masterPos) / 2).toFixed(4)),
      slavePos: Number(((p0.slavePos + p1.slavePos) / 2).toFixed(4)),
      slaveVelo: 0,
      slaveAcc: 0,
      slaveJerk: 0,
      functionType: p0.functionType,
      pointType: "MOTIONPOINTTYPE_MOTION",
    };
    t.points.splice(i + 1, 0, mid);
    state.selectedPointIdx = i + 1;
    recomputeAndSyncActiveTable(t);
    commitSnapshot(prev);
    renderPointsTable();
    evaluateAllAndDraw();
  };

  $("btnDeletePoint").onclick = () => {
    const t = activeTable();
    if (t.points.length <= 2) {
      toast("Bir cam tablosunda en az 2 nokta bulunmalıdır.", "err");
      return;
    }
    const prev = captureSnapshot();
    t.points.splice(state.selectedPointIdx, 1);
    state.selectedPointIdx = Math.min(state.selectedPointIdx, t.points.length - 1);
    recomputeAndSyncActiveTable(t);
    commitSnapshot(prev);
    renderPointsTable();
    evaluateAllAndDraw();
  };

  // Save & Load JSON project
  $("btnSaveProject").onclick = () => {
    const payload = {
      product: "CamBench",
      version: "1.2.0",
      tables: state.tables,
    };
    downloadBlob(
      new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }),
      "CamBench_Project.cambench.json"
    );
    toast("Proje dosyası kaydedildi.");
  };

  $("btnLoadProject").onclick = () => $("fileProjectInput").click();
  $("fileProjectInput").onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.tables) || !data.tables.length) throw new Error("Geçersiz CamBench proje dosyası.");
      const prev = captureSnapshot();
      state.tables = data.tables.map((t, i) => cloneTable(t, t.camTableId || i + 1));
      commitSnapshot(prev);
      selectTable(0);
      toast(`Proje yüklendi (${state.tables.length} tablo)`);
    } catch (err) {
      toast(err.message, "err");
    }
    e.target.value = "";
  };

  // Sync Configuration dialog events
  $("segSyncMode").querySelectorAll(".seg-btn").forEach((btn) => {
    btn.onclick = () => {
      state.syncMode = btn.dataset.syncmode;
      localStorage.setItem("cambench_sync_mode", state.syncMode);
      markSyncDirty();
      updateSyncModeUi();
      refreshSyncDialogFileSummary();
    };
  });
  $("inpSyncSamples").oninput = () => {
    const n = parseInt($("inpSyncSamples").value, 10);
    if (Number.isFinite(n) && n >= 16) {
      state.syncSamples = Math.min(2048, n);
      localStorage.setItem("cambench_sync_samples", String(state.syncSamples));
      markSyncDirty();
      refreshSyncDialogFileSummary();
    }
  };
  $("inpSyncFolder").oninput = () => {
    state.syncFolderPath = $("inpSyncFolder").value.trim() || "C:\\CamTables";
    refreshSyncDialogFileSummary();
  };
  $("inpWebSyncFolder").oninput = () => {
    state.syncFolderPath = $("inpWebSyncFolder").value.trim() || "C:\\CamTables";
    localStorage.setItem("cambench_sync_folder", state.syncFolderPath);
    refreshSyncDialogFileSummary();
  };
  $("btnQuickCsvSync").onclick = quickCsvSync;
  $("btnOpenCsvSyncSettings").onclick = openSyncDialog;
  $("btnCloseSync").onclick = () => $("syncDialog").close();
  $("btnCloseSyncFoot").onclick = () => $("syncDialog").close();
  $("btnLoadDesktopSync").onclick = () => loadFromDesktopFolder(false);
  $("btnSyncDesktopNow").onclick = syncToDesktopFolder;
  $("btnPickSyncDir").onclick = pickWebSyncDir;
  $("btnLoadWebSync").onclick = () => loadFromWebDirectory(false);
  $("btnSyncWebNow").onclick = syncToWebDirectory;
  $("btnDownloadSyncZip").onclick = () => {
    try {
      const bundle = currentSyncBundle();
      downloadBlob(window.CamEngine.buildZipBlob(bundle.files), "CamTables_Sync.zip");
      toast("CamTables_Sync.zip indirildi.");
    } catch (err) {
      toast(err.message, "err");
    }
  };
  $("btnDownloadSyncFb").onclick = () => {
    try {
      const bundle = currentSyncBundle();
      downloadBlob(new Blob([bundle.fbPouXml], { type: "application/xml;charset=utf-8" }), "FB_SyncCamTablesFromCsv.TcPOU");
      toast("FB_SyncCamTablesFromCsv.TcPOU indirildi.");
    } catch (err) {
      toast(err.message, "err");
    }
  };
  $("btnCopySyncMain").onclick = async () => {
    try {
      const bundle = currentSyncBundle();
      await navigator.clipboard.writeText(bundle.mainSnippet);
      toast("MAIN örnek kodu panoya kopyalandı.");
    } catch (err) {
      toast(err.message, "err");
    }
  };

  // Export dialog events
  $("btnOpenStExport").onclick = () => openExportDialog("motion_function");
  $("btnCloseExport").onclick = () => $("exportDialog").close();

  $("segExportKind").querySelectorAll(".seg-btn").forEach((btn) => {
    btn.onclick = () => {
      state.exportKind = btn.dataset.kind;
      $("segExportKind").querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      updateExportControlsVisibility();
      refreshExportPreview();
    };
  });

  $("chkExportAll").onchange = refreshExportPreview;
  $("inpExportSamples").oninput = refreshExportPreview;
  $("selExportDelim").onchange = refreshExportPreview;

  $("btnCopyExport").onclick = async () => {
    if (!state.exportContent) return;
    await navigator.clipboard.writeText(state.exportContent);
    toast("Kod panoya kopyalandı.");
  };

  $("btnDownloadText").onclick = () => {
    if (!state.exportContent) return;
    const isCsv = state.exportKind.startsWith("csv_");
    const fname = isCsv ? `${activeTable().name || "CamTable"}.csv` : "CamBench_TwinCAT3.st";
    downloadBlob(new Blob([state.exportContent], { type: "text/plain;charset=utf-8" }), fname);
    toast(`${fname} indirildi.`);
  };

  $("btnDownloadTcZip").onclick = () => {
    try {
      const tables = $("chkExportAll").checked ? state.tables : [activeTable()];
      const samples = Math.max(16, Math.min(2048, parseInt($("inpExportSamples").value, 10) || 361));
      const mode = state.exportKind === "equidistant" ? "equidistant" : "motion_function";
      const files = window.CamEngine.generateTwinCatXml(tables, mode, samples);
      const blob = window.CamEngine.buildZipBlob(files);
      downloadBlob(blob, "CamBench_TwinCAT3_Export.zip");
      toast("TwinCAT .TcGVL + .TcPOU (ZIP) indirildi.");
    } catch (err) {
      toast(err.message, "err");
    }
  };

  bindCanvasInteractions();
  window.addEventListener("resize", () => {
    if (window.innerWidth > 1024) closeMobileSidebar();
    requestAnimationFrame(drawAllCharts);
  });
  if (typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(() => requestAnimationFrame(drawAllCharts));
    ro.observe($("chartsGrid"));
  }
}

init().catch((err) => toast(err.message, "err"));
