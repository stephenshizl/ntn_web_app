#!/usr/bin/env python3
"""Serve the NTN PC Web Serial UI from localhost using only Python stdlib."""
from __future__ import annotations

import argparse
import errno
import functools
import http.server
import importlib.util
import json
import pathlib
import re
import subprocess
import sys
import threading
import urllib.parse
import webbrowser


_BT_SCAN_LOCK = threading.Lock()


def list_host_bt_spp_ports() -> dict:
    if sys.platform != "win32":
        return {"supported": False, "platform": sys.platform, "ports": []}
    try:
        import winreg
    except ImportError:
        return {"supported": False, "platform": sys.platform, "ports": []}
    bt_names: dict[str, str] = {}
    try:
        with winreg.OpenKey(
            winreg.HKEY_LOCAL_MACHINE,
            r"SYSTEM\CurrentControlSet\Services\BTHPORT\Parameters\Devices",
        ) as dev_root:
            idx = 0
            while True:
                try:
                    mac_key = winreg.EnumKey(dev_root, idx)
                    idx += 1
                except OSError:
                    break
                mac_clean = re.sub(r"[^0-9A-Fa-f]", "", mac_key).upper()
                if len(mac_clean) != 12:
                    continue
                try:
                    with winreg.OpenKey(dev_root, mac_key) as mk:
                        raw_name, _ = winreg.QueryValueEx(mk, "Name")
                        if isinstance(raw_name, bytes):
                            bt_names[mac_clean] = raw_name.rstrip(b"\x00").decode("utf-8", "replace").strip()
                        else:
                            bt_names[mac_clean] = str(raw_name).strip()
                except OSError:
                    pass
    except OSError:
        pass

    active_coms: set[str] = set()
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DEVICEMAP\SERIALCOMM") as sk:
            k = 0
            while True:
                try:
                    _, val, _ = winreg.EnumValue(sk, k)
                    k += 1
                    active_coms.add(str(val).upper())
                except OSError:
                    break
    except OSError:
        pass

    ports: list[dict[str, str]] = []
    seen_coms: set[str] = set()
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Enum\BTHENUM") as rk:
            i = 0
            while True:
                try:
                    sub = winreg.EnumKey(rk, i)
                    i += 1
                except OSError:
                    break
                if "00001101-0000-1000-8000-00805F9B34FB" not in sub.upper():
                    continue
                with winreg.OpenKey(rk, sub) as dk:
                    j = 0
                    while True:
                        try:
                            inst = winreg.EnumKey(dk, j)
                            j += 1
                        except OSError:
                            break
                        try:
                            with winreg.OpenKey(dk, inst) as ik:
                                fn, _ = winreg.QueryValueEx(ik, "FriendlyName")
                                m_com = re.search(r"\((COM\d+)\)", str(fn), re.IGNORECASE)
                                if not m_com:
                                    continue
                                com = m_com.group(1).upper()
                                if active_coms and com not in active_coms:
                                    continue
                                if com in seen_coms:
                                    continue
                                seen_coms.add(com)
                                m_mac = re.search(r"&([0-9A-Fa-f]{12})_C\d+", inst)
                                if m_mac and m_mac.group(1) != "000000000000":
                                    mac_raw = m_mac.group(1).upper()
                                    direction = "outgoing"
                                    mac_fmt = ":".join(mac_raw[x:x + 2] for x in range(0, 12, 2))
                                    name = bt_names.get(mac_raw, "")
                                else:
                                    direction = "incoming"
                                    mac_fmt = ""
                                    name = ""
                                ports.append({"com": com, "direction": direction, "mac": mac_fmt, "name": name})
                        except OSError:
                            pass
    except OSError:
        pass

    ports.sort(key=lambda item: (0 if item["direction"] == "outgoing" else 1, item["com"]))
    return {"supported": True, "platform": sys.platform, "ports": ports}


