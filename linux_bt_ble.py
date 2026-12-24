#!/usr/bin/env python3
# Copyright (c) 2026, youyoutech.
# SPDX-License-Identifier: Apache-2.0
"""Linux BLE host bridge using BlueZ scan + raw L2CAP LE ATT socket (CID=4).

Bypasses org.bluez.Device1.Connect() dual-mode BR/EDR routing on Linux so
B1 AC6323A BLE OTA (0xAE00/0xAE01/0xAE02) works even while Classic BR/EDR SPP
is paired under the same public MAC address.
"""
from __future__ import annotations

import argparse
import ctypes
import errno
import json
import os
import pathlib
import queue
import re
import select
import shutil
import socket
import struct
import subprocess
import sys
import threading
import time

ATT_CID = 4
BDADDR_LE_PUBLIC = 1
BDADDR_LE_RANDOM = 2

ATT_OP_ERROR_RSP = 0x01
ATT_OP_EXCHANGE_MTU_REQ = 0x02
ATT_OP_EXCHANGE_MTU_RSP = 0x03
ATT_OP_FIND_INFO_REQ = 0x04
ATT_OP_FIND_INFO_RSP = 0x05
ATT_OP_READ_BY_TYPE_REQ = 0x08
ATT_OP_READ_BY_TYPE_RSP = 0x09
ATT_OP_READ_BY_GROUP_TYPE_REQ = 0x10
ATT_OP_READ_BY_GROUP_TYPE_RSP = 0x11
ATT_OP_WRITE_REQ = 0x12
ATT_OP_WRITE_RSP = 0x13
ATT_OP_HANDLE_VALUE_NTF = 0x1B
ATT_OP_HANDLE_VALUE_IND = 0x1D
ATT_OP_HANDLE_VALUE_CFM = 0x1E
ATT_OP_WRITE_CMD = 0x52

UUID_PRIMARY_SERVICE = 0x2800
UUID_CHARACTERISTIC = 0x2803
UUID_CCCD = 0x2902

UUID_RCSP_SERVICE = "0000ae00-0000-1000-8000-00805f9b34fb"
UUID_RCSP_WRITE = "0000ae01-0000-1000-8000-00805f9b34fb"
UUID_RCSP_NOTIFY = "0000ae02-0000-1000-8000-00805f9b34fb"
UUID_ADV_AF30 = "0000af30-0000-1000-8000-00805f9b34fb"
UUID_SPP = "00001101-0000-1000-8000-00805f9b34fb"
JIELI_MFG_ID = "0x05D6"

_ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
_MAC_HEX_RE = re.compile(r"[^0-9A-Fa-f]")
_DEV_LINE_RE = re.compile(
    r"^(?:\[(?:NEW|CHG|DEL)\]\s+)?Device\s+([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5})(?:\s+(.*))?$"
)
_RSSI_RE = re.compile(r"\((-?\d+)\)")
_UUID_RE = re.compile(
    r"([0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})"
)
_MFG_KEY_RE = re.compile(r"ManufacturerData\.Key:\s*(0x[0-9A-Fa-f]+|\d+)", re.IGNORECASE)
_INFO_HEADER_RE = re.compile(
    r"^Device\s+([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5})(?:\s+\((public|random)\))?",
    re.IGNORECASE,
)


def strip_ansi(text: str) -> str:
    return _ANSI_RE.sub("", text or "").replace("\r", "")


def normalize_mac(mac: str) -> str:
    raw = _MAC_HEX_RE.sub("", str(mac or "")).upper()
    if len(raw) != 12 or raw in ("000000000000", "FFFFFFFFFFFF"):
        return ""
    return ":".join(raw[i:i + 2] for i in range(0, 12, 2))


def mac_bytes_le(mac: str) -> bytes:
    norm = normalize_mac(mac)
    if not norm:
        raise ValueError(f"无效的蓝牙 MAC 地址: {mac}")
    return bytes(int(part, 16) for part in reversed(norm.split(":")))


def normalize_mfg_id(token: str) -> str:
    s = str(token or "").strip()
    try:
        val = int(s, 16) if s.lower().startswith("0x") else int(s, 10)
        if 0 <= val <= 0xFFFF:
            return f"0x{val:04X}"
    except ValueError:
        pass
    return ""


