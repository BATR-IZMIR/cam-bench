"""
CamBench — TwinCAT 3 Electronic Cam Math Engine & ST/XML/CSV Code Generator.

Implements VDI 2143 motion laws matching Beckhoff TwinCAT 3 Tc2_MC2_Camming
(MC_MotionFunctionPoint / MC_MotionFunctionType / MC_TableType) using pure
Python stdlib so the standalone executable has zero external math dependencies.
"""

from __future__ import annotations

import math
import uuid
from typing import Any, Dict, List, Optional, Tuple


# Official Beckhoff TwinCAT 3 Tc2_MC2_Camming enum values
MOTION_FUNCTION_TYPES: Dict[str, Dict[str, Any]] = {
    "MOTIONFUNCTYPE_POLYNOM1": {
        "id": 1,
        "label": "Polynom 1 (Doğrusal / Senkron)",
        "short": "Poly1 (Linear)",
        "uses_velo": False,
        "uses_acc": False,
        "uses_jerk": False,
    },
    "MOTIONFUNCTYPE_POLYNOM3": {
        "id": 3,
        "label": "Polynom 3 (Rest-Rest)",
        "short": "Poly3 (R-R)",
        "uses_velo": False,
        "uses_acc": False,
        "uses_jerk": False,
    },
    "MOTIONFUNCTYPE_POLYNOM3_VV": {
        "id": 40,
        "label": "Polynom 3 (Velo-Velo)",
        "short": "Poly3 (V-V)",
        "uses_velo": True,
        "uses_acc": False,
        "uses_jerk": False,
    },
    "MOTIONFUNCTYPE_POLYNOM5": {
        "id": 5,
        "label": "Polynom 5 (Rest-Rest)",
        "short": "Poly5 (R-R)",
        "uses_velo": False,
        "uses_acc": False,
        "uses_jerk": False,
    },
    "MOTIONFUNCTYPE_POLYNOM5_MM": {
        "id": 15,
        "label": "Polynom 5 (Motion-Motion / Automatic)",
        "short": "Poly5 (Auto)",
        "uses_velo": True,
        "uses_acc": True,
        "uses_jerk": False,
    },
    "MOTIONFUNCTYPE_POLYNOM7_MM": {
        "id": 24,
        "label": "Polynom 7 (Motion-Motion + Jerk)",
        "short": "Poly7 (Jerk)",
        "uses_velo": True,
        "uses_acc": True,
        "uses_jerk": True,
    },
    "MOTIONFUNCTYPE_SINUSLINIE": {
        "id": 10,
        "label": "Sinüs Eğrisi (Simple Harmonic)",
        "short": "Sinus",
        "uses_velo": False,
        "uses_acc": False,
        "uses_jerk": False,
    },
    "MOTIONFUNCTYPE_MODSINUSLINIE": {
        "id": 11,
        "label": "Modifiye Sinüs (VDI 2143)",
        "short": "ModSin",
        "uses_velo": False,
        "uses_acc": False,
        "uses_jerk": False,
    },
    "MOTIONFUNCTYPE_BESTEHORN": {
        "id": 12,
        "label": "Bestehorn / Modifiye Yamuk (VDI 2143)",
        "short": "Bestehorn",
        "uses_velo": False,
        "uses_acc": False,
        "uses_jerk": False,
    },
    "MOTIONFUNCTYPE_BESCHLTRAPEZ": {
        "id": 13,
        "label": "İvme Yamuğu (Acceleration Trapezoid)",
        "short": "AccTrapez",
        "uses_velo": False,
        "uses_acc": False,
        "uses_jerk": False,
    },
    "MOTIONFUNCTYPE_SPLINE_NATURAL": {
        "id": 101,
        "label": "Kübik Spline (Natural)",
        "short": "Spline (Nat)",
        "uses_velo": False,
        "uses_acc": False,
        "uses_jerk": False,
    },
    "MOTIONFUNCTYPE_SPLINE_PERIODIC": {
        "id": 103,
        "label": "Kübik Spline (Periyodik)",
        "short": "Spline (Per)",
        "uses_velo": False,
        "uses_acc": False,
        "uses_jerk": False,
    },
}

MOTION_POINT_TYPES: Dict[str, Dict[str, Any]] = {
    "MOTIONPOINTTYPE_REST": {"id": 0x0001, "label": "Rest (Durma)"},
    "MOTIONPOINTTYPE_VELOCITY": {"id": 0x0002, "label": "Velocity (Sabit Hız)"},
    "MOTIONPOINTTYPE_TURN": {"id": 0x0004, "label": "Turn (Dönüş)"},
    "MOTIONPOINTTYPE_MOTION": {"id": 0x0008, "label": "Motion (Hareket)"},
}


# ---------------------------------------------------------------------------
# Normalized VDI 2143 Motion Laws (u in [0, 1], returns f, f', f'', f''')
# ---------------------------------------------------------------------------

def _eval_poly1(u: float) -> Tuple[float, float, float, float]:
    return u, 1.0, 0.0, 0.0


def _eval_poly3_rr(u: float) -> Tuple[float, float, float, float]:
    f = 3.0 * u * u - 2.0 * u * u * u
    fp = 6.0 * u - 6.0 * u * u
    fpp = 6.0 - 12.0 * u
    fppp = -12.0
    return f, fp, fpp, fppp


def _eval_poly5_rr(u: float) -> Tuple[float, float, float, float]:
    u2 = u * u
    u3 = u2 * u
    u4 = u3 * u
    u5 = u4 * u
    f = 10.0 * u3 - 15.0 * u4 + 6.0 * u5
    fp = 30.0 * u2 - 60.0 * u3 + 30.0 * u4
    fpp = 60.0 * u - 180.0 * u2 + 120.0 * u3
    fppp = 60.0 - 360.0 * u + 360.0 * u2
    return f, fp, fpp, fppp


def _eval_sinus(u: float) -> Tuple[float, float, float, float]:
    pi = math.pi
    f = 0.5 * (1.0 - math.cos(pi * u))
    fp = 0.5 * pi * math.sin(pi * u)
    fpp = 0.5 * pi * pi * math.cos(pi * u)
    fppp = -0.5 * pi * pi * pi * math.sin(pi * u)
    return f, fp, fpp, fppp


def _eval_mod_sinus(u: float) -> Tuple[float, float, float, float]:
    """VDI 2143 Modified Sine (Modifizierte Sinoide, lambda = 1/8)."""
    pi = math.pi
    c = pi / (4.0 + pi)  # ~0.43990085
    if u <= 0.125:
        th = 4.0 * pi * u
        f = c * (u - math.sin(th) / (4.0 * pi))
        fp = c * (1.0 - math.cos(th))
        fpp = c * 4.0 * pi * math.sin(th)
        fppp = c * 16.0 * pi * pi * math.cos(th)
    elif u <= 0.875:
        th = (4.0 * pi / 3.0) * (u - 0.125)
        f = c * (
            u
            - (1.0 / (4.0 * pi))
            - (9.0 / (4.0 * pi)) * (math.sin(th + pi / 2.0) - 1.0)
        )
        # Cleaner equivalent: f'(u) = c * (1 + 3 * sin(4*pi/3*(u - 1/8) + ...))
        # Using exact integral of f''(u) = (4*pi*c) * cos(4*pi/3 * (u - 1/8)):
        a_max = 4.0 * pi * c
        w = 4.0 * pi / 3.0
        # At u = 1/8: f = c*(1/8 - 0) = c/8, fp = c*(1 - 0) = c (wait: cos(pi/2)=0 => fp=c!)
        # Actually at u = 1/8: th1 = pi/2 => sin(pi/2)=1, cos(pi/2)=0 => f(1/8) = c*(1/8 - 1/(4*pi)), fp(1/8) = c
        f1 = c * (0.125 - 1.0 / (4.0 * pi))
        fp1 = c
        du = u - 0.125
        fpp = a_max * math.cos(w * du)
        fppp = -a_max * w * math.sin(w * du)
        fp = fp1 + (a_max / w) * math.sin(w * du)
        f = f1 + fp1 * du + (a_max / (w * w)) * (1.0 - math.cos(w * du))
    else:
        # Symmetric tail: f(u) = 1 - f(1 - u)
        f_m, fp_m, fpp_m, fppp_m = _eval_mod_sinus(1.0 - u)
        return 1.0 - f_m, fp_m, -fpp_m, fppp_m
    return f, fp, fpp, fppp