def run_host_bt_scan(root: pathlib.Path, duration_ms: int = 2000) -> dict:
    clamped = max(800, min(4500, int(duration_ms or 2000)))
    scan_script = root / "winrt-bt-scan.ps1"
    if sys.platform != "win32" or not scan_script.is_file():
        return {"supported": False, "platform": sys.platform, "error": "host_scan_unavailable", "devices": []}
    with _BT_SCAN_LOCK:
        try:
            proc = subprocess.run(
                [
                    "powershell.exe",
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                    str(scan_script),
                    "-DurationMs",
                    str(clamped),
                ],
                cwd=str(root),
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=9,
            )
            raw = (proc.stdout or "").strip()
            if raw:
                return json.loads(raw)
            return {"supported": False, "platform": sys.platform, "error": (proc.stderr or "empty_scan_output").strip(), "devices": []}
        except Exception as exc:
            return {"supported": False, "platform": sys.platform, "error": str(exc), "devices": []}


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    station_gate = None

    # Windows may register .js as text/plain.  With nosniff enabled, Chromium
    # then refuses to execute the ES module and no page controls are bound.
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".css": "text/css",
    }

    def _clean_path(self) -> str:
        return urllib.parse.unquote(urllib.parse.urlsplit(self.path).path)

    def _blocked_internal(self, pathname: str) -> bool:
        if pathname.endswith(".local.json") or pathname in ("/station-gate.mjs", "/station_gate.py"):
            self.send_response(403)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return True
        return False

    def do_GET(self) -> None:
        pathname = self._clean_path()
        if self.station_gate is not None and self.station_gate.handle_request(self, "GET", pathname):
            return
        if pathname == "/api/bt/spp-ports":
            payload = json.dumps(list_host_bt_spp_ports(), ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        if pathname == "/api/bt/scan":
            qs = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            try:
                ms = int(qs.get("ms", ["2000"])[0])
            except ValueError:
                ms = 2000
            payload = json.dumps(run_host_bt_scan(pathlib.Path(self.directory), ms), ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        if self._blocked_internal(pathname):
            return
        super().do_GET()

    def do_POST(self) -> None:
        pathname = self._clean_path()
        if self.station_gate is not None and self.station_gate.handle_request(self, "POST", pathname):
            return
        self.send_response(404)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()


class LocalHTTPServer(http.server.ThreadingHTTPServer):
    # Winsock SO_REUSEADDR can share a port with another listener.
    allow_reuse_address = sys.platform != "win32"


def main() -> None:
    parser = argparse.ArgumentParser(description="NTN终端PC配置台本地服务")
    parser.add_argument("--port", type=int, help="指定端口，0 由系统分配（默认自动选择）")
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    if args.port is not None and not 0 <= args.port <= 65535:
        parser.error("--port 必须在 0 到 65535 之间")
    root = pathlib.Path(__file__).resolve().parent
    gate_file = root / "station_gate.py"
    if gate_file.is_file():
        spec = importlib.util.spec_from_file_location("station_gate", str(gate_file))
        if spec and spec.loader:
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            NoCacheHandler.station_gate = mod.StationGate(root)
    handler = functools.partial(NoCacheHandler, directory=str(root))
    ports = (18787, 18788, 0) if args.port is None else (args.port,)
    for port in ports:
        try:
            server = LocalHTTPServer(("127.0.0.1", port), handler)
            break
        except OSError as exc:
            unavailable = exc.errno in (errno.EADDRINUSE, errno.EACCES) or getattr(
                exc, "winerror", None
            ) in (10013, 10048)
            if args.port is not None or port == 0 or not unavailable:
                parser.exit(1, f"无法启动本地服务（端口 {port}）：{exc}\n"
                               "可以用 --port 0 让系统分配端口。\n")

    url = f"http://127.0.0.1:{server.server_port}/"
    print(f"NTN PC Web Serial: {url}", flush=True)
    print("按 Ctrl+C 停止服务。", flush=True)
    if not args.no_browser:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()