def decode_att_uuid(raw: bytes) -> str:
    if len(raw) == 2:
        short = struct.unpack("<H", raw)[0]
        return f"{short:08x}-0000-1000-8000-00805f9b34fb"
    if len(raw) == 16:
        b = raw[::-1]
        return (
            f"{b[0:4].hex()}-{b[4:6].hex()}-{b[6:8].hex()}-"
            f"{b[8:10].hex()}-{b[10:16].hex()}"
        )
    return raw.hex()


def has_bluetooth_adapter() -> bool:
    bt_dir = pathlib.Path("/sys/class/bluetooth")
    try:
        return bt_dir.is_dir() and any(p.name.startswith("hci") for p in bt_dir.iterdir())
    except OSError:
        return False


def is_supported() -> tuple[bool, str]:
    if not sys.platform.startswith("linux"):
        return False, "not_linux"
    if not hasattr(socket, "AF_BLUETOOTH") or not hasattr(socket, "BTPROTO_L2CAP"):
        return False, "python_missing_af_bluetooth"
    if not has_bluetooth_adapter():
        return False, "no_bluetooth_adapter"
    try:
        ctypes.CDLL("libc.so.6", use_errno=True)
    except OSError as exc:
        return False, f"libc_unavailable: {exc}"
    return True, ""


def is_ntn_candidate(entry: dict) -> bool:
    for field in ("name", "bleName", "classicName"):
        val = str(entry.get(field) or "")
        if not val:
            continue
        upper = val.upper()
        if upper.startswith("NTN") or upper.startswith("JL") or (field != "classicName" and "OTA" in upper):
            return True
    uuids = {str(u).lower() for u in entry.get("uuids") or []}
    if UUID_ADV_AF30 in uuids or UUID_RCSP_SERVICE in uuids:
        return True
    mfgs = {str(m).upper() for m in entry.get("manufacturerIds") or []}
    if JIELI_MFG_ID in mfgs:
        return True
    return False


def _new_entry(mac: str) -> dict:
    return {
        "mac": mac,
        "name": "",
        "bleName": "",
        "classicName": "",
        "addressType": "",
        "rssi": -127,
        "hasBleAdv": False,
        "hasClassic": False,
        "paired": False,
        "uuids": set(),
        "manufacturerIds": set(),
    }


def _is_placeholder_name(name: str, mac: str) -> bool:
    clean = name.strip()
    if not clean:
        return True
    return clean.upper().replace("-", ":") == mac.upper()


def parse_bluetoothctl_scan_output(raw_text: str) -> tuple[dict[str, dict], int]:
    entries: dict[str, dict] = {}
    packets = 0
    for line in strip_ansi(raw_text).splitlines():
        line = line.strip()
        m = _DEV_LINE_RE.match(line)
        if not m:
            continue
        mac = normalize_mac(m.group(1))
        if not mac:
            continue
        rest = (m.group(2) or "").strip()
        entry = entries.setdefault(mac, _new_entry(mac))
        if line.startswith("[NEW]") or line.startswith("[CHG]"):
            packets += 1
        if rest.startswith("RSSI:"):
            entry["hasBleAdv"] = True
            rm = _RSSI_RE.search(rest)
            if rm:
                rssi = int(rm.group(1))
                if entry["rssi"] == -127 or rssi > entry["rssi"]:
                    entry["rssi"] = rssi
        elif rest.startswith("UUIDs:"):
            um = _UUID_RE.search(rest)
            if um:
                u = um.group(1).lower()
                entry["uuids"].add(u)
                if u in (UUID_ADV_AF30, UUID_RCSP_SERVICE):
                    entry["hasBleAdv"] = True
                if u == UUID_SPP:
                    entry["hasClassic"] = True
        elif rest.startswith("ManufacturerData.Key:"):
            mm = _MFG_KEY_RE.search(rest)
            if mm:
                mid = normalize_mfg_id(mm.group(1))
                if mid:
                    entry["manufacturerIds"].add(mid)
                    entry["hasBleAdv"] = True
        elif rest.startswith("AdvertisingFlags:"):
            entry["hasBleAdv"] = True
        elif rest.startswith("Name:") or rest.startswith("Alias:"):
            val = rest.split(":", 1)[1].strip()
            if val and not _is_placeholder_name(val, mac):
                entry["name"] = val
        elif rest.startswith("Paired:"):
            entry["paired"] = rest.split(":", 1)[1].strip().lower() == "yes"
        elif (
            rest
            and not rest.startswith("TxPower:")
            and not rest.startswith("ManufacturerData.")
            and not rest.startswith("ServiceData.")
            and not rest.startswith("Connected:")
            and not rest.startswith("LegacyPairing:")
            and not rest.startswith("CablePairing:")
            and not rest.startswith("Modalias:")
            and not rest.startswith("ServicesResolved:")
            and not rest.startswith("Icon:")
            and not rest.startswith("Class:")
            and not rest.startswith("Blocked:")
            and not rest.startswith("Trusted:")
            and not rest.startswith("Bonded:")
            and not _is_placeholder_name(rest, mac)
        ):
            if not entry["name"]:
                entry["name"] = rest
    return entries, packets


