#!/usr/bin/env python3
# Copyright (c) 2026, youyoutech.
# SPDX-License-Identifier: Apache-2.0
"""Initialize station-auth.local.json using only Python 3 stdlib (no Node required)."""
from __future__ import annotations

import argparse
import getpass
import hashlib
import json
import pathlib
import secrets
import sys


def provision_station_auth(
    target_dir: pathlib.Path,
    password: str,
    iterations: int = 100000,
    idle_timeout_ms: int = 30 * 60 * 1000,
    max_failures: int = 5,
    lockout_ms: int = 60 * 1000,
) -> pathlib.Path:
    if len(password) < 6:
        raise ValueError("工位授权口令长度至少需 6 位字符")
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations, dklen=32)
    record = {
        "saltHex": salt.hex(),
        "iterations": iterations,
        "hashHex": digest.hex(),
        "idleTimeoutMs": idle_timeout_ms,
        "maxFailures": max_failures,
        "lockoutMs": lockout_ms,
    }
    target_dir.mkdir(parents=True, exist_ok=True)
    out_file = target_dir / "station-auth.local.json"
    out_file.write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    return out_file


def _prompt_password() -> str:
    if sys.stdin.isatty():
        p1 = getpass.getpass("请输入工位授权口令（至少 6 位字符）: ")
        if len(p1) < 6:
            raise ValueError("工位授权口令长度至少需 6 位字符")
        p2 = getpass.getpass("请再次输入工位授权口令以确认: ")
    else:
        p1 = sys.stdin.readline().rstrip("\r\n")
        if len(p1) < 6:
            raise ValueError("工位授权口令长度至少需 6 位字符")
        p2 = sys.stdin.readline().rstrip("\r\n")
    if p1 != p2:
        raise ValueError("两次输入的口令不一致")
    return p1


def main() -> int:
    parser = argparse.ArgumentParser(description="生成工位口令配置文件 station-auth.local.json")
    parser.add_argument("--dir", type=pathlib.Path, default=pathlib.Path(__file__).resolve().parent)
    args = parser.parse_args()
    try:
        pwd = _prompt_password()
        out_file = provision_station_auth(args.dir, pwd)
        print(f"已生成工位口令配置: {out_file}")
        return 0
    except Exception as exc:
        print(f"错误: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