def _eval_bestehorn(u: float) -> Tuple[float, float, float, float]:
    """VDI 2143 Modified Acceleration Trapezoid (Modifiziertes Beschleunigungstrapez, Bestehorn)."""
    pi = math.pi
    # Peak normalized acceleration Ca = 4*pi / (pi + 2) * 2 / ... Exact VDI 2143:
    # 7 segments with breakpoints: 1/8, 3/8, 1/2, 5/8, 7/8, 1
    ca = 4.0 * pi / (pi + 2.0) * (2.0 / 1.0)  # wait: verify exact Ca = 4*pi/(2 + pi) * 2? Let's compute exact!
    # For half-interval [0, 0.5]:
    # [0, 1/8]: a(u) = Ca * sin(4*pi*u)
    # [1/8, 3/8]: a(u) = Ca
    # [3/8, 1/2]: a(u) = Ca * cos(4*pi*(u - 3/8))
    # Integral of a(u) on [0, 0.5] = v(0.5) = Ca * (1/(4*pi) + 1/4 + 1/(4*pi)) = Ca * (1/4 + 1/(2*pi))
    # Integral of v(u) on [0, 0.5] = 0.5 (by symmetry around u=0.5)
    # v(u) on [0, 1/8]: Ca/(4*pi)*(1 - cos(4*pi*u)) -> int = Ca/(4*pi)*(1/8 - 1/(4*pi))
    # v(u) on [1/8, 3/8]: v1 + Ca*(u - 1/8) -> int = v1*(1/4) + Ca/2*(1/16) = Ca/(16*pi) + Ca/32
    # v(u) on [3/8, 1/2]: v2 + Ca/(4*pi)*sin(4*pi*(u - 3/8)) -> int = v2*(1/8) + Ca/(16*pi*pi)
    # where v1 = Ca/(4*pi), v2 = Ca/(4*pi) + Ca/4
    # Sum = Ca * [1/(32*pi) - 1/(16*pi^2) + 1/(16*pi) + 1/32 + 1/(32*pi) + 1/32 + 1/(16*pi^2)]
    #     = Ca * [1/16 + 1/(8*pi)] = Ca * (pi + 2) / (16*pi) = 0.5
    # => Ca = 8*pi / (pi + 2) = 4.88812385... (Exact VDI 2143 Ca = 4.888!)
    ca = (8.0 * pi) / (pi + 2.0)
    w = 4.0 * pi
    if u <= 0.125:
        fpp = ca * math.sin(w * u)
        fppp = ca * w * math.cos(w * u)
        fp = (ca / w) * (1.0 - math.cos(w * u))
        f = (ca / w) * (u - math.sin(w * u) / w)
    elif u <= 0.375:
        du = u - 0.125
        v1 = ca / w
        s1 = (ca / w) * (0.125 - 1.0 / w)
        fpp = ca
        fppp = 0.0
        fp = v1 + ca * du
        f = s1 + v1 * du + 0.5 * ca * du * du
    elif u <= 0.5:
        du = u - 0.375
        v1 = ca / w
        s1 = (ca / w) * (0.125 - 1.0 / w)
        v2 = v1 + ca * 0.25
        s2 = s1 + v1 * 0.25 + 0.5 * ca * 0.0625
        fpp = ca * math.cos(w * du)
        fppp = -ca * w * math.sin(w * du)
        fp = v2 + (ca / w) * math.sin(w * du)
        f = s2 + v2 * du + (ca / (w * w)) * (1.0 - math.cos(w * du))
    else:
        f_m, fp_m, fpp_m, fppp_m = _eval_bestehorn(1.0 - u)
        return 1.0 - f_m, fp_m, -fpp_m, fppp_m
    return f, fp, fpp, fppp


def _eval_acc_trapezoid(u: float) -> Tuple[float, float, float, float]:
    """VDI 2143 Acceleration Trapezoid (Beschleunigungstrapez, lambda = 1/8, Ca = 16/3 = 5.333)."""
    # Piecewise linear acceleration on [0, 0.5]:
    # [0, 1/8]: a = 8*Ca*u
    # [1/8, 3/8]: a = Ca
    # [3/8, 1/2]: a = Ca*(1 - 8*(u - 3/8)) = Ca*(4 - 8*u)
    # Integral of v on [0, 0.5] = 0.5 => Ca = 16/3 = 5.333333...
    ca = 16.0 / 3.0
    if u <= 0.125:
        fppp = 8.0 * ca
        fpp = 8.0 * ca * u
        fp = 4.0 * ca * u * u
        f = (4.0 / 3.0) * ca * u * u * u
    elif u <= 0.375:
        du = u - 0.125
        v1 = 4.0 * ca * (0.125 ** 2)
        s1 = (4.0 / 3.0) * ca * (0.125 ** 3)
        fppp = 0.0
        fpp = ca
        fp = v1 + ca * du
        f = s1 + v1 * du + 0.5 * ca * du * du
    elif u <= 0.5:
        du = u - 0.375
        v1 = 4.0 * ca * (0.125 ** 2)
        s1 = (4.0 / 3.0) * ca * (0.125 ** 3)
        v2 = v1 + ca * 0.25
        s2 = s1 + v1 * 0.25 + 0.5 * ca * 0.0625
        fppp = -8.0 * ca
        fpp = ca - 8.0 * ca * du
        fp = v2 + ca * du - 4.0 * ca * du * du
        f = s2 + v2 * du + 0.5 * ca * du * du - (4.0 / 3.0) * ca * du * du * du
    else:
        f_m, fp_m, fpp_m, fppp_m = _eval_acc_trapezoid(1.0 - u)
        return 1.0 - f_m, fp_m, -fpp_m, fppp_m
    return f, fp, fpp, fppp


# ---------------------------------------------------------------------------
# Hermite Polynomial Evaluators (exact boundary matching for V, A, J)
# ---------------------------------------------------------------------------

def _eval_hermite3(
    u: float, dx: float, y0: float, y1: float, v0: float, v1: float
) -> Tuple[float, float, float, float]:
    """Cubic Hermite matching y0, y1, v0, v1 over [x0, x0 + dx]."""
    dy = y1 - y0
    m0 = v0 * dx
    m1 = v1 * dx
    c0 = y0
    c1 = m0
    c2 = 3.0 * dy - 2.0 * m0 - m1
    c3 = -2.0 * dy + m0 + m1

    y = ((c3 * u + c2) * u + c1) * u + c0
    yp = ((3.0 * c3 * u + 2.0 * c2) * u + c1) / dx
    ypp = (6.0 * c3 * u + 2.0 * c2) / (dx * dx)
    yppp = (6.0 * c3) / (dx * dx * dx)
    return y, yp, ypp, yppp