def parse_bluetoothctl_info_output(raw_text: str) -> dict:
    info = {
        "mac": "",
        "addressType": "",
        "name": "",
        "paired": False,
        "connected": False,
        "hasClassic": False,
        "hasBleAdv": False,
        "uuids": [],
        "manufacturerIds": [],
    }
    uuids: set[str] = set()
    mfgs: set[str] = set()
    for line in strip_ansi(raw_text).splitlines():
        s = line.strip()
        hm = _INFO_HEADER_RE.match(s)
        if hm:
            info["mac"] = normalize_mac(hm.group(1))
            if hm.group(2):
                info["addressType"] = hm.group(2).lower()
            continue
        if s.startswith("Name:"):
            val = s.split(":", 1)[1].strip()
            if val and not _is_placeholder_name(val, info["mac"]):
                info["name"] = val
        elif s.startswith("Alias:") and not info["name"]:
            val = s.split(":", 1)[1].strip()
            if val and not _is_placeholder_name(val, info["mac"]):
                info["name"] = val
        elif s.startswith("Paired:"):
            info["paired"] = s.split(":", 1)[1].strip().lower() == "yes"
        elif s.startswith("Connected:"):
            info["connected"] = s.split(":", 1)[1].strip().lower() == "yes"
        elif s.startswith("UUID:"):
            um = _UUID_RE.search(s)
            if um:
                u = um.group(1).lower()
                uuids.add(u)
                if u == UUID_SPP:
                    info["hasClassic"] = True
                if u in (UUID_ADV_AF30, UUID_RCSP_SERVICE):
                    info["hasBleAdv"] = True
        elif s.startswith("ManufacturerData.Key:"):
            mm = _MFG_KEY_RE.search(s)
            if mm:
                mid = normalize_mfg_id(mm.group(1))
                if mid:
                    mfgs.add(mid)
                    info["hasBleAdv"] = True
        elif s.startswith("AdvertisingFlags:"):
            info["hasBleAdv"] = True
    info["uuids"] = sorted(uuids)
    info["manufacturerIds"] = sorted(mfgs)
    return info


def _run_btctl(args: list[str], timeout_s: float) -> str:
    try:
        proc = subprocess.run(
            ["bluetoothctl", *args],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout_s,
        )
        return (proc.stdout or "") + "\n" + (proc.stderr or "")
    except subprocess.TimeoutExpired as exc:
        out = exc.stdout.decode("utf-8", "replace") if isinstance(exc.stdout, bytes) else (exc.stdout or "")
        err = exc.stderr.decode("utf-8", "replace") if isinstance(exc.stderr, bytes) else (exc.stderr or "")
        return out + "\n" + err
    except OSError:
        return ""


def _query_device_info(mac: str, timeout_s: float = 2.5) -> dict:
    raw = _run_btctl(["info", mac], timeout_s)
    return parse_bluetoothctl_info_output(raw)


