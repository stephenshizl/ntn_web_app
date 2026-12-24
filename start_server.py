#!/usr/bin/env python3
# Copyright (c) 2026, youyoutech.
# SPDX-License-Identifier: Apache-2.0
"""Serve the NTN PC Web Serial UI from localhost using only Python stdlib."""
from __future__ import annotations

import argparse
import atexit
import errno
import functools
import http.server
import importlib.util
import json
import pathlib
import queue
import re
import socket
import subprocess
import sys
import threading
import urllib.parse
import webbrowser


_BT_SCAN_LOCK = threading.Lock()


def _linux_has_bt_adapter() -> bool:
    bt_dir = pathlib.Path("/sys/class/bluetooth")
    try:
        return bt_dir.is_dir() and any(p.name.startswith("hci") for p in bt_dir.iterdir())
    except OSError:
        return False


class HostBleGattBridge:
    def __init__(self, root: pathlib.Path) -> None:
        self.root = root
        self.scan_script = root / "winrt-bt-scan.ps1"
        self.linux_script = root / "linux_bt_ble.py"
        self._lock = threading.Lock()
        self._proc: subprocess.Popen[str] | None = None
        self._ready_event = threading.Event()
        self._ready_error = ""
        self._req_seq = 0
        self._pending: dict[str, queue.Queue[dict]] = {}
        self.active_session_id = ""
        self.active_mac = ""
        self.active_name = ""
        self._event_queues: dict[str, list[dict]] = {}

    def is_supported(self) -> bool:
        if sys.platform == "win32":
            return self.scan_script.is_file()
        if sys.platform.startswith("linux"):
            return (
                self.linux_script.is_file()
                and hasattr(socket, "AF_BLUETOOTH")
                and hasattr(socket, "BTPROTO_L2CAP")
                and _linux_has_bt_adapter()
            )
        return False

    def _worker_cmd(self) -> list[str]:
        if sys.platform == "win32":
            return [
                "powershell.exe",
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(self.scan_script),
                "-GattWorker",
            ]
        return [sys.executable, "-u", str(self.linux_script), "--gatt-worker"]

    def _ensure_worker(self) -> None:
        if not self.is_supported():
            raise RuntimeError("当前系统不支持本机 BLE 直连桥接")
        with self._lock:
            if self._proc is not None and self._proc.poll() is None:
                ready = True
            else:
                ready = False
                self._ready_event.clear()
                self._ready_error = ""
                creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
                self._proc = subprocess.Popen(
                    self._worker_cmd(),
                    cwd=str(self.root),
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    bufsize=1,
                    creationflags=creationflags,
                )
                t = threading.Thread(target=self._reader_loop, args=(self._proc,), daemon=True)
                t.start()
        if not ready:
            if not self._ready_event.wait(15.0):
                self.shutdown()
                raise RuntimeError("BLE 桥接进程启动超时")
            if self._ready_error:
                err = self._ready_error
                self.shutdown()
                raise RuntimeError(err)

    def _reader_loop(self, proc: subprocess.Popen[str]) -> None:
        assert proc.stdout is not None
        try:
            for raw in proc.stdout:
                line = raw.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except Exception:
                    continue
                ev = msg.get("event")
                if ev == "ready":
                    if not msg.get("supported"):
                        self._ready_error = str(msg.get("error") or "WinRT BLE unavailable")
                    self._ready_event.set()
                    continue
                if ev in ("notify", "disconnected"):
                    sid = str(msg.get("sessionId") or "")
                    if sid:
                        with self._lock:
                            if ev == "disconnected" and self.active_session_id == sid:
                                self.active_session_id = ""
                                self.active_mac = ""
                                self.active_name = ""
                            q = self._event_queues.setdefault(sid, [])
                            q.append(msg)
                            if len(q) > 4096:
                                del q[:-4096]
                    continue
                req_id = str(msg.get("id") or "")
                if req_id:
                    with self._lock:
                        waiter = self._pending.pop(req_id, None)
                    if waiter is not None:
                        waiter.put(msg)
        finally:
            with self._lock:
                if self._proc is proc:
                    self._proc = None
                    if not self._ready_event.is_set():
                        self._ready_error = "WinRT BLE 桥接进程意外退出"
                        self._ready_event.set()
                    for waiter in self._pending.values():
                        waiter.put({"ok": False, "error": "WinRT BLE 桥接进程已退出"})
                    self._pending.clear()
                    if self.active_session_id:
                        sid = self.active_session_id
                        self.active_session_id = ""
                        self.active_mac = ""
                        self.active_name = ""
                        self._event_queues.setdefault(sid, []).append(
                            {"event": "disconnected", "sessionId": sid}
                        )

    def _send_cmd(self, payload: dict, timeout_s: float = 15.0) -> dict:
        self._ensure_worker()
        waiter: queue.Queue[dict] = queue.Queue(maxsize=1)
        with self._lock:
            if self._proc is None or self._proc.stdin is None:
                raise RuntimeError("WinRT BLE 桥接进程未就绪")
            self._req_seq += 1
            req_id = str(self._req_seq)
            self._pending[req_id] = waiter
            line = json.dumps({**payload, "id": req_id}, ensure_ascii=False) + "\n"
            self._proc.stdin.write(line)
            self._proc.stdin.flush()
        try:
            return waiter.get(timeout=timeout_s)
        except queue.Empty as exc:
            with self._lock:
                self._pending.pop(req_id, None)
            raise RuntimeError(f"WinRT BLE 操作超时 ({payload.get('cmd')})") from exc

    def drain_events(self, session_id: str) -> list[dict]:
        if not session_id:
            return []
        with self._lock:
            q = self._event_queues.get(session_id)
            if not q:
                return []
            items = list(q)
            q.clear()
            return items

    def connect(self, mac: str) -> dict:
        res = self._send_cmd({"cmd": "connect", "mac": str(mac or "")}, 22.0)
        if res.get("ok") and res.get("sessionId"):
            with self._lock:
                sid = str(res["sessionId"])
                self.active_session_id = sid
                self.active_mac = str(res.get("mac") or "")
                self.active_name = str(res.get("name") or "")
                self._event_queues.setdefault(sid, [])
        return res

    def write(self, session_id: str, hex_data: str, without_response: bool = True) -> dict:
        sid = str(session_id or "")
        res = self._send_cmd(
            {"cmd": "write", "sessionId": sid, "hex": str(hex_data or ""), "withoutResponse": bool(without_response)},
            10.0,
        )
        return {**res, "events": self.drain_events(sid)}

    def disconnect(self, session_id: str = "") -> dict:
        with self._lock:
            if self._proc is None:
                return {"ok": True}
            sid = str(session_id or self.active_session_id or "")
            if not sid or sid == self.active_session_id:
                self.active_session_id = ""
                self.active_mac = ""
                self.active_name = ""
        try:
            res = self._send_cmd({"cmd": "disconnect", "sessionId": sid}, 5.0)
        except Exception:
            res = {"ok": True}
        with self._lock:
            self._event_queues.pop(sid, None)
        self.shutdown()
        return res

    def shutdown(self) -> None:
        with self._lock:
            proc = self._proc
            self._proc = None
        if proc is not None:
            try:
                if proc.stdin:
                    proc.stdin.write('{"id":"0","cmd":"quit"}\n')
                    proc.stdin.flush()
            except Exception:
                pass
            try:
                proc.terminate()
            except Exception:
                pass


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


