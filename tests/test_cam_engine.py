"""Unit and HTTP API tests for CamBench."""

import json
import math
import threading
import time
import unittest
import urllib.request
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from cam_engine import (
    MOTION_FUNCTION_TYPES,
    evaluate_cam_table,
    generate_csv,
    generate_twincat_st,
    generate_twincat_xml,
    get_templates,
    _eval_bestehorn,
    _eval_acc_trapezoid,
    _eval_mod_sinus,
    _eval_hermite5,
    _eval_hermite7,
)
from server import CamBenchHandler, CamBenchServer, find_free_port


class TestCamEngine(unittest.TestCase):
    def test_vdi2143_normalized_laws_boundaries_and_peaks(self):
        # Bestehorn (Modified Trapezoid): f(0)=0, f(1)=1, Ca = 8*pi/(pi+2) ~= 4.888
        f0, fp0, fpp0, _ = _eval_bestehorn(0.0)
        f1, fp1, fpp1, _ = _eval_bestehorn(1.0)
        fm, _, fppm, _ = _eval_bestehorn(0.5)
        _, _, fpp_peak, _ = _eval_bestehorn(0.25)
        self.assertAlmostEqual(f0, 0.0, places=9)
        self.assertAlmostEqual(f1, 1.0, places=9)
        self.assertAlmostEqual(fm, 0.5, places=9)
        self.assertAlmostEqual(fp0, 0.0, places=9)
        self.assertAlmostEqual(fp1, 0.0, places=9)
        self.assertAlmostEqual(fpp0, 0.0, places=9)
        self.assertAlmostEqual(fpp1, 0.0, places=9)
        self.assertAlmostEqual(fppm, 0.0, places=9)
        self.assertAlmostEqual(fpp_peak, 4.88812385, places=5)

        # Acceleration Trapezoid: Ca = 16/3 = 5.333333
        self.assertAlmostEqual(_eval_acc_trapezoid(0.0)[0], 0.0, places=9)
        self.assertAlmostEqual(_eval_acc_trapezoid(0.5)[0], 0.5, places=9)
        self.assertAlmostEqual(_eval_acc_trapezoid(1.0)[0], 1.0, places=9)
        self.assertAlmostEqual(_eval_acc_trapezoid(0.25)[2], 16.0 / 3.0, places=6)

        # Modified Sine: f(0)=0, f(0.5)=0.5, f(1)=1, peak acc = 4*pi*pi/(4+pi) ~= 5.528
        self.assertAlmostEqual(_eval_mod_sinus(0.0)[0], 0.0, places=9)
        self.assertAlmostEqual(_eval_mod_sinus(0.5)[0], 0.5, places=6)
        self.assertAlmostEqual(_eval_mod_sinus(1.0)[0], 1.0, places=9)
        self.assertAlmostEqual(_eval_mod_sinus(0.125)[2], 5.52795, places=4)

    def test_hermite5_and_hermite7_exact_boundary_conditions(self):
        # Quintic Hermite matches y, v, a at u=0 and u=1
        dx = 120.0
        y0, y1, v0, v1, a0, a1 = 10.0, 95.0, 0.4, 1.2, 0.015, -0.02
        s0, sv0, sa0, _ = _eval_hermite5(0.0, dx, y0, y1, v0, v1, a0, a1)
        s1, sv1, sa1, _ = _eval_hermite5(1.0, dx, y0, y1, v0, v1, a0, a1)
        self.assertAlmostEqual(s0, y0, places=6)
        self.assertAlmostEqual(s1, y1, places=6)
        self.assertAlmostEqual(sv0, v0, places=6)
        self.assertAlmostEqual(sv1, v1, places=6)
        self.assertAlmostEqual(sa0, a0, places=6)
        self.assertAlmostEqual(sa1, a1, places=6)

        # Septic Hermite matches y, v, a, j at u=0 and u=1
        j0, j1 = 0.002, -0.003
        s0, sv0, sa0, sj0 = _eval_hermite7(0.0, dx, y0, y1, v0, v1, a0, a1, j0, j1)
        s1, sv1, sa1, sj1 = _eval_hermite7(1.0, dx, y0, y1, v0, v1, a0, a1, j0, j1)
        self.assertAlmostEqual(s0, y0, places=6)
        self.assertAlmostEqual(s1, y1, places=6)
        self.assertAlmostEqual(sv0, v0, places=6)
        self.assertAlmostEqual(sv1, v1, places=6)
        self.assertAlmostEqual(sa0, a0, places=6)
        self.assertAlmostEqual(sa1, a1, places=6)
        self.assertAlmostEqual(sj0, j0, places=6)
        self.assertAlmostEqual(sj1, j1, places=6)

    def test_all_templates_evaluate_smoothly(self):
        for tpl in get_templates():
            ev = evaluate_cam_table(tpl["table"], samples=361)
            self.assertTrue(ev["ok"], f"Template failed: {tpl['key']}")
            self.assertEqual(len(ev["curves"]["x"]), 361)
            self.assertTrue(ev["kpi"]["c0"])
            self.assertTrue(ev["kpi"]["c1"], f"C1 failed on {tpl['key']}")
            self.assertTrue(ev["kpi"]["c2"], f"C2 failed on {tpl['key']}")

    def test_all_motion_function_types_evaluate(self):
        for ft in MOTION_FUNCTION_TYPES:
            tbl = {
                "name": "Test",
                "masterVelo": 360.0,
                "periodic": False,
                "points": [
                    {"masterPos": 0, "slavePos": 0, "slaveVelo": 0, "slaveAcc": 0, "slaveJerk": 0, "functionType": ft, "pointType": "MOTIONPOINTTYPE_REST"},
                    {"masterPos": 180, "slavePos": 100, "slaveVelo": 0, "slaveAcc": 0, "slaveJerk": 0, "functionType": ft, "pointType": "MOTIONPOINTTYPE_REST"},
                    {"masterPos": 360, "slavePos": 0, "slaveVelo": 0, "slaveAcc": 0, "slaveJerk": 0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_REST"},
                ],
            }
            ev = evaluate_cam_table(tbl, samples=91)
            self.assertTrue(ev["ok"], f"Failed for {ft}")
            self.assertTrue(all(math.isfinite(v) for v in ev["curves"]["a"]))

    def test_finite_difference_derivative_consistency_all_laws(self):
        """Verify analytical y', y'', y''' match central finite differences of y across all 12 laws."""
        for ft in MOTION_FUNCTION_TYPES:
            tbl = {
                "name": "DerivCheck",
                "masterVelo": 100.0,
                "periodic": False,
                "points": [
                    {"masterPos": 0.0, "slavePos": 10.0, "slaveVelo": 0.3, "slaveAcc": 0.005, "slaveJerk": 0.0001, "functionType": ft, "pointType": "MOTIONPOINTTYPE_MOTION"},
                    {"masterPos": 100.0, "slavePos": 90.0, "slaveVelo": 0.6, "slaveAcc": -0.004, "slaveJerk": -0.0002, "functionType": ft, "pointType": "MOTIONPOINTTYPE_MOTION"},
                    {"masterPos": 200.0, "slavePos": 20.0, "slaveVelo": 0.0, "slaveAcc": 0.0, "slaveJerk": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_REST"},
                ],
            }
            ev = evaluate_cam_table(tbl, samples=2001)
            self.assertTrue(ev["ok"], f"Eval failed for {ft}")
            c = ev["curves"]
            h = c["x"][1] - c["x"][0]  # 0.1
            # Check smooth interior sample points (avoiding segment breakpoints 0, 100, 200 and VDI 1/8 knees)
            for idx in (317, 633, 1317):
                num_v = (c["s"][idx + 1] - c["s"][idx - 1]) / (2.0 * h)
                num_a = (c["vg"][idx + 1] - c["vg"][idx - 1]) / (2.0 * h)
                num_j = (c["ag"][idx + 1] - c["ag"][idx - 1]) / (2.0 * h)
                self.assertAlmostEqual(c["vg"][idx], num_v, delta=1e-3, msg=f"v mismatch on {ft} at {idx}")
                self.assertAlmostEqual(c["ag"][idx], num_a, delta=1e-3, msg=f"a mismatch on {ft} at {idx}")
                self.assertAlmostEqual(c["jg"][idx], num_j, delta=5e-3, msg=f"j mismatch on {ft} at {idx}")

    def test_twincat_st_xml_and_csv_exports(self):
        tables = [t["table"] for t in get_templates()[:2]]
        st_mf = generate_twincat_st(tables, mode="motion_function")
        self.assertIn("MC_TABLETYPE_MOTIONFUNCTION", st_mf["combined_st"])
        self.assertIn("MC_CamTableSelect", st_mf["combined_st"])
        self.assertIn("CamTableID := 1", st_mf["combined_st"])
        self.assertIn("CamTableID := 2", st_mf["combined_st"])

        st_eq = generate_twincat_st(tables, mode="equidistant", equidistant_samples=60)
        self.assertIn("MC_TABLETYPE_EQUIDISTANT", st_eq["combined_st"])

        xml_files = generate_twincat_xml(tables, mode="motion_function")
        self.assertIn("GVL_CamTables.TcGVL", xml_files)
        self.assertIn("FB_LoadCamTables.TcPOU", xml_files)
        self.assertIn("<TcPlcObject", xml_files["GVL_CamTables.TcGVL"])

        csv_eq = generate_csv(tables[0], mode="equidistant", samples=37, delimiter=";")
        self.assertEqual(len(csv_eq.strip().splitlines()), 38)
        csv_pts = generate_csv(tables[0], mode="points", delimiter=",")
        self.assertIn("MOTIONFUNCTYPE_POLYNOM5_MM", csv_pts)

    def test_http_server_endpoints(self):
        port = find_free_port(18910)
        srv = CamBenchServer(("127.0.0.1", port), CamBenchHandler, auto_exit=False)
        t = threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True)
        t.start()
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/meta", timeout=5) as r:
                meta = json.loads(r.read().decode("utf-8"))
                self.assertTrue(meta["ok"])
                self.assertGreaterEqual(len(meta["templates"]), 4)

            req = urllib.request.Request(
                f"http://127.0.0.1:{port}/api/evaluate",
                data=json.dumps({"tables": [meta["templates"][0]["table"]], "samples": 91}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(req, timeout=5) as r:
                ev = json.loads(r.read().decode("utf-8"))
                self.assertTrue(ev["ok"])
                self.assertTrue(ev["results"][0]["kpi"]["c2"])
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == "__main__":
    unittest.main()