def _merge_info_into_entry(entry: dict, info: dict) -> None:
    if info.get("addressType"):
        entry["addressType"] = info["addressType"]
    if info.get("name"):
        if not entry["name"]:
            entry["name"] = info["name"]
        if info.get("hasClassic") and not entry["classicName"]:
            entry["classicName"] = info["name"]
    if info.get("paired"):
        entry["paired"] = True
    if info.get("hasClassic"):
        entry["hasClassic"] = True
        if entry["name"] and not entry["classicName"]:
            entry["classicName"] = entry["name"]
    if info.get("hasBleAdv"):
        entry["hasBleAdv"] = True
    for u in info.get("uuids") or []:
        entry["uuids"].add(u)
    for m in info.get("manufacturerIds") or []:
        entry["manufacturerIds"].add(m)


def scan_devices(duration_ms: int = 3200) -> dict:
    supported, reason = is_supported()
    if not supported:
        return {"supported": False, "platform": "linux", "error": reason, "devices": []}
    if not shutil.which("bluetoothctl"):
        return {"supported": False, "platform": "linux", "error": "bluetoothctl_unavailable", "devices": []}

    started = time.monotonic()
    secs = max(2, min(5, int(round(max(800, min(4800, int(duration_ms or 3200))) / 1000.0))))
    scan_out = _run_btctl(["--timeout", str(secs), "scan", "le"], float(secs) + 4.0)
    entries, packets = parse_bluetoothctl_scan_output(scan_out)

    # Include known/cached BlueZ devices (e.g., already paired BR/EDR terminals).
    devices_out = _run_btctl(["devices"], 3.0)
    known_entries, _ = parse_bluetoothctl_scan_output(devices_out)
    for mac, k_entry in known_entries.items():
        cur = entries.setdefault(mac, _new_entry(mac))
        if k_entry["name"] and not cur["name"]:
            cur["name"] = k_entry["name"]

    # Query detailed info only for likely candidates or devices with ADV/UUID hits.
    inspect_macs: list[str] = []
    for mac, entry in entries.items():
        name_u = (entry["name"] or "").upper()
        if (
            name_u.startswith("NTN")
            or name_u.startswith("JL")
            or "OTA" in name_u
            or UUID_ADV_AF30 in entry["uuids"]
            or UUID_RCSP_SERVICE in entry["uuids"]
            or JIELI_MFG_ID in entry["manufacturerIds"]
            or entry["paired"]
        ):
            inspect_macs.append(mac)

    for mac in inspect_macs[:20]:
        info = _query_device_info(mac, 2.5)
        if info.get("mac"):
            _merge_info_into_entry(entries[mac], info)

    results: list[dict] = []
    for entry in entries.values():
        if entry["hasBleAdv"] and entry["name"] and not entry["bleName"]:
            entry["bleName"] = entry["name"]
        if entry["hasClassic"] and entry["name"] and not entry["classicName"]:
            entry["classicName"] = entry["name"]
        row = {
            "name": entry["name"] or entry["classicName"],
            "bleName": entry["bleName"],
            "classicName": entry["classicName"],
            "mac": entry["mac"],
            "addressType": entry["addressType"],
            "rssi": int(entry["rssi"]),
            "hasBleAdv": bool(entry["hasBleAdv"]),
            "hasClassic": bool(entry["hasClassic"]),
            "paired": bool(entry["paired"]),
            "uuids": sorted(entry["uuids"]),
            "manufacturerIds": sorted(entry["manufacturerIds"]),
        }
        if is_ntn_candidate(row):
            results.append(row)

    results.sort(key=lambda d: (1 if d["hasBleAdv"] else 0, d["rssi"]), reverse=True)
    return {
        "supported": True,
        "platform": "linux",
        "durationMs": int((time.monotonic() - started) * 1000),
        "totalBlePackets": packets,
        "devices": results,
    }


class _SockAddrL2(ctypes.Structure):
    _fields_ = [
        ("l2_family", ctypes.c_uint16),
        ("l2_psm", ctypes.c_uint16),
        ("l2_bdaddr", ctypes.c_uint8 * 6),
        ("l2_cid", ctypes.c_uint16),
        ("l2_bdaddr_type", ctypes.c_uint8),
        ("pad", ctypes.c_uint8),
    ]