def _eval_hermite5(
    u: float,
    dx: float,
    y0: float,
    y1: float,
    v0: float,
    v1: float,
    a0: float,
    a1: float,
) -> Tuple[float, float, float, float]:
    """Quintic Hermite (TwinCAT POLYNOM5_MM / Automatic) matching y, v, a at both ends."""
    dy = y1 - y0
    m0 = v0 * dx
    m1 = v1 * dx
    k0 = a0 * dx * dx
    k1 = a1 * dx * dx

    c0 = y0
    c1 = m0
    c2 = 0.5 * k0
    c3 = 10.0 * dy - 6.0 * m0 - 4.0 * m1 - 1.5 * k0 + 0.5 * k1
    c4 = -15.0 * dy + 8.0 * m0 + 7.0 * m1 + 1.5 * k0 - k1
    c5 = 6.0 * dy - 3.0 * m0 - 3.0 * m1 - 0.5 * k0 + 0.5 * k1

    y = ((((c5 * u + c4) * u + c3) * u + c2) * u + c1) * u + c0
    yp = ((((5.0 * c5 * u + 4.0 * c4) * u + 3.0 * c3) * u + 2.0 * c2) * u + c1) / dx
    ypp = (((20.0 * c5 * u + 12.0 * c4) * u + 6.0 * c3) * u + 2.0 * c2) / (dx * dx)
    yppp = ((60.0 * c5 * u + 24.0 * c4) * u + 6.0 * c3) / (dx * dx * dx)
    return y, yp, ypp, yppp


def _eval_hermite7(
    u: float,
    dx: float,
    y0: float,
    y1: float,
    v0: float,
    v1: float,
    a0: float,
    a1: float,
    j0: float,
    j1: float,
) -> Tuple[float, float, float, float]:
    """Septic Hermite (TwinCAT POLYNOM7_MM) matching y, v, a, j at both ends."""
    dy = y1 - y0
    m0 = v0 * dx
    m1 = v1 * dx
    k0 = a0 * dx * dx
    k1 = a1 * dx * dx
    q0 = j0 * dx * dx * dx
    q1 = j1 * dx * dx * dx

    c0 = y0
    c1 = m0
    c2 = 0.5 * k0
    c3 = q0 / 6.0
    # Solve 4x4 system for [c4, c5, c6, c7] at u = 1:
    # c4 + c5 + c6 + c7 = r0
    # 4 c4 + 5 c5 + 6 c6 + 7 c7 = r1
    # 12 c4 + 20 c5 + 30 c6 + 42 c7 = r2
    # 24 c4 + 60 c5 + 120 c6 + 210 c7 = r3
    r0 = dy - c1 - c2 - c3
    r1 = m1 - c1 - 2.0 * c2 - 3.0 * c3
    r2 = k1 - 2.0 * c2 - 6.0 * c3
    r3 = q1 - 6.0 * c3

    # Exact closed-form inverse of the 4x4 Vandermonde-derivative matrix:
    c4 = 35.0 * r0 - 15.0 * r1 + 2.5 * r2 - r3 / 6.0
    c5 = -84.0 * r0 + 39.0 * r1 - 7.0 * r2 + 0.5 * r3
    c6 = 70.0 * r0 - 34.0 * r1 + 6.5 * r2 - 0.5 * r3
    c7 = -20.0 * r0 + 10.0 * r1 - 2.0 * r2 + r3 / 6.0

    y = ((((((c7 * u + c6) * u + c5) * u + c4) * u + c3) * u + c2) * u + c1) * u + c0
    yp = (
        (((((7.0 * c7 * u + 6.0 * c6) * u + 5.0 * c5) * u + 4.0 * c4) * u + 3.0 * c3) * u + 2.0 * c2)
        * u
        + c1
    ) / dx
    ypp = (
        ((((42.0 * c7 * u + 30.0 * c6) * u + 20.0 * c5) * u + 12.0 * c4) * u + 6.0 * c3) * u
        + 2.0 * c2
    ) / (dx * dx)
    yppp = (
        (((210.0 * c7 * u + 120.0 * c6) * u + 60.0 * c5) * u + 24.0 * c4) * u + 6.0 * c3
    ) / (dx * dx * dx)
    return y, yp, ypp, yppp


# ---------------------------------------------------------------------------
# Cubic Spline Solver (Natural & Periodic)
# ---------------------------------------------------------------------------

def _solve_linear_system(A: List[List[float]], b: List[float]) -> List[float]:
    """Gaussian elimination with partial pivoting for small dense systems."""
    n = len(b)
    M = [row[:] + [b[i]] for i, row in enumerate(A)]
    for col in range(n):
        piv = max(range(col, n), key=lambda r: abs(M[r][col]))
        if abs(M[piv][col]) < 1e-14:
            continue
        M[col], M[piv] = M[piv], M[col]
        div = M[col][col]
        for j in range(col, n + 1):
            M[col][j] /= div
        for r in range(n):
            if r != col and abs(M[r][col]) > 1e-15:
                factor = M[r][col]
                for j in range(col, n + 1):
                    M[r][j] -= factor * M[col][j]
    return [M[i][n] for i in range(n)]


def _compute_cubic_spline_second_derivs(
    xs: List[float], ys: List[float], periodic: bool = False
) -> List[float]:
    """Returns second derivatives M[0..n-1] at each knot."""
    n = len(xs)
    if n < 3:
        return [0.0] * n
    h = [xs[i + 1] - xs[i] for i in range(n - 1)]

    if not periodic:
        # Natural spline: M[0] = M[n-1] = 0
        m = n - 2
        A = [[0.0] * m for _ in range(m)]
        b = [0.0] * m
        for i in range(m):
            hi = h[i]
            hi1 = h[i + 1]
            if i > 0:
                A[i][i - 1] = hi
            A[i][i] = 2.0 * (hi + hi1)
            if i < m - 1:
                A[i][i + 1] = hi1
            b[i] = 6.0 * ((ys[i + 2] - ys[i + 1]) / hi1 - (ys[i + 1] - ys[i]) / hi)
        interior = _solve_linear_system(A, b)
        return [0.0] + interior + [0.0]

    # Periodic spline: M[n-1] = M[0], solve for M[0..n-2]
    m = n - 1
    A = [[0.0] * m for _ in range(m)]
    b = [0.0] * m
    for i in range(m):
        h_prev = h[(i - 1) % m]
        h_curr = h[i]
        A[i][(i - 1) % m] = h_prev
        A[i][i] = 2.0 * (h_prev + h_curr)
        A[i][(i + 1) % m] = h_curr
        slope_curr = (ys[i + 1] - ys[i]) / h_curr
        if i == 0:
            slope_prev = (ys[n - 1] - ys[n - 2]) / h[m - 1]
        else:
            slope_prev = (ys[i] - ys[i - 1]) / h_prev
        b[i] = 6.0 * (slope_curr - slope_prev)
    sol = _solve_linear_system(A, b)
    return sol + [sol[0]]


def _eval_spline_segment(
    u: float, dx: float, y0: float, y1: float, m0: float, m1: float
) -> Tuple[float, float, float, float]:
    t = u * dx
    s = dx - t
    y = (
        (m0 * s * s * s + m1 * t * t * t) / (6.0 * dx)
        + (y0 / dx - m0 * dx / 6.0) * s
        + (y1 / dx - m1 * dx / 6.0) * t
    )
    yp = (
        (-m0 * s * s + m1 * t * t) / (2.0 * dx)
        + (y1 - y0) / dx
        - (m1 - m0) * dx / 6.0
    )
    ypp = (m0 * s + m1 * t) / dx
    yppp = (m1 - m0) / dx
    return y, yp, ypp, yppp


# ---------------------------------------------------------------------------
# Main Cam Table Evaluator
# ---------------------------------------------------------------------------

