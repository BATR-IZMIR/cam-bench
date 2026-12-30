/* ============================================================================
   CamBench — Client-Side VDI 2143 Electronic Cam Engine & TwinCAT 3 Exporters
   100% zero-dependency browser & Node.js compatible (works on GitHub Pages and
   inside CamBench.exe with zero server round-trip latency).
   ============================================================================ */

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.CamEngine = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MOTION_FUNCTION_TYPES = {
    MOTIONFUNCTYPE_POLYNOM1: { id: 1, label: "Polynom 1 (Doğrusal)", short: "Poly1", uses_velo: false, uses_acc: false, uses_jerk: false },
    MOTIONFUNCTYPE_POLYNOM3: { id: 3, label: "Polynom 3 (Rest-Rest)", short: "Poly3 (R-R)", uses_velo: false, uses_acc: false, uses_jerk: false },
    MOTIONFUNCTYPE_POLYNOM3_VV: { id: 40, label: "Polynom 3 (Velo-Velo)", short: "Poly3 (V-V)", uses_velo: true, uses_acc: false, uses_jerk: false },
    MOTIONFUNCTYPE_POLYNOM5: { id: 5, label: "Polynom 5 (Rest-Rest)", short: "Poly5 (R-R)", uses_velo: false, uses_acc: false, uses_jerk: false },
    MOTIONFUNCTYPE_POLYNOM5_MM: { id: 15, label: "Polynom 5 (Motion-Motion)", short: "Poly5 (M-M)", uses_velo: true, uses_acc: true, uses_jerk: false },
    MOTIONFUNCTYPE_POLYNOM7_MM: { id: 24, label: "Polynom 7 (Motion-Motion + Jerk)", short: "Poly7 (Jerk)", uses_velo: true, uses_acc: true, uses_jerk: true },
    MOTIONFUNCTYPE_SINUSLINIE: { id: 10, label: "Sinüs Eğrisi (Basit Harmonik)", short: "Sinus", uses_velo: false, uses_acc: false, uses_jerk: false },
    MOTIONFUNCTYPE_MODSINUSLINIE: { id: 11, label: "Modifiye Sinüs (VDI 2143)", short: "ModSin", uses_velo: false, uses_acc: false, uses_jerk: false },
    MOTIONFUNCTYPE_BESTEHORN: { id: 12, label: "Bestehorn / Modifiye Yamuk", short: "Bestehorn", uses_velo: false, uses_acc: false, uses_jerk: false },
    MOTIONFUNCTYPE_BESCHLTRAPEZ: { id: 13, label: "İvme Yamuğu (VDI 2143)", short: "AccTrapez", uses_velo: false, uses_acc: false, uses_jerk: false },
    MOTIONFUNCTYPE_SPLINE_NATURAL: { id: 101, label: "Kübik Spline (Doğal)", short: "Spline (Nat)", uses_velo: false, uses_acc: false, uses_jerk: false },
    MOTIONFUNCTYPE_SPLINE_PERIODIC: { id: 103, label: "Kübik Spline (Periyodik)", short: "Spline (Per)", uses_velo: false, uses_acc: false, uses_jerk: false },
  };

  const MOTION_POINT_TYPES = {
    MOTIONPOINTTYPE_REST: { id: 0x0001, label: "Rest (Durma)" },
    MOTIONPOINTTYPE_VELOCITY: { id: 0x0002, label: "Velocity (Sabit Hız)" },
    MOTIONPOINTTYPE_TURN: { id: 0x0004, label: "Turn (Dönüş)" },
    MOTIONPOINTTYPE_MOTION: { id: 0x0008, label: "Motion (Hareket)" },
  };

  // -------------------------------------------------------------------------
  // Normalized VDI 2143 Laws (u in [0, 1] -> [f, f', f'', f'''])
  // -------------------------------------------------------------------------

  function evalPoly1(u) {
    return [u, 1.0, 0.0, 0.0];
  }

  function evalPoly3RR(u) {
    return [
      3 * u * u - 2 * u * u * u,
      6 * u - 6 * u * u,
      6 - 12 * u,
      -12,
    ];
  }

  function evalPoly5RR(u) {
    const u2 = u * u, u3 = u2 * u, u4 = u3 * u, u5 = u4 * u;
    return [
      10 * u3 - 15 * u4 + 6 * u5,
      30 * u2 - 60 * u3 + 30 * u4,
      60 * u - 180 * u2 + 120 * u3,
      60 - 360 * u + 360 * u2,
    ];
  }

  function evalSinus(u) {
    const pi = Math.PI;
    return [
      0.5 * (1 - Math.cos(pi * u)),
      0.5 * pi * Math.sin(pi * u),
      0.5 * pi * pi * Math.cos(pi * u),
      -0.5 * pi * pi * pi * Math.sin(pi * u),
    ];
  }

  function evalModSinus(u) {
    const pi = Math.PI;
    const c = pi / (4 + pi);
    if (u <= 0.125) {
      const th = 4 * pi * u;
      return [
        c * (u - Math.sin(th) / (4 * pi)),
        c * (1 - Math.cos(th)),
        c * 4 * pi * Math.sin(th),
        c * 16 * pi * pi * Math.cos(th),
      ];
    }
    if (u <= 0.875) {
      const aMax = 4 * pi * c;
      const w = (4 * pi) / 3;
      const f1 = c * (0.125 - 1 / (4 * pi));
      const fp1 = c;
      const du = u - 0.125;
      return [
        f1 + fp1 * du + (aMax / (w * w)) * (1 - Math.cos(w * du)),
        fp1 + (aMax / w) * Math.sin(w * du),
        aMax * Math.cos(w * du),
        -aMax * w * Math.sin(w * du),
      ];
    }
    const [fm, fpm, fppm, fpppm] = evalModSinus(1 - u);
    return [1 - fm, fpm, -fppm, fpppm];
  }

  function evalBestehorn(u) {
    const pi = Math.PI;
    const ca = (8 * pi) / (pi + 2);
    const w = 4 * pi;
    if (u <= 0.125) {
      return [
        (ca / w) * (u - Math.sin(w * u) / w),
        (ca / w) * (1 - Math.cos(w * u)),
        ca * Math.sin(w * u),
        ca * w * Math.cos(w * u),
      ];
    }
    if (u <= 0.375) {
      const du = u - 0.125;
      const v1 = ca / w;
      const s1 = (ca / w) * (0.125 - 1 / w);
      return [s1 + v1 * du + 0.5 * ca * du * du, v1 + ca * du, ca, 0];
    }
    if (u <= 0.5) {
      const du = u - 0.375;
      const v1 = ca / w;
      const s1 = (ca / w) * (0.125 - 1 / w);
      const v2 = v1 + ca * 0.25;
      const s2 = s1 + v1 * 0.25 + 0.5 * ca * 0.0625;
      return [
        s2 + v2 * du + (ca / (w * w)) * (1 - Math.cos(w * du)),
        v2 + (ca / w) * Math.sin(w * du),
        ca * Math.cos(w * du),
        -ca * w * Math.sin(w * du),
      ];
    }
    const [fm, fpm, fppm, fpppm] = evalBestehorn(1 - u);
    return [1 - fm, fpm, -fppm, fpppm];
  }

  function evalAccTrapezoid(u) {
    const ca = 16 / 3;
    if (u <= 0.125) {
      return [
        (4 / 3) * ca * u * u * u,
        4 * ca * u * u,
        8 * ca * u,
        8 * ca,
      ];
    }
    if (u <= 0.375) {
      const du = u - 0.125;
      const v1 = 4 * ca * 0.015625;
      const s1 = (4 / 3) * ca * 0.001953125;
      return [s1 + v1 * du + 0.5 * ca * du * du, v1 + ca * du, ca, 0];
    }
    if (u <= 0.5) {
      const du = u - 0.375;
      const v1 = 4 * ca * 0.015625;
      const s1 = (4 / 3) * ca * 0.001953125;
      const v2 = v1 + ca * 0.25;
      const s2 = s1 + v1 * 0.25 + 0.5 * ca * 0.0625;
      return [
        s2 + v2 * du + 0.5 * ca * du * du - (4 / 3) * ca * du * du * du,
        v2 + ca * du - 4 * ca * du * du,
        ca - 8 * ca * du,
        -8 * ca,
      ];
    }
    const [fm, fpm, fppm, fpppm] = evalAccTrapezoid(1 - u);
    return [1 - fm, fpm, -fppm, fpppm];
  }

  // -------------------------------------------------------------------------
  // Hermite Polynomials (3, 5, 7)
  // -------------------------------------------------------------------------

  function evalHermite3(u, dx, y0, y1, v0, v1) {
    const dy = y1 - y0, m0 = v0 * dx, m1 = v1 * dx;
    const c0 = y0, c1 = m0, c2 = 3 * dy - 2 * m0 - m1, c3 = -2 * dy + m0 + m1;
    return [
      ((c3 * u + c2) * u + c1) * u + c0,
      ((3 * c3 * u + 2 * c2) * u + c1) / dx,
      (6 * c3 * u + 2 * c2) / (dx * dx),
      (6 * c3) / (dx * dx * dx),
    ];
  }

  function evalHermite5(u, dx, y0, y1, v0, v1, a0, a1) {
    const dy = y1 - y0, m0 = v0 * dx, m1 = v1 * dx, k0 = a0 * dx * dx, k1 = a1 * dx * dx;
    const c0 = y0, c1 = m0, c2 = 0.5 * k0;
    const c3 = 10 * dy - 6 * m0 - 4 * m1 - 1.5 * k0 + 0.5 * k1;
    const c4 = -15 * dy + 8 * m0 + 7 * m1 + 1.5 * k0 - k1;
    const c5 = 6 * dy - 3 * m0 - 3 * m1 - 0.5 * k0 + 0.5 * k1;
    return [
      ((((c5 * u + c4) * u + c3) * u + c2) * u + c1) * u + c0,
      ((((5 * c5 * u + 4 * c4) * u + 3 * c3) * u + 2 * c2) * u + c1) / dx,
      (((20 * c5 * u + 12 * c4) * u + 6 * c3) * u + 2 * c2) / (dx * dx),
      ((60 * c5 * u + 24 * c4) * u + 6 * c3) / (dx * dx * dx),
    ];
  }

  function evalHermite7(u, dx, y0, y1, v0, v1, a0, a1, j0, j1) {
    const dy = y1 - y0, m0 = v0 * dx, m1 = v1 * dx;
    const k0 = a0 * dx * dx, k1 = a1 * dx * dx;
    const q0 = j0 * dx * dx * dx, q1 = j1 * dx * dx * dx;
    const c0 = y0, c1 = m0, c2 = 0.5 * k0, c3 = q0 / 6;
    const r0 = dy - c1 - c2 - c3;
    const r1 = m1 - c1 - 2 * c2 - 3 * c3;
    const r2 = k1 - 2 * c2 - 6 * c3;
    const r3 = q1 - 6 * c3;
    const c4 = 35 * r0 - 15 * r1 + 2.5 * r2 - r3 / 6;
    const c5 = -84 * r0 + 39 * r1 - 7 * r2 + 0.5 * r3;
    const c6 = 70 * r0 - 34 * r1 + 6.5 * r2 - 0.5 * r3;
    const c7 = -20 * r0 + 10 * r1 - 2 * r2 + r3 / 6;
    return [
      ((((((c7 * u + c6) * u + c5) * u + c4) * u + c3) * u + c2) * u + c1) * u + c0,
      ((((((7 * c7 * u + 6 * c6) * u + 5 * c5) * u + 4 * c4) * u + 3 * c3) * u + 2 * c2) * u + c1) / dx,
      (((((42 * c7 * u + 30 * c6) * u + 20 * c5) * u + 12 * c4) * u + 6 * c3) * u + 2 * c2) / (dx * dx),
      ((((210 * c7 * u + 120 * c6) * u + 60 * c5) * u + 24 * c4) * u + 6 * c3) / (dx * dx * dx),
    ];
  }

  // -------------------------------------------------------------------------
  // Cubic Spline Solver (Natural & Periodic)
  // -------------------------------------------------------------------------

  function solveLinearSystem(A, b) {
    const n = b.length;
    const M = A.map((row, i) => [...row, b[i]]);
    for (let col = 0; col < n; col++) {
      let piv = col;
      for (let r = col + 1; r < n; r++) {
        if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
      }
      if (Math.abs(M[piv][col]) < 1e-14) continue;
      [M[col], M[piv]] = [M[piv], M[col]];
      const div = M[col][col];
      for (let j = col; j <= n; j++) M[col][j] /= div;
      for (let r = 0; r < n; r++) {
        if (r !== col && Math.abs(M[r][col]) > 1e-15) {
          const factor = M[r][col];
          for (let j = col; j <= n; j++) M[r][j] -= factor * M[col][j];
        }
      }
    }
    return M.map((row) => row[n]);
  }

  function computeCubicSplineSecondDerivs(xs, ys, periodic) {
    const n = xs.length;
    if (n < 3) return new Array(n).fill(0);
    const h = [];
    for (let i = 0; i < n - 1; i++) h.push(xs[i + 1] - xs[i]);

    if (!periodic) {
      const m = n - 2;
      const A = Array.from({ length: m }, () => new Array(m).fill(0));
      const b = new Array(m).fill(0);
      for (let i = 0; i < m; i++) {
        if (i > 0) A[i][i - 1] = h[i];
        A[i][i] = 2 * (h[i] + h[i + 1]);
        if (i < m - 1) A[i][i + 1] = h[i + 1];
        b[i] = 6 * ((ys[i + 2] - ys[i + 1]) / h[i + 1] - (ys[i + 1] - ys[i]) / h[i]);
      }
      return [0, ...solveLinearSystem(A, b), 0];
    }

    const m = n - 1;
    const A = Array.from({ length: m }, () => new Array(m).fill(0));
    const b = new Array(m).fill(0);
    for (let i = 0; i < m; i++) {
      const hPrev = h[(i - 1 + m) % m];
      const hCurr = h[i];
      A[i][(i - 1 + m) % m] = hPrev;
      A[i][i] = 2 * (hPrev + hCurr);
      A[i][(i + 1) % m] = hCurr;
      const slopeCurr = (ys[i + 1] - ys[i]) / hCurr;
      const slopePrev = i === 0 ? (ys[n - 1] - ys[n - 2]) / h[m - 1] : (ys[i] - ys[i - 1]) / hPrev;
      b[i] = 6 * (slopeCurr - slopePrev);
    }
    const sol = solveLinearSystem(A, b);
    return [...sol, sol[0]];
  }

  function evalSplineSegment(u, dx, y0, y1, m0, m1) {
    const t = u * dx, s = dx - t;
    return [
      (m0 * s * s * s + m1 * t * t * t) / (6 * dx) + (y0 / dx - (m0 * dx) / 6) * s + (y1 / dx - (m1 * dx) / 6) * t,
      (-m0 * s * s + m1 * t * t) / (2 * dx) + (y1 - y0) / dx - ((m1 - m0) * dx) / 6,
      (m0 * s + m1 * t) / dx,
      (m1 - m0) / dx,
    ];
  }

  // -------------------------------------------------------------------------
  // Main Cam Table Evaluator
  // -------------------------------------------------------------------------

  function normalizePoints(points) {
    const cleaned = (points || []).map((pt, idx) => ({
      pointIndex: idx + 1,
      masterPos: Number(pt.masterPos ?? 0),
      slavePos: Number(pt.slavePos ?? 0),
      slaveVelo: Number(pt.slaveVelo ?? 0),
      slaveAcc: Number(pt.slaveAcc ?? 0),
      slaveJerk: Number(pt.slaveJerk ?? 0),
      functionType: MOTION_FUNCTION_TYPES[pt.functionType] ? pt.functionType : "MOTIONFUNCTYPE_POLYNOM5_MM",
      pointType: MOTION_POINT_TYPES[pt.pointType] ? pt.pointType : "MOTIONPOINTTYPE_MOTION",
      customVelo: Boolean(pt.customVelo),
      customAcc: Boolean(pt.customAcc),
    }));
    cleaned.sort((a, b) => a.masterPos - b.masterPos);
    cleaned.forEach((p, idx) => (p.pointIndex = idx + 1));
    return cleaned;
  }

  /**
   * Beckhoff TE1510-compatible automatic boundary derivative solver for PointType:
   * - REST:     Y' = 0, Y'' = 0, Y''' = 0
   * - VELOCITY: Y'' = 0, Y''' = 0; Y' tracks adjacent POLYNOM1 slope or 3-point parabolic slope (unless customVelo)
   * - MOTION:   Y' and Y'' follow smooth C2 cubic spline derivatives (unless customVelo / customAcc)
   * - TURN:     Y' = 0; Y'' solves C3 continuous-jerk reversal across the turning peak (unless customAcc)
   */
  function recomputePointDerivatives(table) {
    const rawPts = table && Array.isArray(table.points) ? table.points : [];
    const n = rawPts.length;
    if (n === 0) return rawPts;

    // Work in MasterPos order without mutating array order mid-typing
    const ordered = rawPts
      .map((p, origIdx) => ({ p, origIdx }))
      .sort((a, b) => Number(a.p.masterPos ?? 0) - Number(b.p.masterPos ?? 0));
    const pts = ordered.map((o) => o.p);

    // Always enforce hard zero constraints first
    for (const p of pts) {
      if (p.pointType === "MOTIONPOINTTYPE_REST") {
        p.slaveVelo = 0;
        p.slaveAcc = 0;
        p.slaveJerk = 0;
      } else if (p.pointType === "MOTIONPOINTTYPE_TURN") {
        p.slaveVelo = 0;
      } else if (p.pointType === "MOTIONPOINTTYPE_VELOCITY") {
        p.slaveAcc = 0;
        p.slaveJerk = 0;
      }
    }

    if (n < 2) return rawPts;
    for (let i = 0; i < n - 1; i++) {
      if (Number(pts[i + 1].masterPos) - Number(pts[i].masterPos) <= 1e-9) {
        return rawPts;
      }
    }

    const xs = pts.map((p) => Number(p.masterPos));
    const ys = pts.map((p) => Number(p.slavePos));
    const periodic = Boolean(table.periodic ?? true);
    const closedY = periodic && n >= 3 && Math.abs(ys[n - 1] - ys[0]) < 1e-6;

    // Precompute C2 cubic spline slopes & curvatures for MOTION points
    const mSpline = computeCubicSplineSecondDerivs(xs, ys, closedY);
    const vSpline = new Array(n).fill(0);
    for (let i = 0; i < n - 1; i++) {
      const dx = xs[i + 1] - xs[i];
      const dy = ys[i + 1] - ys[i];
      vSpline[i] = dy / dx - ((2 * mSpline[i] + mSpline[i + 1]) * dx) / 6;
    }
    {
      const dxLast = xs[n - 1] - xs[n - 2];
      const dyLast = ys[n - 1] - ys[n - 2];
      vSpline[n - 1] = closedY
        ? vSpline[0]
        : dyLast / dxLast + ((mSpline[n - 2] + 2 * mSpline[n - 1]) * dxLast) / 6;
    }

    // Pass 1: VELOCITY and MOTION points
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      if (p.pointType === "MOTIONPOINTTYPE_VELOCITY") {
        if (!p.customVelo) {
          let v = 0;
          const outLinear = i < n - 1 && p.functionType === "MOTIONFUNCTYPE_POLYNOM1";
          const inLinear = i > 0 && pts[i - 1].functionType === "MOTIONFUNCTYPE_POLYNOM1";
          const wrapInLinear = i === 0 && periodic && n >= 2 && pts[n - 2].functionType === "MOTIONFUNCTYPE_POLYNOM1";
          if (outLinear) {
            v = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]);
          } else if (inLinear) {
            v = (ys[i] - ys[i - 1]) / (xs[i] - xs[i - 1]);
          } else if (wrapInLinear) {
            v = (ys[n - 1] - ys[n - 2]) / (xs[n - 1] - xs[n - 2]);
          } else if (i > 0 && i < n - 1) {
            const h1 = xs[i] - xs[i - 1];
            const h2 = xs[i + 1] - xs[i];
            const d1 = (ys[i] - ys[i - 1]) / h1;
            const d2 = (ys[i + 1] - ys[i]) / h2;
            v = (h2 * d1 + h1 * d2) / (h1 + h2);
          } else if (closedY) {
            const h1 = xs[n - 1] - xs[n - 2];
            const h2 = xs[1] - xs[0];
            const d1 = (ys[n - 1] - ys[n - 2]) / h1;
            const d2 = (ys[1] - ys[0]) / h2;
            v = (h2 * d1 + h1 * d2) / (h1 + h2);
          } else if (i === 0) {
            v = (ys[1] - ys[0]) / (xs[1] - xs[0]);
          } else {
            v = (ys[n - 1] - ys[n - 2]) / (xs[n - 1] - xs[n - 2]);
          }
          p.slaveVelo = roundN(v, 6);
        }
      } else if (p.pointType === "MOTIONPOINTTYPE_MOTION") {
        if (!p.customVelo) p.slaveVelo = roundN(vSpline[i], 6);
        if (!p.customAcc) p.slaveAcc = roundN(mSpline[i], 6);
      } else if (p.pointType === "MOTIONPOINTTYPE_TURN") {
        if (!p.customAcc) p.slaveAcc = 0;
      }
    }

    // Pass 2: TURN points (C3 continuous-jerk reversal acceleration across peak)
    const hasAutoTurn = pts.some((p) => p.pointType === "MOTIONPOINTTYPE_TURN" && !p.customAcc);
    if (hasAutoTurn) {
      for (let iter = 0; iter < 4; iter++) {
        for (let i = 0; i < n; i++) {
          const p = pts[i];
          if (p.pointType !== "MOTIONPOINTTYPE_TURN" || p.customAcc) continue;
          let aTurn = 0;
          if (i > 0 && i < n - 1) {
            const dx1 = xs[i] - xs[i - 1], dy1 = ys[i] - ys[i - 1];
            const dx2 = xs[i + 1] - xs[i], dy2 = ys[i + 1] - ys[i];
            const vPrev = Number(pts[i - 1].slaveVelo) || 0, aPrev = Number(pts[i - 1].slaveAcc) || 0;
            const vNext = Number(pts[i + 1].slaveVelo) || 0, aNext = Number(pts[i + 1].slaveAcc) || 0;
            const rRight = (60 * dy2 - 24 * vNext * dx2 + 3 * aNext * dx2 * dx2) / (dx2 * dx2 * dx2);
            const rLeft = (60 * dy1 - 24 * vPrev * dx1 - 3 * aPrev * dx1 * dx1) / (dx1 * dx1 * dx1);
            aTurn = (rRight - rLeft) / (9 * (1 / dx1 + 1 / dx2));
          } else if (closedY) {
            const dx1 = xs[n - 1] - xs[n - 2], dy1 = ys[n - 1] - ys[n - 2];
            const dx2 = xs[1] - xs[0], dy2 = ys[1] - ys[0];
            const vPrev = Number(pts[n - 2].slaveVelo) || 0, aPrev = Number(pts[n - 2].slaveAcc) || 0;
            const vNext = Number(pts[1].slaveVelo) || 0, aNext = Number(pts[1].slaveAcc) || 0;
            const rRight = (60 * dy2 - 24 * vNext * dx2 + 3 * aNext * dx2 * dx2) / (dx2 * dx2 * dx2);
            const rLeft = (60 * dy1 - 24 * vPrev * dx1 - 3 * aPrev * dx1 * dx1) / (dx1 * dx1 * dx1);
            aTurn = (rRight - rLeft) / (9 * (1 / dx1 + 1 / dx2));
          } else if (i === 0) {
            const dx = xs[1] - xs[0], dy = ys[1] - ys[0];
            const v1 = Number(pts[1].slaveVelo) || 0, a1 = Number(pts[1].slaveAcc) || 0;
            aTurn = (20 * dy - 8 * v1 * dx + a1 * dx * dx) / (3 * dx * dx);
          } else {
            const dx = xs[n - 1] - xs[n - 2], dy = ys[n - 1] - ys[n - 2];
            const v0 = Number(pts[n - 2].slaveVelo) || 0, a0 = Number(pts[n - 2].slaveAcc) || 0;
            aTurn = (-20 * dy + 8 * v0 * dx + a0 * dx * dx) / (3 * dx * dx);
          }
          p.slaveAcc = roundN(aTurn, 6);
        }
      }
    }

    return rawPts;
  }

  const LAW_MAP = {
    MOTIONFUNCTYPE_POLYNOM1: evalPoly1,
    MOTIONFUNCTYPE_POLYNOM3: evalPoly3RR,
    MOTIONFUNCTYPE_POLYNOM5: evalPoly5RR,
    MOTIONFUNCTYPE_SINUSLINIE: evalSinus,
    MOTIONFUNCTYPE_MODSINUSLINIE: evalModSinus,
    MOTIONFUNCTYPE_BESTEHORN: evalBestehorn,
    MOTIONFUNCTYPE_BESCHLTRAPEZ: evalAccTrapezoid,
  };

  function evalSegment(p0, p1, u, splineM) {
    const dx = p1.masterPos - p0.masterPos;
    if (dx <= 1e-12) return [p0.slavePos, p0.slaveVelo, p0.slaveAcc, p0.slaveJerk];
    const ft = p0.functionType;
    const y0 = p0.slavePos, y1 = p1.slavePos, dy = y1 - y0;

    if (ft === "MOTIONFUNCTYPE_POLYNOM5_MM") {
      return evalHermite5(u, dx, y0, y1, p0.slaveVelo, p1.slaveVelo, p0.slaveAcc, p1.slaveAcc);
    }
    if (ft === "MOTIONFUNCTYPE_POLYNOM7_MM") {
      return evalHermite7(u, dx, y0, y1, p0.slaveVelo, p1.slaveVelo, p0.slaveAcc, p1.slaveAcc, p0.slaveJerk, p1.slaveJerk);
    }
    if (ft === "MOTIONFUNCTYPE_POLYNOM3_VV") {
      return evalHermite3(u, dx, y0, y1, p0.slaveVelo, p1.slaveVelo);
    }
    if ((ft === "MOTIONFUNCTYPE_SPLINE_NATURAL" || ft === "MOTIONFUNCTYPE_SPLINE_PERIODIC") && splineM) {
      return evalSplineSegment(u, dx, y0, y1, splineM[0], splineM[1]);
    }
    const fn = LAW_MAP[ft] || evalPoly5RR;
    const [f, fp, fpp, fppp] = fn(u);
    return [y0 + dy * f, (dy / dx) * fp, (dy / (dx * dx)) * fpp, (dy / (dx * dx * dx)) * fppp];
  }

  function roundN(v, n) {
    const p = Math.pow(10, n);
    return Math.round(v * p) / p;
  }

  function evaluateCamTable(table, samples = 361) {
    const pts = normalizePoints(table.points || []);
    let masterVelo = Number(table.masterVelo ?? 360);
    if (!Number.isFinite(masterVelo) || masterVelo <= 0) masterVelo = 1;
    const periodic = Boolean(table.periodic ?? true);
    samples = Math.max(16, Math.min(4000, Math.round(samples)));

    if (pts.length < 2) {
      return { ok: false, error: "En az 2 cam noktası gereklidir.", points: pts };
    }
    for (let i = 0; i < pts.length - 1; i++) {
      if (pts[i + 1].masterPos <= pts[i].masterPos + 1e-9) {
        return {
          ok: false,
          error: `MasterPos kesinlikle artan olmalıdır (Nokta ${i + 1} ve ${i + 2} çakışıyor).`,
          points: pts,
        };
      }
    }

    const xsAll = pts.map((p) => p.masterPos);
    const ysAll = pts.map((p) => p.slavePos);
    const splineNat = computeCubicSplineSecondDerivs(xsAll, ysAll, false);
    const splinePer = computeCubicSplineSecondDerivs(xsAll, ysAll, true);

    const xMin = pts[0].masterPos;
    const xMax = pts[pts.length - 1].masterPos;
    const span = xMax - xMin;
    const mv2 = masterVelo * masterVelo;
    const mv3 = mv2 * masterVelo;

    const outX = [], outS = [], outV = [], outA = [], outJ = [], outVg = [], outAg = [], outJg = [];
    let segIdx = 0;
    const numSegs = pts.length - 1;

    for (let i = 0; i < samples; i++) {
      const x = xMin + (span * i) / (samples - 1);
      while (segIdx < numSegs - 1 && x > pts[segIdx + 1].masterPos) segIdx++;
      const p0 = pts[segIdx], p1 = pts[segIdx + 1];
      const u = Math.max(0, Math.min(1, (x - p0.masterPos) / (p1.masterPos - p0.masterPos)));
      const sm = p0.functionType === "MOTIONFUNCTYPE_SPLINE_NATURAL"
        ? [splineNat[segIdx], splineNat[segIdx + 1]]
        : p0.functionType === "MOTIONFUNCTYPE_SPLINE_PERIODIC"
          ? [splinePer[segIdx], splinePer[segIdx + 1]]
          : null;
      const [s, vg, ag, jg] = evalSegment(p0, p1, u, sm);
      outX.push(roundN(x, 6));
      outS.push(roundN(s, 6));
      outVg.push(roundN(vg, 6));
      outAg.push(roundN(ag, 6));
      outJg.push(roundN(jg, 6));
      outV.push(roundN(vg * masterVelo, 6));
      outA.push(roundN(ag * mv2, 6));
      outJ.push(roundN(jg * mv3, 6));
    }

    // Continuity checks
    const continuityIssues = [];
    let c0 = true, c1 = true, c2 = true;
    const segBounds = [];
    for (let i = 0; i < numSegs; i++) {
      const p0 = pts[i], p1 = pts[i + 1];
      const sm = p0.functionType === "MOTIONFUNCTYPE_SPLINE_NATURAL"
        ? [splineNat[i], splineNat[i + 1]]
        : p0.functionType === "MOTIONFUNCTYPE_SPLINE_PERIODIC"
          ? [splinePer[i], splinePer[i + 1]]
          : null;
      segBounds.push([evalSegment(p0, p1, 0, sm), evalSegment(p0, p1, 1, sm)]);
    }

    for (let i = 0; i < numSegs - 1; i++) {
      const left = segBounds[i][1], right = segBounds[i + 1][0];
      const dv = Math.abs(right[1] - left[1]) * masterVelo;
      const da = Math.abs(right[2] - left[2]) * mv2;
      if (dv > 1e-3) {
        c1 = false;
        continuityIssues.push({ pointIndex: i + 2, masterPos: pts[i + 1].masterPos, level: "C1", message: `Nokta ${i + 2} (X=${pts[i + 1].masterPos.toFixed(2)}): Hız sıçraması Δv=${dv.toFixed(2)}` });
      }
      if (da > 1e-2) {
        c2 = false;
        continuityIssues.push({ pointIndex: i + 2, masterPos: pts[i + 1].masterPos, level: "C2", message: `Nokta ${i + 2} (X=${pts[i + 1].masterPos.toFixed(2)}): İvme sıçraması Δa=${da.toFixed(2)}` });
      }
    }
    if (periodic) {
      const s0 = segBounds[0][0], s1 = segBounds[numSegs - 1][1];
      const dsWrap = Math.abs(s1[0] - s0[0]);
      const dvWrap = Math.abs(s1[1] - s0[1]) * masterVelo;
      const daWrap = Math.abs(s1[2] - s0[2]) * mv2;
      if ((table.slaveUnit || "mm") === "mm" && dsWrap > 1e-3) {
        c0 = false;
        continuityIssues.push({
          pointIndex: 1,
          masterPos: xMin,
          level: "C0-Periodic",
          message: `Periyodik doğrusal tabloda başlangıç/bitiş pozisyon farkı Δs=${dsWrap.toFixed(2)} mm`,
        });
      }
      if (dvWrap > 1e-3) {
        c1 = false;
        continuityIssues.push({ pointIndex: 1, masterPos: xMin, level: "C1-Periodic", message: `Periyodik geçişte hız sıçraması Δv=${dvWrap.toFixed(2)}` });
      }
      if (daWrap > 1e-2) {
        c2 = false;
        continuityIssues.push({ pointIndex: 1, masterPos: xMin, level: "C2-Periodic", message: `Periyodik geçişte ivme sıçraması Δa=${daWrap.toFixed(2)}` });
      }
    }

    let minPos = Infinity, maxPos = -Infinity, maxV = 0, maxA = 0, maxJ = 0, sumA2 = 0;
    for (let i = 0; i < outS.length; i++) {
      if (outS[i] < minPos) minPos = outS[i];
      if (outS[i] > maxPos) maxPos = outS[i];
      const av = Math.abs(outV[i]), aa = Math.abs(outA[i]), aj = Math.abs(outJ[i]);
      if (av > maxV) maxV = av;
      if (aa > maxA) maxA = aa;
      if (aj > maxJ) maxJ = aj;
      sumA2 += outA[i] * outA[i];
    }
    const rmsA = Math.sqrt(sumA2 / outA.length);
    const vLim = Number(table.veloLimit || 0);
    const aLim = Number(table.accLimit || 0);
    const jLim = Number(table.jerkLimit || 0);

    return {
      ok: true,
      points: pts,
      curves: { x: outX, s: outS, v: outV, a: outA, j: outJ, vg: outVg, ag: outAg, jg: outJg },
      kpi: {
        minPos: roundN(minPos, 4),
        maxPos: roundN(maxPos, 4),
        stroke: roundN(maxPos - minPos, 4),
        peakVelo: roundN(maxV, 3),
        peakAcc: roundN(maxA, 3),
        rmsAcc: roundN(rmsA, 3),
        peakJerk: roundN(maxJ, 3),
        veloExceeded: vLim > 0 && maxV > vLim,
        accExceeded: aLim > 0 && maxA > aLim,
        jerkExceeded: jLim > 0 && maxJ > jLim,
        c0, c1, c2,
      },
      continuityIssues,
    };
  }

  // -------------------------------------------------------------------------
  // TwinCAT 3 Exporters (ST, .TcGVL/.TcPOU XML, ZIP, CSV)
  // -------------------------------------------------------------------------

  function safeIdent(name, fallback = "Cam1") {
    let out = String(name || "").replace(/[^A-Za-z0-9_]/g, "_");
    if (!out || /^\d/.test(out)) out = `${fallback}_${out}`;
    return out;
  }

  function assertUniqueTableIds(tables) {
    const seen = new Map();
    for (let i = 0; i < (tables || []).length; i++) {
      const tbl = tables[i];
      const id = Math.round(Number(tbl.camTableId ?? i + 1));
      if (id < 1 || id > 255) {
        throw new Error(`Geçersiz CamTableID (${id}). TwinCAT NC yalnızca 1..255 aralığını destekler.`);
      }
      if (seen.has(id)) {
        throw new Error(
          `Çakışan CamTableID (${id}): '${seen.get(id)}' ve '${tbl.name || "Cam" + id}' aynı ID değerini kullanıyor.`
        );
      }
      seen.set(id, tbl.name || `Cam${id}`);
    }
  }

  function compilePointsForTwinCat(rawPoints) {
    const pts = normalizePoints(rawPoints || []).map((p) => ({ ...p }));
    if (pts.length < 2) return pts;
    const hasSpline = pts.slice(0, -1).some(
      (p) => p.functionType === "MOTIONFUNCTYPE_SPLINE_NATURAL" || p.functionType === "MOTIONFUNCTYPE_SPLINE_PERIODIC"
    );
    if (!hasSpline) return pts;

    const xs = pts.map((p) => p.masterPos);
    const ys = pts.map((p) => p.slavePos);
    const mNat = computeCubicSplineSecondDerivs(xs, ys, false);
    const mPer = computeCubicSplineSecondDerivs(xs, ys, true);

    for (let i = 0; i < pts.length - 1; i++) {
      const ft = pts[i].functionType;
      if (ft !== "MOTIONFUNCTYPE_SPLINE_NATURAL" && ft !== "MOTIONFUNCTYPE_SPLINE_PERIODIC") continue;
      const mArr = ft === "MOTIONFUNCTYPE_SPLINE_PERIODIC" ? mPer : mNat;
      const dx = pts[i + 1].masterPos - pts[i].masterPos;
      const dy = pts[i + 1].slavePos - pts[i].slavePos;
      if (dx <= 1e-12) continue;
      const m0 = mArr[i];
      const m1 = mArr[i + 1];
      const v0 = dy / dx - ((2 * m0 + m1) * dx) / 6;
      const v1 = dy / dx + ((m0 + 2 * m1) * dx) / 6;

      pts[i].functionType = "MOTIONFUNCTYPE_POLYNOM3_VV";
      pts[i].pointType = "MOTIONPOINTTYPE_MOTION";
      pts[i].slaveVelo = v0;

      const nextIsLast = i + 1 === pts.length - 1;
      const nextFt = pts[i + 1].functionType;
      const nextIsSpline = nextFt === "MOTIONFUNCTYPE_SPLINE_NATURAL" || nextFt === "MOTIONFUNCTYPE_SPLINE_PERIODIC";
      const nextUsesVelo = !nextIsLast && Boolean(MOTION_FUNCTION_TYPES[nextFt] && MOTION_FUNCTION_TYPES[nextFt].uses_velo);
      if (nextIsLast || nextIsSpline || !nextUsesVelo) {
        pts[i + 1].slaveVelo = v1;
        pts[i + 1].pointType = "MOTIONPOINTTYPE_MOTION";
      }
    }
    return pts;
  }

  function generateTwinCatSt(tables, mode = "motion_function", equidistantSamples = 361) {
    if (mode !== "motion_function" && mode !== "equidistant") mode = "motion_function";
    equidistantSamples = Math.max(16, Math.min(2048, Math.round(equidistantSamples)));
    if ((tables || []).length > 1) assertUniqueTableIds(tables);

    const gvlLines = [
      "(* ============================================================================",
      "   Generated by CamBench (BATR-IZMIR) — TwinCAT 3 Tc2_MC2_Camming",
      `   Mode: ${mode === "motion_function" ? "MC_TABLETYPE_MOTIONFUNCTION (Analytical)" : `MC_TABLETYPE_EQUIDISTANT (${equidistantSamples} pts)`}`,
      "   Requires library: Tc2_MC2_Camming",
      "   ============================================================================ *)",
      "{attribute 'qualified_only'}",
      "VAR_GLOBAL",
    ];

    const fbDecl = [
      "FUNCTION_BLOCK FB_LoadCamTables",
      "VAR_INPUT",
      "    bExecute    : BOOL; (* Rising edge loads all cam tables into NC *)",
      "END_VAR",
      "VAR_OUTPUT",
      "    bDone       : BOOL;",
      "    bBusy       : BOOL;",
      "    bError      : BOOL;",
      "    nErrorId    : UDINT;",
      "    nLoadedCnt  : UINT;",
      "END_VAR",
      "VAR",
      "    nState      : INT := 0;",
      "    fbTrig      : R_TRIG;",
      "    fbCamSelect : MC_CamTableSelect;",
      "    stCamRef    : MC_CAM_REF;",
      "END_VAR",
    ];

    const fbBody = [
      "fbTrig(CLK := bExecute);",
      "IF fbTrig.Q AND NOT bBusy THEN",
      "    bDone := FALSE;",
      "    bError := FALSE;",
      "    nErrorId := 0;",
      "    nLoadedCnt := 0;",
      "    bBusy := TRUE;",
      "    nState := 10;",
      "END_IF",
      "",
      "CASE nState OF",
      "    0: (* Idle *)",
      "        ;",
    ];

    let step = 10;
    const usedNames = new Set();

    tables.forEach((tbl, tIdx) => {
      const camId = Math.max(1, Math.min(255, Math.round(Number(tbl.camTableId ?? tIdx + 1))));
      const ident = safeIdent(tbl.name || `Cam${camId}`, `Cam${camId}`);
      const periodic = (tbl.periodic ?? true) ? "TRUE" : "FALSE";
      const pts = compilePointsForTwinCat(tbl.points || []);
      if (pts.length < 2) return;

      const suffix = mode === "motion_function" ? "Points" : "Table";
      let arrName = `a${ident}_${suffix}`;
      if (usedNames.has(arrName)) {
        arrName = `a${ident}_ID${camId}_${suffix}`;
        let d = 2;
        while (usedNames.has(arrName)) arrName = `a${ident}_ID${camId}_${d++}_${suffix}`;
      }
      usedNames.add(arrName);

      if (mode === "motion_function") {
        const nPts = pts.length;
        gvlLines.push(`    (* Table ID ${camId}: ${tbl.name || ident} — ${nPts} MotionFunction points *)`);
        gvlLines.push(`    ${arrName} : ARRAY[1..${nPts}] OF MC_MotionFunctionPoint := [`);
        pts.forEach((p, pI) => {
          const comma = pI < nPts - 1 ? "," : "";
          const relNext = pI < nPts - 1 ? 1 : 0;
          gvlLines.push(
            `        (PointIndex := ${p.pointIndex}, ` +
            `FunctionType := ${p.functionType}, ` +
            `PointType := ${p.pointType}, ` +
            `RelIndexNextPoint := ${relNext}, ` +
            `MasterPos := ${p.masterPos.toFixed(6)}, ` +
            `SlavePos := ${p.slavePos.toFixed(6)}, ` +
            `SlaveVelo := ${p.slaveVelo.toFixed(6)}, ` +
            `SlaveAcc := ${p.slaveAcc.toFixed(6)}, ` +
            `SlaveJerk := ${p.slaveJerk.toFixed(6)})${comma}`
          );
        });
        gvlLines.push("    ];", "");

        fbBody.push(
          `    ${step}: (* Configure & load Table ID ${camId}: ${ident} *)`,
          `        stCamRef.pArray      := ADR(GVL_CamTables.${arrName});`,
          `        stCamRef.ArraySize   := SIZEOF(GVL_CamTables.${arrName});`,
          `        stCamRef.TableType   := MC_TABLETYPE_MOTIONFUNCTION;`,
          `        stCamRef.NoOfRows    := ${nPts};`,
          `        stCamRef.NoOfColumns := 1;`,
          `        fbCamSelect(Execute := FALSE, CamTable := stCamRef);`,
          `        nState := ${step + 1};`,
          `    ${step + 1}:`,
          `        fbCamSelect(`,
          `            Execute    := TRUE,`,
          `            Periodic   := ${periodic},`,
          `            CamTableID := ${camId},`,
          `            CamTable   := stCamRef`,
          `        );`,
          `        IF fbCamSelect.Done THEN`,
          `            fbCamSelect(Execute := FALSE, CamTable := stCamRef);`,
          `            nLoadedCnt := nLoadedCnt + 1;`,
          `            nState := ${step + 10};`,
          `        ELSIF fbCamSelect.Error THEN`,
          `            bError := TRUE;`,
          `            bBusy := FALSE;`,
          `            nErrorId := fbCamSelect.ErrorID;`,
          `            fbCamSelect(Execute := FALSE, CamTable := stCamRef);`,
          `            nState := 0;`,
          `        END_IF`
        );
      } else {
        const ev = evaluateCamTable(tbl, equidistantSamples);
        if (!ev.ok) return;
        const xs = ev.curves.x, ss = ev.curves.s, nRows = xs.length;
        gvlLines.push(`    (* Table ID ${camId}: ${tbl.name || ident} — ${nRows} Equidistant points *)`);
        gvlLines.push(`    ${arrName} : ARRAY[1..${nRows}, 1..2] OF LREAL := [`);
        for (let i = 0; i < nRows; i++) {
          const comma = i < nRows - 1 ? "," : "";
          gvlLines.push(`        ${xs[i].toFixed(6)}, ${ss[i].toFixed(6)}${comma}`);
        }
        gvlLines.push("    ];", "");

        fbBody.push(
          `    ${step}: (* Configure & load Equidistant Table ID ${camId}: ${ident} *)`,
          `        stCamRef.pArray      := ADR(GVL_CamTables.${arrName});`,
          `        stCamRef.ArraySize   := SIZEOF(GVL_CamTables.${arrName});`,
          `        stCamRef.TableType   := MC_TABLETYPE_EQUIDISTANT;`,
          `        stCamRef.NoOfRows    := ${nRows};`,
          `        stCamRef.NoOfColumns := 2;`,
          `        fbCamSelect(Execute := FALSE, CamTable := stCamRef);`,
          `        nState := ${step + 1};`,
          `    ${step + 1}:`,
          `        fbCamSelect(`,
          `            Execute    := TRUE,`,
          `            Periodic   := ${periodic},`,
          `            CamTableID := ${camId},`,
          `            CamTable   := stCamRef`,
          `        );`,
          `        IF fbCamSelect.Done THEN`,
          `            fbCamSelect(Execute := FALSE, CamTable := stCamRef);`,
          `            nLoadedCnt := nLoadedCnt + 1;`,
          `            nState := ${step + 10};`,
          `        ELSIF fbCamSelect.Error THEN`,
          `            bError := TRUE;`,
          `            bBusy := FALSE;`,
          `            nErrorId := fbCamSelect.ErrorID;`,
          `            fbCamSelect(Execute := FALSE, CamTable := stCamRef);`,
          `            nState := 0;`,
          `        END_IF`
        );
      }
      step += 10;
    });

    fbBody.push(
      `    ${step}: (* All tables loaded *)`,
      "        bBusy := FALSE;",
      "        bDone := TRUE;",
      "        nState := 0;",
      "END_CASE"
    );
    gvlLines.push("END_VAR");

    const gvlSt = gvlLines.join("\n") + "\n";
    const fbDeclStr = fbDecl.join("\n");
    const fbBodyStr = fbBody.join("\n");
    const fbSt = fbDeclStr + "\n\n" + fbBodyStr + "\n";
    const combinedSt = gvlSt + "\n(* ---------------------------------------------------------------------------- *)\n\n" + fbSt;
    return { gvl_st: gvlSt, fb_decl: fbDeclStr, fb_body: fbBodyStr, fb_st: fbSt, combined_st: combinedSt };
  }

  function makeGuid() {
    if (typeof crypto !== "undefined" && crypto.randomUUID) return `{${crypto.randomUUID()}}`;
    return "{" + "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
    }) + "}";
  }

  function generateTwinCatXml(tables, mode = "motion_function", equidistantSamples = 360) {
    const st = generateTwinCatSt(tables, mode, equidistantSamples);
    const tcgvl =
      `<?xml version="1.0" encoding="utf-8"?>\n` +
      `<TcPlcObject Version="1.1.0.1" ProductVersion="3.1.4026.0">\n` +
      `  <GVL Name="GVL_CamTables" Id="${makeGuid()}">\n` +
      `    <Declaration><![CDATA[${st.gvl_st}]]></Declaration>\n` +
      `  </GVL>\n` +
      `</TcPlcObject>\n`;
    const tcpou =
      `<?xml version="1.0" encoding="utf-8"?>\n` +
      `<TcPlcObject Version="1.1.0.1" ProductVersion="3.1.4026.0">\n` +
      `  <POU Name="FB_LoadCamTables" Id="${makeGuid()}" SpecialFunc="None">\n` +
      `    <Declaration><![CDATA[${st.fb_decl}]]></Declaration>\n` +
      `    <Implementation>\n` +
      `      <ST><![CDATA[${st.fb_body}]]></ST>\n` +
      `    </Implementation>\n` +
      `  </POU>\n` +
      `</TcPlcObject>\n`;
    return { "GVL_CamTables.TcGVL": tcgvl, "FB_LoadCamTables.TcPOU": tcpou };
  }

  // Minimal zero-dependency STORE ZIP builder (valid PKZIP for browser download)
  const CRC_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      tbl[n] = c >>> 0;
    }
    return tbl;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function buildZipBlob(fileMap) {
    const enc = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;

    for (const [name, content] of Object.entries(fileMap)) {
      const nameBytes = enc.encode(name);
      const dataBytes = enc.encode(content);
      const crc = crc32(dataBytes);
      const size = dataBytes.length;

      const lh = new ArrayBuffer(30);
      const lv = new DataView(lh);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true); // UTF-8
      lv.setUint16(8, 0, true);      // STORE
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      parts.push(new Uint8Array(lh), nameBytes, dataBytes);

      const ch = new ArrayBuffer(46);
      const cv = new DataView(ch);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint32(42, offset, true);
      central.push(new Uint8Array(ch), nameBytes);

      offset += 30 + nameBytes.length + size;
    }

    const centralSize = central.reduce((s, a) => s + a.length, 0);
    const eocd = new ArrayBuffer(22);
    const ev = new DataView(eocd);
    const count = Object.keys(fileMap).length;
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, count, true);
    ev.setUint16(10, count, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);

    return new Blob([...parts, ...central, new Uint8Array(eocd)], { type: "application/zip" });
  }

  function generateCsv(table, mode = "equidistant", samples = 360, delimiter = ";") {
    const d = delimiter === ";" ? ";" : ",";
    if (mode === "points") {
      const pts = normalizePoints(table.points || []);
      const lines = [["PointIndex", "MasterPos", "SlavePos", "SlaveVelo", "SlaveAcc", "SlaveJerk", "FunctionType", "PointType"].join(d)];
      for (const p of pts) {
        lines.push([p.pointIndex, p.masterPos.toFixed(6), p.slavePos.toFixed(6), p.slaveVelo.toFixed(6), p.slaveAcc.toFixed(6), p.slaveJerk.toFixed(6), p.functionType, p.pointType].join(d));
      }
      return lines.join("\n") + "\n";
    }
    const ev = evaluateCamTable(table, samples);
    if (!ev.ok) throw new Error(ev.error || "Cam evaluation failed");
    const c = ev.curves;
    const lines = [["MasterPos", "SlavePos", "SlaveVelo", "SlaveAcc", "SlaveJerk"].join(d)];
    for (let i = 0; i < c.x.length; i++) {
      lines.push([c.x[i].toFixed(6), c.s[i].toFixed(6), c.v[i].toFixed(6), c.a[i].toFixed(6), c.j[i].toFixed(6)].join(d));
    }
    return lines.join("\n") + "\n";
  }

  function getTemplates() {
    return [
      {
        key: "pick_and_place",
        title: "Pick & Place (Dwell-Move-Dwell)",
        description: "360° master döngüsü: 0→120 mm strok, alt/üst bekleme (dwell), darbesiz Polynom 5.",
        table: {
          name: "PickAndPlace", camTableId: 1, periodic: true, masterUnit: "°", slaveUnit: "mm",
          masterVelo: 360.0, veloLimit: 600.0, accLimit: 5000.0, jerkLimit: 0.0, color: "#3b82f6",
          points: [
            { masterPos: 0, slavePos: 0, slaveVelo: 0, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM1", pointType: "MOTIONPOINTTYPE_REST" },
            { masterPos: 45, slavePos: 0, slaveVelo: 0, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM5_MM", pointType: "MOTIONPOINTTYPE_REST" },
            { masterPos: 150, slavePos: 120, slaveVelo: 0, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM1", pointType: "MOTIONPOINTTYPE_REST" },
            { masterPos: 210, slavePos: 120, slaveVelo: 0, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM5_MM", pointType: "MOTIONPOINTTYPE_REST" },
            { masterPos: 315, slavePos: 0, slaveVelo: 0, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM1", pointType: "MOTIONPOINTTYPE_REST" },
            { masterPos: 360, slavePos: 0, slaveVelo: 0, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM1", pointType: "MOTIONPOINTTYPE_REST" },
          ],
        },
      },
      {
        key: "flying_saw",
        title: "Flying Saw (Uçan Testere)",
        description: "Senkron kesme bölgesi (eğim=1.0) + pürüzsüz hızlanma ve geri dönüş.",
        table: {
          name: "FlyingSaw", camTableId: 2, periodic: true, masterUnit: "mm", slaveUnit: "mm",
          masterVelo: 500.0, veloLimit: 900.0, accLimit: 8000.0, jerkLimit: 0.0, color: "#22c55e",
          points: [
            { masterPos: 0, slavePos: 0, slaveVelo: 0, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM5_MM", pointType: "MOTIONPOINTTYPE_REST" },
            { masterPos: 120, slavePos: 60, slaveVelo: 1, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM1", pointType: "MOTIONPOINTTYPE_VELOCITY" },
            { masterPos: 260, slavePos: 200, slaveVelo: 1, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM5_MM", pointType: "MOTIONPOINTTYPE_VELOCITY" },
            { masterPos: 340, slavePos: 240, slaveVelo: 0, slaveAcc: -0.011058, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM5_MM", pointType: "MOTIONPOINTTYPE_TURN" },
            { masterPos: 560, slavePos: 0, slaveVelo: 0, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM1", pointType: "MOTIONPOINTTYPE_REST" },
            { masterPos: 600, slavePos: 0, slaveVelo: 0, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM1", pointType: "MOTIONPOINTTYPE_REST" },
          ],
        },
      },
      {
        key: "rotary_knife",
        title: "Rotary Knife (Döner Bıçak)",
        description: "360° sürekli dönen bıçak: kesim penceresinde 1:1 senkron, aradaki bölgede hızlanma/yavaşlama.",
        table: {
          name: "RotaryKnife", camTableId: 3, periodic: true, masterUnit: "°", slaveUnit: "°",
          masterVelo: 360.0, veloLimit: 700.0, accLimit: 6000.0, jerkLimit: 0.0, color: "#f59e0b",
          points: [
            { masterPos: 0, slavePos: 0, slaveVelo: 1, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM1", pointType: "MOTIONPOINTTYPE_VELOCITY" },
            { masterPos: 60, slavePos: 60, slaveVelo: 1, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM5_MM", pointType: "MOTIONPOINTTYPE_VELOCITY" },
            { masterPos: 180, slavePos: 210, slaveVelo: 1.35, slaveAcc: 0, slaveJerk: 0, customVelo: true, customAcc: true, functionType: "MOTIONFUNCTYPE_POLYNOM5_MM", pointType: "MOTIONPOINTTYPE_MOTION" },
            { masterPos: 300, slavePos: 300, slaveVelo: 1, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM1", pointType: "MOTIONPOINTTYPE_VELOCITY" },
            { masterPos: 360, slavePos: 360, slaveVelo: 1, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM1", pointType: "MOTIONPOINTTYPE_VELOCITY" },
          ],
        },
      },
      {
        key: "modsin_indexer",
        title: "Döner Tabla İndeksleme (ModSin)",
        description: "VDI 2143 Modifiye Sinüs ile düşük ivmeli 90° indeksleme + bekleme.",
        table: {
          name: "RotaryIndexer", camTableId: 4, periodic: true, masterUnit: "°", slaveUnit: "°",
          masterVelo: 360.0, veloLimit: 400.0, accLimit: 3000.0, jerkLimit: 0.0, color: "#38bdf8",
          points: [
            { masterPos: 0, slavePos: 0, slaveVelo: 0, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_MODSINUSLINIE", pointType: "MOTIONPOINTTYPE_REST" },
            { masterPos: 180, slavePos: 90, slaveVelo: 0, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM1", pointType: "MOTIONPOINTTYPE_REST" },
            { masterPos: 360, slavePos: 90, slaveVelo: 0, slaveAcc: 0, slaveJerk: 0, functionType: "MOTIONFUNCTYPE_POLYNOM1", pointType: "MOTIONPOINTTYPE_REST" },
          ],
        },
      },
    ];
  }

  // -------------------------------------------------------------------------
  // Live Folder CSV Sync Bundle + TwinCAT 3 FB_SyncCamTablesFromCsv Generator
  // -------------------------------------------------------------------------

  function normalizePlcFolderPath(rawPath) {
    let p = String(rawPath || "").trim().replace(/\//g, "\\");
    if (!p) p = "C:\\CamTables\\";
    if (!p.endsWith("\\")) p += "\\";
    return p;
  }

  function escapeIecString(str) {
    return String(str).replace(/\$/g, "$$$$").replace(/'/g, "$$'");
  }

  function buildFbSyncDecl(plcFolderEscaped) {
    return [
      "(* ============================================================================",
      "   CamBench Live CSV Sync — FB_SyncCamTablesFromCsv",
      "   Add ONCE to your TwinCAT 3 PLC project (requires Tc2_System + Tc2_MC2_Camming).",
      `   Reads manifest.csv and cam_id_*.csv from sFolderPath (default ${plcFolderEscaped})`,
      "   and loads/updates all Cam Tables into NC via MC_CamTableSelect at runtime.",
      "   ============================================================================ *)",
      "FUNCTION_BLOCK FB_SyncCamTablesFromCsv",
      "VAR_INPUT",
      "    bExecute        : BOOL;                         (* Rising edge triggers full folder sync *)",
      "    sNetId          : T_AmsNetId := '';             (* '' = local IPC; or engineering PC AMS NetId *)",
      `    sFolderPath     : T_MaxString := '${plcFolderEscaped}'; (* Folder containing manifest.csv & cam_id_*.csv *)`,
      "END_VAR",
      "VAR_OUTPUT",
      "    bDone           : BOOL;",
      "    bBusy           : BOOL;",
      "    bError          : BOOL;",
      "    nErrorId        : UDINT;",
      "    sErrorMsg       : STRING(120);",
      "    nSyncedCount    : UINT;                         (* Number of cam tables loaded in last sync *)",
      "    aLoadedTableIds : ARRAY[1..32] OF MC_CAM_ID;    (* List of loaded CamTableIDs *)",
      "END_VAR",
      "VAR",
      "    nState          : INT := 0;",
      "    fbTrig          : R_TRIG;",
      "    fbFileOpen      : FB_FileOpen;",
      "    fbFileGets      : FB_FileGets;",
      "    fbFileClose     : FB_FileClose;",
      "    fbCamSelect     : MC_CamTableSelect;",
      "    stCamRef        : MC_CAM_REF;",
      "",
      "    hFile           : UINT := 0;",
      "    sFolderNorm     : T_MaxString;",
      "    sFilePath       : T_MaxString;",
      "    sLine           : T_MaxString;",
      "    sWork           : T_MaxString;",
      "    sField          : STRING(64);",
      "    nSemiPos        : INT;",
      "    nLen            : INT;",
      "    nLineNo         : UINT;",
      "",
      "    (* Manifest entries — up to 32 cam tables per folder *)",
      "    nManifestCount  : UINT := 0;",
      "    nManifestIdx    : UINT := 0;",
      "    aManTableId     : ARRAY[1..32] OF MC_CAM_ID;",
      "    aManPeriodic    : ARRAY[1..32] OF BOOL;",
      "    aManTableType   : ARRAY[1..32] OF UDINT;        (* 22 = MotionFunction, 10 = Equidistant *)",
      "    aManFileName    : ARRAY[1..32] OF STRING(80);",
      "",
      "    (* Buffers for currently loading cam table *)",
      "    nPointCount     : UDINT := 0;",
      "    aPoints         : ARRAY[1..256] OF MC_MotionFunctionPoint;",
      "    aEquidistant    : ARRAY[1..2048, 1..2] OF LREAL;",
      "    nFuncId         : UDINT;",
      "    nPointTypeId    : UDINT;",
      "    i               : UINT;",
      "END_VAR",
    ].join("\n");
  }

  const FB_SYNC_BODY = [
    "fbTrig(CLK := bExecute);",
    "IF fbTrig.Q AND NOT bBusy THEN",
    "    bDone := FALSE;",
    "    bError := FALSE;",
    "    nErrorId := 0;",
    "    sErrorMsg := '';",
    "    nSyncedCount := 0;",
    "    nManifestCount := 0;",
    "    nManifestIdx := 0;",
    "    FOR i := 1 TO 32 DO",
    "        aLoadedTableIds[i] := 0;",
    "    END_FOR",
    "",
    "    (* Normalize folder path to end with backslash *)",
    "    sFolderNorm := sFolderPath;",
    "    nLen := LEN(sFolderNorm);",
    "    IF nLen > 0 AND RIGHT(sFolderNorm, 1) <> '\\' THEN",
    "        sFolderNorm := CONCAT(sFolderNorm, '\\');",
    "    END_IF",
    "    sFilePath := CONCAT(sFolderNorm, 'manifest.csv');",
    "",
    "    bBusy := TRUE;",
    "    nState := 10;",
    "END_IF",
    "",
    "CASE nState OF",
    "    0: (* Idle *)",
    "        ;",
    "",
    "    (* ---------- STEP 1: OPEN & READ manifest.csv ---------- *)",
    "    10:",
    "        fbFileOpen(",
    "            sNetId    := sNetId,",
    "            sPathName := sFilePath,",
    "            nMode     := FOPEN_MODEREAD OR FOPEN_MODETEXT,",
    "            ePath     := PATH_GENERIC,",
    "            bExecute  := TRUE,",
    "            tTimeout  := DEFAULT_ADS_TIMEOUT",
    "        );",
    "        IF NOT fbFileOpen.bBusy THEN",
    "            fbFileOpen(bExecute := FALSE);",
    "            IF fbFileOpen.bError THEN",
    "                bError := TRUE;",
    "                nErrorId := fbFileOpen.nErrId;",
    "                sErrorMsg := 'Cannot open manifest.csv';",
    "                nState := 900;",
    "            ELSE",
    "                hFile := fbFileOpen.hFile;",
    "                nLineNo := 0;",
    "                nState := 11;",
    "            END_IF",
    "        END_IF",
    "",
    "    11: (* Read manifest.csv lines: TableID;Periodic;TableType;FileName;TableName *)",
    "        fbFileGets(",
    "            sNetId   := sNetId,",
    "            hFile    := hFile,",
    "            bExecute := TRUE,",
    "            tTimeout := DEFAULT_ADS_TIMEOUT",
    "        );",
    "        IF NOT fbFileGets.bBusy THEN",
    "            fbFileGets(bExecute := FALSE);",
    "            IF fbFileGets.bError THEN",
    "                bError := TRUE;",
    "                nErrorId := fbFileGets.nErrId;",
    "                sErrorMsg := 'Error reading manifest.csv';",
    "                nState := 900;",
    "            ELSIF fbFileGets.bEOF THEN",
    "                nState := 12;",
    "            ELSE",
    "                sLine := fbFileGets.sLine;",
    "                (* Strip trailing CR/LF *)",
    "                WHILE LEN(sLine) > 0 AND (RIGHT(sLine, 1) = '$N' OR RIGHT(sLine, 1) = '$R') DO",
    "                    sLine := LEFT(sLine, LEN(sLine) - 1);",
    "                END_WHILE",
    "                nLineNo := nLineNo + 1;",
    "                IF nLineNo > 1 AND LEN(sLine) > 0 AND nManifestCount < 32 THEN",
    "                    sWork := sLine;",
    "                    (* Col 1: TableID *)",
    "                    nSemiPos := FIND(sWork, ';');",
    "                    IF nSemiPos > 1 THEN",
    "                        nManifestCount := nManifestCount + 1;",
    "                        aManTableId[nManifestCount] := STRING_TO_UINT(LEFT(sWork, nSemiPos - 1));",
    "                        aManTableType[nManifestCount] := 22; (* Default: MotionFunction *)",
    "                        sWork := DELETE(sWork, nSemiPos, 1);",
    "                        (* Col 2: Periodic (1/0) *)",
    "                        nSemiPos := FIND(sWork, ';');",
    "                        IF nSemiPos > 1 THEN",
    "                            aManPeriodic[nManifestCount] := STRING_TO_INT(LEFT(sWork, nSemiPos - 1)) <> 0;",
    "                            sWork := DELETE(sWork, nSemiPos, 1);",
    "                        END_IF",
    "                        (* Col 3: TableType (10/22) OR legacy FileName *)",
    "                        nSemiPos := FIND(sWork, ';');",
    "                        IF nSemiPos > 1 THEN",
    "                            sField := LEFT(sWork, nSemiPos - 1);",
    "                            IF sField = '10' OR sField = '22' THEN",
    "                                aManTableType[nManifestCount] := STRING_TO_UDINT(sField);",
    "                                sWork := DELETE(sWork, nSemiPos, 1);",
    "                                nSemiPos := FIND(sWork, ';');",
    "                                IF nSemiPos > 1 THEN",
    "                                    aManFileName[nManifestCount] := LEFT(sWork, nSemiPos - 1);",
    "                                ELSE",
    "                                    aManFileName[nManifestCount] := sWork;",
    "                                END_IF",
    "                            ELSE",
    "                                aManFileName[nManifestCount] := sField;",
    "                            END_IF",
    "                        ELSE",
    "                            aManFileName[nManifestCount] := sWork;",
    "                        END_IF",
    "                    END_IF",
    "                END_IF",
    "            END_IF",
    "        END_IF",
    "",
    "    12: (* Close manifest.csv *)",
    "        fbFileClose(sNetId := sNetId, hFile := hFile, bExecute := TRUE, tTimeout := DEFAULT_ADS_TIMEOUT);",
    "        IF NOT fbFileClose.bBusy THEN",
    "            fbFileClose(bExecute := FALSE);",
    "            hFile := 0;",
    "            IF nManifestCount = 0 THEN",
    "                bError := TRUE;",
    "                sErrorMsg := 'manifest.csv contains no tables';",
    "                nState := 900;",
    "            ELSE",
    "                nManifestIdx := 1;",
    "                nState := 20;",
    "            END_IF",
    "        END_IF",
    "",
    "    (* ---------- STEP 2: LOAD EACH cam_id_*.csv ---------- *)",
    "    20:",
    "        IF nManifestIdx > nManifestCount THEN",
    "            bBusy := FALSE;",
    "            bDone := TRUE;",
    "            nState := 0;",
    "        ELSE",
    "            sFilePath := CONCAT(sFolderNorm, aManFileName[nManifestIdx]);",
    "            nPointCount := 0;",
    "            nLineNo := 0;",
    "            nState := 21;",
    "        END_IF",
    "",
    "    21: (* Open cam_id_*.csv *)",
    "        fbFileOpen(",
    "            sNetId    := sNetId,",
    "            sPathName := sFilePath,",
    "            nMode     := FOPEN_MODEREAD OR FOPEN_MODETEXT,",
    "            ePath     := PATH_GENERIC,",
    "            bExecute  := TRUE,",
    "            tTimeout  := DEFAULT_ADS_TIMEOUT",
    "        );",
    "        IF NOT fbFileOpen.bBusy THEN",
    "            fbFileOpen(bExecute := FALSE);",
    "            IF fbFileOpen.bError THEN",
    "                bError := TRUE;",
    "                nErrorId := fbFileOpen.nErrId;",
    "                sErrorMsg := CONCAT('Cannot open ', aManFileName[nManifestIdx]);",
    "                nState := 900;",
    "            ELSE",
    "                hFile := fbFileOpen.hFile;",
    "                nState := 22;",
    "            END_IF",
    "        END_IF",
    "",
    "    22: (* Read cam_id_*.csv lines — supports both MotionFunction (22) and Equidistant (10) *)",
    "        fbFileGets(sNetId := sNetId, hFile := hFile, bExecute := TRUE, tTimeout := DEFAULT_ADS_TIMEOUT);",
    "        IF NOT fbFileGets.bBusy THEN",
    "            fbFileGets(bExecute := FALSE);",
    "            IF fbFileGets.bError THEN",
    "                bError := TRUE;",
    "                nErrorId := fbFileGets.nErrId;",
    "                sErrorMsg := CONCAT('Error reading ', aManFileName[nManifestIdx]);",
    "                nState := 900;",
    "            ELSIF fbFileGets.bEOF THEN",
    "                nState := 23;",
    "            ELSE",
    "                sLine := fbFileGets.sLine;",
    "                WHILE LEN(sLine) > 0 AND (RIGHT(sLine, 1) = '$N' OR RIGHT(sLine, 1) = '$R') DO",
    "                    sLine := LEFT(sLine, LEN(sLine) - 1);",
    "                END_WHILE",
    "                nLineNo := nLineNo + 1;",
    "                IF nLineNo > 1 AND LEN(sLine) > 0 THEN",
    "                    sWork := sLine;",
    "                    IF aManTableType[nManifestIdx] = 10 THEN",
    "                        (* Equidistant: MasterPos;SlavePos *)",
    "                        IF nPointCount < 2048 THEN",
    "                            nSemiPos := FIND(sWork, ';');",
    "                            IF nSemiPos > 1 THEN",
    "                                nPointCount := nPointCount + 1;",
    "                                aEquidistant[nPointCount, 1] := STRING_TO_LREAL(LEFT(sWork, nSemiPos - 1));",
    "                                aEquidistant[nPointCount, 2] := STRING_TO_LREAL(DELETE(sWork, nSemiPos, 1));",
    "                            END_IF",
    "                        END_IF",
    "                    ELSIF nPointCount < 256 THEN",
    "                        (* MotionFunction: 9 columns *)",
    "                        nPointCount := nPointCount + 1;",
    "                        (* 1: PointIndex *)",
    "                        nSemiPos := FIND(sWork, ';');",
    "                        IF nSemiPos > 1 THEN sField := LEFT(sWork, nSemiPos - 1); sWork := DELETE(sWork, nSemiPos, 1); ELSE sField := '0'; END_IF",
    "                        aPoints[nPointCount].PointIndex := STRING_TO_UDINT(sField);",
    "                        (* 2: FunctionTypeId *)",
    "                        nSemiPos := FIND(sWork, ';');",
    "                        IF nSemiPos > 1 THEN sField := LEFT(sWork, nSemiPos - 1); sWork := DELETE(sWork, nSemiPos, 1); ELSE sField := '15'; END_IF",
    "                        nFuncId := STRING_TO_UDINT(sField);",
    "                        CASE nFuncId OF",
    "                            1:   aPoints[nPointCount].FunctionType := MOTIONFUNCTYPE_POLYNOM1;",
    "                            3:   aPoints[nPointCount].FunctionType := MOTIONFUNCTYPE_POLYNOM3;",
    "                            5:   aPoints[nPointCount].FunctionType := MOTIONFUNCTYPE_POLYNOM5;",
    "                            10:  aPoints[nPointCount].FunctionType := MOTIONFUNCTYPE_SINUSLINIE;",
    "                            11:  aPoints[nPointCount].FunctionType := MOTIONFUNCTYPE_MODSINUSLINIE;",
    "                            12:  aPoints[nPointCount].FunctionType := MOTIONFUNCTYPE_BESTEHORN;",
    "                            13:  aPoints[nPointCount].FunctionType := MOTIONFUNCTYPE_BESCHLTRAPEZ;",
    "                            15:  aPoints[nPointCount].FunctionType := MOTIONFUNCTYPE_POLYNOM5_MM;",
    "                            24:  aPoints[nPointCount].FunctionType := MOTIONFUNCTYPE_POLYNOM7_MM;",
    "                            40:  aPoints[nPointCount].FunctionType := MOTIONFUNCTYPE_POLYNOM3_VV;",
    "                        ELSE",
    "                            aPoints[nPointCount].FunctionType := MOTIONFUNCTYPE_POLYNOM5_MM;",
    "                        END_CASE",
    "                        (* 3: PointTypeId *)",
    "                        nSemiPos := FIND(sWork, ';');",
    "                        IF nSemiPos > 1 THEN sField := LEFT(sWork, nSemiPos - 1); sWork := DELETE(sWork, nSemiPos, 1); ELSE sField := '8'; END_IF",
    "                        nPointTypeId := STRING_TO_UDINT(sField);",
    "                        CASE nPointTypeId OF",
    "                            1: aPoints[nPointCount].PointType := MOTIONPOINTTYPE_REST;",
    "                            2: aPoints[nPointCount].PointType := MOTIONPOINTTYPE_VELOCITY;",
    "                            4: aPoints[nPointCount].PointType := MOTIONPOINTTYPE_TURN;",
    "                        ELSE",
    "                            aPoints[nPointCount].PointType := MOTIONPOINTTYPE_MOTION;",
    "                        END_CASE",
    "                        (* 4: RelIndexNextPoint *)",
    "                        nSemiPos := FIND(sWork, ';');",
    "                        IF nSemiPos > 1 THEN sField := LEFT(sWork, nSemiPos - 1); sWork := DELETE(sWork, nSemiPos, 1); ELSE sField := '1'; END_IF",
    "                        aPoints[nPointCount].RelIndexNextPoint := STRING_TO_UDINT(sField);",
    "                        (* 5: MasterPos *)",
    "                        nSemiPos := FIND(sWork, ';');",
    "                        IF nSemiPos > 1 THEN sField := LEFT(sWork, nSemiPos - 1); sWork := DELETE(sWork, nSemiPos, 1); ELSE sField := '0'; END_IF",
    "                        aPoints[nPointCount].MasterPos := STRING_TO_LREAL(sField);",
    "                        (* 6: SlavePos *)",
    "                        nSemiPos := FIND(sWork, ';');",
    "                        IF nSemiPos > 1 THEN sField := LEFT(sWork, nSemiPos - 1); sWork := DELETE(sWork, nSemiPos, 1); ELSE sField := '0'; END_IF",
    "                        aPoints[nPointCount].SlavePos := STRING_TO_LREAL(sField);",
    "                        (* 7: SlaveVelo *)",
    "                        nSemiPos := FIND(sWork, ';');",
    "                        IF nSemiPos > 1 THEN sField := LEFT(sWork, nSemiPos - 1); sWork := DELETE(sWork, nSemiPos, 1); ELSE sField := '0'; END_IF",
    "                        aPoints[nPointCount].SlaveVelo := STRING_TO_LREAL(sField);",
    "                        (* 8: SlaveAcc *)",
    "                        nSemiPos := FIND(sWork, ';');",
    "                        IF nSemiPos > 1 THEN sField := LEFT(sWork, nSemiPos - 1); sWork := DELETE(sWork, nSemiPos, 1); ELSE sField := '0'; END_IF",
    "                        aPoints[nPointCount].SlaveAcc := STRING_TO_LREAL(sField);",
    "                        (* 9: SlaveJerk *)",
    "                        aPoints[nPointCount].SlaveJerk := STRING_TO_LREAL(sWork);",
    "                    END_IF",
    "                END_IF",
    "            END_IF",
    "        END_IF",
    "",
    "    23: (* Close cam CSV file *)",
    "        fbFileClose(sNetId := sNetId, hFile := hFile, bExecute := TRUE, tTimeout := DEFAULT_ADS_TIMEOUT);",
    "        IF NOT fbFileClose.bBusy THEN",
    "            fbFileClose(bExecute := FALSE);",
    "            hFile := 0;",
    "            IF nPointCount < 2 THEN",
    "                bError := TRUE;",
    "                sErrorMsg := CONCAT('Too few points in ', aManFileName[nManifestIdx]);",
    "                nState := 900;",
    "            ELSE",
    "                IF aManTableType[nManifestIdx] = 10 THEN",
    "                    stCamRef.pArray      := ADR(aEquidistant);",
    "                    stCamRef.ArraySize   := nPointCount * 2 * SIZEOF(LREAL);",
    "                    stCamRef.TableType   := MC_TABLETYPE_EQUIDISTANT;",
    "                    stCamRef.NoOfRows    := nPointCount;",
    "                    stCamRef.NoOfColumns := 2;",
    "                ELSE",
    "                    stCamRef.pArray      := ADR(aPoints);",
    "                    stCamRef.ArraySize   := nPointCount * SIZEOF(MC_MotionFunctionPoint);",
    "                    stCamRef.TableType   := MC_TABLETYPE_MOTIONFUNCTION;",
    "                    stCamRef.NoOfRows    := nPointCount;",
    "                    stCamRef.NoOfColumns := 1;",
    "                END_IF",
    "                fbCamSelect(Execute := FALSE, CamTable := stCamRef);",
    "                nState := 30;",
    "            END_IF",
    "        END_IF",
    "",
    "    (* ---------- STEP 3: LOAD TABLE INTO NC VIA MC_CamTableSelect ---------- *)",
    "    30:",
    "        fbCamSelect(",
    "            Execute    := TRUE,",
    "            Periodic   := aManPeriodic[nManifestIdx],",
    "            CamTableID := aManTableId[nManifestIdx],",
    "            CamTable   := stCamRef",
    "        );",
    "        IF fbCamSelect.Done THEN",
    "            fbCamSelect(Execute := FALSE, CamTable := stCamRef);",
    "            nSyncedCount := nSyncedCount + 1;",
    "            aLoadedTableIds[nSyncedCount] := aManTableId[nManifestIdx];",
    "            nManifestIdx := nManifestIdx + 1;",
    "            nState := 20;",
    "        ELSIF fbCamSelect.Error THEN",
    "            bError := TRUE;",
    "            nErrorId := fbCamSelect.ErrorID;",
    "            sErrorMsg := CONCAT('MC_CamTableSelect failed for ', aManFileName[nManifestIdx]);",
    "            fbCamSelect(Execute := FALSE, CamTable := stCamRef);",
    "            nState := 900;",
    "        END_IF",
    "",
    "    (* ---------- ERROR CLEANUP ---------- *)",
    "    900:",
    "        IF hFile <> 0 THEN",
    "            fbFileClose(sNetId := sNetId, hFile := hFile, bExecute := TRUE, tTimeout := DEFAULT_ADS_TIMEOUT);",
    "            IF NOT fbFileClose.bBusy THEN",
    "                fbFileClose(bExecute := FALSE);",
    "                hFile := 0;",
    "                bBusy := FALSE;",
    "                nState := 0;",
    "            END_IF",
    "        ELSE",
    "            bBusy := FALSE;",
    "            nState := 0;",
    "        END_IF",
    "END_CASE",
  ].join("\n");

  function buildMainSyncSnippet(plcFolderEscaped) {
    return [
      "(* MAIN VAR *)",
      "fbCamSync     : FB_SyncCamTablesFromCsv;",
      "bSyncCams     : BOOL;        (* TRUE yapıldığında hedef klasördeki cam tablolarını NC belleğine yükler *)",
      "bCamsSynced   : BOOL;        (* Son eşitleme işlemi tamamlandı bilgisi *)",
      "nSyncedCount  : UINT;        (* Yüklenen cam tablosu sayısı *)",
      "",
      "(* MAIN Implementation *)",
      "fbCamSync(",
      "    bExecute    := bSyncCams,",
      "    sNetId      := '',               (* Yerel hedef: '' | Uzak IPC: Mühendislik istasyonu AMS NetId *)",
      `    sFolderPath := '${plcFolderEscaped}'`,
      ");",
      "",
      "IF fbCamSync.bDone THEN",
      "    bSyncCams    := FALSE;",
      "    bCamsSynced  := TRUE;",
      "    nSyncedCount := fbCamSync.nSyncedCount;",
      "ELSIF fbCamSync.bError THEN",
      "    bSyncCams    := FALSE;",
      "END_IF",
    ].join("\n");
  }

  function generateSyncBundle(tables, mode = "motion_function", equidistantSamples = 361, folderPath = "C:\\CamTables\\") {
    if (mode !== "motion_function" && mode !== "equidistant") mode = "motion_function";
    equidistantSamples = Math.max(16, Math.min(2048, Math.round(Number(equidistantSamples) || 361)));
    assertUniqueTableIds(tables);
    const normFolder = normalizePlcFolderPath(folderPath);
    const escapedFolder = escapeIecString(normFolder);
    const fbDecl = buildFbSyncDecl(escapedFolder);
    const mainSnippet = buildMainSyncSnippet(escapedFolder);
    const tableTypeCode = mode === "equidistant" ? 10 : 22;

    const manifestLines = ["TableID;Periodic;TableType;FileName;TableName"];
    const files = {};

    tables.forEach((tbl, idx) => {
      const camId = Math.max(1, Math.min(255, Math.round(Number(tbl.camTableId ?? idx + 1))));
      const periodic = (tbl.periodic ?? true) ? 1 : 0;
      const safeName = safeIdent(tbl.name || `Cam${camId}`, `Cam${camId}`);
      const fname = `cam_id_${camId}.csv`;
      const pts = compilePointsForTwinCat(tbl.points || []);
      if (pts.length < 2) return;

      manifestLines.push(`${camId};${periodic};${tableTypeCode};${fname};${safeName}`);

      if (mode === "equidistant") {
        const ev = evaluateCamTable(tbl, equidistantSamples);
        if (!ev.ok) return;
        const eqLines = ["MasterPos;SlavePos"];
        for (let i = 0; i < ev.curves.x.length; i++) {
          eqLines.push(`${ev.curves.x[i].toFixed(6)};${ev.curves.s[i].toFixed(6)}`);
        }
        files[fname] = eqLines.join("\r\n") + "\r\n";
      } else {
        const ptLines = [
          "PointIndex;FunctionTypeId;PointTypeId;RelIndexNext;MasterPos;SlavePos;SlaveVelo;SlaveAcc;SlaveJerk",
        ];
        pts.forEach((p, pI) => {
          const ftId = (MOTION_FUNCTION_TYPES[p.functionType] || MOTION_FUNCTION_TYPES.MOTIONFUNCTYPE_POLYNOM5_MM).id;
          const ptId = (MOTION_POINT_TYPES[p.pointType] || MOTION_POINT_TYPES.MOTIONPOINTTYPE_MOTION).id;
          const relNext = pI < pts.length - 1 ? 1 : 0;
          ptLines.push(
            [
              p.pointIndex,
              ftId,
              ptId,
              relNext,
              p.masterPos.toFixed(6),
              p.slavePos.toFixed(6),
              p.slaveVelo.toFixed(6),
              p.slaveAcc.toFixed(6),
              p.slaveJerk.toFixed(6),
            ].join(";")
          );
        });
        files[fname] = ptLines.join("\r\n") + "\r\n";
      }
    });

    files["manifest.csv"] = manifestLines.join("\r\n") + "\r\n";

    const fbPouXml =
      `<?xml version="1.0" encoding="utf-8"?>\n` +
      `<TcPlcObject Version="1.1.0.1" ProductVersion="3.1.4026.0">\n` +
      `  <POU Name="FB_SyncCamTablesFromCsv" Id="${makeGuid()}" SpecialFunc="None">\n` +
      `    <Declaration><![CDATA[${fbDecl}]]></Declaration>\n` +
      `    <Implementation>\n` +
      `      <ST><![CDATA[${FB_SYNC_BODY}]]></ST>\n` +
      `    </Implementation>\n` +
      `  </POU>\n` +
      `</TcPlcObject>\n`;

    const meta = { syncMode: mode, syncSamples: equidistantSamples, folderPath: normFolder, tables: {} };
    tables.forEach((tbl, idx) => {
      const camId = Math.max(1, Math.min(255, Math.round(Number(tbl.camTableId ?? idx + 1))));
      meta.tables[String(camId)] = {
        name: tbl.name || `Cam${camId}`,
        masterUnit: tbl.masterUnit || "°",
        slaveUnit: tbl.slaveUnit || "mm",
        masterVelo: Number(tbl.masterVelo ?? 360),
        veloLimit: Number(tbl.veloLimit ?? 0),
        accLimit: Number(tbl.accLimit ?? 0),
        jerkLimit: Number(tbl.jerkLimit ?? 0),
        color: tbl.color || null,
        sourcePoints: normalizePoints(tbl.points || []),
      };
    });

    return {
      files,
      meta,
      mode,
      equidistantSamples,
      folderPath: normFolder,
      fbDecl,
      fbBody: FB_SYNC_BODY,
      fbSt: fbDecl + "\n\n" + FB_SYNC_BODY + "\n",
      fbPouXml,
      mainSnippet,
    };
  }

  function parseSyncCsvFiles(filesMap, metaObj = null) {
    if (!filesMap || typeof filesMap["manifest.csv"] !== "string") return [];
    const ftById = {};
    for (const [k, v] of Object.entries(MOTION_FUNCTION_TYPES)) ftById[v.id] = k;
    const ptById = {};
    for (const [k, v] of Object.entries(MOTION_POINT_TYPES)) ptById[v.id] = k;

    const manLines = filesMap["manifest.csv"].split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const tables = [];
    for (let i = 1; i < manLines.length; i++) {
      const cols = manLines[i].split(";");
      if (cols.length < 3) continue;
      const camId = Math.max(1, Math.min(255, parseInt(cols[0], 10) || 0));
      const periodic = parseInt(cols[1], 10) !== 0;

      // Support both new 5-col (TableID;Periodic;TableType;FileName;TableName) and legacy 4-col
      let tableType = 22;
      let fname = "";
      let rawName = `CamTable${camId}`;
      if (cols[2].trim() === "10" || cols[2].trim() === "22") {
        tableType = parseInt(cols[2].trim(), 10);
        fname = (cols[3] || "").trim();
        rawName = (cols[4] || rawName).trim();
      } else {
        fname = cols[2].trim();
        rawName = (cols[3] || rawName).trim();
      }

      const m = (metaObj && metaObj.tables && metaObj.tables[String(camId)]) || {};
      let points = [];

      // Prefer lossless sourcePoints from .cambench-meta.json (preserves Spline laws & Equidistant analytical definitions)
      if (Array.isArray(m.sourcePoints) && m.sourcePoints.length >= 2) {
        points = m.sourcePoints.map((sp) => {
          const ptType = MOTION_POINT_TYPES[sp.pointType] ? sp.pointType : "MOTIONPOINTTYPE_MOTION";
          const sv = Number(sp.slaveVelo ?? 0);
          const sa = Number(sp.slaveAcc ?? 0);
          const hasExplicitV = typeof sp.customVelo === "boolean";
          const hasExplicitA = typeof sp.customAcc === "boolean";
          return {
            masterPos: Number(sp.masterPos ?? 0),
            slavePos: Number(sp.slavePos ?? 0),
            slaveVelo: sv,
            slaveAcc: sa,
            slaveJerk: Number(sp.slaveJerk ?? 0),
            functionType: MOTION_FUNCTION_TYPES[sp.functionType] ? sp.functionType : "MOTIONFUNCTYPE_POLYNOM5_MM",
            pointType: ptType,
            customVelo: hasExplicitV ? sp.customVelo : (ptType === "MOTIONPOINTTYPE_MOTION" && Math.abs(sv) > 1e-9),
            customAcc: hasExplicitA ? sp.customAcc : ((ptType === "MOTIONPOINTTYPE_MOTION" || ptType === "MOTIONPOINTTYPE_TURN") && Math.abs(sa) > 1e-9),
          };
        });
      } else {
        const csvText = filesMap[fname];
        if (!csvText) continue;
        const ptLines = csvText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        for (let r = 1; r < ptLines.length; r++) {
          const p = ptLines[r].split(";");
          if (tableType === 10 && p.length >= 2) {
            const masterPos = parseFloat(p[0]);
            const slavePos = parseFloat(p[1]);
            if (Number.isFinite(masterPos) && Number.isFinite(slavePos)) {
              points.push({
                masterPos, slavePos, slaveVelo: 0, slaveAcc: 0, slaveJerk: 0,
                functionType: "MOTIONFUNCTYPE_POLYNOM1", pointType: "MOTIONPOINTTYPE_MOTION",
              });
            }
          } else if (p.length >= 9) {
            const ftId = parseInt(p[1], 10);
            const ptId = parseInt(p[2], 10);
            const masterPos = parseFloat(p[4]);
            const slavePos = parseFloat(p[5]);
            const slaveVelo = parseFloat(p[6]);
            const slaveAcc = parseFloat(p[7]);
            const slaveJerk = parseFloat(p[8]);
            if (!Number.isFinite(masterPos) || !Number.isFinite(slavePos)) continue;
            points.push({
              masterPos,
              slavePos,
              slaveVelo: Number.isFinite(slaveVelo) ? slaveVelo : 0,
              slaveAcc: Number.isFinite(slaveAcc) ? slaveAcc : 0,
              slaveJerk: Number.isFinite(slaveJerk) ? slaveJerk : 0,
              functionType: ftById[ftId] || "MOTIONFUNCTYPE_POLYNOM5_MM",
              pointType: ptById[ptId] || "MOTIONPOINTTYPE_MOTION",
            });
          }
        }
      }
      if (points.length < 2) continue;

      const parsedTbl = {
        name: m.name || rawName,
        camTableId: camId,
        periodic,
        masterUnit: m.masterUnit || "°",
        slaveUnit: m.slaveUnit || "mm",
        masterVelo: Number.isFinite(Number(m.masterVelo)) && Number(m.masterVelo) > 0 ? Number(m.masterVelo) : 360.0,
        veloLimit: Number.isFinite(Number(m.veloLimit)) ? Number(m.veloLimit) : 0,
        accLimit: Number.isFinite(Number(m.accLimit)) ? Number(m.accLimit) : 0,
        jerkLimit: Number.isFinite(Number(m.jerkLimit)) ? Number(m.jerkLimit) : 0,
        color: m.color || null,
        points,
      };
      recomputePointDerivatives(parsedTbl);
      tables.push(parsedTbl);
    }
    return tables;
  }

  return {
    MOTION_FUNCTION_TYPES,
    MOTION_POINT_TYPES,
    recomputePointDerivatives,
    compilePointsForTwinCat,
    assertUniqueTableIds,
    evaluateCamTable,
    generateTwinCatSt,
    generateTwinCatXml,
    generateSyncBundle,
    parseSyncCsvFiles,
    buildZipBlob,
    generateCsv,
    getTemplates,
  };
});
