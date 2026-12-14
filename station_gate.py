# Copyright (c) 2026, youyoutech.
# SPDX-License-Identifier: Apache-2.0
"""Station-local HTTP session authorization gate for factory test assets."""
from __future__ import annotations

import hashlib
import hmac
import http.cookies
import json
import pathlib
import re
import secrets
import threading
import time

COOKIE_NAME = "ntn_station_sid"
PROTECTED_PATHS = {"/src/factory-test.js", "/src/factory-test.css"}


class StationGate:
    def __init__(self, root_dir: pathlib.Path) -> None:
        self.auth_file = root_dir / "station-auth.local.json"
        self.lock = threading.Lock()
        self.sessions: dict[str, float] = {}
        self.failed_attempts = 0
        self.locked_until = 0.0

    def _load_verifier(self) -> dict | None:
        try:
            raw = json.loads(self.auth_file.read_text(encoding="utf-8"))
        except Exception:
            return None
        salt_hex = raw.get("saltHex", "")
        hash_hex = raw.get("hashHex", "")
        iterations = raw.get("iterations", 0)
        if (
            isinstance(salt_hex, str)
            and re.fullmatch(r"[0-9a-fA-F]{32,64}", salt_hex)
            and isinstance(hash_hex, str)
            and re.fullmatch(r"[0-9a-fA-F]{64}", hash_hex)
            and isinstance(iterations, int)
            and iterations >= 10000
        ):
            return raw
        return None

    def _extract_sid(self, cookie_header: str | None) -> str | None:
        if not cookie_header:
            return None
        jar = http.cookies.SimpleCookie()
        try:
            jar.load(cookie_header)
        except Exception:
            return None
        morsel = jar.get(COOKIE_NAME)
        return morsel.value if morsel else None

    def _check_session_locked(self, sid: str | None, verifier: dict, now_s: float) -> str | None:
        if not sid or sid not in self.sessions:
            return None
        idle_s = float(verifier.get("idleTimeoutMs", 1800000)) / 1000.0
        if now_s - self.sessions[sid] >= idle_s:
            del self.sessions[sid]
            return None
        self.sessions[sid] = now_s
        return sid

    def _send_json(self, handler, status: int, payload: dict, extra_headers: dict | None = None) -> None:
        body = (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8")
        handler.send_response(status)
        handler.send_header("Content-Type", "application/json; charset=utf-8")
        handler.send_header("Content-Length", str(len(body)))
        if extra_headers:
            for k, v in extra_headers.items():
                handler.send_header(k, v)
        handler.end_headers()
        handler.wfile.write(body)

    def handle_request(self, handler, method: str, pathname: str) -> bool:
        now_s = time.monotonic()
        verifier = self._load_verifier()
        sid_in = self._extract_sid(handler.headers.get("Cookie"))

        if pathname == "/api/station-auth/status" and method == "GET":
            with self.lock:
                valid_sid = self._check_session_locked(sid_in, verifier, now_s) if verifier else None
                rem = max(0, int(self.locked_until - now_s + 0.999)) if self.locked_until > now_s else 0
            self._send_json(handler, 200, {
                "provisioned": bool(verifier),
                "authenticated": bool(valid_sid),
                "locked": rem > 0,
                "remainingSeconds": rem,
            })
            return True

        if pathname == "/api/station-auth/login" and method == "POST":
            length = int(handler.headers.get("Content-Length") or "0")
            raw_body = handler.rfile.read(min(length, 4096)) if length > 0 else b"{}"
            if not verifier:
                self._send_json(handler, 503, {
                    "ok": False,
                    "error": "STATION_NOT_PROVISIONED",
                    "message": "工位尚未配置授权口令，请先执行工位口令初始化脚本",
                })
                return True
            try:
                data = json.loads(raw_body.decode("utf-8"))
            except Exception:
                self._send_json(handler, 400, {"ok": False, "error": "BAD_JSON"})
                return True
            password = data.get("password") if isinstance(data, dict) else ""
            if not isinstance(password, str) or not password:
                self._send_json(handler, 400, {"ok": False, "error": "EMPTY_PASSWORD"})
                return True

            max_failures = int(verifier.get("maxFailures", 5))
            lockout_s = float(verifier.get("lockoutMs", 60000)) / 1000.0
            with self.lock:
                if now_s < self.locked_until:
                    rem = max(1, int(self.locked_until - now_s + 0.999))
                    self._send_json(handler, 429, {
                        "ok": False, "locked": True, "remainingSeconds": rem, "attemptsLeft": 0
                    })
                    return True

            salt = bytes.fromhex(verifier["saltHex"])
            expected = bytes.fromhex(verifier["hashHex"])
            actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, verifier["iterations"], 32)
            with self.lock:
                if hmac.compare_digest(actual, expected):
                    self.failed_attempts = 0
                    self.locked_until = 0.0
                    new_sid = secrets.token_hex(32)
                    self.sessions[new_sid] = now_s
                    self._send_json(
                        handler,
                        200,
                        {"ok": True, "locked": False, "remainingSeconds": 0},
                        {"Set-Cookie": f"{COOKIE_NAME}={new_sid}; HttpOnly; SameSite=Strict; Path=/"},
                    )
                    return True
                self.failed_attempts += 1
                if self.failed_attempts >= max_failures:
                    self.locked_until = now_s + lockout_s
                    self.failed_attempts = 0
                    self._send_json(handler, 429, {
                        "ok": False,
                        "locked": True,
                        "remainingSeconds": max(1, int(lockout_s + 0.999)),
                        "attemptsLeft": 0,
                    })
                    return True
                left = max_failures - self.failed_attempts
            self._send_json(handler, 401, {
                "ok": False, "locked": False, "remainingSeconds": 0, "attemptsLeft": left
            })
            return True

        if pathname == "/api/station-auth/logout" and method == "POST":
            length = int(handler.headers.get("Content-Length") or "0")
            if length > 0:
                handler.rfile.read(min(length, 1024))
            with self.lock:
                if sid_in and sid_in in self.sessions:
                    del self.sessions[sid_in]
            self._send_json(
                handler,
                200,
                {"ok": True},
                {"Set-Cookie": f"{COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0"},
            )
            return True

        if pathname in PROTECTED_PATHS:
            with self.lock:
                valid_sid = self._check_session_locked(sid_in, verifier, now_s) if verifier else None
            if not valid_sid:
                self._send_json(handler, 403, {
                    "ok": False,
                    "error": "AUTH_REQUIRED" if verifier else "STATION_NOT_PROVISIONED",
                })
                return True

        return False