def normalize_points(points: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    cleaned = []
    for idx, pt in enumerate(points):
        ft = str(pt.get("functionType") or "MOTIONFUNCTYPE_POLYNOM5_MM")
        if ft not in MOTION_FUNCTION_TYPES:
            ft = "MOTIONFUNCTYPE_POLYNOM5_MM"
        pt_type = str(pt.get("pointType") or "MOTIONPOINTTYPE_MOTION")
        if pt_type not in MOTION_POINT_TYPES:
            pt_type = "MOTIONPOINTTYPE_MOTION"
        cleaned.append(
            {
                "pointIndex": idx + 1,
                "masterPos": float(pt.get("masterPos", 0.0)),
                "slavePos": float(pt.get("slavePos", 0.0)),
                "slaveVelo": float(pt.get("slaveVelo", 0.0)),
                "slaveAcc": float(pt.get("slaveAcc", 0.0)),
                "slaveJerk": float(pt.get("slaveJerk", 0.0)),
                "functionType": ft,
                "pointType": pt_type,
                "customVelo": bool(pt.get("customVelo", False)),
                "customAcc": bool(pt.get("customAcc", False)),
            }
        )
    cleaned.sort(key=lambda p: p["masterPos"])
    for idx, p in enumerate(cleaned):
        p["pointIndex"] = idx + 1
    return cleaned


def recompute_point_derivatives(table: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Beckhoff TE1510-compatible automatic boundary derivative solver for PointType."""
    raw_pts = table.get("points") if isinstance(table, dict) else None
    if not isinstance(raw_pts, list) or not raw_pts:
        return raw_pts or []
    pts = sorted(raw_pts, key=lambda p: float(p.get("masterPos", 0.0)))
    n = len(pts)

    for p in pts:
        pt_type = p.get("pointType", "MOTIONPOINTTYPE_MOTION")
        if pt_type == "MOTIONPOINTTYPE_REST":
            p["slaveVelo"] = 0.0
            p["slaveAcc"] = 0.0
            p["slaveJerk"] = 0.0
        elif pt_type == "MOTIONPOINTTYPE_TURN":
            p["slaveVelo"] = 0.0
        elif pt_type == "MOTIONPOINTTYPE_VELOCITY":
            p["slaveAcc"] = 0.0
            p["slaveJerk"] = 0.0

    if n < 2:
        return raw_pts
    for i in range(n - 1):
        if float(pts[i + 1].get("masterPos", 0.0)) - float(pts[i].get("masterPos", 0.0)) <= 1e-9:
            return raw_pts

    xs = [float(p.get("masterPos", 0.0)) for p in pts]
    ys = [float(p.get("slavePos", 0.0)) for p in pts]
    periodic = bool(table.get("periodic", True))
    closed_y = periodic and n >= 3 and abs(ys[-1] - ys[0]) < 1e-6

    m_spline = _compute_cubic_spline_second_derivs(xs, ys, periodic=closed_y)
    v_spline = [0.0] * n
    for i in range(n - 1):
        dx = xs[i + 1] - xs[i]
        dy = ys[i + 1] - ys[i]
        v_spline[i] = dy / dx - ((2.0 * m_spline[i] + m_spline[i + 1]) * dx) / 6.0
    dx_last = xs[-1] - xs[-2]
    dy_last = ys[-1] - ys[-2]
    v_spline[-1] = (
        v_spline[0]
        if closed_y
        else dy_last / dx_last + ((m_spline[-2] + 2.0 * m_spline[-1]) * dx_last) / 6.0
    )

    for i, p in enumerate(pts):
        pt_type = p.get("pointType", "MOTIONPOINTTYPE_MOTION")
        if pt_type == "MOTIONPOINTTYPE_VELOCITY":
            if not p.get("customVelo"):
                out_lin = i < n - 1 and p.get("functionType") == "MOTIONFUNCTYPE_POLYNOM1"
                in_lin = i > 0 and pts[i - 1].get("functionType") == "MOTIONFUNCTYPE_POLYNOM1"
                wrap_lin = i == 0 and periodic and n >= 2 and pts[-2].get("functionType") == "MOTIONFUNCTYPE_POLYNOM1"
                if out_lin:
                    v = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i])
                elif in_lin:
                    v = (ys[i] - ys[i - 1]) / (xs[i] - xs[i - 1])
                elif wrap_lin:
                    v = (ys[-1] - ys[-2]) / (xs[-1] - xs[-2])
                elif 0 < i < n - 1:
                    h1, h2 = xs[i] - xs[i - 1], xs[i + 1] - xs[i]
                    d1, d2 = (ys[i] - ys[i - 1]) / h1, (ys[i + 1] - ys[i]) / h2
                    v = (h2 * d1 + h1 * d2) / (h1 + h2)
                elif closed_y:
                    h1, h2 = xs[-1] - xs[-2], xs[1] - xs[0]
                    d1, d2 = (ys[-1] - ys[-2]) / h1, (ys[1] - ys[0]) / h2
                    v = (h2 * d1 + h1 * d2) / (h1 + h2)
                elif i == 0:
                    v = (ys[1] - ys[0]) / (xs[1] - xs[0])
                else:
                    v = (ys[-1] - ys[-2]) / (xs[-1] - xs[-2])
                p["slaveVelo"] = round(v, 6)
        elif pt_type == "MOTIONPOINTTYPE_MOTION":
            if not p.get("customVelo"):
                p["slaveVelo"] = round(v_spline[i], 6)
            if not p.get("customAcc"):
                p["slaveAcc"] = round(m_spline[i], 6)
        elif pt_type == "MOTIONPOINTTYPE_TURN":
            if not p.get("customAcc"):
                p["slaveAcc"] = 0.0

    if any(p.get("pointType") == "MOTIONPOINTTYPE_TURN" and not p.get("customAcc") for p in pts):
        for _ in range(4):
            for i, p in enumerate(pts):
                if p.get("pointType") != "MOTIONPOINTTYPE_TURN" or p.get("customAcc"):
                    continue
                if 0 < i < n - 1:
                    dx1, dy1 = xs[i] - xs[i - 1], ys[i] - ys[i - 1]
                    dx2, dy2 = xs[i + 1] - xs[i], ys[i + 1] - ys[i]
                    vp, ap = float(pts[i - 1].get("slaveVelo", 0.0)), float(pts[i - 1].get("slaveAcc", 0.0))
                    vn, an = float(pts[i + 1].get("slaveVelo", 0.0)), float(pts[i + 1].get("slaveAcc", 0.0))
                    r_right = (60.0 * dy2 - 24.0 * vn * dx2 + 3.0 * an * dx2 * dx2) / (dx2 ** 3)
                    r_left = (60.0 * dy1 - 24.0 * vp * dx1 - 3.0 * ap * dx1 * dx1) / (dx1 ** 3)
                    a_turn = (r_right - r_left) / (9.0 * (1.0 / dx1 + 1.0 / dx2))
                elif closed_y:
                    dx1, dy1 = xs[-1] - xs[-2], ys[-1] - ys[-2]
                    dx2, dy2 = xs[1] - xs[0], ys[1] - ys[0]
                    vp, ap = float(pts[-2].get("slaveVelo", 0.0)), float(pts[-2].get("slaveAcc", 0.0))
                    vn, an = float(pts[1].get("slaveVelo", 0.0)), float(pts[1].get("slaveAcc", 0.0))
                    r_right = (60.0 * dy2 - 24.0 * vn * dx2 + 3.0 * an * dx2 * dx2) / (dx2 ** 3)
                    r_left = (60.0 * dy1 - 24.0 * vp * dx1 - 3.0 * ap * dx1 * dx1) / (dx1 ** 3)
                    a_turn = (r_right - r_left) / (9.0 * (1.0 / dx1 + 1.0 / dx2))
                elif i == 0:
                    dx, dy = xs[1] - xs[0], ys[1] - ys[0]
                    v1, a1 = float(pts[1].get("slaveVelo", 0.0)), float(pts[1].get("slaveAcc", 0.0))
                    a_turn = (20.0 * dy - 8.0 * v1 * dx + a1 * dx * dx) / (3.0 * dx * dx)
                else:
                    dx, dy = xs[-1] - xs[-2], ys[-1] - ys[-2]
                    v0, a0 = float(pts[-2].get("slaveVelo", 0.0)), float(pts[-2].get("slaveAcc", 0.0))
                    a_turn = (-20.0 * dy + 8.0 * v0 * dx + a0 * dx * dx) / (3.0 * dx * dx)
                p["slaveAcc"] = round(a_turn, 6)

    return raw_pts


def _eval_segment(
    p0: Dict[str, Any],
    p1: Dict[str, Any],
    u: float,
    spline_m: Optional[Tuple[float, float]] = None,
) -> Tuple[float, float, float, float]:
    dx = p1["masterPos"] - p0["masterPos"]
    if dx <= 1e-12:
        return p0["slavePos"], p0["slaveVelo"], p0["slaveAcc"], p0["slaveJerk"]

    ft = p0["functionType"]
    y0, y1 = p0["slavePos"], p1["slavePos"]
    dy = y1 - y0

    if ft == "MOTIONFUNCTYPE_POLYNOM5_MM":
        return _eval_hermite5(
            u, dx, y0, y1, p0["slaveVelo"], p1["slaveVelo"], p0["slaveAcc"], p1["slaveAcc"]
        )
    if ft == "MOTIONFUNCTYPE_POLYNOM7_MM":
        return _eval_hermite7(
            u,
            dx,
            y0,
            y1,
            p0["slaveVelo"],
            p1["slaveVelo"],
            p0["slaveAcc"],
            p1["slaveAcc"],
            p0["slaveJerk"],
            p1["slaveJerk"],
        )
    if ft == "MOTIONFUNCTYPE_POLYNOM3_VV":
        return _eval_hermite3(u, dx, y0, y1, p0["slaveVelo"], p1["slaveVelo"])

    if ft in ("MOTIONFUNCTYPE_SPLINE_NATURAL", "MOTIONFUNCTYPE_SPLINE_PERIODIC") and spline_m:
        return _eval_spline_segment(u, dx, y0, y1, spline_m[0], spline_m[1])

    law_map = {
        "MOTIONFUNCTYPE_POLYNOM1": _eval_poly1,
        "MOTIONFUNCTYPE_POLYNOM3": _eval_poly3_rr,
        "MOTIONFUNCTYPE_POLYNOM5": _eval_poly5_rr,
        "MOTIONFUNCTYPE_SINUSLINIE": _eval_sinus,
        "MOTIONFUNCTYPE_MODSINUSLINIE": _eval_mod_sinus,
        "MOTIONFUNCTYPE_BESTEHORN": _eval_bestehorn,
        "MOTIONFUNCTYPE_BESCHLTRAPEZ": _eval_acc_trapezoid,
    }
    fn = law_map.get(ft, _eval_poly5_rr)
    f, fp, fpp, fppp = fn(u)
    return (
        y0 + dy * f,
        (dy / dx) * fp,
        (dy / (dx * dx)) * fpp,
        (dy / (dx * dx * dx)) * fppp,
    )


def evaluate_cam_table(
    table: Dict[str, Any],
    samples: int = 361,
) -> Dict[str, Any]:
    """
    Evaluate a cam table across `samples` equidistant master positions.
    Returns geometric & physical curves, continuity diagnostics, and peak KPIs.
    """
    pts = normalize_points(table.get("points", []))
    master_velo = float(table.get("masterVelo", 360.0))
    if master_velo <= 0:
        master_velo = 1.0
    periodic = bool(table.get("periodic", True))
    samples = max(16, min(int(samples), 4000))

    if len(pts) < 2:
        return {
            "ok": False,
            "error": "En az 2 cam noktası gereklidir.",
            "points": pts,
        }

    # Check strictly increasing master positions
    for i in range(len(pts) - 1):
        if pts[i + 1]["masterPos"] <= pts[i]["masterPos"] + 1e-9:
            return {
                "ok": False,
                "error": f"MasterPos kesinlikle artan olmalıdır (Nokta {i+1} ve {i+2} çakışıyor).",
                "points": pts,
            }

    # Precompute spline second derivatives if any spline segments exist
    xs_all = [p["masterPos"] for p in pts]
    ys_all = [p["slavePos"] for p in pts]
    spline_nat = _compute_cubic_spline_second_derivs(xs_all, ys_all, periodic=False)
    spline_per = _compute_cubic_spline_second_derivs(xs_all, ys_all, periodic=True)

    x_min = pts[0]["masterPos"]
    x_max = pts[-1]["masterPos"]
    span = x_max - x_min

    out_x: List[float] = []
    out_s: List[float] = []
    out_v: List[float] = []
    out_a: List[float] = []
    out_j: List[float] = []
    out_vg: List[float] = []
    out_ag: List[float] = []
    out_jg: List[float] = []

    mv2 = master_velo * master_velo
    mv3 = mv2 * master_velo

    seg_idx = 0
    num_segs = len(pts) - 1

    for i in range(samples):
        x = x_min + (span * i) / (samples - 1)
        while seg_idx < num_segs - 1 and x > pts[seg_idx + 1]["masterPos"]:
            seg_idx += 1
        p0 = pts[seg_idx]
        p1 = pts[seg_idx + 1]
        dx = p1["masterPos"] - p0["masterPos"]
        u = max(0.0, min(1.0, (x - p0["masterPos"]) / dx))

        sm = None
        if p0["functionType"] == "MOTIONFUNCTYPE_SPLINE_NATURAL":
            sm = (spline_nat[seg_idx], spline_nat[seg_idx + 1])
        elif p0["functionType"] == "MOTIONFUNCTYPE_SPLINE_PERIODIC":
            sm = (spline_per[seg_idx], spline_per[seg_idx + 1])

        s, vg, ag, jg = _eval_segment(p0, p1, u, sm)
        out_x.append(round(x, 6))
        out_s.append(round(s, 6))
        out_vg.append(round(vg, 6))
        out_ag.append(round(ag, 6))
        out_jg.append(round(jg, 6))
        out_v.append(round(vg * master_velo, 6))
        out_a.append(round(ag * mv2, 6))
        out_j.append(round(jg * mv3, 6))

    # Continuity checks at interior joints + periodic wrap
    continuity_issues: List[Dict[str, Any]] = []
    c0_ok = True
    c1_ok = True
    c2_ok = True

    def _seg_ends(idx: int) -> Tuple[Tuple[float, float, float, float], Tuple[float, float, float, float]]:
        p0, p1 = pts[idx], pts[idx + 1]
        sm = None
        if p0["functionType"] == "MOTIONFUNCTYPE_SPLINE_NATURAL":
            sm = (spline_nat[idx], spline_nat[idx + 1])
        elif p0["functionType"] == "MOTIONFUNCTYPE_SPLINE_PERIODIC":
            sm = (spline_per[idx], spline_per[idx + 1])
        return _eval_segment(p0, p1, 0.0, sm), _eval_segment(p0, p1, 1.0, sm)

    seg_bounds = [_seg_ends(i) for i in range(num_segs)]

    for i in range(num_segs - 1):
        left = seg_bounds[i][1]
        right = seg_bounds[i + 1][0]
        dv = abs(right[1] - left[1]) * master_velo
        da = abs(right[2] - left[2]) * mv2
        if dv > 1e-3:
            c1_ok = False
            continuity_issues.append(
                {
                    "pointIndex": i + 2,
                    "masterPos": pts[i + 1]["masterPos"],
                    "level": "C1",
                    "message": f"Nokta {i+2} (X={pts[i+1]['masterPos']:.2f}): Hız sıçraması Δv={dv:.2f}",
                }
            )
        if da > 1e-2:
            c2_ok = False
            continuity_issues.append(
                {
                    "pointIndex": i + 2,
                    "masterPos": pts[i + 1]["masterPos"],
                    "level": "C2",
                    "message": f"Nokta {i+2} (X={pts[i+1]['masterPos']:.2f}): İvme sıçraması Δa={da:.2f}",
                }
            )

    if periodic:
        start_val = seg_bounds[0][0]
        end_val = seg_bounds[-1][1]
        ds_wrap = abs(end_val[0] - start_val[0])
        dv_wrap = abs(end_val[1] - start_val[1]) * master_velo
        da_wrap = abs(end_val[2] - start_val[2]) * mv2
        if str(table.get("slaveUnit") or "mm") == "mm" and ds_wrap > 1e-3:
            c0_ok = False
            continuity_issues.append(
                {
                    "pointIndex": 1,
                    "masterPos": x_min,
                    "level": "C0-Periodic",
                    "message": f"Periyodik doğrusal tabloda başlangıç/bitiş pozisyon farkı Δs={ds_wrap:.2f} mm",
                }
            )
        if dv_wrap > 1e-3:
            c1_ok = False
            continuity_issues.append(
                {
                    "pointIndex": 1,
                    "masterPos": x_min,
                    "level": "C1-Periodic",
                    "message": f"Periyodik geçişte hız sıçraması Δv={dv_wrap:.2f}",
                }
            )
        if da_wrap > 1e-2:
            c2_ok = False
            continuity_issues.append(
                {
                    "pointIndex": 1,
                    "masterPos": x_min,
                    "level": "C2-Periodic",
                    "message": f"Periyodik geçişte ivme sıçraması Δa={da_wrap:.2f}",
                }
            )

    max_v = max(abs(v) for v in out_v)
    max_a = max(abs(a) for a in out_a)
    max_j = max(abs(j) for j in out_j)
    rms_a = math.sqrt(sum(a * a for a in out_a) / len(out_a))

    v_lim = float(table.get("veloLimit") or 0.0)
    a_lim = float(table.get("accLimit") or 0.0)
    j_lim = float(table.get("jerkLimit") or 0.0)

    return {
        "ok": True,
        "points": pts,
        "curves": {
            "x": out_x,
            "s": out_s,
            "v": out_v,
            "a": out_a,
            "j": out_j,
            "vg": out_vg,
            "ag": out_ag,
            "jg": out_jg,
        },
        "kpi": {
            "minPos": round(min(out_s), 4),
            "maxPos": round(max(out_s), 4),
            "stroke": round(max(out_s) - min(out_s), 4),
            "peakVelo": round(max_v, 3),
            "peakAcc": round(max_a, 3),
            "rmsAcc": round(rms_a, 3),
            "peakJerk": round(max_j, 3),
            "veloExceeded": v_lim > 0 and max_v > v_lim,
            "accExceeded": a_lim > 0 and max_a > a_lim,
            "jerkExceeded": j_lim > 0 and max_j > j_lim,
            "c0": c0_ok,
            "c1": c1_ok,
            "c2": c2_ok,
        },
        "continuityIssues": continuity_issues,
    }


# ---------------------------------------------------------------------------
# TwinCAT 3 Code Generators (ST, .TcGVL/.TcPOU XML, CSV)
# ---------------------------------------------------------------------------

def _safe_ident(name: str, fallback: str = "Cam1") -> str:
    out = "".join(ch if (ch.isalnum() or ch == "_") else "_" for ch in str(name or ""))
    if not out or out[0].isdigit():
        out = fallback + "_" + out
    return out


def compile_points_for_twincat(raw_points: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Convert virtual spline segments into mathematically identical native TwinCAT POLYNOM3_VV segments."""
    pts = [dict(p) for p in normalize_points(raw_points or [])]
    if len(pts) < 2:
        return pts
    has_spline = any(
        p["functionType"] in ("MOTIONFUNCTYPE_SPLINE_NATURAL", "MOTIONFUNCTYPE_SPLINE_PERIODIC")
        for p in pts[:-1]
    )
    if not has_spline:
        return pts

    xs = [p["masterPos"] for p in pts]
    ys = [p["slavePos"] for p in pts]
    m_nat = _compute_cubic_spline_second_derivs(xs, ys, periodic=False)
    m_per = _compute_cubic_spline_second_derivs(xs, ys, periodic=True)

    for i in range(len(pts) - 1):
        ft = pts[i]["functionType"]
        if ft not in ("MOTIONFUNCTYPE_SPLINE_NATURAL", "MOTIONFUNCTYPE_SPLINE_PERIODIC"):
            continue
        m_arr = m_per if ft == "MOTIONFUNCTYPE_SPLINE_PERIODIC" else m_nat
        dx = pts[i + 1]["masterPos"] - pts[i]["masterPos"]
        dy = pts[i + 1]["slavePos"] - pts[i]["slavePos"]
        if dx <= 1e-12:
            continue
        m0, m1 = m_arr[i], m_arr[i + 1]
        v0 = dy / dx - ((2.0 * m0 + m1) * dx) / 6.0
        v1 = dy / dx + ((m0 + 2.0 * m1) * dx) / 6.0

        pts[i]["functionType"] = "MOTIONFUNCTYPE_POLYNOM3_VV"
        pts[i]["pointType"] = "MOTIONPOINTTYPE_MOTION"
        pts[i]["slaveVelo"] = v0

        next_is_last = (i + 1) == (len(pts) - 1)
        next_ft = pts[i + 1]["functionType"]
        next_is_spline = next_ft in ("MOTIONFUNCTYPE_SPLINE_NATURAL", "MOTIONFUNCTYPE_SPLINE_PERIODIC")
        next_uses_velo = (not next_is_last) and bool(
            MOTION_FUNCTION_TYPES.get(next_ft, {}).get("uses_velo", False)
        )
        if next_is_last or next_is_spline or not next_uses_velo:
            pts[i + 1]["slaveVelo"] = v1
            pts[i + 1]["pointType"] = "MOTIONPOINTTYPE_MOTION"
    return pts


def generate_twincat_st(
    tables: List[Dict[str, Any]],
    mode: str = "motion_function",
    equidistant_samples: int = 361,
) -> Dict[str, str]:
    """
    Generate production-ready TwinCAT 3 Structured Text (Tc2_MC2_Camming)
    for unlimited Cam Tables without requiring TE1510 CAM Design Tool.
    Returns dict with `gvl_st`, `fb_st`, and `combined_st`.
    """
    if mode not in ("motion_function", "equidistant"):
        mode = "motion_function"
    equidistant_samples = max(16, min(int(equidistant_samples), 2048))
    seen_ids: Dict[int, str] = {}
    if len(tables) > 1:
        for idx, tbl in enumerate(tables):
            cid = int(tbl.get("camTableId", idx + 1))
            if cid < 1 or cid > 255:
                raise ValueError(f"Geçersiz CamTableID ({cid}). İzin verilen aralık: 1..255.")
            if cid in seen_ids:
                raise ValueError(f"Çakışan CamTableID ({cid}): '{seen_ids[cid]}' ve '{tbl.get('name', cid)}'.")
            seen_ids[cid] = str(tbl.get("name", f"Cam{cid}"))

    gvl_lines: List[str] = [
        "(* ============================================================================",
        "   Generated by CamBench (BATR-IZMIR) — TwinCAT 3 Tc2_MC2_Camming",
        f"   Mode: {'MC_TABLETYPE_MOTIONFUNCTION (Analytical)' if mode == 'motion_function' else f'MC_TABLETYPE_EQUIDISTANT ({equidistant_samples} pts)'}",
        "   Requires library: Tc2_MC2_Camming",
        "   ============================================================================ *)",
        "{attribute 'qualified_only'}",
        "VAR_GLOBAL",
    ]

    fb_decl: List[str] = [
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
    ]

    fb_body: List[str] = [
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
    ]

    step = 10
    used_arr_names: set[str] = set()
    for t_idx, tbl in enumerate(tables):
        cam_id = max(1, min(255, int(tbl.get("camTableId", t_idx + 1))))
        ident = _safe_ident(tbl.get("name", f"Cam{cam_id}"), f"Cam{cam_id}")
        periodic = "TRUE" if tbl.get("periodic", True) else "FALSE"
        pts = compile_points_for_twincat(tbl.get("points", []))
        if len(pts) < 2:
            continue

        base_suffix = "Points" if mode == "motion_function" else "Table"
        arr_name = f"a{ident}_{base_suffix}"
        if arr_name in used_arr_names:
            arr_name = f"a{ident}_ID{cam_id}_{base_suffix}"
            n_dup = 2
            while arr_name in used_arr_names:
                arr_name = f"a{ident}_ID{cam_id}_{n_dup}_{base_suffix}"
                n_dup += 1
        used_arr_names.add(arr_name)

        if mode == "motion_function":
            n_pts = len(pts)
            gvl_lines.append(
                f"    (* Table ID {cam_id}: {tbl.get('name', ident)} — {n_pts} MotionFunction points *)"
            )
            gvl_lines.append(f"    {arr_name} : ARRAY[1..{n_pts}] OF MC_MotionFunctionPoint := [")
            for p_i, p in enumerate(pts):
                comma = "," if p_i < n_pts - 1 else ""
                rel_next = 1 if p_i < n_pts - 1 else 0
                gvl_lines.append(
                    f"        (PointIndex := {p['pointIndex']}, "
                    f"FunctionType := {p['functionType']}, "
                    f"PointType := {p['pointType']}, "
                    f"RelIndexNextPoint := {rel_next}, "
                    f"MasterPos := {p['masterPos']:.6f}, "
                    f"SlavePos := {p['slavePos']:.6f}, "
                    f"SlaveVelo := {p['slaveVelo']:.6f}, "
                    f"SlaveAcc := {p['slaveAcc']:.6f}, "
                    f"SlaveJerk := {p['slaveJerk']:.6f}){comma}"
                )
            gvl_lines.append("    ];")
            gvl_lines.append("")

            fb_body.extend(
                [
                    f"    {step}: (* Configure & load Table ID {cam_id}: {ident} *)",
                    f"        stCamRef.pArray      := ADR(GVL_CamTables.{arr_name});",
                    f"        stCamRef.ArraySize   := SIZEOF(GVL_CamTables.{arr_name});",
                    f"        stCamRef.TableType   := MC_TABLETYPE_MOTIONFUNCTION;",
                    f"        stCamRef.NoOfRows    := {n_pts};",
                    f"        stCamRef.NoOfColumns := 1;",
                    f"        fbCamSelect(Execute := FALSE, CamTable := stCamRef);",
                    f"        nState := {step + 1};",
                    f"    {step + 1}:",
                    f"        fbCamSelect(",
                    f"            Execute    := TRUE,",
                    f"            Periodic   := {periodic},",
                    f"            CamTableID := {cam_id},",
                    f"            CamTable   := stCamRef",
                    f"        );",
                    f"        IF fbCamSelect.Done THEN",
                    f"            fbCamSelect(Execute := FALSE, CamTable := stCamRef);",
                    f"            nLoadedCnt := nLoadedCnt + 1;",
                    f"            nState := {step + 10};",
                    f"        ELSIF fbCamSelect.Error THEN",
                    f"            bError := TRUE;",
                    f"            bBusy := FALSE;",
                    f"            nErrorId := fbCamSelect.ErrorID;",
                    f"            fbCamSelect(Execute := FALSE, CamTable := stCamRef);",
                    f"            nState := 0;",
                    f"        END_IF",
                ]
            )
        else:
            ev = evaluate_cam_table(tbl, samples=equidistant_samples)
            if not ev.get("ok"):
                continue
            xs = ev["curves"]["x"]
            ss = ev["curves"]["s"]
            n_rows = len(xs)
            gvl_lines.append(
                f"    (* Table ID {cam_id}: {tbl.get('name', ident)} — {n_rows} Equidistant points *)"
            )
            gvl_lines.append(f"    {arr_name} : ARRAY[1..{n_rows}, 1..2] OF LREAL := [")
            for r_i in range(n_rows):
                comma = "," if r_i < n_rows - 1 else ""
                gvl_lines.append(f"        {xs[r_i]:.6f}, {ss[r_i]:.6f}{comma}")
            gvl_lines.append("    ];")
            gvl_lines.append("")

            fb_body.extend(
                [
                    f"    {step}: (* Configure & load Equidistant Table ID {cam_id}: {ident} *)",
                    f"        stCamRef.pArray      := ADR(GVL_CamTables.{arr_name});",
                    f"        stCamRef.ArraySize   := SIZEOF(GVL_CamTables.{arr_name});",
                    f"        stCamRef.TableType   := MC_TABLETYPE_EQUIDISTANT;",
                    f"        stCamRef.NoOfRows    := {n_rows};",
                    f"        stCamRef.NoOfColumns := 2;",
                    f"        fbCamSelect(Execute := FALSE, CamTable := stCamRef);",
                    f"        nState := {step + 1};",
                    f"    {step + 1}:",
                    f"        fbCamSelect(",
                    f"            Execute    := TRUE,",
                    f"            Periodic   := {periodic},",
                    f"            CamTableID := {cam_id},",
                    f"            CamTable   := stCamRef",
                    f"        );",
                    f"        IF fbCamSelect.Done THEN",
                    f"            fbCamSelect(Execute := FALSE, CamTable := stCamRef);",
                    f"            nLoadedCnt := nLoadedCnt + 1;",
                    f"            nState := {step + 10};",
                    f"        ELSIF fbCamSelect.Error THEN",
                    f"            bError := TRUE;",
                    f"            bBusy := FALSE;",
                    f"            nErrorId := fbCamSelect.ErrorID;",
                    f"            fbCamSelect(Execute := FALSE, CamTable := stCamRef);",
                    f"            nState := 0;",
                    f"        END_IF",
                ]
            )
        step += 10

    fb_body.extend(
        [
            f"    {step}: (* All tables loaded *)",
            "        bBusy := FALSE;",
            "        bDone := TRUE;",
            "        nState := 0;",
            "END_CASE",
        ]
    )

    gvl_lines.append("END_VAR")

    gvl_st = "\n".join(gvl_lines) + "\n"
    fb_st = "\n".join(fb_decl) + "\n\n" + "\n".join(fb_body) + "\n"
    combined_st = gvl_st + "\n(* ---------------------------------------------------------------------------- *)\n\n" + fb_st

    return {
        "gvl_st": gvl_st,
        "fb_decl": "\n".join(fb_decl),
        "fb_body": "\n".join(fb_body),
        "fb_st": fb_st,
        "combined_st": combined_st,
    }


def generate_twincat_xml(
    tables: List[Dict[str, Any]],
    mode: str = "motion_function",
    equidistant_samples: int = 360,
) -> Dict[str, str]:
    """Generate native TwinCAT 3 .TcGVL and .TcPOU XML files for direct import."""
    st = generate_twincat_st(tables, mode=mode, equidistant_samples=equidistant_samples)
    gvl_guid = "{" + str(uuid.uuid4()) + "}"
    pou_guid = "{" + str(uuid.uuid4()) + "}"

    tcgvl = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<TcPlcObject Version="1.1.0.1" ProductVersion="3.1.4026.0">\n'
        f'  <GVL Name="GVL_CamTables" Id="{gvl_guid}">\n'
        f'    <Declaration><![CDATA[{st["gvl_st"]}]]></Declaration>\n'
        "  </GVL>\n"
        "</TcPlcObject>\n"
    )
    tcpou = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<TcPlcObject Version="1.1.0.1" ProductVersion="3.1.4026.0">\n'
        f'  <POU Name="FB_LoadCamTables" Id="{pou_guid}" SpecialFunc="None">\n'
        f'    <Declaration><![CDATA[{st["fb_decl"]}]]></Declaration>\n'
        "    <Implementation>\n"
        f'      <ST><![CDATA[{st["fb_body"]}]]></ST>\n'
        "    </Implementation>\n"
        "  </POU>\n"
        "</TcPlcObject>\n"
    )
    return {"GVL_CamTables.TcGVL": tcgvl, "FB_LoadCamTables.TcPOU": tcpou}


