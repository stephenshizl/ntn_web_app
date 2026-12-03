#!/usr/bin/env python3
"""Serve the NTN PC Web Serial UI from localhost using only Python stdlib."""
from __future__ import annotations

import argparse
import errno
import functools
import http.server
import pathlib
import sys
import threading
import webbrowser


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    # Windows may register .js as text/plain.  With nosniff enabled, Chromium
    # then refuses to execute the ES module and no page controls are bound.
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".css": "text/css",
    }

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