class LinuxL2capAttClient:
    """Minimal pure-stdlib ATT client over Linux AF_BLUETOOTH L2CAP CID=4."""

    def __init__(self, emit_event) -> None:
        self._emit = emit_event
        self._libc = ctypes.CDLL("libc.so.6", use_errno=True)
        self._lock = threading.Lock()
        self._att_lock = threading.Lock()
        self._resp_queue: queue.Queue[bytes | None] = queue.Queue()
        self._sock: socket.socket | None = None
        self._reader: threading.Thread | None = None
        self._closing = False
        self.session_id = ""
        self.mac = ""
        self.name = ""
        self.mtu = 23
        self.write_handle = 0
        self.write_props = 0
        self.notify_handle = 0
        self.cccd_handle = 0

    def _open_l2cap(self, mac: str, addr_type: int, timeout_s: float) -> socket.socket:
        sock = socket.socket(socket.AF_BLUETOOTH, socket.SOCK_SEQPACKET, socket.BTPROTO_L2CAP)
        sock.setblocking(False)
        local = _SockAddrL2()
        local.l2_family = socket.AF_BLUETOOTH
        local.l2_psm = 0
        local.l2_cid = ATT_CID
        local.l2_bdaddr_type = addr_type
        if self._libc.bind(sock.fileno(), ctypes.byref(local), 14) != 0:
            err = ctypes.get_errno()
            sock.close()
            raise OSError(err, f"L2CAP bind 失败: {os.strerror(err)}")

        remote = _SockAddrL2()
        remote.l2_family = socket.AF_BLUETOOTH
        remote.l2_psm = 0
        for idx, val in enumerate(mac_bytes_le(mac)):
            remote.l2_bdaddr[idx] = val
        remote.l2_cid = ATT_CID
        remote.l2_bdaddr_type = addr_type

        rc = self._libc.connect(sock.fileno(), ctypes.byref(remote), 14)
        if rc != 0:
            err = ctypes.get_errno()
            if err != errno.EINPROGRESS:
                sock.close()
                raise OSError(err, f"BLE LE 连接 {mac} 失败: {os.strerror(err)}")
            _, writable, _ = select.select([], [sock], [], timeout_s)
            if not writable:
                sock.close()
                raise TimeoutError(f"BLE LE 连接 {mac} 超时 ({timeout_s:.1f}s)")
            so_err = sock.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR)
            if so_err != 0:
                sock.close()
                raise OSError(so_err, f"BLE LE 连接 {mac} 失败: {os.strerror(so_err)}")
        sock.settimeout(None)
        return sock

    def _reader_loop(self, sock: socket.socket, sid: str) -> None:
        unexpected = False
        try:
            while not self._closing:
                try:
                    pkt = sock.recv(600)
                except OSError:
                    unexpected = not self._closing
                    break
                if not pkt:
                    unexpected = not self._closing
                    break
                op = pkt[0]
                if op == ATT_OP_HANDLE_VALUE_NTF and len(pkt) >= 3:
                    handle = struct.unpack_from("<H", pkt, 1)[0]
                    if self.notify_handle and handle == self.notify_handle:
                        self._emit({"event": "notify", "sessionId": sid, "hex": pkt[3:].hex()})
                    continue
                if op == ATT_OP_HANDLE_VALUE_IND and len(pkt) >= 3:
                    handle = struct.unpack_from("<H", pkt, 1)[0]
                    try:
                        sock.send(bytes((ATT_OP_HANDLE_VALUE_CFM,)))
                    except OSError:
                        pass
                    if self.notify_handle and handle == self.notify_handle:
                        self._emit({"event": "notify", "sessionId": sid, "hex": pkt[3:].hex()})
                    continue
                self._resp_queue.put(pkt)
        finally:
            self._resp_queue.put(None)
            with self._lock:
                should_notify = unexpected and self.session_id == sid
                if self.session_id == sid:
                    self.session_id = ""
                    self._sock = None
            if should_notify:
                self._emit({"event": "disconnected", "sessionId": sid})

    def _att_request(self, pdu: bytes, timeout_s: float = 6.0) -> bytes:
        with self._att_lock:
            sock = self._sock
            if sock is None:
                raise RuntimeError("BLE GATT 会话未连接或已断开")
            # Clear stale responses if any.
            while True:
                try:
                    stale = self._resp_queue.get_nowait()
                    if stale is None:
                        raise RuntimeError("BLE GATT 连接已断开")
                except queue.Empty:
                    break
            sock.send(pdu)
            resp = self._resp_queue.get(timeout=timeout_s)
            if resp is None:
                raise RuntimeError("BLE GATT 连接已断开")
            return resp

    def _exchange_mtu(self) -> int:
        resp = self._att_request(struct.pack("<BH", ATT_OP_EXCHANGE_MTU_REQ, 517), 5.0)
        if resp[0] == ATT_OP_EXCHANGE_MTU_RSP and len(resp) >= 3:
            server_mtu = struct.unpack_from("<H", resp, 1)[0]
            return max(23, min(517, server_mtu))
        return 23

    def _find_service(self, target_uuid: str) -> tuple[int, int]:
        h = 0x0001
        while h <= 0xFFFF:
            resp = self._att_request(
                struct.pack("<BHHH", ATT_OP_READ_BY_GROUP_TYPE_REQ, h, 0xFFFF, UUID_PRIMARY_SERVICE),
                6.0,
            )
            if resp[0] == ATT_OP_ERROR_RSP:
                break
            if resp[0] != ATT_OP_READ_BY_GROUP_TYPE_RSP or len(resp) < 2:
                raise RuntimeError(f"枚举主服务失败: {resp.hex()}")
            item_len = resp[1]
            if item_len < 6:
                break
            end_h = h
            for off in range(2, len(resp), item_len):
                item = resp[off:off + item_len]
                if len(item) < item_len:
                    break
                sh, eh = struct.unpack_from("<HH", item, 0)
                uuid_str = decode_att_uuid(item[4:])
                end_h = eh
                if uuid_str == target_uuid:
                    return sh, eh
            if end_h >= 0xFFFF or end_h < h:
                break
            h = end_h + 1
        raise RuntimeError(f"未在目标设备上发现 BLE RCSP 服务 {target_uuid}")

    def _find_characteristics(self, start_h: int, end_h: int) -> list[dict]:
        chars: list[dict] = []
        h = start_h
        while h <= end_h:
            resp = self._att_request(
                struct.pack("<BHHH", ATT_OP_READ_BY_TYPE_REQ, h, end_h, UUID_CHARACTERISTIC),
                6.0,
            )
            if resp[0] == ATT_OP_ERROR_RSP:
                break
            if resp[0] != ATT_OP_READ_BY_TYPE_RSP or len(resp) < 2:
                raise RuntimeError(f"枚举 0xAE00 特征失败: {resp.hex()}")
            item_len = resp[1]
            if item_len < 7:
                break
            last_decl = h
            for off in range(2, len(resp), item_len):
                item = resp[off:off + item_len]
                if len(item) < item_len:
                    break
                decl_h, props, val_h = struct.unpack_from("<HBH", item, 0)
                chars.append({
                    "decl": decl_h,
                    "props": props,
                    "value": val_h,
                    "uuid": decode_att_uuid(item[5:]),
                })
                last_decl = decl_h
            if last_decl >= end_h or last_decl < h:
                break
            h = last_decl + 1
        return chars

    def _find_cccd(self, start_h: int, end_h: int) -> int:
        h = start_h
        while h <= end_h:
            resp = self._att_request(struct.pack("<BHH", ATT_OP_FIND_INFO_REQ, h, end_h), 6.0)
            if resp[0] == ATT_OP_ERROR_RSP:
                break
            if resp[0] != ATT_OP_FIND_INFO_RSP or len(resp) < 2:
                break
            fmt = resp[1]
            step = 4 if fmt == 1 else 18
            last_h = h
            for off in range(2, len(resp), step):
                item = resp[off:off + step]
                if len(item) < step:
                    break
                dh = struct.unpack_from("<H", item, 0)[0]
                last_h = dh
                if fmt == 1 and struct.unpack_from("<H", item, 2)[0] == UUID_CCCD:
                    return dh
            if last_h >= end_h or last_h < h:
                break
            h = last_h + 1
        return 0

    def connect(self, mac_raw: str, session_id: str) -> dict:
        mac = normalize_mac(mac_raw)
        if not mac:
            return {"ok": False, "error": f"无效的蓝牙 MAC 地址: {mac_raw}"}

        self.disconnect(self.session_id)
        info = _query_device_info(mac, 2.5) if shutil.which("bluetoothctl") else {}
        hint_type = str(info.get("addressType") or "").lower()
        addr_candidates = [BDADDR_LE_RANDOM] if hint_type == "random" else (
            [BDADDR_LE_PUBLIC] if hint_type == "public" else [BDADDR_LE_PUBLIC, BDADDR_LE_RANDOM]
        )

        sock = None
        last_err: Exception | None = None
        for addr_type in addr_candidates:
            try:
                sock = self._open_l2cap(mac, addr_type, 10.0)
                break
            except Exception as exc:
                last_err = exc
        if sock is None:
            return {"ok": False, "error": str(last_err or f"BLE LE 连接 {mac} 失败")}

        with self._lock:
            self._closing = False
            self._sock = sock
            self.session_id = session_id
            self.mac = mac
            self.name = str(info.get("name") or f"NTN-{mac.replace(':', '')}")
            self.mtu = 23
            self.write_handle = 0
            self.write_props = 0
            self.notify_handle = 0
            self.cccd_handle = 0
            while not self._resp_queue.empty():
                try:
                    self._resp_queue.get_nowait()
                except queue.Empty:
                    break
            reader = threading.Thread(target=self._reader_loop, args=(sock, session_id), daemon=True)
            self._reader = reader
            reader.start()

        try:
            self.mtu = self._exchange_mtu()
            svc_start, svc_end = self._find_service(UUID_RCSP_SERVICE)
            chars = self._find_characteristics(svc_start, svc_end)
            write_ch = None
            notify_idx = -1
            for idx, ch in enumerate(chars):
                if ch["uuid"] == UUID_RCSP_WRITE:
                    write_ch = ch
                elif ch["uuid"] == UUID_RCSP_NOTIFY:
                    notify_idx = idx
            if write_ch is None or notify_idx < 0:
                raise RuntimeError("目标设备缺少 0xAE01/0xAE02 RCSP 升级特征")

            notify_ch = chars[notify_idx]
            cccd_end = chars[notify_idx + 1]["decl"] - 1 if notify_idx + 1 < len(chars) else svc_end
            cccd_h = self._find_cccd(notify_ch["value"] + 1, cccd_end)
            if not cccd_h:
                raise RuntimeError("未找到 0xAE02 Notify CCCD 描述符 (0x2902)")

            self.write_handle = int(write_ch["value"])
            self.write_props = int(write_ch["props"])
            self.notify_handle = int(notify_ch["value"])
            self.cccd_handle = int(cccd_h)

            wr_rsp = self._att_request(struct.pack("<BHH", ATT_OP_WRITE_REQ, self.cccd_handle, 0x0001), 6.0)
            if wr_rsp[0] != ATT_OP_WRITE_RSP:
                raise RuntimeError(f"订阅 0xAE02 Notify 通知失败: {wr_rsp.hex()}")

            can_no_resp = bool(self.write_props & 0x04)
            can_with_resp = bool(self.write_props & 0x08)
            return {
                "ok": True,
                "sessionId": session_id,
                "mac": self.mac,
                "name": self.name,
                "writeWithoutResponse": can_no_resp,
                "write": can_with_resp,
                "mtu": self.mtu,
            }
        except Exception as exc:
            self.disconnect(session_id)
            return {"ok": False, "error": str(exc)}

    def write(self, session_id: str, hex_data: str, without_response: bool = True) -> dict:
        with self._lock:
            sock = self._sock
            active_sid = self.session_id
            w_handle = self.write_handle
            w_props = self.write_props
            mtu = self.mtu
        if sock is None or not active_sid or active_sid != session_id or not w_handle:
            return {"ok": False, "error": "BLE GATT 会话未连接或已断开"}
        try:
            payload = bytes.fromhex(str(hex_data or "").strip())
        except ValueError:
            return {"ok": False, "error": "无效的十六进制写入数据"}
        max_chunk = max(20, mtu - 3)
        if len(payload) > max_chunk:
            return {"ok": False, "error": f"写入长度 {len(payload)} B 超出当前 ATT MTU 上限 ({max_chunk} B)"}
        try:
            can_no_resp = bool(w_props & 0x04)
            use_no_resp = bool(without_response) and can_no_resp
            if use_no_resp:
                sock.send(struct.pack("<BH", ATT_OP_WRITE_CMD, w_handle) + payload)
            else:
                rsp = self._att_request(struct.pack("<BH", ATT_OP_WRITE_REQ, w_handle) + payload, 6.0)
                if rsp[0] != ATT_OP_WRITE_RSP:
                    return {"ok": False, "error": f"BLE GATT 写入失败: {rsp.hex()}"}
            return {"ok": True, "bytes": len(payload)}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def disconnect(self, session_id: str = "") -> dict:
        with self._lock:
            if session_id and self.session_id and session_id != self.session_id:
                return {"ok": True}
            sock = self._sock
            cccd_h = self.cccd_handle
            reader = self._reader
            self._closing = True
            self._sock = None
            self.session_id = ""
            self.write_handle = 0
            self.notify_handle = 0
            self.cccd_handle = 0
            self._reader = None
        if sock is not None:
            if cccd_h:
                try:
                    sock.send(struct.pack("<BHH", ATT_OP_WRITE_REQ, cccd_h, 0x0000))
                except OSError:
                    pass
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                sock.close()
            except OSError:
                pass
        if reader is not None and reader is not threading.current_thread():
            reader.join(timeout=1.0)
        return {"ok": True}


