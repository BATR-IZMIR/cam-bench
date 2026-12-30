"""Unit and HTTP API tests for CamBench."""

import json
import math
import tempfile
import threading
import time
import unittest
import urllib.request
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from cam_engine import (
    MOTION_FUNCTION_TYPES,
    compile_points_for_twincat,
    evaluate_cam_table,
    generate_csv,
    generate_twincat_st,
    generate_twincat_xml,
    get_templates,
    recompute_point_derivatives,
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

    def test_spline_compiles_to_exact_native_twincat_polynom3_vv(self):
        for spline_ft, is_per in (
            ("MOTIONFUNCTYPE_SPLINE_NATURAL", False),
            ("MOTIONFUNCTYPE_SPLINE_PERIODIC", True),
        ):
            tbl = {
                "name": "SplineCam",
                "camTableId": 7,
                "periodic": is_per,
                "slaveUnit": "mm",
                "masterVelo": 360.0,
                "points": [
                    {"masterPos": 0.0, "slavePos": 0.0, "functionType": spline_ft, "pointType": "MOTIONPOINTTYPE_MOTION"},
                    {"masterPos": 90.0, "slavePos": 45.0, "functionType": spline_ft, "pointType": "MOTIONPOINTTYPE_MOTION"},
                    {"masterPos": 210.0, "slavePos": 110.0, "functionType": spline_ft, "pointType": "MOTIONPOINTTYPE_MOTION"},
                    {"masterPos": 360.0, "slavePos": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_MOTION"},
                ],
            }
            ev_orig = evaluate_cam_table(tbl, samples=181)
            self.assertTrue(ev_orig["ok"])

            compiled_pts = compile_points_for_twincat(tbl["points"])
            for p in compiled_pts[:-1]:
                self.assertEqual(p["functionType"], "MOTIONFUNCTYPE_POLYNOM3_VV")

            ev_comp = evaluate_cam_table({**tbl, "points": compiled_pts}, samples=181)
            self.assertTrue(ev_comp["ok"])
            for s1, s2, v1, v2, a1, a2 in zip(
                ev_orig["curves"]["s"],
                ev_comp["curves"]["s"],
                ev_orig["curves"]["v"],
                ev_comp["curves"]["v"],
                ev_orig["curves"]["a"],
                ev_comp["curves"]["a"],
            ):
                self.assertAlmostEqual(s1, s2, places=4)
                self.assertAlmostEqual(v1, v2, places=3)
                self.assertAlmostEqual(a1, a2, places=2)

            st_out = generate_twincat_st([tbl], mode="motion_function")["combined_st"]
            self.assertNotIn("MOTIONFUNCTYPE_SPLINE_", st_out)
            self.assertIn("MOTIONFUNCTYPE_POLYNOM3_VV", st_out)

    def test_periodic_linear_c0_jump_and_duplicate_id_detection(self):
        broken_periodic = {
            "name": "BrokenC0",
            "camTableId": 1,
            "periodic": True,
            "slaveUnit": "mm",
            "masterVelo": 360.0,
            "points": [
                {"masterPos": 0.0, "slavePos": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM5_MM", "pointType": "MOTIONPOINTTYPE_REST"},
                {"masterPos": 360.0, "slavePos": 75.0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_REST"},
            ],
        }
        ev = evaluate_cam_table(broken_periodic, samples=61)
        self.assertTrue(ev["ok"])
        self.assertFalse(ev["kpi"]["c0"])
        self.assertTrue(any(i["level"] == "C0-Periodic" for i in ev["continuityIssues"]))

        t1 = get_templates()[0]["table"]
        t2 = {**get_templates()[1]["table"], "camTableId": t1["camTableId"]}
        with self.assertRaises(ValueError):
            generate_twincat_st([t1, t2], mode="motion_function")

    def test_point_type_auto_derivatives_rest_velocity_turn_motion(self):
        # 1) TURN point at symmetric peak (0,0) Rest -> (180,120) Turn -> (360,0) Rest
        #    Exact analytical C3 turning acceleration: a = -20*120 / (3*180^2) = -0.024691
        turn_tbl = {
            "periodic": True,
            "masterVelo": 360.0,
            "slaveUnit": "mm",
            "points": [
                {"masterPos": 0.0, "slavePos": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM5_MM", "pointType": "MOTIONPOINTTYPE_REST"},
                {"masterPos": 180.0, "slavePos": 120.0, "functionType": "MOTIONFUNCTYPE_POLYNOM5_MM", "pointType": "MOTIONPOINTTYPE_TURN"},
                {"masterPos": 360.0, "slavePos": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_REST"},
            ],
        }
        recompute_point_derivatives(turn_tbl)
        self.assertAlmostEqual(turn_tbl["points"][1]["slaveVelo"], 0.0, places=6)
        self.assertAlmostEqual(turn_tbl["points"][1]["slaveAcc"], -20.0 * 120.0 / (3.0 * 180.0 * 180.0), places=5)
        ev_turn = evaluate_cam_table(turn_tbl, samples=181)
        self.assertTrue(ev_turn["ok"] and ev_turn["kpi"]["c0"] and ev_turn["kpi"]["c1"] and ev_turn["kpi"]["c2"])

        # 2) VELOCITY points flanking a POLYNOM1 synchronous segment track slope dynamically
        vel_tbl = {
            "periodic": True,
            "masterVelo": 360.0,
            "slaveUnit": "mm",
            "points": [
                {"masterPos": 0.0, "slavePos": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM5_MM", "pointType": "MOTIONPOINTTYPE_REST"},
                {"masterPos": 100.0, "slavePos": 50.0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_VELOCITY"},
                {"masterPos": 200.0, "slavePos": 200.0, "functionType": "MOTIONFUNCTYPE_POLYNOM5_MM", "pointType": "MOTIONPOINTTYPE_VELOCITY"},
                {"masterPos": 360.0, "slavePos": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_REST"},
            ],
        }
        recompute_point_derivatives(vel_tbl)
        self.assertAlmostEqual(vel_tbl["points"][1]["slaveVelo"], 1.5, places=5)
        self.assertAlmostEqual(vel_tbl["points"][2]["slaveVelo"], 1.5, places=5)
        self.assertAlmostEqual(vel_tbl["points"][1]["slaveAcc"], 0.0, places=6)

        # 3) MOTION points compute non-zero smooth C2 cubic spline derivatives
        mot_tbl = {
            "periodic": False,
            "masterVelo": 360.0,
            "slaveUnit": "mm",
            "points": [
                {"masterPos": 0.0, "slavePos": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM5_MM", "pointType": "MOTIONPOINTTYPE_REST"},
                {"masterPos": 120.0, "slavePos": 60.0, "functionType": "MOTIONFUNCTYPE_POLYNOM5_MM", "pointType": "MOTIONPOINTTYPE_MOTION"},
                {"masterPos": 240.0, "slavePos": 120.0, "functionType": "MOTIONFUNCTYPE_POLYNOM5_MM", "pointType": "MOTIONPOINTTYPE_MOTION"},
                {"masterPos": 360.0, "slavePos": 0.0, "functionType": "MOTIONFUNCTYPE_POLYNOM1", "pointType": "MOTIONPOINTTYPE_REST"},
            ],
        }
        recompute_point_derivatives(mot_tbl)
        self.assertGreater(abs(mot_tbl["points"][1]["slaveVelo"]), 0.1)
        self.assertGreater(abs(mot_tbl["points"][2]["slaveAcc"]), 1e-4)
        ev_mot = evaluate_cam_table(mot_tbl, samples=181)
        self.assertTrue(ev_mot["ok"] and ev_mot["kpi"]["c1"] and ev_mot["kpi"]["c2"])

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

            # Verify atomic /api/sync/write and /api/sync/load round-trip
            with tempfile.TemporaryDirectory() as tmpdir:
                wreq = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/sync/write",
                    data=json.dumps(
                        {
                            "folderPath": tmpdir,
                            "files": {
                                "manifest.csv": "TableID;Periodic;TableType;FileName;TableName\r\n1;1;22;cam_id_1.csv;Cam1\r\n",
                                "cam_id_1.csv": "PointIndex;FunctionTypeId;PointTypeId;RelIndexNext;MasterPos;SlavePos;SlaveVelo;SlaveAcc;SlaveJerk\r\n1;1;1;1;0;0;0;0;0\r\n2;1;1;0;360;0;0;0;0\r\n",
                            },
                            "meta": {"syncMode": "motion_function", "syncSamples": 361},
                        }
                    ).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                )
                with urllib.request.urlopen(wreq, timeout=5) as r:
                    wres = json.loads(r.read().decode("utf-8"))
                    self.assertTrue(wres["ok"])
                    self.assertEqual(wres["writtenFiles"], ["cam_id_1.csv", "manifest.csv"])

                lreq = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/sync/load",
                    data=json.dumps({"folderPath": tmpdir}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                )
                with urllib.request.urlopen(lreq, timeout=5) as r:
                    lres = json.loads(r.read().decode("utf-8"))
                    self.assertTrue(lres["ok"])
                    self.assertTrue(lres["hasManifest"])
                    self.assertIn("cam_id_1.csv", lres["files"])
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == "__main__":
    unittest.main()