def run_host_bt_scan(root: pathlib.Path, duration_ms: int = 3000) -> dict:
    clamped = max(800, min(4800, int(duration_ms or 3000)))
    if sys.platform == "win32":
        scan_script = root / "winrt-bt-scan.ps1"
        if not scan_script.is_file():
            return {"supported": False, "platform": sys.platform, "error": "host_scan_unavailable", "devices": []}
        cmd = [
            "powershell.exe",
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(scan_script),
            "-DurationMs",
            str(clamped),
        ]
        timeout_s = 10
    elif sys.platform.startswith("linux"):
        linux_script = root / "linux_bt_ble.py"
        if not linux_script.is_file() or not _linux_has_bt_adapter():
            return {"supported": False, "platform": sys.platform, "error": "host_scan_unavailable", "devices": []}
        cmd = [sys.executable, str(linux_script), "--scan-ms", str(clamped)]
        timeout_s = 12
    else:
        return {"supported": False, "platform": sys.platform, "error": "host_scan_unavailable", "devices": []}
    with _BT_SCAN_LOCK:
        try:
            proc = subprocess.run(
                cmd,
                cwd=str(root),
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout_s,
            )
            raw = (proc.stdout or "").strip()
            if raw:
                return json.loads(raw)
            return {"supported": False, "platform": sys.platform, "error": (proc.stderr or "empty_scan_output").strip(), "devices": []}
        except Exception as exc:
            return {"supported": False, "platform": sys.platform, "error": str(exc), "devices": []}


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    station_gate = None
    ble_bridge: HostBleGattBridge | None = None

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

    def _send_json(self, code: int, obj: dict) -> None:
        payload = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def _read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0:
            return {}
        if length > 128 * 1024:
            raise ValueError("请求体超出长度上限")
        raw = self.rfile.read(length).decode("utf-8", "replace").strip()
        return json.loads(raw) if raw else {}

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
            self._send_json(200, list_host_bt_spp_ports())
            return
        if pathname == "/api/bt/scan":
            qs = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            try:
                ms = int(qs.get("ms", ["3000"])[0])
            except ValueError:
                ms = 3000
            self._send_json(200, run_host_bt_scan(pathlib.Path(self.directory), ms))
            return
        if pathname == "/api/bt/ble/status":
            bridge = self.ble_bridge
            self._send_json(
                200,
                {
                    "supported": bool(bridge and bridge.is_supported()),
                    "platform": sys.platform,
                    "connected": bool(bridge and bridge.active_session_id),
                    "sessionId": bridge.active_session_id if bridge else "",
                    "mac": bridge.active_mac if bridge else "",
                    "name": bridge.active_name if bridge else "",
                },
            )
            return
        if pathname == "/api/bt/ble/poll":
            qs = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            sid = qs.get("sessionId", [""])[0]
            events = self.ble_bridge.drain_events(sid) if self.ble_bridge else []
            self._send_json(200, {"ok": True, "events": events})
            return
        if self._blocked_internal(pathname):
            return
        super().do_GET()

    def do_POST(self) -> None:
        pathname = self._clean_path()
        if self.station_gate is not None and self.station_gate.handle_request(self, "POST", pathname):
            return
        if pathname == "/api/bt/ble/connect":
            try:
                body = self._read_json_body()
                if not self.ble_bridge:
                    raise RuntimeError("BLE 桥接未初始化")
                self._send_json(200, self.ble_bridge.connect(str(body.get("mac") or "")))
            except Exception as exc:
                self._send_json(200, {"ok": False, "error": str(exc)})
            return
        if pathname == "/api/bt/ble/write":
            try:
                body = self._read_json_body()
                if not self.ble_bridge:
                    raise RuntimeError("BLE 桥接未初始化")
                self._send_json(
                    200,
                    self.ble_bridge.write(
                        str(body.get("sessionId") or ""),
                        str(body.get("hex") or ""),
                        body.get("withoutResponse") is not False,
                    ),
                )
            except Exception as exc:
                self._send_json(200, {"ok": False, "error": str(exc)})
            return
        if pathname == "/api/bt/ble/disconnect":
            try:
                body = self._read_json_body()
                res = self.ble_bridge.disconnect(str(body.get("sessionId") or "")) if self.ble_bridge else {"ok": True}
                self._send_json(200, res)
            except Exception as exc:
                self._send_json(200, {"ok": False, "error": str(exc)})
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
    bridge = HostBleGattBridge(root)
    NoCacheHandler.ble_bridge = bridge
    atexit.register(bridge.shutdown)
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
        bridge.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
