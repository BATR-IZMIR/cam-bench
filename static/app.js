/* ============================================================================
   CamBench — Interactive TwinCAT 3 Electronic Cam Designer Frontend
   ============================================================================ */

const TABLE_COLORS = ["#3b82f6", "#22c55e", "#f59e0b", "#38bdf8", "#a855f7", "#ec4899", "#14b8a6"];

const state = {
  meta: null,
  tables: [],
  activeIdx: 0,
  selectedPointIdx: 0,
  evalById: new Map(),
  layout: "quad",      // "quad" | "dual"
  unitMode: "physical", // "physical" | "geometric"
  hoverX: null,
  dragPointIdx: null,
  dragStartMetrics: null,
  dragOriginPx: null,
  dragMoved: false,
  lastHitIdx: -1,
  lastHitTime: 0,
  exportKind: "motion_function",
  exportContent: "",
  syncDirHandle: null,
  syncIsLocalhost: false,
  syncMode: "motion_function",
  syncSamples: 360,
  plotMetrics: {},     // { channel: { padL, padR, padT, padB, pw, ph, xMin, xMax, yMin, yMax } }
};

let evalRaf = 0;

// ---------------------------------------------------------------------------
// DOM Helpers & Toast
// ---------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);

function toast(msg, kind = "ok") {
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $("toastContainer").appendChild(el);
  setTimeout(() => el.remove(), 3200);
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

// ---------------------------------------------------------------------------
// Initialization
// ---------------------------------------------------------------------------

async function init() {
  // Restore theme
  const savedTheme = localStorage.getItem("cambench_theme") || "dark";
  if (savedTheme === "light") document.documentElement.setAttribute("data-theme", "light");

  state.meta = {
    product: "CamBench",
    version: "1.0.0",
    functionTypes: window.CamEngine.MOTION_FUNCTION_TYPES,
    pointTypes: window.CamEngine.MOTION_POINT_TYPES,
    templates: window.CamEngine.getTemplates(),
  };

  // Start with default Pick & Place template, then auto-load C:\CamTables if present
  const firstTpl = state.meta.templates[0];
  state.tables = [cloneTable(firstTpl.table, 1)];
  state.tables[0].visible = false;
  state.activeIdx = 0;

  state.syncIsLocalhost = (location.hostname === "127.0.0.1" || location.hostname === "localhost");
  const savedSyncFolder = localStorage.getItem("cambench_sync_folder");
  if (savedSyncFolder) $("inpSyncFolder").value = savedSyncFolder;
  const savedSyncMode = localStorage.getItem("cambench_sync_mode");
  if (savedSyncMode === "equidistant" || savedSyncMode === "motion_function") state.syncMode = savedSyncMode;
  const savedSyncSamples = parseInt(localStorage.getItem("cambench_sync_samples") || "360", 10);
  if (Number.isFinite(savedSyncSamples) && savedSyncSamples >= 16) state.syncSamples = savedSyncSamples;

  bindEvents();
  renderTemplates();

  // Auto-detect & load existing C:\CamTables on desktop startup
  let loadedFromFolder = false;
  if (state.syncIsLocalhost) {
    loadedFromFolder = await loadFromDesktopFolder(true);
    if (!loadedFromFolder && localStorage.getItem("cambench_sync_configured") === "1") {
      // Folder was deleted or emptied since last run — reset configured flag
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
  t.visible = false; // Overlay opt-in via eye icon; active table is always shown
  t.color = t.color || TABLE_COLORS[(t.camTableId - 1) % TABLE_COLORS.length];
  return t;
}

// ---------------------------------------------------------------------------
// Sidebar: Cam Tables & Templates
// ---------------------------------------------------------------------------

function renderSidebarTables() {
  const list = $("tableList");
  list.innerHTML = "";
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

    const meta = document.createElement("span");
    meta.className = "nav-meta";
    meta.textContent = `ID:${tbl.camTableId}`;

    const acts = document.createElement("span");
    acts.className = "tbl-actions";

    // Overlay visibility toggle
    const eyeBtn = document.createElement("button");
    eyeBtn.className = "mini-act" + (tbl.visible ? " on" : "");
    eyeBtn.title = tbl.visible ? "Overlay görünür (gizle)" : "Overlay gizli (göster)";
    eyeBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 16 16" fill="none"><path d="M1.5 8C3 4.8 5.3 3.5 8 3.5C10.7 3.5 13 4.8 14.5 8C13 11.2 10.7 12.5 8 12.5C5.3 12.5 3 11.2 1.5 8Z" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="8" r="2" fill="currentColor"/></svg>`;
    eyeBtn.onclick = (e) => {
      e.stopPropagation();
      tbl.visible = !tbl.visible;
      renderSidebarTables();
      drawAllCharts();
    };
    acts.appendChild(eyeBtn);

    if (state.tables.length > 1) {
      const delBtn = document.createElement("button");
      delBtn.className = "mini-act del";
      delBtn.title = "Tabloyu sil";
      delBtn.innerHTML = `&times;`;
      delBtn.onclick = (e) => {
        e.stopPropagation();
        const removed = state.tables[idx];
        state.tables.splice(idx, 1);
        if (removed) state.evalById.delete(removed.uid);
        if (idx < state.activeIdx) state.activeIdx--;
        if (state.activeIdx >= state.tables.length) state.activeIdx = state.tables.length - 1;
        state.selectedPointIdx = 0;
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
    btn.className = "nav-item";
    btn.title = tpl.description;
    btn.innerHTML = `<span class="tbl-swatch" style="background:${tpl.table.color}"></span><span class="nav-title">${tpl.title}</span>`;
    btn.onclick = () => {
      const nextId = nextUniqueTableId();
      const t = cloneTable(tpl.table, nextId);
      t.color = TABLE_COLORS[(nextId - 1) % TABLE_COLORS.length];
      state.tables.push(t);
      selectTable(state.tables.length - 1);
      toast(`Şablon eklendi: ${tpl.title} (ID ${nextId})`);
    };
    list.appendChild(btn);
  }
}

function selectTable(idx) {
  state.activeIdx = idx;
  state.selectedPointIdx = 0;
  renderSidebarTables();
  syncToolbarFromTable();
  renderPointsTable();
  evaluateAllAndDraw();
}

function addNewTable() {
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
  selectTable(state.tables.length - 1);
  toast(`Yeni tablo oluşturuldu (ID ${nextId})`);
}

// ---------------------------------------------------------------------------
// Top Toolbar Sync
// ---------------------------------------------------------------------------

function syncToolbarFromTable() {
  const t = activeTable();
  $("inpTableName").value = t.name || "";
  $("inpTableId").value = t.camTableId || 1;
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
  renderSidebarTables();
  scheduleEval();
}

// ---------------------------------------------------------------------------
// Points Table Editor
// ---------------------------------------------------------------------------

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

    // #
    const tdIdx = document.createElement("td");
    tdIdx.className = "cell-idx";
    tdIdx.textContent = String(idx + 1);
    tr.appendChild(tdIdx);

    // Numeric cells
    const numFields = [
      { key: "masterPos", step: "1", cls: "" },
      { key: "slavePos", step: "1", cls: "" },
      { key: "slaveVelo", step: "0.1", cls: usesVelo ? "active-bc" : "unused-bc" },
      { key: "slaveAcc", step: "0.01", cls: usesAcc ? "active-bc" : "unused-bc" },
      { key: "slaveJerk", step: "0.001", cls: usesJerk ? "active-bc" : "unused-bc" },
    ];
    for (const nf of numFields) {
      const td = document.createElement("td");
      const inp = document.createElement("input");
      inp.type = "number";
      inp.step = nf.step;
      inp.className = `cell-num ${nf.cls}`;
      inp.value = Number(pt[nf.key] ?? 0);
      inp.oninput = () => {
        const val = parseFloat(inp.value);
        if (Number.isFinite(val)) {
          pt[nf.key] = val;
          scheduleEval();
        }
      };
      inp.onfocus = () => {
        state.selectedPointIdx = idx;
        tbody.querySelectorAll("tr").forEach((r, i) => r.classList.toggle("selected", i === idx));
        drawAllCharts();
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
    if (isLast) selFt.disabled = true;
    selFt.onchange = () => {
      pt.functionType = selFt.value;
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
      pt.pointType = selPt.value;
      scheduleEval();
    };
    tdPt.appendChild(selPt);
    tr.appendChild(tdPt);

    // Quick row delete
    const tdDel = document.createElement("td");
    const btnDel = document.createElement("button");
    btnDel.className = "mini-act del";
    btnDel.title = "Noktayı sil";
    btnDel.innerHTML = "&times;";
    btnDel.disabled = t.points.length <= 2;
    btnDel.onclick = (e) => {
      e.stopPropagation();
      if (t.points.length <= 2) return;
      t.points.splice(idx, 1);
      state.selectedPointIdx = Math.min(state.selectedPointIdx, t.points.length - 1);
      renderPointsTable();
      evaluateAllAndDraw();
    };
    tdDel.appendChild(btnDel);
    tr.appendChild(tdDel);

    tbody.appendChild(tr);
  });
}

// ---------------------------------------------------------------------------
// Backend Evaluation & KPI Update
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
// 4-Channel Synchronized HiDPI Canvas Renderer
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

  // Gather visible tables (active ALWAYS shown; overlays shown only when eye icon is ON)
  const visibleEntries = [];
  state.tables.forEach((tbl, idx) => {
    const ev = state.evalById.get(tbl.uid);
    if (!ev || !ev.ok) return;
    if (idx === state.activeIdx || tbl.visible) {
      visibleEntries.push({ tbl, ev, isActive: idx === state.activeIdx });
    }
  });

  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
  // Freeze Position ('s') axis bounds while dragging so the graph never jumps under cursor
  if (ch.key === "s" && state.dragPointIdx !== null && state.dragStartMetrics) {
    xMin = state.dragStartMetrics.xMin;
    xMax = state.dragStartMetrics.xMax;
    yMin = state.dragStartMetrics.yMin;
    yMax = state.dragStartMetrics.yMax;
  } else {
    for (const { ev } of visibleEntries) {
      for (const x of ev.curves.x) {
        if (x < xMin) xMin = x;
        if (x > xMax) xMax = x;
      }
      for (const y of ev.curves[dataKey]) {
        if (y < yMin) yMin = y;
        if (y > yMax) yMax = y;
      }
    }
    // Fallback bounds from raw points if evaluation is pending or temporarily invalid
    if (!Number.isFinite(xMin) || !Number.isFinite(yMin)) {
      for (const p of act.points) {
        if (p.masterPos < xMin) xMin = p.masterPos;
        if (p.masterPos > xMax) xMax = p.masterPos;
        if (p.slavePos < yMin) yMin = p.slavePos;
        if (p.slavePos > yMax) yMax = p.slavePos;
      }
    }
    if (!Number.isFinite(xMin) || xMax <= xMin) { xMin = 0; xMax = 360; }

    // Include physical limit in bounds if set
    const lim = (state.unitMode === "physical" && ch.limitKey) ? Number(act[ch.limitKey] || 0) : 0;
    if (lim > 0) {
      yMax = Math.max(yMax, lim * 1.08);
      yMin = Math.min(yMin, -lim * 1.08);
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
  const lim = (state.unitMode === "physical" && ch.limitKey) ? Number(act[ch.limitKey] || 0) : 0;

  const padL = 62, padR = 16, padT = 10, padB = 24;
  const pw = W - padL - padR;
  const ph = H - padT - padB;
  const mapX = (x) => padL + ((x - xMin) / (xMax - xMin)) * pw;
  const mapY = (y) => padT + (1 - (y - yMin) / (yMax - yMin)) * ph;

  state.plotMetrics[ch.key] = { padL, padR, padT, padB, pw, ph, xMin, xMax, yMin, yMax };

  // Grid lines
  const gridCol = cssVar("--grid-line");
  const axisCol = cssVar("--grid-axis");
  const txtCol = cssVar("--text-muted");
  ctx.font = '10.5px "Cascadia Code", Consolas, monospace';

  const yTicks = 4;
  const ySpan = yMax - yMin;
  ctx.lineWidth = 1;
  for (let i = 0; i <= yTicks; i++) {
    const val = yMin + (ySpan * i) / yTicks;
    const py = mapY(val);
    ctx.strokeStyle = gridCol;
    ctx.beginPath();
    ctx.moveTo(padL, py);
    ctx.lineTo(W - padR, py);
    ctx.stroke();

    ctx.fillStyle = txtCol;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(fmtTick(val, ySpan), padL - 6, py);
  }

  // Zero line if in range
  if (yMin < 0 && yMax > 0) {
    const py0 = mapY(0);
    ctx.strokeStyle = axisCol;
    ctx.beginPath();
    ctx.moveTo(padL, py0);
    ctx.lineTo(W - padR, py0);
    ctx.stroke();
  }

  const xTicks = 6;
  for (let i = 0; i <= xTicks; i++) {
    const val = xMin + ((xMax - xMin) * i) / xTicks;
    const px = mapX(val);
    ctx.strokeStyle = gridCol;
    ctx.beginPath();
    ctx.moveTo(px, padT);
    ctx.lineTo(px, H - padB);
    ctx.stroke();

    ctx.fillStyle = txtCol;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(fmtNum(val, 0), px, H - padB + 5);
  }
  ctx.fillStyle = txtCol;
  ctx.textAlign = "right";
  ctx.textBaseline = "top";
  ctx.fillText(`Master (${act.masterUnit || "°"})`, W - padR, H - padB + 5);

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

  // Draw curves (overlays first, active on top)
  const sorted = visibleEntries.sort((a, b) => Number(a.isActive) - Number(b.isActive));
  for (const { tbl, ev, isActive } of sorted) {
    const xs = ev.curves.x;
    const ys = ev.curves[dataKey];
    ctx.save();
    ctx.strokeStyle = isActive ? cssVar(ch.colorVar) : (tbl.color || "#64748b");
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

  // Draw draggable control points on Position ('s') chart
  if (ch.key === "s") {
    act.points.forEach((pt, idx) => {
      const px = mapX(pt.masterPos);
      const py = mapY(pt.slavePos);
      const isSel = idx === state.selectedPointIdx;
      ctx.beginPath();
      ctx.arc(px, py, isSel ? 6 : 4.5, 0, Math.PI * 2);
      ctx.fillStyle = isSel ? cssVar("--cyan") : cssVar("--bg-panel");
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = isSel ? "#ffffff" : cssVar("--accent");
      ctx.stroke();
    });
  }

  // Crosshair & numeric readout (indexed on active curve's own X span!)
  const readoutEl = $(`readout-${ch.key}`);
  if (state.hoverX !== null && state.hoverX >= xMin && state.hoverX <= xMax && actEv && actEv.ok) {
    const px = mapX(state.hoverX);
    ctx.save();
    ctx.strokeStyle = cssVar("--text-muted");
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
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
      const idx = Math.max(0, Math.min(xs.length - 1, Math.round(frac * (xs.length - 1))));
      const valY = ys[idx];
      ctx.beginPath();
      ctx.arc(mapX(xs[idx]), mapY(valY), 3.5, 0, Math.PI * 2);
      ctx.fillStyle = cssVar(ch.colorVar);
      ctx.fill();

      const mu = act.masterUnit || "°";
      const su = act.slaveUnit || "mm";
      const yUnit = state.unitMode === "geometric"
        ? (ch.key === "s" ? su : ch.key === "v" ? `${su}/${mu}` : ch.key === "a" ? `${su}/${mu}²` : `${su}/${mu}³`)
        : (ch.key === "s" ? su : ch.key === "v" ? `${su}/s` : ch.key === "a" ? `${su}/s²` : `${su}/s³`);
      readoutEl.textContent = `Master=${fmtNum(xs[idx], 1)}${mu}  Slave=${fmtTick(valY, ySpan)} ${yUnit}`;
    } else {
      readoutEl.textContent = `Master=${fmtNum(state.hoverX, 1)}${act.masterUnit || "°"}`;
    }
  } else {
    readoutEl.textContent = "";
  }
}

// ---------------------------------------------------------------------------
// Canvas Mouse Interaction (Crosshair + Point Drag + Double-Click Insert)
// ---------------------------------------------------------------------------

function updateDraggedRowInputs(rowIdx, pt) {
  const row = $("pointsTbody").children[rowIdx];
  if (!row) return;
  const inputs = row.querySelectorAll("input.cell-num");
  if (inputs[0]) inputs[0].value = pt.masterPos;
  if (inputs[1]) inputs[1].value = pt.slavePos;
}

function handleDragMove(clientX, clientY) {
  const sCanvas = $("canvas-s");
  const m = state.dragStartMetrics || state.plotMetrics["s"];
  if (!m || state.dragPointIdx === null) return;

  // 5px drag deadzone so single/double clicks never jitter a point or rescale Y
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
  let newX = m.xMin + ((mx - m.padL) / m.pw) * (m.xMax - m.xMin);
  let newY = m.yMin + (1 - (my - m.padT) / m.ph) * (m.yMax - m.yMin);

  if (state.dragPointIdx === 0 || state.dragPointIdx === t.points.length - 1) {
    newX = pt.masterPos;
  } else {
    const minX = t.points[state.dragPointIdx - 1].masterPos + 1;
    const maxX = t.points[state.dragPointIdx + 1].masterPos - 1;
    newX = Math.max(minX, Math.min(maxX, newX));
  }

  pt.masterPos = Math.round(newX * 2) / 2;
  pt.slavePos = Math.round(newY * 2) / 2;
  state.hoverX = pt.masterPos;
  updateDraggedRowInputs(state.dragPointIdx, pt);
  drawAllCharts();   // Immediate 0ms visual feedback on the dragged dot
  scheduleEval();    // Live throttled curve/velocity/acc/jerk recalculation
}

function bindCanvasInteractions() {
  for (const ch of CHANNELS) {
    const canvas = $(`canvas-${ch.key}`);
    canvas.addEventListener("mousemove", (e) => {
      if (state.dragPointIdx !== null) return;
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
      if (state.dragPointIdx === null) {
        state.hoverX = null;
        drawAllCharts();
      }
    });
  }

  window.addEventListener("mousemove", (e) => {
    if (state.dragPointIdx !== null) {
      handleDragMove(e.clientX, e.clientY);
    }
  });

  // Drag & Double-click on Position ('s') canvas
  const sCanvas = $("canvas-s");
  sCanvas.addEventListener("mousedown", (e) => {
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
      renderPointsTable();
      drawAllCharts();
    }
  });

  window.addEventListener("mouseup", () => {
    if (state.dragPointIdx !== null) {
      const didMove = state.dragMoved;
      state.dragPointIdx = null;
      state.dragStartMetrics = null;
      state.dragOriginPx = null;
      state.dragMoved = false;
      if (didMove) {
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

    // Check if double-clicking on an existing control point -> delete it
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

    if (hit < 0 && state.lastHitIdx >= 0 && state.lastHitIdx < t.points.length && (performance.now() - state.lastHitTime) < 500) {
      hit = state.lastHitIdx;
    }

    if (hit >= 0) {
      state.lastHitIdx = -1;
      if (t.points.length <= 2) {
        toast("En az 2 nokta kalmalıdır.", "err");
        return;
      }
      const removed = t.points[hit];
      t.points.splice(hit, 1);
      state.selectedPointIdx = Math.min(hit, t.points.length - 1);
      renderPointsTable();
      evaluateAllAndDraw();
      toast(`Nokta silindi (X=${removed.masterPos}, Y=${removed.slavePos})`);
      return;
    }

    // Otherwise double-click on empty space -> insert a new point
    const newX = Math.round((m.xMin + ((mx - m.padL) / m.pw) * (m.xMax - m.xMin)) * 2) / 2;
    const newY = Math.round((m.yMin + (1 - (my - m.padT) / m.ph) * (m.yMax - m.yMin)) * 2) / 2;
    t.points.push({
      masterPos: newX,
      slavePos: newY,
      slaveVelo: 0,
      slaveAcc: 0,
      slaveJerk: 0,
      functionType: "MOTIONFUNCTYPE_POLYNOM5_MM",
      pointType: "MOTIONPOINTTYPE_MOTION",
    });
    t.points.sort((a, b) => a.masterPos - b.masterPos);
    state.selectedPointIdx = t.points.findIndex((p) => p.masterPos === newX && p.slavePos === newY);
    renderPointsTable();
    evaluateAllAndDraw();
    toast(`Nokta eklendi (X=${newX}, Y=${newY})`);
  });
}

function currentSyncBundle() {
  return window.CamEngine.generateSyncBundle(state.tables, state.syncMode, state.syncSamples);
}

function updateSyncModeUi() {
  $("segSyncMode").querySelectorAll(".seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.syncmode === state.syncMode);
  });
  $("wrapSyncSamples").hidden = state.syncMode !== "equidistant";
  $("inpSyncSamples").value = state.syncSamples;
}

function openSyncDialog() {
  updateSyncModeUi();
  const bundle = currentSyncBundle();
  $("syncMainPreview").value = bundle.mainSnippet;
  const fnames = Object.keys(bundle.files).sort();
  const modeLbl = state.syncMode === "equidistant" ? `Equidistant (${state.syncSamples} pt)` : "MotionFunction";
  $("syncFilesList").textContent = `[${modeLbl}] Dosyalar (${fnames.length}): ${fnames.join(", ")}`;

  if (state.syncIsLocalhost) {
    $("syncModePill").textContent = "Masaüstü Modu (Direkt Disk)";
    $("syncDesktopRow").hidden = false;
    $("syncWebRow").hidden = true;
  } else {
    const hasFsApi = typeof window.showDirectoryPicker === "function";
    $("syncModePill").textContent = hasFsApi ? "Web — File System Access" : "Web — ZIP Fallback";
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
      if (!silentIfMissing) toast(`${res.folderPath} içinde geçerli manifest.csv bulunamadı.`, "err");
      return false;
    }
    const parsed = window.CamEngine.parseSyncCsvFiles(res.files, res.meta);
    if (!parsed.length) {
      if (!silentIfMissing) toast(`${res.folderPath} klasöründe geçerli cam tablosu bulunamadı.`, "err");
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
    localStorage.setItem("cambench_sync_folder", res.folderPath);
    localStorage.setItem("cambench_sync_configured", "1");
    $("inpSyncFolder").value = res.folderPath;
    $("syncStatusDot").classList.add("synced");
    const ids = state.tables.map((t) => t.camTableId).join(", ");
    const stEl = $("syncStatusTxt");
    stEl.className = "sync-status-txt ok";
    stEl.textContent = `Yüklendi: ${res.folderPath} (${state.tables.length} tablo)`;
    renderSidebarTables();
    syncToolbarFromTable();
    renderPointsTable();
    evaluateAllAndDraw();
    toast(`${res.folderPath} klasöründen ${state.tables.length} tablo yüklendi (ID: ${ids})`);
    return true;
  } catch (err) {
    if (!silentIfMissing) toast(`Yükleme hatası: ${err.message}`, "err");
    return false;
  }
}

async function syncToDesktopFolder() {
  const folderPath = $("inpSyncFolder").value.trim() || "C:\\CamTables";
  const bundle = currentSyncBundle();
  const ids = state.tables.map((t) => t.camTableId).join(", ");
  const modeTag = state.syncMode === "equidistant" ? `Equidistant ${state.syncSamples}pt` : "MotionFunction";
  try {
    const res = await apiJson("/api/sync/write", { folderPath, files: bundle.files, meta: bundle.meta });
    localStorage.setItem("cambench_sync_folder", res.folderPath);
    localStorage.setItem("cambench_sync_configured", "1");
    localStorage.setItem("cambench_sync_mode", state.syncMode);
    localStorage.setItem("cambench_sync_samples", String(state.syncSamples));
    $("inpSyncFolder").value = res.folderPath;
    $("syncStatusDot").classList.add("synced");
    const stEl = $("syncStatusTxt");
    stEl.className = "sync-status-txt ok";
    stEl.textContent = `Eşitlendi (${new Date().toLocaleTimeString()}): ${res.folderPath} [${modeTag}]`;
    toast(`Eşitlendi → ${res.folderPath} [${modeTag}] (${state.tables.length} tablo, ID: ${ids})`);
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
      if (!silentIfMissing) toast(`${state.syncDirHandle.name}/ içinde geçerli cam tablosu bulunamadı.`, "err");
      return false;
    }
    state.tables = [];
    state.tables = parsed.map((t, i) => cloneTable(t, t.camTableId || i + 1));
    state.activeIdx = 0;
    state.selectedPointIdx = 0;
    $("syncStatusDot").classList.add("synced");
    const ids = state.tables.map((t) => t.camTableId).join(", ");
    renderSidebarTables();
    syncToolbarFromTable();
    renderPointsTable();
    evaluateAllAndDraw();
    toast(`${state.syncDirHandle.name}/ klasöründen ${state.tables.length} tablo yüklendi (ID: ${ids})`);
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
    $("syncStatusTxt").textContent = `Bağlı klasör: ${state.syncDirHandle.name} (hazır)`;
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
  const bundle = currentSyncBundle();
  const modeTag = state.syncMode === "equidistant" ? `Equidistant ${state.syncSamples}pt` : "MotionFunction";
  try {
    // Write manifest.csv and cam_id_*.csv directly into linked folder
    const keepNames = new Set(Object.keys(bundle.files));
    for (const [fname, content] of Object.entries(bundle.files)) {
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
    // Remove stale cam_id_*.csv files
    for await (const [name, handle] of state.syncDirHandle.entries()) {
      if (handle.kind === "file" && /^cam_id_\d+\.csv$/i.test(name) && !keepNames.has(name)) {
        try { await state.syncDirHandle.removeEntry(name); } catch {}
      }
    }
    const ids = state.tables.map((t) => t.camTableId).join(", ");
    $("syncStatusDot").classList.add("synced");
    const stEl = $("syncStatusTxt");
    stEl.className = "sync-status-txt ok";
    stEl.textContent = `Eşitlendi (${new Date().toLocaleTimeString()}): ${state.syncDirHandle.name}/ [${modeTag}]`;
    toast(`Eşitlendi → ${state.syncDirHandle.name}/ [${modeTag}] (${state.tables.length} tablo, ID: ${ids})`);
  } catch (err) {
    toast(`Klasöre yazma hatası: ${err.message}`, "err");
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
  await refreshExportPreview();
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
  const samples = Math.max(16, parseInt($("inpExportSamples").value, 10) || 360);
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

  // Toolbar bindings
  for (const id of [
    "inpTableName", "inpTableId", "chkPeriodic",
    "inpMasterVelo", "selMasterUnit", "selSlaveUnit",
    "inpVeloLimit", "inpAccLimit", "inpJerkLimit",
  ]) {
    $(id).addEventListener("input", onToolbarChange);
    $(id).addEventListener("change", onToolbarChange);
  }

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
    const t = activeTable();
    const last = t.points[t.points.length - 1];
    t.points.push({
      masterPos: (last ? last.masterPos : 0) + 60,
      slavePos: last ? last.slavePos : 0,
      slaveVelo: 0,
      slaveAcc: 0,
      slaveJerk: 0,
      functionType: "MOTIONFUNCTYPE_POLYNOM5_MM",
      pointType: "MOTIONPOINTTYPE_REST",
    });
    state.selectedPointIdx = t.points.length - 1;
    renderPointsTable();
    evaluateAllAndDraw();
  };

  $("btnInsertMid").onclick = () => {
    const t = activeTable();
    const i = Math.min(state.selectedPointIdx, t.points.length - 2);
    const p0 = t.points[i];
    const p1 = t.points[i + 1];
    const mid = {
      masterPos: Math.round(((p0.masterPos + p1.masterPos) / 2) * 100) / 100,
      slavePos: Math.round(((p0.slavePos + p1.slavePos) / 2) * 100) / 100,
      slaveVelo: 0,
      slaveAcc: 0,
      slaveJerk: 0,
      functionType: p0.functionType,
      pointType: "MOTIONPOINTTYPE_MOTION",
    };
    t.points.splice(i + 1, 0, mid);
    state.selectedPointIdx = i + 1;
    renderPointsTable();
    evaluateAllAndDraw();
  };

  $("btnDeletePoint").onclick = () => {
    const t = activeTable();
    if (t.points.length <= 2) {
      toast("En az 2 nokta kalmalıdır.", "err");
      return;
    }
    t.points.splice(state.selectedPointIdx, 1);
    state.selectedPointIdx = Math.min(state.selectedPointIdx, t.points.length - 1);
    renderPointsTable();
    evaluateAllAndDraw();
  };

  // Save & Load JSON project
  $("btnSaveProject").onclick = () => {
    const payload = {
      product: "CamBench",
      version: "1.0.0",
      tables: state.tables,
    };
    downloadBlob(
      new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }),
      "CamBench_Project.cambench.json"
    );
    toast("Proje kaydedildi.");
  };

  $("btnLoadProject").onclick = () => $("fileProjectInput").click();
  $("fileProjectInput").onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.tables) || !data.tables.length) throw new Error("Geçersiz CamBench proje dosyası.");
      state.tables = data.tables.map((t, i) => cloneTable(t, t.camTableId || i + 1));
      selectTable(0);
      toast(`Proje yüklendi (${state.tables.length} tablo)`);
    } catch (err) {
      toast(err.message, "err");
    }
    e.target.value = "";
  };

  // Sync Guide dialog events
  $("segSyncMode").querySelectorAll(".seg-btn").forEach((btn) => {
    btn.onclick = () => {
      state.syncMode = btn.dataset.syncmode;
      localStorage.setItem("cambench_sync_mode", state.syncMode);
      updateSyncModeUi();
      const bundle = currentSyncBundle();
      const fnames = Object.keys(bundle.files).sort();
      const modeLbl = state.syncMode === "equidistant" ? `Equidistant (${state.syncSamples} pt)` : "MotionFunction";
      $("syncFilesList").textContent = `[${modeLbl}] Dosyalar (${fnames.length}): ${fnames.join(", ")}`;
    };
  });
  $("inpSyncSamples").oninput = () => {
    const n = parseInt($("inpSyncSamples").value, 10);
    if (Number.isFinite(n) && n >= 16) {
      state.syncSamples = Math.min(2048, n);
      localStorage.setItem("cambench_sync_samples", String(state.syncSamples));
    }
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
    const bundle = currentSyncBundle();
    downloadBlob(window.CamEngine.buildZipBlob(bundle.files), "CamTables_Sync.zip");
    toast("CamTables_Sync.zip indirildi — C:\\CamTables içine çıkarın.");
  };
  $("btnDownloadSyncFb").onclick = () => {
    const bundle = currentSyncBundle();
    downloadBlob(new Blob([bundle.fbPouXml], { type: "application/xml;charset=utf-8" }), "FB_SyncCamTablesFromCsv.TcPOU");
    toast("FB_SyncCamTablesFromCsv.TcPOU indirildi.");
  };
  $("btnCopySyncMain").onclick = async () => {
    const bundle = currentSyncBundle();
    await navigator.clipboard.writeText(bundle.mainSnippet);
    toast("MAIN örnek kodu panoya kopyalandı.");
  };

  // Export dialog events
  $("btnOpenStExport").onclick = () => openExportDialog("motion_function");
  $("btnOpenCsvExport").onclick = () => openExportDialog("csv_equidistant");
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
    await navigator.clipboard.writeText(state.exportContent || "");
    toast("Panoya kopyalandı.");
  };

  $("btnDownloadText").onclick = () => {
    const isCsv = state.exportKind.startsWith("csv_");
    const ext = isCsv ? "csv" : "st";
    const fname = isCsv ? `${activeTable().name || "CamTable"}.csv` : "CamBench_TwinCAT3.st";
    downloadBlob(new Blob([state.exportContent], { type: "text/plain;charset=utf-8" }), fname);
    toast(`${fname} indirildi.`);
  };

  $("btnDownloadTcZip").onclick = () => {
    const tables = $("chkExportAll").checked ? state.tables : [activeTable()];
    const samples = Math.max(16, parseInt($("inpExportSamples").value, 10) || 360);
    const mode = state.exportKind === "equidistant" ? "equidistant" : "motion_function";
    const files = window.CamEngine.generateTwinCatXml(tables, mode, samples);
    const blob = window.CamEngine.buildZipBlob(files);
    downloadBlob(blob, "CamBench_TwinCAT3_Export.zip");
    toast("TwinCAT .TcGVL + .TcPOU (ZIP) indirildi.");
  };

  bindCanvasInteractions();
  window.addEventListener("resize", drawAllCharts);
}

init().catch((err) => toast(err.message, "err"));