def run_gatt_worker() -> int:
    supported, reason = is_supported()
    out_lock = threading.Lock()

    def emit(obj: dict) -> None:
        line = json.dumps(obj, ensure_ascii=False)
        with out_lock:
            sys.stdout.write(line + "\n")
            sys.stdout.flush()

    if not supported:
        emit({"event": "ready", "supported": False, "error": reason})
        return 0

    client = LinuxL2capAttClient(emit)
    session_seq = 0
    emit({"event": "ready", "supported": True})
    try:
        for raw in sys.stdin:
            line = raw.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            req_id = str(msg.get("id") or "")
            cmd = str(msg.get("cmd") or "")
            if cmd == "ping":
                emit({"id": req_id, "ok": True})
            elif cmd == "connect":
                session_seq += 1
                sid = f"linux-ble-{session_seq}-{time.monotonic_ns()}"
                res = client.connect(str(msg.get("mac") or ""), sid)
                emit({"id": req_id, **res})
            elif cmd == "write":
                res = client.write(
                    str(msg.get("sessionId") or ""),
                    str(msg.get("hex") or ""),
                    msg.get("withoutResponse") is not False,
                )
                emit({"id": req_id, **res})
            elif cmd == "disconnect":
                res = client.disconnect(str(msg.get("sessionId") or ""))
                emit({"id": req_id, **res})
            elif cmd == "quit":
                client.disconnect("")
                emit({"id": req_id, "ok": True})
                break
            else:
                emit({"id": req_id, "ok": False, "error": "unknown_cmd"})
    finally:
        client.disconnect("")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Linux BLE LE-forced bridge for NTN PC Console")
    parser.add_argument("--probe", action="store_true")
    parser.add_argument("--scan-ms", type=int, default=0)
    parser.add_argument("--gatt-worker", action="store_true")
    args = parser.parse_args()

    if args.probe:
        ok, err = is_supported()
        sys.stdout.write(json.dumps({"supported": ok, "platform": sys.platform, "error": err}, ensure_ascii=False) + "\n")
        return 0
    if args.gatt_worker:
        return run_gatt_worker()
    if args.scan_ms > 0:
        sys.stdout.write(json.dumps(scan_devices(args.scan_ms), ensure_ascii=False) + "\n")
        return 0
    parser.print_help()
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
