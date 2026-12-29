"""
CamBench Desktop Entry Point (used both directly and inside CamBench.exe).
Starts local HTTP backend on a free port and opens a compact standalone
desktop window (Edge/Chrome --app mode) with automatic clean exit on close.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import threading
import time
import webbrowser

from server import find_free_port, run_server


def open_desktop_window(url: str) -> None:
    time.sleep(0.4)
    candidates = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        shutil.which("msedge"),
        shutil.which("chrome"),
    ]
    for exe in candidates:
        if exe and os.path.exists(exe):
            try:
                subprocess.Popen(
                    [exe, f"--app={url}", "--window-size=1320,820"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                return
            except OSError:
                continue
    webbrowser.open(url)


if __name__ == "__main__":
    preferred = int(os.environ.get("CAMBENCH_PORT", "8775"))
    port = find_free_port(preferred)
    url = f"http://127.0.0.1:{port}"
    is_frozen = getattr(sys, "frozen", False)

    if "--no-browser" not in sys.argv:
        threading.Thread(target=open_desktop_window, args=(url,), daemon=True).start()

    run_server(host="127.0.0.1", port=port, auto_exit_when_closed=is_frozen)
