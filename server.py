"""
CamBench Local HTTP Server (stdlib-only, zero external runtime dependencies).
Serves the Precision Industrial Instrument UI and exposes Cam Math & TwinCAT
export APIs. Automatically shuts down cleanly when the desktop window closes.
"""

from __future__ import annotations

import errno
import io
import json
import mimetypes
import os
import socket
import stat
import sys
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict

from cam_engine import (
    MOTION_FUNCTION_TYPES,
    MOTION_POINT_TYPES,
    evaluate_cam_table,
    generate_csv,
    generate_twincat_st,
    generate_twincat_xml,
    get_templates,
)


def _static_dir() -> Path:
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        return Path(sys._MEIPASS) / "static"  # type: ignore[attr-defined]
    return Path(__file__).resolve().parent / "static"


def _atomic_write_text(target: Path, content: str, encoding: str = "utf-8") -> None:
    """Write text atomically with short retry loop for transient Windows file locks."""
    tmp = target.with_name(f".tmp_{target.name}_{os.getpid()}_{threading.get_ident()}")
    last_err: OSError | None = None
    try:
        tmp.write_text(content, encoding=encoding)
        for attempt in range(6):
            try:
                if target.exists():
                    try:
                        mode = target.stat().st_mode
                        if not (mode & stat.S_IWRITE):
                            os.chmod(target, mode | stat.S_IWRITE)
                    except OSError:
                        pass
                os.replace(tmp, target)
                return
            except PermissionError as exc:
                last_err = exc
                time.sleep(0.06 * (attempt + 1))
            except OSError as exc:
                if exc.errno in (errno.EACCES, errno.EBUSY):
                    last_err = exc
                    time.sleep(0.06 * (attempt + 1))
                else:
                    raise
        raise PermissionError(
            f"'{target.name}' dosyasına yazılamadı. Dosya başka bir uygulama (ör. Excel veya TwinCAT) tarafından açık tutuluyor olabilir."
        ) from last_err
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def find_free_port(preferred: int = 8775) -> int:
    for port in range(preferred, preferred + 50):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


class CamBenchServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, server_address, RequestHandlerClass, auto_exit: bool = False):
        super().__init__(server_address, RequestHandlerClass)
        self.static_root = _static_dir()
        self.auto_exit = auto_exit
        self.last_heartbeat = time.monotonic()
        self.had_client = False