def generate_csv(
    table: Dict[str, Any],
    mode: str = "equidistant",
    samples: int = 360,
    delimiter: str = ";",
) -> str:
    """Export either equidistant sampled curves or raw MotionFunction points as CSV."""
    d = ";" if delimiter == ";" else ","
    if mode == "points":
        pts = normalize_points(table.get("points", []))
        lines = [
            d.join(
                [
                    "PointIndex",
                    "MasterPos",
                    "SlavePos",
                    "SlaveVelo",
                    "SlaveAcc",
                    "SlaveJerk",
                    "FunctionType",
                    "PointType",
                ]
            )
        ]
        for p in pts:
            lines.append(
                d.join(
                    [
                        str(p["pointIndex"]),
                        f"{p['masterPos']:.6f}",
                        f"{p['slavePos']:.6f}",
                        f"{p['slaveVelo']:.6f}",
                        f"{p['slaveAcc']:.6f}",
                        f"{p['slaveJerk']:.6f}",
                        p["functionType"],
                        p["pointType"],
                    ]
                )
            )
        return "\n".join(lines) + "\n"

    ev = evaluate_cam_table(table, samples=samples)
    if not ev.get("ok"):
        raise ValueError(ev.get("error", "Cam evaluation failed"))
    c = ev["curves"]
    lines = [d.join(["MasterPos", "SlavePos", "SlaveVelo", "SlaveAcc", "SlaveJerk"])]
    for i in range(len(c["x"])):
        lines.append(
            d.join(
                [
                    f"{c['x'][i]:.6f}",
                    f"{c['s'][i]:.6f}",
                    f"{c['v'][i]:.6f}",
                    f"{c['a'][i]:.6f}",
                    f"{c['j'][i]:.6f}",
                ]
            )
        )
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------------------
# Built-in Industrial Cam Templates
# ---------------------------------------------------------------------------