class CamBenchHandler(BaseHTTPRequestHandler):
    server: CamBenchServer  # type: ignore[assignment]

    def log_message(self, format: str, *args: Any) -> None:
        return  # Keep console clean

    def _send_json(self, payload: Dict[str, Any], status: int = 200) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _send_bytes(
        self,
        data: bytes,
        content_type: str,
        filename: str | None = None,
        status: int = 200,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        if filename:
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _read_json(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:
        path = self.path.split("?", 1)[0]
        if path == "/api/meta":
            self._send_json(
                {
                    "ok": True,
                    "product": "CamBench",
                    "version": "1.2.0",
                    "functionTypes": MOTION_FUNCTION_TYPES,
                    "pointTypes": MOTION_POINT_TYPES,
                    "templates": get_templates(),
                }
            )
            return

        if path == "/api/health":
            self._send_json({"ok": True, "product": "CamBench"})
            return

        # Serve static files
        rel = "index.html" if path in ("", "/") else path.lstrip("/")
        file_path = (self.server.static_root / rel).resolve()
        try:
            file_path.relative_to(self.server.static_root.resolve())
        except ValueError:
            self._send_json({"ok": False, "error": "Forbidden"}, status=403)
            return

        if not file_path.is_file():
            self._send_json({"ok": False, "error": "Not found"}, status=404)
            return

        ctype, _ = mimetypes.guess_type(str(file_path))
        if not ctype:
            ctype = "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "image/svg+xml"):
            ctype = f"{ctype}; charset=utf-8"

        self.server.had_client = True
        self.server.last_heartbeat = time.monotonic()
        self._send_bytes(file_path.read_bytes(), ctype)

    def do_POST(self) -> None:
        path = self.path.split("?", 1)[0]
        try:
            body = self._read_json()
        except Exception as exc:
            self._send_json({"ok": False, "error": f"Invalid JSON: {exc}"}, status=400)
            return

        try:
            if path == "/api/heartbeat":
                self.server.had_client = True
                self.server.last_heartbeat = time.monotonic()
                self._send_json({"ok": True})
                return

            if path == "/api/evaluate":
                samples = int(body.get("samples", 361))
                if "tables" in body and isinstance(body["tables"], list):
                    results = [evaluate_cam_table(t, samples=samples) for t in body["tables"]]
                    self._send_json({"ok": True, "results": results})
                else:
                    res = evaluate_cam_table(body.get("table", body), samples=samples)
                    self._send_json(res)
                return

            if path == "/api/export/st":
                tables = body.get("tables") or []
                mode = str(body.get("mode", "motion_function"))
                samples = int(body.get("samples", 360))
                res = generate_twincat_st(tables, mode=mode, equidistant_samples=samples)
                self._send_json({"ok": True, **res})
                return

            if path == "/api/export/tcxml":
                tables = body.get("tables") or []
                mode = str(body.get("mode", "motion_function"))
                samples = int(body.get("samples", 360))
                files = generate_twincat_xml(tables, mode=mode, equidistant_samples=samples)
                if body.get("asZip"):
                    buf = io.BytesIO()
                    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
                        for fname, content in files.items():
                            zf.writestr(fname, content.encode("utf-8"))
                    self._send_bytes(
                        buf.getvalue(),
                        "application/zip",
                        filename="CamBench_TwinCAT3_Export.zip",
                    )
                else:
                    self._send_json({"ok": True, "files": files})
                return

            if path == "/api/export/csv":
                table = body.get("table", {})
                mode = str(body.get("mode", "equidistant"))
                samples = int(body.get("samples", 360))
                delimiter = str(body.get("delimiter", ";"))
                csv_text = generate_csv(table, mode=mode, samples=samples, delimiter=delimiter)
                self._send_json({"ok": True, "csv": csv_text})
                return

            if path == "/api/sync/write":
                folder_raw = str(body.get("folderPath") or r"C:\CamTables").strip()
                files = body.get("files") or {}
                meta_obj = body.get("meta")
                if not folder_raw or not isinstance(files, dict) or not files:
                    self._send_json({"ok": False, "error": "Geçersiz klasör veya dosya listesi."}, status=400)
                    return
                target_dir = Path(folder_raw).resolve()
                target_dir.mkdir(parents=True, exist_ok=True)
                written = []
                # Write cam_id_*.csv files first, then manifest.csv last for atomic consistency
                ordered_items = sorted(
                    files.items(),
                    key=lambda kv: (1 if Path(str(kv[0])).name.lower() == "manifest.csv" else 0, str(kv[0])),
                )
                for fname, content in ordered_items:
                    safe_name = Path(str(fname)).name
                    if not safe_name.lower().endswith(".csv"):
                        continue
                    _atomic_write_text(target_dir / safe_name, str(content), encoding="utf-8")
                    written.append(safe_name)
                if isinstance(meta_obj, dict):
                    _atomic_write_text(
                        target_dir / ".cambench-meta.json",
                        json.dumps(meta_obj, ensure_ascii=False, indent=2),
                        encoding="utf-8",
                    )
                # Remove stale cam_id_*.csv files not in the new sync batch
                removed = []
                keep_set = set(written)
                for existing in target_dir.glob("cam_id_*.csv"):
                    if existing.name not in keep_set:
                        try:
                            existing.unlink()
                            removed.append(existing.name)
                        except OSError:
                            pass
                self._send_json(
                    {
                        "ok": True,
                        "folderPath": str(target_dir),
                        "writtenFiles": sorted(written),
                        "removedFiles": sorted(removed),
                    }
                )
                return

            if path == "/api/sync/load":
                folder_raw = str(body.get("folderPath") or r"C:\CamTables").strip()
                target_dir = Path(folder_raw).resolve()
                manifest_path = target_dir / "manifest.csv"
                if not target_dir.is_dir() or not manifest_path.is_file():
                    self._send_json(
                        {
                            "ok": True,
                            "exists": target_dir.is_dir(),
                            "hasManifest": manifest_path.is_file(),
                            "folderPath": str(target_dir),
                            "files": {},
                            "meta": None,
                        }
                    )
                    return
                loaded_files: Dict[str, str] = {
                    "manifest.csv": manifest_path.read_text(encoding="utf-8-sig", errors="replace")
                }
                for csv_file in sorted(target_dir.glob("cam_id_*.csv")):
                    try:
                        loaded_files[csv_file.name] = csv_file.read_text(encoding="utf-8-sig", errors="replace")
                    except OSError:
                        continue
                meta_obj = None
                meta_path = target_dir / ".cambench-meta.json"
                if meta_path.is_file():
                    try:
                        meta_obj = json.loads(meta_path.read_text(encoding="utf-8"))
                    except Exception:
                        meta_obj = None
                self._send_json(
                    {
                        "ok": True,
                        "exists": True,
                        "hasManifest": True,
                        "folderPath": str(target_dir),
                        "files": loaded_files,
                        "meta": meta_obj,
                    }
                )
                return

            self._send_json({"ok": False, "error": f"Unknown endpoint: {path}"}, status=404)
        except Exception as exc:
            self._send_json({"ok": False, "error": str(exc)}, status=500)


def _watchdog_loop(srv: CamBenchServer) -> None:
    while True:
        time.sleep(2.0)
        if srv.had_client and (time.monotonic() - srv.last_heartbeat) > 12.0:
            srv.shutdown()
            return


def run_server(host: str = "127.0.0.1", port: int = 8775, auto_exit_when_closed: bool = False) -> None:
    srv = CamBenchServer((host, port), CamBenchHandler, auto_exit=auto_exit_when_closed)
    if auto_exit_when_closed:
        threading.Thread(target=_watchdog_loop, args=(srv,), daemon=True).start()
    try:
        srv.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    p = find_free_port(int(os.environ.get("CAMBENCH_PORT", "8775")))
    print(f"CamBench running at http://127.0.0.1:{p}")
    run_server(host="127.0.0.1", port=p, auto_exit_when_closed=False)