def get_templates() -> List[Dict[str, Any]]:
    return [
        {
            "key": "pick_and_place",
            "title": "Pick & Place (Dwell-Move-Dwell)",
            "description": "360° master döngüsü: 0→120 mm strok, alt/üst bekleme (dwell), darbesiz Polynom 5.",
            "table": {
                "name": "PickAndPlace",
                "camTableId": 1,
                "periodic": True,
                "masterUnit": "°",
                "slaveUnit": "mm",
                "masterVelo": 360.0,
                "veloLimit": 600.0,
                "accLimit": 5000.0,
                "jerkLimit": 0.0,
                "color": "#3b82f6",
                "points": [
                    {"masterPos": 0.0, "slavePos": 0.0, "slaveVelo": 0.0, "slaveAcc": 0.0, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_REST"},
                    {"masterPos": 45.0, "slavePos": 0.0, "slaveVelo": 0.0, "slaveAcc": 0.0, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM5_MM", "pointType": "MOTIONPOINTTYPE_REST"},
                    {"masterPos": 150.0, "slavePos": 120.0, "slaveVelo": 0.0, "slaveAcc": 0.0, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_REST"},
                    {"masterPos": 210.0, "slavePos": 120.0, "slaveVelo": 0.0, "slaveAcc": 0.0, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM5_MM", "pointType": "MOTIONPOINTTYPE_REST"},
                    {"masterPos": 315.0, "slavePos": 0.0, "slaveVelo": 0.0, "slaveAcc": 0.0, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_REST"},
                    {"masterPos": 360.0, "slavePos": 0.0, "slaveVelo": 0.0, "slaveAcc": 0.0, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_REST"},
                ],
            },
        },
        {
            "key": "flying_saw",
            "title": "Flying Saw (Uçan Testere)",
            "description": "Senkron kesme bölgesi (eğim=1.0) + pürüzsüz hızlanma ve geri dönüş.",
            "table": {
                "name": "FlyingSaw",
                "camTableId": 2,
                "periodic": True,
                "masterUnit": "mm",
                "slaveUnit": "mm",
                "masterVelo": 500.0,
                "veloLimit": 900.0,
                "accLimit": 8000.0,
                "jerkLimit": 0.0,
                "color": "#22c55e",
                "points": [
                    {"masterPos": 0.0, "slavePos": 0.0, "slaveVelo": 0.0, "slaveAcc": 0.0, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM5_MM", "pointType": "MOTIONPOINTTYPE_REST"},
                    {"masterPos": 120.0, "slavePos": 60.0, "slaveVelo": 1.0, "slaveAcc": 0.0, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_VELOCITY"},
                    {"masterPos": 260.0, "slavePos": 200.0, "slaveVelo": 1.0, "slaveAcc": 0.0, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM5_MM", "pointType": "MOTIONPOINTTYPE_VELOCITY"},
                    {"masterPos": 340.0, "slavePos": 240.0, "slaveVelo": 0.0, "slaveAcc": -0.011058, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM5_MM", "pointType": "MOTIONPOINTTYPE_TURN"},
                    {"masterPos": 560.0, "slavePos": 0.0, "slaveVelo": 0.0, "slaveAcc": 0.0, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_REST"},
                    {"masterPos": 600.0, "slavePos": 0.0, "slaveVelo": 0.0, "slaveAcc": 0.0, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_REST"},
                ],
            },
        },
        {
            "key": "rotary_knife",
            "title": "Rotary Knife (Döner Bıçak)",
            "description": "360° sürekli dönen bıçak: kesim penceresinde 1:1 senkron, aradaki bölgede hızlanma/yavaşlama.",
            "table": {
                "name": "RotaryKnife",
                "camTableId": 3,
                "periodic": True,
                "masterUnit": "°",
                "slaveUnit": "°",
                "masterVelo": 360.0,
                "veloLimit": 700.0,
                "accLimit": 6000.0,
                "jerkLimit": 0.0,
                "color": "#f59e0b",
                "points": [
                    {"masterPos": 0.0, "slavePos": 0.0, "slaveVelo": 1.0, "slaveAcc": 0.0, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_VELOCITY"},
                    {"masterPos": 60.0, "slavePos": 60.0, "slaveVelo": 1.0, "slaveAcc": 0.0, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM5_MM", "pointType": "MOTIONPOINTTYPE_VELOCITY"},
                    {"masterPos": 180.0, "slavePos": 210.0, "slaveVelo": 1.35, "slaveAcc": 0.0, "slaveJerk": 0.0, "customVelo": True, "customAcc": True, "functionType": "MOTIONFUNCTYPE_POLYNOM5_MM", "pointType": "MOTIONPOINTTYPE_MOTION"},
                    {"masterPos": 300.0, "slavePos": 300.0, "slaveVelo": 1.0, "slaveAcc": 0.0, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_VELOCITY"},
                    {"masterPos": 360.0, "slavePos": 360.0, "slaveVelo": 1.0, "slaveAcc": 0.0, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_VELOCITY"},
                ],
            },
        },
        {
            "key": "modsin_indexer",
            "title": "Döner Tabla İndeksleme (ModSin)",
            "description": "VDI 2143 Modifiye Sinüs ile düşük ivmeli 90° indeksleme + bekleme.",
            "table": {
                "name": "RotaryIndexer",
                "camTableId": 4,
                "periodic": True,
                "masterUnit": "°",
                "slaveUnit": "°",
                "masterVelo": 360.0,
                "veloLimit": 400.0,
                "accLimit": 3000.0,
                "jerkLimit": 0.0,
                "color": "#38bdf8",
                "points": [
                    {"masterPos": 0.0, "slavePos": 0.0, "slaveVelo": 0.0, "slaveAcc": 0.0, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_MODSINUSLINIE", "pointType": "MOTIONPOINTTYPE_REST"},
                    {"masterPos": 180.0, "slavePos": 90.0, "slaveVelo": 0.0, "slaveAcc": 0.0, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_REST"},
                    {"masterPos": 360.0, "slavePos": 90.0, "slaveVelo": 0.0, "slaveAcc": 0.0, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_REST"},
                ],
            },
        },
    ]
